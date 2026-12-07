// Kvalitetskontroll av D1-databasen "schleich" (bara läsning) mot marknaden i "loppis".
import { execFileSync } from "node:child_process";

const q = (db, sql) => {
  try {
    return JSON.parse(execFileSync("npx", ["--yes", "wrangler@4.150.0", "d1", "execute", db, "--remote", "--json", "--command", sql], { cwd: "worker", maxBuffer: 64 * 1024 * 1024 }).toString())[0].results;
  } catch (err) {
    return [{ error: String(err.stderr || err.message).slice(0, 400) }];
  }
};
const c = (sql) => q("schleich", sql);
const cols = ["name_en", "name_de", "name_sv", "animal_group_sv", "animal_sv", "breed_sv", "sex_age", "item_type", "release_year", "retired_year", "status", "series", "catalog_first", "catalog_last", "data_flag", "catalog_note"];
const out = {
  total: c("SELECT COUNT(*) n, COUNT(DISTINCT base_number) bases, SUM(base_number IS NULL) no_base, SUM(variant_code IS NOT NULL) variants FROM item"),
  filled: c(`SELECT ${cols.map((k) => `SUM(${k} IS NOT NULL AND ${k} != '') AS ${k}`).join(", ")} FROM item`),
  dup_numbers: c("SELECT item_number, COUNT(*) n FROM item GROUP BY item_number HAVING n > 1 LIMIT 20"),
  years: c(`SELECT
    SUM(release_year IS NULL) no_release, SUM(release_year IS NULL AND catalog_first IS NOT NULL) release_from_catalog,
    SUM(status = 'retired' AND retired_year IS NULL) retired_no_year, SUM(status = 'retired' AND retired_year IS NULL AND catalog_last IS NOT NULL) retired_from_catalog,
    SUM(status = 'current' AND retired_year IS NOT NULL) current_with_retired, SUM(retired_year < release_year) retired_before_release,
    SUM(status IS NULL) no_status, SUM(status = 'current' AND catalog_last IS NOT NULL AND catalog_last < 2020) current_but_old_catalog,
    SUM(catalog_first IS NOT NULL AND release_year IS NOT NULL AND ABS(catalog_first - release_year) > 2) release_conflict,
    SUM(catalog_last IS NOT NULL AND retired_year IS NOT NULL AND ABS(catalog_last - retired_year) > 2) retired_conflict,
    MIN(release_year) min_rel, MAX(release_year) max_rel, MAX(catalog_last) max_cat FROM item`),
  flags: c("SELECT data_flag, COUNT(*) n FROM item WHERE data_flag IS NOT NULL GROUP BY 1 ORDER BY n DESC LIMIT 20"),
  status: c("SELECT status, item_type, COUNT(*) n FROM item GROUP BY 1, 2 ORDER BY n DESC"),
  sex: c("SELECT animal_group_sv, sex_age, COUNT(*) n FROM item WHERE item_type = 'figure' AND animal_group_sv IN ('Hästar','Hundar','Bondgårdsdjur','Vilda djur','Katter') GROUP BY 1, 2 ORDER BY 1, n DESC"),
  horses_no_breed: c("SELECT item_number, name_en, name_de, sex_age FROM item WHERE animal_group_sv = 'Hästar' AND item_type = 'figure' AND breed_sv IS NULL LIMIT 25"),
  rules: c("SELECT classify_rule, COUNT(*) n FROM item GROUP BY 1 ORDER BY n DESC LIMIT 25"),
  rare_animals: c("SELECT animal_sv, COUNT(*) n, GROUP_CONCAT(name_en, ' / ') ex FROM item GROUP BY 1 HAVING n <= 3 ORDER BY n LIMIT 80"),
  suspicious: c(`SELECT item_number, name_en, animal_group_sv, animal_sv, breed_sv FROM item WHERE
    (name_en LIKE '%beetle%' AND animal_sv != 'Insekt') OR (name_en LIKE '%foal%' AND sex_age != 'foal') OR (name_en LIKE '%mare%' AND sex_age NOT IN ('mare')) OR
    (name_en LIKE '%stallion%' AND sex_age NOT IN ('stallion')) OR (name_en LIKE '%puppy%' AND sex_age IS NULL) OR (name_en LIKE '%calf%' AND sex_age IS NULL) OR
    (animal_group_sv = 'Hästar' AND name_en NOT LIKE '%horse%' AND name_en NOT LIKE '%mare%' AND name_en NOT LIKE '%stallion%' AND name_en NOT LIKE '%foal%' AND name_en NOT LIKE '%pony%' AND name_en NOT LIKE '%gelding%' AND item_type = 'figure')
    LIMIT 60`),
  catalog_unknown: c("SELECT COUNT(*) n, SUM(catalogues >= 2) seen_twice, MIN(first_year) a, MAX(last_year) b FROM catalog_unknown"),
  catalog_unknown_ex: c("SELECT number, years, catalogues FROM catalog_unknown ORDER BY catalogues DESC LIMIT 25"),
  sale_links: c("SELECT channel, COUNT(*) n, SUM(item_id IS NOT NULL) linked, SUM(part_id IS NOT NULL) part, GROUP_CONCAT(DISTINCT category_sv) cats FROM sale GROUP BY 1"),
  name_prefix: c("SELECT SUM(name_en LIKE 'Schleich %') with_prefix, SUM(name_en LIKE '%(%') with_paren FROM item"),
  series_multi: c("SELECT SUM(series LIKE '%|%') multi, COUNT(DISTINCT series) distinct_series FROM item"),
};
// Marknaden: Schleich-nummer som sålts på Tradera, och om de finns i katalogen.
const market = q("loppis", `SELECT p.model_number AS model, COUNT(*) n, SUM(l.status = 'Såld') sold, MIN(l.title) ex FROM listing_products lp
  JOIN products p ON p.key = lp.product_key JOIN listings l ON l.id = lp.listing_id GROUP BY 1`);
const known = new Set(c("SELECT DISTINCT base_number b FROM item").map((r) => String(r.b)));
const missing = market.filter((m) => m.model && !known.has(String(m.model).slice(0, 5)));
const unknownCat = new Set(c("SELECT number FROM catalog_unknown").map((r) => String(r.number).slice(0, 5)));
out.market = {
  models_on_tradera: market.length,
  in_catalog: market.length - missing.length,
  missing: missing.length,
  missing_sold: missing.reduce((a, m) => a + (m.sold || 0), 0),
  total_sold: market.reduce((a, m) => a + (m.sold || 0), 0),
  missing_in_catalog_unknown: missing.filter((m) => unknownCat.has(String(m.model).slice(0, 5))).length,
  top_missing: missing.sort((a, b) => b.sold - a.sold).slice(0, 40).map((m) => `${m.model} (${m.sold} sålda): ${m.ex}`),
};
console.log(JSON.stringify(out, null, 1));
