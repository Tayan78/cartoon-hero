// Räkna med Gemini på annonskortet: spärrar, tak, en analys per annons och facit. Inget anrop lämnar datorn.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { fakeD1 } from "./helpers/fake-d1.js";
import { adGemini, allowedImage, cleanImage } from "../lib/adgemini.js";
import { imageBase64 } from "../lib/ads.js";
import { assess } from "../lib/external/assess.js";
import { countLots } from "../lib/lotcount.js";
import { reserveFor } from "../lib/lotgemini.js";
import { quickGemini } from "../lib/quickgemini.js";
import { analysis } from "../worker/src/analysis.js";
import { dropDrafts } from "../worker/src/gemini.js";
import { recordPage, scout } from "../worker/src/scout.js";

const seg = (marker, text) => Buffer.concat([Buffer.from([0xff, marker, 0, text.length + 2]), Buffer.from(text)]);
const jpeg = (x = "") => Buffer.concat([Buffer.from([0xff, 0xd8]), seg(0xe0, "JFIF"), seg(0xe1, "Exif-hemlig"), seg(0xfe, "kommentar"), seg(0xda, "s"), Buffer.from(`pixlar${x}`), Buffer.from([0xff, 0xd9])]);
const id = (n) => String(n).padStart(32, "0");
const COUNTS = { horses: 9, foals: 0, riders: 4, people: 0, other: 1 };
const reply = (counts = COUNTS) => ({ candidates: [{ content: { parts: [{ text: JSON.stringify({ counts, confidence: "medium", notes: ["Tydlig bild."], flags: [] }) }] }, finishReason: "STOP" }], usageMetadata: { promptTokenCount: 5000, candidatesTokenCount: 300 }, modelVersion: "gemini-test-001" });

async function world(settings = { gemini: true }) {
  const w = { t: Date.parse("2026-12-27T10:00:00Z"), n: 0, sent: [], fetched: [], google: async () => reply(), item: { imageLinks: ["https://img.tradera.net/1.jpg", "https://img.tradera.net/2.jpg", "https://elak.test/3.jpg"] } };
  w.env = { DB: fakeD1(), LOT_SCOUT: "1" };
  w.sql = (q) => w.env.DB.sqlite.prepare(q).all().map((r) => ({ ...r }));
  w.api = (op, body = {}) => scout(w.env, { op, ...body }, w.t);
  w.deps = {
    call: (b) => scout(w.env, b, w.t), configured: () => true, clock: () => (w.t += 1000),
    get: async (path) => (w.fetched.push(path), w.item), fetchImpl: async (url) => (w.fetched.push(url), new Response(jpeg(url))),
    ask: async (...a) => (w.sent.push(a), w.google(...a)),
  };
  w.count = (key, body = {}) => adGemini({ id: id(++w.n), key, ...body }, w.deps);
  w.set = (x) => analysis(w.env, { op: "analysis_save", ...x }, w.t);
  w.card = async (key) => (await w.api("scout_card", { v: 2, key })).row;
  const title = "Schleich hästar";
  for (const [source, n, image] of [["vinted", 11, "https://images1.vinted.net/t/a.webp"], ["blocket", 12, "https://images.blocketcdn.se/dynamic/480w/item/12/00000000-0000-4000-8000-000000000000"]]) {
    w.env.DB.sqlite.prepare("INSERT INTO scout_external (source, external_id, first_seen, changed_at, origin, tier, title, data) VALUES (?, ?, ?, ?, 'live', 'granska_forst', ?, ?)")
      .run(source, String(n), "2026-12-27T09:00:00.000Z", "2026-12-27T09:00:00.000Z", title, JSON.stringify({ ...assess({ title }), price_ore: 20000, shipping_ore: null, image_url: image }));
  }
  await recordPage(w.env.DB, [{ id: 7, shortDescription: "Schleich 6 hästar", itemType: "PureBuyItNow", buyItNowPrice: 100, endDate: "2026-12-30T20:00:00+01:00" }], w.t);
  if (settings) await w.set(settings);
  return w;
}

