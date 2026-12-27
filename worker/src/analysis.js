// Analyskön för Inköparen (docs/ANALYSKO.md). Körs helt skilt från bevakningen och notiserna:
// bevakningen säger bara till att det kan finnas nytt, och kön hittar själv annonserna i
// scout_hits och scout_external. Allt som räknas eller spärras ligger i databasen, inget i minnet.
import { traderaGet } from "../../lib/tradera.js";
import { percentile, shippingOf } from "../../lib/lots.js";
import { classifyText } from "../../lib/lotscout.js";
import { ANALYSIS_VERSION, evaluate, mayNotify, mergeValues, readCorrection, readLot, valuate } from "../../lib/lotvalue.js";
import { VISION_VERSION, mergeVision } from "../../lib/lotvision.js";
import { itemUrl } from "../../lib/external/contract.js";
import { cardState } from "../../lib/cardstate.js";
import { DEFAULT_RULES, interestEval, matchRules, readRules, realizedEval } from "../../lib/notifyrules.js";
import { geminiStatus, setGemini } from "./gemini.js";
import { addUsage } from "./monitor.js";
import { ANALYSIS_DAILY_JOBS, ANALYSIS_DAILY_ROWS, DAILY_WRITE_BUDGET, IMAGE_DAILY_SECONDS, IMAGE_MANUAL_RESERVE, IMAGE_MIN_SECONDS, IMAGE_WAIT_MS } from "./limits.js";
import { soldAt } from "./soldat.js";

const HOUR = 3600_000;
const WINDOW_MS = 48 * HOUR; // äldre annonser läggs inte i kön
const SWEEP_MAX = 50;
const LEASE_MS = 2 * 60_000;
const MAX_ATTEMPTS = 4;
const MAX_RUNS = 5;
const RETRY_MS = [60_000, 5 * 60_000, 30 * 60_000];
const KEEP_DAYS = 180;
const PRICE_DAYS = 365;
const ROWS_PER_JOB = 15; // skrivna rader för en annons: kön, bildjobbet, värderingen, index och räknare
const VERSION = `${ANALYSIS_VERSION}.${VISION_VERSION}`;

const iso = (t) => new Date(t).toISOString();
const all = async (db, sql, ...p) => (await db.prepare(sql).bind(...p).all()).results;
const one = async (db, sql, ...p) => (await all(db, sql, ...p))[0] ?? null;
const pick = (o, k) => o?.[k] ?? o?.[k[0].toUpperCase() + k.slice(1)];

// Väcker analysen, om den inte är pausad. Kastar aldrig och kan inte störa den som anropar.
export async function kickAnalyzer(env) {
  try {
    if (env.ANALYZER && (await one(env.DB, "SELECT 1 AS x FROM analysis_settings WHERE id = 1 AND enabled = 1"))) await env.ANALYZER.get(env.ANALYZER.idFromName("main")).kick();
  } catch {
    // Schemat väcker den igen inom en minut.
  }
}

// Säger till bildtjänsten att en brådskande annons väntar, i stället för att vänta på dess schema.
async function wakeImages(env) {
  let timer;
  try {
    if (env.VISION) await Promise.race([env.VISION.get(env.VISION.idFromName("main")).kick(), new Promise((ok) => (timer = setTimeout(ok, 3000)))]);
  } catch {
    // Bildtjänstens eget schema tar den inom en minut.
  } finally {
    clearTimeout(timer);
  }
}

export async function settingsOf(db) {
  const r = await one(db, "SELECT * FROM analysis_settings WHERE id = 1");
  return { enabled: Boolean(r?.enabled), vision: Boolean(r?.vision), values: mergeValues(JSON.parse(r?.data ?? "{}")), rules: r?.rules ? JSON.parse(r.rules) : DEFAULT_RULES, prices_day: r?.prices_day ?? null, paused_at: r?.paused_at ?? null, since: r?.resumed_at ?? "" };
}

async function usageToday(db, now) {
  const rows = await all(db, "SELECT api, count FROM usage WHERE day = ?1 AND api IN ('d1_rows', 'd1_rows_analys', 'analys', 'bild_sek', 'bild_starter', 'bild_start_sek')", iso(now).slice(0, 10));
  const n = Object.fromEntries(rows.map((r) => [r.api, Number(r.count) || 0]));
  return { jobs: n.analys ?? 0, image_seconds: n.bild_sek ?? 0, image_starts: n.bild_starter ?? 0, image_start_seconds: n.bild_start_sek ?? 0, rows: n.d1_rows_analys ?? 0, total: n.d1_rows ?? 0 };
}
const rowsLeft = (env, u) => Math.min(ANALYSIS_DAILY_ROWS - u.rows, (Number(env.DAILY_WRITE_BUDGET) || DAILY_WRITE_BUDGET) - u.total);
const countRows = (db, n, now) => addUsage(db, { d1_rows: n, d1_rows_analys: n }, now);

// ---------- Kön ----------
// Efter en paus tas bara annonser som upptäckts sedan värderingen slogs på igen (settingsOf().since).
// Äldre jobb ligger kvar orörda. Samma gräns gäller bilderna i worker-bild/src/run.js.
const from = (t, set) => (iso(t) > set.since ? iso(t) : set.since);

// Relevanta annonser från de senaste två dygnen: samma urval som granskningslistan. Nyckeln
// beskriver innehållet. Ändras bara priset eller buden räknas kalkylen om vid visning, utan ny analys.
const FOUND = `
  SELECT 'tradera' AS source, CAST(id AS TEXT) AS external_id, first_seen,
         ?1 || '|' || COALESCE(b_reasons, '') || '|' || COALESCE(horses, '') || '|' || COALESCE(riders, '') || '|' || COALESCE(figures, '') || '|' || COALESCE(accessories, '') || '|' || COALESCE(unspecified, '') || '|' || COALESCE(model_numbers, '') AS input_key
    FROM scout_hits
   WHERE first_seen >= ?2 AND b_group IN ('parti', 'oklart') AND COALESCE(label, '') <> 'ointressant'
     AND COALESCE(datetime(end_at) > datetime(?3), 1)
  UNION ALL
  SELECT source, external_id, first_seen, ?1 || '|' || title || '|' || COALESCE(json_extract(data, '$.image_url'), '') AS input_key
    FROM scout_external
   WHERE first_seen >= ?2 AND (tier <> 'lag' OR origin = 'manual') AND origin NOT IN ('baseline', 'shadow')
     AND COALESCE(label, '') NOT IN ('ointressant', 'redan_sald') AND title IS NOT NULL`;

