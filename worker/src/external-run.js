// Läser Vinteds och Blockets söksidor på schema och skickar notiser för nya fynd
// (docs/EXTERNA-KALLOR.md). Körs av Cloudflares minutschema, helt skilt från Traderas bevakning.
// Bara den öppna söksidan, utan inloggning eller kakor. Säger sajten nej stannar källan.
import { SOURCES } from "../../lib/external/contract.js";
import { toBatches } from "../../lib/external/batch.js";
import { SEARCH_URL, readPage } from "../../collector/read.js";
import { budget, ingest, sourceRow } from "./external.js";

// Vinted svarade "för många anrop" (429) flera gånger första dygnet med tre minuter.
export const INTERVAL_S = { vinted: 360, blocket: 180 };
const SLACK_MS = 20_000; // schemat går varje minut men inte på sekunden
const TIMEOUT_MS = 30_000;
const SEND_TIMEOUT_MS = 20_000;
const MAX_PAGE = 10 * 1024 * 1024;
const MAX_WAIT_MS = 60 * 60 * 1000;
const UA = "Mozilla/5.0 (compatible; Inkoparen/1.0)";

const iso = (t) => new Date(t).toISOString();

async function readCapped(res) {
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let size = 0;
  let html = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return html + decoder.decode();
    size += value.byteLength;
    if (size > MAX_PAGE) {
      await reader.cancel().catch(() => {});
      throw new Error("for_stor_sida");
    }
    html += decoder.decode(value, { stream: true });
  }
}

async function readSource(source, meta, now, fetchImpl) {
  const url = SEARCH_URL[source];
  try {
    // Omdirigeringar följs inte: en flytt till inloggning eller en annan adress ska synas som fel.
    const res = await fetchImpl(url, { redirect: "manual", signal: AbortSignal.timeout(TIMEOUT_MS), headers: { "User-Agent": UA, Accept: "text/html", "Accept-Language": "sv-SE,sv;q=0.9" } });
    if (res.status !== 200) {
      await res.body?.cancel().catch(() => {});
      return readPage(source, { status: res.status, retry_after: res.headers.get("retry-after") }, meta, now);
    }
    return readPage(source, { status: 200, url, html: await readCapped(res) }, meta, now);
  } catch (err) {
    const error = err?.name === "TimeoutError" ? "timeout" : err?.message === "for_stor_sida" ? "for_stor_sida" : "lasfel";
    return { ...readPage(source, { status: 500 }, meta, now), error, pause_ms: undefined };
  }
}

// Tar turen om källan är på och det är dags. Nästa tid sätts i samma skrivning, så två
// körningar kan aldrig läsa samtidigt. fails nollas först när läsningen är sparad, så att ett
// avbrott syns i Drift.
async function claim(db, source, now) {
  const { results } = await db.prepare(
    `UPDATE scout_sources SET last_at = ?2, next_at = ?3, fails = fails + 1
     WHERE source = ?1 AND mode IN ('shadow', 'live') AND halted IS NULL AND next_at <= ?2 RETURNING fails`,
  ).bind(source, iso(now), iso(now + INTERVAL_S[source] * 1000 - SLACK_MS)).all();
  return results[0] ?? null;
}

export async function runSource(env, source, { now = Date.now, fetchImpl = fetch, send, random = Math.random } = {}) {
  const db = env.DB;
  const start = now();
  const turn = await claim(db, source, start);
  if (!turn) return { skipped: "inte_dags" };
  const setFails = (n) => db.prepare("UPDATE scout_sources SET fails = ?2 WHERE source = ?1").bind(source, n).run();
  if ((await budget(env, start)).left <= 0) {
    await setFails(turn.fails - 1); // syns som fullt skrivtak, inte som ett avbrott
    return { skipped: "skrivtak" };
  }
  const run = await readSource(source, { run_id: crypto.randomUUID(), observed_at: iso(start) }, start, fetchImpl);

  let result;
  let failed = !run.complete;
  try {
    // ingest läser läget på nytt: stängde du av under tiden sparas och skickas ingenting.
    for (const b of toBatches({ ...run, interval_s: INTERVAL_S[source] })) result = await ingest(env, b, now(), { fetched: true });
  } catch (err) {
    if (err?.status === 409) return { skipped: "avstangd" };
    failed = true;
    result = { error: "sparades_inte" };
  }
  if (run.stop) {
    await db.prepare("UPDATE scout_sources SET halted = ?2 WHERE source = ?1 AND mode <> 'off'").bind(source, run.error).run();
  } else if (failed) {
    // Allt längre väntan vid fel, med spridning. 429 väntar minst så länge sajten ber om.
    const { fails } = turn;
    const wait = Math.max(run.pause_ms ?? 0, Math.min(INTERVAL_S[source] * 1000 * 2 ** Math.min(fails, 10), MAX_WAIT_MS) * (0.8 + 0.4 * random()));
    await db.prepare("UPDATE scout_sources SET fails = ?2, next_at = ?3 WHERE source = ?1").bind(source, fails, iso(start + wait)).run();
  } else {
    await setFails(0);
  }
  const delivery = send ? await deliver(env, source, { send, now }) : null;
  return { ...result, delivery };
}

// Skickar väntande notiser. Statusen ändras före utskicket: avbryts det blir leveransen
// "osaker" och skickas aldrig om. Läget läses före varje utskick.
export async function deliver(env, source, { send, now = Date.now }) {
  const db = env.DB;
  const set = (id, from, to) => db.prepare("UPDATE scout_outbox SET status = ?3, updated_at = ?4 WHERE id = ?1 AND status = ?2 RETURNING message").bind(id, from, to, iso(now())).all().then((r) => r.results[0]);
  const { results } = await db.prepare("SELECT id, status, updated_at, expires_at FROM scout_outbox WHERE source = ?1 AND status IN ('vantar', 'skickas') ORDER BY created_at").bind(source).all();
  const out = {};
  const add = (status) => (out[status] = (out[status] ?? 0) + 1);
  for (const o of results) {
    if (o.status === "skickas") {
      if (now() - Date.parse(o.updated_at) > 2 * SEND_TIMEOUT_MS && (await set(o.id, "skickas", "osaker"))) add("osaker");
      continue;
    }
    if (Date.parse(o.expires_at) <= now()) {
      if (await set(o.id, "vantar", "utgangen")) add("utgangen");
      continue;
    }
    const s = await sourceRow(db, source);
    if (s.mode !== "live" || !s.alerts || s.halted || String(env.LOT_SCOUT ?? "") !== "1") {
      if (await set(o.id, "vantar", "stoppad")) add("stoppad");
      continue;
    }
    const mine = await set(o.id, "vantar", "skickas");
    if (!mine) continue; // någon annan hann före
    let status;
    let timer;
    try {
      const via = await Promise.race([send(JSON.parse(mine.message)), new Promise((_, no) => (timer = setTimeout(() => no(new Error("timeout")), SEND_TIMEOUT_MS)))]);
      status = via ? "skickad" : "misslyckad";
    } catch {
      status = "osaker";
    } finally {
      clearTimeout(timer);
    }
    await set(o.id, "skickas", status);
    add(status);
  }
  return out;
}

// Anropas varje minut. En källa som går fel hindrar aldrig den andra.
export async function externalTick(env, opts) {
  const out = {};
  if (!env.DB) return out;
  for (const source of Object.keys(SOURCES)) out[source] = await runSource(env, source, opts).catch((err) => ({ error: String(err?.message ?? err) }));
  return out;
}
