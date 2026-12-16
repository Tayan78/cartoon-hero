// Finlandssajten: HTML-mallar. Allt som kommer från data escapas med esc().
// Finska sidor visar euro först (cirka, dagens ECB-kurs) och SEK inom parentes –
// köpet sker i SEK på Tradera. Svenska sidor visar kronor.
import { LANGS, OLD, SITE_CATS, catSlug, conditionText, slugify } from "./model.js";

const cap = (s) => (s ? s[0].toUpperCase() + s.slice(1) : s);
export const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

const MONTHS_SV = ["januari", "februari", "mars", "april", "maj", "juni", "juli", "augusti", "september", "oktober", "november", "december"];
export function dateText(iso, lang) {
  const m = String(iso ?? "").match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!m) return "";
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  return lang === "fi" ? `${d}.${mo}.${y}` : `${d} ${MONTHS_SV[mo - 1]} ${y}`;
}
const nf = (n, lang) => new Intl.NumberFormat(lang === "fi" ? "fi-FI" : "sv-SE").format(n);

// SEK → euro avrundat till tiotal cent, t.ex. 99 kr / 11,28 = "8,80 €".
export const eurValue = (sek, rate) => (sek && rate ? Math.max(0.1, Math.round((10 * sek) / rate) / 10) : null);
export const eurText = (sek, rate) => {
  const v = eurValue(sek, rate);
  return v == null ? null : `${v.toFixed(2).replace(".", ",")} €`;
};
// Pris som text: fi "n. 8,80 € (99 SEK)", sv "99 kr".
export function priceText(sek, rate, lang) {
  if (sek == null) return "";
  if (lang === "fi") {
    const e = eurText(sek, rate);
    return e ? `n. ${e} (${sek} SEK)` : `${sek} SEK`;
  }
  return `${sek} kr`;
}

export const SEARCH = { fi: "haku", sv: "sok" };

