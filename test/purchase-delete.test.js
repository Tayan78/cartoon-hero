// Ta bort ett inköp: bara tomma inköp, och inget i lagret eller bokföringen tappar sitt inköp.
import assert from "node:assert/strict";
import { test } from "node:test";
import { INVENTORY_OPS } from "../lib/purchases.js";
import { inventory } from "../worker/src/inventory.js";
import { fakeD1 } from "./helpers/fake-d1.js";

const NOW = "2027-01-02T12:00:00.000Z";
const inv = (db, op, body = {}) => inventory(db, { op, purchase_id: 1, ...body }, NOW);
const setup = () => {
  const db = fakeD1();
  db.sqlite.exec(`INSERT INTO purchases (id, title, price, created_at) VALUES (1, 'Test', 100, '${NOW}'), (2, 'Annat', 50, '${NOW}')`);
  return db;
};
const n = (db, sql) => db.sqlite.prepare(`SELECT COUNT(*) AS n FROM ${sql}`).get().n;

test("ett tomt inköp tas bort med sin påbörjade mottagning, och bara det", async () => {
  const db = setup();
  await inv(db, "receive_draft_save", { receipt_id: "R1", data: { v: 3 } });
  await inv(db, "receive_draft_save", { receipt_id: "R2", purchase_id: 2, data: { v: 3 } });
  db.sqlite.exec(`INSERT INTO quick_lots (id, created_at, updated_at, mode, input, purchase_id) VALUES ('q', '${NOW}', '${NOW}', 'olika', '{}', 1)`);
  assert.equal((await inv(db, "batch")).delete_block, null);
  assert.deepEqual(await inv(db, "purchase_delete"), { deleted: true });
  assert.deepEqual(db.sqlite.prepare("SELECT id FROM purchases").all().map((r) => r.id), [2]);
  assert.deepEqual(db.sqlite.prepare("SELECT receipt_id FROM inv_receipt_drafts").all().map((r) => r.receipt_id), ["R2"]);
  assert.equal(n(db, "quick_lots WHERE purchase_id IS NULL"), 1); // värderingen finns kvar
  assert.deepEqual(await inv(db, "purchase_delete"), { deleted: true }); // dubbeltryck
  // En sparning som var på väg lägger inte tillbaka utkastet.
  assert.deepEqual(await inv(db, "receive_draft_save", { receipt_id: "R1", data: { v: 3 } }), { done: true });
  assert.equal(n(db, "inv_receipt_drafts"), 1);
});

test("ett inköp som används går inte att ta bort, och svaret säger varför", async () => {
  const cases = [
    ["UPDATE purchases SET receipt_id = 5 WHERE id = 1", /kvitto/],
    ["INSERT INTO ads (id, purchase_id) VALUES ('a', 1)", /har annonser/],
    ["INSERT INTO own_items (id, purchase_id) VALUES ('a', 1)", /fotade annonser/],
    [`INSERT INTO inv_bags (id, purchase_id, created_at, updated_at) VALUES ('P', 1, '${NOW}', '${NOW}')`, /påsar/],
    [`INSERT INTO inventory_events (at, purchase_id, kind) VALUES ('${NOW}', 1, 'kostnad')`, /historik/],
  ];
  for (const [sql, why] of cases) {
    const db = setup();
    db.sqlite.exec(sql);
    const r = await inv(db, "purchase_delete");
    assert.equal(r.blocked, true);
    assert.match(r.error, why);
    assert.match((await inv(db, "batch")).delete_block, why);
    assert.equal(n(db, "purchases"), 2);
  }
});

test("ett mottaget parti ligger kvar, även om alla figurer har rättats bort", async () => {
  const db = setup();
  const { created } = await inv(db, "receive_groups", { receipt_id: "R1", location: "A1", groups: { standard: { count: 1 } } });
  assert.match((await inv(db, "purchase_delete")).error, /figurer i lagret/);
  await inv(db, "void_item", { item_id: created[0].id ?? created[0], reason: "räknade fel" });
  assert.equal((await inv(db, "purchase_delete")).blocked, true);
  assert.equal(n(db, "purchases"), 2);
});

test("åtgärden släpps igenom av servern", () => assert.ok(INVENTORY_OPS.includes("purchase_delete")));
