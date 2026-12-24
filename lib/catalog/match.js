// Butikspost → modell i katalogen. Bara exakt lika nummer räknas; aldrig SKU, bildnamn eller grundnummer.
import { condition } from "./text.js";

export function byNumber(items) {
  const map = new Map();
  for (const it of items) map.has(String(it.item_number)) ? map.get(String(it.item_number)).push(it) : map.set(String(it.item_number), [it]);
  return map;
}
export const matchNumber = (number, index) => {
  const hits = index.get(String(number)) ?? [];
  return { status: hits.length === 1 ? "candidate" : hits.length ? "ambiguous" : "unmatched", ids: hits.map((i) => i.item_id) };
};

// Automatisk koppling för en post. sets = nummer i tabellen set.
export function autoLink(listing, index, sets = new Set()) {
  const n = listing.model_candidate;
  if (!n) return { status: "review", item_id: null, item_number: null, candidates: null, set_number: null, reason: listing.number_hints ? "Numret är bara en ledtråd" : "Nummer saknas" };
  const m = matchNumber(n, index);
  return {
    status: m.status,
    item_id: m.status === "candidate" ? m.ids[0] : null,
    item_number: n,
    candidates: m.status === "ambiguous" ? JSON.stringify(m.ids) : null,
    set_number: sets.has(n) ? n : null,
    reason: { candidate: "Numret finns en gång i katalogen", ambiguous: "Numret finns på flera modeller", unmatched: "Numret finns inte i katalogen" }[m.status],
  };
}

// Ett eget setnummer (4xxxx, 72xxx) är samma vara även när katalogen kallar den figur.
const isSet = (item) => item.item_type === "set" || /^(4\d|72)\d{3}$/.test(item.item_number);

// Vilken prisgrupp en post hör till för en modell. Bara "underlag" och "ny" är jämförbara priser.
export function priceGroup(listing, link, item) {
  if (!["candidate", "verified"].includes(link?.status) || link.item_id !== item.item_id) return "ledtrad";
  if (["presentkort", "merch", "extern"].includes(listing.kind)) return "utanfor";
  if (listing.kind === "del_av_set" || (listing.kind === "set" && !isSet(item))) return "paket";
  return condition(listing) === "ny" ? "ny" : "underlag";
}
