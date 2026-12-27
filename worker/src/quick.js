// Snabbvärdera i Inköparen (docs/SNABBVARDERA.md): värdera ett parti från egna bilder.
// Bilderna går direkt till bildtjänsten (worker-bild/) och passerar aldrig databasen, om du inte väljer
// att spara dem. Värderingarna ligger för sig: de blir aldrig annonser i bevakningen och ger aldrig notiser.
import { MAX_QUICK_IMAGES, MODES, assess, evaluateQuick, readInput, readMine } from "../../lib/quicklot.js";
import { ANALYSIS_VERSION } from "../../lib/lotvalue.js";
import { VISION_VERSION } from "../../lib/lotvision.js";
import { quickValue } from "../../public/lotcalc.js";
import { adSource, assessGemini, mayAnalyse } from "../../lib/lotgemini.js";
import { settingsOf } from "./analysis.js";
import { dropDrafts, fromCache, geminiStatus, pending, reserve, settle } from "./gemini.js";
import { DAILY_WRITE_BUDGET, IMAGE_DAILY_SECONDS } from "./limits.js";
import { adLots, adOf, adRun } from "./lots.js";
import { addUsage } from "./monitor.js";
import { insertPurchase } from "./purchases.js";

const WARM_SECONDS = 400; // med mindre tid än så kvar i dag startas containern inte i förväg
const MAX_UPLOAD_CHARS = 2_000_000; // data-URL, ungefär 1,5 MB bild
const MAX_PHOTO_CHARS = 600_000; // sparad bild, långt under D1:s 2 MB per rad
const IMAGE = /^data:image\/jpeg;base64,([A-Za-z0-9+/]+=*)$/;

const iso = (t) => new Date(t).toISOString();
const all = async (db, sql, ...p) => (await db.prepare(sql).bind(...p).all()).results;
const one = async (db, sql, ...p) => (await all(db, sql, ...p))[0] ?? null;
const json = (s) => (s ? JSON.parse(s) : null);
const service = (env) => {
  if (!env.VISION) throw new Error("Bildtjänsten är inte ansluten");
  return env.VISION.get(env.VISION.idFromName("main"));
};
const countRows = (db, n, now) => addUsage(db, { d1_rows: n, d1_rows_snabb: n }, now);

const lotId = (id) => {
  if (!/^[0-9a-f]{32}$/.test(String(id ?? ""))) throw new Error("Värderingen saknas");
  return id;
};
async function lotOf(db, id) {
  const r = await one(db, "SELECT * FROM quick_lots WHERE id = ?1", lotId(id));
  if (!r) throw new Error("Värderingen finns inte längre");
  return { ...r, input: json(r.input), agent: json(r.agent), mine: json(r.mine) };
}

async function usage(db, now) {
  const rows = await all(db, "SELECT api, count FROM usage WHERE day = ?1 AND api IN ('d1_rows', 'bild_sek')", iso(now).slice(0, 10));
  return Object.fromEntries(rows.map((r) => [r.api, Number(r.count) || 0]));
}

// Schablonerna och om bilder kan läsas just nu. warm = du har valt en bild: starta containern i förväg.
async function open(env, { warm }, now) {
  const [set, used, gemini] = await Promise.all([settingsOf(env.DB), usage(env.DB, now), geminiStatus(env.DB, now)]);
  const left = Math.max(0, IMAGE_DAILY_SECONDS - (used.bild_sek ?? 0));
  if (warm && set.vision && left >= WARM_SECONDS) await service(env).quickWarm();
  return { gemini, values: set.values, vision: set.vision, seconds_left: left, max_images: MAX_QUICK_IMAGES };
}

function roomToWrite(env, used) {
  if ((used.d1_rows ?? 0) >= (Number(env.DAILY_WRITE_BUDGET) || DAILY_WRITE_BUDGET)) throw new Error("Databasens dygnstak är nått. Försök igen i morgon.");
}
const newLot = (db, { id, mode, input, ad = null }, now) => db.prepare("INSERT INTO quick_lots (id, created_at, updated_at, mode, input, ad_key) VALUES (?1, ?2, ?2, ?3, ?4, ?5)").bind(id, iso(now), mode, JSON.stringify(input), ad).run();

