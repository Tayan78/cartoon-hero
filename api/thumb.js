// GET /api/thumb?src=ads/<id>/1.jpg&w=160 – en liten version av en av dina egna annonsbilder.
// Listorna visar bilden i 44–120 punkter. Hela fotot (1500 × 1125) tar ungefär 7 MB uppackat,
// och några hundra sådana får en iPhone att stänga appen. Miniatyren tar under 0,2 MB.
//
// Bilderna är redan publika (IMAGE_BASE i worker/wrangler.toml), så inget lösenord behövs. Bara
// den adressen och bara de kända mapparna hämtas. Svaret ligger kvar i Vercels cache och i telefonen.
import jpeg from "jpeg-js";

export const IMAGE_BASE = process.env.IMAGE_BASE || "https://pub-d66eac2fc4f24009a9f776d9e035776b.r2.dev";
const SRC = /^(ads|inv\/(?:tradera|vinted|items|people))\/[A-Za-z0-9_.-]+(\/[A-Za-z0-9_.-]+){0,2}\.jpe?g$/i;
export const WIDTHS = [160, 400];
const MAX_BYTES = 6 * 1024 * 1024;
const text = (msg, status) => new Response(msg, { status, headers: { "Cache-Control": "no-store" } });

// Medelvärdet av de bildpunkter som hamnar i varje ny punkt. Förstorar aldrig.
export function shrink({ width, height, data }, max) {
  const scale = Math.min(1, max / Math.max(width, height));
  const w = Math.max(1, Math.round(width * scale));
  const h = Math.max(1, Math.round(height * scale));
  const out = new Uint8Array(w * h * 4);
  for (let y = 0; y < h; y++) {
    const y0 = Math.floor((y * height) / h);
    const y1 = Math.max(y0 + 1, Math.floor(((y + 1) * height) / h));
    for (let x = 0; x < w; x++) {
      const x0 = Math.floor((x * width) / w);
      const x1 = Math.max(x0 + 1, Math.floor(((x + 1) * width) / w));
      let r = 0, g = 0, b = 0;
      for (let yy = y0; yy < y1; yy++)
        for (let xx = x0; xx < x1; xx++) {
          const i = (yy * width + xx) * 4;
          r += data[i];
          g += data[i + 1];
          b += data[i + 2];
        }
      const n = (y1 - y0) * (x1 - x0);
      const o = (y * w + x) * 4;
      out[o] = r / n;
      out[o + 1] = g / n;
      out[o + 2] = b / n;
      out[o + 3] = 255;
    }
  }
  return { width: w, height: h, data: out };
}

export async function GET(request) {
  const q = new URL(request.url).searchParams;
  const src = q.get("src") ?? "";
  const w = Number(q.get("w") ?? 160);
  if (!SRC.test(src) || src.includes("..") || !WIDTHS.includes(w)) return text("Ogiltig bild", 400);
  let bytes;
  try {
    const res = await fetch(`${IMAGE_BASE}/${src}`, { signal: AbortSignal.timeout(15000) });
    if (!res.ok) return text("Bilden finns inte", res.status === 404 ? 404 : 502);
    bytes = new Uint8Array(await res.arrayBuffer());
  } catch {
    return text("Bilden kunde inte hämtas", 502);
  }
  if (bytes.length > MAX_BYTES) return text("Bilden är för stor", 413);
  try {
    const img = jpeg.decode(bytes, { useTArray: true, maxResolutionInMP: 30, maxMemoryUsageInMB: 400 });
    const small = jpeg.encode(shrink(img, w), 78);
    return new Response(small.data, { headers: { "Content-Type": "image/jpeg", "Cache-Control": "public, max-age=2592000, s-maxage=31536000" } });
  } catch {
    return text("Bilden kunde inte läsas", 415);
  }
}
