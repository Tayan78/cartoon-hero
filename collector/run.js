// En körning för en källa: lås → läs → jämför → spara → skicka. Sparar alltid före utskick.
// read() lämnar ett sidsvar eller en körning; i PR 1 finns inget sätt att hämta från nätet.
import { randomUUID } from "node:crypto";
import { applyRun } from "../lib/external/compare.js";
import { deliver } from "../lib/external/alert.js";

const READ_TIMEOUT_MS = 60_000;

function withTimeout(promise, ms) {
  let t;
  return Promise.race([promise, new Promise((_, no) => (t = setTimeout(() => no(new Error("timeout")), ms)))]).finally(() => clearTimeout(t));
}

// settings() = { mode, alerts, ceilingKr, perHour, eldrador } läses om före varje utskick.
export async function runSource({ source, store, settings, read, send, now = Date.now, timeoutMs = READ_TIMEOUT_MS }) {
  if (settings().mode === "off") return { skipped: "avstangd" };
  return store.withLock(async () => {
    const state = await store.load();
    const h = state.health[source] ?? {};
    if (h.halted) return { skipped: "stoppad", reason: h.halted };
    if (h.paused_until && Date.parse(h.paused_until) > now()) return { skipped: "pausad", until: h.paused_until };

    const observed_at = new Date(now()).toISOString();
    let run;
    try {
      run = await withTimeout(Promise.resolve().then(() => read({ run_id: randomUUID(), observed_at })), timeoutMs);
    } catch (err) {
      const reason = err.message === "timeout" ? "timeout" : "lasfel";
      await store.save({ ...state, health: { ...state.health, [source]: { ...h, last_attempt: observed_at, last_error: { at: observed_at, reason } } } });
      return { skipped: "fel", reason, detail: err.message };
    }
    if (run.source !== source) throw new Error("Körningen gäller en annan källa");
    // Avstängd medan sidan lästes: spara ingenting och skicka ingenting.
    const s = settings();
    if (s.mode === "off") return { skipped: "avstangd" };
    const r = applyRun(state, run, { mode: s.mode, now: now(), eldrador: s.eldrador, alerts: { enabled: s.alerts, ceilingKr: s.ceilingKr, perHour: s.perHour } });
    if (r.state !== state) {
      const health = r.state.health[source];
      if (run.stop) health.halted = run.error;
      if (run.pause_ms) health.paused_until = new Date(now() + run.pause_ms).toISOString();
      else delete health.paused_until;
      await store.save(r.state);
    }
    const delivery = send ? await deliver(store, send, { mode: () => settings().mode, enabled: () => settings().alerts, now }) : null;
    return { ...r, state: undefined, health: r.state.health[source], delivery };
  });
}

// Efter ett stopp (403, inloggning, verifiering) startar källan bara när någon bett om det.
export async function resume(store, source) {
  return store.withLock(async () => {
    const state = await store.load();
    const { halted, paused_until, ...health } = state.health[source] ?? {};
    await store.save({ ...state, health: { ...state.health, [source]: health } });
    return { resumed: Boolean(halted || paused_until) };
  });
}
