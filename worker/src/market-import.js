// Import till produktregistret (docs/PRODUKTREGISTER.md). Tar emot rader och bilder från
// scripts/catalog-import.mjs med en egen tidsbegränsad nyckel. Allt laddas i en ny version som
// börjar gälla först när antalen stämmer. En påbörjad import kan alltid fortsätta.
import { autoLink, byNumber, matchNumber } from "../../lib/catalog/match.js";
import { LANG_OF, makeTitle, suggestName } from "../../lib/catalog/text.js";
import { MATCH_OPS } from "./image-match.js";

export const TABLES = {
  sources: ["market_sources", ["store", "name", "country", "origin"]],
  listings: ["market_listings", ["pid", "store", "source_id", "title", "description", "category", "url", "sku", "model_candidate", "match_status", "number_hints", "tagged_new", "kind", "norm"]],
  raw: ["market_raw", ["kind", "ref", "json"]],
  prices: ["market_prices", ["pid", "price_type", "observed_on", "currency", "low_minor", "high_minor", "available"]],
  images: ["reference_images", ["sha256", "width", "height", "bytes", "archive", "path", "r2_key"]],
  listing_images: ["market_listing_images", ["pid", "position", "sha256", "source_url", "role", "alt"]],
  options: ["market_options", ["oid", "pid", "label", "price_minor", "available", "confirmed"]],
  option_images: ["market_option_images", ["oid", "sha256"]],
  unavailable_urls: ["market_unavailable_urls", ["url", "store", "http_status"]],
};
export const MAX_ROWS_BYTES = 1_000_000; // D1 tar högst 2 MB per parameter
export const MAX_IMAGE_BYTES = 25_000_000;
export const MAX_TOTAL_BYTES = 2.6e9; // R2: 10 GB ingår för alla ytor; annonsbilderna får ta 7 GB (ads.js)
const KEY_DAYS = 7;
const SHA = /^[0-9a-f]{64}$/;
const CHUNK = 1500; // rader per sats

const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
const sha256 = async (data) => hex(await crypto.subtle.digest("SHA-256", typeof data === "string" ? new TextEncoder().encode(data) : data));
const all = async (db, sql, ...p) => (await db.prepare(sql).bind(...p).all()).results;
const one = async (db, sql, ...p) => (await all(db, sql, ...p))[0] ?? null;
const chunks = (rows) => Array.from({ length: Math.ceil(rows.length / CHUNK) }, (_, i) => rows.slice(i * CHUNK, (i + 1) * CHUNK));
const STATE = "INSERT INTO market_state (key, value, updated_at) VALUES (?1, ?2, ?3) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at";
const LOG = "INSERT INTO market_import_log (version, at, part, ref, message) VALUES (?1, ?2, ?3, ?4, ?5)";

export const activeVersion = async (db) => Number((await one(db, "SELECT value FROM market_state WHERE key = 'active'"))?.value) || null;

// Appen skapar nyckeln och visar den en gång. Bara kontrollsumman sparas.
export async function createImportKey(db, now = Date.now()) {
  const key = hex(crypto.getRandomValues(new Uint8Array(24)));
  const expires = new Date(now + KEY_DAYS * 86400000).toISOString();
  await db.prepare(STATE).bind("import_key", JSON.stringify({ hash: await sha256(key), expires }), new Date(now).toISOString()).run();
  return { key, expires };
}
async function validKey(db, key, now) {
  const saved = JSON.parse((await one(db, "SELECT value FROM market_state WHERE key = 'import_key'"))?.value ?? "null");
  return Boolean(key && saved && saved.expires > new Date(now).toISOString() && (await sha256(key)) === saved.hash);
}

// ---------- Rader ----------
const countSql = (name) => (name === "images" ? "SELECT COUNT(*) AS n FROM reference_images" : `SELECT COUNT(*) AS n FROM ${TABLES[name][0]} WHERE version = ?1`);
async function counts(db, version) {
  const out = {};
  for (const name of Object.keys(TABLES)) out[name] = (name === "images" ? await one(db, countSql(name)) : await one(db, countSql(name), version)).n;
  return out;
}
const run = (db, version) => one(db, "SELECT * FROM market_import_runs WHERE version = ?1", Number(version) || 0);

