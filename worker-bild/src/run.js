// En omgång bildanalys: ta annonser ur image_jobs, hämta bilderna, låt containern räkna figurerna
// och spara antalen. Kön, spärrarna och räknarna ligger i databasen (docs/BILDANALYS.md).
import { combineImages } from "../../lib/lotvision.js";
import { groupOfModel } from "../../worker/src/analysis.js";
import { addUsage } from "../../worker/src/monitor.js";
import { ANALYSIS_DAILY_ROWS, DAILY_WRITE_BUDGET, IMAGE_DAILY_SECONDS, IMAGE_MANUAL_RESERVE, IMAGE_MIN_SECONDS, IMAGE_SESSION_SECONDS } from "../../worker/src/limits.js";

const HOUR = 3600_000;
const WINDOW_MS = 48 * HOUR;
const MAX_ATTEMPTS = 3;
const RETRY_MS = [5 * 60_000, 30 * 60_000];
const LEASE_MS = (IMAGE_SESSION_SECONDS + 60) * 1000;
const JOB_SECONDS = 100; // det längsta en annons med tio bilder brukar ta
const MANUAL_SECONDS = 25; // så mycket tid måste finnas kvar för en uppladdad bild
const ROWS_PER_JOB = 7;
const MAX_IMAGES = 10;
const MAX_BYTES = 10 * 1024 * 1024;
const ENCODER = "dinov2-small-2";
const PAGE = 400;
// Bara marknadsplatsernas egna bildservrar.
const HOSTS = /(^|\.)(vinted\.net|blocketcdn\.se|tradera\.net|tradera\.com)$/;

const iso = (t) => new Date(t).toISOString();
const all = async (db, sql, ...p) => (await db.prepare(sql).bind(...p).all()).results;
const one = async (db, sql, ...p) => (await all(db, sql, ...p))[0] ?? null;
// Kontrolleras i varje fråga: under en paus rörs inga jobb, inte ens av en omgång för Snabbvärdera, och efteråt
// tas bara annonser som upptäckts sedan värderingen slogs på (docs/ANALYSKO.md).
const OPEN = `EXISTS (SELECT 1 FROM analysis_settings WHERE id = 1 AND enabled = 1 AND vision = 1 AND image_jobs.first_seen >= COALESCE(resumed_at, ''))`;
const DUE = `status IN ('vantar', 'pagar') AND next_at <= ?1 AND ${OPEN}`;

// En annons som inte provats än får följa med innan dess egen väntan är slut, när containern ändå är igång.
const TAKE = `(${DUE} OR (status = 'vantar' AND attempts = 0 AND ${OPEN}))`;

// Har någon annons väntat så länge den får, och är analysen på? Då startar containern.
// Hur länge avgörs när annonsen läggs i kön (imageClass i worker/src/analysis.js).
export async function pending(env, now = Date.now()) {
  return Boolean(await one(env.DB, `SELECT 1 AS x FROM image_jobs WHERE ${DUE} LIMIT 1`, iso(now)));
}

// ---------- Containertiden ----------
// Hela omgången bokas innan containern startar, och det som blir över lämnas tillbaka. Avbryts
// omgången mitt i ligger bokningen kvar: taket kan bara slå till för tidigt, aldrig för sent.
// max: bakgrunden lämnar alltid en reserv åt Snabbvärdera.
async function book(db, now, max) {
  const day = iso(now).slice(0, 10);
  const used = Number((await one(db, "SELECT count FROM usage WHERE day = ?1 AND api = 'bild_sek'", day))?.count ?? 0);
  const seconds = Math.min(IMAGE_SESSION_SECONDS, max - used);
  if (seconds < IMAGE_MIN_SECONDS) return null;
  const r = await one(db, `INSERT INTO usage (day, api, count) VALUES (?1, 'bild_sek', ?2)
    ON CONFLICT(day, api) DO UPDATE SET count = usage.count + ?2 WHERE usage.count + ?2 <= ?3 RETURNING count`, day, seconds, max);
  return r && { day, seconds, used };
}
const refund = (db, b, used) => db.prepare("UPDATE usage SET count = MAX(0, count - ?2) WHERE day = ?1 AND api = 'bild_sek'").bind(b.day, Math.max(0, b.seconds - Math.ceil(used / 1000))).run();