export const T = {
  fi: {
    home: "Etusivu", tagline: "Käytettyjä Schleich-figuureja Ruotsista, toimitus Suomeen", hero: "Käytetyt Schleich-hevoset, ratsastajat ja tallit", buy: "Osta Traderasta →", bid: "Tee tarjous Traderassa →",
    until: (d) => `Saatavilla ${d} asti`, endsAuction: (d) => `Huutokauppa päättyy ${d}`,
    shipFi: (kr, rate) => `Toimitus Suomeen alkaen ${priceText(kr, rate, "fi")}, seurattava paketti. Lähetetään Ruotsista 2 arkipäivän kuluessa.`,
    shipNone: "Toimitus Suomeen: katso hinta Traderasta. Lähetetään Ruotsista 2 arkipäivän kuluessa.",
    currency: "Hinta veloitetaan Traderassa Ruotsin kruunuina (SEK). Pankkisi muuntaa sen euroiksi, joten summa voi poiketa hieman.",
    sold: "Myyty", soldNote: "Tämä figuuri on jo myyty. Katso samankaltaiset alta.",
    facts: { model: "Tuotenumero", breed: "Rotu", made: "Valmistettu", status: "Tila", line: "Sarja", cond: "Kunto" },
    retired: "Poistunut valikoimasta", current: "Valikoimassa", desc: "Kuvaus",
    descText: (p) => `${p.title}. ${p.retired && p.retired_year ? `Poistunut valikoimasta ${p.retired_year}. ` : ""}Kuvissa juuri tämä yksilö. Pakataan huolellisesti kuplapussiin. Yhdistän mielelläni postitukset, jos ostat useamman figuurin.`,
    how: "Näin ostat Traderasta", howSteps: ["Paina ”Osta Traderasta”. Tradera on Ruotsin suurin verkkokauppapaikka.", "Luo maksuton tili ja maksa Traderan kautta. Ostoksesi kuuluu Traderan ostajansuojan piiriin.", "Lähetän paketin Suomeen seurattavana 2 arkipäivän kuluessa."],
    trust: "Luotettava myyjä", reviews: (n) => `${nf(n, "fi")} arvostelua`, last12: (p, n) => `${p} positiivista, ${n} negatiivista / 12 kk`,
    vintedSub: (s, p) => `${nf(s, "fi")} myytyä · ${nf(p, "fi")} positiivista`,
    ticks: ["Kuvissa juuri tämä yksilö, ei mainoskuvia", "Traderan ostajansuoja, maksu Traderan kautta", "Seurattava paketti, lähetys 2 arkipäivässä", "Kysy mitä vain Traderan viesteillä"],
    quoteNote: "Ostaja Traderassa", similar: "Katso myös", latest: "Uusimmat figuurit", count: (n) => `${n} myynnissä`,
    empty: "Ei figuureja myynnissä juuri nyt. Uusia tulee viikoittain. Katso myös Vinted-profiilini.",
    breedStats: (s, label) => (s ? `Schleich on valmistanut ${s.n} ${label.toLowerCase()} -figuuria vuosina ${s.first}-${s.last}.` : ""),
    breedsTitle: "Hevosrodut", moreBreeds: (n) => `Näytä kaikki rodut (${n})`, lessBreeds: "Näytä vähemmän", oldIntro: "Figuurit, jotka ovat poistuneet Schleichin valikoimasta viimeistään 2015.",
    foot: "Kaikki kuvat ovat omiani ja näyttävät juuri myytävän yksilön. Ei virallinen Schleich-sivusto; Schleich on Schleich GmbH:n tavaramerkki.",
    notFound: "Sivua ei löytynyt", photo: "Kuva", lang: "Kieli", menu: "Kategoriat",
    aboutTitle: "Tietoa myyjästä", faqTitle: "Usein kysyttyä", updated: (d) => (d ? `Tiedot päivitetty ${d}.` : ""),
    aboutText: (d, c) => [
      `Myyn käytettyjä Schleich-figuureja Ruotsista Traderassa ja Vintedissä.${c.vinted ? ` Vintedissä olen myynyt ${nf(c.vinted.sold, "fi")} tuotetta ja saanut ${nf(c.vinted.reviews, "fi")} arvostelua.` : ""}${d.feedback ? ` Traderassa minulla on ${nf(d.feedback.total, "fi")} arvostelua, viimeisen 12 kuukauden aikana ${d.feedback.last12.pos} positiivista ja ${d.feedback.last12.neg} negatiivista.` : ""}`,
      "Kuvaan jokaisen figuurin itse, ja kuvissa näkyy juuri se yksilö, jonka saat. Tuotenumero, rotu ja valmistusvuodet tarkistetaan Schleichin luettelotiedoista.",
      "Kaupat tehdään Traderassa, Ruotsin suurimmalla verkkokauppapaikalla. Maksu kulkee Traderan kautta, joten ostoksesi kuuluu Traderan ostajansuojan piiriin.",
      "Sivusto laskee käyntejä nimettömästi: ei evästeitä, ei IP-osoitteita eikä mitään, mistä kävijän voisi tunnistaa.",
    ],
    protect: "Lue Traderan ostajansuojasta",
    faq: () => [
      ["Onko ostaminen turvallista?", "Kyllä. Maksat Traderan kautta, joten ostoksesi kuuluu Traderan ostajansuojan piiriin. Myyn myös Vintedissä, jossa jokainen ostos kuuluu Vintedin ostajansuojaan. Arvosteluni molemmissa palveluissa näkyvät tällä sivulla."],
      ["Toimitatko Suomeen?", "Kyllä. Kaikki suomenkielisellä sivulla näkyvät figuurit voi ostaa Suomeen. Toimituksen hinta näkyy jokaisen figuurin kohdalla, ja paketti lähetetään seurattavana 2 arkipäivän kuluessa."],
      ["Miten maksan?", "Ostat ja maksat Traderassa. Hinta veloitetaan Ruotsin kruunuina (SEK), ja pankkisi muuntaa sen euroiksi. Sivulla näkyvät euromääräiset hinnat ovat suuntaa-antavia."],
      ["Missä kunnossa figuurit ovat?", "Figuurit ovat käytettyjä. Kunto kerrotaan jokaisen figuurin kohdalla, ja kuvissa näkyy juuri myytävä yksilö."],
      ["Voinko ostaa useamman figuurin samalla postituksella?", "Kyllä. Yhdistän mielelläni postitukset, kun ostat useamman figuurin."],
      ["Mistä tiedän, mikä figuuri on kyseessä?", "Jokaisen figuurin kohdalla on Schleichin tuotenumero, esimerkiksi 13739, sekä rotu ja valmistusvuodet. Voit hakea tuotenumerolla myös hakukentästä."],
    ],
    search: "Hae", searchPh: "Hae numerolla, rodulla tai nimellä", searchTitle: "Haku", searchNone: "Ei osumia. Kokeile tuotenumeroa (esim. 13739) tai rotua (esim. arabi).", searchAll: "Näytä kaikki osumat",
    sort: "Järjestys", sorts: [["new", "Uusimmat"], ["cheap", "Halvimmat"], ["dear", "Kalleimmat"], ["oldest", "Vanhimmat figuurit"]],
    allBreeds: "Kaikki rodut", oldChip: "Vanhat (ennen 2016)", shown: (n) => `${n} näkyvissä`,
  },
  sv: {
    home: "Start", tagline: "Begagnade Schleich-figurer, skickas inom 2 vardagar", hero: "Begagnade Schleich-hästar, ryttare och stall", buy: "Köp på Tradera →", bid: "Lägg bud på Tradera →",
    until: (d) => `Tillgänglig t.o.m. ${d}`, endsAuction: (d) => `Auktionen slutar ${d}`,
    shipFi: (kr) => `Frakt till Finland från ${kr} kr, spårbart paket. Skickas inom 2 vardagar.`,
    shipNone: "Frakt: se Tradera. Skickas inom 2 vardagar.",
    currency: "",
    sold: "Såld", soldNote: "Den här figuren är redan såld. Se liknande nedan.",
    facts: { model: "Artikelnummer", breed: "Ras", made: "Tillverkad", status: "Status", line: "Serie", cond: "Skick" },
    retired: "Utgått ur sortimentet", current: "I sortimentet", desc: "Beskrivning",
    descText: (p) => p.description || `${p.title}. Bilderna visar exakt det här exemplaret.`,
    how: "Så köper du på Tradera", howSteps: ["Tryck på ”Köp på Tradera”.", "Logga in eller skapa ett gratis konto och betala via Tradera. Köpet omfattas av Traderas köparskydd.", "Jag skickar paketet spårbart inom 2 vardagar."],
    trust: "Trygg säljare", reviews: (n) => `${nf(n, "sv")} omdömen`, last12: (p, n) => `${p} positiva, ${n} negativa senaste 12 mån`,
    vintedSub: (s, p) => `${nf(s, "sv")} sålda · ${nf(p, "sv")} positiva`,
    ticks: ["Bilderna visar exakt det här exemplaret", "Traderas köparskydd, betalning via Tradera", "Spårbart paket, skickas inom 2 vardagar", "Fråga gärna via Traderas meddelanden"],
    quoteNote: "Köpare på Tradera", similar: "Se även", latest: "Senaste figurerna", count: (n) => `${n} till salu`,
    empty: "Inga figurer till salu just nu. Nya kommer varje vecka. Titta gärna på min Vinted-profil.",
    breedStats: (s, label) => (s ? `Schleich har gjort ${s.n} figurer av rasen ${label.toLowerCase()} mellan ${s.first} och ${s.last}.` : ""),
    breedsTitle: "Hästraser", moreBreeds: (n) => `Visa alla raser (${n})`, lessBreeds: "Visa färre", oldIntro: "Figurer som utgick ur Schleichs sortiment senast 2015.",
    foot: "Alla bilder är mina egna och visar exakt det exemplar som säljs. Inte en officiell Schleich-sajt; Schleich är ett varumärke som tillhör Schleich GmbH.",
    notFound: "Sidan finns inte", photo: "Bild", lang: "Språk", menu: "Kategorier",
    aboutTitle: "Om säljaren", faqTitle: "Vanliga frågor", updated: (d) => (d ? `Uppgifterna uppdaterades ${d}.` : ""),
    aboutText: (d, c) => [
      `Jag säljer begagnade Schleich-figurer på Tradera och Vinted.${c.vinted ? ` På Vinted har jag sålt ${nf(c.vinted.sold, "sv")} varor och fått ${nf(c.vinted.reviews, "sv")} omdömen.` : ""}${d.feedback ? ` På Tradera har jag ${nf(d.feedback.total, "sv")} omdömen, de senaste 12 månaderna ${d.feedback.last12.pos} positiva och ${d.feedback.last12.neg} negativa.` : ""}`,
      "Jag fotograferar varje figur själv, och bilderna visar exakt det exemplar du får. Artikelnummer, ras och tillverkningsår kontrolleras mot Schleichs katalogdata.",
      "Köpet görs på Tradera, Sveriges största marknadsplats. Betalningen går via Tradera, så köpet omfattas av Traderas köparskydd.",
      "Sajten räknar besök anonymt: inga cookies, inga IP-adresser och inget som kan identifiera en besökare.",
    ],
    protect: "Läs om Traderas köparskydd",
    faq: () => [
      ["Är det tryggt att köpa?", "Ja. Du betalar via Tradera, så köpet omfattas av Traderas köparskydd. Jag säljer också på Vinted, där varje köp omfattas av Vinteds köparskydd. Mina omdömen från båda ställena syns på den här sidan."],
      ["Skickar du till Finland och övriga EU?", "Ja, för de figurer där det står frakt till Finland. Priset för frakten står vid varje figur, och paketet skickas spårbart inom 2 vardagar."],
      ["Hur betalar jag?", "Du köper och betalar på Tradera."],
      ["Vilket skick har figurerna?", "Figurerna är begagnade. Skicket står vid varje figur, och bilderna visar exakt det exemplar som säljs."],
      ["Kan jag samfrakta flera figurer?", "Ja. Jag samfraktar gärna när du köper flera figurer."],
      ["Hur vet jag vilken figur det är?", "Vid varje figur står Schleichs artikelnummer, till exempel 13739, samt ras och tillverkningsår. Du kan också söka på artikelnumret i sökrutan."],
    ],
    search: "Sök", searchPh: "Sök på nummer, ras eller namn", searchTitle: "Sök", searchNone: "Inga träffar. Prova ett artikelnummer (t.ex. 13739) eller en ras (t.ex. arab).", searchAll: "Visa alla träffar",
    sort: "Sortera", sorts: [["new", "Nyast"], ["cheap", "Billigast"], ["dear", "Dyrast"], ["oldest", "Äldsta figurerna"]],
    allBreeds: "Alla raser", oldChip: "Gamla (före 2016)", shown: (n) => `${n} visas`,
  },
};

