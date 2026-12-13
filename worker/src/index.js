// Ingång för Cloudflare: schemat (varje minut) ser till att bevakningens timer går,
// /status, /test, /pause, /resume (med ?token=APP_TOKEN) går till bevakningen och
// /data/... till databasen (D1). /go/<id> är Finlandssajtens köpknapp (öppen, se go.js).
import { handleData } from "./data.js";
import { handleGo } from "./go.js";

export { Watcher } from "./watcher.js";

const watcher = (env) => env.WATCHER.get(env.WATCHER.idFromName("main"));

export default {
  async scheduled(event, env, ctx) {
    ctx.waitUntil(watcher(env).fetch("https://watcher/ensure"));
  },
  async fetch(request, env) {
    const url = new URL(request.url);
    // Finlandssajtens köpknapp: öppen, räknar klicket och skickar vidare till Tradera.
    if (url.pathname.startsWith("/go/")) return handleGo(env, url);
    const token = url.searchParams.get("token") ?? request.headers.get("x-app-token");
    if (!env.APP_TOKEN || token !== env.APP_TOKEN) return new Response("Fel token", { status: 401 });
    if (url.pathname === "/data/dashboard") {
      // Översikten får även bevakningens status.
      const status = await watcher(env).fetch("https://watcher/status").then((r) => r.json()).catch(() => null);
      return handleData(request, env, url.pathname, { watcher: status });
    }
    if (url.pathname.startsWith("/data/")) return handleData(request, env, url.pathname);
    return watcher(env).fetch(`https://watcher${url.pathname}${url.search}`);
  },
};
