// Gallringen i Inköparen (docs/GALLRING.md): är annonsen ett större parti, och är den värd att titta på först?
// Regler på det som redan är insamlat. Ren logik utan nät, databas och AI. Påverkar varken insamling eller notiser.
import { assessPrice } from "./external/assess.js";
import { readLot } from "./lotvalue.js";
import { DEFAULT_VALUES, maxPrices, valuate } from "../public/lotcalc.js";

export const MIN_FIGURES = 6; // så många figurer är ett parti
const FEW_BUT_GOOD = 4; // fyra eller fem figurer får vara med om de ger vinst till fast pris
const PRICE_HINT_ORE = 15_000; // en ensam figur kostar sällan mer
const BARE_PRICE_ORE = 30_000; // samma sak när rubriken inte säger något alls
const MANY = 30; // dyrare än så här många figurer är värda: för dyrt även för ett stort parti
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
  if (ad.found) return { ...ad.found, n: sum(ad.found.counts) };
  return null;
}

// Tecken på ett parti när antalet är okänt. 2 räcker för C, 3 för B.
function signals(ad) {
  const has = (r) => ad.reasons.includes(r);
  const price = Math.max(ad.buy_ore ?? 0, ad.bid_ore ?? 0);
  const hits = [];
  const add = (points, text) => hits.push({ points, text });
  if (has("hastar_plural")) add(2, "hästar i plural");
  if (has("ryttare_plural")) add(2, "ryttare i plural");
  if (has("partiord")) add(has("hastar_plural") || has("ryttare_plural") ? 1 : 2, "ordet paket, samling eller liknande");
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
  for (let n = 1; n <= MANY; n++) {
    const o = offers(ad, { horses: n }, values);
    if ([o.bid, o.buy].some((x) => fits(x))) return n;
  }
  return null;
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

  const why = s.texts.length ? `Antalet är okänt. Tecken på parti: ${s.texts.join(", ")}.` : "Antalet är okänt och inget tyder på ett parti.";
  if (s.points < 2) return out("inga_tecken", why);
  if (unpriced) return { prio: s.points >= 3 ? "B" : "C", code: "tecken", why: [why], price: [noPrice], estimate: null };
  const n = needed(ad, values);
  const most = offers(ad, mixed(MANY), values);
  if (n == null && !fits(most.buy) && !fits(most.bid)) return out("for_dyrt", why, `För dyrt även för ${MANY} figurer varav hälften ryttare.`);
  const price = [ad.bid_ore > 0 ? `${ad.price_kind === "utrop" ? "Utrop" : "Bud nu"} ${kr(ad.bid_ore)}, inte slutpriset.` : null, ad.buy_ore > 0 ? `Köp nu ${kr(ad.buy_ore)}.` : null, n == null ? `Kräver ryttare: går inte plus ens med ${MANY} hästar.` : `Går plus vid minst ${n} ${n === 1 ? "häst" : "hästar"}.`].filter(Boolean);
  return { prio: s.points >= 3 && n != null && n <= 20 ? "B" : "C", code: "tecken", why: [why], price: [price.join(" ")], estimate: null };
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
  const d = jsonOf(r.data) ?? {};
  const doubt = ["styckpris", "prisgrund_oklar", "symboliskt_pris", "prisfel"].some((x) => (d.reasons ?? []).includes(x));
  return {
    source: r.source, title: r.title, reasons: d.reasons ?? [], models: d.model_numbers?.length ?? 0, wild: (d.wild ?? []).length > 0 && !/hast|ryttare/.test((d.reasons ?? []).join()),
    price_doubt: doubt || (r.title ? assessPrice({ title: r.title }).basis === "unit" : false), buy_ore: d.price_ore > 0 ? d.price_ore : null, bid_ore: null, price_kind: "fast",
    incl_fee_ore: d.incl_fee_ore ?? null, shipping_ore: d.shipping_ore ?? null, end_at: null, first_seen: r.first_seen, label: r.label ?? null, found,
  };
}
