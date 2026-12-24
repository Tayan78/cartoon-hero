import test from "node:test";
import assert from "node:assert/strict";
import { b64ToVec, vecToB64 } from "../lib/figmatch.js";
import { groupOfItem, groupOfPost, sexOf, yearOf } from "../lib/catalog/suggest.js";
import { matchData } from "../scripts/catalog/match-data.mjs";
import { httpTransport, importRows } from "../scripts/catalog/run.mjs";
import { readSource } from "../scripts/catalog/source.mjs";
import { suggestAll } from "../scripts/catalog/suggest.mjs";
import { ENCODER } from "../scripts/catalog/vectors.mjs";
import { createImportKey, handleCatalogImport } from "../worker/src/market-import.js";
import { market } from "../worker/src/market.js";
import { catalogD1, fakeD1 } from "./helpers/fake-d1.js";
import { memoryBucket, seedItems, sourcePackage } from "./helpers/catalog-source.js";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const vec = (i, mix = 0) => Float32Array.from({ length: 768 }, (_, k) => (k === i ? Math.sqrt(1 - mix ** 2) : k === 700 ? mix : 0));

async function setup() {
  const env = { CATALOG: catalogD1(), DB: fakeD1(), REFS: memoryBucket() };
  seedItems(env.CATALOG.sqlite);
  const { key } = await createImportKey(env.CATALOG);
  const t = httpTransport({ url: "http://x", key, fetchImpl: (u, init) => handleCatalogImport(new Request(u, init), env, new URL(u)) });
  const { dir } = sourcePackage();
  const src = await readSource(dir);
  await importRows(t, src);
  await t.send("activate", { version: 1 });
  env.CATALOG.sqlite.exec("UPDATE reference_images SET status = 'redo'");
  // BB-2 (utan nummer) liknar AA-1 och BB-1, som är modell 13001. Övriga bilder liknar ingen.
  const sha = (pid) => src.tables.listing_images.find((x) => x.pid === pid)?.sha256;
  const like = { "AA-1": vec(1), "BB-1": vec(1, 0.1), "BB-2": vec(1, 0.05) };
  const rows = [...new Set(src.tables.listing_images.map((x) => x.sha256))].map((s, i) => {
    const pid = Object.keys(like).find((p) => sha(p) === s);
    return { sha256: s, cropped: true, vec: vecToB64(pid ? like[pid] : vec(20 + i)) };
  });
  const file = join(mkdtempSync(join(tmpdir(), "vek-")), "v.jsonl");
  writeFileSync(file, rows.map((r) => JSON.stringify(r)).join("\n"));
  env.DB.sqlite.exec(`INSERT INTO figure_refs (ref_key, model, source, image_url, vec, created_at) VALUES ('ad:1', '13001', 'egen', 'https://img.example/1.jpg', '${vecToB64(vec(1, 0.2))}', 'x')`);
  const run = async () => {
    const state = await t.send("match_state");
    const { refs } = await t.send("figure_refs", {});
    const rejected = new Map(state.rejected.map((r) => [r.pid, [r.item_number]]));
    const out = suggestAll(await matchData({ dataDir: dir, vectorFiles: [file], links: state.links, items: state.items, figure: refs }), rejected);
    const { run: id } = await t.send("suggest_begin", { encoder: ENCODER, expected: out.length });
    if (out.length) await t.send("suggest_put", { run: id, rows: out });
    await t.send("suggest_done", { run: id });
    return out;
  };
  const one = (s) => env.CATALOG.sqlite.prepare(s).get();
  return { env, t, rows, run, one, sha, ask: (op, b = {}) => market(env, { op, ...b }) };
}

test("Regler: kön, årtal och grupp ur butikernas språk", () => {
  assert.deepEqual([[...sexOf("Vuonohevonen tamma")], [...sexOf("Fjord hengst")], [...sexOf("Arabier veulen")], [...sexOf("Koira")]], [["sto"], ["hingst"], ["fol"], []]);
  assert.deepEqual([yearOf("Hieno. Vuosiluku 2017. Käytetty"), yearOf("2017")], [2017, null]);
  assert.equal(groupOfPost({ title: "Testmeisje met arm", category: "Schleich poppetjes", kind: "figur" }), "ryttare");
  assert.equal(groupOfPost({ title: "Welshponi Tamma", category: "ponit|schleich", kind: "figur" }), "hastar");
  assert.equal(groupOfPost({ title: "Satula", category: "Schleich tarvikkeet", kind: "tillbehor" }), "tillbehor");
  assert.equal(groupOfPost({ title: "Zwarte kat", category: "Schleich dieren", kind: "figur" }), "djur");
  assert.equal(groupOfItem({ item_type: "accessory", animal_group: "People", name_en: "Western Rider" }), "ryttare");
});

