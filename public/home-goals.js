// Försäljningsmål och plan hittills (Hem). Ren logik utan DOM, delas av appen och testerna.
//
// Månadsplan hittills = månadsmål × dagens nummer / antal dagar i månaden.
// Årsplan hittills    = tidigare hela månaders mål + månadsplan hittills.
// Allt räknas i kronor utan avrundning; avrundning sker först vid presentation.
// Datum tolkas i Europe/Stockholm.

export const TZ = "Europe/Stockholm";
// Redigerbart startförslag för 2027 (summerar till 100 000 kr). Skrivs aldrig över sparade mål.
export const DEFAULT_2027 = [6000, 6000, 7000, 7000, 7000, 6000, 6000, 7000, 8000, 10000, 14000, 16000];
export const MONTHS = ["januari", "februari", "mars", "april", "maj", "juni", "juli", "augusti", "september", "oktober", "november", "december"];

// { year, month (1–12), day } för ett ögonblick i svensk tid.
export function sthlmParts(date = new Date()) {
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(date).map((x) => [x.type, x.value]));
  return { year: Number(p.year), month: Number(p.month), day: Number(p.day) };
}
export const daysIn = (year, month) => new Date(Date.UTC(year, month, 0)).getUTCDate();

// Mål för ett år: sparade månader, annars startförslaget för 2027, annars inget.
export function goalsFor(year, saved) {
  const months = Array.isArray(saved?.months) && saved.months.length === 12 ? saved.months.map((v) => Math.max(0, Number(v) || 0)) : year === 2027 ? [...DEFAULT_2027] : null;
  if (!months) return null;
  const total = months.reduce((a, b) => a + b, 0);
  return { year, months, total, saved: Boolean(saved?.months), proposal: !saved?.months };
}

// Validering vid redigering: tolv icke-negativa belopp som summerar till årsmålet.
export function validateGoals(months, yearTotal) {
  if (!Array.isArray(months) || months.length !== 12) return "Ange ett mål för varje månad";
  if (months.some((v) => !Number.isFinite(Number(v)) || Number(v) < 0)) return "Målen måste vara 0 kr eller mer";
  const sum = months.reduce((a, b) => a + Number(b), 0);
  if (yearTotal != null && Math.round(sum) !== Math.round(Number(yearTotal))) return `Månaderna summerar till ${fmtKr(sum)}, årsmålet är ${fmtKr(yearTotal)}`;
  return null;
}

// Läget mot plan. actual = { month, year } i kronor.
export function progress(goals, actual, { year, month, day }) {
  const out = { month: { actual: actual.month ?? 0 }, year: { actual: actual.year ?? 0 } };
  if (!goals || goals.year !== year) return out;
  const mGoal = goals.months[month - 1];
  const yGoal = goals.total;
  const mPlan = mGoal ? (mGoal * day) / daysIn(year, month) : 0;
  const yPlan = goals.months.slice(0, month - 1).reduce((a, b) => a + b, 0) + mPlan;
  if (mGoal > 0) Object.assign(out.month, side(out.month.actual, mGoal, mPlan));
  if (yGoal > 0) Object.assign(out.year, side(out.year.actual, yGoal, yPlan));
  return out;
}
function side(actual, goal, plan) {
  return {
    goal,
    plan,
    pct: (100 * actual) / goal, // faktisk procent, även över 100
    bar: Math.min(1, actual / goal), // stapeln klipps vid 100 %
    marker: Math.min(1, plan / goal),
    diff: actual - plan,
  };
}

export const fmtKr = (n) => `${Math.round(n).toLocaleString("sv-SE")} kr`;
export function fmtPct(p) {
  const v = p < 10 && Math.round(p * 100) % 100 ? Math.round(p * 100) / 100 : Math.round(p);
  return `${v.toLocaleString("sv-SE")}\u00a0%`;
}
export function diffText(diff) {
  const r = Math.round(diff);
  if (r === 0) return "I fas";
  return `${fmtKr(Math.abs(r))} ${r > 0 ? "före" : "efter"} plan`;
}

// Bruttovinst: varuomsättning minus fördelad kostnad för sålda varor. Okänd kostnad för
// någon såld vara ger null (visas som streck) och täckningen redovisas.
export function grossText(m) {
  if (!m.units) return { value: null, cover: null };
  if (m.cost_known_units < m.units) return { value: null, cover: `Kostnad känd för ${m.cost_known_units} av ${m.units}` };
  return { value: m.revenue - m.cost, cover: null };
}

export function greeting(name, date = new Date()) {
  const h = Number(new Intl.DateTimeFormat("sv-SE", { timeZone: TZ, hour: "numeric", hourCycle: "h23" }).format(date));
  const g = h < 5 ? "God natt" : h < 10 ? "God morgon" : h < 17 ? "Hej" : "God kväll";
  return name ? `${g}, ${name}` : g;
}
export const swedishDate = (date = new Date()) => {
  const s = date.toLocaleDateString("sv-SE", { timeZone: TZ, weekday: "long", day: "numeric", month: "long" });
  return s[0].toUpperCase() + s.slice(1);
};
