// Test av figurigenkänning (bara läsning): kan samma bildmotor som reservdelarna
// (DINOv2-small, lib/partmatch.js) känna igen Schleich-figurer?
//
// Referenser: bilder från Tradera-annonser kopplade till exakt en modell (bildlänkarna
// ligger redan i databasen, i söksvaret – inga extra API-anrop). Frågor:
//  1. en annan säljares annons av samma modell (hålls utanför indexet)
//  2. dina egna annonser med bekräftat modellnummer (bilder i R2)
// Mäter: hur ofta rätt modell kommer först och bland de fem första, med hela bilden
// respektive beskuren figur. Bilderna sparas inte.
import { execFileSync } from "node:child_process";
import { cropPart } from "../lib/partcrop.js";
import { decodeJpeg, loadAssets, toTensorData } from "../lib/partmatch.js";

const IMAGE_BASE = "https://pub-d66eac2fc4f24009a9f776d9e035776b.r2.dev";
const MAX_MODELS = Number(process.env.MAX_MODELS || 400);
const PER_MODEL = 6; // annonser i indexet per modell
const OWN_SELLER = "Joulupukkin"; // dina egna Tradera-annonser hålls utanför indexet (samma bilder som frågorna)
const LOT = /\b(parti|paket|samling|lot|bundle|mix|st\b|stycken|\d+ ?st)\b/i;

const q = (sql) => JSON.parse(execFileSync("npx", ["--yes", "wrangler@4.150.0", "d1", "execute", "loppis", "--remote", "--json", "--command", sql], { cwd: "worker", maxBuffer: 256 * 1024 * 1024 }).toString())[0].results;

// 1. Annonser med exakt en modell och bildlänkar.
const rows = [];
let last = "";
for (;;) {
  const page = q(`SELECT l.id, l.seller, l.title, p.model_number AS m, json_extract(l.raw, '$.imageLinks') AS imgs
    FROM listing_products lp JOIN products p ON p.key = lp.product_key JOIN listings l ON l.id = lp.listing_id
    WHERE lp.confidence >= 0.9 AND json_valid(l.raw) AND json_extract(l.raw, '$.imageLinks') IS NOT NULL
      AND (SELECT COUNT(*) FROM listing_products x WHERE x.listing_id = l.id) = 1 AND l.id > '${last}'
    ORDER BY l.id LIMIT 3000`);
  rows.push(...page);
  if (page.length < 3000) break;
  last = page.at(-1).id;
}
const formats = new Map();
const pickUrl = (imgs) => {
  let list = [];
  try {
    list = JSON.parse(imgs);
  } catch {}
  for (const l of list) formats.set(l.format ?? l.Format, (formats.get(l.format ?? l.Format) ?? 0) + 1);
  const byPref = (f) => list.filter((l) => String(l.format ?? l.Format).toLowerCase().includes(f)).map((l) => l.url ?? l.Url);
  const urls = [...byPref("medium"), ...byPref("normal"), ...byPref("large"), ...list.map((l) => l.url ?? l.Url)];
  return [...new Set(urls)].filter(Boolean);
};
const byModel = new Map();
for (const r of rows) {
  if (!/^\d{5}$/.test(String(r.m)) || LOT.test(r.title ?? "") || r.seller === OWN_SELLER) continue;
  const urls = pickUrl(r.imgs);
  if (!urls.length) continue;
  if (!byModel.has(r.m)) byModel.set(r.m, []);
  byModel.get(r.m).push({ id: r.id, seller: r.seller, title: r.title, url: urls[0] });
}
console.log("annonser med bild och en modell:", rows.length, "modeller:", byModel.size, "bildformat:", Object.fromEntries(formats));

// 2. Egna annonser med bekräftat nummer.
const own = q(`SELECT id, COALESCE(NULLIF(confirmed, ''), model_number) AS m, images FROM ads
  WHERE status IN ('Klar', 'Godkänd', 'Exporterad') AND images LIKE '%ads/%' LIMIT 400`)
  .filter((a) => /^\d{5}$/.test(String(a.m)))
  .map((a) => ({ m: a.m, urls: JSON.parse(a.images).filter((k) => String(k).startsWith("ads/")).slice(0, 3).map((k) => `${IMAGE_BASE}/${k}`) }));