async function begin(db, { dataset_hash, snapshot, expected }, now) {
  if (!SHA.test(dataset_hash ?? "") || !/^\d{4}-\d{2}-\d{2}/.test(snapshot ?? "")) throw new Error("dataset_hash eller snapshot saknas");
  if (Object.keys(TABLES).some((t) => !Number.isInteger(expected?.[t]))) throw new Error("expected ska ha ett antal per tabell");
  await db.prepare("INSERT OR IGNORE INTO market_import_runs (dataset_hash, snapshot, status, expected, started_at) VALUES (?1, ?2, 'laddar', ?3, ?4)").bind(dataset_hash, snapshot, JSON.stringify(expected), now).run();
  const r = await one(db, "SELECT version, status FROM market_import_runs WHERE dataset_hash = ?1", dataset_hash);
  return { ...r, have: await counts(db, r.version) };
}

async function putRows(db, { version, table, rows }) {
  if (!Object.hasOwn(TABLES, String(table)) || !Array.isArray(rows)) throw new Error("Okänd tabell eller rows saknas");
  if ((await run(db, version))?.status !== "laddar") throw new Error("Versionen tar inte emot rader");
  const [name, cols] = TABLES[table];
  const own = table !== "images";
  const sql = `INSERT INTO ${name} (${own ? "version, " : ""}${cols.join(", ")}) SELECT ${own ? "?2, " : ""}${cols.map((c) => `json_extract(value, '$.${c}')`).join(", ")} FROM json_each(?1) WHERE true ON CONFLICT DO NOTHING`;
  await db.prepare(sql).bind(JSON.stringify(rows), ...(own ? [version] : [])).run();
  return { received: rows.length };
}

// ---------- Aktivering ----------
const LINK_COLS = ["pid", "status", "item_id", "item_number", "candidates", "set_number", "method", "reason", "updated_at"];
const LINK_UPSERT = `INSERT INTO market_item_links (${LINK_COLS.join(", ")}) SELECT ${LINK_COLS.map((c) => `json_extract(value, '$.${c}')`).join(", ")} FROM json_each(?1) WHERE true
  ON CONFLICT(pid) DO UPDATE SET ${LINK_COLS.slice(1).map((c) => `${c} = excluded.${c}`).join(", ")}, revision = market_item_links.revision + 1
  WHERE market_item_links.status NOT IN ('verified', 'rejected')`;
const LINK_EVENT = `INSERT INTO market_link_events (pid, at, actor, from_status, to_status, from_item, to_item, note)
  SELECT json_extract(value, '$.pid'), ?2, ?3, json_extract(value, '$.from_status'), json_extract(value, '$.to_status'), json_extract(value, '$.from_item'), json_extract(value, '$.to_item'), json_extract(value, '$.note') FROM json_each(?1)`;
export const linkEvents = (db, events, actor, now) => db.prepare(LINK_EVENT).bind(JSON.stringify(events), now, actor);

async function planLinks(db, version, now) {
  const [listings, items, sets, old] = await Promise.all([
    all(db, "SELECT pid, model_candidate, number_hints FROM market_listings WHERE version = ?1", version),
    all(db, "SELECT item_id, item_number FROM item"),
    all(db, 'SELECT set_number FROM "set"'),
    all(db, "SELECT pid, status, item_id, item_number, candidates, set_number FROM market_item_links"),
  ]);
  const index = byNumber(items);
  const setNumbers = new Set(sets.map((s) => String(s.set_number)));
  const before = new Map(old.map((l) => [l.pid, l]));
  const changed = [];
  const events = [];
  const after = new Map(before);
  for (const l of listings) {
    const prev = before.get(l.pid);
    if (["verified", "rejected"].includes(prev?.status)) continue; // din granskning gäller
    const link = { pid: l.pid, ...autoLink(l, index, setNumbers), method: "nummer", updated_at: now };
    after.set(l.pid, link);
    if (prev && ["status", "item_id", "item_number", "candidates", "set_number"].every((k) => (prev[k] ?? null) === (link[k] ?? null))) continue;
    changed.push(link);
    if (prev) events.push({ pid: l.pid, from_status: prev.status, to_status: link.status, from_item: prev.item_id, to_item: link.item_id, note: link.reason });
  }
  const tally = {};
  for (const l of listings) tally[after.get(l.pid).status] = (tally[after.get(l.pid).status] ?? 0) + 1;
  return { changed, events, tally, links: after };
}

