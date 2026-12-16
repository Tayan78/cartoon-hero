import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { buildProduct, buildSite, finnishName, siteCategory, slugify } from "../lib/site/model.js";
import { buildFiles, noDash } from "../lib/site/build.js";
import { dateText, esc, offerLd, priceText, searchIndex, shipToFi } from "../lib/site/render.js";
import { handleGo } from "../worker/src/go.js";
import { fakeD1 } from "./helpers/fake-d1.js";

const names = JSON.parse(readFileSync(new URL("../site/fi-names.json", import.meta.url), "utf8"));
const cfg = { ...JSON.parse(readFileSync(new URL("../site/config.json", import.meta.url), "utf8")), index: false };

const FELL = { base_number: 13739, name_en: "Fell Pony Stallion", animal_group: "Horses", animal_group_sv: "Hästar", breed: "Fell Pony", breed_sv: "Fellponny", name_sv: "Fellponny hingst", sex_age: "stallion", item_type: "figure", release_year: 2013, retired_year: 2016, status_norm: "retired", line: "Farm World" };
const ANDA = { base_number: 42431, name_en: "Andalusian Stallion", animal_group: "Horses", animal_group_sv: "Hästar", breed: "Andalusian", breed_sv: "Andalusier", name_sv: "Andalusier hingst", sex_age: "stallion", item_type: "figure", release_year: 2018, retired_year: 2021, status_norm: "retired" };
const RIDER = { base_number: 42021, name_en: "Rider with equipment", animal_group: "People", animal_group_sv: "Människor", name_sv: "Ryttare", item_type: "set", release_year: 2008, retired_year: 2010, status_norm: "retired" };
const L = (o) => ({ status: "Aktiv", type: "köp nu", price: 99, end_at: "2027-02-03T21:22:00", url: "https://www.tradera.com/item/1/1/x", condition: "Gott skick", images: ["/img/1/1.jpg"], ...o });
const data = {
  eur_rate: 11.0,
  listings: [
    L({ id: "765158493", title: "Schleich Fellponny hingst 13739 (2013-16)", model: "13739", accepted: 4, shipping_options: [{ shippingProviderId: 6, shippingProductId: 10, cost: 79 }] }),
    L({ id: "763971445", title: "Schleich Andalusier hingst 42431", model: "42431", accepted: 1 }),
    L({ id: "700000001", title: "Schleich ryttare Peppiina 42021", model: "42021", accepted: 3 }),
    L({ id: "700000002", title: "Schleich sadel och träns – Brun", model: null, accepted: 4 }),
    L({ id: "700000003", title: "Schleich Fellponny hingst 13739", model: "13739", accepted: 4, status: "Såld" }),
  ],
  catalog: { 13739: FELL, 42431: ANDA, 42021: RIDER },
  breed_counts: { "Fell Pony": { n: 3, first: 2013, last: 2023 } },
  feedback: { total: 153, last12: { pos: 97, neg: 0 }, score: 5, comments: [{ date: "2026-11-24", text: "Otroligt välpackat, toppen" }] },
};

test("finska namn: ras + kön från ordlistan, namngivna figurer", () => {
  assert.equal(finnishName(FELL, names), "Fellponi ori Cash");
  assert.equal(finnishName({ ...ANDA, sex_age: "mare" }, names), "Andalusian hevonen, tamma");
  assert.equal(slugify("Schleich 13739 Fellponi ori (2013-2016)"), "schleich-13739-fellponi-ori-2013-2016");
  assert.equal(slugify("Ryttare & häst åäö"), "ryttare-hast-aao");
});

