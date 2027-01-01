// En låda i taget: arbetsorderns acceptanstester (anonymiserade, syntetiska data).
// Inköpet "Hästar, ryttare, stall": 1 600 kr + 99 kr frakt + 102 kr avgifter = 1 801 kr.
import { test } from "node:test";
import assert from "node:assert/strict";
import { fakeD1 } from "./helpers/fake-d1.js";
import { inventory } from "../worker/src/inventory.js";
import { APP_ADS_OPS } from "../worker/src/inventory-ads.js";
import { boxCompare, lookalikes, nextColumn, nextFree, normBox, parseBox, sameBox } from "../public/boxes.js";
import { confirmBody, effectiveRows, splitText, upgradeDraft } from "../public/receive.js";
import { queueOf } from "../public/boxphoto.js";

const NOW = "2027-01-10T18:00:00.000Z";
const inv = (db, body, now = NOW) => inventory(db, body, now, APP_ADS_OPS);
const buy = (db, id, f = {}) =>
  db.sqlite
    .prepare("INSERT INTO purchases (id, created_at, bought_at, source, title, price, shipping, fees, total_cost, item_count, status) VALUES (?1, ?2, '2027-01-05', 'tradera', ?3, ?4, ?5, ?6, ?7, ?8, 'öppen')")
    .run(id, NOW, f.title ?? "Hästar, ryttare, stall", f.price ?? 1600, f.shipping ?? 99, f.fees ?? 102, f.total_cost ?? null, f.item_count ?? null);
const A123 = [
  { row_id: "a1", location: "A1", counts: { premium: 3, standard: 10, tillbehor: 2 } },
  { row_id: "a2", location: "A2", counts: { standard: 12 } },
  { row_id: "a3", location: "A3", counts: { standard: 8 } },
];
const items = (db, where = "1 = 1") => db.sqlite.prepare(`SELECT * FROM inventory_items WHERE ${where} ORDER BY seq`).all();

test("Lådkoder: naturlig sortering, A01 = A1, första lediga i kolumnen, byt kolumn", () => {
  assert.equal(normBox(" a 2 "), "A2");
  assert.deepEqual(parseBox("A01"), { col: "A", row: 1 });
  assert.equal(parseBox("STALL-1"), null);
  assert.ok(sameBox("A01", "a1"));
  assert.deepEqual(["A10", "B1", "A2", "IN01", "A1"].sort(boxCompare), ["A1", "A2", "A10", "B1", "IN01"]);
  assert.equal(nextFree([], "A"), "A1", "tomt lager börjar med A1");
  assert.equal(nextFree(["A1", "A3"], "A"), "A2");
  assert.equal(nextFree(["A1", "A2", "A3"], "A"), "A4", "utan hyllhöjd fortsätter kolumnen nedåt");
  assert.equal(nextFree(["A01"], "A"), "A2", "A01 räknas som A1");
  assert.equal(nextColumn("A"), "B");
  assert.equal(nextColumn("Z"), "A");
  assert.equal(parseBox("IN01"), null, "befintliga hyllkoder påverkar inte förslagen");
  assert.deepEqual(lookalikes("A1", ["A01", "B1", "A1"]), ["A01"], "varnar för möjlig dubbelbeteckning");
});

