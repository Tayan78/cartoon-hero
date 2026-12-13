import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { buildProduct, buildSite, finnishName, siteCategory, slugify } from "../lib/site/model.js";
import { buildFiles } from "../lib/site/build.js";
import { dateText, esc } from "../lib/site/render.js";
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
  assert.equal(slugify("Schleich 13739 Fellponi ori (2013–2016)"), "schleich-13739-fellponi-ori-2013-2016");
  assert.equal(slugify("Ryttare & häst åäö"), "ryttare-hast-aao");
});

test("produkt: finsk sida bara när annonsen är öppen för EU", () => {
  const fell = buildProduct(data.listings[0], FELL, names);
  assert.equal(fell.langs.fi.title, "Schleich 13739 Fellponi ori Cash (2013–2016)");
  assert.equal(fell.langs.sv.title, "Schleich 13739 Fellponny hingst (2013–2016)");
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
  assert.ok(fi.includes("Toimitus Suomeen 79 kr (noin 7 €)"));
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
  const html = Object.values(buildFiles(evil, names, cfg).files).join("");
  assert.ok(!html.includes("<script>alert"));
});

test("sajten byggs även utan annonser och omdömen", () => {
  const { files } = buildFiles({ eur_rate: 11, listings: [], catalog: {}, breed_counts: {}, feedback: null }, names, cfg);
  assert.ok(files["fi/index.html"].includes("Ei figuureja myynnissä"));
});

test("köpknappen /go räknar klick och skickar bara till tradera.com", async () => {
  const db = fakeD1();
  await db.prepare("INSERT INTO listings (id, url) VALUES ('765158493', 'http://www.tradera.com/item/1000532/765158493/x'), ('765158494', 'https://evil.example/x')").run();
  const go = (p) => handleGo({ DB: db }, new URL(`https://w.dev${p}`));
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