// --- Introtexter (SEO): startsidans ruta och en egen text per kategori- och rassida ---
// Byggs av det som faktiskt finns till salu (antal, raser, kön, år), så varje sida får
// unik text med de ord finländarna söker på. Inga tankstreck.
const PARTITIVE_FI = { tamma: "tammoja", ori: "oreja", varsa: "varsoja", ruuna: "ruunia", "vuotias varsa": "varsoja" };
const PLURAL_SV = { sto: "ston", hingst: "hingstar", föl: "föl", valack: "valacker", åring: "åringar" };
const listText = (words, lang) => (words.length < 2 ? words.join("") : `${words.slice(0, -1).join(", ")} ${lang === "fi" ? "ja" : "och"} ${words.at(-1)}`);
const topBy = (items, key, n) => {
  const m = new Map();
  for (const p of items) {
    const v = key(p);
    if (v) m.set(v, (m.get(v) ?? 0) + 1);
  }
  return [...m].sort((a, b) => b[1] - a[1]).slice(0, n).map(([v]) => v);
};
const isHorse = (p) => p.category === "hevoset";
// Rasnamn mitt i en mening med liten bokstav (utom förkortningar som PRE och KWPN).
const lowerName = (s) => (/^[A-ZÅÄÖ]{2,}\b/.test(s) ? s : s.charAt(0).toLowerCase() + s.slice(1));

export function homeIntro(site, lang) {
  const n = site.active.length;
  const h = site.active.filter(isHorse).length;
  return lang === "fi"
    ? `Lelutallista löydät käytettyjä Schleich-hevosia, ratsastajia ja tarvikkeita. Valikoimassa on myös vanhoja ja harvinaisia malleja, joita ei enää myydä kaupoissa. Juuri nyt myynnissä on ${n} figuuria, joista ${h} hevosta.`
    : `På Lelutalli hittar du begagnade Schleich-hästar, ryttare och tillbehör. Här finns också gamla och sällsynta modeller som inte längre säljs i butik. Just nu finns ${n} figurer till salu, varav ${h} hästar.`;
}
export const HOME_BADGES = {
  fi: ["📦 Toimitus Suomeen", "🛡️ Traderan ostajansuoja", "📷 Omat kuvat jokaisesta figuurista"],
  sv: ["📦 Skickas inom 2 vardagar", "🛡️ Traderas köparskydd", "📷 Egna bilder på varje figur"],
};

