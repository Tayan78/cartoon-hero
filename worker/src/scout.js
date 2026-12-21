// Försök (arbetsorder 02, docs/PARTIFORSOK.md): två urval på samma söksvar som bevakningen.
//   A = dagens kandidaturval före värdering (watch.js:candidateReason, samma kod som bevakningen).
//   B = textsortering i lib/lotscout.js (ingen värdering, inga larm).
// Körs bara med funktionsflaggan LOT_SCOUT = "1". Inga extra sökningar eller detaljanrop:
// bara söksvaret som bevakningen redan hämtat. Fel här får aldrig störa bevakningen –
// scoutPoll fångar allt och har en tidsgräns.
//
// Lagring (tabellen scout_hits): annons-id, annonsform, pris/bud, orsakskoder och din märkning.
// Ingen rubrik, text eller bild. En rad per annons; en ny pollning skriver bara när pris,
// bud eller klassning ändrats (ingen dubblett, inga nya larm).
import { PRICE_MEANING, SCOUT_VERSION, classify, inControlSample, priceInfo } from "../../lib/lotscout.js";
import { WATCH_NICHES, candidateReason } from "./watch.js";

export const scoutEnabled = (env) => String(env?.LOT_SCOUT ?? "") === "1";
export const SCOUT_TIMEOUT_MS = 5000;
export const CONTROL_PERCENT = 5;
const MEM_MAX = 5000;
// Skrivspärrar: eget tak per dygn (skydd mot loopar) och samma dygnsbudget som data.js
// (DAILY_WRITE_BUDGET, kontrolleras högst var 10:e minut). Når någon av dem pausas
// skrivningen till nästa dygn (UTC); bevakningen påverkas aldrig.
export const SCOUT_DAILY_MAX = 5000;
const BUDGET_CHECK_MS = 10 * 60 * 1000;

const pick = (obj, key) => obj?.[key] ?? obj?.[key[0].toUpperCase() + key.slice(1)];

// En sökträff → en rad (inga texter sparas).
export function scoutRow(item, { niches = WATCH_NICHES } = {}) {
  const id = Number(pick(item, "id"));
  if (!Number.isSafeInteger(id) || id <= 0) return null;
  const a = candidateReason(item, niches);
  const b = classify(item);
  const p = priceInfo(item);
  const end = pick(item, "endDate");
  return {
    id,
    end_at: typeof end === "string" ? end : null,
    format: p.format,
    price_kind: p.price_kind,
    price: p.price,
    buy_now: p.buy_now,
    bids: p.bids,
    a_hit: a.ok ? 1 : 0,
    a_reason: a.reason,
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
    control: inControlSample(id, CONTROL_PERCENT) ? 1 : 0,
    version: SCOUT_VERSION,
  };
}

const COLS = ["id", "first_seen", "changed_at", "end_at", "format", "price_kind", "price", "buy_now", "bids", "a_hit", "a_reason", "b_group", "b_reasons", "horses", "riders", "accessories", "figures", "parts", "unspecified", "ambiguous", "model_numbers", "control", "version"];
const UPDATE = COLS.filter((c) => !["id", "first_seen", "control"].includes(c));
// Skriver bara när något ändrats (D1 räknar inga rader för en uppdatering som inte görs).
const UPSERT =
  `INSERT INTO scout_hits (${COLS.join(", ")}) VALUES (${COLS.map((_, i) => `?${i + 1}`).join(", ")}) ` +
  `ON CONFLICT(id) DO UPDATE SET ${UPDATE.map((c) => `${c} = excluded.${c}`).join(", ")} ` +
  `WHERE ${["price", "price_kind", "buy_now", "bids", "format", "b_group", "b_reasons", "a_hit", "a_reason", "version", "end_at"].map((c) => `scout_hits.${c} IS NOT excluded.${c}`).join(" OR ")}`;

const signature = (r) => [r.price, r.price_kind, r.buy_now, r.bids, r.format, r.b_group, r.b_reasons, r.a_hit, r.a_reason, r.version, r.end_at].join("|");

