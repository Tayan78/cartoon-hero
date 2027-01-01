// Gallringen i Inköparen (docs/GALLRING.md): är annonsen ett större parti, och är den värd att titta på först?
// Regler på det som redan är insamlat. Ren logik utan nät, databas och AI. Används av Partier och notiserna (worker/src/notices.js).
import { assess, assessPrice, toSwedish } from "./external/assess.js";
import { readLot } from "./lotvalue.js";
import { DEFAULT_VALUES, maxPrices, valuate } from "../public/lotcalc.js";

export const MIN_FIGURES = 6; // så många figurer är ett parti
const FEW_BUT_GOOD = 4; // fyra eller fem figurer får vara med om de ger vinst till fast pris
const PRICE_HINT_ORE = 15_000; // en ensam figur kostar sällan mer
const BARE_PRICE_ORE = 30_000; // samma sak när rubriken inte säger något alls
const MANY = 30; // så långt räknas hur många hästar priset kräver
export const KEEP_DAYS = 14; // äldre annonser på Vinted och Blocket är oftast sålda
export const DISMISSED = ["ointressant", "redan_sald"];

const DAY = 86_400_000;
const KINDS = ["horses", "foals", "riders", "people", "unknown"];
const sum = (c) => KINDS.reduce((s, k) => s + (c?.[k] ?? 0), 0);
const kr = (ore) => `${Math.round(ore / 100).toLocaleString("sv-SE").replace(/\s/g, " ")} kr`.replace("-", "−");
const NAMES = { horses: ["häst", "hästar"], foals: ["föl", "föl"], riders: ["ryttare", "ryttare"], people: ["människa", "människor"], unknown: ["övrig", "övriga"] };
const listed = (c) => KINDS.filter((k) => c[k] > 0).map((k) => `${c[k]} ${NAMES[k][c[k] === 1 ? 0 : 1]}`).join(", ");

// Räkneord som textreglerna inte kan. Bara för gallringen: notiserna läser som förut.
const NUMBERS = { 2: "two dwa dwie dwóch kaksi", 3: "three trzy trzech kolme", 4: "four cztery czterech neljä fire", 5: "five pięć pięciu viisi", 6: "six sześć sześciu kuusi seks", 7: "seven siedem seitsemän syv", 8: "eight osiem kahdeksan otte", 9: "nine dziewięć yhdeksän ni", 10: "ten dziesięć kymmenen ti" };
const DIGIT = new Map(Object.entries(NUMBERS).flatMap(([n, words]) => words.split(" ").map((w) => [w, n])));
// "zestaw 2 koni": talet hör till hästarna, inte till paketet.
const PACK_OF = /(?<![\p{L}\p{N}])(setti|zestaw|pakke|paket|set) (\d{1,2}) (?=\p{L})(?!szt|kpl|stk|st(?!\p{L}))/giu;
const digits = (title) => String(title ?? "").replace(/\p{L}+/gu, (w) => DIGIT.get(w.toLowerCase()) ?? w).replace(PACK_OF, "$1 med $2 ");

// ---------- Vilka annonser prövas? ----------
// Insamlingen lägger rubriker utan antal eller plural bland de enstaka. Här får de som kan vara fler en chans till.
// "Schliech", "Shleich": läs om rubriken med rätt stavning.
function distance(a, b) {
  let row = [...Array(b.length + 1).keys()];
  for (let i = 1; i <= a.length; i++) row = row.reduce((next, up, j) => [...next, j ? Math.min(next[j - 1] + 1, up + 1, row[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1)) : i], []);
  return row.at(-1);
}
const BRAND = "schleich";
const misspelt = (w) => w !== BRAND && /^s\p{L}{4,8}$/u.test(w) && distance(w, BRAND) <= 2;
const spelled = (title) => String(title ?? "").replace(/\p{L}+/gu, (w) => (misspelt(w.toLowerCase()) ? "Schleich" : w));
const read = (title, d) => {
  const fixed = spelled(title);
  return fixed === (title ?? "") ? d : { ...d, ...assess({ ...d, title: fixed }) };
};
const SEVERAL = /(?<!\p{L})(djur|djuren|figurer|gubbar|djurfigurer|schleichdjur|schleichfigurer)(?!\p{L})/u;
const FANTASY = /dragon|drake|bayala|eldrador|riddar/i;
const RIDER = /(?<!\p{L})(ryttar|ratsasta|jeźdź|jeździec|dżokej|rytter|reiter(?!hof)|riders?(?!\p{L})|jockey)/iu;
const FJORD = /fjord|fiord|vuono/i;
const NOT_SCHLEICH = ["annan_serie", "annat_marke", "jamforelse", "ej_figurer", "ej_schleich", "eldrador", "kopes"];
const OPEN_COUNT = ["en_figur", "inga_partitecken"];

