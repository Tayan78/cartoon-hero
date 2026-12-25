// Kortets status, notiser i provläge och uppföljningen av köpbedömningen (docs/KOPNOTISER.md). Påhittade data.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { cardState } from "../lib/cardstate.js";
import { DEFAULT_RULES, interestEval, matchRules, readRules, realizedEval } from "../lib/notifyrules.js";
import { analysis, calcFor, runQueue, saveForecasts } from "../worker/src/analysis.js";
import { recordPage } from "../worker/src/scout.js";
import { fakeD1 } from "./helpers/fake-d1.js";

const T0 = Date.parse("2026-12-24T12:00:00Z");
const est = (profit, roi, x = {}) => ({ status: "klar", profit_ore: profit * 100, roi_percent: roi, preliminary: false, ...x });

test("Kortet har exakt en av sju statusar", () => {
  const s = (x) => { const r = cardState({ text: "klar", ...x }); return r.why ? `${r.state}:${r.why}` : r.state; };
  const none = { status: "antal_saknas" };
  assert.deepEqual([s({ text: "vantar" }), s({ text: "vantar", capped: { text: true } }), s({ text: "fel" })], ["vantar", "dygnstak", "otillrackligt:analysen_misslyckades"]);
  const wait = { estimate: est(10, 5), level: "medel", image: "vantar" };
  assert.deepEqual([s(wait), s({ ...wait, capped: { image: true } }), s({ ...wait, image: "pagar", image_active: true, capped: { image: true } }), s({ ...wait, image: "pagar" })], ["vantar", "dygnstak", "pagar", "vantar"]);
  assert.deepEqual([s({ ...wait, corrected: true, level: "manuell" }), s({ ...wait, vision: false })], ["klar", "klar"]);
  assert.deepEqual([s({ ...wait, image: "klar" }), s({ ...wait, image: "klar", level: "lag" })], ["klar", "granska"]);
  assert.deepEqual([s({ estimate: none, image: "klar" }), s({ estimate: none, image: "fel" }), s({ estimate: none }), s({ estimate: none, corrected: true })], ["inga", "otillrackligt:bild_olasbar", "otillrackligt:bild_saknas", "inga"]);
  assert.deepEqual([s({ estimate: { status: "pris_saknas" }, image: "klar" }), s({ estimate: { status: "prisgrund_oklar" }, image: "klar" })], ["otillrackligt:pris_saknas", "otillrackligt:prisgrund_oklar"]);
});

test("Reglerna: vinst, ROI och säkerhet måste alla nås, och grinden för låg säkerhet går före", () => {
  const m = (estimate, level) => matchRules({ estimate, level }, DEFAULT_RULES);
  assert.deepEqual(m(est(100, 50), "medel"), { hits: ["Bra vinst"], blocked: null });
  assert.deepEqual(m(est(100, 50), "hog").hits, ["Bra vinst", "Säker affär"]);
  assert.deepEqual(m(est(60, 40), "hog").hits, ["Säker affär"]);
  for (const [e, l, why] of [[est(99, 50), "medel", "under_gransen"], [est(100, 49), "medel", "under_gransen"], [est(900, 900), "lag", "lag_sakerhet"], [est(900, 900, { preliminary: true }), "hog", "bud"], [est(-1, -1), "hog", "ingen_vinst"], [{ status: "antal_saknas" }, null, "ingen_kalkyl"]]) assert.deepEqual(m(e, l), { hits: [], blocked: why });
  const ok = { name: "A", min_profit: 0, min_roi: 0, level: "hog" };
  assert.deepEqual(readRules([{ ...ok, extra: 1 }]), [ok]);
  for (const bad of [[], null, [{ ...ok, level: "lag" }], [{ ...ok, min_profit: null }], [{ ...ok, min_roi: 1.5 }], [{ ...ok, name: " " }], [ok, ok], Array(6).fill(ok)]) assert.throws(() => readRules(bad));
});

test("Precision och recall räknas på din bedömning, och utfallet räknas för sig", () => {
  const r = (interest, e, level = "medel") => ({ interest, agent: { estimate: e, level } });
  const e = interestEval([r("ja", est(200, 90)), r("nej", est(200, 90)), r("ja", est(10, 5)), r("ja", est(-50, -20)), r("nej", est(-50, -20)), r("kanske", est(200, 90))], DEFAULT_RULES);
  assert.deepEqual([e.n, e.ja, e.nej, e.kanske], [5, 3, 2, 1]);
  assert.deepEqual(e.notis, { tp: 1, fp: 1, fn: 2, tn: 1, precision: 1 / 2, recall: 1 / 3 });
  assert.deepEqual([e.vinst.precision, e.vinst.recall], [2 / 3, 2 / 3]);
  assert.deepEqual([interestEval([], DEFAULT_RULES).notis.precision, interestEval([], DEFAULT_RULES).notis.recall], [null, null]);
  const o = (total_cost, items, sold, sold_kr) => ({ estimate: est(200, 90), level: "medel", outcome: { total_cost, items, sold, sold_kr } });
  const z = realizedEval([o(100, 2, 2, 150), o(100, 2, 2, 80), o(100, 2, 1, 500), o(100, 0, 0, null)], DEFAULT_RULES);
  assert.deepEqual(z, { bought: 4, sold_out: 2, kr: 30, all: { n: 2, profitable: 1 }, notis: { n: 2, profitable: 1 }, vinst: { n: 2, profitable: 1 } });
});

