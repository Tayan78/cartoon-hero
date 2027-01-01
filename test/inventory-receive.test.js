// Mottagning i grupper: arbetsorderns acceptanstester (syntetiska data).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fakeD1 } from "./helpers/fake-d1.js";
import { bookYear } from "../lib/books.js";
import { inventory } from "../worker/src/inventory.js";
import { APP_ADS_OPS } from "../worker/src/inventory-ads.js";
import { syncTraderaSales } from "../worker/src/inventory-sync.js";

const NOW = "2027-01-10T18:00:00.000Z";
const inv = (db, body, now = NOW) => inventory(db, body, now, APP_ADS_OPS);
const purchase = (db, id, fields = {}) => {
  const f = { title: `Parti ${id}`, total_cost: 1800, item_count: null, ...fields };
  db.sqlite.prepare("INSERT INTO purchases (id, created_at, bought_at, source, title, price, shipping, total_cost, item_count, status) VALUES (?1, ?2, '2027-01-05', 'tradera', ?3, ?4, ?5, ?6, ?7, 'öppen')").run(id, NOW, f.title, f.price ?? null, f.shipping ?? null, f.total_cost ?? null, f.item_count);
};
// 35 hästar + 10 föl + 12 andra djur = 57 standard, 8 ryttare premium, 5 sadlar + 5 träns + 4 täcken = 14 tillbehör.
const BIG = { premium: { count: 8 }, standard: { count: 57 }, tillbehor: { count: 14 } };

test("1. 1 800 kr: 79 exemplar, 70 räknade delar, 5 kasserade, exakt 180 000 öre", async () => {
  const db = fakeD1();
  purchase(db, 1);
  const r = await inv(db, { op: "receive_groups", purchase_id: 1, receipt_id: "R1", location: "IN01", groups: BIG, parts: [{ article: "Staketdel", qty: 40 }, { article: "Rött äpple", qty: 30 }], kassation: { count: 5, reason: "trasiga" } });
  assert.equal(r.created.length, 79);
  assert.equal(r.summary.total, 154);
  assert.equal(r.summary.text, "79 exemplar, 70 räknade delar, 5 kasserade");
  const costs = db.sqlite.prepare("SELECT cost_ore, COUNT(*) AS n FROM inventory_items WHERE purchase_id = 1 GROUP BY cost_ore ORDER BY cost_ore DESC").all();
  assert.deepEqual(costs.map((c) => [c.cost_ore, c.n]), [[2279, 38], [2278, 41]]);
  assert.equal(db.sqlite.prepare("SELECT SUM(cost_ore) AS s FROM inventory_items WHERE purchase_id = 1").get().s, 180000);
  const classes = db.sqlite.prepare("SELECT class, COUNT(*) AS n FROM inventory_items GROUP BY class ORDER BY class").all();
  assert.deepEqual(classes.map((c) => [c.class, c.n]), [["A", 65], ["B", 14]]);
  const b = await inv(db, { op: "batch", purchase_id: 1 });
  assert.deepEqual([b.classes.items, b.classes.parts_qty, b.classes.kassation], [79, 70, 5]);
  assert.deepEqual([b.classes.cost.on_items_ore, b.classes.cost.parts_ore, b.classes.cost.unallocated_ore], [180000, 0, 0], "hela kostnaden går att stämma av");
});

test("2. Samma inköp med en oräknad påse: 79 exemplar, ingen exakt totalsumma, påsen väntar", async () => {
  const db = fakeD1();
  purchase(db, 1);
  const r = await inv(db, { op: "receive_groups", purchase_id: 1, receipt_id: "R1", location: "IN01", groups: BIG, bags: { count: 1, location: "PÅSE1" }, kassation: { count: 5 } });
  assert.equal(r.created.length, 79);
  assert.equal(r.summary.total, null);
  assert.equal(r.summary.text, "79 exemplar, 1 oräknad påse, 5 kasserade");
  assert.deepEqual(r.bags.map((b) => b.id), ["P001-1"]);
  const p = await inv(db, { op: "parts" });
  assert.equal(p.bags[0].status, "oräknad");
  // Kostnaden blockeras inte av påsen: fotografering och försäljning kan börja.
  assert.equal(db.sqlite.prepare("SELECT COUNT(*) AS n FROM inventory_items WHERE cost_ore IS NULL").get().n, 0);
});

