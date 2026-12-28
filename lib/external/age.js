// Annonsens ålder så som den står på kortet: "4 min", "7 tim", "2 dagar", "19 dec".
// Källan avrundar nedåt, så åldern räknas till mitten av intervallet. null = går inte att avgöra.
const MIN = { sek: 1 / 60, min: 1, tim: 60, dag: 1440, veck: 7 * 1440, mån: 30 * 1440, år: 365 * 1440 };
const MONTHS = ["jan", "feb", "mar", "apr", "maj", "jun", "jul", "aug", "sep", "okt", "nov", "dec"];
const COUNT = /^(\d+|en|ett)\s*(sek|min|h$|tim|dag|d$|veck|v$|mån|år)\p{L}*/iu;
const DATE = /^(\d{1,2}) (jan|feb|mar|apr|maj|jun|jul|aug|sep|okt|nov|dec)\p{L}*\.?(?: (\d{4}))?$/iu;

export const isAge = (text) => /^(nyss|just nu|i ?dag|i ?går)/iu.test(text ?? "") || COUNT.test(text ?? "") || DATE.test(text ?? "");

export function ageMinutes(text, now = Date.now()) {
  const t = String(text ?? "").trim();
  if (/^(nyss|just nu)/i.test(t)) return 0;
  const c = t.match(COUNT);
  if (c) {
    const n = /^e/i.test(c[1]) ? 1 : Number(c[1]);
    const unit = { h: "tim", d: "dag", v: "veck" }[c[2].toLowerCase()] ?? c[2].toLowerCase();
    return Math.round((n + 0.5) * MIN[unit]);
  }
  const d = t.match(DATE);
  if (!d) return null; // "i dag" och "i går" är för vaga
  const month = MONTHS.indexOf(d[2].toLowerCase());
  const at = (year) => Date.UTC(year, month, Number(d[1]), 12);
  const y = new Date(now).getUTCFullYear();
  const ms = now - (d[3] ? at(Number(d[3])) : at(y) > now ? at(y - 1) : at(y));
  return ms >= 0 ? Math.round(ms / 60000) : null;
}
