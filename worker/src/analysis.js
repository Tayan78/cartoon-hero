// Analyskön för Inköparen (docs/ANALYSKO.md). Körs helt skilt från bevakningen och notiserna:
// bevakningen säger bara till att det kan finnas nytt, och kön hittar själv annonserna i
// scout_hits och scout_external. Allt som räknas eller spärras ligger i databasen, inget i minnet.
import { traderaGet } from "../../lib/tradera.js";
import { percentile, shippingOf } from "../../lib/lots.js";
import { classifyText } from "../../lib/lotscout.js";
import { ANALYSIS_VERSION, mergeValues, readLot, valuate } from "../../lib/lotvalue.js";
import { addUsage } from "./monitor.js";
import { ANALYSIS_DAILY_JOBS, ANALYSIS_DAILY_ROWS, DAILY_WRITE_BUDGET } from "./limits.js";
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
const ROWS_PER_JOB = 10; // skrivna rader för en annons genom hela kön, med index och räknare

const iso = (t) => new Date(t).toISOString();
const all = async (db, sql, ...p) => (await db.prepare(sql).bind(...p).all()).results;
const one = async (db, sql, ...p) => (await all(db, sql, ...p))[0] ?? null;
const pick = (o, k) => o?.[k] ?? o?.[k[0].toUpperCase() + k.slice(1)];

// Väcker analysen. Kastar aldrig och kan inte störa den som anropar.
export async function kickAnalyzer(env) {
  try {
    if (env.ANALYZER) await env.ANALYZER.get(env.ANALYZER.idFromName("main")).kick();
  } catch {
    // Schemat väcker den igen inom en minut.
  }
}

export async function settingsOf(db) {
  const r = await one(db, "SELECT * FROM analysis_settings WHERE id = 1");
  return { enabled: Boolean(r?.enabled), values: mergeValues(JSON.parse(r?.data ?? "{}")), prices_day: r?.prices_day ?? null };
}

async function usageToday(db, now) {
  const rows = await all(db, "SELECT api, count FROM usage WHERE day = ?1 AND api IN ('d1_rows', 'd1_rows_analys', 'analys')", iso(now).slice(0, 10));
  const n = Object.fromEntries(rows.map((r) => [r.api, Number(r.count) || 0]));
  return { jobs: n.analys ?? 0, rows: n.d1_rows_analys ?? 0, total: n.d1_rows ?? 0 };
}
const rowsLeft = (env, u) => Math.min(ANALYSIS_DAILY_ROWS - u.rows, (Number(env.DAILY_WRITE_BUDGET) || DAILY_WRITE_BUDGET) - u.total);
const countRows = (db, n, now) => addUsage(db, { d1_rows: n, d1_rows_analys: n }, now);

// ---------- Kön ----------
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
  const added = await all(
    db,
    `INSERT INTO analysis_jobs (source, external_id, first_seen, status, input_key, next_at, updated_at)
     SELECT f.source, f.external_id, f.first_seen, 'vantar', f.input_key, ?3, ?3 FROM (${FOUND}) f
       LEFT JOIN analysis_jobs j ON j.source = f.source AND j.external_id = f.external_id
      WHERE j.source IS NULL OR (j.input_key <> f.input_key AND j.runs < ${MAX_RUNS})
      ORDER BY f.first_seen DESC LIMIT ${SWEEP_MAX}
     ON CONFLICT(source, external_id) DO UPDATE SET status = 'vantar', input_key = excluded.input_key, attempts = 0, next_at = excluded.next_at, updated_at = excluded.updated_at, error = NULL
     RETURNING source`,
    String(ANALYSIS_VERSION), iso(now - WINDOW_MS), at,
  );
  return added.length;
}

