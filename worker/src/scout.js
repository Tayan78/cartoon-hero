import { PRICE_MEANING, SCOUT_VERSION, classify, priceInfo } from "../../lib/lotscout.js";
import { cardOf, externalAdd, externalLabel, externalPage, externalStatus, setSource } from "./external.js";
import { SOURCES } from "../../lib/external/contract.js";
import { SCOUT_DAILY_MAX } from "./limits.js";
import { analysis, calcFor, settingsOf } from "./analysis.js";
import { geminiStatus } from "./gemini.js";
import { adLots, gated, judgeOne, lotView } from "./lots.js";
import { quick } from "./quick.js";
import { HIDDEN_SQL, reviewOf } from "../../lib/review.js";

export const scoutEnabled = (env) => String(env?.LOT_SCOUT ?? "") === "1";
export const SCOUT_TIMEOUT_MS = 5000;
export const MEM_MAX = 500; // tio sidor; minnet sparas mellan sökningarna
// Skrivspärrar: eget tak per dygn (skydd mot loopar) och samma dygnsbudget som data.js
// (DAILY_WRITE_BUDGET, kontrolleras högst var 10:e minut). Når någon av dem pausas
// skrivningen till nästa dygn (UTC); bevakningen påverkas aldrig.
export { SCOUT_DAILY_MAX };
// Rubrik och bild i granskningen: högst så många Tradera-anrop per dygn (UTC).
export const PREVIEW_DAILY_MAX = 500;
const BUDGET_CHECK_MS = 10 * 60 * 1000;

const pick = (obj, key) => obj?.[key] ?? obj?.[key[0].toUpperCase() + key.slice(1)];

// En sökträff → en rad (inga texter sparas).
export function scoutRow(item) {
  const id = Number(pick(item, "id"));
  if (!Number.isSafeInteger(id) || id <= 0) return null;
  const b = classify(item);
  const p = priceInfo(item);
  const end = pick(item, "endDate");
  const seller = Number(pick(item, "sellerId"));
  return {
    id,
    end_at: typeof end === "string" ? end : null,
    format: p.format,
    price_kind: p.price_kind,
    price: p.price,
    buy_now: p.buy_now,
    bids: p.bids,
    b_group: b.group,
    b_reasons: b.reasons.join(","),
    horses: b.counts.horses,
    riders: b.counts.riders,
    accessories: b.counts.accessories,
    figures: b.counts.figures,
    parts: b.counts.parts,
    unspecified: b.counts.unspecified,
    ambiguous: b.ambiguous ? 1 : 0,
    model_numbers: b.model_numbers.join(",") || null,
    control: 0,
    seller_id: Number.isSafeInteger(seller) && seller > 0 ? String(seller) : null, // följer med i söksvaret; aldrig namnet
    version: SCOUT_VERSION,
  };
}

const COLS = ["id", "first_seen", "changed_at", "end_at", "format", "price_kind", "price", "buy_now", "bids", "b_group", "b_reasons", "horses", "riders", "accessories", "figures", "parts", "unspecified", "ambiguous", "model_numbers", "control", "seller_id", "version"];
const UPDATE = COLS.filter((c) => !["id", "first_seen", "control", "seller_id"].includes(c));
// Skriver bara när något ändrats (D1 räknar inga rader för en uppdatering som inte görs).
const UPSERT =
  `INSERT INTO scout_hits (${COLS.join(", ")}) VALUES (${COLS.map((_, i) => `?${i + 1}`).join(", ")}) ` +
  `ON CONFLICT(id) DO UPDATE SET ${UPDATE.map((c) => `${c} = excluded.${c}`).join(", ")}, seller_id = COALESCE(excluded.seller_id, scout_hits.seller_id) ` +
  `WHERE ${["price", "price_kind", "buy_now", "bids", "format", "b_group", "b_reasons", "version", "end_at"].map((c) => `scout_hits.${c} IS NOT excluded.${c}`).join(" OR ")} OR (scout_hits.seller_id IS NULL AND excluded.seller_id IS NOT NULL)`;

const signature = (r) => [r.price, r.price_kind, r.buy_now, r.bids, r.format, r.b_group, r.b_reasons, r.version, r.end_at, r.seller_id].join("|");

