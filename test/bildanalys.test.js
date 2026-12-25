// Bildanalysen: reglerna, kön, taket och de sparade ursprungsvärderingarna.
import { test } from "node:test";
import assert from "node:assert/strict";
import { catalogD1, fakeD1 } from "./helpers/fake-d1.js";
import { DETECT_SIZE, combineImages, countImage, drawable, labelBoxes, mergeVision, readBoxes, vote } from "../lib/lotvision.js";
import { evaluate, mayNotify } from "../lib/lotvalue.js";
import { analysis, analysisStatus, calcFor, estimates, forecasts, imageClass, runQueue, sweep } from "../worker/src/analysis.js";
import { IMAGE_DAILY_SECONDS, IMAGE_MANUAL_RESERVE, IMAGE_SESSION_SECONDS, IMAGE_WAIT_MS, imageMonthlyUsd } from "../worker/src/limits.js";
import { recordPage } from "../worker/src/scout.js";
import { fetchImage, loadReferences, pending, runImages } from "../worker-bild/src/run.js";

const T0 = Date.parse("2026-12-24T12:00:00Z");
const MIN = 60_000;
const kr = (n) => n * 100;
const HORSE = 17;
const box = (x0, y0, x1, y1, cls, v, score = 0.8) => ({ x0, y0, x1, y1, cls, score, vote: { equine: 0, foal: 0, human: 0, ...v } });

// ---------- Reglerna ----------
test("Referensbilderna avgör gruppen: liggande häst, föl och annat djur", () => {
  const eq = { equine: 0.9 };
  assert.deepEqual(countImage([box(0, 0, 10, 10, 16, eq), box(20, 0, 30, 10, HORSE, { equine: 0.9, foal: 0.8 }), box(40, 0, 50, 10, HORSE, { equine: 0.1 }), box(60, 0, 70, 10, 16, { equine: 0.55 })]), { horses: 1, foals: 1, riders: 0, people: 0, other: 2 });
  assert.deepEqual(vote([{ s: 0.9, g: "foal" }, { s: 0.9, g: "horse" }]), { equine: 1, foal: 0.5, human: 0 });
  assert.deepEqual(vote([]), { equine: 0, foal: 0, human: 0 });
});

test("Ryttare räknas bara till häst: stående människor och händer blir aldrig ryttare", () => {
  const horse = box(0, 40, 100, 120, HORSE, { equine: 0.9 });
  const n = (...b) => (({ horses, riders, people }) => [horses, riders, people])(countImage(b));
  assert.deepEqual(n(horse, box(40, 10, 65, 90, 0, { human: 0.7 })), [1, 1, 0]);
  assert.deepEqual(n(horse, box(110, 40, 130, 120, 0, { human: 0.9 })), [1, 0, 1]); // bredvid
  assert.deepEqual(n(horse, box(80, 80, 140, 160, 0, { human: 0.1 }, 0.3)), [1, 0, 0]); // en hand
  assert.deepEqual(n(box(0, 0, 50, 90, 0, { equine: 0.95 })), [1, 0, 0]); // liggande häst som modellen kallar människa
});

