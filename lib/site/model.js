// Finlandssajten: gör om dina Tradera-annonser + katalogen till sidor på finska och svenska.
// Rena funktioner (inga anrop) – scripts/site-export.mjs hämtar datan, scripts/site-build.mjs
// skriver filerna. Finska sidor byggs bara för annonser som är öppna för köpare i EU.
import { categorize } from "../ownclass.js";

export const LANGS = ["fi", "sv"];

// Sajtens kategorier (egna, efter hur finländarna söker – inte Traderas).
export const SITE_CATS = [
  { id: "hevoset", fi: "Hevoset", sv: "Hästar", svSlug: "hastar" },
  { id: "ratsastajat", fi: "Ratsastajat ja ukkelit", sv: "Ryttare och figurer", svSlug: "ryttare" },
  { id: "tallit", fi: "Tallit ja setit", sv: "Stall och set", svSlug: "stall-och-set" },
  { id: "tarvikkeet", fi: "Satulat ja tarvikkeet", sv: "Sadlar och tillbehör", svSlug: "tillbehor" },
  { id: "elaimet", fi: "Muut eläimet", sv: "Övriga djur", svSlug: "djur" },
  { id: "fantasia", fi: "Bayala ja fantasia", sv: "Bayala och fantasy", svSlug: "fantasy" },
  { id: "smurffit", fi: "Smurffit", sv: "Smurfar", svSlug: "smurfar" },
];
export const OLD = { id: "vanhat", fi: "Vanhat ja harvinaiset", sv: "Gamla och sällsynta", svSlug: "gamla" };
export const catSlug = (cat, lang) => (lang === "fi" ? cat.id : cat.svSlug);

const PEOPLE = /\b(ryttare|ryttarinna|skötare|stalltjej|kvinna|man|pojke|flicka|cowboy|cowgirl|jockey|veterinär|bonde|voltigör|figur med)\b/i;
const OLD_BEFORE = 2016; // utgått senast 2015 = "vanha"

export function siteCategory({ title, catalog }) {
  if (catalog?.animal_group === "People" || (!catalog && PEOPLE.test(title))) return "ratsastajat";
  const c = categorize({ title, model: catalog?.base_number, catalog: catalog && { line: catalog.line, animal_group_sv: catalog.animal_group_sv, item_type: catalog.item_type } });
  if (catalog?.item_type === "set" && !["fantasy", "smurfar"].includes(c)) return "tallit";
  if (c === "djur" && catalog?.animal_group === "Horses") return "hevoset";
  return { hastar: "hevoset", sadlar: "tarvikkeet", tillbehor: "tarvikkeet", reservdelar: "tarvikkeet", fantasy: "fantasia", smurfar: "smurffit" }[c] ?? "elaimet";
}

// URL-säker slug: å/ä→a, ö→o, bara a–z, 0–9 och bindestreck.
export const slugify = (s) =>
  String(s ?? "")
    .toLowerCase()
    .replace(/[åä]/g, "a")
    .replace(/ö/g, "o")
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 70)
    .replace(/-+$/, "");

const cap = (s) => (s ? s[0].toUpperCase() + s.slice(1) : s);
const year = (v) => (Number(v) > 1900 ? Number(v) : null);

export function yearsText(cat) {
  const a = year(cat?.release_year);
  const b = year(cat?.retired_year);
  if (!a) return "";
  if (b && b !== a) return `${a}-${b}`; // bindestreck, inga tankstreck på sajten
  return String(a);
}

export const isRetired = (cat) => /retired/.test(String(cat?.status_norm ?? cat?.status ?? "")) && !/current|active/.test(String(cat?.status_norm ?? ""));

// Finskt namn: ras + kön för hästar (ordlistan), annars katalogens engelska namn.
export function finnishName(cat, names) {
  if (!cat) return null;
  const breed = names.breeds?.[cat.breed]?.fi;
  const sex = names.sex?.[cat.sex_age];
  if (cat.animal_group === "Horses" && breed) {
    const b = cap(breed);
    const base = sex ? (/hevonen$/.test(breed) ? `${b}, ${sex}` : `${b} ${sex}`) : b;
    const named = names.named?.[String(cat.base_number)];
    return named ? `${base} ${named}` : base;
  }
  const named = names.named?.[String(cat.base_number)];
  const en = String(cat.name_en ?? "").replace(/^Schleich\s+\d+\S*\s*/i, "").trim();
  return named && cat.animal_group === "People" ? `${cap(names.terms?.rider ?? "Ratsastaja")} ${named}` : en || null;
}

