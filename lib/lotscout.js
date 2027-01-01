// Försök (arbetsorder 02): vilka Schleich-partier missar bevakningen? Urval B sorterar
// en sökträff utifrån de fält sökningen redan ger (rubrik, annonstyp, pris, bud) – utan
// extra anrop, utan AI och utan värdering. Resultatet är en sortering att granska, inte
// en köprekommendation. Dagens urval (A) finns i worker/src/watch.js:candidateReason.
//
// Grupper:
//   parti       möjlig häst- eller ryttarsamling
//   oklart      kan vara ett parti, men innehållet går inte att läsa ur texten
//   enstaka     en produkt (ett modellnummer, en figur eller ett set)
//   tillbehor   enbart tillbehör (grimmor, sadlar, staket …)
//   irrelevant  annat märke, jämförelse ("som Schleich"), annan serie eller inte figurer
//
// Antal: bara när texten uttryckligen säger vad siffran gäller ("8 hästar", "4 ryttare",
// "5 st grimmor"). Modellnummer, årtal, priser och mått är aldrig antal. Okänt = null.

export const SCOUT_VERSION = 4; // Rubriker med bara sökord märks.

const pick = (obj, key) => obj?.[key] ?? obj?.[key[0].toUpperCase() + key.slice(1)];
const int = (v) => {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? Math.round(n) : 0;
};

// ---------- Annonsform och vad priset betyder ----------
// Aktuellt bud är aldrig ett slutpris. Utan bud är priset utropet.
export function priceInfo(item) {
  const type = String(pick(item, "itemType") ?? "");
  const buyNow = int(pick(item, "buyItNowPrice"));
  const bids = int(pick(item, "bidCount")) || (pick(item, "hasBids") === true ? 1 : 0);
  const maxBid = int(pick(item, "maxBid"));
  const nextBid = int(pick(item, "nextBid"));
  let format;
  if (/^(PureBuyItNow|ShopItem)$/i.test(type)) format = "fast_pris";
  else if (/^AuctionWithBuyItNow$/i.test(type)) format = "auktion_kop_nu";
  else if (/^Auction$/i.test(type)) format = buyNow ? "auktion_kop_nu" : "auktion";
  else if (type) format = "okand"; // t.ex. ContactOnly
  else format = buyNow ? (bids || (nextBid && nextBid < buyNow) ? "auktion_kop_nu" : "fast_pris") : nextBid || maxBid ? "auktion" : "okand";

  if (format === "fast_pris") return { format, price_kind: "fast", price: buyNow || null, buy_now: buyNow || null, bids: 0 };
  if (format === "okand") return { format, price_kind: null, price: null, buy_now: buyNow || null, bids };
  // Auktion: ledande bud om det finns bud, annars utropet (nästa bud).
  if (bids > 0) return { format, price_kind: "bud", price: maxBid || nextBid || null, buy_now: buyNow || null, bids };
  return { format, price_kind: "utrop", price: nextBid || maxBid || null, buy_now: buyNow || null, bids: 0 };
}

export const PRICE_MEANING = {
  fast: "fast pris",
  bud: "ledande bud – inte slutpris",
  utrop: "utropspris – inga bud än",
};

// ---------- Text ----------
const NUMBER_WORDS = {
  två: 2, tre: 3, fyra: 4, fem: 5, sex: 6, sju: 7, åtta: 8, nio: 9, tio: 10, elva: 11, tolv: 12, tretton: 13,
  fjorton: 14, femton: 15, sexton: 16, sjutton: 17, arton: 18, nitton: 19, tjugo: 20, trettio: 30, fyrtio: 40, femtio: 50,
};
// Ord som får stå mellan talet och det det räknar: "5 st grimmor", "3 st Schleich hästar", "10 fina hästar".
const FILLER = /^(st|stk|styck|stycken|x|schleich|schleichs|olika|fina|fin|små|stora|söta|gamla|nya|begagnade|blandade|mixade|äkta|original|utgångna|sällsynta|horse|club|wild|life|farm|world)$/;
// Mått, valuta och annat som gör att ett tal inte är ett antal.
const UNIT = /^(kr|kronor|sek|cm|mm|m|g|kg|%|år|års|mån|dagar|tum|:-)$/;

