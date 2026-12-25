// Reservdelar: känner igen en Schleich-reservdel på ett foto genom att jämföra
// med bilderna ur byggbeskrivningarna (2 871 delar). Ingen AI-tjänst och ingen
// kostnad per anrop: en bildmodell (DINOv2-small, ONNX) körs här i funktionen.
//
// Modell, index och dellista byggs i Schleich-databasen (scripts/build_part_index.py)
// och ligger publikt i R2 (bucket schleich-delar). De hämtas vid första anropet och
// hålls i minnet så länge funktionen lever.
//
// Förbehandlingen MÅSTE vara samma som i build_part_index.py: beskär delen
// (lib/partcrop.js), lägg den på en vit kvadrat, skala till 224×224, ImageNet-normalisering.
import jpeg from "jpeg-js";
import { cropPart } from "./partcrop.js";

export const PARTS_BASE = process.env.PARTS_BASE || "https://pub-7607bf54ec084c489b00232d97f280fd.r2.dev";
// Vilken version av modell + index som gäller står i partmatch/current.json, så att
// ett nytt index (t.ex. med dina bekräftade foton) kan läggas upp utan kodändring.
// PARTS_VERSION i Vercel låser en version; annars "2" om current.json inte går att läsa.
export const PARTS_VERSION = process.env.PARTS_VERSION || "";
const FALLBACK_VERSION = "2";
const SIZE = 224;
const MEAN = [0.485, 0.456, 0.406];
const STD = [0.229, 0.224, 0.225];
export const TOP = 5;

let assets = null; // { session, ort, refs, vecs, dim, parts, setNames }

async function fetchOk(url, type) {
  const res = await fetch(url, { signal: AbortSignal.timeout(60000) });
  if (!res.ok) throw new Error(`Kunde inte hämta ${url.split("/").pop()} (${res.status})`);
  return type === "json" ? res.json() : new Uint8Array(await res.arrayBuffer());
}

