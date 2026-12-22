// Leveransen från insamlaren till workern: en körning delas i numrerade delar med samma
// run_id. Körningen räknas först när alla delar har kommit fram.
import { SCHEMA_VERSION, isoTime, normalizeCard } from "./contract.js";
import { validRun } from "./compare.js";

export const MAX_CARDS = 150;
export const MAX_BYTES = 256 * 1024;
export const MAX_PARTS = 4;
const HEAD = ["schema_version", "source", "search_id", "filter_version", "run_id", "observed_at", "complete", "error", "interval_s"];
const FIELDS = [...HEAD, "part", "parts", "stats", "cards"];

export function toBatches(run) {
  const parts = Math.max(1, Math.ceil(run.cards.length / MAX_CARDS));
  if (parts > MAX_PARTS) throw new Error(`Högst ${MAX_PARTS * MAX_CARDS} kort per körning`);
  const head = { schema_version: SCHEMA_VERSION };
  for (const k of HEAD) if (run[k] != null) head[k] = run[k];
  return Array.from({ length: parts }, (_, i) => ({ ...head, part: i + 1, parts, stats: run.stats ?? {}, cards: run.cards.slice(i * MAX_CARDS, (i + 1) * MAX_CARDS) }));
}

// Kontrollerar en del. Okända fält avvisas, och korten går genom samma kontroll som allt annat.
export function checkBatch(b, now) {
  if (!b || typeof b !== "object" || Array.isArray(b)) throw new Error("Leveransen är inte ett objekt");
  if (Object.keys(b).some((k) => !FIELDS.includes(k))) throw new Error("Okänt fält i leveransen");
  if (b.schema_version !== SCHEMA_VERSION) throw new Error("Fel version av formatet");
  validRun(b, now);
  if (b.cards.length > MAX_CARDS) throw new Error(`Högst ${MAX_CARDS} kort per del`);
  if (!Number.isInteger(b.parts) || b.parts < 1 || b.parts > MAX_PARTS || !Number.isInteger(b.part) || b.part < 1 || b.part > b.parts) throw new Error("Fel delnummer");
  if (typeof b.complete !== "boolean") throw new Error("complete saknas");
  if (b.error != null && !/^[\w:]{1,60}$/.test(b.error)) throw new Error("Ogiltig felkod");
  if (b.interval_s != null && !(Number.isInteger(b.interval_s) && b.interval_s >= 30 && b.interval_s <= 86400)) throw new Error("Ogiltigt intervall");
  const stats = {};
  for (const [k, v] of Object.entries(b.stats ?? {})) if (/^\w{1,30}$/.test(k) && Number.isSafeInteger(v) && Object.keys(stats).length < 20) stats[k] = v;
  const cards = b.cards.map((c) => normalizeCard(c));
  if (cards.some((c) => c.source !== b.source)) throw new Error("Kort från fel källa");
  return { ...b, observed_at: isoTime(b.observed_at, "observed_at"), stats, cards };
}

// Delarna → en körning, eller null om någon saknas.
export function joinBatches(list) {
  const sorted = [...list].sort((a, b) => a.part - b.part);
  const first = sorted[0];
  if (!first || sorted.length < first.parts) return null;
  if (sorted.some((b, i) => b.part !== i + 1 || HEAD.some((k) => b[k] !== first[k]) || b.parts !== first.parts)) throw new Error("Delarna hör inte ihop");
  const { part, parts, ...run } = first;
  return { ...run, cards: sorted.flatMap((b) => b.cards) };
}
