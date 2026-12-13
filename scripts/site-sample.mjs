// Tillfälligt: listar egna aktiva Tradera-annonser (bara läsning) för sajtutkastet.
import { execFileSync } from "node:child_process";
const q = (sql) => JSON.parse(execFileSync("npx", ["--yes", "wrangler@4.150.0", "d1", "execute", "loppis", "--remote", "--json", "--command", sql], { cwd: "worker", maxBuffer: 256 * 1024 * 1024 }).toString())[0].results;
const act = q(`SELECT id,title,model_number,price,type,shipping,condition,url,end_at,image_count FROM listings WHERE seller='Joulupukkin' AND status='Aktiv' ORDER BY price DESC`);
console.log("AKTIVA", act.length);
for (const r of act) console.log([r.id, r.model_number, r.price, r.type, r.shipping, r.image_count, r.end_at, r.title].join(" | "));
const pick = act.filter((r) => /^\d{5}$/.test(r.model_number ?? "") && /häst|hingst|sto\b|föl|ponny|valack/i.test(r.title)).slice(0, 4);
for (const p of pick) {
  const d = q(`SELECT raw, description, condition, url FROM listings WHERE id='${p.id}'`)[0];
  console.log("\n=== DETALJ", p.id, p.title);
  console.log("URL", d.url, "SKICK", d.condition);
  console.log("RAW", (d.raw ?? "").slice(0, 3000));
  console.log("BESKRIVNING", (d.description ?? "").slice(0, 1500));
  const ad = q(`SELECT id,images,title,description,price,model_number,confirmed,name FROM ads WHERE tradera_item_id='${p.id}' OR title='${p.title.replace(/'/g, "''")}' LIMIT 1`)[0];
  console.log("AD", ad ? JSON.stringify(ad).slice(0, 2000) : "-");
}
