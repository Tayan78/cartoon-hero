// Inköparen söker nya Schleich-partier och skickar endast Scout-notiser.
import { DurableObject } from "cloudflare:workers";
import { searchAdvanced } from "../../lib/tradera.js";
import { addUsage } from "./monitor.js";
import { kickAnalyzer } from "./analysis.js";
import { CEILING, ceilingOf, isLive, noticesStatus, openNotices, runNotices } from "./notices.js";
import { openState, packState, scoutEnabled, scoutPoll } from "./scout.js";
import { SCOUT_DAILY_MAX } from "./limits.js";
import { chatFromUpdates, pageOrder, pickOrderBy, searchBody, telegramMessage } from "./watch.js";

const INTERVAL_MS = 30_000; // 50 nyaste per sökning räcker gott för 30 s
const SEEN_MAX = 5000; // senast sedda annonser (räcker gott för 50 per sökning)
const USAGE_FLUSH_MS = 5 * 60_000; // så ofta skrivs anropen till databasen

export class Watcher extends DurableObject {
  async fetch(request) {
    const url = new URL(request.url);
    const path = url.pathname;
    if (path === "/ensure") {
      await this.ensure();
      return new Response("ok");
    }
    if (path === "/status") return Response.json(await this.status());
    if (path === "/test") {
      const via = await this.notify({ title: "Test från Inköparen", message: "Telegram är primär kanal för nya Schleich-partier.", priority: 4 });
      if (via) return new Response(`Testnotis skickad via ${via}`);
      const [tg, nt] = await Promise.all([this.ctx.storage.get("telegram_error"), this.ctx.storage.get("notify_error")]);
      return new Response(`Kunde inte skicka: ${[tg && `Telegram: ${tg}`, nt].filter(Boolean).join(" · ")}`);
    }
    if (path === "/telegram") return new Response(await this.linkTelegram());
    if (path === "/pause" || path === "/resume") {
      await this.ctx.storage.put("paused", path === "/pause");
      if (path === "/resume") await this.ensure();
      return new Response(path === "/pause" ? "Pausad" : "Igång");
    }
    return new Response("Loppisskannerns bevakning. /status, /test, /test?annons=1, /telegram, /pause, /resume");
  }

  // Startar timern om den inte går (anropas varje minut av Cloudflares schema).
  async ensure() {
    const alarm = await this.ctx.storage.getAlarm();
    if (!alarm || alarm < Date.now() - 60_000) await this.ctx.storage.setAlarm(Date.now() + 1000);
  }

  async alarm() {
    const s = this.ctx.storage;
    try {
      if (!(await s.get("paused"))) await this.poll();
    } catch (err) {
      this.count("fel_bevakning");
      await s.put("last_error", { at: new Date().toISOString(), message: String(err?.message ?? err) });
    } finally {
      await this.flushUsage().catch(() => {}); // timern ska alltid sättas
      await s.setAlarm(Date.now() + INTERVAL_MS);
    }
  }

  // Anrop räknas i minnet, sparas i bevakningens lagring efter varje händelse och skrivs samlat
  // till databasen (översikten i appen). Cloudflare tömmer minnet mellan sökningarna, så inget
  // som ska räknas får ligga kvar enbart där.
  count(api, n = 1) {
    this.usage ??= {};
    this.usage[api] = (this.usage[api] ?? 0) + n;
  }
  counted(fn, api) {
    return (...args) => (this.count(api), fn(...args));
  }
  async saveUsage(now = Date.now()) {
    if (!this.usage) return;
    const add = this.usage;
    this.usage = null;
    const saved = (await this.ctx.storage.get("usage")) ?? { since: now, counts: {} };
    for (const [api, n] of Object.entries(add)) saved.counts[api] = (saved.counts[api] ?? 0) + n;
    await this.ctx.storage.put("usage", saved);
  }
  // Dras av först när databasen har svarat: ett fel ger ett nytt försök, inte tappade anrop.
  async flushUsage(now = Date.now()) {
    const s = this.ctx.storage;
    await this.saveUsage(now);
    const sent = structuredClone(await s.get("usage"));
    const day = (t) => new Date(t).toISOString().slice(0, 10);
    if (!this.env.DB || !sent || (now - sent.since < USAGE_FLUSH_MS && day(now) === day(sent.since))) return;
    try {
      await addUsage(this.env.DB, sent.counts, sent.since);
    } catch {
      return;
    }
    // En notis kan ha räknats medan databasen svarade.
    const left = {};
    for (const [api, n] of Object.entries((await s.get("usage"))?.counts ?? {})) if (n > (sent.counts[api] ?? 0)) left[api] = n - (sent.counts[api] ?? 0);
    if (Object.keys(left).length) await s.put("usage", { since: now, counts: left });
    else await s.delete("usage");
  }

