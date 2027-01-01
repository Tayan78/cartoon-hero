// Analyskön, kalkylen och räknare som ska överleva att Cloudflare tömmer minnet.
import { test } from "node:test";
import assert from "node:assert/strict";
import { register } from "node:module";
import { catalogD1, fakeD1 } from "./helpers/fake-d1.js";
import { DEFAULT_VALUES, mergeValues, readLot, valuate } from "../lib/lotvalue.js";
import { analysisStatus, daily, estimates, groupOfModel, kickAnalyzer, runQueue } from "../worker/src/analysis.js";
import { ANALYSIS_DAILY_JOBS } from "../worker/src/limits.js";
import { SCOUT_DAILY_MAX, recordPage, scout } from "../worker/src/scout.js";
import { SCOUT_OPS as APP_OPS } from "../lib/purchases.js";

const STUB = new URL("./helpers/cf-workers-stub.mjs", import.meta.url).href;
register("data:text/javascript," + encodeURIComponent(`export async function resolve(s, c, next) { return s === "cloudflare:workers" ? { url: ${JSON.stringify(STUB)}, shortCircuit: true } : next(s, c); }`));

const T0 = Date.parse("2026-12-24T12:00:00Z");
const MIN = 60_000;
const kr = (n) => n * 100;
const counts = (c) => ({ horses: null, foals: null, riders: null, people: null, accessories: null, unknown: null, ...c });

// ---------- Texten ----------
test("Antal ur texten: vuxna, föl och ryttare för sig, rubriken före beskrivningen", () => {
  const read = (title, description) => readLot({ title, description });
  const rows = [
    ["Schleich 8 hästar och 2 föl", { horses: 8, foals: 2 }],
    ["Schleich 2 hästar 2 föl", { horses: 2, foals: 2 }],
    ["Schleich 10 hästar varav 3 föl", { horses: 7, foals: 3 }],
    ["Fint Schleich stall m 11 hästar 2 ryttare", { horses: 11, riders: 2 }],
    ["Schleich 6 hevosta", { horses: 6 }],
    ["Schleich 5 st grimmor", { accessories: 5 }],
    ["Schleich 3 flodhästar", { unknown: 3 }],
    ["Hästar från Schleich", {}],
    ["Schleich paket 10 st", { unknown: 10 }],
  ];
  for (const [title, want] of rows) {
    const { horses, foals, riders, accessories, unknown } = read(title).counts;
    assert.deepEqual(Object.fromEntries(Object.entries({ horses, foals, riders, accessories, unknown }).filter(([, v]) => v != null)), want, title);
  }
  assert.deepEqual([read("Schleich 3 hästar", "Säljer även 20 hästar i en annan annons").counts.horses, read("Schleich hästar", "5 hästar i fint skick").basis], [3, "beskrivning"]);
  assert.deepEqual(read("Schleich 13773 och 13776", "Även 13749").model_numbers, ["13773", "13776", "13749"]);
});

// ---------- Kalkylen ----------
test("Kalkylen med dina schabloner, räknad för hand", () => {
  const lot = { counts: counts({ horses: 10, foals: 2, riders: 1, accessories: 4, unknown: 3 }), models: [] };
  // 10·45 + 2·25 + 75 = 575. Avgift 57,50. Risk 86,25. Kostnad 200 + (2 + 10) + 99 = 311.
  const r = valuate(lot, { source: "tradera", price_ore: kr(200), price_kind: "fast", price_basis: "lot", shipping_ore: null });
  assert.deepEqual([r.revenue_ore, r.sale_fee_ore, r.risk_ore, r.cost_ore, r.profit_ore, r.roi_percent, r.assumed], [57500, 5750, 8625, 31100, 12025, 39, ["forsaljningsavgift", "frakt"]]);
  // Kända avgifter och känd frakt går före schablonerna.
  const v = valuate(lot, { source: "vinted", price_ore: kr(200), incl_fee_ore: kr(217), shipping_ore: kr(59), price_basis: "unknown" }, { sale_fee_percent: 0 });
  assert.deepEqual([v.sale_fee_ore, v.buyer_fee_ore, v.cost_ore, v.assumed], [0, 1700, 27600, []]);
  const b = valuate(lot, { source: "blocket", price_ore: kr(200), incl_fee_ore: null, shipping_ore: null, price_basis: "unknown" });
  assert.deepEqual([b.buyer_fee_ore, b.assumed], [1400, ["forsaljningsavgift", "koparskydd", "frakt"]]);
});