test("Ett tryck: annonsens bild, ett anrop, och antal, kostnad och modellversion på kortet", async () => {
  const w = await world();
  await w.count("vinted:11");
  assert.deepEqual([w.sent.length, w.fetched], [1, ["https://images1.vinted.net/t/a.webp"]]);
  const image = w.sent[0][1].contents[0].parts.find((p) => p.inline_data).inline_data;
  const bytes = Buffer.from(image.data, "base64").toString("latin1");
  assert.ok(image.mime_type === "image/jpeg" && /pixlar/.test(bytes) && !/hemlig|kommentar/.test(bytes));
  const r = await w.card("vinted:11");
  assert.deepEqual([r.gemini.counts, r.gemini.model_version, r.gemini.cost_ukr, r.gemini.cost_known, r.gemini.images], [{ horses: 9, foals: 0, riders: 4, people: 0, unknown: 1 }, "gemini-test-001", Math.ceil((5000 * 0.3 + 300 * 2.5) * 11), true, 1]);
  assert.match(r.gate.why[0], /14 figurer enligt Gemini/);
  assert.ok(!JSON.stringify([w.sql("SELECT * FROM gemini_runs"), w.sql("SELECT * FROM quick_lots")]).includes(image.data));
  for (const t of ["analysis_jobs", "image_jobs", "analysis_forecasts", "scout_outbox"]) assert.equal(w.sql(`SELECT COUNT(*) AS n FROM ${t}`)[0].n, 0, t);
});

