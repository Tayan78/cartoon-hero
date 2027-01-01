// Lagret: acceptanstesterna för etapp 1 (syntetiska data, ingen produktionsdatabas).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fakeD1 } from "./helpers/fake-d1.js";
import { inventory, allocateOrder } from "../worker/src/inventory.js";
import { IMPORT_OPS } from "../worker/src/inventory-import.js";
import { purchases } from "../worker/src/purchases.js";
import { splitEven, splitProportional } from "../lib/inventory/alloc.js";

let clock = Date.parse("2026-12-19T09:00:00Z");
const tick = () => new Date((clock += 1000)).toISOString();
const inv = (db, body) => inventory(db, body, tick(), IMPORT_OPS);
const newDb = () => fakeD1();
async function buy(db, p = {}) {
  return (await purchases(db, { op: "save", purchase: { bought_at: "2026-12-19", source: "tradera", title: "Parti hästar", price: 1200, shipping: 99, item_count: 65, ...p } }, tick())).id;
}
// Ett mottaget parti med n exemplar i platsen loc.
async function stock(db, n, loc = "IN01", p = {}) {
  const purchase_id = await buy(db, { item_count: n, ...p });
  const r = await inv(db, { op: "receive", purchase_id, receipt_id: `R-${purchase_id}`, count: n, location: loc });
  return { purchase_id, ids: r.created };
}

test("Fördelning i ören summerar exakt", () => {
  assert.deepEqual(splitEven(10, 3), [4, 3, 3]);
  assert.throws(() => splitEven(100, 0), /noll/);
  assert.deepEqual(splitProportional(100, [6900, 8900]), [44, 56]);
  assert.deepEqual(splitProportional(10, [0, 0, 0]), [4, 3, 3], "jämnt när summan är noll");
  const p = splitProportional(1001, [1, 1, 1]);
  assert.equal(p.reduce((a, b) => a + b), 1001);
});

test("Migreringen kan återställas och köras igen", () => {
  const db = newDb();
  // Återställning i omvänd ordning: senaste migreringen först.
  for (const f of ["0024_receiving", "0023_inv_task_note", "0022_inventory"]) db.sqlite.exec(readFileSync(new URL(`../worker/rollback/${f}.down.sql`, import.meta.url), "utf8"));
  const names = db.sqlite.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND (name LIKE 'inv%' OR name IN ('locations', 'batch_receipts', 'import_runs'))").all();
  assert.equal(names.length, 0);
  const cols = db.sqlite.prepare("PRAGMA table_info(purchases)").all().map((c) => c.name);
  assert.ok(!cols.includes("batch_code") && cols.includes("receipt_id"), "befintliga kolumner kvar");
  db.sqlite.exec(readFileSync(new URL("../worker/migrations/0022_inventory.sql", import.meta.url), "utf8"));
});

test("Utan migrering (eller efter återställning): lagret säger att det inte är aktiverat", async () => {
  const db = fakeD1();
  for (const f of ["0024_receiving", "0023_inv_task_note", "0022_inventory"]) db.sqlite.exec(readFileSync(new URL(`../worker/rollback/${f}.down.sql`, import.meta.url), "utf8"));
  assert.deepEqual(await inventory(db, { op: "status" }), { enabled: false });
  await assert.rejects(inventory(db, { op: "items" }), /inte aktiverat/);
});

test("1. 65 figurer för 1 200 kr + 99 kr frakt, mottaget två gånger med samma ID", async () => {
  const db = newDb();
  const purchase_id = await buy(db);
  const first = await inv(db, { op: "receive", purchase_id, receipt_id: "M-1", count: 65, location: "in01" });
  const again = await inv(db, { op: "receive", purchase_id, receipt_id: "M-1", count: 65, location: "IN01" });
  assert.equal(again.repeated, true);
  assert.deepEqual(again.created, first.created);
  assert.equal(first.batch_code, "P-2026-001");
  assert.deepEqual([first.expected, first.received, first.deviation, first.preliminary], [65, 65, 0, true]);
  const { items } = await inv(db, { op: "items", purchase_id, limit: 1000 });
  assert.equal(items.length, 65);
  const costs = items.map((i) => i.cost_ore);
  assert.equal(costs.reduce((a, b) => a + b), 129900);
  assert.equal(costs.filter((c) => c === 1998).length, 35);
  assert.equal(costs.filter((c) => c === 1999).length, 30);
  // Restören i stabil ID-ordning: de första 30 får 1999.
  const sorted = [...items].sort((a, b) => a.seq - b.seq);
  assert.ok(sorted.slice(0, 30).every((i) => i.cost_ore === 1999));
  assert.ok(items.every((i) => i.location === "IN01" && i.cost_source === "preliminär"));
  // Stängt parti: kostnaden blir slutlig.
  await inv(db, { op: "close_batch", purchase_id });
  assert.ok((await inv(db, { op: "items", purchase_id, limit: 1000 })).items.every((i) => i.cost_source === "fördelad"));
  // Noll exemplar blockeras.
  const empty = await buy(db, { item_count: 3 });
  await assert.rejects(inv(db, { op: "receive", purchase_id: empty, receipt_id: "M-0", count: 0 }), /noll/);
});

