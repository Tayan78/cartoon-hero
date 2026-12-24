// Bildvektorer och modellförslag till produktregistret (docs/PRODUKTREGISTER.md, fas 3).
//   node scripts/catalog/suggest.mjs <vectors|state|run|status> --env prod --data <startpaket> --vectors a.jsonl,b.jsonl
//   vectors  skickar vektorerna som saknas   run  räknar ut och lämnar in förslagen (--dry visar bara antalen)
//   state    sparar underlaget till suggest-eval.mjs i --out <mapp>. Lägg den aldrig i Git.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { buildLibrary, groupOfPost, levelOf, reasonsOf, suggest } from "../../lib/catalog/suggest.js";
import { WEIGHTS } from "../../lib/catalog/suggest-weights.js";
import { matchData } from "./match-data.mjs";
import { httpTransport } from "./run.mjs";
import { ENCODER, readVectors } from "./vectors.mjs";

const BRAND = /\b(papo|collecta|safari|bullyland|breyer|mojo)\b/i; // butikerna säljer även andra märken

// Alla poster utan säker koppling → rader för market_suggestions.
export function suggestAll({ posts, refs, models, vecs }, rejected = new Map()) {
  const lib = buildLibrary({ posts, refs, models });
  const id = new Map(models.map((m) => [m.number, m]));
  const rows = [];
  for (const p of posts) {
    if (p.model || ["verified", "rejected"].includes(p.status) || BRAND.test(p.title)) continue;
    const no = rejected.get(p.pid) ?? [];
    const found = suggest(p, p.images.map((s) => vecs.get(s)).filter(Boolean), lib, WEIGHTS, { rejected: no });
    const list = found.map((r) => ({ item_number: r.model, item_id: r.item_id, score: r.score, source: "bild", reasons: reasonsOf(r), ref: r.ref, grp: r.group }));
    // Numret står i rubriken men saknas i katalogen: säkrare än någon bild.
    if (p.status === "unmatched" && p.number && p.kind !== "del_av_set" && !no.includes(p.number)) {
      list.unshift({ item_number: p.number, item_id: null, score: 0.95, source: "nummer", reasons: ["Numret står i rubriken"], ref: null, grp: groupOfPost(p) });
    }
    const seen = new Set();
    list.filter((x) => !seen.has(x.item_number) && seen.add(x.item_number)).slice(0, 3).forEach((x, i) => rows.push({
      pid: p.pid, rank: i + 1, item_number: x.item_number, item_id: x.item_id ?? null, score: Math.round(x.score * 1000) / 1000, level: levelOf(x.score),
      grp: groupOfPost(p) === "ryttare" ? "ryttare" : id.get(x.item_number)?.group ?? x.grp ?? groupOfPost(p), source: x.source, reasons: JSON.stringify(x.reasons), ref_sha: x.ref?.sha ?? null, ref_url: x.ref?.url ?? null,
    }));
  }
  return rows;
}
export const summary = (rows) => {
  const out = {};
  for (const r of rows.filter((x) => x.rank === 1)) ((out[r.grp] ??= {})[`${r.level}${r.source === "nummer" ? " (nummer)" : ""}`] ??= 0, out[r.grp][`${r.level}${r.source === "nummer" ? " (nummer)" : ""}`]++);
  return out;
};
const chunks = (list, n) => Array.from({ length: Math.ceil(list.length / n) }, (_, i) => list.slice(i * n, (i + 1) * n));

async function fetchState(t) {
  const state = await t.send("match_state");
  const figure = [];
  for (let after = 0; after != null; ) {
    const r = await t.send("figure_refs", { after });
    figure.push(...r.refs);
    after = r.next;
  }
  return { state, figure };
}

if (process.argv[1]?.endsWith("suggest.mjs")) {
  const { values: o, positionals: [cmd] } = parseArgs({ allowPositionals: true, options: { env: { type: "string" }, data: { type: "string" }, vectors: { type: "string" }, out: { type: "string" }, url: { type: "string" }, dry: { type: "boolean" } } });
  if (o.env !== "prod") throw new Error("Ange --env prod (eller --url för en annan adress)");
  const t = httpTransport({ url: o.url || "https://loppis-bevakning.loppis.workers.dev", key: process.env.CATALOG_IMPORT_KEY });
  const files = (o.vectors ?? "").split(",").filter(Boolean);
  if (cmd === "status") console.log(JSON.stringify(await t.send("match_status"), null, 1));
  else if (cmd === "vectors") {
    const have = new Set((await t.send("vectors_have", { encoder: ENCODER })).have);
    const rows = files.flatMap(readVectors).filter((r) => !have.has(r.sha256));
    for (const c of chunks(rows, 200)) await t.send("vectors_put", { encoder: ENCODER, rows: c });
    console.log(`${rows.length} vektorer skickade, ${have.size} fanns redan`);
  } else if (cmd === "state") {
    const { state, figure } = await fetchState(t);
    mkdirSync(o.out, { recursive: true });
    writeFileSync(join(o.out, "state.json"), JSON.stringify(state));
    writeFileSync(join(o.out, "figure.json"), JSON.stringify(figure));
    console.log(`${state.links.length} poster, ${figure.length} egna referenser`);
  } else if (cmd === "run") {
    const { state, figure } = await fetchState(t);
    const rejected = new Map();
    for (const r of state.rejected) rejected.set(r.pid, [...(rejected.get(r.pid) ?? []), r.item_number]);
    const rows = suggestAll(await matchData({ dataDir: o.data, vectorFiles: files, links: state.links, items: state.items, figure }), rejected);
    const stats = summary(rows);
    console.log(JSON.stringify(stats, null, 1));
    if (!o.dry) {
      const { run } = await t.send("suggest_begin", { encoder: ENCODER, expected: rows.length, stats });
      for (const c of chunks(rows, 1000)) await t.send("suggest_put", { run, rows: c });
      console.log(JSON.stringify(await t.send("suggest_done", { run })));
    }
  } else throw new Error("Kommando saknas (vectors, state, run, status)");
}
