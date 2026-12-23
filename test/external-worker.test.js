// Blocket och Vinted i workern (PR 2): leverans, lagring och den gemensamma listan.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { register } from "node:module";
import { fakeD1 } from "./helpers/fake-d1.js";
import { readPage } from "../collector/read.js";
import { MAX_BYTES, checkBatch, joinBatches, toBatches } from "../lib/external/batch.js";
import { EXTERNAL_DAILY_MAX, TITLE_DAYS, externalAdd, externalStatus, handleExternal, ingest } from "../worker/src/external.js";
import { recordPage, scout } from "../worker/src/scout.js";
import { BLOCKET_URL, VINTED_URL, blocketPage, vintedPage } from "./fixtures/external/build.js";

// worker/src/index.js kräver "cloudflare:workers", som bara finns hos Cloudflare.
const STUB = new URL("./helpers/cf-workers-stub.mjs", import.meta.url).href;
register(`data:text/javascript,${encodeURIComponent(`export async function resolve(s, c, next) { return s === "cloudflare:workers" ? { url: ${JSON.stringify(STUB)}, shortCircuit: true } : next(s, c); }`)}`);
const { default: worker } = await import("../worker/src/index.js");

const T0 = Date.parse("2026-12-22T18:00:00Z");
const MIN = 60_000;
const KEY = "syntetisk-nyckel-bara-for-test-blocket";
const setMode = (env, mode, source = null) => env.DB.sqlite.prepare("UPDATE scout_sources SET mode = ? WHERE ? IS NULL OR source = ?").run(mode, source, source);
const newEnv = ({ mode = "live", ...o } = {}) => {
  const env = { DB: fakeD1(), LOT_SCOUT: "1", APP_TOKEN: "apptoken", SCOUT_BLOCKET_KEY: KEY, SCOUT_VINTED_KEY: `${KEY}-vinted`, ...o };
  setMode(env, mode);
  return env;
};
let seq = 0;
const run = (source, cards, t, id) => readPage(source, source === "blocket" ? { url: BLOCKET_URL, html: blocketPage(cards) } : { url: VINTED_URL, html: vintedPage(cards) }, { run_id: id ?? `w${++seq}`, observed_at: new Date(t).toISOString() }, t);
const put = async (env, r, t) => {
  let out;
  for (const b of toBatches(r)) out = await ingest(env, JSON.parse(JSON.stringify(b)), t);
  return out;
};
const all = (env, sql, ...p) => env.DB.sqlite.prepare(sql).all(...p);
const n = (env, table) => all(env, `SELECT COUNT(*) AS n FROM ${table}`)[0].n;
const post = (env, source, body, { key = KEY, now = T0, ...o } = {}) => handleExternal(new Request(`https://w.test/external/${source}`, { method: "POST", headers: { "x-source-key": key }, body: typeof body === "string" ? body : JSON.stringify(body), ...o }), env, new URL(`https://w.test/external/${source}`), now);
const base = { id: "11", title: "Schleich häst 13773", price: "60 kr" };
const lot = { id: "12", title: "Schleich 6 hästar och 2 ryttare", price: "350 kr" };
const baseFor = (s) => (s === "blocket" ? base : { ...base, price: "60.00" });
const list = (env, o = {}) => scout(env, { op: "scout_list", v: 2, ...o }, T0);
const trad = (id, title = "Schleich 5 st hästar") => ({ id, shortDescription: title, itemType: "PureBuyItNow", buyItNowPrice: 200 });