export function categoryIntro(catId, items, lang) {
  const fi = lang === "fi";
  const n = items.length;
  const oldest = Math.min(...items.map((p) => p.release_year ?? 9999));
  const hasOld = items.some((p) => p.old);
  switch (catId) {
    case "hevoset": {
      const breeds = new Set(items.map((p) => p.breed).filter(Boolean)).size;
      const top = topBy(items, (p) => (fi ? p.breed_fi : p.breed_sv), 3).map(lowerName);
      const sexes = topBy(items, (p) => (fi ? p.sex_fi : p.sex_sv), 4).map((s) => (fi ? PARTITIVE_FI[s] : PLURAL_SV[s]) ?? s);
      const kinds = sexes.length ? listText([...new Set(sexes)], lang) : fi ? "hevosia" : "hästar";
      return fi
        ? `Käytettyjä Schleich-hevosia: ${kinds}${breeds > 1 ? ` ${breeds} rodusta` : ""}${top.length ? `, esimerkiksi ${listText(top, lang)}` : ""}. Myynnissä nyt ${n} hevosta${hasOld ? ", joukossa myös vanhoja ja harvinaisia malleja" : ""}.`
        : `Begagnade Schleich-hästar: ${kinds}${breeds > 1 ? ` av ${breeds} raser` : ""}${top.length ? `, till exempel ${listText(top, lang)}` : ""}. Just nu ${n} hästar till salu${hasOld ? ", bland dem gamla och sällsynta modeller" : ""}.`;
    }
    case "ratsastajat":
      return fi
        ? `Käytettyjä Schleich-ratsastajia, hoitajia ja muita ukkeleita hevosleikkeihin.${hasOld ? " Mukana myös vanhoja ratsastajia, jotka ovat poistuneet valikoimasta." : ""} Myynnissä nyt ${n} figuuria.`
        : `Begagnade Schleich-ryttare, skötare och andra figurer till hästleken.${hasOld ? " Här finns också gamla ryttare som har utgått ur sortimentet." : ""} Just nu ${n} figurer till salu.`;
    case "tallit":
      return fi ? `Schleich-talleja, setteja ja leikkisarjoja hevosille ja ratsastajille. Myynnissä nyt ${n} kpl.` : `Schleich-stall, set och lekset för hästar och ryttare. Just nu ${n} till salu.`;
    case "tarvikkeet":
      return fi
        ? `Satuloita, suitsia ja muita tarvikkeita Schleich-hevosille, myös yksittäisiä osia seteistä. Myynnissä nyt ${n} tuotetta.`
        : `Sadlar, träns och andra tillbehör till Schleich-hästar, även enskilda delar ur set. Just nu ${n} till salu.`;
    case "elaimet":
      return fi ? `Käytettyjä Schleich-eläimiä: maatilan eläimiä, villieläimiä ja lemmikkejä. Myynnissä nyt ${n} figuuria.` : `Begagnade Schleich-djur: gårdsdjur, vilda djur och husdjur. Just nu ${n} figurer till salu.`;
    case "fantasia":
      return fi ? `Schleich Bayala -keijuja, yksisarvisia ja muita fantasiahahmoja. Myynnissä nyt ${n} figuuria.` : `Schleich Bayala: älvor, enhörningar och andra fantasyfigurer. Just nu ${n} figurer till salu.`;
    case "smurffit":
      return fi ? `Käytettyjä Schleich-smurffeja, myös vanhoja malleja. Myynnissä nyt ${n} figuuria.` : `Begagnade Schleich-smurfar, även gamla modeller. Just nu ${n} till salu.`;
    case "vanhat":
      return fi
        ? `Vanhoja Schleich-hevosia ja ratsastajia, jotka ovat poistuneet valikoimasta viimeistään 2015.${oldest < 9999 ? ` Vanhimmat ovat vuodelta ${oldest}.` : ""} Myynnissä nyt ${n} figuuria.`
        : `Gamla Schleich-hästar och ryttare som utgick ur sortimentet senast 2015.${oldest < 9999 ? ` De äldsta är från ${oldest}.` : ""} Just nu ${n} figurer till salu.`;
    default:
      return "";
  }
}

export function breedIntro(b, lang) {
  const fi = lang === "fi";
  const label = lowerName(b.label);
  const sexes = topBy(b.items, (p) => (fi ? p.sex_fi : p.sex_sv), 4).map((s) => (fi ? PARTITIVE_FI[s] : PLURAL_SV[s]) ?? s);
  const first = fi
    ? `Schleich ${label}, käytettyjä figuureja${sexes.length ? `: ${listText([...new Set(sexes)], lang)}` : ""}. Myynnissä nyt ${b.items.length} kpl.`
    : `Begagnade Schleich-figurer av rasen ${label}${sexes.length ? `: ${listText([...new Set(sexes)], lang)}` : ""}. Just nu ${b.items.length} till salu.`;
  return [first, T[lang].breedStats(b.stats, b.label)].filter(Boolean).join(" ");
}

function head({ cfg, lang, title, desc, path, alt, noindex, jsonld }) {
  const robots = !cfg.index || noindex ? `<meta name="robots" content="noindex">` : "";
  const links = alt
    ? Object.entries(alt)
        .map(([l, p]) => `<link rel="alternate" hreflang="${l}" href="${esc(cfg.base_url + p)}">`)
        .join("") + (alt.fi ? `<link rel="alternate" hreflang="x-default" href="${esc(cfg.base_url + alt.fi)}">` : "")
    : "";
  return `<!doctype html><html lang="${lang}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)}</title><meta name="description" content="${esc(desc)}">${robots}
<link rel="canonical" href="${esc(cfg.base_url + path)}">${links}
<meta name="theme-color" content="#fbe4ec">${cfg.go_url ? `<meta name="lt-hit" content="${esc(cfg.go_url.replace(/\/go$/, "/hit"))}">` : ""}<link rel="icon" href="/favicon.ico" sizes="32x32"><link rel="icon" href="/assets/icons/favicon.svg" type="image/svg+xml"><link rel="apple-touch-icon" href="/apple-touch-icon.png"><link rel="manifest" href="/site.webmanifest"><link rel="preload" href="/assets/fonts/nunito.woff2" as="font" type="font/woff2" crossorigin><link rel="stylesheet" href="/assets/site.css"><script src="/assets/site.js" defer></script>${[jsonld].flat().filter(Boolean).map((j) => `<script type="application/ld+json">${JSON.stringify(j).replace(/</g, "\\u003c")}</script>`).join("")}</head>`;
}

