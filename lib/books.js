// Verksamheten: årets resultat och en jämförelse av skatten som enskild firma och
// som aktiebolag. Vägledning, inte skatterådgivning. Kontrollera alltid mot
// Skatteverket; siffrorna för kommande år är preliminära.
//
// Källor: SCB (kommunalskatt 2027, Hylte 33,85 %), Skatteverket (egenavgifter 28,97 %,
// schablonavdrag 25 %, momsbefrielse upp till 120 000 kr, vinstmarginalbeskattning
// för begagnade varor, lager till 97 % av anskaffningsvärdet), bolagsskatt 20,6 %,
// utdelning inom gränsbeloppet 20 %. Brytpunkten för statlig skatt 2027 är en prognos.
export const TAX = {
  2026: { kommunalskatt: 0.3385, egenavgifter: 0.2897, brytpunkt: 660400, statlig: 0.2, bolagsskatt: 0.206, utdelning: 0.2, moms_grans: 120000, vmb: 0.2, lager_avdrag: 0.03, ab_fasta: 12000, prel: false },
  2027: { kommunalskatt: 0.3385, egenavgifter: 0.2897, brytpunkt: 677800, statlig: 0.2, bolagsskatt: 0.206, utdelning: 0.2, moms_grans: 120000, vmb: 0.2, lager_avdrag: 0.03, ab_fasta: 12000, prel: true },
};
export const taxFor = (year) => TAX[year] ?? TAX[Math.max(...Object.keys(TAX).map(Number).filter((y) => y <= year))] ?? TAX[2027];

const r = Math.round;
const month = (d) => Number(String(d).slice(5, 7));

// Ett år: snittkostnad per figur (startlager + årets inköp), kostnad för sålda figurer,
// lagret vid årets slut och resultatet per månad. Privata försäljningar räknas inte.
export function bookYear({ year, opening = { value: 0, item_count: 0 }, purchases = [], expenses = [], sales = [] }) {
  const known = purchases.filter((p) => Number(p.item_count) > 0);
  const knownCost = known.reduce((s, p) => s + (Number(p.total_cost) || 0), 0);
  const knownCount = known.reduce((s, p) => s + Number(p.item_count), 0);
  const missing = purchases.filter((p) => !(Number(p.item_count) > 0) && Number(p.total_cost) > 0);
  const missingCost = missing.reduce((s, p) => s + Number(p.total_cost), 0);
  const baseCount = (Number(opening.item_count) || 0) + knownCount;
  const baseValue = (Number(opening.value) || 0) + knownCost;
  const baseAvg = baseCount ? baseValue / baseCount : 0;
  // Inköp utan antal: räknas som lika många figurer som pengarna räcker till i snitt.
  const estCount = baseAvg ? missingCost / baseAvg : 0;
  const totalCount = baseCount + estCount;
  const avg = totalCount ? (baseValue + missingCost) / totalCount : 0;

  // En försäljning med item_cost (kr) är kopplad till exemplar i lagret med känd kostnad:
  // då räknas exemplarens egen kostnad. Övriga räknas till snittkostnaden.
  // Reservdelar (part) utan kopplad kostnad räknas aldrig till figurernas snitt: tio
  // staketdelar är inte tio hästar. De visas som "Behöver matchas" (kostnad ej avstämd).
  const months = Array.from({ length: 12 }, (_, i) => ({ month: i + 1, sales: 0, fees: 0, sold: 0, purchases: 0, expenses: 0, exact_sold: 0, exact_cogs: 0, exact_net: 0, parts_unmatched: 0, parts_unmatched_sales: 0 }));
  for (const s of sales) {
    if (Number(s.private)) continue;
    const m = months[month(s.sold_at) - 1];
    if (!m) continue;
    const n = Number(s.item_count) || 1;
    m.sales += Number(s.price) || 0;
    m.fees += Number(s.fee) || 0;
    if (s.part && s.item_cost == null) {
      m.parts_unmatched += 1;
      m.parts_unmatched_sales += Number(s.price) || 0;
      continue;
    }
    m.sold += n;
    if (s.item_cost != null && Number.isFinite(Number(s.item_cost))) {
      m.exact_sold += n;
      m.exact_cogs += Number(s.item_cost);
      m.exact_net += (Number(s.price) || 0) - (Number(s.fee) || 0);
    }
  }
  for (const p of purchases) if (months[month(p.bought_at) - 1]) months[month(p.bought_at) - 1].purchases += Number(p.total_cost) || 0;
  for (const e of expenses) if (months[month(e.spent_at) - 1]) months[month(e.spent_at) - 1].expenses += Number(e.amount) || 0;

  const t = { sales: 0, fees: 0, sold: 0, purchases: 0, expenses: 0, exact_sold: 0, exact_cogs: 0, exact_net: 0, parts_unmatched: 0, parts_unmatched_sales: 0 };
  for (const m of months) {
    for (const k of Object.keys(t)) t[k] += m[k];
    m.exact_cogs = r(m.exact_cogs);
    m.cogs = r(m.exact_cogs + (m.sold - m.exact_sold) * avg);
    m.result = m.sales - m.fees - m.cogs - m.expenses;
    m.cash = m.sales - m.fees - m.purchases - m.expenses;
  }
  t.exact_cogs = r(t.exact_cogs);
  // Snittdelen kan inte bli större än det som finns kvar i lagret efter de kopplade.
  const avgSold = Math.min(t.sold - t.exact_sold, Math.max(0, totalCount - t.exact_sold));
  const cogs = r(t.exact_cogs + avgSold * avg);
  const closingCount = Math.max(0, r(totalCount - t.sold));
  // Utgående lager = allt som fanns att sälja minus det som sålts, så att kronorna går jämnt ut.
  const closingValue = closingCount ? Math.max(0, r(baseValue + missingCost - cogs)) : 0;
  return {
    year,
    opening: { value: Number(opening.value) || 0, item_count: Number(opening.item_count) || 0 },
    avg_cost: r(avg),
    bought_count: r(knownCount + estCount),
    missing_count: missing.length,
    ...t,
    cogs,
    result: t.sales - t.fees - cogs - t.expenses,
    closing: { item_count: closingCount, value: closingValue },
    // Realiserat täckningsbidrag för de kopplade: pris − avgift − exemplarens kostnad.
    contribution: t.exact_sold ? t.exact_net - t.exact_cogs : null,
    cost_coverage: t.sold ? Math.round((1000 * t.exact_sold) / t.sold) / 10 : null,
    oversold: t.sold > totalCount,
    months,
  };
}