test("Vektorer: samma kodning, bara kända bilder, och nivåerna hålls isär", async () => {
  const { t, rows, one, env, run } = await setup();
  await t.send("vectors_put", { encoder: ENCODER, rows: [...rows, { sha256: "f".repeat(64), vec: rows[0].vec }] });
  assert.equal(one("SELECT COUNT(*) n FROM image_vectors").n, rows.length);
  assert.equal(b64ToVec(one("SELECT vec FROM image_vectors LIMIT 1").vec).length, 768);
  await assert.rejects(t.send("vectors_put", { encoder: ENCODER, rows: [{ sha256: rows[0].sha256, vec: "AAAA" }] }), /Ogiltig vektor/);
  const before = env.DB.sqlite.prepare("SELECT * FROM figure_refs").all();
  await run();
  assert.deepEqual(env.DB.sqlite.prepare("SELECT * FROM figure_refs").all(), before); // appens referenser rörs aldrig
  const tier = (pid) => one(`SELECT tier, item_id FROM image_references WHERE pid = '${pid}'`);
  assert.deepEqual([tier("AA-1").tier, tier("BB-2").tier, tier("BB-2").item_id, tier("NN-2").tier], ["kandidat", "okand", null, "okand"]);
});

test("Förslag: posten utan nummer får rätt modell, godkänns och blir verifierad referens", async () => {
  const { t, rows, run, ask, one } = await setup();
  assert.deepEqual(await ask("suggestions"), { run: null, counts: [], rows: [], next: null });
  await t.send("vectors_put", { encoder: ENCODER, rows });
  const out = await run();
  assert.equal(out.find((r) => r.pid === "BB-2" && r.rank === 1).item_number, "13001");
  assert.ok(!out.some((r) => ["AA-1", "BB-4"].includes(r.pid))); // redan kopplad, presentkort
  const q = await ask("suggestions", { group: "hastar" });
  const p = q.rows.find((r) => r.pid === "BB-2");
  assert.deepEqual([p.suggestions[0].itemId, p.suggestions[0].inCatalog, p.images.length], [1, true, 1]);
  assert.equal(one("SELECT status FROM market_item_links WHERE pid = 'BB-2'").status, "review"); // ett förslag kopplar inget
  const saved = await ask("review_save", { pid: "BB-2", decision: "verify", item_id: 1, revision: p.link.revision });
  assert.equal(one("SELECT tier FROM image_references WHERE pid = 'BB-2'").tier, "verifierad");
  assert.ok(!(await ask("suggestions")).rows.some((r) => r.pid === "BB-2"));
  await ask("review_save", { pid: "BB-2", decision: "reset", revision: saved.row.link.revision });
  assert.ok((await ask("suggestions")).rows.some((r) => r.pid === "BB-2"));
});

test("Fel modell: samma förslag kommer inte tillbaka, inte heller efter en ny körning", async () => {
  const { run, ask } = await setup();
  await run();
  const first = async () => (await ask("suggestions")).rows.find((r) => r.pid === "BB-2")?.suggestions.map((s) => s.itemNumber) ?? [];
  assert.equal((await first())[0], "13001");
  await ask("suggestion_reject", { pid: "BB-2", item_number: "13001" });
  assert.ok(!(await first()).includes("13001"));
  await run();
  assert.ok(!(await first()).includes("13001"));
  await ask("suggestion_reject", { pid: "BB-2", item_number: "13001", undo: true });
  await run();
  assert.equal((await first())[0], "13001");
  await assert.rejects(ask("suggestion_reject", { pid: "finns-inte", item_number: "13001" }), /Okänd/);
});

test("Nummer som saknas i katalogen kan sparas, men aldrig i stället för en katalogmodell", async () => {
  const { run, ask, one } = await setup();
  await run();
  const p = (await ask("suggestions")).rows.find((r) => r.pid === "AA-4");
  assert.deepEqual([p.suggestions[0].itemNumber, p.suggestions[0].source, p.suggestions[0].inCatalog, p.level], ["19999", "nummer", false, "hog"]);
  await assert.rejects(ask("review_save", { pid: "AA-4", decision: "number", item_number: "13001", revision: p.link.revision }), /finns i katalogen/);
  await assert.rejects(ask("review_save", { pid: "AA-4", decision: "number", item_number: "abc", revision: p.link.revision }), /4–6 siffror/);
  await ask("review_save", { pid: "AA-4", decision: "number", item_number: "19999", revision: p.link.revision });
  assert.deepEqual({ ...one("SELECT status, item_id, item_number FROM market_item_links WHERE pid = 'AA-4'") }, { status: "verified", item_id: null, item_number: "19999" });
  assert.equal((await ask("prices", { item_id: 1 })).markets.FI.listPrice.count, 2); // priserna påverkas inte
});

test("En ofullständig körning börjar aldrig gälla", async () => {
  const { t, run, ask } = await setup();
  await run();
  const before = await ask("suggestions");
  const { run: id } = await t.send("suggest_begin", { encoder: ENCODER, expected: 5 });
  await assert.rejects(t.send("suggest_done", { run: id }), /Antalet stämmer inte/);
  assert.deepEqual(await ask("suggestions"), before);
});
