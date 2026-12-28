// Snabbvärdera med Gemini, på Vercel där nyckeln finns: reservera kostnaden → ett anrop → bokför svaret.
// Workern (worker/src/gemini.js) äger budgeten, spärrarna och kontrollen av svaret.
import { createHash } from "node:crypto";
import { geminiConfigured, generate } from "./gemini.js";
import { MODEL, TIMEOUT_MS, answerOf, requestFor, variant } from "./lotgemini.js";
import { geminiCall } from "./purchases.js";
import { MAX_QUICK_IMAGES, MODES } from "./quicklot.js";

const IMAGE = /^data:image\/jpeg;base64,([A-Za-z0-9+/]+=*)$/;
const sha = (s) => createHash("sha256").update(s).digest("hex");

function reason(err) {
  if (!err.status) return "Gemini svarade inte i tid";
  if (err.status === 429) return "Geminis kvot eller Googles kostnadstak är nått";
  if (err.status === 401 || err.status === 403) return "Google nekade nyckeln";
  return `Gemini gav fel ${err.status}`;
}

export async function quickGemini(body, { call = geminiCall, ask = generate, configured = geminiConfigured, clock = Date.now } = {}) {
  if (!configured()) throw new Error("GEMINI_API_KEY saknas i Vercel");
  const { id, mode, input, images: urls } = body;
  if (!MODES.includes(mode)) throw new Error("Välj om bilderna visar samma parti eller olika grupper");
  if (!Array.isArray(urls) || !urls.length || urls.length > MAX_QUICK_IMAGES) throw new Error(`Välj mellan 1 och ${MAX_QUICK_IMAGES} bilder`);
  const images = urls.map((u) => {
    const m = IMAGE.exec(u);
    if (!m) throw new Error("Bilden saknas eller är inte en JPEG");
    return m[1];
  });
  return analyseImages({ id, mode, images, key: [variant(mode)], reserve: { input, confirm: body.confirm, fresh: body.fresh } }, { call, ask, clock });
}

// Den enda vägen till Gemini för bilder av partier: reservera → ett anrop → bokför. Delas med lib/adgemini.js.
export async function analyseImages({ id, mode, images, key, reserve }, { call = geminiCall, ask = generate, clock = Date.now } = {}) {
  const hash = sha([...key, ...images.map((i) => sha(i.data ?? i))].join("\n"));
  const r = await call({ ...reserve, op: "quick_gemini_reserve", id, mode, count: images.length, key: hash });
  if (r.agent) return { id, agent: r.agent };

  const t0 = clock();
  let outcome;
  try {
    outcome = { answer: answerOf(await ask(MODEL, requestFor(images, mode), TIMEOUT_MS)) };
  } catch (err) {
    // Ett felsvar från Google kostar inget. Uteblev svaret vet vi inte, och då räknas reservationen.
    outcome = { error: reason(err), free: Boolean(err.status) };
  }
  const done = await call({ op: "quick_gemini_settle", id, ms: clock() - t0, ...outcome });
  if (!done.agent) throw new Error(`${done.error}. Inga antal är registrerade.`);
  return { id, agent: done.agent };
}
