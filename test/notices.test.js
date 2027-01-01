// Notiserna från Tradera: reglerna, taken och provläget. Påhittade annonser.
import { test } from "node:test";
import assert from "node:assert/strict";
import { register } from "node:module";
import { classify, classifyText, isKeywordList } from "../lib/lotscout.js";
import { gate, traderaAd } from "../lib/lotgate.js";
import { scoutRow } from "../worker/src/scout.js";
import { isLive, openNotices, runNotices } from "../worker/src/notices.js";

const STUB = new URL("./helpers/cf-workers-stub.mjs", import.meta.url).href;
register("data:text/javascript," + encodeURIComponent(`export async function resolve(s, c, next) { return s === "cloudflare:workers" ? { url: ${JSON.stringify(STUB)}, shortCircuit: true } : next(s, c); }`));

const MIN = 60_000;
const T0 = Date.parse("2027-03-01T09:00:00Z"); // 10.00 svensk tid
let id = 1000;
const ad = (title, kr, seller = 1) => ({ id: id++, shortDescription: title, itemType: "PureBuyItNow", buyItNowPrice: kr, sellerId: seller, endDate: "2027-04-01T00:00:00Z" });
const good = (seller) => ad("Schleich 12 hästar och 4 ryttare", 200, seller); // A
const maybe = (seller) => ad("Schleich hästar", 90, seller); // C
const LIST = "Häst, Schleich, Leksak, Hästar, Figur";
const go = (s, items, now) => runNotices(s, items, { now, appUrl: "https://app.test" });
const outcomes = (s) => s.log.map((r) => r.outcome);

test("Rubriker med bara sökord känns igen, riktiga rubriker gör det inte", () => {
  for (const t of [LIST, "Häst - Schleich, Leksak, Sto, Hästar, 2014", "Häst och hästbox, Schleich, Leksak, Hästar, Figur", "Ryttare, Sadel, Schleich, Häst"]) assert.ok(isKeywordList(t), t);
  for (const t of ["Schleich hästar", "Schleich häst, sadel och ryttare", "Schleich 5 hästar, staket, hinder, hage", "Fina hästar från Schleich, säljs tillsammans, lite slitna i hovarna, hämtas eller skickas", "", null]) assert.ok(!isKeywordList(t), String(t));
});

test("Sökord är inte tecken på parti: annonsen ligger kvar, men högst i C", () => {
  const see = (title, kr) => gate(traderaAd({ ...scoutRow(ad(title, kr)), first_seen: new Date(T0).toISOString() }), { now: T0 });
  const g = see(LIST, 179);
  assert.equal(g.prio, "C");
  assert.match(g.why[0], /bara sökord/);
  assert.doesNotMatch(g.why[0], /plural/);
  assert.equal(see("Schleich hästar", 179).prio, "B"); // som förut
  assert.equal(classify({ shortDescription: LIST }).group, "parti"); // samlas in som förut
  assert.ok(!classifyText(LIST).reasons.includes("sokordslista")); // Vinted och Blocket påverkas inte
});

test("En säljare som lägger ut femtio sökordsannonser ger ingen notis alls", () => {
  const s = openNotices();
  let sent = 0;
  for (let i = 0; i < 10; i++) sent += go(s, Array.from({ length: 5 }, () => ad(LIST, 89)), T0 + i * MIN).messages.length;
  sent += go(s, [], T0 + 10 * 60 * MIN).messages.length; // även dygnsnotisen
  assert.equal(sent, 0);
  assert.equal(s.days["2027-03-01"].sokord, 50);
});

test("Två per säljare, sedan en samlad notis när säljaren är klar", () => {
  const s = openNotices();
  const first = go(s, [good(1), good(1), good(1), good(1), good(2)], T0);
  assert.equal(first.messages.length, 3);
  assert.match(first.messages[0].title, /A · Schleich · Köp nu 200 kr/);
  assert.match(first.messages[0].message, /16 figurer/);
  assert.equal(go(s, [good(1)], T0 + 5 * MIN).messages.length, 0);
  assert.equal(go(s, [], T0 + 14 * MIN).messages.length, 0); // tio minuter från den senaste
  const late = go(s, [], T0 + 15 * MIN).messages;
  assert.deepEqual([late.length, late[0].title], [1, "🔎 3 till från samma säljare"]);
  assert.equal(go(s, [good(1)], T0 + 90 * MIN).messages.length, 0); // bara en samlad per dygn
  assert.equal(go(s, [], T0 + 120 * MIN).messages.length, 0);
  assert.equal(go(s, [good(1)], T0 + 24 * 60 * MIN).messages.length, 1); // nytt dygn
});