// Finska och nederländska namnförslag ur entydigt kopplade poster. Låsta titlar rörs aldrig.
const LOC_UPSERT = `INSERT INTO item_localizations (item_id, lang, item_number, name, title, aliases, source, status, updated_at)
  SELECT ${["item_id", "lang", "item_number", "name", "title", "aliases", "source"].map((c) => `json_extract(value, '$.${c}')`).join(", ")}, 'suggested', ?2 FROM json_each(?1) WHERE true
  ON CONFLICT(item_id, lang) DO UPDATE SET aliases = excluded.aliases, updated_at = excluded.updated_at,
    item_number = CASE WHEN item_localizations.locked THEN item_localizations.item_number ELSE excluded.item_number END,
    name = CASE WHEN item_localizations.locked THEN item_localizations.name ELSE excluded.name END,
    title = CASE WHEN item_localizations.locked THEN item_localizations.title ELSE excluded.title END,
    source = CASE WHEN item_localizations.locked THEN item_localizations.source ELSE excluded.source END`;
export async function planNames(db, version, links, now, only = null) {
  const rows = await all(db, "SELECT l.pid, l.title, l.kind, s.country FROM market_listings l JOIN market_sources s ON s.version = l.version AND s.store = l.store WHERE l.version = ?1", version);
  const by = new Map();
  for (const r of rows) {
    const link = links.get(r.pid);
    if (!link || !["candidate", "verified"].includes(link.status) || !link.item_id || (only && !only.has(link.item_id))) continue;
    if (["presentkort", "merch", "extern", "del_av_set"].includes(r.kind)) continue;
    const key = `${link.item_id}:${LANG_OF[r.country]}`;
    if (!by.has(key)) by.set(key, { item_id: link.item_id, item_number: link.item_number, lang: LANG_OF[r.country], rows: [] });
    by.get(key).rows.push(r);
  }
  const names = [];
  for (const g of by.values()) {
    const best = suggestName(g.rows, g.item_number);
    if (best) names.push({ item_id: g.item_id, lang: g.lang, item_number: g.item_number, name: best.name, title: makeTitle(best.name, g.item_number), aliases: JSON.stringify([...new Set(g.rows.map((r) => r.title))].sort()), source: best.pid });
  }
  // Förslag utan underlag tas bort (t.ex. när posten avvisats), men aldrig en låst titel.
  const keep = JSON.stringify(names.map((x) => `${x.item_id}:${x.lang}`));
  const scope = only ? " AND item_id IN (SELECT value FROM json_each(?2))" : "";
  const drop = db.prepare(`DELETE FROM item_localizations WHERE locked = 0 AND item_id || ':' || lang NOT IN (SELECT value FROM json_each(?1))${scope}`).bind(keep, ...(only ? [JSON.stringify([...only])] : []));
  return { stmts: [drop, ...chunks(names).map((c) => db.prepare(LOC_UPSERT).bind(JSON.stringify(c), now))], n: names.length };
}

// Bilder som butikerna använt för olika modeller duger inte som referens.
const BLOCK = `UPDATE reference_images SET blocked = (
    SELECT 'Används för olika modeller: ' || GROUP_CONCAT(m, ', ') FROM (SELECT DISTINCT l.model_candidate AS m FROM market_listing_images x JOIN market_listings l ON l.version = x.version AND l.pid = x.pid WHERE x.sha256 = reference_images.sha256 AND l.model_candidate IS NOT NULL ORDER BY 1))
  WHERE blocked IS NULL AND sha256 IN (
    SELECT x.sha256 FROM market_listing_images x JOIN market_listings l ON l.version = x.version AND l.pid = x.pid WHERE x.version = ?1 AND l.model_candidate IS NOT NULL GROUP BY x.sha256 HAVING COUNT(DISTINCT l.model_candidate) > 1)`;

