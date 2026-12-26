// Pausen för den automatiska värderingen: insamlingen fortsätter, inget analyseras och inget masskörs efteråt.
import { test } from "node:test";
import assert from "node:assert/strict";
import { catalogD1, fakeD1 } from "./helpers/fake-d1.js";
import { analysis, analysisStatus, calcFor, forecasts, kickAnalyzer, runQueue, saveForecasts, sweep } from "../worker/src/analysis.js";
import { recordPage } from "../worker/src/scout.js";
import { pending, runImages } from "../worker-bild/src/run.js";
import { ManualQueue } from "../worker-bild/src/manual.js";

const T0 = Date.parse("2026-12-24T12:00:00Z");
const MIN = 60_000;
const HOUR = 60 * MIN;

function world() {
  const env = { DB: fakeD1(), CATALOG: catalogD1(), LOT_SCOUT: "1" };
  const w = { t: T0, env, gets: 0, starts: 0, seen: [] };
  env.CATALOG.sqlite.exec("INSERT INTO item (item_id, item_number, base_number, animal_group, item_type, sex_age) VALUES (1,'13773',13773,'Horses','figure','mare')");
  env.DB.sqlite.prepare("INSERT INTO figure_refs (ref_key, model, source, vec, created_at) VALUES ('a','13773','egen',?1,'')").run("A".repeat(2048));
  w.sql = (q, ...p) => env.DB.sqlite.prepare(q).all(...p).map((r) => ({ ...r }));
  w.add = (id, price = 100) => recordPage(env.DB, [{ id, shortDescription: "Schleich hästar paket", itemType: "PureBuyItNow", buyItNowPrice: price }], { now: w.t });
  w.get = async (path) => (w.gets++, { shortDescription: "Schleich hästar", imageLinks: [`https://img.tradera.net/${path.split("/").pop()}.jpg`], shippingOptions: [{ cost: 50 }] });
  w.text = (get = w.get) => runQueue(env, { now: () => w.t, get });
  w.machine = {
    start: async () => void w.starts++,
    stop: async () => {},
    call: async (path) => (path === "/analyse" ? { counts: { horses: 4, foals: 0, riders: 0, people: 0, other: 0 }, figures: 4 } : {}),
  };
  w.look = (manual, getImage = async (u) => (w.seen.push(u), new ArrayBuffer(8))) => runImages(env, w.machine, { now: () => w.t, manual, getImage });
  w.set = (enabled) => analysis(env, { op: "analysis_save", enabled }, w.t);
  w.jobs = () => w.sql("SELECT external_id, status, attempts, urls FROM image_jobs ORDER BY external_id");
  w.settings = () => w.sql("SELECT enabled, paused_at, resumed_at FROM analysis_settings")[0];
  return w;
}
const memory = () => {
  const m = new Map();
  return {
    get: async (k) => m.get(k),
    put: async (k, v) => void (typeof k === "object" ? Object.entries(k).forEach(([a, b]) => m.set(a, b)) : m.set(k, v)),
    delete: async (k) => m.delete(k),
    list: async ({ prefix, limit = Infinity }) => new Map([...m].filter(([k]) => k.startsWith(prefix)).sort(([a], [b]) => (a < b ? -1 : 1)).slice(0, limit)),
  };
};

test("Pausad: annonser och prisändringar sparas, men inget jobb, ingen kalkyl och ingen start", async () => {
  const w = world();
  await w.add(1);
  await w.text();
  await w.look();
  await w.text();
  const before = (await calcFor(w.env, ["tradera:1"], w.t))["tradera:1"];
  assert.deepEqual([before.state, before.estimate.status, before.saved], ["klar", "klar", null]);
  await w.set(false);
  const tables = () => JSON.stringify(["analysis_jobs", "image_jobs", "analysis_forecasts", "model_prices", "analysis_settings", "usage WHERE api LIKE 'bild%' OR api LIKE '%analys'"].map((t) => w.sql(`SELECT * FROM ${t}`)));
  const frozen = tables();
  const [gets, starts] = [w.gets, w.starts];

  w.t += HOUR;
  await w.add(2);
  await w.add(1, 80);
  assert.equal(w.sql("SELECT buy_now FROM scout_hits WHERE id = 1")[0].buy_now, 80);
  for (let i = 0; i < 3; i++) {
    w.t += 24 * HOUR;
    assert.equal((await w.text()).stopped, "avstangd");
    assert.deepEqual([await sweep(w.env, w.t), await saveForecasts(w.env, w.t), await pending(w.env, w.t)], [0, 0, false]);
    await w.look();
  }
  assert.deepEqual([w.gets, w.starts, tables() === frozen], [gets, starts, true]);

  let kicks = 0;
  w.env.ANALYZER = { idFromName: () => 1, get: () => ({ kick: async () => void kicks++ }) };
  await kickAnalyzer(w.env);
  assert.equal(kicks, 0);

  // Korten: den nya är pausad, den gamla behåller sin kalkyl och säger vilket pris den bygger på.
  const c = await calcFor(w.env, ["tradera:1", "tradera:2"], w.t);
  assert.deepEqual(c["tradera:2"], { waiting: false, estimate: null, state: "pausad" });
  assert.deepEqual([c["tradera:1"].state, c["tradera:1"].estimate, c["tradera:1"].saved.price_ore, c["tradera:1"].saved.now_ore], ["klar", before.estimate, 10000, 8000]);
  // Nya schabloner räknar inte om det gamla.
  await analysis(w.env, { op: "analysis_save", values: { horse: 90 } }, w.t);
  assert.deepEqual((await calcFor(w.env, ["tradera:1"], w.t))["tradera:1"].estimate, before.estimate);
  // Din egen rättelse fungerar, med samma pris och schabloner som originalet.
  const { calc } = await analysis(w.env, { op: "analysis_correct", key: "tradera:1", counts: { horses: 4, foals: 0, riders: 0, people: 0 } }, w.t);
  assert.deepEqual([calc.level, calc.estimate.profit_ore], ["manuell", before.estimate.profit_ore]);
  await w.set(true);
  kicks = 0;
  await kickAnalyzer(w.env);
  assert.equal(kicks, 1);
});