test("Avvikelse och korrigering med historik och effekt på sålda", async () => {
  const db = newDb();
  const purchase_id = await buy(db, { price: 100, shipping: 0, item_count: 5 });
  const r = await inv(db, { op: "receive", purchase_id, receipt_id: "M-2", count: 4, location: "IN01" });
  assert.equal(r.deviation, -1);
  assert.ok((await inv(db, { op: "items", purchase_id })).items.every((i) => i.cost_ore === 2500));
  // Ett exemplar säljs och skickas, sedan visar det sig att ett annat inte finns.
  await inv(db, { op: "link", channel: "tradera", external_id: "T1", price: 50, item_ids: [r.created[0]] });
  const s = await inv(db, { op: "sale", channel: "tradera", external_order_id: "O1", lines: [{ external_id: "T1", price: 50 }] });
  await inv(db, { op: "order_status", order_id: s.order_id, status: "skickad" });
  const v = await inv(db, { op: "void_item", item_id: r.created[3], reason: "felräknat" });
  assert.equal(v.remaining, 3);
  assert.deepEqual(v.affected_sold, [{ id: r.created[0], old: 2500, new: 3334 }]);
  const { events } = await inv(db, { op: "history", item_id: r.created[0] });
  assert.ok(events.some((e) => e.kind === "kostnad" && e.old_value === "2500" && e.new_value === "3334"));
});

test("2. Flytta 15 exemplar från IN01 till A04", async () => {
  const db = newDb();
  const { ids } = await stock(db, 20);
  const before = (await inv(db, { op: "dashboard" })).in_stock;
  const m = await inv(db, { op: "move", ids: ids.slice(0, 15), to: "a04" });
  assert.deepEqual([m.moved, m.from, m.to], [15, { IN01: 15 }, "A04"]);
  assert.equal((await inv(db, { op: "items", location: "A04" })).items.length, 15);
  assert.equal((await inv(db, { op: "dashboard" })).in_stock, before, "totalt saldo oförändrat");
  for (const id of ids.slice(0, 15)) {
    const { events } = await inv(db, { op: "history", item_id: id });
    assert.equal(events.filter((e) => e.kind === "flytt" && e.old_value === "IN01" && e.new_value === "A04").length, 1);
  }
});

test("3. Samma häst på två kanaler, såld på Tradera, ordern inläst två gånger", async () => {
  const db = newDb();
  const { ids } = await stock(db, 1);
  await inv(db, { op: "link", channel: "tradera", external_id: "757417367", price: 62, item_ids: ids });
  await inv(db, { op: "link", channel: "vinted", external_id: "V-55", price: 60, url: "https://www.vinted.se/items/55", item_ids: ids });
  const order = { op: "sale", channel: "tradera", external_order_id: "T-900", lines: [{ external_id: "757417367", price: 62 }] };
  const a = await inv(db, order);
  const b = await inv(db, order);
  assert.equal(b.repeated, true);
  assert.equal(b.order_id, a.order_id);
  assert.equal((await inv(db, { op: "items", filter: "reserverat" })).items.length, 1);
  const { tasks } = await inv(db, { op: "tasks" });
  assert.equal(tasks.length, 1);
  assert.deepEqual([tasks[0].kind, tasks[0].channel, tasks[0].url, tasks[0].listing_status], ["avpublicera", "vinted", "https://www.vinted.se/items/55", "spärrad"]);
  assert.equal((await inv(db, { op: "dashboard" })).risk, 1);
  await assert.rejects(inv(db, { op: "task_done", id: tasks[0].id }), /Bekräfta/);
  await inv(db, { op: "task_done", id: tasks[0].id, confirmed: true });
  const l = (await inv(db, { op: "listings", item_id: ids[0] })).listings.find((x) => x.channel === "vinted");
  assert.equal(l.status, "avpublicerad", "bekräftad extern avpublicering skiljs från lokal spärr");
});

