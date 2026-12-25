// Skärmdumpar i Snabbvärdera: var på skärmen sitter annonsens foto? Ren räkning på bildpunkterna, i
// telefonen, utan modell och utan nät (docs/SNABBVARDERA.md). Hellre ingen beskärning än en felaktig.
export const SHOT_WIDTH = 360; // bilden krymps till den här bredden innan den läses
const TALL = 1.6; // en telefonskärm är minst så hög i förhållande till bredden
const SAME = 12; // så lika är två punkter i samma enfärgade yta

const no = (kind, reason) => ({ kind, reason, box: null });

// { data: RGBA, width, height } → { kind, box, reason }.
// foto = ingen skärmdump, rör den inte. osaker = troligen en skärmdump, men fotot gick inte att avgränsa.
// skarmdump = box är fotot, i andelar av bilden.
export function findPhoto({ data, width: w, height: h }) {
  if (h < w * TALL) return no("foto", "form");
  const back = surfaces(data, w, h);
  if (!back.length) return no("foto", "ingen enfärgad yta");

  // 1 = innehåll, 0 = gränssnittets bakgrund.
  const ink = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++) ink[i] = back.some((c) => near(data, i * 4, c)) ? 0 : 1;

  const found = [];
  // Mörka partier i ett foto kan likna bakgrunden: några sådana rader delar inte fotot, men en tom rad gör det.
  const rows = Array.from({ length: h }, (_, y) => share(ink, y * w, 1, w));
  for (const [y0, y1] of runs(h, (y) => rows[y] >= 0.4, Math.round(h * 0.03), (y) => rows[y] < 0.02)) {
    if (y1 - y0 < h * 0.04) continue;
    // Smala mellanrum delar en rad med miniatyrer i egna bilder.
    for (const [x0, x1] of runs(w, (x) => share(ink, y0 * w + x, w, y1 - y0) >= 0.3, 1)) {
      const b = { x0, y0, x1, y1, area: (x1 - x0) * (y1 - y0) };
      if (x1 - x0 >= w * 0.12 && isPhoto(data, ink, w, b)) found.push(b);
    }
  }
  if (!found.length) return no("osaker", "inget foto");
  found.sort((a, b) => b.area - a.area);
  const [best, next] = found;
  if (best.area > w * h * 0.94) return no("foto", "fyller skärmen");
  if (best.area < w * h * 0.15 || best.x1 - best.x0 < w * 0.5) return no("osaker", "för litet");
  if (next && next.area > best.area * 0.6) return no("osaker", "flera lika stora");
  if (!cleanEdges(data, ink, w, h, best)) return no("osaker", "otydlig kant");
  // En punkt in, så att ingen strimma av sidan följer med.
  const inX = (x, d) => (x === 0 || x === w ? x : x + d) / w;
  const inY = (y, d) => (y === 0 || y === h ? y : y + d) / h;
  return { kind: "skarmdump", reason: null, box: { x0: inX(best.x0, 1), y0: inY(best.y0, 1), x1: inX(best.x1, -1), y1: inY(best.y1, -1) } };
}

const near = (d, p, c) => Math.abs(d[p] - c[0]) <= SAME && Math.abs(d[p + 1] - c[1]) <= SAME && Math.abs(d[p + 2] - c[2]) <= SAME;

function share(ink, from, step, n) {
  let s = 0;
  for (let i = 0; i < n; i++) s += ink[from + i * step];
  return s / n;
}

// Gränssnittets bakgrundsfärger: de som fyller hela rader, kant till kant. Ett foto har nästan alltid
// brus eller skuggor som bryter raden.
function surfaces(d, w, h) {
  const colors = [];
  let flat = 0;
  for (let y = 0; y < h; y++) {
    const p = y * w * 4;
    const c = [d[p], d[p + 1], d[p + 2]];
    let wide = true;
    for (let x = 1; x < w && wide; x++) {
      const q = p + x * 4;
      wide = Math.abs(d[q] - c[0]) <= 3 && Math.abs(d[q + 1] - c[1]) <= 3 && Math.abs(d[q + 2] - c[2]) <= 3;
    }
    if (!wide) continue;
    flat++;
    const old = colors.find((k) => Math.abs(k.c[0] - c[0]) <= 4 && Math.abs(k.c[1] - c[1]) <= 4 && Math.abs(k.c[2] - c[2]) <= 4);
    old ? old.n++ : colors.push({ c, n: 1 });
  }
  if (flat < h * 0.05) return [];
  return colors.filter((k) => k.n >= h * 0.015).sort((a, b) => b.n - a.n).slice(0, 3).map((k) => k.c);
}

// Sammanhängande sträckor där test(i) stämmer. Små glapp tillåts, men aldrig över ett i där cut(i) stämmer.
function runs(n, test, gap, cut = () => false) {
  const out = [];
  let from = -1;
  let last = -1;
  for (let i = 0; i <= n; i++) {
    if (i < n && test(i)) {
      if (from < 0) from = i;
      last = i;
    } else if (from >= 0 && (i === n || i - last > gap || cut(i))) {
      out.push([from, last + 1]);
      from = -1;
    }
  }
  return out;
}

// Ett foto är fyllt och har många nyanser. Knappar, kort och textblock har få.
function isPhoto(d, ink, w, b) {
  const seen = new Set();
  let filled = 0;
  for (let y = b.y0; y < b.y1; y++) {
    for (let x = b.x0; x < b.x1; x++) {
      const i = y * w + x;
      filled += ink[i];
      seen.add(((d[i * 4] >> 4) << 8) | ((d[i * 4 + 1] >> 4) << 4) | (d[i * 4 + 2] >> 4));
    }
  }
  return seen.size >= 40 && filled >= b.area * 0.7;
}

// Fotots kanter ska vara raka och tvära: ett steg från enfärgat till innehåll. En mjuk
// toning, som bakgrunden i ett vanligt foto, är ingen kant.
function cleanEdges(d, ink, w, h, b) {
  const edge = (inside, outside, from, step, n) => {
    let jump = 0;
    let out = 0;
    for (let i = 0; i < n; i++) {
      const [p, q] = [inside + from + i * step, outside + from + i * step];
      out += ink[q];
      if (Math.max(Math.abs(d[p * 4] - d[q * 4]), Math.abs(d[p * 4 + 1] - d[q * 4 + 1]), Math.abs(d[p * 4 + 2] - d[q * 4 + 2])) > SAME) jump++;
    }
    return jump >= n * 0.35 && out <= n * 0.25;
  };
  const [bw, bh] = [b.x1 - b.x0, b.y1 - b.y0];
  // Några punkter från gränsen på båda sidor, eftersom krympning och JPEG smetar ut den.
  return (b.y0 < 3 || edge((b.y0 + 2) * w, (b.y0 - 3) * w, b.x0, 1, bw)) && (b.y1 > h - 3 || edge((b.y1 - 3) * w, (b.y1 + 2) * w, b.x0, 1, bw))
    && (b.x0 < 3 || edge(b.x0 + 2, b.x0 - 3, b.y0 * w, w, bh)) && (b.x1 > w - 3 || edge(b.x1 - 3, b.x1 + 2, b.y0 * w, w, bh));
}
