// Gemini i Snabbvärdera: hela kedjan med påhittade svar från Google. Inget anrop lämnar datorn.
import { test } from "node:test";
import assert from "node:assert/strict";
import { fakeD1 } from "./helpers/fake-d1.js";
import { MODEL, DEFAULT_CAP_UKR, SCHEMA, costOf, mayAnalyse, readAnswer, requestFor, reserveFor } from "../lib/lotgemini.js";
import { PROMPT } from "../lib/geminiprompt.js";
import { mayNotify } from "../lib/lotvalue.js";
import { quickGemini } from "../lib/quickgemini.js";
import { GEMINI_OPS as LIB_OPS, geminiCall, scoutCall } from "../lib/purchases.js";
import { analysis } from "../worker/src/analysis.js";
import { settle } from "../worker/src/gemini.js";
import { GEMINI_OPS, scout } from "../worker/src/scout.js";

const jpeg = (s) => `data:image/jpeg;base64,${Buffer.from(s).toString("base64")}`;
const GOOD = { counts: { horses: 4, foals: 1, riders: 2, people: 1, other: 1 }, confidence: "medium", notes: ["Två lösa ryttare ligger bredvid hästarna."], flags: ["lying_or_sitting_rider"] };
const reply = (x = GOOD, extra = {}) => ({
  candidates: [{ content: { parts: [{ text: typeof x === "string" ? x : JSON.stringify(x) }] }, finishReason: "STOP" }],
  usageMetadata: { promptTokenCount: 5000, candidatesTokenCount: 200, thoughtsTokenCount: 100 }, modelVersion: "gemini-3.5-flash-lite-001", ...extra,
});
const COST = Math.ceil((5000 * 0.3 + 300 * 2.5) * 11);
const id = (n) => String(n).padStart(32, "0");

async function world({ on = true } = {}) {
  const w = { t: Date.parse("2026-12-27T10:00:00Z"), sent: [], google: async () => reply(), n: 0 };
  // Bildtjänsten får aldrig röras när bara Gemini används.
  w.env = { DB: fakeD1(), LOT_SCOUT: "1", VISION: { idFromName: (n) => n, get: () => assert.fail("containern startades") } };
  w.sql = (q) => w.env.DB.sqlite.prepare(q).all().map((r) => ({ ...r }));
  w.api = (op, body = {}) => scout(w.env, { op: `quick_${op}`, ...body }, w.t);
  w.ask = (body = {}, deps = {}) => quickGemini({ id: id(++w.n), mode: "samma", input: { platform: "facebook", price_ore: 10000, pickup: true }, images: [jpeg("a"), jpeg("b")], ...body }, {
    call: (b) => scout(w.env, b, w.t), configured: () => true, clock: () => (w.t += 1500),
    ask: async (...a) => (w.sent.push(a), w.google(...a)), ...deps,
  });
  if (on) await analysis(w.env, { op: "analysis_save", gemini: true }, w.t);
  return w;
}
const runs = (w) => w.sql("SELECT status, cost_ukr, reserved_ukr, result, error FROM gemini_runs ORDER BY id");

test("Avstängd från början: inget anrop, och bara servern når bokföringen", async () => {
  const w = await world({ on: false });
  assert.equal((await w.api("open")).gemini.enabled, false);
  await assert.rejects(w.ask(), /avstängd/);
  assert.deepEqual([w.sent.length, runs(w).length, w.sql("SELECT * FROM quick_lots").length], [0, 0, 0]);
  await assert.rejects(w.ask({}, { configured: () => false }), /GEMINI_API_KEY/);
  assert.deepEqual(LIB_OPS, GEMINI_OPS);
  for (const op of LIB_OPS) assert.throws(() => scoutCall({ op }), /Okänd/);
  assert.throws(() => geminiCall({ op: "quick_save" }), /Okänd/);
});

