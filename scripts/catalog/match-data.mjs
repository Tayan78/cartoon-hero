// Startpaketet + databasens läge → underlag för förslagen (suggest.mjs och suggest-eval.mjs).
import { b64ToVec } from "../../lib/figmatch.js";
import { groupOfItem } from "../../lib/catalog/suggest.js";
import { readSource } from "./source.mjs";
import { readVectors } from "./vectors.mjs";

// links/items/rejected ur op match_state, figure ur op figure_refs.
export async function matchData({ dataDir, vectorFiles, links, items, figure = [] }) {
  const { tables } = await readSource(dataDir);
  const vecs = new Map(vectorFiles.flatMap(readVectors).map((r) => [r.sha256, b64ToVec(r.vec)]));
  const link = new Map(links.map((l) => [l.pid, l]));
  const images = new Map();
  for (const x of [...tables.listing_images].sort((a, b) => a.position - b.position)) images.has(x.pid) ? images.get(x.pid).push(x.sha256) : images.set(x.pid, [x.sha256]);
  const posts = tables.listings.map((l) => {
    const k = link.get(l.pid);
    // Ett nummer på en del ur ett set är setets nummer, inte figurens.
    const model = ["candidate", "verified"].includes(k?.status) && l.kind !== "del_av_set" ? String(k.item_number) : null;
    return { pid: l.pid, title: l.title, description: l.description, category: l.category, kind: l.kind, status: k?.status ?? "review", model, number: l.model_candidate, hints: String(l.number_hints ?? "").split("|").filter(Boolean), images: images.get(l.pid) ?? [] };
  });
  const byNumber = new Map();
  for (const it of items) {
    const n = String(it.item_number);
    if (byNumber.has(n)) byNumber.get(n).item_id = null; // samma nummer på flera modeller: du väljer
    else byNumber.set(n, { number: n, item_id: it.item_id, names: [it.name_sv, it.name_en, it.name_de, it.breed_sv].filter(Boolean), year: it.release_year ?? null, group: groupOfItem(it) });
  }
  // En bild som används för flera modeller bevisar ingen av dem.
  const uses = new Map();
  for (const p of posts) if (p.model) for (const sha of p.images) uses.set(sha, (uses.get(sha) ?? new Set()).add(p.model));
  const refs = [
    ...posts.filter((p) => p.model && !["merch", "presentkort", "extern"].includes(p.kind)).flatMap((p) => p.images.filter((s) => vecs.has(s) && uses.get(s).size === 1).map((sha) => ({ model: p.model, pid: p.pid, sha, vec: vecs.get(sha) }))),
    ...figure.map((f) => ({ model: String(f.model), pid: null, url: f.image_url, vec: b64ToVec(f.vec) })),
  ];
  return { posts, refs, models: [...byNumber.values()], vecs };
}