console.log("egna annonser med nummer:", own.length);

// 3. Index (alla utom en säljares annons) och frågor (den utelämnade).
const models = [...byModel.entries()].filter(([, l]) => new Set(l.map((x) => x.seller)).size >= 2).sort((a, b) => b[1].length - a[1].length).slice(0, MAX_MODELS);
const refs = [];
const held = [];
for (const [m, list] of models) {
  const q1 = list[list.length - 1];
  held.push({ m, urls: [q1.url] });
  for (const x of list.filter((x) => x.seller !== q1.seller).slice(0, PER_MODEL)) refs.push({ m, url: x.url });
}
const ownQ = own.filter((o) => byModel.has(o.m));
for (const o of own) if (!models.some(([m]) => m === o.m) && byModel.has(o.m)) for (const x of byModel.get(o.m).slice(0, PER_MODEL)) refs.push({ m: o.m, url: x.url });
console.log("modeller i testet:", models.length, "referensbilder:", refs.length, "frågor: andra säljare", held.length, "egna", ownQ.length);

// 4. Fingeravtryck: hela bilden och beskuren figur.
const a = await loadAssets();
const whole = ({ width, height, data }) => {
  const rgb = new Float32Array(width * height * 3);
  for (let i = 0; i < width * height; i++) [rgb[i * 3], rgb[i * 3 + 1], rgb[i * 3 + 2]] = [data[i * 4], data[i * 4 + 1], data[i * 4 + 2]];
  return { rgb, width, height };
};
const run = async (img) => (await a.session.run({ pixel_values: new a.ort.Tensor("float32", toTensorData(img), [1, 3, 224, 224]) })).embedding.data;
async function embed(url) {
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(20000) });
    if (!res.ok) return null;
    const rgba = decodeJpeg(new Uint8Array(await res.arrayBuffer()));
    const crop = cropPart(rgba);
    return { whole: await run(whole(rgba)), crop: crop ? await run(crop) : null };
  } catch {
    return null;
  }
}
const t0 = Date.now();
const R = [];
for (const [i, r] of refs.entries()) {
  const e = await embed(r.url);
  if (e) R.push({ m: r.m, ...e });
  if (i % 200 === 0) console.log(`index ${i}/${refs.length} (${Math.round((Date.now() - t0) / 1000)} s)`);
}
const dot = (x, y) => {
  let s = 0;
  for (let i = 0; i < x.length; i++) s += x[i] * y[i];
  return s;
};
function rankMany(vecs, kind, truth) {
  const best = new Map();
  for (const r of R) {
    const v = kind === "crop" ? r.crop ?? r.whole : r.whole;
    for (const vec of vecs) {
      const s = dot(vec, v);
      if (!best.has(r.m) || s > best.get(r.m)) best.set(r.m, s);
    }
  }
  const order = [...best.entries()].sort((x, y) => y[1] - x[1]).map(([m]) => m);
  return order.indexOf(truth) + 1;
}
for (const [name, Q] of [["andra säljare", held], ["dina egna annonser", ownQ]]) {
  const stats = { whole: [], crop: [] };
  for (const qq of Q) {
    // Flera bilder per annons (som i appen): bästa likheten per modell över bilderna.
    const es = (await Promise.all(qq.urls.map(embed))).filter(Boolean);
    if (!es.length) continue;
    stats.whole.push(rankMany(es.map((e) => e.whole), "whole", qq.m));
    stats.crop.push(rankMany(es.map((e) => e.crop ?? e.whole), "crop", qq.m));
  }
  for (const [k, ranks] of Object.entries(stats)) {
    const n = ranks.length;
    const pct = (f) => (n ? Math.round((100 * ranks.filter(f).length) / n) : 0);
    console.log(`RESULTAT ${name} (${Q === ownQ ? "upp till 3 bilder" : "1 bild"}) · ${k === "whole" ? "hela bilden" : "beskuren"}: ${n} foton · först ${pct((r) => r === 1)} % · topp 5 ${pct((r) => r >= 1 && r <= 5)} % · topp 10 ${pct((r) => r >= 1 && r <= 10)} %`);
  }
}
console.log(`tid ${Math.round((Date.now() - t0) / 1000)} s, ${R.length} referenser med fingeravtryck`);
