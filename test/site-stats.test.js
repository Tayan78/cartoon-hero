import { test } from "node:test";
import assert from "node:assert/strict";
import { site } from "../worker/src/site.js";
import { fakeD1 } from "./helpers/fake-d1.js";

test("Sajten: klick per dag och språk, mest klickade och sålt efter klick", async () => {
  const db = fakeD1();
  const now = new Date("2026-12-20T12:00:00Z");
  await db.prepare("INSERT INTO listings (id, title, price, status, url) VALUES ('1', 'Schleich Fellponny hingst 13739', 99, 'Aktiv', 'https://www.tradera.com/item/1'), ('2', 'Schleich Arabsto 13761', 76, 'Såld', 'https://www.tradera.com/item/2')").run();
  await db
    .prepare("INSERT INTO site_clicks (day, item_id, lang, clicks) VALUES ('2026-12-20', '1', 'fi', 3), ('2026-12-19', '1', 'sv', 1), ('2026-12-15', '2', 'fi', 2), ('2026-10-01', '1', 'fi', 9)")
    .run();
  // Såld efter klicket räknas, såld före räknas inte.
  await db
    .prepare("INSERT INTO own_sales (order_id, item_id, title, quantity, unit_price, paid_at, created_at) VALUES (1, '2', 'Schleich Arabsto 13761', 1, 76, '2026-12-16T10:00:00', '2026-12-16T09:00:00'), (2, '1', 'Schleich Fellponny hingst 13739', 1, 99, '2026-12-01T10:00:00', '2026-12-01T09:00:00')")
    .run();
  const r = await site(db, { op: "summary", days: 30 }, now);
  assert.equal(r.days.length, 30);
  assert.equal(r.days.at(-1).day, "2026-12-20");
  assert.deepEqual(r.totals, { d7: 6, d30: 6, fi: 5, sv: 1, items: 2 });
  assert.equal(r.top[0].item_id, "1");
  assert.equal(r.top[0].clicks, 4);
  assert.equal(r.top[0].fi, 3);
  assert.equal(r.top[0].title, "Schleich Fellponny hingst 13739");
  assert.equal(r.sold.count, 1);
  assert.equal(r.sold.revenue, 76);
  assert.equal(r.sold.items[0].item_id, "2");
});

test("Sajten: tomt läge utan klick", async () => {
  const r = await site(fakeD1(), { op: "summary" }, new Date("2026-12-20T12:00:00Z"));
  assert.equal(r.totals.d30, 0);
  assert.equal(r.top.length, 0);
  assert.equal(r.sold.count, 0);
});
