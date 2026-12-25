// Snabbvärdera: samma värderingsmotor, egna bilder med förtur, privat lagring och ingen koppling till notiser.
import { test } from "node:test";
import assert from "node:assert/strict";
import { catalogD1, fakeD1 } from "./helpers/fake-d1.js";
import { sureModel } from "../lib/lotvision.js";
import { mayNotify } from "../lib/lotvalue.js";
import { assess, readInput, readMarks } from "../lib/quicklot.js";
import { addFigure, allReviewed, basisOf, blankMarks, figures, lockBasis, setGroup, tally, unsure } from "../public/marks.js";
import { DEFAULT_VALUES, maxPrices, quickAd, quickValue, valuate } from "../public/lotcalc.js";
import { analysis, daily, runQueue } from "../worker/src/analysis.js";
import { IMAGE_DAILY_SECONDS, IMAGE_MANUAL_RESERVE } from "../worker/src/limits.js";
import { recordPage, scout } from "../worker/src/scout.js";
import { SCOUT_OPS as LIB_OPS } from "../lib/purchases.js";
import { SCOUT_OPS } from "../worker/src/scout.js";
import { ManualQueue } from "../worker-bild/src/manual.js";
import { runImages } from "../worker-bild/src/run.js";
import { fakeStorage } from "./helpers/fake-storage.js";

const kr = (n) => n * 100;
const C = (horses, foals = 0, riders = 0, people = 0, unknown = 0) => ({ horses, foals, riders, people, unknown });
const S = (horses, foals = 0, riders = 0, people = 0, other = 0) => ({ horses, foals, riders, people, other });

// ---------- Kalkylen ----------
test("Utan pris visas värde och maxbud, och varje maxbud ger minst sin ROI men inte en krona till", () => {
  for (const platform of ["facebook", "tradera", "blocket", "vinted"]) {
    for (const extra of [{}, { shipping_ore: kr(49) }, { pickup: true }, { fee_ore: kr(12) }]) {
      const input = { platform, price_ore: null, ...extra };
      const { estimate, max } = quickValue({ counts: C(20, 4, 2), input }, DEFAULT_VALUES);
      assert.deepEqual([estimate.status, estimate.revenue_ore, estimate.profit_ore], ["utan_pris", kr(1150), undefined]);
      assert.deepEqual(max.map((m) => m.roi), [50, 100, 150, 200]);
      for (const { roi, price } of max) {
        const at = (p) => {
          const e = valuate({ counts: C(20, 4, 2) }, quickAd({ ...input, price_ore: kr(p) }), {});
          return e.profit_ore / e.cost_ore;
        };
        assert.ok(at(price) >= roi / 100 && at(price + 1) < roi / 100, `${platform} ${roi} ${price}`);
      }
    }
  }
});

test("Hämtning ger noll i frakt, Facebook inget köparskydd, och för dyr frakt ger inget maxbud", () => {
  const e = (input, counts = C(10)) => quickValue({ counts, input }, DEFAULT_VALUES);
  const a = e({ platform: "facebook", price_ore: kr(100), pickup: true, shipping_ore: kr(60) }).estimate;
  assert.deepEqual([a.shipping_ore, a.buyer_fee_ore, a.assumed, a.profit_ore, a.roi_percent], [0, 0, ["forsaljningsavgift"], 45000 * 0.75 - kr(100), 238]);
  assert.deepEqual(e({ platform: "blocket", price_ore: kr(100) }).estimate.assumed, ["forsaljningsavgift", "koparskydd", "frakt"]);
  assert.deepEqual(e({ platform: "facebook" }, C(1)).max.map((m) => m.price), [null, null, null, null]);
  assert.equal(e({ platform: "facebook", price_ore: 0, pickup: true }).estimate.roi_percent, null); // gratis
  assert.deepEqual(maxPrices({ status: "antal_saknas" }, {}), []);
});

test("Eget värde för stall räknas även utan hästar", () => {
  const q = quickValue({ counts: C(0), extra_ore: kr(200), input: { platform: "loppis", price_ore: kr(50), pickup: true } }, DEFAULT_VALUES);
  assert.deepEqual([q.estimate.revenue_ore, q.estimate.profit_ore, q.estimate.lines.map((l) => l.group)], [kr(200), kr(100), ["extra"]]);
  assert.equal(quickValue({ counts: C(0, 0, 0, 3, 2), input: {} }, DEFAULT_VALUES).estimate.status, "antal_saknas");
});

