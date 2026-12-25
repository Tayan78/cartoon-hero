// Bildtjänsten: varje minut tittar den efter bilder i kön och kör i så fall en omgång i containern.
import { DurableObject } from "cloudflare:workers";
import { ManualQueue } from "./manual.js";
import { pending, runImages } from "./run.js";

const PORT = 8080;

export class Vision extends DurableObject {
  async kick() {
    if (!(await this.ctx.storage.getAlarm())) await this.ctx.storage.setAlarm(Date.now());
  }

  async alarm() {
    const manual = this.manual;
    try {
      await manual.purge();
      if ((await manual.wanted()) || (await pending(this.env))) await runImages(this.env, this.machine(), { manual });
    } catch (err) {
      // Annonserna: inget eget nytt försök, schemat väcker kön igen inom en minut.
      console.error("bildanalysen", String(err?.message ?? err));
      await manual.strike();
    }
    if (await manual.waiting()) await this.ctx.storage.setAlarm(Date.now());
  }

  // ---------- Snabbvärdera ----------
  // Anropas av worker/src/quick.js. Bilderna ligger bara här, i objektets egen lagring, tills de är lästa.
  get manual() {
    return (this.queue ??= new ManualQueue(this.ctx.storage));
  }
  async quickWarm() {
    this.manual.keepWarm();
    await this.kick();
  }
  async quickStart(id, count) {
    await this.manual.start(id, count);
    await this.kick();
  }
  async quickImage(id, index, bytes) {
    await this.manual.put(id, index, bytes);
    await this.kick();
  }
  async quickStatus(id) {
    return this.manual.status(id);
  }

  // Containern, så som run.js använder den.
  machine() {
    const c = this.ctx.container;
    const call = async (path, body, ms) => {
      const res = await c.getTcpPort(PORT).fetch(`http://container${path}`, { method: body === undefined ? "GET" : "POST", body, signal: AbortSignal.timeout(ms) });
      const data = await res.json();
      if (!res.ok) throw Object.assign(new Error(data.error ?? `Containern svarade ${res.status}`), { image: res.status === 422 });
      return data;
    };
    return {
      call,
      stop: async () => {
        if (c.running) await c.destroy();
      },
      start: async (seconds) => {
        if (c.running) await c.destroy();
        c.start({ enableInternet: false, env: { MAX_SECONDS: String(seconds) } });
        c.monitor().catch(() => {}); // avslut syns i anropen
        const until = Date.now() + 60_000;
        for (;;) {
          try {
            return await call("/health", undefined, 20_000);
          } catch (err) {
            if (Date.now() > until) throw new Error(`Containern startade inte: ${String(err?.message ?? err).slice(0, 120)}`);
            await new Promise((ok) => setTimeout(ok, 500));
          }
        }
      },
    };
  }
}

export default {
  async scheduled(_event, env) {
    if (await pending(env)) await env.VISION.get(env.VISION.idFromName("main")).kick();
  },
};