// Lägger nya annonser i kön, och ändrade på nytt. Finns inget nytt skrivs ingenting.
export async function sweep(env, now = Date.now()) {
  const db = env.DB;
  const at = iso(now);
  const set = await settingsOf(db);
  if (!set.enabled) return 0;
  const added = await all(
    db,
    `INSERT INTO analysis_jobs (source, external_id, first_seen, status, input_key, next_at, updated_at)
     SELECT f.source, f.external_id, f.first_seen, 'vantar', f.input_key, ?3, ?3 FROM (${FOUND}) f
       LEFT JOIN analysis_jobs j ON j.source = f.source AND j.external_id = f.external_id
      WHERE j.source IS NULL OR (j.input_key <> f.input_key AND j.runs < ${MAX_RUNS})
      ORDER BY f.first_seen DESC LIMIT ${SWEEP_MAX}
     ON CONFLICT(source, external_id) DO UPDATE SET status = 'vantar', input_key = excluded.input_key, attempts = 0, next_at = excluded.next_at, updated_at = excluded.updated_at, error = NULL
     RETURNING source`,
    VERSION, from(now - WINDOW_MS, set), at,
  );
  return added.length;
}

// Tar nyaste annonsen. Ett avbrutet försök tas om när tiden gått ut, men aldrig fler än fyra gånger.
const DUE = "status IN ('vantar', 'pagar') AND next_at <= ?1 AND first_seen >= COALESCE((SELECT resumed_at FROM analysis_settings WHERE id = 1), '')";
async function claim(db, now) {
  return one(
    db,
    `UPDATE analysis_jobs SET status = 'pagar', attempts = attempts + 1, next_at = ?2, updated_at = ?1
      WHERE (source, external_id) = (SELECT source, external_id FROM analysis_jobs WHERE ${DUE} AND attempts < ${MAX_ATTEMPTS} ORDER BY first_seen DESC LIMIT 1)
      RETURNING *`,
    iso(now), iso(now + LEASE_MS),
  );
}
// Svaret sparas bara om turen fortfarande är min: ändrades annonsen under tiden görs den om.
const finish = (db, job, now, { status, next_at = job.next_at, error = null, result = null, run = 0 }) =>
  db.prepare("UPDATE analysis_jobs SET status = ?3, next_at = ?4, updated_at = ?5, error = ?6, result = COALESCE(?7, result), runs = runs + ?8 WHERE source = ?1 AND external_id = ?2 AND status = 'pagar' AND attempts = ?9 AND input_key = ?10")
    .bind(job.source, job.external_id, status, next_at, iso(now), error, result && JSON.stringify(result), run, job.attempts, job.input_key).run();

// Reserverar en analys mot dygnstaket, i en enda skrivning.
async function reserve(db, now) {
  return Boolean(await one(
    db,
    `INSERT INTO usage (day, api, count) VALUES (?1, 'analys', 1)
     ON CONFLICT(day, api) DO UPDATE SET count = usage.count + 1 WHERE usage.count < ?2 RETURNING count`,
    iso(now).slice(0, 10), ANALYSIS_DAILY_JOBS,
  ));
}

// ---------- Underlaget ----------
const plain = (html) => String(html ?? "").replace(/<[^>]*>/g, " ").replace(/&nbsp;/g, " ").slice(0, 5000);