test("En manuell värdering kan aldrig ge en köpnotis, hur bra den än är", () => {
  const { estimate } = quickValue({ counts: C(50), input: { price_ore: kr(10), pickup: true } }, DEFAULT_VALUES);
  assert.ok(estimate.profit_ore > 0);
  for (const level of ["hog", "medel", "manuell"]) assert.equal(mayNotify(estimate, level), false);
});

// ---------- Bedömningen ----------
test("Samma parti: bilden med flest gäller. Olika grupper: summan, med den lägsta säkerheten", () => {
  const img = [{ counts: S(5, 1), figures: 6, models: [{ number: "13773", group: "horse", count: 1, score: 0.8 }] }, { counts: S(2, 0, 1, 1, 1), figures: 5, models: [{ number: "13773", group: "horse", count: 2, score: 0.75 }] }];
  const same = assess(img, "samma");
  assert.deepEqual([same.counts, same.level, same.models], [C(5, 1), "medel", [{ number: "13773", group: "horse", count: 2, score: 0.8 }]]);
  assert.match(same.warnings.join(" "), /olika många hästar \(2 till 6\)/);
  const sum = assess(img, "olika");
  assert.deepEqual([sum.counts, sum.level, sum.models[0].count], [C(7, 1, 1, 1, 1), "medel", 3]);
  assert.match(sum.warnings.join(" "), /räknas flera gånger.*Ryttare.*0 kr/);
  assert.equal(assess([...img, { counts: S(12), figures: 12 }], "olika").level, "lag");
  assert.equal(assess([...img, { error: "x" }], "olika").level, "lag"); // en grupp saknas i summan
  assert.equal(assess([...img, { error: "x" }], "samma").level, "medel");
  assert.equal(assess([{ counts: S(8), figures: 40 }], "samma").level, "lag"); // taket per bild
  const none = assess([{ error: "x" }], "samma");
  assert.deepEqual([none.counts, none.level], [C(0), null]);
});

// ---------- Markeringarna ----------
const B = (g, s = 0.9, v = 0.9) => ({ b: [0.1, 0.1, 0.3, 0.3], g, s, v });
const SEEN = [
  { counts: S(1, 0, 0, 1), figures: 2, models: [], size: [800, 600], boxes: [B("horse"), B("person", 0.3)] },
  { counts: S(2, 1), figures: 3, models: [], size: [800, 600], boxes: [B("horse"), B("horse", 0.9, 0.4), B("foal")] },
];

test("Varje figur får ett fast id, och bilden som räknas är den sammanslagningen valde", () => {
  const a = assess(SEEN, "samma");
  assert.deepEqual([a.basis, a.figures.map((f) => f.id), a.sizes.length], [1, ["0.1", "0.2", "1.1", "1.2", "1.3"], 2]);
  assert.deepEqual(tally(a, blankMarks()), a.counts);
  assert.deepEqual(figures(a).filter(unsure).map((f) => f.id), ["0.2", "1.2"]);
  const sum = assess(SEEN, "olika");
  assert.equal(sum.basis, null);
  assert.deepEqual(tally(sum, blankMarks()), sum.counts);
  // Fler bilder ändrar inte id:n, och en äldre bildtjänst utan ramar fungerar som förut.
  assert.deepEqual(assess([SEEN[0], null], "samma").figures.map((f) => f.id), ["0.1", "0.2"]);
  assert.equal(assess([{ counts: S(3), figures: 3 }], "samma").figures, undefined);
});