// Tar nyaste annonsen. Ett avbrutet försök tas om när tiden gått ut, men aldrig fler än fyra gånger.
const DUE = "status IN ('vantar', 'pagar') AND next_at <= ?1";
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
  return { version: ANALYSIS_VERSION, ...lot, models: await modelGroups(env, model_numbers), shipping_ore: ad.shipping_ore, pickup_only: ad.pickup_only, images: ad.images.length, images_read: 0 };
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

  out.added = await sweep(env, start);
  if (out.added) await countRows(db, out.added * 3, start);
  for (;;) {
    const t = now();
    if (t - start > maxMs) return { ...out, more: true };
    if (!(await one(db, `SELECT 1 AS x FROM analysis_jobs WHERE ${DUE} LIMIT 1`, iso(t)))) return out;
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
      const result = await analyse(env, job, { get, now: t });
      await finish(db, job, now(), result ? { status: "klar", result, run: 1 } : { status: "borta" });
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

export async function estimates(env, { limit = 50 } = {}) {
  const db = env.DB;
  const max = Math.min(Math.max(Number(limit) || 50, 1), 200);
  const [{ values }, rows] = await Promise.all([
    settingsOf(db),
    all(db, `SELECT j.*, h.price, h.price_kind, h.buy_now, e.data FROM (SELECT * FROM analysis_jobs WHERE status = 'klar' ORDER BY first_seen DESC LIMIT ?1) j
      LEFT JOIN scout_hits h ON j.source = 'tradera' AND h.id = CAST(j.external_id AS INTEGER)
      LEFT JOIN scout_external e ON j.source = e.source AND j.external_id = e.external_id ORDER BY j.first_seen DESC`, max),
  ]);
  const jobs = rows.map((r) => ({ ...r, result: JSON.parse(r.result) }));
  const numbers = [...new Set(jobs.flatMap((j) => j.result.models.map((m) => m.number)))];
  const prices = Object.fromEntries((numbers.length ? await all(db, "SELECT * FROM model_prices WHERE model_number IN (SELECT value FROM json_each(?1))", JSON.stringify(numbers)) : []).map((p) => [p.model_number, p]));
  return jobs.map((j) => ({ key: `${j.source}:${j.external_id}`, first_seen: j.first_seen, analysed_at: j.updated_at, result: j.result, estimate: valuate(j.result, adOf(j), { values, prices }) }));
}

export async function analysisStatus(env, now = Date.now()) {
  const db = env.DB;
  const [set, today, jobs, prices, last, recent] = await Promise.all([
    settingsOf(db),
    usageToday(db, now),
    all(db, "SELECT status, COUNT(*) AS n FROM analysis_jobs WHERE first_seen >= ?1 GROUP BY status", iso(now - WINDOW_MS)),
    one(db, "SELECT COUNT(*) AS n FROM model_prices"),
    one(db, "SELECT MAX(updated_at) AS at FROM analysis_jobs WHERE status = 'klar'"),
    estimates(env, { limit: 200 }),
  ]);
  const since = iso(now - WINDOW_MS);
  const mine = recent.filter((r) => r.first_seen >= since);
  return {
    enabled: set.enabled, values: set.values, jobs: Object.fromEntries(jobs.map((r) => [r.status, r.n])),
    calculated: mine.filter((r) => r.estimate.status === "klar").length, no_count: mine.filter((r) => r.estimate.status === "antal_saknas").length,
    today: { used: today.jobs, max: ANALYSIS_DAILY_JOBS }, full: rowsLeft(env, today) <= ROWS_PER_JOB, model_prices: prices.n, prices_day: set.prices_day, last_at: last.at,
  };
}

async function save(env, { enabled, values }, now) {
  if (enabled == null && values == null) throw new Error("Inget att ändra");
  if (enabled != null && typeof enabled !== "boolean") throw new Error("enabled ska vara sant eller falskt");
  const db = env.DB;
  if (values != null) {
    const next = mergeValues((await settingsOf(db)).values, values);
    await db.prepare("UPDATE analysis_settings SET data = ?1, updated_at = ?2 WHERE id = 1").bind(JSON.stringify(next), iso(now)).run();
  }
  if (enabled != null) await db.prepare("UPDATE analysis_settings SET enabled = ?1, updated_at = ?2 WHERE id = 1").bind(enabled ? 1 : 0, iso(now)).run();
  return { analysis: await analysisStatus(env, now) };
}

export async function analysis(env, body, now = Date.now()) {
  if (body.op === "analysis_save") return save(env, body, now);
  if (body.op === "analysis_list") return { rows: await estimates(env, body) };
  return { analysis: await analysisStatus(env, now) };
}
