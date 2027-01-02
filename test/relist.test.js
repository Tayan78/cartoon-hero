// Starta om utgångna annonser på Tradera (lib/relist.js, relist_plan i lagret). Tradera är alltid en attrapp.
import { test } from "node:test";
import assert from "node:assert/strict";
import { fakeD1 } from "./helpers/fake-d1.js";
import { inventory } from "../worker/src/inventory.js";
import { relistOne, relistPlan } from "../lib/relist.js";

const NOW = "2027-01-02T12:00:00.000Z";

async function setup() {
  const db = fakeD1();
  const inv = (body) => inventory(db, body, NOW);
  db.sqlite.prepare("INSERT INTO purchases (id, created_at, bought_at, source, title, price, item_count, status) VALUES (1, ?1, '2026-11-01', 'blocket', 'Hästlåda', 300, 6, 'öppen')").run(NOW);
  await inv({ op: "receive", purchase_id: 1, receipt_id: "R1", count: 6 });
  const ad = (ext, title, ids, channel = "tradera") => inv({ op: "link", channel, external_id: ext, title, price_ore: 9900, item_ids: ids });
  await ad("7001", "Häst", ["S00001"]);
  await ad("7002", "Föl", ["S00002"]);
  await ad("88", "Föl", ["S00002"], "vinted");
  await ad("7003", "Paket", ["S00003", "S00004"]);
  await ad("7005", "Ko", ["S00005"]);
  db.sqlite.exec("UPDATE inv_listings SET status = 'avslutad' WHERE channel = 'tradera'");
  // Tradera: gamla annonser är avslutade, omstart ger id + 1000.
  const t = { calls: [], items: {}, restarts: {}, answer: null };
  for (const [id, price] of [["7001", 120], ["7002", 80], ["7003", 300], ["7005", 50]]) t.items[id] = { id: Number(id), itemType: 3, shortDescription: `Annons ${id}`, buyItNowPrice: price, status: { ended: true } };
  const reply = (body, status = 200) => new Response(JSON.stringify(body), { status });
  const fetchImpl = async (url, opts = {}) => {
    const path = new URL(url).pathname;
    t.calls.push(`${opts.method ?? "GET"} ${path}`);
    const id = path.match(/items\/(\d+)/)[1];
    if (path.endsWith("/restarts")) return reply({ restartedItems: t.restarts[id] ? [{ restartedItemId: Number(id), restartedAsItemId: t.restarts[id] }] : [] });
    if (path.endsWith("/restart")) return t.answer ? t.answer(id, reply) : t.restart(id, reply);
    return t.items[id] ? reply(t.items[id]) : reply({ title: "Not found" }, 404);
  };
  t.restart = (id, r) => {
    const n = Number(id) + 1000;
    t.items[n] = { ...t.items[id], id: n, status: { ended: false } };
    t.restarts[id] = n;
    return r({ isSuccessful: true, oldItemId: Number(id), newItemId: n });
  };
  const deps = { own: async () => ({ auth: { token: "t", user_id: 1 } }), inv, fetchImpl, wait: async () => {} };
  const posts = () => t.calls.filter((c) => c.startsWith("POST"));
  const expired = async () => (await inv({ op: "items", filter: "utgangna" })).items.map((i) => i.id);
  return { db, inv, t, deps, posts, expired };
}

test("Planen: pris från Tradera, paket räknas en gång, Vinted och upptagna hoppas över", async () => {
  const { db, inv, t, deps, posts } = await setup();
  let p = await relistPlan(["S00001", "S00002", "S00003", "S00004", "S00006"], deps);
  assert.deepEqual(p.ready.map((r) => [r.listing_id, r.price, r.item_ids]).sort(), [["7001", 120, ["S00001"]], ["7003", 300, ["S00003", "S00004"]]]);
  assert.deepEqual(p.skipped.map((s) => s.reason), ["S00002 ligger ute på en annan kanal", "har ingen utgången Tradera-annons"]);
  assert.deepEqual(posts(), [], "planen ändrar inget på Tradera");
  // En figur i paketet såld: hela paketet stannar. Aktiv eller borttagen hos Tradera: hoppas över.
  db.sqlite.exec("UPDATE inventory_items SET status = 'skickad' WHERE id = 'S00004'");
  t.items["7001"].status.ended = false;
  delete t.items["7005"];
  p = await relistPlan(["S00001", "S00003", "S00005"], deps);
  assert.deepEqual(p.ready, []);
  assert.deepEqual(p.skipped.map((s) => s.reason).sort(), ["S00004 är inte ledig längre", "annonsen finns inte kvar hos Tradera", "annonsen är fortfarande aktiv på Tradera"].sort());
  await assert.rejects(relistPlan(Array.from({ length: 26 }, (_, i) => `S${i}`), deps), /Högst 25/);
});