// Skriver sidans träffar. mem = id → signatur (i minnet), så att oförändrade annonser
// inte ens skickas till databasen.
export async function recordPage(db, items, { now = Date.now(), mem = new Map(), overflow = false, onWrite = () => {} } = {}) {
  const iso = new Date(now).toISOString();
  const stmts = [];
  const pending = [];
  for (const item of items ?? []) {
    const row = scoutRow(item);
    if (!row) continue;
    const sig = signature(row);
    if (mem.get(row.id) === sig) continue;
    const vals = { ...row, first_seen: iso, changed_at: iso };
    stmts.push(db.prepare(UPSERT).bind(...COLS.map((c) => vals[c] ?? null)));
    pending.push([row.id, sig]);
  }
  if (stmts.length || overflow) {
    // Räknas in i Drifts skrivöversikt och dygnsbudgeten (samma usage-tabell som data.js).
    // scout_overflow = sökningar där hela sidan var ny (fler kan ha missats), för uppföljningen.
    const day = iso.slice(0, 10);
    const usage = "INSERT INTO usage (day, api, count) VALUES (?1, ?2, ?3) ON CONFLICT(day, api) DO UPDATE SET count = usage.count + excluded.count";
    const counters = [];
    if (stmts.length) counters.push(db.prepare(usage).bind(day, "d1_rows", stmts.length), db.prepare(usage).bind(day, "d1_rows_scout", stmts.length));
    if (overflow) counters.push(db.prepare(usage).bind(day, "scout_overflow", 1));
    onWrite(stmts.length); // räknas före skrivningen: ett svar som dröjer kan ändå ha sparats
    await db.batch([...stmts, ...counters]);
  }
  for (const [id, sig] of pending) {
    mem.delete(id);
    mem.set(id, sig);
  }
  while (mem.size > MEM_MAX) mem.delete(mem.keys().next().value);
  return { sent: stmts.length, skipped: (items?.length ?? 0) - stmts.length };
}

function withTimeout(promise, ms) {
  let timer;
  return Promise.race([promise, new Promise((_, reject) => (timer = setTimeout(() => reject(new Error(`tidsgräns ${ms} ms`)), ms)))]).finally(() => clearTimeout(timer));
}

export const packState = (state) => ({ ...state, mem: [...(state.mem ?? [])] });
export const openState = (saved) => ({ ...saved, mem: new Map(saved?.mem ?? []) });

// Anropas av bevakningen med söksvaret, före urvalsfiltren. Läser items och seen men
// ändrar dem aldrig. Kastar aldrig. state: { mem, stats, written … } sparas av bevakningen mellan
// sökningarna (packState/openState), för Cloudflare tömmer minnet när timern vilar.
export async function scoutPoll(env, items, seen, state, { now = Date.now(), initialized = true, timeoutMs = SCOUT_TIMEOUT_MS } = {}) {
  if (!scoutEnabled(env) || !env?.DB) return null;
  state.mem ??= new Map();
  const stats = (state.stats ??= { polls: 0, sent: 0, errors: 0, full_new_pages: 0, max_new: 0, last_error: null });
  try {
    const day = new Date(now).toISOString().slice(0, 10);
    if (state.day !== day) Object.assign(state, { day, written: 0, budgetAt: 0, paused: null });
    const list = Array.isArray(items) ? items : [];
    const fresh = list.filter((it) => !seen?.has?.(String(pick(it, "id")))).length;
    stats.polls++;
    stats.max_new = Math.max(stats.max_new, fresh);
    // Alla 50 nya sedan förra sökningen: fler kan ha lagts ut än sidan rymmer (missas av båda urvalen).
    const overflow = Boolean(initialized && list.length && fresh === list.length);
    if (overflow) stats.full_new_pages++;
    stats.paused = state.paused;
    if (state.paused) return stats;
    if (state.written >= SCOUT_DAILY_MAX) {
      stats.paused = state.paused = `dygnstaket ${SCOUT_DAILY_MAX} rader nått`;
      return stats;
    }
    if (now - (state.budgetAt ?? 0) >= BUDGET_CHECK_MS) {
      state.budgetAt = now;
      const budget = Number(env.DAILY_WRITE_BUDGET) || 1_000_000; // samma standard som data.js
      const { results } = await withTimeout(env.DB.prepare("SELECT count FROM usage WHERE day = ?1 AND api = 'd1_rows'").bind(day).all(), timeoutMs);
      if ((Number(results?.[0]?.count) || 0) >= budget) {
        stats.paused = state.paused = "dygnets skrivbudget är slut";
        return stats;
      }
    }
    const r = await withTimeout(recordPage(env.DB, list, { now, mem: state.mem, overflow, onWrite: (n) => (state.written += n) }), timeoutMs);
    stats.sent += r.sent;
    stats.last_poll = new Date(now).toISOString();
  } catch (err) {
    stats.errors++;
    stats.last_error = { at: new Date(now).toISOString(), message: String(err?.message ?? err).slice(0, 200) };
  }
  return stats;
}

