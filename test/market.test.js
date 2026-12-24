import test from "node:test";
import assert from "node:assert/strict";
import { register } from "node:module";
import { importImages, importRows, httpTransport } from "../scripts/catalog/run.mjs";
import { readSource } from "../scripts/catalog/source.mjs";
import { createImportKey, handleCatalogImport } from "../worker/src/market-import.js";
import { market } from "../worker/src/market.js";
import { catalogD1, fakeD1 } from "./helpers/fake-d1.js";
import { memoryBucket, seedItems, sourcePackage } from "./helpers/catalog-source.js";

// worker/src/index.js kräver "cloudflare:workers", som bara finns hos Cloudflare.
const STUB = new URL("./helpers/cf-workers-stub.mjs", import.meta.url).href;
register(`data:text/javascript,${encodeURIComponent(`export async function resolve(s, c, next) { return s === "cloudflare:workers" ? { url: ${JSON.stringify(STUB)}, shortCircuit: true } : next(s, c); }`)}`);
const { default: worker } = await import("../worker/src/index.js");

async function setup({ images = false } = {}) {
  const env = { CATALOG: catalogD1(), DB: fakeD1(), REFS: memoryBucket(), APP_TOKEN: "hemligt" };
  seedItems(env.CATALOG.sqlite);
  const { key } = await createImportKey(env.CATALOG);
  const t = httpTransport({ url: "http://x", key, fetchImpl: (u, init) => handleCatalogImport(new Request(u, init), env, new URL(u)) });
  const { dir } = sourcePackage();
  const src = await readSource(dir);
  await importRows(t, src);
  await t.send("activate", { version: 1 });
  if (images) await importImages(t, src.manifest, dir);
  return { env, t, src, ask: (op, b = {}) => market(env, { op, ...b }), sql: (s) => env.CATALOG.sqlite.exec(s) };
}
const pids = (list) => list.map((p) => p.pid);

test("Sök: numret öppnar rätt modell och osäkra poster visas för sig", async () => {
  const { ask } = await setup();
  const r = await ask("search", { q: "13001", lang: "fi" });
  assert.deepEqual(r.items.map((i) => [i.itemId, i.exact, i.title.text]), [[1, true, "Schleich Testihevonen Felix 13001"]]);
  assert.deepEqual([pids(r.linked), pids(r.unlinked)], [["AA-1", "AA-5", "BB-1", "NN-1", "NN-2"], ["BB-2"]]);
  const f = await ask("search", { q: "felix" });
  assert.deepEqual([f.items[0].itemId, pids(f.unlinked)], [1, ["BB-2"]]);
  assert.equal((await ask("search", { q: "testhäst" })).items[0].itemId, 1);
  assert.equal((await ask("search", { q: "TESTHAST" })).items[0].itemId, 1);
});

test("Sök: flera modeller med samma nummer visas alla, filter, sidor och gränser", async () => {
  const { ask } = await setup();
  assert.deepEqual((await ask("search", { q: "13002" })).items.map((i) => i.itemId), [2, 3]);
  const nl = await ask("search", { q: "13001", country: "NL", in_stock: false });
  assert.deepEqual([pids(nl.linked), nl.unlinked], [["NN-1"], []]);
  const seen = [];
  for (let offset = 0; offset != null; ) {
    const p = await ask("search", { q: "13001", limit: 2, offset });
    seen.push(...pids([...p.linked, ...p.unlinked]));
    offset = p.next;
  }
  assert.deepEqual(seen, ["AA-1", "AA-5", "BB-1", "NN-1", "NN-2", "BB-2"]);
  await assert.rejects(ask("search", { q: "x".repeat(81) }), /högst 80/);
  await assert.rejects(ask("search", { q: "%" }), /minst två/);
  const inj = await ask("search", { q: "'; DROP TABLE item; --" });
  assert.deepEqual([inj.items, inj.linked, inj.unlinked], [[], [], []]);
  assert.ok((await ask("search", { q: "13001", limit: 9999 })).linked.length <= 50);
});

test("Priser: underlag, nytt, paket och ledtråd hålls isär och är aldrig slutpris", async () => {
  const { ask } = await setup();
  const { markets: m } = await ask("prices", { item_id: 1 });
  assert.deepEqual([m.FI.listPrice.low, m.FI.listPrice.high, m.FI.listPrice.count, m.FI.currency], [6499, 8990, 2, "EUR"]);
  assert.deepEqual([pids(m.FI.groups.ny), pids(m.FI.groups.ledtrad), pids(m.NL.groups.paket)], [["AA-5"], ["BB-2"], ["NN-2"]]);
  assert.deepEqual([m.NL.listPrice.low, m.NL.listPrice.high, m.NL.listPrice.soldOut], [3295, 3795, 1]);
  assert.deepEqual(m.NL.groups.underlag[0].options.map((o) => [o.label, o.price_minor]), [["normaal", 3795], ["beschadigd", 3295]]);
  assert.equal(m.SE.listPrice, null);
  for (const c of ["FI", "NL", "SE"]) assert.equal(m[c].verifiedSoldMedianMinor, null);
  assert.equal((await ask("item", { item_id: 1 })).recommendedMarket, null);
});

