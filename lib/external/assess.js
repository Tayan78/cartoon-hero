// Bedömning av externa annonser: vad rubriken säger om innehållet och om priset går att lita på.
// Bygger på samma textregler som Tradera (lib/lotscout.js), med ord på finska, polska, danska,
// norska och engelska omsatta till svenska först. Ingen AI, ingen värdering och ingen maxprisregel.
//
// Nivåer:  granska_forst  tydliga tecken på flera hästar, ryttare eller djur
//          kolla_bild     kan vara intressant, men rubriken eller priset räcker inte
//          lag            tillbehör, fel märke, annan serie eller enstaka figur
import { SOURCES, clean } from "./contract.js";
import { classifyText } from "../lotscout.js";

export const ASSESS_VERSION = 1;
export const TIERS = ["granska_forst", "kolla_bild", "lag"];
const CHEAP_LOT_ORE = 5000; // ett "paket" för högst 50 kr är ofta ett styckpris

// ---------- Ordlista (ingen fullständig översättning) ----------
const WORDS = {
  häst: "hevonen hevosen koń konik hest hesten horse",
  hästar: "hevoset hevosia hevosta hevosten konie koniki koni koników heste hester hestene hestar",
  ponnyer: "poneja ponit kucyki",
  föl: "varsa varsat varsoja źrebak źrebaki źrebię føl foal foals",
  sto: "tamma klacz hoppe mare",
  hingst: "ori ogier stallion",
  ryttare: "ratsastaja ratsastajan ratsastajaa jeździec jeźdźcem jeźdźca rytter rytteren rider",
  ryttarna: "ratsastajat ratsastajia jeźdźcy jeźdźców jeźdźcami ryttere rytterne riders",
  figur: "figuuri hahmo figurka figurkę figure",
  figurer: "figuurit figuureja figuuria hahmot hahmoja figurki figurek figures",
  djur: "eläin zwierzę zwierzątko dyr animal",
  djurfigurer: "eläimet eläimiä villieläimet villieläimiä eläinfiguurit eläinhahmoja zwierzęta zwierząt dyrefigurer dyrene animals",
  paket: "setti setin zestaw zestawy pakke pakken bundle",
  samling: "kokoelma kolekcja samlingen collection",
  delar: "osaa osia dele deler części",
  sadel: "satula siodło saddle",
  stall: "talli stajnia stald stable",
  st: "kpl szt sztuk sztuki stk pcs",
};
const TO_SV = new Map(Object.entries(WORDS).flatMap(([sv, list]) => list.split(" ").map((w) => [w, sv])));

// Skogsdjur per art (stam i ordets början eller sammansättning).
const WILD = {
  alg: /^(älg|elg(er|en|e)?$|hirv|łos|łoś)/,
  bjorn: /(björn(?!bär)|bjørn|^karhu|^niedźwi)/,
  radjur: /^(rådjur|rådyr|peura|peuro|sarn(a|y|ę)$|sarenk)/,
  hjort: /(hjort|^jele(ń|n))/,
  varg: /^(varg|ulv|sude|susi$|susia$|wilk)/,
  rav: /^(räv|kettu|lis(ek|y)?$|ræv)/,
  lodjur: /^(lodjur|ilves|ryś|gaupe)/,
  vildsvin: /^(vildsvin|villisi|dzik)/,
};
const WILD_PLURAL = /^(älgar|älgarna|björnar|björnarna|björnungar|hjortar|vargar|rävar|elge|elger|bjørne|bjørner|hirvet|hirviä|karhut|karhuja|peurat|peuroja|łosie|niedźwiedzie|sarny|jelenie|wilki|kettuja|ketut)$/;