  async poll() {
    const s = this.ctx.storage;
    let orderBy = await s.get("order_by");
    // Version 2 av valet kontrollerar även att sidan verkligen är sorterad.
    if (orderBy === undefined || (await s.get("order_check")) !== 2) {
      orderBy = await pickOrderBy(this.counted(searchAdvanced, "tradera_search"));
      await s.put({ order_by: orderBy, order_check: 2 });
    }
    this.count("tradera_search");
    const data = await searchAdvanced(searchBody(orderBy));
    const items = data?.items ?? data?.Items ?? [];
    const seenList = (await s.get("seen")) ?? [];
    const seen = new Set(seenList);
    const stats = (await s.get("stats")) ?? { polls: 0, items: 0, candidates: 0, deals: 0 };
    stats.polls++;
    stats.last_poll = new Date().toISOString();
    // Syns i /status: högsta annons-id (ska öka när nya läggs ut) och om sidan är sorterad.
    stats.page = pageOrder(items);

    const initialized = Boolean(await s.get("initialized"));
    const enabled = scoutEnabled(this.env);
    const fresh = [];
    const previous = new Set(seen);
    for (const item of items) {
      const id = String(item.id ?? item.Id);
      if (seen.has(id)) continue;
      seen.add(id);
      if (!initialized) continue;
      stats.items++;
      if (enabled) fresh.push(item);
    }
    // Ett fel i notisreglerna får aldrig stoppa insamlingen.
    const notices = openNotices(await s.get("notices"));
    let run = { messages: [], changed: false, candidates: 0 };
    let noticeError = null;
    try {
      // Taket 0 kr stoppar utskicken. Provläget räknar då med standardtaket.
      if (enabled && initialized) run = runNotices(notices, fresh, { ceiling: ceilingOf(this.env) || CEILING, appUrl: this.env.APP_URL });
    } catch (err) {
      noticeError = String(err?.message ?? err).slice(0, 200);
      this.count("fel_notis");
    }
    stats.candidates += run.candidates;
    stats.notice_error = noticeError;
    // Spara ID och notisläget före utskick så samma annons inte skickas igen efter omstart.
    await s.put({ initialized: true, seen: [...seen].slice(-SEEN_MAX), stats, last_error: null, ...(run.changed ? { notices } : {}) });
    const alerts = isLive(this.env) ? run.messages : [];
    for (const alert of alerts) {
      const via = await this.notify({ ...alert, topic: this.env.NTFY_TOPIC });
      if (via) {
        stats.deals++;
        stats.last_deal = { at: new Date().toISOString(), title: alert.title, url: alert.click, via };
      } else {
        stats.failed_alerts = (stats.failed_alerts ?? 0) + 1;
      }
    }
    if (alerts.length) await s.put("stats", stats);
    // Kölagringen får inte fördröja Telegram eller blockera notiser vid D1-fel.
    if (enabled) {
      this.scoutState ??= openState(await s.get("scout_state"));
      await scoutPoll(this.env, items, previous, this.scoutState, { initialized });
      await s.put("scout_state", packState(this.scoutState));
      // Säger bara till analyskön att titta efter nytt. Väntar aldrig på svaret.
      if (initialized && items.some((it) => !previous.has(String(it.id ?? it.Id)))) this.ctx.waitUntil?.(kickAnalyzer(this.env));
    }
  }

  // Telegram i första hand, ntfy som reserv. Felen sparas så att /test och /status visar varför.
  // Returnerar vägen notisen gick ("Telegram"/"ntfy"), eller null.
  async notify(message) {
    const via = (await this.telegram(message)) ? "Telegram" : (await this.ntfy(message)) ? "ntfy" : null;
    this.count(via ? `notis_${via.toLowerCase()}` : "fel_notis");
    await this.saveUsage().catch(() => {}); // räkningen får aldrig ändra svaret om notisen
    return via;
  }

  async telegramChat() {
    return this.env.TELEGRAM_CHAT_ID || (await this.ctx.storage.get("telegram_chat"))?.id;
  }