// Ordklasser. Tillbehör prövas före hästar ("hästtäcke", "häststall" är tillbehör).
const ACCESSORY = /grimm|sadel|sadl|träns|täck|schabrak|benskydd|hinder|staket|stall|spilt|box(ar|en)?$|hage|foder|hink|borst|grind|vagn|släp|transport|kärra|ridhus|paddock|tillbehör|hästbil|ambulans|stängsel|hövagn|hö$|halm|utrustning|hjälm/;
const BIG_SET = /stall|ridhus|gård|bondgård|ranch|paddock|hästbil|transport|ambulans|släp|vagn/; // byggnader och fordon – kan innehålla djur
const HORSE = /^(schleich)?(häst|hästar|hästen|hästarna|hästfigur|hästfigurer|föl|fölen|fölet|sto|ston|stona|stoet|hingst|hingstar|hingsten|valack|valacker|ponny|ponnyer|ponnyn|ponnies|pony|ponies|horse|horses|enhörning|enhörningar|pegas|pegasus)$|.(häst|hästar|hästen|hästarna|hästfigur|hästfigurer|föl|fölen|fölet)$/;
const HORSE_PLURAL = /^(schleich)?(hästar|hästarna|hästfigurer|ston|stona|hingstar|valacker|ponnyer|ponnies|ponies|horses|enhörningar)$|.(hästar|hästarna|hästfigurer)$/;
const FOAL = /^föl(en|et)?$|.föl(en|et)?$/; // räknas som hästar i urvalet men har ett eget pris i kalkylen
const RIDER = /^(ryttare|ryttaren|ryttarna|ryttarfigur|ryttarfigurer|ryttarinna|ryttarinnor|jockey|jockeys|människor|personer|flickor|tjejer|pojkar|dockor)$/;
const RIDER_PLURAL = /^(ryttarna|ryttarfigurer|ryttarinnor|jockeys|människor|personer|flickor|tjejer|pojkar|dockor)$/;
// Räknas med ryttarna i urvalet men är inte säkert ryttare: kalkylen har ett eget pris för dem.
const PEOPLE = /^(människor|personer|flickor|tjejer|pojkar|dockor)$/;
const FIGURE = /^(figur|figurer|figurerna|djur|djuren|djurfigur|djurfigurer|leksaksdjur|schleichdjur|schleichfigurer|samlarfigurer)$/;
const PARTS = /^(delar|saker|föremål|prylar|grejer|objekt)$/;
const LOT_WORD = /paket|samling|parti$|^lot$|^lott$|blandat|blandade|mängd|^bundle$|låda|kartong|tillsammans|^allt$|^alla$|^hela$|^mina$/;

// Annat märke eller jämförelse: "Breyer … Kvalitetsmärke som Schleich", "Bullyland (Som Schleich)".
const OTHER_BRAND = /\b(breyer|bullyland|papo|collecta|mojo|safari|playmobil|lego|britains|elastolin|bruder|siku|our generation|my little pony|barbie|sylvanian|lps|littlest pet shop|cobi)\b/;
const COMPARISON = /\b(som|liknar|likt|typ|a la|à la|i stil med|motsvarar|kvalitetsmärke som|passar|passande|kompatib\w*)\s+(till\s+|med\s+|för\s+)?schleich/;
// Schleich-serier som inte är hästar (räknas bara om texten också nämner hästar eller ryttare).
const OTHER_SERIES = /\b(smurf\w*|smölf\w*|lucky luke|jolly jumper|eldrador|harry potter|wizarding|star wars|peanuts|snobben|snoopy|dinosaur\w*|dinosaurie\w*|bayala|riddar\w*)\b/;
const NOT_FIGURES = /\b(bok|böcker|tidning|tidningar|kort|klistermärken|stickers|dvd|pussel|spel|affisch|poster|katalog|kalender)\b/;

