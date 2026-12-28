// Blocket utan sorteringsval: robots.txt, övergången från den gamla sökningen och uppföljningen.
import { test } from "node:test";
import assert from "node:assert/strict";
import { fakeD1 } from "./helpers/fake-d1.js";
import { SEARCH_URL, readPage } from "../collector/read.js";
import { ageMinutes, isAge } from "../lib/external/age.js";
import { applyRun, emptyState } from "../lib/external/compare.js";
import { toBatches } from "../lib/external/batch.js";
import { externalStatus, ingest } from "../worker/src/external.js";
import { FOLLOW_DAYS } from "../worker/src/followup.js";
import { scout } from "../worker/src/scout.js";
import { BLOCKET_URL, blocketPage } from "./fixtures/external/build.js";

const T0 = Date.parse("2026-12-20T10:00:00Z");
const MIN = 60_000;
const DAY = 86400_000;
let seq = 0;
const ad = (id, o) => ({ id: String(id), title: "Schleich 6 hästar och 2 ryttare", price: "350 kr", ...o });
const read = (cards, t, o) => ({ ...readPage("blocket", { url: BLOCKET_URL, html: blocketPage(cards) }, { run_id: `b${++seq}`, observed_at: new Date(t).toISOString() }, t), ...o });
const OLD = { filter_version: "published-desc-1" };
const LIVE = { mode: "live", alerts: { enabled: true } };

test("robots.txt: Blockets adress har ingen sortering, och ingen annan adress än förut läses", () => {
  const u = new URL(SEARCH_URL.blocket);
  assert.deepEqual([u.pathname, [...u.searchParams]], ["/recommerce/forsale/search", [["q", "schleich"]]]);
  assert.equal(BLOCKET_URL, SEARCH_URL.blocket);
});

test("Ålder på kortet blir minuter, och vaga uppgifter blir okända", () => {
  const now = Date.parse("2027-01-03T12:00:00Z");
  const m = (t) => ageMinutes(t, now);
  assert.deepEqual([m("nyss"), m("4 min"), m("1 tim"), m("en timme"), m("7 tim"), m("1 dag"), m("2 dagar"), m("2 veckor")], [0, 5, 90, 90, 450, 2160, 3600, 25200]);
  assert.deepEqual([m("2 jan"), m("19 dec"), m("1 januari 2026")], [1440, 15 * 1440, 367 * 1440]);
  assert.deepEqual([m("i går"), m("i dag"), m(null), m("Testby"), m("5 januari 2027")], [null, null, null, null, null]);
  assert.deepEqual([isAge("19 dec"), isAge("i går"), isAge("Testby"), isAge(undefined)], [true, true, false, false]);
  const [c] = read([ad(1, { age: "19 dec", area: "Testby" })], now).cards;
  assert.deepEqual([c.age_text, c.area], ["19 dec", "Testby"]);
});

test("Bytet tar vid där den gamla sökningen slutade: nya annonser kommer med, utan notiser", () => {
  const s = applyRun(emptyState(), read([ad(1)], T0, OLD), { ...LIVE, now: T0 }).state;
  let r = applyRun(s, read([ad(3, { age: "9 dagar" }), ad(2), ad(1)], T0 + 3 * MIN), { ...LIVE, now: T0 + 3 * MIN });
  assert.deepEqual([r.baseline, r.gap, r.events.map((e) => e.key).sort(), r.outbox, r.blocked.uppsamlad], [false, false, ["blocket:2", "blocket:3"], [], 2]);
  assert.deepEqual([r.state.rows["blocket:2"].origin, r.state.rows["blocket:2"].seen_age_min, r.state.rows["blocket:1"].first_seen], ["live", 5, new Date(T0).toISOString()]);
  assert.deepEqual(Object.keys(r.state.searches), ["blocket/schleich/published-desc-1", "blocket/schleich/relevance-1"]);
  // Därefter som vanligt: en färsk annons får plinga, en gammal som dyker upp får det inte.
  r = applyRun(r.state, read([ad(5), ad(4, { age: "3 dagar" }), ad(1)], T0 + 6 * MIN), { ...LIVE, now: T0 + 6 * MIN });
  assert.deepEqual([r.outbox.map((o) => o.key), r.blocked], [["blocket:5"], { aldre_annons: 1 }]);
  // En annons som försvinner från sidan och kommer tillbaka är inte ny igen.
  r = applyRun(r.state, read([ad(2), ad(3, { age: "9 dagar" })], T0 + 9 * MIN), { ...LIVE, now: T0 + 9 * MIN });
  assert.deepEqual([r.events, r.changed], [[], []]);
  // Utan tidigare sökning är första läsningen fortfarande en tyst baslinje.
  assert.equal(applyRun(emptyState(), read([ad(1)], T0), { ...LIVE, now: T0 }).baseline, true);
});

test("Uppföljningen: före och efter, relevanta, ålder vid upptäckt och 14 dagar", async () => {
  const env = { DB: fakeD1(), LOT_SCOUT: "1" };
  env.DB.sqlite.exec("UPDATE scout_sources SET mode = 'live' WHERE source = 'blocket'");
  const put = async (r, t) => {
    for (const b of toBatches(r)) await ingest(env, b, t);
  };
  const follow = async (t) => (await externalStatus(env, t, { follow: true })).follow;
  const single = { title: "Schleich häst 13773", price: "60 kr" };
  await put(read([ad(1)], T0, OLD), T0);
  assert.equal(await follow(T0), undefined);
  // Fyra dygn före: fyra nya, varav två relevanta.
  await put(read([ad(2), ad(3), ad(4, single), ad(5, single), ad(1)], T0 + DAY, OLD), T0 + DAY);
  const S = T0 + 4 * DAY;
  await put(read([ad(6, { age: "19 dec" }), ad(2)], S), S);
  let f = await follow(S + 3600_000);
  assert.deepEqual([f.since, f.done, f.takeover, f.before.days, f.before.new_per_day, f.before.relevant_per_day], [new Date(S).toISOString(), false, 1, 4, 1, 0.5]);
  assert.deepEqual([f.after.new, f.after.new_per_day, f.after.median_min], [0, null, null]); // för tidigt för ett snitt
  await put(read([ad(7), ad(8, { age: "2 tim" }), ad(9, { ...single, age: "3 dagar" }), ad(2)], S + DAY, {}), S + DAY);
  await scout(env, { op: "scout_label", v: 2, key: "blocket:8", label: "ointressant" }, S + DAY);
  const usage = JSON.stringify(env.DB.sqlite.prepare("SELECT * FROM usage").all());
  f = await follow(S + 2 * DAY);
  assert.deepEqual([f.after.new, f.after.new_per_day, f.after.relevant, f.after.relevant_per_day], [3, 1.5, 1, 0.5]);
  assert.deepEqual([f.after.median_min, f.after.fresh, f.after.aged], [150, 2, 3]);
  assert.deepEqual(f.days.map((d) => [d.day.slice(8), d.new, d.relevant]), [["24", 0, 0], ["25", 3, 1], ["26", 0, 0]]);
  assert.equal(JSON.stringify(env.DB.sqlite.prepare("SELECT * FROM usage").all()), usage);
  // Efter 14 dagar står resultatet still.
  await put(read([ad(10), ad(2)], S + (FOLLOW_DAYS + 1) * DAY), S + (FOLLOW_DAYS + 1) * DAY);
  f = await follow(S + 40 * DAY);
  assert.deepEqual([f.done, f.after.days, f.after.new, f.days.length], [true, 14, 3, 15]);
  assert.equal((await externalStatus(env, S)).follow, undefined);
});
