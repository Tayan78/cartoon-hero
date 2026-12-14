// Tillfälligt: klick på köpknappen (bara läsning).
import { execFileSync } from "node:child_process";
const q = (sql) => JSON.parse(execFileSync("npx", ["--yes", "wrangler@4.150.0", "d1", "execute", "loppis", "--remote", "--json", "--command", sql], { cwd: "worker", maxBuffer: 64 * 1024 * 1024 }).toString())[0].results;
console.log("KLICK_TOTAL", JSON.stringify(q("SELECT COUNT(*) rader, COALESCE(SUM(clicks),0) klick, MIN(day) forsta, MAX(day) senaste FROM site_clicks")));
console.log("KLICK_DAG", JSON.stringify(q("SELECT day, lang, SUM(clicks) klick, COUNT(*) annonser FROM site_clicks GROUP BY day, lang ORDER BY day DESC LIMIT 10")));
console.log("KLICK_TOPP", JSON.stringify(q("SELECT c.item_id, substr(l.title,1,45) t, SUM(c.clicks) n FROM site_clicks c LEFT JOIN listings l ON l.id = c.item_id GROUP BY c.item_id ORDER BY n DESC LIMIT 8")));
