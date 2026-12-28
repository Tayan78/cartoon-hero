// Blocket och Vinted till Inköparen, PR 1: från syntetiska sidor till kö och simulerad notis.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { costs, itemUrl, normalizeCard, parseItemUrl } from "../lib/external/contract.js";
import { assess, toSwedish } from "../lib/external/assess.js";
import { addManual, applyRun, compareCard, emptyState, inQueue, queue, setLabel } from "../lib/external/compare.js";
import { alertDecision, alertMessage, deliver } from "../lib/external/alert.js";
import { cardView } from "../lib/external/view.js";
import { inSwedish } from "../lib/external/swedish.js";
import { parseBlocket, parsePrice } from "../collector/blocket.js";
import { parseLabel, parseVinted } from "../collector/vinted.js";
import { readPage, readRows, responseState } from "../collector/read.js";
import { fileStore, memoryStore } from "../collector/store.js";
import { resume, runSource } from "../collector/run.js";
import { previewHtml } from "../collector/preview.js";
import { demo } from "../collector/cli.js";
import { telegramMessage } from "../worker/src/watch.js";
import { BLOCKET_URL, VINTED_URL, blocketCard, blocketPage, vintedCard, vintedPage } from "./fixtures/external/build.js";

const T0 = Date.parse("2026-12-22T18:00:00Z");
const MIN = 60_000;
let seq = 0;
const meta = (t, id) => ({ run_id: id ?? `r${++seq}`, observed_at: new Date(t).toISOString() });
const bPage = (cards, o) => ({ url: BLOCKET_URL, html: blocketPage(cards, o) });
const vPage = (cards, closets) => ({ url: VINTED_URL, html: vintedPage(cards, closets) });
const LIVE = { mode: "live", alerts: { enabled: true } };
const step = (state, source, page, t, o = LIVE) => applyRun(state, readPage(source, page, meta(t), t), { ...o, now: t });
const card = (o) => normalizeCard({ source: "blocket", external_id: "1", title: "Schleich", brand: "Schleich", price_ore: 15000, ...o });
const types = (r) => r.events.map((e) => e.type);
// En källa med minneslager, styrbar klocka och en transport som bara samlar notiser.
function rig(source, over = {}) {
  const r = { t: T0, sent: [], store: memoryStore(), set: { mode: "live", alerts: true }, page: null };
  r.send = async (m) => (r.sent.push(m), true);
  r.run = (page) => runSource({ source, store: r.store, settings: () => r.set, send: (m) => r.send(m), now: () => r.t, read: async (m) => (r.onRead?.(), readPage(source, page, m, r.t)), ...over });
  return r;
}
const base = { id: "11", title: "Schleich häst 13773", price: "60 kr" };
const lot = { id: "12", title: "Schleich 6 hästar och 2 ryttare", price: "350 kr" };

// ---------- Blocket ----------
test("Blocket: priser läses bara när beloppet är entydigt", () => {
  assert.deepEqual(parsePrice("1 500 kr"), { price_ore: 150000, price_basis: "unknown" });
  assert.equal(parsePrice("1\u00a0500\u202fkr").price_ore, 150000);
  assert.deepEqual(parsePrice("50 kr/st"), { price_ore: 5000, price_basis: "unit" });
  assert.equal(parsePrice("0 kr").price_ore, 0);
  for (const p of ["Säljes", "100–200 kr", "100 kr 80 kr", "Från 50 kr", "", "12 34 kr", "ca 100 kr"]) assert.equal(parsePrice(p).price_ore, null, p);
});

test("Blocket: kortets fält, pris i rubriken och etiketter i rubriken påverkar inte", () => {
  const { cards, errors, skipped, sort } = parseBlocket(blocketPage([
    { id: "21", title: "Schleich hästar 500 kr, Kan skickas", price: "Säljes", ship: false },
    { id: "22", title: "Ponny", price: "1&nbsp;500 kr", area: "Provort", age: "3 timmar" },
  ]));
  assert.deepEqual([errors, skipped, sort], [[], 1, "RELEVANCE"]);
  assert.deepEqual([cards[0].price_ore, cards[0].shipping_available, cards[0].promoted], [null, null, false]);
  assert.deepEqual([cards[1].price_ore, cards[1].brand, cards[1].area, cards[1].age_text, cards[1].shipping_available], [150000, "Schleich", "Provort", "3 timmar", true]);
});

test("Blocket: fel id, fel värd eller rubrik utanför kortet stoppar baslinjen", () => {
  for (const [bad, why] of [
    [blocketCard({ id: "31", title: "A" }).replace("/item/31\"", "/item/32\""), "lank_eller_id"],
    [blocketCard({ id: "31", title: "A" }).replace('href="/recommerce', 'href="https://ond.example/recommerce'), "lank_eller_id"],
    [blocketCard({ id: "31", title: "A", owns: "search-ad-12" }), "rubrik_saknas"],
  ]) {
    const r = readPage("blocket", bPage([lot, bad]), meta(T0));
    assert.deepEqual([r.complete, r.error, r.cards.length], [false, `trasiga_kort:${why}`, 1]);
  }
});

