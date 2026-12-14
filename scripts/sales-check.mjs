// Tillfälligt: kontrollerar försäljningstabellen (bara läsning, inga köparuppgifter).
import { execFileSync } from "node:child_process";
const q = (sql) => JSON.parse(execFileSync("npx", ["--yes", "wrangler@4.150.0", "d1", "execute", "loppis", "--remote", "--json", "--command", sql], { cwd: "worker", maxBuffer: 64 * 1024 * 1024 }).toString())[0].results;
console.log("TOTAL", JSON.stringify(q("SELECT COUNT(*) n, MIN(created_at) first_c, MAX(created_at) last_c, MIN(paid_at) first_p, MAX(paid_at) last_p FROM own_sales")));
console.log("SENASTE", JSON.stringify(q("SELECT item_id, substr(title,1,50) t, unit_price, quantity, created_at, paid_at FROM own_sales ORDER BY rowid DESC LIMIT 8")));
console.log("PER_MANAD", JSON.stringify(q("SELECT substr(COALESCE(paid_at, created_at),1,7) m, COUNT(*) n FROM own_sales GROUP BY m ORDER BY m DESC LIMIT 8")));
console.log("SYNC", JSON.stringify(q("SELECT value FROM app_secrets WHERE key = 'orders_sync'")));
console.log("AUTH", JSON.stringify(q("SELECT json_extract(value, '$.expires') AS expires, json_extract(value, '$.connected_at') AS connected_at FROM app_secrets WHERE key = 'tradera_user'")));
console.log("SALDA_LISTINGS_30D", JSON.stringify(q("SELECT COUNT(*) n FROM listings WHERE seller = 'Joulupukkin' AND status = 'Såld' AND COALESCE(sold_seen, end_at) >= date('now','-30 day')")));
// Samma anrop som appen gör mot workern.
const since = new Date(Date.now() - 30 * 864e5).toISOString();
const r = await fetch("https://loppis-bevakning.loppis.workers.dev/data/own", { method: "POST", headers: { "Content-Type": "application/json", "x-app-token": process.env.APP_TOKEN ?? "" }, body: JSON.stringify({ op: "sales_since", since }) });
const t = await r.text();
console.log("WORKER", r.status, t.slice(0, 300).replace(/"title":"[^"]*"/g, '"title":"…"'));
// Samma anrop som appens vy Mina annonser (Vercel).
const v = await fetch("https://cartoon-hero-theta.vercel.app/api/campaign", { method: "POST", headers: { "Content-Type": "application/json", "x-app-token": process.env.APP_TOKEN ?? "" }, body: JSON.stringify({ action: "dashboard" }) });
const vd = await v.json().catch(() => ({}));
console.log("VERCEL", v.status, JSON.stringify({ ok: vd.ok, error: vd.error, items: vd.items?.length, sales: vd.sales?.length, sold: vd.summary?.all?.sold, revenue: vd.summary?.all?.revenue, value: vd.summary?.all?.value }));
