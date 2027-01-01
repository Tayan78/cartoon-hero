// P1: stall, byggnader och fordon (anonymiserade, syntetiska data).
import { test } from "node:test";
import assert from "node:assert/strict";
import { fakeD1 } from "./helpers/fake-d1.js";
import { inventory } from "../worker/src/inventory.js";
import { APP_ADS_OPS } from "../worker/src/inventory-ads.js";
import { confirmBody, upgradeDraft } from "../public/receive.js";

const NOW = "2027-01-12T18:00:00.000Z";
const inv = (db, body, now = NOW) => inventory(db, body, now, APP_ADS_OPS);
const buy = (db, id, f = {}) =>
  db.sqlite
    .prepare("INSERT INTO purchases (id, created_at, bought_at, source, title, price, shipping, fees, status) VALUES (?1, ?2, '2027-01-05', 'tradera', ?3, ?4, ?5, ?6, 'öppen')")
    .run(id, NOW, f.title ?? "Hästar, ryttare, stall", f.price ?? 1600, f.shipping ?? 99, f.fees ?? 102);
const items = (db, where = "1 = 1") => db.sqlite.prepare(`SELECT * FROM inventory_items WHERE ${where} ORDER BY seq`).all();
const sum = (rows) => rows.reduce((a, r) => a + r.cost_ore, 0);

test("Stall vid mottagning: eget ID, valfri plats, Ej kontrollerat, okänd modell, blockerar inte fotokön", async () => {
  const db = fakeD1();
  buy(db, 1);
  const r = await inv(db, {
    op: "receive_groups",
    purchase_id: 1,
    receipt_id: "R1",
    boxes: [{ row_id: "a1", location: "A1", counts: { premium: 2, standard: 8 } }],
    large: [
      { kind: "stall", location: "stall-1", calc: "med" },
      { kind: "fordon", note: "Tidigare såld för 400–500 kr" },
    ],
  });
  assert.equal(r.created.length, 12);
  assert.equal(r.summary.items, 12);
  assert.match(r.summary.text, /varav 1 stall\/byggnad, 1 fordon/);
  const [stall, fordon] = items(db, "check_status IS NOT NULL");
  assert.deepEqual([stall.grp, stall.location, stall.check_status, stall.model_number, stall.completeness], ["stall", "STALL-1", "ej_kontrollerat", null, null]);
  assert.equal(fordon.location, null, "hyllplats är valfri");
  assert.equal(fordon.note, "Tidigare såld för 400–500 kr", "historik sparas som text");
  assert.ok(fordon.cost_ore > 0 && fordon.cost_ore < 40000, "tidigare pris förifylls aldrig som värde");
  // Budkalkylen och fördelningsregeln hålls isär.
  assert.deepEqual([stall.calc_status, stall.alloc_rule], ["med", "andel"]);
  assert.deepEqual([fordon.calc_status, fordon.alloc_rule], [null, "oklar"]);
  // Hela kostnaden fördelas en gång, inget får 0 kr automatiskt.
  assert.equal(sum(items(db)), 180100);
  assert.ok(items(db).every((i) => i.cost_ore > 0));
  // Fotokön: bara de tio vanliga, stall och fordon väntar på genomgång.
  const box = await inv(db, { op: "box_photo", location: "A1" });
  assert.equal(box.total, 10);
  assert.equal((await inv(db, { op: "box_photo", location: "STALL-1" })).total, 0);
  const b = await inv(db, { op: "batch", purchase_id: 1 });
  assert.equal(b.classes.state.photo.total, 10);
  assert.deepEqual(b.classes.large, { total: 2, waiting: 2, unclear: 1, outside_calc: 0, calc_unknown: 1 });
  assert.deepEqual([b.classes.groups.stall, b.classes.groups.fordon], [1, 1]);
  assert.match(b.classes.cost.preliminary_reason, /1 stall\/fordon/);
  // Boka-plats: STALL-1 är en egen kod, ingen bokstavskolumn reserveras.
  const ctx = await inv(db, { op: "receive_context", purchase_id: 1 });
  assert.ok(ctx.occupied.some((o) => o.location === "STALL-1"));
});