// ---------- Data-API (/data/scout) ----------
export const SCOUT_OPS = ["scout_status", "scout_list", "scout_card", "scout_label", "scout_review", "scout_report", "scout_preview", "scout_add", "scout_source", "analysis_status", "analysis_list", "analysis_save", "analysis_forecasts", "analysis_correct", "analysis_eval", "analysis_interest", "analysis_notify", "quick_open", "quick_start", "quick_image", "quick_status", "quick_save", "quick_photo", "quick_photos", "quick_buy", "quick_get", "quick_list", "quick_delete"];
export const GEMINI_OPS = ["quick_gemini_ad", "quick_gemini_reserve", "quick_gemini_settle"]; // bara från lib/quickgemini.js
// Granskningsfrågan: "Är detta ett parti du skulle vilja köpa till rätt pris?"
// Relevant / Irrelevant / Osäker. Databaskoderna är oförändrade (rakna, ointressant, oklar);
// de nya namnen tas emot som alias.
const LABELS = ["rakna", "ointressant", "oklar"];
export const LABEL_ALIASES = { relevant: "rakna", irrelevant: "ointressant", osaker: "oklar", "osäker": "oklar" };
const B_SELECTED = "b_group IN ('parti','oklart')";

// Systemets bedömning visas först när du märkt raden (blind granskning).
function reviewRow(r) {
  const base = { id: r.id, url: `https://www.tradera.com/item/${r.id}`, first_seen: r.first_seen, end_at: r.end_at, format: r.format, price_kind: r.price_kind, price_meaning: PRICE_MEANING[r.price_kind] ?? null, price: r.price, buy_now: r.buy_now, bids: r.bids, label: r.label ?? null, review: reviewOf("tradera", r) };
  if (!r.label) return base;
  return {
    ...base,
    labeled_at: r.labeled_at,
    control: Boolean(r.control), // kontrollurvalet syns också först efter märkningen
    b_group: r.b_group,
    b_reasons: (r.b_reasons ?? "").split(",").filter(Boolean),
    counts: Object.fromEntries(["horses", "riders", "accessories", "figures", "parts", "unspecified"].filter((k) => r[k] != null).map((k) => [k, r[k]])),
    ambiguous: Boolean(r.ambiguous),
    model_numbers: (r.model_numbers ?? "").split(",").filter(Boolean),
  };
}

// Uppföljningen i appen: tre siffror ur rapporten.
//   missade sökresultat – sökningar där hela sidan var ny (minst så många tillfällen kan ha
//                        missat annonser; exakt antal går inte att veta utan extra sökningar)
//   kandidater per annonsform – A, B och båda
//   relevanta träffar som bara B hittade (din märkning "Relevant", A missade)
export function followup(overlap = [], labels = [], overflow = []) {
  const formats = {};
  for (const r of overlap) {
    const f = (formats[r.format] ??= { format: r.format, total: 0, a: 0, b: 0, both: 0 });
    f.total += r.n;
    if (r.urval === "båda") f.both += r.n;
    if (r.urval === "båda" || r.urval === "bara_A") f.a += r.n;
    if (r.urval === "båda" || r.urval === "bara_B") f.b += r.n;
  }
  const rel = { only_b: 0, only_a: 0, both: 0, control: 0 };
  const labeled = { total: 0, relevant: 0 };
  for (const r of labels) {
    labeled.total += r.n;
    if (r.label !== "rakna") continue;
    labeled.relevant += r.n;
    if (r.urval === "bara_B") rel.only_b += r.n;
    else if (r.urval === "bara_A") rel.only_a += r.n;
    else if (r.urval === "båda") rel.both += r.n;
    else rel.control += r.n; // kontrollurvalet: båda urvalen missade
  }
  return {
    overflow_pages: overflow.reduce((sum, r) => sum + (Number(r.pages) || 0), 0),
    per_format: Object.values(formats),
    relevant: rel,
    labeled,
  };
}

