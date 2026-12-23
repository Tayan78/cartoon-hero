// Schemalagd läsning av Vinted och Blocket och notiserna (PR 3). Allt nät är fejkat.
import { test } from "node:test";
import assert from "node:assert/strict";
import { fakeD1 } from "./helpers/fake-d1.js";
import { SEARCH_URL } from "../collector/read.js";
import { parseLabel, parseVinted } from "../collector/vinted.js";
import { EXTERNAL_DAILY_MAX, externalStatus } from "../worker/src/external.js";
import { INTERVAL_S, externalTick } from "../worker/src/external-run.js";
import { scout } from "../worker/src/scout.js";
import { blocketPage, vintedPage } from "./fixtures/external/build.js";

const T0 = Date.parse("2026-12-22T18:00:00Z");
const MIN = 60_000;
const base = { id: "11", title: "Schleich häst 13773", price: "60.00", fee: "70.00" };
const lot = { id: "12", title: "Schleich 6 hästar och 2 ryttare", price: "350.00", fee: "370.00" };

// En värld med styrbar klocka, fejkat nät och en transport som bara samlar notiser.
function world({ mode = "live", alerts = true, sources = ["vinted"], ...env } = {}) {
  const w = { t: T0, calls: [], sent: [], env: { DB: fakeD1(), LOT_SCOUT: "1", ...env }, page: { vinted: vintedPage([base]), blocket: blocketPage([{ ...base, price: "60 kr" }]) } };
  w.sql = (q, ...p) => w.env.DB.sqlite.prepare(q).all(...p);
  w.op = (body) => scout(w.env, { v: 2, op: "scout_source", ...body }, w.t);
  for (const s of sources) w.env.DB.sqlite.prepare("UPDATE scout_sources SET mode = ?, alerts = ? WHERE source = ?").run(mode, alerts ? 1 : 0, s);
  w.send = async (m) => (w.sent.push(m), "Telegram");
  w.fetchImpl = async (url, init) => {
    const source = url === SEARCH_URL.vinted ? "vinted" : url === SEARCH_URL.blocket ? "blocket" : assert.fail(`oväntad adress ${url}`);
    w.calls.push({ source, init });
    const p = w.page[source];
    return typeof p === "function" ? p() : new Response(p, { status: 200 });
  };
  w.tick = (min = 6) => ((w.t += min * MIN), externalTick(w.env, { now: () => w.t, fetchImpl: w.fetchImpl, send: (m) => w.send(m), random: () => 0.5 }));
  w.row = (s = "vinted") => ({ ...w.sql("SELECT * FROM scout_sources WHERE source = ?", s)[0] });
  w.outbox = () => w.sql("SELECT status FROM scout_outbox ORDER BY id").map((r) => r.status);
  return w;
}

test("Avstängt från början: inga nätanrop och inga skrivningar", async () => {
  const w = world({ sources: [] });
  for (let i = 0; i < 5; i++) await w.tick(1);
  assert.deepEqual([w.calls.length, w.sql("SELECT * FROM usage").length, w.row().last_at], [0, 0, null]);
});

test("Tyst första gång, sedan en notis för ny träff, och aldrig samma igen", async () => {
  const w = world();
  await w.tick();
  assert.deepEqual([w.calls.length, w.sent.length], [1, 0]);
  w.page.vinted = vintedPage([lot, base]);
  const r = await w.tick();
  assert.deepEqual([r.vinted.new, r.vinted.delivery], [1, { skickad: 1 }]);
  assert.equal(w.sent[0].title, "🔎 Vinted · 350 kr");
  assert.equal(w.sent[0].click, "https://www.vinted.se/items/12");
  await w.tick();
  await w.tick();
  assert.equal(w.sent.length, 1);
  const st = (await externalStatus(w.env, w.t)).sources[1];
  assert.deepEqual([st.last_complete, st.sent, st.stale, st.open], [new Date(w.t).toISOString(), { skickad: 1 }, false, 1]);
});

test("Takten: högst en läsning per intervall, även när två scheman går samtidigt", async () => {
  const w = world();
  for (let i = 0; i < 60; i++) await w.tick(1);
  assert.equal(w.calls.length, 3600 / INTERVAL_S.vinted);
  const before = w.calls.length;
  w.t += 5 * MIN;
  await Promise.all([w.tick(0), w.tick(0), w.tick(0)]);
  assert.equal(w.calls.length, before + 1);
  const { init } = w.calls[0];
  assert.deepEqual([init.redirect, Object.keys(init.headers).some((h) => /cookie|authorization/i.test(h))], ["manual", false]);
});

