// Gemini i Snabbvärdera: på/av, kostnadstaket, cachen och bokföringen (docs/SNABBVARDERA.md).
// Själva anropet görs på Vercel (lib/quickgemini.js), där nyckeln finns.
import { MODEL, MONTHLY_CAP_UKR, PROMPT_VERSION, SCHEMA_VERSION, TIMEOUT_MS, costOf, readAnswer, reserveFor } from "../../lib/lotgemini.js";

const iso = (t) => new Date(t).toISOString();
const month = (t) => iso(t).slice(0, 7);
const LOST_MS = TIMEOUT_MS + 60_000; // efter så lång tid kommer inget svar
const rows = async (stmt) => (await stmt.all()).results;
const SPENT = "(SELECT COALESCE(SUM(COALESCE(cost_ukr, reserved_ukr)), 0) FROM gemini_runs WHERE month = ?3)";

export async function geminiStatus(db, now) {
  const [r] = await rows(db.prepare(`SELECT (SELECT gemini FROM analysis_settings WHERE id = 1) AS enabled,
      COALESCE(SUM(COALESCE(cost_ukr, reserved_ukr)), 0) AS spent, COALESCE(SUM(status <> 'cache'), 0) AS runs, COALESCE(SUM(status = 'fel'), 0) AS failed
    FROM gemini_runs WHERE month = ?1`).bind(month(now)));
  return { enabled: r.enabled === 1, model: MODEL, prompt_version: PROMPT_VERSION, month: month(now), spent_ukr: r.spent, cap_ukr: MONTHLY_CAP_UKR, full: r.spent + reserveFor(1) > MONTHLY_CAP_UKR, runs: r.runs, failed: r.failed };
}

export const setGemini = (db, on, now) => db.prepare("UPDATE analysis_settings SET gemini = ?1, updated_at = ?2 WHERE id = 1").bind(on ? 1 : 0, iso(now)).run();

export async function runOf(db, id) {
  const [r] = await rows(db.prepare("SELECT * FROM gemini_runs WHERE id = ?1").bind(id));
  return r ? { ...r, result: r.result ? JSON.parse(r.result) : null } : null;
}

// Ett tidigare kontrollerat svar på exakt samma fråga kostar inget.
export async function fromCache(db, { id, mode, count, key }, now) {
  const [r] = await rows(db.prepare(`INSERT INTO gemini_runs (id, created_at, month, status, cache_key, mode, images, model, model_version, prompt_version, schema_version, reserved_ukr, cost_ukr, ms, result)
    SELECT ?1, ?2, ?3, 'cache', cache_key, ?5, ?6, model, model_version, prompt_version, schema_version, 0, 0, ms, result
      FROM gemini_runs WHERE cache_key = ?4 AND status = 'klar' ORDER BY created_at DESC LIMIT 1
    ON CONFLICT(id) DO NOTHING RETURNING id`).bind(id, iso(now), month(now), key, mode, count));
  return r ? runOf(db, id) : null;
}

// Reserverar högsta kostnaden. Taket, på/av och dubbeltrycket prövas i samma sats som skriver raden,
// så att samtidiga anrop aldrig tillsammans kan gå över.
export async function reserve(db, { id, mode, count, key }, now) {
  const [r] = await rows(db.prepare(`INSERT INTO gemini_runs (id, created_at, month, status, cache_key, mode, images, model, prompt_version, schema_version, reserved_ukr)
    SELECT ?1, ?2, ?3, 'pagar', ?4, ?5, ?6, ?7, ?8, ?9, ?10
     WHERE (SELECT gemini FROM analysis_settings WHERE id = 1) = 1 AND ${SPENT} + ?10 <= ?11
       AND NOT EXISTS (SELECT 1 FROM gemini_runs WHERE cache_key = ?4 AND status = 'pagar' AND created_at > ?12)
    ON CONFLICT(id) DO NOTHING RETURNING id`)
    .bind(id, iso(now), month(now), key, mode, count, MODEL, PROMPT_VERSION, SCHEMA_VERSION, reserveFor(count), MONTHLY_CAP_UKR, iso(now - LOST_MS)));
  if (r) return;
  const s = await geminiStatus(db, now);
  if (!s.enabled) throw new Error("Gemini är avstängd. Slå på den i Drift.");
  if (s.spent_ukr + reserveFor(count) > MONTHLY_CAP_UKR) throw new Error("Månadens kostnadstak för Gemini är nått. Använd Lokal bildanalys.");
  throw new Error("Samma bilder analyseras redan");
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

// Telefonen tappade svaret: finns det ännu? Kastar om analysen misslyckats eller aldrig blev klar.
export async function pending(db, id, now) {
  const run = await runOf(db, id);
  if (!run) throw new Error("Analysen avbröts. Försök igen.");
  if (run.status === "fel") throw new Error(`${run.error}. Inga antal är registrerade.`);
  if (now - Date.parse(run.created_at) > LOST_MS) throw new Error("Analysen avbröts. Försök igen.");
  return { done: false };
}
