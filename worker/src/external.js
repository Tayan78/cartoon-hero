// Blocket och Vinted i Inköparen (docs/EXTERNA-KALLOR.md): tar emot kort från insamlaren,
// jämför dem med det som redan setts och sparar. Läsningen från nätet ligger i external-run.js.
// Läget per källa (off, import, shadow, live) och notiserna ställs in i appen och sparas i scout_sources.
import { MODES, SOURCES, itemKey } from "../../lib/external/contract.js";
import { LABELS, addManual, applyRun } from "../../lib/external/compare.js";
import { MAX_BYTES, checkBatch, joinBatches } from "../../lib/external/batch.js";
import { cardView } from "../../lib/external/view.js";
import { sourceName } from "../../lib/external/assess.js";
import { HIDDEN_SQL, reviewOf } from "../../lib/review.js";
import { followUp } from "./followup.js";
import { DAILY_WRITE_BUDGET } from "./limits.js";

export const EXTERNAL_DAILY_MAX = 6000; // skrivna rader per dygn för båda källorna tillsammans
const QUIET_MS = 10 * 60 * 1000; // så ofta sparas en körning utan ändringar
const RETRIES = 3;
const PART_TTL_MS = 60 * 60 * 1000;
export const TITLE_DAYS = 90;

const OFF = { mode: "off", alerts: 0, halted: null };
export const sourceRow = async (db, source) => (await db.prepare("SELECT * FROM scout_sources WHERE source = ?1").bind(source).all()).results[0] ?? OFF;

// Slår på, av eller startar om en källa. Ett byte ger aldrig notiser i efterhand: det som redan
// setts är känt, och första körningen är tyst.
export async function setSource(env, { source, mode, alerts }) {
  if (!Object.hasOwn(SOURCES, String(source))) throw new Error("Okänd källa");
  if (mode != null && !MODES.includes(mode)) throw new Error("Okänt läge");
  if (alerts != null && typeof alerts !== "boolean") throw new Error("alerts ska vara sant eller falskt");
  if (mode == null && alerts == null) throw new Error("Inget att ändra");
  const stmts = [];
  if (mode != null) stmts.push(env.DB.prepare("UPDATE scout_sources SET mode = ?2, halted = NULL, fails = 0, next_at = '' WHERE source = ?1").bind(source, mode));
  if (alerts != null) stmts.push(env.DB.prepare("UPDATE scout_sources SET alerts = ?2 WHERE source = ?1").bind(source, alerts ? 1 : 0));
  await env.DB.batch(stmts);
  return { external: await externalStatus(env) };
}

// ---------- Rader ----------
const OWN = ["key", "source", "external_id", "first_seen", "changed_at", "origin", "tier", "title", "label", "labeled_at"];
const toRow = (r) => ({ ...JSON.parse(r.data), key: `${r.source}:${r.external_id}`, source: r.source, external_id: r.external_id, first_seen: r.first_seen, changed_at: r.changed_at, origin: r.origin, tier: r.tier, title: r.title, label: r.label, labeled_at: r.labeled_at });
export const cardOf = (r) => ({ ...cardView(toRow(r)), review: reviewOf(r.source, r) });
const toDb = (r) => ({ source: r.source, external_id: r.external_id, first_seen: r.first_seen, changed_at: r.changed_at, origin: r.origin, tier: r.tier, title: r.title, data: JSON.stringify(Object.fromEntries(Object.entries(r).filter(([k]) => !OWN.includes(k)))) });

const j = (k) => `json_extract(value, '$.${k}')`;
// Märkning, first_seen och ursprung skrivs aldrig över av en körning.
const UPSERT = `INSERT INTO scout_external (source, external_id, first_seen, changed_at, origin, tier, title, data)
  SELECT ${["source", "external_id", "first_seen", "changed_at", "origin", "tier", "title", "data"].map(j).join(", ")} FROM json_each(?1) WHERE true
  ON CONFLICT(source, external_id) DO UPDATE SET changed_at = excluded.changed_at, tier = excluded.tier, title = excluded.title, data = excluded.data`;
