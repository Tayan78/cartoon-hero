// Gemini i Snabbvärdera och på annonskorten: på/av, brytarna per marknadsplats, kostnadstaket, cachen och bokföringen (docs/SNABBVARDERA.md).
// Själva anropet görs på Vercel (lib/quickgemini.js), där nyckeln finns.
import { AD_SOURCES, CAP_KR, MODEL, PROMPT_VERSION, SCHEMA_VERSION, TIMEOUT_MS, costOf, readAnswer, reserveFor } from "../../lib/lotgemini.js";

const iso = (t) => new Date(t).toISOString();
const month = (t) => iso(t).slice(0, 7);
const LOST_MS = TIMEOUT_MS + 60_000; // efter så lång tid kommer inget svar
const rows = async (stmt) => (await stmt.all()).results;
const SPENT = "(SELECT COALESCE(SUM(COALESCE(cost_ukr, reserved_ukr)), 0) FROM gemini_runs WHERE month = ?3)";

export async function geminiStatus(db, now) {
  const [r] = await rows(db.prepare(`SELECT (SELECT json_object('enabled', gemini, 'tradera', gemini_tradera, 'vinted', gemini_vinted, 'blocket', gemini_blocket, 'cap', gemini_cap_ukr) FROM analysis_settings WHERE id = 1) AS settings,
      COALESCE(SUM(COALESCE(cost_ukr, reserved_ukr)), 0) AS spent, COALESCE(SUM(status <> 'cache'), 0) AS runs, COALESCE(SUM(status = 'fel'), 0) AS failed
    FROM gemini_runs WHERE month = ?1`).bind(month(now)));
  const s = JSON.parse(r.settings ?? "{}");
  const cap = s.cap ?? 0;
  return {
    enabled: s.enabled === 1, sources: Object.fromEntries(Object.keys(AD_SOURCES).map((k) => [k, s[k] === 1])), model: MODEL, prompt_version: PROMPT_VERSION, month: month(now),
    spent_ukr: r.spent, cap_ukr: cap, cap_kr: CAP_KR, full: r.spent + reserveFor(1) > cap, runs: r.runs, failed: r.failed,
  };
}

// change = { gemini, gemini_sources: { tradera, vinted, blocket }, gemini_cap_kr }. Allt kontrolleras innan något sparas.
export async function setGemini(db, { gemini, gemini_sources, gemini_cap_kr }, now) {
  const set = {};
  const flag = (column, v, name) => {
    if (typeof v !== "boolean") throw new Error(`${name} ska vara sant eller falskt`);
    set[column] = v ? 1 : 0;
  };
  if (gemini != null) flag("gemini", gemini, "gemini");
  for (const [k, v] of Object.entries(gemini_sources ?? {})) {
    if (!Object.hasOwn(AD_SOURCES, k)) throw new Error("Okänd marknadsplats");
    flag(`gemini_${k}`, v, AD_SOURCES[k]);
  }
  if (gemini_cap_kr != null) {
    if (!Number.isInteger(gemini_cap_kr) || gemini_cap_kr < CAP_KR[0] || gemini_cap_kr > CAP_KR[1]) throw new Error(`Taket ska vara hela kronor mellan ${CAP_KR.join(" och ")}`);
    set.gemini_cap_ukr = gemini_cap_kr * 1_000_000;
  }
  const columns = Object.keys(set);
  if (columns.length) await db.prepare(`UPDATE analysis_settings SET ${columns.map((c, i) => `${c} = ?${i + 2}`).join(", ")}, updated_at = ?1 WHERE id = 1`).bind(iso(now), ...columns.map((c) => set[c])).run();
}

export async function runOf(db, id) {
  const [r] = await rows(db.prepare("SELECT * FROM gemini_runs WHERE id = ?1").bind(id));
  return r ? { ...r, result: r.result ? JSON.parse(r.result) : null } : null;
}

// Ett tidigare kontrollerat svar på exakt samma fråga kostar inget.
export async function fromCache(db, { id, mode, count, key, ad = null }, now) {
  const [r] = await rows(db.prepare(`INSERT INTO gemini_runs (id, created_at, month, status, cache_key, mode, images, model, model_version, prompt_version, schema_version, reserved_ukr, cost_ukr, ms, result, ad_key)
    SELECT ?1, ?2, ?3, 'cache', cache_key, ?5, ?6, model, model_version, prompt_version, schema_version, 0, 0, ms, result, ?7
      FROM gemini_runs WHERE cache_key = ?4 AND status = 'klar' ORDER BY created_at DESC LIMIT 1
    ON CONFLICT(id) DO NOTHING RETURNING id`).bind(id, iso(now), month(now), key, mode, count, ad));
  return r ? runOf(db, id) : null;
}

