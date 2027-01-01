// Försöket med partiurval (arbetsorder 02): urval B, likvärdigheten för A, lagring,
// blind granskning och att bevakningens notiser är oförändrade. Alla exempel är påhittade.
import { test } from "node:test";
import assert from "node:assert/strict";
import { register } from "node:module";
import { scoutAlert, classify, inControlSample, priceInfo, readText } from "../lib/lotscout.js";
import { LOT, countFigures, isLot, toLot } from "../lib/lots.js";
import { getNiche } from "../lib/niches.js";
import { WATCH_NICHES, candidateReason, candidates } from "../worker/src/watch.js";
import { scoutPreview } from "../lib/scoutpreview.js";
import { PREVIEW_DAILY_MAX, recordPage, scout, SCOUT_DAILY_MAX, scoutPoll, scoutRow } from "../worker/src/scout.js";
import { handleData } from "../worker/src/data.js";
import { fakeD1 } from "./helpers/fake-d1.js";

const hit = (o) => ({ id: 760000001, shortDescription: "", itemType: "Auction", buyItNowPrice: 0, maxBid: 0, nextBid: 50, bidCount: 0, endDate: "2026-12-30T20:00:00+01:00", ...o });
const counts = (c) => Object.fromEntries(Object.entries(c.counts).filter(([, v]) => v != null));

// ---------- Tabellen i arbetsordern ----------
test("B: fem grimmor = enbart tillbehör, inga hästar härleds", () => {
  const c = classify(hit({ shortDescription: "Schleich, fem grimmor i olika färger" }));
  assert.equal(c.group, "tillbehor");
  assert.deepEqual(counts(c), { accessories: 5 });
  assert.equal(c.counts.horses, null);
});

test("B: mina Schleichhästar säljs tillsammans (ren auktion) = möjligt parti, okänt antal", () => {
  const item = hit({ shortDescription: "Mina Schleichhästar säljs tillsammans", itemType: "Auction" });
  const c = classify(item);
  assert.equal(c.group, "parti");
  assert.ok(c.reasons.includes("antal_okant"));
  assert.equal(c.counts.horses, null);
  assert.equal(priceInfo(item).format, "auktion");
});

test("B: 8 hästar med sadlar och grimmor = möjligt parti, 8 hästar (ingen global tillbehörsspärr)", () => {
  const c = classify(hit({ shortDescription: "8 hästar med sadlar och grimmor" }));
  assert.equal(c.group, "parti");
  assert.equal(c.counts.horses, 8);
  assert.ok(c.reasons.includes("med_tillbehor"));
});

test("B: 12 delar, hästar, föl och staket = möjligt parti, 12 delar, okänt hästantal", () => {
  const c = classify(hit({ shortDescription: "12 delar, hästar, föl och staket" }));
  assert.equal(c.group, "parti");
  assert.equal(c.counts.parts, 12);
  assert.equal(c.counts.horses, null);
  assert.equal(c.ambiguous, true);
});

test("B: Schleich sto 13999 = enstaka produkt med modellnummer (numret är inget antal)", () => {
  const c = classify(hit({ shortDescription: "Schleich sto 13999" }));
  assert.equal(c.group, "enstaka");
  assert.deepEqual(c.model_numbers, ["13999"]);
  assert.deepEqual(counts(c), {});
});

test("B: ryttarpaket med 4 ryttare = möjligt parti, 4 ryttare", () => {
  const c = classify(hit({ shortDescription: "Ryttarpaket med 4 ryttare" }));
  assert.equal(c.group, "parti");
  assert.equal(c.counts.riders, 4);
  assert.equal(c.counts.horses, null);
});

test("B: stall med otydligt innehåll = granska, inga påhittade hästar", () => {
  const c = classify(hit({ shortDescription: "Schleich stall med tillbehör, se bilderna" }));
  assert.equal(c.group, "oklart");
  assert.equal(c.counts.horses, null);
});

