// Förbered bilder: namn, urval, felhantering och mappregler. Bara påhittade annonser.
import { test } from "node:test";
import assert from "node:assert/strict";
import { filesPresent, folderSink, isOwnFile, isPrepared, paceText, pickLine, planPrep, runPrep, zipSink } from "../public/vinted-prep.js";
import { fakeD1 } from "./helpers/fake-d1.js";
import { inventory } from "../worker/src/inventory.js";
import { vinted } from "../worker/src/vinted.js";

const ad = (n, count, more = {}) => {
  const item_id = `S${String(n).padStart(5, "0")}`;
  return { ad_id: `A${n}`, item_id, state: "redo", title: `Vara ${n}`, images: Array.from({ length: count }, (_, k) => ({ n: k })), images_sig: `sig${n}`, other_vinted: [], ...more };
};
const blob = (s) => new Blob([s]);

// Mapp i minnet med samma gränssnitt som webbläsarens.
function memDir(init = {}) {
  const files = new Map(Object.entries(init));
  return {
    files,
    async getFileHandle(name, { create } = {}) {
      if (!create && !files.has(name)) throw new Error("finns inte");
      return { getFile: async () => blob(files.get(name)), createWritable: async () => ({ write: async (b) => files.set(name, await b.text()), close: async () => {} }) };
    },
    async *entries() {
      for (const k of [...files.keys()]) yield [k, { kind: "file" }];
    },
    removeEntry: async (n) => files.delete(n),
  };
}
const book = () => {
  const rec = {};
  return { rec, remember: async (it, r) => void (rec[it.ad_id] = r), forget: async (it) => void delete rec[it.ad_id] };
};
const run = (items, sink, more = {}) => runPrep(items, { fetchImage: async (it, n) => blob(`${it.ad_id}/${n}`), latest: async (it) => it.images_sig, sink, ...more });

test("bildvalet: lager-ID och löpnummer på en rad med raka citattecken, även tio bilder", () => {
  assert.equal(pickLine(ad(342, 3)), '"S00342-01.jpg" "S00342-02.jpg" "S00342-03.jpg"');
  const ten = pickLine(ad(342, 10));
  assert.match(ten, /^"S00342-01\.jpg" .* "S00342-10\.jpg"$/);
  assert.equal(ten.length, 159);
  assert.ok(!/[\n“”]/.test(ten));
});

test("urvalet: bara redo, och saknat, dubbelt eller motstridigt ID flaggas utan att stoppa resten", () => {
  const items = [ad(1, 3), ad(2, 1), ad(3, 2, { state: "överhoppad" }), ad(4, 2, { state: "publicerad" }), ad(5, 2, { item_id: null }), ad(6, 2, { title_conflict: "Rubriken innehåller S00009" }), ad(7, 0), ad(8, 1), ad(9, 1, { blocked: "reserverad" })];
  const all = [...items, { ...ad(8, 2), ad_id: "annan" }];
  const p = planPrep(items, all);
  assert.deepEqual(p.ready.map((i) => i.ad_id), ["A1", "A2"]);
  assert.equal(p.images, 4);
  assert.equal(p.skipped, 1);
  assert.deepEqual(p.issues.map((i) => i.ad_id), ["A5", "A6", "A7", "A8", "A9"]);
  assert.match(p.issues[3].why, /S00008 finns på flera annonser/, "dubbletten i en annan låda upptäcks");
});

test("körningen: ett fel stoppar bara den annonsen, högst tre annonser samtidigt, och bara hela annonser räknas", async () => {
  const dir = memDir();
  const b = book();
  let now = 0;
  let max = 0;
  const items = Array.from({ length: 30 }, (_, i) => ad(i + 1, (i % 10) + 1));
  const r = await run(items, folderSink(dir, b), {
    fetchImage: async (it, n) => {
      max = Math.max(max, ++now);
      await new Promise((ok) => setImmediate(ok));
      now--;
      if (it.ad_id === "A7" && n === 3) throw new Error("nätfel");
      return blob(`${it.ad_id}/${n}`);
    },
  });
  assert.equal(max, 3);
  assert.equal(r.done.length, 29);
  assert.deepEqual(r.failed, [{ ad_id: "A7", item_id: "S00007", error: "bild 4: nätfel" }]);
  assert.equal(b.rec.A7, undefined);
  assert.equal(dir.files.get("S00030-10.jpg"), "A30/9");
  assert.ok(isPrepared(b.rec.A30, items[29]));
  assert.ok(!isPrepared(b.rec.A30, { ...items[29], images_sig: "ny ordning" }));
});