test("Ingen vinst hittas på: okänt antal, saknat pris, styckpris och bud märks ut", () => {
  const ad = { source: "tradera", price_ore: kr(100), price_kind: "bud", price_basis: "lot" };
  const lot = { counts: counts({ horses: 3 }), models: [] };
  const st = (l, a) => valuate(l, { ...ad, ...a }).status;
  assert.equal(st({ counts: counts({ unknown: 20, accessories: 5 }), models: [] }), "antal_saknas");
  assert.equal(st(lot, { price_ore: null }), "pris_saknas");
  assert.equal(st(lot, { price_basis: "unit" }), "prisgrund_oklar");
  const unclear = (title, description) => readLot({ title, description }).price_unclear;
  assert.deepEqual([unclear("Schleich 10 hästar 100kr/st"), unclear("Schleich 10 hästar säljs styckvis"), unclear("Schleich 10 hästar", "Pris 50 kr/st"), unclear("10 hästar från Schleich", "Se beskrivning"), unclear("Schleich 3 st hästar 100 kr")], [true, true, true, false, false]);
  assert.equal(st({ ...lot, price_unclear: true }), "prisgrund_oklar");
  assert.equal(valuate(lot, ad).preliminary, true);
  assert.equal(valuate(lot, { ...ad, price_kind: "fast" }).preliminary, false);
});

test("Modellpris bara med minst tre sålda, och aldrig fler figurer än texten säger", () => {
  const ad = { source: "tradera", price_ore: kr(100), price_kind: "fast", price_basis: "lot", shipping_ore: 0 };
  const m = (number, group) => ({ number, group });
  const prices = { 13773: { n: 5, p25: 90 }, 13776: { n: 2, p25: 300 }, 13749: { n: 3, p25: 30 } };
  const val = (c, models) => valuate({ counts: counts(c), models }, ad, { prices }).revenue_ore / 100;
  assert.equal(val({}, [m("13773", "horse"), m("13776", "horse")]), 90 + 45);
  assert.equal(val({ horses: 4 }, [m("13773", "horse")]), 90 + 3 * 45);
  assert.equal(val({ horses: 1 }, [m("13773", "horse"), m("13749", "horse")]), 30);
  assert.equal(val({ horses: 3 }, [m("13800", "foal")]), 2 * 45 + 25);
  assert.equal(valuate({ counts: counts({}), models: [m("42000", "other")] }, ad, { prices }).status, "antal_saknas");
});

test("Schablonerna: standardvärden enligt beslutet, ogiltiga ändringar stoppas", () => {
  assert.deepEqual(DEFAULT_VALUES, { horse: 45, rider: 75, person: 0, foal: 25, unknown: 0, accessory: 0, shipping: 99, sale_fee_percent: 10, risk_percent: 15, buyer_fee_percent: 7, model_min_sales: 3 });
  for (const bad of [{ horse: -1 }, { horse: "45" }, { risk_percent: 101 }, { model_min_sales: 2 }, { hast: 1 }, { rider: NaN }]) assert.throws(() => mergeValues({}, bad), JSON.stringify(bad));
  assert.equal(mergeValues({ horse: 50 }, { rider: 80 }).horse, 50);
});

