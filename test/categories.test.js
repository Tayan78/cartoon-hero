// Förbättrad inleverans: kategorier, ryttare med smeknamn, ⭐ och utkast (syntetiska data).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fakeD1 } from "./helpers/fake-d1.js";
import { inventory } from "../worker/src/inventory.js";
import { APP_ADS_OPS } from "../worker/src/inventory-ads.js";
import { linesText, rowLines, rowTotal } from "../public/categories.js";
import { confirmBody, effectiveRows, upgradeDraft } from "../public/receive.js";
import { RULE_GROUPS, ruleGroup } from "../lib/pricestep.js";
import { INVENTORY_OPS } from "../lib/purchases.js";

const NOW = "2027-01-10T18:00:00.000Z";
const inv = (db, body, now = NOW) => inventory(db, body, now, APP_ADS_OPS);
const buy = (db, id, price = 1000) => db.sqlite.prepare("INSERT INTO purchases (id, created_at, bought_at, source, title, price, status) VALUES (?1, ?2, '2027-01-05', 'tradera', 'Testparti', ?3, 'öppen')").run(id, NOW, price);
const items = (db, where = "1 = 1") => db.sqlite.prepare(`SELECT * FROM inventory_items WHERE ${where} ORDER BY seq`).all();
const draft = (f = {}) => ({ v: 3, purchase_id: 1, receipt_id: "R1-test", base_version: 0, rows: [], active: null, other: { bags: 0, utred: 0, kassation: 0 }, other_loc: {}, parts: [], reuse: {}, large: [], parts_cost: "", ...f });
const milla = (n, star = n) => ({ id: "R0013", name: "Milla", cat: "ryttare", n, star });
const unknown = (n, cat = "ryttare", star = cat === "ryttare" ? n : 0) => ({ id: null, name: null, cat, n, star });

test("En lådrad: summan räknas ur delraderna och ⭐ blir premium för alla figurtyper", () => {
  const row = { counts: { hast: 10, fol: 1, bayala_hast: 2, bayala_fol: 1, djur: 3, tillbehor: 4 }, star: { hast: 2, bayala_hast: 1, tillbehor: 9 }, people: [milla(3), { id: "R0020", name: "Siiri", cat: "ryttare", n: 1, star: 0 }, unknown(1), unknown(2, "manniska")] };
  assert.equal(rowTotal(row), 28, "3 Milla, 1 Siiri och 1 oidentifierad är fem ryttare, inte fler");
  const by = (g) => rowLines(row).filter((l) => l.grp === g).reduce((a, l) => a + l.n, 0);
  assert.deepEqual([by("premium"), by("standard"), by("tillbehor")], [7, 17, 4], "ryttare utan ⭐ är standard, tillbehör kan aldrig vara premium");
  assert.equal(linesText(rowLines({ counts: { hast: 2, tillbehor: 1 }, star: { hast: 1 }, people: [milla(3), unknown(1)] })), "2 hästar (1 ⭐), 4 ryttare (3 Milla, 1 oidentifierad), 1 tillbehör");
});

test("Tre Milla och en oidentifierad: eget lager-ID var, samma modell, identifiering i efterhand", async () => {
  const db = fakeD1();
  buy(db, 1);
  const body = confirmBody(draft({ rows: [{ id: "b1", box: "B1", counts: { hast: 2 }, star: {}, people: [milla(3), unknown(1)] }] }));
  const r = await inv(db, { op: "receive_groups", ...body });
  assert.equal(r.created.length, 6);
  assert.equal(new Set(r.created).size, 6, "unikt lager-ID per exemplar");
  const m = items(db, "person_id = 'R0013'");
  assert.deepEqual(m.map((i) => [i.id, i.person_name, i.location, i.category, i.grp, i.class]), ["S00001", "S00002", "S00003"].map((id) => [id, "Milla", "B1", "ryttare", "premium", "A"]));
  assert.ok(m.every((i) => i.title === null), "namnet ligger i eget fält, så annonstitel och prissteg påverkas inte");
  assert.deepEqual([r.summary.categories, r.summary.people], [{ ryttare: 4, hast: 2 }, { R0013: 3 }]);
  const [lost] = items(db, "category = 'ryttare' AND person_id IS NULL");
  assert.equal((await inv(db, { op: "items", filter: "oidentifierade" })).items.length, 1);
  const id = await inv(db, { op: "set_category", ids: [lost.id], category: "ryttare", person_id: "R0020", person_name: "Siiri" }, "2027-01-11T10:00:00.000Z");
  assert.deepEqual([id.items[0].person_name, id.items[0].grp], ["Siiri", "premium"]);
  const [after] = items(db, `id = '${lost.id}'`);
  assert.deepEqual([after.cost_ore, after.location, after.seq], [lost.cost_ore, lost.location, lost.seq], "kostnad, plats och ID är orörda");
  assert.equal((await inv(db, { op: "items", filter: "oidentifierade" })).items.length, 0);
  assert.deepEqual((await inv(db, { op: "items", q: "milla" })).items.length, 3, "smeknamnet går att söka på i lagret");
  const ev = (await inv(db, { op: "history", item_id: lost.id })).events[0];
  assert.deepEqual([ev.old_value, ev.new_value, ev.reason], ["Ryttare", "Ryttare · Siiri", "modell R0020"]);
  // Fotograferingen får modellen, och premium kommer först som förut.
  const box = await inv(db, { op: "box_photo", location: "B1" });
  assert.deepEqual(box.items.map((i) => i.person_name), ["Milla", "Milla", "Milla", "Siiri", null, null]);
  assert.equal((await inv(db, { op: "photo_queue" })).next.person_name, "Milla");
});

