// Föreslår modell för en butikspost utan säker koppling: bildlikhet + rubrik, kön, årtal och nummerledtråd.
// Bara beräkning, inga anrop. Vikterna är inlärda på poster vars nummer är känt (scripts/catalog/suggest-eval.mjs).
// Ett förslag är aldrig en koppling: det gäller först när du har godkänt det.
import { fold } from "./text.js";

export const LEVELS = { hog: 0.9, medel: 0.6 }; // sannolikhet; under medel = låg
export const SURE_IMAGE = 0.8; // "säkert" kräver tydlig bildlikhet, aldrig bara en lik rubrik. Djur nådde inte 90 % i mätningen och blir högst "troligt"
export const GROUPS = ["hastar", "ryttare", "djur", "tillbehor"];
const SKIP_KINDS = new Set(["merch", "presentkort", "extern"]);

const SEX = { sto: ["tamma", "merrie", "stute", "mare", "sto"], hingst: ["ori", "hengst", "stallion", "hingst"], valack: ["ruuna", "ruin", "gelding", "wallach", "valack"], fol: ["varsa", "veulen", "foal", "fohlen", "fol", "veulentje", "pentu", "poikanen", "jong", "jonge", "pup", "puppy", "cub", "calf", "kalf", "vasikka", "karitsa", "lam", "lamb", "kitten", "kissanpentu", "welp", "unge", "valp", "lamm", "kalv"] };
const SEX_OF = new Map(Object.entries(SEX).flatMap(([k, list]) => list.map((w) => [w, k])));
const STOP = new Set("schleich second hand secondhand papo set uit van met en de het een ja ei the with and mit und der die das med och i horse club farm world wild life hevonen paard pferd hast nieuw uutuus tuote old bayala".split(" "));

export const wordsOf = (s) => fold(s).split(" ").filter((w) => w && !STOP.has(w) && !/\d/.test(w));
export const sexOf = (s) => new Set(fold(s).split(" ").map((w) => SEX_OF.get(w)).filter(Boolean));
export const yearOf = (s) => Number(String(s ?? "").match(/vuosiluku\s*:?\s*((?:19|20)\d\d)/i)?.[1]) || null;

// Prioriteringen i granskningen. Butikernas kategorier för människor är nästan alltid ryttare och stallfolk.
export function groupOfItem(item) {
  if (item.animal_group === "People" || /\brider\b|ryttar|horseback|on horse\b/i.test(`${item.name_en ?? ""} ${item.name_sv ?? ""}`)) return "ryttare";
  if (item.item_type && item.item_type !== "figure") return "tillbehor";
  if (!item.animal_group) return null; // okänt: butikens kategori avgör
  return item.animal_group === "Horses" ? "hastar" : "djur";
}
export function groupOfPost({ title, category, kind }) {
  const t = fold(`${title} ${category}`);
  if (/ihmiset|poppetjes|ratsastaja|ruiter|amazone|\brider\b/.test(t)) return "ryttare";
  if (["tillbehor", "set"].includes(kind)) return "tillbehor";
  if (/hevoset|paarden|\bponit\b|varsat|hevonen|\bponi\b|varsa\b|hengst|merrie|veulen|tamma\b|\bori\b|ruuna/.test(t) && !/zebra|seepra|aasi|ezel|giraf|kameel|olifant/.test(fold(title))) return "hastar";
  return "djur";
}

const grams = (words) => {
  const out = new Set();
  for (const w of words) for (let i = 0; i + 4 <= w.length + 2; i++) out.add(`_${w}_`.slice(i, i + 4));
  return out;
};
const dot = (a, b) => {
  let s = 0;
  for (let i = 0; i < a.length; i++) s += a[i] * b[i];
  return s;
};

// posts: [{ pid, title, description, category, kind, model, hints: [], images: [sha256] }] (model = känt nummer)
// refs:  [{ key, model, pid?, sha?, url?, vec }] · models: [{ number, item_id?, names: [], year?, item_type?, group }]
export function buildLibrary({ posts, refs, models }) {
  const by = new Map(models.map((m) => [m.number, { ...m, texts: [m.names.join(" ")], pids: [null], years: [] }]));
  for (const p of posts) {
    if (!p.model) continue;
    if (!by.has(p.model)) by.set(p.model, { number: p.model, item_id: null, names: [], group: groupOfPost(p), texts: [], pids: [], years: [] });
    const m = by.get(p.model);
    m.texts.push(p.title);
    m.pids.push(p.pid);
    m.years.push([p.pid, yearOf(p.description)]);
  }
  for (const r of refs) if (!by.has(r.model)) by.set(r.model, { number: r.model, item_id: null, names: [], group: null, texts: [], pids: [], years: [] });
  const df = new Map();
  for (const m of by.values()) {
    m.grams = m.texts.map((t) => grams(wordsOf(t)));
    m.sexes = m.texts.map((t) => sexOf(t));
    for (const g of new Set(m.grams.flatMap((x) => [...x]))) df.set(g, (df.get(g) ?? 0) + 1);
  }
  const idf = (g) => Math.log((by.size + 1) / ((df.get(g) ?? 0) + 1));
  return { by, refs, idf };
}

const weight = (set, idf) => {
  let s = 0;
  for (const g of set) s += idf(g) ** 2;
  return Math.sqrt(s);
};
function textScore(a, b, idf) {
  if (!a.size || !b.size) return 0;
  let s = 0;
  for (const g of a) if (b.has(g)) s += idf(g) ** 2;
  return s / (weight(a, idf) * weight(b, idf) || 1);
}