test("Rättelser: byt, ta bort, lägg till, bekräfta och ångra. Systemets figurer rörs aldrig", () => {
  const a = assess(SEEN, "samma");
  const before = JSON.stringify(a);
  let m = setGroup(a, blankMarks(), "1.1", "rider");
  m = setGroup(a, m, "1.2", null);
  assert.deepEqual(tally(a, m), C(0, 1, 1));
  m = setGroup(a, m, "0.1", "foal"); // på bilden som inte räknas
  assert.deepEqual(tally(a, m), C(0, 1, 1));
  const add = addFigure(a, m, 1, [0.5, 0.5, 0.61234, 0.6]);
  assert.deepEqual([add.id, add.marks.edits.at(-1)], ["1.4", { id: "1.4", g: "horse", b: [0.5, 0.5, 0.612, 0.6] }]);
  assert.deepEqual(tally(a, add.marks), C(1, 1, 1));
  // En borttagen egen figur lämnar inte ifrån sig sitt nummer.
  assert.equal(addFigure(a, setGroup(a, add.marks, "1.4", null), 1, [0, 0, 1, 1]).id, "1.5");
  assert.equal(setGroup(a, m, "1.2", "horse").edits.some((e) => e.id === "1.2"), false); // ångrad
  const ok = setGroup(a, blankMarks(), "1.2", "horse"); // bekräftad
  assert.deepEqual([ok.edits, figures(a, ok).filter(unsure).map((f) => f.id)], [[{ id: "1.2", g: "horse" }], ["0.2"]]);
  assert.deepEqual([basisOf(a, { ...m, basis: 0 }), tally(a, { ...m, basis: 0 })], [0, C(0, 1, 0, 1)]);
  assert.equal(JSON.stringify(a), before);
});

test("En rättelse på en preliminär bild låser den: en senare, större bild tar inte över kalkylen", () => {
  const early = assess([SEEN[0], null], "samma");
  const last = assess(SEEN, "samma");
  assert.deepEqual([early.basis, last.basis], [0, 1]);
  assert.equal(lockBasis(early, blankMarks()).basis, null); // utan rättelse väljer systemet som förut
  const m = lockBasis(early, setGroup(early, blankMarks(), "0.2", "rider"));
  assert.deepEqual([m.basis, tally(early, m), tally(last, m)], [0, C(1, 0, 1), C(1, 0, 1)]);
  assert.deepEqual(readMarks(m, last), m);
  // Du byter själv, och rättelsen finns kvar när du byter tillbaka.
  const own = lockBasis(last, { ...m, basis: 1 });
  assert.deepEqual([tally(last, own), tally(last, { ...own, basis: 0 })], [last.counts, C(1, 0, 1)]);
  // Grupper som summeras har ingen bild att låsa: rättelsen räknas i summan.
  const sum = lockBasis(assess([SEEN[0], null], "olika"), setGroup(early, blankMarks(), "0.2", "rider"));
  assert.deepEqual([sum.basis, tally(assess(SEEN, "olika"), sum)], [null, C(3, 1, 1)]);
});

test("En genomgången preliminär bild förblir genomgången, och antalen är kontrollerade när alla som räknas är det", () => {
  const [early, last, sum] = [assess([SEEN[0], null], "samma"), assess(SEEN, "samma"), assess(SEEN, "olika")];
  const m = lockBasis(early, { ...blankMarks(), reviewed: [0] });
  assert.deepEqual([m.basis, allReviewed(last, m), allReviewed(last, { ...m, basis: 1 })], [0, true, false]);
  assert.deepEqual(readMarks(m, last), m);
  assert.deepEqual([[0], [0, 1]].map((reviewed) => allReviewed(sum, { ...blankMarks(), reviewed })), [false, true]);
  // En grupp som inte gick att läsa saknas i summan: då är antalen inte kontrollerade av sig själva.
  assert.equal(allReviewed(assess([SEEN[0], { error: "x" }], "olika"), { ...blankMarks(), reviewed: [0] }), false);
});

test("Rättelser som inte hör till bilderna stoppas. Modell, pris och referensbild får följa med figuren", () => {
  const a = assess(SEEN, "samma");
  const ok = { basis: 0, reviewed: [1, 1], edits: [{ id: "1.1", g: "horse", model: "13773", price_ore: 4500, ref: "a".repeat(64), skräp: 1 }, { id: "0.3", g: "foal", b: [0, 0, 0.5, 1] }] };
  assert.deepEqual(readMarks(ok, a), { basis: 0, reviewed: [1], edits: [{ id: "1.1", g: "horse", model: "13773", price_ore: 4500, ref: "a".repeat(64) }, { id: "0.3", g: "foal", b: [0, 0, 0.5, 1] }] });
  assert.equal(readMarks(ok, { counts: {} }), null);
  const bad = [{ basis: 5 }, { reviewed: [2] }, { edits: "x" }, { edits: [{ id: "1.1", g: "drake" }] }, { edits: [{ id: "1.1", g: "__proto__" }] }, { edits: [{ id: "x", g: "horse" }] }, { edits: [{ id: "1.9", g: "horse" }] },
    { edits: [{ id: "4.1", g: "horse", b: [0, 0, 1, 1] }] }, { edits: [{ id: "1.9", g: "horse", b: [0.5, 0, 0.5, 1] }] }, { edits: [{ id: "1.9", g: "horse", b: [0, 0, 1, "2"] }] }, { edits: [{ id: "1.1", g: null }, { id: "1.1", g: null }] }];
  for (const x of bad) assert.throws(() => readMarks({ basis: null, reviewed: [], edits: [], ...x }, a), /Rättelserna/, JSON.stringify(x));
  assert.throws(() => readMarks({ ...ok, basis: 0 }, assess(SEEN, "olika")), /Rättelserna/);
});

