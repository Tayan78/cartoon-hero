import { test } from "node:test";
import assert from "node:assert/strict";
import { applyCampaign, checkQueued, lowerPrice, normalizeItem, ownDashboard, plan, sellerItems, undoCampaign } from "../lib/campaign.js";
import { campaigns } from "../worker/src/campaigns.js";
import { fakeD1 } from "./helpers/fake-d1.js";

test("Nytt pris: procent ned, avrundning, aldrig under lägsta pris", () => {
  assert.equal(lowerPrice(100, 10), 90);
  assert.equal(lowerPrice(89, 10), 80); // 80,1 → 80
  assert.equal(lowerPrice(99, 10, { rounding: "nio" }), 89);
  assert.equal(lowerPrice(95, 10, { rounding: "nio" }), 79); // 85 → 79
  assert.equal(lowerPrice(35, 20, { minPrice: 29 }), 29);
  assert.equal(lowerPrice(29, 10, { minPrice: 29 }), null, "redan vid golvet");
  assert.equal(lowerPrice(100, 0), null);
  assert.equal(lowerPrice(100, 95), null, "orimlig procent");
});

const item = (o = {}) => ({
  id: 1, itemType: 3, shortDescription: "Schleich häst", buyItNowPrice: 100, openingBid: 0, totalBids: 0,
  startDate: "2026-11-01T10:00:00Z", endDate: "2027-01-01T10:00:00Z", restarts: 2, ownReferences: ["G1"], status: { ended: false, gotBidders: false }, ...o,
});

test("Annonsen tolkas och planeras per typ", () => {
  const now = Date.parse("2026-12-01T10:00:00Z");
  const n = normalizeItem(item(), now);
  assert.deepEqual([n.id, n.type_label, n.price, n.days, n.restarts, n.ref], ["1", "Köp nu", 100, 30, 2, "G1"]);
  assert.deepEqual(plan(n, 10), { new_price: 90 });
  const auction = normalizeItem(item({ itemType: 1, openingBid: 50, buyItNowPrice: 120 }));
  assert.equal(auction.price, 120);
  assert.deepEqual(plan(auction, 10), { new_opening: 45, new_price: 108 });
  assert.match(plan(normalizeItem(item({ itemType: 1, openingBid: 50, totalBids: 1 })), 10).skip, /bud/);
  assert.match(plan(normalizeItem(item({ status: { ended: true } })), 10).skip, /avslutats/);
});

// Låtsad Tradera: annonser i minnet, PUT ändrar priset.
function fakeTradera(items) {
  const store = new Map(items.map((i) => [String(i.id), { ...i }]));
  const calls = [];
  let req = 100;
  const fetchImpl = async (url, init = {}) => {
    const u = new URL(url);
    const body = init.body ? JSON.parse(init.body) : null;
    calls.push([init.method ?? "GET", u.pathname, body]);
    let m;
    const reply = (data, status = 200) => new Response(JSON.stringify(data), { status });
    if (u.pathname === "/v4/listings/seller-items") return reply([...store.values()]);
    if (u.pathname === "/v4/listings/seller-items/statistics") {
      const ids = u.searchParams.get("itemIds").split(",");
      return reply(ids.filter((id) => store.has(id)).map((id) => ({ itemId: Number(id), views: store.get(id).views ?? 0, wishlistCount: store.get(id).wish ?? 0 })));
    }
    if ((m = u.pathname.match(/^\/v4\/listings\/items\/(\d+)$/))) return store.has(m[1]) ? reply(store.get(m[1])) : reply({ title: "Not found" }, 404);
    if ((m = u.pathname.match(/^\/v4\/listings\/items\/(\d+)\/price$/))) {
      const it = store.get(m[1]);
      if (body.binPrice != null) it.buyItNowPrice = body.binPrice;
      if (body.openingPrice != null) it.openingBid = body.openingPrice;
      return reply({ isSuccessful: true, validationErrors: [] });
    }
    if (u.pathname === "/v4/listings/shop-items/prices") {
      const q = body.shopItems.map((s) => ((store.get(String(s.id)).buyItNowPrice = s.price), { requestId: ++req, itemId: s.id }));
      return reply({ queuedRequestResponses: q, validationErrors: [] });
    }
    if (u.pathname === "/v4/listings/request-results") return reply(u.searchParams.getAll("requestIds").map((id) => ({ requestId: Number(id), resultCode: 1 })));
    return reply({ title: "okänd" }, 404);
  };
  return { store, calls, fetchImpl };
}

const deps = (t, db = fakeD1()) => ({
  own: async () => ({ auth: { user_id: "7", token: "tok", alias: "Joulupukki" } }),
  campaignsDb: (body) => campaigns(db, body),
  fetchImpl: t.fetchImpl,
});