// Alla rimliga modeller med sina kännetecken. hide = modell som ska låtsas saknas (mätning).
export function candidates(post, vecs, lib, { hide = null, skipStore = false, keep = 40 } = {}) {
  const store = post.pid.split("-")[0];
  const best = new Map();
  for (const r of lib.refs) {
    if (r.pid === post.pid || r.model === hide || (skipStore && r.pid?.startsWith(`${store}-`))) continue;
    let s = -1;
    for (const v of vecs) s = Math.max(s, dot(v, r.vec));
    const cur = best.get(r.model);
    if (!cur || s > cur.s) best.set(r.model, { s, ref: r });
  }
  const pg = grams(wordsOf(post.title));
  const ps = sexOf(post.title);
  const py = yearOf(post.description);
  const own = groupOfPost(post);
  const rows = [];
  for (const m of lib.by.values()) {
    if (m.number === hide) continue;
    const img = best.get(m.number);
    let text = 0;
    const sexes = new Set();
    m.grams.forEach((g, i) => {
      if (m.pids[i] === post.pid || (skipStore && m.pids[i]?.startsWith(`${store}-`))) return;
      text = Math.max(text, textScore(pg, g, lib.idf));
      for (const x of m.sexes[i]) sexes.add(x);
    });
    const hint = post.hints.includes(m.number);
    if (!img && text < 0.3 && !hint) continue;
    const years = m.years.filter(([pid, y]) => y && pid !== post.pid && !(skipStore && pid.startsWith(`${store}-`))).map(([, y]) => y);
    const known = years.length ? years : m.year ? [m.year] : [];
    const off = py && known.length ? Math.min(...known.map((y) => Math.abs(y - py))) : null;
    // En unge är aldrig samma modell som en vuxen, även när bara den ena rubriken säger det.
    const same = [...ps].some((x) => sexes.has(x));
    const age = m.texts.length > 0 && ps.has("fol") !== sexes.has("fol");
    rows.push({
      model: m.number, own, item_id: m.item_id ?? null, group: m.group ?? own, ref: img?.ref ?? null, image: img?.s ?? null, text, hint,
      sex: age ? -1 : !ps.size || !sexes.size ? 0 : same ? 1 : -1, year: off == null ? 0 : off <= 1 ? 1 : off <= 2 ? 0 : -1,
      type: m.group && ((m.group === "tillbehor") !== (own === "tillbehor")) ? -1 : 0,
    });
  }
  const top = (f, n) => [...rows].sort((a, b) => f(b) - f(a)).slice(0, n);
  const picked = [...new Set([...top((r) => r.image ?? -1, keep), ...top((r) => r.text, 10), ...rows.filter((r) => r.hint)])];
  const byImage = top((r) => r.image ?? -1, 2);
  const byText = top((r) => r.text, 2);
  for (const r of picked) {
    r.lead = r.image == null ? -0.3 : r.image - ((byImage[0] === r ? byImage[1] : byImage[0])?.image ?? 0);
    r.textLead = r.text - ((byText[0] === r ? byText[1] : byText[0])?.text ?? 0);
  }
  return picked;
}

// Ordningen måste vara densamma i suggest-weights.js.
export const features = (r) => {
  const img = r.image == null ? 0 : (r.image - 0.6) * 5;
  const first = r.image != null && r.lead >= 0;
  return [1, img, r.image == null ? 1 : 0, r.lead * 10, first ? 1 : 0, Math.max(r.lead, 0) * 20, r.text * 2, r.textLead * 5, r.textLead >= 0 ? 1 : 0, first && r.textLead >= 0 ? 1 : 0, first ? r.text * 2 : 0, r.hint ? 1 : 0, r.sex, r.year, r.type];
};
export const probability = (r, w) => {
  const p = 1 / (1 + Math.exp(-features(r).reduce((s, x, i) => s + x * w[i], 0)));
  return (r.image ?? 0) < SURE_IMAGE || r.own === "djur" ? Math.min(p, LEVELS.hog - 0.01) : p;
};

// De bästa förslagen, högst tre, i ordning. rejected = nummer du redan har avvisat för posten.
export function suggest(post, vecs, lib, weights, { rejected = [], top = 3, floor = 0.05, ...opts } = {}) {
  if (SKIP_KINDS.has(post.kind)) return [];
  return candidates(post, vecs, lib, opts)
    .filter((r) => !rejected.includes(r.model))
    .map((r) => ({ ...r, score: probability(r, weights) }))
    .sort((a, b) => b.score - a.score || a.model.localeCompare(b.model))
    .filter((r) => r.score >= floor)
    .slice(0, top);
}
export const levelOf = (score) => (score >= LEVELS.hog ? "hog" : score >= LEVELS.medel ? "medel" : "lag");
export function reasonsOf(r) {
  return [
    r.image == null ? "Ingen referensbild" : `Bildlikhet ${Math.round(r.image * 100)} %`,
    r.text >= 0.5 ? "Liknande namn" : null, r.hint ? "Numret nämns i posten" : null,
    r.sex === 1 ? "Samma kön" : r.sex === -1 ? "Olika kön" : null, r.year === 1 ? "Samma årtal" : r.year === -1 ? "Olika årtal" : null,
  ].filter(Boolean);
}