test("produkt: finsk sida bara när annonsen är öppen för EU", () => {
  const fell = buildProduct(data.listings[0], FELL, names);
  assert.equal(fell.langs.fi.title, "Schleich 13739 Fellponi ori Cash (2013-2016)");
  assert.equal(fell.langs.sv.title, "Schleich 13739 Fellponny hingst (2013-2016)");
  assert.equal(fell.langs.fi.path, "/fi/hevoset/schleich-13739-fellponi-ori-cash-765158493/");
  assert.equal(fell.ship_fi, 79);
  assert.equal(fell.category, "hevoset");
  const anda = buildProduct(data.listings[1], ANDA, names);
  assert.equal(anda.langs.fi, undefined);
  assert.ok(anda.langs.sv);
});

test("kategorier: ryttare, sadlar, hästar", () => {
  assert.equal(siteCategory({ title: "x", catalog: RIDER }), "ratsastajat");
  assert.equal(siteCategory({ title: "Schleich sadel och träns – Brun", catalog: null }), "tarvikkeet");
  assert.equal(siteCategory({ title: "Schleich Fellponny hingst", catalog: FELL }), "hevoset");
});

test("sajten: sidor, hreflang, såld utan köpknapp, noindex innan lansering", () => {
  const { files, urls } = buildFiles(data, names, cfg);
  const fi = files["fi/hevoset/schleich-13739-fellponi-ori-cash-765158493/index.html"];
  assert.ok(fi.includes('hreflang="sv"') && fi.includes('hreflang="fi"'));
  assert.ok(fi.includes("Saatavilla 3.2.2027 asti"));
  assert.ok(fi.includes("Toimitus Suomeen alkaen n. 7,20 € (79 SEK)"));
  assert.ok(fi.includes("<b>n. 9,00 €</b><span>(99 SEK)</span>"));
  assert.ok(fi.includes("Ruotsin kruunuina (SEK)"));
  assert.ok(files["sv/hastar/schleich-13739-fellponny-hingst-765158493/index.html"].includes("<b>99 kr</b>"));
  assert.ok(fi.includes("/go/765158493?l=fi"));
  assert.ok(fi.includes("(153)") && fi.includes("(573)"));
  assert.ok(fi.includes("Otroligt välpackat"));
  assert.ok(fi.includes('name="robots" content="noindex"'));
  assert.ok(files["fi/hevoset/fellponi/index.html"].includes("Schleich on valmistanut 3 fellponi -figuuria"));
  const sold = files["fi/hevoset/schleich-13739-fellponi-ori-cash-700000003/index.html"];
  assert.ok(sold.includes("Myyty") && !sold.includes("/go/700000003"));
  assert.ok(!urls.includes("/fi/hevoset/schleich-13739-fellponi-ori-cash-700000003/"));
  // Andalusiern är inte EU-öppen: bara svensk sida.
  assert.ok(Object.keys(files).some((f) => f.startsWith("sv/hastar/schleich-42431")));
  assert.ok(!Object.keys(files).some((f) => f.startsWith("fi/") && f.includes("42431")));
  assert.equal(files["robots.txt"], "User-agent: *\nDisallow: /\n");
  assert.equal(files._redirects, "/ /fi/ 302\n");
  const live = buildFiles(data, names, { ...cfg, index: true });
  assert.ok(!live.files["fi/index.html"].includes("noindex"));
  assert.ok(live.files["robots.txt"].includes("Sitemap:"));
});

test("escape och datum", () => {
  assert.equal(esc(`<a href="x">'&`), "&lt;a href=&quot;x&quot;&gt;&#39;&amp;");
  assert.equal(dateText("2027-02-03T21:22:00", "fi"), "3.2.2027");
  assert.equal(dateText("2027-02-03T21:22:00", "sv"), "3 februari 2027");
  const evil = { ...data, listings: [L({ id: "700000009", title: "<script>alert(1)</script>", model: null, accepted: 4 })] };
  const html = Object.entries(buildFiles(evil, names, cfg).files).filter(([f]) => f.endsWith(".html")).map(([, v]) => v).join("");
  assert.ok(!html.includes("<script>alert"));
});

test("sajten byggs även utan annonser och omdömen", () => {
  const { files } = buildFiles({ eur_rate: 11, listings: [], catalog: {}, breed_counts: {}, feedback: null }, names, cfg);
  assert.ok(files["fi/index.html"].includes("Ei figuureja myynnissä"));
});

