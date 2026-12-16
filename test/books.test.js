import { test } from "node:test";
import assert from "node:assert/strict";
import { fakeD1 } from "./helpers/fake-d1.js";
import { books } from "../worker/src/books.js";
import { purchases } from "../worker/src/purchases.js";
import { booksCall } from "../lib/purchases.js";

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