test("1. Öppna och stäng nytt köp utan att ta emot: 1 801 kr, okänt antal, inget beslut, ingen fotostatus", async () => {
  const db = fakeD1();
  buy(db, 1);
  const ctx = await inv(db, { op: "receive_context", purchase_id: 1 });
  assert.equal(ctx.purchase.cost_ore, 180100);
  assert.equal(ctx.draft, null);
  const b = await inv(db, { op: "batch", purchase_id: 1 });
  const s = b.classes.state;
  assert.equal(b.economics.cost_ore, 180100, "1 801 kr är korrekt");
  assert.equal(b.expected, null, "väntat antal okänt sparas som null");
  assert.equal(b.counts.received, 0);
  assert.deepEqual([s.stage, s.received, s.can_deliver, s.can_close, s.can_decide_loss, s.all_scrapped, s.photo], ["väntar", false, false, false, false, false, null]);
  assert.deepEqual([b.classes.cost.price_ore, b.classes.cost.shipping_ore, b.classes.cost.fees_ore], [160000, 9900, 10200], "kostnadens tre delar");
  assert.equal(b.classes.cost.note, null, "ingen 'allt kasserat' eller förlusttext");
  assert.equal(b.classes.cost.unallocated_ore, null);
  // Inget skrevs: inga utkast, ingen leveransstatus, inget batch-ID, ingen upptagen låda.
  assert.equal(db.sqlite.prepare("SELECT COUNT(*) AS n FROM inv_receipt_drafts").get().n, 0);
  const p = db.sqlite.prepare("SELECT delivered_at, batch_code, closed_at FROM purchases WHERE id = 1").get();
  assert.deepEqual([p.delivered_at, p.batch_code, p.closed_at], [null, null, null]);
  assert.deepEqual(ctx.occupied, []);
  assert.equal((await inv(db, { op: "photo_boxes" })).boxes.length, 0);
  await assert.rejects(inv(db, { op: "decide_loss", purchase_id: 1, confirm: true }), /Inget är mottaget/);
});

test("2–3. A1 (3 premium, 10 standard, 2 tillbehör), A2 (12 standard), A3 (8 standard): 35 unika, exakt 180 100 öre", async () => {
  const db = fakeD1();
  buy(db, 1);
  const r = await inv(db, { op: "receive_groups", purchase_id: 1, receipt_id: "R1", boxes: A123 });
  assert.equal(r.created.length, 35);
  assert.equal(new Set(r.created).size, 35, "unika lager-ID");
  const all = items(db);
  const by = (k, v) => all.filter((i) => i[k] === v).length;
  assert.deepEqual([by("grp", "premium"), by("grp", "standard"), by("grp", "tillbehor")], [3, 30, 2]);
  assert.deepEqual([by("location", "A1"), by("location", "A2"), by("location", "A3")], [15, 12, 8]);
  assert.deepEqual(r.summary.boxes.map((b) => [b.location, b.premium + b.standard + b.tillbehor]), [["A1", 15], ["A2", 12], ["A3", 8]]);
  // Kostnaden fördelas en gång för hela köpet, aldrig per låda.
  const costs = db.sqlite.prepare("SELECT cost_ore, COUNT(*) AS n FROM inventory_items GROUP BY cost_ore ORDER BY cost_ore DESC").all();
  assert.deepEqual(costs.map((c) => [c.cost_ore, c.n]), [[5146, 25], [5145, 10]]);
  assert.equal(db.sqlite.prepare("SELECT SUM(cost_ore) AS s FROM inventory_items").get().s, 180100);
  assert.equal(splitText(180100, 35, (o) => String(o)), "25 × 5146 och 10 × 5145", "granskningen visar samma fördelning");
  // Inköpssumman i Verksamheten ändras inte av lådindelningen.
  const p = db.sqlite.prepare("SELECT price, shipping, fees, total_cost FROM purchases WHERE id = 1").get();
  assert.deepEqual([p.price, p.shipping, p.fees, p.total_cost], [1600, 99, 102, null]);
  // Status efter mottagning: knappar för leverans och kostnad, inget förlustbeslut.
  const s = (await inv(db, { op: "batch", purchase_id: 1 })).classes.state;
  assert.deepEqual([s.received, s.can_deliver, s.can_close, s.can_decide_loss], [true, true, true, false]);
  assert.deepEqual([s.photo.total, s.photo.done, s.photo.left], [35, 0, 35]);
});