async function activate(db, { version }, now) {
  const r = await run(db, version);
  if (!r) throw new Error("Okänd version");
  const have = await counts(db, r.version);
  const expected = JSON.parse(r.expected);
  const wrong = Object.keys(TABLES).filter((t) => (t === "images" ? have[t] < expected[t] : have[t] !== expected[t]));
  const orphans = (await one(db, "SELECT COUNT(*) AS n FROM market_listing_images x LEFT JOIN reference_images i ON i.sha256 = x.sha256 WHERE x.version = ?1 AND i.sha256 IS NULL", r.version)).n;
  const size = (await one(db, "SELECT COALESCE(SUM(bytes), 0) AS n FROM reference_images")).n;
  const problems = [...wrong.map((t) => `${t}: ${have[t]} av ${expected[t]}`), ...(orphans ? [`${orphans} bildkopplingar utan bild`] : []), ...(size > MAX_TOTAL_BYTES ? ["Bilderna är större än taket"] : [])];
  if (problems.length) {
    await db.prepare(LOG).bind(r.version, now, "avstamning", null, problems.join("; ")).run();
    return { activated: false, version: r.version, problems };
  }
  const previous = await activeVersion(db);
  const links = await planLinks(db, r.version, now);
  const names = await planNames(db, r.version, links.links, now);
  const result = { counts: have, links: links.tally, names: names.n };
  // Allt i en transaktion: antingen gäller hela den nya versionen eller hela den gamla.
  await db.batch([
    ...chunks(links.changed).map((c) => db.prepare(LINK_UPSERT).bind(JSON.stringify(c))),
    ...(links.events.length ? [linkEvents(db, links.events, `import ${r.version}`, now)] : []),
    ...names.stmts,
    db.prepare(BLOCK).bind(r.version),
    db.prepare("UPDATE market_import_runs SET status = 'ersatt' WHERE status = 'aktiv' AND version <> ?1").bind(r.version),
    db.prepare("UPDATE market_import_runs SET status = 'aktiv', activated_at = ?2, result = ?3 WHERE version = ?1").bind(r.version, now, JSON.stringify(result)),
    ...(previous && previous !== r.version ? [db.prepare(STATE).bind("previous", String(previous), now)] : []),
    db.prepare(STATE).bind("active", String(r.version), now),
  ]);
  return { activated: true, version: r.version, previous, ...result, links_changed: links.changed.length };
}

// Tillbaka till förra versionen, eller helt av om det inte finns någon. Inget raderas.
async function rollback(db, now) {
  const active = await activeVersion(db);
  const previous = Number((await one(db, "SELECT value FROM market_state WHERE key = 'previous'"))?.value) || null;
  if (previous && previous !== active) return { ...(await activate(db, { version: previous }, now)), rolled_back_from: active };
  await db.batch([
    db.prepare("UPDATE market_import_runs SET status = 'ersatt' WHERE status = 'aktiv'"),
    db.prepare(STATE).bind("active", null, now),
  ]);
  return { activated: false, version: null, rolled_back_from: active };
}

export async function importStatus(db) {
  const [active, runs, images, log] = await Promise.all([
    activeVersion(db),
    all(db, "SELECT version, dataset_hash, snapshot, status, started_at, activated_at, expected, result FROM market_import_runs ORDER BY version"),
    all(db, "SELECT archive, status, COUNT(*) AS n, SUM(bytes) AS bytes, SUM(blocked IS NOT NULL) AS blocked FROM reference_images GROUP BY archive, status ORDER BY archive, status"),
    all(db, "SELECT at, version, part, ref, message FROM market_import_log ORDER BY id DESC LIMIT 50"),
  ]);
  return { active, runs: runs.map((r) => ({ ...r, expected: JSON.parse(r.expected), result: JSON.parse(r.result ?? "null") })), images, log };
}

// Jämför nummer mot dagens katalog utan att skriva något (torrkörningen).
async function preview(db, { numbers }) {
  const index = byNumber(await all(db, "SELECT item_id, item_number FROM item"));
  return { matches: (Array.isArray(numbers) ? numbers : []).slice(0, 5000).map((n) => ({ number: n, ...matchNumber(n, index) })) };
}

// ---------- Bilder ----------
export function sniffMime(b) {
  const s = (from, to) => String.fromCharCode(...b.subarray(from, to));
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "image/jpeg";
  if (b[0] === 0x89 && s(1, 4) === "PNG") return "image/png";
  if (s(0, 4) === "RIFF" && s(8, 12) === "WEBP") return "image/webp";
  if (s(4, 8) === "ftyp" && /avif|avis/.test(s(8, 32))) return "image/avif";
  if (/^GIF8[79]a/.test(s(0, 6))) return "image/gif";
  return null;
}