test("Bara ryttare får ryttarpris: övriga människor räknas för sig, till 0 kr", async () => {
  const p = (name_en, name_sv, x = {}) => groupOfModel({ item_type: "figure", animal_group: "People", animal: "Person", name_en, name_sv, ...x });
  for (const [en, sv] of [["Girl Rider with Vest", "Ryttare med väst"], ["Girl rider with Jacket", null], [null, "Ryttare med sadel"], ["Jockey", null]]) assert.equal(p(en, sv), "rider", en ?? sv);
  for (const [en, sv] of [["Farmer", "Bonde"], ["Zoo Keeper", "Djurskötare"], ["Stable Girl", "Stallflicka"], ["Riding Instructor", "Ridlärare"], ["Veterinarian", "Veterinär"], ["Knight with Lance on Horse", "Riddare med lans till häst"], [null, null]]) assert.equal(p(en, sv), "person", en);
  assert.equal(p("Fighter Elephant with Rider", "Stridselefant med ryttare", { animal: "Elephant" }), "person");
  assert.equal(p("Western Rider", "Westernryttare", { item_type: "accessory" }), "other");

  // Texten.
  const read = (title) => (({ horses, riders, people }) => [horses, riders, people])(readLot({ title }).counts);
  assert.deepEqual(read("Schleich 3 hästar 2 ryttare och 4 personer"), [3, 2, 4]);
  assert.deepEqual(read("Schleich 5 hästar 3 st bönder"), [5, null, 3]);
  assert.deepEqual(read("Fint Schleich stall m 11 hästar 2 ryttare 1 skötare"), [11, 2, 1]);
  for (const w of ["flickor", "pojkar", "dockor", "människor", "djurskötare", "stallflickor", "veterinärer", "riddare"]) assert.deepEqual(read(`Schleich 2 hästar 3 ${w}`), [2, null, 3], w);

  // Kalkylen: även när en bonde har egna sålda priser.
  const ad = { source: "tradera", price_ore: kr(100), price_kind: "fast", price_basis: "lot", shipping_ore: 0 };
  const prices = { 13433: { n: 9, p25: 80 } };
  const val = (c, models = [], o = {}) => valuate({ counts: counts(c), models }, ad, { prices, ...o });
  assert.equal(val({ horses: 1, people: 4 }).revenue_ore, kr(45));
  assert.equal(val({ horses: 1 }, [{ number: "13433", group: "person" }]).revenue_ore, kr(45));
  assert.equal(val({ people: 4 }).status, "antal_saknas");
  assert.equal(val({ people: 3 }, [{ number: "13455", group: "rider" }]).revenue_ore, kr(75));
  assert.equal(val({ riders: 1, people: 2 }, [], { values: mergeValues({}, { person: 10 }) }).revenue_ore, kr(95));

  // Hela vägen: annons med nummer på en bonde och en ryttare.
  const w = world();
  w.env.CATALOG.sqlite.exec(`INSERT INTO item (item_id, item_number, base_number, animal_group, animal, item_type, name_en, name_sv) VALUES
    (1,'13433',13433,'People','Person','figure','Farmer','Bonde'), (2,'13455',13455,'People','Person','figure','Girl Rider with Vest','Ryttare med väst')`);
  w.item = () => ({ shortDescription: "Schleich 13433 och 13455", imageLinks: [] });
  await w.add(1, { shortDescription: "Schleich 13433 och 13455" });
  await w.run();
  const [r] = await estimates(w.env);
  assert.deepEqual([r.result.models.map((m) => m.group), r.estimate.revenue_ore], [["person", "rider"], kr(75)]);
});

// ---------- Kön ----------
function world(o = {}) {
  const w = { t: T0, calls: [], env: { DB: fakeD1(), CATALOG: catalogD1(), LOT_SCOUT: "1", ...o } };
  w.sql = (q, ...p) => w.env.DB.sqlite.prepare(q).all(...p).map((r) => ({ ...r }));
  w.item = () => ({ shortDescription: "Schleich 10 hästar", longDescription: "Hel och <b>ren</b>", imageLinks: ["https://i/1.jpg", "https://i/2.jpg"], shippingOptions: [{ cost: 65 }], seller: { alias: "hemlig" } });
  w.get = async (path) => (w.calls.push(path), w.item(path));
  w.add = (id, x = {}) => recordPage(w.env.DB, [{ id, shortDescription: "Schleich 10 hästar", itemType: "PureBuyItNow", buyItNowPrice: 200, ...x }], { now: w.t });
  w.ext = (id, x = {}) => {
    const { source = "vinted", title = "Schleich 6 hevosta", origin = "live", tier = "granska_forst", ...data } = x;
    w.env.DB.sqlite.prepare("INSERT OR REPLACE INTO scout_external (source, external_id, first_seen, changed_at, origin, tier, title, data) VALUES (?,?,?,?,?,?,?,?)")
      .run(source, String(id), new Date(w.t).toISOString(), new Date(w.t).toISOString(), origin, tier, title, JSON.stringify({ price_ore: 10000, incl_fee_ore: 11200, price_basis: "unknown", image_url: "https://images1.vinted.net/t/x.jpg", ...data }));
  };
  w.run = () => runQueue(w.env, { now: () => w.t, get: w.get });
  w.job = (id) => w.sql("SELECT * FROM analysis_jobs WHERE external_id = ?", String(id))[0];
  return w;
}

