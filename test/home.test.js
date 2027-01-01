// Hem: försäljningsmål, plan hittills och siffrorna (anonymiserade, syntetiska data).
import { test } from "node:test";
import assert from "node:assert/strict";
import { fakeD1 } from "./helpers/fake-d1.js";
import { books } from "../worker/src/books.js";
import { DEFAULT_2027, diffText, fmtPct, goalsFor, grossText, progress, sthlmParts, validateGoals } from "../public/home-goals.js";

const NOW = "2027-01-18T10:00:00.000Z";
const sp = (t) => String(t).replace(/\s/g, " ");

test("Kontrollfall 18 januari 2027: 81 %, 4,85 %, +1 366 kr, bruttovinst 3 395 kr", () => {
  const g = goalsFor(2027, null);
  assert.equal(g.total, 100000);
  assert.ok(g.proposal);
  const p = progress(g, { month: 4850, year: 4850 }, { year: 2027, month: 1, day: 18 });
  assert.equal(sp(fmtPct(p.month.pct)), "81 %");
  assert.equal(sp(fmtPct(p.year.pct)), "4,85 %");
  assert.equal(sp(diffText(p.month.diff)), "1 366 kr före plan");
  assert.equal(Math.round(p.year.diff), 1366, "årsplanen i januari är månadsplanen");
  assert.ok(Math.abs(p.month.marker - 18 / 31) < 1e-9);
  assert.deepEqual(grossText({ revenue: 4850, units: 10, cost: 1455, cost_known_units: 10 }), { value: 3395, cover: null });
});

test("Plan: efter plan, i fas, överträffat mål klipps vid 100 % men procenten behålls, årsskifte", () => {
  const g = goalsFor(2027, null);
  assert.equal(sp(diffText(progress(g, { month: 3000, year: 3000 }, { year: 2027, month: 1, day: 18 }).month.diff)), "484 kr efter plan");
  assert.equal(diffText(6000 * 18 / 31 - 6000 * 18 / 31 + 0.4), "I fas");
  const over = progress(g, { month: 9000, year: 20000 }, { year: 2027, month: 3, day: 31 });
  assert.equal(over.month.bar, 1);
  assert.equal(sp(fmtPct(over.month.pct)), "129 %");
  assert.equal(over.year.plan, 6000 + 6000 + 7000, "årsplan = tidigare månader + månadsplan");
  // Före 2027 finns inget mål: utfallet visas utan jämförelse.
  const y26 = progress(goalsFor(2026, null), { month: 500, year: 12000 }, { year: 2026, month: 12, day: 31 });
  assert.deepEqual(y26, { month: { actual: 500 }, year: { actual: 12000 } });
  // Nollställt månadsmål döljer jämförelsen för månaden.
  const zero = goalsFor(2027, { months: [0, ...DEFAULT_2027.slice(1)] });
  assert.equal(progress(zero, { month: 100, year: 100 }, { year: 2027, month: 1, day: 5 }).month.goal, undefined);
  // Svensk tid: nyårsnatten 23:30 UTC är redan 1 januari i Stockholm.
  assert.deepEqual(sthlmParts(new Date("2026-12-31T23:30:00Z")), { year: 2027, month: 1, day: 1 });
});

test("Validering: månaderna ska summera till årsmålet; okänd kostnad visas som täckning", () => {
  assert.equal(validateGoals(DEFAULT_2027, 100000), null);
  assert.match(validateGoals([...DEFAULT_2027.slice(0, 11), 15000], 100000), /summerar till 99\s000 kr/);
  assert.match(validateGoals([1, 2], 3), /varje månad/);
  assert.deepEqual(grossText({ revenue: 5000, units: 61, cost: 900, cost_known_units: 35 }), { value: null, cover: "Kostnad känd för 35 av 61" });
  assert.deepEqual(grossText({ revenue: 100, units: 1, cost: 100, cost_known_units: 1 }), { value: 0, cover: null }, "verkligt nollresultat är 0 kr");
});