test("3. Avbrott efter 12 hästar, omladdning och dubbeltryck: en mottagning, tolv exemplar", async () => {
  const db = fakeD1();
  purchase(db, 1, { total_cost: 600 });
  // Utkastet sparas och kan hämtas igen efter omladdning (påverkar inget saldo).
  const draft = { groups: { standard: { count: 12 } }, location: "IN01" };
  const s1 = await inv(db, { op: "receive_draft_save", purchase_id: 1, receipt_id: "R1", data: draft, base_version: 0, device: "iphone" });
  assert.equal(s1.version, 1);
  assert.equal(db.sqlite.prepare("SELECT COUNT(*) AS n FROM inventory_items").get().n, 0, "utkast påverkar inte saldot");
  const ctx = await inv(db, { op: "receive_context", purchase_id: 1 });
  assert.deepEqual(ctx.draft.data, draft);
  assert.equal(ctx.draft.receipt_id, "R1");
  // En annan enhet med äldre version skriver inte över.
  const stale = await inv(db, { op: "receive_draft_save", purchase_id: 1, receipt_id: "R1", data: { groups: {} }, base_version: 0, device: "ipad" });
  assert.equal(stale.conflict, true);
  assert.deepEqual(stale.draft.data, draft);
  // Dubbeltryck: två samtidiga bekräftelser med samma mottagnings-ID.
  const body = { op: "receive_groups", purchase_id: 1, receipt_id: "R1", ...ctx.draft.data };
  const [a, b] = await Promise.all([inv(db, body), inv(db, body)]);
  assert.equal(a.created.length + 0, 12);
  assert.deepEqual(b.created, a.created);
  // Bruten anslutning efter serverns bekräftelse: appen skickar samma sak igen.
  const again = await inv(db, body);
  assert.equal(again.repeated, true);
  assert.deepEqual(again.created, a.created);
  assert.equal(db.sqlite.prepare("SELECT COUNT(*) AS n FROM batch_receipts").get().n, 1);
  assert.equal(db.sqlite.prepare("SELECT COUNT(*) AS n FROM inventory_items").get().n, 12);
  assert.equal(db.sqlite.prepare("SELECT COUNT(*) AS n FROM inv_receipt_drafts").get().n, 0, "utkastet tas bort vid bekräftelse");
  assert.equal((await inv(db, { op: "receive_draft_save", purchase_id: 1, receipt_id: "R1", data: draft, base_version: 1 })).done, true);
});