test("En modell nämns bara när den är klart mest lik", () => {
  assert.equal(sureModel({ model: "1", s: 0.8 }, { s: 0.7 }), true);
  assert.equal(sureModel({ model: "1", s: 0.8 }, { s: 0.75 }), false);
  assert.equal(sureModel({ model: "1", s: 0.65 }, { s: 0.3 }), false);
  assert.equal(sureModel({ s: 0.9 }, { s: 0.3 }), false);
});

test("Ogiltiga uppgifter stoppas", () => {
  assert.throws(() => readInput({ url: "javascript:alert(1)" }), /https/);
  assert.throws(() => readInput({ platform: "x" }), /plattform/);
  assert.throws(() => readInput({ price_ore: -1 }), /Inköpspriset/);
  assert.deepEqual(readInput({ url: " https://www.facebook.com/x " }).url, "https://www.facebook.com/x");
});

// ---------- Hela vägen ----------
const JPEG = `data:image/jpeg;base64,${Buffer.from("bild").toString("base64")}`;
const VEC = "A".repeat(2048);
function world() {
  const w = { t: Date.parse("2026-12-25T10:00:00Z"), log: [], took: 5000, reply: () => ({ counts: S(4, 1, 0, 2), figures: 7, models: [] }), alarm: false };
  w.storage = fakeStorage();
  w.queue = new ManualQueue(w.storage, { now: () => w.t });
  w.queue.wait = async () => void (w.t += 10_000);
  const kick = () => (w.alarm = true);
  const stub = {
    quickWarm: async () => (w.queue.keepWarm(), kick()),
    quickStart: async (...a) => (await w.queue.start(...a), kick()),
    quickImage: async (...a) => (await w.queue.put(...a), kick()),
    quickStatus: async (id) => w.queue.status(id),
  };
  w.env = { DB: fakeD1(), CATALOG: catalogD1(), LOT_SCOUT: "1", VISION: { idFromName: (n) => n, get: () => stub } };
  w.env.CATALOG.sqlite.exec("INSERT INTO item (item_id, item_number, base_number, animal_group, item_type, sex_age) VALUES (1,'13773',13773,'Horses','figure','mare')");
  w.env.DB.sqlite.prepare("INSERT INTO figure_refs (ref_key, model, source, vec, created_at) VALUES ('a','13773','egen',?1,'')").run(VEC);
  w.sql = (q, ...p) => w.env.DB.sqlite.prepare(q).all(...p).map((r) => ({ ...r }));
  w.api = (op, body = {}) => scout(w.env, { op: `quick_${op}`, ...body }, w.t);
  w.machine = {
    start: async (s) => void w.log.push(`start ${s}`),
    stop: async () => void w.log.push("stop"),
    call: async (path, body) => {
      if (path !== "/health") w.log.push(path === "/analyse" ? `läs ${Buffer.from(body)}` : path);
      if (path !== "/analyse") return {};
      w.t += w.took;
      return w.reply(body);
    },
  };
  w.look = () => runImages(w.env, w.machine, { now: () => w.t, getImage: async (u) => Buffer.from(u), manual: w.queue });
  w.begin = async (n = 1, x = {}) => {
    const { id } = await w.api("start", { count: n, mode: "samma", input: { platform: "facebook", price_ore: kr(100) }, ...x });
    for (let i = 0; i < n; i++) await w.api("image", { id, index: i, image: JPEG });
    return id;
  };
  w.images = async () => (await w.storage.list({ prefix: "img:" })).size;
  return w;
}
const mine = (x = {}) => ({ counts: C(4, 1, 0, 2), input: { platform: "facebook", price_ore: kr(100) }, extra_ore: 0, checked: true, ...x });

