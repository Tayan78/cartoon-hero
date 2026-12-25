// Kön för Snabbvärdera: dina uppladdade bilder, i bildtjänstens egen lagring (privat, ingen länk).
// Varje bild raderas så fort den är läst eller har misslyckats. Bara antalen och ramarnas lägen blir kvar, i ett dygn.
const MAX_BYTES = 1_500_000; // lagringen tar högst 2 MB per värde
const MAX_WAITING = 30;
const WARM_MS = 60_000;
const IMAGE_TTL_MS = 60 * 60_000;
const RESULT_TTL_MS = 24 * 60 * 60_000;
const MAX_STRIKES = 2;

const pad = (n) => String(n).padStart(15, "0");
const nr = (i) => String(i).padStart(2, "0");

export class ManualQueue {
  constructor(storage, { now = Date.now, waitMs = 10_000 } = {}) {
    Object.assign(this, { storage, now, waitMs, warmUntil: 0, ready: false, busy: null, wake: null });
  }

  keepWarm() {
    this.warmUntil = this.now() + WARM_MS;
  }
  warm() {
    return this.warmUntil > this.now();
  }
  async waiting() {
    return (await this.storage.list({ prefix: "img:", limit: 1 })).size > 0;
  }
  async wanted() {
    return this.warm() || (await this.waiting());
  }
  setReady(on) {
    this.ready = on;
  }

  async start(id, count) {
    if (await this.storage.get(`lot:${id}`)) throw new Error("Värderingen har redan startat");
    await this.storage.put(`lot:${id}`, { at: this.now(), count });
    this.keepWarm();
  }

  async put(id, index, bytes) {
    const lot = await this.storage.get(`lot:${id}`);
    if (!lot) throw new Error("Värderingen finns inte längre. Börja om.");
    if (!Number.isInteger(index) || index < 0 || index >= lot.count) throw new Error("Okänd bild");
    if (!(bytes?.byteLength > 0) || bytes.byteLength > MAX_BYTES) throw new Error("Bilden är för stor");
    // En omsändning efter ett tappat svar ska inte läsas två gånger.
    if ((await this.storage.get(`got:${id}:${nr(index)}`)) != null) return;
    if ((await this.count("got:")) - (await this.count("res:")) >= MAX_WAITING) throw new Error("För många bilder väntar. Försök igen om en stund.");
    await this.storage.put({ [`img:${pad(this.now())}:${id}:${nr(index)}`]: bytes, [`got:${id}:${nr(index)}`]: this.now() });
    this.keepWarm();
    this.wake?.();
  }

  async next() {
    const [entry] = await this.storage.list({ prefix: "img:", limit: 1 });
    if (!entry) return null;
    const [key, bytes] = entry;
    const [, , id, index] = key.split(":");
    this.busy = { id, index: Number(index) };
    return { key, id, index, bytes };
  }

  async done({ key, id, index }, answer) {
    const result = answer.error ? { error: answer.error } : { counts: answer.counts, figures: answer.figures, models: answer.models ?? [], size: answer.size, boxes: answer.boxes };
    await this.storage.put(`res:${id}:${index}`, result);
    await this.storage.delete(key);
    await this.storage.delete("strikes");
    this.busy = null;
    // Klar: containern behöver inte stå och vänta.
    const lot = await this.storage.get(`lot:${id}`);
    if (lot && (await this.count(`res:${id}:`)) >= lot.count && !(await this.waiting())) this.warmUntil = 0;
  }

  // Omgången gick fel. Bilderna får ett försök till, sedan får du besked i stället för att vänta.
  async strike() {
    this.busy = null;
    if (!(await this.waiting())) {
      this.warmUntil = 0;
      return;
    }
    const n = ((await this.storage.get("strikes")) ?? 0) + 1;
    if (n >= MAX_STRIKES) await this.failAll("Bildtjänsten svarar inte. Fyll i antalen själv eller försök igen senare.");
    else await this.storage.put("strikes", n);
  }

  async failAll(error) {
    for (;;) {
      const item = await this.next();
      if (!item) break;
      await this.done(item, { error });
    }
    this.warmUntil = 0;
  }

  // Väntar på nästa bild, men aldrig så länge att containern hinner stänga av sig själv.
  async wait() {
    await new Promise((ok) => {
      const t = setTimeout(ok, this.waitMs);
      this.wake = () => (clearTimeout(t), ok());
    });
    this.wake = null;
  }

  async status(id) {
    const lot = await this.storage.get(`lot:${id}`);
    if (!lot) return null;
    const got = await this.storage.list({ prefix: `res:${id}:` });
    const images = Array.from({ length: lot.count }, (_, i) => got.get(`res:${id}:${nr(i)}`) ?? null);
    return { count: lot.count, done: got.size, images, ready: this.ready, reading: this.busy?.id === id ? this.busy.index : null, seconds: Math.round((this.now() - lot.at) / 1000) };
  }

  async count(prefix) {
    return (await this.storage.list({ prefix })).size;
  }

  // Skyddsnät: en bild som blivit liggande raderas efter en timme, antalen efter ett dygn.
  async purge() {
    const t = this.now();
    for (;;) {
      const [entry] = await this.storage.list({ prefix: "img:", limit: 1 });
      if (!entry || Number(entry[0].split(":")[1]) > t - IMAGE_TTL_MS) break;
      const [, , id, index] = entry[0].split(":");
      await this.done({ key: entry[0], id, index }, { error: "Bilden hann inte läsas" });
    }
    for (const [key, lot] of await this.storage.list({ prefix: "lot:" })) {
      if (lot.at > t - RESULT_TTL_MS) continue;
      const id = key.slice(4);
      const old = [...(await this.storage.list({ prefix: `res:${id}:` })).keys(), ...(await this.storage.list({ prefix: `got:${id}:` })).keys()];
      for (const k of [key, ...old]) await this.storage.delete(k);
    }
  }
}