test("Baslinje, ny träff, prissänkning och omkörning i databasen", async () => {
  const env = newEnv();
  const first = await put(env, run("blocket", [base], T0), T0);
  assert.deepEqual([first.baseline, first.new, n(env, "scout_events")], [true, 0, 0]);
  assert.equal((await list(env)).total, 0);
  assert.equal((await list(env, { filter: "older" })).total, 0); // enstaka häst = låg prioritet
  const second = await put(env, run("blocket", [lot, base], T0 + MIN), T0 + MIN);
  assert.deepEqual([second.new, second.changed], [1, 1]);
  await scout(env, { op: "scout_label", v: 2, key: "blocket:12", label: "rakna" }, T0 + MIN);
  const before = JSON.stringify([all(env, "SELECT * FROM scout_external"), all(env, "SELECT * FROM scout_events"), all(env, "SELECT * FROM usage"), all(env, "SELECT * FROM scout_search_state")]);
  const third = await put(env, run("blocket", [base, lot], T0 + 2 * MIN), T0 + 2 * MIN);
  assert.deepEqual([third.new, third.changed, third.written], [0, 0, 0]);
  assert.equal(JSON.stringify([all(env, "SELECT * FROM scout_external"), all(env, "SELECT * FROM scout_events"), all(env, "SELECT * FROM usage"), all(env, "SELECT * FROM scout_search_state")]), before);
  await put(env, run("blocket", [{ ...lot, price: "300 kr" }, base], T0 + 3 * MIN), T0 + 3 * MIN);
  assert.deepEqual(all(env, "SELECT type, previous_ore, price_ore FROM scout_events ORDER BY revision").map((e) => ({ ...e })), [{ type: "NEW_TO_US", previous_ore: null, price_ore: 35000 }, { type: "PRICE_DROP", previous_ore: 35000, price_ore: 30000 }]);
  const [row] = all(env, "SELECT label, first_seen, origin FROM scout_external WHERE external_id = '12'");
  assert.deepEqual({ ...row }, { label: "rakna", first_seen: new Date(T0 + MIN).toISOString(), origin: "live" });
});

test("Ingången: fel nyckel, källa, metod, storlek och innehåll avvisas utan skrivningar", async () => {
  const env = newEnv();
  const [b] = toBatches(run("blocket", [lot], T0));
  const status = async (...a) => (await post(...a)).status;
  assert.equal(await status(env, "blocket", b, { key: "fel" }), 401);
  assert.equal(await status(env, "blocket", b, { key: "apptoken" }), 401);
  assert.equal(await status(env, "vinted", b, { key: KEY }), 401); // Blockets nyckel gäller inte Vinted
  assert.equal(await status(env, "vinted", b, { key: `${KEY}-vinted` }), 400);
  assert.equal(await status(env, "constructor", b), 404);
  assert.equal(await status(env, "tradera", b), 404);
  assert.equal(await status(newEnv({ SCOUT_BLOCKET_KEY: "" }), "blocket", b, { key: "" }), 401);
  assert.equal(await status(newEnv({ SCOUT_BLOCKET_KEY: "kort" }), "blocket", b, { key: "kort" }), 401);
  assert.equal(await status(env, "blocket", undefined, { method: "GET", body: undefined }), 405);
  assert.equal(await status(env, "blocket", "x".repeat(MAX_BYTES + 1)), 413);
  assert.equal(await status(env, "blocket", "{"), 400);
  const bad = [{ schema_version: 2 }, { extra: 1 }, { run_id: "../x" }, { parts: 9 }, { part: 2 }, { complete: "ja" }, { error: "<b>" }, { interval_s: 1 }, { observed_at: "2030-01-01T00:00:00Z" }, { cards: Array(151).fill(b.cards[0]) }, { cards: [{ ...b.cards[0], seller: "namn" }] }, { cards: [{ ...b.cards[0], url: "https://ond.example/1" }] }];
  for (const o of bad) assert.equal(await status(env, "blocket", { ...b, ...o }), 400, JSON.stringify(o).slice(0, 80));
  assert.equal(await status(env, "blocket", b, { now: T0 + 2 * 3600_000 }), 409);
  assert.deepEqual([n(env, "scout_external"), n(env, "scout_search_state"), n(env, "usage")], [0, 0, 0]);
  const ok = await post(env, "blocket", b);
  assert.deepEqual([ok.status, (await ok.json()).baseline], [200, true]);
  // Insamlarens nyckel öppnar inget annat i workern, och ingången kräver sin egen nyckel.
  const viaWorker = (path, headers) => worker.fetch(new Request(`https://w.test${path}`, { method: "POST", headers, body: JSON.stringify(b) }), env);
  assert.equal((await viaWorker("/data/scout", { "x-app-token": KEY })).status, 401);
  assert.equal((await viaWorker("/external/blocket", { "x-app-token": "apptoken" })).status, 401);
});