test("4. Pausa på A2, ladda om, redigera A1 och dubbeltryck på bekräfta: samma mottagnings-ID, inget förloras", async () => {
  const db = fakeD1();
  buy(db, 1);
  // I telefonen: A1 klar, A2 aktiv med 5 standard när du pausar.
  const draft = {
    v: 2, purchase_id: 1, receipt_id: "R1-paus", base_version: 0, dirty: true,
    rows: [{ id: "a1", box: "A1", counts: { premium: 3, standard: 10, tillbehor: 2 } }],
    active: { id: "a2", box: "A2", counts: { premium: 0, standard: 5, tillbehor: 0 } },
    column: "A", other: { bags: 0, utred: 0, kassation: 0 }, other_loc: {}, parts: [], reuse: {}, delivered: false, parts_cost: "", paused_at: NOW,
  };
  const { purchase_id, receipt_id, base_version, dirty, ...data } = draft;
  assert.equal((await inv(db, { op: "receive_draft_save", purchase_id: 1, receipt_id: "R1-paus", data, base_version: 0, device: "iphone" })).version, 1);
  // Medan utkastet finns föreslås A2 inte till något annat inköp.
  buy(db, 2, { title: "Annat" });
  const other = await inv(db, { op: "receive_context", purchase_id: 2 });
  assert.equal(nextFree(other.occupied.map((o) => o.location), "A"), "A3", "sparade utkast beaktas");
  // Omladdning: utkastet hämtas från servern, A2 finns kvar som aktiv låda.
  const ctx = await inv(db, { op: "receive_context", purchase_id: 1 });
  const back = upgradeDraft({ ...ctx.draft.data, purchase_id: 1 });
  back.receipt_id = ctx.draft.receipt_id;
  assert.deepEqual(effectiveRows(back).map((r) => [r.box, r.counts.standard]), [["A1", 10], ["A2", 5]]);
  // Redigera A1 (11 standard i stället för 10): A2 är orörd och räknas en gång.
  back.rows.push(back.active);
  back.active = { ...back.rows[0], counts: { ...back.rows[0].counts, standard: 11 } };
  assert.deepEqual(effectiveRows(back).map((r) => [r.box, r.counts.standard]), [["A1", 11], ["A2", 5]]);
  const body = confirmBody(back);
  assert.equal(body.receipt_id, "R1-paus");
  const [x, y] = await Promise.all([inv(db, { op: "receive_groups", ...body }), inv(db, { op: "receive_groups", ...body })]);
  assert.equal(x.receipt_id, y.receipt_id);
  assert.ok(x.repeated || y.repeated, "andra trycket ger samma mottagning");
  assert.equal(db.sqlite.prepare("SELECT COUNT(*) AS n FROM batch_receipts").get().n, 1);
  assert.deepEqual([items(db, "location = 'A1'").length, items(db, "location = 'A2'").length], [16, 5]);
  assert.equal(db.sqlite.prepare("SELECT COUNT(*) AS n FROM inv_receipt_drafts WHERE receipt_id = 'R1-paus'").get().n, 0, "utkastet tas bort vid bekräftelse");
});

test("5. A1 och A3 upptagna: A2 föreslås bara när den är ledig; påfyllning går att välja", async () => {
  const db = fakeD1();
  buy(db, 1, { title: "Gammalt" });
  await inv(db, { op: "receive_groups", purchase_id: 1, receipt_id: "R1", boxes: [{ row_id: "x", location: "A1", counts: { standard: 2 } }, { row_id: "y", location: "A3", counts: { standard: 1 } }] });
  buy(db, 2);
  let ctx = await inv(db, { op: "receive_context", purchase_id: 2 });
  assert.equal(nextFree(ctx.occupied.map((o) => o.location), "A"), "A2", "A2 är ledig");
  // A2 får en reserverad vara som ligger kvar.
  await inv(db, { op: "receive_groups", purchase_id: 1, receipt_id: "R1b", boxes: [{ row_id: "z", location: "A2", counts: { standard: 1 } }] });
  const id = items(db, "location = 'A2'")[0].id;
  db.sqlite.prepare("INSERT INTO inv_reservations (item_id, order_id, created_at) VALUES (?1, 99, ?2)").run(id, NOW);
  ctx = await inv(db, { op: "receive_context", purchase_id: 2 });
  assert.equal(nextFree(ctx.occupied.map((o) => o.location), "A"), "A4", "reserverad vara som ligger kvar gör lådan upptagen");
  assert.match(ctx.occupied.find((o) => o.location === "A2").text, /1 exemplar \(P001\), varav 1 reserverade/);
  // Manuell påfyllning: utan val stoppas bekräftelsen, med val går den igenom. Inget flyttas.
  const blocked = await inv(db, { op: "receive_groups", purchase_id: 2, receipt_id: "R2", boxes: [{ row_id: "a", location: "A2", counts: { standard: 3 } }] });
  assert.equal(blocked.blocked, true);
  assert.equal(blocked.box_conflicts[0].location, "A2");
  assert.equal(items(db, "purchase_id = 2").length, 0, "inget skrevs");
  const ok = await inv(db, { op: "receive_groups", purchase_id: 2, receipt_id: "R2", boxes: [{ row_id: "a", location: "A2", fill: true, counts: { standard: 3 } }] });
  assert.equal(ok.created.length, 3);
  assert.equal(items(db, "location = 'A2' AND purchase_id = 1").length, 1, "befintligt exemplar ligger kvar");
  // Granskningen visar innehållet och varnar för A01/A1.
  db.sqlite.exec("INSERT INTO locations (code, name) VALUES ('B01', 'B01')");
  const chk = await inv(db, { op: "box_check", purchase_id: 2, receipt_id: "R9", locations: ["A2", "B1"] });
  assert.equal(chk.boxes[0].occupied, true);
  assert.deepEqual(chk.boxes[1].lookalikes, ["B01"]);
});

