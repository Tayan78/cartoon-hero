// Bygger referenserna för figurigenkänningen (tabellen figure_refs via workern).
// Källor:
//  - Tradera-annonser kopplade till exakt en modell (bildlänken ligger redan i
//    söksvaret i databasen – inga extra API-anrop; bilden länkas, kopieras inte)
//  - dina godkända annonser med modellnummer (bilderna i R2)
// Bara nya annonser läggs till (ref_key), så jobbet kan köras varje vecka.
// Samma bildmodell och förbehandling som appen (lib/partmatch.js → embedImage).
import { execFileSync } from "node:child_process";
import { vecToB64 } from "../lib/figmatch.js";
import { decodeJpeg, embedImage, loadAssets } from "../lib/partmatch.js";

const DATA_URL = process.env.DATA_URL || "https://loppis-bevakning.loppis.workers.dev";
const IMAGE_BASE = process.env.IMAGE_BASE || "https://pub-d66eac2fc4f24009a9f776d9e035776b.r2.dev";
const MAX_NEW = Number(process.env.MAX_NEW || 4000);
const PER_MODEL = Number(process.env.PER_MODEL || 12);
const LOT = /\b(parti|paket|samling|lot|bundle|mix|st\b|stycken|\d+ ?st)\b/i;

const q = (sql) => JSON.parse(execFileSync("npx", ["--yes", "wrangler@4.150.0", "d1", "execute", "loppis", "--remote", "--json", "--command", sql], { cwd: "worker", maxBuffer: 256 * 1024 * 1024 }).toString())[0].results;
async function api(body) {
  const res = await fetch(`${DATA_URL}/data/figrefs`, { method: "POST", headers: { "Content-Type": "application/json", "x-app-token": process.env.APP_TOKEN }, body: JSON.stringify(body) });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.ok) throw new Error(data.error || `figrefs ${res.status}`);
  return data;
}
const firstUrl = (imgs) => {
  let list = [];
  try {
    list = JSON.parse(imgs);
  } catch {}
  const f = (x) => String(x.format ?? x.Format ?? "").toLowerCase();
  const pick = list.find((x) => f(x).includes("medium")) ?? list.find((x) => f(x).includes("normal")) ?? list[0];
  return pick ? pick.url ?? pick.Url : null;
};

const have = new Set((await api({ op: "keys", prefix: "" })).keys);
console.log("referenser redan:", have.size);

// 1. Tradera-annonser.
const todo = [];
let last = "";
for (;;) {
  const page = q(`SELECT l.id, l.title, p.model_number AS m, json_extract(l.raw, '$.imageLinks') AS imgs
    FROM listing_products lp JOIN products p ON p.key = lp.product_key JOIN listings l ON l.id = lp.listing_id
    WHERE lp.confidence >= 0.9 AND json_valid(l.raw) AND json_extract(l.raw, '$.imageLinks') IS NOT NULL
      AND (SELECT COUNT(*) FROM listing_products x WHERE x.listing_id = l.id) = 1 AND l.id > '${last}'
    ORDER BY l.id LIMIT 3000`);
  for (const r of page) {
    if (!/^\d{5}$/.test(String(r.m)) || LOT.test(r.title ?? "") || have.has(`tradera:${r.id}`)) continue;
    const url = firstUrl(r.imgs);
    if (url) todo.push({ ref_key: `tradera:${r.id}`, model: String(r.m), source: "tradera", image_url: url });
  }
  if (page.length < 3000) break;
  last = page.at(-1).id;
}
// 2. Dina godkända annonser.
for (const a of q(`SELECT id, COALESCE(NULLIF(confirmed, ''), model_number) AS m, images FROM ads WHERE status IN ('Godkänd', 'Exporterad') AND images LIKE '%ads/%'`)) {
  const m = String(a.m ?? "").slice(0, 5);
  if (!/^\d{5}$/.test(m) || have.has(`ad:${a.id}`)) continue;
  const key = JSON.parse(a.images).find((k) => String(k).startsWith("ads/"));
  if (key) todo.unshift({ ref_key: `ad:${a.id}`, model: m, source: "egen", image_url: `${IMAGE_BASE}/${key}` });
}
// Högst PER_MODEL nya per modell (egna först), så att vanliga modeller inte tar över.
const count = new Map();
const queue = todo.filter((t) => {
  const n = count.get(t.model) ?? 0;
  if (n >= PER_MODEL) return false;
  count.set(t.model, n + 1);
  return true;
}).slice(0, MAX_NEW);
console.log("nya att lägga till:", queue.length, "modeller:", count.size);

const a = await loadAssets();
const t0 = Date.now();
let batch = [];
let added = 0;
let rejected = 0;
let failed = 0;
for (const [i, t] of queue.entries()) {
  try {
    const res = await fetch(t.image_url, { signal: AbortSignal.timeout(20000) });
    if (!res.ok) throw new Error(String(res.status));
    const { vector } = await embedImage(decodeJpeg(new Uint8Array(await res.arrayBuffer())), a);
    batch.push({ ...t, vec: vecToB64(vector) });
  } catch {
    failed++;
  }
  if (batch.length >= 100 || (i === queue.length - 1 && batch.length)) {
    const r = await api({ op: "add", refs: batch });
    added += r.added;
    rejected += r.rejected ?? 0;
    if (r.rejected) console.log(`⚠️ databasen avvisade ${r.rejected} av ${batch.length} (fingeravtryck ${batch[0].vec.length} tecken)`);
    batch = [];
  }
  if (i % 250 === 0) console.log(`${i}/${queue.length} (${Math.round((Date.now() - t0) / 1000)} s)`);
}
console.log(`klart: ${added} tillagda, ${rejected} avvisade, ${failed} bilder gick inte att hämta/läsa, ${Math.round((Date.now() - t0) / 1000)} s`);
console.log("referenser:", JSON.stringify((await api({ op: "stats" })).stats));
if (queue.length && !added) {
  console.error("Inga referenser lades till – något är fel.");
  process.exit(1);
}
