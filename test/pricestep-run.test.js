import assert from "node:assert/strict";
import test from "node:test";
import { applyChanges, dailyRun, reconcile, simulate, undoChange } from "../lib/pricestep-run.js";
import { pricestep } from "../worker/src/pricestep.js";
import { fakeD1 } from "./helpers/fake-d1.js";

const DAY = 86400000;
const NOW = Date.parse("2027-02-10T07:00:00Z");
const iso = (ms) => new Date(ms).toISOString();

// Låtsad Tradera: fastprisannonser i minnet. PUT ändrar priset; failPut styr fel och timeout.
function fakeTradera(items) {
  const store = new Map(items.map((i) => [String(i.id), { ...i }]));
  const calls = [];
  const opts = { failPut: null };
  const fetchImpl = async (url, init = {}) => {
    const u = new URL(url);
    const body = init.body ? JSON.parse(init.body) : null;
    const method = init.method ?? "GET";
    calls.push([method, u.pathname, body]);
    const reply = (data, status = 200) => new Response(JSON.stringify(data), { status });
    let m;
    if (u.pathname === "/v4/listings/seller-items") return reply([...store.values()]);
    if ((m = u.pathname.match(/^\/v4\/listings\/items\/(\d+)$/))) return reply(store.get(m[1]));
    if ((m = u.pathname.match(/^\/v4\/listings\/items\/(\d+)\/price$/))) {
      if (opts.failPut === "timeout-after") {
        store.get(m[1]).buyItNowPrice = body.binPrice; // gick igenom men svaret kom aldrig
        throw new Error("The operation was aborted due to timeout");
      }
      if (opts.failPut === "timeout") throw new Error("The operation was aborted due to timeout");
      store.get(m[1]).buyItNowPrice = body.binPrice;
      return reply({ isSuccessful: true });
    }
    return reply({ title: "okänd" }, 404);
  };
  const writes = () => calls.filter(([meth]) => meth !== "GET");
  return { store, calls, fetchImpl, opts, writes };
}

const listing = (id, price, startMs, o = {}) => ({ id, itemType: 3, shortDescription: "Schleich häst 13811", buyItNowPrice: price, openingBid: 0, totalBids: 0, startDate: iso(startMs), endDate: iso(startMs + 30 * DAY), status: { ended: false }, ...o });

async function setup({ start = NOW - 29.5 * DAY, cost = 2500 } = {}) {
  const db = fakeD1();
  const t = iso(NOW);
  db.sqlite.exec(`INSERT INTO purchases (id, title, created_at) VALUES (1, 'Parti', '${t}');`);
  db.sqlite.prepare("INSERT INTO inventory_items (id, seq, purchase_id, title, status, grp, cost_ore, cost_source, received_at, created_at, updated_at) VALUES ('S1', 1, 1, 'Schleich häst 13811', 'i_lager', 'standard', ?1, 'fördelad', ?2, ?2, ?2)").run(cost, t);
  db.sqlite.prepare("INSERT INTO inv_listings (id, channel, external_id, title, status, created_at, updated_at) VALUES (1, 'tradera', '9001', 'Schleich häst 13811', 'aktiv', ?1, ?1)").run(t);
  db.sqlite.prepare("INSERT INTO inv_listing_items (listing_id, item_id, added_at) VALUES (1, 'S1', ?1)").run(t);
  db.sqlite.prepare("INSERT INTO ps_base (item_id, start_price_ore, start_source, last_price_ore, last_step, created_at, updated_at) VALUES ('S1', 7900, 'granskad', 7100, 1, ?1, ?1)").run(t);
  const tr = fakeTradera([listing(9001, 71, start)]);
  const ps = (body) => pricestep(db, body, iso(NOW));
  const deps = { ps, fetchImpl: tr.fetchImpl, now: NOW, own: async () => ({ auth: { token: "x", user_id: 1 } }), campaignsDb: async () => ({ changes: [] }) };
  await ps({ op: "settings_save", settings: { rules: { standard: { enabled: true } } } });
  return { db, tr, ps, deps };
}
const live = (deps) => ps(deps)({ op: "settings_save", settings: { mode: "approve", paused: false } });
const ps = (deps) => deps.ps;

