// Finlandssajten: HTML-mallar. Allt som kommer från data escapas med esc().
import { LANGS, SITE_CATS, catSlug, conditionText } from "./model.js";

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
export const eur = (sek, rate) => (sek && rate ? Math.max(1, Math.round(sek / rate)) : null);

export const T = {
  fi: {
    home: "Etusivu", tagline: "Käytettyjä Schleich-figuureja keräilijältä Ruotsista", buy: "Osta Traderasta →", bid: "Tee tarjous Traderassa →",
    until: (d) => `Saatavilla ${d} asti`, endsAuction: (d) => `Huutokauppa päättyy ${d}`, about: "noin",
    shipFi: (kr, e) => `Toimitus Suomeen ${kr} kr${e ? ` (noin ${e} €)` : ""}, seurattava paketti. Lähetetään Ruotsista 2 arkipäivän kuluessa.`,
    shipNone: "Toimitus Suomeen: katso hinta Traderasta. Lähetetään Ruotsista 2 arkipäivän kuluessa.",
    sold: "Myyty", soldNote: "Tämä figuuri on jo myyty. Katso samankaltaiset alta.",
    facts: { model: "Tuotenumero", breed: "Rotu", made: "Valmistettu", status: "Tila", line: "Sarja", cond: "Kunto" },
    retired: "Poistunut valikoimasta", current: "Valikoimassa", desc: "Kuvaus",
    descText: (p) => `${p.title}. ${p.retired && p.retired_year ? `Poistunut valikoimasta ${p.retired_year}. ` : ""}Kuvissa juuri tämä yksilö. Pakataan huolellisesti kuplapussiin. Yhdistän mielelläni postitukset, jos ostat useamman figuurin.`,
    how: "Näin ostat Traderasta", howSteps: ["Paina ”Osta Traderasta”. Tradera on Ruotsin suurin verkkokauppapaikka.", "Luo maksuton tili ja maksa Traderan kautta.", "Lähetän paketin Suomeen seurattavana 2 arkipäivän kuluessa."],
    trust: "Luotettava myyjä", reviews: (n) => `${nf(n, "fi")} arvostelua`, last12: (p, n) => `${p} positiivista, ${n} negatiivista / 12 kk`,
    vintedSub: (s, p) => `${nf(s, "fi")} myytyä · ${nf(p, "fi")} positiivista`,
    ticks: ["Kuvissa juuri tämä yksilö, ei mainoskuvia", "Maksu Traderan kautta", "Seurattava paketti, lähetys 2 arkipäivässä", "Kysy mitä vain Traderan viesteillä"],
    quoteNote: "Ostaja Traderassa", similar: "Katso myös", latest: "Uusimmat figuurit", all: "Kaikki", count: (n) => `${n} myynnissä`,
    empty: "Ei figuureja myynnissä juuri nyt. Uusia tulee viikoittain – katso myös Vinted-profiilini.",
    breedStats: (s, label) => (s ? `Schleich on valmistanut ${s.n} ${label.toLowerCase()} -figuuria vuosina ${s.first}–${s.last}.` : ""),
    breedsTitle: "Hevosrodut", oldIntro: "Figuurit, jotka ovat poistuneet Schleichin valikoimasta viimeistään 2015.",
    foot: "Yksityinen keräilijä Ruotsista. Kaikki kuvat ovat omiani. Ei virallinen Schleich-sivusto; Schleich on Schleich GmbH:n tavaramerkki.",
    notFound: "Sivua ei löytynyt", photo: "Kuva", lang: "Suomi",
  },
  sv: {
    home: "Start", tagline: "Begagnade Schleich-figurer från en samlare i Sverige", buy: "Köp på Tradera →", bid: "Lägg bud på Tradera →",
    until: (d) => `Tillgänglig t.o.m. ${d}`, endsAuction: (d) => `Auktionen slutar ${d}`, about: "cirka",
    shipFi: (kr, e) => `Frakt till Finland ${kr} kr${e ? ` (cirka ${e} €)` : ""}, spårbart paket. Skickas inom 2 vardagar.`,
    shipNone: "Frakt: se Tradera. Skickas inom 2 vardagar.",
    sold: "Såld", soldNote: "Den här figuren är redan såld. Se liknande nedan.",
    facts: { model: "Artikelnummer", breed: "Ras", made: "Tillverkad", status: "Status", line: "Serie", cond: "Skick" },
    retired: "Utgått ur sortimentet", current: "I sortimentet", desc: "Beskrivning",
    descText: (p) => p.description || `${p.title}. Bilderna visar exakt det här exemplaret.`,
    how: "Så köper du på Tradera", howSteps: ["Tryck på ”Köp på Tradera”.", "Logga in eller skapa ett gratis konto och betala via Tradera.", "Jag skickar paketet spårbart inom 2 vardagar."],
    trust: "Trygg säljare", reviews: (n) => `${nf(n, "sv")} omdömen`, last12: (p, n) => `${p} positiva, ${n} negativa senaste 12 mån`,
    vintedSub: (s, p) => `${nf(s, "sv")} sålda · ${nf(p, "sv")} positiva`,
    ticks: ["Bilderna visar exakt det här exemplaret", "Betalning via Tradera", "Spårbart paket, skickas inom 2 vardagar", "Fråga gärna via Traderas meddelanden"],
    quoteNote: "Köpare på Tradera", similar: "Se även", latest: "Senaste figurerna", all: "Alla", count: (n) => `${n} till salu`,
    empty: "Inga figurer till salu just nu. Nya kommer varje vecka – titta gärna på min Vinted-profil.",
    breedStats: (s, label) => (s ? `Schleich har gjort ${s.n} figurer av rasen ${label.toLowerCase()} mellan ${s.first} och ${s.last}.` : ""),
    breedsTitle: "Hästraser", oldIntro: "Figurer som utgick ur Schleichs sortiment senast 2015.",
    foot: "Privat samlare i Sverige. Alla bilder är mina egna. Inte en officiell Schleich-sajt; Schleich är ett varumärke som tillhör Schleich GmbH.",
    notFound: "Sidan finns inte", photo: "Bild", lang: "Svenska",
  },
};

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
<link rel="stylesheet" href="/assets/site.css">${jsonld ? `<script type="application/ld+json">${JSON.stringify(jsonld).replace(/</g, "\\u003c")}</script>` : ""}</head>`;
}

function header({ cfg, lang, site, alt }) {
  const t = T[lang];
  const nav = site.cats.map((c) => `<a href="/${lang}/${c.slug}/">${esc(c[lang])}</a>`).join("");
  const sw = LANGS.map((l) => `<a href="${esc(alt?.[l] ?? `/${l}/`)}" hreflang="${l}"${l === lang ? ' aria-current="true"' : ""}>${l.toUpperCase()}</a>`).join("");
  return `<body><header><div class="wrap top"><a class="logo" href="/${lang}/">${esc(cfg.name)}</a><nav class="cats">${nav}</nav><div class="lang" role="group" aria-label="${t.lang}">${sw}</div></div></header><main class="wrap">`;
}

const footer = (lang) => `</main><footer><div class="wrap">${esc(T[lang].foot)}</div></footer></body></html>`;

export function trustBox(lang, data, cfg) {
  const t = T[lang];
  const fb = data.feedback;
  const v = cfg.vinted;
  const stars = (r, n) => `<span class="stars"><span>★★★★★</span> ${esc(r.toFixed(1).replace(".", lang === "fi" ? "," : ","))}<small>(${esc(nf(n, lang))})</small></span>`;
  const tr = fb
    ? `<a class="rate" href="https://www.tradera.com/profile/feedback/${cfg.tradera.user_id}/${esc(cfg.tradera.alias.toLowerCase())}" title="${esc(t.reviews(fb.total))}"><span class="badge b-tr">T</span><span><b>Tradera · ${esc(cfg.tradera.alias)}</b><small>${esc(t.last12(fb.last12.pos, fb.last12.neg))}</small></span>${stars(fb.score, fb.total)}</a>`
    : "";
  const vi = v ? `<a class="rate" href="${esc(v.url)}" title="${esc(t.reviews(v.reviews))}"><span class="badge b-vi">V</span><span><b>Vinted · ${esc(v.user)}</b><small>${esc(t.vintedSub(v.sold, v.positive))}</small></span>${stars(v.rating, v.reviews)}</a>` : "";
  const quotes = (fb?.comments ?? [])
    .slice(0, 2)
    .map((c) => `<blockquote>”${esc(c.text)}”<small>${esc(t.quoteNote)} · ${esc(dateText(c.date, lang))}</small></blockquote>`)
    .join("");
  return `<div class="trust"><h3>${t.trust}</h3>${tr}${vi}${quotes ? `<figure class="quotes">${quotes}</figure>` : ""}<ul class="ticks">${t.ticks.map((x) => `<li>${esc(x)}</li>`).join("")}</ul></div>`;
}

const card = (p, lang, rate) =>
  `<a class="card" href="${esc(p.langs[lang].path)}"><span class="thumb">${p.images[0] ? `<img src="${esc(p.images[0])}" alt="" loading="lazy">` : ""}</span><span class="ct">${esc(p.langs[lang].title)}</span><span class="cp">${p.sold ? T[lang].sold : `${esc(p.price)} kr${lang === "fi" && eur(p.price, rate) ? ` · ${T.fi.about} ${eur(p.price, rate)} €` : ""}`}</span></a>`;

const grid = (items, lang, rate) => (items.length ? `<div class="grid">${items.map((p) => card(p, lang, rate)).join("")}</div>` : `<p class="empty">${esc(T[lang].empty)}</p>`);

export function productPage(p, { cfg, data, site, lang }) {
  const t = T[lang];
  const L = p.langs[lang];
  const alt = Object.fromEntries(Object.entries(p.langs).map(([l, x]) => [l, x.path]));
  const cat = SITE_CATS.find((c) => c.id === p.category);
  const rate = data.eur_rate;
  const e = eur(p.price, rate);
  const crumbs = `<a href="/${lang}/">${t.home}</a> › <a href="/${lang}/${catSlug(cat, lang)}/">${esc(cat[lang])}</a>`;
  const h1 = esc(L.title).replace(/\(([^)]*)\)$/, '<span class="yr">($1)</span>');
  const gallery = p.images.length
    ? `<div class="gal">${p.images.map((src, i) => `<img src="${esc(src)}" alt="${esc(`${L.title} – ${t.photo} ${i + 1}`)}"${i ? ' loading="lazy"' : ""}>`).join("")}</div>`
    : `<div class="gal"><div class="noimg"></div></div>`;
  const facts = [
    p.model && [t.facts.model, p.model],
    p.breed && [t.facts.breed, cap(lang === "fi" ? p.breed_fi : p.breed_sv)],
    p.years && [t.facts.made, p.years],
    p.years && [t.facts.status, p.retired ? t.retired : t.current],
    p.line && [t.facts.line, p.line],
    [t.facts.cond, conditionText(p.condition, lang)],
  ].filter(Boolean);
  const go = `${cfg.go_url}/${encodeURIComponent(p.id)}?l=${lang}`;
  const buyBox = p.sold
    ? `<p class="soldtag">${t.sold}</p><p class="ship">${t.soldNote}</p>`
    : `<p class="until"><i></i>${esc((p.auction ? t.endsAuction : t.until)(dateText(p.end_at, lang)))}</p><a class="buy" href="${esc(go)}" rel="nofollow">${p.auction ? t.bid : t.buy}</a><p class="ship">${esc(p.ship_fi ? t.shipFi(p.ship_fi, eur(p.ship_fi, rate)) : t.shipNone)}</p>`;
  const similar = site.active.filter((x) => x.id !== p.id && x.category === p.category).sort((a, b) => (b.breed === p.breed) - (a.breed === p.breed)).slice(0, 8);
  const jsonld = {
    "@context": "https://schema.org",
    "@type": "Product",
    name: L.title,
    ...(p.model ? { sku: p.model } : {}),
    brand: { "@type": "Brand", name: "Schleich" },
    image: p.images.slice(0, 3).map((i) => cfg.base_url + i),
    offers: { "@type": "Offer", price: String(p.price ?? 0), priceCurrency: "SEK", availability: `https://schema.org/${p.sold ? "SoldOut" : "InStock"}`, itemCondition: "https://schema.org/UsedCondition", url: cfg.base_url + L.path },
  };
  const desc = `${L.title}${p.sold ? "" : ` – ${p.price} kr`}. ${t.tagline}.`;
  return (
    head({ cfg, lang, title: `${L.title} | ${cfg.name}`, desc, path: L.path, alt, noindex: p.sold, jsonld }) +
    header({ cfg, lang, site, alt }) +
    `<div class="crumbs">${crumbs}</div><section class="prod"><div class="pics">${gallery}</div><div><h1>${h1}</h1>` +
    `<div class="price"><b>${p.sold ? t.sold : `${esc(p.price)} kr`}</b>${!p.sold && e ? `<span>${t.about} ${e} €</span>` : ""}</div>${buyBox}` +
    trustBox(lang, data, cfg) +
    `<table class="facts"><tbody>${facts.map(([a, b]) => `<tr><th>${esc(a)}</th><td>${esc(b)}</td></tr>`).join("")}</tbody></table></div></section>` +
    `<section class="info"><div><h2>${t.desc}</h2><p>${esc(t.descText({ ...p, title: L.title })).replace(/\n/g, "<br>")}</p></div><div><h2>${t.how}</h2><ol>${t.howSteps.map((s) => `<li>${esc(s)}</li>`).join("")}</ol></div></section>` +
    (similar.length ? `<section class="more"><h2>${t.similar}</h2>${grid(similar, lang, rate)}</section>` : "") +
    footer(lang)
  );
}

