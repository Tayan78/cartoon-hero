import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { catalog, displayName, swedishName } from "../worker/src/catalog.js";
import { exportKey, modelsCsv, validKey } from "../lib/catalogcsv.js";
import { researchListing } from "../lib/listing.js";
import { mockDefect, mockLens, mockListingText, mockSimple, mockTradera } from "../lib/mock.js";
import { findOnTradera } from "../lib/tradera.js";
import { fakeD1 } from "./helpers/fake-d1.js";

// Katalogen (D1 schleich) i minnet, med samma tabeller som i Cloudflare.
function fakeCatalog() {
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec(`CREATE TABLE item (item_id INTEGER PRIMARY KEY, item_number TEXT, base_number INTEGER, variant_code TEXT, name_en TEXT, animal_group TEXT, animal_group_sv TEXT,
    animal TEXT, animal_sv TEXT, breed TEXT, breed_sv TEXT, name_de TEXT, name_sv TEXT, sex_age TEXT, item_type TEXT, release_year INTEGER, retired_year INTEGER,
    status TEXT, series TEXT, catalog_first INTEGER, catalog_last INTEGER, name_sv_source TEXT, line TEXT, years_text TEXT, status_norm TEXT, title_sv TEXT);
    CREATE TABLE sale (sale_id INTEGER PRIMARY KEY, item_id INTEGER, channel TEXT, sold_at TEXT, product_name TEXT, price_sek REAL, quantity INTEGER);
    INSERT INTO item VALUES (1,'13773',13773,NULL,'Schleich 13773 Tinker mare','Horses','Hästar','Horse','Häst','Tinker','Tinker',NULL,NULL,'mare','figure',2014,2019,'retired','Farm World',NULL,NULL,NULL,NULL,NULL,NULL,NULL);
    INSERT INTO item VALUES (2,'16302-a',16302,'a','Schleich 16302a Beagle','Dogs','Hundar','Dog','Hund','Beagle','Beagle','Beagle',NULL,NULL,'figure',1994,1994,'retired',NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL);
    INSERT INTO item VALUES (3,'16302-b',16302,'b','Schleich 16302b Beagle','Dogs','Hundar','Dog','Hund','Beagle','Beagle','Beagle',NULL,NULL,'figure',1995,1999,'retired',NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL);
    INSERT INTO item VALUES (4,'42346',42346,NULL,'Pick-up with horse box',NULL,NULL,NULL,NULL,NULL,NULL,'Pick-up mit Pferdeanhänger',NULL,NULL,'set',2018,NULL,'active?',NULL,NULL,2026,'översättning','Horse Club','2018','current','Schleich Horse Club Pick-up med hästsläp 42346 (2018)');
    INSERT INTO sale VALUES (1,1,'Vinted','2026-01-02','Tinker',80,1);
    INSERT INTO sale VALUES (2,NULL,'Vinted','2026-01-03','Beagle 16302',50,1);
    INSERT INTO sale VALUES (3,1,'Tradera','2026-01-04','Tinker',99,1);`);
  const prepare = (sql) => {
    let params = [];
    const s = { bind: (...p) => ((params = p), s), all: async () => ({ results: sqlite.prepare(sql).all(...params) }) };
    return s;
  };
  return { prepare };
}