// row ur scout_hits (source tradera) eller scout_external.
export function selected(source, row) {
  if (source === "tradera") {
    const reasons = (row.b_reasons ?? "").split(",");
    // Rubriken är inte sparad, så det går inte att se om den säger "häst" eller "figurer".
    return ["parti", "oklart"].includes(row.b_group) || (row.b_group === "enstaka" && OPEN_COUNT.some((x) => reasons.includes(x)) && !reasons.includes("marke_okant"));
  }
  if (row.origin === "manual") return true;
  if (!row.title) return false;
  const raw = jsonOf(row.data) ?? {};
  const d = read(row.title, raw);
  if ((d === raw ? row.tier : d.tier) !== "lag") return true;
  const reasons = d.reasons ?? [];
  if (reasons.some((x) => NOT_SCHLEICH.includes(x))) return false;
  if (named(row.title)) return true;
  return OPEN_COUNT.some((x) => reasons.includes(x)) && !d.model_numbers?.length && (SEVERAL.test(toSwedish(row.title)) || (reasons.includes("en_figur") && d.price_ore >= BARE_PRICE_ORE));
}
// Samma urval i SQL, men generösare: bara det här behöver läsas av de lågt sorterade (tabellen heter e).
export const LOW_SQL = `(${["fjord", "fiord", "vuono", "djur", "figurer", "figures", "figurk", "figurek", "figuur", "gubbar", "dyr", "zwierz", "animal", "hahmo", "l_imi", "l_imet", "ryt", "rider", "reiter", "jockey", "ratsasta", "je_d"].map((w) => `e.title LIKE '%${w}%'`).join(" OR ")}
  OR (length(e.title) <= 12 AND e.title LIKE 's%' AND e.title NOT LIKE '%schleich%')
  OR (json_extract(e.data, '$.price_ore') >= ${BARE_PRICE_ORE} AND e.data LIKE '%"en_figur"%')) AND e.data NOT LIKE '%"annan_serie"%'`;

// Ryttare och fjordingar är eftertraktade även en och en.
const named = (title) => (FANTASY.test(title) ? null : RIDER.test(title) ? "Ryttare" : FJORD.test(title) ? "Fjordingar" : null);
export function wanted(ad, k = known(ad)) {
  if (k?.n === 0) return null;
  if (k?.counts.riders > 0) return "Ryttare";
  const sure = ["du", "gemini"].includes(k?.by);
  if (!sure && ad.reasons.some((x) => x === "hast_och_ryttare" || /ryttare/.test(x)) && !FANTASY.test(ad.title ?? "")) return "Ryttare";
  const name = named(ad.title ?? "");
  return name === "Ryttare" && sure ? (FJORD.test(ad.title) ? "Fjordingar" : null) : name;
}

