// Figurigenkänning: jämför fotot med referensbilder (Tradera-annonser kopplade till en
// modell + dina godkända annonser) med samma bildmodell som reservdelarna
// (DINOv2-small, lib/partmatch.js). Ger de fem mest lika modellerna med bild, och
// fotots fingeravtryck (768 tal som float16) så att det kan bli en ny referens när du godkänner annonsen.
//
// Test 2026-12-07 (scripts/figure-eval.mjs): en annan säljares bild – rätt modell först
// 41 %, bland fem 60 %. Därför ett tillägg i Granska, inte en ersättning för Lens/Gemini.
// Igenkänningen blir bättre för varje godkänd annons (dina foton liknar dina foton).
import { dbCatalog, dbConfigured, dbFigRefs } from "./db.js";
import { decodeJpeg, embedImage, loadAssets } from "./partmatch.js";

export const FIG_TOP = 5;
const REFS_TTL = 10 * 60 * 1000;
let refsCache = null; // { at, refs: [{ m, u, s, vec }] }

// float32 → float16 → base64 (768 byte per fingeravtryck) och tillbaka.
export function vecToB64(vec) {
  const out = new Uint16Array(vec.length);
  const f = new Float32Array(1);
  const i32 = new Uint32Array(f.buffer);
  for (let k = 0; k < vec.length; k++) {
    f[0] = vec[k];
    const x = i32[0];
    const sign = (x >>> 16) & 0x8000;
    let e = ((x >>> 23) & 0xff) - 127 + 15;
    let m = x & 0x7fffff;
    if (e <= 0) {
      out[k] = sign | (e < -10 ? 0 : (m | 0x800000) >> (14 - e));
    } else if (e >= 31) {
      out[k] = sign | 0x7c00;
    } else {
      out[k] = sign | (e << 10) | (m >> 13);
    }
  }
  return Buffer.from(out.buffer).toString("base64");
}

export function b64ToVec(b64) {
  const bytes = Buffer.from(String(b64), "base64");
  const h = new Uint16Array(bytes.buffer, bytes.byteOffset, bytes.byteLength / 2);
  const out = new Float32Array(h.length);
  for (let i = 0; i < h.length; i++) {
    const v = h[i];
    const s = v & 0x8000 ? -1 : 1;
    const e = (v >> 10) & 0x1f;
    const f = v & 0x3ff;
    out[i] = e === 0 ? s * 2 ** -14 * (f / 1024) : e === 31 ? (f ? NaN : s * Infinity) : s * 2 ** (e - 15) * (1 + f / 1024);
  }
  return out;
}

export async function loadRefs({ fetchRefs = () => dbFigRefs({ op: "list" }), now = Date.now() } = {}) {
  if (refsCache && now - refsCache.at < REFS_TTL) return refsCache.refs;
  const { refs = [] } = await fetchRefs();
  refsCache = { at: now, refs: refs.map((r) => ({ m: String(r.m), u: r.u ?? null, s: r.s ?? null, vec: b64ToVec(r.v) })) };
  return refsCache.refs;
}

// Bästa likheten per modell över alla foton; bilden som liknade mest följer med.
export function rankFigures(vectors, refs, top = FIG_TOP) {
  const best = new Map();
  for (const r of refs) {
    for (const v of vectors) {
      let s = 0;
      for (let d = 0; d < v.length; d++) s += v[d] * r.vec[d];
      const cur = best.get(r.m);
      if (!cur || s > cur.score) best.set(r.m, { model: r.m, score: s, image: r.u, own: r.s === "egen" });
    }
  }
  return [...best.values()].sort((a, b) => b.score - a.score).slice(0, top).map((c) => ({ ...c, score: Math.round(c.score * 1000) / 1000 }));
}

// images: [{ data: base64-jpeg }]. Svarar { candidates, vec } eller null (inga referenser/fel).
export async function matchFigures(images, deps = {}) {
  if (!deps.refs && !dbConfigured()) return null;
  const refs = deps.refs ?? (await loadRefs(deps));
  const a = await (deps.load ?? loadAssets)();
  const vectors = [];
  for (const img of images.slice(0, 3)) vectors.push((await (deps.embed ?? embedImage)((deps.decode ?? decodeJpeg)(img.data), a)).vector);
  if (!vectors.length) return null;
  const vec = vecToB64(vectors[0]);
  if (!refs.length) return { candidates: [], vec };
  const ranked = rankFigures(vectors, refs);
  // Katalogens namn och rubrik för kandidaterna.
  let found = {};
  try {
    found = (await (deps.catalog ?? ((numbers) => dbCatalog({ op: "lookup", numbers })))(ranked.map((c) => c.model))).found ?? {};
  } catch {}
  const candidates = ranked.map((c) => {
    const k = found[c.model] ?? {};
    return { ...c, name: k.name_sv || k.name_de || k.name_en || "", title_sv: k.title_sv || "", years: k.years_text || "", in_catalog: Boolean(found[c.model]) };
  });
  return { candidates, vec };
}