// count = 0: räkna utan bilder, till exempel när bildtjänsten inte svarar. Du fyller i antalen själv.
async function start(env, body, now) {
  const db = env.DB;
  const { count, mode } = body;
  if (!Number.isInteger(count) || count < 0 || count > MAX_QUICK_IMAGES) throw new Error(`Välj mellan 1 och ${MAX_QUICK_IMAGES} bilder`);
  if (!MODES.includes(mode)) throw new Error("Välj om bilderna visar samma parti eller olika grupper");
  const input = readInput(body.input);
  const [set, used] = await Promise.all([settingsOf(db), usage(db, now)]);
  if (count && !set.vision) throw new Error("Bildanalysen är avstängd i Drift");
  roomToWrite(env, used);
  const id = [...crypto.getRandomValues(new Uint8Array(16))].map((b) => b.toString(16).padStart(2, "0")).join("");
  await newLot(db, { id, mode, input }, now);
  await countRows(db, 4, now);
  if (!count) return { id, agent: await setAgent(db, { id, mode, input }, [], 0, now) };
  await service(env).quickStart(id, count);
  return { id };
}

async function image(env, body) {
  const m = String(body.image ?? "").length <= MAX_UPLOAD_CHARS ? IMAGE.exec(body.image) : null;
  if (!m) throw new Error("Bilden saknas, är för stor eller är inte en JPEG");
  const bytes = Uint8Array.from(atob(m[1]), (c) => c.charCodeAt(0));
  await service(env).quickImage(lotId(body.id), Number(body.index), bytes);
  return {};
}

// Hur långt analysen kommit. När alla bilder är lästa sparas systemets bedömning, en enda gång.
// have = så många bilder telefonen redan har svar för. Finns fler följer ett preliminärt resultat med.
async function status(env, { id, have = Infinity, engine }, now) {
  const db = env.DB;
  const lot = await lotOf(db, id);
  if (lot.agent) return { done: true, agent: lot.agent };
  if (engine === "gemini") return pending(db, lot.id, now);
  const s = await service(env).quickStatus(lot.id);
  if (!s) throw new Error("Analysen avbröts. Försök igen.");
  if (s.done < s.count) {
    const progress = { read: s.done, of: s.count, reading: s.reading, ready: s.ready, seconds: s.seconds };
    const news = s.done > have && s.images.some((i) => i?.counts);
    return { done: false, progress, ...(news ? { preliminary: judge(s.images, lot, (await settingsOf(db)).values) } : {}) };
  }
  return { done: true, agent: await setAgent(db, lot, s.images, s.seconds, now) };
}

function judge(images, lot, values) {
  const found = assess(images, lot.mode);
  return { ...found, values, ...quickValue({ counts: found.counts, input: lot.input }, values) };
}

async function setAgent(db, lot, images, seconds, now) {
  const { values } = await settingsOf(db);
  const agent = {
    version: `${ANALYSIS_VERSION}.${VISION_VERSION}`, at: iso(now), mode: lot.mode, input: lot.input, ...judge(images, lot, values), per_image: images.map((i) => i.counts ?? null), seconds,
  };
  return keepAgent(db, lot, agent, now);
}

async function keepAgent(db, lot, agent, now) {
  await db.prepare("UPDATE quick_lots SET agent = ?2, updated_at = ?3 WHERE id = ?1 AND agent IS NULL").bind(lot.id, JSON.stringify(agent), iso(now)).run();
  await countRows(db, 1, now);
  return (await lotOf(db, lot.id)).agent;
}

// ---------- Gemini ----------
// Samma kalkyl och schabloner som för den lokala bildanalysen. engine är spåret för jämförelser.
async function geminiAgent(db, lot, run, now) {
  const { values } = await settingsOf(db);
  const found = assessGemini(run.result, run.images);
  const engine = {
    name: "gemini", model: run.model, model_version: run.model_version, prompt_version: run.prompt_version, schema_version: run.schema_version, cached: run.status === "cache",
    ms: run.ms, cost_ukr: run.cost_ukr ?? run.reserved_ukr, cost_known: run.cost_ukr != null, tokens: { in: run.tokens_in, out: run.tokens_out, thought: run.tokens_thought }, result: run.result,
  };
  return keepAgent(db, lot, { version: `gemini.${run.prompt_version}.${run.schema_version}`, at: iso(now), mode: lot.mode, input: lot.input, ...found, values, ...quickValue({ counts: found.counts, input: lot.input }, values), engine }, now);
}