test("Blocket: samma annons betald och ordinarie blir ett kort, och bara betald ger ingen notis", () => {
  const paid = { id: "41", title: "Schleich 10 hästar", price: "200 kr", age: "4 tim", paid: true };
  let r = step(emptyState(), "blocket", bPage([base]), T0);
  r = step(r.state, "blocket", bPage([paid, paid, base]), T0 + MIN);
  assert.deepEqual([types(r), r.outbox.length, r.blocked], [["NEW_TO_US"], 0, { betald_placering: 1 }]);
  assert.equal(queue(r.state).length, 1);
  // Samma annons som ordinarie kort senare är inte ny.
  r = step(r.state, "blocket", bPage([paid, { ...paid, paid: false }, base]), T0 + 2 * MIN);
  assert.deepEqual([r.events, r.outbox.length], [[], 0]);
  const both = readPage("blocket", bPage([paid, { ...paid, paid: false }]), meta(T0));
  assert.equal(applyRun(emptyState(), both, { mode: "live", now: T0 }).changed[0].promoted_first, false);
});

// ---------- Vinted ----------
test("Vinted: 96 produktkort och 60 garderobskort ger 96 kandidater", () => {
  const cards = Array.from({ length: 96 }, (_, i) => ({ id: String(5000 + i), title: `Schleich figur ${i}` }));
  const p = parseVinted(vintedPage(cards, Array.from({ length: 60 }, (_, i) => String(9000 + i))));
  assert.deepEqual([p.cards.length, p.errors.length, p.skipped], [96, 0, 60]);
  assert.ok(p.cards.every((c) => Number(c.external_id) < 9000));
});

test("Vinted: etiketten läses från höger, med komma i rubrik och storlek och båda decimaltecknen", () => {
  assert.deepEqual(parseLabel("Häst, föl, 3 st, brand: Schleich, condition: Very good, size: Preemie, up to 44cm, 72.02 kr, 83.12 kr"), { lang: "en", title: "Häst, föl, 3 st", brand: "Schleich", condition: "Very good", price_ore: 7202, incl_fee_ore: 8312 });
  assert.equal(parseLabel("Häst, brand: Schleich, condition: Good, size: One, 1,234.50 kr, 1 334,50 kr").price_ore, 123450);
  assert.deepEqual([parseLabel("Häst, märke: Schleich, skick: Bra, storlek: Ett, 72,02 kr, 83,12 kr").lang, parseLabel("Häst, märke: Schleich, skick: Bra, storlek: Ett, 72,02 kr, 83,12 kr").price_ore], ["sv", 7202]);
  for (const s of ["Häst, brand: Schleich, 72.02 kr", "Häst 5 år, 44 cm", "", "Häst, condition: Good, 72.02 kr, 83.12 kr"]) assert.equal(parseLabel(s), null, s);
  // Flera hänvisningar i aria-labelledby och bild-alt som reserv.
  const split = vintedCard({ id: "61", title: "x" }).replace('aria-labelledby="t-61"', 'aria-labelledby="a-61 b-61"').replace(/<p id="t-61">.*?<\/p>/, '<p id="a-61">Häst, brand: Schleich, condition: Good,</p><p id="b-61">size: One, 10.00 kr, 17.00 kr</p>');
  const alt = vintedCard({ id: "62", title: "y", label: "Något annat", alt: "Föl, brand: Schleich, condition: Good, size: One, 20.00 kr, 28.00 kr" });
  assert.deepEqual(parseVinted(vintedPage([split, alt])).cards.map((c) => [c.title, c.price_ore]), [["Häst", 1000], ["Föl", 2000]]);
});

test("Vinted: kursrörelser ger ingen händelse, stora sänkningar gör det, och avgiften räknas en gång", () => {
  const c = (price, fee) => vPage([{ id: "71", title: "Schleich 5 hästar", price, fee }]);
  let r = step(emptyState(), "vinted", c("100.00", "112.00"), T0);
  r = step(r.state, "vinted", c("98.50", "110.40"), T0 + MIN);
  assert.deepEqual([r.events, r.changed], [[], []]);
  // Små steg i samma riktning räknas mot det sparade priset, inte mot förra sidan.
  r = step(r.state, "vinted", c("96.90", "108.80"), T0 + 2 * MIN);
  assert.deepEqual([types(r), r.outbox.length], [["SEK_DROP"], 0]);
  const v = cardView(r.state.rows["vinted:71"]);
  assert.match(v.cost_text, /108,80 kr inkl\. avgift · okänd frakt/);
  assert.equal(costs(r.state.rows["vinted:71"]).total_ore, null);
  const bad = step(emptyState(), "vinted", c("100.00", "90.00"), T0).state.rows["vinted:71"];
  assert.deepEqual([bad.reasons.includes("prisfel"), bad.tier], [true, "kolla_bild"]);
});