test("Ramarna märks med samma regler som räknar: summan blir alltid antalen", () => {
  const field = { horse: "horses", foal: "foals", rider: "riders", person: "people", other: "other" };
  let s = 5;
  const r = () => (s = (s * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
  for (let k = 0; k < 300; k++) {
    const boxes = Array.from({ length: 12 }, () => {
      const [x, y, e] = [r() * 100, r() * 100, r()];
      return box(x, y, x + 10 + r() * 60, y + 10 + r() * 60, [0, 0, 16, HORSE][(r() * 4) | 0], { equine: e, foal: r(), human: (1 - e) * r() }, 0.2 + r() * 0.8);
    });
    const n = { horses: 0, foals: 0, riders: 0, people: 0, other: 0 };
    for (const b of labelBoxes(boxes)) n[field[b.g]]++;
    assert.deepEqual(countImage(boxes), n);
    assert.equal(Object.values(n).reduce((a, b) => a + b), 12);
  }
  const [a] = drawable([{ ...box(-5, 20, 50, 120, HORSE, { equine: 0.9, foal: 0.1 }), model: "13773", like: 0.61234 }], { width: 200, height: 100 });
  assert.deepEqual(a, { b: [0, 0.2, 0.25, 1], g: "horse", s: 0.8, v: 0.81, m: "13773", ms: 0.612 });
});

test("Modellens svar blir rutor i bildens mått, utan dubbletter", () => {
  const o = new Float32Array(8400 * 85);
  const put = (i, score) => o.set([0, 0, Math.log(10), Math.log(5), score], i * 85) ?? (o[i * 85 + 5 + HORSE] = 1);
  put(80 * 10 + 10, 0.9);
  put(80 * 10 + 10 + 1, 0.8); // samma figur en ruta bort
  put(80 * 60 + 60, 0.5);
  put(80 * 70 + 20, 0.1); // för osäker
  const b = readBoxes(o, DETECT_SIZE / 1280);
  assert.deepEqual(b.map((x) => [Math.round(x.x0), Math.round(x.y0), Math.round(x.x1), Math.round(x.y1), x.cls]), [[80, 120, 240, 200, HORSE], [880, 920, 1040, 1000, HORSE]]);
});

test("Flera bilder summeras aldrig, och säljarens antal går före bilden", () => {
  const s = (horses, foals = 0, riders = 0, people = 0, other = 0) => ({ horses, foals, riders, people, other });
  assert.deepEqual(combineImages([s(3), s(5, 1), s(1, 0, 1)]), s(5, 1));
  const text = (c, models = []) => ({ counts: { horses: null, foals: null, riders: null, people: null, accessories: null, unknown: null, ...c }, models });
  const m = (t, seen) => (({ counts, count_source, level }) => [counts.horses, counts.foals, count_source, level])(mergeVision(t, seen));
  assert.deepEqual(m(text({ horses: 10 }), s(4)), [10, null, "text", "lag"]);
  assert.deepEqual(m(text({ horses: 5 }), s(3, 2)), [3, 2, "text", "hog"]); // fölen får fölpris
  assert.deepEqual(m(text({ horses: 5, foals: 1 }), s(2, 4)), [5, 1, "text", "hog"]);
  assert.deepEqual(m(text({}), s(4, 1)), [4, 1, "bild", "medel"]);
  assert.deepEqual(m(text({}), s(9)), [9, 0, "bild", "lag"]);
  assert.deepEqual(m(text({}), s(1, 0, 0, 0, 7)), [1, 0, "bild", "lag"]);
  assert.deepEqual(m(text({}), s(0, 0, 0, 3, 5)), [null, null, null, null]);
  assert.deepEqual(m(text({}, [{ number: "13773", group: "horse" }]), s(6)), [null, null, "modellnummer", "medel"]);
  assert.deepEqual(m(text({ horses: 2 }), null), [2, null, "text", "medel"]);
});

// ---------- Kön ----------
const VEC = "A".repeat(2048);
function world() {
  const env = { DB: fakeD1(), CATALOG: catalogD1(), LOT_SCOUT: "1" };
  const w = { t: T0, env, log: [], reply: () => ({ counts: { horses: 4, foals: 1, riders: 0, people: 2, other: 0 }, figures: 7 }), took: 5000, images: ["https://img.tradera.net/1.jpg", "https://img.tradera.net/2.jpg"] };
  env.CATALOG.sqlite.exec("INSERT INTO item (item_id, item_number, base_number, animal_group, item_type, sex_age) VALUES (1,'13773',13773,'Horses','figure','mare'), (2,'42000',42000,'Horses','set',NULL)");
  env.DB.sqlite.prepare("INSERT INTO figure_refs (ref_key, model, source, vec, created_at) VALUES ('a','13773','egen',?1,''), ('b','42000','egen',?1,''), ('c','99999','egen',?1,'')").run(VEC);
  w.sql = (q, ...p) => env.DB.sqlite.prepare(q).all(...p).map((r) => ({ ...r }));
  w.get = async () => ({ shortDescription: "Schleich hästar", longDescription: "", imageLinks: w.images, shippingOptions: [{ cost: 50 }] });
  w.add = (id, x = {}) => recordPage(env.DB, [{ id, shortDescription: "Schleich hästar paket", itemType: "PureBuyItNow", buyItNowPrice: 100, ...x }], { now: w.t });
  w.text = () => runQueue(env, { now: () => w.t, get: w.get });
  w.machine = {
    start: async (s) => void w.log.push(`start ${s}`),
    stop: async () => void w.log.push("stop"),
    call: async (path, body) => {
      w.log.push(path);
      if (path !== "/analyse") return {};
      w.t += w.took;
      return w.reply(body);
    },
  };
  w.getImage = async (u) => (w.log.push(u), new ArrayBuffer(8));
  w.look = () => runImages(env, w.machine, { now: () => w.t, getImage: w.getImage });
  w.job = () => w.sql("SELECT * FROM image_jobs")[0];
  w.seconds = () => w.sql("SELECT count FROM usage WHERE api = 'bild_sek'")[0]?.count ?? 0;
  return w;
}

test("Hela vägen: bilden ger antalet, länkarna töms och samma bilder läses en gång", async () => {
  const w = world();
  await w.add(1);
  await w.text();
  assert.equal((await estimates(w.env))[0].estimate.status, "antal_saknas");
  assert.equal(JSON.parse(w.job().urls).length, 2);
  assert.equal((await w.look()).done, 1);
  assert.deepEqual(w.log, [`start ${IMAGE_SESSION_SECONDS}`, "/refs", w.images[0], "/analyse", w.images[1], "/analyse", "stop"]);
  const j = w.job();
  assert.deepEqual([j.status, j.urls, JSON.parse(j.result).images_read], ["klar", null, 2]);
  assert.equal(w.seconds(), 10); // bara tiden som gick åt räknas
  const [r] = await estimates(w.env);
  // 4 hästar + 1 föl = 205. Avgift 20,50, risk 30,75. Kostnad 100 + 7 + 50.
  assert.deepEqual([r.result.count_source, r.result.level, r.estimate.revenue_ore, r.estimate.profit_ore], ["bild", "medel", kr(205), kr(205) - 2050 - 3075 - kr(157)]);

  w.log.length = 0;
  for (let i = 0; i < 3; i++) await w.look();
  await w.add(1, { buyItNowPrice: 80 });
  await w.text();
  assert.equal(await pending(w.env, w.t), false);
  assert.deepEqual(w.log, []); // containern startas inte i onödan
});

const AUCTION = { itemType: "Auction", buyItNowPrice: 0, nextBid: 50 };
const inHours = (w, h) => new Date(w.t + h * 60 * MIN).toISOString();

test("Kön: partier till fast pris startar direkt, övriga inom tre minuter, långa auktioner sist", async () => {
  assert.deepEqual(IMAGE_WAIT_MS, { direkt: 0, normal: 2 * MIN, lag: 30 * MIN }); // schemat tittar varje minut
  const w = world();
  let kicks = 0;
  w.env.VISION = { idFromName: (n) => n, get: () => ({ kick: async () => void kicks++ }) };
  await w.add(1, { shortDescription: "Schleich blandat" }); // oklart om det är ett parti
  await w.text();
  assert.deepEqual([kicks, await pending(w.env, w.t), await pending(w.env, w.t + 2 * MIN)], [0, false, true]);
  await w.add(2, { ...AUCTION, endDate: inHours(w, 100) });
  await w.text();
  assert.equal(kicks, 0);
  await w.add(3);
  await w.text();
  assert.deepEqual([kicks, await pending(w.env, w.t)], [1, true]);
  // Containern är igång: alla följer med, i prioritetsordning.
  assert.equal((await w.look()).done, 3);
  assert.deepEqual(w.sql("SELECT external_id AS id FROM image_jobs ORDER BY updated_at").map((r) => r.id), ["3", "1", "2"]);
  assert.equal(w.log.filter((x) => x.startsWith("start")).length, 1);
  await analysis(w.env, { op: "analysis_save", vision: false }, w.t);
  await w.add(4);
  await w.text();
  assert.deepEqual([kicks, await pending(w.env, w.t + 60 * MIN)], [1, false]);
});

test("Prioriteten: tydligt parti, köp nu och tid kvar", () => {
  const now = T0;
  const at = (h) => new Date(now + h * 3600_000).toISOString();
  const k = (x) => imageClass({ source: "tradera", b_group: "oklart", buy_now: 0, end_at: at(100), ...x }, now);
  assert.deepEqual([k({ b_group: "parti", buy_now: 100 }), k({ buy_now: 100, counts: { horses: 3 } }), k({ buy_now: 100 }), k({ b_group: "parti" }), k({ end_at: at(5) }), k({ end_at: null })], ["direkt", "direkt", "normal", "lag", "normal", "normal"]);
  const e = (x) => imageClass({ source: "vinted", tier: "kolla_bild", origin: "live", ...x }, now);
  assert.deepEqual([e({}), e({ tier: "granska_forst" }), e({ origin: "manual" }), e({ counts: { horses: 2, foals: 1 } })], ["normal", "direkt", "direkt", "direkt"]);
});

test("Bildtjänsten som inte svarar stoppar inte texten, och startens tid mäts", async () => {
  const w = world();
  w.env.VISION = { idFromName: (n) => n, get: () => ({ kick: async () => { throw new Error("borta"); } }) };
  w.machine.start = async () => void (w.t += 9000);
  await w.add(1);
  assert.equal((await w.text()).done, 1);
  await w.look();
  const v = (await analysisStatus(w.env, w.t)).vision;
  assert.deepEqual([v.starts, v.start_seconds, v.seconds, v.answers], [1, 9, 19, { direkt: { n: 1, median: 19, p90: 19 } }]);
  assert.equal(JSON.parse(w.job().result).seconds, 10);
});

test("Kostnaden per månad för olika dygnstak", () => {
  assert.deepEqual([2000, 2900, 4000, 6000, 10000].map((s) => Math.round(imageMonthlyUsd(s) * 100) / 100), [0, 0, 0.26, 0.72, 1.69]);
});

test("Kortets status: väntar, pågår, dygnstak och färdig", async () => {
  const w = world();
  await w.add(1);
  const state = async () => (({ state, why }) => (why ? `${state} ${why}` : state))((await calcFor(w.env, ["tradera:1"], w.t))["tradera:1"]);
  await sweep(w.env, w.t);
  assert.equal(await state(), "vantar");
  await w.text();
  assert.equal(await state(), "vantar");
  let during;
  const reply = w.reply;
  w.reply = () => reply();
  const get = w.getImage;
  w.getImage = async (u) => ((during ??= await state()), get(u));
  await w.look();
  assert.deepEqual([during, await state()], ["pagar", "klar"]);
  // Taket är nått: nästa annons väntar till nästa dygn, och får då sin vanliga status.
  w.env.DB.sqlite.exec(`UPDATE usage SET count = ${IMAGE_DAILY_SECONDS - IMAGE_MANUAL_RESERVE - 80} WHERE api = 'bild_sek'`);
  w.images = ["https://img.tradera.net/9.jpg"];
  await w.add(2);
  await w.text();
  const two = async (t) => (await calcFor(w.env, ["tradera:2"], t))["tradera:2"].state;
  assert.deepEqual([await two(w.t), await two(w.t + 24 * 60 * MIN)], ["dygnstak", "vantar"]);
});

test("Referenserna: bara figurer med känd grupp ur katalogen", async () => {
  const w = world();
  const got = [];
  assert.equal(await loadReferences(w.env, async (rows) => got.push(...rows)), 1);
  assert.deepEqual(got, [["horse", VEC, "13773"]]);
});

test("Containertiden: hårt tak per dygn som bokas i förväg och inte kan överskridas", async () => {
  // Taket ryms i det som ingår: 25 GiB-timmar (1 GiB), 375 processorminuter (1/4) och 200 GB-timmar (4 GB).
  const month = IMAGE_DAILY_SECONDS * 31;
  assert.ok(month / 3600 < 25 * 0.8 && month / 4 / 60 < 375 * 0.8 && (month * 4) / 3600 < 200 * 0.8);
  const w = world();
  w.env.DB.sqlite.prepare("INSERT INTO usage (day, api, count) VALUES ('2026-12-24', 'bild_sek', ?)").run(IMAGE_DAILY_SECONDS - IMAGE_MANUAL_RESERVE - 100);
  await w.add(1);
  await w.text();
  await w.look();
  assert.equal(w.log[0], "start 100");
  // En krasch mitt i lämnar bokningen kvar.
  const c = world();
  await c.add(1);
  await c.text();
  c.machine.start = async () => { throw new Error("nej"); };
  c.env.DB.sqlite.prepare("INSERT INTO usage (day, api, count) VALUES ('2026-12-24', 'bild_sek', ?)").run(IMAGE_DAILY_SECONDS - IMAGE_MANUAL_RESERVE - 80);
  assert.equal((await c.look()).stopped, "dygnstak");
  assert.deepEqual([c.log, c.seconds(), c.job().status], [[], IMAGE_DAILY_SECONDS - IMAGE_MANUAL_RESERVE - 80, "vantar"]);
});

test("Containern stängs alltid av, och felen tas om högst tre gånger", async () => {
  const w = world();
  await w.add(1);
  await w.text();
  w.reply = () => { throw new Error("tappade kontakten"); };
  for (const wait of [5, 30, 60]) {
    await w.look();
    assert.equal(w.log.at(-1), "stop");
    w.t += wait * MIN;
  }
  await w.look();
  assert.deepEqual([w.job().status, w.job().attempts, w.job().urls], ["fel", 3, null]);

  const s = world();
  await s.add(1);
  await s.text();
  s.machine.start = async () => { s.log.push("start"); throw new Error("startar inte"); };
  await assert.rejects(s.look(), /startar inte/);
  assert.equal(s.log.at(-1), "stop");
  assert.equal(s.job().status, "vantar");
});

test("Bilder som inte finns eller inte går att läsa stoppar inte annonsen", async () => {
  const w = world();
  await w.add(1);
  await w.text();
  let n = 0;
  w.reply = () => { if (!n++) throw Object.assign(new Error("trasig"), { image: true }); return { counts: { horses: 2, foals: 0, riders: 0, people: 0, other: 0 }, figures: 2 }; };
  await w.look();
  assert.deepEqual([w.job().status, JSON.parse(w.job().result).images_read], ["klar", 1]);
  const g = world();
  await g.add(1);
  await g.text();
  g.getImage = async () => { throw Object.assign(new Error("Bilden svarade 404"), { gone: true }); };
  await g.look();
  assert.equal(g.job().status, "borta");
});

test("Bilder hämtas bara från marknadsplatsernas bildservrar, utan omdirigering", async () => {
  const calls = [];
  const f = (status, headers = {}) => ({ fetchImpl: async (u, o) => (calls.push(o.redirect), new Response(status === 200 ? "x" : null, { status, headers })) });
  for (const u of ["http://images1.vinted.net/a", "https://evil.example/a", "https://vinted.net.evil.example/a", "https://169.254.169.254/"]) await assert.rejects(fetchImage(u, f(200)), /Okänd bildserver/);
  assert.equal(calls.length, 0);
  assert.equal((await fetchImage("https://images1.vinted.net/a.webp", f(200))).byteLength, 1);
  await assert.rejects(fetchImage("https://images.blocketcdn.se/a", f(302)), (e) => e.gone === true);
  await assert.rejects(fetchImage("https://images.blocketcdn.se/a", f(429)), (e) => e.gone === false);
  assert.deepEqual([...new Set(calls)], ["manual"]);
});

// ---------- Ursprungsvärderingen ----------
test("Ursprungsvärderingen sparas en gång, med pris och schabloner som de var då", async () => {
  const w = world();
  await w.add(1);
  await w.text();
  await w.text();
  assert.equal(w.sql("SELECT * FROM analysis_forecasts").length, 0); // väntar på bilden
  await w.look();
  await w.text();
  const [f] = await forecasts(w.env);
  assert.deepEqual([f.status, f.values.horse, f.values.risk_percent, f.ad.price_ore, f.counts.horses, f.count_source, f.outcome], ["klar", 45, 15, kr(100), 4, "bild", null]);
  assert.equal(f.profit_ore, f.estimate.profit_ore);

  // Nytt pris och nya schabloner ändrar kalkylen men aldrig ursprunget.
  await analysis(w.env, { op: "analysis_save", values: { horse: 90 } }, w.t);
  await w.add(1, { buyItNowPrice: 10 });
  await w.text();
  const [g] = await forecasts(w.env);
  assert.deepEqual(g, f);
  assert.notEqual((await estimates(w.env))[0].estimate.profit_ore, f.profit_ore);

  // Utfallet: inköpet på samma annons och det som sålts ur det.
  w.env.DB.sqlite.exec("INSERT INTO purchases (id, created_at, tradera_id, total_cost, item_count) VALUES (7, '', '1', 157, 5); INSERT INTO own_items (id, purchase_id, sold_price) VALUES ('a', 7, 60), ('b', 7, 55), ('c', 7, NULL)");
  assert.deepEqual((await forecasts(w.env, { bought: true })).map((r) => r.outcome), [{ purchase_id: 7, total_cost: 157, item_count: 5, items: 3, sold: 2, sold_kr: 115 }]);
});

test("Avstängd bildanalys: inga bildjobb, och värderingen sparas på texten", async () => {
  const w = world();
  assert.equal((await analysis(w.env, { op: "analysis_save", vision: false }, w.t)).analysis.vision.enabled, false);
  await w.add(1);
  await w.text();
  await w.text();
  assert.equal(w.job(), undefined);
  assert.equal((await forecasts(w.env))[0].status, "antal_saknas");
  assert.equal((await analysisStatus(w.env, w.t)).forecasts, 1);
});

test("Värderingen väntar på omanalysen när analysen fått en ny version", async () => {
  const w = world();
  await w.add(1);
  await w.text();
  // Så såg det ut vid driftsättningen: text från en äldre version och inget bildjobb.
  w.env.DB.sqlite.exec("DELETE FROM image_jobs; UPDATE analysis_jobs SET input_key = '1|gammal'");
  await w.text();
  await w.text();
  assert.equal(w.sql("SELECT * FROM analysis_forecasts").length, 0);
  await w.look();
  await w.text();
  assert.equal((await forecasts(w.env))[0].image.status, "klar");
});

// ---------- Rättelser och mätning ----------
const fix = (w, counts, key = "tradera:1") => analysis(w.env, { op: "analysis_correct", key, counts }, w.t);
const mine = (horses, foals = 0, riders = 0, people = 0) => ({ horses, foals, riders, people });

test("Din rättelse räknar om kortet, loggas bredvid systemets svar och går att ångra", async () => {
  const w = world();
  await w.add(1);
  await assert.rejects(fix(w, mine(1)), /inte analyserad/);
  await w.text();
  assert.equal((await calcFor(w.env, ["tradera:1", "tradera:9"]))["tradera:1"].waiting, true);
  await w.look();
  await w.text();
  const before = (await calcFor(w.env, ["tradera:1"]))["tradera:1"];
  assert.deepEqual([before.level, before.notify_ok, before.agent, before.images], ["medel", false, null, { read: 2, of: 2 }]); // 3 kr förlust

  const { calc } = await fix(w, mine(2, 0, 1, 1));
  assert.deepEqual([calc.level, calc.estimate.revenue_ore, calc.agent.counts.horses, calc.agent.profit_ore], ["manuell", kr(165), 4, before.estimate.profit_ore]);
  const [log] = w.sql("SELECT * FROM analysis_corrections");
  assert.deepEqual([JSON.parse(log.counts), log.profit_ore, JSON.parse(log.agent).profit_ore, JSON.parse(log.agent).count_source], [mine(2, 0, 1, 1), calc.estimate.profit_ore, before.estimate.profit_ore, "bild"]);

  // Prognosen och systemets egen bedömning ändras aldrig av rättelsen.
  assert.equal((await forecasts(w.env))[0].profit_ore, before.estimate.profit_ore);
  assert.equal((await estimates(w.env))[0].estimate.profit_ore, before.estimate.profit_ore);

  assert.deepEqual((await fix(w, null)).calc, before);
  assert.equal(w.sql("SELECT * FROM analysis_corrections").length, 2); // loggen behåller båda raderna
  assert.equal((await analysis(w.env, { op: "analysis_eval" }, w.t)).evaluation.n, 0);
  for (const bad of [{ horses: 1 }, mine(-1), mine(1.5), mine("3"), mine(501), undefined]) await assert.rejects(fix(w, bad), /heltal/);
  await assert.rejects(fix(w, mine(1), "tradera:77"), /inte analyserad/);
});

test("En prognos som sparas efter din rättelse är fortfarande systemets egen", async () => {
  const w = world();
  await w.add(1);
  await w.text();
  await w.look();
  await fix(w, mine(20));
  await w.text();
  assert.equal((await forecasts(w.env))[0].counts.horses, 4);
});

test("Låg säkerhet, bud och förlust kan aldrig ge en köpnotis", () => {
  const e = { status: "klar", profit_ore: 50000 };
  assert.deepEqual(["hog", "medel", "manuell"].map((l) => mayNotify(e, l)), [true, true, true]);
  for (const l of ["lag", null, undefined, "okänd"]) assert.equal(mayNotify(e, l), false);
  assert.equal(mayNotify({ ...e, preliminary: true }, "hog"), false);
  assert.equal(mayNotify({ ...e, profit_ore: 0 }, "hog"), false);
  assert.equal(mayNotify({ status: "antal_saknas" }, "hog"), false);
});

test("Mätningen: nästan rätt, helt rätt och för hög vinst, per källa och säkerhet", () => {
  const r = (source, level, agent, counts, a, b) => ({ source, counts, profit_ore: b, agent: { level, counts: agent, profit_ore: a } });
  const e = evaluate([
    r("tradera", "hog", { horses: 10, foals: null }, mine(10), 10000, 10000),
    r("vinted", "medel", { horses: 22 }, mine(20), 20000, 11000), // 10 %, men för hög vinst
    r("vinted", "lag", { horses: 5 }, mine(2), 9000, null), // inget värde enligt dig
    r("vinted", null, { horses: null }, mine(1, 0, 1), null, 5000), // systemet hittade inget
  ]);
  assert.deepEqual([e.n, e.exact, e.close, e.riders, e.priced, e.too_high], [4, 1, 3, 3, 3, 2]);
  assert.deepEqual([e.by_source.vinted.n, Object.keys(e.by_level)], [3, ["hog", "lag", "medel", "saknas"]]);
});