// Skatt som enskild firma vid ett överskott T (efter moms och lageravdrag).
// Egenavgifterna är själva avdragsgilla: i längden blir de T × sats / (1 + sats),
// det som schablonavdraget på 25 % närmar sig. Lönen styr bara statlig skatt.
export function efTax(T, p, salary = 0) {
  if (T <= 0) return { egenavgifter: 0, skatt: 0, total: 0, net: T };
  const egen = T >= 1000 ? r((T * p.egenavgifter) / (1 + p.egenavgifter)) : 0;
  const income = T - egen;
  const statlig = p.statlig * (Math.max(0, salary + income - p.brytpunkt) - Math.max(0, salary - p.brytpunkt));
  const skatt = r(income * p.kommunalskatt + statlig);
  return { egenavgifter: egen, skatt, total: egen + skatt, net: T - egen - skatt };
}

// Skatt som aktiebolag utan lön: bolagsskatt, sedan utdelning inom gränsbeloppet.
export function abTax(T, p, fasta = p.ab_fasta) {
  const vinst = T - fasta;
  if (vinst <= 0) return { fasta, bolagsskatt: 0, utdelningsskatt: 0, total: fasta, net: vinst };
  const bolagsskatt = r(vinst * p.bolagsskatt);
  const utdelningsskatt = r((vinst - bolagsskatt) * p.utdelning);
  return { fasta, bolagsskatt, utdelningsskatt, total: fasta + bolagsskatt + utdelningsskatt, net: vinst - bolagsskatt - utdelningsskatt };
}

// Lägsta överskott där aktiebolaget ger mer kvar i fickan än enskild firma.
export function abBreakEven(p, salary = 0, fasta = p.ab_fasta) {
  let lo = 0;
  let hi = 3_000_000;
  if (abTax(hi, p, fasta).net <= efTax(hi, p, salary).net) return null;
  while (hi - lo > 100) {
    const mid = (lo + hi) / 2;
    if (abTax(mid, p, fasta).net > efTax(mid, p, salary).net) hi = mid;
    else lo = mid;
  }
  return r(hi / 100) * 100;
}

// Jämförelsen för ett år. first = första bokföringsåret (lagret tas då upp till fullt värde).
export function taxCompare(y, { salary = 0, fasta, first = true } = {}) {
  const p = taxFor(y.year);
  const ab_fasta = Number.isFinite(Number(fasta)) && fasta !== "" && fasta != null ? Number(fasta) : p.ab_fasta;
  const sal = Number(salary) || 0;
  // Moms: ingen under gränsen, annars vinstmarginalbeskattning (20 % av marginalen inkl. moms).
  const momsplikt = y.sales > p.moms_grans;
  const moms = momsplikt ? r(Math.max(0, y.sales - y.cogs) * p.vmb) : 0;
  // Lagret får tas upp till 97 %: avdrag 3 % av ökningen (första året hela lagret).
  const lager_avdrag = r(p.lager_avdrag * (y.closing.value - (first ? 0 : y.opening.value)));
  const T = y.result - moms - lager_avdrag;
  const ef = efTax(T, p, sal);
  const ab = abTax(T, p, ab_fasta);
  const warnings = [];
  if (!momsplikt && y.sales > p.moms_grans * 0.8) warnings.push(`Försäljningen närmar sig momsgränsen (${p.moms_grans.toLocaleString("sv-SE")} kr per år). Över den blir det moms på marginalen.`);
  if (momsplikt) warnings.push("Över momsgränsen: moms på vinstmarginalen (begagnade varor) är med i siffrorna.");
  if (sal && sal + T - ef.egenavgifter > p.brytpunkt - 50000) warnings.push(`Lön och överskott är nära eller över brytpunkten (${p.brytpunkt.toLocaleString("sv-SE")} kr): då tillkommer 20 % statlig skatt.`);
  if (!sal) warnings.push("Ingen lön angiven: räknat som att lön plus överskott ligger under brytpunkten.");
  if (p.prel) warnings.push(`Skattesatserna för ${y.year} är delvis preliminära.`);
  return { params: { ...p, ab_fasta }, salary: sal, momsplikt, moms, lager_avdrag, overskott: T, ef, ab, better: ab.net > ef.net ? "ab" : "ef", break_even: abBreakEven(p, sal, ab_fasta), warnings };
}