test("Avstängd källa: inget sparas, och Tradera och gammal klient är oförändrade", async () => {
  const env = newEnv({ mode: "off" });
  const [b] = toBatches(run("blocket", [lot], T0));
  const { DB } = env;
  assert.equal((await post(env, "blocket", b)).status, 409);
  await assert.rejects(ingest(env, b, T0), /avstängd/);
  assert.deepEqual([n(env, "scout_external"), n(env, "scout_search_state"), n(env, "usage")], [0, 0, 0]);
  await recordPage(DB, [trad(1), trad(2)], { now: T0 });
  await externalAdd(env, { url: "https://www.vinted.se/items/5", title: "Schleich hästar", price: "90" }, T0);
  const old = await scout(env, { op: "scout_list" }, T0);
  assert.deepEqual([old.total, old.rows.map((r) => r.id), Object.keys(old).sort()], [2, [2, 1], ["enabled", "next", "order", "rows", "total"]]);
  assert.ok(old.rows.every((r) => !("source" in r) && !("key" in r)));
  const st = await scout(env, { op: "scout_status" }, T0);
  assert.deepEqual([st.to_review, "external" in st], [2, false]);
  assert.deepEqual((await scout(env, { op: "scout_label", id: 1, label: "relevant" }, T0)).row.label, "rakna");
  await assert.rejects(scout(env, { op: "scout_add", url: "x" }, T0), /Uppdatera/);
  assert.equal((await scout(env, { op: "scout_status", v: 2 }, T0)).to_review, 2);
});

test("Samma id i tre källor: skilda kort, länkar och märkningar", async () => {
  const env = newEnv();
  await recordPage(env.DB, [trad(555)], { now: T0 });
  for (const s of ["blocket", "vinted"]) {
    await put(env, run(s, [baseFor(s)], T0), T0);
    await put(env, run(s, [{ ...lot, id: "555", price: s === "blocket" ? "350 kr" : "100.00" }, baseFor(s)], T0 + MIN), T0 + MIN);
  }
  const { rows } = await list(env);
  assert.deepEqual(rows.map((r) => r.key).sort(), ["blocket:555", "tradera:555", "vinted:555"]);
  assert.deepEqual(new Set(rows.map((r) => new URL(r.url).host)).size, 3);
  await scout(env, { op: "scout_label", v: 2, key: "vinted:555", label: "redan_sald" }, T0);
  assert.deepEqual((await list(env)).rows.map((r) => r.key).sort(), ["blocket:555", "tradera:555"]);
  assert.deepEqual((await list(env, { filter: "labeled" })).rows.map((r) => [r.key, r.system.tier]), [["vinted:555", "granska_forst"]]);
  assert.equal((await list(env, { source: "tradera" })).total, 1);
  assert.equal((await list(env, { source: "vinted" })).total, 0);
  await assert.rejects(scout(env, { op: "scout_label", v: 2, key: "vinted:999", label: "rakna" }, T0), /finns inte/);
  await assert.rejects(scout(env, { op: "scout_label", v: 2, key: "blocket:555", label: "köp" }, T0), /märkning/);
  await assert.rejects(scout(env, { op: "scout_label", v: 2, key: "annan:1", label: "rakna" }, T0), /Okänd källa/);
});