test("6. Sex av femton fotogrupper i A1, pausa: nio kvar, A2 påverkas inte, avbruten uppladdning och lagerfoto", async () => {
  const db = fakeD1();
  buy(db, 1);
  await inv(db, { op: "receive_groups", purchase_id: 1, receipt_id: "R1", boxes: A123.slice(0, 2) });
  const a1 = items(db, "location = 'A1'");
  // Fem bildgrupper färdiga (annonsutkast att granska), en avbruten uppladdning.
  a1.slice(0, 5).forEach((it, i) => db.sqlite.prepare("INSERT INTO ads (id, status, settings, images) VALUES (?1, 'Klar', ?2, '[\"ads/a/1.jpg\",\"ads/a/2.jpg\"]')").run(`G${i}`, JSON.stringify({ inv_item: it.id })));
  db.sqlite.prepare("INSERT INTO ads (id, status, settings, images) VALUES ('G5', 'Laddar upp', ?1, '[\"ads/b/1.jpg\"]')").run(JSON.stringify({ inv_item: a1[5].id }));
  // Ett exemplar har bara lagerfoto: det är inte en färdig bildgrupp.
  db.sqlite.prepare("UPDATE inventory_items SET image = 'https://x/lager.jpg' WHERE id = ?1").run(a1[6].id);
  const box = await inv(db, { op: "box_photo", location: "A1" });
  assert.deepEqual([box.total, box.done, box.left, box.review], [15, 6, 9, 5]);
  assert.equal(box.items.find((i) => i.id === a1[5].id).photo, "synk");
  assert.equal(box.items.find((i) => i.id === a1[6].id).photo, "lagerfoto");
  // Premium först i kön, ursprung syns.
  assert.equal(box.items[0].grp, "premium");
  assert.equal(box.items[0].short_code, "P001");
  // Pausa och återuppta: exakt samma nio, hoppade exemplar kommer tillbaka sist.
  const st = { skipped: [a1[7].id] };
  const q = queueOf(box.items, new Set(), st);
  assert.equal(q.left, 9);
  assert.equal(q.order.at(-1).id, a1[7].id);
  // En bildgrupp som bara finns i telefonen (väntar på synk) räknas som klar där.
  assert.equal(queueOf(box.items, new Set([a1[8].id]), {}).left, 8);
  const list = await inv(db, { op: "photo_boxes" });
  assert.deepEqual(list.boxes.map((b) => [b.location, b.done, b.total, b.left]), [["A1", 6, 15, 9], ["A2", 0, 12, 12]], "A2 påverkas inte");
  // En reserverad produkt utesluts ur kön men räknas aldrig som fotograferad.
  db.sqlite.prepare("INSERT INTO inv_reservations (item_id, order_id, created_at) VALUES (?1, 7, ?2)").run(a1[9].id, NOW);
  const r2 = await inv(db, { op: "box_photo", location: "A1" });
  assert.deepEqual([r2.total, r2.done, r2.left, r2.reserved], [14, 6, 8, 1]);
});

