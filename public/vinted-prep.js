// Förbered bilder för hela Vinted-kön: namn, urval och körning. Inga beroenden till sidan,
// så att allt går att testa. Mappen eller ZIP-filen ligger bakom "sink".
import { isItemId } from "./vinted-ref.js";

// Gemensam undermapp i den valda bildmappen. Fast namn: Vinteds filväljare minns den.
export const SHARED_DIR = "Vinted-bilder";
export const PARALLEL = 3; // annonser samtidigt, en bild i taget var
export const ZIP_PART_BYTES = 60 * 1024 * 1024;

// S00342-01.jpg. Huvudbilden är alltid 01, och ID:t gör att två annonser aldrig kan krocka.
export const pickName = (itemId, n) => `${itemId}-${String(n + 1).padStart(2, "0")}.jpg`;
export const pickNames = (it) => it.images.map((_, n) => pickName(it.item_id, n));
// Raden till fältet Filnamn i Windows filväljare.
export const pickLine = (it) => pickNames(it).map((n) => `"${n}"`).join(" ");
// Bara filer med annonsens eget lager-ID och appens namnmönster räknas som appens.
export const isOwnFile = (itemId, name) => isItemId(itemId) && new RegExp(`^${itemId}-\\d{2,3}\\.jpg$`).test(name);

// Vilka annonser i urvalet som kan förberedas, och varför de andra inte kan det.
// all = hela kön i alla lådor: två annonser med samma lager-ID skulle skriva över varandra.
export function planPrep(items, all = items) {
  const seen = new Map();
  for (const i of all) if (i.item_id) seen.set(i.item_id, (seen.get(i.item_id) ?? new Set()).add(i.ad_id));
  const ready = [];
  const issues = [];
  let skipped = 0;
  for (const it of items) {
    if (it.state !== "redo") {
      skipped += it.state === "överhoppad" ? 1 : 0;
      continue;
    }
    const why = !isItemId(it.item_id)
      ? "saknar lager-ID"
      : seen.get(it.item_id).size > 1
        ? `${it.item_id} finns på flera annonser i kön`
        : it.title_conflict
          ? it.title_conflict
          : it.blocked
            ? it.blocked
            : it.other_vinted?.length
              ? "har redan en aktiv Vinted-annons"
              : !it.images.length
                ? "saknar bilder"
                : null;
    if (why) issues.push({ ad_id: it.ad_id, item_id: it.item_id, title: it.title, why });
    else ready.push(it);
  }
  return { ready, issues, skipped, images: ready.reduce((s, i) => s + i.images.length, 0) };
}

// Gäller den sparade uppgiften om förberedda bilder fortfarande för annonsen?
export const isPrepared = (rec, it) => Boolean(rec && it?.images.length && rec.sig === it.images_sig && rec.item_id === it.item_id);

// Kör igenom annonserna. En misslyckad annons stoppar aldrig de andra.
//   fetchImage(it, n) → Blob (JPEG)    latest(it) → aktuell images_sig
//   sink.start(it), sink.write(it, namn, blob), sink.finish(it, namn[]) → sparas först när allt är skrivet
//   cancelled() → true avbryter mellan bilderna
export async function runPrep(items, { fetchImage, latest, sink, cancelled = () => false, onProgress = () => {}, parallel = PARALLEL }) {
  const out = { done: [], failed: [], cancelled: false, images: 0 };
  let next = 0;
  const report = () => onProgress({ done: out.done.length, failed: out.failed.length, total: items.length, images: out.images });
  const one = async (it) => {
    await sink.start(it);
    const files = [];
    for (const img of it.images) {
      if (cancelled()) return false;
      const blob = await fetchImage(it, img.n).catch((err) => {
        throw new Error(`bild ${img.n + 1}: ${err.message}`);
      });
      const name = pickName(it.item_id, img.n);
      await sink.write(it, name, blob);
      files.push({ name, size: blob.size });
      out.images++;
      report();
    }
    // Ändrades bilderna medan de hämtades kan mappen innehålla en blandning.
    if ((await latest(it)) !== it.images_sig) throw new Error("bilderna ändrades under tiden");
    await sink.finish(it, files);
    return true;
  };
  const worker = async () => {
    while (next < items.length && !cancelled()) {
      const it = items[next++];
      try {
        if (await one(it)) out.done.push(it.ad_id);
      } catch (err) {
        out.failed.push({ ad_id: it.ad_id, item_id: it.item_id, error: err.message });
      }
      report();
    }
  };
  await Promise.all(Array.from({ length: Math.min(parallel, items.length) }, worker));
  out.cancelled = out.done.length + out.failed.length < items.length;
  return out;
}

// Gemensam mapp: skriver bara filer med annonsens eget lager-ID och tar bara bort sådana.
export function folderSink(dir, { forget, remember }) {
  return {
    start: (it) => forget(it),
    async write(_, name, blob) {
      const w = await (await dir.getFileHandle(name, { create: true })).createWritable();
      await w.write(blob);
      await w.close();
    },
    async finish(it, files) {
      const keep = new Set(files.map((f) => f.name));
      const stale = [];
      for await (const [name, h] of dir.entries()) if (h.kind === "file" && isOwnFile(it.item_id, name) && !keep.has(name)) stale.push(name);
      for (const name of stale) await dir.removeEntry(name);
      await remember(it, { sig: it.images_sig, item_id: it.item_id, files });
    },
  };
}

// ZIP: annonserna läggs i delar, så att hela kön aldrig ligger i minnet samtidigt.
export function zipSink({ save, forget, remember, max = ZIP_PART_BYTES }) {
  const open = new Map();
  let part = [];
  let bytes = 0;
  let saving = Promise.resolve();
  const flush = () => {
    const batch = part;
    part = [];
    bytes = 0;
    if (!batch.length) return saving;
    saving = saving.then(async () => {
      await save(batch.flatMap((b) => b.files));
      for (const b of batch) await remember(b.it, { sig: b.it.images_sig, item_id: b.it.item_id, zip: true });
    });
    return saving;
  };
  return {
    async start(it) {
      open.set(it.ad_id, []);
      await forget(it);
    },
    write: async (it, name, blob) => void open.get(it.ad_id).push({ name, blob }),
    async finish(it) {
      const files = open.get(it.ad_id);
      open.delete(it.ad_id);
      part.push({ it, files });
      bytes += files.reduce((s, f) => s + f.blob.size, 0);
      if (bytes >= max) await flush();
    },
    flush,
  };
}

// Ligger filerna kvar i mappen med rätt storlek?
export async function filesPresent(dir, rec) {
  try {
    for (const f of rec.files ?? []) if ((await (await dir.getFileHandle(f.name)).getFile()).size !== f.size) return false;
    return Boolean(rec.files?.length);
  } catch {
    return false;
  }
}

// Tid per annons, från att den visas till bekräftelsen. Pauser över tio minuter räknas inte.
export function paceText(times) {
  const s = times.filter((ms) => ms > 0 && ms < 600_000).map((ms) => ms / 1000);
  return s.length ? `${Math.round(s.at(-1))} s, snitt ${Math.round(s.reduce((a, b) => a + b, 0) / s.length)} s på ${s.length} ${s.length === 1 ? "annons" : "annonser"}` : "";
}
