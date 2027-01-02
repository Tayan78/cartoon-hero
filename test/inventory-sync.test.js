// Etapp 2: Tradera-försäljning till lagret (syntetiska data).
import { test } from "node:test";
import assert from "node:assert/strict";
import { fakeD1 } from "./helpers/fake-d1.js";
import { inventory } from "../worker/src/inventory.js";
import { APP_ADS_OPS } from "../worker/src/inventory-ads.js";
import { closeShipped, syncTraderaListings, syncTraderaSales } from "../worker/src/inventory-sync.js";
import { own } from "../worker/src/own.js";

const NOW = "2026-12-19T12:00:00.000Z";
const inv = (db, body) => inventory(db, body, NOW, APP_ADS_OPS);

async function seed() {
  const db = fakeD1();
  db.sqlite.prepare("INSERT INTO purchases (id, created_at, bought_at, source, title, price, item_count, status) VALUES (1, ?1, '2026-11-01', 'blocket', 'Hästlåda', 300, 3, 'öppen')").run(NOW);
  await inv(db, { op: "receive", purchase_id: 1, receipt_id: "R1", count: 3 });
  // S00001: på både Tradera och Vinted. S00002: bara Tradera. S00003: Tradera, saknas.
  await inv(db, { op: "link", channel: "tradera", external_id: "7001", title: "Schleich häst", price_ore: 9900, item_ids: ["S00001"] });
  await inv(db, { op: "link", channel: "vinted", external_id: "880001", title: "Schleich häst", item_ids: ["S00001"] });
  await inv(db, { op: "link", channel: "tradera", external_id: "7002", title: "Schleich föl", item_ids: ["S00002"] });
  await inv(db, { op: "link", channel: "tradera", external_id: "7003", title: "Schleich ko", item_ids: ["S00003"] });
  db.sqlite.prepare("UPDATE inventory_items SET status = 'saknas' WHERE id = 'S00003'").run();
  return db;
}
const sale = (db, order, item, price, title = "x", at = "2026-12-19T10:00:00") =>
  db.sqlite.prepare("INSERT INTO own_sales (order_id, item_id, title, quantity, unit_price, created_at) VALUES (?1, ?2, ?3, 1, ?4, ?5)").run(order, item, title, price, at);

test("Tradera-order blir lagerorder: reservation, såld annons och uppgift för Vinted", async () => {
  const db = await seed();
  sale(db, 501, "7001", 120, "Schleich häst");
  sale(db, 501, "7002", 80, "Schleich föl"); // samma order, två annonser
  sale(db, 502, "9999", 50, "Inte i lagret");
  const r = await syncTraderaSales(db, NOW);
  assert.deepEqual([r.created, r.blocked], [1, 0]);
  const orders = (await inv(db, { op: "orders" })).orders;
  assert.equal(orders.length, 1);
  const o = orders[0];
  assert.equal(o.external_order_id, "501");
  assert.equal(o.total_ore, 20000);
  assert.equal(o.status, "reserverad");
  const listings = db.sqlite.prepare("SELECT external_id, status FROM inv_listings ORDER BY external_id").all();
  assert.deepEqual(Object.fromEntries(listings.map((l) => [l.external_id, l.status])), { 7001: "såld", 7002: "såld", 7003: "aktiv", 880001: "spärrad" });
  const tasks = (await inv(db, { op: "tasks" })).tasks;
  assert.deepEqual(tasks.map((t) => [t.kind, t.channel, t.external_id]), [["avpublicera", "vinted", "880001"]]);
  // Igen: inget nytt.
  assert.deepEqual(await syncTraderaSales(db, NOW), { created: 0, blocked: 0, remaining: 0 });
});

test("Skickad på Tradera stänger lagerordern, men bara när alla annonser i den är skickade", async () => {
  const db = await seed();
  sale(db, 501, "7001", 120);
  sale(db, 501, "7002", 80);
  await syncTraderaSales(db, NOW);
  assert.deepEqual(await closeShipped(db, ["7001"], NOW), { closed: 0 }, "halva ordern räcker inte");
  const brief = () => inv(db, { op: "dashboard", brief: true });
  assert.deepEqual({ ...(await brief()) }, { risk: 1, to_pack: 1, unmatched: 0, tasks: 1, expired: 0 });
  assert.deepEqual(await own(db, { op: "shipped", item_ids: ["7001", "7002", "1"] }, NOW), { closed: 1 });
  assert.equal((await brief()).to_pack, 0);
  const items = db.sqlite.prepare("SELECT status FROM inventory_items WHERE id IN ('S00001', 'S00002')").all().map((i) => i.status);
  assert.deepEqual(items, ["skickad", "skickad"]);
  assert.deepEqual(await closeShipped(db, ["7001", "7002"], NOW), { closed: 0 }, "samma svar igen ändrar inget");
});

