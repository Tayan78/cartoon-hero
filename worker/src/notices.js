// Vilka nya Tradera-annonser är värda en notis? (docs/NOTISER.md)
// Samma gallring som i Partier (lib/lotgate.js), på det sökningen redan har gett: inga extra anrop och ingen AI.
// Ren logik. Bevakningen sparar läget och skickar bara när NOTICE_MODE är "live".
import { scoutAlert } from "../../lib/lotscout.js";
import { gate, traderaAd } from "../../lib/lotgate.js";
import { scoutRow } from "./scout.js";

export const CEILING = 500; // kr, standard för SCOUT_MAX_SEK
export const PER_SELLER = 2; // per säljare och dygn, sedan en samlad notis
export const PER_HOUR = 5; // alla notiser tillsammans
export const DIGEST_HOUR = 18; // svensk tid: C samlas till en notis per dygn
const QUIET_MS = 10 * 60_000; // så länge ska säljaren ha varit tyst innan den samlade notisen går
const HOUR = 3600_000;
const DAYS_KEPT = 14;
const LOG_MAX = 100;

// Provläge är standard. Ett tak på 0 kr stoppar all utskick även i skarpt läge.
export const ceilingOf = (env) => Number(env?.SCOUT_MAX_SEK ?? CEILING);
export const isLive = (env) => String(env?.NOTICE_MODE ?? "") === "live" && ceilingOf(env) > 0;
export const openNotices = (saved) => ({ day: null, sellers: {}, sent: [], digest: 0, digest_day: null, days: {}, log: [], ...saved });

// Dygn och timme i svensk tid.
const clock = (now) => {
  const [day, time] = new Date(now).toLocaleString("sv-SE", { timeZone: "Europe/Stockholm" }).split(" ");
  return { day, hour: Number(time.slice(0, 2)) };
};

// Nya annonser in, det som ska skickas ut. Ändrar state. Svarar { messages, changed, candidates }.
export function runNotices(state, items, { now = Date.now(), ceiling = CEILING, appUrl = "" } = {}) {
  const { day, hour } = clock(now);
  const messages = [];
  let changed = false;
  let candidates = 0;
  if (state.day !== day) {
    state.day = day;
    // Den som väntar på sin samlade notis följer med över midnatt.
    state.sellers = Object.fromEntries(Object.entries(state.sellers).filter(([, s]) => s.extra && !s.told));
    changed = true;
  }
  state.sent = state.sent.filter((t) => now - t < HOUR);
  const note = (outcome, more = {}) => {
    const d = (state.days[day] ??= {});
    d[outcome] = (d[outcome] ?? 0) + 1;
    for (const old of Object.keys(state.days).sort().slice(0, -DAYS_KEPT)) delete state.days[old];
    state.log = [...state.log, { at: new Date(now).toISOString(), outcome, ...more }].slice(-LOG_MAX);
    changed = true;
  };
  const room = () => state.sent.length < PER_HOUR;
  const send = (message) => {
    state.sent.push(now);
    messages.push({ priority: 4, ...message });
  };

  for (const item of items) {
    const alert = scoutAlert(item, ceiling, now);
    if (!alert) continue;
    candidates++;
    const row = scoutRow(item);
    const g = gate(traderaAd({ ...row, first_seen: new Date(now).toISOString() }), { now });
    const ad = { id: row.id, kr: row.buy_now, prio: g.prio, why: g.why[0] };
    // Rubrikens lista med sökord säger inget om antalet.
    if (row.b_reasons.split(",").includes("sokordslista")) note("sokord", ad);
    else if (!g.prio) note("bort", ad);
    else if (g.prio === "C") (state.digest++, note("samlas", ad));
    else {
      const s = row.seller_id ? (state.sellers[row.seller_id] ??= { n: 0, extra: 0, last: 0, told: false }) : null;
      if (s && s.n >= PER_SELLER) {
        if (!s.told) Object.assign(s, { extra: s.extra + 1, last: now });
        note("saljare", ad);
      } else if (!room()) (state.digest++, note("timtak", ad));
      else {
        if (s) s.n++;
        note("direkt", ad);
        send({ ...alert, title: alert.title.replace("🔎", `🔎 ${g.prio} ·`), message: `${alert.message}\n${[g.why[0], g.price[0]].filter(Boolean).join(" ")}` });
      }
    }
  }

  const app = appUrl ? { click: `${appUrl}/#scout` } : {};
  for (const s of Object.values(state.sellers)) {
    if (!s.extra || s.told || now - s.last < QUIET_MS || !room()) continue;
    s.told = true;
    note("saljarnotis", { n: s.extra });
    send({ title: `🔎 ${s.extra} till från samma säljare`, message: "Säljaren har lagt ut fler partier. De ligger i Inköparen.", ...app });
  }
  if (hour >= DIGEST_HOUR && state.digest_day !== day && state.digest && room()) {
    note("dygnsnotis", { n: state.digest });
    send({ title: `🔎 ${state.digest} nya att titta på i Inköparen`, message: "Möjliga partier sedan förra sammanställningen.", ...app });
    Object.assign(state, { digest: 0, digest_day: day });
    changed = true;
  }
  return { messages, changed, candidates };
}

// Till Drift. Inga rubriker: de sparas aldrig.
export const noticesStatus = (env, state) => ({ live: isLive(env), ceiling: ceilingOf(env), waiting: state?.digest ?? 0, days: state?.days ?? {}, log: (state?.log ?? []).slice(-20).reverse() });