// Räkna med Gemini på ett annonskort, steg ett: finns svaret redan, och får bilderna skickas? Inget anrop görs här.
async function geminiAd(env, body, now) {
  const db = env.DB;
  const id = lotId(body.id);
  const ad = await adOf(db, body.key);
  if (body.fresh !== true) {
    const old = (await adLots(db, [ad.key])).get(ad.key);
    if (old) return { existed: true };
    // Raderade du värderingen finns svaret ändå kvar i bokföringen och kostar inget.
    const run = await adRun(db, ad.key);
    if (run) {
      await newLot(db, { id, mode: "samma", input: ad.input, ad: ad.key }, now);
      await countRows(db, 3, now);
      await geminiAgent(db, await lotOf(db, id), run, now);
      return { existed: true };
    }
  }
  const set = await geminiStatus(db, now);
  if (!set.enabled) throw new Error("Gemini är avstängd. Slå på den i Drift.");
  mayAnalyse(ad.input, false, set.sources);
  if (set.full) throw new Error("Månadens kostnadstak för Gemini är nått. Taket ändras i Drift.");
  if (ad.source === "tradera") await addUsage(db, { tradera_item: 1 }, now);
  return { source: ad.source, external_id: ad.external_id, images: ad.images };
}

// Körs innan någon bild lämnar servern. Spärrarna för marknadsplats och okänd källa ligger först.
// ad = annonsens nyckel: då kommer pris och källa från databasen, aldrig från anropet.
async function geminiReserve(env, body, now) {
  const db = env.DB;
  const { count, mode, key, confirm, fresh } = body;
  const ad = body.ad == null ? null : await adOf(db, body.ad, body.shipping_ore);
  const id = lotId(body.id);
  if (!Number.isInteger(count) || count < 1 || count > MAX_QUICK_IMAGES || !MODES.includes(mode) || !/^[0-9a-f]{64}$/.test(key ?? "")) throw new Error("Analysen gick inte att starta");
  const input = readInput(ad ? ad.input : body.input);
  const [set, used] = await Promise.all([geminiStatus(db, now), usage(db, now)]);
  if (!set.enabled) throw new Error("Gemini är avstängd. Slå på den i Drift.");
  const source = mayAnalyse(input, confirm, set.sources);
  roomToWrite(env, used);
  const ask = { id, mode, count, key, source, ad: ad?.key ?? null, fresh: fresh === true };
  const cached = fresh === true ? null : await fromCache(db, ask, now);
  if (!cached) await reserve(db, ask, now);
  const lot = { id, mode, input, ad: ask.ad };
  await newLot(db, lot, now);
  await countRows(db, 7, now);
  return cached ? { agent: await geminiAgent(db, lot, cached, now) } : {};
}

async function geminiSettle(env, body, now) {
  const db = env.DB;
  const run = await settle(db, { ...body, id: lotId(body.id) });
  await countRows(db, 2, now);
  return run.result ? { agent: await geminiAgent(db, await lotOf(db, run.id), run, now) } : { error: run.error };
}

// Dina siffror räknas om på servern med schablonerna från värderingen, så att originalet och
// rättelsen går att jämföra. Systemets bedömning rörs aldrig.
const mineOf = (lot, body, now) => {
  const mine = readMine(body, lot.agent);
  return { ...mine, ...quickValue(mine, lot.agent.values), at: iso(now) };
};
const SAVE = "UPDATE quick_lots SET saved = 1, title = ?2, mine = ?3, profit_ore = ?4, updated_at = ?5 WHERE id = ?1";
const saveParams = (lot, body, mine, now) => [lot.id, String(body.title ?? "").trim().slice(0, 200) || null, JSON.stringify(mine), mine.estimate.profit_ore ?? null, iso(now)];

