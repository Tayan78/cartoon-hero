// Kalkylen för ett parti. EN motor: servern (lib/lotvalue.js) och Snabbvärdera i telefonen räknar med
// samma fil, så att en ändring räknas om direkt och alltid ger samma svar. Ren logik. Alla belopp i öre.

// Traderas köparskydd (från Traderas supportsida): 2 kr + 5 % av varans pris
// (frakten räknas inte), max 499 kr.
export const BUYER_PROTECTION = { fixed: 2, percent: 5, max: 499 };
export const buyerFee = (order, f = BUYER_PROTECTION) => (order > 0 ? Math.round(Math.min(f.max, f.fixed + (order * f.percent) / 100)) : 0);
// Här betalar du säljaren direkt, utan köparskydd.
const NO_FEE = new Set(["facebook", "loppis", "privat", "annat"]);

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

// ---------- Kalkylen ----------
const ore = (kr) => Math.round(kr * 100);

// En grupp: n figurer, varav några kan ha ett eget modellpris. Nämns fler modeller än antalet
// figurer räknas de billigaste.
function groupLine(group, n, numbers, base, prices, min) {
  const own = numbers.map((m) => (prices[m]?.n >= min ? { model: m, ore: ore(prices[m].p25) } : { model: m, ore: ore(base) })).sort((a, b) => a.ore - b.ore).slice(0, n);
  const by_model = own.filter((o) => prices[o.model]?.n >= min).length;
  return { group, count: n, by_model, value_ore: own.reduce((s, o) => s + o.ore, 0) + (n - own.length) * ore(base) };
}

// Köparskyddet i öre för ett visst pris. fee_ore = ditt eget belopp. Utan källa vet vi inte.
function buyerFeeOf(ad, values, price_ore) {
  if (ad.fee_ore != null) return { ore: ad.fee_ore, assumed: false };
  if (ad.incl_fee_ore >= price_ore) return { ore: ad.incl_fee_ore - price_ore, assumed: false };
  if (ad.source === "tradera") return { ore: ore(buyerFee(price_ore / 100)), assumed: false };
  if (NO_FEE.has(ad.source)) return { ore: 0, assumed: ad.source === "annat" };
  return { ore: Math.round((price_ore * values.buyer_fee_percent) / 100), assumed: true };
}

// lot = { counts, price_unclear, extra_ore, models: [{ number, group: horse|foal|rider|person|other }] }
// ad  = { source, price_ore, price_kind, price_basis, incl_fee_ore, fee_ore, shipping_ore, manual }
// prices = { modellnummer: { n, p25 } }
// manual = snabbvärderingen: priset är frivilligt och kalkylen kan aldrig ge en notis.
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
  if (![c.horses, c.foals, c.riders].some((n) => n > 0) && !(lot.extra_ore > 0)) return { status: "antal_saknas" };
  if (lot.price_unclear || ad.price_basis === "unit") return { status: "prisgrund_oklar" };
  if (!(ad.price_ore > 0) && !ad.manual) return { status: "pris_saknas" };

  const min = values.model_min_sales;
  const lines = [
    groupLine("horse", c.horses ?? 0, horse, values.horse, prices, min),
    groupLine("foal", c.foals ?? 0, foal, values.foal, prices, min),
    groupLine("rider", c.riders ?? 0, rider, values.rider, prices, min),
    groupLine("person", c.people ?? 0, [], values.person, prices, min), // alltid schablonen, aldrig modellpris
    groupLine("unknown", c.unknown ?? 0, [], values.unknown, prices, min),
    groupLine("accessory", c.accessories ?? 0, [], values.accessory, prices, min),
  ].filter((l) => l.count > 0);
  if (lot.extra_ore > 0) lines.push({ group: "extra", count: 1, by_model: 0, value_ore: lot.extra_ore }); // ditt eget värde
  const revenue = lines.reduce((s, l) => s + l.value_ore, 0);
  const assumed = [];
  const feePercent = sale_fee_percent ?? (assumed.push("forsaljningsavgift"), values.sale_fee_percent);
  const sale_fee = Math.round((revenue * feePercent) / 100);
  const risk = Math.round((revenue * values.risk_percent) / 100);
  if (ad.price_ore == null && ad.manual) {
    const shipping = ad.shipping_ore ?? (assumed.push("frakt"), ore(values.shipping));
    return { status: "utan_pris", manual: true, lines, revenue_ore: revenue, sale_fee_ore: sale_fee, risk_ore: risk, shipping_ore: shipping, assumed };
  }
  const fee = buyerFeeOf(ad, values, ad.price_ore);
  if (fee.assumed) assumed.push("koparskydd");
  const buyer_fee = fee.ore;
  const shipping = ad.shipping_ore ?? (assumed.push("frakt"), ore(values.shipping));
  const cost = ad.price_ore + buyer_fee + shipping;
  const profit = revenue - sale_fee - risk - cost;
  return {
    status: "klar",
    // Ett bud eller utrop är inte slutpriset: vinsten gäller bara om du får köpa för det beloppet.
    preliminary: ["bud", "utrop"].includes(ad.price_kind),
    lines, revenue_ore: revenue, sale_fee_ore: sale_fee, risk_ore: risk,
    price_ore: ad.price_ore, buyer_fee_ore: buyer_fee, shipping_ore: shipping, cost_ore: cost,
    profit_ore: profit, roi_percent: cost > 0 ? Math.round((profit / cost) * 100) : null, assumed,
    ...(ad.manual ? { manual: true } : {}),
  };
}

// Högsta inköpspris i hela kronor som ändå ger minst roi procent. null = inte ens gratis räcker,
// eftersom frakten är för dyr. Söker i stället för att räkna baklänges: köparskyddet har tak och avrundas.
export const TARGET_ROI = [50, 100, 150, 200];
export function maxPrices(estimate, ad, { values = DEFAULT_VALUES, targets = TARGET_ROI } = {}) {
  if (!estimate || estimate.revenue_ore == null) return [];
  const net = estimate.revenue_ore - estimate.sale_fee_ore - estimate.risk_ore;
  const at = { ...ad, incl_fee_ore: null }; // annonsens avgift gäller bara annonsens pris
  const costs = (kr) => ore(kr) + buyerFeeOf(at, values, ore(kr)).ore + estimate.shipping_ore;
  return targets.map((roi) => {
    const fits = (kr) => costs(kr) * (100 + roi) <= net * 100;
    if (!fits(0)) return { roi, price: null };
    let lo = 0;
    let hi = Math.ceil(net / 100) + 1;
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if (fits(mid)) lo = mid;
      else hi = mid;
    }
    return { roi, price: lo };
  });
}

// ---------- Snabbvärdera ----------
export const QUICK_COUNTS = ["horses", "foals", "riders", "people", "unknown"];

// Dina uppgifter → samma form som en annons. Hämtar du på plats är frakten noll.
export const quickAd = ({ platform, price_ore = null, fee_ore = null, shipping_ore = null, pickup = false } = {}) => ({
  source: platform || "annat", manual: true, price_kind: "fast", price_basis: "lot", price_ore, fee_ore, shipping_ore: pickup ? 0 : shipping_ore,
});

// lot = { counts, extra_ore, input } → kalkylen och maxbuden.
export function quickValue({ counts, extra_ore = 0, input }, values) {
  const ad = quickAd(input);
  const estimate = valuate({ counts, extra_ore }, ad, { values });
  return { estimate, max: maxPrices(estimate, ad, { values }) };
}