test("Samma annons två gånger med ändrat bud: en rad, budet uppdaterat, första sedd kvar", async () => {
  const db = fakeD1();
  const mem = new Map();
  const t0 = Date.parse("2026-12-22T10:00:00Z");
  const first = hit({ id: 761000001, shortDescription: "Schleich 6 st hästar", nextBid: 100 });
  await recordPage(db, [first], { now: t0, mem });
  const again = await recordPage(db, [first], { now: t0 + 30_000, mem }); // oförändrad: skickas inte ens
  assert.equal(again.sent, 0);
  await recordPage(db, [{ ...first, bidCount: 2, maxBid: 140, hasBids: true }], { now: t0 + 60_000, mem });
  const rows = db.sqlite.prepare("SELECT * FROM scout_hits").all();
  assert.equal(rows.length, 1);
  assert.deepEqual([rows[0].price_kind, rows[0].price, rows[0].bids], ["bud", 140, 2]);
  assert.equal(rows[0].first_seen, "2026-12-22T10:00:00.000Z");
  assert.equal(rows[0].changed_at, "2026-12-22T10:01:00.000Z");
  // Ny bevakningsinstans (tomt minne): samma data skrivs inte om – inga nya rader eller ändringar.
  await recordPage(db, [{ ...first, bidCount: 2, maxBid: 140, hasBids: true }], { now: t0 + 90_000, mem: new Map() });
  assert.equal(db.sqlite.prepare("SELECT changed_at FROM scout_hits").get().changed_at, "2026-12-22T10:01:00.000Z");
});

// ---------- Fler regler ----------
test("B: modellnummer, årtal, priser och mått är aldrig antal", () => {
  const c = classify(hit({ shortDescription: "Schleich häst 13279 från 2003, 99 kr, 12 cm" }));
  assert.deepEqual(counts(c), {});
  assert.equal(c.group, "enstaka");
  assert.equal(readText("Schleich paket 10 st hästar 199 kr").counts.horses, 10);
  assert.equal(readText("Schleich hästar 2 st").counts.horses, 2); // antalet efter ordet
});

test("B: jämförelser och andra märken sorteras bort, blandade märken behålls", () => {
  assert.equal(classify(hit({ shortDescription: "Fin häst från Breyer. Kvalitetsmärke som Schleich." })).group, "irrelevant");
  assert.equal(classify(hit({ shortDescription: "13 äkta Bullyland hästar (Som Schleich)" })).group, "irrelevant");
  const mixed = classify(hit({ shortDescription: "3 st samlarfigurer hästar – 2x Schleich + Safari Ltd" }));
  assert.equal(mixed.group, "parti");
  assert.ok(mixed.reasons.includes("blandade_marken"));
  assert.equal(classify(hit({ shortDescription: "Lucky Luke Schleich figurer 5 st" })).group, "irrelevant");
});

test("B: en figur eller ett set är enstaka; figurer utan hästar är oklart", () => {
  assert.equal(classify(hit({ shortDescription: "Schleich häst med sadel" })).group, "enstaka");
  assert.equal(classify(hit({ shortDescription: "Schleich häst med ryttare 42514" })).group, "enstaka"); // modellnummer = ett set
  assert.equal(classify(hit({ shortDescription: "Schleich 1 ryttare" })).group, "enstaka");
  const figs = classify(hit({ shortDescription: "Schleich figurer 11 st" }));
  assert.deepEqual([figs.group, figs.counts.figures, figs.ambiguous], ["oklart", 11, true]);
  assert.equal(classify(hit({ shortDescription: "Schleich 5st grimmor" })).group, "tillbehor");
});

test("B: ryttare utan antal fångas – ensamma ryttare, ryttare med utrustning, hästar med ryttare", () => {
  const B = (t) => classify(hit({ shortDescription: t }));
  const selected = (c) => ["parti", "oklart"].includes(c.group);
  // Tydliga partier: plural eller paket, utan antal.
  for (const t of ["Schleich hästar och ryttare", "Schleich hästar med ryttare och sadlar", "Schleich ryttarfigurer", "Schleich ryttare och ryttarinnor", "Schleich ryttarpaket med tillbehör", "Schleich Horse Club ryttare och hästar"]) {
    const c = B(t);
    assert.equal(c.group, "parti", t);
    assert.equal(c.counts.horses ?? c.counts.riders ?? null, null, `${t}: inget antal hittas på`);
  }
  // Tvetydigt (ryttare = singular och plural, häst med ryttare = set eller två figurer): oklart, aldrig bortsorterat.
  const cases = {
    "Schleich ryttare": "ryttare_antal_okant",
    "Schleich ryttare med utrustning": "ryttare_med_utrustning",
    "Schleich ryttare med sadel och träns": "ryttare_med_utrustning",
    "Schleich häst med ryttare": "hast_och_ryttare",
    "Schleich häst och ryttare": "hast_och_ryttare",
    "Schleich ryttarinna med häst": "hast_och_ryttare",
  };
  for (const [t, reason] of Object.entries(cases)) {
    const c = B(t);
    assert.deepEqual([c.group, c.reasons.includes(reason)], ["oklart", true], t);
    assert.ok(selected(c));
    assert.equal(c.counts.riders, null, `${t}: antal ryttare är okänt`);
  }
});

