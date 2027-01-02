// Sparade siffror för Drift och Marknaden, och att de tunga frågorna använder index.
import assert from "node:assert/strict";
import { test } from "node:test";
import { handleData } from "../worker/src/data.js";
import { syncTraderaListings } from "../worker/src/inventory-sync.js";
import { cachedStats } from "../worker/src/statscache.js";
import { fakeD1 } from "./helpers/fake-d1.js";

const T0 = Date.parse("2027-01-02T12:00:00Z");

test("siffrorna räknas om först när tiden gått ut, eller när man ber om det", async () => {
  const db = fakeD1();
  let n = 0;
  const get = (min, o = {}) => cachedStats(db, "x", 15 * 60000, async () => ({ n: ++n }), { now: T0 + min * 60000, ...o });
  assert.deepEqual(await get(0), { n: 1, counted_at: "2027-01-02T12:00:00.000Z" });
  assert.equal((await get(14)).n, 1);
  assert.equal((await get(14, { fresh: true })).n, 2);
  assert.equal((await get(30)).n, 3);
});

test("går omräkningen fel visas de förra siffrorna med sin tid", async () => {
  const db = fakeD1();
  const boom = async () => {
    throw new Error("D1 DB is overloaded");
  };
  await assert.rejects(cachedStats(db, "x", 1, boom, { now: T0 }), /overloaded/);
  await cachedStats(db, "x", 1, async () => ({ n: 1 }), { now: T0 });
  assert.deepEqual(await cachedStats(db, "x", 1, boom, { now: T0 + 60000 }), { n: 1, counted_at: "2027-01-02T12:00:00.000Z" });
});

test("utan tabellen stats_cache räknas siffrorna som förut", async () => {
  const db = fakeD1();
  db.sqlite.exec("DROP TABLE stats_cache");
  assert.equal((await cachedStats(db, "x", 1, async () => ({ n: 7 }))).n, 7);
});

test("Drift och Marknaden sparas, ↻ räknar om och en klar insamling nollar", async () => {
  const db = fakeD1();
  const get = (q = "") => handleData(new Request(`https://w/data/dashboard${q}`), { DB: db }, "/data/dashboard").then((r) => r.json());
  const post = (path, body) => handleData(new Request(`https://w${path}`, { method: "POST", body: JSON.stringify(body) }), { DB: db }, path).then((r) => r.json());
  const add = (id) => db.sqlite.prepare("INSERT INTO listings (id, title, status, price, niche, end_at, sold_seen) VALUES (?, 'Schleich ko', 'Såld', 50, 'djur', ?, ?)").run(id, new Date(Date.now() - 2 * 86400000).toISOString(), new Date(Date.now() - 2 * 86400000).toISOString());
  add("1");
  assert.equal((await get()).db.listings, 1);
  assert.equal((await post("/data/market", { days: 30 })).kpi.sold, 1);
  add("2");
  assert.equal((await get()).db.listings, 1);
  assert.equal((await post("/data/market", { days: 30 })).kpi.sold, 1);
  assert.equal((await post("/data/market", { days: 90 })).kpi.sold, 2); // egen period, egna siffror
  assert.equal((await get("?fresh=1")).db.listings, 2);

  const { id } = await post("/data/run", { name: "marknad" });
  await post("/data/run", { id, progress: true, summary: "1 klar" });
  assert.equal((await post("/data/market", { days: 30 })).kpi.sold, 1);
  await post("/data/run", { id, finished_at: new Date().toISOString(), status: "Klar" });
  const m = await post("/data/market", { days: 30 });
  assert.equal(m.kpi.sold, 2);
  assert.ok(Date.now() - Date.parse(m.counted_at) < 60000);
  assert.equal((await get()).runs.marknad[0].status, "Klar"); // körningarna är alltid färska
});

test("synken av dina annonser läser aldrig hela listings", async () => {
  const db = fakeD1();
  const seen = [];
  const spy = { ...db, prepare: (sql) => (seen.push(sql), db.prepare(sql)) };
  await syncTraderaListings(spy, new Date(T0).toISOString());
  const plans = seen.filter((s) => /\blistings l\b/.test(s)).map((sql) => db.sqlite.prepare(`EXPLAIN QUERY PLAN ${sql}`).all("2027").map((r) => r.detail));
  assert.equal(plans.length, 3);
  for (const p of plans) assert.ok(!p.some((d) => /^SCAN l\b/.test(d)), p.join("\n"));
  assert.ok(plans[2].some((d) => /listings_seller_status \(seller_id=\? AND status=\?\)/.test(d)), plans[2].join("\n"));
});
