import { test } from "node:test";
import assert from "node:assert/strict";
import { site } from "../worker/src/site.js";
import { fakeD1 } from "./helpers/fake-d1.js";

test("Sajten: klick per dag och språk, mest klickade och sålt efter klick", async () => {
  const db = fakeD1();
  const now = new Date("2026-12-20T12:00:00Z");
  await db.prepare("INSERT INTO listings (id, title, price, status, url) VALUES ('1', 'Schleich Fellponny hingst 13739', 99, 'Aktiv', 'https://www.tradera.com/item/1'), ('2', 'Schleich Arabsto 13761', 76, 'Såld', 'https://www.tradera.com/item/2')").run();
  await db
    .prepare("INSERT INTO site_clicks (day, item_id, lang, device, country, city, clicks) VALUES ('2026-12-20', '1', 'fi', 'mobil', 'FI', 'Helsinki', 3), ('2026-12-19', '1', 'sv', 'dator', 'SE', 'Stockholm', 1), ('2026-12-15', '2', 'fi', 'mobil', 'FI', 'Tampere', 2), ('2026-10-01', '1', 'fi', 'mobil', 'FI', 'Helsinki', 9)")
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
  assert.deepEqual(r.clicks.devices.map((d) => [d.device, d.clicks]), [["mobil", 5], ["dator", 1]]);
  assert.equal(r.clicks.cities[0].city, "Helsinki");
});

test("Sajten: tomt läge utan klick", async () => {
  const r = await site(fakeD1(), { op: "summary" }, new Date("2026-12-20T12:00:00Z"));
  assert.equal(r.totals.d30, 0);
  assert.equal(r.top.length, 0);
  assert.equal(r.sold.count, 0);
});

test("Besöksräknaren: räknar sidvisningar och besök per källa och land, hoppar över botar och ägaren", async () => {
  const { handleHit, sourceOf } = await import("../worker/src/hit.js");
  const db = fakeD1();
  const hit = (q, ua = "Mozilla/5.0 (iPhone)", country = "FI") => {
    const req = new Request(`https://w.dev/hit?${q}`, { method: "POST", headers: { "user-agent": ua, referer: "https://lelutalli.fi/fi/" } });
    Object.defineProperty(req, "cf", { value: { country } });
    return handleHit(req, { DB: db }, new URL(req.url));
  };
  await hit("p=/fi/&e=1&r=www.google.fi");
  await hit("p=/fi/hevoset/&e=0");
  await hit("p=/fi/&e=1&r=", undefined, "SE");
  await hit("p=/fi/&e=1&r=www.google.fi", "Googlebot/2.1");
  await hit("p=/fi/&e=1&own=1");
  await hit("p=https://evil.example/&e=1");
  // Utan Referer från sajten (t.ex. en robot som anropar /hit direkt) räknas inget.
  const direct = new Request("https://w.dev/hit?p=/fi/&e=1", { method: "POST", headers: { "user-agent": "Mozilla/5.0" } });
  await handleHit(direct, { DB: db }, new URL(direct.url));
  assert.equal(sourceOf("www.google.fi"), "google");
  assert.equal(sourceOf(""), "direkt");
  const r = await site(db, { op: "summary" }, new Date());
  assert.equal(r.visits.d30, 2);
  assert.equal(r.visits.views30, 3);
  assert.deepEqual(r.visits.sources.map((s) => [s.source, s.visits]).sort(), [["direkt", 1], ["google", 1]]);
  assert.equal(r.visits.countries[0].country, "FI");
  assert.equal(r.visits.landing[0].path, "/fi/");
  assert.equal(r.visits.devices[0].device, "mobil");
  assert.ok(r.visits.cities.some((c) => c.city === "okänd" || c.city));
});

test("Besöksräknaren: datacenter räknas som robot, enhet ur webbläsaren", async () => {
  const { isBot, deviceOf } = await import("../worker/src/hit.js");
  const req = (ua, org) => {
    const r = new Request("https://w.dev/hit", { headers: { "user-agent": ua } });
    Object.defineProperty(r, "cf", { value: { asOrganization: org } });
    return r;
  };
  assert.equal(isBot(req("Mozilla/5.0 (Windows NT 10.0) Chrome/131", "Amazon.com, Inc.")), true);
  assert.equal(isBot(req("Mozilla/5.0 (iPhone) Safari", "Elisa Oyj")), false);
  assert.equal(deviceOf("Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) Mobile/15E148 Safari"), "mobil");
  assert.equal(deviceOf("Mozilla/5.0 (iPad; CPU OS 17_0 like Mac OS X)"), "surfplatta");
  assert.equal(deviceOf("Mozilla/5.0 (Linux; Android 14; Pixel 8) Mobile Safari"), "mobil");
  assert.equal(deviceOf("Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/131"), "dator");
});