test("Kampanj: sänker Köp nu, auktion och butik, hoppar över bud och ändrade priser, loggar allt", async () => {
  process.env.TRADERA_APP_ID = "1";
  process.env.TRADERA_APP_KEY = "k";
  const t = fakeTradera([
    item({ id: 1 }),
    item({ id: 2, itemType: 1, openingBid: 50, buyItNowPrice: 0 }),
    item({ id: 3, itemType: 4, buyItNowPrice: 79 }),
    item({ id: 4, itemType: 1, openingBid: 50, totalBids: 2 }),
    item({ id: 5, buyItNowPrice: 120 }),
    item({ id: 6, buyItNowPrice: 30 }),
  ]);
  const d = deps(t);
  const { items } = await sellerItems(d);
  assert.equal(items.length, 6);
  const out = await applyCampaign(
    { percent: 10, min_price: 29, label: "test", items: [{ id: 1, price: 100 }, { id: 2, price: 50 }, { id: 3, price: 79 }, { id: 4, price: 50 }, { id: 5, price: 100 }, { id: 6, price: 30 }] },
    d,
  );
  const by = Object.fromEntries(out.results.map((r) => [r.item_id, r]));
  assert.deepEqual([by[1].status, by[1].new_price], ["sänkt", 90]);
  assert.deepEqual([by[2].status, by[2].new_opening], ["sänkt", 45]);
  assert.deepEqual([by[3].status, by[3].new_price, by[3].request_id], ["köad", 71, 101]);
  assert.match(by[4].error, /bud/);
  assert.match(by[5].error, /ändrats/, "appens pris 100 men Tradera har 120");
  assert.deepEqual([by[6].status, by[6].new_price], ["sänkt", 29], "golvet 29 kr");
  assert.equal(t.store.get("1").buyItNowPrice, 90);
  assert.equal(t.store.get("5").buyItNowPrice, 120, "orörd");

  await checkQueued(d);
  const { campaign, items: logged } = await d.campaignsDb({ op: "get", campaign_id: out.campaign_id });
  assert.equal(campaign.label, "test");
  assert.equal(logged.find((i) => i.item_id === "3").status, "sänkt", "kön klar");

  // Du ändrar själv en annons – Ångra rör den inte.
  t.store.get("1").buyItNowPrice = 85;
  const undo = await undoCampaign(out.campaign_id, d);
  assert.equal(undo.more, false);
  assert.equal(t.store.get("1").buyItNowPrice, 85);
  assert.equal(t.store.get("2").openingBid, 50, "auktionen tillbaka");
  assert.equal(t.store.get("3").buyItNowPrice, 79, "butiken tillbaka");
  const list = (await d.campaignsDb({ op: "list" })).campaigns;
  assert.ok(list[0].undone_at);
  const after = (await sellerItems(d)).items;
  assert.equal(after.find((i) => i.id === "1").lowered_times, undefined, "inget aktivt sänkt längre");
});

test("Kampanj: kräver kopplat konto och rimlig procent", async () => {
  const t = fakeTradera([item()]);
  await assert.rejects(applyCampaign({ percent: 80, items: [{ id: 1 }] }, deps(t)), /1 och 50/);
  await assert.rejects(applyCampaign({ percent: 10, items: [{ id: 1 }] }, { ...deps(t), own: async () => ({ auth: null }) }), /inte kopplat/);
});

test("Visningar och bevakningar: per annons, sparas per dag, utveckling mot för 7 dagar sedan", async () => {
  process.env.TRADERA_APP_ID = "1";
  process.env.TRADERA_APP_KEY = "k";
  const t = fakeTradera([item({ id: 1, views: 100, wish: 2 }), item({ id: 2, views: 40, wish: 0 })]);
  const db = fakeD1();
  const d = deps(t, db);
  const now = Date.parse("2026-12-08T10:00:00Z");
  await campaigns(db, { op: "stats_put", day: "2026-12-01", rows: [{ item_id: "1", views: 60, wishlist: 1 }] });
  const { items, stats_error } = await sellerItems({ ...d, now });
  assert.equal(stats_error, null);
  const one = items.find((i) => i.id === "1");
  assert.deepEqual([one.views, one.wishlist, one.views_7d, one.wishlist_7d], [100, 2, 40, 1]);
  assert.equal(items.find((i) => i.id === "2").views_7d, undefined, "ingen historik än");
  const saved = await campaigns(db, { op: "stats_since", day: "2026-12-08" });
  assert.deepEqual(saved.stats.map((r) => [r.item_id, r.day, r.views]).sort(), [["1", "2026-12-08", 100], ["2", "2026-12-08", 40]]);
  // Tradera svarar inte på statistiken: annonserna kommer ändå, med en förklaring.
  const broken = { ...d, fetchImpl: async (url, init) => (String(url).includes("statistics") ? new Response("{}", { status: 500 }) : t.fetchImpl(url, init)) };
  const r = await sellerItems({ ...broken, now });
  assert.equal(r.items.length, 2);
  assert.match(r.stats_error, /500/);
});

test("Mina annonser: försäljningen räknas, och ett fel visas som fel (inte som 0 sålda)", async () => {
  process.env.TRADERA_APP_ID = "1";
  process.env.TRADERA_APP_KEY = "k";
  const t = fakeTradera([item({ id: 1 })]);
  const base = deps(t);
  const categories = { kinds: async () => ({ kinds: [] }), catalog: async () => ({ found: {} }) };
  const sale = { item_id: "9", title: "Schleich Arabhingst 13811", unit_price: 69, quantity: 1, at: new Date().toISOString() };
  let calls = 0;
  const own = async (b) => (b.op === "sales_since" ? (calls++ ? { sales: [sale] } : Promise.reject(new Error("tillfälligt"))) : base.own(b));
  const ok = await ownDashboard({ ...base, own, categories });
  assert.equal(ok.summary.all.sold, 1);
  assert.equal(ok.sales_error, null);
  const broken = await ownDashboard({ ...base, own: async (b) => (b.op === "sales_since" ? Promise.reject(new Error("Databasen: 500")) : base.own(b)), categories });
  assert.equal(broken.sales_error, "Databasen: 500");
});