test("köpknappen /go räknar klick och skickar bara till tradera.com", async () => {
  const db = fakeD1();
  await db.prepare("INSERT INTO listings (id, url) VALUES ('765158493', 'http://www.tradera.com/item/1000532/765158493/x'), ('765158494', 'https://evil.example/x')").run();
  const human = (u) => new Request(u, { headers: { "user-agent": "Mozilla/5.0 (iPhone)", referer: "https://lelutalli.fi/" } });
  const go = (p) => handleGo({ DB: db }, new URL(`https://w.dev${p}`), human(`https://w.dev${p}`));
  let r = await go("/go/765158493?l=fi");
  assert.equal(r.status, 302);
  assert.equal(r.headers.get("Location"), "https://www.tradera.com/item/1000532/765158493/x");
  await go("/go/765158493?l=fi");
  r = await go("/go/765158494");
  assert.equal(r.headers.get("Location"), "https://www.tradera.com/item/765158494");
  r = await go("/go/../../etc");
  assert.equal(r.headers.get("Location"), "https://www.tradera.com/");
  const rows = (await db.prepare("SELECT item_id, lang, clicks FROM site_clicks ORDER BY item_id").all()).results;
  assert.deepEqual(rows.map((x) => [x.item_id, x.lang, x.clicks]), [["765158493", "fi", 2], ["765158494", "fi", 1]]);
});

test("pris: euro först på finska (tiotal cent), kronor på svenska", () => {
  assert.equal(priceText(99, 11.2785, "fi"), "n. 8,80 € (99 SEK)");
  assert.equal(priceText(1250, 11.2785, "fi"), "n. 110,80 € (1250 SEK)");
  assert.equal(priceText(99, 11.2785, "sv"), "99 kr");
});

test("sök och filter: index med alias, kön och nummer; filterknappar och meny", () => {
  const { files, sites } = buildFiles(data, names, cfg);
  const idx = JSON.parse(files["fi/search.json"]);
  const fell = idx.find((x) => x.m === "13739");
  assert.ok(fell.k.includes("fellponi") && fell.k.includes("ori") && fell.k.includes("fellponny") && fell.k.includes("cash"));
  assert.equal(fell.p, "n. 9,00 € (99 SEK)");
  assert.equal(idx.length, sites.fi.active.length);
  assert.ok(files["fi/haku/index.html"].includes('id="sres"') && files["sv/sok/index.html"]);
  const cat = files["fi/hevoset/index.html"];
  assert.ok(cat.includes('class="menu"') && cat.includes('aria-current="page"'));
  assert.ok(cat.includes('data-breed="fellponi"'));
  assert.ok(files["sv/hastar/index.html"].includes('id="sort"') && files["sv/hastar/index.html"].includes('data-group="breed"'));
  assert.ok(searchIndex(sites.sv, "sv", 11).every((x) => x.p.endsWith(" kr")));
});

test("inga tankstreck någonstans på sajten", () => {
  const withDash = { ...data, listings: [...data.listings, L({ id: "700000010", title: "Schleich sadel och träns – Brun (2004—2010)", model: null, accepted: 4, description: "Fin – nästan ny" })] };
  const { files } = buildFiles(withDash, names, cfg);
  for (const [f, body] of Object.entries(files)) assert.ok(!/[–—]/.test(body), f);
  assert.equal(noDash("träns – Brun (2004—2010)"), "träns, Brun (2004-2010)");
  assert.ok(files["sv/hastar/index.html"].includes('class="chips fold"') && files["sv/hastar/index.html"].includes('class="foldbtn"'));
});

