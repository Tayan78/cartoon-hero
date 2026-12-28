// Granskad, säljarkorten och paketbudet. Påhittade annonser och säljare.
import { test } from "node:test";
import assert from "node:assert/strict";
import { fakeD1 } from "./helpers/fake-d1.js";
import { assess } from "../lib/external/assess.js";
import { reviewOf } from "../lib/review.js";
import { addManual, compareCard } from "../lib/external/compare.js";
import { normalizeCard } from "../lib/external/contract.js";
import { parseVinted, sellerIds } from "../collector/vinted.js";
import { bids, summary } from "../public/bundle.js";
import { recordPage, scout, scoutRow } from "../worker/src/scout.js";
import { VINTED_URL, vintedPage } from "./fixtures/external/build.js";

const NOW = Date.parse("2026-12-28T10:00:00Z");
const at = (h) => new Date(NOW - h * 3600_000).toISOString();
const world = () => ({ DB: fakeD1(), LOT_SCOUT: "1" });
function vinted(env, id, title, kr, { seller = null, h = 1, source = "vinted", ...extra } = {}) {
  const d = assess({ source, title, price_ore: kr * 100, brand: "Schleich" });
  env.DB.sqlite.prepare("INSERT INTO scout_external (source, external_id, first_seen, changed_at, origin, tier, title, data, label) VALUES (?, ?, ?, ?, 'live', ?, ?, ?, ?)")
    .run(source, String(id), at(h), at(h), d.tier, title, JSON.stringify({ ...d, price_ore: kr == null ? null : kr * 100, seller_id: seller }), extra.label ?? null);
}
const hit = (env, x) => recordPage(env.DB, [{ id: 1, shortDescription: "Schleich hästar", itemType: "PureBuyItNow", buyItNowPrice: 200, endDate: "2027-01-05T10:00:00Z", ...x }], { now: NOW - 3600_000 });
const price = (env, id, kr) => env.DB.sqlite.prepare("UPDATE scout_external SET data = json_set(data, '$.price_ore', ?) WHERE external_id = ?").run(kr * 100, String(id));
const list = (env, o = {}) => scout(env, { v: 2, op: "scout_list", filter: "partier", sellers: true, ...o }, NOW);
const keys = async (env, o) => (await list(env, o)).rows.map((r) => r.key);
const review = (env, k, reviewed = true) => scout(env, { v: 2, op: "scout_review", keys: k, reviewed }, NOW);

test("Granskad döljer annonsen utan att röra märkningen, och går att visa och ångra", async () => {
  const env = world();
  vinted(env, 1, "Schleich hästar", 90);
  vinted(env, 2, "Schleich hästar", 90, { h: 2, label: "rakna" });
  await hit(env, { id: 7 });
  for (const filter of ["partier", "open"]) assert.ok((await keys(env, { filter })).includes("vinted:1"), filter);
  const before = (await scout(env, { v: 2, op: "scout_status" }, NOW)).to_review;
  assert.equal((await review(env, ["vinted:1", "vinted:2", "tradera:7"])).n, 3);
  for (const filter of ["partier", "open", "sma"]) assert.deepEqual(await keys(env, { filter }), [], filter);
  assert.equal((await scout(env, { v: 2, op: "scout_status" }, NOW)).to_review, before - 2);
  // Samtliga annonser går fortfarande att se, och Mina relevanta döljer aldrig något.
  assert.equal((await keys(env, { filter: "all" })).length, 3);
  assert.deepEqual(await keys(env, { filter: "relevanta" }), ["vinted:2"]);
  const shown = (await list(env, { reviewed: true })).rows;
  assert.deepEqual(shown.map((r) => [r.key, r.review.hidden, r.label]), [["tradera:7", true, null], ["vinted:1", true, null], ["vinted:2", true, "rakna"]]);
  await review(env, ["vinted:1"], false);
  assert.deepEqual(await keys(env), ["vinted:1"]);
  // Märkningen sätter inte Granskad.
  await scout(env, { v: 2, op: "scout_label", key: "vinted:1", label: "rakna" }, NOW);
  assert.deepEqual(await keys(env), ["vinted:1"]);
  for (const bad of [{ keys: [], reviewed: true }, { keys: ["vinted:1"] }, { keys: ["ebay:1"], reviewed: true }, { keys: Array.from({ length: 1001 }, (_, i) => `vinted:${i + 1}`), reviewed: true }]) await assert.rejects(scout(env, { v: 2, op: "scout_review", ...bad }, NOW));
});