// ---------- Version 2: alla källor i samma lista ----------
// Äldre appar skickar inte v och får som förut bara Tradera. Rader från Tradera har samma
// fält som i version 1, plus source och key. Går de externa tabellerna inte att läsa visas
// Tradera ändå, med felet i external_error.
const EXTERNAL = Object.keys(SOURCES);
const withKey = (r) => ({ ...r, source: "tradera", key: `tradera:${r.id}` });

async function scoutV2(env, body, op, now) {
  const { v, ...rest } = body;
  if (op === "scout_status") {
    const [s, ext] = await Promise.all([scout(env, rest, now), externalStatus(env, now).catch((err) => ({ to_review: 0, sources: [], external_error: String(err?.message ?? err) }))]);
    return { ...s, tradera_to_review: s.to_review, to_review: s.to_review + ext.to_review, external: ext };
  }
  if (op === "scout_label") {
    const key = String(body.key ?? "");
    if (key.startsWith("tradera:")) return { row: withKey((await scout(env, { op, id: key.slice(8), label: body.label }, now)).row) };
    return { row: await externalLabel(env.DB, key, body.label === null ? null : (LABEL_ALIASES[body.label] ?? body.label), now) };
  }
  if (op === "scout_review") return review(env.DB, body, now);
  if (op === "scout_add") return externalAdd(env, body, now);
  if (op === "scout_source") return setSource(env, body);
  if (op === "scout_card") {
    const r = await judgeOne(env.DB, body.key, { values: (await settingsOf(env.DB)).values, now });
    return { row: lotRow(r, await extras(env, [r.key], now)) };
  }
  if (op !== "scout_list") return scout(env, rest, now);

  const want = ["tradera", ...EXTERNAL].includes(body.source) ? [body.source] : ["tradera", ...EXTERNAL];
  const limit = Math.min(Math.max(Number(body.limit) || 60, 1), 200);
  const oldest = body.order === "oldest";
  if (["partier", "sma", "relevanta"].includes(body.filter)) return lotsPage(env, body, { want, limit, oldest }, now);
  const a = body.after && typeof body.after === "object" ? { first_seen: String(body.after.first_seen ?? ""), source: String(body.after.source ?? "tradera"), id: String(body.after.id ?? "0") } : null;
  const sources = want.filter((s) => s !== "tradera");
  const reviewed = body.reviewed === true; // visa även granskade
  const none = { rows: [], total: 0 };
  let external_error = null;
  const [t, e] = await Promise.all([
    want.includes("tradera") && body.filter !== "older" ? traderaPage(env.DB, { filter: body.filter, oldest, limit: limit + 1, after: a, reviewed }) : none,
    sources.length ? externalPage(env.DB, { sources, filter: body.filter, oldest, limit: limit + 1, after: a, reviewed }).catch((err) => ((external_error = String(err?.message ?? err)), none)) : none,
  ]);
  const id = (r) => r.key.slice(r.source.length + 1);
  const cmp = (x, y) => (x < y ? -1 : x > y ? 1 : 0);
  const order = (x, y) => cmp(x.first_seen, y.first_seen) || cmp(x.source, y.source) || id(x).length - id(y).length || cmp(id(x), id(y));
  const all = [...t.rows.map(withKey), ...e.rows].sort((x, y) => (oldest ? order(x, y) : order(y, x)));
  const rows = all.slice(0, limit);
  const last = rows.at(-1);
  // Går kalkylen inte att läsa visas annonserna ändå.
  const more = await extras(env, rows.map((r) => r.key), now);
  return {
    enabled: scoutEnabled(env), order: oldest ? "oldest" : "newest", total: t.total + e.total, rows: rows.map((r) => ({ ...r, ...more.of(r.key) })), gemini: more.gemini, external_error,
    next: all.length > limit && last ? { first_seen: last.first_seen, source: last.source, id: id(last) } : null,
  };
}

// Kalkylen, Geminis svar och om Gemini får användas. Går något inte att läsa visas annonserna ändå.
async function extras(env, keys, now) {
  const soft = (p, name, or) => p.catch((err) => (console.error(name, String(err?.message ?? err)), or));
  const [calc, lots, gemini] = await Promise.all([soft(calcFor(env, keys, now), "kalkylen", {}), soft(adLots(env.DB, keys), "gemini", new Map()), soft(geminiStatus(env.DB, now), "gemini", null)]);
  return { gemini: gemini && { enabled: gemini.enabled, full: gemini.full, sources: gemini.sources }, of: (key) => ({ calc: calc[key] ?? null, gemini: lotView(lots.get(key)) }) };
}

