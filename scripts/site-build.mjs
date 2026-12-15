// Finlandssajten: bygger site/dist/ från site/build/data.json (se site-export.mjs).
// Lokalt: node scripts/site-build.mjs [data.json]
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { buildFiles } from "../lib/site/build.js";

const read = (p) => JSON.parse(readFileSync(p, "utf8"));
const data = read(process.argv[2] ?? "site/build/data.json");
// SITE_PREVIEW=1: förhandsversionen är alltid dold för sökmotorer, och köpknappen går
// direkt till Tradera (klicken räknas bara på den riktiga sajten).
const cfg = { ...read("site/config.json"), ...(process.env.SITE_PREVIEW ? { index: false, go_url: null } : {}) };
const { files, urls, sites } = buildFiles(data, read("site/fi-names.json"), cfg);
for (const [path, body] of Object.entries(files)) {
  const out = join("site/dist", path);
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, body);
}
mkdirSync("site/dist/assets", { recursive: true });
for (const f of ["site.css", "site.js"]) copyFileSync(`site/assets/${f}`, `site/dist/assets/${f}`);
mkdirSync("site/dist/assets/fonts", { recursive: true });
for (const f of ["nunito.woff2", "OFL.txt"]) copyFileSync(`site/assets/fonts/${f}`, `site/dist/assets/fonts/${f}`);
// Favicon och hemskärmsikoner (favicon.ico och apple-touch-icon.png ska ligga i roten).
mkdirSync("site/dist/assets/icons", { recursive: true });
for (const f of readdirSync("site/assets/icons")) copyFileSync(`site/assets/icons/${f}`, `site/dist/assets/icons/${f}`);
copyFileSync("site/assets/icons/favicon.ico", "site/dist/favicon.ico");
copyFileSync("site/assets/icons/apple-touch-icon.png", "site/dist/apple-touch-icon.png");
// Fasta kategoribilder (config.covers pekar på /assets/covers/<fil>).
if (existsSync("site/assets/covers")) {
  mkdirSync("site/dist/assets/covers", { recursive: true });
  for (const f of readdirSync("site/assets/covers")) copyFileSync(`site/assets/covers/${f}`, `site/dist/assets/covers/${f}`);
}
if (process.env.SITE_PREVIEW) writeFileSync("site/dist/_headers", files._headers + "/*\n  X-Robots-Tag: noindex, nofollow\n");
console.log(`sidor ${Object.keys(files).length}, i sitemap ${urls.length}, fi-produkter ${sites.fi.products.length}, sv-produkter ${sites.sv.products.length}`);