test("Blind granskning: bedömningen följer inte med omärkta kort", async () => {
  const env = newEnv();
  await externalAdd(env, { url: "https://www.vinted.se/items/5", title: "Schleich 3 ryttare", price: "90" }, T0);
  const [r] = (await list(env)).rows;
  assert.doesNotMatch(JSON.stringify(r), /tier|granska_forst|counts|reasons|quick_gross|"system"/);
});

test("Sidbyte över källor med samma tid: varje kort exakt en gång, åt båda håll", async () => {
  const env = newEnv();
  await recordPage(env.DB, Array.from({ length: 7 }, (_, i) => trad(95 + i)), { now: T0 + MIN });
  const ids = ["9", "10", "99", "100", "12345678901234567890"];
  for (const s of ["blocket", "vinted"]) {
    await put(env, run(s, [baseFor(s)], T0), T0);
    await put(env, run(s, [...ids.map((id) => ({ ...lot, id, price: s === "blocket" ? "350 kr" : "100.00" })), baseFor(s)], T0 + MIN), T0 + MIN);
  }
  const seen = {};
  for (const order of ["newest", "oldest"]) {
    const keys = [];
    let after = null;
    do {
      const p = await list(env, { order, limit: 3, after });
      assert.equal(p.total, 17);
      keys.push(...p.rows.map((r) => r.key));
      after = p.next;
    } while (after);
    assert.deepEqual([keys.length, new Set(keys).size], [17, 17], order);
    seen[order] = keys;
  }
  assert.deepEqual(seen.oldest, [...seen.newest].reverse());
  // Räknaren på Hem är exakt samma urval som kön.
  assert.equal((await scout(env, { op: "scout_status", v: 2 }, T0)).to_review, 17);
});

test("Körning i flera delar: räknas först när alla delar kommit, och delarna städas bort", async () => {
  const env = newEnv();
  await put(env, run("blocket", [base], T0), T0);
  const big = run("blocket", [base, ...Array.from({ length: 199 }, (_, i) => ({ ...lot, id: String(1000 + i) }))], T0 + MIN);
  const [a, b] = toBatches(big);
  assert.deepEqual([a.cards.length, b.cards.length], [150, 50]);
  assert.deepEqual(await ingest(env, b, T0 + MIN), { waiting: true, received: 1, parts: 2 });
  assert.deepEqual(await ingest(env, b, T0 + MIN), { waiting: true, received: 1, parts: 2 });
  assert.equal(n(env, "scout_external"), 1);
  assert.equal((await ingest(env, a, T0 + MIN)).new, 199);
  assert.equal(n(env, "scout_parts"), 0);
  // En del som skickas om efteråt ändrar ingenting.
  await ingest(env, a, T0 + 2 * MIN);
  assert.deepEqual([n(env, "scout_external"), n(env, "scout_events")], [200, 199]);
  assert.throws(() => joinBatches([a, { ...b, search_id: "annan" }]), /hör inte ihop/);
  assert.throws(() => toBatches({ ...big, cards: Array(601).fill(big.cards[0]) }), /Högst/);
  assert.equal(checkBatch(a, T0 + MIN).cards.length, 150);
});

test("Samtidiga körningar och repris: inga dubbletter och ingen förlorad körning", async () => {
  const env = newEnv();
  await put(env, run("blocket", [base], T0), T0);
  const x = run("blocket", [lot, base], T0 + MIN, "samma");
  const out = await Promise.all([put(env, x, T0 + MIN), put(env, x, T0 + MIN), put(env, run("blocket", [{ ...lot, id: "13" }, base], T0 + MIN), T0 + MIN)]);
  assert.deepEqual([out.filter((o) => o.skipped === "repris").length, n(env, "scout_external"), n(env, "scout_events")], [1, 3, 2]);
  const old = await put(env, run("blocket", [{ ...lot, id: "14" }], T0 + 30_000), T0 + 2 * MIN);
  assert.deepEqual([old.skipped, n(env, "scout_external")], ["aldre", 3]);
});