async function rowsLeft(env, now) {
  const rows = await all(env.DB, "SELECT api, count FROM usage WHERE day = ?1 AND api IN ('d1_rows', 'd1_rows_analys')", iso(now).slice(0, 10));
  const n = Object.fromEntries(rows.map((r) => [r.api, Number(r.count) || 0]));
  return Math.min(ANALYSIS_DAILY_ROWS - (n.d1_rows_analys ?? 0), (Number(env.DAILY_WRITE_BUDGET) || DAILY_WRITE_BUDGET) - (n.d1_rows ?? 0));
}

// ---------- Referenserna ----------
// Vektorerna som redan finns i databaserna, med gruppen ur katalogen: figurigenkänningens
// (figure_refs) och butiksbildernas (image_vectors). Bara figurer med en entydig grupp.
export async function loadReferences(env, send) {
  const groups = new Map();
  const byItem = new Map();
  for (const r of await all(env.CATALOG, "SELECT item_id, base_number, animal_group, animal, item_type, sex_age, name_en, name_sv FROM item WHERE base_number IS NOT NULL")) {
    const g = r.item_type === "figure" ? groupOfModel(r) : null;
    const key = String(r.base_number);
    byItem.set(r.item_id, { g, model: key });
    groups.set(key, groups.has(key) && groups.get(key) !== g ? null : g);
  }
  let n = 0;
  const pass = async (rows) => {
    const out = rows.filter((r) => r.g).map((r) => [r.g, r.vec, r.model]);
    if (out.length) await send(out);
    n += out.length;
  };
  for (let after = 0; ; ) {
    const rows = await all(env.DB, "SELECT id, model, vec FROM figure_refs WHERE id > ?1 ORDER BY id LIMIT ?2", after, PAGE);
    if (!rows.length) break;
    after = rows[rows.length - 1].id;
    await pass(rows.map((r) => ({ g: groups.get(String(r.model)), vec: r.vec, model: String(r.model) })));
  }
  // En bild som används för flera modeller bevisar ingen av dem.
  for (let after = ""; ; ) {
    const rows = await all(env.CATALOG, `SELECT v.sha256, v.vec, MIN(k.item_id) AS item_id FROM image_vectors v
        JOIN reference_images b ON b.sha256 = v.sha256 AND b.blocked IS NULL
        JOIN market_listing_images i ON i.sha256 = v.sha256 AND i.version = (SELECT MAX(version) FROM market_import_runs WHERE status = 'aktiv')
        JOIN market_listings l ON l.version = i.version AND l.pid = i.pid AND l.kind NOT IN ('del_av_set', 'merch', 'presentkort', 'extern')
        JOIN market_item_links k ON k.pid = i.pid AND k.status IN ('candidate', 'verified') AND k.item_id IS NOT NULL
       WHERE v.encoder = ?1 AND v.sha256 > ?2 GROUP BY v.sha256 HAVING COUNT(DISTINCT k.item_id) = 1 ORDER BY v.sha256 LIMIT ?3`, ENCODER, after, PAGE);
    if (!rows.length) break;
    after = rows[rows.length - 1].sha256;
    await pass(rows.map((r) => ({ ...byItem.get(r.item_id), vec: r.vec })));
  }
  return n;
}

