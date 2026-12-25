// Snabbvärdera (docs/SNABBVARDERA.md): från bildernas antal till ett förslag, och kontrollen av det du
// skriver in. Räkningen görs i public/lotcalc.js, reglerna för bilder i lib/lotvision.js. Ren logik.
import { MAX_FIGURES, combineImages, mergeVision } from "./lotvision.js";
import { evaluate, valuate } from "./lotvalue.js";
import { QUICK_COUNTS, quickAd } from "../public/lotcalc.js";
import { GROUPS, MAX_EDITS } from "../public/marks.js";

export const PLATFORMS = ["facebook", "tradera", "blocket", "vinted", "loppis", "privat", "annat"];
export const MODES = ["samma", "olika"];
export const MAX_QUICK_IMAGES = 10;

const EMPTY = { horses: 0, foals: 0, riders: 0, people: 0, other: 0 };
const NO_TEXT = { counts: { horses: null, foals: null, riders: null, people: null, accessories: null, unknown: null }, models: [] };
const herd = (c) => c.horses + c.foals;

// images = [{ counts, figures, models, size, boxes } | { error } | null], i bildernas ordning. null = inte läst än.
// samma = ett parti från olika håll: bilden med flest figurer gäller. olika = skilda grupper: summan.
export function assess(images, mode) {
  const read = images.filter((i) => i?.counts);
  const failed = images.filter((i) => i && !i.counts).length;
  const warnings = [];
  if (!read.length) return { counts: { horses: 0, foals: 0, riders: 0, people: 0, unknown: 0 }, level: null, models: [], images: { read: 0, of: images.length }, warnings: ["Ingen bild kunde läsas. Fyll i antalen själv."] };
  const sum = mode === "olika";
  const seen = sum ? read.reduce((a, i) => Object.fromEntries(Object.keys(EMPTY).map((k) => [k, a[k] + i.counts[k]])), EMPTY) : combineImages(read.map((i) => i.counts));
  // Vid summering avgör den osäkraste bilden.
  const levels = (sum ? read.map((i) => i.counts) : [seen]).map((c) => mergeVision(NO_TEXT, c).level);
  let level = levels.includes("lag") ? "lag" : levels.includes("medel") ? "medel" : null;
  const full = read.some((i) => i.figures >= MAX_FIGURES);
  if (level && (full || (sum && failed))) level = "lag";

  if (!level) warnings.push("Inga hästar, föl eller ryttare hittades på bilderna.");
  if (failed) warnings.push(`${failed} av ${images.length} bilder kunde inte läsas${sum ? " och är inte med i summan" : ""}.`);
  if (full) warnings.push(`Högst ${MAX_FIGURES} figurer räknas per bild. Dela upp partiet på flera bilder.`);
  const herds = read.map((i) => herd(i.counts));
  if (!sum && Math.max(...herds) - Math.min(...herds) > 2) warnings.push(`Bilderna visar olika många hästar (${Math.min(...herds)} till ${Math.max(...herds)}). Bilden med flest gäller. Är det olika grupper? Välj summera.`);
  if (sum && read.length > 1) warnings.push("Bilderna summeras. En figur som syns på flera bilder räknas flera gånger.");
  if (seen.people > 0) warnings.push("Människor som inte sitter på en häst räknas som övriga människor. Flytta dem till Ryttare om de är ryttare.");
  if (seen.other > 0) warnings.push("Övriga figurer räknas som 0 kr.");

  const models = new Map();
  for (const i of read) {
    for (const m of i.models ?? []) {
      const old = models.get(m.number);
      models.set(m.number, { number: m.number, group: m.group, count: old ? (sum ? old.count + m.count : Math.max(old.count, m.count)) : m.count, score: Math.max(old?.score ?? 0, m.score) });
    }
  }
  return {
    counts: { horses: seen.horses, foals: seen.foals, riders: seen.riders, people: seen.people, unknown: seen.other },
    level, warnings, models: [...models.values()].sort((a, b) => b.score - a.score).slice(0, 20), images: { read: read.length, of: images.length },
    ...(read.some((i) => i.boxes) ? marked(images, sum ? null : seen) : {}),
  };
}

