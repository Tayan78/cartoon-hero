// Importens steg. send(op, body) och putImage(sha, data) går till workern eller en lokal databas.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { csv } from "./source.mjs";
import { fileSha256, openZip } from "./zip.mjs";

const PART_BYTES = 600_000;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Tillfälliga fel (429, 5xx, nätfel) försöks igen med längre och längre väntan.
export async function retry(fn, { tries = 5, wait = 1000 } = {}) {
  for (let i = 1; ; i++) {
    try {
      return await fn();
    } catch (err) {
      if (!err.temporary || i >= tries) throw err;
      await sleep(wait * 2 ** (i - 1));
    }
  }
}

export function httpTransport({ url, key, fetchImpl = fetch }) {
  const call = async (path, init) => {
    let res;
    try {
      res = await fetchImpl(`${url}/catalog-import${path}`, { ...init, headers: { ...(key ? { "x-import-key": key } : {}), ...init.headers }, signal: AbortSignal.timeout(60000) });
    } catch (err) {
      throw Object.assign(new Error(`Nätfel: ${err.message}`), { temporary: true });
    }
    const body = await res.json().catch(() => ({}));
    if (!res.ok || !body.ok) throw Object.assign(new Error(body.error || `Servern svarade ${res.status}`), { status: res.status, temporary: res.status === 429 || res.status >= 502 });
    return body;
  };
  return {
    send: (op, body = {}) => retry(() => call("", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ op, ...body }) })),
    putImage: (sha, data) => retry(() => call(`/image/${sha}`, { method: "PUT", headers: { "Content-Type": "application/octet-stream" }, body: data })),
  };
}

function* parts(rows) {
  let part = [];
  let size = 0;
  for (const r of rows) {
    const n = Buffer.byteLength(JSON.stringify(r));
    if (part.length && size + n > PART_BYTES) {
      yield part;
      part = [];
      size = 0;
    }
    part.push(r);
    size += n;
  }
  if (part.length) yield part;
}

// Torrkörning: jämför med dagens katalog och överlämningens d1-matchning.csv. Skriver inget.
export async function dryRun(t, src, dir) {
  const numbers = [...new Set(src.tables.listings.map((l) => l.model_candidate).filter(Boolean))].sort();
  const { matches } = await t.send("preview", { numbers });
  const posts = new Map();
  for (const l of src.tables.listings) if (l.model_candidate) posts.set(l.model_candidate, (posts.get(l.model_candidate) ?? 0) + 1);
  const sum = (f) => Object.fromEntries(["candidate", "unmatched", "ambiguous"].map((s) => [s, matches.filter((m) => m.status === s).reduce((a, m) => a + f(m), 0)]));
  const file = join(dir, "d1-matchning.csv");
  const was = new Map((existsSync(file) ? csv(readFileSync(file, "utf8")) : []).map((r) => [r.model_candidate, r.all_item_ids.split(/[|, ]+/).filter(Boolean).sort().join()]));
  const diff = was.size ? matches.filter((m) => (was.get(m.number) ?? "") !== m.ids.map(String).sort().join()).map((m) => ({ number: m.number, before: was.get(m.number) ?? null, now: m.ids })) : null;
  const kinds = {};
  for (const l of src.tables.listings) kinds[l.kind] = (kinds[l.kind] ?? 0) + 1;
  return { rows: src.expected, models: sum(() => 1), listings: { ...sum((m) => posts.get(m.number)), utan_modell: src.tables.listings.filter((l) => !l.model_candidate).length }, kinds, diff };
}

export async function importRows(t, src, { log = () => {}, stopAfter = Infinity } = {}) {
  const r = await t.send("begin", { dataset_hash: src.dataset_hash, snapshot: src.snapshot, expected: src.expected });
  if (r.status !== "laddar") return { version: r.version, status: r.status, sent: 0 };
  let sent = 0;
  for (const [table, rows] of Object.entries(src.tables)) {
    // Raderna skickas alltid i samma ordning, så antalet som redan finns är var vi fortsätter.
    // Bilder delas mellan versioner och skickas därför alltid; befintliga ändras inte.
    for (const part of parts(table === "images" ? (r.have.listing_images ? [] : rows) : rows.slice(r.have[table]))) {
      if (sent >= stopAfter) throw new Error("Avbruten");
      await t.send("rows", { version: r.version, table, rows: part });
      sent += part.length;
    }
    log(`${table}: ${rows.length}`);
  }
  return { version: r.version, status: "laddad", sent };
}

// Laddar upp bilder som saknas. Fel i en bild stoppar inte de andra.
export async function importImages(t, manifest, dir, { concurrency = 4, limit = Infinity, log = () => {} } = {}) {
  const { images } = await t.send("missing");
  const by = new Map();
  for (const i of images) by.has(i.archive) ? by.get(i.archive).push(i) : by.set(i.archive, [i]);
  const out = { uploaded: 0, left: images.length, problems: [], missing_archives: [] };
  const problem = async (part, ref, message) => {
    out.problems.push(`${ref}: ${message}`);
    await t.send("log", { part, ref, message }).catch(() => {});
  };
  for (const [archive, list] of by) {
    if (out.uploaded >= limit) break;
    const file = join(dir, archive);
    if (!existsSync(file)) {
      out.missing_archives.push(archive);
      await problem("arkiv", archive, `Arkivet saknas (${list.length} bilder väntar)`);
      continue;
    }
    if ((await fileSha256(file)) !== manifest.archives[archive]?.sha256) await problem("arkiv", archive, "Arkivet har fel kontrollsumma; varje bild kontrolleras ändå");
    let zip;
    try {
      zip = openZip(file);
    } catch (err) {
      await problem("arkiv", archive, err.message);
      continue;
    }
    const queue = [...list];
    const worker = async () => {
      for (let i = queue.shift(); i && out.uploaded < limit; i = queue.shift()) {
        try {
          const data = zip.read(i.path, i.bytes);
          if (createHash("sha256").update(data).digest("hex") !== i.sha256) throw Object.assign(new Error("Fel kontrollsumma"), { local: true });
          await t.putImage(i.sha256, data);
          out.uploaded++;
          out.left--;
        } catch (err) {
          if ([401, 404, 500].includes(err.status)) throw err; // fel nyckel eller miljö: avbryt allt
          await problem("bild", `${archive}/${i.path}`, err.message);
        }
      }
    };
    try {
      await Promise.all(Array.from({ length: concurrency }, worker));
    } finally {
      zip.close();
    }
    log(`${archive}: klart (${out.uploaded} uppladdade totalt)`);
  }
  return out;
}