export function normalize(text) {
  return String(text ?? "")
    .toLowerCase()
    .replace(/(\d)\s*(st|stk|x)\b/g, "$1 $2") // "5st" → "5 st", "2x" → "2 x"
    .replace(/(\d)-?pack\b/g, "$1 pack")
    .replace(/schleich-/g, "schleich ")
    .replace(/[^\p{L}\p{N}:%\-\s]/gu, " ")
    .replace(/(?<=\p{L})-(?=\p{L})/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function classOf(token) {
  if (ACCESSORY.test(token)) return "accessories";
  if (HORSE.test(token)) return "horses";
  if (RIDER.test(token)) return "riders";
  if (FIGURE.test(token)) return "figures";
  if (PARTS.test(token)) return "parts";
  return null;
}

// Tal i texten som kan vara antal, och tal som inte är det (modellnummer, årtal, priser).
function numberAt(tokens, i) {
  const t = tokens[i];
  if (NUMBER_WORDS[t]) return NUMBER_WORDS[t];
  if (!/^\d{1,3}$/.test(t)) return null;
  const next = tokens[i + 1] ?? "";
  if (UNIT.test(next) || /^\d/.test(next)) return null; // "99 kr", "1 32"
  if (/^(nr|art|artikel|modell|nummer)$/.test(tokens[i - 1] ?? "")) return null;
  const n = Number(t);
  return n >= 1 && n <= 300 ? n : null;
}

// Läser texten: antal per ordklass, vilka ordklasser som nämns och modellnummer.
export function readText(text) {
  const norm = normalize(text);
  const tokens = norm.split(" ").filter(Boolean);
  const counts = { horses: null, riders: null, accessories: null, figures: null, parts: null, unspecified: null };
  const pairs = new Map(); // klass → Map(tal → antal förekomster) – samma "26 hästar" två gånger räknas en gång
  const young = { true: new Set(), false: new Set() }; // hästarna uppdelade på föl och vuxna
  const people = { true: new Set(), false: new Set() }; // ryttarna uppdelade på övriga människor och ryttare
  const add = (cls, n, word = "") => {
    if (cls === "riders") people[PEOPLE.test(word)].add(n);
    if (cls === "horses") young[FOAL.test(word)].add(n);
    if (!pairs.has(cls)) pairs.set(cls, new Set());
    pairs.get(cls).add(n);
  };
  const mentions = { horses: false, horses_plural: false, riders: false, riders_plural: false, accessories: false, big_set: false, figures: false, lot_word: false };
  const models = new Set();
  const years = [];

  tokens.forEach((t, i) => {
    if (/^\d{5}$/.test(t) && !/^(19|20)\d\d\d$/.test(t) && !UNIT.test(tokens[i + 1] ?? "")) models.add(t);
    if (/^(19|20)\d\d$/.test(t)) years.push(t);
    const cls = classOf(t);
    if (cls === "horses") mentions.horses = true;
    if (HORSE_PLURAL.test(t)) mentions.horses_plural = true;
    if (cls === "riders") mentions.riders = true;
    if (RIDER_PLURAL.test(t)) mentions.riders_plural = true;
    if (cls === "accessories") mentions.accessories = true;
    if (BIG_SET.test(t)) mentions.big_set = true;
    if (cls === "figures") mentions.figures = true;
    if (LOT_WORD.test(t)) mentions.lot_word = true;
    if (/ryttar\w*paket|ryttarset/.test(t)) mentions.riders = true;

    const n = numberAt(tokens, i);
    if (n == null) return;
    // Framåt: "8 hästar", "5 st grimmor", "3 st Schleich hästar".
    let j = i + 1;
    while (j < tokens.length && j <= i + 3 && FILLER.test(tokens[j])) j++;
    const ahead = j < tokens.length ? classOf(tokens[j]) : null;
    if (ahead) return add(ahead, n, tokens[j]);
    if (tokens[j] === "pack") return add("unspecified", n);
    // Bakåt: "hästar 2 st", "figurer 11 st" – bara när talet följs av "st"/"stycken".
    if (/^(st|stk|styck|stycken)$/.test(tokens[i + 1] ?? "")) {
      for (let k = i - 1; k >= Math.max(0, i - 3); k--) {
        const back = classOf(tokens[k]);
        if (back) return add(back, n, tokens[k]);
        if (!FILLER.test(tokens[k]) && !/^(schleich|horse|club)$/.test(tokens[k])) break;
      }
      return add("unspecified", n);
    }
    // "paket med 8" utan ord efter.
    if (/^(med|om|på)$/.test(tokens[i - 1] ?? "") && LOT_WORD.test(tokens[i - 2] ?? "")) return add("unspecified", n);
  });
  for (const [cls, set] of pairs) counts[cls] = [...set].reduce((a, b) => a + b, 0);
  const sum = (set) => (set.size ? [...set].reduce((a, b) => a + b, 0) : null);
  return { norm, counts, adults: sum(young.false), foals: sum(young.true), riders: sum(people.false), people: sum(people.true), mentions, model_numbers: [...models], years };
}

// ---------- Urval B ----------
export const GROUPS = ["parti", "oklart", "enstaka", "tillbehor", "irrelevant"];

export function classify(item) {
  const title = String(pick(item, "shortDescription") ?? "");
  const c = classifyText(title, String(pick(item, "longDescription") ?? ""));
  return isKeywordList(title) ? { ...c, reasons: [...c.reasons, "sokordslista"] } : c;
}

// "Häst, Schleich, Djur, Hästar": minst fyra led med mest ett eller två ord och inget antal.
// "Hästar" är då ett sökord och säger inte att det är flera.
export function isKeywordList(title) {
  const parts = String(title ?? "").split(",").map((p) => p.match(/[\p{L}\p{N}]+/gu)?.length ?? 0).filter(Boolean);
  return parts.length >= 4 && parts.filter((n) => n <= 2).length / parts.length >= 0.75 && Object.values(readText(title).counts).every((n) => n == null);
}

// Textreglerna utan Tradera-fält, så att även andra källor kan använda dem (lib/external/).
export function classifyText(title, desc = "") {
  const r = readText(title);
  const { counts, mentions, model_numbers: models } = r;
  const reasons = [];
  const norm = normalize(`${title} ${desc.slice(0, 600)}`);
  const schleich = /schleich/.test(norm) || /horse club/.test(norm);
  const horseOrRider = mentions.horses || mentions.riders;
  const out = (group, more = []) => ({
    group,
    reasons: [...reasons, ...more],
    counts,
    ambiguous: ambiguous(counts, mentions),
    model_numbers: models,
  });

  // 1. Irrelevant: annat märke, jämförelse, annan serie eller inte figurer.
  if (COMPARISON.test(norm) && (OTHER_BRAND.test(norm) || !/\bschleich\b/.test(norm.replace(COMPARISON, " ")))) return out("irrelevant", ["jamforelse"]);
  if (OTHER_BRAND.test(norm)) {
    if (!schleich) return out("irrelevant", ["annat_marke"]);
    reasons.push("blandade_marken");
  }
  if (NOT_FIGURES.test(normalize(title)) && !horseOrRider) return out("irrelevant", ["ej_figurer"]);
  if (/smurf|smölf/.test(norm) || (OTHER_SERIES.test(norm) && !horseOrRider)) return out("irrelevant", ["annan_serie"]);
  if (!schleich && !horseOrRider && !mentions.accessories) return out("irrelevant", ["ej_schleich"]);
  if (!schleich) reasons.push("marke_okant");

  // 2. Möjligt parti: uttryckligt antal hästar/ryttare (minst 2), plural, partiord med hästar/ryttare eller flera modellnummer.
  const lotSignals = [];
  if (counts.horses >= 2) lotSignals.push("antal_hastar");
  if (counts.riders >= 2) lotSignals.push("antal_ryttare");
  if (mentions.horses_plural) lotSignals.push("hastar_plural");
  if (mentions.riders_plural || (mentions.riders && /ryttar\w*paket|ryttarset/.test(r.norm))) lotSignals.push("ryttare_plural");
  if (mentions.lot_word && horseOrRider) lotSignals.push("partiord");
  if (models.length >= 2 && (horseOrRider || schleich)) lotSignals.push("flera_modellnummer");
  if (lotSignals.length) {
    const more = [...lotSignals];
    if (counts.horses == null && counts.riders == null) more.push("antal_okant");
    if (mentions.riders && counts.riders == null && counts.horses != null) more.push("ryttare_okant_antal");
    if (mentions.accessories) more.push("med_tillbehor");
    return out("parti", more);
  }

  // 3. Oklart innehåll: partiord eller antal figurer/delar utan att hästar/ryttare nämns, eller
  //    ett stall/ridhus/fordon utan modellnummer (kan innehålla djur – hitta inte på några).
  if (mentions.lot_word || counts.figures >= 2 || counts.parts >= 2 || counts.unspecified >= 2) {
    return out("oklart", [mentions.lot_word ? "partiord_utan_innehall" : "antal_utan_innehall"]);
  }
  if (mentions.big_set && !models.length) return out("oklart", ["byggnad_eller_fordon"]);
  // Ryttare utan antal: "ryttare" är samma ord i singular och plural, och "häst med ryttare"
  // kan vara ett set eller två figurer. Utan modellnummer eller "1 ryttare" går det inte att
  // avgöra – oklart, så att granskningen får se det (aldrig tyst bortsorterat).
  if (mentions.riders && !models.length && counts.riders == null) {
    if (mentions.horses && counts.horses == null) return out("oklart", ["hast_och_ryttare"]);
    if (mentions.accessories) return out("oklart", ["ryttare_med_utrustning"]);
    return out("oklart", ["ryttare_antal_okant"]);
  }

  // 4. Enbart tillbehör.
  if (mentions.accessories && !horseOrRider && !mentions.figures) return out("tillbehor", ["bara_tillbehor"]);

  // 5. En produkt.
  if (models.length === 1) return out("enstaka", ["modellnummer"]);
  if (horseOrRider || mentions.figures) return out("enstaka", ["en_figur"]);
  return out("enstaka", ["inga_partitecken"]);
}

// Tvetydigt antal: ett antal som inte säger vad det gäller, eller hästar/ryttare som nämns utan eget antal när ett annat antal finns.
function ambiguous(counts, mentions) {
  if (counts.unspecified != null || counts.parts != null || counts.figures != null) return true;
  if (mentions.horses && counts.horses == null && Object.values(counts).some((v) => v != null)) return true;
  return false;
}

// Slumpmässigt men reproducerbart kontrollurval (samma annons hamnar alltid i samma läge).
export function inControlSample(id, percent = 5) {
  let h = 2166136261;
  for (const ch of String(id)) h = Math.imul(h ^ ch.charCodeAt(0), 16777619) >>> 0;
  return h % 100 < percent;
}

// Snabbnotis från samma klassning som granskningskön. Ett pris är aldrig en värdering.
export function scoutAlert(item, ceiling = 500, now = Date.now()) {
  const id = Number(pick(item, "id"));
  const p = priceInfo(item);
  if (!Number.isSafeInteger(id) || id < 1 || !["fast_pris", "auktion_kop_nu"].includes(p.format)) return null;
  if (!p.buy_now || !Number.isFinite(Number(ceiling)) || p.buy_now > Number(ceiling)) return null;
  const end = pick(item, "endDate");
  if (end && !(Date.parse(end) > now)) return null;
  const title = String(pick(item, "shortDescription") ?? "").trim();
  const norm = normalize(title);
  if (!/schleich|horse club/.test(norm) || /smurf|smölf/.test(norm) || COMPARISON.test(norm)) return null;
  const c = classify(item);
  if (!["parti", "oklart"].includes(c.group) || c.reasons.includes("blandade_marken")) return null;
  const { mentions: m } = readText(title);
  if (m.accessories && !m.horses && !m.riders && !m.figures) return null;
  if (c.group === "oklart" && !m.lot_word && !(c.counts.figures >= 2 || c.counts.unspecified >= 2)) return null;
  return {
    title: `🔎 Schleich · Köp nu ${p.buy_now} kr`,
    message: `${title.slice(0, 250)}\nEj värderad · frakt och köparskydd tillkommer`,
    click: `https://www.tradera.com/item/${id}`,
    priority: 4,
  };
}