test("4. 16 äpplen finns, 12 sorteras fram ur en påse, samma åtgärd igen efter timeout: 28, två ursprung", async () => {
  const db = fakeD1();
  purchase(db, 1, { total_cost: 200 });
  purchase(db, 2, { total_cost: 300 });
  await inv(db, { op: "receive_groups", purchase_id: 1, receipt_id: "R1", location: "C01", groups: { standard: { count: 2 } }, parts: [{ article: "Rött äpple", qty: 16 }] });
  const r2 = await inv(db, { op: "receive_groups", purchase_id: 2, receipt_id: "R2", location: "IN02", groups: { standard: { count: 3 } }, bags: { count: 1 } });
  const bag = r2.bags[0].id;
  const sort = { op: "bag_sort", bag_id: bag, ref: "SORT-1", lines: [{ article: "rött  äpple", qty: 12, location: "C01" }] };
  await inv(db, sort);
  const again = await inv(db, sort);
  assert.equal(again.repeated, true);
  const p = await inv(db, { op: "parts", q: "äpple" });
  assert.equal(p.parts.length, 1);
  assert.equal(p.parts[0].qty, 28);
  assert.deepEqual(p.parts[0].origins.map((o) => [o.purchase_id, o.qty]).sort(), [[1, 16], [2, 12]]);
  assert.equal(db.sqlite.prepare("SELECT COUNT(*) AS n FROM purchases").get().n, 2, "inget nytt inköp");
  // Påsen är fortfarande oräknad tills den töms; tom påse kan inte sorteras mer.
  assert.equal(p.bags.find((b) => b.id === bag).status, "oräknad");
  await inv(db, { op: "bag_status", bag_id: bag, status: "tom" });
  const blocked = await inv(db, { op: "bag_sort", bag_id: bag, ref: "SORT-2", lines: [{ article: "Rött äpple", qty: 1 }] });
  assert.equal(blocked.blocked, true);
  // Uttag FIFO: äldsta partiet först, aldrig negativt.
  const out = await inv(db, { op: "parts_out", article: "Rött äpple", qty: 20, ref: "OUT-1" });
  assert.deepEqual(out.taken, [{ purchase_id: 1, qty: 16 }, { purchase_id: 2, qty: 4 }]);
  assert.equal((await inv(db, { op: "parts_out", article: "Rött äpple", qty: 9, ref: "OUT-2" })).blocked, true);
  // Historiken är spårbar.
  const ev = db.sqlite.prepare("SELECT kind, new_value, reason FROM inventory_events WHERE kind IN ('sortering', 'påse') ORDER BY id").all();
  assert.deepEqual(ev.map((e) => e.kind), ["påse", "sortering", "påse"]);
});

test("5. En osäker figur blir premium efter att en annan sålts: nytt exemplar, kostnadsändring, historik", async () => {
  const db = fakeD1();
  purchase(db, 1, { total_cost: 300 });
  const r = await inv(db, { op: "receive_groups", purchase_id: 1, receipt_id: "R1", location: "IN01", groups: { standard: { count: 2 } }, utred: { count: 1 } });
  assert.deepEqual(db.sqlite.prepare("SELECT cost_ore FROM inventory_items ORDER BY seq").all().map((x) => x.cost_ore), [15000, 15000]);
  // Sälj och skicka det första.
  await inv(db, { op: "link", channel: "tradera", external_id: "9001", item_ids: [r.created[0]] });
  const o = await inv(db, { op: "sale", channel: "tradera", external_order_id: "A1", lines: [{ external_id: "9001", price_ore: 20000 }] });
  await inv(db, { op: "order_status", order_id: o.order_id, status: "skickad" });
  const res = await inv(db, { op: "resolve_utred", purchase_id: 1, ref: "U-1", to: "premium", location: "A01" });
  assert.equal(res.created.length, 1);
  assert.equal(res.utred_left, 0);
  assert.deepEqual([res.cost_before_ore, res.cost_after_ore], [15000, 10000]);
  assert.deepEqual(res.affected_sold, [{ id: r.created[0], old: 15000, new: 10000 }]);
  const ev = db.sqlite.prepare("SELECT item_id, old_value, new_value FROM inventory_events WHERE kind = 'kostnad' ORDER BY id").all();
  assert.equal(ev.length, 2, "kostnadsändringen loggas för båda befintliga");
  // Samma beslut igen (omförsök) skapar inget nytt; inget mer att utreda stoppas.
  assert.equal((await inv(db, { op: "resolve_utred", purchase_id: 1, ref: "U-1", to: "premium" })).repeated, true);
  assert.equal((await inv(db, { op: "resolve_utred", purchase_id: 1, ref: "U-2", to: "standard" })).blocked, true);
  assert.equal(db.sqlite.prepare("SELECT COUNT(*) AS n FROM inventory_items").get().n, 3);
});

