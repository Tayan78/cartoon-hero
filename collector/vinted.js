// Vinteds katalogsida (sparad, renderad HTML) → kort. Garderobsmoduler räknas aldrig med.
import { SOURCES, imageUrl } from "../lib/external/contract.js";
import { attr, closest, find, findAll, parseHtml, textOf } from "./html.js";

export const SEARCH = { search_id: "schleich-toys-se", filter_version: "1499-291122-newest-1" };
const BASE = "https://www.vinted.se";
const TESTID = /^product-item-id-(\d+)--overlay-link$/;

// Etiketterna per språk. Båda är sedda på riktiga sidor (svenska "varumärke" 22 december 2026).
export const LANGS = {
  en: { brand: "brand", condition: "condition", size: "size" },
  sv: { brand: "(?:märke|varumärke)", condition: "skick", size: "storlek" },
};
// Belopp med två decimaler: 72.02, 72,02, 1 234,50, 1,234.50.
const amount = (sep) => `(?:\\d{1,3}(?:(?<${sep}>[ .,])\\d{3}(?:\\k<${sep}>\\d{3})*)?|\\d{4,6})[.,]\\d{2}`;
const amounts = new RegExp(`^(?<head>.*\\S), (?<price>${amount("a")}) kr, (?<fee>${amount("b")}) kr$`, "u");
const ore = (s) => Number(s.replace(/\D/g, ""));

// "Rubrik, brand: X, condition: Y, size: Z, 72.02 kr, 83.12 kr" läses från höger:
// rubrik och storlek får innehålla kommatecken.
export function parseLabel(label) {
  const m = String(label ?? "").replace(/\s+/gu, " ").trim().match(amounts);
  if (!m) return null;
  for (const [lang, l] of Object.entries(LANGS)) {
    const f = m.groups.head.match(new RegExp(`^(.+), ${l.brand}: ([^,]+?)(?:, ${l.condition}: (.+?))?(?:, ${l.size}: (.+))?$`, "iu"));
    if (f) return { lang, title: f[1], brand: f[2], condition: f[3] ?? null, price_ore: ore(m.groups.price), incl_fee_ore: ore(m.groups.fee) };
  }
  return null;
}

function readCard(doc, item, link) {
  const u = new URL(attr(link, "href") ?? "", BASE);
  const id = u.protocol === "https:" && u.host === SOURCES.vinted.host ? u.pathname.match(SOURCES.vinted.item)?.[1] : null;
  if (!id || attr(link, "data-testid").match(TESTID)?.[1] !== id) throw new Error("lank_eller_id");
  const parts = (attr(link, "aria-labelledby") ?? "").split(/\s+/).filter(Boolean).map((ref) => {
    const inside = findAll(item, (n) => attr(n, "id") === ref);
    const hits = inside.length ? inside : findAll(doc, (n) => attr(n, "id") === ref);
    return hits.length === 1 ? textOf(hits[0]) : ""; // tvetydig hänvisning: använd inte
  });
  let r = parseLabel(parts.filter(Boolean).join(" ")) ?? parseLabel(parts.filter(Boolean).join(", "));
  if (!r) {
    const alts = findAll(item, (n) => n.tagName === "img").map((n) => parseLabel(attr(n, "alt"))).filter(Boolean);
    if (alts.length === 1) r = alts[0];
  }
  if (!r) throw new Error("okant_kortformat");
  const { lang, ...fields } = r;
  // Saknas bilden eller ser adressen annorlunda ut är kortet ändå giltigt.
  const image_url = findAll(item, (n) => n.tagName === "img").map((n) => imageUrl("vinted", attr(n, "src"))).find(Boolean) ?? null;
  return { lang, card: { source: "vinted", external_id: id, ...fields, image_url, promoted: false } };
}

// Säljarens nummer står inte på kortet, men i sidans egna data om samma annons. Skriptet körs aldrig, texten söks bara igenom.
// Saknas numret, eller säger sidan emot sig själv, är säljaren okänd och kortet ändå giltigt.
export function sellerIds(html) {
  const out = new Map();
  for (const part of String(html ?? "").split(/productItem\\?":\{/).slice(1)) {
    const id = part.match(/^\\?"id\\?":([1-9]\d{0,19})\b/)?.[1];
    const seller = part.slice(0, 5000).match(/\\?"user\\?":\{\\?"id\\?":([1-9]\d{0,19})\b/)?.[1];
    if (id && seller) out.set(id, out.has(id) && out.get(id) !== seller ? null : seller);
  }
  return out;
}

export function parseVinted(html) {
  const sellers = sellerIds(html);
  const doc = parseHtml(html);
  const closet = (n) => /^closet/.test(attr(n, "data-testid") ?? "");
  const items = findAll(doc, (n) => attr(n, "data-testid") === "grid-item");
  const cards = [];
  const errors = [];
  const langs = {};
  let skipped = findAll(doc, (n) => n.tagName === "a" && /^closet-item/.test(attr(n, "data-testid") ?? "")).length;
  for (const item of items) {
    const link = closest(item, closet) ? null : find(item, (n) => n.tagName === "a" && /^product-item-id-.*--overlay-link$/.test(attr(n, "data-testid") ?? "") && !closest(n, closet));
    if (!link) {
      if (!find(item, closet)) skipped++;
      continue;
    }
    try {
      const { lang, card } = readCard(doc, item, link);
      langs[lang] = (langs[lang] ?? 0) + 1;
      cards.push({ ...card, seller_id: sellers.get(card.external_id) ?? null });
    } catch (err) {
      errors.push(["lank_eller_id", "okant_kortformat"].includes(err.message) ? err.message : "kort_olasligt");
    }
  }
  return { cards, errors, skipped, langs };
}

// time och referrer ingår inte: de är inte prövade och får aldrig vara en kontrollpunkt.
export function checkVinted({ url }) {
  const u = new URL(url);
  if (u.protocol !== "https:" || u.host !== SOURCES.vinted.host || u.pathname.replace(/\/$/, "") !== "/catalog") return "fel_adress";
  const only = (k, v) => {
    const all = u.searchParams.getAll(k);
    return all.length === 1 && all[0] === v;
  };
  if (!only("catalog[]", "1499") || !only("brand_ids[]", "291122") || !only("currency", "SEK")) return "fel_filter";
  if (!only("order", "newest_first")) return "fel_sortering";
  return null;
}