const EVENTS = `INSERT OR IGNORE INTO scout_events (source, external_id, revision, type, previous_ore, price_ore, at)
  SELECT ${["source", "external_id", "revision", "type", "previous_ore", "price_ore", "at"].map(j).join(", ")} FROM json_each(?1)`;
// Fel revision ger NULL i en NOT NULL-kolumn, och då backas hela batchen.
const GUARD = "UPDATE scout_search_state SET revision = CASE WHEN revision = ?2 THEN ?2 + 1 END, updated_at = ?3, state = ?4 WHERE source = ?1";
const USAGE = "INSERT INTO usage (day, api, count) VALUES (?1, ?2, ?3) ON CONFLICT(day, api) DO UPDATE SET count = usage.count + excluded.count";

async function loadState(db, source) {
  const { results } = await db.prepare("SELECT revision, updated_at, state FROM scout_search_state WHERE source = ?1").bind(source).all();
  const r = results[0];
  return r ? { revision: r.revision, updated_at: r.updated_at, ...JSON.parse(r.state) } : { revision: 0, updated_at: null, searches: {}, health: {} };
}

async function loadRows(db, source, ids) {
  const { results } = await db.prepare("SELECT * FROM scout_external WHERE source = ?1 AND external_id IN (SELECT value FROM json_each(?2))").bind(source, JSON.stringify(ids)).all();
  return Object.fromEntries(results.map((r) => [`${r.source}:${r.external_id}`, toRow(r)]));
}

// Eget tak plus hela databasens.
export async function budget(env, now) {
  const { results } = await env.DB.prepare("SELECT api, count FROM usage WHERE day = ?1 AND api IN ('d1_rows', 'd1_rows_external')").bind(new Date(now).toISOString().slice(0, 10)).all();
  const n = Object.fromEntries(results.map((r) => [r.api, Number(r.count) || 0]));
  const ext = n.d1_rows_external ?? 0;
  const left = Math.min(EXTERNAL_DAILY_MAX - ext, (Number(env.DAILY_WRITE_BUDGET) || DAILY_WRITE_BUDGET) - (n.d1_rows ?? 0));
  return { used: ext, left };
}

const count = (db, rows, now) => ["d1_rows", "d1_rows_external"].map((api) => db.prepare(USAGE).bind(new Date(now).toISOString().slice(0, 10), api, rows));

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

// ---------- Ta emot en leverans ----------
// fetched = körningen kommer från schemat, som redan har skrivit sin tur.
export async function ingest(env, body, now = Date.now(), { fetched = false } = {}) {
  const batch = checkBatch(body, now);
  const { source, run_id } = batch;
  const { mode, alerts, halted } = await sourceRow(env.DB, source);
  if (mode === "off" || halted) throw new HttpError(409, "Källan är avstängd");
  // En gammal leverans är en repris eller har fastnat på vägen. Import får vara äldre.
  if (now - Date.parse(batch.observed_at) > (mode === "import" ? 7 * 24 : 1) * 3600_000) throw new HttpError(409, "Körningen är för gammal");
  const db = env.DB;
  if ((await budget(env, now)).left <= 0) throw new HttpError(429, "Dygnets skrivbudget för externa källor är slut");

  let run = batch;
  if (batch.parts > 1) {
    const { part, body: text } = { part: batch.part, body: JSON.stringify(batch) };
    await db.batch([
      db.prepare("DELETE FROM scout_parts WHERE at < ?1").bind(new Date(now - PART_TTL_MS).toISOString()),
      db.prepare("INSERT OR IGNORE INTO scout_parts (source, run_id, part, at, body) VALUES (?1, ?2, ?3, ?4, ?5)").bind(source, run_id, part, new Date(now).toISOString(), text),
      ...count(db, 1, now),
    ]);
    const { results } = await db.prepare("SELECT body FROM scout_parts WHERE source = ?1 AND run_id = ?2 ORDER BY part").bind(source, run_id).all();
    run = joinBatches(results.map((r) => JSON.parse(r.body)));
    if (!run) return { waiting: true, received: results.length, parts: batch.parts };
  }

  for (let attempt = 1; ; attempt++) {
    try {
      return await commit(env, run, { mode, alerts, fetched }, now);
    } catch (err) {
      // En annan körning hann före: läs om läget och jämför på nytt.
      if (attempt >= RETRIES || !/constraint/i.test(String(err?.message))) throw err;
    }
  }
}