test("Saknade fält: inget kastar, okänt blir null", () => {
  const c = classify({});
  assert.equal(c.group, "irrelevant");
  assert.deepEqual(priceInfo({}), { format: "okand", price_kind: null, price: null, buy_now: null, bids: 0 });
  assert.equal(scoutRow({ shortDescription: "Schleich 4 hästar" }), null); // utan id: ingen rad
  const row = scoutRow({ id: 761000009 });
  assert.equal(row.format, "okand");
  assert.equal(row.horses, null);
});

// ---------- Annonsform och pris ----------
test("Pris: ren auktion, auktion med Köp nu och fast pris hålls isär – bud är aldrig slutpris", () => {
  assert.deepEqual(priceInfo(hit({ itemType: "Auction", nextBid: 50 })), { format: "auktion", price_kind: "utrop", price: 50, buy_now: null, bids: 0 });
  assert.deepEqual(priceInfo(hit({ itemType: "Auction", bidCount: 3, maxBid: 120, nextBid: 130 })), { format: "auktion", price_kind: "bud", price: 120, buy_now: null, bids: 3 });
  assert.deepEqual(priceInfo(hit({ itemType: "AuctionWithBuyItNow", nextBid: 100, buyItNowPrice: 400 })), { format: "auktion_kop_nu", price_kind: "utrop", price: 100, buy_now: 400, bids: 0 });
  assert.deepEqual(priceInfo(hit({ itemType: "PureBuyItNow", buyItNowPrice: 299, nextBid: 0 })), { format: "fast_pris", price_kind: "fast", price: 299, buy_now: 299, bids: 0 });
  // Utan itemType: härleds som bevakningen gör.
  assert.equal(priceInfo({ buyItNowPrice: 300, nextBid: 100 }).format, "auktion_kop_nu");
  assert.equal(priceInfo({ buyItNowPrice: 300 }).format, "fast_pris");
});

// ---------- Urval A = dagens kod ----------
// Kopia av candidates() före ändringen, för att visa att urvalet är oförändrat.
function candidatesBefore(items, seen, niches = WATCH_NICHES) {
  const out = [];
  for (const item of items ?? []) {
    const id = String(item.id);
    if (seen.has(id)) continue;
    const title = String(item.shortDescription ?? "");
    for (const nicheId of niches) {
      const niche = getNiche(nicheId);
      if (!isLot(title, niche) || !countFigures(title)) continue;
      const lot = toLot(item, false, niche);
      if (lot.price_kind === "köp nu" || lot.buy_now) out.push({ lot, niche: nicheId });
      break;
    }
  }
  return out;
}

const CORPUS = [
  "Schleich paket 10 st hästar", "Schleich 5st grimmor", "Schleich hästar 2 st", "Mina Schleichhästar säljs tillsammans",
  "Schleich sto 13999", "Smurfar 20 st", "Schleich paket blandat", "8 hästar med sadlar och grimmor", "Schleich stall 4 st",
  "Schleich 26 st hästar, ryttare och stalltillbehör", "Breyer 5 st hästar som Schleich", "Schleich Bayala 6 st", "", "Schleich samling 15 djur",
];
const TYPES = [
  { itemType: "PureBuyItNow", buyItNowPrice: 200 },
  { itemType: "Auction", buyItNowPrice: 0, nextBid: 50 },
  { itemType: "AuctionWithBuyItNow", buyItNowPrice: 400, nextBid: 100 },
  { itemType: "Auction", buyItNowPrice: 0, bidCount: 2, maxBid: 80, nextBid: 90 },
  {},
];