test("Övriga människor: ridlärare och hästskötare kan identifieras i samma register, utan ⭐ från början", async () => {
  const db = fakeD1();
  buy(db, 1);
  await inv(db, { op: "receive_groups", ...confirmBody(draft({ rows: [{ id: "a", box: "A1", counts: {}, star: {}, people: [{ id: "R0030", name: "Testlärare", cat: "manniska", n: 1, star: 0 }, unknown(1, "manniska"), { id: "R0031", name: "Samlarskötare", cat: "manniska", n: 1, star: 1 }] }] })) });
  assert.deepEqual(items(db).map((i) => [i.category, i.person_id, i.grp]), [["manniska", "R0031", "premium"], ["manniska", "R0030", "standard"], ["manniska", null, "standard"]]);
});

test("Bayala hästar och föl samt stall och fordon hålls isär hela vägen", async () => {
  const db = fakeD1();
  buy(db, 1);
  const large = [{ id: "l1", kind: "stall", model: "Ridhall 42344", location: "stall-1", completeness: "Delar saknas", calc: "med", note: "grind saknas" }, { id: "l2", kind: "fordon", model: "", location: "", completeness: "", calc: "", note: "" }];
  const r = await inv(db, { op: "receive_groups", ...confirmBody(draft({ rows: [{ id: "a", box: "A1", counts: { hast: 1, fol: 1, bayala_hast: 2, bayala_fol: 1 }, star: { bayala_hast: 1 }, people: [] }], large })) });
  assert.deepEqual(r.summary.categories, { hast: 1, fol: 1, bayala_hast: 2, bayala_fol: 1, stall: 1, fordon: 1 });
  const [stall] = items(db, "grp = 'stall'");
  assert.deepEqual([stall.title, stall.model_number, stall.location, stall.completeness, stall.note, stall.check_status], ["Ridhall 42344", "42344", "STALL-1", "Delar saknas", "grind saknas", "ej_kontrollerat"]);
  const [car] = items(db, "grp = 'fordon'");
  assert.deepEqual([car.title, car.location, car.completeness, car.category], [null, null, null, "fordon"], "allt är frivilligt");
  const x = (await inv(db, { op: "batch", purchase_id: 1 })).classes;
  assert.deepEqual(x.categories.map((c) => [c.category, c.n]), [["hast", 1], ["fol", 1], ["bayala_hast", 2], ["bayala_fol", 1]]);
  assert.deepEqual([x.groups.premium, x.groups.standard, x.groups.stall, x.groups.fordon], [1, 4, 1, 1]);
});

test("Kostnaden fördelas exakt som förut: samma lager-ID och ören per grupp som ett äldre anrop", async () => {
  const [a, b] = [fakeD1(), fakeD1()];
  buy(a, 1, 1801);
  buy(b, 1, 1801);
  await inv(a, { op: "receive_groups", purchase_id: 1, receipt_id: "R-a", boxes: [{ row_id: "x", location: "A1", counts: { premium: 5, standard: 28, tillbehor: 2 } }] });
  await inv(b, { op: "receive_groups", ...confirmBody(draft({ rows: [{ id: "x", box: "A1", counts: { hast: 20, djur: 9, tillbehor: 2 }, star: { hast: 1 }, people: [milla(3), unknown(1)] }] })) });
  const view = (db) => items(db).map((i) => [i.id, i.grp, i.class, i.cost_ore, i.cost_source]);
  assert.deepEqual(view(b), view(a));
  assert.equal(view(b).reduce((s, r) => s + r[3], 0), 180_100);
});