test("7. Klar låda öppnad från en annan session: samma bilder på rätt exemplar, ingen ny lagerartikel vid import", async () => {
  const db = fakeD1();
  db.sqlite.exec("INSERT INTO sellers (id, alias, own) VALUES ('me', 'Jag', 1)");
  buy(db, 1);
  await inv(db, { op: "receive_groups", purchase_id: 1, receipt_id: "R1", boxes: [{ row_id: "a", location: "A1", counts: { premium: 2 } }] });
  const [x, y] = items(db);
  db.sqlite.prepare("INSERT INTO ads (id, status, title, settings, images, price, purchase_id, published_via) VALUES ('GX', 'Exporterad', 'Schleich ryttare 42001', ?1, '[\"ads/GX/0.jpg\",\"ads/GX/1.jpg\",\"ads/GX/2.jpg\"]', 129, 1, 'prolister')").run(JSON.stringify({ inv_item: x.id }));
  db.sqlite.prepare("INSERT INTO ads (id, status, title, settings, images, price, purchase_id) VALUES ('GY', 'Klar', 'Schleich ryttare 42002', ?1, '[\"ads/GY/0.jpg\"]', 99, 1)").run(JSON.stringify({ inv_item: y.id }));
  // En annan webbläsare frågar servern: allt är klart, rätt annons på rätt exemplar.
  const box = await inv(db, { op: "box_photo", location: "A1" });
  assert.deepEqual(box.items.map((i) => [i.id, i.photo, i.ad_id, i.ad_images]), [[x.id, "publicerad", "GX", 3], [y.id, "granska", "GY", 1]]);
  assert.equal((await inv(db, { op: "photo_boxes" })).boxes.length, 0);
  const before = items(db).length;
  const r = await inv(db, { op: "import_app_ads", dry_run: false, include_uncertain: true });
  assert.equal(items(db).length, before, "ingen ny lagerartikel");
  assert.equal(r.reused, 1);
  const after = db.sqlite.prepare("SELECT image, cost_ore, location FROM inventory_items WHERE id = ?1").get(x.id);
  assert.match(after.image, /ads\/GX\/0\.jpg$/, "första bilden i samma ordning");
  assert.deepEqual([after.cost_ore, after.location], [x.cost_ore, "A1"]);
});

test("8. Produkt från annat parti i A1 flyttas senare: ursprung och kostnad bevaras, kön visar rätt plats", async () => {
  const db = fakeD1();
  buy(db, 1);
  buy(db, 2, { title: "Litet parti", price: 100, shipping: 0, fees: 0 });
  await inv(db, { op: "receive_groups", purchase_id: 1, receipt_id: "R1", boxes: A123.slice(0, 1) });
  await inv(db, { op: "receive_groups", purchase_id: 2, receipt_id: "R2", boxes: [{ row_id: "b", location: "A1", fill: true, counts: { standard: 1 } }] });
  let a1 = await inv(db, { op: "box_photo", location: "A1" });
  assert.deepEqual(a1.purchases, ["P001", "P002"], "flera partier i lådan syns");
  const it = items(db, "purchase_id = 2")[0];
  assert.equal(it.cost_ore, 10000);
  await inv(db, { op: "move", ids: [it.id], to: "A5" });
  a1 = await inv(db, { op: "box_photo", location: "A1" });
  assert.equal(a1.items.some((i) => i.id === it.id), false);
  const a5 = await inv(db, { op: "box_photo", location: "A5" });
  assert.equal(a5.items[0].id, it.id);
  const moved = db.sqlite.prepare("SELECT purchase_id, cost_ore FROM inventory_items WHERE id = ?1").get(it.id);
  assert.deepEqual([moved.purchase_id, moved.cost_ore], [2, 10000], "plats ändrar aldrig inköpsparti eller kostnad");
});