test("Kön: varje annons analyseras en gång, och ett nytt pris räknar om utan ny analys", async () => {
  const w = world();
  await w.add(1);
  w.ext(2);
  assert.equal((await w.run()).done, 2);
  for (let i = 0; i < 5; i++) assert.equal((await w.run()).done, 0);
  assert.deepEqual(w.calls, ["/v4/items/1"]);
  const [a] = (await estimates(w.env)).filter((r) => r.key === "tradera:1");
  // 450 − 45 − 67,50 − (200 + 12 + 65) = 60,50
  assert.deepEqual([a.estimate.profit_ore, a.result.images], [6050, 2]);
  const [v] = (await estimates(w.env)).filter((r) => r.key === "vinted:2");
  assert.deepEqual([v.result.images, v.estimate.cost_ore], [1, 11200 + 9900]);
  await w.add(1, { buyItNowPrice: 150 });
  assert.equal((await w.run()).added, 0);
  assert.ok((await estimates(w.env)).find((r) => r.key === "tradera:1").estimate.profit_ore > 6050);
  assert.equal(w.calls.length, 1);
  // Ändrad rubrik: ny analys.
  w.ext(2, { title: "Schleich 8 hevosta" });
  assert.equal((await w.run()).done, 1);
  assert.deepEqual([w.job(2).runs, JSON.parse(w.job(2).result).counts.horses], [2, 8]);
});

test("Urvalet: bara relevanta, nya och pågående annonser. Inget om säljaren eller texten sparas", async () => {
  const w = world();
  await w.add(1, { shortDescription: "Schleich häst 13773" });
  await w.add(2, { endDate: "2026-12-24T12:30:00+01:00" }); // slutade 11:30 UTC
  w.ext(3, { tier: "lag" });
  w.ext(4, { origin: "baseline" });
  w.ext(5, { origin: "shadow" });
  await w.add(6);
  await w.add(7);
  w.env.DB.sqlite.exec("UPDATE scout_hits SET label = 'ointressant' WHERE id = 7");
  w.t -= 49 * 60 * MIN;
  w.ext(8);
  w.t = T0;
  await w.run();
  assert.deepEqual(w.sql("SELECT external_id FROM analysis_jobs"), [{ external_id: "6" }]);
  assert.doesNotMatch(JSON.stringify(w.sql("SELECT * FROM analysis_jobs")), /hemlig|https|Schleich|ren/);
});

test("Två körningar samtidigt tar aldrig samma annons", async () => {
  const w = world();
  for (let i = 1; i <= 8; i++) await w.add(i);
  await Promise.all([w.run(), w.run(), w.run()]);
  assert.deepEqual([w.calls.length, new Set(w.calls).size], [8, 8]);
});

test("Fel: längre väntan, stopp efter fyra försök, borttagen annons görs inte om", async () => {
  const w = world();
  await w.add(1);
  w.item = () => { throw new Error("Tradera 500: fel"); };
  const waits = [];
  for (let i = 0; i < 4; i++) {
    await w.run();
    waits.push(w.job(1).status === "vantar" ? (Date.parse(w.job(1).next_at) - w.t) / MIN : w.job(1).status);
    await w.run(); // för tidigt: inget händer
    w.t += 40 * MIN;
  }
  await w.run();
  assert.deepEqual([waits, w.calls.length], [[1, 5, 30, "fel"], 4]);
  const g = world();
  await g.add(1);
  g.item = () => { throw new Error("Tradera 404: saknas"); };
  await g.run();
  g.t += 60 * MIN;
  await g.run();
  assert.deepEqual([g.job(1).status, g.calls.length], ["borta", 1]);
  // 429: resten av omgången väntar i stället för att trycka på.
  const q = world();
  await q.add(1);
  await q.add(2);
  q.item = () => { throw new Error("Tradera 429: för många"); };
  assert.equal((await q.run()).stopped, "tradera");
  assert.equal(q.calls.length, 1);
});

