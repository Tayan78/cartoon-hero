// Loppisskannern – widget för hemskärmen (iPhone) i appen Scriptable.
//
// Visar veckans försäljning på Tradera: sålt antal och kronor, plats i
// säljarligan, jämförelse med samma dag förra veckan och hela marknaden.
// Trycker du på widgeten öppnas Loppisskannern.
//
// Installera:
// 1. Hämta appen Scriptable (gratis) från App Store.
// 2. Skapa ett nytt skript (+), klistra in hela den här filen och kör det en gång (▶).
//    Första gången frågar det efter appens lösenord. Det sparas bara i
//    telefonens nyckelring (Keychain) och skickas bara till Loppisskannern.
// 3. Lägg till en Scriptable-widget på hemskärmen (liten eller mellan), håll in
//    den → Redigera widget → välj skriptet.
//
// Skriptet läser bara. Inget ändras i appen eller på Tradera.

const APP = "https://cartoon-hero-theta.vercel.app";
const KEY = "loppis_app_token";

async function token() {
  if (Keychain.contains(KEY)) return Keychain.get(KEY);
  if (config.runsInWidget) return null;
  const a = new Alert();
  a.title = "Loppisskannern";
  a.message = "Skriv appens lösenord (samma som när du loggar in i appen). Det sparas bara i telefonens nyckelring.";
  a.addSecureTextField("Lösenord");
  a.addAction("Spara");
  a.addCancelAction("Avbryt");
  if ((await a.present()) === -1) return null;
  const t = a.textFieldValue(0).trim();
  if (t) Keychain.set(KEY, t);
  return t || null;
}

async function week(t) {
  const r = new Request(`${APP}/api/marketdata`);
  r.method = "POST";
  r.headers = { "Content-Type": "application/json", "x-app-token": t };
  r.body = JSON.stringify({ action: "league", period: "week", offset: 0, metric: "revenue" });
  r.timeoutInterval = 20;
  const data = await r.loadJSON();
  if (r.response.statusCode === 401) {
    Keychain.remove(KEY);
    throw new Error("Fel lösenord – kör skriptet i Scriptable igen");
  }
  if (!data.ok) throw new Error(data.error || "Kunde inte hämta");
  return data;
}

const kr = (n) => `${Math.round(n).toLocaleString("sv-SE")} kr`;
const C = { bg: new Color("#fdf7fb"), text: new Color("#3a2f3a"), muted: new Color("#8c7f8c"), up: new Color("#2f9e6a"), down: new Color("#c9566b"), pink: new Color("#e88fb5") };

function line(stack, text, size, color = C.text, bold = false) {
  const t = stack.addText(text);
  t.font = bold ? Font.boldSystemFont(size) : Font.systemFont(size);
  t.textColor = color;
  t.lineLimit = 1;
  t.minimumScaleFactor = 0.7;
  return t;
}

function build(w, err) {
  const big = config.widgetFamily !== "small";
  const wg = new ListWidget();
  wg.backgroundColor = C.bg;
  wg.url = APP;
  wg.setPadding(14, 14, 14, 14);
  wg.refreshAfterDate = new Date(Date.now() + 30 * 60 * 1000);

  line(wg, w ? `🐴 Vecka ${w.week}` : "🐴 Loppisskannern", 13, C.pink, true);
  wg.addSpacer(6);
  if (!w) {
    line(wg, err || "Inga siffror än", 12, C.muted);
    return wg;
  }
  const m = w.mine ?? {};
  line(wg, `${m.sold ?? 0} sålda`, big ? 26 : 22, C.text, true);
  line(wg, kr(m.revenue ?? 0), big ? 16 : 14, C.text);
  if (m.prev != null && !w.final) {
    const diff = (m.sold ?? 0) - m.prev;
    line(wg, `${diff >= 0 ? "▲" : "▼"} ${Math.abs(diff)} mot förra veckan`, 11, diff >= 0 ? C.up : C.down);
  }
  wg.addSpacer();
  const rank = m.rank ? `Plats ${m.rank} av ${w.sellers}` : "Ingen plats än";
  line(wg, big ? `${rank} · marknaden ${(w.market?.sold ?? 0).toLocaleString("sv-SE")} sålda` : rank, 11, C.muted);
  const stamp = new Date().toLocaleTimeString("sv-SE", { hour: "2-digit", minute: "2-digit" });
  line(wg, w.final ? "Slutresultat" : `Dag ${w.day} av 7 · ${stamp}`, 10, C.muted);
  return wg;
}

let w = null;
let err = null;
try {
  const t = await token();
  if (!t) err = "Öppna Scriptable och kör skriptet en gång";
  else w = await week(t);
} catch (e) {
  err = e.message;
}
const widget = build(w, err);
if (config.runsInWidget) Script.setWidget(widget);
else await widget.presentMedium();
Script.complete();
