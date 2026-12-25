// Försiktig kalkyl för ett parti (docs/ANALYSKO.md): läser antal och modellnummer ur annonstexten
// och räknar vinst med dina schabloner. Ren logik utan nät, databas och AI. Alla belopp i öre.
import { readText } from "./lotscout.js";
import { assessPrice, toSwedish } from "./external/assess.js";
import { buyerFee } from "./lots.js";

export const ANALYSIS_VERSION = 1; // höj när antalen läses på ett nytt sätt: nyare annonser analyseras då om

// Startvärden. Du ändrar dem i Drift; de sparas i analysis_settings.
export const DEFAULT_VALUES = {
  horse: 45, // kr per vuxen häst
  rider: 75, // bara figurer som säkert är ryttare
  person: 0, // övriga människor: bönder, skötare, stallpersonal, riddare …
  foal: 25,
  unknown: 0, // djur, okända figurer och delar
  accessory: 0,
  shipping: 99, // när annonsen inte anger frakt
  sale_fee_percent: 10, // när den verkliga avgiften saknas
  risk_percent: 15, // av uppskattat försäljningsvärde
  buyer_fee_percent: 7, // köparskydd när källan inte anger det (Blocket)
  model_min_sales: 3, // färre sålda än så: gruppens pris gäller
};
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
const ore = (kr) => Math.round(kr * 100);

// En grupp: n figurer, varav några kan ha ett eget modellpris. Nämns fler modeller än antalet
// figurer räknas de billigaste.
function groupLine(group, n, numbers, base, prices, min) {
  const own = numbers.map((m) => (prices[m]?.n >= min ? { model: m, ore: ore(prices[m].p25) } : { model: m, ore: ore(base) })).sort((a, b) => a.ore - b.ore).slice(0, n);
  const by_model = own.filter((o) => prices[o.model]?.n >= min).length;
  return { group, count: n, by_model, value_ore: own.reduce((s, o) => s + o.ore, 0) + (n - own.length) * ore(base) };
}

// lot = { counts, price_unclear, models: [{ number, group: horse|foal|rider|person|other }] }
// ad  = { source, price_ore, price_kind, price_basis, incl_fee_ore, shipping_ore }
// prices = { modellnummer: { n, p25 } }
export function valuate(lot, ad, { values = DEFAULT_VALUES, prices = {}, sale_fee_percent = null } = {}) {
  const c = { ...lot.counts };
  const of = (g) => [...new Set((lot.models ?? []).filter((m) => m.group === g).map((m) => m.number))];
  const horse = of("horse");
  const foal = of("foal");
  const rider = of("rider");
  const person = of("person");
  // Ett föl med känt nummer ingår i antalet hästar om texten inte räknar föl för sig.
  if (c.foals == null && foal.length) {
    c.foals = c.horses == null ? foal.length : Math.min(foal.length, c.horses);
    if (c.horses != null) c.horses -= c.foals;
  }
  c.horses ??= horse.length || null;
  // En ryttare med känt nummer ingår i antalet människor om texten inte räknar ryttare för sig.
  if (c.riders == null && rider.length) {
    c.riders = rider.length;
    if (c.people != null) c.people = Math.max(0, c.people - c.riders);
  }
  c.people ??= person.length || null;
  if (![c.horses, c.foals, c.riders].some((n) => n > 0)) return { status: "antal_saknas" };
  if (lot.price_unclear || ad.price_basis === "unit") return { status: "prisgrund_oklar" };
  if (!(ad.price_ore > 0)) return { status: "pris_saknas" };

  const min = values.model_min_sales;
  const lines = [
    groupLine("horse", c.horses ?? 0, horse, values.horse, prices, min),
    groupLine("foal", c.foals ?? 0, foal, values.foal, prices, min),
    groupLine("rider", c.riders ?? 0, rider, values.rider, prices, min),
    groupLine("person", c.people ?? 0, [], values.person, prices, min), // alltid schablonen, aldrig modellpris
    groupLine("unknown", c.unknown ?? 0, [], values.unknown, prices, min),
    groupLine("accessory", c.accessories ?? 0, [], values.accessory, prices, min),
  ].filter((l) => l.count > 0);
  const revenue = lines.reduce((s, l) => s + l.value_ore, 0);
  const assumed = [];
  const feePercent = sale_fee_percent ?? (assumed.push("forsaljningsavgift"), values.sale_fee_percent);
  const sale_fee = Math.round((revenue * feePercent) / 100);
  const risk = Math.round((revenue * values.risk_percent) / 100);
  let buyer_fee;
  if (ad.incl_fee_ore >= ad.price_ore) buyer_fee = ad.incl_fee_ore - ad.price_ore;
  else if (ad.source === "tradera") buyer_fee = ore(buyerFee(ad.price_ore / 100));
  else {
    assumed.push("koparskydd");
    buyer_fee = Math.round((ad.price_ore * values.buyer_fee_percent) / 100);
  }
  const shipping = ad.shipping_ore ?? (assumed.push("frakt"), ore(values.shipping));
  const cost = ad.price_ore + buyer_fee + shipping;
  const profit = revenue - sale_fee - risk - cost;
  return {
    status: "klar",
    // Ett bud eller utrop är inte slutpriset: vinsten gäller bara om du får köpa för det beloppet.
    preliminary: ["bud", "utrop"].includes(ad.price_kind),
    lines, revenue_ore: revenue, sale_fee_ore: sale_fee, risk_ore: risk,
    price_ore: ad.price_ore, buyer_fee_ore: buyer_fee, shipping_ore: shipping, cost_ore: cost,
    profit_ore: profit, roi_percent: Math.round((profit / cost) * 100), assumed,
  };
}

// Får kalkylen någon gång ligga till grund för en automatisk köpnotis? Aldrig vid låg eller okänd
// säkerhet, och aldrig på ett bud. Inga sådana notiser finns än; den som bygger dem ska fråga här.
export const mayNotify = (estimate, level) => estimate?.status === "klar" && !estimate.preliminary && estimate.profit_ore > 0 && ["hog", "medel", "manuell"].includes(level);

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
