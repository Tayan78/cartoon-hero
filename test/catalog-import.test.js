import test from "node:test";
import assert from "node:assert/strict";
import { copyFileSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { dryRun, httpTransport, importImages, importRows } from "../scripts/catalog/run.mjs";
import { readSource } from "../scripts/catalog/source.mjs";
import { condition, listingKind, suggestName } from "../lib/catalog/text.js";
import { createImportKey, handleCatalogImport, sniffMime } from "../worker/src/market-import.js";
import { catalogD1 } from "./helpers/fake-d1.js";
import { memoryBucket, POSTS, seedItems, sourcePackage, zip } from "./helpers/catalog-source.js";

async function setup() {
  const env = { CATALOG: catalogD1(), REFS: memoryBucket() };
  seedItems(env.CATALOG.sqlite);
  const { key } = await createImportKey(env.CATALOG);
  const fetchImpl = (u, init) => handleCatalogImport(new Request(u, init), env, new URL(u));
  const all = (sql) => env.CATALOG.sqlite.prepare(sql).all().map((r) => ({ ...r }));
  return { env, key, fetchImpl, all, t: httpTransport({ url: "http://x", key, fetchImpl }) };
}
const load = async (t, src) => {
  const r = await importRows(t, src);
  return t.send("activate", { version: r.version });
};
const TABLES = ["market_listings", "market_prices", "market_raw", "reference_images", "market_listing_images", "market_options", "market_item_links", "market_link_events", "market_import_runs"];

test("Torrkörning: räknar och matchar utan att skriva", async () => {
  const { t, all } = await setup();
  const { dir } = sourcePackage();
  const r = await dryRun(t, await readSource(dir), dir);
  assert.deepEqual(r.models, { candidate: 3, unmatched: 1, ambiguous: 1 });
  assert.deepEqual(r.listings, { candidate: 7, unmatched: 1, ambiguous: 1, utan_modell: 2 });
  assert.equal(all("SELECT COUNT(*) AS n FROM market_listings")[0].n, 0);
});

test("Import: avbruten import fortsätter, och en andra körning ger inga nya rader", async () => {
  const { t, env, all } = await setup();
  const { dir } = sourcePackage();
  const src = await readSource(dir);
  await assert.rejects(importRows(t, src, { stopAfter: 20 }), /Avbruten/);
  const half = await t.send("activate", { version: 1 });
  assert.equal(half.activated, false);
  assert.ok(half.problems.length);
  assert.equal((await t.send("status")).active, null);
  const r = await load(t, src);
  assert.equal(r.activated, true);
  assert.deepEqual(r.links, { candidate: 7, unmatched: 1, ambiguous: 1, review: 2 });
  const count = () => TABLES.map((x) => all(`SELECT COUNT(*) AS n FROM ${x}`)[0].n);
  const before = count();
  assert.equal((await importRows(t, src)).sent, 0);
  assert.equal((await t.send("activate", { version: 1 })).links_changed, 0);
  assert.deepEqual(count(), before);
  assert.deepEqual(all("SELECT item_id, candidates FROM market_item_links WHERE pid = 'AA-2'"), [{ item_id: null, candidates: "[2,3]" }]);
  assert.equal(env.CATALOG.sqlite.prepare("SELECT COUNT(*) AS n FROM item").get().n, 6); // inga nya modeller
});

test("Bilder: avbrott mitt i, ändrad fil, saknat arkiv och omkörning", async () => {
  const { t, env, key, fetchImpl, all } = await setup();
  const { dir, archives } = sourcePackage();
  const src = await readSource(dir);
  await load(t, src);
  const some = await importImages(t, src.manifest, dir, { limit: 2, concurrency: 1 });
  assert.equal(some.uploaded, 2);
  // Resten: ett arkiv saknas och en fil i det andra är utbytt.
  const other = mkdtempSync(join(tmpdir(), "arkiv-"));
  writeFileSync(join(other, "bilder-2.zip"), zip({ ...archives["bilder-2.zip"], "images/5.png": Buffer.from("x".repeat(archives["bilder-2.zip"]["images/5.png"].length)) }));
  const bad = await importImages(t, src.manifest, other);
  assert.deepEqual(bad.missing_archives, ["bilder-1.zip"]);
  assert.ok(bad.problems.some((p) => p === "bilder-2.zip/images/5.png: Fel kontrollsumma"), bad.problems.join("\n"));
  assert.equal(all("SELECT status FROM reference_images WHERE path = 'images/5.png'")[0].status, "saknas");
  assert.ok(all("SELECT ref FROM market_import_log WHERE part = 'bild'").some((r) => r.ref === "bilder-2.zip/images/5.png"));
  const rest = await importImages(t, src.manifest, dir);
  assert.deepEqual([rest.left, rest.problems], [0, []]);
  assert.deepEqual(all("SELECT status, mime, COUNT(*) AS n FROM reference_images GROUP BY 1, 2"), [{ status: "redo", mime: "image/png", n: 9 }]);
  assert.equal(env.REFS.puts, 9); // varje bild skrevs en gång
  assert.equal((await importImages(t, src.manifest, dir)).uploaded, 0);
  // Fel innehåll kan aldrig skriva över en färdig bild, och servern kontrollerar själv summan.
  const [{ sha256: s, r2_key: k }] = all("SELECT sha256, r2_key FROM reference_images LIMIT 1");
  const was = env.REFS.files.get(k);
  await t.putImage(s, Buffer.from("trasig"));
  assert.equal(env.REFS.files.get(k), was);
  env.CATALOG.sqlite.exec(`UPDATE reference_images SET status = 'saknas' WHERE sha256 = '${s}'`);
  const res = await fetchImpl(`http://x/catalog-import/image/${s}`, { method: "PUT", headers: { "x-import-key": key }, body: Buffer.alloc(was.length) });
  assert.equal(res.status, 422);
  assert.equal(all(`SELECT status FROM reference_images WHERE sha256 = '${s}'`)[0].status, "fel");
  assert.equal(env.REFS.files.get(k), was);
});

test("Källan: ändrad fil i startpaketet stoppar allt med filnamnet", async () => {
  const { dir } = sourcePackage();
  copyFileSync(join(dir, "bilder-1.zip"), join(dir, "r2-manifest.csv"));
  await assert.rejects(readSource(dir), /r2-manifest\.csv har fel kontrollsumma/);
});

test("Ny version: granskning finns kvar, historiken växer och återställning byter tillbaka", async () => {
  const { t, env, all } = await setup();
  await load(t, await readSource(sourcePackage().dir));
  env.CATALOG.sqlite.exec("UPDATE market_item_links SET status = 'verified', item_id = 1, item_number = '13001' WHERE pid = 'BB-2'; UPDATE market_item_links SET status = 'rejected', item_id = NULL WHERE pid = 'NN-1'");
  env.CATALOG.sqlite.exec("UPDATE item SET item_number = '19999' WHERE item_id = 6");
  const posts = POSTS.map((p) => (p[0] === "AA-1" ? [...p.slice(0, 4), 7990, 7990, ...p.slice(6)] : p));
  const r = await load(t, await readSource(sourcePackage({ posts, snapshot: "2027-01-01" }).dir));
  assert.deepEqual([r.version, r.previous], [2, 1]);
  assert.deepEqual(all("SELECT pid, status FROM market_item_links WHERE pid IN ('BB-2', 'NN-1') ORDER BY pid"), [{ pid: "BB-2", status: "verified" }, { pid: "NN-1", status: "rejected" }]);
  assert.deepEqual(all("SELECT from_status, to_status, to_item FROM market_link_events WHERE pid = 'AA-4'"), [{ from_status: "unmatched", to_status: "candidate", to_item: 6 }]);
  assert.deepEqual(all("SELECT observed_on, low_minor FROM market_prices WHERE pid = 'AA-1' ORDER BY observed_on"), [{ observed_on: "2026-12-01", low_minor: 8990 }, { observed_on: "2027-01-01", low_minor: 7990 }]);
  const back = await t.send("rollback");
  assert.deepEqual([back.version, back.rolled_back_from], [1, 2]);
  assert.equal(all("SELECT COUNT(*) AS n FROM market_listings WHERE version = 2")[0].n, POSTS.length); // inget raderat
});

test("Spärr: samma bild på två modeller blir ingen referens men finns kvar", async () => {
  const { t, all } = await setup();
  await load(t, await readSource(sourcePackage().dir));
  assert.deepEqual(all("SELECT path, blocked FROM reference_images WHERE blocked IS NOT NULL"), [{ path: "images/7.png", blocked: "Används för olika modeller: 13003, 13004" }]);
  assert.equal(all("SELECT COUNT(*) AS n FROM market_listing_images x JOIN reference_images i USING (sha256) WHERE i.path = 'images/7.png'")[0].n, 2);
});

test("Importnyckeln: fel, utgången och ersatt nyckel nekas", async () => {
  const { env, key, fetchImpl } = await setup();
  const ask = async (k, at) => (await handleCatalogImport(new Request("http://x/catalog-import", { method: "POST", headers: k ? { "x-import-key": k } : {}, body: '{"op":"status"}' }), env, new URL("http://x/catalog-import"), at)).status;
  assert.equal(await ask(null), 401);
  assert.equal(await ask("fel"), 401);
  assert.equal(await ask(key), 200);
  assert.equal(await ask(key, Date.now() + 8 * 86400000), 401);
  await createImportKey(env.CATALOG);
  assert.equal(await ask(key), 401);
  assert.equal(env.CATALOG.sqlite.prepare("SELECT value FROM market_state WHERE key = 'import_key'").get().value.includes(key), false);
  assert.equal((await fetchImpl("http://x/catalog-import/image/../../x", { method: "PUT", body: "x" })).status, 401);
});

test("Tillfälliga fel försöks igen, fel nyckel gör det inte", async () => {
  let n = 0;
  const t = httpTransport({ url: "http://x", key: "k", fetchImpl: async () => (++n === 1 ? Response.json({ ok: false }, { status: 429 }) : Response.json({ ok: true, a: 1 })) });
  assert.equal((await t.send("status")).a, 1);
  assert.equal(n, 2);
  n = 0;
  const no = httpTransport({ url: "http://x", key: "k", fetchImpl: async () => (n++, Response.json({ ok: false, error: "nej" }, { status: 401 })) });
  await assert.rejects(no.send("status"), /nej/);
  assert.equal(n, 1);
});

test("Slag, skick, namn och filtyp", () => {
  const kind = (title, o = {}) => listingKind({ title, origin: "https://a.example", ...o });
  assert.deepEqual([kind("Fjord hengst 13753"), kind("Merrie uit set 42438"), kind("Lahjakortti"), kind("Bunny sleutelhanger"), kind("X", { url: "https://annan.example/x" })], ["figur", "del_av_set", "presentkort", "merch", "extern"]);
  assert.deepEqual([condition({ tagged_new: 1 }), condition({ tagged_new: 0, title: "x" }), condition({ title: "Hevonen - Second Hand" }), condition({ description: "Käyttämätön" })], ["ny", "okant", "begagnad", "okant"]);
  assert.equal(suggestName([{ pid: "B", title: "Schleich Vuonohevonen Felix 13753" }, { pid: "A", title: "Schleich 13753 Vuonohevonen Felix - Second Hand" }], "13753").name, "Vuonohevonen Felix");
  assert.equal(sniffMime(Buffer.from("<html></html>    ")), null);
});