test("4. Paket med åtta hästar för 179 kr, konkurrerande order stoppas", async () => {
  const db = newDb();
  const { ids } = await stock(db, 8);
  await inv(db, { op: "link", channel: "tradera", external_id: "PAKET-8", price: 179, item_ids: ids });
  await inv(db, { op: "link", channel: "vinted", external_id: "V-1", price: 30, item_ids: [ids[2]] });
  const w = (await inv(db, { op: "link", channel: "tradera", external_id: "T-SINGLE", price: 25, item_ids: [ids[3]] })).warnings;
  assert.match(w[0], /styckannons och paket/);
  const s = await inv(db, { op: "sale", channel: "tradera", external_order_id: "P1", lines: [{ external_id: "PAKET-8", price: 179 }] });
  assert.deepEqual([s.lines.length, s.pick_list.length, s.order.total_ore], [1, 8, 17900]);
  assert.equal((await inv(db, { op: "items", filter: "reserverat" })).items.length, 8);
  const c = await inv(db, { op: "sale", channel: "vinted", external_order_id: "V-ORDER", lines: [{ external_id: "V-1", price: 30 }] });
  assert.equal(c.blocked, true);
  assert.equal(c.conflicts[0].item_id, ids[2]);
  assert.equal((await inv(db, { op: "orders" })).orders.length, 1, "ingen halv order sparad");
  // Två uppgifter: Vinted-annonsen och styckannonsen på Tradera.
  assert.equal((await inv(db, { op: "tasks" })).tasks.length, 2);
});

test("Samtidiga order: databasen släpper bara igenom en reservation", async () => {
  const db = newDb();
  const { ids } = await stock(db, 1);
  await inv(db, { op: "link", channel: "tradera", external_id: "A", item_ids: ids });
  await inv(db, { op: "link", channel: "vinted", external_id: "B", item_ids: ids });
  const [x, y] = await Promise.all([
    inv(db, { op: "sale", channel: "tradera", external_order_id: "1", lines: [{ external_id: "A", price: 50 }] }),
    inv(db, { op: "sale", channel: "vinted", external_order_id: "2", lines: [{ external_id: "B", price: 50 }] }),
  ]);
  assert.equal([x, y].filter((r) => r.blocked).length, 1);
  assert.equal(db.sqlite.prepare("SELECT COUNT(*) AS n FROM inv_reservations WHERE released_at IS NULL").get().n, 1);
  assert.throws(() => db.sqlite.exec(`INSERT INTO inv_reservations (item_id, order_id, created_at) VALUES ('${ids[0]}', 99, 'x')`), /UNIQUE/);
});

test("5. Två annonser i samma order, plocklista, avbrott före utskick", async () => {
  const db = newDb();
  const { ids } = await stock(db, 2);
  await inv(db, { op: "move", ids: [ids[1]], to: "A01" });
  await inv(db, { op: "link", channel: "tradera", external_id: "X1", price: 69, item_ids: [ids[0]] });
  await inv(db, { op: "link", channel: "tradera", external_id: "X2", price: 89, item_ids: [ids[1]] });
  const s = await inv(db, { op: "sale", channel: "tradera", external_order_id: "O-2", fees: 15.8, lines: [{ external_id: "X1", price: 69 }, { external_id: "X2", price: 89 }] });
  assert.equal((await inv(db, { op: "orders" })).orders.length, 1);
  assert.deepEqual(s.pick_list.map((p) => p.location), ["A01", "IN01"], "sorterad på lagerplats");
  assert.equal(s.order.total_ore, 15800);
  const picked = await inv(db, { op: "pick", order_id: s.order_id, item_id: ids[0] });
  assert.equal(picked.pick_list.find((p) => p.item_id === ids[0]).picked, 1);
  await inv(db, { op: "order_status", order_id: s.order_id, status: "avbruten" });
  assert.equal((await inv(db, { op: "items", filter: "reserverat" })).items.length, 0);
  const { items } = await inv(db, { op: "items" });
  assert.ok(items.every((i) => i.status === "i_lager" && !i.reserved_order));
  const ls = (await inv(db, { op: "listings" })).listings;
  assert.ok(ls.every((l) => l.status !== "aktiv"), "ingen automatisk återpublicering");
});