test("Ett dygn med båda källorna ryms i skrivtaket", async () => {
  const w = world({ sources: ["vinted", "blocket"] });
  for (let i = 0; i < 480; i++) {
    // Ungefär 100 nya annonser per källa och dygn.
    if (i % 5 === 0) {
      w.page.vinted = vintedPage([{ ...base, id: String(2000 + i) }, base]);
      w.page.blocket = blocketPage([{ ...base, price: "60 kr", id: String(2000 + i) }, { ...base, price: "60 kr" }]);
    }
    await w.tick(3);
  }
  const used = Math.max(...w.sql("SELECT count FROM usage WHERE api = 'd1_rows_external'").map((r) => r.count));
  assert.ok(used < EXTERNAL_DAILY_MAX, String(used));
  assert.ok(w.calls.length >= 718, String(w.calls.length));
});

test("403 och verifiering stoppar källan tills den startas, utan att den andra påverkas", async () => {
  const w = world({ sources: ["vinted", "blocket"] });
  await w.tick();
  w.page.vinted = () => new Response("nej", { status: 403 });
  await w.tick();
  assert.equal(w.row().halted, "nekad");
  const n = (s) => w.calls.filter((c) => c.source === s).length;
  const v = n("vinted");
  await w.tick(60);
  await w.tick(60);
  assert.deepEqual([n("vinted"), n("blocket")], [v, 4]);
  assert.deepEqual([(await externalStatus(w.env, w.t)).sources[1].halted, w.sent.length], ["nekad", 0]);
  w.page.vinted = vintedPage([base]);
  await w.op({ source: "vinted", mode: "shadow" });
  await w.tick(1);
  assert.deepEqual([n("vinted"), w.row().halted], [v + 1, null]);
  w.page.vinted = "<h1>Verifiera att du är en människa</h1>";
  await w.tick();
  assert.equal(w.row().halted, "verifiering_eller_inloggning");
});

test("429, omdirigering, nätfel och tom sida: allt längre väntan och baslinjen kvar", async () => {
  const w = world();
  await w.tick();
  const baseline = w.sql("SELECT state FROM scout_search_state")[0].state;
  const searches = (s) => JSON.stringify(JSON.parse(s).searches);
  w.page.vinted = () => new Response("", { status: 429, headers: { "retry-after": "7200" } });
  await w.tick();
  assert.equal(Date.parse(w.row().next_at) - w.t, 7200_000);
  await w.tick(60);
  assert.equal(w.calls.length, 2);
  const waits = [];
  for (const p of [() => new Response("", { status: 302, headers: { location: "https://www.vinted.se/member/login" } }), () => { throw new Error("nätet föll"); }, "<main></main>", () => { throw new DOMException("x", "TimeoutError"); }]) {
    w.page.vinted = p;
    await w.tick(24 * 60);
    waits.push((Date.parse(w.row().next_at) - w.t) / MIN);
  }
  assert.deepEqual([waits, w.calls.length], [[24, 48, 60, 60], 6]);
  assert.equal(searches(w.sql("SELECT state FROM scout_search_state")[0].state), searches(baseline));
  assert.equal((await externalStatus(w.env, w.t)).sources[1].last_error.reason, "timeout");
  // Tillbaka efter långt avbrott: annonsen hamnar i kön men plingar inte.
  w.page.vinted = vintedPage([lot, base]);
  const r = await w.tick(24 * 60);
  assert.deepEqual([r.vinted.new, w.sent.length, w.row().fails], [1, 0, 0]);
});