test("Simulering: förslag dag 30 från startpris 79 → 63 kr och noll skrivningar till Tradera", async () => {
  const { tr, deps, db } = await setup();
  const r = await simulate(deps);
  assert.equal(r.writes, 0);
  assert.equal(tr.writes().length, 0);
  assert.equal(r.summary.proposals, 1);
  const row = db.sqlite.prepare("SELECT * FROM ps_changes WHERE run_id = ?").get(r.run_id);
  assert.deepEqual([row.status, row.before_ore, row.after_ore, row.step, row.days], ["förslag", 7100, 6300, 2, 30]);
  // Annonsperioden registreras för budgeten.
  assert.equal(db.sqlite.prepare("SELECT COUNT(*) AS n FROM ps_periods").get().n, 1);
  // I simuleringsläget vägrar godkännandet att skriva.
  await assert.rejects(applyChanges([row.id], deps), /Simuleringsläge/);
  assert.equal(tr.writes().length, 0);
  // Dagliga körningen i simulering skriver inte heller.
  await dailyRun(deps);
  assert.equal(tr.writes().length, 0);
});

test("Godkänn: en bekräftad sänkning per steg även vid dubbla och parallella jobb", async () => {
  const { tr, deps, db } = await setup();
  await live(deps);
  const a = await simulate(deps, "approve");
  const b = await simulate(deps, "approve");
  const ida = db.sqlite.prepare("SELECT id FROM ps_changes WHERE run_id = ?").get(a.run_id).id;
  const idb = db.sqlite.prepare("SELECT id FROM ps_changes WHERE run_id = ?").get(b.run_id).id;
  const [ra, rb] = await Promise.all([applyChanges([ida], deps), applyChanges([idb], deps)]);
  const statuses = [...ra.results, ...rb.results].map((r) => r.status).sort();
  assert.deepEqual(statuses, ["avbruten", "bekräftad"]);
  assert.equal(tr.writes().length, 1);
  assert.equal(tr.store.get("9001").buyItNowPrice, 63);
  // Samma förslag igen: låst.
  const again = await applyChanges([ida], deps);
  assert.equal(again.results[0].status, "avbruten");
  assert.equal(tr.writes().length, 1);
  const base = db.sqlite.prepare("SELECT last_price_ore, last_step FROM ps_base WHERE item_id = 'S1'").get();
  assert.deepEqual([base.last_price_ore, base.last_step], [6300, 2]);
  // En ren prisändring är ingen ny annonsperiod (förbrukar ingen start).
  assert.equal(db.sqlite.prepare("SELECT COUNT(*) AS n FROM ps_periods").get().n, 1);
  // Prisjobbet avslutar, publicerar eller startar aldrig om: bara PUT på /price.
  assert.ok(tr.writes().every(([m, p]) => m === "PUT" && /\/price$/.test(p)));
});

test("Timeout: osäkert utfall stäms av innan något skickas igen", async () => {
  const { tr, deps, db } = await setup();
  await live(deps);
  const r = await simulate(deps, "approve");
  const id = db.sqlite.prepare("SELECT id FROM ps_changes WHERE run_id = ?").get(r.run_id).id;
  tr.opts.failPut = "timeout-after";
  const res = await applyChanges([id], deps);
  assert.equal(res.results[0].status, "osäker");
  // Ny körning och nytt godkännande medan utfallet är okänt: låset stoppar en andra skrivning.
  tr.opts.failPut = null;
  const r2 = await simulate(deps, "approve");
  const id2 = db.sqlite.prepare("SELECT id, status, reason FROM ps_changes WHERE run_id = ?").get(r2.run_id);
  // Livepriset är nu 63 men senast kända är 71: förslaget hoppas över som avvikande pris.
  assert.equal(id2.status, "hoppad");
  const rec = await reconcile(deps);
  assert.equal(rec.results[0].status, "bekräftad");
  assert.equal(tr.writes().length, 1);
  assert.equal(db.sqlite.prepare("SELECT last_price_ore FROM ps_base WHERE item_id = 'S1'").get().last_price_ore, 6300);
});

