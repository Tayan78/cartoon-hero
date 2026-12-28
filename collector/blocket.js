// Blockets sökresultat (sparad, renderad HTML) → kort. Osäkra fält blir null, aldrig gissningar.
import { SOURCES, imageUrl } from "../lib/external/contract.js";
import { isAge as ageLike } from "../lib/external/age.js";
import { attr, closest, elements, find, findAll, hasClass, parseHtml, textOf, walk } from "./html.js";

// Utan sorteringsval: robots.txt tillåter inte adresser med sort=. Blocket väljer då själv "Relevans".
export const SEARCH = { search_id: "schleich", filter_version: "relevance-1", sort: "RELEVANCE" };
const BASE = "https://www.blocket.se";

// "1 500 kr" → 150000 öre. "50 kr/st" → styckpris. Allt annat (Säljes, intervall, flera belopp) → null.
export function parsePrice(text) {
  const m = String(text ?? "").replace(/\s+/gu, " ").trim().match(/^(\d{1,3}(?: \d{3})+|\d{1,7}) ?kr( ?(?:\/|per) ?(?:st|styck)\.?)?$/i);
  if (!m) return { price_ore: null, price_basis: "unknown" };
  return { price_ore: Number(m[1].replace(/ /g, "")) * 100, price_basis: m[2] ? "unit" : "unknown" };
}

function readCard(article, link) {
  const u = new URL(attr(link, "href") ?? "", BASE);
  const id = u.protocol === "https:" && u.host === SOURCES.blocket.host ? u.pathname.match(SOURCES.blocket.item)?.[1] : null;
  if (!id || attr(link, "id") !== id) throw new Error("lank_eller_id");
  // aria-owns pekar på rubriken. Bara inom kortet: samma annons kan ligga två gånger på sidan.
  const owns = (attr(link, "aria-owns") ?? "").split(/\s+/).filter(Boolean);
  const heads = findAll(article, (n) => n.tagName === "h2" && owns.includes(attr(n, "id")));
  const title = heads.length === 1 ? textOf(heads[0]) : "";
  if (!title) throw new Error("rubrik_saknas");
  const h2 = heads[0];
  const box = h2.parentNode;
  const sib = elements(box);
  const at = sib.indexOf(h2);
  const price = parsePrice(at > 0 ? textOf(sib[at - 1]) : "");
  const brand = textOf(sib[at + 1]) || null;
  const outer = elements(box.parentNode);
  const spans = findAll(outer[outer.indexOf(box) + 1], (n) => n.tagName === "span").map(textOf).filter(Boolean);
  // Etiketterna läses som egna texter (de kan stå bredvid en ikon), men aldrig ur rubriken.
  const labels = new Set([...walk(article)].filter((n) => n.nodeName === "#text" && !closest(n, (p) => p === h2)).map((n) => n.value.replace(/\s+/gu, " ").trim()));
  // Första bilden i telefonstorlek. Saknas den är kortet ändå giltigt.
  const image_url = findAll(article, (n) => n.tagName === "img").map((n) => imageUrl("blocket", (attr(n, "src") ?? "").replace("/dynamic/default/", "/dynamic/480w/"))).find(Boolean) ?? null;
  const isAge = ageLike(spans[1]);
  return {
    source: "blocket",
    external_id: id,
    title,
    brand,
    ...price,
    area: spans[0] && isAge ? spans[0] : null,
    age_text: isAge ? spans[1] : null,
    shipping_available: labels.has("Kan skickas") ? true : null,
    image_url,
    promoted: labels.has("Betald placering"),
  };
}

export function parseBlocket(html) {
  const doc = parseHtml(html);
  const articles = findAll(doc, (n) => n.tagName === "article");
  const cards = [];
  const errors = [];
  let skipped = 0;
  for (const article of articles) {
    const links = findAll(article, (n) => n.tagName === "a" && hasClass(n, "sf-search-ad-link"));
    if (!links.length) {
      skipped++;
      continue;
    }
    try {
      if (new Set(links.map((a) => attr(a, "id"))).size > 1) throw new Error("lank_eller_id");
      cards.push(readCard(article, links[0]));
    } catch (err) {
      errors.push(["lank_eller_id", "rubrik_saknas"].includes(err.message) ? err.message : "kort_olasligt");
    }
  }
  const select = find(doc, (n) => n.tagName === "select" && attr(n, "aria-label") === "Sortering");
  const chosen = select && find(select, (n) => n.tagName === "option" && attr(n, "selected") !== null);
  return { cards, errors, skipped, sort: attr(chosen, "value") };
}

// Adressen efter eventuella omdirigeringar och sorteringen. Webbläsaren skickar det valda
// värdet (sort), eftersom det inte alltid syns i HTML-koden.
export function checkBlocket({ url, sort }) {
  const u = new URL(url);
  if (u.protocol !== "https:" || u.host !== SOURCES.blocket.host || u.pathname.replace(/\/$/, "") !== "/recommerce/forsale/search") return "fel_adress";
  if (u.searchParams.get("q")?.toLowerCase() !== "schleich") return "fel_filter";
  if (u.searchParams.has("sort") || sort !== SEARCH.sort) return "fel_sortering";
  return null;
}
