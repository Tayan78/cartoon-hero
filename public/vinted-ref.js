// Gemensam referens för Vinted (används av appen, workern och testerna).
//
// Varje fysiskt exemplar har ett permanent lager-ID (S00342). På Vinted läggs
// " – S00342" till exakt en gång sist i rubriken, så att försäljningsmejlet pekar ut
// rätt exemplar även när flera annonser har samma grundrubrik. Grundrubriken på andra
// kanaler ändras inte.

// Rubrikgräns som används för Vinted-rubriken. Inte verifierad mot Vinted: satt till
// samma som appens rubrikfält, så att koden alltid får plats.
export const VINTED_TITLE_MAX = 80;
export const SEP = " – ";
const REF = /(?<![A-Za-z0-9])S\d{5,6}(?![A-Za-z0-9])/g;
// En kod som klippts av i slutet ("… – S003"): för kort för att vara ett lager-ID.
const CUT = /(?:^|\s)[–—-]\s*S\d{0,4}\s*$/;
const TRAIL = /\s*[–—-]\s*S\d{5,6}\s*$/;
const SMALL = new Set(["och", "med", "för", "till", "utan", "sekä", "ilman", "and", "with", "the"]);

export const isItemId = (v) => /^S\d{5,6}$/.test(String(v ?? ""));

// Alla fristående lager-ID i en text, unika och i ordning.
export function refsIn(text) {
  return [...new Set(String(text ?? "").match(REF) ?? [])];
}

// true om texten slutar med en avklippt referens (t.ex. "Schleich häst – S003").
export const cutRef = (text) => CUT.test(String(text ?? "")) && !TRAIL.test(String(text ?? ""));

// Vinted-rubriken för ett exemplar.
// → { title, base, shortened, conflict, refs }
//   conflict: rubriken innehåller ett annat lager-ID (då ska kopieringen stoppas).
export function vintedTitle(baseTitle, itemId, max = VINTED_TITLE_MAX) {
  let base = String(baseTitle ?? "").replace(/\s+/g, " ").trim();
  // Ett eget suffix som redan finns tas bort först, så att det aldrig blir två.
  if (itemId) {
    for (;;) {
      const m = TRAIL.exec(base);
      if (!m || !m[0].includes(itemId)) break;
      base = base.slice(0, m.index).trim();
    }
  }
  const refs = refsIn(base);
  const other = refs.filter((r) => r !== itemId);
  if (other.length) return { title: base, base, shortened: false, conflict: `Rubriken innehåller ${other.join(", ")}, inte ${itemId ?? "något lager-ID"}`, refs };
  if (!isItemId(itemId)) return { title: base, base, shortened: false, conflict: "Exemplaret saknar lager-ID", refs };
  // Står koden redan mitt i rubriken används den som den är (aldrig två gånger).
  if (refs.includes(itemId)) return { title: base.slice(0, max), base, shortened: base.length > max, conflict: null, refs };
  const tail = `${SEP}${itemId}`;
  const room = max - tail.length;
  let short = base;
  if (short.length > room) {
    short = short.slice(0, room);
    const sp = short.lastIndexOf(" ");
    if (sp > room * 0.6) short = short.slice(0, sp);
    short = short.replace(/[\s,.;:–—-]+$/, "");
    // Inget löst småord sist ("… schabrak i – S00342").
    for (;;) {
      const m = /\s(\S+)$/.exec(short);
      if (!m || !(m[1].length <= 2 || SMALL.has(m[1].toLowerCase()))) break;
      short = short.slice(0, m.index).replace(/[\s,.;:–—-]+$/, "");
    }
  }
  return { title: `${short}${tail}`, base, shortened: short !== base, conflict: null, refs };
}

// Vinted-länk → annons-ID. Bara vinted-domäner och /items/<siffror>.
export function parseVintedUrl(raw) {
  const s = String(raw ?? "").trim();
  if (!s) return { ok: true, url: null, external_id: null };
  let u;
  try {
    u = new URL(s);
  } catch {
    return { ok: false, error: "Länken går inte att läsa" };
  }
  if (u.protocol !== "https:" || !/(^|\.)vinted\.[a-z.]{2,6}$/i.test(u.hostname)) return { ok: false, error: "Ange en länk till vinted (https://www.vinted.se/items/…)" };
  const m = /^\/items\/(\d{5,15})(?:[-/]|$)/.exec(u.pathname);
  return { ok: true, url: `https://${u.hostname}${u.pathname}`, external_id: m ? m[1] : null };
}

// Pris som Vinted vill ha det: bara heltalet.
export const priceText = (v) => {
  const n = Math.round(Number(v));
  return Number.isFinite(n) && n > 0 ? String(n) : "";
};

const norm = (t) => String(t ?? "").toLowerCase().replace(/\s+/g, " ").trim();

// Matchning av ett Vinted-försäljningsmejl mot aktiva Vinted-annonser i lagret.
// sale: { title, sold_at }, listings: [{ id, title, external_id, first_published_at, items: [S…] }]
// → { kind: "match", listing } | { kind: "review", reason, candidates } | { kind: "none" }
export function matchVintedSale(sale, listings) {
  const title = String(sale.title ?? "");
  const day = String(sale.sold_at ?? "").slice(0, 10);
  const live = listings.filter((l) => !l.first_published_at || String(l.first_published_at).slice(0, 10) <= day);
  const refs = refsIn(title);
  if (refs.length > 1) return { kind: "review", reason: `motstridiga lager-ID i rubriken (${refs.join(", ")})`, candidates: live.filter((l) => l.items.some((i) => refs.includes(i))) };
  if (refs.length === 1) {
    const ref = refs[0];
    const hits = live.filter((l) => l.items.includes(ref));
    if (hits.length === 1) {
      const other = refsIn(hits[0].title).filter((r) => r !== ref);
      if (other.length) return { kind: "review", reason: `annonsens rubrik har ${other.join(", ")} men mejlet ${ref}`, candidates: hits };
      return { kind: "match", listing: hits[0], by: "lager-ID" };
    }
    if (hits.length > 1) return { kind: "review", reason: `${ref} har ${hits.length} aktiva Vinted-annonser`, candidates: hits };
    return { kind: "review", reason: `${ref} saknar aktiv Vinted-annons i lagret`, candidates: [] };
  }
  if (cutRef(title)) {
    const base = norm(title.replace(CUT, ""));
    return { kind: "review", reason: "lager-ID:t är avklippt i mejlet", candidates: live.filter((l) => norm(l.title).startsWith(base)) };
  }
  // Äldre annonser utan lager-ID: en enda exakt rubrikträff. Aldrig den äldsta av flera.
  const same = live.filter((l) => norm(l.title) === norm(title));
  if (same.length === 1) return { kind: "match", listing: same[0], by: "rubrik" };
  if (same.length > 1) return { kind: "review", reason: `${same.length} aktiva annonser med samma rubrik`, candidates: same };
  return { kind: "none" };
}
