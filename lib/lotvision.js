// Bildanalysen till Inköparen (docs/BILDANALYS.md): från modellernas råa svar till antal hästar,
// föl och ryttare. Ren logik utan nät, modell och databas, så att den kan testas och mätas för sig.
//
// Steg 1 hittar figurerna (YOLOX-m). Den kallar ofta en liggande häst för hund eller björn, så
// steg 2 jämför varje utklipp med referensbilderna (DINOv2-small, samma som figurigenkänningen)
// och låter de närmaste rösta om gruppen. Osäkra figurer räknas som okända, alltså 0 kr.
export const VISION_VERSION = 1; // höj när bilderna läses på ett nytt sätt: nyare annonser analyseras då om

export const DETECT_SIZE = 640;
export const MIN_SCORE = 0.2;
export const MAX_FIGURES = 40; // per bild
const PERSON = 0;
const HORSE = 17;
// Människa, djur och nalle: de klasser som en Schleich-figur brukar hamna i.
const CLASSES = [PERSON, 14, 15, 16, HORSE, 18, 19, 20, 21, 22, 23, 77];

const area = (b) => Math.max(0, b.x1 - b.x0) * Math.max(0, b.y1 - b.y0);
const overlap = (a, b) => Math.max(0, Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0)) * Math.max(0, Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0));
const iou = (a, b) => overlap(a, b) / (area(a) + area(b) - overlap(a, b) || 1);

// Bilden (RGB, redan skalad så att längsta sidan är 640) → modellens indata: BGR, grå kant.
export function detectorInput({ data, width, height }) {
  const Z = DETECT_SIZE;
  const out = new Float32Array(3 * Z * Z).fill(114);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) for (let c = 0; c < 3; c++) out[c * Z * Z + y * Z + x] = data[(y * width + x) * 3 + 2 - c];
  return out;
}

// Modellens svar → rutor i bildens egna mått, bäst först och utan dubbletter. scale = 640 / längsta sidan.
export function readBoxes(o, scale, { min = MIN_SCORE, max = MAX_FIGURES } = {}) {
  const found = [];
  let p = 0;
  for (const stride of [8, 16, 32]) {
    const n = DETECT_SIZE / stride;
    for (let gy = 0; gy < n; gy++) {
      for (let gx = 0; gx < n; gx++, p += 85) {
        let best = 0;
        let cls = 0;
        for (const c of CLASSES) if (o[p + 5 + c] > best) [best, cls] = [o[p + 5 + c], c];
        const score = best * o[p + 4];
        if (score < min) continue;
        const [cx, cy] = [(o[p] + gx) * stride, (o[p + 1] + gy) * stride];
        const [w, h] = [Math.exp(o[p + 2]) * stride, Math.exp(o[p + 3]) * stride];
        found.push({ x0: (cx - w / 2) / scale, y0: (cy - h / 2) / scale, x1: (cx + w / 2) / scale, y1: (cy + h / 2) / scale, score, cls });
      }
    }
  }
  found.sort((a, b) => b.score - a.score);
  const kept = [];
  for (const b of found) if (kept.length < max && !kept.some((k) => iou(k, b) > 0.5)) kept.push(b);
  return kept;
}

// Närmaste referensbilderna röstar. near = [{ s: likhet, g: grupp }], bäst först.
const VOTES = 15;
export function vote(near) {
  const w = { horse: 0, foal: 0, human: 0, other: 0 };
  const top = near.slice(0, VOTES);
  let sum = 0;
  for (const { s, g } of top) {
    const v = Math.exp((s - top[0].s) * 20);
    w[g in w ? g : ["rider", "person"].includes(g) ? "human" : "other"] += v;
    sum += v;
  }
  const equine = sum ? (w.horse + w.foal) / sum : 0;
  return { equine, foal: equine ? w.foal / (w.horse + w.foal) : 0, human: sum ? w.human / sum : 0 };
}

// Vilken modell är det? Bara ett svar när en modell är klart mest lik. best och next = de två mest lika
// modellerna. Mätt på 2 976 referensbilder: 96 % rätt när modellen finns bland dem, 5 % får ändå ett
// svar när den saknas (docs/SNABBVARDERA.md). Därför visas den som trolig och ändrar aldrig priset.
export const MODEL_MIN = 0.7;
export const MODEL_MARGIN = 0.08;
export const sureModel = (best, next) => Boolean(best?.model && best.s >= MODEL_MIN && best.s - (next?.s ?? 0) >= MODEL_MARGIN);