async function save(env, body, now) {
  const db = env.DB;
  const lot = await lotOf(db, body.id);
  if (!lot.agent) throw new Error("Vänta tills analysen är klar");
  const mine = mineOf(lot, body, now);
  await db.prepare(SAVE).bind(...saveParams(lot, body, mine, now)).run();
  await countRows(db, 3, now);
  return { lot: await full(db, lot.id) };
}

// Bilder du aktivt valt att spara. Bara till en sparad värdering.
async function photo(env, body, now) {
  const db = env.DB;
  const lot = await lotOf(db, body.id);
  if (!lot.saved) throw new Error("Spara värderingen först");
  if (lot.ad_key || adSource(lot.mine?.input ?? lot.input) === "tradera") throw new Error("Bilder från annonser och från Tradera sparas inte");
  const index = Number(body.index);
  if (!Number.isInteger(index) || index < 0 || index >= MAX_QUICK_IMAGES) throw new Error("Okänd bild");
  if (String(body.image ?? "").length > MAX_PHOTO_CHARS || !IMAGE.test(body.image)) throw new Error("Bilden är för stor eller är inte en JPEG");
  await db.prepare("INSERT INTO quick_photos (lot_id, idx, data) VALUES (?1, ?2, ?3) ON CONFLICT(lot_id, idx) DO UPDATE SET data = excluded.data").bind(lot.id, index, body.image).run();
  await countRows(db, 2, now);
  return {};
}

// Registrerar köpet och kopplar det till värderingen i ett steg. Ett dubbeltryck ger inte två inköp.
async function buy(env, body, now) {
  const db = env.DB;
  const lot = await lotOf(db, body.id);
  if (lot.purchase_id) return { purchase_id: lot.purchase_id, existed: true };
  if (!lot.agent) throw new Error("Vänta tills analysen är klar");
  const mine = mineOf(lot, body, now);
  const p = body.purchase ?? {};
  const title = String(p.title ?? "").trim();
  if (!title) throw new Error("Skriv vad du köpt");
  const sums = ["price", "shipping", "fees"].map((k) => {
    const n = Number(p[k] || 0);
    if (!Number.isInteger(n) || n < 0 || n > 100_000) throw new Error("Beloppen ska vara hela kronor");
    return n;
  });
  const { platform, url } = mine.input;
  const purchase = {
    title, bought_at: /^\d{4}-\d\d-\d\d$/.test(p.bought_at) ? p.bought_at : iso(now).slice(0, 10), source: platform === "privat" ? "annat" : platform, url,
    tradera_id: /tradera\.com\/item\/(?:\d+\/)?(\d{6,})/i.exec(url ?? "")?.[1] ?? null,
    price: sums[0], shipping: sums[1], fees: sums[2], total_cost: sums[0] + sums[1] + sums[2], item_count: p.item_count === "" || p.item_count == null ? null : Number(p.item_count),
  };
  const [, , done] = await db.batch([
    db.prepare(SAVE).bind(...saveParams(lot, { ...body, title: body.title || title }, mine, now)),
    insertPurchase(db, purchase, iso(now), { sql: "WHERE EXISTS (SELECT 1 FROM quick_lots WHERE id = ? AND purchase_id IS NULL)", params: [lot.id] }),
    db.prepare("UPDATE quick_lots SET purchase_id = (SELECT MAX(id) FROM purchases) WHERE id = ?1 AND purchase_id IS NULL RETURNING purchase_id").bind(lot.id),
  ]);
  await countRows(db, 6, now);
  const id = done.results[0]?.purchase_id;
  return id ? { purchase_id: id, existed: false } : { purchase_id: (await lotOf(db, lot.id)).purchase_id, existed: true };
}