  async telegramCall(method, body) {
    const res = await fetch(`https://api.telegram.org/bot${this.env.TELEGRAM_BOT_TOKEN}/${method}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body ?? {}),
    });
    const data = await res.json().catch(() => ({}));
    if (!data.ok) throw new Error(`Telegram ${res.status}: ${data.description ?? "okänt fel"}`);
    return data.result;
  }

  async telegram(message) {
    const s = this.ctx.storage;
    const chat = this.env.TELEGRAM_BOT_TOKEN && (await this.telegramChat());
    if (!chat) return false;
    const { method, body } = telegramMessage(message, chat);
    try {
      try {
        await this.telegramCall(method, body);
      } catch (err) {
        if (method !== "sendPhoto") throw err;
        // Telegram kunde inte hämta bilden – skicka utan.
        const { attach, ...rest } = message;
        const plain = telegramMessage(rest, chat);
        await this.telegramCall(plain.method, plain.body);
      }
      await s.delete("telegram_error");
      return true;
    } catch (err) {
      await s.put("telegram_error", err.message);
      return false;
    }
  }

  // Kopplar telefonen: skriv något till boten i Telegram och öppna sedan /telegram.
  async linkTelegram() {
    if (!this.env.TELEGRAM_BOT_TOKEN) return "TELEGRAM_BOT_TOKEN saknas – lägg in den i GitHub och deploya igen.";
    try {
      const chat = chatFromUpdates(await this.telegramCall("getUpdates", { allowed_updates: ["message"] }));
      if (!chat) return "Hittade inget meddelande till boten. Öppna boten i Telegram, tryck Starta (eller skriv något) och ladda om sidan.";
      await this.ctx.storage.put("telegram_chat", chat);
      await this.telegramCall("sendMessage", { chat_id: chat.id, text: "✅ Kopplad! Här kommer notiserna från Loppisskannerns bevakning." });
      return `Kopplad till ${chat.name}. Kolla Telegram – en bekräftelse är skickad.`;
    } catch (err) {
      return `Kunde inte koppla: ${err.message}`;
    }
  }

  async ntfy(message) {
    const s = this.ctx.storage;
    if (!this.env.NTFY_TOPIC) {
      await s.put("notify_error", "NTFY_TOPIC saknas");
      return false;
    }
    try {
      const res = await fetch("https://ntfy.sh/", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...(this.env.NTFY_TOKEN ? { Authorization: `Bearer ${this.env.NTFY_TOKEN}` } : {}),
        },
        body: JSON.stringify({ topic: this.env.NTFY_TOPIC, ...message }),
      });
      if (res.ok) {
        await s.delete("notify_error");
        return true;
      }
      await s.put("notify_error", `ntfy ${res.status}: ${(await res.text()).slice(0, 300)}`);
    } catch (err) {
      await s.put("notify_error", `ntfy: ${err.message}`);
    }
    return false;
  }

  async status() {
    const s = this.ctx.storage;
    const [stats, lastError, orderBy, paused, alarm, notifyError, tgChat, tgError, scoutState, notices] = await Promise.all([
      s.get("stats"), s.get("last_error"), s.get("order_by"), s.get("paused"), s.getAlarm(), s.get("notify_error"),
      s.get("telegram_chat"), s.get("telegram_error"), s.get("scout_state"), s.get("notices"),
    ]);
    return {
      // Medan en sökning pågår finns ingen timer; då avgör den senaste sökningen.
      running: !paused && (Boolean(alarm) || Date.now() - Date.parse(stats?.last_poll ?? 0) < 2 * 60_000),
      paused: Boolean(paused),
      next_poll: alarm ? new Date(alarm).toISOString() : null,
      scout_enabled: scoutEnabled(this.env),
      scout_max_sek: ceilingOf(this.env),
      notices: noticesStatus(this.env, notices),
      order_by: orderBy ?? "(inte vald än)",
      stats: stats ?? null,
      last_error: lastError ?? null,
      telegram: {
        bot: Boolean(this.env.TELEGRAM_BOT_TOKEN),
        linked: this.env.TELEGRAM_CHAT_ID ? "TELEGRAM_CHAT_ID" : tgChat?.name ?? null,
        error: tgError ?? null,
      },
      ntfy: Boolean(this.env.NTFY_TOPIC),
      ntfy_error: notifyError ?? null,
      ...(scoutEnabled(this.env) ? { scout: scoutState?.stats ? { ...scoutState.stats, day: scoutState.day, written: scoutState.written, max: SCOUT_DAILY_MAX } : null } : {}),
    };
  }
}