// Sidhuvud: logga, kategorier (dator) / meny-knapp (mobil), sökruta, språkväxlare.
function header({ cfg, lang, site, alt, current }) {
  const t = T[lang];
  const cats = [...site.cats, ...(site.old.items.length ? [site.old] : [])];
  const link = (c) => `<a href="/${lang}/${c.slug}/"${c.id === current ? ' aria-current="page"' : ""}>${esc(c[lang])}</a>`;
  const breeds = site.breeds.slice(0, 16).map((b) => `<a href="/${lang}/${catSlug(SITE_CATS[0], lang)}/${b.slug}/">${esc(b.label)} <small>${b.items.length}</small></a>`).join("");
  const sw = LANGS.map((l) => `<a href="${esc(alt?.[l] ?? `/${l}/`)}" hreflang="${l}"${l === lang ? ' aria-current="true"' : ""}>${l.toUpperCase()}</a>`).join("");
  return (
    `<body><header><div class="wrap top"><a class="logo" href="/${lang}/">${esc(cfg.name)}</a>` +
    `<form class="search" action="/${lang}/${SEARCH[lang]}/" role="search"><input type="search" name="q" id="q" placeholder="${esc(t.searchPh)}" aria-label="${esc(t.search)}" autocomplete="off"><button type="submit">${esc(t.search)}</button><div class="sugg" hidden></div></form>` +
    `<div class="lang" role="group" aria-label="${esc(t.lang)}">${sw}</div></div>` +
    `<div class="wrap navrow"><nav class="cats">${cats.map(link).join("")}</nav>` +
    `<details class="menu"><summary>☰ ${esc(t.menu)}</summary><div class="menulist">${cats.map(link).join("")}${breeds ? `<p>${esc(t.breedsTitle)}</p><div class="menubreeds">${breeds}</div>` : ""}</div></details></div></header><main class="wrap">`
  );
}

export const ABOUT = { fi: "tietoa", sv: "om" };
// Traderas egen sida om köparskyddet (villkoren läses där).
const PROTECT_URL = "https://www.tradera.com/support/gb/posts/traderas-koeparskydd/";
const footer = (lang) =>
  `</main><footer><div class="wrap"><p><a href="/${lang}/${ABOUT[lang]}/">${esc(T[lang].aboutTitle)}</a> · <a href="/${lang}/${SEARCH[lang]}/">${esc(T[lang].searchTitle)}</a></p><p>${esc(T[lang].foot)}</p></div></footer></body></html>`;

// Strukturerad data (schema.org) som hjälper sökmotorer och AI-svar att förstå sidan.
const crumbsLd = (cfg, lang, parts) => ({
  "@context": "https://schema.org",
  "@type": "BreadcrumbList",
  itemListElement: [[`/${lang}/`, T[lang].home], ...parts].map(([href, name], i) => ({ "@type": "ListItem", position: i + 1, name, ...(href ? { item: cfg.base_url + href } : {}) })),
});
const sellerLd = (cfg) => ({
  "@context": "https://schema.org",
  "@type": "Organization",
  "@id": `${cfg.base_url}/#seller`,
  name: cfg.name,
  url: `${cfg.base_url}/`,
  sameAs: [`https://www.tradera.com/profile/feedback/${cfg.tradera.user_id}/${cfg.tradera.alias.toLowerCase()}`, cfg.vinted?.url].filter(Boolean),
});

const crumbsHtml = (lang, parts) => `<nav class="crumbs" aria-label="breadcrumb"><a href="/${lang}/">${T[lang].home}</a>${parts.map(([href, label]) => ` › ${href ? `<a href="${esc(href)}">${esc(label)}</a>` : `<span>${esc(label)}</span>`}`).join("")}</nav>`;

export function trustBox(lang, data, cfg) {
  const t = T[lang];
  const fb = data.feedback;
  const v = cfg.vinted;
  const stars = (r, n) => `<span class="stars"><span>★★★★★</span> ${esc(Number(r).toFixed(1).replace(".", ","))}<small>(${esc(nf(n, lang))})</small></span>`;
  const tr = fb
    ? `<a class="rate" href="https://www.tradera.com/profile/feedback/${cfg.tradera.user_id}/${esc(cfg.tradera.alias.toLowerCase())}" title="${esc(t.reviews(fb.total))}"><span class="badge b-tr">T</span><span><b>Tradera · ${esc(cfg.tradera.alias)}</b><small>${esc(t.last12(fb.last12.pos, fb.last12.neg))}</small></span>${stars(fb.score, fb.total)}</a>`
    : "";
  const vi = v ? `<a class="rate" href="${esc(v.url)}" title="${esc(t.reviews(v.reviews))}"><span class="badge b-vi">V</span><span><b>Vinted · ${esc(v.user)}</b><small>${esc(t.vintedSub(v.sold, v.positive))}</small></span>${stars(v.rating, v.reviews)}</a>` : "";
  const quotes = (fb?.comments ?? [])
    .slice(0, 2)
    .map((c) => `<blockquote>”${esc(c.text)}”<small>${esc(t.quoteNote)} · ${esc(dateText(c.date, lang))}</small></blockquote>`)
    .join("");
  return `<div class="trust"><h3>${t.trust}</h3>${tr}${vi}${quotes ? `<figure class="quotes">${quotes}</figure>` : ""}<ul class="ticks">${t.ticks.map((x) => `<li>${esc(x)}</li>`).join("")}</ul><a class="protect" href="${PROTECT_URL}" rel="noopener">${esc(t.protect)} →</a></div>`;
}

// Figurkort med data-attribut för filter och sortering (site.js).
function card(p, lang, rate) {
  const breed = lang === "fi" ? p.breed_fi : p.breed_sv;
  const sex = lang === "fi" ? p.sex_fi : p.sex_sv;
  const attrs = `data-price="${p.price ?? 0}" data-end="${esc(p.end_at ?? "")}" data-year="${p.release_year ?? 9999}"${breed ? ` data-breed="${esc(slugify(breed))}"` : ""}${sex ? ` data-sex="${esc(slugify(sex))}"` : ""}${p.old ? ' data-old="1"' : ""}`;
  return `<a class="card" href="${esc(p.langs[lang].path)}" ${attrs}><span class="thumb">${p.thumb ? `<img src="${esc(p.thumb)}" alt="" loading="lazy">` : ""}</span><span class="ct">${esc(p.langs[lang].title)}</span><span class="cp">${p.sold ? T[lang].sold : esc(priceText(p.price, rate, lang))}</span></a>`;
}