async function putImage(env, sha, request, now) {
  const db = env.CATALOG;
  const row = await one(db, "SELECT * FROM reference_images WHERE sha256 = ?1", sha);
  if (!row) return { status: 404, body: { ok: false, error: "Bilden finns inte i importen" } };
  if (row.status === "redo") return { status: 200, body: { ok: true, skipped: true } };
  const fail = async (message) => {
    await db.batch([
      db.prepare("UPDATE reference_images SET status = 'fel', error = ?2 WHERE sha256 = ?1 AND status <> 'redo'").bind(sha, message),
      db.prepare(LOG).bind(null, now, "bild", `${row.archive}/${row.path}`, message),
    ]);
    return { status: 422, body: { ok: false, error: `${row.archive}/${row.path}: ${message}` } };
  };
  if (row.bytes > MAX_IMAGE_BYTES || Number(request.headers.get("content-length") ?? 0) > MAX_IMAGE_BYTES) return fail("Filen är för stor");
  const data = new Uint8Array(await request.arrayBuffer());
  if (data.length !== row.bytes) return fail(`Fel storlek (${data.length} av ${row.bytes} byte)`);
  if ((await sha256(data)) !== sha) return fail("Fel kontrollsumma");
  const mime = sniffMime(data);
  if (!mime) return fail("Okänd filtyp");
  // R2 räknar själv om summan och avvisar filen om den inte stämmer.
  await env.REFS.put(row.r2_key, data, { sha256: sha, httpMetadata: { contentType: mime }, customMetadata: { sha256: sha, source: "schleich-import" } });
  const saved = await env.REFS.head(row.r2_key);
  if (saved?.size !== row.bytes) return fail("Filen gick inte att läsa tillbaka");
  await db.prepare("UPDATE reference_images SET status = 'redo', mime = ?2, error = NULL, ready_at = ?3 WHERE sha256 = ?1").bind(sha, mime, now).run();
  return { status: 200, body: { ok: true, mime } };
}

const OPS = {
  status: (db) => importStatus(db),
  preview: (db, b) => preview(db, b),
  begin: (db, b, now) => begin(db, b, now),
  rows: (db, b) => putRows(db, b),
  activate: (db, b, now) => activate(db, b, now),
  rollback: (db, b, now) => rollback(db, now),
  missing: async (db) => ({ images: await all(db, "SELECT sha256, archive, path, bytes, status FROM reference_images WHERE status <> 'redo' ORDER BY archive, path") }),
  log: async (db, b, now) => (await db.prepare(LOG).bind(Number(b.version) || null, now, String(b.part ?? "").slice(0, 20), String(b.ref ?? "").slice(0, 200), String(b.message ?? "").slice(0, 500)).run(), {}),
};

// POST /catalog-import { op } och PUT /catalog-import/image/<sha256>, båda med x-import-key.
export async function handleCatalogImport(request, env, url, now = Date.now()) {
  try {
    if (!env.CATALOG) return Response.json({ ok: false, error: "Katalogen är inte kopplad" }, { status: 500 });
    if (!(await validKey(env.CATALOG, request.headers.get("x-import-key"), now))) return Response.json({ ok: false, error: "Fel eller utgången importnyckel" }, { status: 401 });
    const iso = new Date(now).toISOString();
    const sha = url.pathname.match(/^\/catalog-import\/image\/([0-9a-f]{64})$/)?.[1];
    if (sha && request.method === "PUT") {
      if (!env.REFS) return Response.json({ ok: false, error: "Den privata bildytan är inte kopplad" }, { status: 500 });
      const r = await putImage(env, sha, request, iso);
      return Response.json(r.body, { status: r.status });
    }
    if (url.pathname !== "/catalog-import" || request.method !== "POST") return Response.json({ ok: false, error: "Okänd adress" }, { status: 404 });
    const text = await request.text();
    if (text.length > 2 * MAX_ROWS_BYTES) return Response.json({ ok: false, error: "För stort anrop" }, { status: 413 });
    const body = JSON.parse(text);
    if (Object.hasOwn(MATCH_OPS, String(body.op))) return Response.json({ ok: true, ...(await MATCH_OPS[body.op](env, body, iso)) });
    if (!Object.hasOwn(OPS, String(body.op))) return Response.json({ ok: false, error: "Okänd op" }, { status: 400 });
    return Response.json({ ok: true, ...(await OPS[body.op](env.CATALOG, body, iso)) });
  } catch (err) {
    return Response.json({ ok: false, error: String(err?.message ?? err) }, { status: err instanceof SyntaxError ? 400 : 500 });
  }
}