test("Alla bilder går i ett anrop med prompt V1, schemat och en enda modell", async () => {
  const w = await world();
  const { agent } = await w.ask();
  assert.equal(w.sent.length, 1);
  const [model, body, timeout] = w.sent[0];
  assert.deepEqual([model, body.systemInstruction.parts[0].text, timeout], [MODEL, PROMPT, 60_000]);
  assert.deepEqual(body.generationConfig.responseJsonSchema, SCHEMA);
  assert.equal(body.tools, undefined);
  const parts = body.contents[0].parts;
  assert.deepEqual(parts.filter((p) => p.inline_data).map((p) => Buffer.from(p.inline_data.data, "base64").toString()), ["a", "b"]);
  assert.match(parts.at(-1).text, /samma parti.*räknas en gång/);
  assert.match(requestFor(["x", "y"], "olika").contents[0].parts.at(-1).text, /separata grupper\. Summera/);
  assert.match(PROMPT, /lösa ryttare[\s\S]*ligga på rygg, mage eller sidan/);
  // Samma kalkyl som den lokala: 4 × 45 + 25 + 2 × 75 = 355 kr, minus 25 % och 100 kr.
  assert.deepEqual(agent.counts, { horses: 4, foals: 1, riders: 2, people: 1, unknown: 1 });
  assert.deepEqual([agent.level, agent.estimate.revenue_ore, agent.estimate.profit_ore, agent.notes], ["medel", 35500, 16625, GOOD.notes]);
  assert.match(agent.warnings.join(), /Lösa ryttare/);
  assert.deepEqual(agent.engine, { name: "gemini", model: MODEL, model_version: "gemini-3.5-flash-lite-001", prompt_version: 1, schema_version: 1, cached: false, ms: 1500, cost_ukr: COST, cost_known: true, tokens: { in: 5000, out: 200, thought: 100 }, result: GOOD });
  assert.equal(mayNotify(agent.estimate, "hog"), false);
  for (const t of ["scout_external", "scout_hits", "analysis_jobs", "image_jobs", "analysis_forecasts", "scout_outbox"]) assert.equal(w.sql(`SELECT COUNT(*) AS n FROM ${t}`)[0].n, 0, t);
  assert.ok(!JSON.stringify([w.sql("SELECT * FROM gemini_runs"), w.sql("SELECT * FROM quick_lots")]).includes(jpeg("a").split(",")[1]));
});

test("Tradera skickas aldrig, och en okänd källa kräver din bekräftelse", async () => {
  const w = await world();
  const tradera = ["https://www.tradera.com/item/1/2", "https://tradera.se/x", "https://m.tradera.com/"];
  await assert.rejects(w.ask({ input: { platform: "tradera" }, confirm: true }), /Tradera/);
  for (const url of tradera) await assert.rejects(w.ask({ input: { platform: "facebook", url }, confirm: true }), /Tradera/, url);
  for (const confirm of [undefined, "ja", false]) await assert.rejects(w.ask({ input: { platform: "annat" }, confirm }), /Bekräfta/);
  await assert.rejects(w.ask({ input: {} }), /Bekräfta/);
  assert.deepEqual([w.sent.length, runs(w).length], [0, 0]);
  await w.ask({ input: { platform: "annat" }, confirm: true });
  assert.equal(w.sent.length, 1);
  assert.equal(mayAnalyse({ platform: "blocket", url: "https://www.blocket.se/tradera.com" }, false, { blocket: true }), "blocket");
});

test("Ogiltiga svar blir fel, aldrig noll figurer", async () => {
  const w = await world();
  const bad = {
    "inte JSON": "Här är svaret: {}", "counts saknas": { ...GOOD, counts: undefined }, "riders saknas": { ...GOOD, counts: { horses: 1, foals: 0, people: 0, other: 0 } },
    "orimligt antal": { ...GOOD, counts: { ...GOOD.counts, horses: -1 } }, "orimligt antal ": { ...GOOD, counts: { ...GOOD.counts, horses: 1.5 } }, "orimligt antal  ": { ...GOOD, counts: { ...GOOD.counts, horses: "4" } }, "orimligt antal   ": { ...GOOD, counts: { ...GOOD.counts, horses: null } },
    "okänd säkerhet": { ...GOOD, confidence: "toString" }, "okänd flagga": { ...GOOD, flags: ["ny"] }, notes: { ...GOOD, notes: "text" }, "okända fält": { ...GOOD, price: 100 }, "svaret saknas": "[]",
  };
  for (const [why, x] of Object.entries(bad)) assert.throws(() => readAnswer({ text: typeof x === "string" ? x : JSON.stringify(x), finish: "STOP" }), new RegExp(why.trim()), why);
  const cases = [
    [reply("{"), /inte JSON/], [reply(GOOD, { candidates: [{ content: { parts: [{ text: JSON.stringify(GOOD) }] }, finishReason: "MAX_TOKENS" }] }), /klipptes av/],
    [{ promptFeedback: { blockReason: "OTHER" }, usageMetadata: { promptTokenCount: 5000 } }, /spärrade/], [{}, /inget färdigt svar/],
  ];
  for (const [r, why] of cases) {
    w.google = async () => r;
    await assert.rejects(w.ask(), (e) => why.test(e.message) && /Inga antal är registrerade/.test(e.message));
    await assert.rejects(w.api("status", { id: id(w.n), engine: "gemini" }), why);
  }
  assert.ok(runs(w).every((r) => r.status === "fel" && r.result === null));
  assert.deepEqual(runs(w).map((r) => r.cost_ukr), [COST, COST, 5000 * 3.3, null]); // ett dåligt svar kostar ändå
  assert.ok(w.sql("SELECT agent FROM quick_lots").every((r) => r.agent === null));
  // Noll figurer är ett svar när modellen verkligen säger det.
  w.google = async () => reply({ counts: { horses: 0, foals: 0, riders: 0, people: 0, other: 0 }, confidence: "high", notes: [], flags: [] });
  const { agent } = await w.ask();
  assert.deepEqual([agent.level, agent.estimate.status], [null, "antal_saknas"]);
  assert.match(agent.warnings[0], /inga figurer/);
});