test("6. Bara reservdelar för 300 kr, och bara kassation: ingen division med noll, allt spårbart", async () => {
  const db = fakeD1();
  purchase(db, 1, { total_cost: 300 });
  await inv(db, { op: "receive_groups", purchase_id: 1, receipt_id: "R1", parts: [{ article: "Staketdel", qty: 25 }] });
  const c = (await inv(db, { op: "batch", purchase_id: 1 })).classes;
  assert.deepEqual([c.items, c.parts_qty, c.cost.parts_ore, c.cost.unallocated_ore], [0, 25, 30000, 0], "hela kostnaden ligger på C-partiet");
  purchase(db, 2, { total_cost: 300 });
  await inv(db, { op: "receive_groups", purchase_id: 2, receipt_id: "R2", kassation: { count: 4, reason: "trasigt" } });
  const d = (await inv(db, { op: "batch", purchase_id: 2 })).classes;
  assert.deepEqual([d.items, d.kassation, d.cost.unallocated_ore, d.cost.loss_decided], [0, 4, 30000, false]);
  assert.equal(d.state.can_decide_loss, false, "inte förrän hela leveransen är bekräftad");
  await assert.rejects(inv(db, { op: "decide_loss", purchase_id: 2, confirm: true }), /Allt levererat/);
  await inv(db, { op: "delivered", purchase_id: 2 });
  const d2 = (await inv(db, { op: "batch", purchase_id: 2 })).classes;
  assert.match(d2.cost.note, /kräver beslut/);
  assert.equal(d2.state.can_decide_loss, true);
  await assert.rejects(inv(db, { op: "decide_loss", purchase_id: 2 }), /Bekräfta/, "kräver uttrycklig bekräftelse");
  const loss = await inv(db, { op: "decide_loss", purchase_id: 2, confirm: true });
  assert.equal(loss.loss_ore, 30000);
  assert.equal((await inv(db, { op: "batch", purchase_id: 2 })).classes.cost.loss_decided, true);
  await assert.rejects(inv(db, { op: "decide_loss", purchase_id: 1, confirm: true }), /säljbart innehåll/);
  // Avsatt belopp för reservdelar får aldrig överstiga totalen.
  purchase(db, 3, { total_cost: 100 });
  await assert.rejects(inv(db, { op: "receive_groups", purchase_id: 3, receipt_id: "R3", groups: { standard: { count: 1 } }, parts_cost: 150 }), /kan inte vara större/);
  // Ett avsatt belopp dras av före fördelningen på A och B.
  await inv(db, { op: "receive_groups", purchase_id: 3, receipt_id: "R3b", groups: { standard: { count: 2 } }, parts: [{ article: "Äpple", qty: 5 }], parts_cost: 20 });
  const e = (await inv(db, { op: "batch", purchase_id: 3 })).classes.cost;
  assert.deepEqual([e.on_items_ore, e.parts_ore, e.unallocated_ore], [8000, 2000, 0]);
});