test("Avbruten körning tas om, och ett svar för ändrat innehåll kastas", async () => {
  const w = world();
  await w.add(1);
  await w.run();
  w.env.DB.sqlite.exec("UPDATE analysis_jobs SET status = 'pagar', attempts = 1, next_at = '2026-12-24T12:02:00.000Z'");
  await w.run();
  assert.equal(w.job(1).status, "pagar");
  w.t += 3 * MIN;
  await w.run();
  assert.equal(w.job(1).status, "klar");
  w.env.DB.sqlite.exec("UPDATE analysis_jobs SET status = 'pagar', attempts = 4, next_at = ''");
  await w.run();
  assert.equal(w.job(1).status, "fel");
  const x = world();
  await x.add(1);
  let first = true;
  const item = x.item;
  x.item = () => {
    if (first) x.env.DB.sqlite.exec("UPDATE analysis_jobs SET status = 'vantar', input_key = 'ny', attempts = 0, next_at = ''");
    first = false;
    return item();
  };
  await x.run();
  assert.deepEqual([x.calls.length, x.job(1).runs, x.job(1).status], [2, 1, "klar"]);
});

test("Taken: dygnstaket räknas i databasen, nollas nästa dygn, och skrivtaket stoppar kön", async () => {
  const w = world();
  await w.add(1);
  await w.add(2);
  w.env.DB.sqlite.prepare("INSERT INTO usage (day, api, count) VALUES ('2026-12-24', 'analys', ?)").run(ANALYSIS_DAILY_JOBS - 1);
  assert.deepEqual([(await w.run()).stopped, w.calls.length], ["dygnstak", 1]);
  w.t += 13 * 60 * MIN;
  assert.equal((await w.run()).done, 1);
  const f = world({ DAILY_WRITE_BUDGET: "5" });
  await f.add(1);
  assert.deepEqual([(await f.run()).stopped, f.sql("SELECT * FROM analysis_jobs").length], ["skrivtak", 0]);
  const off = world();
  await off.add(1);
  await scout(off.env, { op: "analysis_save", enabled: false }, off.t);
  assert.deepEqual([(await off.run()).stopped, off.calls.length], ["avstangd", 0]);
});

test("En tom kö skriver ingenting", async () => {
  const w = world();
  await w.add(1);
  await w.run();
  const before = JSON.stringify([w.sql("SELECT * FROM usage"), w.sql("SELECT * FROM analysis_jobs"), w.sql("SELECT * FROM analysis_settings")]);
  for (let i = 0; i < 30; i++) (w.t += MIN), await w.run();
  assert.equal(JSON.stringify([w.sql("SELECT * FROM usage"), w.sql("SELECT * FROM analysis_jobs"), w.sql("SELECT * FROM analysis_settings")]), before);
});

// ---------- Pristabellen ----------
test("Pristabellen: bara enstaka sålda med rätt nummer, minst tre, uppdateras när underlaget ändras", async () => {
  const w = world();
  const ins = w.env.DB.sqlite.prepare("INSERT INTO listings (id, title, model_number, status, price, niche, end_at) VALUES (?,?,?,?,?,'djur',?)");
  let id = 0;
  const sold = (title, model, price, status = "Såld", end = "2026-12-01T10:00:00Z") => ins.run(++id, title, model, status, price, end);
  for (const p of [40, 60, 80, 100]) sold("Schleich Tinker sto 13773", "13773", p);
  sold("Schleich 5 hästar 13773", "13773", 500);
  sold("Schleich 13773 och 13776", "13773", 300);
  sold("Schleich häst 13773", "13773", 900, "Osåld");
  sold("Schleich häst 13773", "13773", 900, "Såld", "2025-01-01T10:00:00Z");
  for (const p of [40, 60]) sold("Schleich häst 13776", "13776", p);
  await daily(w.env, w.t);
  assert.deepEqual(w.sql("SELECT model_number, n, p25, median FROM model_prices"), [{ model_number: "13773", n: 4, p25: 55, median: 70 }]);
  assert.deepEqual((({ changed, removed }) => ({ changed, removed }))(await daily(w.env, w.t)), { changed: 0, removed: 0 });
  w.env.DB.sqlite.exec("DELETE FROM listings WHERE price IN (40, 60)");
  await daily(w.env, w.t);
  assert.equal(w.sql("SELECT * FROM model_prices").length, 0);
});

