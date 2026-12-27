// Gallringen i Inköparen: reglerna och urvalet. Påhittade annonser.
import { test } from "node:test";
import assert from "node:assert/strict";
import { fakeD1 } from "./helpers/fake-d1.js";
import { assess } from "../lib/external/assess.js";
import { KEEP_DAYS, externalAd, foundOf, gate, traderaAd } from "../lib/lotgate.js";
import { recordPage, scout } from "../worker/src/scout.js";

const NOW = Date.parse("2026-12-27T10:00:00Z");
const at = (h) => new Date(NOW - h * 3600_000).toISOString();
const row = (title, kr, extra = {}) => ({ source: "vinted", external_id: "1", title, first_seen: at(1), label: null, ...extra, data: JSON.stringify({ ...assess({ title }), price_ore: kr == null ? null : kr * 100, shipping_ore: null, ...extra.data }) });
const ext = (title, kr, extra = {}, found = null) => gate(externalAd(row(title, kr, extra), found), { now: NOW });
const hit = (x) => gate(traderaAd({ id: 1, first_seen: at(1), end_at: "2026-12-30T10:00:00Z", b_group: "parti", b_reasons: "hastar_plural", ...x }), { now: NOW });

test("Sex figurer är gränsen, och priset avgör prioriteten", () => {
  const good = ext("Schleich 12 hästar och 4 ryttare", 200);
  assert.deepEqual([good.prio, good.code, good.why[0]], ["A", "parti_plus", "16 figurer enligt annonstexten: 12 hästar, 4 ryttare."]);
  assert.match(good.price[0], /^Köp nu 200 kr: \+\d+ kr, ROI \d+ %\.$/);
  for (const t of ["Schleich 3 hästar", "Schleich häst", "Schleich 2 hästar och ryttare", "Schleich zestaw 2 koni"]) assert.equal(ext(t, 60).prio, null, t);
  assert.equal(ext("Schleich 5 hästar och 2 ryttare", null).prio, "B"); // pris saknas
  assert.deepEqual([ext("Schleich 8 hästar", 2000).prio, ext("Schleich 8 hästar", 2000).code], [null, "for_dyrt"]);
  assert.deepEqual([ext("Schleich 5 hästar", 20).prio, ext("Schleich 5 hästar", 20).code], ["C", "fa_men_lonsamt"]);
});

test("Okänt antal kvalificerar sig på andra tecken, med skälen synliga", () => {
  const lot = ext("Stort Schleich paket hästar", 300);
  assert.equal(lot.prio, "B");
  assert.match(lot.why[0], /Antalet är okänt.*hästar i plural.*paket.*priset 300 kr/);
  assert.match(lot.price[0], /Köp nu 300 kr.*minst \d+ hästar/);
  assert.equal(ext("Schleich hästar", 90).prio, "C");
  assert.equal(ext("Schleich", 60).prio, null);
  assert.equal(ext("Schleich", 400).prio, "C"); // bara märket, men priset tyder på fler
  assert.equal(ext("Schleich hästar", 9000).code, "for_dyrt");
});

test("Auktion och Köp nu bedöms var för sig: ett bud är aldrig ett slutpris", () => {
  const bid = hit({ format: "auktion", price_kind: "bud", price: 100, horses: 10, riders: 4 });
  assert.equal(bid.prio, "A");
  assert.match(bid.price[0], /^Bud nu 100 kr, inte slutpriset\. Går plus upp till \d+ kr, ROI 50 % upp till \d+ kr\.$/);
  assert.equal(bid.price.length, 1);
  const both = hit({ format: "auktion_kop_nu", price_kind: "utrop", price: 100, buy_now: 2000, horses: 10, riders: 4 });
  assert.equal(both.prio, "A");
  assert.match(both.price[0], /^Köp nu 2 000 kr: −/);
  assert.match(both.price[1], /^Utrop 100 kr, inte slutpriset/);
  // Mellan ROI 50 % och noll är auktionen bara B, fast samma belopp som Köp nu hade gett vinst.
  const edge = Number(/plus upp till (\d+) kr/.exec(bid.price[0])[1]);
  assert.equal(hit({ format: "auktion", price_kind: "bud", price: edge, horses: 10, riders: 4 }).prio, "B");
  assert.equal(hit({ format: "auktion", price_kind: "bud", price: edge + 400, horses: 10, riders: 4 }).prio, null);
});