test("7. Mottagen ryttare fotograferas, annons skapas och importeras: samma lager-ID och kostnad", async () => {
  const db = fakeD1();
  db.sqlite.exec("INSERT INTO sellers (id, alias, own) VALUES ('me', 'Jag', 1)");
  purchase(db, 1, { total_cost: 400 });
  const r = await inv(db, { op: "receive_groups", purchase_id: 1, receipt_id: "R1", location: "A01", groups: { premium: { count: 1 }, standard: { count: 3 } } });
  const rider = r.items.find((i) => i.grp === "premium").id;
  db.sqlite.prepare("UPDATE inventory_items SET image = 'https://bilder/egen.jpg' WHERE id = ?1").run(rider);
  // Fota med lager-ID → annonsen bär exemplaret; den publiceras på Tradera.
  db.sqlite
    .prepare("INSERT INTO ads (id, created_at, updated_at, status, settings, purchase_id, images, title, price, tradera_item_id, published_via) VALUES ('G1', ?1, ?1, 'Exporterad', ?2, 1, ?3, 'Schleich ryttare', 199, '7777', 'api')")
    .run(NOW, JSON.stringify({ inv_item: rider }), JSON.stringify(["ads/G1/1.jpg", "ads/G1/2.jpg"]));
  db.sqlite.prepare("INSERT INTO listings (id, seller_id, title, status, price) VALUES (7777, 'me', 'Schleich ryttare', 'Aktiv', 199)").run();
  const before = db.sqlite.prepare("SELECT COUNT(*) AS n, SUM(cost_ore) AS s FROM inventory_items").get();
  const pre = await inv(db, { op: "import_app_ads" });
  assert.equal(pre.rows[0].item_id, rider);
  const res = await inv(db, { op: "import_app_ads", dry_run: false });
  assert.deepEqual([res.created, res.reused, res.linked], [0, 1, 1]);
  const after = db.sqlite.prepare("SELECT COUNT(*) AS n, SUM(cost_ore) AS s FROM inventory_items").get();
  assert.deepEqual(after, before, "oförändrat antal och partikostnad");
  const it = db.sqlite.prepare("SELECT image, title FROM inventory_items WHERE id = ?1").get(rider);
  assert.equal(it.image, "https://bilder/egen.jpg", "exemplarets foto raderar inte annonsens bildserie och tvärtom");
  assert.equal(JSON.parse(db.sqlite.prepare("SELECT images FROM ads WHERE id = 'G1'").get().images).length, 2);
  const linked = db.sqlite.prepare("SELECT li.item_id FROM inv_listings l JOIN inv_listing_items li ON li.listing_id = l.id WHERE l.external_id = '7777'").all();
  assert.deepEqual(linked.map((x) => x.item_id), [rider]);
  // Importera igen: inget händer.
  assert.equal((await inv(db, { op: "import_app_ads", dry_run: false })).created, 0);
  assert.equal(db.sqlite.prepare("SELECT COUNT(*) AS n FROM inventory_items").get().n, 4);
});

test("8. Äldre inköp, annonskopplingar och rapporter är oförändrade efter migreringen", async () => {
  // Bygg upp lagret med enbart äldre funktioner, utan 0024, och jämför efter migreringen.
  const db = fakeD1();
  db.sqlite.exec(readFileSync(new URL("../worker/rollback/0024_receiving.down.sql", import.meta.url), "utf8"));
  purchase(db, 1, { total_cost: 1299, item_count: 65 });
  await inventory(db, { op: "receive", purchase_id: 1, receipt_id: "OLD", count: 65, location: "IN01" }, NOW);
  await inventory(db, { op: "link", channel: "tradera", external_id: "5001", item_ids: ["S00001", "S00002"] }, NOW);
  await inventory(db, { op: "sale", channel: "tradera", external_order_id: "X1", lines: [{ external_id: "5001", price_ore: 9900 }] }, NOW);
  const snap = () => ({
    items: db.sqlite.prepare("SELECT id, cost_ore, cost_source, status, location FROM inventory_items ORDER BY seq").all(),
    listings: db.sqlite.prepare("SELECT * FROM inv_listing_items ORDER BY listing_id, item_id").all(),
    orders: db.sqlite.prepare("SELECT id, status, total_ore FROM inv_orders").all(),
  });
  const before = snap();
  const batchBefore = await inventory(db, { op: "batch", purchase_id: 1 }, NOW);
  db.sqlite.exec(readFileSync(new URL("../worker/migrations/0024_receiving.sql", import.meta.url), "utf8"));
  assert.deepEqual(snap(), before);
  const batchAfter = await inventory(db, { op: "batch", purchase_id: 1 }, NOW);
  assert.deepEqual(batchAfter.economics, batchBefore.economics);
  assert.deepEqual(batchAfter.counts, batchBefore.counts);
  assert.equal(batchAfter.classes.cost.method, "jämnt på alla exemplar");
  // Stäng partiet med äldre metoden: samma fördelning som utan migreringen.
  await inventory(db, { op: "close_batch", purchase_id: 1 }, NOW);
  const costs = db.sqlite.prepare("SELECT cost_ore, COUNT(*) AS n FROM inventory_items GROUP BY cost_ore ORDER BY cost_ore DESC").all();
  assert.deepEqual(costs.map((c) => [c.cost_ore, c.n]), [[1999, 30], [1998, 35]]);
  // Verksamheten: utan reservdelar räknas allt som förut.
  const sales = [{ sold_at: "2027-02-01", price: 200, item_count: 2 }];
  assert.deepEqual(bookYear({ year: 2027, opening: { value: 1000, item_count: 10 }, sales }).cogs, 200);
});