test("A: candidates() ger exakt samma urval som före ändringen (regression över titlar × annonsformer)", () => {
  const items = CORPUS.flatMap((t, i) => TYPES.map((ty, j) => ({ id: 1000 + i * 10 + j, shortDescription: t, ...ty })));
  for (const seen of [new Set(), new Set(["1000", "1012", "1101"])]) {
    assert.deepEqual(candidates(items, seen), candidatesBefore(items, seen));
  }
  // candidateReason är samma beslut per annons, med orsakskod.
  for (const it of items) assert.equal(candidateReason(it).ok, candidatesBefore([it], new Set()).length === 1);
});

test("A: orsakskoder", () => {
  const r = (t, ty = TYPES[0]) => candidateReason({ id: 1, shortDescription: t, ...ty }).reason;
  assert.equal(r("Schleich paket 10 st hästar"), "kandidat");
  assert.equal(r("Schleich paket 10 st hästar", TYPES[1]), "ej_kop_nu");
  assert.equal(r("Schleich paket blandat"), "inget_antal");
  assert.equal(r("Schleich sto 13999"), "ej_partiord");
  assert.equal(r("Schleich stall 4 st"), "exkluderad");
  assert.equal(r("Smurfar 20 st"), "ej_nisch");
  assert.ok(LOT.test("10 st")); // exporterad, oförändrad
});

// ---------- Flagga, fel och tidsgräns ----------
test("Flaggan av: ingenting körs och databasen rörs inte", async () => {
  const db = { prepare: () => assert.fail("rörd"), batch: () => assert.fail("rörd") };
  for (const env of [{ DB: db }, { DB: db, LOT_SCOUT: "0" }, { DB: db, LOT_SCOUT: "" }]) {
    assert.equal(await scoutPoll(env, [hit({})], new Set(), {}), null);
  }
});

test("Fel i testflödet: kastar inte, räknas i stats, söksvar och sedda annonser är orörda", async () => {
  const items = [hit({ id: 762000001, shortDescription: "Schleich 6 st hästar" })];
  const snapshot = JSON.stringify(items);
  const seen = new Set(["1"]);
  const broken = { prepare: () => ({ bind: () => ({ all: async () => { throw new Error("D1 nere"); } }) }), batch: async () => { throw new Error("D1 nere"); } };
  const state = {};
  const stats = await scoutPoll({ DB: broken, LOT_SCOUT: "1" }, items, seen, state);
  assert.equal(stats.errors, 1);
  assert.match(stats.last_error.message, /D1 nere/);
  assert.equal(JSON.stringify(items), snapshot);
  assert.deepEqual([...seen], ["1"]);
  // Hänger databasen avbryts försöket efter tidsgränsen – bevakningen fortsätter.
  const hanging = { prepare: () => ({ bind: () => ({ all: () => new Promise(() => {}) }) }), batch: () => new Promise(() => {}) };
  const t = Date.now();
  const s2 = await scoutPoll({ DB: hanging, LOT_SCOUT: "1" }, items, seen, {}, { timeoutMs: 50 });
  assert.ok(Date.now() - t < 1000);
  assert.match(s2.last_error.message, /tidsgräns/);
});

test("Hel sida med bara nya annonser räknas (fler kan ha lagts ut än sidan rymmer)", async () => {
  const db = fakeD1();
  const state = {};
  const page = Array.from({ length: 3 }, (_, i) => hit({ id: 763000001 + i, shortDescription: "Schleich häst" }));
  await scoutPoll({ DB: db, LOT_SCOUT: "1" }, page, new Set(), state);
  await scoutPoll({ DB: db, LOT_SCOUT: "1" }, page, new Set(page.map((p) => String(p.id))), state);
  assert.deepEqual([state.stats.polls, state.stats.full_new_pages, state.stats.max_new], [2, 1, 3]);
});