test("Samlad notis strax före midnatt tappas inte", () => {
  const s = openNotices();
  const t = Date.parse("2027-03-01T22:55:00Z"); // 23.55
  go(s, [good(1), good(1), good(1)], t);
  assert.deepEqual(go(s, [], t + 10 * MIN).messages.map((m) => m.title), ["🔎 1 till från samma säljare"]);
  assert.ok(go(s, [good(1)], t + 60 * MIN).messages.length <= 1);
});

test("Högst fem i timmen totalt, och resten följer med i dygnsnotisen", () => {
  const s = openNotices();
  const r = go(s, Array.from({ length: 9 }, (_, i) => good(10 + i)), T0);
  assert.equal(r.messages.length, 5);
  assert.deepEqual([s.days["2027-03-01"].timtak, s.digest], [4, 4]);
  assert.equal(go(s, [good(99)], T0 + 59 * MIN).messages.length, 0);
  assert.equal(go(s, [good(98)], T0 + 60 * MIN).messages.length, 1);
});

test("C samlas till en notis per dygn efter klockan 18, och bortsorterat ger aldrig något", () => {
  const s = openNotices();
  assert.equal(go(s, [maybe(1), maybe(2), ad("Schleich 3 hästar", 60, 3)], T0).messages.length, 0);
  assert.deepEqual(outcomes(s), ["samlas", "samlas", "bort"]);
  assert.equal(go(s, [], Date.parse("2027-03-01T16:59:00Z")).messages.length, 0);
  const [m] = go(s, [], Date.parse("2027-03-01T17:00:00Z")).messages;
  assert.deepEqual([m.title, m.click], ["🔎 2 nya att titta på i Inköparen", "https://app.test/#scout"]);
  assert.equal(go(s, [maybe(4)], Date.parse("2027-03-01T19:00:00Z")).messages.length, 0);
  assert.equal(go(s, [], Date.parse("2027-03-02T17:00:00Z")).messages.length, 1);
});

test("Inget nytt ger inget att spara, och historiken växer inte", () => {
  const s = openNotices();
  go(s, [maybe(1)], T0);
  assert.equal(go(s, [], T0 + MIN).changed, false);
  for (let d = 0; d < 30; d++) go(s, Array.from({ length: 10 }, () => maybe(1)), T0 + d * 24 * 60 * MIN);
  assert.ok(Object.keys(s.days).length <= 14 && s.log.length <= 100);
  assert.ok(!JSON.stringify(s).includes("Schleich")); // rubriken sparas aldrig
});

test("Skarpt läge kräver både NOTICE_MODE och ett tak över noll", () => {
  assert.deepEqual([{}, { NOTICE_MODE: "live", SCOUT_MAX_SEK: "0" }, { NOTICE_MODE: "on" }, { NOTICE_MODE: "live", SCOUT_MAX_SEK: "x" }, { NOTICE_MODE: "live" }].map(isLive), [false, false, false, false, true]);
});

// Hela bevakningen: Telegram och ntfy får aldrig ett anrop i provläge.
async function poll(env) {
  const { Watcher } = await import("../worker/src/watcher.js");
  Object.assign(process.env, { TRADERA_APP_ID: "1", TRADERA_APP_KEY: "test" });
  const m = new Map(Object.entries({ initialized: true, order_by: "StartDateDescending", order_check: 2, seen: [], telegram_chat: { id: 1 } }));
  const storage = { get: async (k) => structuredClone(m.get(k)), put: async (k, v) => (typeof k === "object" ? Object.entries(k).forEach(([a, b]) => m.set(a, structuredClone(b))) : m.set(k, structuredClone(v))), delete: async (k) => m.delete(k), getAlarm: async () => null, setAlarm: async () => {} };
  const items = [{ ...good(1), endDate: "2099-01-01T00:00:00Z" }];
  const sent = [];
  const real = globalThis.fetch;
  globalThis.fetch = async (url) => (/telegram|ntfy/.test(String(url)) ? (sent.push(String(url)), Response.json({ ok: true, result: {} })) : Response.json({ items }));
  try {
    const w = new Watcher({ storage }, { LOT_SCOUT: "1", TELEGRAM_BOT_TOKEN: "b", NTFY_TOPIC: "x", ...env });
    await w.poll();
    await w.poll();
    return { sent, status: await w.status() };
  } finally {
    globalThis.fetch = real;
  }
}
test("Bevakningen: provläget loggar men skickar inget, skarpt läge skickar en gång", async () => {
  for (const env of [{}, { SCOUT_MAX_SEK: "0" }, { SCOUT_MAX_SEK: "0", NOTICE_MODE: "live" }]) {
    const { sent, status } = await poll(env);
    assert.equal(sent.length, 0);
    assert.deepEqual([status.notices.live, status.notices.log.map((r) => r.outcome), status.stats.deals], [false, ["direkt"], 0]);
  }
  const live = await poll({ NOTICE_MODE: "live" });
  assert.deepEqual([live.sent.length, live.status.notices.live, live.status.stats.deals], [1, true, 1]);
});