test("Verksamheten: reservdelsförsäljning ger aldrig figurernas snittkostnad", () => {
  const y = bookYear({
    year: 2027,
    opening: { value: 1000, item_count: 10 },
    sales: [
      { sold_at: "2027-02-01", price: 100, item_count: 10, part: true, title: "10 st Schleich reservdel staket" },
      { sold_at: "2027-02-02", price: 150, item_count: 1 },
    ],
  });
  assert.equal(y.cogs, 100, "bara figuren räknas till snittet");
  assert.equal(y.sold, 1);
  assert.deepEqual([y.parts_unmatched, y.parts_unmatched_sales], [1, 100]);
  assert.equal(y.months[1].cogs, 100, "även månadsvyn");
  assert.equal(y.sales, 250, "intäkten räknas en gång");
});

test("Fotokön: premium först, inom parti och plats, hoppar över fotade och reserverade", async () => {
  const db = fakeD1();
  purchase(db, 1, { total_cost: 100 });
  const r = await inv(db, { op: "receive_groups", purchase_id: 1, receipt_id: "R1", location: "IN01", groups: { standard: { count: 2, location: "B01" }, premium: { count: 2, location: "A01" } } });
  const prem = r.items.filter((i) => i.grp === "premium").map((i) => i.id);
  let q = await inv(db, { op: "photo_queue", purchase_id: 1 });
  assert.equal(q.next.id, prem[0]);
  assert.equal(q.next.location, "A01");
  assert.equal(q.next.short_code, "P001");
  assert.deepEqual(q.left, { premium: 2, standard: 2 });
  db.sqlite.prepare("UPDATE inventory_items SET image = 'x' WHERE id IN (?1, ?2)").run(...prem);
  q = await inv(db, { op: "photo_queue", purchase_id: 1, location: "B01" });
  assert.equal(q.next.grp, "standard");
  assert.equal(q.total_left, 2);
  // Byt grupp utan att totalen ändras.
  await inv(db, { op: "set_group", item_id: q.next.id, grp: "tillbehor" });
  assert.equal(db.sqlite.prepare("SELECT class FROM inventory_items WHERE id = ?1").get(q.next.id).class, "B");
  assert.equal(db.sqlite.prepare("SELECT COUNT(*) AS n FROM inventory_items").get().n, 4);
});

test("Återanvänd exemplar som annonsimporten redan skapat i inköpet", async () => {
  const db = fakeD1();
  purchase(db, 1, { total_cost: 500 });
  await inv(db, { op: "receive", purchase_id: 1, receipt_id: "APP-abc", count: 2, note: "från appens annonser" });
  const ctx = await inv(db, { op: "receive_context", purchase_id: 1 });
  assert.equal(ctx.reuse.length, 2);
  const r = await inv(db, { op: "receive_groups", purchase_id: 1, receipt_id: "R1", groups: { standard: { count: 3 } }, reuse: ctx.reuse.map((x) => ({ item_id: x.id, grp: "premium" })) });
  assert.equal(r.created.length, 3);
  assert.equal(r.summary.items, 5);
  const g = db.sqlite.prepare("SELECT grp, COUNT(*) AS n, SUM(cost_ore) AS s FROM inventory_items GROUP BY grp ORDER BY grp").all();
  assert.deepEqual(g.map((x) => [x.grp, x.n]), [["premium", 2], ["standard", 3]]);
  assert.equal(g.reduce((a, x) => a + x.s, 0), 50000, "kostnaden fördelas på alla fem");
  assert.equal((await inv(db, { op: "receive_context", purchase_id: 1 })).reuse.length, 0);
});