// ---------- Bilderna ----------
export async function fetchImage(url, { fetchImpl = fetch } = {}) {
  const u = new URL(url);
  if (u.protocol !== "https:" || !HOSTS.test(u.hostname)) throw Object.assign(new Error("Okänd bildserver"), { gone: true });
  const res = await fetchImpl(u.href, { redirect: "manual", signal: AbortSignal.timeout(15_000) });
  if (res.status !== 200) {
    await res.body?.cancel();
    throw Object.assign(new Error(`Bilden svarade ${res.status}`), { gone: res.status < 500 && res.status !== 429 });
  }
  if (Number(res.headers.get("content-length")) > MAX_BYTES) {
    await res.body?.cancel();
    throw Object.assign(new Error("För stor bild"), { gone: true });
  }
  const bytes = await res.arrayBuffer();
  if (bytes.byteLength > MAX_BYTES) throw Object.assign(new Error("För stor bild"), { gone: true });
  return bytes;
}

async function look(job, machine, { getImage, timeLeft, first }) {
  const seen = [];
  const errors = [];
  const urls = JSON.parse(job.urls ?? "[]").slice(0, MAX_IMAGES);
  for (const url of urls) {
    await first(); // dina egna bilder går före, även mitt i en annons
    if (timeLeft() < 25) break;
    let bytes;
    try {
      bytes = await getImage(url);
    } catch (err) {
      errors.push(err);
      continue;
    }
    try {
      seen.push(await machine.call("/analyse", bytes, 60_000));
    } catch (err) {
      if (!err.image) throw err; // containern är borta: annonsen tas om
      errors.push(Object.assign(err, { gone: true }));
    }
  }
  if (!seen.length) {
    if (!urls.length || (errors.length && errors.every((e) => e.gone))) return { status: "borta", error: errors[0]?.message ?? "Inga bilder" };
    throw errors[0] ?? new Error("Tiden räckte inte");
  }
  return { status: "klar", result: { counts: combineImages(seen.map((s) => s.counts)), images: urls.length, images_read: seen.length, figures: Math.max(...seen.map((s) => s.figures)) } };
}

// ---------- Kön ----------
// Den som fick kortast väntan först (hela minuter mellan köad och senaste start), sedan nyast.
const claim = (db, now) =>
  one(db, `UPDATE image_jobs SET status = 'pagar', attempts = attempts + 1, next_at = ?2, updated_at = ?1
      WHERE (source, external_id) = (SELECT source, external_id FROM image_jobs WHERE ${TAKE} AND attempts < ${MAX_ATTEMPTS} ORDER BY ROUND((julianday(next_at) - julianday(updated_at)) * 1440), first_seen DESC LIMIT 1) RETURNING *`, iso(now), iso(now + LEASE_MS));
// Bildlänkarna töms när annonsen är färdig. Ändrades bilderna under tiden görs den om.
const finish = (db, job, now, { status, next_at = job.next_at, error = null, result = null }) =>
  db.prepare("UPDATE image_jobs SET status = ?3, next_at = ?4, updated_at = ?5, error = ?6, result = ?7, urls = CASE WHEN ?3 = 'vantar' THEN urls END WHERE source = ?1 AND external_id = ?2 AND status = 'pagar' AND attempts = ?8 AND input_key = ?9")
    .bind(job.source, job.external_id, status, next_at, iso(now), error, result && JSON.stringify(result), job.attempts, job.input_key).run();

