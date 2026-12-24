import { test } from "node:test";
import assert from "node:assert/strict";
import { fakeD1 } from "./helpers/fake-d1.js";
import { books } from "../worker/src/books.js";
import { purchases } from "../worker/src/purchases.js";
import { BOOK_OPS, booksCall } from "../lib/purchases.js";

const NOW = "2027-03-10T12:00:00Z";
const JPEG = "data:image/jpeg;base64,/9j/4AAQSkZJRg==";

test("Startlagret 2027 finns från början: 357 figurer för 11 870 kr", async () => {
  const db = fakeD1();
  const d = await books(db, { op: "list", year: 2027 }, NOW);
  assert.deepEqual(d.opening.map((o) => [o.year, o.value, o.item_count]), [[2027, 11870, 357]]);
  await books(db, { op: "opening_save", opening: { year: 2027, value: 12000, item_count: 360 } }, NOW);
  const after = await books(db, { op: "list", year: 2027 }, NOW);
  assert.deepEqual([after.opening[0].value, after.opening[0].item_count], [12000, 360]);
  assert.match(after.opening[0].note, /Vinted/); // anteckningen behålls
  await assert.rejects(books(db, { op: "opening_save", opening: { year: 2027, value: "" } }, NOW), /värde och antal/);
});

test("Kostnader: sparas per år och kategori, okänd kategori blir annat, kvitto sparas för sig", async () => {
  const db = fakeD1();
  const a = await books(db, { op: "expense_save", expense: { spent_at: "2027-03-01", amount: "149", category: "förpackning", note: "Bubbelplast", receipt: JPEG } }, NOW);
  await books(db, { op: "expense_save", expense: { spent_at: "2027-02-01", amount: 99.6, category: "konstig" } }, NOW);
  await books(db, { op: "expense_save", expense: { spent_at: "2026-12-31", amount: 500, category: "utrustning" } }, NOW);
  const d = await books(db, { op: "list", year: 2027 }, NOW);
  assert.deepEqual(d.expenses.map((e) => [e.spent_at, e.amount, e.category]), [["2027-03-01", 149, "förpackning"], ["2027-02-01", 100, "annat"]]);
  assert.equal(d.expenses_total, 249);
  assert.deepEqual(d.by_category, { förpackning: 149, annat: 100 });
  const rid = d.expenses[0].receipt_id;
  assert.ok(rid);
  assert.equal((await books(db, { op: "receipt", id: rid })).receipt.data, JPEG);
  // Tas kostnaden bort försvinner kvittot också.
  assert.deepEqual(await books(db, { op: "expense_delete", id: a.id }), { deleted: 1 });
  await assert.rejects(books(db, { op: "receipt", id: rid }), /finns inte/);
  assert.equal((await books(db, { op: "list", year: 2027 }, NOW)).expenses.length, 1);
});

test("Kostnader: belopp och datum krävs, kvittot måste vara en bild", async () => {
  const db = fakeD1();
  await assert.rejects(books(db, { op: "expense_save", expense: { spent_at: "2027-01-01" } }), /beloppet/);
  await assert.rejects(books(db, { op: "expense_save", expense: { amount: 10, spent_at: "igår" } }), /Datum/);
  await assert.rejects(books(db, { op: "expense_save", expense: { amount: 10, spent_at: "2027-01-01", receipt: "data:text/html;base64,PGI+" } }), /Ogiltigt kvittofoto/);
  await assert.rejects(books(db, { op: "expense_save", expense: { amount: 10, spent_at: "2027-01-01", receipt: `data:image/jpeg;base64,${"A".repeat(700000)}` } }), /för stort/);
});

test("Inköp kan få ett kvittofoto", async () => {
  const db = fakeD1();
  const { id } = await purchases(db, { op: "save", purchase: { title: "Loppis Hyltebruk", source: "loppis", total_cost: 120, item_count: 6, bought_at: "2027-04-02", receipt: JPEG } }, NOW);
  const { purchases: list } = await purchases(db, { op: "list" }, NOW);
  const p = list.find((x) => x.id === id);
  assert.equal(p.item_count, 6);
  assert.equal((await books(db, { op: "receipt", id: p.receipt_id })).receipt.data, JPEG);
});

test("Vercel släpper bara igenom kända åtgärder till verksamheten", async () => {
  process.env.APP_TOKEN ||= "test";
  assert.throws(() => booksCall({ op: "drop" }), /Okänd åtgärd/);
  const sent = [];
  const fetchImpl = async (url, init) => (sent.push([url, JSON.parse(init.body)]), { ok: true, json: async () => ({ ok: true, year: 2027 }) });
  const d = await booksCall({ op: "list", year: 2027 }, { fetchImpl });
  assert.equal(d.year, 2027);
  assert.match(sent[0][0], /\/data\/books$/);
});

