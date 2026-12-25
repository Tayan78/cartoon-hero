// Köpnotiser i PROVLÄGE (docs/KOPNOTISER.md): vilka annonser hade gett en notis, och enligt vilken regel?
// Ren logik. Här finns med avsikt ingen kod som skickar något.
import { mayNotify } from "./lotvalue.js";

// Startvärden. Du ändrar dem i Inköparen. En annons ger en notis när minst en regel är uppfylld.
export const DEFAULT_RULES = [
  { name: "Bra vinst", min_profit: 100, min_roi: 50, level: "medel" },
  { name: "Säker affär", min_profit: 50, min_roi: 30, level: "hog" },
];
const MAX_RULES = 5;
const LEVELS = ["medel", "hog"]; // låg säkerhet går inte att välja

export function readRules(list) {
  if (!Array.isArray(list) || !list.length || list.length > MAX_RULES) throw new Error(`Ange 1 till ${MAX_RULES} regler`);
  const rules = list.map((r) => {
    const name = String(r?.name ?? "").trim().slice(0, 40);
    if (!name) throw new Error("Varje regel behöver ett namn");
    if (!Number.isInteger(r.min_profit) || r.min_profit < 0 || r.min_profit > 10000) throw new Error("Lägsta vinst ska vara 0 till 10 000 hela kronor");
    if (!Number.isInteger(r.min_roi) || r.min_roi < 0 || r.min_roi > 1000) throw new Error("Lägsta ROI ska vara 0 till 1 000 procent");
    if (!LEVELS.includes(r.level)) throw new Error("Säkerheten ska vara medel eller hög");
    return { name, min_profit: r.min_profit, min_roi: r.min_roi, level: r.level };
  });
  if (new Set(rules.map((r) => r.name)).size < rules.length) throw new Error("Två regler har samma namn");
  return rules;
}

// → { hits: [reglernas namn], blocked: varför ingen regel gällde }. mayNotify är alltid första grinden.
export function matchRules({ estimate, level }, rules) {
  if (estimate?.status !== "klar") return { hits: [], blocked: "ingen_kalkyl" };
  if (!mayNotify(estimate, level)) return { hits: [], blocked: !(estimate.profit_ore > 0) ? "ingen_vinst" : estimate.preliminary ? "bud" : "lag_sakerhet" };
  const hits = rules.filter((r) => estimate.profit_ore >= r.min_profit * 100 && estimate.roi_percent >= r.min_roi && (level === "hog" || r.level === "medel")).map((r) => r.name);
  return { hits, blocked: hits.length ? null : "under_gransen" };
}

// ---------- Uppföljningen ----------
// Din köpbedömning mot systemet. rows = [{ interest, agent: { estimate, level } }]. "kanske" räknas inte.
//   precision: av dem systemet valde, hur många ville du köpa?
//   recall:    av dem du ville köpa, hur många valde systemet? Gäller bara annonser du bedömt.
export function interestEval(rows, rules) {
  const sure = rows.filter((r) => ["ja", "nej"].includes(r.interest));
  const score = (picked) => {
    const n = { tp: 0, fp: 0, fn: 0, tn: 0 };
    for (const r of sure) n[picked(r) ? (r.interest === "ja" ? "tp" : "fp") : r.interest === "ja" ? "fn" : "tn"]++;
    return { ...n, precision: n.tp + n.fp ? n.tp / (n.tp + n.fp) : null, recall: n.tp + n.fn ? n.tp / (n.tp + n.fn) : null };
  };
  const count = (k) => rows.filter((r) => r.interest === k).length;
  return {
    n: sure.length, ja: count("ja"), nej: count("nej"), kanske: count("kanske"),
    notis: score((r) => matchRules(r.agent, rules).hits.length > 0),
    vinst: score((r) => r.agent.estimate?.status === "klar" && r.agent.estimate.profit_ore > 0),
  };
}

// Verkligt utfall, helt skilt från din bedömning. rows = forecasts() för köpta annonser. Bara partier där
// allt är sålt räknas. Försäljning minus inköp, före försäljningsavgifter.
export function realizedEval(rows, rules) {
  const done = rows.filter((r) => r.outcome?.items > 0 && r.outcome.sold === r.outcome.items && r.outcome.total_cost != null).map((r) => ({ ...r, kr: r.outcome.sold_kr - r.outcome.total_cost }));
  const good = (list) => ({ n: list.length, profitable: list.filter((r) => r.kr > 0).length });
  return {
    bought: rows.length, sold_out: done.length, kr: done.reduce((s, r) => s + r.kr, 0),
    all: good(done), notis: good(done.filter((r) => matchRules(r, rules).hits.length)), vinst: good(done.filter((r) => r.estimate?.status === "klar" && r.estimate.profit_ore > 0)),
  };
}
