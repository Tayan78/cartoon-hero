// Lelutalli: /hit räknar en sidvisning (skickas av sajtens site.js med sendBeacon).
// Öppen adress, därför strikt: bara sajtens sidor, inga botar, ägarens egna enheter (own=1)
// räknas inte. Sparar bara summor per dag/sida/språk/land/källa – inga IP-adresser.
export const BOT = /bot|crawl|spider|slurp|preview|lighthouse|headless|facebookexternalhit|pingdom|monitor|python|curl|wget|httpclient|java\/|go-http|scrapy|axios|node-fetch|semrush|ahrefs|mj12|dotbot|bytespider|gptbot|ccbot|claude|perplexity/i;
// Räknas bara när anropet kommer från en sida på sajten (Referer), inte från en robot
// som hittat adressen.
export const fromSite = (request) => /^https:\/\/(www\.)?lelutalli\.fi\//.test(request.headers.get("referer") ?? "");
export const isBot = (request) => !request.headers.get("user-agent") || BOT.test(request.headers.get("user-agent"));
const SOURCES = [
  ["google", /(^|\.)google\./],
  ["bing", /(^|\.)bing\.com$/],
  ["duckduckgo", /duckduckgo\.com$/],
  ["facebook", /(^|\.)facebook\.com$|(^|\.)fb\.com$/],
  ["instagram", /instagram\.com$/],
  ["pinterest", /pinterest\./],
  ["tradera", /tradera\.com$/],
  ["vinted", /vinted\./],
  ["chatgpt", /chatgpt\.com$|openai\.com$/],
];

// Varifrån kom besökaren? Tom = direkt (inskriven adress, bokmärke, app).
export function sourceOf(ref) {
  const host = String(ref ?? "").toLowerCase().replace(/^www\./, "").slice(0, 100);
  if (!host) return "direkt";
  return SOURCES.find(([, re]) => re.test(host))?.[0] ?? "annan";
}

export async function handleHit(request, env, url) {
  const ok = new Response(null, { status: 204, headers: { "Access-Control-Allow-Origin": "*", "Cache-Control": "no-store" } });
  if (url.searchParams.get("own") === "1" || isBot(request) || !fromSite(request)) return ok;
  const path = String(url.searchParams.get("p") ?? "").slice(0, 160);
  if (!/^\/(fi|sv)\/[a-z0-9\-/]*$/.test(path) && path !== "/") return ok;
  const lang = path.startsWith("/sv/") ? "sv" : "fi";
  const entrance = url.searchParams.get("e") === "1" ? 1 : 0;
  const country = String(request.cf?.country ?? "XX").slice(0, 2).toUpperCase();
  const source = entrance ? sourceOf(url.searchParams.get("r")) : "intern";
  const day = new Date().toISOString().slice(0, 10);
  try {
    await env.DB.prepare(
      `INSERT INTO site_views (day, path, lang, country, source, views, entrances) VALUES (?1, ?2, ?3, ?4, ?5, 1, ?6)
       ON CONFLICT(day, path, lang, country, source) DO UPDATE SET views = views + 1, entrances = entrances + ?6`,
    )
      .bind(day, path, lang, country, source, entrance)
      .run();
  } catch {}
  return ok;
}