test("Egna försäljningar: bara slutförda räknas, landet visas per köp och median kräver tre", async () => {
  const { ask, sql, env } = await setup();
  sql(`INSERT INTO sales_order (order_id, channel, status, buyer_ref) VALUES (1,'Vinted','Slutförd','HEMLIG KÖPARE'),(2,'Vinted','Såld – ej skickad',NULL),(3,'Vinted','Slutförd',NULL),(4,'Vinted','Slutförd',NULL),(5,'Vinted',NULL,NULL);
    INSERT INTO sale (order_id, item_id, channel, sold_at, price_sek, price_type, quantity) VALUES (1,1,'Vinted','2026-08-14',400,NULL,1),(2,1,'Vinted','2026-11-29',400,NULL,1),(3,1,'Vinted','2026-07-01',900,'Bundle',1),(4,1,'Vinted','2026-07-02',50,NULL,3),(5,1,'Vinted','2026-06-01',10,NULL,1),(1,1,'Tradera','2026-06-01',10,NULL,1)`);
  const { own } = await ask("item", { item_id: 1 });
  assert.deepEqual([own.completed, own.pending, own.medianMinor, own.byCountry, own.sales.length], [1, 1, null, [{ country: null, completed: 1, medianMinor: null }], 5]);
  assert.equal(JSON.stringify(own).includes("HEMLIG"), false);
  sql("INSERT INTO sale (order_id, item_id, channel, sold_at, price_sek) VALUES (1,1,'Vinted','2026-05-01',300),(1,1,'Vinted','2026-05-02',200)");
  assert.equal((await ask("item", { item_id: 1 })).own.medianMinor, 30000);
  // Landet kommer ur appens försäljning när mejlets id är exakt samma.
  sql("UPDATE sales_order SET source_mail = 'abc123' WHERE order_id = 1");
  env.DB.sqlite.exec("INSERT INTO sales (created_at, sold_at, platform, price, ref, buyer_country) VALUES ('x', '2026-08-14', 'vinted', 400, 'vinted:abc123', 'FI'), ('x', '2026-08-14', 'vinted', 400, 'vinted:abc', 'NL')");
  assert.deepEqual((await ask("item", { item_id: 1 })).own.byCountry, [{ country: "FI", completed: 3, medianMinor: 30000 }]);
});

test("Uppslag i omgång: ordningen behålls och antalet frågor är fast", async () => {
  const { env, ask } = await setup();
  let n = 0;
  const real = env.CATALOG.prepare;
  env.CATALOG.prepare = (s) => (n++, real(s));
  const { results } = await ask("resolve", { numbers: ["19999", "13002", "13001", "?", "13001"] });
  assert.deepEqual(results.map((r) => [r.number, r.status, r.items.length]), [["19999", "unknown", 0], ["13002", "ambiguous", 2], ["13001", "found", 1], ["?", "invalid", 0], ["13001", "found", 1]]);
  assert.deepEqual(results[2].items[0].listPrices.FI.low, 6499);
  const few = n;
  n = 0;
  await ask("resolve", { numbers: Array.from({ length: 200 }, (_, i) => String(13000 + i)) });
  assert.equal(n, few);
  await assert.rejects(ask("resolve", { numbers: Array(201).fill("1") }), /Högst 200/);
});

test("Granskning: bekräfta, avvisa, ångra, versionsskydd och ny import", async () => {
  const { ask, t, env } = await setup();
  const { rows } = await ask("review", { status: "review", hints: true });
  assert.deepEqual(rows.map((r) => [r.pid, r.candidates.map((c) => c.itemId)]), [["BB-2", [1]]]);
  const { row } = await ask("review_save", { pid: "BB-2", decision: "verify", item_id: 1, revision: rows[0].link.revision });
  assert.equal(row.link.status, "verified");
  assert.equal((await ask("prices", { item_id: 1 })).markets.FI.listPrice.low, 6490);
  await assert.rejects(ask("review_save", { pid: "BB-2", decision: "reject", revision: 1 }), /har ändrats/);
  await assert.rejects(ask("review_save", { pid: "BB-2", decision: "verify", item_id: 999, revision: 2 }), /finns inte/);
  // Avvisad försvinner ur priset och ur namnförslagen, och överlever en ny aktivering.
  await ask("review_save", { pid: "NN-1", decision: "reject", revision: 1 });
  await t.send("activate", { version: 1 });
  const p = await ask("item", { item_id: 1 });
  assert.equal(p.markets.NL.listPrice, null);
  assert.equal(p.titles.nl.fallback, "sv");
  const back = await ask("review_save", { pid: "NN-1", decision: "reset", revision: 2 });
  assert.equal(back.row.link.status, "candidate");
  assert.deepEqual((await ask("review", { pid: "NN-1" })).events.map((e) => e.to_status), ["candidate", "rejected"]);
  assert.equal(env.CATALOG.sqlite.prepare("SELECT COUNT(*) AS n FROM item").get().n, 6);
});