test("Provläge och avstängda notiser skickar inget, och påslag ger inget i efterhand", async () => {
  const w = world({ mode: "shadow" });
  await w.tick();
  w.page.vinted = vintedPage([lot, base]);
  await w.tick();
  await w.op({ source: "vinted", mode: "live", alerts: false });
  w.page.vinted = vintedPage([{ ...lot, id: "13" }, lot, base]);
  await w.tick();
  await w.op({ source: "vinted", alerts: true });
  await w.tick();
  assert.deepEqual([w.sent.length, w.outbox()], [0, []]);
  w.page.vinted = vintedPage([{ ...lot, id: "14" }, lot, base]);
  await w.tick();
  assert.equal(w.sent.length, 1);
  for (const o of [{ SCOUT_MAX_SEK: "0" }, { LOT_SCOUT: "0" }, { SCOUT_MAX_SEK: "300" }]) {
    const x = world(o);
    await x.tick();
    x.page.vinted = vintedPage([lot, base]);
    await x.tick();
    assert.deepEqual([x.sent.length, x.outbox()], [0, []], JSON.stringify(o));
  }
});

test("Avstängd medan sidan läses: inget sparas och inget skickas", async () => {
  const w = world();
  await w.tick();
  w.page.vinted = async () => (await w.op({ source: "vinted", mode: "off" }), new Response(vintedPage([lot, base])));
  assert.equal((await w.tick()).vinted.skipped, "avstangd");
  assert.deepEqual([w.sent.length, w.sql("SELECT * FROM scout_external").length], [0, 1]);
});

test("Avstängd mellan två notiser, avbrott och nej från Telegram", async () => {
  const w = world();
  await w.tick();
  w.send = async (m) => (w.sent.push(m), await w.op({ source: "vinted", alerts: false }), "Telegram");
  w.page.vinted = vintedPage([lot, { ...lot, id: "13" }, base]);
  await w.tick();
  assert.deepEqual([w.sent.length, w.outbox().sort()], [1, ["skickad", "stoppad"]]);

  const answers = [async () => null, async () => { throw new Error("avbrott"); }];
  for (const [i, want] of [["20", "misslyckad"], ["21", "osaker"]].entries()) {
    const x = world();
    await x.tick();
    let tries = 0;
    x.send = () => (tries++, answers[i]());
    x.page.vinted = vintedPage([{ ...lot, id: want[0] }, base]);
    await x.tick();
    await x.tick();
    assert.deepEqual([x.outbox(), tries], [[want[1]], 1]);
  }
  // Workern dog mitt i ett utskick: osäker leverans, aldrig omsändning. För gammal skickas inte.
  const y = world();
  await y.tick();
  const old = new Date(y.t - 5 * MIN).toISOString();
  const add = (id, status, expires) => y.env.DB.sqlite.prepare("INSERT INTO scout_outbox VALUES (?, 'vinted', ?, ?, ?, ?, '{}')").run(id, status, old, old, expires);
  add("a", "skickas", new Date(y.t + 60 * MIN).toISOString());
  add("b", "vantar", old);
  await y.tick();
  assert.deepEqual([y.outbox(), y.sent.length], [["osaker", "utgangen"], 0]);
});

test("Högst fem notiser per timme och källa, resten syns i kön", async () => {
  const w = world();
  await w.tick();
  w.page.vinted = vintedPage([...Array.from({ length: 9 }, (_, i) => ({ ...lot, id: String(30 + i) })), base]);
  await w.tick();
  const st = (await externalStatus(w.env, w.t)).sources[1];
  assert.deepEqual([w.sent.length, st.open, st.today.blocked.timtak], [5, 9, 4]);
  w.page.vinted = vintedPage([{ ...lot, id: "50" }, base]);
  await w.tick();
  assert.equal(w.sent.length, 5);
});

test("Skrivtaket: sidan läses inte, och trasig databas ger varken notis eller tappad annons", async () => {
  const w = world();
  await w.tick();
  w.page.vinted = vintedPage([lot, base]);
  w.env.DB.sqlite.exec("CREATE TRIGGER stopp BEFORE INSERT ON scout_events BEGIN SELECT RAISE(ABORT, 'nere'); END");
  assert.equal((await w.tick()).vinted.error, "sparades_inte");
  assert.deepEqual([w.sent.length, w.outbox()], [0, []]);
  w.env.DB.sqlite.exec("DROP TRIGGER stopp");
  await w.tick(13);
  assert.equal(w.sent.length, 1);
  w.env.DB.sqlite.exec(`UPDATE usage SET count = ${EXTERNAL_DAILY_MAX} WHERE api = 'd1_rows_external'`);
  const calls = w.calls.length;
  assert.equal((await w.tick()).vinted.skipped, "skrivtak");
  assert.equal(w.calls.length, calls);
});