async function commit(env, run, { mode, alerts, fetched }, now) {
  const db = env.DB;
  const { source } = run;
  const iso = new Date(now).toISOString();
  const { revision, updated_at, searches, health } = await loadState(db, source);
  const rows = await loadRows(db, source, run.cards.map((c) => c.external_id));
  const { results: recent } = await db.prepare("SELECT source, created_at FROM scout_outbox WHERE source = ?1 AND created_at > ?2").bind(source, new Date(now - 3600_000).toISOString()).all();
  const enabled = Boolean(alerts) && String(env.LOT_SCOUT ?? "") === "1";
  // SCOUT_MAX_SEK är Traderas och Vinteds tak. Blocket har ett eget, men 0 stänger av alla.
  const ceilingKr = source === "blocket" && Number(env.SCOUT_MAX_SEK) !== 0 ? undefined : (env.SCOUT_MAX_SEK ?? undefined);
  const r = applyRun({ rows, searches, health, events: [], outbox: recent }, run, { mode, now, alerts: { enabled, ceilingKr } });
  const clearParts = run.parts === undefined ? [db.prepare("DELETE FROM scout_parts WHERE source = ?1 AND run_id = ?2").bind(source, run.run_id)] : [];
  if (r.skipped === "repris" || r.skipped === "aldre") {
    if (clearParts.length) await db.batch(clearParts);
    return { skipped: r.skipped };
  }
  const before = health[source] ?? {};
  const after = r.state.health[source];
  const day = iso.slice(0, 10);
  const today = before.today?.day === day ? before.today : { day, new: 0, blocked: {} };
  const blocked = { ...today.blocked };
  for (const [k, n] of Object.entries(r.blocked ?? {})) blocked[k] = (blocked[k] ?? 0) + n;
  Object.assign(after, {
    today: { day, new: today.new + r.events.filter((e) => e.type === "NEW_TO_US").length, blocked },
    error_since: after.last_error ? (before.error_since ?? iso) : null,
    interval_s: run.interval_s ?? null,
  });
  const summary = { skipped: r.skipped, reason: r.skipped ? after.last_error?.reason : undefined, baseline: r.baseline ?? false, gap: r.gap ?? false, new: r.events.filter((e) => e.type === "NEW_TO_US").length, changed: r.changed.length, alerts: r.outbox.length };

  // Samma sida igen: inga skrivningar, förutom ett livstecken då och då.
  const same = !r.changed.length && !r.baseline && !r.gap && before.mode === mode && (before.last_error?.reason ?? null) === (after.last_error?.reason ?? null);
  if (same && updated_at && now - Date.parse(updated_at) < QUIET_MS) {
    if (clearParts.length) await db.batch(clearParts);
    return { ...summary, written: 0 };
  }

  const state = JSON.stringify({ searches: r.state.searches, health: r.state.health });
  const stmts = [
    revision ? db.prepare(GUARD).bind(source, revision, iso, state) : db.prepare("INSERT INTO scout_search_state (source, revision, updated_at, state) VALUES (?1, 1, ?2, ?3)").bind(source, iso, state),
    ...(r.changed.length ? [db.prepare(UPSERT).bind(JSON.stringify(r.changed.map(toDb)))] : []),
    ...(r.events.length ? [db.prepare(EVENTS).bind(JSON.stringify(r.events))] : []),
    // Notiserna sparas i samma transaktion som annonserna och skickas först därefter.
    ...r.outbox.map((o) => db.prepare("INSERT OR IGNORE INTO scout_outbox (id, source, status, created_at, updated_at, expires_at, message) VALUES (?1, ?2, ?3, ?4, ?4, ?5, ?6)").bind(o.id, o.source, o.status, o.created_at, o.expires_at, JSON.stringify(o.message))),
    // En gång per dygn: rubriker, bildadresser och säljar-id som inte ändrats på länge gallras. Pris, märkning och id finns kvar.
    ...(before.today?.day === day ? [] : [db.prepare("UPDATE scout_external SET title = NULL, data = json_remove(data, '$.image_url', '$.seller_id') WHERE source = ?1 AND title IS NOT NULL AND changed_at < ?2").bind(source, new Date(now - TITLE_DAYS * 86400_000).toISOString()), db.prepare("UPDATE scout_hits SET seller_id = NULL WHERE seller_id IS NOT NULL AND changed_at < ?1").bind(new Date(now - TITLE_DAYS * 86400_000).toISOString()), db.prepare("DELETE FROM scout_outbox WHERE created_at < ?1").bind(new Date(now - 30 * 86400_000).toISOString())]),
    ...clearParts,
  ];
  // Rad + index per ny annons, händelser, läget och räknarna. En notis skrivs tre gånger, och
  // schemat har skrivit upp till fyra turer (start och klar) sedan förra sparningen.
  const written = 3 + r.changed.length * 2 + r.events.length + r.outbox.length * 3 + (fetched ? 8 : 0);
  await db.batch([...stmts, ...count(db, written, now)]);
  return { ...summary, written };
}

