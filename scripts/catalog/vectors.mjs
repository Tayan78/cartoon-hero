// Bildvektorer för butiksbilderna: samma bildmodell, beskärning och kodning som figure_refs
// (lib/partmatch.js och lib/figmatch.js). Körs på en dator, aldrig i workern.
//   node scripts/catalog/vectors.mjs --data <startpaket> --archives <mapp> --out <fil.jsonl> [--shard 0/4]
// En påbörjad körning fortsätter där den slutade. PNG och WebP kräver sharp: npm install --no-save sharp
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { vecToB64 } from "../../lib/figmatch.js";
import { decodeJpeg, embedImage, loadAssets } from "../../lib/partmatch.js";
import { csv } from "./source.mjs";
import { openZip } from "./zip.mjs";

export const ENCODER = "dinov2-small-2"; // modellversionen i partmatch/current.json

// JPEG avkodas med samma bibliotek som appen. Genomskinligt blir vitt.
export async function decodeAny(bytes) {
  if (bytes[0] === 0xff && bytes[1] === 0xd8) {
    try {
      return decodeJpeg(bytes);
    } catch {} // ovanlig JPEG: sharp nedan
  }
  const { default: sharp } = await import("sharp");
  const { data, info } = await sharp(bytes).flatten({ background: "#fff" }).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  return { width: info.width, height: info.height, data };
}

export const readVectors = (file) => (existsSync(file) ? readFileSync(file, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)) : []);

async function main() {
  const { values: o } = parseArgs({ options: { data: { type: "string" }, archives: { type: "string" }, out: { type: "string" }, shard: { type: "string", default: "0/1" } } });
  const [part, of] = o.shard.split("/").map(Number);
  const done = new Set(readVectors(o.out).map((r) => r.sha256));
  const rows = csv(readFileSync(join(o.data, "r2-manifest.csv"), "utf8")).filter((r, i) => i % of === part && !done.has(r.sha256));
  const assets = await loadAssets({ version: ENCODER.split("-").at(-1) });
  const zips = new Map();
  let failed = 0;
  for (const [i, r] of rows.entries()) {
    try {
      if (!zips.has(r.archive)) zips.set(r.archive, openZip(join(o.archives, r.archive)));
      const { vector, cropped } = await embedImage(await decodeAny(zips.get(r.archive).read(r.path, Number(r.bytes))), assets);
      appendFileSync(o.out, `${JSON.stringify({ sha256: r.sha256, cropped, vec: vecToB64(vector) })}\n`);
    } catch (err) {
      failed++;
      console.error(`${r.sha256}: ${err.message}`);
    }
    if (i % 100 === 99) console.log(`${i + 1}/${rows.length}`);
  }
  console.log(`klart: ${rows.length - failed} av ${rows.length}`);
  process.exitCode = failed ? 1 : 0;
}
if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) await main();
