// Rubrik och bild till Inköparens granskningsvy. Hämtas från Tradera när raderna visas
// och skickas vidare till telefonen; inget av det lagras (varken i D1, R2 eller loggar).
// Workern reserverar anropen först: bara annonser i granskningen, med tak per dygn.
import { scoutCall } from "./purchases.js";
import { traderaGet } from "./tradera.js";

export const PREVIEW_MAX = 10; // annonser per anrop

const pick = (o, k) => o?.[k] ?? o?.[k[0].toUpperCase() + k.slice(1)];
const https = (u) => (/^https:\/\//i.test(String(u ?? "")) ? String(u) : null);

export function previewOf(id, item, now = Date.now()) {
  const thumb = https(pick(item, "thumbnailLink"));
  const large = https((pick(item, "imageLinks") ?? [])[0]);
  const end = Date.parse(pick(item, "endDate") ?? "");
  return {
    id,
    title: String(pick(item, "shortDescription") ?? "").trim() || null,
    image: thumb ?? large,
    image_large: large ?? thumb,
    ended: pick(pick(item, "status"), "ended") === true || (Number.isFinite(end) && end < now),
  };
}

export async function scoutPreview(ids, { get = traderaGet, reserve = (list) => scoutCall({ op: "scout_preview", ids: list }), now = Date.now() } = {}) {
  const wanted = [...new Set((Array.isArray(ids) ? ids : []).map(Number))].filter((n) => Number.isSafeInteger(n) && n > 0).slice(0, PREVIEW_MAX);
  if (!wanted.length) return { previews: [], capped: false };
  const r = await reserve(wanted);
  const previews = await Promise.all(
    (r.ids ?? []).map((id) =>
      get(`/v4/items/${id}`).then(
        (item) => previewOf(id, item, now),
        (err) => (/^Tradera (404|410)\b/.test(err.message) ? { id, gone: true } : { id, error: true }),
      ),
    ),
  );
  return { previews, capped: Boolean(r.capped) };
}