// En bild: rutor med röster (b.vote) → samma rutor med grupp (b.g). En ryttare räknas bara om figuren sitter
// på en häst; övriga människor blir person (0 kr), eftersom bilden inte säkert skiljer ryttare från skötare.
export function labelBoxes(boxes) {
  const inside = (b, h) => overlap(b, h) / (area(b) || 1);
  const group = new Map();
  const equine = [];
  const people = [];
  for (const b of boxes) {
    if (b.cls === PERSON) people.push(b);
    else if (b.vote.equine >= (b.cls === HORSE ? 0.5 : 0.6)) equine.push(b);
    else group.set(b, b.vote.human >= 0.6 ? "person" : "other");
  }
  for (const b of people) {
    const horse = equine.find((h) => inside(b, h) >= 0.4 && b.y0 < h.y0 + (h.y1 - h.y0) * 0.25 && (b.x0 + b.x1) / 2 > h.x0 && (b.x0 + b.x1) / 2 < h.x1 && area(b) < area(h));
    if (horse && b.score >= 0.4) group.set(b, "rider");
    else if (b.vote.equine >= 0.8 && !equine.some((h) => inside(b, h) > 0.4)) equine.push(b); // liggande häst
    else group.set(b, b.vote.human >= 0.4 || b.score >= 0.5 ? "person" : "other");
  }
  for (const h of equine) group.set(h, h.vote.foal >= 0.5 ? "foal" : "horse");
  return boxes.map((b) => ({ ...b, g: group.get(b) }));
}

const FIELD = { horse: "horses", foal: "foals", rider: "riders", person: "people", other: "other" };
export function countImage(boxes) {
  const n = { horses: 0, foals: 0, riders: 0, people: 0, other: 0 };
  for (const b of labelBoxes(boxes)) n[FIELD[b.g]]++;
  return n;
}

// Rutorna som telefonen ritar: andelar av bilden, bäst först. s = detektorns säkerhet, v = hur stor del av
// referensbildernas röster som ger gruppen, m och ms = mest lika modell och likheten (ett spår, inget svar).
const three = (v) => Math.round(v * 1000) / 1000;
const VOTE = { horse: (v) => v.equine * (1 - v.foal), foal: (v) => v.equine * v.foal, rider: (v) => v.human, person: (v) => v.human, other: (v) => 1 - v.equine - v.human };
export function drawable(boxes, { width, height }) {
  const x = (v) => three(Math.min(1, Math.max(0, v / width)));
  const y = (v) => three(Math.min(1, Math.max(0, v / height)));
  return labelBoxes(boxes).map((b) => ({ b: [x(b.x0), y(b.y0), x(b.x1), y(b.y1)], g: b.g, s: three(b.score), v: three(Math.max(0, VOTE[b.g](b.vote))), ...(b.model ? { m: b.model, ms: three(b.like) } : {}) }));
}

// Flera bilder av samma parti visar oftast samma figurer: bilden med flest gäller, aldrig summan.
export function combineImages(images) {
  const value = (n) => (n.horses + n.foals) * 100 + n.riders * 10 + n.people;
  const best = images.reduce((a, b) => (a && value(a) >= value(b) ? a : b), null);
  return best && { ...best };
}

// Texten och bilden → antalen som kalkylen använder. Säljarens antal går före bilden.
// level: hog = text och bild säger samma sak, medel = en källa, lag = de säger olika, många figurer
// eller mest andra djur på bilden (där misstar sig modellen oftare).
export function mergeVision(result, seen) {
  if (!seen) return { ...result, count_source: hasCount(result) ? "text" : null, level: hasCount(result) ? "medel" : null };
  const c = result.counts;
  const inImage = seen.horses + seen.foals;
  if (hasCount(result)) {
    const inText = (c.horses ?? 0) + (c.foals ?? 0);
    // Texten säger bara "hästar" men bilden visar föl bland dem: fölen får fölpris.
    const foals = c.foals == null && c.horses > 0 && Math.abs(inImage - c.horses) <= 1 ? Math.min(seen.foals, c.horses) : 0;
    const counts = foals ? { ...c, horses: c.horses - foals, foals } : c;
    const level = !inText || !inImage ? "medel" : Math.abs(inText - inImage) <= Math.max(1, inText * 0.1) ? "hog" : "lag";
    return { ...result, counts, count_source: "text", level };
  }
  // Modellnumren i texten är säkrare än bilden, som då inte får lägga till figurer.
  if (result.models?.some((m) => ["horse", "foal", "rider"].includes(m.group))) return { ...result, count_source: "modellnummer", level: "medel" };
  if (!inImage && !seen.riders) return { ...result, count_source: null, level: null };
  return { ...result, counts: { ...c, horses: seen.horses, foals: seen.foals, riders: seen.riders, people: seen.people }, count_source: "bild", level: inImage + seen.riders > 8 || seen.other >= Math.max(3, inImage * 2) ? "lag" : "medel" };
}
const hasCount = (r) => ["horses", "foals", "riders"].some((k) => r.counts[k] > 0);