export function listPage({ cfg, data, site, lang, title, intro, path, items, alt, extra = "" }) {
  const sorted = [...items].sort((a, b) => String(b.end_at).localeCompare(String(a.end_at)));
  return (
    head({ cfg, lang, title: `${title} | ${cfg.name}`, desc: `${title}: ${T[lang].count(items.length)}. ${T[lang].tagline}.`, path, alt }) +
    header({ cfg, lang, site, alt }) +
    `<div class="crumbs"><a href="/${lang}/">${T[lang].home}</a></div><h1 class="lh">${esc(title)}</h1><p class="intro">${esc(intro)} <span class="n">${esc(T[lang].count(items.length))}</span></p>${extra}${grid(sorted, lang, data.eur_rate)}` +
    footer(lang)
  );
}

export function homePage({ cfg, data, site, lang }) {
  const t = T[lang];
  const tiles = [...site.cats, ...(site.old.items.length ? [site.old] : [])]
    .map((c) => `<a class="tile" href="/${lang}/${c.slug}/"><b>${esc(c[lang])}</b><small>${esc(t.count(c.items.length))}</small></a>`)
    .join("");
  const breeds = site.breeds.length ? `<h2>${t.breedsTitle}</h2><div class="chips">${site.breeds.map((b) => `<a href="/${lang}/${catSlug(SITE_CATS[0], lang)}/${b.slug}/">${esc(b.label)} (${b.items.length})</a>`).join("")}</div>` : "";
  const latest = [...site.active].sort((a, b) => String(b.end_at).localeCompare(String(a.end_at))).slice(0, 12);
  const alt = Object.fromEntries(LANGS.map((l) => [l, `/${l}/`]));
  return (
    head({ cfg, lang, title: `${cfg.name} – ${t.tagline}`, desc: `${t.tagline}. ${t.count(site.active.length)}.`, path: `/${lang}/`, alt }) +
    header({ cfg, lang, site, alt }) +
    `<section class="hero"><h1 class="lh">${esc(t.tagline)}</h1><div class="tiles">${tiles}</div></section><div class="hometrust">${trustBox(lang, data, cfg)}</div>${breeds}<h2>${t.latest}</h2>${grid(latest, lang, data.eur_rate)}` +
    footer(lang)
  );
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