test("Modellnumrets grupp kommer ur katalogen, och ett fel i pristabellen stoppar inte kön", async () => {
  const w = world();
  w.env.CATALOG.sqlite.exec(`INSERT INTO item (item_id, item_number, base_number, animal_group, item_type, sex_age) VALUES
    (1,'13773',13773,'Horses','figure','mare'), (2,'13776',13776,'Horses','figure','foal'), (3,'42000',42000,'Horses','accessory',NULL), (4,'13999',13999,'People','figure',NULL);
    UPDATE item SET animal = 'Person', name_en = 'Girl Rider with Vest', name_sv = 'Ryttare med väst' WHERE item_id = 4`);
  w.item = () => ({ shortDescription: "Schleich 13773 13776 42000 13999 99998", imageLinks: [] });
  await w.add(1, { shortDescription: "Schleich 13773 13776 42000 13999" });
  w.env.DB.sqlite.exec("DROP TABLE model_prices; CREATE TABLE model_prices (model_number TEXT)");
  await w.run();
  assert.deepEqual(JSON.parse(w.job(1).result).models, [{ number: "13773", group: "horse" }, { number: "13776", group: "foal" }, { number: "13999", group: "rider" }, { number: "42000", group: "other" }]);
});

test("Inställningarna sparas, och ändrar kalkylen utan ny analys", async () => {
  const w = world();
  await w.add(1);
  await w.run();
  const s = await scout(w.env, { op: "analysis_save", values: { horse: 60 } }, w.t);
  assert.deepEqual([s.analysis.values.horse, s.analysis.values.rider, s.analysis.calculated], [60, 75, 1]);
  assert.equal((await scout(w.env, { op: "analysis_list" }, w.t)).rows[0].estimate.revenue_ore, kr(600));
  assert.equal(w.calls.length, 1);
  await assert.rejects(scout(w.env, { op: "analysis_save", values: { horse: -5 } }, w.t));
  assert.equal((await analysisStatus(w.env, w.t)).values.horse, 60);
  for (const op of ["analysis_status", "analysis_list", "analysis_save"]) assert.ok(APP_OPS.includes(op));
});

test("Listan i Inköparen visar kalkylen men inte urvalets bedömning före märkningen", async () => {
  const w = world();
  await w.add(1);
  await w.run();
  const { rows } = await scout(w.env, { v: 2, op: "scout_list" }, w.t);
  assert.equal(rows[0].calc.estimate.status, "klar");
  assert.doesNotMatch(JSON.stringify(rows), /b_group|b_reasons/);
  // Går kalkylen inte att läsa visas annonserna ändå.
  w.env.DB.sqlite.exec("DROP TABLE analysis_corrections");
  const broken = await scout(w.env, { v: 2, op: "scout_list" }, w.t);
  assert.deepEqual([broken.rows.length, broken.rows[0].calc], [1, null]);
});

// ---------- Bevakningen ----------
function storage(init = {}) {
  const m = new Map(Object.entries(init));
  let alarm = null;
  return {
    get: async (k) => structuredClone(m.get(k)),
    put: async (k, v) => (typeof k === "object" ? Object.entries(k).forEach(([a, b]) => m.set(a, structuredClone(b))) : m.set(k, structuredClone(v))),
    delete: async (k) => m.delete(k),
    getAlarm: async () => alarm,
    setAlarm: async (t) => (alarm = t),
    map: m,
  };
}

// Varje sökning i ett nytt objekt, som när Cloudflare tömt minnet.
async function evicted(env, polls, { page, step = 30_000, start = T0 } = {}) {
  const { Watcher } = await import("../worker/src/watcher.js");
  Object.assign(process.env, { TRADERA_APP_ID: "1", TRADERA_APP_KEY: "test" });
  const st = storage({ initialized: true, order_by: "StartDateDescending", order_check: 2, seen: [], telegram_chat: { id: 1 } });
  const real = [globalThis.fetch, Date.now];
  const sent = [];
  const waiting = [];
  let t = start;
  Date.now = () => t;
  globalThis.fetch = async (url, init) => {
    if (String(url).includes("api.telegram.org")) return sent.push(init.body), Response.json({ ok: true, result: {} });
    return Response.json({ items: page(t) });
  };
  try {
    for (let i = 0; i < polls; i++, t += step) await new Watcher({ storage: st, waitUntil: (p) => waiting.push(p) }, { TELEGRAM_BOT_TOKEN: "b", LOT_SCOUT: "1", ...env }).alarm();
    return { st, sent, waiting, status: await new Watcher({ storage: st }, { LOT_SCOUT: "1", ...env }).status() };
  } finally {
    [globalThis.fetch, Date.now] = real;
  }
}
const hits = (n, from = 1, x = {}) => Array.from({ length: n }, (_, i) => ({ id: from + n - i, shortDescription: "Schleich häst 13773", itemType: "PureBuyItNow", buyItNowPrice: 90, ...x }));
const usage = (db, api) => db.sqlite.prepare("SELECT COALESCE(SUM(count), 0) AS n FROM usage WHERE api = ?").get(api).n;