test("Inställningen avvisar okänd källa och okänt läge, och gamla appar når den inte", async () => {
  const w = world({ sources: [] });
  for (const o of [{ source: "tradera", mode: "live" }, { source: "constructor", mode: "live" }, { source: "vinted", mode: "på" }, { source: "vinted", alerts: "ja" }, { source: "vinted" }]) await assert.rejects(w.op(o), undefined, JSON.stringify(o));
  await assert.rejects(scout(w.env, { op: "scout_source", source: "vinted", mode: "live" }), /Uppdatera/);
  assert.equal(w.row().mode, "off");
});

test("Vinteds svenska sida: etiketten 'varumärke', dolda kommatecken och stora skript", () => {
  const label = "Schleich häst, 2 st, varumärke: Schleich, skick: Mycket bra, storlek: 4 år / 104 cm, 60.00 kr, 70.50 kr";
  assert.deepEqual(parseLabel(label), { lang: "sv", title: "Schleich häst, 2 st", brand: "Schleich", condition: "Mycket bra", price_ore: 6000, incl_fee_ore: 7050 });
  const html = vintedPage([{ id: "61", title: "x", label }]).replace("</body>", `<script>var a = '<div data-testid="grid-item"></div>';${"x".repeat(1e6)}</script></body>`);
  assert.deepEqual([parseVinted(html).cards.length, parseVinted(html).cards[0].price_ore], [1, 6000]);
});

test("Traderas skrivningar stoppar inte Vinted, och fullt tak syns i Drift", async () => {
  const w = world();
  const use = (api, n) => w.env.DB.sqlite.prepare("INSERT INTO usage (day, api, count) VALUES ('2026-12-22', ?, ?)").run(api, n);
  use("d1_rows_scout", 127_477);
  use("d1_rows", 170_144);
  await w.tick();
  let st = await externalStatus(w.env, w.t);
  assert.deepEqual([w.calls.length, st.sources[1].rows, st.budget.full, st.sources[1].unfinished], [1, 1, false, false]);
  w.env.DB.sqlite.exec("UPDATE usage SET count = 1000000 WHERE api = 'd1_rows'");
  await w.tick();
  st = await externalStatus(w.env, w.t + 3 * MIN);
  assert.deepEqual([w.calls.length, st.budget.full, st.sources[1].unfinished], [1, true, false]);
});

test("En läsning som dör mitt i syns som avbruten och aldrig som klar", async () => {
  const w = world();
  await w.tick();
  const done = new Date(w.t).toISOString();
  w.page.vinted = () => new Promise(() => {}); // workern stängs av: inget efter hämtningen körs
  w.tick();
  for (let i = 0; w.calls.length < 2 && i < 100; i++) await new Promise((r) => setTimeout(r, 1));
  const at = async (ms) => (await externalStatus(w.env, w.t + ms)).sources[1];
  assert.equal((await at(30_000)).unfinished, false);
  const st = await at(3 * MIN);
  assert.deepEqual([st.unfinished, st.last_complete], [true, done]);
  w.page.vinted = vintedPage([base]);
  await w.tick();
  assert.deepEqual([(await at(3 * MIN)).unfinished, w.row().fails], [false, 0]);
});

test("Pristaket: Blocket plingar upp till 1 500 kr, Vinted till 500, och 0 stänger av båda", async () => {
  const sent = async (env, source, price) => {
    const w = world({ sources: [source], ...env });
    await w.tick();
    w.page.vinted = vintedPage([{ ...lot, price: `${price}.00`, fee: `${price + 20}.00` }, base]);
    w.page.blocket = blocketPage([{ ...lot, price: `${price} kr` }, { ...base, price: "60 kr" }]);
    await w.tick();
    return w.sent.length;
  };
  assert.deepEqual([await sent({}, "blocket", 1500), await sent({}, "blocket", 1501), await sent({}, "vinted", 500), await sent({}, "vinted", 501)], [1, 0, 1, 0]);
  assert.deepEqual([await sent({ SCOUT_MAX_SEK: "300" }, "blocket", 1500), await sent({ SCOUT_MAX_SEK: "300" }, "vinted", 350)], [1, 0]);
  assert.deepEqual([await sent({ SCOUT_MAX_SEK: "0" }, "blocket", 350), await sent({ SCOUT_MAX_SEK: "0" }, "vinted", 350)], [0, 0]);
});