// ---------- Kontraktet ----------
test("Kontraktet: källa, id, länk, fält och tider valideras och nyckeln härleds", () => {
  const c = card({ external_id: "123", title: "  A\u00a0 B\u200b " });
  assert.deepEqual([c.key, c.url, c.title, c.incl_fee_ore, c.shipping_available, c.promoted], ["blocket:123", "https://www.blocket.se/recommerce/forsale/item/123", "A B", null, null, false]);
  assert.equal(card({ shipping_ore: 0 }).shipping_ore, 0);
  for (const bad of [
    { source: "tradera" }, { source: "constructor" }, { external_id: 5 }, { external_id: "0" }, { external_id: "1/../2" }, { title: " " }, { title: "x".repeat(301) },
    { price_ore: 1.5 }, { price_ore: -1 }, { price_ore: "100" }, { currency: "EUR" }, { price_basis: "x" }, { promoted: "ja" }, { observed_at: "igår" },
    { image_url: "https://example.invalid/a.jpg" }, { seller: "namn" }, { key: "blocket:2" }, { url: "https://www.blocket.se/recommerce/forsale/item/2" }, { url: "javascript:alert(1)" }, { schema_version: 2 },
  ]) assert.throws(() => card(bad), undefined, JSON.stringify(bad));
  assert.deepEqual(parseItemUrl("https://www.vinted.se/items/99-min-hast?x=1#y"), { source: "vinted", external_id: "99" });
  for (const u of ["http://www.vinted.se/items/9", "https://www.vinted.se.ond.example/items/9", "https://a@www.vinted.se/items/9", "https://www.vinted.se/member/9", "https://www.vinted.se:444/items/9", "//x", ""]) assert.throws(() => parseItemUrl(u), undefined, u);
  assert.throws(() => itemUrl("vinted", "1?x"));
});

test("Totalkostnad räknas bara när paketpris, avgift och frakt är kända", () => {
  assert.deepEqual(costs(card({})).missing, ["avgift", "frakt", "prisgrund"]);
  assert.equal(costs(card({ price_basis: "lot", incl_fee_ore: 17000, shipping_ore: 0 })).total_ore, 17000);
  assert.equal(costs(card({ price_basis: "unit", incl_fee_ore: 17000, shipping_ore: 0 })).total_ore, null);
});

// ---------- Vad Mattias vill köpa ----------
test("Bedömning: parti, ryttare och skogsdjur först, tillbehör och fel märke sist", () => {
  const tier = (title, o) => assess(card({ title, ...o })).tier;
  const cases = {
    granska_forst: ["Schleich 6 hästar och 2 ryttare med sadlar", "Schleich 8 ryttare och 20 hästar", "Schleich 2 älgar och 3 björnar", "Älg, björn och rådjur Schleich", "Samling av djurfigurer Schleich", "Schleich hevosia", "zestaw z jeźdźcem", "Schleich heste og rytter", "Schleich karhu ja hirvi", "Schleich peura perhe", "Häst med ryttare och utrustning", "Schleich konie", "Schleich rådjur med kalv", "Schleich dyrefigurer – 9 dele"],
    kolla_bild: ["Schleich", "Schelich", "Schleich älg", "Figurki", "Schleich ryttare", "Schleich stall", "Schleich och CollectA hästar 5 st", "Niedźwiedź Schleich"],
    lag: ["Schleich 5 grimmor", "5st grimmor", "Schleich sadel", "Smurfhus med 3 smurfar", "Schleich Minions", "Schleich Eldrador paket 4 st", "CollectA häst", "Mojo hästar 5 st", "Schleich häst 13773", "Köpes: Schleich hästar", "Schleich dinosaurie", "Schleich pussel"],
  };
  for (const [want, titles] of Object.entries(cases)) for (const t of titles) assert.equal(tier(t), want, t);
  assert.equal(tier("Schleich Eldrador paket 4 st", {}), "lag");
  assert.equal(assess(card({ title: "Schleich Eldrador paket 4 st" }), { eldrador: true }).tier, "kolla_bild");
  assert.ok(assess(card({ title: "CollectA häst" })).reasons.includes("market_kan_vara_fel"));
  assert.equal(assess(card({ title: "Schleich 5 hästar", price_ore: null })).tier, "kolla_bild");
});

test("Bedömning: paketnummer, delar, modellnummer, ålder och mått blir aldrig figurantal", () => {
  const c = (title) => assess(card({ title })).counts;
  for (const t of ["Schleich setti 2", "Schleich setti 2 hevosia", "Schleich paket 3!", "zestaw nr 4 konie", "Schleich 42619", "Schleich konik z jeźdźcem", "Schleich häst 5 år 12 cm"]) assert.ok(Object.values(c(t)).every((v) => v == null), `${t}: ${JSON.stringify(c(t))}`);
  assert.deepEqual([c("Schleich 9 dele").horses, c("Schleich 9 dele").figures, c("Schleich 9 dele").parts], [null, null, 9]);
  assert.deepEqual([c("6 hevosta ja 2 ratsastajaa").horses, c("6 hevosta ja 2 ratsastajaa").riders], [6, 2]);
  assert.equal(c("Schleich paket 10 st hästar").horses, 10);
  assert.equal(toSwedish("KONIE\u2013hevosia"), "hästar-hästar");
});

test("Bedömning: oklar prisgrund ger kontroll i stället för notis", () => {
  const a = (title, o) => assess(card({ title, ...o }));
  assert.equal(a("Schleich hästar 50 kr/st").price_basis, "unit");
  assert.equal(a("Schleich hästar", { price_basis: "unit" }).tier, "kolla_bild");
  for (const t of ["Schleich hästar från 20 kr", "Schleich hästar säljs styckvis", "Schleich paket eller enstaka hästar", "Schleich hästar, se beskrivning"]) assert.ok(a(t).reasons.includes("prisgrund_oklar"), t);
  assert.equal(a("Hästar från Schleich").tier, "granska_forst");
  assert.ok(a("Schleich 10 hästar", { price_ore: 5000 }).reasons.includes("kan_vara_styckpris"));
  assert.deepEqual([a("Schleich 10 hästar, allt för", { price_ore: 5000 }).price_basis, a("Schleich 10 hästar, allt för", { price_ore: 5000 }).tier], ["lot", "granska_forst"]);
});

