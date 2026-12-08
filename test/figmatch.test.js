import { test } from "node:test";
import assert from "node:assert/strict";
import { b64ToVec, matchFigures, rankFigures, vecToB64 } from "../lib/figmatch.js";
import { ads } from "../worker/src/ads.js";
import { figrefs } from "../worker/src/figrefs.js";
import { fakeD1 } from "./helpers/fake-d1.js";

const unit = (seed) => {
  const v = new Float32Array(384).map((_, i) => Math.sin(seed * 7.1 + i * 0.37));
  const n = Math.hypot(...v);
  return v.map((x) => x / n);
};

test("Fingeravtryck: float16 i base64 tur och retur", () => {
  const v = unit(1);
  const b = vecToB64(v);
  assert.equal(Buffer.from(b, "base64").length, 768);
  const back = b64ToVec(b);
  assert.ok(Math.max(...v.map((x, i) => Math.abs(x - back[i]))) < 1e-3);
});

test("Rangordning: bästa likheten per modell, bild och egen källa följer med", () => {
  const refs = [
    { m: "13773", u: "a.jpg", s: "tradera", vec: unit(1) },
    { m: "13773", u: "b.jpg", s: "egen", vec: unit(1.01) },
    { m: "13811", u: "c.jpg", s: "tradera", vec: unit(5) },
  ];
  const r = rankFigures([unit(1.01)], refs);
  assert.deepEqual(r.map((c) => c.model), ["13773", "13811"]);
  assert.deepEqual([r[0].image, r[0].own], ["b.jpg", true]);
});

test("Matchning: kandidater med katalogens namn och fotots fingeravtryck", async () => {
  const refs = [{ m: "13773", u: "a.jpg", s: "tradera", vec: unit(1) }, { m: "14805", u: "c.jpg", s: "tradera", vec: unit(9) }];
  const out = await matchFigures([{ data: "" }], {
    refs,
    load: async () => ({}),
    decode: () => ({}),
    embed: async () => ({ vector: unit(1) }),
    catalog: async () => ({ found: { 13773: { name_sv: "Tinker sto", title_sv: "Schleich Tinker sto häst 13773 (2014–19)", years_text: "2014–19" } } }),
  });
  assert.equal(out.candidates[0].model, "13773");
  assert.deepEqual([out.candidates[0].name, out.candidates[0].title_sv, out.candidates[1].in_catalog], ["Tinker sto", "Schleich Tinker sto häst 13773 (2014–19)", false]);
  assert.equal(Buffer.from(out.vec, "base64").length, 768);
});

test("Referenser i databasen: lägg till, hoppa över dåliga, nycklar och statistik", async () => {
  const db = fakeD1();
  const vec = vecToB64(unit(2));
  const vec768 = vecToB64(new Float32Array(768).fill(0.03));
  assert.equal(vec768.length, 2048);
  const out = await figrefs(db, { op: "add", refs: [{ ref_key: "tradera:1", model: "13773", image_url: "x.jpg", vec }, { ref_key: "tradera:2", model: "abc", vec }, { ref_key: "tradera:3", model: "13773", vec: "kort" }, { ref_key: "tradera:4", model: "13811", vec: vec768 }] });
  assert.deepEqual([out.added, out.rejected], [2, 2], "bildmodellens 768 tal godtas");
  assert.deepEqual((await figrefs(db, { op: "keys", prefix: "tradera:" })).keys.sort(), ["tradera:1", "tradera:4"]);
  const { refs } = await figrefs(db, { op: "list" });
  assert.deepEqual([refs[0].m, refs[0].u, refs[0].v], ["13773", "x.jpg", vec]);
  assert.equal(b64ToVec(refs[1].v).length, 768);
});

test("Godkänd annons med modellnummer blir en referens (fotot i R2)", async () => {
  const env = { DB: fakeD1(), IMAGE_BASE: "https://pub-x.r2.dev" };
  const vec = vecToB64(unit(3));
  await env.DB.prepare("INSERT INTO ads (id, status, images, result, confirmed) VALUES ('G1', 'Klar', ?1, ?2, '13773')").bind(JSON.stringify(["ads/G1/1.jpg"]), JSON.stringify({ fig_vec: vec })).run();
  await env.DB.prepare("INSERT INTO ads (id, status, images, result) VALUES ('G2', 'Klar', ?1, ?2)").bind(JSON.stringify(["ads/G2/1.jpg"]), JSON.stringify({ fig_vec: vec })).run();
  await ads(env, { op: "update", id: "G1", fields: { status: "Godkänd" } });
  await ads(env, { op: "approve", items: [{ id: "G2" }] });
  const { refs } = await figrefs(env.DB, { op: "list" });
  assert.deepEqual(refs.map((r) => [r.m, r.u, r.s]), [["13773", "https://pub-x.r2.dev/ads/G1/1.jpg", "egen"]], "utan modellnummer ingen referens");
});
