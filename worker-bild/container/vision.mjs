// Modellerna: en bild in, antal per grupp ut. Reglerna finns i lib/lotvision.js.
import ort from "onnxruntime-node";
import sharp from "sharp";
import { DETECT_SIZE, countImage, detectorInput, drawable, readBoxes, sureModel, vote } from "./lib/lotvision.js";
import { halfToFloat, toTensorData } from "./lib/partmatch.js";
import { cropPart } from "./lib/partcrop.js";

const DIM = 768;
const MAX_SIDE = 1600;
const TURNS = [0, 90, 270]; // figurer ligger ofta ner på bilden
const KEEP = 15;
const one = { intraOpNumThreads: 1, interOpNumThreads: 1 };

export async function load(dir) {
  const detect = await ort.InferenceSession.create(`${dir}/detect.onnx`, one);
  const embed = await ort.InferenceSession.create(`${dir}/embed.onnx`, one);
  return { detect, embed, refs: [] };
}

// rows = [[grupp, 768 × float16 i base64, modellnummer]] ur databasen.
export function addRefs(m, rows) {
  for (const [g, b64, model] of rows) {
    const b = Buffer.from(String(b64), "base64");
    if (b.length === DIM * 2) m.refs.push({ g, model, vec: halfToFloat(new Uint8Array(b)) }); // kopia: jämn startadress
  }
  return m.refs.length;
}

async function embedCrop(m, crop, turn) {
  const { data, info } = await sharp(crop.data, { raw: crop.info }).rotate(turn).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const { width, height } = info;
  let rgb = cropPart({ data, width, height });
  if (!rgb) {
    rgb = { rgb: new Float32Array(width * height * 3), width, height };
    for (let i = 0; i < width * height; i++) for (let c = 0; c < 3; c++) rgb.rgb[i * 3 + c] = data[i * 4 + c];
  }
  const out = await m.embed.run({ pixel_values: new ort.Tensor("float32", toTensorData(rgb), [1, 3, 224, 224]) });
  return out.embedding.data;
}

// De närmaste bilderna (near) och de två mest lika modellerna.
function nearest(m, vectors) {
  const near = [];
  let best = { s: -1 };
  let next = { s: -1 };
  for (const v of vectors) {
    for (const r of m.refs) {
      let s = 0;
      for (let d = 0; d < DIM; d++) s += v[d] * r.vec[d];
      if (r.model === best.model) best.s = Math.max(best.s, s);
      else if (s > best.s) [best, next] = [{ model: r.model, g: r.g, s }, best];
      else if (s > next.s) next = { s };
      if (near.length < KEEP || s > near[near.length - 1].s) {
        near.push({ s, g: r.g });
        near.sort((a, b) => b.s - a.s);
        if (near.length > KEEP) near.pop();
      }
    }
  }
  return { near, best, next };
}

export async function analyse(m, bytes) {
  if (!m.refs.length) throw new Error("Referensbilderna är inte laddade");
  const { data, info } = await sharp(bytes, { limitInputPixels: 50_000_000 }).rotate().resize(MAX_SIDE, MAX_SIDE, { fit: "inside", withoutEnlargement: true }).flatten({ background: "#fff" }).toColourspace("srgb").removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const raw = { width: info.width, height: info.height, channels: info.channels };
  const scale = DETECT_SIZE / Math.max(info.width, info.height);
  const small = await sharp(data, { raw }).resize(Math.max(1, Math.round(info.width * scale)), Math.max(1, Math.round(info.height * scale)), { fit: "fill" }).raw().toBuffer({ resolveWithObject: true });
  const input = new ort.Tensor("float32", detectorInput({ data: small.data, width: small.info.width, height: small.info.height }), [1, 3, DETECT_SIZE, DETECT_SIZE]);
  const out = await m.detect.run({ [m.detect.inputNames[0]]: input });
  const boxes = [];
  const models = new Map();
  for (const b of readBoxes(Object.values(out)[0].data, scale)) {
    const pad = 0.04 * Math.max(b.x1 - b.x0, b.y1 - b.y0);
    const left = Math.max(0, Math.floor(b.x0 - pad));
    const top = Math.max(0, Math.floor(b.y0 - pad));
    const width = Math.min(info.width, Math.ceil(b.x1 + pad)) - left;
    const height = Math.min(info.height, Math.ceil(b.y1 + pad)) - top;
    if (width < 8 || height < 8) continue;
    const crop = await sharp(data, { raw }).extract({ left, top, width, height }).raw().toBuffer({ resolveWithObject: true });
    const vectors = [];
    for (const t of TURNS) vectors.push(await embedCrop(m, crop, t));
    const { near, best, next } = nearest(m, vectors);
    boxes.push({ ...b, vote: vote(near), model: best.model, like: best.s });
    if (sureModel(best, next)) {
      const old = models.get(best.model);
      models.set(best.model, { number: best.model, group: best.g, count: (old?.count ?? 0) + 1, score: Math.max(old?.score ?? 0, Math.round(best.s * 100) / 100) });
    }
  }
  return { counts: countImage(boxes), figures: boxes.length, models: [...models.values()], size: [info.width, info.height], boxes: drawable(boxes, info) };
}