test("Fel från Google: ingen reservmodell, inget nytt försök, och okänd kostnad räknas", async () => {
  const w = await world();
  const http = (status) => async () => { throw Object.assign(new Error("nyckel=hemlig"), { status }); };
  for (const [google, why] of [[http(429), /kvot/], [http(403), /nekade nyckeln/], [http(503), /fel 503/], [async () => { throw new Error("timeout"); }, /svarade inte i tid/]]) {
    w.google = google;
    await assert.rejects(w.ask(), (e) => why.test(e.message) && !/hemlig/.test(e.message));
  }
  assert.equal(w.sent.length, 4);
  assert.deepEqual(runs(w).map((r) => r.cost_ukr), [0, 0, 0, null]);
  assert.equal((await w.api("open")).gemini.spent_ukr, reserveFor(2));
});

test("Taket på 50 kr håller, även när många anrop startar samtidigt", async () => {
  const w = await world();
  const cost = reserveFor(2);
  w.env.DB.sqlite.prepare("INSERT INTO gemini_runs (id, created_at, month, status, cache_key, mode, images, model, prompt_version, schema_version, reserved_ukr, cost_ukr) VALUES ('x', '2026-12-01', '2026-12', 'klar', '', 'samma', 1, '', 1, 1, 0, ?)").run(DEFAULT_CAP_UKR - 3 * cost);
  let open;
  const gate = new Promise((ok) => (open = ok));
  w.google = async () => (await gate, reply());
  const all = Array.from({ length: 10 }, (_, i) => w.ask({ images: [jpeg(`p${i}`), jpeg("b")] }));
  const done = Promise.allSettled(all);
  await new Promise((ok) => setTimeout(ok, 100));
  assert.equal(w.sent.length, 3);
  assert.equal((await w.api("open")).gemini.spent_ukr, DEFAULT_CAP_UKR);
  open();
  const failed = (await done).filter((r) => r.status === "rejected");
  assert.deepEqual([failed.length, failed.every((r) => /kostnadstak/.test(r.reason.message))], [7, true]);
  assert.equal((await w.api("open")).gemini.spent_ukr, DEFAULT_CAP_UKR - 3 * cost + 3 * COST); // verklig kostnad ersätter reservationen
  w.t = Date.parse("2027-01-01T00:00:01Z");
  assert.equal((await w.api("open")).gemini.spent_ukr, 0);
  await w.ask({ images: [jpeg("ny")] });
});

test("Reservationen är aldrig lägre än ett fullt svar kan kosta", () => {
  for (const n of [1, 3, 10]) assert.ok(reserveFor(n) >= costOf({ promptTokenCount: Math.ceil(PROMPT.length / 2.5) + n * 1120, candidatesTokenCount: 96, thoughtsTokenCount: 4000 }).cost_ukr);
  assert.ok(reserveFor(10) < 0.5e6);
  assert.deepEqual(costOf({}).cost_ukr, null);
});

