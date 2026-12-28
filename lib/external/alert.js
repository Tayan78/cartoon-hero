// Snabbnotis för externa annonser: beslut, text och utskickskö. Skickar inget själv –
// transporten skickas in (simulerad i PR 1). Vid okänd leverans görs aldrig ett nytt försök.
import { itemUrl, kr } from "./contract.js";
import { sourceName } from "./assess.js";
import { inSwedish } from "./swedish.js";

// Gäller varupriset. Blocket har fler hela partier med stall och hästar, därför ett högre tak.
export const ALERT_CEILING_KR = { vinted: 500, blocket: 1500 };
export const ALERTS_PER_HOUR = 5; // per källa
export const ALERT_TTL_MS = 15 * 60 * 1000;
export const ALERT_MAX_AGE_MIN = 24 * 60; // en gammal annons som dyker upp är inget snabbfynd
const PRICE_BLOCK = ["pris_saknas", "symboliskt_pris", "prisfel", "styckpris", "prisgrund_oklar", "kan_vara_styckpris"];

// Alla skäl redovisas, så att Drift kan visa varför en notis uteblev.
export function alertDecision(row, { mode = "off", enabled = false, ceilingKr = ALERT_CEILING_KR[row.source], perHour = ALERTS_PER_HOUR, catchup = false, outbox = [], now = Date.now() } = {}) {
  const blocked = [];
  if (mode !== "live") blocked.push(`lage_${mode}`);
  if (!enabled) blocked.push("notiser_av");
  if (row.origin === "baseline") blocked.push("baslinje");
  if (row.label != null) blocked.push("redan_markt");
  if (row.promoted_first) blocked.push("betald_placering");
  if (catchup) blocked.push("uppsamlad");
  if (row.seen_age_min > ALERT_MAX_AGE_MIN) blocked.push("aldre_annons");
  if (row.reasons.includes("eldrador")) blocked.push("eldrador");
  if (row.tier !== "granska_forst") blocked.push("ej_tydlig");
  for (const r of PRICE_BLOCK) if (row.reasons.includes(r)) blocked.push(r);
  const ceiling = Number(ceilingKr);
  if (!Number.isFinite(ceiling) || ceiling <= 0) blocked.push("tak_noll");
  else if (row.price_ore != null && row.price_ore > ceiling * 100) blocked.push("over_tak");
  const recent = outbox.filter((o) => o.source === row.source && now - Date.parse(o.created_at) < 3600_000).length;
  if (!blocked.length && recent >= perHour) blocked.push("timtak");
  return { send: blocked.length === 0, blocked };
}

const clock = (iso) => new Date(iso).toLocaleTimeString("sv-SE", { timeZone: "Europe/Stockholm", hour: "2-digit", minute: "2-digit" }).replace(":", ".");
const whole = (n) => kr(Math.round(n / 100) * 100);

// Samma form som bevakningens notiser (title, message, click, priority). Texten är ren text;
// worker/src/watch.js:telegramMessage kodar den för Telegram.
export function alertMessage(row) {
  const cost = row.incl_fee_ore != null ? `${whole(row.incl_fee_ore)} inkl. avgift + ${row.shipping_ore != null ? `${whole(row.shipping_ore)} frakt` : "okänd frakt"}` : "Frakt och eventuell avgift tillkommer";
  const sv = inSwedish(row.title)?.title;
  const title = sv ? `${sv.slice(0, 250)} (${row.title.slice(0, 250)})` : row.title.slice(0, 250);
  return {
    title: `🔎 ${sourceName(row.source)} · ${whole(row.price_ore)}`,
    message: `${title}\n${cost} · Upptäckt ${clock(row.first_seen)}`,
    click: itemUrl(row.source, row.external_id),
    priority: 4,
  };
}

export const queueAlert = (row, event, now) => ({
  id: event.id, channel: "telegram", source: row.source, key: row.key, status: "vantar", attempts: 0,
  created_at: new Date(now).toISOString(), expires_at: new Date(now + ALERT_TTL_MS).toISOString(), message: alertMessage(row),
});

// Skickar det som väntar. store = { load, save }. Statusen sparas före och efter varje
// utskick: ett avbrott däremellan ger "osaker", aldrig en blind omsändning.
//   send(message) → sant vid accepterad notis; kastar { rejected: true } vid säkert nej.
//   mode() och enabled() frågas precis före varje utskick, så att en avstängning gäller direkt.
export async function deliver(store, send, { mode, enabled, now = Date.now } = {}) {
  let state = await store.load();
  const update = async (id, patch) => {
    state = { ...state, outbox: state.outbox.map((o) => (o.id === id ? { ...o, ...patch } : o)) };
    await store.save(state);
  };
  const out = { sent: 0, uncertain: 0, failed: 0, stopped: 0, expired: 0 };
  for (const { id, status, expires_at } of [...state.outbox]) {
    if (status === "skickas") {
      await update(id, { status: "osaker" });
      out.uncertain++;
      continue;
    }
    if (status !== "vantar") continue;
    if (Date.parse(expires_at) <= now()) {
      await update(id, { status: "utgangen" });
      out.expired++;
      continue;
    }
    if (mode?.(id) !== "live" || !enabled?.(id)) {
      await update(id, { status: "stoppad" });
      out.stopped++;
      continue;
    }
    const entry = state.outbox.find((o) => o.id === id);
    await update(id, { status: "skickas", attempts: entry.attempts + 1 });
    let result;
    try {
      result = (await send(entry.message)) ? "skickad" : "misslyckad";
    } catch (err) {
      result = err?.rejected ? "misslyckad" : "osaker";
    }
    await update(id, { status: result, ...(result === "skickad" ? { sent_at: new Date(now()).toISOString() } : {}) });
    out[{ skickad: "sent", misslyckad: "failed", osaker: "uncertain" }[result]]++;
  }
  return out;
}