// Figurerna med plats och ett id som gäller så länge värderingen finns, och bilden som räknas (null = alla).
function marked(images, best) {
  const same = (c) => Object.keys(EMPTY).every((k) => c[k] === best[k]);
  return {
    basis: best && images.findIndex((i) => i?.counts && same(i.counts)),
    sizes: images.map((i) => i?.size ?? null),
    figures: images.flatMap((im, i) => (im?.boxes ?? []).map((b, n) => ({ id: `${i}.${n + 1}`, i, ...b }))),
  };
}

// ---------- Det du skriver ----------
const text = (v, max) => String(v ?? "").replace(/\s+/g, " ").trim().slice(0, max) || null;
function amount(v, name) {
  if (v == null) return null;
  if (!Number.isInteger(v) || v < 0 || v > 10_000_000) throw new Error(`${name} ska vara mellan 0 och 100 000 kr`);
  return v;
}

export function readInput(x = {}) {
  const platform = x.platform || "annat";
  if (!PLATFORMS.includes(platform)) throw new Error("Okänd plattform");
  let url = text(x.url, 500);
  if (url) {
    try {
      if (!["http:", "https:"].includes(new URL(url).protocol)) throw new Error();
    } catch {
      throw new Error("Länken ska börja med https://");
    }
  }
  return { platform, url, pickup: x.pickup === true, price_ore: amount(x.price_ore, "Inköpspriset"), shipping_ore: amount(x.shipping_ore, "Frakten"), fee_ore: amount(x.fee_ore, "Köparskyddet") };
}

export function readQuickCounts(counts) {
  const out = {};
  for (const k of QUICK_COUNTS) {
    const n = counts?.[k];
    if (!Number.isInteger(n) || n < 0 || n > 500) throw new Error("Antalen ska vara heltal mellan 0 och 500");
    out[k] = n;
  }
  return out;
}

// Dina rättelser på bilden. Modell, pris och referensbild per figur kan sparas men används inte än.
export function readMarks(x, agent) {
  if (!x || !agent?.figures) return null;
  const known = new Set(agent.figures.map((f) => f.id));
  const image = (i) => Number.isInteger(i) && Boolean(agent.sizes[i]);
  const bad = () => new Error("Rättelserna på bilden går inte att läsa");
  if (!Array.isArray(x.edits) || x.edits.length > MAX_EDITS || !Array.isArray(x.reviewed) || !x.reviewed.every(image)) throw bad();
  if (x.basis != null && (agent.basis == null || !image(x.basis))) throw bad();
  const seen = new Set();
  const edits = x.edits.map((e) => {
    const m = /^(\d{1,2})\.(\d{1,3})$/.exec(e?.id);
    if (!m || seen.has(e.id) || !(e.g === null || Object.hasOwn(GROUPS, e.g))) throw bad();
    seen.add(e.id);
    const out = { id: e.id, g: e.g };
    if (!known.has(e.id)) {
      const b = e.b;
      if (!image(Number(m[1])) || !Array.isArray(b) || b.length !== 4 || !b.every((v) => typeof v === "number" && v >= 0 && v <= 1) || b[0] >= b[2] || b[1] >= b[3]) throw bad();
      out.b = b;
    }
    if (e.model != null) out.model = text(e.model, 20);
    if (e.price_ore != null) out.price_ore = amount(e.price_ore, "Figurens pris");
    if (e.ref != null) out.ref = text(e.ref, 100);
    return out;
  });
  return { basis: x.basis ?? null, reviewed: [...new Set(x.reviewed)], edits };
}

export function readMine(x, agent) {
  const marks = readMarks(x.marks, agent);
  return { ...(marks ? { marks } : {}), input: readInput(x.input), counts: readQuickCounts(x.counts), extra_ore: amount(x.extra_ore ?? 0, "Eget värde"), extra_note: text(x.extra_note, 100), checked: x.checked === true };
}

// Systemet mot dig, för de sparade värderingar där du kontrollerat antalen. Samma mått som för annonserna,
// men redovisat för sig. Vinsterna jämförs med samma pris och utan ditt eget tillägg.
export function evaluateQuick(lots, values) {
  const rows = lots.filter((l) => l.mine?.checked && l.agent?.images?.read > 0).map(({ agent, mine }) => {
    const profit = (counts) => valuate({ counts }, quickAd(mine.input), { values: agent.values }).profit_ore ?? null;
    return { source: mine.input.platform, counts: mine.counts, profit_ore: profit(mine.counts), agent: { counts: agent.counts, level: agent.level, profit_ore: profit(agent.counts) } };
  });
  return evaluate(rows, values);
}
