// Läser D1-databasen "schleich" (bara läsning): grupper och namn, för att välja visningsnamn.
import { execFileSync } from "node:child_process";

const q = (sql) => {
  try {
    return JSON.parse(execFileSync("npx", ["--yes", "wrangler@4.150.0", "d1", "execute", "schleich", "--remote", "--json", "--command", sql], { cwd: "worker", maxBuffer: 64 * 1024 * 1024 }).toString())[0].results;
  } catch (err) {
    return [{ error: String(err.stderr || err.message).slice(0, 400) }];
  }
};
const out = {
  groups: q("SELECT animal_group_sv, item_type, COUNT(*) n, SUM(breed_sv IS NOT NULL) with_breed, SUM(name_sv IS NOT NULL) with_sv FROM item GROUP BY 1, 2 ORDER BY n DESC"),
  animals: q("SELECT animal_sv, COUNT(*) n FROM item GROUP BY 1 ORDER BY n DESC LIMIT 40"),
  series: q("SELECT series, COUNT(*) n FROM item GROUP BY 1 ORDER BY n DESC LIMIT 40"),
  samples: q(`SELECT item_number, name_en, name_de, name_sv, animal_group_sv, animal_sv, breed_sv, sex_age, series FROM item
    WHERE item_number IN ('42633','70068','70430','13773','16301','42346','70700','14805','13811','41441','42519','70433')`),
  random: q("SELECT item_number, name_en, name_de, animal_group_sv, animal_sv, breed_sv, sex_age, item_type FROM item ORDER BY item_id LIMIT 60 OFFSET 1200"),
};
console.log(JSON.stringify(out, null, 1));