test("Minnet töms mellan sökningarna: oförändrade annonser skrivs en gång och varje anrop räknas", async () => {
  const DB = fakeD1();
  const { st, status } = await evicted({ DB }, 60, { page: () => hits(50) });
  assert.equal(usage(DB, "d1_rows_scout"), 50);
  assert.equal(usage(DB, "tradera_search") + (st.map.get("usage")?.counts.tradera_search ?? 0), 60);
  assert.ok(usage(DB, "tradera_search") >= 50);
  assert.deepEqual([status.scout.polls, status.scout.written], [60, 50]);
});

test("Skrivtaket gäller över hela dygnet även när minnet töms, och släpper nästa dygn", async () => {
  const DB = fakeD1();
  let n = 0;
  // Varje sökning ger 50 helt nya annonser: 150 sökningar är 7 500 rader.
  const { status } = await evicted({ DB }, 150, { page: () => hits(50, 1 + 50 * n++) });
  assert.equal(usage(DB, "d1_rows_scout"), SCOUT_DAILY_MAX);
  assert.match(status.scout.paused, /dygnstaket/);
  const next = await evicted({ DB }, 1, { page: () => hits(50, 900_000), start: T0 + 24 * 60 * MIN });
  assert.equal(next.status.scout.paused, null);
});

test("Databasen nere: anropen sparas och skrivs när den svarar igen, på rätt dygn", async () => {
  const DB = fakeD1();
  const down = { ...DB, down: true, batch: (l) => (down.down ? Promise.reject(new Error("nere")) : DB.batch(l)), prepare: (q) => DB.prepare(q) };
  const page = (t) => ((down.down = t < T0 + 20 * MIN), hits(1));
  const { st } = await evicted({ DB: down }, 60, { page });
  assert.equal(usage(DB, "tradera_search") + (st.map.get("usage")?.counts.tradera_search ?? 0), 60);
  const M = fakeD1();
  await evicted({ DB: M }, 20, { page: () => hits(1), start: Date.parse("2026-12-24T23:55:00Z") });
  const days = M.sqlite.prepare("SELECT day, count FROM usage WHERE api = 'tradera_search' ORDER BY day").all().map((r) => ({ ...r }));
  assert.equal(days[0].day, "2026-12-24");
  assert.ok(days[0].count >= 10 && days[0].count <= 12, JSON.stringify(days));
});

test("Bevakningen väntar aldrig på analysen, och notisen är densamma när analysen hänger eller kraschar", async () => {
  const lot = () => hits(1, 1, { shortDescription: "Schleich paket 10 st hästar", buyItNowPrice: 200 });
  const ns = (kick) => ({ idFromName: () => 1, get: () => ({ kick }) });
  let kicks = 0;
  const hang = await evicted({ DB: fakeD1(), NOTICE_MODE: "live", ANALYZER: ns(() => (kicks++, new Promise(() => {}))) }, 3, { page: lot });
  const crash = await evicted({ DB: fakeD1(), NOTICE_MODE: "live", ANALYZER: ns(() => { throw new Error("nere"); }) }, 3, { page: lot });
  const none = await evicted({ DB: fakeD1(), NOTICE_MODE: "live" }, 3, { page: lot });
  assert.deepEqual([hang.sent.length, kicks, hang.waiting.length], [1, 1, 1]);
  assert.deepEqual([crash.sent, none.sent], [hang.sent, hang.sent]);
  await Promise.all(crash.waiting); // kastar inte
  assert.equal(await kickAnalyzer({}), undefined);
});

test("Analysobjektet: en väckning sätter timern, och ett fel läcker inte ut", async () => {
  const { Analyzer } = await import("../worker/src/analyzer.js");
  const st = storage();
  const DB = fakeD1();
  const a = new Analyzer({ storage: st }, { DB });
  await a.kick();
  const first = await st.getAlarm();
  await a.kick();
  assert.equal(await st.getAlarm(), first);
  await a.alarm();
  const err = console.error;
  console.error = () => {};
  await new Analyzer({ storage: st }, { DB: { prepare() { throw new Error("nere"); } } }).alarm().finally(() => (console.error = err));
});
