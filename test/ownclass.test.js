import { test } from "node:test";
import assert from "node:assert/strict";
import { categorize, summarize } from "../lib/ownclass.js";
import { addCategories } from "../lib/campaign.js";

test("Kategorier: reservdel, sadel, parti, smurf, fantasy, tillbehör, häst, övriga djur", () => {
  assert.equal(categorize({ title: "Schleich reservdel Höhäck 10153469" }), "reservdelar");
  assert.equal(categorize({ title: "Schleich något", kind: "part" }), "reservdelar");
  assert.equal(categorize({ title: "Schleich sadel och träns – rosa/brun" }), "sadlar");
  assert.equal(categorize({ title: "Schleich westernsadel" }), "sadlar");
  assert.equal(categorize({ title: "Schleich parti 12 hästar" }), "partier");
  assert.equal(categorize({ title: "Schleich 6 st figurer" }), "partier");
  assert.equal(categorize({ title: "Schleich Smurf med kort 20013" }), "smurfar");
  assert.equal(categorize({ title: "Schleich figur", model: "20803" }), "smurfar", "smurfnummer");
  assert.equal(categorize({ title: "Schleich Bayala Elany 70596" }), "fantasy");
  assert.equal(categorize({ title: "Schleich Apricum 70430", catalog: { line: "Bayala", animal_group_sv: "Fantasy" } }), "fantasy");
  assert.equal(categorize({ title: "Schleich hästtäcke" }), "tillbehor");
  assert.equal(categorize({ title: "Schleich Horse Club Häststall 42195", catalog: { item_type: "accessory", animal_group_sv: "Hästar" } }), "tillbehor");
  assert.equal(categorize({ title: "Schleich Hannoveraner sto häst 13296" }), "hastar");
  assert.equal(categorize({ title: "Schleich Tinker 13773", catalog: { animal_group_sv: "Hästar", item_type: "figure" } }), "hastar");
  assert.equal(categorize({ title: "Schleich Fjällräv 14805", catalog: { animal_group_sv: "Vilda djur", item_type: "figure" } }), "djur");
});

test("Summering per kategori: visningar per annons och dag, bevakningar per 100, försäljning", () => {
  const items = [
    { category: "sadlar", price: 69, days: 10, views: 100, wishlist: 3, views_7d: 30 },
    { category: "sadlar", price: 69, days: 10, views: 60, wishlist: 0 },
    { category: "hastar", price: 99, days: 40, views: 80, wishlist: 1 },
  ];
  const sales = [{ category: "sadlar", unit_price: 69, quantity: 2 }, { category: "hastar", unit_price: 120, quantity: 1 }];
  const { all, categories } = summarize(items, sales);
  const sad = categories.find((c) => c.id === "sadlar");
  assert.deepEqual([sad.active, sad.views_per_day, sad.wish_per_100, sad.sold, sad.revenue, sad.avg_sold, sad.watched], [2, 8, 1.9, 2, 138, 69, 1]);
  assert.equal(categories.find((c) => c.id === "hastar").views_per_day, 2);
  assert.deepEqual([all.active, all.sold, all.views], [3, 3, 240]);
});

test("Kategori via appens annons (referensen) och katalogen", async () => {
  const items = [
    { id: "1", title: "Schleich del", ref: "G1" },
    { id: "2", title: "Schleich Tinker 13773", ref: null },
    { id: "3", title: "Schleich figur", ref: "G3" },
  ];
  await addCategories(items, {
    kinds: async () => ({ kinds: [{ id: "G1", kind: "part", model: null }, { id: "G3", kind: null, model: "70596" }] }),
    catalog: async (numbers) => ({ found: Object.fromEntries(numbers.map((n) => [n, n === "70596" ? { line: "Bayala", animal_group_sv: "Fantasy" } : { animal_group_sv: "Hästar", item_type: "figure" }])) }),
  });
  assert.deepEqual(items.map((i) => [i.category, i.model]), [["reservdelar", null], ["hastar", "13773"], ["fantasy", "70596"]]);
});