const CONDITION = {
  fi: { Nyskick: "Uudenveroinen", "Mycket gott skick": "Erittäin hyvä", "Gott skick": "Hyvä, leikitty", "Okej skick": "Kohtalainen", Ny: "Uusi" },
  sv: { "Gott skick": "Gott, lekt" },
};
export const conditionText = (c, lang) => (c ? CONDITION[lang][c] ?? (lang === "sv" ? c : "Katso kuvat") : lang === "fi" ? "Katso kuvat" : "Se bilder");

// Kostnaden för "annat fraktsätt" (EU-frakten) i annonsens fraktval.
export const euShipping = (options = []) => options.find((o) => o.shippingProviderId === 6)?.cost ?? null;

export const cleanText = (html) =>
  String(html ?? "")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/\n{3,}/g, "\n\n")
    .trim();

// En annons → en produkt med en sida per språk. catalog: katalograden för modellnumret.
export function buildProduct(l, catalog, names) {
  const model = catalog?.base_number ? String(catalog.base_number) : l.model ?? null;
  const yrs = yearsText(catalog);
  const eu = l.accepted === 3 || l.accepted === 4;
  const category = siteCategory({ title: l.title, catalog });
  const old = isRetired(catalog) && year(catalog?.retired_year) != null && year(catalog.retired_year) < OLD_BEFORE;
  const svName = catalog?.name_sv || null;
  const fiName = finnishName(catalog, names);
  const titleFor = (name, fallback) => (name && model ? `Schleich ${model} ${name}${yrs ? ` (${yrs})` : ""}` : fallback);
  const langs = {
    sv: { title: titleFor(svName, l.title), name: svName },
  };
  if (eu) langs.fi = { title: titleFor(fiName, l.title), name: fiName };
  for (const [lang, p] of Object.entries(langs)) {
    p.slug = slugify(`${p.title.replace(/\(.*\)/, "")} ${l.id}`);
    p.path = `/${lang}/${catSlug(SITE_CATS.find((c) => c.id === category), lang)}/${p.slug}/`;
  }
  return {
    id: String(l.id),
    model,
    sold: l.status !== "Aktiv",
    price: l.price ?? null,
    auction: l.type === "auktion",
    end_at: l.end_at ?? null,
    url: l.url ?? null,
    eu,
    ship_fi: eu ? euShipping(l.shipping_options) : null,
    condition: l.condition ?? null,
    description: cleanText(l.description),
    images: l.images ?? [],
    thumb: l.thumb ?? l.images?.[0] ?? null,
    category,
    old,
    breed: catalog?.animal_group === "Horses" ? catalog.breed || null : null,
    breed_fi: names.breeds?.[catalog?.breed]?.fi ?? null,
    breed_sv: catalog?.breed_sv || null,
    aliases: names.breeds?.[catalog?.breed]?.aliases ?? [],
    sex: catalog?.sex_age || null,
    sex_fi: names.sex?.[catalog?.sex_age] ?? null,
    sex_sv: catalog?.sex_age_sv || null,
    years: yrs,
    retired: isRetired(catalog),
    release_year: year(catalog?.release_year),
    retired_year: year(catalog?.retired_year),
    line: catalog?.line || null,
    langs,
  };
}

// Alla sidor som ska byggas, per språk: kategorier, raser, "vanhat", start.
export function buildSite(data, names) {
  const products = data.listings.map((l) => buildProduct(l, data.catalog?.[l.model] ?? null, names));
  const sites = {};
  for (const lang of LANGS) {
    const mine = products.filter((p) => p.langs[lang]);
    const active = mine.filter((p) => !p.sold);
    const cats = SITE_CATS.map((c) => ({ ...c, slug: catSlug(c, lang), items: active.filter((p) => p.category === c.id) })).filter((c) => c.items.length);
    const old = { ...OLD, slug: catSlug(OLD, lang), items: active.filter((p) => p.old) };
    const breeds = new Map();
    for (const p of active) {
      if (!p.breed || !(lang === "fi" ? p.breed_fi : p.breed_sv)) continue;
      const label = cap(lang === "fi" ? p.breed_fi : p.breed_sv);
      const b = breeds.get(p.breed) ?? { key: p.breed, label, slug: slugify(label), items: [], stats: data.breed_counts?.[p.breed] ?? null };
      b.items.push(p);
      breeds.set(p.breed, b);
    }
    sites[lang] = { lang, products: mine, active, cats, old, breeds: [...breeds.values()].sort((a, b) => b.items.length - a.items.length || a.label.localeCompare(b.label)) };
  }
  return { products, sites };
}