// Reserverar högsta kostnaden. Taket, brytarna, dubbeltrycket och om annonsen redan är analyserad prövas i samma sats som skriver raden,
// så att samtidiga anrop aldrig tillsammans kan gå över.
export async function reserve(db, { id, mode, count, key, source = null, ad = null, fresh = false }, now) {
  const [r] = await rows(db.prepare(`INSERT INTO gemini_runs (id, created_at, month, status, cache_key, mode, images, model, prompt_version, schema_version, reserved_ukr, ad_key)
    SELECT ?1, ?2, ?3, 'pagar', ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?13
     WHERE EXISTS (SELECT 1 FROM analysis_settings WHERE id = 1 AND gemini = 1 AND ${SPENT} + ?10 <= gemini_cap_ukr
         AND CASE ?11 WHEN 'tradera' THEN gemini_tradera WHEN 'vinted' THEN gemini_vinted WHEN 'blocket' THEN gemini_blocket ELSE 1 END = 1)
       AND NOT EXISTS (SELECT 1 FROM gemini_runs WHERE cache_key = ?4 AND status = 'pagar' AND created_at > ?12)
       AND NOT EXISTS (SELECT 1 FROM gemini_runs WHERE ad_key = ?13 AND ((status = 'pagar' AND created_at > ?12) OR (status IN ('klar', 'cache') AND ?14 = 0)))
    ON CONFLICT(id) DO NOTHING RETURNING id`)
    .bind(id, iso(now), month(now), key, mode, count, MODEL, PROMPT_VERSION, SCHEMA_VERSION, reserveFor(count), source, iso(now - LOST_MS), ad, fresh ? 1 : 0));
  if (r) return;
  const s = await geminiStatus(db, now);
  if (!s.enabled) throw new Error("Gemini är avstängd. Slå på den i Drift.");
  if (source && !s.sources[source]) throw new Error(`Gemini är avstängt för bilder från ${AD_SOURCES[source]}. Det ändras i Drift.`);
  if (s.spent_ukr + reserveFor(count) > s.cap_ukr) throw new Error("Månadens kostnadstak för Gemini är nått. Taket ändras i Drift.");
  throw new Error(ad ? "Annonsen är redan analyserad eller analyseras just nu" : "Samma bilder analyseras redan");
}

// Bokför svaret, en enda gång. Ett ogiltigt svar kostar men ger aldrig några antal.
export async function settle(db, { id, ms, answer, error, free }) {
  const cost = answer ? costOf(answer.usage) : { cost_ukr: free === true ? 0 : null, tokens_in: null, tokens_out: null, tokens_thought: null };
  let result = null;
  let fault = answer ? null : String(error || "Gemini svarade inte").slice(0, 200);
  if (answer) {
    try {
      result = readAnswer(answer);
    } catch (err) {
      fault = `Geminis svar gick inte att använda: ${err.message}`;
    }
  }
  await db.prepare(`UPDATE gemini_runs SET status = ?2, cost_ukr = ?3, tokens_in = ?4, tokens_out = ?5, tokens_thought = ?6, ms = ?7, result = ?8, error = ?9, model_version = ?10 WHERE id = ?1 AND status = 'pagar'`)
    .bind(id, result ? "klar" : "fel", cost.cost_ukr, cost.tokens_in, cost.tokens_out, cost.tokens_thought, Number.isFinite(ms) ? Math.round(ms) : null, result && JSON.stringify(result), fault, answer?.model_version ? String(answer.model_version).slice(0, 80) : null)
    .run();
  const run = await runOf(db, id);
  if (!run) throw new Error("Analysen saknas");
  return run;
}

// Utkast du inte sparat raderas efter ett dygn. En klar analys av en annons ligger kvar, så att den aldrig betalas två gånger.
export const dropDrafts = (db, now) => db.prepare("DELETE FROM quick_lots WHERE saved = 0 AND created_at < ?1 AND (ad_key IS NULL OR agent IS NULL)").bind(iso(now - 24 * 3600_000));

// Telefonen tappade svaret: finns det ännu? Kastar om analysen misslyckats eller aldrig blev klar.
export async function pending(db, id, now) {
  const run = await runOf(db, id);
  if (!run) throw new Error("Analysen avbröts. Försök igen.");
  if (run.status === "fel") throw new Error(`${run.error}. Inga antal är registrerade.`);
  if (now - Date.parse(run.created_at) > LOST_MS) throw new Error("Analysen avbröts. Försök igen.");
  return { done: false };
}