async function world() {
  const env = { DB: fakeD1(), LOT_SCOUT: "1" };
  const add = (id, title, price) => recordPage(env.DB, [{ id, shortDescription: title, itemType: "PureBuyItNow", buyItNowPrice: price }], { now: T0 });
  await add(1, "Schleich 10 hästar", 100);
  await add(2, "Schleich 10 hästar", 900);
  await runQueue(env, { now: () => T0, get: async () => ({ shortDescription: "Schleich 10 hästar", shippingOptions: [{ cost: 50 }] }) });
  await saveForecasts(env, T0);
  return { env, op: (op, x = {}) => analysis(env, { op, ...x }, T0), sql: (q) => env.DB.sqlite.prepare(q).all().map((r) => ({ ...r })) };
}

test("Provläget visar annonsen och regeln, följer nya gränser och skickar ingenting", async (t) => {
  const w = await world();
  t.mock.method(globalThis, "fetch", async () => assert.fail("provläget får inte anropa något"));
  const { trial } = await w.op("analysis_notify");
  assert.deepEqual([trial.valued, trial.count, trial.hits[0].key, trial.hits[0].rules, trial.blocked], [2, 1, "tradera:1", ["Bra vinst"], { ingen_vinst: 1 }]);
  assert.equal(trial.hits[0].url, "https://www.tradera.com/item/1");
  assert.deepEqual((await calcFor(w.env, ["tradera:1", "tradera:2"], T0))["tradera:1"].trial, ["Bra vinst"]);
  await w.op("analysis_save", { rules: [{ name: "Hög ribba", min_profit: 5000, min_roi: 10, level: "medel" }] });
  assert.deepEqual([(await w.op("analysis_notify")).trial.count, (await w.op("analysis_notify")).trial.blocked], [0, { under_gransen: 1, ingen_vinst: 1 }]);
  await assert.rejects(w.op("analysis_save", { rules: [{ name: "x", min_profit: 1, min_roi: 1, level: "lag" }] }));
  // Reglerna når aldrig koden som skickar.
  const read = (f) => readFileSync(new URL(`../${f}`, import.meta.url), "utf8");
  for (const f of ["watch.js", "watcher.js", "scout.js", "external.js", "index.js"]) assert.doesNotMatch(read(`worker/src/${f}`), /notifyrules|matchRules|trialNotices/);
  for (const f of ["lib/notifyrules.js", "worker/src/analysis.js"]) assert.doesNotMatch(read(f), /sendMessage|telegram/i);
});

test("Köpbedömningen loggas med systemets svar, kan ändras och ångras, och rör inget annat", async () => {
  const w = await world();
  const before = JSON.stringify([w.sql("SELECT * FROM analysis_forecasts"), w.sql("SELECT * FROM analysis_jobs"), w.sql("SELECT * FROM scout_hits"), w.sql("SELECT * FROM analysis_corrections")]);
  assert.equal((await w.op("analysis_interest", { key: "tradera:2", interest: "nej" })).calc.interest, "nej");
  const { calc } = await w.op("analysis_interest", { key: "tradera:2", interest: "ja" });
  assert.deepEqual([calc.interest, calc.estimate.profit_ore < 0], ["ja", true]);
  await w.op("analysis_interest", { key: "tradera:1", interest: "ja" });
  const { purchase } = await w.op("analysis_eval");
  assert.deepEqual([purchase.interest.n, purchase.interest.notis.precision, purchase.interest.notis.recall], [2, 1, 0.5]);
  assert.deepEqual(purchase.missed.map((x) => [x.key, x.blocked, x.price_ore]), [["tradera:2", "ingen_vinst", 90000]]);
  assert.deepEqual([purchase.realized.bought, purchase.realized.sold_out], [0, 0]);
  await w.op("analysis_interest", { key: "tradera:2", interest: null });
  assert.equal((await w.op("analysis_eval")).purchase.interest.n, 1);
  assert.equal(w.sql("SELECT * FROM analysis_interest").length, 4);
  assert.equal(JSON.stringify([w.sql("SELECT * FROM analysis_forecasts"), w.sql("SELECT * FROM analysis_jobs"), w.sql("SELECT * FROM scout_hits"), w.sql("SELECT * FROM analysis_corrections")]), before);
  await assert.rejects(w.op("analysis_interest", { key: "tradera:2", interest: "japp" }));
  await assert.rejects(w.op("analysis_interest", { key: "tradera:77", interest: "ja" }), /inte analyserad/);
});

test("Migration 0037 går att backa", () => {
  const db = fakeD1();
  db.sqlite.exec("CREATE TABLE IF NOT EXISTS d1_migrations (name TEXT)");
  db.sqlite.exec(readFileSync(new URL("../worker/rollback/0037_purchase_interest.down.sql", import.meta.url), "utf8"));
  assert.equal(db.sqlite.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE name LIKE 'analysis_interest%'").get().n, 0);
  assert.ok(!db.sqlite.prepare("SELECT name FROM pragma_table_info('analysis_settings')").all().some((c) => c.name === "rules"));
});