test("7. Retur efter utskick: säljbar först efter kontroll, återbetalning räknas en gång", async () => {
  const db = newDb();
  const { purchase_id, ids } = await stock(db, 2, "IN01", { price: 100, shipping: 0 });
  await inv(db, { op: "link", channel: "tradera", external_id: "R1", price: 80, item_ids: [ids[0]] });
  const s = await inv(db, { op: "sale", channel: "tradera", external_order_id: "OR", fees: 8, lines: [{ external_id: "R1", price: 80 }] });
  await inv(db, { op: "order_status", order_id: s.order_id, status: "skickad" });
  let b = await inv(db, { op: "batch", purchase_id });
  assert.deepEqual([b.counts.shipped, b.economics.paid_net_ore, b.economics.remaining_to_recover_ore], [1, 7200, 2800]);
  await inv(db, { op: "return", order_id: s.order_id });
  await inv(db, { op: "link", channel: "vinted", external_id: "R1-V", item_ids: [ids[0]] });
  const blocked = await inv(db, { op: "sale", channel: "vinted", external_order_id: "VR", lines: [{ external_id: "R1-V", price: 70 }] });
  assert.equal(blocked.blocked, true, "inte säljbar före kontroll");
  await inv(db, { op: "refund", order_id: s.order_id, amount: 80, ref: "ÅB-1" });
  await inv(db, { op: "refund", order_id: s.order_id, amount: 80, ref: "ÅB-1" });
  b = await inv(db, { op: "batch", purchase_id });
  assert.equal(b.economics.paid_net_ore, -800, "80 kr återbetalt en gång: 72 − 80 = −8 kr");
  await assert.rejects(inv(db, { op: "return_check", item_id: ids[0], ok: true }), /plats/);
  await inv(db, { op: "return_check", item_id: ids[0], ok: true, location: "A02", condition: "fint" });
  const ok = await inv(db, { op: "sale", channel: "vinted", external_order_id: "VR2", lines: [{ external_id: "R1-V", price: 70 }] });
  assert.ok(ok.order_id && !ok.blocked);
});

test("Saknade exemplar vid inventering spärras tills de återfunnits", async () => {
  const db = newDb();
  const { ids } = await stock(db, 3, "B01");
  const { ids: other } = await stock(db, 1, "C01");
  const preview = await inv(db, { op: "stocktake", location: "B01", found: [ids[0], ids[1], other[0], "S99999"] });
  assert.deepEqual([preview.saved, preview.found.length, preview.missing, preview.unexpected[0].id, preview.unknown], [false, 2, [ids[2]], other[0], ["S99999"]]);
  assert.equal((await inv(db, { op: "items", filter: "saknas" })).items.length, 0, "förhandsvisning sparar inget");
  await inv(db, { op: "stocktake", location: "B01", found: [ids[0], ids[1], other[0]], dry_run: false });
  assert.equal((await inv(db, { op: "items", filter: "saknas" })).items.length, 1);
  assert.equal((await inv(db, { op: "items", location: "B01" })).items.length, 4, "det oväntade flyttades hit");
  await inv(db, { op: "link", channel: "tradera", external_id: "M", item_ids: [ids[2]] });
  assert.equal((await inv(db, { op: "sale", channel: "tradera", external_order_id: "M1", lines: [{ external_id: "M", price: 10 }] })).blocked, true);
  assert.equal((await inv(db, { op: "tasks" })).tasks.filter((t) => t.kind === "utred").length, 1);
  await inv(db, { op: "stocktake", location: "B01", found: [ids[0], ids[1], ids[2], other[0]], dry_run: false });
  assert.equal((await inv(db, { op: "tasks" })).tasks.filter((t) => t.kind === "utred").length, 0, "återfunnen");
});