// ---------- Hur många figurer? ----------
// Det säkraste som finns: dina antal, sedan Gemini, rubriken och sist den lokala bildanalysen.
const FOUND_BY = { du: "enligt dig", gemini: "enligt Gemini", text: "enligt annonstexten", bild: "enligt den lokala bildanalysen" };
function known(ad) {
  if (ad.found && ad.found.by !== "bild") return { ...ad.found, n: sum(ad.found.counts) };
  const t = ad.text ?? readLot({ title: digits(ad.title) }).counts;
  const c = Object.fromEntries(KINDS.map((k) => [k, t[k] ?? 0]));
  const n = sum(c);
  const has = (r) => ad.reasons.includes(r);
  const open = t.unknown == null && ((has("hastar_plural") && t.horses == null && t.foals == null) || (has("ryttare_plural") && t.riders == null && t.people == null));
  // "3 hästar och ryttare": ordet är likadant i plural, så räkna med högst en per häst.
  const most = n + (has("ryttare_okant_antal") ? c.horses : 0);
  if (n >= MIN_FIGURES || (n > 0 && !open && most < MIN_FIGURES)) return { by: "text", counts: c, n };
  // Hittar bildanalysen inget alls är antalet fortfarande okänt, inte noll.
  if (ad.found && sum(ad.found.counts) > 0) return { ...ad.found, n: sum(ad.found.counts) };
  return null;
}

// Kända figurer i annonsen, eller null. En rubrik som beskriver en enda produkt är en figur.
export const figuresIn = (ad, code) => known(ad)?.n ?? (["en_figur", "en_produkt", "andra_djur"].includes(code) ? 1 : null);

// Tecken på ett parti när antalet är okänt. 2 räcker för C, 3 för B.
function signals(ad) {
  const has = (r) => ad.reasons.includes(r);
  const price = Math.max(ad.buy_ore ?? 0, ad.bid_ore ?? 0);
  const hits = [];
  const add = (points, text) => hits.push({ points, text });
  const words = has("sokordslista"); // där är plural bara ett sökord
  const horses = has("hastar_plural") && !words;
  const riders = has("ryttare_plural") && !words;
  if (horses) add(2, "hästar i plural");
  if (riders) add(2, "ryttare i plural");
  if (has("partiord")) add(horses || riders ? 1 : 2, "ordet paket, samling eller liknande");
  if (has("partiord_utan_innehall")) add(1, "ordet paket, samling eller liknande");
  if (has("djurparti") || has("svag_partisignal")) add(1, "figurer i plural");
  if (has("flera_skogsdjur")) add(1, "flera djur");
  if (has("byggnad_eller_fordon")) add(1, "stall eller fordon som kan innehålla figurer");
  if (ad.models >= MIN_FIGURES) add(3, `${ad.models} modellnummer`);
  else if (ad.models >= 3) add(2, `${ad.models} modellnummer`);
  else if (ad.models === 1) add(-1, "ett enda modellnummer, alltså en färdig produkt");
  if (price >= PRICE_HINT_ORE && !ad.price_doubt) add(1, `priset ${kr(price)} tyder på mer än en figur`);
  if (has("bara_marke") && price >= BARE_PRICE_ORE) add(1, "rubriken säger bara märket");
  return { points: hits.reduce((s, h) => s + h.points, 0), texts: hits.filter((h) => h.points > 0).map((h) => h.text) };
}

// ---------- Priset ----------
// Köp nu är vad du betalar. Ett bud eller utrop är bara lägsta möjliga pris och kan aldrig ensamt ge en säker vinst.
function offers(ad, counts, values) {
  const at = (price_ore, price_kind) => {
    const a = { source: ad.source, price_ore, price_kind, price_basis: "lot", incl_fee_ore: price_kind === "fast" ? (ad.incl_fee_ore ?? null) : null, shipping_ore: ad.shipping_ore ?? null };
    const estimate = valuate({ counts }, a, { values });
    const [even, good] = maxPrices(estimate, a, { values, targets: [0, 50] });
    return { estimate, even: even?.price ?? null, good: good?.price ?? null, price: price_ore / 100 };
  };
  return { buy: ad.buy_ore > 0 ? at(ad.buy_ore, "fast") : null, bid: ad.bid_ore > 0 ? at(ad.bid_ore, ad.price_kind ?? "bud") : null };
}
const fits = (o, limit = o?.even) => Boolean(o) && limit != null && o.price <= limit;
const mixed = (n) => ({ horses: Math.ceil(n / 2), riders: Math.floor(n / 2) }); // hälften ryttare: högt men rimligt räknat