const grid = (items, lang, rate) => (items.length ? `<div class="grid">${items.map((p) => card(p, lang, rate)).join("")}</div>` : `<p class="empty">${esc(T[lang].empty)}</p>`);

// Filterrad för kategorisidor: sortering, raser (minst två), kön, gamla.
function filters(items, lang) {
  const t = T[lang];
  const count = (key) => {
    const m = new Map();
    for (const p of items) {
      const v = key(p);
      if (v) m.set(v, (m.get(v) ?? 0) + 1);
    }
    return [...m].sort((a, b) => b[1] - a[1]);
  };
  const breeds = count((p) => (lang === "fi" ? p.breed_fi : p.breed_sv));
  const sexes = count((p) => (lang === "fi" ? p.sex_fi : p.sex_sv));
  const old = items.filter((p) => p.old).length;
  const chip = (group, value, label, n) => `<button type="button" class="chip" data-group="${group}" data-value="${esc(value)}" aria-pressed="false">${esc(label)} <small>${n}</small></button>`;
  const rows = [];
  if (breeds.length >= 2) rows.push(`<div><div class="chips fold" role="group" data-rows="3">${breeds.map(([b, n]) => chip("breed", slugify(b), cap(b), n)).join("")}</div><button type="button" class="foldbtn" hidden data-more="${esc(t.moreBreeds(breeds.length))}" data-less="${esc(t.lessBreeds)}">${esc(t.moreBreeds(breeds.length))}</button></div>`);
  if (sexes.length >= 2) rows.push(`<div class="chips" role="group">${sexes.map(([s, n]) => chip("sex", slugify(s), cap(s), n)).join("")}${old && old < items.length ? chip("old", "1", t.oldChip, old) : ""}</div>`);
  else if (old && old < items.length) rows.push(`<div class="chips" role="group">${chip("old", "1", t.oldChip, old)}</div>`);
  return `<div class="filters"><label class="sort">${esc(t.sort)} <select id="sort">${t.sorts.map(([v, l]) => `<option value="${v}">${esc(l)}</option>`).join("")}</select></label><span class="shown" data-tpl="${esc(t.shown("#"))}">${esc(t.shown(items.length))}</span>${rows.join("")}</div>`;
}

// Lägsta frakt till Finland: Traderas egen frakt (DHL och PostNord, samma pris på alla
// annonser, cfg.ship_fi_from) eller annonsens eget EU-pris om det är lägre.
export function shipToFi(p, cfg) {
  if (!p.eu) return null;
  const prices = [p.ship_fi, cfg.ship_fi_from].filter((n) => Number(n) > 0).map(Number);
  return prices.length ? Math.min(...prices) : null;
}

// Offer med frakt till Finland (när fraktpriset är känt) och returvillkor: inga returer,
// köparskyddet går via Tradera.
export function offerLd(p, cfg, L) {
  const ship = shipToFi(p, cfg);
  const offer = {
    "@type": "Offer",
    price: String(p.price ?? 0),
    priceCurrency: "SEK",
    availability: `https://schema.org/${p.sold ? "SoldOut" : "InStock"}`,
    itemCondition: "https://schema.org/UsedCondition",
    url: cfg.base_url + L.path,
    seller: { "@id": `${cfg.base_url}/#seller` },
    hasMerchantReturnPolicy: {
      "@type": "MerchantReturnPolicy",
      applicableCountry: ["FI", "SE"],
      returnPolicyCategory: "https://schema.org/MerchantReturnNotPermitted",
    },
  };
  if (p.end_at && !p.sold) offer.priceValidUntil = String(p.end_at).slice(0, 10);
  if (ship != null) {
    offer.shippingDetails = {
      "@type": "OfferShippingDetails",
      shippingRate: { "@type": "MonetaryAmount", value: String(ship), currency: "SEK" },
      shippingDestination: { "@type": "DefinedRegion", addressCountry: "FI" },
      deliveryTime: {
        "@type": "ShippingDeliveryTime",
        handlingTime: { "@type": "QuantitativeValue", minValue: 0, maxValue: 2, unitCode: "DAY" },
        transitTime: { "@type": "QuantitativeValue", minValue: 2, maxValue: 6, unitCode: "DAY" },
      },
    };
  }
  return offer;
}