const viewOf = (r) => (r.source === "tradera" ? withKey(reviewRow(r.raw)) : cardOf(r.raw));
const lotRow = (r, more) => ({ ...viewOf(r), ...more.of(r.key), gate: r.gate });
// En säljare med flera annonser. Hela kortet för en enskild annons hämtas först när du öppnar den.
const sellerRow = (g) => ({ type: "seller", key: g.key, source: g.source, source_name: SOURCES[g.source]?.name ?? "Tradera", first_seen: g.first_seen, ads: g.ads.map((r) => ({ ...viewOf(r), ...r.offer, gate: { prio: r.gate.prio, code: r.gate.code } })) });

// Granskad: sätts eller tas bort för annonserna du har framför dig. Märkningen rörs inte.
const REVIEW_MAX = 1000;
async function review(db, body, now) {
  const keys = [...new Set(Array.isArray(body.keys) ? body.keys.map(String) : [])];
  if (!keys.length || keys.length > REVIEW_MAX || typeof body.reviewed !== "boolean") throw new Error("Inga annonser att granska");
  const ids = Object.fromEntries(["tradera", ...EXTERNAL].map((s) => [s, []]));
  for (const key of keys) {
    const [, source, id] = /^(tradera|vinted|blocket):([1-9]\d{0,19})$/.exec(key) ?? [];
    if (!source) throw new Error("Annonsen finns inte");
    ids[source].push(source === "tradera" ? Number(id) : id);
  }
  const at = body.reviewed ? new Date(now).toISOString() : null;
  const set = (hits) => (at ? (hits ? "reviewed_at = ?1, reviewed_price = price, reviewed_buy = buy_now" : "reviewed_at = ?1, reviewed_ore = json_extract(data, '$.price_ore')") : hits ? "reviewed_at = ?1, reviewed_price = NULL, reviewed_buy = NULL" : "reviewed_at = ?1, reviewed_ore = NULL");
  const stmts = [];
  if (ids.tradera.length) stmts.push(db.prepare(`UPDATE scout_hits SET ${set(true)} WHERE id IN (SELECT value FROM json_each(?2))`).bind(at, JSON.stringify(ids.tradera)));
  for (const s of EXTERNAL) if (ids[s].length) stmts.push(db.prepare(`UPDATE scout_external SET ${set(false)} WHERE source = ?3 AND external_id IN (SELECT value FROM json_each(?2))`).bind(at, JSON.stringify(ids[s]), s));
  await db.batch([...stmts, db.prepare("INSERT INTO usage (day, api, count) VALUES (?1, 'd1_rows', ?2) ON CONFLICT(day, api) DO UPDATE SET count = usage.count + excluded.count").bind(new Date(now).toISOString().slice(0, 10), keys.length)]);
  return { reviewed: body.reviewed, at, n: keys.length };
}

// Partier, Små och bortsorterade och Relevanta. Här visas skälen direkt, så märkningen är inte längre blind i de vyerna.
async function lotsPage(env, body, { want, limit, oldest }, now) {
  const { values } = await settingsOf(env.DB);
  const prio = ["A", "B", "C"].includes(body.prio) ? body.prio : null;
  const { rows: all, counts, order } = await gated(env.DB, { sources: want, filter: body.filter, prio, oldest, values, now, reviewed: body.reviewed === true, sellers: body.sellers === true });
  const a = body.after && typeof body.after === "object" ? { first_seen: String(body.after.first_seen ?? ""), key: String(body.after.key ?? ""), rank: Number(body.after.rank) || 0 } : null;
  const left = a ? all.filter((r) => order(r, a) > 0) : all;
  const page = left.slice(0, limit);
  const last = page.at(-1);
  const more = await extras(env, page.filter((r) => !r.ads).map((r) => r.key), now);
  return {
    enabled: scoutEnabled(env), order: oldest ? "oldest" : "newest", total: all.length, prios: body.filter === "partier" ? counts : null, gemini: more.gemini, external_error: null,
    rows: page.map((r) => (r.ads ? sellerRow(r) : lotRow(r, more))),
    next: left.length > limit && last ? { rank: last.rank, first_seen: last.first_seen, key: last.key } : null,
  };
}