async function env() {
  const DB = fakeD1();
  const run = (sql, ...p) => DB.prepare(sql).bind(...p).run();
  await run("INSERT INTO sellers (id, alias, own) VALUES ('1', 'Joulupukkin', 1), ('2', 'Annan', 0)");
  const l = (id, seller, title, status, price, end, model = null) =>
    run("INSERT INTO listings (id, seller_id, title, status, price, end_at, start_at, model_number) VALUES (?1, ?2, ?3, ?4, ?5, ?6, '2026-11-01', ?7)", id, seller, title, status, price, end, model);
  await l("a", "2", "Schleich Tinker sto 13773", "Såld", 90, "2026-11-20");
  await l("b", "1", "Schleich Tinker sto 13773", "Såld", 110, "2026-11-25");
  await l("c", "2", "Schleich Tinker 13773", "Osåld", 150, "2026-11-10");
  await l("d", "2", "Schleich Tinker 13773", "Aktiv", 85, "2027-01-01");
  await l("e", "2", "Schleich 99999 okänd", "Såld", 40, "2026-11-01", "99999");
  await l("f", "2", "Bruder 62501 Ridutrustning till stall & hästar", "Såld", 89, "2026-12-04", "62501");
  await l("g", "2", "Playmobil Novelmore 70227", "Såld", 145, "2026-12-04", "70227");
  await l("h", "2", "Bruder 13773 traktor", "Såld", 300, "2026-12-01", "13773");
  await run("INSERT INTO products (key, brand, model_number) VALUES ('SCHLEICH-13773', 'Schleich', '13773')");
  for (const id of ["a", "b", "c", "d"]) await run("INSERT INTO listing_products (listing_id, product_key) VALUES (?1, 'SCHLEICH-13773')", id);
  return { DB, CATALOG: fakeCatalog() };
}

test("Katalogen: varianter ihop, försäljning per modell, din försäljning, nummer utanför katalogen", async () => {
  const e = await env();
  const { models, summary } = await catalog(e, { op: "models" });
  const by = Object.fromEntries(models.map((m) => [m.model, m]));
  assert.deepEqual(Object.keys(by).sort(), ["13773", "16302", "42346", "99999"]);
  const t = by["13773"];
  assert.deepEqual([t.name, t.group, t.sold_any, t.unsold, t.median, t.active, t.sell_through], ["Tinker sto", "Hästar", 2, 1, 100, 1, 67]);
  assert.deepEqual([t.own_sold, t.own_sek], [2, 190], "Tradera-försäljning + Vinted (Tradera-raden i katalogen räknas inte dubbelt)");
  assert.equal(by["16302"].variants, "16302-a, 16302-b");
  assert.deepEqual([by["16302"].released, by["16302"].retired, by["16302"].own_sold], [1994, 1999, 1], "numret i produktnamnet räcker");
  assert.equal(by["42346"].name, "Pick-up with horse box", "set utan name_sv: engelska namnet");
  assert.deepEqual([by["42346"].status, by["42346"].line, by["42346"].title_sv], ["current", "Horse Club", "Schleich Horse Club Pick-up med hästsläp 42346 (2018)"], "katalogens säljfält");
  assert.equal(by["42346"].listings, 0);
  assert.equal(by["99999"].in_catalog, false);
  assert.deepEqual([summary.catalog, summary.with_sales, summary.never_seen, summary.not_in_catalog], [3, 1, 2, 1]);
  assert.equal(models[0].model, "13773", "mest sålda först");

  const csv = modelsCsv(models);
  assert.match(csv.split("\n")[0], /^Modellnr,Namn/);
  assert.match(csv, /13773,Tinker sto,/);
});