// Nyckeln är egen per källa och ger bara rätt att lämna kort för just den källan.
async function sameKey(a, b) {
  const h = (s) => crypto.subtle.digest("SHA-256", new TextEncoder().encode(s)).then((d) => new Uint8Array(d));
  const [x, y] = await Promise.all([h(a), h(b)]);
  return x.reduce((acc, v, i) => acc | (v ^ y[i]), 0) === 0;
}

// POST /external/<källa> med huvudet x-source-key.
export async function handleExternal(request, env, url, now = Date.now()) {
  const reply = (status, data) => Response.json(data, { status });
  const source = url.pathname.slice("/external/".length);
  if (!Object.hasOwn(SOURCES, source)) return reply(404, { ok: false, error: "Okänd källa" });
  const key = env[`SCOUT_${source.toUpperCase()}_KEY`];
  const given = request.headers.get("x-source-key") ?? "";
  if (!key || String(key).length < 24 || !(await sameKey(given, String(key)))) return reply(401, { ok: false, error: "Fel nyckel" });
  if (request.method !== "POST") return reply(405, { ok: false, error: "POST krävs" });
  if (Number(request.headers.get("content-length")) > MAX_BYTES) return reply(413, { ok: false, error: "För stor leverans" });
  let body;
  try {
    const bytes = await request.arrayBuffer();
    if (bytes.byteLength > MAX_BYTES) return reply(413, { ok: false, error: "För stor leverans" });
    body = JSON.parse(new TextDecoder().decode(bytes));
    if (body?.source !== source) throw new Error("Leveransen gäller en annan källa");
    checkBatch(body, now);
  } catch (err) {
    return reply(400, { ok: false, error: err instanceof SyntaxError ? "Ogiltig JSON" : err.message });
  }
  try {
    return reply(200, { ok: true, ...(await ingest(env, body, now)) });
  } catch (err) {
    return reply(err.status ?? 500, { ok: false, error: err.status ? err.message : "Leveransen sparades inte" });
  }
}