test("8 ryttare och 20 hästar för 800 kr: högt i kön, tumregeln visas efter märkning, och notis på Blocket", () => {
  let r = step(emptyState(), "blocket", bPage([base]), T0);
  r = step(r.state, "blocket", bPage([{ id: "81", title: "Schleich 8 ryttare och 20 hästar", price: "800 kr" }, base]), T0 + MIN);
  const row = r.state.rows["blocket:81"];
  assert.deepEqual([row.tier, inQueue(row), r.blocked, r.outbox.length], ["granska_forst", true, {}, 1]);
  assert.equal(cardView(row).system, undefined);
  assert.match(cardView({ ...row, label: "rakna" }).system.quick_gross_text, /^800 kr brutto/);
});

// ---------- Nytt sedan sist ----------
test("Baslinjen är tyst, samma sida i annan ordning ger noll skrivningar", () => {
  let r = step(emptyState(), "blocket", bPage([lot, base]), T0);
  assert.deepEqual([r.baseline, r.events, r.outbox, queue(r.state)], [true, [], [], []]);
  r = step(r.state, "blocket", bPage([{ ...base, age: "2 dagar" }, { ...lot, age: "1 timme" }]), T0 + MIN);
  assert.deepEqual([r.changed, r.events, r.outbox], [[], [], []]);
});

test("Ny, borta, tillbaka, nytt pris och ny rubrik: stabil identitet, historik och märkning", () => {
  let r = step(emptyState(), "blocket", bPage([base]), T0);
  r = step(r.state, "blocket", bPage([lot, base]), T0 + MIN);
  assert.deepEqual([types(r), r.outbox.length], [["NEW_TO_US"], 1]);
  let s = setLabel(r.state, "blocket:12", "rakna", T0 + MIN);
  const first = s.rows["blocket:12"].first_seen;
  s = step(s, "blocket", bPage([base]), T0 + 2 * MIN).state; // borta = inte såld
  assert.equal(s.rows["blocket:12"].label, "rakna");
  r = step(s, "blocket", bPage([lot, base]), T0 + 3 * MIN);
  assert.deepEqual([r.events, r.changed], [[], []]);
  // Pris saknas tillfälligt och återkommer lägre, samtidigt med ny rubrik.
  r = step(r.state, "blocket", bPage([{ ...lot, price: "Säljes" }, base]), T0 + 4 * MIN);
  assert.deepEqual([types(r), r.state.rows["blocket:12"].price_ore, r.state.rows["blocket:12"].last_price_ore], [[], null, 35000]);
  r = step(r.state, "blocket", bPage([{ ...lot, title: "Schleich 6 hästar och 2 ryttare, prutat", price: "300 kr" }, base]), T0 + 5 * MIN);
  assert.deepEqual([types(r), r.events[0].previous_ore, r.outbox.length], [["PRICE_DROP", "TITLE_CHANGED"], 35000, 0]);
  // Höjning flyttar jämförelsepriset utan händelse.
  r = step(r.state, "blocket", bPage([{ ...lot, title: "Schleich 6 hästar och 2 ryttare, prutat", price: "400 kr" }, base]), T0 + 6 * MIN);
  const row = r.state.rows["blocket:12"];
  assert.deepEqual([types(r), row.last_price_ore, row.label, row.first_seen], [[], 40000, "rakna", first]);
  assert.equal(new Set(r.state.events.map((e) => e.id)).size, r.state.events.length);
});

test("Pris som tillkommer ger PRICE_ADDED, och ointressanta öppnas inte igen", () => {
  let r = step(emptyState(), "blocket", bPage([base]), T0);
  r = step(r.state, "blocket", bPage([{ ...lot, price: "Säljes" }, base]), T0 + MIN);
  r = step(setLabel(r.state, "blocket:12", "ointressant", T0), "blocket", bPage([lot, base]), T0 + 2 * MIN);
  assert.deepEqual([types(r), queue(r.state).length], [["PRICE_ADDED"], 0]);
});

test("Samma id i flera källor är skilda annonser med egen länk och märkning", () => {
  let s = step(emptyState(), "blocket", bPage([{ ...lot, id: "555" }]), T0).state;
  s = step(s, "vinted", vPage([{ id: "555", title: "Schleich 6 hästar" }]), T0).state;
  s = setLabel(s, "blocket:555", "ointressant");
  assert.deepEqual([s.rows["blocket:555"].label, s.rows["vinted:555"].label], ["ointressant", null]);
  assert.notEqual(itemUrl("blocket", "555"), itemUrl("vinted", "555"));
  assert.throws(() => setLabel(s, "tradera:555", "rakna"), /finns inte/);
  assert.throws(() => setLabel(s, "blocket:555", "köp"), /märkning/);
  assert.equal(setLabel(s, "vinted:555", "redan_sald").rows["vinted:555"].label, "redan_sald");
});

test("Nytt filter får en egen tyst baslinje, och en annons är ny bara en gång", () => {
  const s = step(emptyState(), "blocket", bPage([base]), T0).state;
  const run = { ...readPage("blocket", bPage([lot, base]), meta(T0 + MIN)), filter_version: "annat-2" };
  let r = applyRun(s, run, { ...LIVE, now: T0 + MIN });
  assert.deepEqual([r.baseline, r.events], [true, []]);
  r = step(r.state, "blocket", bPage([lot, base]), T0 + 2 * MIN);
  assert.deepEqual(r.events, []);
});