test("Bilderna läses, raderas direkt och bedömningen sparas en gång", async () => {
  const w = world();
  const id = await w.begin(2);
  assert.equal(await w.images(), 2);
  assert.deepEqual((await w.api("status", { id })).progress, { read: 0, of: 2, reading: null, ready: false, seconds: 0 });
  await w.look();
  assert.deepEqual([await w.images(), w.log[0], w.log.at(-1)], [0, "start 240", "stop"]);
  const { done, agent } = await w.api("status", { id });
  assert.deepEqual([done, agent.counts, agent.level, agent.images, agent.estimate.revenue_ore], [true, C(4, 1, 0, 2), "medel", { read: 2, of: 2 }, kr(205)]);
  assert.equal(agent.max.length, 4);
  // Nya schabloner ändrar inte den sparade bedömningen.
  await analysis(w.env, { op: "analysis_save", values: { horse: 60 } }, w.t);
  assert.deepEqual((await w.api("status", { id })).agent, agent);
  // Inget av bilderna finns i databasen, och containern stod inte och väntade.
  assert.equal(JSON.stringify(w.sql("SELECT * FROM quick_lots")).includes("base64"), false);
  assert.equal(w.sql("SELECT count FROM usage WHERE api = 'bild_sek'")[0].count, 10);
});

test("Preliminärt svar efter första bilden, utan att sparas. Rättelserna sparas skilt från systemets svar", async () => {
  const w = world();
  let n = 0;
  let early = null;
  const id = await w.begin(2);
  w.reply = async () => {
    if (n) early = [await w.api("status", { id, have: 0 }), await w.api("status", { id, have: 1 }), await w.api("status", { id })];
    return SEEN[n++];
  };
  await w.look();
  const [first, same, old] = early;
  assert.deepEqual([first.done, first.preliminary.counts, first.preliminary.images, first.preliminary.estimate.revenue_ore], [false, C(1, 0, 0, 1), { read: 1, of: 2 }, kr(45)]);
  assert.deepEqual([same.preliminary, old.preliminary], [undefined, undefined]); // inget nytt, och en äldre app
  assert.equal(w.sql("SELECT COUNT(*) AS n FROM quick_lots WHERE agent IS NOT NULL")[0].n, 0);
  const { agent } = await w.api("status", { id, have: 1 });
  assert.deepEqual([agent.counts, agent.basis, agent.per_image], [C(2, 1), 1, SEEN.map((x) => x.counts)]);
  const marks = { basis: null, reviewed: [1], edits: [{ id: "1.1", g: "rider" }] };
  await assert.rejects(w.api("save", { id, ...mine({ marks: { ...marks, edits: [{ id: "7.7", g: "rider" }] } }) }), /Rättelserna/);
  const { lot } = await w.api("save", { id, ...mine({ marks }) });
  assert.deepEqual([lot.agent, lot.mine.marks], [agent, marks]);
  // Listan och mätningen läser inte figurerna.
  assert.equal(JSON.stringify(await w.api("list")).includes('"b":'), false);
  assert.equal((await w.api("list")).evaluation.n, 1);
});

test("Dina bilder går före annonserna, även mitt i en pågående annons", async () => {
  const w = world();
  await recordPage(w.env.DB, [1, 2].map((id) => ({ id, shortDescription: "Schleich hästar paket", itemType: "PureBuyItNow", buyItNowPrice: 100 })), { now: w.t });
  await runQueue(w.env, { now: () => w.t, get: async () => ({ shortDescription: "Schleich hästar", imageLinks: ["https://a.tradera.net/1", "https://a.tradera.net/2"] }) });
  let started = false;
  const reply = w.reply;
  w.reply = async (b) => {
    if (!started) (started = true), await w.begin(1);
    return reply(b);
  };
  await w.look();
  const read = w.log.filter((x) => x.startsWith("läs")).map((x) => x.slice(4));
  assert.deepEqual(read.map((x) => (x === "bild" ? "min" : "annons")), ["annons", "min", "annons", "annons", "annons"]);
  assert.equal(w.sql("SELECT COUNT(*) AS n FROM image_jobs WHERE status = 'klar'")[0].n, 2);
});