const traderaScope = (filter) => `(${B_SELECTED} OR label IS NOT NULL) AND ${filter === "labeled" ? "label IS NOT NULL" : filter === "open" || !filter ? "label IS NULL" : "1 = 1"}`;

// Samma urval som version 1, men med markör som även gäller mot andra källor.
async function traderaPage(db, { filter, oldest, limit, after, reviewed }) {
  const scope = `${traderaScope(filter)}${!reviewed && (filter === "open" || !filter) ? ` AND NOT ${HIDDEN_SQL.tradera}` : ""}`;
  const dir = oldest ? "ASC" : "DESC";
  const stmt = db.prepare(`SELECT * FROM scout_hits WHERE ${scope} ${after ? `AND (first_seen, 'tradera', id) ${oldest ? ">" : "<"} (?2, ?3, ?4)` : ""} ORDER BY first_seen ${dir}, id ${dir} LIMIT ?1`);
  const [page, total] = await db.batch([
    after ? stmt.bind(limit, after.first_seen, after.source, Number(after.id) || 0) : stmt.bind(limit),
    db.prepare(`SELECT COUNT(*) AS n FROM scout_hits WHERE ${scope}`),
  ]);
  return { rows: page.results.map(reviewRow), total: total.results[0]?.n ?? 0 };
}