test("Försäljning: Tradera automatiskt med beräknad avgift, övriga för hand, privata räknas inte", async () => {
  const db = fakeD1();
  const { own } = await import("../worker/src/own.js");
  await own(db, { op: "sales_upsert", rows: [
    { order_id: 1, item_id: "701", title: "Schleich häst 13773", quantity: 1, unit_price: 120, created_at: "2027-02-03T10:00:00Z", paid_at: "2027-02-04T08:00:00Z", updated_at: "a" },
    { order_id: 2, item_id: "702", title: "Barnvagn", quantity: 1, unit_price: 300, created_at: "2027-02-05T10:00:00Z", updated_at: "a" },
    { order_id: 3, item_id: "703", title: "Schleich ko", quantity: 2, unit_price: 50, created_at: "2026-12-30T10:00:00Z", updated_at: "a" },
  ] });
  await books(db, { op: "sale_save", sale: { sold_at: "2027-03-01", platform: "Vinted", price: "89 kr", title: "Schleich föl" } }, NOW);
  await books(db, { op: "sale_private", kind: "tradera", key: "2:702", private: true });
  const d = await books(db, { op: "sales", year: 2027, fee: { fee_percent: 10, fee_fixed: 0 } }, NOW);
  assert.deepEqual(d.sales.map((s) => [s.sold_at, s.platform, s.price, s.fee, s.private]), [
    ["2027-03-01", "vinted", 89, 0, 0],
    ["2027-02-05", "tradera", 300, 30, 1],
    ["2027-02-04", "tradera", 120, 12, 0],
  ]);
  assert.deepEqual([d.sales_totals.price, d.sales_totals.fee, d.sales_totals.count, d.sales_totals.private_price], [209, 12, 2, 300]);
  assert.deepEqual(d.sales_totals.by_platform, { vinted: 89, tradera: 120 });
  // Nästa synk från Tradera behåller markeringen privat.
  await own(db, { op: "sales_upsert", rows: [{ order_id: 2, item_id: "702", title: "Barnvagn", quantity: 1, unit_price: 300, created_at: "2027-02-05T10:00:00Z", paid_at: "2027-02-06T10:00:00Z", updated_at: "b" }] });
  const again = await books(db, { op: "sales", year: 2027 }, NOW);
  assert.equal(again.sales.find((s) => s.key === "2:702").private, 1);
});

test("Import av försäljning: rader eller JSON, samma ref läggs bara in en gång, fel rader rapporteras", async () => {
  const db = fakeD1();
  const text = "# Vinted januari\n2027-01-10; vinted; 95; Schleich sto 13811; gmail:abc\n2027-01-12;vinted;218.50 kr;Paket med 3 artiklar;gmail:def;3\nigår;vinted;10;fel";
  const a = await books(db, { op: "sales_import", text }, NOW);
  assert.deepEqual([a.added, a.skipped, a.errors.length], [2, 0, 1]);
  assert.match(a.errors[0], /datum/);
  const b = await books(db, { op: "sales_import", text: JSON.stringify([{ sold_at: "2027-01-10", platform: "vinted", price: 95, ref: "gmail:abc" }, { sold_at: "2027-01-20", platform: "blocket", price: 150, title: "Lampa", private: true, ref: "x1" }]) }, NOW);
  assert.deepEqual([b.added, b.skipped], [1, 1]);
  const d = await books(db, { op: "sales", year: 2027 }, NOW);
  assert.deepEqual([d.sales.length, d.sales_totals.price, d.sales_totals.private_price], [3, 314, 150]);
  assert.equal(d.sales.find((s) => s.price === 219).item_count, 3);
  await books(db, { op: "sale_delete", id: d.sales.find((s) => s.price === 219).id });
  assert.equal((await books(db, { op: "sales", year: 2027 }, NOW)).sales.length, 2);
});

test("Köparens land: bara landskod, går att ändra och överlever Traderas hämtning", async () => {
  const { own } = await import("../worker/src/own.js");
  assert.ok(BOOK_OPS.includes("sale_country")); // annars stoppar appens server anropet
  const db = fakeD1();
  const order = { order_id: 9, item_id: "901", title: "Schleich", quantity: 1, unit_price: 100, paid_at: "2027-03-01", created_at: "2027-03-01", updated_at: "a" };
  await own(db, { op: "sales_upsert", rows: [order] }, NOW);
  const { id } = await books(db, { op: "sale_save", sale: { sold_at: "2027-03-02", platform: "vinted", price: 90, buyer_country: "fi" } }, NOW);
  await books(db, { op: "sales_import", text: "2027-03-03; vinted; 80; Schleich; vinted:x; 1; NL\n2027-03-04; vinted; 70; Schleich; vinted:y; 1; Storgatan 1" }, NOW);
  await books(db, { op: "sale_country", kind: "tradera", key: "9:901", country: "SE" }, NOW);
  await own(db, { op: "sales_upsert", rows: [{ ...order, updated_at: "b" }] }, NOW);
  const land = async () => (await books(db, { op: "sales", year: 2027 }, NOW)).sales.map((s) => s.buyer_country);
  assert.deepEqual(await land(), [null, "NL", "FI", "SE"]);
  await books(db, { op: "sale_country", kind: "manual", key: String(id), country: "" }, NOW);
  assert.deepEqual(await land(), [null, "NL", null, "SE"]);
  await assert.rejects(books(db, { op: "sale_country", kind: "manual", key: String(id), country: "Finland, Åbo" }, NOW), /Okänt land/);
});