test("Dubbeltryck ger ett anrop, och ett tappat svar går att hämta", async () => {
  const w = await world();
  let open;
  const gate = new Promise((ok) => (open = ok));
  w.google = async () => (await gate, reply());
  const first = w.ask({ id: id(1) });
  await new Promise((ok) => setTimeout(ok, 20));
  await assert.rejects(w.ask({ id: id(1) }), /analyseras redan/);
  await assert.rejects(w.ask({ id: id(2) }), /analyseras redan/); // samma bilder, nytt tryck
  assert.deepEqual(await w.api("status", { id: id(1), engine: "gemini" }), { done: false });
  open();
  const { agent } = await first;
  assert.deepEqual(await w.api("status", { id: id(1), engine: "gemini" }), { done: true, agent });
  assert.equal(w.sent.length, 1);
  // Bokförs en enda gång.
  await settle(w.env.DB, { id: id(1), ms: 1, error: "sent", free: true });
  assert.deepEqual([runs(w)[0].status, runs(w)[0].cost_ukr], ["klar", COST]);
  // Servern dog mitt i: reservationen ligger kvar och telefonen får besked.
  await scout(w.env, { op: "quick_gemini_reserve", id: id(9), mode: "samma", input: { platform: "loppis" }, count: 1, key: "a".repeat(64) }, w.t);
  w.t += 3 * 60_000;
  await assert.rejects(w.api("status", { id: id(9), engine: "gemini" }), /avbröts/);
  assert.equal((await w.api("open")).gemini.spent_ukr, COST + reserveFor(1));
});

test("Samma bilder kostar inget igen, men andra bilder, ordning eller val ger ett nytt anrop", async () => {
  const w = await world();
  const { agent: a } = await w.ask();
  const { agent: b } = await w.ask({ input: { platform: "loppis", price_ore: 5000, pickup: true } });
  assert.deepEqual([w.sent.length, b.engine.cached, b.engine.cost_ukr, b.counts, b.estimate.price_ore], [1, true, 0, a.counts, 5000]);
  await assert.rejects(w.ask({ input: { platform: "tradera" } }), /Tradera/);
  for (const change of [{ images: [jpeg("b"), jpeg("a")] }, { images: [jpeg("a")] }, { mode: "olika" }, { fresh: true }]) await w.ask(change);
  assert.equal(w.sent.length, 5);
  assert.equal((await w.api("open")).gemini.runs, 5);
});

test("Rättning, sparande och mätning fungerar som för den lokala, men var för sig", async () => {
  const w = await world();
  const { id: lot } = await w.ask();
  await w.api("save", { id: lot, input: { platform: "facebook", price_ore: 10000, pickup: true }, counts: { horses: 4, foals: 1, riders: 3, people: 0, unknown: 1 }, extra_ore: 0, checked: true });
  const l = await w.api("list");
  assert.deepEqual([l.evaluation.n, l.gemini_evaluation.n, l.gemini_evaluation.close], [0, 1, 1]);
  const { lot: saved } = await w.api("get", { id: lot });
  assert.deepEqual([saved.agent.counts.riders, saved.mine.counts.riders, saved.agent.engine.prompt_version], [2, 3, 1]);
  // Utkast gallras men spåret för jämförelser och budgeten ligger kvar.
  await w.ask({ images: [jpeg("c")] });
  w.t += 25 * 3600_000;
  await w.api("start", { count: 0, mode: "samma" });
  assert.deepEqual([w.sql("SELECT COUNT(*) AS n FROM quick_lots WHERE agent LIKE '%gemini%'")[0].n, runs(w).length], [1, 2]);
});

test("Att slå på Gemini rör inte pausen för den automatiska värderingen", async () => {
  const w = await world({ on: false });
  await analysis(w.env, { op: "analysis_save", enabled: false }, w.t);
  const before = w.sql("SELECT enabled, vision, paused_at, resumed_at, data FROM analysis_settings");
  const { analysis: s } = await analysis(w.env, { op: "analysis_save", gemini: true }, w.t + 1000);
  assert.deepEqual([s.enabled, s.gemini.enabled, s.gemini.cap_ukr], [false, true, 50e6]);
  assert.deepEqual(w.sql("SELECT enabled, vision, paused_at, resumed_at, data FROM analysis_settings"), before);
  await assert.rejects(analysis(w.env, { op: "analysis_save", gemini: 1 }, w.t), /gemini/);
});

test("Fel indata stoppas innan något reserveras", async () => {
  const w = await world();
  for (const x of [{ images: [] }, { images: Array(11).fill(jpeg("a")) }, { images: ["data:image/png;base64,AAAA"] }, { images: null }, { mode: "x" }, { id: "x" }]) await assert.rejects(w.ask(x));
  assert.deepEqual([w.sent.length, runs(w).length], [0, 0]);
});