test("Pausas mitt i en omgång: pågående annons blir klar, nästa påbörjas inte", async () => {
  const w = world();
  for (const id of [1, 2, 3]) await w.add(id);
  const r = await w.text(async (path) => (await w.set(false), w.get(path)));
  assert.deepEqual([r.done, r.stopped, w.gets], [1, "avstangd", 1]);
  assert.deepEqual(w.sql("SELECT status, COUNT(*) AS n FROM analysis_jobs GROUP BY 1 ORDER BY 1"), [{ status: "klar", n: 1 }, { status: "vantar", n: 2 }]);

  const b = world();
  for (const id of [1, 2, 3]) await b.add(id);
  await b.text();
  assert.equal((await b.look(null, async () => (await b.set(false), new ArrayBuffer(8)))).done, 1);
  assert.deepEqual(b.jobs().map((j) => j.status).sort(), ["klar", "vantar", "vantar"]);
});

test("Snabbvärdera under pausen: bilden läses, men gamla bildjobb varken följer med eller städas bort", async () => {
  const w = world();
  await w.add(1);
  await w.text();
  await w.set(false);
  const before = w.jobs();
  w.t += 72 * HOUR; // äldre än tvådygnsfönstret
  const q = new ManualQueue(memory(), { now: () => w.t, waitMs: 1 });
  await q.start("a", 1);
  await q.put("a", 0, new ArrayBuffer(8));
  assert.equal((await w.look(q)).done, 0);
  assert.deepEqual([(await q.status("a")).done, w.starts, w.seen.length], [1, 1, 0]);
  assert.deepEqual(w.jobs(), before);
  assert.equal(before[0].status, "vantar");
  assert.match(before[0].urls, /img\.tradera/);
});

test("Slås på igen: bara nya annonser analyseras, aldrig gamla jobb eller annonser från pausen", async () => {
  const w = world();
  await w.add(1); // bildjobb i kön
  await w.text();
  await w.add(2); // textjobb i kön
  await sweep(w.env, w.t);
  await w.set(false);
  w.t += HOUR;
  for (let id = 10; id < 40; id++) await w.add(id); // under pausen
  w.t += HOUR;
  await w.set(true);
  const gets = w.gets;
  for (let i = 0; i < 5; i++) {
    w.t += 5 * MIN;
    assert.deepEqual([(await w.text()).added, (await w.look()).done], [0, 0]);
  }
  assert.deepEqual([w.gets, w.starts, (await forecasts(w.env)).length], [gets, 0, 0]);
  assert.deepEqual((({ resting, jobs, vision, paused_at }) => [resting, jobs, vision.jobs, paused_at])(await analysisStatus(w.env, w.t)), [2, {}, {}, null]);
  const c = await calcFor(w.env, ["tradera:1", "tradera:2"], w.t);
  assert.deepEqual([c["tradera:1"].state, c["tradera:2"].state, c["tradera:1"].waiting, c["tradera:2"].waiting], ["vilande", "vilande", false, false]);

  await w.add(50);
  await w.text();
  await w.look();
  await w.text();
  assert.deepEqual([w.gets, w.starts, w.seen], [gets + 1, 1, ["https://img.tradera.net/50.jpg"]]);
  assert.deepEqual((await forecasts(w.env)).map((f) => f.external_id), ["50"]);
  assert.equal(w.jobs().find((j) => j.external_id === "1").status, "vantar");
});

test("Samma läge en gång till flyttar inte gränsen, och en andra paus fungerar", async () => {
  const w = world();
  await w.set(true);
  assert.equal(w.settings().resumed_at, null);
  await w.set(false);
  const paused = w.settings();
  w.t += HOUR;
  await w.set(false);
  assert.deepEqual(w.settings(), paused);
  assert.equal((await analysisStatus(w.env, w.t)).paused_at, new Date(T0).toISOString());
  await w.set(true);
  const on = w.settings();
  w.t += HOUR;
  await w.set(true);
  assert.deepEqual([w.settings(), on.resumed_at], [on, new Date(T0 + HOUR).toISOString()]);
  await w.set(false);
  assert.equal(w.settings().enabled, 0);
});