test("Skrivspärrar: eget dygnstak och dygnsbudgeten pausar försöket, skrivningar räknas i usage", async () => {
  const db = fakeD1();
  const env = { DB: db, LOT_SCOUT: "1" };
  const now = Date.parse("2026-12-21T10:00:00Z");
  const page = Array.from({ length: 4 }, (_, i) => hit({ id: 766000001 + i, shortDescription: "Schleich 3 st hästar" }));
  const state = {};
  await scoutPoll(env, page, new Set(), state, { now });
  const usage = Object.fromEntries(db.sqlite.prepare("SELECT api, count FROM usage WHERE day = '2026-12-21'").all().map((r) => [r.api, r.count]));
  assert.deepEqual([usage.d1_rows, usage.d1_rows_scout], [4, 4]);
  // Eget tak: nått → inga fler skrivningar i dag, nästa dygn börjar om.
  state.written = SCOUT_DAILY_MAX;
  const more = [hit({ id: 766000010, shortDescription: "Schleich 5 st hästar" })];
  const s1 = await scoutPoll(env, more, new Set(), state, { now: now + 1000 });
  assert.match(s1.paused, /dygnstaket/);
  assert.equal(db.sqlite.prepare("SELECT COUNT(*) AS n FROM scout_hits").get().n, 4);
  const s2 = await scoutPoll(env, more, new Set(), state, { now: now + 864e5 });
  assert.equal(s2.paused, null);
  assert.equal(db.sqlite.prepare("SELECT COUNT(*) AS n FROM scout_hits").get().n, 5);
  // Dygnsbudgeten (samma som data.js) slut → pausat.
  const s3 = await scoutPoll({ ...env, DAILY_WRITE_BUDGET: "3" }, [hit({ id: 766000011, shortDescription: "Schleich 2 st hästar" })], new Set(), {}, { now });
  assert.match(s3.paused, /skrivbudget/);
  assert.equal(db.sqlite.prepare("SELECT COUNT(*) AS n FROM scout_hits WHERE id = 766000011").get().n, 0);
});

// ---------- Granskning ----------
test("Granskning: blind tills du märkt, ingen slump i kön, felaktig märkning avvisas", async () => {
  const db = fakeD1();
  const env = { DB: db, LOT_SCOUT: "1" };
  const ids = [764000001, 764000002, 764000003];
  // Hitta en irrelevant annons som hamnar i kontrollurvalet.
  let ctrl = 765000000;
  while (!inControlSample(ctrl)) ctrl++;
  await recordPage(db, [
    hit({ id: ids[0], shortDescription: "Mina Schleichhästar säljs tillsammans" }), // B
    hit({ id: ids[1], shortDescription: "Schleich paket 10 st hästar", itemType: "PureBuyItNow", buyItNowPrice: 200 }), // A och B
    hit({ id: ids[2], shortDescription: "Schleich häst" }), // enstaka – inte med (om inte kontroll)
    hit({ id: ctrl, shortDescription: "Lego 3 st" }), // kontrollurval
  ]);
  const list = await scout(env, { op: "scout_list" });
  const listed = list.rows.map((r) => r.id).sort();
  assert.ok(listed.includes(ids[0]) && listed.includes(ids[1]) && !listed.includes(ctrl));
  assert.equal(listed.includes(ids[2]), false);
  const blind = list.rows.find((r) => r.id === ids[1]);
  assert.equal(blind.a_hit, undefined);
  assert.equal(blind.b_group, undefined);
  assert.equal(blind.url, `https://www.tradera.com/item/${ids[1]}`);
  assert.equal(blind.price_meaning, "fast pris");
  // Kontrollurvalet syns inte före märkningen (varken på kontrollrader eller andra).
  for (const r of list.rows) assert.equal(r.control, undefined);
  await assert.rejects(scout(env, { op: "scout_label", id: ids[1], label: "köp" }), /relevant, irrelevant eller osäker/);
  // Nya namn (Relevant/Irrelevant/Osäker) sparas som de befintliga koderna; gamla koder fungerar.
  const { row } = await scout(env, { op: "scout_label", id: ids[1], label: "Relevant" });
  assert.deepEqual([row.label, row.a_hit, row.b_group, row.counts.horses, row.control], ["rakna", undefined, "parti", 10, false]);
  db.sqlite.prepare("UPDATE scout_hits SET control = 1 WHERE id = ?").run(ctrl); // historisk kontroll
  assert.equal((await scout(env, { op: "scout_label", id: ctrl, label: "osäker" })).row.label, "oklar");
  assert.equal((await scout(env, { op: "scout_label", id: ctrl, label: "ointressant" })).row.control, true);
  const status = await scout(env, { op: "scout_status" });
  assert.equal(status.enabled, true);
  assert.equal(status.hits, 4);
  const marked = await scout(env, { op: "scout_list", filter: "labeled" });
  assert.ok(marked.rows.some(r => r.id === ctrl && r.label === "ointressant"));
  const report = await scout(env, { op: "scout_report" });
  const n = (urval) => report.overlap.filter((r) => r.urval === urval).reduce((s, r) => s + r.n, 0);
  assert.deepEqual([n("båda"), n("bara_A"), n("bara_B"), n("ingen")], [0, 0, 2, 2]);
  assert.equal(report.labels.length, 2);
  // Uppföljningen: kandidater per annonsform och relevanta per urval.
  const ff = Object.fromEntries(report.followup.per_format.map((f) => [f.format, f]));
  assert.deepEqual([ff.fast_pris.a, ff.fast_pris.b, ff.fast_pris.both], [0, 1, 0]);
  assert.deepEqual([ff.auktion.a, ff.auktion.b], [0, 1]);
  assert.deepEqual(report.followup.relevant, { only_b: 1, only_a: 0, both: 0, control: 0 });
});