export function productPage(p, { cfg, data, site, lang }) {
  const t = T[lang];
  const L = p.langs[lang];
  const alt = Object.fromEntries(Object.entries(p.langs).map(([l, x]) => [l, x.path]));
  const cat = SITE_CATS.find((c) => c.id === p.category);
  const rate = data.eur_rate;
  const breedLabel = cap(lang === "fi" ? p.breed_fi : p.breed_sv);
  const breedSite = site.breeds.find((b) => b.key === p.breed);
  const crumbParts = [[`/${lang}/${catSlug(cat, lang)}/`, cat[lang]], ...(breedSite ? [[`/${lang}/${catSlug(cat, lang)}/${breedSite.slug}/`, breedSite.label]] : [])];
  const crumbs = crumbsHtml(lang, crumbParts);
  const h1 = esc(L.title).replace(/\(([^)]*)\)$/, '<span class="yr">($1)</span>');
  const gallery = p.images.length
    ? `<div class="gal">${p.images.map((src, i) => `<img src="${esc(src)}" alt="${esc(`${L.title}, ${t.photo} ${i + 1}`)}"${i ? ' loading="lazy"' : ' fetchpriority="high"'}>`).join("")}</div>${p.images.length > 1 ? `<div class="dots">${p.images.map((_, i) => `<span${i ? "" : ' class="on"'}></span>`).join("")}</div>` : ""}`
    : `<div class="gal"><div class="noimg"></div></div>`;
  const facts = [
    p.model && [t.facts.model, p.model],
    p.breed && breedLabel && [t.facts.breed, [breedLabel, lang === "fi" ? p.sex_fi : p.sex_sv].filter(Boolean).join(", ")],
    p.years && [t.facts.made, p.years],
    p.years && [t.facts.status, p.retired ? t.retired : t.current],
    p.line && [t.facts.line, p.line],
    [t.facts.cond, conditionText(p.condition, lang)],
  ].filter(Boolean);
  const go = cfg.go_url ? `${cfg.go_url}/${encodeURIComponent(p.id)}?l=${lang}` : p.url;
  const eurBig = lang === "fi" ? eurText(p.price, rate) : null;
  const priceHtml = p.sold
    ? `<b>${t.sold}</b>`
    : eurBig
      ? `<b>n. ${esc(eurBig)}</b><span>(${esc(p.price)} SEK)</span>`
      : `<b>${esc(p.price)} kr</b>`;
  const buyBox = p.sold
    ? `<p class="soldtag">${t.sold}</p><p class="ship">${t.soldNote}</p>`
    : `<p class="until"><i></i>${esc((p.auction ? t.endsAuction : t.until)(dateText(p.end_at, lang)))}</p><a class="buy" href="${esc(go)}" rel="nofollow">${p.auction ? t.bid : t.buy}</a><p class="ship">${esc(shipToFi(p, cfg) ? t.shipFi(shipToFi(p, cfg), rate) : t.shipNone)}${t.currency ? `<br><small>${esc(t.currency)}</small>` : ""}</p>`;
  const similar = site.active.filter((x) => x.id !== p.id && x.category === p.category).sort((a, b) => (b.breed === p.breed) - (a.breed === p.breed)).slice(0, 8);
  const product = {
    "@context": "https://schema.org",
    "@type": "Product",
    name: L.title,
    description: t.descText({ ...p, title: L.title }).slice(0, 300),
    ...(p.model ? { sku: p.model } : {}),
    brand: { "@type": "Brand", name: "Schleich" },
    image: p.images.slice(0, 3).map((i) => cfg.base_url + i),
    offers: offerLd(p, cfg, L),
  };
  const jsonld = [product, crumbsLd(cfg, lang, [...crumbParts, [null, L.title]])];
  const desc = `${L.title}${p.sold ? "" : `, ${priceText(p.price, rate, lang)}`}. ${t.tagline}.`;
  return (
    head({ cfg, lang, title: `${L.title} | ${cfg.name}`, desc, path: L.path, alt, noindex: p.sold, jsonld }) +
    header({ cfg, lang, site, alt, current: p.category }) +
    `${crumbs}<section class="prod"><div class="pics">${gallery}</div><div><h1>${h1}</h1>` +
    `<div class="price">${priceHtml}</div>${buyBox}` +
    trustBox(lang, data, cfg) +
    `<table class="facts"><tbody>${facts.map(([a, b]) => `<tr><th>${esc(a)}</th><td>${esc(b)}</td></tr>`).join("")}</tbody></table></div></section>` +
    `<section class="info"><div><h2>${t.desc}</h2><p>${esc(t.descText({ ...p, title: L.title })).replace(/\n/g, "<br>")}</p></div><div><h2>${t.how}</h2><ol>${t.howSteps.map((s) => `<li>${esc(s)}</li>`).join("")}</ol></div></section>` +
    (similar.length ? `<section class="more"><h2>${t.similar}</h2>${grid(similar, lang, rate)}</section>` : "") +
    footer(lang)
  );
}

export function listPage({ cfg, data, site, lang, title, intro, path, items, alt, current, crumbs = [], extra = "" }) {
  const sorted = [...items].sort((a, b) => String(b.end_at).localeCompare(String(a.end_at)));
  return (
    head({
      cfg, lang, title: `${title} | ${cfg.name}`, desc: intro || `${title}: ${T[lang].count(items.length)}. ${T[lang].tagline}.`, path, alt,
      jsonld: [
        crumbsLd(cfg, lang, [...crumbs, [null, title]]),
        { "@context": "https://schema.org", "@type": "ItemList", name: title, numberOfItems: items.length, itemListElement: sorted.slice(0, 50).map((p, i) => ({ "@type": "ListItem", position: i + 1, url: cfg.base_url + p.langs[lang].path, name: p.langs[lang].title })) },
      ],
    }) +
    header({ cfg, lang, site, alt, current }) +
    `${crumbsHtml(lang, [...crumbs, [null, title]])}<h1 class="lh">${esc(title)}</h1><p class="intro">${esc(intro)}</p>${extra}${items.length > 1 ? filters(items, lang) : ""}${grid(sorted, lang, data.eur_rate)}` +
    footer(lang)
  );
}

export function homePage({ cfg, data, site, lang }) {
  const t = T[lang];
  const tiles = [...site.cats, ...(site.old.items.length ? [site.old] : [])]
    .map((c) => {
      // Omslagsbild: fast bild ur config.covers om den finns, annars den dyraste figuren i
      // kategorin med foto som inte är en del ur ett set.
      const pool = c.items.filter((p) => p.thumb);
      const auto = [...(pool.some((p) => !p.part) ? pool.filter((p) => !p.part) : pool)].sort((a, b) => (b.price ?? 0) - (a.price ?? 0))[0];
      const fixed = cfg.covers?.[c.id];
      const cover = fixed ? { thumb: fixed } : auto;
      return `<a class="tile" href="/${lang}/${c.slug}/"><span class="tim">${cover ? `<img src="${esc(cover.thumb)}" alt="" loading="lazy">` : ""}</span><span class="tt"><b>${esc(c[lang])}</b><small>${esc(t.count(c.items.length))}</small></span></a>`;
    })
    .join("");
  const breeds = site.breeds.length ? `<h2>${t.breedsTitle}</h2><div class="chips fold" data-rows="3">${site.breeds.map((b) => `<a href="/${lang}/${catSlug(SITE_CATS[0], lang)}/${b.slug}/">${esc(b.label)} <small>${b.items.length}</small></a>`).join("")}</div><button type="button" class="foldbtn" hidden data-more="${esc(t.moreBreeds(site.breeds.length))}" data-less="${esc(t.lessBreeds)}">${esc(t.moreBreeds(site.breeds.length))}</button>` : "";
  const latest = [...site.active].sort((a, b) => String(b.end_at).localeCompare(String(a.end_at))).slice(0, 12);
  const alt = Object.fromEntries(LANGS.map((l) => [l, `/${l}/`]));
  return (
    head({
      cfg, lang, title: `${t.hero} | ${cfg.name}`, desc: homeIntro(site, lang), path: `/${lang}/`, alt,
      jsonld: [
        { "@context": "https://schema.org", "@type": "WebSite", name: cfg.name, url: `${cfg.base_url}/${lang}/`, inLanguage: lang, potentialAction: { "@type": "SearchAction", target: `${cfg.base_url}/${lang}/${SEARCH[lang]}/?q={q}`, "query-input": "required name=q" } },
        sellerLd(cfg),
      ],
    }) +
    header({ cfg, lang, site, alt }) +
    `<section class="hero"><div class="welcome"><h1>${esc(t.hero)}</h1><p>${esc(homeIntro(site, lang))}</p><ul class="badges">${HOME_BADGES[lang].map((b) => `<li>${esc(b)}</li>`).join("")}</ul></div><div class="tiles">${tiles}</div></section><div class="hometrust">${trustBox(lang, data, cfg)}</div>${breeds}<h2>${t.latest}</h2>${grid(latest, lang, data.eur_rate)}` +
    footer(lang)
  );
}