// ---------- Läsning för appen ----------
const RELEVANT = "(tier <> 'lag' OR origin = 'manual')";
const UNSEEN = `NOT ${HIDDEN_SQL.external}`;
const FILTER = {
  open: `label IS NULL AND ${RELEVANT} AND origin NOT IN ('baseline', 'shadow')`,
  labeled: "label IS NOT NULL",
  all: `(label IS NOT NULL OR (${RELEVANT} AND origin NOT IN ('baseline', 'shadow')))`,
  older: `label IS NULL AND ${RELEVANT} AND origin IN ('baseline', 'shadow')`,
};

// En sida per källurval. after = { first_seen, source, id }. Samma ordning som listan i scout.js.
export async function externalPage(db, { sources, filter = "open", oldest = false, limit, after = null, reviewed = false }) {
  const where = `source IN (SELECT value FROM json_each(?1)) AND ${FILTER[filter] ?? FILTER.open}${!reviewed && ["open", "older"].includes(filter) ? ` AND ${UNSEEN}` : ""}`;
  const src = JSON.stringify(sources);
  const dir = oldest ? "ASC" : "DESC";
  const cursor = after ? `AND (first_seen, source, length(external_id), external_id) ${oldest ? ">" : "<"} (?3, ?4, ?5, ?6)` : "";
  const list = db.prepare(`SELECT * FROM scout_external WHERE ${where} ${cursor} ORDER BY first_seen ${dir}, source ${dir}, length(external_id) ${dir}, external_id ${dir} LIMIT ?2`);
  const [page, total] = await db.batch([
    after ? list.bind(src, limit, after.first_seen, after.source, String(after.id).length, String(after.id)) : list.bind(src, limit),
    db.prepare(`SELECT COUNT(*) AS n FROM scout_external WHERE ${where}`).bind(src),
  ]);
  return { rows: page.results.map(cardOf), total: total.results[0]?.n ?? 0 };
}

export async function externalStatus(env, now = Date.now(), { follow = false } = {}) {
  const db = env.DB;
  const [open, states, uses, rows, sent] = await db.batch([
    db.prepare(`SELECT source, COUNT(*) AS rows, SUM(CASE WHEN ${FILTER.open} AND ${UNSEEN} THEN 1 ELSE 0 END) AS open, SUM(CASE WHEN ${FILTER.older} AND ${UNSEEN} THEN 1 ELSE 0 END) AS older, SUM(origin = 'manual') AS manual FROM scout_external GROUP BY source`),
    db.prepare("SELECT source, state FROM scout_search_state"),
    db.prepare("SELECT count FROM usage WHERE day = ?1 AND api = 'd1_rows_external'").bind(new Date(now).toISOString().slice(0, 10)),
    db.prepare("SELECT * FROM scout_sources"),
    db.prepare("SELECT source, status, COUNT(*) AS n FROM scout_outbox WHERE created_at > ?1 GROUP BY source, status").bind(new Date(now - 86400_000).toISOString()),
  ]);
  const { left } = await budget(env, now);
  const sources = Object.keys(SOURCES).map((source) => {
    const n = open.results.find((r) => r.source === source) ?? {};
    const st = states.results.find((r) => r.source === source);
    const h = st ? (JSON.parse(st.state).health[source] ?? {}) : {};
    const cfg = rows.results.find((r) => r.source === source) ?? OFF;
    const { mode } = cfg;
    // Oförändrade körningar sparas inte varje gång. Utan fel är den senaste läsningen också klar.
    const last_complete = h.last_complete && !h.last_error && !cfg.fails && cfg.last_at > h.last_complete ? cfg.last_at : (h.last_complete ?? null);
    // fails räknas upp när en läsning startar och nollas när den är klar. Utan sparat fel har den avbrutits.
    const unfinished = cfg.fails > 0 && !h.last_error && now - Date.parse(cfg.last_at) > 2 * 60 * 1000;
    const limitMs = Math.max(3 * (h.interval_s ?? 0) * 1000, 2 * QUIET_MS);
    return {
      source, name: sourceName(source), mode, rows: n.rows ?? 0, open: n.open ?? 0, older: n.older ?? 0, manual: n.manual ?? 0,
      alerts: Boolean(cfg.alerts), halted: cfg.halted ?? null, unfinished, next_at: cfg.fails && (h.last_error || unfinished) ? cfg.next_at : null,
      sent: Object.fromEntries(sent.results.filter((r) => r.source === source).map((r) => [r.status, r.n])),
      last_attempt: [h.last_attempt, cfg.last_at].filter(Boolean).sort().at(-1) ?? null, last_complete, last_error: h.last_error ?? null, error_since: h.error_since ?? null,
      last_run: h.last_run ?? null, overlap: h.overlap ?? null, gap: h.gap ?? false, today: h.today?.day === new Date(now).toISOString().slice(0, 10) ? h.today : null,
      stale: ["shadow", "live"].includes(mode) && h.interval_s != null && now - Date.parse(h.last_complete ?? 0) > limitMs,
    };
  });
  const st = states.results.find((r) => r.source === "blocket");
  const followed = follow && st ? await followUp(db, JSON.parse(st.state).searches, now) : null;
  return { ...(followed ? { follow: followed } : {}), to_review: sources.reduce((s, x) => s + x.open, 0), sources, budget: { used: uses.results[0]?.count ?? 0, max: EXTERNAL_DAILY_MAX, full: left <= 0 } };
}

