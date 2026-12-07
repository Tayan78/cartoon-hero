// Reservdelar: beskär ett foto av en del på enfärgad bakgrund ner till själva delen
// och gör bakgrunden vit – så att fotot liknar bilderna i byggbeskrivningarna.
// Samma metod som scripts/crop_photo.py i Schleich-databasen (testad på 14 foton):
// bakgrunden modelleras som en jämn yta (andragradspolynom) anpassad till pixlarna
// runt delen, så att ljusskillnader och skuggor i bakgrunden inte räknas som del.
// Bara ren JavaScript (inga inbyggda bibliotek), så att det fungerar på Vercel.

const WORK = 800; // arbetsstorlek (längsta sida)

// RGBA (Uint8Array/Uint8ClampedArray) → RGB Float32Array i arbetsstorlek (ytmedel vid förminskning).
export function shrink({ data, width, height }, maxSide = WORK) {
  const k = Math.max(1, Math.max(width, height) / maxSide);
  const w = Math.max(1, Math.round(width / k));
  const h = Math.max(1, Math.round(height / k));
  const out = new Float32Array(w * h * 3);
  const cnt = new Float32Array(w * h);
  for (let y = 0; y < height; y++) {
    const ty = Math.min(h - 1, Math.floor(y / k));
    for (let x = 0; x < width; x++) {
      const tx = Math.min(w - 1, Math.floor(x / k));
      const s = (y * width + x) * 4;
      const t = ty * w + tx;
      out[t * 3] += data[s];
      out[t * 3 + 1] += data[s + 1];
      out[t * 3 + 2] += data[s + 2];
      cnt[t] += 1;
    }
  }
  for (let i = 0; i < w * h; i++) {
    const c = cnt[i] || 1;
    out[i * 3] /= c;
    out[i * 3 + 1] /= c;
    out[i * 3 + 2] /= c;
  }
  return { rgb: out, width: w, height: h };
}

// Löser A x = b (6×6) med Gauss-elimination.
function solve(A, b) {
  const n = b.length;
  const M = A.map((row, i) => [...row, b[i]]);
  for (let c = 0; c < n; c++) {
    let p = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[p][c])) p = r;
    [M[c], M[p]] = [M[p], M[c]];
    const d = M[c][c] || 1e-9;
    for (let r = 0; r < n; r++) {
      if (r === c) continue;
      const f = M[r][c] / d;
      for (let k = c; k <= n; k++) M[r][k] -= f * M[c][k];
    }
  }
  return M.map((row, i) => row[n] / (row[i] || 1e-9));
}

const terms = (x, y) => [1, x, y, x * x, y * y, x * y];

// Bakgrunden som andragradsyta per färgkanal, anpassad till pixlarna utanför `exclude`.
export function fitBackdrop({ rgb, width, height }, exclude = null) {
  const coef = [];
  for (let c = 0; c < 3; c++) {
    const A = Array.from({ length: 6 }, () => new Array(6).fill(0));
    const b = new Array(6).fill(0);
    for (let i = 0; i < width * height; i += 7) {
      if (exclude && exclude[i]) continue;
      const t = terms((i % width) / width, Math.floor(i / width) / height);
      const v = rgb[i * 3 + c];
      for (let r = 0; r < 6; r++) {
        b[r] += t[r] * v;
        for (let s = 0; s < 6; s++) A[r][s] += t[r] * t[s];
      }
    }
    coef.push(solve(A, b));
  }
  const bg = new Float32Array(width * height * 3);
  for (let y = 0; y < height; y++) {
    const ny = y / height;
    for (let x = 0; x < width; x++) {
      const nx = x / width;
      const i = (y * width + x) * 3;
      for (let c = 0; c < 3; c++) {
        const k = coef[c];
        bg[i + c] = k[0] + k[1] * nx + k[2] * ny + k[3] * nx * nx + k[4] * ny * ny + k[5] * nx * ny;
      }
    }
  }
  return bg;
}

// Binär morfologi med kors-element (som scipy.ndimage), `n` varv. Görs med ett
// avståndsfält (stadskvartersavstånd) i två svep i stället för n svep över bilden.
function cityDistance(mask, w, h, target, outsideIsTarget) {
  const INF = 1e9;
  const d = new Float32Array(w * h);
  for (let i = 0; i < w * h; i++) d[i] = mask[i] === target ? 0 : INF;
  const edge = outsideIsTarget ? 1 : INF;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      if (d[i] === 0) continue;
      const up = y > 0 ? d[i - w] + 1 : edge;
      const left = x > 0 ? d[i - 1] + 1 : edge;
      d[i] = Math.min(d[i], up, left);
    }
  }
  for (let y = h - 1; y >= 0; y--) {
    for (let x = w - 1; x >= 0; x--) {
      const i = y * w + x;
      if (d[i] === 0) continue;
      const down = y < h - 1 ? d[i + w] + 1 : edge;
      const right = x < w - 1 ? d[i + 1] + 1 : edge;
      d[i] = Math.min(d[i], down, right);
    }
  }
  return d;
}
function dilate(m, w, h, n) {
  const d = cityDistance(m, w, h, 1, false);
  const out = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++) out[i] = d[i] <= n ? 1 : 0;
  return out;
}
function erode(m, w, h, n) {
  // Utanför bilden räknas som bakgrund (som scipy:s binary_erosion).
  const d = cityDistance(m, w, h, 0, true);
  const out = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++) out[i] = d[i] > n ? 1 : 0;
  return out;
}

