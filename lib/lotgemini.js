// Gemini i Snabbvärdera (docs/SNABBVARDERA.md): anropets innehåll, kontrollen av svaret och kostnaden.
// Ren logik, delas av Vercel (anropet) och workern (budgeten och kontrollen).
import { PROMPT, PROMPT_VERSION } from "./geminiprompt.js";
import { QUICK_COUNTS } from "../public/lotcalc.js";

export { PROMPT_VERSION };
export const MODEL = "gemini-3.5-flash-lite";
export const SCHEMA_VERSION = 1;
const PREP_VERSION = 1; // hur telefonen förbereder bilderna (GEMINI i public/quick.js)
export const TIMEOUT_MS = 60_000;

// ---------- Kostnaden ----------
// Allt i miljondels kronor (ukr). Priset per miljon token i dollar är också miljondels dollar per token.
export const PRICE = { input: 0.3, output: 2.5 }; // ai.google.dev/gemini-api/docs/pricing
export const SEK_PER_USD = 11; // högt räknat, så att taket nås för tidigt snarare än för sent
export const DEFAULT_CAP_UKR = 50_000_000; // 50 kr per månad. Du ändrar taket i Drift.
export const CAP_KR = [1, 500]; // så lågt och högt går taket att ställa
const MAX_OUTPUT_TOKENS = 4096; // även modellens resonemang ingår
const IMAGE_TOKENS = 1250; // 1 120 per bild vid hög upplösning, plus marginal

const price = (input, output) => Math.ceil((input * PRICE.input + output * PRICE.output) * SEK_PER_USD);
// Högsta kostnaden för ett anrop. Svensk text har fler än två tecken per token.
export const reserveFor = (images) => price(Math.ceil((PROMPT.length + JSON.stringify(SCHEMA).length + 1000) / 2) + images * IMAGE_TOKENS, MAX_OUTPUT_TOKENS);

// Verklig kostnad. null = Google uppgav ingen förbrukning.
export function costOf(usage) {
  const n = (v) => (Number.isInteger(v) && v >= 0 ? v : 0);
  if (!(usage?.promptTokenCount > 0)) return { cost_ukr: null, tokens_in: null, tokens_out: null, tokens_thought: null };
  const t = { tokens_in: n(usage.promptTokenCount), tokens_out: n(usage.candidatesTokenCount), tokens_thought: n(usage.thoughtsTokenCount) };
  return { cost_ukr: price(t.tokens_in, t.tokens_out + t.tokens_thought), ...t };
}

// ---------- Schemat ----------
const FLAGS = {
  heavy_occlusion: "Många figurer skymmer varandra.",
  cropped_edge: "Figurer är avskurna i bildkanten.",
  lying_or_sitting_rider: "Lösa ryttare som ligger eller sitter har räknats som ryttare.",
  small_accessories_only: "Bilderna visar mest smådelar.",
  screenshot_border: "Bilden har kvar delar av en skärmdump.",
  uncertain_foal: "Osäkert om någon häst är ett föl. Den räknas som häst.",
  uncertain_rider: "Osäkert om någon människa är en ryttare.",
  possible_duplicate: "Samma figur kan synas på flera bilder. Antalet är försiktigt räknat.",
  poor_image_quality: "Bilden är otydlig.",
  mixed_brands: "Det kan finnas andra märken än Schleich.",
  multiple_views: "Bilderna visar samma parti från flera håll.",
  separate_groups: "Bilderna visar skilda grupper.",
};
const COUNTS = ["horses", "foals", "riders", "people", "other"];
const LEVEL = { high: "hog", medium: "medel", low: "lag" };
const object = (properties) => ({ type: "object", additionalProperties: false, required: Object.keys(properties), properties });
export const SCHEMA = object({
  counts: object(Object.fromEntries(COUNTS.map((k) => [k, { type: "integer", minimum: 0 }]))),
  confidence: { type: "string", enum: ["low", "medium", "high"] },
  notes: { type: "array", items: { type: "string" } },
  flags: { type: "array", items: { type: "string", enum: Object.keys(FLAGS) } },
});

// ---------- Anropet ----------
const GROUPING = {
  samma: "Användaren anger att bilderna visar samma parti från olika håll. En figur som syns på flera bilder räknas en gång.",
  olika: "Användaren anger uttryckligen att bilderna visar separata grupper. Summera grupperna.",
};
const CONFIG = { responseMimeType: "application/json", responseJsonSchema: SCHEMA, maxOutputTokens: MAX_OUTPUT_TOKENS, mediaResolution: "MEDIA_RESOLUTION_HIGH" };

