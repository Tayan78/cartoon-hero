import { test } from "node:test";
import assert from "node:assert/strict";
import { abBreakEven, abTax, bookYear, efTax, taxCompare, taxFor } from "../lib/books.js";
import { fakeD1 } from "./helpers/fake-d1.js";
import { books } from "../worker/src/books.js";
import { purchases } from "../worker/src/purchases.js";

const p = taxFor(2027);

test("Året: snittkostnad per figur, kostnad för sålda, utgående lager och resultat per månad", () => {
  const y = bookYear({
    year: 2027,
    opening: { value: 3300, item_count: 100 },
    purchases: [{ bought_at: "2027-02-01", total_cost: 700, item_count: 20 }, { bought_at: "2027-03-01", total_cost: 0, item_count: null }],
    expenses: [{ spent_at: "2027-02-10", amount: 150 }],
    sales: [
      { sold_at: "2027-02-04", price: 900, fee: 90, item_count: 10, private: 0 },
      { sold_at: "2027-02-05", price: 500, fee: 0, item_count: 1, private: 1 },
    ],
  });
  // (3300 + 700) / 120 = 33,33 kr per figur.
  assert.deepEqual([y.avg_cost, y.sold, y.cogs, y.sales, y.fees, y.expenses, y.result], [33, 10, 333, 900, 90, 150, 327]);
  assert.deepEqual(y.closing, { item_count: 110, value: 3667 });
  const feb = y.months[1];
  assert.deepEqual([feb.sales, feb.cogs, feb.result, feb.purchases, feb.cash], [900, 333, 327, 700, -40]);
  assert.equal(y.missing_count, 0); // inköp för 0 kr utan antal räknas inte som saknat
});

test("Inköp utan antal räknas som figurer till snittpriset", () => {
  const y = bookYear({ year: 2027, opening: { value: 1000, item_count: 100 }, purchases: [{ bought_at: "2027-01-02", total_cost: 500 }], sales: [] });
  assert.deepEqual([y.avg_cost, y.bought_count, y.missing_count, y.closing.item_count, y.closing.value], [10, 50, 1, 150, 1500]);
});

test("Skatt: enskild firma och aktiebolag", () => {
  const ef = efTax(30000, p);
  assert.equal(ef.egenavgifter, Math.round((30000 * 0.2897) / 1.2897)); // 6 739
  assert.equal(ef.skatt, Math.round((30000 - ef.egenavgifter) * 0.3385));
  assert.equal(efTax(800, p).egenavgifter, 0); // under 1 000 kr: inga egenavgifter
  assert.equal(efTax(-500, p).total, 0);
  // Statlig skatt bara på det som går över brytpunkten.
  assert.equal(efTax(30000, p, p.brytpunkt + 100000).skatt - efTax(30000, p).skatt, Math.round((30000 - ef.egenavgifter) * 0.2));
  const ab = abTax(30000, p);
  assert.deepEqual([ab.fasta, ab.bolagsskatt, ab.utdelningsskatt], [12000, Math.round(18000 * 0.206), Math.round((18000 - Math.round(18000 * 0.206)) * 0.2)]);
  assert.equal(abTax(5000, p).net, -7000);
  const be = abBreakEven(p);
  assert.ok(be > 40000 && be < 90000, `brytpunkt ${be}`);
  assert.ok(abTax(be + 1000, p).net > efTax(be + 1000, p).net && abTax(be - 1000, p).net < efTax(be - 1000, p).net);
});

test("Jämförelsen: moms bara över gränsen, lageravdrag 3 %, varningar", () => {
  const base = { year: 2027, sales: 50000, cogs: 10000, result: 30000, opening: { value: 11870 }, closing: { value: 10000 } };
  const a = taxCompare(base);
  assert.deepEqual([a.momsplikt, a.moms, a.lager_avdrag, a.overskott], [false, 0, 300, 29700]);
  assert.match(a.warnings.join(" "), /Ingen lön/);
  const b = taxCompare({ ...base, sales: 130000 }, { salary: 400000, first: false });
  assert.deepEqual([b.momsplikt, b.moms, b.lager_avdrag], [true, 24000, Math.round(0.03 * (10000 - 11870))]);
  assert.match(b.warnings.join(" "), /vinstmarginalen/);
  assert.match(taxCompare({ ...base, sales: 100000 }).warnings.join(" "), /närmar sig momsgränsen/);
  assert.equal(taxCompare(base, { fasta: 0 }).params.ab_fasta, 0);
});

test("Översikten i databasen: startlager, årets inköp, kostnader och försäljning, nästa år från utgående lager", async () => {
  const db = fakeD1();
  const NOW = "2028-06-01T00:00:00Z";
  await purchases(db, { op: "save", purchase: { title: "Loppis", source: "loppis", bought_at: "2027-04-01", total_cost: 330, item_count: 10 } }, NOW);
  await purchases(db, { op: "save", purchase: { title: "Gammalt lager", source: "gammalt", legacy: 1, bought_at: "2027-01-01", total_cost: 9999 } }, NOW);
  await books(db, { op: "expense_save", expense: { spent_at: "2027-05-01", amount: 200, category: "förpackning" } }, NOW);
  await books(db, { op: "sales_import", text: "2027-05-02; vinted; 1000; Paket; v1; 10" }, NOW);
  const o = await books(db, { op: "overview", year: 2027, fee: { fee_percent: 10 } }, NOW);
  // (11 870 + 330) / 367 = 33,24 kr per figur.
  assert.deepEqual([o.book.avg_cost, o.book.cogs, o.book.result, o.book.closing.item_count], [33, 332, 1000 - 332 - 200, 357]);
  assert.equal(o.tax.better, "ef");
  const next = await books(db, { op: "overview", year: 2028 }, NOW);
  assert.deepEqual(next.book.opening, o.book.closing);
  assert.deepEqual(await books(db, { op: "overview", year: 2026 }, NOW), { year: 2026, before_start: true, first_year: 2027 });
});