// manual = kön för Snabbvärdera (manual.js). Den går alltid före annonserna och delar container med dem.
export async function runImages(env, machine, { now = Date.now, getImage = fetchImage, manual = null } = {}) {
  const db = env.DB;
  const out = { done: 0, failed: 0 };
  const start = now();
  // Städning utan container: för gamla annonser och försök som avbrutits för många gånger.
  await db.prepare(`UPDATE image_jobs SET status = CASE WHEN first_seen < ?2 THEN 'for_gammal' ELSE 'fel' END, error = COALESCE(error, 'avbruten'), urls = NULL, updated_at = ?1 WHERE ${DUE} AND (first_seen < ?2 OR attempts >= ${MAX_ATTEMPTS})`).bind(iso(start), iso(start - WINDOW_MS)).run();
  const wanted = Boolean(manual && (await manual.wanted()));
  if (!wanted && !(await pending(env, start))) return out;
  if (!wanted && (await rowsLeft(env, start)) <= ROWS_PER_JOB) return { ...out, stopped: "skrivtak" };
  const references = [];
  const load = () => loadReferences(env, async (rows) => references.push(JSON.stringify(rows)));
  if (!wanted) {
    await load();
    if (!references.length) return { ...out, stopped: "referenser saknas" };
  }

  const t0 = now();
  const booking = await book(db, t0, wanted ? IMAGE_DAILY_SECONDS : IMAGE_DAILY_SECONDS - IMAGE_MANUAL_RESERVE);
  if (!booking) {
    if (wanted) await manual.failAll("Dagens tid för bildanalys är slut. Fyll i antalen själv.");
    return { ...out, stopped: "dygnstak" };
  }
  const timeLeft = () => booking.seconds - (now() - t0) / 1000;
  // Tar alla uppladdade bilder som väntar.
  const first = async () => {
    for (;;) {
      const item = manual && timeLeft() > MANUAL_SECONDS ? await manual.next() : null;
      if (!item) return;
      await addUsage(db, { bilder_manuell: 1 }, now());
      try {
        await manual.done(item, await machine.call("/analyse", item.bytes, 60_000));
      } catch (err) {
        if (!err.image) throw err; // containern är borta: bilden ligger kvar i kön
        await manual.done(item, { error: "Bilden går inte att läsa" });
      }
    }
  };
  try {
    // Väntar någon på svaret startar containern medan referenserna hämtas.
    if (wanted) {
      await Promise.all([machine.start(booking.seconds), load()]);
      if (!references.length) throw new Error("Referenser saknas");
    } else await machine.start(booking.seconds);
    for (const rows of references) await machine.call("/refs", rows, 20_000);
    // Kallstarten: tiden från bokning till att containern kan läsa en bild.
    await addUsage(db, { bild_starter: 1, bild_start_sek: Math.ceil((now() - t0) / 1000) }, t0);
    manual?.setReady(true);
    for (;;) {
      await first();
      // Du väljer bilder just nu: håll containern varm i stället för att börja på en annons.
      if (manual && timeLeft() > MANUAL_SECONDS && (await manual.warm())) {
        await manual.wait();
        await machine.call("/health", undefined, 5000);
        continue;
      }
      if (!(timeLeft() > JOB_SECONDS || (!wanted && !out.done && !out.failed))) return out;
      // Annonser får följa med i en varm container, men aldrig ta av reserven.
      if (wanted && (!(await pending(env, now())) || booking.used + (now() - t0) / 1000 + JOB_SECONDS > IMAGE_DAILY_SECONDS - IMAGE_MANUAL_RESERVE)) return out;
      if ((await rowsLeft(env, now())) <= ROWS_PER_JOB) return { ...out, stopped: "skrivtak" };
      const job = await claim(db, now());
      if (!job) return out;
      await addUsage(db, { bilder: 1, d1_rows: ROWS_PER_JOB, d1_rows_analys: ROWS_PER_JOB }, now());
      try {
        const t = now();
        const seen = await look(job, machine, { getImage, timeLeft, first });
        if (seen.result) seen.result.seconds = Math.round((now() - t) / 1000);
        await finish(db, job, now(), seen);
        out.done++;
      } catch (err) {
        out.failed++;
        const error = String(err?.message ?? err).slice(0, 200);
        const last = job.attempts >= MAX_ATTEMPTS;
        await finish(db, job, now(), last ? { status: "fel", error } : { status: "vantar", next_at: iso(now() + RETRY_MS[job.attempts - 1]), error });
        await machine.call("/health", undefined, 5000); // svarar den inte avslutas omgången
      }
    }
  } finally {
    manual?.setReady(false);
    await machine.stop().catch((err) => console.error("containern stannade inte", String(err?.message ?? err)));
    await refund(db, booking, now() - t0);
  }
}