test("Orderns belopp och kostnader fördelas exakt per exemplar", () => {
  const a = allocateOrder({ fees_ore: 1001, shipping_ore: 0 }, [{ price_ore: 17900, items: ["a", "b", "c"] }, { price_ore: 6900, items: ["d"] }]);
  const sum = (k) => [...a.values()].reduce((s, x) => s + x[k], 0);
  assert.deepEqual([sum("revenue"), sum("cost")], [24800, 1001]);
  assert.equal(a.get("a").basis, "jämn");
});

test("Startsidan räknar det som kräver åtgärd", async () => {
  const db = newDb();
  const purchase_id = await buy(db, { item_count: 3 });
  await inv(db, { op: "receive", purchase_id, receipt_id: "D1", count: 3 });
  const d = await inv(db, { op: "dashboard" });
  assert.deepEqual([d.no_location, d.unpublished, d.to_pack, d.risk, d.in_stock], [3, 3, 0, 0, 3]);
});

// ---------- import ----------
import { makeXlsx } from "./helpers/make-xlsx.js";
import { readXlsx } from "../public/xlsx.js";

const EXPORT = {
  "Tradera aktiva annonser": [
    ["Annons-ID", "Titel", "Typ", "Pris (kr)", "Visningar", "Bevakningar", "Slutar", "Egen referens", "Länk"],
    ["757417367", "Schleich Häst Shetlandsponny Sto", "Köp nu", 62, 73, 8, "2026-12-23", "G1793030607184", "https://www.tradera.com/item/1/757417367"],
    ["757418176", "Schleich Paket 8 hästar", "Köp nu", 179, 41, 5, "2026-12-23", "", ""],
    ["", "Rad utan id", "Köp nu", 10, 0, 0, "", "", ""],
  ],
  "Tradera osålda 120 dagar": [["Annons-ID", "Titel", "Pris (kr)"], ["700000001", "Gammal osåld", 50]],
  "Tradera försäljning": [
    ["Ordernr", "Datum", "Annons-ID", "Titel", "Pris (kr)", "Antal artiklar i ordern"],
    ["9001", "2026-11-02", "700000002", "Häst A", 69, 2],
    ["9001", "2026-11-02", "700000003", "Häst B", 89, 2],
  ],
  "Vinted försäljning": [
    ["Datum", "Artiklar (som i Vinteds mejl)", "Antal artiklar", "Belopp (kr)", "Status", "Artikellistan avkortad"],
    ["2026-10-05", "Schleich häst", "1", "120,00 kr", "Slutförd", "Schleich häst"],
    ["2026-10-06", "", "flera", "", "Slutförd", ""],
  ],
  "Vinted avbrutna": [["Datum", "Artiklar (som i Vinteds mejl)"], ["2026-10-05", "Schleich häst"], ["2026-09-01", "Okänd"]],
};

test("Xlsx-läsaren läser flikar, rubriker, text och tal", async () => {
  const sheets = await readXlsx(makeXlsx(EXPORT));
  assert.deepEqual(Object.keys(sheets), Object.keys(EXPORT));
  assert.equal(sheets["Tradera aktiva annonser"].length, 3);
  assert.deepEqual(sheets["Tradera aktiva annonser"][0]["Pris (kr)"], 62);
  assert.equal(sheets["Vinted försäljning"][1]["Antal artiklar"], "flera");
  assert.equal(sheets["Vinted försäljning"][1]["Belopp (kr)"], null);
});