test("Trasigt svar och trasig databas flyttar aldrig baslinjen", async () => {
  const env = newEnv();
  await put(env, run("blocket", [base], T0), T0);
  const searches = () => JSON.parse(all(env, "SELECT state FROM scout_search_state")[0].state).searches;
  const s0 = searches();
  const bad = readPage("blocket", { status: 429 }, { run_id: "bad", observed_at: new Date(T0 + MIN).toISOString() }, T0 + MIN);
  assert.equal((await put(env, bad, T0 + MIN)).reason, "for_manga_anrop");
  assert.deepEqual(searches(), s0);
  const st = await externalStatus(env, T0 + MIN);
  assert.deepEqual([st.sources[0].last_error.reason, st.sources[1].last_error], ["for_manga_anrop", null]);
  // Databasen faller i själva skrivningen: allt backas, och nästa försök med samma körning lyckas.
  const r = run("blocket", [lot, base], T0 + 2 * MIN);
  env.DB.sqlite.exec("CREATE TRIGGER stopp BEFORE INSERT ON scout_events BEGIN SELECT RAISE(ABORT, 'nere'); END");
  const res = await post(env, "blocket", toBatches(r)[0], { now: T0 + 2 * MIN });
  assert.deepEqual([res.status, (await res.json()).error], [500, "Leveransen sparades inte"]);
  assert.deepEqual([n(env, "scout_external"), searches()], [1, s0]);
  env.DB.sqlite.exec("DROP TRIGGER stopp");
  assert.equal((await put(env, r, T0 + 2 * MIN)).new, 1);
  assert.equal((await externalStatus(env, T0 + 2 * MIN)).sources[0].error_since, null);
});

test("Skrivtaket stoppar externa källor men aldrig Tradera", async () => {
  const env = newEnv();
  env.DB.sqlite.prepare("INSERT INTO usage (day, api, count) VALUES ('2026-12-22', 'd1_rows_external', ?)").run(EXTERNAL_DAILY_MAX);
  assert.equal((await post(env, "blocket", toBatches(run("blocket", [lot], T0))[0])).status, 429);
  await assert.rejects(externalAdd(env, { url: "https://www.vinted.se/items/5", title: "x" }, T0), /skrivbudget/);
  assert.equal(n(env, "scout_external"), 0);
  assert.equal((await recordPage(env.DB, [trad(1)], { now: T0 })).sent, 1);
});

test("Skugga syns under Äldre men inte i kön, och byte till live fyller inte kön", async () => {
  const env = newEnv({ mode: "shadow" });
  await put(env, run("blocket", [base], T0), T0);
  await put(env, run("blocket", [lot, base], T0 + MIN), T0 + MIN);
  setMode(env, "live", "blocket");
  await put(env, run("blocket", [lot, base], T0 + 2 * MIN), T0 + 2 * MIN);
  const st = await scout(env, { op: "scout_status", v: 2 }, T0 + 2 * MIN);
  assert.deepEqual([st.to_review, st.external.sources[0].older, (await list(env)).total, (await list(env, { filter: "older" })).total], [0, 1, 0, 1]);
});