test("Granskningslistan: sidindelning med markör, äldst först, inga rader hoppas över när du märker", async () => {
  const db = fakeD1();
  const env = { DB: db, LOT_SCOUT: "1" };
  const t0 = Date.parse("2026-12-01T00:00:00Z");
  // 7 möjliga partier, en per timme.
  for (let i = 0; i < 7; i++) await recordPage(db, [hit({ id: 767000001 + i, shortDescription: "Schleich 4 st hästar" })], { now: t0 + i * 36e5 });
  const all = [];
  let next = null;
  do {
    const r = await scout(env, { op: "scout_list", order: "oldest", limit: 3, after: next });
    if (!next) assert.equal(r.total, 7);
    all.push(...r.rows.map((x) => x.id));
    // Märk första raden på varje sida medan vi bläddrar: markören tappar inga rader.
    if (r.rows[0]) await scout(env, { op: "scout_label", id: r.rows[0].id, label: "irrelevant" });
    next = r.next;
  } while (next);
  assert.deepEqual(all, Array.from({ length: 7 }, (_, i) => 767000001 + i));
  // Nyast först är standard.
  const newest = await scout(env, { op: "scout_list", filter: "all", limit: 2 });
  assert.deepEqual(newest.rows.map((x) => x.id), [767000007, 767000006]);
  assert.equal(newest.order, "newest");
  // Kvar att granska: 7 - 3 märkta.
  assert.equal((await scout(env, { op: "scout_list", order: "oldest", limit: 200 })).total, 4);
});

test("Uppföljning: överfulla sidor räknas per dygn, relevanta som bara B hittade", async () => {
  const db = fakeD1();
  const env = { DB: db, LOT_SCOUT: "1" };
  const now = Date.parse("2026-12-21T10:00:00Z");
  const page = [hit({ id: 768000001, shortDescription: "Schleich ryttare" }), hit({ id: 768000002, shortDescription: "Schleich häst 13773" })];
  await scoutPoll(env, page, new Set(), {}, { now }); // hela sidan ny → räknas
  await scoutPoll(env, page, new Set(page.map((p) => String(p.id))), {}, { now: now + 30e3 }); // inget nytt
  await scout(env, { op: "scout_label", id: 768000001, label: "relevant" });
  const rep = await scout(env, { op: "scout_report" });
  assert.equal(rep.followup.overflow_pages, 1);
  assert.deepEqual(rep.overflow.map((r) => ({ ...r })), [{ day: "2026-12-21", pages: 1 }]);
  assert.equal(rep.followup.relevant.only_b, 1);
  assert.deepEqual(rep.followup.labeled, { total: 1, relevant: 1 });
});

test("Kontrollurvalet är reproducerbart och ungefär 5 %", () => {
  let k = 0;
  for (let id = 1; id <= 4000; id++) if (inControlSample(id)) k++;
  assert.ok(k > 120 && k < 280, String(k));
  assert.equal(inControlSample(777), inControlSample(777));
});

// ---------- Bevakningen med fejkad transport ----------
const STUB = new URL("./helpers/cf-workers-stub.mjs", import.meta.url).href;
register(
  "data:text/javascript," +
    encodeURIComponent(`export async function resolve(s, c, next) { return s === "cloudflare:workers" ? { url: ${JSON.stringify(STUB)}, shortCircuit: true } : next(s, c); }`),
);