function buyText({ estimate: e }) {
  return `Köp nu ${kr(e.price_ore)}: ${e.profit_ore > 0 ? "+" : ""}${kr(e.profit_ore)}, ROI ${String(e.roi_percent).replace("-", "−")} %.`;
}
function bidText(ad, o) {
  const now = `${ad.price_kind === "utrop" ? "Utrop" : "Bud nu"} ${kr(ad.bid_ore)}, inte slutpriset.`;
  return o.even == null ? now : `${now} Går plus upp till ${kr(o.even * 100)}${o.good == null ? "" : `, ROI 50 % upp till ${kr(o.good * 100)}`}.`;
}

// Så många hästar behövs för att gå plus till priset. null = fler än i ett rimligt parti.
function needed(ad, values) {
  const plus = (n) => {
    const o = offers(ad, { horses: n }, values);
    return fits(o.bid) || fits(o.buy);
  };
  if (!plus(MANY)) return null;
  let [low, high] = [1, MANY];
  while (low < high) {
    const mid = (low + high) >> 1;
    plus(mid) ? (high = mid) : (low = mid + 1);
  }
  return low;
}

// ---------- Beslutet ----------
// ad = { source, title, text, reasons, models, wild, price_doubt, buy_ore, bid_ore, price_kind, incl_fee_ore, shipping_ore,
//        end_at, first_seen, label, found: { by: du|gemini|bild, counts } }. Belopp i öre.
// Svarar { prio: "A"|"B"|"C"|null, why: [text], price: [text], code, estimate }. null = under Små och bortsorterade.
export function gate(ad, opts) {
  const g = decide(ad, opts);
  // Står märket inte i rubriken är det oftast andra leksaker. Har du eller Gemini räknat gäller det inte.
  if (!["A", "B"].includes(g.prio) || !ad.reasons.includes("marke_okant") || ["du", "gemini"].includes(ad.found?.by)) return g;
  return { ...g, prio: "C", why: [...g.why, "Schleich nämns inte i rubriken."] };
}

