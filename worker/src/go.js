// Finlandssajten: /go/<annons-id>?l=fi räknar klicket på köpknappen och skickar vidare till
// annonsen på Tradera. Öppen adress (ingen token) – därför bara siffror som id, bara
// länkar till tradera.com ur databasen (ingen öppen omdirigering) och inga personuppgifter.
// Ägarens egna klick (own=1), robotar och anrop som inte kommer från en sida på
// lelutalli.fi (ingen Referer) skickas vidare men räknas inte.
import { deviceOf, fromSite, isBot, placeOf } from "./hit.js";

const FALLBACK = "https://www.tradera.com/";

const redirect = (target) => new Response(null, { status: 302, headers: { Location: target, "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" } });

export async function handleGo(env, url, request = new Request(url)) {
  const id = url.pathname.split("/")[2] ?? "";
  if (!/^\d{6,12}$/.test(id)) return Response.redirect(FALLBACK, 302);
  const lang = url.searchParams.get("l") === "sv" ? "sv" : "fi";
  let target = `https://www.tradera.com/item/${id}`;
  try {
    const row = (await env.DB.prepare("SELECT url FROM listings WHERE id = ?1").bind(id).all()).results?.[0];
    if (row?.url && /^https?:\/\/(www\.)?tradera\.com\//.test(row.url)) target = row.url.replace(/^http:/, "https:");
    // own=1: klicket kommer från ägarens egen enhet (markerad med ?mina=1 på sajten) och räknas inte.
    if (url.searchParams.get("own") === "1" || isBot(request) || !fromSite(request)) return redirect(target);
    const day = new Date().toISOString().slice(0, 10);
    const { country, city } = placeOf(request);
    await env.DB.prepare(
      `INSERT INTO site_clicks (day, item_id, lang, device, country, city, clicks) VALUES (?1, ?2, ?3, ?4, ?5, ?6, 1)
       ON CONFLICT(day, item_id, lang, device, country, city) DO UPDATE SET clicks = clicks + 1`,
    )
      .bind(day, id, lang, deviceOf(request.headers.get("user-agent")), country, city)
      .run();
  } catch {}
  return redirect(target);
}
