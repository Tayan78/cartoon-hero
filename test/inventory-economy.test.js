// Etapp 4: exemplarens kostnad i Verksamheten och bundet kapital i lagret (syntetiska data).
import { test } from "node:test";
import assert from "node:assert/strict";
import { fakeD1 } from "./helpers/fake-d1.js";
import { bookYear } from "../lib/books.js";
import { books } from "../worker/src/books.js";
import { inventory } from "../worker/src/inventory.js";
import { APP_ADS_OPS } from "../worker/src/inventory-ads.js";
import { syncTraderaSales, syncVintedSales } from "../worker/src/inventory-sync.js";

const NOW = "2027-01-20T12:00:00.000Z";
const inv = (db, body) => inventory(db, body, NOW, APP_ADS_OPS);

test("bookYear: kopplade försäljningar får exemplarets kostnad, övriga snittet", () => {
  const y = bookYear({
    year: 2027,
    opening: { value: 1000, item_count: 10 },
    sales: [
      { sold_at: "2027-02-01", price: 200, fee: 20, item_count: 1, item_cost: 30 },
      { sold_at: "2027-02-03", price: 150, fee: 15, item_count: 1 },
      { sold_at: "2027-03-01", price: 999, item_count: 1, item_cost: 1, private: 1 },
    ],
  });
  assert.equal(y.cogs, 130);
  assert.equal(y.months[1].cogs, 130);
  assert.equal(y.exact_sold, 1);
  assert.equal(y.cost_coverage, 50);
  assert.equal(y.contribution, 200 - 20 - 30);
  assert.deepEqual(y.closing, { item_count: 8, value: 870 }, "kronorna går jämnt ut");
  // Utan kopplingar: som förut.
  const plain = bookYear({ year: 2027, opening: { value: 1000, item_count: 10 }, sales: [{ sold_at: "2027-02-01", price: 200, item_count: 2 }] });
  assert.deepEqual([plain.cogs, plain.closing.value, plain.contribution, plain.cost_coverage], [200, 800, null, 0]);
});

async function seed() {
  const db = fakeD1();
  db.sqlite.prepare("UPDATE book_opening SET value = 0, item_count = 0 WHERE year = 2027").run();
  db.sqlite.prepare("INSERT INTO purchases (id, created_at, bought_at, source, title, price, item_count, status) VALUES (1, ?1, '2027-01-02', 'blocket', 'Hästlåda', 300, 3, 'öppen')").run(NOW);
  await inv(db, { op: "receive", purchase_id: 1, receipt_id: "R1", count: 3 });
  db.sqlite.prepare("UPDATE inventory_items SET cost_ore = 4000 WHERE id = 'S00001'").run();
  db.sqlite.prepare("UPDATE inventory_items SET cost_ore = NULL, cost_source = 'okänd' WHERE id = 'S00003'").run();
  await inv(db, { op: "link", channel: "tradera", external_id: "7001", title: "Schleich häst", item_ids: ["S00001"] });
  await inv(db, { op: "link", channel: "vinted", external_id: "880002", title: "Schleich föl", item_ids: ["S00002"] });
  db.sqlite.prepare("UPDATE inv_listings SET first_published_at = '2027-01-05' WHERE external_id = '880002'").run();
  return db;
}

test("Verksamheten räknar exemplarens kostnad för Tradera- och Vinted-försäljningar", async () => {
  const db = await seed();
  db.sqlite.prepare("INSERT INTO own_sales (order_id, item_id, title, quantity, unit_price, created_at) VALUES (501, '7001', 'Schleich häst', 1, 120, '2027-01-10T10:00:00')").run();
  db.sqlite.prepare("INSERT INTO sales (created_at, sold_at, platform, title, price, fee, item_count, private, ref) VALUES (?1, '2027-01-12', 'vinted', 'Schleich föl', 90, 0, 1, 0, 'vinted:m1')").run(NOW);
  db.sqlite.prepare("INSERT INTO sales (created_at, sold_at, platform, title, price, fee, item_count, private) VALUES (?1, '2027-01-13', 'loppis', 'Okopplad', 50, 0, 1, 0)").run(NOW);
  assert.equal((await syncTraderaSales(db, NOW)).created, 1);
  assert.equal((await syncVintedSales(db, NOW)).created, 1);
  const o = await books(db, { op: "overview", year: 2027, fee: { fee_percent: 0 } }, NOW);
  const b = o.book;
  assert.equal(b.sold, 3);
  assert.equal(b.exact_sold, 2);
  // 40 (S00001) + 100 (S00002, fördelad) + 100 i snitt för loppisförsäljningen.
  assert.equal(b.cogs, 240);
  assert.equal(b.contribution, 120 + 90 - 140);
  assert.deepEqual(b.closing, { item_count: 0, value: 0 });
});

test("Startsidan: bundet kapital per del och kostnadskälla, takt och åldrar", async () => {
  const db = await seed();
  db.sqlite.prepare("INSERT INTO own_sales (order_id, item_id, title, quantity, unit_price, created_at) VALUES (501, '7001', 'Schleich häst', 1, 120, '2027-01-18T10:00:00')").run();
  await syncTraderaSales(db, NOW);
  const e = (await inv(db, { op: "dashboard" })).economy;
  assert.deepEqual(e.tied, { available: { known: 0, estimated: 10000, unknown_items: 1 }, reserved: { known: 0, estimated: 4000, unknown_items: 0 } });
  assert.equal(e.tied_ore, 14000);
  assert.equal(e.cost_coverage, 66.7);
  // Allt mottogs för mindre än 30 dagar sedan: för kort historik.
  assert.equal(e.sell_through_30d, null);
  // Backdatera: allt mottaget och annonserat före periodstart. S00003 är inte annonserad.
  db.sqlite.prepare("UPDATE inventory_items SET received_at = '2026-11-01T00:00:00Z'").run();
  db.sqlite.prepare("UPDATE inv_listings SET first_published_at = '2026-11-02'").run();
  const e2 = (await inv(db, { op: "dashboard" })).economy;
  assert.deepEqual([e2.sold_30d, e2.sell_through_base, e2.sell_through_30d], [1, 2, 50]);
  assert.equal(e.listing_age_days, 15);
  assert.equal(typeof e.stock_age_days, "number");
});