test("En prissänkning visar annonsen igen, en höjning eller ett bud gör det inte", async () => {
  const env = world();
  vinted(env, 1, "Schleich hästar", 100);
  await review(env, ["vinted:1"]);
  price(env, 1, 120);
  assert.deepEqual(await keys(env), []);
  price(env, 1, 80);
  const [r] = (await list(env)).rows;
  assert.deepEqual([r.review.hidden, r.review.from_ore, r.review.to_ore], [false, 10000, 8000]);
  await review(env, ["vinted:1"]); // granskad till det nya priset
  assert.deepEqual([await keys(env), await keys(env, { filter: "open" })], [[], []]);

  // Samma regel i databasen och i koden. Köp nu försvinner vid första budet: ingen sänkning.
  const t = world();
  const cases = [[{ price: 200, buy: 200 }, { price: 150, buy: 150 }, false], [{ price: 50, buy: 300 }, { price: 60, buy: null }, true], [{ price: 50, buy: 300 }, { price: 50, buy: 250 }, false], [{ price: 50, buy: null }, { price: 90, buy: null }, true], [{ price: null, buy: null }, { price: 90, buy: null }, true], [{ price: 50, buy: null }, { price: 40, buy: null }, false]];
  for (const [i, [then, now, hidden]] of cases.entries()) {
    const id = 10 + i;
    await hit(t, { id });
    const set = (x) => t.DB.sqlite.prepare("UPDATE scout_hits SET price = ?, buy_now = ? WHERE id = ?").run(x.price, x.buy, id);
    set(then);
    await review(t, [`tradera:${id}`]);
    set(now);
    const row = t.DB.sqlite.prepare("SELECT * FROM scout_hits WHERE id = ?").get(id);
    assert.equal(reviewOf("tradera", row).hidden, hidden, JSON.stringify(now));
    assert.equal(!(await keys(t, { filter: "open" })).includes(`tradera:${id}`), hidden, JSON.stringify(now));
  }
});

test("Säljarens id: från Vinteds sida och Traderas söksvar, aldrig namnet", async () => {
  const data = (id, seller) => `\\"productItem\\":{\\"id\\":${id},\\"title\\":\\"x\\",\\"user\\":{\\"id\\":${seller},\\"login\\":\\"Påhittad\\"}}`;
  const html = vintedPage([{ id: "11", title: "Schleich hästar" }, { id: "12", title: "Schleich föl" }]).replace("</body>", `<script>f("${data(11, 501)},${data(13, 502)},${data(13, 503)}")</script></body>`);
  const p = parseVinted(html);
  assert.deepEqual([p.errors, p.cards.map((c) => c.seller_id), sellerIds(html).get("13")], [[], ["501", null], null]);
  assert.ok(!JSON.stringify(p).includes("Påhittad"));
  const card = (o) => normalizeCard({ source: "vinted", external_id: "11", title: "Schleich hästar", price_ore: 5000, ...o });
  assert.throws(() => card({ seller_id: "namn" }));
  assert.throws(() => card({ seller: "x" }), /Okänt fält/);
  // En känd annons får numret en gång, utan händelse.
  const { row } = compareCard(null, card(), { origin: "live", now: NOW });
  const next = compareCard(row, card({ seller_id: "501" }), { origin: "live", now: NOW });
  assert.deepEqual([next.changed, next.events, next.row.seller_id], [true, [], "501"]);
  assert.equal(compareCard(next.row, card({ seller_id: "501" }), { origin: "live", now: NOW }).changed, false);
  assert.equal(compareCard(next.row, card(), { origin: "live", now: NOW }).row.seller_id, "501");
  assert.ok(VINTED_URL && addManual({ rows: {} }, { url: "https://www.vinted.se/items/9", title: "x" }, NOW).row.seller_id === null);

  const env = world();
  assert.deepEqual([scoutRow({ id: 1, sellerId: 77 }).seller_id, scoutRow({ id: 1 }).seller_id], ["77", null]);
  const seller = () => env.DB.sqlite.prepare("SELECT seller_id s FROM scout_hits WHERE id = 1").get().s;
  await hit(env, {});
  assert.equal(seller(), null);
  await hit(env, { sellerId: 77 });
  assert.equal(seller(), "77");
  await hit(env, { buyItNowPrice: 180 });
  assert.equal(seller(), "77");
});