test("Migreringen 0024 kan återställas och köras igen utan att röra befintliga exemplar", async () => {
  const db = fakeD1();
  purchase(db, 1, { total_cost: 100 });
  await inv(db, { op: "receive", purchase_id: 1, receipt_id: "R1", count: 2 });
  db.sqlite.exec(readFileSync(new URL("../worker/rollback/0024_receiving.down.sql", import.meta.url), "utf8"));
  assert.equal(db.sqlite.prepare("SELECT COUNT(*) AS n FROM inventory_items").get().n, 2);
  db.sqlite.exec(readFileSync(new URL("../worker/migrations/0024_receiving.sql", import.meta.url), "utf8"));
  assert.equal((await syncTraderaSales(db, NOW)).created, 0);
});

test("Partiets steg: ta emot, fota, lägg ut, sälj och klart räknas fram ur exemplaren", async () => {
  const db = fakeD1();
  purchase(db, 1, { item_count: 4 });
  purchase(db, 2); // okänt antal
  const step = async (id) => {
    const row = (await inv(db, { op: "batches" })).batches.find((b) => b.id === id);
    const one = await inv(db, { op: "batch", purchase_id: id });
    assert.deepEqual(one.progress, row.progress, "listan och partiets sida säger samma sak");
    return row.progress;
  };
  const sql = db.sqlite;
  assert.equal((await step(1)).stage, "ta_emot");
  assert.equal((await step(2)).stage, "ta_emot");

  // Tre av fyra: resten kan komma, men det som finns går att fota.
  await inv(db, { op: "receive_groups", purchase_id: 1, receipt_id: "R1", location: "A1", groups: { standard: { count: 3 } } });
  let g = await step(1);
  assert.equal(g.stage, "ta_emot");
  assert.deepEqual([g.accounted, g.expected, g.boxes], [3, 4, [{ location: "A1", n: 3, left: 3 }]]);
  await inv(db, { op: "delivered", purchase_id: 1 });
  assert.equal((await step(1)).stage, "fota", "resten kommer inte");

  const ids = sql.prepare("SELECT id FROM inventory_items WHERE purchase_id = 1 ORDER BY seq").all().map((r) => r.id);
  const ad = (item, status) => sql.prepare("INSERT OR REPLACE INTO ads (id, created_at, status, images, settings) VALUES (?1, ?2, ?3, '[]', ?4)").run(`ad-${item}`, NOW, status, JSON.stringify({ inv_item: item }));
  for (const i of ids) ad(i, "Klar");
  g = await step(1);
  assert.deepEqual([g.stage, g.photo.done, g.photo.listed, g.photo.review], ["lagg_ut", 3, 0, 3]);
  for (const i of ids) ad(i, "Exporterad");
  assert.equal((await step(1)).stage, "salj");
  // Skickade räknas som fotade och utlagda, så att antalen inte krymper.
  sql.prepare("UPDATE inventory_items SET status = 'skickad' WHERE id = ?1").run(ids[0]);
  g = await step(1);
  assert.deepEqual([g.stage, g.sold, g.photo.total, g.photo.done, g.photo.listed], ["salj", 1, 3, 3, 3]);
  sql.exec("UPDATE inventory_items SET status = 'skickad' WHERE purchase_id = 1");
  assert.equal((await step(1)).stage, "klart");

  // Kasserade räknas mot det väntade antalet.
  purchase(db, 3, { item_count: 3 });
  await inv(db, { op: "receive_groups", purchase_id: 3, receipt_id: "R3", location: "A2", groups: { standard: { count: 2 } }, kassation: { count: 1 } });
  assert.equal((await step(3)).stage, "fota");

  // Äldre exemplar utan grupp: appen vet inte hur de fotades, så partiet säljs bara.
  await inv(db, { op: "receive", purchase_id: 2, receipt_id: "R2", count: 5, location: "IN01" });
  sql.exec("UPDATE inventory_items SET grp = NULL WHERE purchase_id = 2");
  g = await step(2);
  assert.deepEqual([g.stage, g.photo, g.old], ["salj", null, 5]);
});