// ---------- Historiken ----------
// Figurerna läses bara när en värdering öppnas.
const SMALL = "json_remove(q.agent, '$.figures') AS agent, json_remove(q.mine, '$.marks') AS mine";
const select = (json) => `SELECT q.id, q.created_at, q.title, q.profit_ore, q.purchase_id, ${json},
    (SELECT COUNT(*) FROM quick_photos f WHERE f.lot_id = q.id) AS photos,
    p.title AS purchase_title, p.total_cost,
    (SELECT COUNT(*) FROM own_items o WHERE o.purchase_id = q.purchase_id) AS items,
    (SELECT COUNT(*) FROM own_items o WHERE o.purchase_id = q.purchase_id AND o.sold_price IS NOT NULL) AS sold,
    (SELECT SUM(o.sold_price) FROM own_items o WHERE o.purchase_id = q.purchase_id) AS sold_kr
  FROM quick_lots q LEFT JOIN purchases p ON p.id = q.purchase_id WHERE q.saved = 1`;
const row = ({ purchase_id, purchase_title, total_cost, items, sold, sold_kr, agent, mine, ...r }) => ({
  ...r, agent: json(agent), mine: json(mine), purchase: purchase_id ? { id: purchase_id, title: purchase_title, total_cost, items, sold, sold_kr } : null,
});

async function full(db, id) {
  const [r] = await all(db, `${select("q.agent, q.mine")} AND q.id = ?1`, id);
  if (!r) throw new Error("Värderingen finns inte längre");
  return row(r);
}

async function list(env, { limit = 30 }) {
  const db = env.DB;
  const max = Math.min(Math.max(Number(limit) || 30, 1), 200);
  const [rows, { values }, checked] = await Promise.all([
    all(db, `${select(SMALL)} ORDER BY q.created_at DESC, q.id LIMIT ?1`, max),
    settingsOf(db),
    all(db, `SELECT ${SMALL} FROM quick_lots q WHERE saved = 1 AND json_extract(q.mine, '$.checked') = 1`),
  ]);
  const small = rows.map(row).map((r) => ({
    id: r.id, created_at: r.created_at, title: r.title, photos: r.photos, purchase: r.purchase, platform: r.mine.input.platform, counts: r.mine.counts, level: r.mine.checked ? "manuell" : r.agent.level, estimate: r.mine.estimate,
  }));
  // Motorerna mäts var för sig. Tradera tillåter inte att annonserna används för att utvärdera AI, så de räknas aldrig med.
  const lots = checked.map((r) => ({ agent: json(r.agent), mine: json(r.mine) })).filter((l) => adSource(l.mine.input) !== "tradera");
  const of = (gemini) => evaluateQuick(lots.filter((l) => (l.agent.engine?.name === "gemini") === gemini), values);
  return { rows: small, evaluation: of(false), gemini_evaluation: of(true) };
}

async function remove(env, { id }, now) {
  const db = env.DB;
  const lot = await lotOf(db, id);
  if (lot.purchase_id) throw new Error("Värderingen är kopplad till ett köp och sparas för uppföljningen");
  await db.batch([db.prepare("DELETE FROM quick_photos WHERE lot_id = ?1").bind(lot.id), db.prepare("DELETE FROM quick_lots WHERE id = ?1").bind(lot.id)]);
  await countRows(db, 4, now);
  return {};
}


export async function quick(env, body, now = Date.now()) {
  const db = env.DB;
  switch (body.op) {
    case "quick_open":
      return open(env, body, now);
    case "quick_start":
      await dropDrafts(db, now).run();
      return start(env, body, now);
    case "quick_gemini_reserve":
      await dropDrafts(db, now).run();
      return geminiReserve(env, body, now);
    case "quick_gemini_ad":
      return geminiAd(env, body, now);
    case "quick_gemini_settle":
      return geminiSettle(env, body, now);
    case "quick_image":
      return image(env, body);
    case "quick_status":
      return status(env, body, now);
    case "quick_save":
      return save(env, body, now);
    case "quick_photo":
      return photo(env, body, now);
    case "quick_photos":
      return { photos: (await all(db, "SELECT data FROM quick_photos WHERE lot_id = ?1 ORDER BY idx", lotId(body.id))).map((r) => r.data) };
    case "quick_buy":
      return buy(env, body, now);
    case "quick_get":
      return { lot: await full(db, lotId(body.id)) };
    case "quick_list":
      return list(env, body);
    case "quick_delete":
      return remove(env, body, now);
    default:
      throw new Error("Okänd åtgärd för snabbvärderingen");
  }
}