test("9. Bara påse, bara utredning, bara reservdelar, bara stall respektive bekräftat helkasserat: bara det sista får beslut om förlust", async () => {
  const db = fakeD1();
  const cases = [
    [1, { bags: { count: 1, location: "A1" } }],
    [2, { utred: { count: 2, location: "A2" } }],
    [3, { parts: [{ article: "Rött äpple", qty: 10, location: "A3" }] }],
    [5, { large: [{ kind: "stall", location: "STALL-1" }] }],
    [4, { kassation: { count: 6, reason: "trasigt" } }],
  ];
  for (const [id, body] of cases) {
    buy(db, id, { title: `Fall ${id}` });
    await inv(db, { op: "receive_groups", purchase_id: id, receipt_id: `R${id}`, delivered: true, ...body });
  }
  const st = [];
  for (const [id] of cases) st.push((await inv(db, { op: "batch", purchase_id: id })).classes.state);
  assert.deepEqual(st.map((s) => s.can_decide_loss), [false, false, false, false, true]);
  assert.deepEqual(st.map((s) => s.all_scrapped), [false, false, false, false, true]);
  assert.deepEqual(st.map((s) => s.photo), [null, null, null, null, null], "ingen fotobekräftelse: stallet väntar på genomgång");
  await assert.rejects(inv(db, { op: "decide_loss", purchase_id: 5, confirm: true }), /säljbart innehåll/);
  await assert.rejects(inv(db, { op: "decide_loss", purchase_id: 1, confirm: true }), /säljbart innehåll/);
  await assert.rejects(inv(db, { op: "decide_loss", purchase_id: 2, confirm: true }), /Utred/);
  assert.equal((await inv(db, { op: "decide_loss", purchase_id: 4, confirm: true })).loss_ore, 180100);
});

test("10. Äldre enplatsutkast, äldre anrop och tidigare inköp: ingen tyst förlust, ingen dubbelmottagning, oförändrad kostnad", async () => {
  const db = fakeD1();
  buy(db, 1, { title: "Tidigare" });
  await inv(db, { op: "receive_groups", purchase_id: 1, receipt_id: "R-old", location: "IN01", groups: { standard: { count: 4 } } });
  const oldCosts = items(db).map((i) => i.cost_ore);
  // Äldre utkast: en plats för allt, premium i en egen plats, påse och kassation.
  const legacy = { purchase_id: 2, receipt_id: "R2-legacy", base_version: 3, dirty: false, counts: { premium: 2, standard: 7, tillbehor: 1, bags: 1, utred: 0, kassation: 2 }, location: "a1", group_loc: { premium: "B4" }, parts: [{ article: "Staket", qty: 3 }], reuse: {}, kassation_reason: "trasig", note: "", delivered: false, parts_cost: "" };
  const up = upgradeDraft(legacy);
  assert.equal(up.v, 3);
  assert.deepEqual(effectiveRows(up).map((r) => [r.box, r.counts.premium ?? 0, r.counts.standard ?? 0, r.counts.tillbehor]), [["B4", 2, 0, 0], ["A1", 0, 7, 1]]);
  assert.deepEqual([up.other.bags, up.other.kassation, up.parts[0].qty, up.receipt_id, up.base_version], [1, 2, 3, "R2-legacy", 3], "inga rader försvinner");
  buy(db, 2);
  up.active = { id: "new", box: "A2", counts: { premium: 0, standard: 0, tillbehor: 0 } };
  const r = await inv(db, { op: "receive_groups", ...confirmBody(up) });
  assert.equal(r.created.length, 10);
  assert.equal(r.bags.length, 1);
  assert.deepEqual(items(db).map((i) => i.cost_ore).slice(0, 4), oldCosts, "tidigare inköp får samma kostnad");
  assert.equal((await inv(db, { op: "receive_groups", ...confirmBody(up) })).repeated, true);
  assert.equal(db.sqlite.prepare("SELECT COUNT(*) AS n FROM batch_receipts").get().n, 2);
  // Ett återanvänt exemplar kan bara ingå i en rad.
  await assert.rejects(
    inv(db, { op: "receive_groups", purchase_id: 2, receipt_id: "R-dup", boxes: [{ row_id: "a", location: "A7", counts: {} }], reuse: [{ item_id: "S00001", grp: "standard", row_id: "a" }, { item_id: "S00001", grp: "premium", row_id: "a" }] }),
    /flera lådor/,
  );
});