// images = base64 (JPEG) eller { mime, data }, i ordning. Alla går i samma anrop, så att modellen ser hela partiet.
export const requestFor = (images, mode) => ({
  systemInstruction: { parts: [{ text: PROMPT }] },
  contents: [{
    role: "user",
    parts: [
      ...images.flatMap((data, i) => [{ text: `Bild ${i + 1} av ${images.length}:` }, { inline_data: typeof data === "string" ? { mime_type: "image/jpeg", data } : { mime_type: data.mime, data: data.data } }]),
      { text: images.length > 1 ? `${GROUPING[mode]} Inventera hela partiet.` : "Inventera partiet på bilden." },
    ],
  }],
  generationConfig: CONFIG,
});

// Allt utom bilderna som kan ändra svaret. Ingår i cachens nyckel.
export const variant = (mode) => JSON.stringify([MODEL, PROMPT_VERSION, SCHEMA_VERSION, PREP_VERSION, GROUPING[mode], CONFIG]);

// ---------- Svaret ----------
// Det som behövs ur Googles svar.
export const answerOf = (data) => {
  const c = data?.candidates?.[0];
  return {
    text: (c?.content?.parts ?? []).filter((p) => !p.thought).map((p) => p.text ?? "").join("").slice(0, 20_000),
    finish: c?.finishReason ?? null, blocked: data?.promptFeedback?.blockReason ?? null, model_version: data?.modelVersion ?? null, usage: data?.usageMetadata ?? null,
  };
};

const isObject = (x) => x !== null && typeof x === "object" && !Array.isArray(x);
function exact(x, keys, name) {
  if (!isObject(x)) throw new Error(`${name} saknas`);
  for (const k of keys) if (!Object.hasOwn(x, k)) throw new Error(`${name === "svaret" ? "" : `${name}.`}${k} saknas`);
  if (Object.keys(x).length !== keys.length) throw new Error(`okända fält i ${name}`);
}

// Kontrollerar hela svaret mot schemat. Ett fel kastas: det blir aldrig noll figurer.
export function readAnswer({ text, finish, blocked } = {}) {
  if (blocked) throw new Error("Google spärrade bilderna");
  if (finish === "MAX_TOKENS") throw new Error("svaret blev för långt och klipptes av");
  if (finish !== "STOP") throw new Error("modellen gav inget färdigt svar");
  let x;
  try {
    x = JSON.parse(text);
  } catch {
    throw new Error("svaret är inte JSON");
  }
  exact(x, ["counts", "confidence", "notes", "flags"], "svaret");
  exact(x.counts, COUNTS, "counts");
  for (const k of COUNTS) if (!Number.isInteger(x.counts[k]) || x.counts[k] < 0 || x.counts[k] > 500) throw new Error(`orimligt antal i counts.${k}`);
  if (!Object.hasOwn(LEVEL, x.confidence)) throw new Error("okänd säkerhet");
  if (!Array.isArray(x.notes) || !x.notes.every((n) => typeof n === "string")) throw new Error("notes är inte en lista med text");
  if (!Array.isArray(x.flags) || !x.flags.every((f) => Object.hasOwn(FLAGS, f))) throw new Error("okänd flagga");
  const notes = x.notes.map((n) => n.replace(/\s+/g, " ").trim().slice(0, 300)).filter(Boolean).slice(0, 12);
  return { counts: Object.fromEntries(COUNTS.map((k) => [k, x.counts[k]])), confidence: x.confidence, notes, flags: [...new Set(x.flags)] };
}

// Det kontrollerade svaret → samma form som assess() i quicklot.js.
export function assessGemini({ counts, confidence, notes, flags }, images) {
  const { other, ...rest } = counts;
  const found = { ...rest, unknown: other };
  const none = QUICK_COUNTS.every((k) => found[k] === 0);
  return {
    counts: found, level: none ? null : LEVEL[confidence], models: [], images: { read: images, of: images }, notes,
    warnings: [...(none ? ["Gemini hittade inga figurer på bilderna."] : []), ...flags.map((f) => FLAGS[f])],
  };
}

// ---------- Vad som får skickas ----------
// En brytare per marknadsplats i Drift. Tradera är av från början.
export const AD_SOURCES = { tradera: "Tradera", vinted: "Vinted", blocket: "Blocket" };

// Länken väger tyngst: en annons från Tradera är det även om du valt en annan plattform.
export function adSource({ platform, url }) {
  const host = url ? new URL(url).hostname : "";
  return Object.keys(AD_SOURCES).find((s) => new RegExp(`(^|\\.)${s}\\.`, "i").test(host)) ?? (Object.hasOwn(AD_SOURCES, platform ?? "") ? platform : null);
}

// allowed = { tradera, vinted, blocket } från Drift. Är källan okänd ska du ha bekräftat den. Svarar med källan.
export function mayAnalyse(input, confirmed, allowed = {}) {
  const source = adSource(input);
  if (source && allowed[source] !== true) throw new Error(`Gemini är avstängt för bilder från ${AD_SOURCES[source]}. Det ändras i Drift.`);
  if (source) return source;
  if (input.platform === "annat" && confirmed !== true) throw new Error("Bekräfta att bilderna inte kommer från Tradera och får skickas till Google.");
  return null;
}