test("Skugga och import ger aldrig notiser, och byte till live skickar inget i efterhand", () => {
  for (const mode of ["shadow", "import"]) {
    let r = step(emptyState(), "blocket", bPage([base]), T0, { ...LIVE, mode });
    r = step(r.state, "blocket", bPage([lot, base]), T0 + MIN, { ...LIVE, mode });
    assert.deepEqual([types(r), r.outbox.length, r.blocked[`lage_${mode}`]], [["NEW_TO_US"], 0, 1]);
    assert.equal(queue(r.state).length, mode === "import" ? 1 : 0);
    r = step(r.state, "blocket", bPage([lot, base]), T0 + 2 * MIN);
    assert.deepEqual([r.events, r.outbox], [[], []]);
  }
});

test("Lucka och långt avbrott: annonserna syns men plingar inte", () => {
  const s = step(emptyState(), "blocket", bPage([base]), T0).state;
  const gap = step(s, "blocket", bPage([{ id: "91", title: "Betald", paid: true }, lot]), T0 + MIN);
  assert.deepEqual([gap.gap, gap.outbox.length, gap.blocked.uppsamlad], [true, 0, 2]);
  const late = step(s, "blocket", bPage([lot, base]), T0 + 3 * 3600_000);
  assert.deepEqual([late.gap, late.catchup, types(late), late.outbox.length], [false, true, ["NEW_TO_US"], 0]);
});

test("Repris, äldre körning och fel källa ändrar ingenting", () => {
  const run = readPage("blocket", bPage([base]), meta(T0, "samma"));
  const s = applyRun(emptyState(), run, { ...LIVE, now: T0 }).state;
  assert.equal(applyRun(s, run, { ...LIVE, now: T0 }).skipped, "repris");
  const old = applyRun(s, readPage("blocket", bPage([lot]), meta(T0 - MIN)), { ...LIVE, now: T0 });
  assert.deepEqual([old.skipped, old.state === s], ["aldre", true]);
  assert.throws(() => applyRun(s, { ...run, run_id: "x", cards: [card({ source: "vinted" })] }, { ...LIVE, now: T0 }), /fel källa/);
  assert.throws(() => applyRun(s, { ...run, run_id: "y", observed_at: "2030-01-01T00:00:00Z" }, { ...LIVE, now: T0 }), /framtiden/);
});

// ---------- Trasiga svar ----------
test("Tom sida, ny layout, fel sortering, verifiering och 429 förstör aldrig baslinjen", () => {
  const s = step(emptyState(), "blocket", bPage([base]), T0).state;
  const p = (page, source = "blocket") => readPage(source, page, meta(T0 + MIN), T0 + MIN);
  const many = Array.from({ length: 12 }, (_, i) => ({ id: String(300 + i), title: "Schleich 5 hästar", price: "Pris: fråga" }));
  const cases = [
    [p(bPage([])), "tom_sida", undefined],
    [p({ url: BLOCKET_URL, html: "<main>Ny design</main>", sort: "RELEVANCE" }), "tom_sida", undefined],
    [p(bPage(many)), "pris_bortfall", undefined],
    [p(bPage([lot], { sort: "PUBLISHED_DESC" })), "fel_sortering", false],
    [p({ url: `${BLOCKET_URL}&sort=PUBLISHED_DESC`, html: blocketPage([lot]) }), "fel_sortering", false],
    [p({ url: "https://www.blocket.se/login", html: blocketPage([lot]) }), "fel_adress", true],
    [p({ url: BLOCKET_URL, html: "<h1>Verifiera att du är en människa</h1>" }), "verifiering_eller_inloggning", true],
    [p({ status: 403 }), "nekad", true],
    [p({ status: 429, retry_after: "120" }), "for_manga_anrop", undefined],
    [p({ url: VINTED_URL.replace("newest_first", "relevance"), html: vintedPage([{ id: "1", title: "x" }]) }, "vinted"), "fel_sortering", false],
    [p({ url: VINTED_URL.replace("1499", "5"), html: vintedPage([{ id: "1", title: "x" }]) }, "vinted"), "fel_filter", false],
  ];
  for (const [run, error, stop] of cases) {
    assert.deepEqual([run.complete, run.error, run.stop], [false, error, stop], error);
    const r = applyRun(s, run, { ...LIVE, now: T0 + MIN });
    assert.equal(r.skipped, "ofullstandig");
    assert.deepEqual([r.state.rows, r.state.searches, r.outbox], [s.rows, s.searches, []], error);
    assert.equal(r.state.health[run.source].last_error.reason, error);
  }
  assert.equal(responseState({ status: 429, retry_after: "120" }).pause_ms, 120_000);
  assert.equal(responseState({ status: 429, retry_after: new Date(T0 + 5000).toUTCString() }, T0).pause_ms, 5000);
});

test("429 pausar och 403 stoppar källan tills någon startar den, utan att den andra påverkas", async () => {
  const b = rig("blocket");
  const v = rig("vinted");
  await b.run({ status: 429, retry_after: "600" });
  b.t += 5 * MIN;
  assert.equal((await b.run(bPage([base]))).skipped, "pausad");
  b.t += 6 * MIN;
  assert.equal((await b.run(bPage([base]))).baseline, true);
  await b.run({ status: 403 });
  b.t += 24 * 3600_000;
  assert.deepEqual([(await b.run(bPage([base]))).skipped, (await b.run(bPage([base]))).reason], ["stoppad", "nekad"]);
  assert.equal((await v.run(vPage([{ id: "1", title: "Schleich" }]))).baseline, true);
  assert.equal((await resume(b.store, "blocket")).resumed, true);
  assert.equal((await b.run(bPage([base]))).skipped, undefined);
});

