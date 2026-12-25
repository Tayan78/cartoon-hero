// Försiktig kalkyl för ett parti (docs/ANALYSKO.md): läser antal och modellnummer ur annonstexten
// och räknar vinst med dina schabloner. Ren logik utan nät, databas och AI. Alla belopp i öre.
import { readText } from "./lotscout.js";
import { assessPrice, toSwedish } from "./external/assess.js";
import { DEFAULT_VALUES, maxPrices, valuate } from "../public/lotcalc.js";

export const ANALYSIS_VERSION = 1; // höj när antalen läses på ett nytt sätt: nyare annonser analyseras då om

const PERCENT = new Set(["sale_fee_percent", "risk_percent", "buyer_fee_percent"]);

// Ändrar bara kända fält. Ogiltiga värden stoppas i stället för att tyst bli något annat.
export function mergeValues(saved = {}, change = {}) {
  const out = { ...DEFAULT_VALUES };
  for (const k of Object.keys(out)) if (Number.isFinite(saved?.[k])) out[k] = saved[k];
  for (const [k, v] of Object.entries(change ?? {})) {
    if (!Object.hasOwn(DEFAULT_VALUES, k)) throw new Error(`Okänt värde: ${k}`);
    const [min, max] = PERCENT.has(k) ? [0, 100] : k === "model_min_sales" ? [3, 50] : [0, 5000];
    if (typeof v !== "number" || !Number.isFinite(v) || v < min || v > max || (k === "model_min_sales" && !Number.isInteger(v))) throw new Error(`${k} ska vara ett tal mellan ${min} och ${max}`);
    out[k] = v;
  }
  return out;
}

// ---------- Texten ----------
// Ord som slutar på "häst" utan att vara en Schleich-häst.
const NOT_HORSE = /(?<!\p{L})(flod|sjö|gung|käpp)häst(ar|en|arna)?(?!\p{L})/gu;
// Människor som inte är ryttare. Läses som "personer", så att antalet inte hamnar på hästarna.
const PEOPLE = /(?<!\p{L})(folk|(stall)?(flicka|flickor|tjej|tjejer|pojke|pojkar|kille|killar|personal)|bonde|bönder|bondmora|bondmoror|(häst|djur)?skötar(e|en|na)|veterinär(er|en|erna)?|ridlärare|hovslagare|cowboys?|indian(er)?|riddare|soldat(er)?|hevosenhoitaj\p{L}*)(?!\p{L})/gu;
const PART_OF = /(?<!\p{L})(varav|därav|inkl|inklusive)(?!\p{L})/u;
const KEYS = ["horses", "foals", "riders"];

function countsOf(text) {
  const r = readText(toSwedish(text).replace(NOT_HORSE, "djur").replace(PEOPLE, "personer"));
  let horses = r.adults;
  // "10 hästar varav 3 föl": fölen ingår i antalet.
  if (horses != null && r.foals != null && PART_OF.test(r.norm)) horses = Math.max(0, horses - r.foals);
  const known = [horses, r.foals, r.riders, r.people].reduce((s, n) => s + (n ?? 0), 0);
  const loose = Math.max(r.counts.figures ?? 0, r.counts.unspecified ?? 0);
  return {
    counts: { horses, foals: r.foals, riders: r.riders, people: r.people, accessories: r.counts.accessories, unknown: loose > known ? loose - known : null },
    models: r.model_numbers,
  };
}

// Rubriken går före beskrivningen, som ofta nämner annat än det som säljs. null = okänt antal.
export function readLot({ title = "", description = "" } = {}) {
  const t = countsOf(title ?? "");
  const d = countsOf(description ?? "");
  const has = (x) => KEYS.some((k) => x.counts[k] != null);
  const src = has(t) || !has(d) ? t : d;
  // "100 kr/st", "säljs styckvis": priset gäller kanske inte hela partiet.
  const p = assessPrice({ title });
  const price_unclear = p.basis === "unit" || p.reasons.includes("prisgrund_oklar") || assessPrice({ title: description }).basis === "unit";
  return { price_unclear, counts: src.counts, basis: has(src) ? (src === t ? "rubrik" : "beskrivning") : null, model_numbers: [...new Set([...t.models, ...d.models])].slice(0, 60) };
}

// ---------- Kalkylen ----------
// Själva formeln: public/lotcalc.js.
export { DEFAULT_VALUES, maxPrices, valuate };
const ore = (kr) => Math.round(kr * 100);

// Får kalkylen någon gång ligga till grund för en automatisk köpnotis? Aldrig vid låg eller okänd
// säkerhet, aldrig på ett bud och aldrig på en manuell snabbvärdering. Inga sådana notiser finns än; den som bygger dem ska fråga här.
export const mayNotify = (estimate, level) => estimate?.status === "klar" && !estimate.manual && !estimate.preliminary && estimate.profit_ore > 0 && ["hog", "medel", "manuell"].includes(level);

// ---------- Dina rättelser ----------
export const CORRECTED = ["horses", "foals", "riders", "people"];

// Alla fyra antalen måste anges, så att ett tomt fält aldrig tyst blir noll.
export function readCorrection(counts) {
  const out = {};
  for (const k of CORRECTED) {
    const n = counts?.[k];
    if (!Number.isInteger(n) || n < 0 || n > 500) throw new Error("Antalen ska vara heltal mellan 0 och 500");
    out[k] = n;
  }
  return out;
}

// Systemet mot dig. rows = [{ source, counts, agent: { counts, level, profit_ore }, profit_ore }]
// Rätt = hästar och föl tillsammans stämmer på en när eller 10 %. För hög vinst = mer än en häst för mycket.
export function evaluate(rows, { horse = DEFAULT_VALUES.horse } = {}) {
  const herd = (c) => (c?.horses ?? 0) + (c?.foals ?? 0);
  const group = (list) => {
    const priced = list.filter((r) => r.agent.profit_ore != null && r.profit_ore != null);
    // Systemet lovade vinst men du fann inget av värde: också en för hög vinst.
    const empty = list.filter((r) => r.agent.profit_ore != null && r.profit_ore == null);
    const high = priced.filter((r) => r.agent.profit_ore - r.profit_ore > ore(horse)).length + empty.length;
    const off = list.map((r) => Math.abs(herd(r.agent.counts) - herd(r.counts)));
    return {
      n: list.length,
      exact: list.filter((r) => CORRECTED.every((k) => (r.agent.counts?.[k] ?? 0) === r.counts[k])).length,
      close: list.filter((r, i) => off[i] <= Math.max(1, herd(r.counts) * 0.1)).length,
      riders: list.filter((r) => (r.agent.counts?.riders ?? 0) === r.counts.riders).length,
      priced: priced.length + empty.length,
      too_high: high,
    };
  };
  const by = (f) => Object.fromEntries([...new Set(rows.map(f))].sort().map((k) => [k, group(rows.filter((r) => f(r) === k))]));
  return { ...group(rows), by_source: by((r) => r.source), by_level: by((r) => r.agent.level ?? "saknas") };
}