test("6. Samma export två gånger: inga extra annonser, exemplar eller order", async () => {
  const db = newDb();
  const sheets = await readXlsx(makeXlsx(EXPORT));
  const p = await inv(db, { op: "import_preview", file_name: "test.xlsx", sheets });
  assert.deepEqual(p.counts, { ny: 6, matchad: 1, osäker: 1, fel: 1 });
  assert.equal(p.rows.find((r) => r.row === 4 && r.sheet.startsWith("Tradera aktiva")).status, "fel");
  const a = await inv(db, { op: "import_apply", file_name: "test.xlsx", sheets });
  assert.deepEqual([a.created.listings, a.created.orders, a.review], [2, 3, 1]);
  const b = await inv(db, { op: "import_apply", file_name: "test.xlsx", sheets });
  assert.equal(b.repeated, true);
  const count = (t) => db.sqlite.prepare(`SELECT COUNT(*) AS n FROM ${t}`).get().n;
  assert.deepEqual([count("inv_listings"), count("inv_orders"), count("inventory_items")], [2, 3, 0], "historik skapar inget saldo");
  // En något ändrad fil (ny hash) med samma rader skapar inte heller dubbletter.
  const again = await inv(db, { op: "import_apply", file_name: "ny.xlsx", sheets: { ...sheets, "Tradera osålda 120 dagar": [] } });
  assert.deepEqual([again.created.listings, again.created.orders], [0, 0]);
  assert.equal(count("inv_orders"), 3);
  // Vinted-paket utan innehåll: okänt belopp, ingen påhittad modell eller pris.
  const empty = db.sqlite.prepare("SELECT o.total_ore, o.item_count, l.title, l.price_ore, l.listing_id FROM inv_orders o JOIN inv_order_lines l ON l.order_id = o.id WHERE o.channel = 'vinted' AND o.sold_at = '2026-10-06'").get();
  assert.deepEqual({ ...empty }, { total_ore: null, item_count: null, title: null, price_ore: null, listing_id: null });
  assert.equal(db.sqlite.prepare("SELECT status FROM inv_orders WHERE channel = 'vinted' AND sold_at = '2026-10-05'").get().status, "avbruten", "avbruten enligt fliken Vinted avbrutna");
  // Tradera-ordern: en order med två rader, priset räknat en gång per rad.
  const t = db.sqlite.prepare("SELECT total_ore, item_count, (SELECT COUNT(*) FROM inv_order_lines WHERE order_id = inv_orders.id) AS lines FROM inv_orders WHERE external_order_id = '9001'").get();
  assert.deepEqual({ ...t }, { total_ore: 15800, item_count: 2, lines: 2 });
});

test("Import: låda för låda, ingen återaktivering, återställning utan att radera senare arbete", async () => {
  const db = newDb();
  const sheets = await readXlsx(makeXlsx(EXPORT));
  const a = await inv(db, { op: "import_apply", file_name: "test.xlsx", sheets });
  const { listings } = await inv(db, { op: "import_boxes" });
  assert.equal(listings.length, 2);
  const pkg = listings.find((l) => l.external_id === "757418176");
  const c1 = await inv(db, { op: "import_create_items", listing_id: pkg.id, count: 8, location: "a01" });
  const c2 = await inv(db, { op: "import_create_items", listing_id: pkg.id, count: 8, location: "A01" });
  assert.equal(c1.created.length, 8);
  assert.equal(c2.repeated, true);
  const items = (await inv(db, { op: "items", location: "A01" })).items;
  assert.equal(items.length, 8);
  assert.ok(items.every((i) => i.batch_code === "INGÅENDE-LAGER-2026" && i.cost_ore === null && i.cost_source === "okänd"));
  // Såld efter importen: en gammal export får inte göra annonsen aktiv igen.
  await inv(db, { op: "sale", channel: "tradera", external_order_id: "NY-1", lines: [{ external_id: "757418176", price: 179 }] });
  await inv(db, { op: "import_apply", file_name: "gammal.xlsx", sheets: { "Tradera aktiva annonser": sheets["Tradera aktiva annonser"] } });
  assert.equal((await inv(db, { op: "listings", q: "757418176" })).listings[0].status, "såld");
  // Återställ den första importen: paketannonsen har senare arbete och behålls.
  const u = await inv(db, { op: "import_undo", run_id: a.run_id });
  assert.ok(u.kept.some((k) => k.startsWith("annons")));
  assert.equal((await inv(db, { op: "listings", q: "757418176" })).listings.length, 1);
  assert.equal((await inv(db, { op: "listings", q: "757417367" })).listings.length, 0, "orörd annons togs bort");
  assert.equal((await inv(db, { op: "items", location: "A01" })).items.length, 8, "exemplaren finns kvar");
});

test("Ett tillfälligt databasfel visas som det är, inte som att lagret saknas", async () => {
  const broken = (message) => ({ prepare: () => ({ all: async () => { throw new Error(message); } }) });
  await assert.rejects(inventory(broken("D1_ERROR: storage operation exceeded timeout"), { op: "dashboard" }), /exceeded timeout/);
  await assert.rejects(inventory(broken("D1_ERROR: no such table: inventory_items"), { op: "dashboard" }), /inte aktiverat/);
});