test("Manuellt kort: fungerar med avstängda källor, även när annonsen redan setts", async () => {
  const env = newEnv({ mode: "off" });
  const add = (o) => scout(env, { op: "scout_add", v: 2, ...o }, T0);
  const { row, existed } = await add({ url: "https://www.vinted.se/items/5-min-hast?ref=1", title: "Tips <b>", price: "1 250,50" });
  assert.deepEqual([existed, row.key, row.manual, row.title, row.url], [false, "vinted:5", true, "Tips <b>", "https://www.vinted.se/items/5"]);
  assert.match(row.price_text, /^1\s250,50 kr$/);
  assert.equal((await add({ url: "https://www.vinted.se/items/5", title: "Annat" })).existed, true);
  assert.deepEqual([n(env, "scout_external"), n(env, "scout_events"), (await list(env)).total], [1, 0, 1]);
  for (const o of [{ url: "https://www.tradera.com/item/1", title: "x" }, { url: "https://www.vinted.se/items/6", title: "" }, { url: "https://www.vinted.se/items/6", title: "x", price: "abc" }, { url: "https://www.vinted.se/items/6", title: "x", price: "-5" }]) await assert.rejects(add(o));
  // En annons ur baslinjen flyttas till kön när du själv lägger till den.
  setMode(env, "live", "blocket");
  await put(env, run("blocket", [base], T0), T0);
  await add({ url: "https://www.blocket.se/recommerce/forsale/item/11", title: "Vill se" });
  assert.deepEqual((await list(env, { source: "blocket" })).rows.map((r) => [r.key, r.title, r.manual]), [["blocket:11", base.title, true]]);
});

test("Gamla rubriker gallras utan att bli en händelse, och Tradera visas när externa tabeller saknas", async () => {
  const env = newEnv();
  await put(env, run("blocket", [lot], T0), T0);
  const later = T0 + (TITLE_DAYS + 1) * 86400_000;
  await put(env, run("blocket", [base], later), later);
  assert.equal(all(env, "SELECT title FROM scout_external WHERE external_id = '12'")[0].title, null);
  assert.equal((await list(env, { filter: "older" })).rows[0].title, null);
  await put(env, run("blocket", [lot, base], later + MIN), later + MIN);
  assert.deepEqual([all(env, "SELECT title FROM scout_external WHERE external_id = '12'")[0].title, all(env, "SELECT * FROM scout_events WHERE type = 'TITLE_CHANGED'").length], [lot.title, 0]);

  // Vinted: bildadressen gallras tillsammans med rubriken.
  const v = (id, t) => run("vinted", [{ id, title: "Schleich hevoset", price: "90.00", fee: "100.00", img: "https://images1.vinted.net/t/a/310x430/b.webp?s=ab" }], t);
  await put(env, v("51", T0), T0);
  const image = () => JSON.parse(all(env, "SELECT data FROM scout_external WHERE external_id = '51'")[0].data).image_url;
  assert.match(image(), /^https:\/\/images1/);
  await put(env, v("52", later), later);
  assert.equal(image(), undefined);

  await recordPage(env.DB, [trad(1)], { now: T0 });
  await scout(env, { op: "scout_label", id: 1, label: "oklar" }, T0);
  const before = JSON.stringify(all(env, "SELECT * FROM scout_hits"));
  env.DB.sqlite.exec(readFileSync(new URL("../worker/rollback/0030_scout_external.down.sql", import.meta.url), "utf8"));
  assert.equal(JSON.stringify(all(env, "SELECT * FROM scout_hits")), before);
  const r = await list(env, { filter: "all" });
  assert.deepEqual([r.rows.map((x) => x.key), Boolean(r.external_error)], [["tradera:1"], true]);
  const s = await scout(env, { op: "scout_status", v: 2 }, T0);
  assert.deepEqual([s.hits, Boolean(s.external.external_error)], [1, true]);
});

test("Drift: läge, fel, spärrade notiser och föråldrad källa", async () => {
  const env = newEnv();
  await put(env, { ...run("blocket", [base], T0), interval_s: 300 }, T0);
  await put(env, { ...run("blocket", [lot, base], T0 + MIN), interval_s: 300 }, T0 + MIN);
  let [b, v] = (await externalStatus(env, T0 + 10 * MIN)).sources;
  assert.deepEqual([b.mode, b.open, b.stale, b.today.new, b.today.blocked, b.last_run.unique], ["live", 1, false, 1, { notiser_av: 1 }, 2]);
  assert.deepEqual([v.last_complete, v.stale], [null, false]);
  [b] = (await externalStatus(env, T0 + 25 * MIN)).sources;
  assert.equal(b.stale, true);
});