const B = "(?<![\\p{L}\\p{N}])";
const E = "(?![\\p{L}\\p{N}])";
const has = (body) => new RegExp(`${B}(?:${body})${E}`, "u");
const WANTED = has("köpes|sökes|köper|efterlyses|ostetaan|kupię|købes");
const FAMILY = has("familj|perhe|familie|rodzina|family|med (kalv|kalvar|unge|ungar|föl)|ja poikanen|poikasineen|z młodym|z małym");
const OTHER_BRAND = has("collecta|mojo|papo|bullyland|safari|breyer|playmobil");
const DINO = /dino|ceratops|saurus|raptor/;
// Orden som gör att priset kan gälla ett föremål i stället för hela annonsen.
const UNIT_PRICE = /(\d\s*(kr|sek)?\s*(\/|per)\s*(st|stk|styck|kpl|szt)(?!\p{L}))|(?<!\p{L})(kr\s*\/?\s*st|styckpris|per styck)(?!\p{L})/u;
const PRICE_DOUBT = has("från(?! schleich)|styckvis|styckevis|enstaka|separat|var för sig|se beskrivning|prisidé|prisförslag|za sztukę|each|per item");
const LOT_PRICE = has("(allt|alla) (för|tillsammans|ihop)|säljs (tillsammans|ihop|som (ett )?paket)|paketpris|hela (paketet|samlingen) för");