test("Avbrott och timeout i läsningen syns som fel och lämnar baslinjen", async () => {
  const r = rig("blocket");
  await r.run(bPage([base]));
  const before = await r.store.load();
  const opts = { source: "blocket", store: r.store, settings: () => r.set, now: () => r.t };
  assert.equal((await runSource({ ...opts, read: async () => { throw new Error("nätet föll"); } })).reason, "lasfel");
  assert.equal((await runSource({ ...opts, timeoutMs: 10, read: () => new Promise(() => {}) })).reason, "timeout");
  const after = await r.store.load();
  assert.deepEqual([after.rows, after.searches, after.health.blocket.last_error.reason], [before.rows, before.searches, "timeout"]);
});

// ---------- Avstängning, lås och utskick ----------
test("Avstängd källa: ingen läsning, inget lås och inga skrivningar", async () => {
  const r = rig("blocket");
  r.set = { mode: "off", alerts: true };
  let reads = 0;
  r.onRead = () => reads++;
  const store = { load: () => assert.fail("läser"), save: () => assert.fail("skriver"), withLock: () => assert.fail("låser") };
  assert.equal((await runSource({ source: "blocket", store, settings: () => r.set, read: () => reads++, send: () => assert.fail("skickar") })).skipped, "avstangd");
  assert.equal(reads, 0);
});

test("Avstängning mitt i körningen: inget sparas och inget skickas, inte heller efter omstart", async () => {
  const r = rig("blocket");
  await r.run(bPage([base]));
  r.t += MIN;
  r.onRead = () => (r.set = { mode: "off", alerts: true });
  assert.equal((await r.run(bPage([lot, base]))).skipped, "avstangd");
  assert.deepEqual([r.sent.length, (await r.store.load()).outbox.length], [0, 0]);
  r.onRead = null;
  // Notiserna stängs av mellan två utskick: det andra går inte iväg, och kommer inte senare.
  r.set = { mode: "live", alerts: true };
  r.send = async (m) => (r.sent.push(m), (r.set = { mode: "live", alerts: false }), true);
  const res = await r.run(bPage([lot, { ...lot, id: "13" }, base]));
  assert.deepEqual([r.sent.length, res.delivery.stopped], [1, 1]);
  r.set = { mode: "live", alerts: true };
  r.t += MIN;
  await r.run(bPage([lot, { ...lot, id: "13" }, base]));
  assert.equal(r.sent.length, 1);
});

test("Två körningar samtidigt: bara en får låset, och en notis skickas en gång", async () => {
  const dir = mkdtempSync(join(tmpdir(), "inkop-"));
  const sent = [];
  let t = T0;
  const go = (page, lockMs) => {
    const store = fileStore(dir, "blocket", { now: () => t, lockMs });
    return runSource({ source: "blocket", store, settings: () => ({ mode: "live", alerts: true }), now: () => t, send: async (m) => sent.push(m), read: async (m) => (await new Promise((r) => setTimeout(r, 20)), readPage("blocket", page, m, t)) });
  };
  await go(bPage([base]));
  t += MIN;
  const both = await Promise.all([go(bPage([lot, base])), go(bPage([lot, base]))]);
  assert.deepEqual(both.map((r) => r.skipped ?? "klar").sort(), ["klar", "last"]);
  t += MIN;
  await go(bPage([lot, base]));
  assert.equal(sent.length, 1);
  assert.deepEqual(readdirSync(dir), ["blocket.json"]);
  // Ett kvarglömt lås tas över när tiden gått ut.
  writeFileSync(join(dir, "blocket.json.lock"), JSON.stringify({ token: "gammal", expires: t + 1000 }));
  assert.equal((await go(bPage([base]))).skipped, "last");
  t += 2000;
  assert.equal((await go(bPage([base]))).skipped, undefined);
});

test("Lagringen fallerar före utskick: ingen notis, och nästa körning skickar den", async () => {
  const r = rig("blocket");
  await r.run(bPage([base]));
  r.t += MIN;
  const { save } = r.store;
  r.store.save = async () => { throw new Error("D1 nere"); };
  await assert.rejects(r.run(bPage([lot, base])), /D1 nere/);
  assert.equal(r.sent.length, 0);
  r.store.save = save;
  await r.run(bPage([lot, base]));
  assert.equal(r.sent.length, 1);
});

test("Utskick: krasch eller timeout ger osäker leverans utan omsändning, för gammalt skickas inte", async () => {
  const at = new Date(T0).toISOString();
  const item = (id, o) => ({ id, source: "blocket", key: "blocket:1", status: "vantar", attempts: 0, created_at: at, expires_at: new Date(T0 + MIN).toISOString(), message: { title: id }, ...o });
  const store = memoryStore({ ...emptyState(), outbox: [item("krasch", { status: "skickas" }), item("timeout"), item("nej"), item("ok"), item("gammal", { expires_at: at })] });
  const sent = [];
  const send = async (m) => {
    sent.push(m.title);
    if (m.title === "timeout") throw new Error("timeout");
    if (m.title === "nej") throw Object.assign(new Error("400"), { rejected: true });
    return true;
  };
  const on = { mode: () => "live", enabled: () => true, now: () => T0 };
  assert.deepEqual(await deliver(store, send, on), { sent: 1, uncertain: 2, failed: 1, stopped: 0, expired: 1 });
  assert.deepEqual((await store.load()).outbox.map((o) => o.status), ["osaker", "osaker", "misslyckad", "skickad", "utgangen"]);
  await deliver(store, send, on);
  assert.deepEqual(sent, ["timeout", "nej", "ok"]);
});