const get = async (db, source, id) => (await db.prepare("SELECT * FROM scout_external WHERE source = ?1 AND external_id = ?2").bind(source, id).all()).results[0];

export async function externalLabel(db, key, label, now = Date.now()) {
  const [source, id] = String(key).split(":");
  itemKey(source, id);
  if (label !== null && !LABELS.includes(label)) throw new Error("Okänd märkning");
  await db.prepare("UPDATE scout_external SET label = ?3, labeled_at = ?4 WHERE source = ?1 AND external_id = ?2").bind(source, id, label, label ? new Date(now).toISOString() : null).run();
  const r = await get(db, source, id);
  if (!r) throw new Error("Annonsen finns inte");
  return cardOf(r);
}

// Ett kort du lägger in själv: din rubrik, ditt pris och länken. Fungerar även när källan är
// avstängd, och sidan besöks aldrig. Finns annonsen redan visas den som den är.
export async function externalAdd(env, { url, title, price }, now = Date.now()) {
  const kr = price == null || price === "" ? null : Number(String(price).replace(/\s/g, "").replace(",", "."));
  if (kr !== null && !(Number.isFinite(kr) && kr >= 0)) throw new Error("Priset ska vara i kronor");
  const { row } = addManual({ rows: {} }, { url, title, price_ore: kr === null ? null : Math.round(kr * 100) }, now);
  const existed = await get(env.DB, row.source, row.external_id);
  if (existed && !["baseline", "shadow"].includes(existed.origin)) return { row: cardOf(existed), existed: true };
  if ((await budget(env, now)).left <= 0) throw new Error("Dygnets skrivbudget för externa källor är slut");
  await env.DB.batch([
    // En annons som fanns i baslinjen flyttas till kön, eftersom du själv vill granska den.
    existed
      ? env.DB.prepare("UPDATE scout_external SET origin = 'manual' WHERE source = ?1 AND external_id = ?2").bind(row.source, row.external_id)
      : env.DB.prepare(`${UPSERT.split("ON CONFLICT")[0]} ON CONFLICT DO NOTHING`).bind(JSON.stringify([toDb(row)])),
    ...count(env.DB, 4, now),
  ]);
  return { row: cardOf(await get(env.DB, row.source, row.external_id)), existed: Boolean(existed) };
}