// Sammanhängande områden (4-grannar). Returnerar etiketter och antal.
function label(mask, w, h) {
  const lab = new Int32Array(w * h);
  let n = 0;
  const stack = [];
  for (let i = 0; i < w * h; i++) {
    if (!mask[i] || lab[i]) continue;
    n += 1;
    lab[i] = n;
    stack.push(i);
    while (stack.length) {
      const j = stack.pop();
      const x = j % w;
      if (x > 0 && mask[j - 1] && !lab[j - 1]) { lab[j - 1] = n; stack.push(j - 1); }
      if (x < w - 1 && mask[j + 1] && !lab[j + 1]) { lab[j + 1] = n; stack.push(j + 1); }
      if (j >= w && mask[j - w] && !lab[j - w]) { lab[j - w] = n; stack.push(j - w); }
      if (j + w < w * h && mask[j + w] && !lab[j + w]) { lab[j + w] = n; stack.push(j + w); }
    }
  }
  return { lab, n };
}

// Fyller hål: allt som inte nås från kanten utan att korsa masken räknas som del.
function fillHoles(mask, w, h) {
  const outside = new Uint8Array(w * h);
  const stack = [];
  for (let i = 0; i < w * h; i++) {
    const x = i % w;
    const y = Math.floor(i / w);
    if ((x === 0 || y === 0 || x === w - 1 || y === h - 1) && !mask[i]) {
      outside[i] = 1;
      stack.push(i);
    }
  }
  while (stack.length) {
    const j = stack.pop();
    const x = j % w;
    if (x > 0 && !mask[j - 1] && !outside[j - 1]) { outside[j - 1] = 1; stack.push(j - 1); }
    if (x < w - 1 && !mask[j + 1] && !outside[j + 1]) { outside[j + 1] = 1; stack.push(j + 1); }
    if (j >= w && !mask[j - w] && !outside[j - w]) { outside[j - w] = 1; stack.push(j - w); }
    if (j + w < w * h && !mask[j + w] && !outside[j + w]) { outside[j + w] = 1; stack.push(j + w); }
  }
  const out = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++) out[i] = outside[i] ? 0 : 1;
  return out;
}

// Delen = största området som skiljer sig från bakgrunden (färg eller mättnad).
export function objectMask({ rgb, width: w, height: h }, bg) {
  let m = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++) {
    let d = 0;
    let mx = 0;
    let mn = 255;
    for (let c = 0; c < 3; c++) {
      const v = rgb[i * 3 + c];
      d = Math.max(d, Math.abs(v - bg[i * 3 + c]));
      mx = Math.max(mx, v);
      mn = Math.min(mn, v);
    }
    m[i] = d > 25 || mx - mn > 40 ? 1 : 0;
  }
  m = dilate(erode(m, w, h, 2), w, h, 2); // öppning: tar bort brus
  const { lab, n } = label(dilate(m, w, h, 6), w, h);
  if (!n) return null;
  const size = new Float64Array(n + 1);
  for (let i = 0; i < w * h; i++) if (m[i]) size[lab[i]] += 1;
  let big = 1;
  for (let k = 2; k <= n; k++) if (size[k] > size[big]) big = k;
  const region = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++) region[i] = lab[i] === big ? 1 : 0;
  const core = erode(region, w, h, 6);
  const out = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++) out[i] = (region[i] && m[i]) || core[i] ? 1 : 0;
  return fillHoles(out, w, h);
}

// Hela beskärningen: RGBA-bild → { rgb, width, height } med delen på vit bakgrund,
// eller null om ingen del hittades (då används hela bilden).
export function cropPart(image) {
  const small = shrink(image);
  const { width: w, height: h } = small;
  let m = objectMask(small, fitBackdrop(small));
  if (!m) return null;
  m = objectMask(small, fitBackdrop(small, dilate(m, w, h, 25)));
  if (!m) return null;
  let x0 = w, y0 = h, x1 = -1, y1 = -1;
  for (let i = 0; i < w * h; i++) {
    if (!m[i]) continue;
    const x = i % w;
    const y = Math.floor(i / w);
    if (x < x0) x0 = x;
    if (x > x1) x1 = x;
    if (y < y0) y0 = y;
    if (y > y1) y1 = y;
  }
  // För litet (brus) eller nästan hela bilden (ingen tydlig bakgrund): använd hela bilden.
  if (x1 - x0 < 8 || y1 - y0 < 8 || ((x1 - x0) * (y1 - y0)) / (w * h) > 0.9) return null;
  const pad = 10;
  x0 = Math.max(0, x0 - pad); y0 = Math.max(0, y0 - pad);
  x1 = Math.min(w - 1, x1 + pad); y1 = Math.min(h - 1, y1 + pad);
  const cw = x1 - x0 + 1;
  const ch = y1 - y0 + 1;
  // Mjuk kant: masken suddas lite (3×3-medel två gånger) innan den läggs på.
  let soft = new Float32Array(w * h);
  for (let i = 0; i < w * h; i++) soft[i] = m[i];
  for (let pass = 0; pass < 2; pass++) {
    const next = new Float32Array(w * h);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        let s = 0;
        let c = 0;
        for (let dy = -1; dy <= 1; dy++) {
          for (let dx = -1; dx <= 1; dx++) {
            const xx = x + dx;
            const yy = y + dy;
            if (xx < 0 || yy < 0 || xx >= w || yy >= h) continue;
            s += soft[yy * w + xx];
            c += 1;
          }
        }
        next[y * w + x] = s / c;
      }
    }
    soft = next;
  }
  const rgb = new Float32Array(cw * ch * 3);
  for (let y = 0; y < ch; y++) {
    for (let x = 0; x < cw; x++) {
      const i = (y + y0) * w + (x + x0);
      const a = soft[i];
      for (let c = 0; c < 3; c++) rgb[(y * cw + x) * 3 + c] = small.rgb[i * 3 + c] * a + 255 * (1 - a);
    }
  }
  return { rgb, width: cw, height: ch };
}