test("Katalogen: uppslag för Fota och svenska namn", async () => {
  const e = await env();
  const { found } = await catalog(e, { op: "lookup", numbers: ["13773", "16302-b", "11111", "abc"] });
  assert.deepEqual(Object.keys(found).sort(), ["13773", "16302"]);
  assert.equal(found["13773"].name_sv, "Tinker sto");
  const set = (await catalog(e, { op: "lookup", numbers: ["42346"] })).found["42346"];
  assert.deepEqual([set.title_sv, set.status], ["Schleich Horse Club Pick-up med hästsläp 42346 (2018)", "current"]);
  assert.equal(swedishName({ name_sv: "Shetlandsponny" }), "Shetlandsponny");
  assert.equal(swedishName({ animal_sv: "Häst", sex_age: "foal", animal_group_sv: "Hästar", item_type: "figure" }), null, "bara djurart räcker inte");
  // Personer, fantasy, set och vilda djur: katalogens engelska namn.
  assert.equal(displayName({ name_en: "Harry Potter & Hedvig", animal_group_sv: "Fantasy", animal_sv: "Människa", item_type: "figure" }), "Harry Potter & Hedvig");
  assert.equal(displayName({ name_en: "Apricum ( Red Deer)", animal_group_sv: "Fantasy", animal_sv: "Kronhjort", item_type: "figure" }), "Apricum (Red Deer)");
  assert.equal(displayName({ name_en: "Rider Cafe (Pinto Stallion)", breed_sv: "Pinto", sex_age: "stallion", animal_group_sv: "Hästar", item_type: "accessory" }), "Rider Cafe (Pinto Stallion)");
  assert.equal(displayName({ name_en: "Schleich 16301 German Shepherd Lying", breed_sv: "Schäferhund", animal_group_sv: "Hundar", item_type: "figure" }), "Schäferhund");
  assert.equal(displayName({ name_en: "Arab Stallion", breed_sv: "Arabiskt fullblod", sex_age: "stallion", animal_group_sv: "Hästar", item_type: "figure" }), "Arabiskt fullblod hingst");
});

test("Exportlänkens nyckel: härledd ur APP_TOKEN, ger bara exporten", () => {
  assert.equal(exportKey("hemligt").length, 32);
  assert.notEqual(exportKey("hemligt"), "hemligt");
  assert.equal(validKey(exportKey("hemligt"), "hemligt"), true);
  assert.equal(validKey("fel", "hemligt"), false);
  assert.equal(validKey(exportKey(""), ""), false, "utan APP_TOKEN ingen export");
});

const deps = {
  lens: (img, fx) => mockLens(fx),
  gemini: (input) => mockSimple(input, () => {}),
  tradera: (input) => findOnTradera({ ...input, lens: null }, mockTradera),
  write: mockListingText,
  defect: mockDefect,
};

test("Fota: namn och årtal från katalogen, varning för nummer som inte finns", async () => {
  const img = [{ mediaType: "image/jpeg", data: "" }];
  const hit = await researchListing(
    { images: img },
    { ...deps, catalog: async () => ({ found: { 13695: { model: "13695", name_sv: "Pinto ettåring", release_year: 2010, retired_year: 2014 } } }) },
  );
  assert.equal(hit.title, "Schleich Pinto ettåring 13695 (2010-14)");
  assert.ok(hit.flags.some((f) => /Från din katalog/.test(f)));
  assert.equal(hit.catalog.model, "13695");
  assert.equal(hit.candidates.find((c) => c.number === "13695").in_catalog, true);

  const titled = await researchListing(
    { images: img },
    { ...deps, catalog: async () => ({ found: { 13695: { model: "13695", name_sv: "Pinto åring", title_sv: "Schleich Pinto åring häst 13695 (2010–14)" } } }) },
  );
  assert.equal(titled.title, "Schleich Pinto åring häst 13695 (2010–14)", "katalogens färdiga rubrik");
  assert.ok(titled.flags.some((f) => /Rubriken kommer från din Schleich-katalog/.test(f)));

  const miss = await researchListing({ images: img }, { ...deps, catalog: async () => ({ found: {} }) });
  assert.ok(miss.flags.some((f) => /finns inte i din Schleich-katalog/.test(f)));
  assert.equal(miss.title, "Schleich Pinto ettåring häst 13695 (2010-14)", "AI:ns namn när katalogen saknar numret");
});

test("Modellstatistiken (prissättningen i Fota) räknar inte andra märken med samma nummer", async () => {
  const { summarizeModel } = await import("../worker/src/model.js");
  const rows = [
    { title: "Schleich Tinker sto 13773", status: "Såld", price: 90, end_at: "2026-11-20" },
    { title: "Bruder 13773 traktor", status: "Såld", price: 400, end_at: "2026-11-21" },
  ];
  const s = summarizeModel(rows, { now: Date.parse("2026-12-01") });
  assert.deepEqual([s.sold, s.median], [1, 90]);
});