test("Notisbeslut: tak, timtak, av och nolltak redovisas med skäl", () => {
  const row = step(emptyState(), "blocket", bPage([lot]), T0).state.rows["blocket:12"];
  const on = { mode: "live", enabled: true, now: T0 };
  const d = (o, r = {}) => alertDecision({ ...row, origin: "live", ...r }, { ...on, ...o }).blocked;
  assert.deepEqual(d({}), []);
  assert.deepEqual(d({ enabled: false }), ["notiser_av"]);
  assert.deepEqual(d({ ceilingKr: 0 }), ["tak_noll"]);
  assert.deepEqual(d({ ceilingKr: "abc" }), ["tak_noll"]);
  assert.deepEqual(d({ ceilingKr: 349 }), ["over_tak"]);
  assert.deepEqual(d({}, { origin: "baseline" }), ["baslinje"]);
  assert.deepEqual(d({}, { label: "rakna" }), ["redan_markt"]);
  assert.deepEqual(d({ outbox: Array.from({ length: 5 }, () => ({ source: "blocket", created_at: new Date(T0 - MIN).toISOString() })) }), ["timtak"]);
  assert.deepEqual(d({ outbox: Array.from({ length: 5 }, () => ({ source: "vinted", created_at: new Date(T0).toISOString() })) }), []);
  assert.deepEqual(alertDecision(row).send, false);
});

test("HTML i rubriken textkodas i Telegram och på kortet, och länken går bara till källan", () => {
  const title = 'Schleich 6 hästar <img src=x onerror=alert(1)> & "ryttare"';
  const row = step(emptyState(), "vinted", vPage([{ id: "77", title, price: "72.02", fee: "83.12" }]), T0).state.rows["vinted:77"];
  assert.equal(row.title, title);
  const m = alertMessage(row);
  assert.deepEqual([m.title, m.click], ["🔎 Vinted · 72 kr", "https://www.vinted.se/items/77"]);
  assert.match(m.message, /83 kr inkl\. avgift \+ okänd frakt · Upptäckt 19\.00$/);
  assert.match(telegramMessage(m, 1).body.text, /&lt;img src=x onerror=alert\(1\)&gt; &amp;/);
  const html = previewHtml([row]);
  assert.ok(!html.includes("<img") && html.includes("&lt;img"));
});

// ---------- Import och manuella kort ----------
test("Import av JSON: eget format och prototypernas fältnamn, allt annat avvisas", () => {
  const m = meta(T0);
  const [a] = readRows("blocket", [{ id: "1", title: "Schleich 5 hästar", price: 150, location: "Testby", age: "4 min", shipping: false }], m).cards;
  assert.deepEqual([a.price_ore, a.area, a.shipping_available], [15000, "Testby", null]);
  assert.equal(readRows("vinted", [{ id: "2", title: "x", price_ore: 7202, incl_fee_ore: 8312 }], m).cards[0].incl_fee_ore, 8312);
  assert.equal(readRows("vinted", [], m).complete, false);
  assert.throws(() => readRows("vinted", [{ id: "2", title: "x", seller: "namn" }], m), /Okänt fält/);
  assert.throws(() => readRows("vinted", [{ id: "2", title: "x", price: "72" }], m), /hela kronor/);
  assert.throws(() => readRows("tradera", [], m), /Okänd källa/);
});

test("Manuellt kort: syns i kön, ger ingen händelse och blir inte ett nytt fynd när källan ser det", () => {
  let s = step(emptyState(), "blocket", bPage([base]), T0).state;
  const a = addManual(s, { url: "https://www.blocket.se/recommerce/forsale/item/12", title: "Schleich hästar från tips", price_ore: 35000 }, T0);
  assert.deepEqual([a.existed, a.row.origin, a.state.events.length, cardView(a.row).manual, queue(a.state).length], [false, "manual", 0, true, 1]);
  assert.equal(addManual(a.state, { url: "https://www.blocket.se/recommerce/forsale/item/12", title: "Annat" }).existed, true);
  const r = step(a.state, "blocket", bPage([lot, base]), T0 + MIN);
  assert.deepEqual([types(r), r.outbox.length], [["TITLE_CHANGED"], 0]);
  assert.equal(queue(addManual(s, { url: "https://www.vinted.se/items/5-x", title: "Tips" }, T0).state).length, 1);
  assert.throws(() => addManual(s, { url: "https://example.com/12", title: "x" }), /Blocket eller Vinted/);
});