test("mappen: gamla bilder för samma ID tas bort, allt annat lämnas", async () => {
  const dir = memDir({ "S00001-05.jpg": "gammal", "S00001-omslag.jpg": "egen", "S00010-05.jpg": "annan vara", "semester.jpg": "egen", "01.jpg": "egen" });
  const b = book();
  await run([ad(1, 2)], folderSink(dir, b));
  assert.deepEqual([...dir.files.keys()].sort(), ["01.jpg", "S00001-01.jpg", "S00001-02.jpg", "S00001-omslag.jpg", "S00010-05.jpg", "semester.jpg"]);
  assert.equal(await filesPresent(dir, b.rec.A1), true);
  dir.files.delete("S00001-02.jpg");
  assert.equal(await filesPresent(dir, b.rec.A1), false);
  assert.equal(isOwnFile("S00001", "S000011-01.jpg"), false);
});

test("ändras bilderna under hämtningen blir annonsen inte förberedd, och en gammal uppgift gäller inte längre", async () => {
  const b = book();
  b.rec.A1 = { sig: "sig1", item_id: "S00001" };
  const r = await run([ad(1, 2)], folderSink(memDir(), b), { latest: async () => "annan" });
  assert.match(r.failed[0].error, /ändrades/);
  assert.equal(b.rec.A1, undefined);
});

test("avbryt: påbörjade annonser räknas inte som klara", async () => {
  const b = book();
  let n = 0;
  const r = await run([ad(1, 1), ad(2, 5), ad(3, 1)], folderSink(memDir(), b), { parallel: 1, cancelled: () => n >= 2, fetchImage: async () => (n++, blob("x")) });
  assert.equal(r.cancelled, true);
  assert.deepEqual(r.done, ["A1"]);
  assert.deepEqual(Object.keys(b.rec), ["A1"]);
});

test("ZIP: delas upp så att hela kön inte ligger i minnet, och en misslyckad annons kommer inte med", async () => {
  const parts = [];
  const b = book();
  const sink = zipSink({ ...b, max: 10, save: async (f) => void parts.push(f.map((x) => x.name)) });
  const r = await run([ad(1, 2), ad(2, 2), ad(3, 1), ad(4, 2)], sink, {
    parallel: 1,
    fetchImage: async (it) => {
      if (it.ad_id === "A2") throw new Error("fel");
      return blob("12345");
    },
  });
  await sink.flush();
  assert.deepEqual(parts, [["S00001-01.jpg", "S00001-02.jpg"], ["S00003-01.jpg", "S00004-01.jpg", "S00004-02.jpg"]]);
  assert.deepEqual(Object.keys(b.rec), r.done);
});

test("tiden per annons räknar inte långa pauser", () => {
  assert.equal(paceText([]), "");
  assert.equal(paceText([30_000, 50_000, 3_600_000]), "50 s, snitt 40 s på 2 annonser");
});

test("avbrott efter att annonsen sparats: omförsöket med länk ger samma post, inte två", async () => {
  const db = fakeD1();
  const now = "2027-01-10T09:00:00.000Z";
  db.sqlite.prepare("INSERT INTO purchases (id, created_at, bought_at, source, title, price, item_count, status) VALUES (1, ?1, '2027-01-01', 'test', 'Parti', 100, 1, 'öppen')").run(now);
  await inventory(db, { op: "receive", purchase_id: 1, receipt_id: "R", count: 1, location: "A1" }, now);
  db.sqlite.prepare("INSERT INTO ads (id, created_at, updated_at, status, settings, images, title, price, source) VALUES ('K1', ?1, ?1, 'Klar', '{\"inv_item\":\"S00001\"}', '[]', 'Vara', 90, 'app')").run(now);
  const env = { DB: db };
  await vinted(env, { op: "vq_add", ad_ids: ["K1"] }, now);
  db.sqlite.exec("CREATE TRIGGER stopp BEFORE UPDATE OF published_at ON vinted_queue BEGIN SELECT RAISE(ABORT, 'avbrott'); END");
  await assert.rejects(vinted(env, { op: "vq_confirm", ad_id: "K1", price: 90 }, now), /avbrott/);
  db.sqlite.exec("DROP TRIGGER stopp");
  const r = await vinted(env, { op: "vq_confirm", ad_id: "K1", price: 90, url: "https://www.vinted.se/items/5550001" }, now);
  assert.equal(r.confirmed, true);
  assert.deepEqual(db.sqlite.prepare("SELECT external_id FROM inv_listings").all().map((x) => x.external_id), ["5550001"]);
});