// Om säljaren + vanliga frågor (E-E-A-T: erfarenhet och förtroende, med riktiga siffror).
export function aboutPage({ cfg, data, site, lang }) {
  const t = T[lang];
  const path = `/${lang}/${ABOUT[lang]}/`;
  const alt = Object.fromEntries(LANGS.map((l) => [l, `/${l}/${ABOUT[l]}/`]));
  const faq = t.faq(data, cfg);
  return (
    head({
      cfg, lang, title: `${t.aboutTitle} | ${cfg.name}`, desc: t.aboutText(data, cfg)[0], path, alt,
      jsonld: [
        crumbsLd(cfg, lang, [[null, t.aboutTitle]]),
        sellerLd(cfg),
        { "@context": "https://schema.org", "@type": "FAQPage", mainEntity: faq.map(([q, a]) => ({ "@type": "Question", name: q, acceptedAnswer: { "@type": "Answer", text: a } })) },
      ],
    }) +
    header({ cfg, lang, site, alt }) +
    `${crumbsHtml(lang, [[null, t.aboutTitle]])}<section class="about"><h1 class="lh">${esc(t.aboutTitle)}</h1>${t.aboutText(data, cfg).map((x) => `<p>${esc(x)}</p>`).join("")}<div class="hometrust">${trustBox(lang, data, cfg)}</div>` +
    `<h2>${esc(t.faqTitle)}</h2><div class="faq">${faq.map(([q, a]) => `<details><summary>${esc(q)}</summary><p>${esc(a)}</p></details>`).join("")}</div>` +
    `<p class="updated">${esc(t.updated(dateText(data.generated, lang)))}</p></section>` +
    footer(lang)
  );
}

// Söksidan: tom i HTML, site.js fyller i träffarna från /<lang>/search.json.
export function searchPage({ cfg, site, lang }) {
  const t = T[lang];
  const path = `/${lang}/${SEARCH[lang]}/`;
  const alt = Object.fromEntries(LANGS.map((l) => [l, `/${l}/${SEARCH[l]}/`]));
  return (
    head({ cfg, lang, title: `${t.searchTitle} | ${cfg.name}`, desc: t.searchPh, path, alt, noindex: true }) +
    header({ cfg, lang, site, alt }) +
    `${crumbsHtml(lang, [[null, t.searchTitle]])}<h1 class="lh">${esc(t.searchTitle)}</h1><p class="intro" id="sres-info" data-none="${esc(t.searchNone)}" data-tpl="${esc(t.shown("#"))}"></p><div class="grid" id="sres"></div>` +
    footer(lang)
  );
}

// Sökindex: en rad per aktiv figur. k = sökbar text (titel, nummer, ras, alias, kön, kategori, svenska namnet).
export function searchIndex(site, lang, rate) {
  const norm = (s) =>
    String(s ?? "")
      .toLowerCase()
      .replace(/[åä]/g, "a")
      .replace(/ö/g, "o")
      .normalize("NFKD")
      .replace(/[\u0300-\u036f]/g, "")
      .replace(/[^a-z0-9]+/g, " ")
      .trim();
  return site.active.map((p) => {
    const cat = SITE_CATS.find((c) => c.id === p.category);
    const words = [p.langs[lang].title, p.model, p.breed_fi, p.breed_sv, ...(p.aliases ?? []), p.sex_fi, p.sex_sv, cat?.fi, cat?.sv, p.langs.sv?.title, p.old ? `${OLD.fi} ${OLD.sv}` : ""];
    return { u: p.langs[lang].path, t: p.langs[lang].title, p: priceText(p.price, rate, lang), i: p.images[0] ?? "", m: p.model ?? "", k: norm(words.filter(Boolean).join(" ")) };
  });
}

export const notFoundPage = ({ cfg, site }) =>
  head({ cfg, lang: "fi", title: `${T.fi.notFound} | ${cfg.name}`, desc: T.fi.notFound, path: "/404", noindex: true }) +
  header({ cfg, lang: "fi", site }) +
  `<h1 class="lh">${T.fi.notFound} · ${T.sv.notFound}</h1><p><a href="/fi/">${T.fi.home}</a> · <a href="/sv/">${T.sv.home}</a></p>` +
  footer("fi");

export function sitemap(cfg, urls) {
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls.map((u) => `<url><loc>${esc(cfg.base_url + u)}</loc></url>`).join("\n")}\n</urlset>\n`;
}

export const robots = (cfg) => (cfg.index ? `User-agent: *\nAllow: /\nSitemap: ${cfg.base_url}/sitemap.xml\n` : "User-agent: *\nDisallow: /\n");