test("Samma figurer i rubrik och beskrivning räknas en gång", () => {
  const g = hit({ price_kind: "fast", buy_now: 100, b_reasons: "partiord_utan_innehall", figures: 10, unspecified: 10, text_result: JSON.stringify({ counts: { horses: 8, foals: null, riders: null } }) });
  assert.match(g.why[0], /^10 figurer enligt annonstexten: 8 hästar, 2 övriga\./);
});

test("Dina antal går före Gemini, som går före texten och den lokala bilden", () => {
  const c = (horses, riders = 0) => ({ horses, foals: 0, riders, people: 0, unknown: 0 });
  const agent = { counts: c(9, 3) };
  assert.equal(foundOf({ lot: { agent, mine: { checked: true, counts: c(2) } } }).by, "du");
  assert.equal(foundOf({ lot: { agent, mine: null }, correction: c(1) }).by, "gemini");
  assert.equal(foundOf({}), null);
  const title = "Schleich hästar";
  assert.match(ext(title, 90, {}, { by: "gemini", counts: c(9, 3) }).why[0], /^12 figurer enligt Gemini/);
  assert.equal(ext(title, 90, {}, { by: "gemini", counts: c(9, 3) }).prio, "A");
  assert.equal(ext(title, 90, {}, { by: "du", counts: c(2) }).prio, null);
  assert.equal(ext(title, 90, {}, { by: "gemini", counts: { ...c(0), unknown: 9 } }).code, "inga_hastar");
  assert.equal(ext(title, 90, {}, foundOf({ image: { counts: c(9, 3) } })).prio, "B"); // den lokala räkningen ger aldrig A
});

test("Märkta, avslutade och gamla annonser är inte partier", () => {
  assert.equal(ext("Schleich 12 hästar", 100, { label: "ointressant" }).code, "markt");
  assert.equal(ext("Schleich 12 hästar", 100, { first_seen: at(24 * KEEP_DAYS + 1) }).code, "gammal");
  assert.equal(hit({ price_kind: "bud", price: 50, horses: 10, end_at: at(1) }).code, "avslutad");
  assert.equal(ext("12 hästar", 100).prio, "C"); // märket saknas i rubriken
});

test("Vyerna: Partier i ordningen A, B, C med bläddring, resten i Små och bortsorterade, och inget försvinner", async () => {
  const env = { DB: fakeD1(), LOT_SCOUT: "1" };
  const add = env.DB.sqlite.prepare("INSERT INTO scout_external (source, external_id, first_seen, changed_at, origin, tier, title, data) VALUES ('vinted', ?, ?, ?, 'live', ?, ?, ?)");
  const titles = [["Schleich hästar", 90], ["Schleich 12 hästar och 4 ryttare", 200], ["Schleich häst", 40], ["Stort Schleich paket hästar", 300], ["Schleich 10 hästar och 5 ryttare", 150], ["Kök", 10, "lag"]];
  titles.forEach(([title, kr, tier = "granska_forst"], i) => add.run(String(i + 1), at(i + 1), at(i + 1), tier, title, row(title, kr).data));
  await recordPage(env.DB, [{ id: 7, shortDescription: "Schleich 10 hästar och 4 ryttare", itemType: "Auction", nextBid: 100, bidCount: 0, endDate: "2026-12-30T20:00:00+01:00" }], NOW);
  const list = (body) => scout(env, { op: "scout_list", v: 2, source: "all", ...body }, NOW);
  const all = await list({ filter: "partier" });
  assert.deepEqual([all.total, all.prios], [5, { A: 3, B: 1, C: 1 }]);
  assert.deepEqual(all.rows.map((r) => r.gate.prio), ["A", "A", "A", "B", "C"]);
  assert.ok(all.rows.every((r) => r.gate.why.length));
  assert.deepEqual((await list({ filter: "sma" })).rows.map((r) => [r.key, r.gate.prio]), [["vinted:3", null]]);
  const pages = [];
  for (let after; ; ) {
    const p = await list({ filter: "partier", limit: 2, after });
    pages.push(...p.rows.map((r) => r.key));
    if (!(after = p.next)) break;
  }
  assert.deepEqual(pages, all.rows.map((r) => r.key));
  assert.deepEqual((await list({ filter: "partier", prio: "B" })).rows.map((r) => r.key), ["vinted:4"]);
  assert.deepEqual((await list({ filter: "partier", source: "tradera" })).rows.map((r) => r.key), ["tradera:7"]);
  // De gamla vyerna är som förut: utan skäl före din bedömning.
  assert.ok((await list({ filter: "open" })).rows.every((r) => r.gate === undefined));
});