// float16 → float32 (indexet lagras som float16 för att vara litet).
export function halfToFloat(bytes) {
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

async function currentVersion(base) {
  try {
    return String((await fetchOk(`${base}/partmatch/current.json`, "json")).version || FALLBACK_VERSION);
  } catch {
    return FALLBACK_VERSION;
  }
}

export async function loadAssets({ base = PARTS_BASE, version = PARTS_VERSION } = {}) {
  if (assets) return assets;
  if (!version) version = await currentVersion(base);
  const ort = await import("onnxruntime-web");
  ort.env.wasm.numThreads = 1;
  const [model, index, meta, parts] = await Promise.all([
    fetchOk(`${base}/partmatch/model-${version}.onnx`),
    fetchOk(`${base}/partmatch/index-${version}.bin`),
    fetchOk(`${base}/partmatch/index-${version}.json`, "json"),
    fetchOk(`${base}/partmatch/parts.json`, "json"),
  ]);
  const session = await ort.InferenceSession.create(model, { executionProviders: ["wasm"] });
  assets = { ort, session, version, refs: meta.refs, dim: meta.dim, vecs: halfToFloat(index), parts: parts.parts, setNames: parts.set_names ?? {} };
  return assets;
}

// Bilden (RGB, valfri storlek) → modellens indata: vit kvadrat, 224×224 (ytmedel), normaliserad.
export function toTensorData({ rgb, width, height }) {
  const s = Math.max(width, height);
  const ox = (s - width) / 2;
  const oy = (s - height) / 2;
  const k = s / SIZE;
  const out = new Float32Array(3 * SIZE * SIZE);
  for (let ty = 0; ty < SIZE; ty++) {
    for (let tx = 0; tx < SIZE; tx++) {
      // Medel över källpixlarna som ryms i målpixeln (vitt utanför bilden).
      const sx0 = tx * k - ox, sx1 = (tx + 1) * k - ox;
      const sy0 = ty * k - oy, sy1 = (ty + 1) * k - oy;
      let r = 0, g = 0, b = 0, n = 0;
      const step = Math.max(1, Math.floor(k / 3));
      for (let sy = Math.floor(sy0); sy < Math.ceil(sy1); sy += step) {
        for (let sx = Math.floor(sx0); sx < Math.ceil(sx1); sx += step) {
          if (sx < 0 || sy < 0 || sx >= width || sy >= height) {
            r += 255; g += 255; b += 255;
          } else {
            const i = (sy * width + sx) * 3;
            r += rgb[i]; g += rgb[i + 1]; b += rgb[i + 2];
          }
          n += 1;
        }
      }
      const p = ty * SIZE + tx;
      out[p] = (r / n / 255 - MEAN[0]) / STD[0];
      out[SIZE * SIZE + p] = (g / n / 255 - MEAN[1]) / STD[1];
      out[2 * SIZE * SIZE + p] = (b / n / 255 - MEAN[2]) / STD[2];
    }
  }
  return out;
}

// JPEG (base64 eller bytes) → RGBA. Appen skickar redan roterade bilder på max 1500 px.
export function decodeJpeg(input) {
  const bytes = typeof input === "string" ? Buffer.from(input, "base64") : input;
  const { width, height, data } = jpeg.decode(bytes, { useTArray: true, maxMemoryUsageInMB: 256 });
  return { width, height, data };
}

// Hela bilden som RGB (används om beskärningen inte hittar någon del).
function wholeImage({ width, height, data }) {
  const rgb = new Float32Array(width * height * 3);
  for (let i = 0; i < width * height; i++) {
    rgb[i * 3] = data[i * 4];
    rgb[i * 3 + 1] = data[i * 4 + 1];
    rgb[i * 3 + 2] = data[i * 4 + 2];
  }
  return { rgb, width, height };
}

export async function embedImage(rgba, a) {
  const part = cropPart(rgba);
  const input = new a.ort.Tensor("float32", toTensorData(part ?? wholeImage(rgba)), [1, 3, SIZE, SIZE]);
  const out = await a.session.run({ pixel_values: input });
  return { vector: out.embedding.data, cropped: part !== null };
}

// Likhet mot alla referensbilder; per del räknas den bästa bilden (och det bästa fotot).
export function rankParts(vectors, a, top = TOP) {
  const best = new Map();
  for (const v of vectors) {
    for (let r = 0; r < a.refs.length; r++) {
      let s = 0;
      const o = r * a.dim;
      for (let d = 0; d < a.dim; d++) s += v[d] * a.vecs[o + d];
      const id = a.refs[r];
      if (!best.has(id) || s > best.get(id)) best.set(id, s);
    }
  }
  return [...best.entries()].sort((x, y) => y[1] - x[1]).slice(0, top);
}

// Kortet som appen visar för en kandidat.
export function partInfo(id, a, score = null) {
  const p = a.parts[id] ?? {};
  const sets = String(p.sets ?? "").split(",").map((s) => s.trim()).filter(Boolean);
  return {
    part_id: id,
    name: p.name || "",
    type: p.type || "",
    sets,
    set_names: sets.map((s) => a.setNames[s] || "").filter(Boolean).slice(0, 3),
    image: p.image || `${PARTS_BASE}/parts/${id}.png`,
    ...(score === null ? {} : { score: Math.round(score * 1000) / 1000 }),
  };
}

// images: [{ data: base64-jpeg }] (som till Gemini). Svarar med de bästa kandidaterna.
export async function matchParts(images, { load = loadAssets, top = TOP } = {}) {
  const a = await load();
  const vectors = [];
  let cropped = 0;
  for (const img of images.slice(0, 3)) {
    const e = await embedImage(decodeJpeg(img.data), a);
    vectors.push(e.vector);
    cropped += e.cropped ? 1 : 0;
  }
  return { candidates: rankParts(vectors, a, top).map(([id, s]) => partInfo(id, a, s)), cropped, photos: vectors.length };
}

// Annonsen för en reservdel innan du valt del: bara kandidaterna. Rubrik och text
// fylls i av appen när du trycker på rätt del (partListingText nedan).
export async function researchPart({ images, note = "", confirmed = "", settings = {} }, { match = matchParts } = {}) {
  const { candidates, cropped } = await match(images);
  const price = Number(settings?.parts?.price) || 29;
  const closing = settings?.listing?.closing ?? "";
  const chosen = confirmed ? candidates.find((c) => c.part_id === confirmed) : null;
  const flags = [];
  if (!cropped) flags.push("Ingen del hittades på enfärgad bakgrund – jämförde hela bilden. Fota delen ensam på ljust underlag för bättre träff.");
  return {
    kind: "part",
    part_candidates: candidates,
    title: chosen ? partListingText(chosen, note, closing).title : "Schleich reservdel",
    description: chosen ? partListingText(chosen, note, closing).description : "",
    price,
    list_basis: "standardpris för reservdelar",
    channel: "Tradera",
    flags,
    item: { name: chosen?.name || "Schleich reservdel", brand: "Schleich", category: "Reservdel" },
    article: { number: confirmed || "" },
    cost: { sek: 0 },
  };
}

// Rubrik och text för en vald del (samma regler i appen, public/app.js).
export function partListingText(part, note = "", closing = "") {
  const name = part.name || "reservdel";
  const sets = (part.sets ?? []).slice(0, 6);
  const title = `Schleich reservdel ${name} ${part.part_id}`.replace(/\s+/g, " ").slice(0, 80);
  const description = [
    [
      `Originaldel från Schleich: ${name} (artikelnummer ${part.part_id}).`,
      sets.length ? `Ingår i set ${sets.join(", ")}${(part.sets ?? []).length > sets.length ? " m.fl." : ""}.` : "",
      "Begagnad, i bra skick enligt bild.",
      String(note ?? "").trim(),
    ].filter(Boolean).join(" "),
    closing,
  ].filter(Boolean).join("\n\n");
  return { title, description };
}

// ---------- Sök del (Granska → "Annat artikelnummer") ----------
// Bara dellistan (parts.json, ~0,4 MB) – modellen behövs inte för att söka.
let partList = null;
export async function loadPartList({ base = PARTS_BASE } = {}) {
  if (assets) return { parts: assets.parts, setNames: assets.setNames };
  if (!partList) {
    const p = await fetchOk(`${base}/partmatch/parts.json`, "json");
    partList = { parts: p.parts, setNames: p.set_names ?? {} };
  }
  return partList;
}

// 8 siffror = artikelnummer, 6 siffror = äldre format (106083 = 10106083),
// 5 siffror = setnummer (alla delar i setet), annars namn (t.ex. "äpplen").
export function lookupParts(q, list, limit = 30) {
  const query = String(q ?? "").trim().toLowerCase();
  if (!query) return [];
  const a = { parts: list.parts, setNames: list.setNames };
  const ids = Object.keys(list.parts);
  let hits;
  if (/^\d{8}$/.test(query)) hits = ids.filter((id) => id === query);
  else if (/^\d{6}$/.test(query)) hits = ids.filter((id) => id === `10${query}`);
  else if (/^\d{5}$/.test(query)) hits = ids.filter((id) => String(list.parts[id].sets ?? "").split(",").map((x) => x.trim()).includes(query));
  else hits = ids.filter((id) => String(list.parts[id].name ?? "").toLowerCase().includes(query) || id.includes(query));
  return hits.slice(0, limit).map((id) => partInfo(id, a));
}