test("strukturerad data: giltig JSON, produkt + brödsmulor + lista + FAQ", () => {
  const { files } = buildFiles(data, names, cfg);
  const types = new Set();
  for (const [f, body] of Object.entries(files)) {
    if (!f.endsWith(".html")) continue;
    for (const m of body.matchAll(/<script type="application\/ld\+json">(.*?)<\/script>/g)) types.add(JSON.parse(m[1])["@type"]);
  }
  for (const t of ["Product", "BreadcrumbList", "ItemList", "WebSite", "Organization", "FAQPage"]) assert.ok(types.has(t), t);
  assert.ok(files["fi/tietoa/index.html"].includes("Usein kysyttyä") && files["sv/om/index.html"].includes("Vanliga frågor"));
});

test("delar ur set: hästen styr kategori, ras och titel (katalogen orörd)", async () => {
  const { titleBreed, partKind } = await import("../lib/site/model.js");
  assert.equal(titleBreed("Schleich Arabsto 13761", names), "Arabian");
  assert.equal(titleBreed("Schleich Pintabian hingst 13840", names), "Pintabian");
  assert.equal(titleBreed("Schleich Pinto sto 42024 (2006-10)", names), "Pinto");
  assert.equal(titleBreed("Schleich Hannoveraner hingst 13649", names), "Hanoverian");
  const SET = { base_number: 42024, name_en: "Western set", animal_group: "People", name_sv: "Westernset med ryttare", item_type: "set", release_year: 2006, retired_year: 2010, status_norm: "retired" };
  assert.equal(partKind("Schleich Pinto sto 42024 (2006-10)", SET), "horse");
  assert.equal(partKind("Schleich ryttare Peppiina 42021", RIDER), null);
  const p = buildProduct(L({ id: "759167421", title: "Schleich Pinto sto 42024 (2006-10)", model: "42024", accepted: 4 }), SET, names);
  assert.equal(p.category, "hevoset");
  assert.equal(p.langs.fi.title, "Schleich Pinto hevonen, tamma setistä 42024 (2006-2010)");
  assert.equal(p.langs.sv.title, "Schleich Pinto sto 42024 (2006-10)");
  assert.equal(p.breed, "Pinto");
  assert.equal(p.sex_sv, "sto");
  const cafe = buildProduct(L({ id: "759167390", title: "Schleich Cafébord och stolar med växter 42519", model: "42519", accepted: 4 }), { base_number: 42519, item_type: "set", animal_group: "Other", name_sv: "Ridcafé" }, names);
  assert.equal(cafe.category, "tarvikkeet");
});

test("pages.dev-adresserna är alltid dolda för sökmotorer", () => {
  const { files } = buildFiles(data, names, { ...cfg, index: true });
  assert.ok(files._headers.includes("https://:project.pages.dev/*\n  X-Robots-Tag: noindex"));
  assert.ok(files._headers.includes("https://:version.:project.pages.dev/*\n  X-Robots-Tag: noindex"));
});

test("favicon och hemskärmsikon på alla sidor", () => {
  const { files } = buildFiles(data, names, cfg);
  const html = files["fi/index.html"];
  assert.ok(html.includes('rel="icon" href="/favicon.ico"') && html.includes('href="/assets/icons/favicon.svg"') && html.includes('rel="apple-touch-icon"'));
  assert.equal(JSON.parse(files["site.webmanifest"]).name, cfg.name);
});

test("introtexter: startsidans ruta och egna texter per kategori och ras, utan tankstreck", async () => {
  const { categoryIntro, homeIntro } = await import("../lib/site/render.js");
  const { files, sites } = buildFiles(data, names, cfg);
  assert.match(homeIntro(sites.fi, "fi"), /Juuri nyt myynnissä on \d+ figuuria, joista \d+ hevosta\./);
  assert.ok(files["fi/index.html"].includes('class="welcome"') && files["fi/index.html"].includes("Traderan ostajansuoja"));
  const hev = categoryIntro("hevoset", sites.fi.cats.find((c) => c.id === "hevoset").items, "fi");
  assert.match(hev, /^Käytettyjä Schleich-hevosia: oreja/);
  assert.ok(files["fi/hevoset/index.html"].includes(hev));
  assert.ok(files["fi/hevoset/fellponi/index.html"].includes("Schleich fellponi, käytettyjä figuureja: oreja"));
  for (const [f, body] of Object.entries(files)) if (f.endsWith(".html")) assert.ok(!/[–—]/.test(body), f);
});