// Skriver sidans träffar. mem = id → signatur (i minnet), så att oförändrade annonser
// inte ens skickas till databasen.
export async function recordPage(db, items, { now = Date.now(), mem = new Map(), niches = WATCH_NICHES, overflow = false } = {}) {
  const iso = new Date(now).toISOString();
  const stmts = [];
  const pending = [];
  for (const item of items ?? []) {
    const row = scoutRow(item, { niches });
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

// Anropas av bevakningen med söksvaret, före urvalsfiltren. Läser items och seen men
// ändrar dem aldrig. Kastar aldrig. state: { mem, stats } (i bevakningens minne).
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
    const r = await withTimeout(recordPage(env.DB, list, { now, mem: state.mem, overflow }), timeoutMs);
    state.written += r.sent;
    stats.sent += r.sent;
    stats.last_poll = new Date(now).toISOString();
  } catch (err) {
    stats.errors++;
    stats.last_error = { at: new Date(now).toISOString(), message: String(err?.message ?? err).slice(0, 200) };
  }
  return stats;
}

// ---------- Data-API (/data/scout) ----------
export const SCOUT_OPS = ["scout_status", "scout_list", "scout_label", "scout_report"];
// Granskningsfrågan: "Är detta ett parti du skulle vilja köpa till rätt pris?"
// Relevant / Irrelevant / Osäker. Databaskoderna är oförändrade (rakna, ointressant, oklar);
// de nya namnen tas emot som alias.
const LABELS = ["rakna", "ointressant", "oklar"];
export const LABEL_ALIASES = { relevant: "rakna", irrelevant: "ointressant", osaker: "oklar", "osäker": "oklar" };
const B_SELECTED = "b_group IN ('parti','oklart')";

// Systemets bedömning visas först när du märkt raden (blind granskning).
function reviewRow(r) {
  const base = { id: r.id, url: `https://www.tradera.com/item/${r.id}`, first_seen: r.first_seen, end_at: r.end_at, format: r.format, price_kind: r.price_kind, price_meaning: PRICE_MEANING[r.price_kind] ?? null, price: r.price, buy_now: r.buy_now, bids: r.bids, label: r.label ?? null };
  if (!r.label) return base;
  return {
    ...base,
    labeled_at: r.labeled_at,
    control: Boolean(r.control), // kontrollurvalet syns också först efter märkningen
    a_hit: Boolean(r.a_hit),
    a_reason: r.a_reason,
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

export async function scout(env, body = {}, now = Date.now()) {
  const db = env.DB;
  const op = body.op ?? "scout_status";
  if (!SCOUT_OPS.includes(op)) throw new Error("Okänd åtgärd för försöket");
  const enabled = scoutEnabled(env);

  if (op === "scout_status") {
    const { results } = await db.prepare(
      `SELECT COUNT(*) AS hits, SUM(a_hit) AS a, SUM(CASE WHEN ${B_SELECTED} THEN 1 ELSE 0 END) AS b,
        SUM(CASE WHEN label IS NULL AND (a_hit = 1 OR ${B_SELECTED} OR control = 1) THEN 1 ELSE 0 END) AS to_review,
        MIN(first_seen) AS since, MAX(changed_at) AS last FROM scout_hits`,
    ).all();
    const r = results[0] ?? {};
    return { enabled, hits: r.hits ?? 0, a: r.a ?? 0, b: r.b ?? 0, to_review: r.to_review ?? 0, since: r.since ?? null, last: r.last ?? null };
  }

  if (op === "scout_list") {
    // Granskningslistan: A:s och B:s urval plus kontrollurvalet. En sida i taget (högst 200)
    // med markör, så att äldre omärkta annonser aldrig blir liggande vid stort inflöde:
    // order "oldest" börjar med de äldsta, "newest" (standard) med de nyaste.
    const limit = Math.min(Math.max(Number(body.limit) || 60, 1), 200);
    const where = body.filter === "labeled" ? "label IS NOT NULL" : body.filter === "open" || !body.filter ? "label IS NULL" : "1 = 1";
    const oldest = body.order === "oldest";
    const scope = `(a_hit = 1 OR ${B_SELECTED} OR control = 1) AND ${where}`;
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