test("Containern värms medan du väljer bilder, men stängs av om du ångrar dig", async () => {
  const w = world();
  assert.equal((await w.api("open")).values.horse, 45);
  assert.equal(w.alarm, false); // att öppna vyn kostar inget
  await w.api("open", { warm: true });
  await w.look();
  assert.deepEqual(w.log, ["start 240", "/refs", "stop"]);
  assert.equal(w.sql("SELECT count FROM usage WHERE api = 'bild_sek'")[0].count, 60);
  // Lite tid kvar i dag: den sparas till riktiga bilder.
  w.env.DB.sqlite.prepare("UPDATE usage SET count = ? WHERE api = 'bild_sek'").run(IMAGE_DAILY_SECONDS - 300);
  w.alarm = false;
  await w.api("open", { warm: true });
  assert.equal(w.alarm, false);
});

test("Dygnstaket är oförändrat: bakgrunden lämnar en reserv och du får besked när allt är slut", async () => {
  const w = world();
  const set = (n) => w.env.DB.sqlite.prepare("INSERT INTO usage (day, api, count) VALUES ('2026-12-25', 'bild_sek', ?1) ON CONFLICT(day, api) DO UPDATE SET count = ?1").run(n);
  await recordPage(w.env.DB, [{ id: 1, shortDescription: "Schleich hästar paket", itemType: "PureBuyItNow", buyItNowPrice: 100 }], { now: w.t });
  await runQueue(w.env, { now: () => w.t, get: async () => ({ shortDescription: "Schleich hästar", imageLinks: ["https://a.tradera.net/1"] }) });
  set(IMAGE_DAILY_SECONDS - IMAGE_MANUAL_RESERVE);
  assert.equal((await w.look()).stopped, "dygnstak");
  const id = await w.begin(1);
  await w.look();
  assert.equal((await w.api("status", { id })).done, true);
  assert.equal(w.log.some((x) => x.includes("tradera")), false); // annonsen fick inte följa med på reserven
  set(IMAGE_DAILY_SECONDS - 50);
  const late = await w.begin(1);
  await w.look();
  assert.match((await w.queue.status(late)).images[0].error, /tid för bildanalys är slut/);
  assert.equal(await w.images(), 0);
  // Då går det att fylla i antalen själv.
  assert.deepEqual((await w.api("status", { id: late })).agent.counts, C(0));
});

test("Bildtjänsten nere: ett försök till, sedan besked. Bilderna raderas ändå", async () => {
  const w = world();
  w.reply = () => { throw new Error("tappade kontakten"); };
  const id = await w.begin(2);
  for (const left of [2, 0]) {
    await assert.rejects(w.look(), /tappade/);
    assert.equal(w.log.at(-1), "stop");
    await w.queue.strike();
    assert.equal(await w.images(), left);
  }
  const { agent } = await w.api("status", { id });
  assert.deepEqual([agent.images, agent.level], [{ read: 0, of: 2 }, null]);
  // En trasig bild stoppar inte de andra.
  let n = 0;
  w.reply = () => { if (!n++) throw Object.assign(new Error("x"), { image: true }); return { counts: S(3), figures: 3 }; };
  const b = await w.begin(2);
  await w.look();
  assert.deepEqual((await w.api("status", { id: b })).agent.images, { read: 1, of: 2 });
});

test("Kvarglömda bilder raderas, och samma bild läses inte två gånger", async () => {
  const w = world();
  const { id } = await w.api("start", { count: 2, mode: "samma" });
  await w.api("image", { id, index: 0, image: JPEG });
  await w.api("image", { id, index: 0, image: JPEG });
  assert.equal(await w.images(), 1);
  await assert.rejects(w.api("image", { id, index: 2, image: JPEG }), /Okänd bild/);
  await assert.rejects(w.api("image", { id, index: 1, image: "data:image/png;base64,AAAA" }), /JPEG/);
  await assert.rejects(w.api("image", { id: "0".repeat(32), index: 0, image: JPEG }), /finns inte/);
  w.t += 61 * 60_000;
  await w.queue.purge();
  assert.equal(await w.images(), 0);
  w.t += 24 * 60 * 60_000;
  await w.queue.purge();
  assert.equal((await w.storage.list()).size, 0);
});