// Rubrik, beskrivning, bilder och frakt. Tradera: alla bilder ur annonsen. Vinted och Blocket:
// kortets enda bild, utan att annonssidan öppnas.
export async function gather(env, job, { get = traderaGet, now = Date.now() } = {}) {
  const db = env.DB;
  if (job.source === "tradera") {
    await addUsage(db, { tradera_item: 1 }, now);
    const item = await get(`/v4/items/${job.external_id}`);
    const ship = shippingOf(item);
    return {
      title: String(pick(item, "shortDescription") ?? ""),
      description: plain(pick(item, "longDescription")),
      images: [...new Set((pick(item, "imageLinks") ?? []).filter((u) => /^https:\/\//.test(String(u))))].slice(0, 10),
      shipping_ore: ship.shipping == null ? null : Math.round(ship.shipping * 100),
      pickup_only: ship.pickup_only,
    };
  }
  const r = await one(db, "SELECT title, json_extract(data, '$.image_url') AS image FROM scout_external WHERE source = ?1 AND external_id = ?2", job.source, job.external_id);
  if (!r?.title) return null;
  return { title: r.title, description: "", images: r.image ? [r.image] : [], shipping_ore: null, pickup_only: false };
}

// Modellnumrens grupp ur din katalog. Katalogens People är alla människor: bara de som heter
// ryttare är ryttare, övriga är person. Set, tillbehör och djur får gruppen other (0 kr).
export function groupOfModel({ item_type, animal_group, animal, sex_age, name_en, name_sv }) {
  if (item_type !== "figure") return "other";
  if (animal_group === "People") return animal === "Person" && /\b(rider|jockey)\b|ryttar/i.test(`${name_en ?? ""} ${name_sv ?? ""}`) ? "rider" : "person";
  if (animal_group !== "Horses") return "other";
  return ["foal", "filly", "yearling", "young"].includes(sex_age) ? "foal" : "horse";
}
async function modelGroups(env, numbers) {
  if (!numbers.length || !env.CATALOG) return [];
  const rows = await all(env.CATALOG, "SELECT base_number, animal_group, animal, item_type, sex_age, name_en, name_sv FROM item WHERE base_number IN (SELECT CAST(value AS INTEGER) FROM json_each(?1))", JSON.stringify(numbers));
  const groups = new Map();
  for (const r of rows) {
    const g = groupOfModel(r);
    const key = String(r.base_number);
    groups.set(key, groups.has(key) && groups.get(key) !== g ? "other" : g); // varianterna är oense
  }
  return [...groups].map(([number, group]) => ({ number, group }));
}

async function analyse(env, job, opts) {
  const ad = await gather(env, job, opts);
  if (!ad) return null;
  const { model_numbers, ...lot } = readLot(ad);
  const urgent = opts.vision && (await queueImages(env.DB, job, ad.images, lot.counts, opts.now));
  const result = { version: ANALYSIS_VERSION, ...lot, models: await modelGroups(env, model_numbers), shipping_ore: ad.shipping_ore, pickup_only: ad.pickup_only, images: ad.images.length };
  return { result, urgent };
}

// Hur bråttom är det med bilderna? Fast pris och ett tydligt parti kan säljas när som helst: direkt.
// En ren auktion med mer än ett dygn kvar hinner vänta. Resten börjar inom tre minuter.
export function imageClass({ source, tier, origin, b_group, buy_now, end_at, counts }, now) {
  const several = ["horses", "foals", "riders"].reduce((s, k) => s + (counts?.[k] ?? 0), 0) >= 3;
  if (source !== "tradera") return tier === "granska_forst" || origin === "manual" || several ? "direkt" : "normal";
  if (buy_now > 0) return b_group === "parti" || several ? "direkt" : "normal";
  return Date.parse(end_at) - now > 24 * HOUR ? "lag" : "normal";
}
const CLASS_COLS = "e.tier, e.origin, h.b_group, h.buy_now, h.end_at";
const classJoin = (j) => `LEFT JOIN scout_hits h ON ${j}.source = 'tradera' AND h.id = CAST(${j}.external_id AS INTEGER)
      LEFT JOIN scout_external e ON ${j}.source = e.source AND ${j}.external_id = e.external_id`;

// Lämnar bilderna till bildtjänsten (worker-bild/). Samma bilder analyseras aldrig två gånger.
// next_at är senaste start: då väcks containern. Är den redan igång tas annonsen tidigare. Svarar om det är bråttom.
async function queueImages(db, job, images, counts, now) {
  if (!images.length) return false;
  const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(images.join("\n")));
  const key = `${VISION_VERSION}|${[...new Uint8Array(hash)].slice(0, 16).map((b) => b.toString(16).padStart(2, "0")).join("")}`;
  const ad = await one(db, `SELECT ${CLASS_COLS} FROM analysis_jobs j ${classJoin("j")} WHERE j.source = ?1 AND j.external_id = ?2`, job.source, job.external_id);
  const kind = imageClass({ ...ad, source: job.source, counts }, now);
  const added = await one(db, `INSERT INTO image_jobs (source, external_id, first_seen, status, input_key, urls, updated_at, next_at) VALUES (?1, ?2, ?3, 'vantar', ?4, ?5, ?6, ?7)
    ON CONFLICT(source, external_id) DO UPDATE SET status = 'vantar', input_key = excluded.input_key, urls = excluded.urls, attempts = 0, next_at = excluded.next_at, updated_at = excluded.updated_at, error = NULL, result = NULL
    WHERE image_jobs.input_key <> excluded.input_key RETURNING 1 AS x`, job.source, job.external_id, job.first_seen, key, JSON.stringify(images), iso(now), iso(now + IMAGE_WAIT_MS[kind]));
  return Boolean(added) && kind === "direkt";
}

// ---------- En omgång ----------
// more = det finns fler att ta direkt.
export async function runQueue(env, { now = Date.now, get, maxMs = 25_000 } = {}) {
  const db = env.DB;
  const out = { added: 0, done: 0, failed: 0, more: false };
  const start = now();
  const set = await settingsOf(db);
  if (!set.enabled) return { ...out, stopped: "avstangd" };
  if (rowsLeft(env, await usageToday(db, start)) <= ROWS_PER_JOB) return { ...out, stopped: "skrivtak" };
  const day = iso(start).slice(0, 10);
  if (set.prices_day !== day) {
    // Dagen sätts först: ett fel i pristabellen får varken stoppa kön eller göras om varje minut.
    await db.prepare("UPDATE analysis_settings SET prices_day = ?1 WHERE id = 1").bind(day).run();
    await daily(env, start).catch((err) => console.error("pristabellen", String(err?.message ?? err)));
  }

  await saveForecasts(env, start).catch((err) => console.error("värderingarna", String(err?.message ?? err)));
  out.added = await sweep(env, start);
  if (out.added) await countRows(db, out.added * 3, start);
  for (;;) {
    const t = now();
    if (t - start > maxMs) return { ...out, more: true };
    if (!(await one(db, `SELECT 1 AS x FROM analysis_jobs WHERE ${DUE} LIMIT 1`, iso(t)))) return out;
    if (!(await settingsOf(db)).enabled) return { ...out, stopped: "avstangd" }; // pausad mitt i omgången
    if (rowsLeft(env, await usageToday(db, t)) <= ROWS_PER_JOB) return { ...out, stopped: "skrivtak" };
    if (!(await reserve(db, t))) return { ...out, stopped: "dygnstak" };
    await countRows(db, ROWS_PER_JOB - 3, t);
    const job = await claim(db, t);
    if (!job) {
      await expire(db, t);
      return out;
    }
    if (t - Date.parse(job.first_seen) > WINDOW_MS) {
      await finish(db, job, t, { status: "for_gammal" });
      continue;
    }
    try {
      const seen = await analyse(env, job, { get, now: t, vision: set.vision });
      await finish(db, job, now(), seen ? { status: "klar", result: seen.result, run: 1 } : { status: "borta" });
      if (seen?.urgent) await wakeImages(env);
      out.done++;
    } catch (err) {
      out.failed++;
      const message = String(err?.message ?? err).slice(0, 200);
      if (/^Tradera (404|410)\b/.test(message)) await finish(db, job, now(), { status: "borta" });
      else if (job.attempts >= MAX_ATTEMPTS) await finish(db, job, now(), { status: "fel", error: message });
      else await finish(db, job, now(), { status: "vantar", next_at: iso(now() + RETRY_MS[job.attempts - 1]), error: message });
      // Säger Tradera nej eller ifrån om takten: fler försök just nu gör det bara värre.
      if (/^(Tradera 429|Fel Tradera-nycklar)/.test(message)) return { ...out, stopped: "tradera" };
    }
  }
}

// Försök som avbrutits fyra gånger (tiden gick ut varje gång) stannar som fel.
const expire = (db, now) => db.prepare(`UPDATE analysis_jobs SET status = 'fel', error = COALESCE(error, 'avbruten'), updated_at = ?1 WHERE ${DUE} AND attempts >= ${MAX_ATTEMPTS}`).bind(iso(now)).run();

// ---------- Pristabellen ----------
// Sålda annonser med en enda figur och ett känt modellnummer. Partier, set med tillbehör och
// andra märken räknas bort. Bara modeller med minst tre sålda sparas.
export async function modelPrices(db, now = Date.now()) {
  const rows = await all(
    db,
    `SELECT model_number, title, price FROM listings WHERE niche = 'djur' AND status = 'Såld' AND price > 0 AND model_number <> '' AND ${soldAt()} >= ?1`,
    iso(now - PRICE_DAYS * 24 * HOUR),
  );
  const by = new Map();
  for (const r of rows) {
    const c = classifyText(String(r.title ?? ""));
    if (c.group !== "enstaka" || c.model_numbers.some((m) => m !== String(r.model_number))) continue;
    const key = String(r.model_number);
    by.set(key, [...(by.get(key) ?? []), Number(r.price)]);
  }
  return [...by].filter(([, p]) => p.length >= 3).map(([model_number, p]) => {
    p.sort((a, b) => a - b);
    return { model_number, n: p.length, p25: percentile(p, 0.25), median: percentile(p, 0.5) };
  });
}

// En gång per dygn: räkna om pristabellen (bara ändrade rader skrivs) och gallra gamla jobb.
export async function daily(env, now = Date.now()) {
  const db = env.DB;
  const fresh = await modelPrices(db, now);
  const old = new Map((await all(db, "SELECT * FROM model_prices")).map((r) => [r.model_number, r]));
  const changed = fresh.filter((r) => ["n", "p25", "median"].some((k) => old.get(r.model_number)?.[k] !== r[k]));
  for (const r of fresh) old.delete(r.model_number);
  const at = iso(now);
  await db.batch([
    db.prepare(`INSERT INTO model_prices (model_number, n, p25, median, updated_at)
      SELECT json_extract(value, '$.model_number'), json_extract(value, '$.n'), json_extract(value, '$.p25'), json_extract(value, '$.median'), ?2 FROM json_each(?1) WHERE true
      ON CONFLICT(model_number) DO UPDATE SET n = excluded.n, p25 = excluded.p25, median = excluded.median, updated_at = excluded.updated_at`).bind(JSON.stringify(changed), at),
    db.prepare("DELETE FROM model_prices WHERE model_number IN (SELECT value FROM json_each(?1))").bind(JSON.stringify([...old.keys()])),
    db.prepare("DELETE FROM analysis_jobs WHERE updated_at < ?1").bind(iso(now - KEEP_DAYS * 24 * HOUR)),
    db.prepare("DELETE FROM quick_lots WHERE saved = 0 AND created_at < ?1").bind(iso(now - 24 * HOUR)), // utkast i Snabbvärdera
    db.prepare("DELETE FROM image_jobs WHERE updated_at < ?1").bind(iso(now - KEEP_DAYS * 24 * HOUR)),
  ]);
  await countRows(db, changed.length + old.size + 1, now);
  return { models: fresh.length, changed: changed.length, removed: old.size };
}

// ---------- Läsning och inställningar ----------
// Kalkylen räknas när den läses, med annonsens pris just nu och dina aktuella schabloner.
const adOf = (j) => {
  if (j.source !== "tradera") {
    const d = JSON.parse(j.data ?? "{}");
    return { source: j.source, price_ore: d.price_ore ?? null, price_kind: "fast", price_basis: d.price_basis, incl_fee_ore: d.incl_fee_ore ?? null, shipping_ore: d.shipping_ore ?? null };
  }
  const buy = j.buy_now > 0;
  return { source: "tradera", price_ore: Math.round((buy ? j.buy_now : (j.price ?? 0)) * 100) || null, price_kind: buy ? "fast" : j.price_kind, price_basis: "lot", incl_fee_ore: null, shipping_ore: j.result.shipping_ore };
};

// Räknar kalkylen för utvalda jobb: texten, bilden, annonsens pris, schabloner och modellpriser.
// Systemets egen bedömning. Din rättelse följer med bredvid (mine) och ändrar den aldrig.
// Under en paus räknas inget om: då gäller den sparade ursprungsvärderingen, med priset som gällde då.
async function valued(db, { values, enabled }, where, ...p) {
  const rows = await all(db, `SELECT j.*, i.status AS image_status, i.next_at AS image_next, i.result AS image_result, h.price, h.price_kind, h.buy_now, e.data, c.counts AS my_counts, c.created_at AS my_at, s.data AS saved, s.created_at AS saved_at
      FROM (SELECT j.* FROM analysis_jobs j ${where}) j
      LEFT JOIN image_jobs i ON i.source = j.source AND i.external_id = j.external_id
      LEFT JOIN scout_hits h ON j.source = 'tradera' AND h.id = CAST(j.external_id AS INTEGER)
      LEFT JOIN scout_external e ON j.source = e.source AND j.external_id = e.external_id
      LEFT JOIN analysis_corrections c ON c.id = (SELECT MAX(x.id) FROM analysis_corrections x WHERE x.source = j.source AND x.external_id = j.external_id)
      LEFT JOIN analysis_forecasts s ON s.source = j.source AND s.external_id = j.external_id
     ORDER BY j.first_seen DESC`, ...p);
  const jobs = rows.map((r) => {
    const image = r.image_result ? JSON.parse(r.image_result) : null;
    return { ...r, image, result: mergeVision(JSON.parse(r.result), image?.counts ?? null) };
  });
  const own = (j, result, ad, x) => {
    const mine = j.my_counts ? { counts: JSON.parse(j.my_counts), at: j.my_at } : null;
    if (mine) mine.estimate = valuate({ ...result, counts: { ...result.counts, ...mine.counts } }, ad, x);
    return mine;
  };
  if (!enabled) {
    return jobs.filter((j) => j.saved).map((j) => {
      const { ad, estimate, model_prices: prices, values: then, image, ...s } = JSON.parse(j.saved);
      const result = { ...j.result, counts: s.counts, count_source: s.count_source, level: s.level, models: s.models };
      const saved = { at: j.saved_at, price_ore: ad.price_ore, now_ore: adOf(j).price_ore };
      return { job: { ...j, result, image, image_status: image?.status ?? null }, ad, prices, values: then, estimate, mine: own(j, result, ad, { values: then, prices }), saved };
    });
  }
  const numbers = [...new Set(jobs.flatMap((j) => j.result.models.map((m) => m.number)))];
  const prices = Object.fromEntries((numbers.length ? await all(db, "SELECT * FROM model_prices WHERE model_number IN (SELECT value FROM json_each(?1))", JSON.stringify(numbers)) : []).map((r) => [r.model_number, r]));
  return jobs.map((j) => {
    const ad = adOf(j);
    return { job: j, ad, prices, values, estimate: valuate(j.result, ad, { values, prices }), mine: own(j, j.result, ad, { values, prices }), saved: null };
  });
}

export async function estimates(env, { limit = 50 } = {}) {
  const max = Math.min(Math.max(Number(limit) || 50, 1), 200);
  const list = await valued(env.DB, await settingsOf(env.DB), "WHERE j.status = 'klar' ORDER BY j.first_seen DESC LIMIT ?1", max);
  return list.map(({ job: j, estimate }) => ({ key: `${j.source}:${j.external_id}`, first_seen: j.first_seen, analysed_at: j.updated_at, image_status: j.image_status, image: j.image, result: j.result, estimate }));
}

// ---------- Korten i Inköparen ----------
// Kalkylen till varje rad i listan. Annonser utanför kön (för gamla eller bortsorterade) saknas.
const keyParts = (key) => {
  const [, source, id] = /^(\w+):(.+)$/.exec(String(key ?? "")) ?? [];
  if (!source) throw new Error("Annonsen saknas");
  return { source, id };
};
// Är dygnets tak nått? Medan en annons läses är en hel omgång bokad, så då syns inte taket säkert.
async function cappedNow(env, now) {
  const [u, busy] = await Promise.all([usageToday(env.DB, now), one(env.DB, "SELECT 1 AS x FROM image_jobs WHERE status = 'pagar' AND next_at > ?1 LIMIT 1", iso(now))]);
  const rows = rowsLeft(env, u) <= ROWS_PER_JOB;
  return { text: rows || u.jobs >= ANALYSIS_DAILY_JOBS, image: rows || (!busy && IMAGE_DAILY_SECONDS - IMAGE_MANUAL_RESERVE - u.image_seconds < IMAGE_MIN_SECONDS) };
}

export async function calcFor(env, keys, now = Date.now()) {
  const db = env.DB;
  const [set, capped] = await Promise.all([settingsOf(db), cappedNow(env, now)]);
  const { rules } = set;
  const list = JSON.stringify(keys.map(keyParts));
  const scope = "JOIN json_each(?1) k ON j.source = json_extract(k.value, '$.source') AND j.external_id = json_extract(k.value, '$.id')";
  const waiting = await all(db, `SELECT j.source, j.external_id, j.status, j.first_seen FROM analysis_jobs j ${scope} ${set.enabled ? "WHERE j.result IS NULL" : ""}`, list);
  // Pausad: annonser utan sparad värdering är varken köade eller felaktiga.
  const out = set.enabled ? {} : Object.fromEntries(keys.map((k) => [k, { waiting: false, estimate: null, state: "pausad" }]));
  for (const j of waiting) {
    const rest = resting(j, set);
    if (set.enabled || j.status === "fel") out[`${j.source}:${j.external_id}`] = { waiting: !rest && ["vantar", "pagar"].includes(j.status), estimate: null, ...cardState({ text: j.status, capped, rest }) };
  }
  const of = (rows, f) => Object.fromEntries(rows.map((r) => [`${r.source}:${r.external_id}`, f(r)]));
  const trial = of(await all(db, `SELECT j.source, j.external_id, j.data FROM analysis_forecasts j ${scope}`, list), (r) => matchRules(JSON.parse(r.data), rules).hits);
  const wish = of(await all(db, `SELECT j.source, j.external_id, j.interest FROM analysis_interest j ${scope} WHERE j.id = (SELECT MAX(x.id) FROM analysis_interest x WHERE x.source = j.source AND x.external_id = j.external_id)`, list), (r) => r.interest);
  for (const { job: j, estimate, mine, saved } of await valued(db, set, `${scope} WHERE j.result IS NOT NULL`, list)) {
    const shown = mine?.estimate ?? estimate;
    const level = mine ? "manuell" : j.result.level;
    out[`${j.source}:${j.external_id}`] = {
      ...stateOf(j, { estimate: shown, level, corrected: Boolean(mine), vision: set.vision, capped, rest: resting(j, set) }, now), saved, trial: trial[`${j.source}:${j.external_id}`] ?? null, interest: wish[`${j.source}:${j.external_id}`] ?? null,
      waiting: !resting(j, set) && ["vantar", "pagar"].includes(j.image_status), estimate: shown, level, notify_ok: mayNotify(shown, level),
      counts: mine ? mine.counts : j.result.counts, count_source: j.result.count_source, images: j.image ? { read: j.image.images_read, of: j.image.images } : null,
      corrected_at: mine?.at ?? null, agent: mine ? { counts: j.result.counts, level: j.result.level, profit_ore: estimate.profit_ore ?? null } : null,
    };
  }
  return out;
}

// Vilar annonsen? Under en paus gör alla det, och efteråt de som upptäcktes innan den tog slut.
const resting = (j, set) => (!set.enabled ? "pausad" : j.first_seen < set.since ? "vilande" : null);
const stateOf = (j, x, now) => cardState({ text: "klar", image: j.image_status, image_active: j.image_next > iso(now), ...x });

// Din köpbedömning till dagens pris, som en ny rad i loggen bredvid systemets bedömning just då.
// Den säger vad du vill, inte vad affären gav: utfallet mäts för sig på inköp och försäljningar.
async function setInterest(env, { key, interest }, now) {
  const db = env.DB;
  if (![null, "ja", "nej", "kanske"].includes(interest)) throw new Error("Bedömningen ska vara ja, nej eller kanske");
  const { source, id } = keyParts(key);
  const set = await settingsOf(db);
  const capped = await cappedNow(env, now);
  const [v] = await valued(db, set, "WHERE j.source = ?1 AND j.external_id = ?2 AND j.result IS NOT NULL", source, id);
  if (!v) throw new Error("Annonsen är inte analyserad än");
  const { job: j, ad, estimate, saved } = v;
  const { status, profit_ore = null, roi_percent = null, preliminary = false } = estimate;
  const agent = { version: VERSION, ...stateOf(j, { estimate, level: j.result.level, vision: set.vision, capped, rest: resting(j, set) }, now), level: j.result.level, price_ore: ad.price_ore, ...(saved && { now_ore: saved.now_ore }), estimate: { status, profit_ore, roi_percent, preliminary } };
  await db.prepare("INSERT INTO analysis_interest (source, external_id, created_at, interest, agent) VALUES (?1, ?2, ?3, ?4, ?5)").bind(source, id, iso(now), interest, JSON.stringify(agent)).run();
  await countRows(db, 2, now);
  return { calc: (await calcFor(env, [key], now))[key] };
}

// Sparar dina antal som en ny rad i loggen, bredvid vad systemet sade just då. counts = null ångrar.
async function correct(env, { key, counts }, now) {
  const db = env.DB;
  const { source, id } = keyParts(key);
  const mine = counts === null ? null : readCorrection(counts);
  const [v] = await valued(db, await settingsOf(db), "WHERE j.source = ?1 AND j.external_id = ?2 AND j.result IS NOT NULL", source, id);
  if (!v) throw new Error("Annonsen är inte analyserad än");
  const { job: j, ad, prices, values, estimate } = v;
  const profit = mine && valuate({ ...j.result, counts: { ...j.result.counts, ...mine } }, ad, { values, prices }).profit_ore;
  const agent = { version: VERSION, counts: j.result.counts, count_source: j.result.count_source, level: j.result.level, image: j.image?.counts ?? null, status: estimate.status, profit_ore: estimate.profit_ore ?? null, price_ore: ad.price_ore };
  await db.prepare("INSERT INTO analysis_corrections (source, external_id, created_at, counts, profit_ore, agent) VALUES (?1, ?2, ?3, ?4, ?5, ?6)")
    .bind(source, id, iso(now), mine && JSON.stringify(mine), profit ?? null, JSON.stringify(agent)).run();
  await countRows(db, 3, now);
  return { calc: (await calcFor(env, [key], now))[key] };
}

// Mätningen: din senaste rättelse eller bekräftelse per annons mot systemets bedömning.
export async function evaluation(env) {
  const { values } = await settingsOf(env.DB);
  const rows = await all(env.DB, "SELECT source, counts, profit_ore, agent FROM analysis_corrections WHERE id IN (SELECT MAX(id) FROM analysis_corrections GROUP BY source, external_id) AND counts IS NOT NULL");
  return evaluate(rows.map((r) => ({ ...r, counts: JSON.parse(r.counts), agent: JSON.parse(r.agent) })), values);
}

// ---------- Ursprungsvärderingen ----------
// Sparas en gång per annons, när både text och bild är klara (eller när bilden inte går att läsa).
// Pris, schabloner och modellpriser följer med, så att prognosen kan mätas mot utfallet även
// sedan du ändrat dem.
export async function saveForecasts(env, now = Date.now()) {
  const db = env.DB;
  const set = await settingsOf(db);
  if (!set.enabled) return 0;
  const { values } = set;
  const list = await valued(
    db, set,
    `LEFT JOIN image_jobs i ON i.source = j.source AND i.external_id = j.external_id
     LEFT JOIN analysis_forecasts f ON f.source = j.source AND f.external_id = j.external_id
     WHERE j.status = 'klar' AND f.source IS NULL AND j.first_seen >= ?1 AND (j.input_key LIKE ?3 || '|%' OR j.runs >= ${MAX_RUNS})
       AND (i.source IS NULL OR i.status NOT IN ('vantar', 'pagar') OR i.first_seen < ?2)
     ORDER BY j.first_seen DESC LIMIT 25`,
    from(now - 2 * WINDOW_MS, set), iso(now - WINDOW_MS), VERSION,
  );
  if (!list.length) return 0;
  const rows = list.map(({ job: j, ad, prices, estimate }) => ({
    source: j.source, external_id: j.external_id, first_seen: j.first_seen, status: estimate.status, profit_ore: estimate.profit_ore ?? null, roi_percent: estimate.roi_percent ?? null,
    data: JSON.stringify({
      version: VERSION, ad, counts: j.result.counts, count_source: j.result.count_source, level: j.result.level, models: j.result.models, pickup_only: j.result.pickup_only,
      image: j.image && { status: j.image_status, ...j.image }, estimate, notify_ok: mayNotify(estimate, j.result.level), values,
      model_prices: Object.fromEntries(j.result.models.filter((m) => prices[m.number]).map((m) => [m.number, { n: prices[m.number].n, p25: prices[m.number].p25 }])),
    }),
  }));
  await db.prepare(`INSERT INTO analysis_forecasts (source, external_id, first_seen, created_at, status, profit_ore, roi_percent, data)
    SELECT json_extract(value, '$.source'), json_extract(value, '$.external_id'), json_extract(value, '$.first_seen'), ?2, json_extract(value, '$.status'), json_extract(value, '$.profit_ore'), json_extract(value, '$.roi_percent'), json_extract(value, '$.data')
      FROM json_each(?1) WHERE true ON CONFLICT(source, external_id) DO NOTHING`).bind(JSON.stringify(rows), iso(now)).run();
  return rows.length;
}

// Prognosen bredvid utfallet: inköpet hittas på annonsens id och försäljningarna på inköpet.
export async function forecasts(env, { limit = 100, bought = false } = {}) {
  const max = Math.min(Math.max(Number(limit) || 100, 1), 500);
  const rows = await all(env.DB, `SELECT f.*, p.id AS purchase_id, p.total_cost, p.item_count,
      (SELECT COUNT(*) FROM own_items o WHERE o.purchase_id = p.id) AS items,
      (SELECT COUNT(*) FROM own_items o WHERE o.purchase_id = p.id AND o.sold_price IS NOT NULL) AS sold,
      (SELECT SUM(o.sold_price) FROM own_items o WHERE o.purchase_id = p.id) AS sold_kr
    FROM analysis_forecasts f LEFT JOIN purchases p ON p.id = (SELECT MIN(q.id) FROM purchases q WHERE CASE f.source WHEN 'tradera' THEN q.tradera_id = f.external_id ELSE instr(q.url, f.source) > 0 AND instr(q.url, f.external_id) > 0 END)
    WHERE ?2 = 0 OR p.id IS NOT NULL ORDER BY f.first_seen DESC LIMIT ?1`, max, bought ? 1 : 0);
  return rows.map(({ data, purchase_id, total_cost, item_count, items, sold, sold_kr, ...f }) => ({ ...f, ...JSON.parse(data), outcome: purchase_id ? { purchase_id, total_cost, item_count, items, sold, sold_kr } : null }));
}

// ---------- Köpnotiser i provläge ----------
const linkOf = (source, id) => (source === "tradera" ? `https://www.tradera.com/item/${id}` : itemUrl(source, id));
// Vilka annonser hade gett en notis med dagens gränser? Räknas på den sparade ursprungsvärderingen, som är det
// systemet visste när notisen skulle ha gått. Inget skickas.
const TRIAL_DAYS = 30;
export async function trialNotices(env, now = Date.now()) {
  const db = env.DB;
  const { rules } = await settingsOf(db);
  const rows = await all(db, `SELECT f.source, f.external_id, f.first_seen, f.created_at, f.profit_ore, f.roi_percent, f.data, e.title FROM analysis_forecasts f
      LEFT JOIN scout_external e ON e.source = f.source AND e.external_id = f.external_id WHERE f.first_seen >= ?1 ORDER BY f.created_at DESC LIMIT 3000`, iso(now - TRIAL_DAYS * 24 * HOUR));
  const blocked = {};
  const hits = [];
  for (const r of rows) {
    const f = JSON.parse(r.data);
    const m = matchRules(f, rules);
    if (m.blocked) blocked[m.blocked] = (blocked[m.blocked] ?? 0) + 1;
    else hits.push({ key: `${r.source}:${r.external_id}`, source: r.source, url: linkOf(r.source, r.external_id), title: r.title ?? null, first_seen: r.first_seen, at: r.created_at, price_ore: f.ad.price_ore, profit_ore: r.profit_ore, roi_percent: r.roi_percent, level: f.level, rules: m.hits });
  }
  return { rules, days: TRIAL_DAYS, valued: rows.length, count: hits.length, hits: hits.slice(0, 50), blocked };
}

// Köpbedömningen mot systemet, de missade affärerna och, för sig, det verkliga utfallet.
export async function purchaseEval(env) {
  const db = env.DB;
  const { rules } = await settingsOf(db);
  const rows = (await all(db, `SELECT i.source, i.external_id, i.created_at, i.interest, i.agent, e.title FROM analysis_interest i
      LEFT JOIN scout_external e ON e.source = i.source AND e.external_id = i.external_id
     WHERE i.id IN (SELECT MAX(id) FROM analysis_interest GROUP BY source, external_id) AND i.interest IS NOT NULL ORDER BY i.id DESC`)).map((r) => ({ ...r, agent: JSON.parse(r.agent) }));
  const missed = rows.filter((r) => r.interest === "ja").map((r) => ({ r, m: matchRules(r.agent, rules) })).filter(({ m }) => m.blocked);
  return {
    interest: interestEval(rows, rules),
    missed: missed.slice(0, 50).map(({ r, m }) => ({ key: `${r.source}:${r.external_id}`, source: r.source, url: linkOf(r.source, r.external_id), title: r.title ?? null, price_ore: r.agent.price_ore, profit_ore: r.agent.estimate.profit_ore, state: r.agent.state, blocked: m.blocked })),
    realized: realizedEval(await forecasts(env, { limit: 500, bought: true }), rules),
  };
}

// Svarstiden från att annonsen upptäcktes till att bilden var läst, det senaste dygnet, per prioritet.
async function imageAnswers(db, now) {
  const rows = await all(db, `SELECT i.source, i.first_seen, i.updated_at, json_extract(a.result, '$.counts') AS counts, ${CLASS_COLS} FROM image_jobs i
      LEFT JOIN analysis_jobs a ON a.source = i.source AND a.external_id = i.external_id ${classJoin("i")} WHERE i.status = 'klar' AND i.updated_at >= ?1`, iso(now - 24 * HOUR));
  const by = {};
  for (const r of rows) (by[imageClass({ ...r, counts: JSON.parse(r.counts ?? "null") }, Date.parse(r.first_seen))] ??= []).push((Date.parse(r.updated_at) - Date.parse(r.first_seen)) / 1000);
  return Object.fromEntries(Object.entries(by).map(([k, s]) => [k, { n: s.sort((a, b) => a - b).length, median: Math.round(percentile(s, 0.5)), p90: Math.round(percentile(s, 0.9)) }]));
}

export async function analysisStatus(env, now = Date.now()) {
  const db = env.DB;
  const set = await settingsOf(db);
  const since = from(now - WINDOW_MS, set);
  const [today, gemini, jobs, prices, last, recent, images, saved, answers, rest] = await Promise.all([
    usageToday(db, now),
    geminiStatus(db, now),
    all(db, "SELECT status, COUNT(*) AS n FROM analysis_jobs WHERE first_seen >= ?1 GROUP BY status", since),
    one(db, "SELECT COUNT(*) AS n FROM model_prices"),
    one(db, "SELECT MAX(updated_at) AS at FROM analysis_jobs WHERE status = 'klar'"),
    estimates(env, { limit: 200 }),
    all(db, "SELECT status, COUNT(*) AS n, MAX(error) AS error FROM image_jobs WHERE first_seen >= ?1 GROUP BY status", since),
    one(db, "SELECT COUNT(*) AS n FROM analysis_forecasts"),
    imageAnswers(db, now),
    // Köjobb som vilar: alla under en paus, efteråt de från före den.
    one(db, `SELECT (SELECT COUNT(*) FROM analysis_jobs WHERE status IN ('vantar', 'pagar') AND first_seen < ?1) + (SELECT COUNT(*) FROM image_jobs WHERE status IN ('vantar', 'pagar') AND first_seen < ?1) AS n`, set.enabled ? set.since : "9"),
  ]);
  const mine = recent.filter((r) => r.first_seen >= since);
  return {
    vision: { enabled: set.vision, jobs: Object.fromEntries(images.map((r) => [r.status, r.n])), error: images.find((r) => r.error)?.error ?? null, seconds: today.image_seconds, max_seconds: IMAGE_DAILY_SECONDS, starts: today.image_starts, start_seconds: today.image_start_seconds, answers },
    gemini, forecasts: saved.n, resting: rest.n, paused_at: set.enabled ? null : set.paused_at,
    enabled: set.enabled, values: set.values, jobs: Object.fromEntries(jobs.map((r) => [r.status, r.n])),
    calculated: mine.filter((r) => r.estimate.status === "klar").length, no_count: mine.filter((r) => r.estimate.status === "antal_saknas").length,
    today: { used: today.jobs, max: ANALYSIS_DAILY_JOBS }, full: rowsLeft(env, today) <= ROWS_PER_JOB, model_prices: prices.n, prices_day: set.prices_day, last_at: last.at,
  };
}

async function save(env, { enabled, vision, values, rules, gemini }, now) {
  if (enabled == null && vision == null && values == null && rules == null && gemini == null) throw new Error("Inget att ändra");
  if (enabled != null && typeof enabled !== "boolean") throw new Error("enabled ska vara sant eller falskt");
  if (vision != null && typeof vision !== "boolean") throw new Error("vision ska vara sant eller falskt");
  if (gemini != null && typeof gemini !== "boolean") throw new Error("gemini ska vara sant eller falskt");
  const db = env.DB;
  if (gemini != null) await setGemini(db, gemini, now);
  if (rules != null) await db.prepare("UPDATE analysis_settings SET rules = ?1, updated_at = ?2 WHERE id = 1").bind(JSON.stringify(readRules(rules)), iso(now)).run();
  if (vision != null) await db.prepare("UPDATE analysis_settings SET vision = ?1, updated_at = ?2 WHERE id = 1").bind(vision ? 1 : 0, iso(now)).run();
  if (values != null) {
    const next = mergeValues((await settingsOf(db)).values, values);
    await db.prepare("UPDATE analysis_settings SET data = ?1, updated_at = ?2 WHERE id = 1").bind(JSON.stringify(next), iso(now)).run();
  }
  // Bara en verklig ändring flyttar tiderna. resumed_at gör att gamla jobb och annonser från pausen får ligga.
  if (enabled != null) await db.prepare("UPDATE analysis_settings SET paused_at = CASE WHEN ?1 = 0 THEN ?2 ELSE paused_at END, resumed_at = CASE WHEN ?1 = 1 THEN ?2 ELSE resumed_at END, enabled = ?1, updated_at = ?2 WHERE id = 1 AND enabled <> ?1").bind(enabled ? 1 : 0, iso(now)).run();
  return { analysis: await analysisStatus(env, now) };
}

export async function analysis(env, body, now = Date.now()) {
  if (body.op === "analysis_save") return save(env, body, now);
  if (body.op === "analysis_forecasts") return { rows: await forecasts(env, body) };
  if (body.op === "analysis_correct") return correct(env, body, now);
  if (body.op === "analysis_interest") return setInterest(env, body, now);
  if (body.op === "analysis_notify") return { trial: await trialNotices(env, now) };
  if (body.op === "analysis_eval") return { evaluation: await evaluation(env), purchase: await purchaseEval(env) };
  if (body.op === "analysis_list") return { rows: await estimates(env, body) };
  return { analysis: await analysisStatus(env, now) };
}
