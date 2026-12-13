// Finlandssajten: bygger site/dist/ från site/build/data.json (se site-export.mjs).
// Lokalt: node scripts/site-build.mjs [data.json]
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { buildFiles } from "../lib/site/build.js";

const read = (p) => JSON.parse(readFileSync(p, "utf8"));
const data = read(process.argv[2] ?? "site/build/data.json");
const { files, urls, sites } = buildFiles(data, read("site/fi-names.json"), read("site/config.json"));
for (const [path, body] of Object.entries(files)) {
  const out = join("site/dist", path);
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, body);
}
mkdirSync("site/dist/assets", { recursive: true });
copyFileSync("site/assets/site.css", "site/dist/assets/site.css");
console.log(`sidor ${Object.keys(files).length}, i sitemap ${urls.length}, fi-produkter ${sites.fi.products.length}, sv-produkter ${sites.sv.products.length}`);