// ---------- Demon och nätspärren ----------
test("Demon: baslinje, ny träff, prissänkning och omkörning utan dubbletter, för båda källorna", async () => {
  const log = console.log;
  console.log = () => {};
  const { runs, sent, file } = await demo(mkdtempSync(join(tmpdir(), "inkop-demo-"))).finally(() => (console.log = log));
  for (const source of ["blocket", "vinted"]) {
    const [first, second, again] = runs.filter((r) => r.source === source);
    assert.deepEqual([first.events.length, first.alerts], [0, 0]);
    assert.ok(second.events.some((e) => e.type === "NEW_TO_US") && second.events.some((e) => /DROP/.test(e.type)));
    assert.equal(second.alerts, 1);
    assert.deepEqual([again.events.length, again.changed, again.alerts], [0, 0, 0]);
  }
  assert.equal(sent.length, 2);
  assert.match(readFileSync(file, "utf8"), /Din bedömning: Relevant/);
});

test("Tolkarna och reglerna kan aldrig hämta från nätet själva", () => {
  for (const dir of ["../collector/", "../lib/external/"]) {
    const url = new URL(dir, import.meta.url);
    for (const f of readdirSync(url)) {
      const code = readFileSync(new URL(f, url), "utf8");
      assert.doesNotMatch(code, /\bfetch\(|playwright|node:(https?|net|tls|dns|child_process)|WebSocket|XMLHttpRequest/, f);
    }
  }
});

// ---------- Bild och svensk rubrik ----------
const IMG = "https://images1.vinted.net/t/03_00bce_7fXef942/310x430/a37f90cd.webp?s=c6d6b98a";

test("Vinted: kortets bild följer med, och en konstig bildadress stoppar inte kortet", () => {
  const img = (src) => parseVinted(vintedPage([{ id: "91", title: "Schleich", img: src }])).cards[0].image_url;
  assert.equal(img(IMG), IMG);
  for (const bad of ["https://example.invalid/a.jpg", "http://images1.vinted.net/t/a.webp", "https://images1.vinted.net.ond.example/t/a.webp", "https://images1.vinted.net/t/../x.webp", "https://images1.vinted.net/t/a.webp?s=x\"onerror", "javascript:alert(1)", ""]) {
    assert.equal(img(bad), null, bad);
    if (bad) assert.throws(() => card({ source: "vinted", image_url: bad }), undefined, bad);
  }
  assert.throws(() => card({ source: "blocket", image_url: IMG }));
});

test("Bildadressen fylls på en gång: ny signatur ger ingen skrivning och ingen händelse", () => {
  const v = (image_url) => card({ source: "vinted", external_id: "92", title: "Schleich hevoset", image_url });
  const first = compareCard(null, v(null), { origin: "shadow", now: T0 }).row;
  const filled = compareCard(first, v(IMG), { origin: "shadow", now: T0 });
  assert.deepEqual([filled.changed, filled.row.image_url, filled.events], [true, IMG, []]);
  assert.equal(compareCard(filled.row, v(`${IMG}ff`), { origin: "shadow", now: T0 }).changed, false);
  assert.equal(compareCard(filled.row, v(null), { origin: "shadow", now: T0 }).changed, false);
  const view = cardView(filled.row);
  assert.deepEqual([view.image, view.title_sv, view.title_lang, view.title], [IMG, "Schleich hästar", "finska", "Schleich hevoset"]);
});

test("Rubriker översätts till svenska, och svenska rubriker lämnas i fred", () => {
  const sv = (t) => inSwedish(t)?.title ?? null;
  for (const [from, to] of [
    ["schleich ponit", "Schleich ponnyer"],
    ["Zestaw schleich konie i dodatki, boks", "Set schleich hästar och tillbehör, box"],
    ["Figurki zwierzat", "Figurer djur"], // utan accenter
    ["Schleich koń czarno-biały", "Schleich häst svartvit"],
    ["Schleich jääkarhu emo ja poikanen", "Schleich isbjörn mamma och unge"],
    ["To schleicher figur helt ubrugt", "Två schleicher figur helt oanvänd"],
    ["Schleich føl", "Schleich föl"],
    ["Hevonen okantsana 13773", "Häst okantsana 13773"],
  ]) assert.equal(sv(from), to);
  for (const t of ["Schleich hästar", "Sto med föl i hage", "Schleich föl", "Set från Schleich", "Schleich Horse Club 42112", "Rambo ja erika", "6 st hästar!", "", "Schleich höns, får och getter"]) assert.equal(sv(t), null, t);
});

test("Blocket: bild i telefonstorlek, och 'Kan skickas' bredvid en ikon men aldrig ur rubriken", () => {
  const at = (size) => `https://images.blocketcdn.se/dynamic/${size}/item/95/24c146cf-51c8-4ff6-bc1a-8bf6c4b37c51`;
  const one = (o) => parseBlocket(blocketPage([{ id: "95", title: "Schleich", ...o }])).cards[0];
  assert.deepEqual([one({ img: at("default") }).image_url, one({ img: at("480w") }).image_url], [at("480w"), at("480w")]);
  for (const img of ["https://example.invalid/a.jpg", at("default").replace(".se/", ".se.ond.example/"), `${at("default")}"x`]) assert.equal(one({ img }).image_url, null);
  assert.equal(one({}).shipping_available, true);
  assert.equal(one({ ship: false, title: "Kan skickas" }).shipping_available, null);
  const v = cardView(compareCard(null, card({ external_id: "95", image_url: at("480w"), area: "Testby", shipping_available: true }), { origin: "shadow", now: T0 }).row);
  assert.deepEqual([v.image, v.area, v.cost_text], [at("480w"), "Testby", "kan skickas, okänd frakt"]);
});