test("Titlar: egen titel låses mot import och kan ångras", async () => {
  const { ask, t } = await setup();
  assert.equal((await ask("title", { item_id: 1, lang: "nl" })).title.status, "suggested");
  assert.deepEqual((({ fallback, wanted, text }) => ({ fallback, wanted, text }))((await ask("title", { item_id: 6, lang: "fi" })).title), { fallback: "sv", wanted: "fi", text: "Schleich Hästset 42001" });
  await ask("title_save", { item_id: 1, lang: "fi", text: "  Min  egen titel 13001 " });
  await t.send("activate", { version: 1 });
  assert.deepEqual((({ text, status }) => ({ text, status }))((await ask("title", { item_id: 1, lang: "fi" })).title), { text: "Min egen titel 13001", status: "approved" });
  await ask("title_save", { item_id: 1, lang: "fi", text: "" });
  assert.equal((await ask("title", { item_id: 1, lang: "fi" })).title.text, "Schleich Testihevonen Felix 13001");
  await assert.rejects(ask("title_save", { item_id: 1, lang: "xx", text: "a" }), /Okänt språk/);
});

test("Bilder: bara färdiga lämnas ut, spärrade används inte som referens", async () => {
  const { ask, env } = await setup({ images: true });
  assert.equal((await ask("item", { item_id: 1 })).images.length, 5);
  assert.equal((await ask("reference_images", { item_id: 1 })).images.length, 4); // inte bilden ur ett set
  assert.deepEqual((await ask("reference_images", { item_id: 4 })).images, []); // spärrad
  const r = (await ask("review", { pid: "AA-3" })).rows[0];
  assert.match(r.images[0].blocked, /13003, 13004/);
  const get = (path, token) => worker.fetch(new Request(`https://w${path}`, { headers: token ? { "x-app-token": token } : {} }), env);
  const sha = r.images[0].sha256;
  const ok = await get(`/data/catalog-image/${sha}`, "hemligt");
  assert.deepEqual([ok.status, ok.headers.get("content-type"), ok.headers.get("x-content-type-options")], [200, "image/png", "nosniff"]);
  assert.match(ok.headers.get("cache-control"), /private/);
  assert.notEqual((await get(`/data/catalog-image/${sha}`)).status, 200);
  assert.equal((await get("/data/catalog-image/..%2Fads%2F1.jpg", "hemligt")).status, 404);
  env.CATALOG.sqlite.exec("UPDATE reference_images SET status = 'fel'");
  assert.equal((await get(`/data/catalog-image/${sha}`, "hemligt")).status, 404);
});

test("Workern: importvägen och /data kräver var sin nyckel", async () => {
  const { env } = await setup();
  const post = (path, headers, body) => worker.fetch(new Request(`https://w${path}`, { method: "POST", headers, body: JSON.stringify(body) }), env);
  assert.equal((await post("/catalog-import", { "x-app-token": "hemligt" }, { op: "status" })).status, 401);
  assert.notEqual((await post("/data/catalog", {}, { op: "search", q: "13001" })).status, 200);
  const { key } = await createImportKey(env.CATALOG);
  assert.notEqual((await post("/data/catalog", { "x-import-key": key }, { op: "search", q: "13001" })).status, 200);
  assert.equal((await (await post("/data/catalog", { "x-app-token": "hemligt" }, { op: "search", q: "13001" })).json()).items[0].itemId, 1);
});

test("Avstängt register och tom databas ger tydliga svar", async () => {
  const { env } = await setup();
  assert.deepEqual(await market({ ...env, PRODUCT_REGISTER: "0" }, { op: "status" }), { enabled: false, active: null });
  await assert.rejects(market({ ...env, PRODUCT_REGISTER: "0" }, { op: "search", q: "13001" }), /avstängt/);
  assert.deepEqual(await market({ CATALOG: catalogD1() }, { op: "status" }), { enabled: true, active: null });
  await assert.rejects(market({ CATALOG: catalogD1() }, { op: "resolve", numbers: ["1"] }), /inte importerat/);
});