test("Utgångna annonser: avslutas i lagret, väcks igen och omlagda kopplas till rätt exemplar", async () => {
  const db = await seed();
  const x = (sql, ...a) => db.sqlite.prepare(sql).run(...a);
  x("UPDATE inventory_items SET status = 'i_lager' WHERE id = 'S00003'");
  x("INSERT INTO sellers (id, alias, own) VALUES ('9', 'jag', 1)");
  const ad = (id, title, status, end, seller = "9") => x("INSERT INTO listings (id, seller_id, title, status, price, end_at, start_at) VALUES (?1, ?2, ?3, ?4, 55, ?5, '2026-12-19T01:00:00')", id, seller, title, status, end);
  ad("7001", "Schleich häst", "Osåld", "2026-12-18T10:00:00");
  ad("7002", "Schleich föl", "Osåld", "2026-12-18T10:00:00");
  ad("7003", "Schleich ko", "Aktiv", "2027-01-18T10:00:00");
  sale(db, 901, "7002", 50); // såld trots allt: rörs inte
  assert.deepEqual(await syncTraderaListings(db, NOW), { expired: 1, revived: 0, relisted: 0 });
  const ids = async () => (await inv(db, { op: "items", filter: "utgangna" })).items.map((i) => i.id);
  assert.deepEqual(await ids(), ["S00001"]);
  assert.equal((await inv(db, { op: "dashboard", brief: true })).expired, 1);
  // Samma annons aktiv igen.
  x("UPDATE listings SET status = 'Aktiv', end_at = '2027-02-01T10:00:00' WHERE id = '7001'");
  assert.equal((await syncTraderaListings(db, NOW)).revived, 1);
  assert.deepEqual(await ids(), []);
  // Utgången och omlagd med nytt id. Andras annonser och fotade lager-ID kopplas aldrig så.
  x("UPDATE listings SET status = 'Osåld', end_at = '2026-12-18T10:00:00' WHERE id = '7001'");
  ad("8000", "Schleich häst", "Aktiv", "2027-02-01T10:00:00", "77");
  assert.deepEqual(await syncTraderaListings(db, NOW), { expired: 1, revived: 0, relisted: 0 });
  ad("8001", "Schleich  Häst", "Aktiv", "2027-02-01T10:00:00");
  ad("8002", "Schleich häst", "Aktiv", "2027-02-01T10:00:00");
  assert.equal((await syncTraderaListings(db, NOW)).relisted, 1, "ett exemplar får en annons");
  assert.deepEqual(await ids(), []);
  const own1 = db.sqlite.prepare("SELECT li.item_id, l.price_ore FROM inv_listings l JOIN inv_listing_items li ON li.listing_id = l.id WHERE l.external_id = '8001'").get();
  assert.deepEqual({ ...own1 }, { item_id: "S00001", price_ore: 5500 });
  assert.equal((await syncTraderaListings(db, NOW)).relisted, 0);
});

test("Exemplar som saknas: en utredningsuppgift med förklaring, bara en gång", async () => {
  const db = await seed();
  sale(db, 601, "7003", 60, "Schleich ko");
  const r = await syncTraderaSales(db, NOW);
  assert.deepEqual([r.created, r.blocked], [0, 1]);
  const tasks = (await inv(db, { op: "tasks" })).tasks;
  assert.equal(tasks.length, 1);
  assert.equal(tasks[0].kind, "utred");
  assert.match(tasks[0].note, /^Tradera-order 601: .*S00003 saknas/);
  await syncTraderaSales(db, NOW);
  assert.equal((await inv(db, { op: "tasks" })).tasks.length, 1, "ingen ny uppgift nästa gång");
});

test("Försäljning registrerad för hand och gammal historik hoppas över", async () => {
  const db = await seed();
  await inv(db, { op: "sale", channel: "tradera", lines: [{ channel: "tradera", external_id: "7002" }], client_ref: "hand-1" });
  sale(db, 701, "7002", 80, "Schleich föl");
  sale(db, 702, "7001", 120, "Schleich häst", "2025-01-01T10:00:00");
  const r = await syncTraderaSales(db, NOW);
  assert.deepEqual([r.created, r.blocked], [0, 0]);
  assert.equal((await inv(db, { op: "orders" })).orders.length, 1);
});

test("Bokföringens hämtning av ordrar skapar lagerordern direkt", async () => {
  const db = await seed();
  const r = await own(db, { op: "sales_upsert", rows: [{ order_id: 801, item_id: "7002", title: "Schleich föl", quantity: 1, unit_price: 75, created_at: "2026-12-19T11:00:00", updated_at: "x" }] }, NOW);
  assert.equal(r.upserted, 1);
  assert.equal(r.inventory.created, 1);
  const s = await inv(db, { op: "tradera_sales_sync" });
  assert.deepEqual([s.created, s.tradera_orders], [0, 1]);
});

import { books } from "../worker/src/books.js";