test("köpknappen: ägarens klick (own=1) skickas vidare men räknas inte", async () => {
  const db = fakeD1();
  await db.prepare("INSERT INTO listings (id, url) VALUES ('765158493', 'https://www.tradera.com/item/1000532/765158493/x')").run();
  const r = await handleGo({ DB: db }, new URL("https://w.dev/go/765158493?l=fi&own=1"));
  assert.equal(r.status, 302);
  assert.equal(r.headers.get("Location"), "https://www.tradera.com/item/1000532/765158493/x");
  assert.equal((await db.prepare("SELECT COUNT(*) n FROM site_clicks").all()).results[0].n, 0);
});

test("köpknappen: robotar och anrop utan Referer från lelutalli.fi räknas inte", async () => {
  const db = fakeD1();
  await db.prepare("INSERT INTO listings (id, url) VALUES ('765158493', 'https://www.tradera.com/item/1000532/765158493/x')").run();
  const u = "https://w.dev/go/765158493?l=fi";
  const call = (headers) => handleGo({ DB: db }, new URL(u), new Request(u, { headers }));
  for (const h of [{ "user-agent": "Mozilla/5.0 (compatible; bingbot/2.0)", referer: "https://lelutalli.fi/" }, { "user-agent": "Mozilla/5.0 (iPhone)" }, { "user-agent": "Mozilla/5.0 (iPhone)", referer: "https://evil.example/" }, {}]) {
    const r = await call(h);
    assert.equal(r.status, 302);
  }
  assert.equal((await db.prepare("SELECT COUNT(*) n FROM site_clicks").all()).results[0].n, 0);
  await call({ "user-agent": "Mozilla/5.0 (iPhone)", referer: "https://lelutalli.fi/fi/hevoset/" });
  assert.equal((await db.prepare("SELECT SUM(clicks) n FROM site_clicks").all()).results[0].n, 1);
});

test("offerLd: inga returer, frakt till Finland bara när priset är känt", () => {
  const cfg = { base_url: "https://lelutalli.fi" };
  const L = { path: "/fi/hevoset/x-1/" };
  const o = offerLd({ eu: true, price: 99, ship_fi: 76, end_at: "2027-02-03T21:22:00+01:00", sold: false }, cfg, L);
  assert.equal(o.hasMerchantReturnPolicy.returnPolicyCategory, "https://schema.org/MerchantReturnNotPermitted");
  assert.deepEqual(o.hasMerchantReturnPolicy.applicableCountry, ["FI", "SE"]);
  assert.equal(o.shippingDetails.shippingRate.value, "76");
  assert.equal(o.shippingDetails.shippingDestination.addressCountry, "FI");
  assert.equal(o.priceValidUntil, "2027-02-03");
  const none = offerLd({ eu: false, price: 99, ship_fi: null, sold: true, end_at: "2026-01-01" }, cfg, L);
  assert.equal(none.shippingDetails, undefined);
  assert.equal(none.priceValidUntil, undefined);
  assert.ok(none.hasMerchantReturnPolicy);
});

test("shipToFi: lägsta av Traderas frakt och eget EU-pris, bara för EU-annonser", () => {
  const cfg = { ship_fi_from: 115 };
  assert.equal(shipToFi({ eu: true, ship_fi: null }, cfg), 115);
  assert.equal(shipToFi({ eu: true, ship_fi: 79 }, cfg), 79);
  assert.equal(shipToFi({ eu: true, ship_fi: 150 }, cfg), 115);
  assert.equal(shipToFi({ eu: false, ship_fi: 79 }, cfg), null);
  assert.equal(shipToFi({ eu: true, ship_fi: null }, {}), null);
});