function fakeStorage(init) {
  const m = new Map(Object.entries(init));
  let alarm = null;
  return {
    get: async (k) => (Array.isArray(k) ? new Map(k.map((x) => [x, m.get(x)])) : m.get(k)),
    put: async (k, v) => (typeof k === "object" ? Object.entries(k).forEach(([a, b]) => m.set(a, b)) : m.set(k, v)),
    delete: async (k) => m.delete(k),
    getAlarm: async () => alarm,
    setAlarm: async (t) => (alarm = t),
    map: m,
  };
}

async function runWatcher(envExtra) {
  const { Watcher } = await import("../worker/src/watcher.js");
  process.env.TRADERA_APP_ID = "1";
  process.env.TRADERA_APP_KEY = "test";
  const page = [
    { id: 766000005, shortDescription: "Schleich paket 10 st hästar", itemType: "PureBuyItNow", buyItNowPrice: 200, itemUrl: "https://www.tradera.com/item/766000005", thumbnailLink: "" },
    { id: 766000004, shortDescription: "Mina Schleichhästar säljs tillsammans", itemType: "Auction", nextBid: 300 },
    { id: 766000003, shortDescription: "Schleich 5st grimmor", itemType: "PureBuyItNow", buyItNowPrice: 60 },
    { id: 766000002, shortDescription: "Schleich sto 13999", itemType: "PureBuyItNow", buyItNowPrice: 80 },
  ];
  const sent = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, init = {}) => {
    const u = String(url);
    const reply = (obj) => new Response(JSON.stringify(obj), { status: 200, headers: { "Content-Type": "application/json" } });
    if (u.includes("/v4/search/advanced")) return reply({ items: page, totalNumberOfItems: page.length });
    if (u.includes("api.telegram.org")) {
      sent.push(JSON.parse(init.body));
      return reply({ ok: true, result: {} });
    }
    throw new Error(`oväntat anrop ${u}`);
  };
  try {
    const storage = fakeStorage({ initialized: true, order_by: "StartDateDescending", order_check: 2, seen: [], telegram_chat: { id: 42, name: "test" } });
    const w = new Watcher({ storage }, { APP_URL: "https://app.test", APP_TOKEN: "t", TELEGRAM_BOT_TOKEN: "bot", NTFY_TOPIC: "x", ...envExtra });
    await w.poll();
    await w.poll(); // ingen dubbelnotis
    const stats = { ...storage.map.get("stats") };
    delete stats.last_poll;
    if (stats.last_deal) stats.last_deal = { ...stats.last_deal, at: "(tid)" };
    return { sent, seen: storage.map.get("seen"), stats, scout: w.scoutState?.stats ?? null };
  } finally {
    globalThis.fetch = realFetch;
  }
}

test("Endast Inköparen larmar, en gång per id även vid D1-fel", async () => {
  const off = await runWatcher({});
  assert.equal(off.sent.length, 0);
  assert.equal(off.scout, null);
  const db = fakeD1();
  const on = await runWatcher({ LOT_SCOUT: "1", NOTICE_MODE: "live", DB: db });
  const broken = await runWatcher({ LOT_SCOUT: "1", NOTICE_MODE: "live", DB: { prepare() { throw new Error("D1 nere"); } } });
  assert.equal(on.sent.length, 1);
  assert.match(on.sent[0].text, /10 st hästar/);
  assert.equal(on.sent[0].chat_id, 42);
  assert.deepEqual(broken.sent, on.sent);
  assert.deepEqual(off.seen, on.seen);
  assert.equal(on.scout.errors, 0);
  assert.ok(broken.scout.errors > 0);
  assert.equal(db.sqlite.prepare("SELECT COUNT(*) AS n FROM scout_hits").get().n, 4);
});