export async function scout(env, body = {}, now = Date.now()) {
  const db = env.DB;
  const op = body.op ?? "scout_status";
  if (!SCOUT_OPS.includes(op) && !GEMINI_OPS.includes(op)) throw new Error("Okänd åtgärd för försöket");
  const enabled = scoutEnabled(env);

  if (op.startsWith("quick_")) return quick(env, body, now);
  if (op.startsWith("analysis_")) return analysis(env, body, now);
  if (body.v === 2) return scoutV2(env, body, op, now);

  if (op === "scout_status") {
    const { results } = await db.prepare(
      `SELECT COUNT(*) AS hits, SUM(a_hit) AS a, SUM(CASE WHEN ${B_SELECTED} THEN 1 ELSE 0 END) AS b,
        SUM(CASE WHEN label IS NULL AND ${B_SELECTED} AND NOT ${HIDDEN_SQL.tradera} THEN 1 ELSE 0 END) AS to_review,
        MIN(first_seen) AS since, MAX(changed_at) AS last FROM scout_hits`,
    ).all();
    const r = results[0] ?? {};
    return { enabled, hits: r.hits ?? 0, a: r.a ?? 0, b: r.b ?? 0, to_review: r.to_review ?? 0, since: r.since ?? null, last: r.last ?? null };
  }

  if (op === "scout_add" || op === "scout_source" || op === "scout_card") throw new Error("Uppdatera appen först");

  if (op === "scout_list") {
    // Behåll alla tidigare märkningar, även utanför den nya kön.
    // med markör, så att äldre omärkta annonser aldrig blir liggande vid stort inflöde:
    // order "oldest" börjar med de äldsta, "newest" (standard) med de nyaste.
    const limit = Math.min(Math.max(Number(body.limit) || 60, 1), 200);
    const oldest = body.order === "oldest";
    const scope = traderaScope(body.filter);
    const after = body.after && typeof body.after === "object" ? body.after : null;
    const page = after
      ? oldest
        ? "AND (first_seen > ?2 OR (first_seen = ?2 AND id > ?3))"
        : "AND (first_seen < ?2 OR (first_seen = ?2 AND id < ?3))"
      : "";
    const dir = oldest ? "ASC" : "DESC";
    const stmt = db.prepare(`SELECT * FROM scout_hits WHERE ${scope} ${page} ORDER BY first_seen ${dir}, id ${dir} LIMIT ?1`);
    const { results } = await (after ? stmt.bind(limit + 1, String(after.first_seen ?? ""), Number(after.id) || 0) : stmt.bind(limit + 1)).all();
    const rows = results.slice(0, limit);
    const last = rows[rows.length - 1];
    const { results: tot } = await db.prepare(`SELECT COUNT(*) AS n FROM scout_hits WHERE ${scope}`).all();
    return {
      enabled,
      order: oldest ? "oldest" : "newest",
      total: tot[0]?.n ?? 0,
      rows: rows.map(reviewRow),
      next: results.length > limit && last ? { first_seen: last.first_seen, id: last.id } : null,
    };
  }

  if (op === "scout_label") {
    const id = Number(body.id);
    const raw = body.label === null ? null : String(body.label ?? "").toLowerCase();
    const label = raw === null ? null : LABEL_ALIASES[raw] ?? raw;
    if (!Number.isSafeInteger(id)) throw new Error("id saknas");
    if (label !== null && !LABELS.includes(label)) throw new Error("Märkningen ska vara relevant, irrelevant eller osäker");
    await db.prepare("UPDATE scout_hits SET label = ?2, labeled_at = ?3 WHERE id = ?1").bind(id, label, label ? new Date(now).toISOString() : null).run();
    const { results } = await db.prepare("SELECT * FROM scout_hits WHERE id = ?1").bind(id).all();
    if (!results[0]) throw new Error("Annonsen finns inte i försöket");
    return { row: reviewRow(results[0]) };
  }

  // scout_preview: reserverar Tradera-anrop för rubrik och bild (lib/scoutpreview.js hämtar).
  // Bara annonser som finns i försöket, och aldrig över dygnstaket (allt eller inget, atomiskt).
  if (op === "scout_preview") {
    const ids = [...new Set((Array.isArray(body.ids) ? body.ids : []).map(Number))].filter((n) => Number.isSafeInteger(n) && n > 0).slice(0, 10);
    if (!ids.length) return { ids: [], capped: false };
    const { results: known } = await db.prepare(`SELECT id FROM scout_hits WHERE id IN (${ids.map((_, i) => `?${i + 1}`).join(", ")})`).bind(...ids).all();
    if (!known.length) return { ids: [], capped: false };
    const { results: ok } = await db.prepare(
      `INSERT INTO usage (day, api, count) VALUES (?1, 'scout_preview', ?2)
       ON CONFLICT(day, api) DO UPDATE SET count = usage.count + excluded.count WHERE usage.count + excluded.count <= ?3 RETURNING count`,
    ).bind(new Date(now).toISOString().slice(0, 10), known.length, PREVIEW_DAILY_MAX).all();
    return ok.length ? { ids: known.map((r) => r.id), capped: false } : { ids: [], capped: true };
  }

  // scout_report: underlaget till mätningen (observerade antal, inga skattningar).
  const since = body.since ? String(body.since) : "0000";
  const q = (sql) => db.prepare(sql).bind(since).all().then((r) => r.results);
  const [overlap, reasonsA, reasonsB, labels] = await Promise.all([
    q(`SELECT format, CASE WHEN a_hit = 1 AND ${B_SELECTED} THEN 'båda' WHEN a_hit = 1 THEN 'bara_A' WHEN ${B_SELECTED} THEN 'bara_B' ELSE 'ingen' END AS urval,
         COUNT(*) AS n, SUM(CASE WHEN horses IS NULL AND riders IS NULL THEN 1 ELSE 0 END) AS utan_antal
       FROM scout_hits WHERE first_seen >= ?1 GROUP BY format, urval ORDER BY format, urval`),
    q("SELECT a_reason AS reason, COUNT(*) AS n FROM scout_hits WHERE first_seen >= ?1 GROUP BY a_reason ORDER BY n DESC"),
    q("SELECT b_group, b_reasons, COUNT(*) AS n FROM scout_hits WHERE first_seen >= ?1 GROUP BY b_group, b_reasons ORDER BY n DESC LIMIT 60"),
    q(`SELECT CASE WHEN a_hit = 1 AND ${B_SELECTED} THEN 'båda' WHEN a_hit = 1 THEN 'bara_A' WHEN ${B_SELECTED} THEN 'bara_B' ELSE 'ingen' END AS urval,
         b_group, format, label, COUNT(*) AS n FROM scout_hits WHERE first_seen >= ?1 AND label IS NOT NULL GROUP BY urval, b_group, format, label`),
  ]);
  const days = await q("SELECT substr(first_seen, 1, 10) AS day, COUNT(*) AS n, SUM(a_hit) AS a, SUM(CASE WHEN " + B_SELECTED + " THEN 1 ELSE 0 END) AS b FROM scout_hits WHERE first_seen >= ?1 GROUP BY day ORDER BY day");
  const overflow = await q("SELECT day, count AS pages FROM usage WHERE api = 'scout_overflow' AND day >= substr(?1, 1, 10) ORDER BY day");
  return { enabled, since: body.since ?? null, overlap, reasons_a: reasonsA, reasons_b: reasonsB, labels, days, overflow, followup: followup(overlap, labels, overflow) };
}
