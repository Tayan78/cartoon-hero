// Tillfälligt: klick och besök på Lelutalli (bara läsning).
import { execFileSync } from "node:child_process";
const q = (sql) => JSON.parse(execFileSync("npx", ["--yes", "wrangler@4.150.0", "d1", "execute", "loppis", "--remote", "--json", "--command", sql], { cwd: "worker", maxBuffer: 64 * 1024 * 1024 }).toString())[0].results;
console.log("KLICK_DAG", JSON.stringify(q("SELECT day, lang, SUM(clicks) klick, COUNT(*) annonser, MAX(clicks) max_per_annons FROM site_clicks GROUP BY day, lang ORDER BY day")));
console.log("KLICK_FORDELNING", JSON.stringify(q("SELECT clicks, COUNT(*) n FROM site_clicks GROUP BY clicks ORDER BY clicks")));
console.log("KLICK_TOPP", JSON.stringify(q("SELECT c.day, c.item_id, c.lang, c.clicks, substr(l.title,1,40) t FROM site_clicks c LEFT JOIN listings l ON l.id=c.item_id ORDER BY c.clicks DESC LIMIT 8")));
console.log("BESOK_DAG", JSON.stringify(q("SELECT day, SUM(views) views, SUM(entrances) besok FROM site_views GROUP BY day ORDER BY day")));
console.log("BESOK_KALLA", JSON.stringify(q("SELECT source, country, SUM(entrances) besok, SUM(views) views FROM site_views GROUP BY source, country ORDER BY besok DESC LIMIT 15")));
console.log("BESOK_SIDOR", JSON.stringify(q("SELECT path, SUM(views) views, SUM(entrances) besok FROM site_views GROUP BY path ORDER BY views DESC LIMIT 10")));
