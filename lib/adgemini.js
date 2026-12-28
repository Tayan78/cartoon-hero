// Räkna med Gemini på ett annonskort (docs/GALLRING.md). Körs bara när du trycker på knappen, för en annons i taget.
// Workern svarar först på om annonsen redan är analyserad och om marknadsplatsen är påslagen. Först därefter hämtas
// bilderna, och de hålls bara i minnet under anropet.
import { imageUrl } from "./external/contract.js";
import { geminiConfigured } from "./gemini.js";
import { variant } from "./lotgemini.js";
import { shippingOf } from "./lots.js";
import { geminiCall } from "./purchases.js";
import { analyseImages } from "./quickgemini.js";
import { MAX_QUICK_IMAGES } from "./quicklot.js";
import { traderaGet } from "./tradera.js";

const MAX_BYTES = 6_000_000; // per bild
const MAX_TOTAL = 14_000_000; // Google tar emot 20 MB per anrop, och base64 växer med en tredjedel
const TRADERA = /(^|\.)tradera\.(net|com)$/;

// JPEG eller WebP utan kamerans uppgifter (EXIF, XMP, kommentarer). Annat format → null.
export function cleanImage(b) {
  if (b[0] === 0xff && b[1] === 0xd8) {
    const keep = [b.subarray(0, 2)];
    let i = 2;
    while (i + 4 <= b.length && b[i] === 0xff) {
      const marker = b[i + 1];
      if (marker === 0xda) return { mime: "image/jpeg", data: Buffer.concat([...keep, b.subarray(i)]) };
      const end = i + 2 + ((b[i + 2] << 8) | b[i + 3]);
      // APP0 (JFIF), APP2 (färgprofil) och APP14 (Adobe) behövs för att bilden ska visas rätt.
      const meta = (marker >= 0xe0 && marker <= 0xef && ![0xe0, 0xe2, 0xee].includes(marker)) || marker === 0xfe;
      if (!meta) keep.push(b.subarray(i, end));
      i = end;
    }
    return null;
  }
  if (b.toString("latin1", 0, 4) === "RIFF" && b.toString("latin1", 8, 12) === "WEBP") {
    const keep = [];
    for (let i = 12; i + 8 <= b.length; ) {
      const size = b.readUInt32LE(i + 4);
      const end = Math.min(b.length, i + 8 + size + (size & 1));
      const name = b.toString("latin1", i, i + 4);
      if (name === "VP8X") {
        const head = Buffer.from(b.subarray(i, end));
        head[8] &= ~0x0c; // inget EXIF och ingen XMP följer med
        keep.push(head);
      } else if (name !== "EXIF" && name !== "XMP ") keep.push(b.subarray(i, end));
      i = end;
    }
    const body = Buffer.concat(keep);
    const head = Buffer.from(b.subarray(0, 12));
    head.writeUInt32LE(body.length + 4, 4);
    return body.length ? { mime: "image/webp", data: Buffer.concat([head, body]) } : null;
  }
  return null;
}

// Bara annonsens egna bilder från källans egen bildserver.
export function allowedImage(source, url) {
  if (source !== "tradera") return imageUrl(source, url) !== null;
  try {
    const u = new URL(url);
    return u.protocol === "https:" && TRADERA.test(u.hostname) && !u.username && !u.port;
  } catch {
    return false;
  }
}

// Kortet visar en liten bild. Blocket har samma bild större; Vinteds adress är signerad och går inte att ändra.
const larger = (url) => url.replace("/dynamic/480w/", "/dynamic/1280w/");

async function download(url, fetchImpl) {
  const res = await fetchImpl(larger(url), { signal: AbortSignal.timeout(15_000), redirect: "error" });
  if (!res.ok) throw new Error(`Bilden svarade ${res.status}`);
  if (Number(res.headers.get("content-length")) > MAX_BYTES) throw new Error("Bilden är för stor");
  const bytes = Buffer.from(await res.arrayBuffer());
  const image = bytes.length <= MAX_BYTES ? cleanImage(bytes) : null;
  if (!image) throw new Error("Bilden går inte att använda");
  return image;
}

export async function adGemini(body, { call = geminiCall, get = traderaGet, fetchImpl = fetch, configured = geminiConfigured, ...deps } = {}) {
  if (!configured()) throw new Error("GEMINI_API_KEY saknas i Vercel");
  const { id, key, fresh = false } = body;
  const ad = await call({ op: "quick_gemini_ad", id, key, fresh });
  if (ad.existed) return { existed: true };

  let urls = ad.images;
  let shipping_ore = null;
  if (ad.source === "tradera") {
    const item = await get(`/v4/items/${ad.external_id}`).catch((err) => {
      throw new Error(/^Tradera (404|410)\b/.test(err.message) ? "Annonsen finns inte kvar på Tradera" : "Annonsen kunde inte hämtas från Tradera");
    });
    urls = item?.imageLinks ?? item?.ImageLinks ?? [];
    const { shipping } = shippingOf(item);
    shipping_ore = shipping == null ? null : Math.round(shipping * 100);
  }
  const wanted = [...new Set(urls)].filter((u) => allowedImage(ad.source, u)).slice(0, MAX_QUICK_IMAGES);
  if (!wanted.length) throw new Error("Annonsen har ingen bild som går att använda");
  // En bild som saknas kan vara den som visar flest figurer: då räknas inget alls.
  const images = await Promise.all(wanted.map((u) => download(u, fetchImpl))).catch(() => {
    throw new Error("Annonsens bilder kunde inte hämtas. Inget är skickat till Gemini.");
  });
  if (images.reduce((s, i) => s + i.data.length, 0) > MAX_TOTAL) throw new Error("Annonsens bilder är för stora tillsammans. Inget är skickat till Gemini.");
  await analyseImages({ id, mode: "samma", images: images.map((i) => ({ mime: i.mime, data: i.data.toString("base64") })), key: [variant("samma"), "annons"], reserve: { ad: key, shipping_ore, fresh } }, { call, ...deps });
  return { existed: false };
}