test("Prisstegen: gruppen styr som förut, och ett smeknamn flyttar aldrig en figur till en annan regel", () => {
  assert.equal(ruleGroup({ grp: "premium", title: "Schleich häst" }), "samlar");
  assert.equal(ruleGroup({ grp: "standard", title: "Schleich häst" }), "standard");
  assert.ok(RULE_GROUPS.samlar && RULE_GROUPS.standard);
});

test("Utkast från tiden före kategorierna öppnas utan att något antal försvinner eller gissas om", async () => {
  const db = fakeD1();
  buy(db, 1);
  const old = { v: 2, purchase_id: 1, receipt_id: "R1-v2", base_version: 2, rows: [{ id: "a", box: "A1", counts: { premium: 7, standard: 4, tillbehor: 6 } }], active: { id: "b", box: "A2", counts: { premium: 0, standard: 2, tillbehor: 0 } }, other: { bags: 0, utred: 0, kassation: 0 }, other_loc: {}, parts: [], reuse: {}, large: [{ id: "l", kind: "stall", location: "", calc: "", note: "" }], parts_cost: "" };
  const up = upgradeDraft(old);
  assert.equal(up.v, 3);
  assert.deepEqual(effectiveRows(up).map(rowTotal), [17, 2]);
  assert.match(linesText(rowLines(up.rows[0])), /^7 premium, 4 standard, 6 tillbehör$/);
  assert.deepEqual(upgradeDraft(up), up, "att öppna igen ändrar inget");
  // Nya kategorier kan räknas i samma låda innan mottagningen bekräftas.
  up.active.people.push(milla(1));
  const r = await inv(db, { op: "receive_groups", ...confirmBody(up) });
  assert.equal(r.created.length, 21);
  assert.deepEqual([r.summary.premium, r.summary.standard, r.summary.tillbehor, r.summary.stall], [8, 6, 6, 1]);
  assert.equal(items(db, "category IS NULL").length, 13, "premium och standard utan kategori förblir utan kategori");
});

test("En sparning som kommer fram efter bekräftelsen lägger aldrig tillbaka utkastet", async () => {
  const db = fakeD1();
  buy(db, 1);
  buy(db, 2);
  const d = draft({ rows: [{ id: "a", box: "A1", counts: { hast: 3 }, star: {}, people: [] }] });
  const { purchase_id, receipt_id, base_version, ...data } = d;
  const save = { op: "receive_draft_save", purchase_id, receipt_id, data, base_version: 0 };
  // Sparningen har redan kollat att mottagningen inte finns när bekräftelsen går igenom.
  const real = db.prepare;
  let confirmed = false;
  const slow = { ...db, prepare: (sql) => {
    const s = real(sql);
    if (!/INSERT INTO inv_receipt_drafts/.test(sql)) return s;
    return { bind: (...p) => ({ run: async () => {
      await inv(db, { op: "receive_groups", ...confirmBody(d) });
      confirmed = true;
      return s.bind(...p).run();
    } }) };
  } };
  assert.deepEqual(await inventory(slow, save, NOW), { done: true });
  assert.ok(confirmed);
  assert.equal(db.sqlite.prepare("SELECT COUNT(*) AS n FROM inv_receipt_drafts").get().n, 0);
  assert.deepEqual(await inv(db, save), { done: true }, "ett senare försök svarar också att mottagningen är klar");
  // Även ett överflödigt utkast som redan ligger kvar är ofarligt: det syns inte och spärrar ingen låda.
  db.sqlite.prepare("INSERT INTO inv_receipt_drafts (receipt_id, purchase_id, data, version, updated_at) VALUES (?1, 1, ?2, 1, ?3)").run(receipt_id, JSON.stringify({ ...data, rows: [{ id: "a", box: "C3", counts: { hast: 3 } }] }), NOW);
  assert.equal((await inv(db, { op: "receive_context", purchase_id: 1 })).draft, null);
  assert.equal((await inv(db, { op: "batch", purchase_id: 1 })).classes.draft, null);
  assert.equal((await inv(db, { op: "receive_context", purchase_id: 2 })).occupied.some((o) => o.location === "C3"), false);
});

