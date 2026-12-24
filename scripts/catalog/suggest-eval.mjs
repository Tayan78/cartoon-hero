// Mäter och lär in förslagens vikter på poster vars nummer är känt. Numret döljs och postens egna bilder
// räknas inte. En tredjedel av posterna får sin rätta modell borttagen, som när referens saknas.
//   node scripts/catalog/suggest-eval.mjs --data <startpaket> --vectors a.jsonl,b.jsonl --state <match_state.json> [--figure <figure_refs.json>]
import { readFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { buildLibrary, candidates, features, groupOfPost, levelOf, probability } from "../../lib/catalog/suggest.js";
import { matchData } from "./match-data.mjs";

const { values: o } = parseArgs({ options: { data: { type: "string" }, vectors: { type: "string" }, state: { type: "string" }, figure: { type: "string" }, errors: { type: "boolean" } } });
const state = JSON.parse(readFileSync(o.state, "utf8"));
const { posts, refs, models, vecs } = await matchData({ dataDir: o.data, vectorFiles: o.vectors.split(","), links: state.links, items: state.items, figure: o.figure ? JSON.parse(readFileSync(o.figure, "utf8")) : [] });
const lib = buildLibrary({ posts, refs, models });
const hash = (s) => [...s].reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 7);

const cases = [];
for (const p of posts.filter((x) => x.model && x.images.some((s) => vecs.has(s)))) {
  const v = p.images.filter((s) => vecs.has(s)).map((s) => vecs.get(s));
  const base = { p: { ...p, hints: [] }, fold: hash(p.model) % 5, group: groupOfPost(p) };
  const gone = hash(p.pid) % 3 === 0;
  const rows = candidates(base.p, v, lib, { skipStore: true, hide: gone ? p.model : null });
  cases.push({ ...base, gone, rows: rows.map((r) => ({ r, x: features(r), y: r.model === p.model ? 1 : 0 })), covered: !gone && rows.some((r) => r.model === p.model && r.image != null) });
}
console.log(`poster: ${cases.length}, varav modellen finns med annan butiks bild: ${cases.filter((c) => c.covered).length}`);

// Logistisk regression med lätt regularisering.
function train(list) {
  const rows = list.flatMap((c) => c.rows);
  const n = rows[0].x.length;
  let w = new Array(n).fill(0);
  const m = new Array(n).fill(0);
  const s = new Array(n).fill(0);
  for (let t = 1; t <= 600; t++) {
    const g = new Array(n).fill(0);
    for (const { x, y } of rows) {
      let z = 0;
      for (let i = 0; i < n; i++) z += x[i] * w[i];
      const e = 1 / (1 + Math.exp(-z)) - y;
      for (let i = 0; i < n; i++) g[i] += e * x[i];
    }
    w = w.map((v, i) => {
      const gi = g[i] / list.length + 0.002 * (i ? v : 0);
      m[i] = 0.9 * m[i] + 0.1 * gi;
      s[i] = 0.999 * s[i] + 0.001 * gi * gi;
      return v - (0.05 * (m[i] / (1 - 0.9 ** t))) / (Math.sqrt(s[i] / (1 - 0.999 ** t)) + 1e-8);
    });
  }
  return w;
}
const scored = [];
for (let f = 0; f < 5; f++) {
  const w = train(cases.filter((c) => c.fold !== f));
  for (const c of cases.filter((x) => x.fold === f)) scored.push({ ...c, top: c.rows.map(({ r, y }) => ({ s: probability(r, w), y, img: r.image ?? -1, r })).sort((a, b) => b.s - a.s) });
}
const pct = (a, b) => (b ? `${Math.round((100 * a) / b)} %` : "–");
for (const g of ["alla", "hastar", "ryttare", "djur", "tillbehor"]) {
  const all = scored.filter((c) => g === "alla" || c.group === g);
  const cov = all.filter((c) => c.covered);
  const line = [`${g}: med referens ${cov.length} · rätt först ${pct(cov.filter((c) => c.top[0]?.y).length, cov.length)} · bland tre ${pct(cov.filter((c) => c.top.slice(0, 3).some((t) => t.y)).length, cov.length)} · bara bild först ${pct(cov.filter((c) => [...c.top].sort((a, b) => b.img - a.img)[0]?.y).length, cov.length)}`];
  for (const l of ["hog", "medel", "lag"]) {
    const at = all.filter((c) => c.top[0] && levelOf(c.top[0].s) === l);
    line.push(`${l}: ${at.length} st, rätt ${pct(at.filter((c) => c.top[0].y).length, at.length)}`);
  }
  const gone = all.filter((c) => c.gone);
  line.push(`rätt modell saknas (${gone.length}): felaktigt hog ${pct(gone.filter((c) => c.top[0] && levelOf(c.top[0].s) === "hog").length, gone.length)}`);
  console.log(line.join(" | "));
}
// --errors: poster där ett säkert förslag säger emot butikens nummer. Ofta samma figur med nytt nummer, ibland fel i butiken.
if (o.errors) for (const c of scored) {
  const [t] = c.top;
  if (t && !t.y && levelOf(t.s) === "hog") console.log([c.group, c.p.pid, c.p.title, c.p.model, c.gone ? "dold" : c.covered ? "fanns" : "utan referens", "→", t.r.model, t.s.toFixed(2), `bild ${t.r.image?.toFixed(2)}`, posts.find((p) => p.model === t.r.model)?.title].join(" | "));
}
console.log(JSON.stringify(train(cases).map((x) => Math.round(x * 1000) / 1000)));