test("Omstart: den nya annonsen kopplas till samma figurer och de lämnar listan", async () => {
  const { db, deps, posts, expired } = await setup();
  const r = await relistOne("7003", ["S00003", "S00004"], deps);
  assert.deepEqual([r.state, r.new_id, r.price], ["klar", "8003", 300]);
  assert.deepEqual(posts(), ["POST /v4/listings/items/7003/restart"]);
  const rows = db.sqlite.prepare("SELECT x.item_id, l.status, l.price_ore FROM inv_listings l JOIN inv_listing_items x ON x.listing_id = l.id WHERE l.external_id = '8003' ORDER BY 1").all().map((x) => ({ ...x }));
  assert.deepEqual(rows, [{ item_id: "S00003", status: "aktiv", price_ore: 30000 }, { item_id: "S00004", status: "aktiv", price_ore: 30000 }]);
  assert.ok(!(await expired()).includes("S00003"));
  // En gång till: lagret stoppar innan Tradera tillfrågas.
  assert.equal((await relistOne("7003", ["S00003", "S00004"], deps)).state, "nej");
  assert.equal(posts().length, 1);
});

test("Såld sedan planen visades: startas aldrig om", async () => {
  const { db, deps, posts } = await setup();
  db.sqlite.exec("UPDATE inventory_items SET status = 'skickad' WHERE id = 'S00001'");
  const r = await relistOne("7001", ["S00001"], deps);
  assert.deepEqual([r.state, r.reason], ["nej", "S00001 är inte ledig längre"]);
  assert.deepEqual(posts(), []);
});

test("Tradera säger nej: förklaringen visas och figuren ligger kvar", async () => {
  const { t, deps, expired } = await setup();
  t.answer = (id, r) => r({ isSuccessful: false, validationError: "No restarts left" });
  const r = await relistOne("7001", ["S00001"], deps);
  assert.deepEqual([r.state, r.reason, r.stop], ["nej", "Tradera: No restarts left", undefined]);
  assert.ok((await expired()).includes("S00001"));
  // Saknad behörighet stoppar resten.
  t.answer = (id, r2) => r2({ title: "Forbidden" }, 403);
  const no = await relistOne("7001", ["S00001"], deps);
  assert.deepEqual([no.state, no.stop], ["nej", true]);
  assert.match(no.reason, /koppla kontot igen/);
});

test("Tappat svar: annonsen hittas i historiken, annars är utfallet osäkert", async () => {
  const { t, deps, posts, expired } = await setup();
  t.answer = (id, r) => (t.restart(id, r), r({ title: "Timeout" }, 504));
  const r = await relistOne("7001", ["S00001"], deps);
  assert.deepEqual([r.state, r.new_id], ["klar", "8001"]);
  t.answer = () => {
    throw new TypeError("fetch failed");
  };
  const lost = await relistOne("7005", ["S00005"], deps);
  assert.deepEqual([lost.state, lost.stop], ["osäker", true]);
  assert.equal(posts().length, 2, "ingen omstart försöks två gånger");
  assert.ok((await expired()).includes("S00005"));
});

test("Syns inte än: inget kopplas, och nästa tryck kopplar utan ny annons", async () => {
  const { t, deps, expired } = await setup();
  t.answer = (id, r) => r({ isSuccessful: true, newItemId: 9001 });
  assert.equal((await relistOne("7001", ["S00001"], deps)).state, "väntar");
  assert.ok((await expired()).includes("S00001"));
  t.restarts["7001"] = 9001;
  t.items["9001"] = { ...t.items["7001"], id: 9001, status: { ended: false } };
  t.answer = (id, r) => r({ isSuccessful: false, validationError: "Item has already been restarted" });
  const r = await relistOne("7001", ["S00001"], deps);
  assert.deepEqual([r.state, r.new_id], ["klar", "9001"]);
  assert.ok(!(await expired()).includes("S00001"));
});