test("Pausat utkast med modeller: lådan är upptagen, allt finns kvar, och en äldre app kan inte tappa figurer", async () => {
  const db = fakeD1();
  buy(db, 1);
  buy(db, 2);
  const d = draft({ rows: [{ id: "a", box: "A1", counts: { bayala_fol: 1 }, star: {}, people: [milla(3)] }] });
  const { purchase_id, receipt_id, base_version, ...data } = d;
  await inv(db, { op: "receive_draft_save", purchase_id, receipt_id, data, base_version: 0 });
  assert.match((await inv(db, { op: "receive_context", purchase_id: 2 })).occupied.find((o) => o.location === "A1").text, /4 st i utkast/);
  const back = upgradeDraft((await inv(db, { op: "receive_context", purchase_id: 1 })).draft.data);
  assert.deepEqual(back.rows[0].people, [milla(3)]);
  const { v, ...oldApp } = { ...confirmBody(d), boxes: [{ row_id: "a", location: "A1", counts: {} }] };
  await assert.rejects(inv(db, { op: "receive_groups", ...oldApp }), /Ladda om/);
  assert.equal(items(db).length, 0);
});

test("Återanvända exemplar ersätter rätt kategori och räknas inte dubbelt", async () => {
  const db = fakeD1();
  buy(db, 1);
  db.sqlite.prepare("INSERT INTO inventory_items (id, seq, purchase_id, receipt_id, status, cost_source, received_at, created_at, updated_at) VALUES ('S00001', 1, 1, 'APP-1', 'i_lager', 'preliminär', ?1, ?1, ?1)").run(NOW);
  const d = draft({ rows: [{ id: "a", box: "A1", counts: { hast: 3, fol: 2 }, star: {}, people: [milla(2)] }], reuse: { S00001: { grp: "premium", cat: "ryttare", row: "a" } } });
  const r = await inv(db, { op: "receive_groups", ...confirmBody(d) });
  assert.equal(r.created.length, 6);
  assert.equal(items(db).length, 7);
  const [old] = items(db, "id = 'S00001'");
  assert.deepEqual([old.category, old.person_name, old.grp], ["ryttare", "Milla", "premium"]);
  // Äldre val utan kategori och flera möjliga: kategorin gissas inte.
  const b = confirmBody(draft({ rows: [{ id: "a", box: "A1", counts: { hast: 3, fol: 2 } }], reuse: { S1: { grp: "standard", row: "a" } } }));
  assert.equal(b.reuse[0].category, undefined);
  assert.equal(b.boxes[0].lines.reduce((s, l) => s + l.n, 0), 4);
});

test("Ogiltiga kategorier och modeller stoppas, och grupp och kategori kan inte säga emot varandra", async () => {
  const db = fakeD1();
  buy(db, 1);
  const go = (lines) => inv(db, { op: "receive_groups", v: 3, purchase_id: 1, receipt_id: "R-x", boxes: [{ row_id: "a", location: "A1", lines }] });
  await assert.rejects(go([{ category: "drake", n: 1 }]), /Okänd kategori/);
  await assert.rejects(go([{ category: "hast", n: 1, person_id: "R0013" }]), /smeknamn/);
  await assert.rejects(go([{ category: "ryttare", n: 1, person_id: "13456" }]), /modell-ID/);
  await go([{ category: "ryttare", premium: true, n: 1, person_id: "R0013", person_name: "Milla" }, { category: "tillbehor", n: 1 }]);
  await assert.rejects(inv(db, { op: "set_category", ids: ["S00002"], category: "hast" }), /Byt grupp/);
  await inv(db, { op: "set_category", ids: ["S00001"], category: "hast" });
  assert.equal(items(db, "id = 'S00001'")[0].person_id, null, "en häst har ingen ryttarmodell");
  await inv(db, { op: "set_group", item_id: "S00002", grp: "standard" });
  assert.equal(items(db, "id = 'S00002'")[0].category, null);
  assert.ok(INVENTORY_OPS.includes("set_category"));
});

test("Migrering 0042: gamla exemplar får inga värden, och kan återställas och köras igen", async () => {
  const db = fakeD1();
  buy(db, 1);
  await inv(db, { op: "receive_groups", purchase_id: 1, receipt_id: "R-old", location: "IN01", groups: { premium: { count: 1 }, standard: { count: 2 } } });
  const before = items(db).map(({ category, person_id, person_name, ...i }) => i);
  assert.ok(items(db).every((i) => i.category === null && i.person_id === null));
  const file = (p) => readFileSync(new URL(`../worker/${p}`, import.meta.url), "utf8");
  db.sqlite.exec(file("rollback/0042_kategorier_modell.down.sql"));
  db.sqlite.exec(file("migrations/0042_kategorier_modell.sql"));
  assert.deepEqual(items(db).map(({ category, person_id, person_name, ...i }) => i), before);
});