test("Spara: dina antal bredvid systemets, frivilliga bilder, historik och mätning för sig", async () => {
  const w = world();
  const id = await w.begin(1);
  await assert.rejects(w.api("save", { id, ...mine() }), /Vänta/);
  await w.look();
  const { agent } = await w.api("status", { id });
  assert.equal((await w.api("list")).rows.length, 0); // inget sparas utan att du ber om det
  await assert.rejects(w.api("photo", { id, index: 0, image: JPEG }), /Spara värderingen först/);
  const { lot } = await w.api("save", { id, title: "Loppis", ...mine({ counts: C(6, 1, 1, 0), extra_ore: kr(150), extra_note: "Stall" }) });
  assert.deepEqual([lot.agent, lot.mine.counts, lot.mine.estimate.revenue_ore], [agent, C(6, 1, 1, 0), kr(270 + 25 + 75 + 150)]);
  await w.api("photo", { id, index: 0, image: JPEG });
  assert.deepEqual((await w.api("photos", { id })).photos, [JPEG]);
  const l = await w.api("list");
  assert.deepEqual([l.rows[0].title, l.rows[0].photos, l.rows[0].level, l.evaluation.n, l.evaluation.close], ["Loppis", 1, "manuell", 1, 0]);
  // Skild från annonserna: listan, mätningen, prognoserna och notiserna rörs inte.
  assert.equal((await scout(w.env, { v: 2, op: "scout_list", filter: "all" }, w.t)).total, 0);
  assert.equal((await analysis(w.env, { op: "analysis_eval" }, w.t)).evaluation.n, 0);
  for (const t of ["scout_external", "scout_hits", "analysis_jobs", "analysis_forecasts", "scout_outbox"]) assert.equal(w.sql(`SELECT COUNT(*) AS n FROM ${t}`)[0].n, 0, t);
  await assert.rejects(w.api("save", { id, ...mine({ counts: C(1.5) }) }), /heltal/);
  await w.api("delete", { id });
  assert.deepEqual([w.sql("SELECT * FROM quick_lots"), w.sql("SELECT * FROM quick_photos")], [[], []]);
});

test("Köpet kopplas till värderingen, en enda gång", async () => {
  const w = world();
  const id = await w.begin(1);
  await w.look();
  await w.api("status", { id });
  const body = { id, ...mine({ input: { platform: "privat", price_ore: kr(100), shipping_ore: kr(20) } }), purchase: { title: "Parti", price: 100, shipping: 20, fees: 0, item_count: 7, bought_at: "2026-12-24" } };
  await assert.rejects(w.api("buy", { ...body, purchase: { ...body.purchase, price: 9.5 } }), /hela kronor/);
  assert.equal(w.sql("SELECT * FROM purchases").length, 0);
  const got = await Promise.all([w.api("buy", body), w.api("buy", body)]);
  assert.deepEqual(got.map((g) => g.existed).sort(), [false, true]);
  assert.equal(got[0].purchase_id, got[1].purchase_id);
  const [p] = w.sql("SELECT title, source, price, shipping, total_cost, item_count, bought_at, status, legacy FROM purchases");
  assert.deepEqual(p, { title: "Parti", source: "annat", price: 100, shipping: 20, total_cost: 120, item_count: 7, bought_at: "2026-12-24", status: "öppen", legacy: 0 });
  const { lot } = await w.api("get", { id });
  assert.deepEqual([lot.purchase.total_cost, lot.title, lot.agent.counts], [120, "Parti", C(4, 1, 0, 2)]);
  await assert.rejects(w.api("delete", { id }), /kopplad till ett köp/);
});

test("Utkast gallras, sparade värderingar ligger kvar", async () => {
  const w = world();
  const { id } = await w.api("start", { count: 0, mode: "samma" }); // utan bilder
  await w.api("save", { id, ...mine() });
  await w.api("start", { count: 0, mode: "samma" });
  await daily(w.env, w.t + 25 * 3600_000);
  assert.deepEqual(w.sql("SELECT id FROM quick_lots"), [{ id }]);
  await analysis(w.env, { op: "analysis_save", vision: false }, w.t);
  await assert.rejects(w.api("start", { count: 1, mode: "samma" }), /avstängd i Drift/);
  assert.deepEqual(LIB_OPS, SCOUT_OPS);
});