test("Vinted: Gmail-importen kopplar rubriken till annonsen, paket blir uppgift, gamla markeras skickade", async () => {
  const db = await seed();
  // S00001 ligger på Vinted 880001 "Schleich häst" (och Tradera 7001). Ytterligare en Vinted-annons:
  await inv(db, { op: "link", channel: "vinted", external_id: "880002", title: "Schleich  FÖL", item_ids: ["S00002"] });
  const text = JSON.stringify([
    { sold_at: "2026-12-18", platform: "vinted", price: 120, title: "Schleich häst", ref: "vinted:a1" },
    { sold_at: "2026-12-01", platform: "vinted", price: 80, title: "schleich föl", ref: "vinted:a2" },
    { sold_at: "2026-12-17", platform: "vinted", price: 218.5, title: "Bundle med 3 artiklar", ref: "vinted:a3" },
    { sold_at: "2026-12-17", platform: "vinted", price: 50, title: "Lego City 60331", ref: "vinted:a4" },
  ]);
  const r = await books(db, { op: "sales_import", text }, NOW);
  assert.equal(r.added, 4);
  assert.deepEqual([r.inventory.created, r.inventory.bundles, r.inventory.unmatched, r.inventory.blocked], [2, 1, 1, 0]);
  const orders = db.sqlite.prepare("SELECT channel, status, total_ore FROM inv_orders ORDER BY id").all().map((o) => [o.channel, o.status, o.total_ore]);
  assert.deepEqual(orders, [["vinted", "skickad", 8000], ["vinted", "reserverad", 12000]], "äldst först; över 5 dagar gammal = skickad");
  assert.equal(db.sqlite.prepare("SELECT status FROM inventory_items WHERE id = 'S00002'").get().status, "skickad");
  const tasks = (await inv(db, { op: "tasks" })).tasks;
  assert.deepEqual(tasks.map((t) => [t.kind, t.channel ?? null, t.external_id ?? null]).sort(), [["avpublicera", "tradera", "7001"], ["avpublicera", "tradera", "7002"], ["utred", null, null]]);
  assert.match(tasks.find((t) => t.kind === "utred").note, /paketköp 2026-12-17/);
  // Samma import igen: inget nytt.
  const again = await books(db, { op: "sales_import", text }, NOW);
  assert.equal(again.added, 0);
  assert.deepEqual([again.inventory.created, again.inventory.bundles], [0, 0]);
  assert.equal((await inv(db, { op: "tasks" })).tasks.length, 3);
});

test("Ett Vinted-paket löses genom att välja figurerna: priset fördelas, annonsen på Tradera ska bort", async () => {
  const db = await seed();
  await inv(db, { op: "link", channel: "vinted", external_id: "880002", title: "Schleich föl", price_ore: 5000, item_ids: ["S00002"] });
  db.sqlite.prepare("UPDATE inv_listings SET price_ore = 10000 WHERE external_id = '880001'").run();
  await books(db, { op: "sales_import", text: JSON.stringify([{ sold_at: "2026-12-01", platform: "vinted", price: 120, title: "Bundle med 2 artiklar", ref: "vinted:b1" }]) }, NOW);
  const task = (await inv(db, { op: "tasks" })).tasks.find((t) => t.kind === "utred");
  const { listings } = await inv(db, { op: "listings", channel: "vinted", status: "aktiv" });
  assert.deepEqual(listings.map((l) => l.external_id).sort(), ["880001", "880002"]);
  await assert.rejects(inv(db, { op: "solve_sale", task_id: task.id, listing_ids: [] }), /Välj minst en figur/);
  const r = await inv(db, { op: "solve_sale", task_id: task.id, listing_ids: listings.map((l) => l.id) });
  assert.deepEqual([r.items, r.shipped, r.to_remove], [2, true, 2], "äldre än fem dagar: redan skickat, båda ligger kvar på Tradera");
  assert.deepEqual(db.sqlite.prepare("SELECT l.external_id, ol.price_ore FROM inv_order_lines ol JOIN inv_listings l ON l.id = ol.listing_id ORDER BY l.external_id").all().map((x) => [x.external_id, x.price_ore]), [["880001", 8000], ["880002", 4000]]);
  assert.equal((await inv(db, { op: "tasks" })).tasks.filter((t) => t.kind === "utred").length, 0);
  // Samma sak igen ger ingen ny order.
  await inv(db, { op: "solve_sale", task_id: task.id, listing_ids: listings.map((l) => l.id) });
  assert.equal(db.sqlite.prepare("SELECT COUNT(*) AS n FROM inv_orders").get().n, 1);
});

test("Ordrarna har packlistan med sig, och lådorna säger hur många som saknar låda", async () => {
  const db = await seed();
  await inv(db, { op: "move", ids: ["S00002"], to: "A1" });
  sale(db, 901, "7002", 80, "Schleich föl");
  await syncTraderaSales(db, NOW);
  const [o] = (await inv(db, { op: "orders" })).orders;
  assert.deepEqual(o.picks.map((p) => [p.item_id, p.location, p.listing_title]), [["S00002", "A1", "Schleich föl"]]);
  const r = await inv(db, { op: "locations" });
  assert.deepEqual(r.locations.map((l) => [l.code, l.items]), [["A1", 1]]);
  assert.equal(r.no_location, 1);
});