test("Köp nu utan antal, även bland djur. Filtrera bort smurfar, tillbehör och rena auktioner", () => {
  const item = { id: 4321, shortDescription: "Stor samling Schleich djurfigurer", itemType: "PureBuyItNow", buyItNowPrice: 150 };
  assert.match(scoutAlert(item).title, /150 kr/);
  assert.equal(scoutAlert(item, 149), null);
  assert.equal(scoutAlert({ ...item, endDate: "2020-01-01" }), null);
  assert.equal(scoutAlert({ ...item, itemType: "Auction", buyItNowPrice: 0, nextBid: 100 }), null);
  assert.match(scoutAlert({ ...item, itemType: "AuctionWithBuyItNow", nextBid: 10 }).title, /150 kr/);
  for (const shortDescription of ["Schleich smurfar paket", "Schleich 5 st grimmor", "Schleich paket sadlar", "Samling hästar", "Schleich häst 13333"]) {
    assert.equal(scoutAlert({ ...item, shortDescription }), null, shortDescription);
  }
  assert.ok(scoutAlert({ ...item, shortDescription: "Schleich 6 hästar med sadlar och ryttare" }));
});

// ---------- Rubrik och bild ----------
test("Rubrik och bild: bara annonser i försöket, inget lagras, borttagna och fel skiljs åt", async () => {
  const db = fakeD1();
  const env = { DB: db, LOT_SCOUT: "1" };
  await recordPage(db, [1, 2, 3].map((i) => hit({ id: 767000000 + i, shortDescription: "Schleich 3 st hästar" })));
  const asked = [];
  const get = async (path) => {
    asked.push(path);
    if (path.endsWith("2")) throw new Error("Tradera 404: Not found");
    if (path.endsWith("3")) throw new Error("Tradera 500: fel");
    return { shortDescription: "Unik rubrik", thumbnailLink: "https://img/t.jpg", imageLinks: ["javascript:alert(1)"], endDate: "2020-01-01T00:00:00Z" };
  };
  const r = await scoutPreview([767000001, 767000002, 767000003, 999, 767000001, "x"], { get, reserve: (ids) => scout(env, { op: "scout_preview", ids }) });
  assert.deepEqual(asked.sort(), [1, 2, 3].map((i) => `/v4/items/76700000${i}`));
  assert.deepEqual(r.previews, [
    { id: 767000001, title: "Unik rubrik", image: "https://img/t.jpg", image_large: "https://img/t.jpg", ended: true },
    { id: 767000002, gone: true },
    { id: 767000003, error: true },
  ]);
  assert.equal(JSON.stringify(db.sqlite.prepare("SELECT * FROM scout_hits").all()).includes("Unik rubrik"), false);
  assert.equal(db.sqlite.prepare("SELECT count FROM usage WHERE api = 'scout_preview'").get().count, 3);
});

test("Rubrik och bild: dygnstaket överskrids aldrig, även vid samtidiga anrop, och börjar om nästa dygn", async () => {
  const db = fakeD1();
  const env = { DB: db, LOT_SCOUT: "1" };
  const now = Date.parse("2026-12-22T10:00:00Z");
  const ids = Array.from({ length: 10 }, (_, i) => 768000001 + i);
  await recordPage(db, ids.map((id) => hit({ id, shortDescription: "Schleich 3 st hästar" })));
  let calls = 0;
  const get = async () => (calls++, {});
  const run = (at) => scoutPreview(ids, { get, reserve: (l) => scout(env, { op: "scout_preview", ids: l }, at) });
  const all = await Promise.all(Array.from({ length: 60 }, () => run(now)));
  assert.equal(calls, PREVIEW_DAILY_MAX);
  assert.equal(all.filter((r) => r.capped).length, 10);
  assert.equal((await run(now + 864e5)).capped, false);
});

test("Senaste körning: bevakningens tid följer med bara när vyn ber om den, och fel stoppar inte vyn", async () => {
  const env = { DB: fakeD1(), LOT_SCOUT: "1" };
  let asked = 0;
  const ask = (body, status) => handleData(new Request("https://w/data/scout", { method: "POST", body: JSON.stringify({ op: "scout_status", ...body }) }), env, "/data/scout", { status }).then((r) => r.json());
  const ok = async () => (asked++, { paused: false, stats: { last_poll: "2026-12-22T07:19:00.000Z" } });
  assert.equal("last_poll" in (await ask({}, ok)), false);
  assert.equal(asked, 0);
  const r = await ask({ watcher: true }, ok);
  assert.deepEqual([r.ok, r.enabled, r.last_poll, r.paused], [true, true, "2026-12-22T07:19:00.000Z", false]);
  assert.equal((await ask({ watcher: true }, async () => null)).last_poll, null);
});