test("Fördelningen visas före bekräftelse och är preliminär när metoden är oklar, även efter stängning", async () => {
  const db = fakeD1();
  buy(db, 1);
  await inv(db, { op: "receive_groups", purchase_id: 1, receipt_id: "R1", boxes: [{ row_id: "a1", location: "A1", counts: { standard: 35 } }] });
  const pre = await inv(db, { op: "alloc_preview", purchase_id: 1, add: 1, unclear: 1 });
  assert.deepEqual(pre.before, { n: 35, min_ore: 5145, max_ore: 5146 });
  assert.deepEqual(pre.after, { n: 36, min_ore: 5002, max_ore: 5003 });
  assert.equal(pre.preliminary, true);
  assert.match(pre.reason, /preliminär/);
  // Inget ändrades av förhandsvisningen.
  assert.equal(items(db).length, 35);
  const reg = await inv(db, { op: "large_register", ref: "L1", kind: "stall", purchase_id: 1, calc: "utanför" });
  assert.equal(reg.item.alloc_rule, "oklar");
  assert.equal(reg.item.calc_status, "utanför");
  assert.equal(sum(items(db)), 180100);
  // Dubbeltryck: samma stall, inget nytt.
  assert.equal((await inv(db, { op: "large_register", ref: "L1", kind: "stall", purchase_id: 1 })).repeated, true);
  assert.equal(items(db).length, 36);
  await inv(db, { op: "close_batch", purchase_id: 1 });
  assert.ok(items(db).every((i) => i.cost_source === "preliminär"), "oklar regel håller fördelningen preliminär");
  const b = await inv(db, { op: "batch", purchase_id: 1 });
  assert.equal(b.classes.cost.preliminary, true);
  // Fastställ lika andel: fördelningen blir slutlig, budkalkylen är fortfarande "utanför".
  const fixed = await inv(db, { op: "large_alloc", item_id: reg.item.id, rule: "andel" });
  assert.deepEqual([fixed.item.alloc_rule, fixed.item.calc_status], ["andel", "utanför"]);
  assert.ok(items(db).every((i) => i.cost_source === "fördelad"));
  assert.equal(sum(items(db)), 180100);
  // Stängt parti tar inte emot fler stall i efterhand.
  await assert.rejects(inv(db, { op: "large_register", ref: "L2", kind: "stall", purchase_id: 1 }), /ändras inte i efterhand/);
});

test("Gammalt stall som ingående lager: okänd kostnad, aldrig 0 kr, andra partier orörda", async () => {
  const db = fakeD1();
  buy(db, 1);
  await inv(db, { op: "receive_groups", purchase_id: 1, receipt_id: "R1", boxes: [{ row_id: "a1", location: "A1", counts: { standard: 10 } }] });
  const before = items(db).map((i) => [i.id, i.cost_ore, i.cost_source]);
  const r = await inv(db, { op: "large_register", ref: "OLD-1", kind: "stall", opening: true, location: "STALL-2", note: "Såldes tidigare för 450 kr" });
  assert.equal(r.item.opening, true);
  assert.deepEqual([r.item.cost_ore, r.item.cost_source, r.item.alloc_rule, r.item.calc_status], [null, "okänd", "saknas", null]);
  assert.deepEqual(items(db, "purchase_id = 1").map((i) => [i.id, i.cost_ore, i.cost_source]), before, "inget annat parti ändras");
  await assert.rejects(inv(db, { op: "large_alloc", item_id: r.item.id, rule: "andel" }), /okänd kostnad/);
});