function decide(ad, { values = DEFAULT_VALUES, now = Date.now() } = {}) {
  const out = (code, ...why) => ({ prio: null, code, why, price: [], estimate: null });
  if (DISMISSED.includes(ad.label)) return out("markt", ad.label === "redan_sald" ? "Du har märkt den som såld." : "Du har märkt den som ointressant.");
  if (Date.parse(ad.end_at) <= now) return out("avslutad", "Annonsen är avslutad.");
  if (ad.source !== "tradera" && now - Date.parse(ad.first_seen) > KEEP_DAYS * DAY) return out("gammal", `Upptäckt för mer än ${KEEP_DAYS} dagar sedan.`);

  const k = known(ad);
  const s = signals(ad);
  const unpriced = ad.price_doubt || !(ad.buy_ore > 0 || ad.bid_ore > 0);
  const noPrice = ad.price_doubt ? "Oklart om priset gäller hela partiet." : "Pris saknas.";

  if (k) {
    const what = `${k.n} ${k.n === 1 ? "figur" : "figurer"} ${FOUND_BY[k.by]}${k.n ? `: ${listed(k.counts)}` : ""}.`;
    const o = offers(ad, k.counts, values);
    const price = [o.buy?.estimate.status === "klar" ? buyText(o.buy) : null, o.bid?.estimate.status === "klar" ? bidText(ad, o.bid) : null].filter(Boolean);
    const estimate = (o.buy ?? o.bid)?.estimate ?? null;
    const done = (prio, code, ...more) => ({ prio, code, why: [what, ...more], price: unpriced ? [noPrice] : price, estimate: unpriced ? null : estimate });
    const sure = k.by !== "bild";
    const plus = o.buy?.estimate.profit_ore > 0;
    if (k.n < MIN_FIGURES) {
      if (k.n >= FEW_BUT_GOOD && plus && !unpriced) return done("C", "fa_men_lonsamt", "Färre än sex figurer, men vinst till fast pris.");
      if (!sure && s.points >= 3) return done("C", "bild_mot_text", `Texten tyder på ett större parti: ${s.texts.join(", ")}.`);
      const who = k.n > 0 && wanted(ad, k);
      if (who) return done("C", "ryttare_fjord", `${who} går vidare även när de är få.`);
      return done(null, "for_fa", `Färre än ${MIN_FIGURES} figurer.`);
    }
    if (!(k.counts.horses + k.counts.foals + k.counts.riders > 0)) {
      if (["du", "gemini"].includes(k.by)) return done(null, "inga_hastar", "Inga hästar eller ryttare att räkna med.");
      // Antalet är känt men inte vad det är: kalkylen kan inte sätta något värde.
      if (ad.wild) return { ...done("C", "andra_djur", "Verkar vara andra djur än hästar, som kalkylen räknar som 0 kr."), estimate: null };
      const m = offers(ad, mixed(k.n), values);
      const ok = unpriced || fits(m.buy) || fits(m.bid);
      const named = ad.reasons.some((r) => ["hastar_plural", "ryttare_plural"].includes(r));
      return { ...done(ok ? (named ? "B" : "C") : null, ok ? "okand_sort" : "for_dyrt", ok ? "Vilka figurer det är framgår inte." : "För dyrt även om hälften är ryttare."), price: unpriced ? [noPrice] : [], estimate: null };
    }
    if (unpriced) return done("B", "parti_utan_pris");
    if (plus || fits(o.bid, o.bid?.good)) return done(sure ? "A" : "B", plus ? "parti_plus" : "parti_auktion", ...(sure ? [] : ["Den lokala räkningen är osäker."]));
    if (fits(o.bid)) return done("B", "parti_auktion");
    const best = offers(ad, mixed(k.n), values);
    if (["text", "bild"].includes(k.by) && (fits(best.buy) || fits(best.bid))) return done("C", "parti_minus", "Går minus på de kända antalen, men kan gå ihop om det finns ryttare med.");
    return done(null, "for_dyrt", "För dyrt för antalet.");
  }

  // Okänt antal räcker aldrig för att sortera bort. Det gör bara det annonsen faktiskt säger.
  const who = wanted(ad, null);
  if (!who && s.points < 2) {
    const has = (r) => ad.reasons.includes(r);
    if (ad.reasons.some((r) => NOT_SCHLEICH.includes(r))) return out("annat", "Verkar vara en annan serie eller ett annat märke.");
    if (has("bara_tillbehor")) return out("tillbehor", "Bara tillbehör enligt rubriken.");
    if (ad.models === 1) return out("en_produkt", "Ett enda modellnummer, alltså en färdig produkt.");
    if (ad.wild && !has("flera_skogsdjur")) return out("andra_djur", "Rubriken nämner ett enda djur, och det är ingen häst.");
    if (ad.title && OPEN_COUNT.some(has) && !["svag_partisignal", "familj", "bara_marke", "blandade_marken"].some(has) && !SEVERAL.test(toSwedish(ad.title)) && !(ad.buy_ore >= BARE_PRICE_ORE)) return out("en_figur", "Rubriken beskriver en enda figur.");
  }
  const list = ad.reasons.includes("sokordslista");
  const why = [`Antalet är okänt.${list ? " Rubriken är bara sökord." : ""}${s.texts.length ? ` Tecken på parti: ${s.texts.join(", ")}.` : ""}`, ...(who ? [`${who} går vidare även när de är få.`] : [])];
  const code = s.points >= 2 ? "tecken" : who ? "ryttare_fjord" : "antal_okant";
  if (unpriced) return { prio: s.points >= 3 && !list ? "B" : "C", code, why, price: [noPrice], estimate: null };
  const n = needed(ad, values);
  const price = [ad.bid_ore > 0 ? `${ad.price_kind === "utrop" ? "Utrop" : "Bud nu"} ${kr(ad.bid_ore)}, inte slutpriset.` : null, ad.buy_ore > 0 ? `Köp nu ${kr(ad.buy_ore)}.` : null, n == null ? `Går inte plus ens med ${MANY} hästar.` : `Går plus vid minst ${n} ${n === 1 ? "häst" : "hästar"}.`].filter(Boolean);
  return { prio: s.points >= 3 && !list && n != null && n <= 20 ? "B" : "C", code, why, price: [price.join(" ")], estimate: null };
}