test("Samma annons räknas aldrig två gånger av misstag", async () => {
  const w = await world();
  let open;
  const gate = new Promise((ok) => (open = ok));
  w.google = async () => (await gate, reply());
  const twice = Promise.allSettled([w.count("blocket:12"), w.count("blocket:12")]);
  await new Promise((ok) => setTimeout(ok, 50));
  open();
  const done = await twice;
  assert.deepEqual([w.sent.length, done.filter((r) => r.status === "rejected").map((r) => /redan analyserad/.test(r.reason.message))], [1, [true]]);
  assert.deepEqual([await w.count("blocket:12"), w.sent.length], [{ existed: true }, 1]);
  assert.match(w.fetched[0], /\/dynamic\/1280w\//); // större än kortets bild
  // Ett utkast som annars gallras efter ett dygn ligger kvar, och ett raderat svar återställs ur bokföringen.
  await dropDrafts(w.env.DB, w.t + 9 * 86_400_000).run();
  assert.ok((await w.card("blocket:12")).gemini);
  w.env.DB.sqlite.exec("DELETE FROM quick_lots");
  assert.deepEqual([await w.count("blocket:12"), w.sent.length, (await w.card("blocket:12")).gemini.counts.horses], [{ existed: true }, 1, 9]);
  // Bara Räkna igen ger ett nytt anrop. Samma bilder har ändå samma svar, så fresh måste nå hela vägen.
  w.google = async () => reply({ ...COUNTS, horses: 8 });
  await w.count("blocket:12", { fresh: true });
  assert.deepEqual([w.sent.length, (await w.card("blocket:12")).gemini.counts.horses], [2, 8]);
  // Misslyckas ett nytt försök gäller det gamla svaret.
  w.google = async () => ({});
  await assert.rejects(w.count("blocket:12", { fresh: true }), /Inga antal/);
  assert.equal((await w.card("blocket:12")).gemini.counts.horses, 8);
});

test("Tradera är av från början: inget hämtas och inget skickas, på någon väg", async () => {
  const w = await world();
  assert.deepEqual((await w.api("quick_open")).gemini.sources, { tradera: false, vinted: true, blocket: true });
  await assert.rejects(w.count("tradera:7"), /avstängt för bilder från Tradera/);
  const quick = (input) => quickGemini({ id: id(++w.n), mode: "samma", input, images: ["data:image/jpeg;base64,QUJD"], confirm: true }, w.deps);
  await assert.rejects(quick({ platform: "tradera" }), /Tradera/);
  await assert.rejects(quick({ platform: "annat", url: "https://www.tradera.com/item/1" }), /Tradera/);
  // Anropas bokföringen direkt gäller annonsens egen källa, inte den som skickas med.
  await assert.rejects(w.api("quick_gemini_reserve", { id: id(90), mode: "samma", count: 1, key: "a".repeat(64), ad: "tradera:7", input: { platform: "blocket" } }), /Tradera/);
  // Annonskön och den gamla bildräkningen.
  for (const url of ["https://img.tradera.net/a.jpg", "https://tradera.com/a.jpg"]) await assert.rejects(imageBase64(url, { fetchImpl: () => assert.fail("hämtades") }), /Tradera/);
  const lots = await countLots([{ id: 1, title: "Schleich paket", images: ["https://img.tradera.net/a.jpg"] }], { store: async () => ({ values: [] }) });
  assert.deepEqual([lots.counted, w.sent.length, w.fetched.length, w.sql("SELECT * FROM gemini_runs").length], [0, 0, 0, 0]);
  await w.set({ gemini_sources: { tradera: true } });
  await w.count("tradera:7");
  assert.deepEqual([w.sent.length, w.fetched], [1, ["/v4/items/7", "https://img.tradera.net/1.jpg", "https://img.tradera.net/2.jpg"]]);
});

test("Gemini anropas bara från de kända filerna, och bilder av partier bara på ett ställe", () => {
  const files = ["lib", "api", "worker/src", "scripts"].flatMap((d) => readdirSync(new URL(`../${d}`, import.meta.url), { recursive: true }).filter((f) => f.endsWith(".js")).map((f) => `${d}/${f}`));
  const users = files.filter((f) => /import \{[^}]*\b(ask|generate|askGemini)\b[^}]*\} from "[^"]*\/gemini\.js"/.test(readFileSync(new URL(`../${f}`, import.meta.url), "utf8")));
  // simple och listing: bilder du själv tar på dina egna varor. quickgemini: spärrarna ovan.
  assert.deepEqual(users.sort(), ["lib/listing.js", "lib/quickgemini.js", "lib/simple.js"]);
  assert.deepEqual(files.filter((f) => readFileSync(new URL(`../${f}`, import.meta.url), "utf8").includes("generativelanguage.googleapis.com")), ["lib/gemini.js"]);
});

test("Brytarna är oberoende: per marknadsplats, huvudbrytaren och den lokala bildanalysen", async () => {
  const w = await world();
  const before = w.sql("SELECT enabled, vision FROM analysis_settings")[0];
  await w.set({ gemini_sources: { vinted: false } });
  await assert.rejects(w.count("vinted:11"), /avstängt för bilder från Vinted/);
  await w.count("blocket:12");
  await w.set({ gemini: false });
  await w.set({ gemini_sources: { vinted: true } });
  await assert.rejects(w.count("vinted:11"), /Gemini är avstängd/);
  assert.deepEqual(w.sql("SELECT enabled, vision FROM analysis_settings")[0], before);
  for (const bad of [{ gemini_sources: { ebay: true } }, { gemini_sources: { tradera: 1 } }, { gemini_sources: { __proto__: null, constructor: true } }]) await assert.rejects(w.set(bad), /marknadsplats|sant eller falskt/);
});

