// Avslutade Schleich-annonser (bara läsning) till en JSON-fil för rubrikanalys och för
// schleich-databas/data/work/market_words.json (scripts/enrich.py --market titles.json).
// Kör: lägg till ett steg i bi-preview.yml (CLOUDFLARE_*-hemligheterna) och kör jobbet manuellt.
import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { gzipSync } from "node:zlib";

const q = (sql) => JSON.parse(execFileSync("npx", ["--yes", "wrangler@4.150.0", "d1", "execute", "loppis", "--remote", "--json", "--command", sql], { cwd: "worker", maxBuffer: 256 * 1024 * 1024 }).toString())[0].results;
const rows = [];
let last = "";
for (;;) {
  const page = q(`SELECT l.id, l.title, l.status, l.type, l.price, l.bids, l.reserve_met, l.start_at, l.end_at, l.days, l.restarts, l.seller, l.niche, l.series,
      (SELECT GROUP_CONCAT(p.model_number) FROM listing_products lp JOIN products p ON p.key = lp.product_key WHERE lp.listing_id = l.id) AS models
    FROM listings l
    WHERE l.status IN ('Såld', 'Osåld') AND (l.niche IS NOT NULL OR l.series IS NOT NULL OR l.source = 'sök' OR lower(l.title) LIKE '%schleich%')
      AND l.id > '${last}' ORDER BY l.id LIMIT 4000`);
  rows.push(...page);
  if (page.length < 4000) break;
  last = page.at(-1).id;
}
writeFileSync("titles.json", JSON.stringify(rows));
console.log("rader:", rows.length);
// Komprimerat i loggen (artefakter går inte att hämta överallt).
const slim = rows.map((r) => [r.title, r.status, r.type, r.price, r.bids, r.reserve_met, r.end_at, r.days, r.restarts, r.seller, r.models, r.start_at]);
const b64 = gzipSync(JSON.stringify(slim)).toString("base64");
for (let i = 0; i < b64.length; i += 8000) console.log(`B64:${b64.slice(i, i + 8000)}`);