// ---------- Från databasens rader ----------
const ore = (v) => (v > 0 ? Math.round(v * 100) : null);
const jsonOf = (s) => (typeof s === "string" ? JSON.parse(s) : (s ?? null));

// Det säkraste antalet: din rättelse, Gemini och sist den lokala bildanalysen. other heter unknown i kalkylen.
export function foundOf({ lot, correction, image }) {
  if (lot?.mine?.checked) return { by: "du", counts: lot.mine.counts };
  if (lot?.agent) return { by: "gemini", counts: lot.agent.counts };
  if (correction) return { by: "du", counts: { ...correction, unknown: 0 } };
  const c = jsonOf(image)?.counts;
  // Övriga föremål i den lokala analysen är oftast tillbehör, så de räknas inte som figurer.
  return c ? { by: "bild", counts: { horses: c.horses, foals: c.foals, riders: c.riders, people: c.people, unknown: 0 } } : null;
}

// En rad ur scout_hits. Rubriken sparas inte för Tradera: antalen läses när annonsen hittas.
export function traderaAd(r, found = null) {
  const text = jsonOf(r.text_result)?.counts;
  const horses = r.horses ?? text?.horses ?? null;
  const riders = r.riders ?? text?.riders ?? null;
  const foals = r.horses == null ? (text?.foals ?? null) : null;
  // "10 figurer" i rubriken och "10 hästar" i beskrivningen är samma figurer.
  const loose = Math.max(r.figures ?? 0, r.unspecified ?? 0) - (horses ?? 0) - (riders ?? 0) - (foals ?? 0);
  return {
    source: "tradera", title: null, reasons: (r.b_reasons ?? "").split(",").filter(Boolean), models: (r.model_numbers ?? "").split(",").filter(Boolean).length, wild: false, price_doubt: false,
    text: { horses, foals, riders, people: null, unknown: loose > 0 ? loose : null },
    buy_ore: ore(r.buy_now), bid_ore: ["bud", "utrop"].includes(r.price_kind) ? ore(r.price) : null, price_kind: r.price_kind,
    shipping_ore: jsonOf(r.text_result)?.shipping_ore ?? null, end_at: r.end_at, first_seen: r.first_seen, label: r.label ?? null, found,
  };
}

// En rad ur scout_external.
export function externalAd(r, found = null) {
  const d = read(r.title, jsonOf(r.data) ?? {});
  const doubt = ["styckpris", "prisgrund_oklar", "symboliskt_pris", "prisfel"].some((x) => (d.reasons ?? []).includes(x));
  return {
    source: r.source, title: r.title && spelled(r.title), reasons: d.reasons ?? [], models: d.model_numbers?.length ?? 0, wild: (d.wild ?? []).length > 0 && !/hast|ryttare/.test((d.reasons ?? []).join()),
    price_doubt: doubt || (r.title ? assessPrice({ title: r.title }).basis === "unit" : false), buy_ore: d.price_ore > 0 ? d.price_ore : null, bid_ore: null, price_kind: "fast",
    incl_fee_ore: d.incl_fee_ore ?? null, shipping_ore: d.shipping_ore ?? null, end_at: null, first_seen: r.first_seen, label: r.label ?? null, found,
  };
}