test("C: ryttare och fjordingar, säljare med flera, övriga nyast först och okänt märke sist", async () => {
  const env = world();
  vinted(env, 1, "Schleich hästar", 90, { h: 1 });
  vinted(env, 2, "Schleich hästar", 90, { h: 3 });
  vinted(env, 3, "Schleich ryttare", 60, { h: 9 });
  vinted(env, 4, "Schleich hästar", 70, { h: 8, seller: "501" });
  vinted(env, 5, "Schleich häst", 40, { h: 7, seller: "501" }); // en enda figur: inte i C, men hos säljaren
  vinted(env, 6, "Schleich hästar", 70, { h: 2, seller: "502" }); // ensam annons
  vinted(env, 4, "Schleich hästar", 70, { h: 8, seller: "501", source: "blocket" }); // samma nummer på en annan plattform
  await hit(env, { id: 8, shortDescription: "Paket hästar" });
  env.DB.sqlite.exec("UPDATE scout_hits SET b_reasons = 'marke_okant,hastar_plural', first_seen = '2026-12-28T09:59:00.000Z'");
  const order = ["vinted:3", "seller:vinted:501", "vinted:1", "vinted:6", "vinted:2", "blocket:4", "tradera:8"];
  const all = await list(env);
  assert.deepEqual(all.rows.map((r) => r.key), order);
  assert.deepEqual([all.prios.C, all.total], [7, 7]); // antalet annonser i C, utan den enda figuren
  const g = all.rows[1];
  assert.deepEqual(g.ads.map((a) => [a.key, a.price_ore, a.figures, a.gate.prio]), [["vinted:5", 4000, 1, null], ["vinted:4", 7000, null, "C"]]);
  assert.ok(!/namn|login/.test(JSON.stringify(g)));
  // Bläddring: varje kort en gång.
  const seen = [];
  let after = null;
  do {
    const p = await list(env, { limit: 2, after });
    seen.push(...p.rows.map((r) => r.key));
    after = p.next;
  } while (after);
  assert.deepEqual(seen, order);
  // En äldre app känner inte till säljarkort och får annonserna en och en.
  assert.ok((await keys(env, { sellers: undefined })).every((k) => !k.startsWith("seller:")));
});

test("Säljare: nya annonser visar en granskad säljare igen, sålda räknas bort och A och B räknas en gång", async () => {
  const env = world();
  vinted(env, 1, "Schleich hästar", 90, { seller: "501", h: 5 });
  vinted(env, 2, "Schleich hästar", 60, { seller: "501", h: 4 });
  vinted(env, 3, "Schleich 12 hästar och 4 ryttare", 200, { seller: "501", h: 6 });
  assert.deepEqual(await keys(env), ["vinted:3", "seller:vinted:501"]);
  await review(env, ["vinted:1", "vinted:2"]);
  assert.deepEqual(await keys(env), ["vinted:3"]); // A har ett eget kort och döljs inte med säljaren
  vinted(env, 4, "Schleich häst", 30, { seller: "501", h: 1 });
  let [, g] = (await list(env)).rows;
  assert.deepEqual([g.key, g.ads.map((a) => [a.key, Boolean(a.review)])], ["seller:vinted:501", [["vinted:3", false], ["vinted:4", false], ["vinted:2", true], ["vinted:1", true]]]);
  assert.equal(summary(g.ads).ads, 4);
  assert.ok(g.ads.every((a) => a.pick));
  await review(env, ["vinted:4"]);
  assert.deepEqual(await keys(env), ["vinted:3"]);
  price(env, 1, 50); // prissänkning hos säljaren
  assert.deepEqual(await keys(env), ["vinted:3", "seller:vinted:501"]);
  await scout(env, { v: 2, op: "scout_label", key: "vinted:2", label: "redan_sald" }, NOW);
  [, g] = (await list(env)).rows;
  assert.deepEqual(g.ads.map((a) => a.key).sort(), ["vinted:1", "vinted:3", "vinted:4"]);
  // Tradera: avslutade annonser är inte aktiva.
  const t = world();
  for (const [id, endDate] of [[1, "2027-01-05T10:00:00Z"], [2, "2027-01-05T10:00:00Z"], [3, "2026-12-28T09:00:00Z"]]) await hit(t, { id, sellerId: 9, endDate, buyItNowPrice: 60 });
  assert.deepEqual((await list(t)).rows.map((r) => [r.key, r.ads.length]), [["seller:tradera:9", 2]]);
});

test("Paketbud: annonser och figurer räknas var för sig, och samma annons bara en gång", () => {
  const ads = [{ key: "a", price_ore: 10000, fixed: true, figures: 3 }, { key: "b", price_ore: 5000, fixed: true, figures: null }, { key: "c", price_ore: 6000, fixed: false, figures: 1 }, { key: "d", price_ore: null, fixed: false, figures: 1 }];
  assert.deepEqual(summary([...ads, ads[0]]), { ads: 4, total_ore: 21000, avg_ore: 7000, unpriced: 1, auctions: 1, figures: 5, uncounted: 1 });
  const b = bids(ads.slice(0, 2), 8000);
  assert.deepEqual(b.rows, [{ bid_ore: 12000, per_ad_ore: 6000, discount: 20 }, { bid_ore: 10500, per_ad_ore: 5250, discount: 30 }, { bid_ore: 9000, per_ad_ore: 4500, discount: 40 }, { bid_ore: 7500, per_ad_ore: 3750, discount: 50 }]);
  assert.deepEqual(b.own, { bid_ore: 8000, per_ad_ore: 4000, discount: 46.7 });
  assert.equal(bids(ads.slice(0, 2), 18000).own.discount, -20);
  assert.deepEqual([bids([]).rows, bids([ads[3]], 100).own], [[], null]);
});
