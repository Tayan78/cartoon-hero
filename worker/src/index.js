// Ingång för Cloudflare: schemat (varje minut) ser till att bevakningens timer går,
// /status, /test, /pause, /resume (med ?token=APP_TOKEN) går till bevakningen och
// /data/... till databasen (D1). /go/<id> är Finlandssajtens köpknapp och /hit dess besöksräknare (öppna, se go.js och hit.js).
import { kickAnalyzer } from "./analysis.js";
import { handleData } from "./data.js";
import { externalTick } from "./external-run.js";
import { handleExternal } from "./external.js";
import { handleGo } from "./go.js";
import { handleHit } from "./hit.js";
import { serveImage } from "./market.js";
import { handleCatalogImport } from "./market-import.js";

export { Analyzer } from "./analyzer.js";
export { Watcher } from "./watcher.js";

const watcher = (env) => env.WATCHER.get(env.WATCHER.idFromName("main"));

export default {
  async scheduled(event, env, ctx) {
    ctx.waitUntil(watcher(env).fetch("https://watcher/ensure"));
    // Vinted och Blocket (avstängda tills du slår på dem i Drift). Notiserna går samma väg som Traderas.
    // Sedan väcks analyskön, så att nya fynd inte väntar till nästa minut.
    ctx.waitUntil(externalTick(env, { send: (message) => watcher(env).notify(message) }).finally(() => kickAnalyzer(env)));
    // Reserv: kön väcks varje minut även om läsningen ovan drar ut på tiden.
    ctx.waitUntil(kickAnalyzer(env));
  },
  async fetch(request, env) {
    const url = new URL(request.url);
    // Finlandssajtens köpknapp: öppen, räknar klicket och skickar vidare till Tradera.
    // Workerns adress är ingen webbplats: inga sökmotorer här (köpknapparna följs annars av robotar).
    if (url.pathname === "/robots.txt") return new Response("User-agent: *\nDisallow: /\n", { headers: { "Content-Type": "text/plain" } });
    if (url.pathname.startsWith("/go/")) return handleGo(env, url, request);
    // Lelutallis besöksräknare: öppen, bara summor (se hit.js).
    if (url.pathname === "/hit") return handleHit(request, env, url);
    // Insamlaren för Blocket och Vinted: egen nyckel per källa, bara rätt att lämna kort.
    if (url.pathname.startsWith("/external/")) return handleExternal(request, env, url);
    // Importen till produktregistret: egen tidsbegränsad nyckel, bara rätt att lämna in material.
    if (url.pathname === "/catalog-import" || url.pathname.startsWith("/catalog-import/")) return handleCatalogImport(request, env, url);
    const token = url.searchParams.get("token") ?? request.headers.get("x-app-token");
    if (!env.APP_TOKEN || token !== env.APP_TOKEN) return new Response("Fel token", { status: 401 });
    if (url.pathname === "/data/dashboard") {
      // Översikten får även bevakningens status.
      const status = await watcher(env).fetch("https://watcher/status").then((r) => r.json()).catch(() => null);
      return handleData(request, env, url.pathname, { watcher: status });
    }
    if (url.pathname === "/data/scout") {
      // Inköparen visar när bevakningen senast sökte (hämtas bara när vyn ber om det).
      const status = () => watcher(env).fetch("https://watcher/status").then((r) => r.json()).catch(() => null);
      return handleData(request, env, url.pathname, { status });
    }
    if (url.pathname.startsWith("/data/catalog-image/")) return serveImage(env, url.pathname.slice("/data/catalog-image/".length));
    if (url.pathname.startsWith("/data/")) return handleData(request, env, url.pathname);
    return watcher(env).fetch(`https://watcher${url.pathname}${url.search}`);
  },
};