test("Stopp före skrivning: Vinted-försäljning efter förhandsgranskning och manuellt ändrat pris", async () => {
  const { tr, deps, db } = await setup();
  await live(deps);
  const r = await simulate(deps, "approve");
  const id = db.sqlite.prepare("SELECT id FROM ps_changes WHERE run_id = ?").get(r.run_id).id;
  const t = iso(NOW);
  db.sqlite.prepare("INSERT INTO inv_orders (id, channel, status, created_at, updated_at) VALUES (5, 'vinted', 'reserverad', ?1, ?1)").run(t);
  db.sqlite.prepare("INSERT INTO inv_order_lines (id, order_id, title) VALUES (5, 5, 'Häst')").run();
  db.sqlite.prepare("INSERT INTO inv_order_line_items (line_id, item_id) VALUES (5, 'S1')").run();
  const res = await applyChanges([id], deps);
  assert.equal(res.results[0].status, "avbruten");
  assert.match(res.results[0].reason, /Vinted/);
  assert.equal(tr.writes().length, 0);

  const s2 = await setup();
  await live(s2.deps);
  const r2 = await simulate(s2.deps, "approve");
  const id2 = s2.db.sqlite.prepare("SELECT id FROM ps_changes WHERE run_id = ?").get(r2.run_id).id;
  s2.tr.store.get("9001").buyItNowPrice = 69; // manuellt ändrat på Tradera
  const res2 = await applyChanges([id2], s2.deps);
  assert.match(res2.results[0].reason, /avviker/);
  assert.equal(s2.tr.writes().length, 0);
});

test("Okänd kostnad och utgången annons stoppar med begriplig orsak", async () => {
  const { deps, db } = await setup({ cost: null });
  const r = await simulate(deps);
  assert.match(db.sqlite.prepare("SELECT reason FROM ps_changes WHERE run_id = ?").get(r.run_id).reason, /Kostnad saknas/);
  const s2 = await setup({ start: NOW - 31 * DAY }); // sluttid passerad (30 dagars fastpris)
  const r2 = await simulate(s2.deps);
  assert.match(s2.db.sqlite.prepare("SELECT reason FROM ps_changes WHERE run_id = ?").get(r2.run_id).reason, /avslutats/);
});

test("Ångra: bara om priset är prisjobbets; därefter pausas regeln för exemplaret", async () => {
  const { tr, deps, db } = await setup();
  await live(deps);
  const r = await simulate(deps, "approve");
  const id = db.sqlite.prepare("SELECT id FROM ps_changes WHERE run_id = ?").get(r.run_id).id;
  await applyChanges([id], deps);
  tr.store.get("9001").buyItNowPrice = 59; // senare manuell ändring
  const u1 = await undoChange(id, deps);
  assert.equal(u1.status, "rördes inte");
  tr.store.get("9001").buyItNowPrice = 63;
  const u2 = await undoChange(id, deps);
  assert.equal(u2.status, "ångrad");
  assert.equal(tr.store.get("9001").buyItNowPrice, 71);
  const base = db.sqlite.prepare("SELECT paused_at, last_price_ore FROM ps_base WHERE item_id = 'S1'").get();
  assert.ok(base.paused_at);
  assert.equal(base.last_price_ore, 7100);
  // Nästa körning upprepar inte sänkningen.
  const r3 = await simulate(deps, "approve");
  assert.match(db.sqlite.prepare("SELECT reason FROM ps_changes WHERE run_id = ?").get(r3.run_id).reason, /Pausad/);
});

test("Omstart: ny annonsperiod i budgeten, startpris och aktiv tid bevaras", async () => {
  const { tr, deps, db, ps: p } = await setup({ start: NOW - 20 * DAY });
  await simulate(deps);
  // Annonsen avslutas och startas om manuellt som 9002 (kopplad till samma exemplar).
  db.sqlite.prepare("UPDATE ps_periods SET ended = 1, end_at = ?1 WHERE period_id = '9001'").run(iso(NOW - 2 * DAY));
  db.sqlite.prepare("INSERT INTO inv_listings (id, channel, external_id, title, status, created_at, updated_at) VALUES (2, 'tradera', '9002', 'Schleich häst 13811', 'aktiv', ?1, ?1)").run(iso(NOW));
  db.sqlite.prepare("INSERT INTO inv_listing_items (listing_id, item_id, added_at) VALUES (2, 'S1', ?1)").run(iso(NOW));
  tr.store.delete("9001");
  tr.store.set("9002", listing(9002, 71, NOW - 1 * DAY));
  const r = await simulate(deps);
  const per = db.sqlite.prepare("SELECT period_id, kind FROM ps_periods ORDER BY period_id").all();
  assert.deepEqual(per.map((x) => [x.period_id, x.kind]), [["9001", "ny"], ["9002", "omstart"]]);
  const row = db.sqlite.prepare("SELECT days, start_price_ore FROM ps_changes WHERE run_id = ?").get(r.run_id);
  assert.equal(row.days, 20); // 18 dagar i första perioden + 1 dag i omstarten, plus ett
  assert.equal(row.start_price_ore, 7900);
  const b = await p({ op: "budget", month: "2027-02" });
  assert.equal(b.used, 1); // bara omstarten startade i februari
});