// "setti 2", "paket 3!" – säljarens numrering av sina paket, inte ett antal.
const PACK_NO = /(?<![\p{L}\p{N}])(setti|zestaw|pakke|bundle|paket|samling|parti|set|lot)\s*(?:nr\.?|no\.?|#)?\s*\d{1,2}(?=\s*(?:$|[^\p{L}\p{N}\s]))/gu;
const PACK_NO_FOREIGN = /(?<![\p{L}\p{N}])(setti|zestaw)\s*(?:nr\.?|#)?\s*\d{1,2}(?!\p{N}|\s*(?:kpl|szt))/gu;

export function toSwedish(title) {
  return clean(title)
    .toLowerCase()
    .replace(/[‐‑‒–—−]/g, "-")
    .replace(PACK_NO, "$1 ")
    .replace(PACK_NO_FOREIGN, "$1 ")
    .replace(/\p{L}+/gu, (w) => TO_SV.get(w) ?? w)
    .replace(/\s+/g, " ")
    .trim();
}

function wildSignals(t) {
  const tokens = t.match(/[\p{L}\p{N}]+/gu) ?? [];
  const kinds = new Set();
  let several = false;
  tokens.forEach((w, i) => {
    const kind = Object.keys(WILD).find((k) => WILD[k].test(w));
    if (!kind) return;
    kinds.add(kind);
    const before = tokens[i - 1] === "st" ? tokens[i - 2] : tokens[i - 1];
    if (WILD_PLURAL.test(w) || (/^\d{1,2}$/.test(before ?? "") && Number(before) >= 2)) several = true;
  });
  return { kinds: [...kinds], several: several || kinds.size >= 2 };
}

// ---------- Priset ----------
export function assessPrice(card) {
  const t = clean(card.title).toLowerCase();
  const reasons = [];
  let basis = card.price_basis ?? "unknown";
  if (UNIT_PRICE.test(t)) basis = "unit";
  else if (basis === "unknown" && !PRICE_DOUBT.test(t) && LOT_PRICE.test(t)) basis = "lot";
  if (card.price_ore == null) reasons.push("pris_saknas");
  else if (card.price_ore <= 100) reasons.push("symboliskt_pris");
  if (card.incl_fee_ore != null && card.price_ore != null && card.incl_fee_ore < card.price_ore) reasons.push("prisfel");
  if (basis === "unit") reasons.push("styckpris");
  if (PRICE_DOUBT.test(t)) reasons.push("prisgrund_oklar");
  return { basis, reasons };
}

// ---------- Innehållet ----------
export function assess(card, { eldrador = false } = {}) {
  const t = toSwedish(card.title);
  const base = classifyText(t, card.brand ?? "");
  const price = assessPrice(card);
  const wild = wildSignals(t);
  const has = (...codes) => codes.some((c) => base.reasons.includes(c));
  const lotWord = has("partiord", "partiord_utan_innehall");
  const riders = base.counts.riders != null || /(?<!\p{L})ryttar/u.test(t);
  const horses = base.counts.horses != null || has("hastar_plural", "antal_hastar", "hast_och_ryttare") || /(häst|föl|ponny|hingst|valack)(?!täcke)|(?<!\p{L})sto(n|na|et)?(?!\p{L})/u.test(t);
  const manyFigures = /(?<!\p{L})(\p{L}*djurfigurer|schleichdjur|figurer|schleichfigurer|vilda djur)(?!\p{L})/u.test(t);
  const reasons = [...base.reasons];
  let group = base.group;
  const done = (tier, ...more) => {
    reasons.push(...more, ...price.reasons);
    let level = tier;
    if (tier === "granska_forst") {
      if (card.price_ore != null && card.price_ore <= CHEAP_LOT_ORE && !price.reasons.length && price.basis !== "lot") reasons.push("kan_vara_styckpris");
      // Oklart pris: kontrollera annonsen i stället för att lita på beloppet.
      if (price.reasons.length || reasons.includes("kan_vara_styckpris")) level = "kolla_bild";
    }
    return {
      tier: level,
      group,
      reasons: [...new Set(reasons)],
      counts: base.counts,
      wild: wild.kinds,
      ambiguous: base.ambiguous,
      model_numbers: base.model_numbers,
      price_basis: price.basis,
      // Tumregel: 100 kr per ryttare, brutto före avgifter, frakt och osålda. Ingen garanti.
      quick_gross_ore: base.counts.riders ? base.counts.riders * 10000 : null,
      version: ASSESS_VERSION,
    };
  };

  if (WANTED.test(t)) return done("lag", "kopes");
  if (/smurf|smölf|smurff|minion/.test(t)) return ((group = "irrelevant"), done("lag", "annan_serie"));
  if (/eldrador/.test(t)) return ((group = "eldrador"), done(eldrador ? "kolla_bild" : "lag", "eldrador"));
  const named = /schleich|schelich|horse club/.test(t);
  if (OTHER_BRAND.test(t)) {
    // Märkesfältet kan vara fel ifyllt: rubriken väger tyngst.
    if (!named) return ((group = "irrelevant"), done("lag", "annat_marke", ...(/schleich/i.test(card.brand ?? "") ? ["market_kan_vara_fel"] : [])));
    return done(group === "irrelevant" ? "lag" : "kolla_bild", "blandade_marken");
  }
  if (group === "irrelevant") {
    if (has("ej_schleich") && (wild.kinds.length || manyFigures)) return ((group = "oklart"), done("kolla_bild", "marke_okant"));
    return done("lag");
  }
  if (DINO.test(t) && !horses && !riders) return done("lag", "annan_serie");
  if (/^(schleich|schelich)[\s!.]*$/.test(t)) return ((group = "oklart"), done("kolla_bild", "bara_marke"));
  if (group === "tillbehor") return done("lag");

  if (wild.several || (wild.kinds.length && (lotWord || FAMILY.test(t)))) return ((group = "parti"), done("granska_forst", "flera_skogsdjur"));
  if (group === "parti") return done("granska_forst");
  if (riders && horses) return ((group = "parti"), done("granska_forst", "hast_och_ryttare"));
  if (manyFigures && (lotWord || base.counts.figures >= 2 || base.counts.parts >= 2)) return ((group = "parti"), done("granska_forst", "djurparti"));
  if (FAMILY.test(t)) return ((group = "parti"), done("granska_forst", "familj"));
  if (riders) return done("kolla_bild", "ryttare");
  if (wild.kinds.length) return done("kolla_bild", "skogsdjur");
  if (manyFigures) return done("kolla_bild", "svag_partisignal");
  if (group === "oklart") return done("kolla_bild");
  return done("lag");
}

export const sourceName = (source) => SOURCES[source]?.name ?? source;