test("Arbetskö: saknade delar, montering ur reservdelslagret exakt en gång, klar först utan saknade delar", async () => {
  const db = fakeD1();
  buy(db, 1);
  buy(db, 2, { title: "Reservdelar" });
  await inv(db, { op: "receive_groups", purchase_id: 2, receipt_id: "RP", parts: [{ article: "Dörr", qty: 2, location: "B1" }] });
  await inv(db, { op: "receive_groups", purchase_id: 1, receipt_id: "R1", large: [{ kind: "stall", location: "STALL-1" }] });
  const [stall] = items(db, "grp = 'stall'");
  let q = await inv(db, { op: "large_queue" });
  assert.deepEqual(q.counts, { ej_kontrollerat: 1, saknar_delar: 0, klar: 0, unclear: 1 });
  await inv(db, { op: "large_update", item_id: stall.id, check_status: "saknar_delar", model_number: "42345", completeness: "tak och en dörr saknas", missing: [{ name: "Dörr", qty: 1 }, { name: "Tak", qty: 1 }] });
  const blocked = await inv(db, { op: "large_update", item_id: stall.id, check_status: "klar" });
  assert.equal(blocked.blocked, true, "klar kräver att saknade delar är åtgärdade");
  // Montera en dörr ur lagret; dubbeltryck tar den bara en gång.
  const m = await inv(db, { op: "large_mount", item_id: stall.id, article: "dörr", qty: 1, ref: "M1" });
  assert.deepEqual(m.item.mounted, [{ article: "dörr", name: "Dörr", qty: 1 }]);
  assert.deepEqual(m.item.missing, [{ article: "tak", name: "Tak", qty: 1 }]);
  assert.equal((await inv(db, { op: "large_mount", item_id: stall.id, article: "dörr", qty: 1, ref: "M1" })).repeated, true);
  const parts = await inv(db, { op: "parts", q: "dörr" });
  assert.equal(parts.parts[0].qty, 1, "lösa saldot minskade exakt en gång");
  // Mer än som finns går inte; en del kan inte vara både lös och monterad.
  assert.equal((await inv(db, { op: "large_mount", item_id: stall.id, article: "dörr", qty: 2, ref: "M2" })).blocked, true);
  assert.equal((await inv(db, { op: "parts", q: "dörr" })).parts[0].qty, 1);
  // Taket kompletteras på annat sätt: ta bort ur listan och markera klar.
  const done = await inv(db, { op: "large_update", item_id: stall.id, missing: [], check_status: "klar" });
  assert.equal(done.item.check_status, "klar");
  q = await inv(db, { op: "large_queue" });
  assert.equal(q.counts.klar, 1);
  // Klar: nu syns stallet i fotokön för sin plats.
  assert.equal((await inv(db, { op: "box_photo", location: "STALL-1" })).total, 1);
  const hist = db.sqlite.prepare("SELECT kind FROM inventory_events WHERE item_id = ?1 ORDER BY id").all(stall.id).map((e) => e.kind);
  assert.ok(hist.includes("montering"));
});

test("Mottagningsutkast med stall: upgradeDraft och confirmBody bevarar dem utan att räkna dem som fotoexemplar", () => {
  const base = { v: 2, purchase_id: 1, receipt_id: "R1", active: null, other: { bags: 0, utred: 0, kassation: 0 }, other_loc: {}, parts: [], reuse: {} };
  const d = upgradeDraft({ ...base, rows: [{ id: "a1", box: "A1", counts: { standard: 3 } }], large: [{ id: "l1", kind: "stall", location: "stall-1", calc: "med" }] });
  assert.equal(d.large.length, 1);
  const body = confirmBody(d);
  assert.deepEqual(body.large, [{ row_id: "l1", kind: "stall", location: "STALL-1", calc: "med", note: null, title: null, model_number: null, completeness: null }]);
  assert.equal(body.boxes.reduce((a, b) => a + (b.counts.standard ?? 0), 0), 3);
  assert.deepEqual(upgradeDraft({ ...base, rows: [] }).large, [], "äldre utkast får tom lista");
});