test("Budget: atomisk reservation vid 499, omstartsspärr vid 450 och månadsskifte i svensk tid", async () => {
  const db = fakeD1();
  const p = (body, now = "2027-03-10T10:00:00Z") => pricestep(db, body, now);
  const ins = db.sqlite.prepare("INSERT INTO ps_periods (period_id, start_at, kind, source, month, seen_at) VALUES (?1, ?2, 'ny', 'tradera_aktiv', ?3, ?2)");
  for (let i = 0; i < 499; i++) ins.run(`P${i}`, "2027-03-05T10:00:00Z", "2027-03");
  const two = await Promise.all([p({ op: "reserve", month: "2027-03", kind: "ny", key: "a" }), p({ op: "reserve", month: "2027-03", kind: "ny", key: "b" })]);
  assert.equal(two.filter((r) => r.reserved).length, 1);
  const b = await p({ op: "budget", month: "2027-03" });
  assert.deepEqual([b.used, b.planned, b.available, b.level], [499, 1, 0, "block_all"]);
  // Släppt reservation frigör utrymme.
  await p({ op: "release", key: two.find((r) => r.reserved).key });
  assert.equal((await p({ op: "budget", month: "2027-03" })).available, 1);
  // Omstarter spärras från 450.
  const db2 = fakeD1();
  const ins2 = db2.sqlite.prepare("INSERT INTO ps_periods (period_id, start_at, kind, source, month, seen_at) VALUES (?1, ?2, 'ny', 'tradera_aktiv', ?3, ?2)");
  for (let i = 0; i < 449; i++) ins2.run(`P${i}`, "2027-03-05T10:00:00Z", "2027-03");
  const q = (body) => pricestep(db2, body, "2027-03-10T10:00:00Z");
  assert.equal((await q({ op: "reserve", month: "2027-03", kind: "omstart", key: "o1" })).reserved, true);
  assert.equal((await q({ op: "reserve", month: "2027-03", kind: "omstart", key: "o2" })).reserved, false);
  assert.equal((await q({ op: "reserve", month: "2027-03", kind: "ny", key: "n1" })).reserved, true);
  // 31 jan 23:30 UTC = 1 feb 00:30 i Stockholm: räknas i februari.
  const db3 = fakeD1();
  await pricestep(db3, { op: "observe", listings: [{ id: "1", start: "2027-01-31T23:30:00Z", type: 3, price: 50 }] }, "2027-02-01T08:00:00Z");
  assert.equal(db3.sqlite.prepare("SELECT month FROM ps_periods").get().month, "2027-02");
});

test("Inställningar: automatiskt läge kräver verifiering, stegen valideras och regelversionen ökar", async () => {
  const db = fakeD1();
  const p = (body) => pricestep(db, body, "2027-03-10T10:00:00Z");
  const s0 = (await p({ op: "settings_get" })).settings;
  assert.equal(s0.mode, "sim");
  assert.equal(s0.paused, true);
  await assert.rejects(p({ op: "settings_save", settings: { mode: "auto" } }), /verifierat/);
  await assert.rejects(p({ op: "settings_save", settings: { rules: { standard: { steps: [{ from: 5, pct: 0 }] } } } }), /dag 1/);
  const s1 = (await p({ op: "settings_save", settings: { rules: { ryttare: { enabled: true }, standard: { enabled: true } } } })).settings;
  assert.equal(s1.rules.ryttare.enabled, false, "manuella grupper kan inte slås på för automatik");
  assert.equal(s1.rules.standard.enabled, true);
  assert.equal(s1.rule_version, 1);
  assert.equal((await p({ op: "settings_save", settings: { min_tb_ore: 2000 } })).settings.rule_version, 2);
});