test("Taket går att ställa och håller", async () => {
  const w = await world();
  for (const kr of [0, 501, 1.5, "20"]) await assert.rejects(w.set({ gemini_cap_kr: kr }), /hela kronor/);
  await w.set({ gemini_cap_kr: 1 });
  assert.equal((await w.api("quick_open")).gemini.cap_ukr, 1_000_000);
  w.env.DB.sqlite.prepare("INSERT INTO gemini_runs (id, created_at, month, status, cache_key, mode, images, model, prompt_version, schema_version, reserved_ukr, cost_ukr) VALUES ('x', '2026-12-01', '2026-12', 'klar', '', 'samma', 1, '', 1, 1, 0, ?)").run(1_000_000 - reserveFor(1) + 1);
  await assert.rejects(w.count("vinted:11"), /kostnadstak/);
  assert.deepEqual([w.sent.length, w.fetched.length], [0, 0]);
  await w.set({ gemini_cap_kr: 2 });
  await w.count("vinted:11");
  assert.equal(w.sent.length, 1);
});

test("Facit: dina antal sparas och styr kortet, men Tradera räknas inte i träffsäkerheten", async () => {
  const w = await world({ gemini: true, gemini_sources: { tradera: true } });
  for (const key of ["vinted:11", "tradera:7"]) {
    await w.count(key);
    const { gemini: g } = await w.card(key);
    await w.api("quick_save", { id: g.id, title: "Parti", input: g.input, counts: { horses: 9, foals: 0, riders: 5, people: 0, unknown: 0 }, checked: true });
    const r = await w.card(key);
    assert.deepEqual([r.gemini.mine.riders, r.gemini.counts.riders, /14 figurer enligt dig/.test(r.gate.why[0])], [5, 4, true]);
    await assert.rejects(w.api("quick_photo", { id: g.id, index: 0, image: "data:image/jpeg;base64,QUJD" }), /sparas inte/);
  }
  assert.equal((await w.api("quick_list")).gemini_evaluation.n, 1);
});

test("En bild som saknas stoppar allt, och bara annonsens egna bilder hämtas", async () => {
  const w = await world({ gemini: true, gemini_sources: { tradera: true } });
  w.deps.fetchImpl = async (url) => (url.endsWith("2.jpg") ? new Response("", { status: 404 }) : new Response(jpeg()));
  await assert.rejects(w.count("tradera:7"), /Inget är skickat/);
  w.item = { imageLinks: ["https://elak.test/tradera.com"] };
  await assert.rejects(w.count("tradera:7"), /ingen bild/);
  for (const key of ["vinted:99", "ebay:1", "vinted:x", null]) await assert.rejects(w.count(key), /Annonsen saknas/);
  assert.equal(w.sent.length, 0);
  for (const u of ["http://img.tradera.net/a", "https://img.tradera.net.elak.test/a", "https://x:y@img.tradera.net/a", "file:///etc/passwd"]) assert.equal(allowedImage("tradera", u), false, u);
  assert.equal(allowedImage("vinted", "https://img.tradera.net/a"), false);
});

test("Kamerans uppgifter tas bort även ur WebP, och annat än bilder nekas", () => {
  const chunk = (name, body) => { const h = Buffer.alloc(8); h.write(name, "latin1"); h.writeUInt32LE(body.length, 4); return Buffer.concat([h, body, Buffer.alloc(body.length & 1)]); };
  const body = Buffer.concat([chunk("VP8X", Buffer.from([0x0c, 0, 0, 0, 0, 0, 0, 0, 0, 0])), chunk("VP8 ", Buffer.from("pixlar!")), chunk("EXIF", Buffer.from("hemlig"))]);
  const head = Buffer.from("RIFF0000WEBP");
  head.writeUInt32LE(body.length + 4, 4);
  const out = cleanImage(Buffer.concat([head, body]));
  assert.equal(out.mime, "image/webp");
  assert.ok(out.data.includes("pixlar!") && !out.data.includes("hemlig") && !out.data.includes("EXIF"));
  assert.deepEqual([out.data.readUInt32LE(4), out.data[20]], [out.data.length - 8, 0]);
  for (const b of ["<html>", "", "GIF89a"]) assert.equal(cleanImage(Buffer.from(b)), null);
});
