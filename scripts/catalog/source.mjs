// Startpaketet (manifest.json, r2-manifest.csv, Schleich-master.zip) → rader för importen.
// Läser bara. Källdatabasen öppnas i läsläge.
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fold, listingKind } from "../../lib/catalog/text.js";
import { fileSha256, openZip } from "./zip.mjs";

export const csv = (text) => {
  const [head, ...lines] = text.replace(/^\uFEFF/, "").split(/\r?\n/).filter(Boolean).map((l) => l.split(";"));
  return lines.map((l) => Object.fromEntries(head.map((k, i) => [k, l[i] ?? ""])));
};
const jsonField = (text, key) => {
  try {
    return JSON.parse(text)[key] ?? null;
  } catch {
    return null;
  }
};

export async function readSource(dir) {
  const manifest = JSON.parse(readFileSync(join(dir, "manifest.json"), "utf8"));
  for (const [name, sha] of Object.entries(manifest.files)) {
    if (!existsSync(join(dir, name))) throw new Error(`${name} saknas i ${dir}`);
    if ((await fileSha256(join(dir, name))) !== sha) throw new Error(`${name} har fel kontrollsumma`);
  }
  const r2 = new Map(csv(readFileSync(join(dir, "r2-manifest.csv"), "utf8")).map((r) => [r.sha256, r]));
  const tmp = mkdtempSync(join(tmpdir(), "katalog-"));
  const zip = openZip(join(dir, "Schleich-master.zip"));
  let db;
  try {
    writeFileSync(join(tmp, "s.sqlite"), zip.read("Schleich.sqlite", 200_000_000));
    db = new DatabaseSync(join(tmp, "s.sqlite"), { readOnly: true });
    if (db.prepare("PRAGMA integrity_check").all()[0].integrity_check !== "ok") throw new Error("Källdatabasen är skadad");
    const all = (sql) => db.prepare(sql).all().map((r) => ({ ...r }));
    for (const [t, n] of Object.entries(manifest.counts)) {
      const got = all(`SELECT COUNT(*) AS n FROM "${t.replaceAll('"', '""')}"`)[0].n;
      if (got !== n) throw new Error(`${t}: ${got} rader, manifestet säger ${n}`);
    }
    const sources = all("SELECT store, name, country, origin FROM stores ORDER BY store");
    const origin = new Map(sources.map((s) => [s.store, s.origin]));
    const products = all("SELECT * FROM products ORDER BY pid");
    const files = all("SELECT f.path, f.archive, i.* FROM files f JOIN images i USING (sha256) ORDER BY i.sha256");
    const images = files.map((f) => {
      const m = r2.get(f.sha256);
      if (!m || m.path !== f.path || m.archive !== f.archive || Number(m.bytes) !== f.byte_count) throw new Error(`r2-manifest.csv stämmer inte för ${f.path}`);
      return { sha256: f.sha256, width: f.width, height: f.height, bytes: f.byte_count, archive: f.archive, path: f.path, r2_key: m.r2_key };
    });
    if (new Set(images.map((i) => i.sha256)).size !== r2.size) throw new Error("r2-manifest.csv har ett annat antal bilder");
    const options = all("SELECT * FROM options ORDER BY oid");
    const tables = {
      sources,
      listings: products.map((p) => ({
        pid: p.pid, store: p.store, source_id: p.source_id, title: p.title, description: p.description, category: p.category, url: p.url, sku: p.sku,
        model_candidate: p.model_candidate, match_status: p.match_status, number_hints: p.number_hints || null, tagged_new: p.tagged_new,
        kind: listingKind({ ...p, origin: origin.get(p.store), type: jsonField(p.source_json, "type") }),
        norm: ` ${fold([p.title, p.model_candidate, p.number_hints, p.sku].filter(Boolean).join(" "))} `,
      })),
      raw: [...products.map((p) => ({ kind: "post", ref: p.pid, json: p.source_json })), ...options.map((o) => ({ kind: "alternativ", ref: o.oid, json: o.source_json }))].filter((r) => r.json),
      prices: all("SELECT pid, price_type, observed_on, currency, low_cents AS low_minor, high_cents AS high_minor, available FROM prices ORDER BY pid"),
      images,
      listing_images: all("SELECT p.pid, p.position, f.sha256, p.source_url, p.role, p.alt FROM product_images p JOIN files f USING (path) ORDER BY p.pid, p.position"),
      options: options.map((o) => ({ oid: o.oid, pid: o.pid, label: o.label, price_minor: o.price_cents, available: o.available, confirmed: o.confirmed })),
      option_images: all("SELECT DISTINCT o.oid, f.sha256 FROM option_images o JOIN files f USING (path) ORDER BY 1, 2"),
      unavailable_urls: all("SELECT DISTINCT url, store, http_status FROM unavailable_urls ORDER BY url"),
    };
    // Versionens identitet: källfilerna plus reglerna som formar raderna.
    const dataset_hash = createHash("sha256").update(JSON.stringify(manifest.files)).update(JSON.stringify(tables.listings)).digest("hex");
    return { manifest, dataset_hash, snapshot: manifest.snapshot, tables, expected: Object.fromEntries(Object.entries(tables).map(([k, v]) => [k, v.length])) };
  } finally {
    db?.close();
    zip.close();
    rmSync(tmp, { recursive: true, force: true });
  }
}