test("books home: månad och år, enheter och unika ordrar, privata och frakt räknas inte, kostnad per såld vara", async () => {
  const db = fakeD1();
  const x = (sql, ...a) => db.sqlite.prepare(sql).run(...a);
  // Tradera: en order med två annonser (2 enheter, 1 order), en privat, en i december.
  x("INSERT INTO own_sales (order_id, item_id, title, quantity, unit_price, shipping_cost, created_at, paid_at) VALUES (10, 'a', 'Häst', 1, 300, 59, '2027-01-05T10:00:00', '2027-01-05T10:00:00')");
  x("INSERT INTO own_sales (order_id, item_id, title, quantity, unit_price, shipping_cost, created_at, paid_at) VALUES (10, 'b', 'Föl', 1, 150, 59, '2027-01-05T10:00:00', '2027-01-05T10:00:00')");
  x("INSERT INTO own_sales (order_id, item_id, title, quantity, unit_price, created_at, private) VALUES (11, 'c', 'Privat', 1, 999, '2027-01-06T10:00:00', 1)");
  x("INSERT INTO own_sales (order_id, item_id, title, quantity, unit_price, created_at) VALUES (9, 'd', 'Gammal', 1, 200, '2026-12-20T10:00:00')");
  x("INSERT INTO sales (created_at, sold_at, platform, title, price, item_count) VALUES (?1, '2027-01-10', 'vinted', 'Ryttare', 100, 1)", NOW);
  const r = await books(db, { op: "home", year: 2027, month: 1 }, NOW);
  assert.deepEqual([r.month_totals.revenue, r.month_totals.units, r.month_totals.orders], [550, 3, 2]);
  assert.equal(r.year_totals.revenue, 550);
  assert.equal(r.month_totals.cost_known_units, 0, "ingen försäljning kopplad till lagret: kostnaden okänd");
  assert.deepEqual(r.recent.map((s) => s.title), ["Ryttare", "Häst", "Föl"], "nyast först, högst tre");
  assert.equal(r.goal, null, "inget sparat mål: startförslaget lagras inte");
  // Spara mål; validering mot årsmålet.
  await assert.rejects(books(db, { op: "goal_save", year: 2027, months: DEFAULT_2027.map((v, i) => (i ? v : 0)), total: 100000 }, NOW), /summerar inte/);
  await books(db, { op: "goal_save", year: 2027, months: DEFAULT_2027, total: 100000 }, NOW);
  assert.deepEqual((await books(db, { op: "home", year: 2027, month: 1 }, NOW)).goal.months, DEFAULT_2027);
  // Tidigt i januari utan försäljning: senaste försäljningar hämtas från förra året.
  const db2 = fakeD1();
  db2.sqlite.prepare("INSERT INTO own_sales (order_id, item_id, title, quantity, unit_price, created_at) VALUES (9, 'd', 'Gammal', 1, 200, '2026-12-20T10:00:00')").run();
  const r2 = await books(db2, { op: "home", year: 2027, month: 1 }, NOW);
  assert.deepEqual([r2.month_totals.revenue, r2.recent.length, r2.recent[0].title], [0, 1, "Gammal"]);
});

test("Hem: uppgifter i prioritetsordning, samma arbete en gång och ikapp-regeln", async () => {
  const { buildTasks, caughtUp } = await import("../public/home.js");
  // Packorder syns fast annonsköerna är tomma.
  let t = buildTasks({ lager: { to_pack: 2 }, listings: { ready: 0, approved: 0 }, unsent: 0, photoBoxes: [] });
  assert.deepEqual(t.map((x) => x.key), ["pack"]);
  assert.match(t[0].text, /Packa 2 ordrar/);
  // Synkfel först, sedan risk, packa, omatchade, foto, utgångna, granska, exportera, skicka.
  t = buildTasks({
    sync: { error: "Tradera-kontot är utloggat" },
    lager: { risk: 1, to_pack: 1, unmatched: 3, expired: 116, large_waiting: 4 },
    listings: { ready: 4, approved: 2 },
    unsent: 2,
    photoBoxes: [{ location: "A3" }, { location: "B1" }],
  });
  assert.deepEqual(t.map((x) => x.key), ["sync", "risk", "pack", "unmatched", "photo", "expired", "review", "approved", "send"]);
  assert.deepEqual([t[5].text, t[5].go], ["Lägg ut 116 utgångna annonser igen", "lager:items:utgangna"]);
  assert.equal(t[0].go, "ops");
  // A3 i Fortsätt räknas inte i fotokön; utkastet i Fortsätt räknas inte i Skicka.
  t = buildTasks({ photoBoxes: [{ location: "A3" }, { location: "B1" }], unsent: 1, resume: { kind: "photo", box: "A3" } });
  assert.deepEqual(t.map((x) => [x.key, x.n]), [["photo", 1], ["send", 1]]);
  assert.match(t.find((x) => x.key === "photo").text, /\(B1\)/);
  t = buildTasks({ unsent: 1, resume: { kind: "draft", id: "G1" } });
  assert.equal(t.length, 0);
  // Inaktuella ordrar och misslyckad hämtning visas som uppgift.
  t = buildTasks({ sync: { stale: "2 dagar sedan" }, failed: ["lagret"] });
  assert.deepEqual(t.map((x) => x.key), ["fail:lagret", "stale"]);
  // Ikapp bara när allt svarat, inga uppgifter och inget pågående.
  assert.equal(caughtUp([], null, true), true);
  assert.equal(caughtUp([], null, false), false);
  assert.equal(caughtUp([], { kind: "photo", box: "A3" }, true), false);
  assert.equal(caughtUp([{ key: "pack" }], null, true), false);
});
