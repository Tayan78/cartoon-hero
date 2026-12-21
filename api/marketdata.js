// POST /api/marketdata – marknadsdatabasen (Sheet-flikarna "Säljare" och "Marknad").
// Logiken ligger i lib/marketdata.js; Apps Script läser och skriver bara flikar.
//   Från appen (x-app-token):
//     { action: "discover" }                föreslå konkurrenter (många Schleich-annonser)
//     { action: "watch", seller, watch }    bevaka eller sluta bevaka (seller: { id?, alias })
//     { action: "collect_all", only? }     starta insamling i bakgrunden (alla, eller only = [id])
//     { action: "status" }                  pågående insamling + säljarna
//     { action: "singles", niches }         styckförsäljning per nisch (till bevakningen i Cloudflare)
//     { action: "lots_check", link }        varför saknas ett parti? filter + vilka sökningar som hittar det
//     { action: "lots", niche }             partier (djur/smurfar): kr per figur inkl. frakt och fynd (lib/lots.js)
//     { action: "db_status" }               databasen (Cloudflare D1): antal annonser, sålda, säljare
//     { action: "sweep" }                   all Schleich på Tradera till databasen (i bakgrunden)
//     { action: "sweep_status" }            hur den senaste Schleich-insamlingen gick
//     { action: "dashboard" }               översikten: körningar, anrop per dygn, databasen
//     { action: "competitors" }             förslag på konkurrenter från databasen (mest sålt Schleich)
//     { action: "week", days }              startsidan: sålda senaste dygnen – marknaden, du och topp 5
//     { action: "products" }                produkter: täckning och mest sålda modeller
//     { action: "market", days }            marknadsanalys för Schleich (7/30/90 dagar eller "all")
//     { action: "purchases" }               dina inköp (med antal fotade objekt) och ditt eget konto
//     { action: "purchase_lookup", link }   förslag på inköp från en Tradera-länk
//     { action: "purchase_save", purchase } spara/ändra ett inköp (purchase.receipt = kvittofoto)
//     { action: "books", op, … }           verksamheten: kostnader, startlager, kvitton
//     { action: "inventory", op, … }       lagret: mottagning, flytt, inventering, annonser, order, import
//     { action: "scout", op, … }           försöket med partiurval (docs/PARTIFORSOK.md)
//     { action: "vinted", op, … }          Vinted-kön: kö, utkast, bilder och bekräftad publicering
//     { action: "tradera_status" }          kopplingen till ditt Tradera-konto + det appen behöver för inloggningen
//     { action: "tradera_connect", skey }   efter att du godkänt hos Tradera: hämta och spara nyckeln, hämta ordrarna
//     { action: "tradera_sync" }            hämta dina ordrar nu
//     { action: "league_refresh" }          topplistan nu: all Schleich på Tradera + ditt konto (högst var 10:e minut)
//     { action: "own_refresh" }             ditt konto nu: dina annonser + dina ordrar (efter import i ProLister)
//     { action: "products_relink" }         koppla annonser utan produkt + uppdatera kategorierna
//   Från Apps Script-timern (x-script-secret): { action: "nightly" }
//   Från servern själv (x-script-secret):     { action: "continue", state } – nästa steg,
//                                             { action: "sweep_bg" } – Schleich-insamlingen efter säljarna,
//                                             { action: "details_bg", state } – annonsdetaljer i steg efter sökningen
// Insamlingen körs med waitUntil: svaret kommer direkt och arbetet fortsätter.
import { timingSafeEqual } from "node:crypto";
import { waitUntil } from "@vercel/functions";
import { checkAuth, json } from "../lib/http.js";
import { dbCompetitors, dbConfigured, dbLatestRun, dbLeague, dbOwn, dbWeek, dbDashboard, dbMarket, dbProducts, dbStatus } from "../lib/db.js";
import { relinkProducts, syncCategories } from "../lib/productsync.js";
import { OWN_ALIAS, booksCall, inventoryCall, lookupPurchase, purchasesCall, scoutCall, vintedCall } from "../lib/purchases.js";
import { collectSeller, discoverSellers, listSellers, runStatus, runStep, startRun, watchSeller } from "../lib/marketdata.js";
import { checkLot, findLots, singlesForNiches } from "../lib/lots.js";
import { runSweep, sweepStatus } from "../lib/sweep.js";
import { detailStep } from "../lib/detail.js";
import { mergeSettings } from "../lib/settings.js";
import { connectInfo, fetchUserToken, syncOwnOrders } from "../lib/traderauser.js";
import { snapshotOwnStats } from "../lib/campaign.js";
import { dailyRun as priceStepRun } from "../lib/pricestep-run.js";
import { storageConfigured } from "../lib/storage.js";
import { traderaConfigured, traderaGet } from "../lib/tradera.js";

// Ditt konto (OWN_ALIAS) bevakas och märks som ditt – görs automatiskt när det saknas.
async function ensureOwnAccount(origin) {
  const seller = await resolve({ alias: OWN_ALIAS });
  await watchSeller({ ...seller, niche: "djur" }, true, { url: origin + "/api/marketdata" });
  await purchasesCall({ op: "own_seller", seller_id: seller.id });
  return { id: seller.id, alias: seller.alias };
}

const LEAGUE_COOLDOWN_MS = 10 * 60000;

function scriptAllowed(request) {
  const expected = process.env.APPS_SCRIPT_SECRET;
  const given = request.headers.get("x-script-secret");
  if (!expected || !given) return false;
  const a = Buffer.from(given);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

// Säljarens id från aliaset (när det skrivits in för hand).
async function resolve(seller) {
  if (seller.id) return seller;
  const alias = String(seller.alias ?? "").trim().replace(/^@/, "");
  if (!alias) throw new Error("Säljare saknas");
  const user = await traderaGet(`/v4/users/by-alias/${encodeURIComponent(alias)}`).catch(() => null);
  const id = user?.id ?? user?.userId;
  if (!id) throw new Error(`Hittade ingen säljare med aliaset "${alias}"`);
  return { ...seller, id: String(id), alias: user.alias ?? alias };
}

// Kör ett steg och startar nästa steg som ett nytt anrop (varje anrop får ca 2 min).
async function chain(state, origin) {
  const out = await runStep(state);
  // Schleich-insamlingen startas redan av nightly (oberoende av säljarna), så att
  // den körs även om säljarinsamlingen dör halvvägs.
  if (!out.more) return;
  await selfCall(origin, { action: "continue", state: out.state });
}

// Schleich-sökningen, sedan annonsdetaljerna (i egna anrop, så att tiden räcker).
const sweepThenDetails = (origin) =>
  runSweep()
    .catch(() => {})
    .then(() => selfCall(origin, { action: "details_bg", state: {} }));

// Startar nästa steg som ett nytt anrop till servern själv. Ger true om steget
// startade; ett misslyckat försök görs om en gång.
const selfCall = async (origin, body) => {
  for (let attempt = 0; attempt < 2; attempt++) {
    const ok = await fetch(`${origin}/api/marketdata`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-script-secret": process.env.APPS_SCRIPT_SECRET },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(20000),
    }).then(
      (r) => r.ok,
      () => false,
    );
    if (ok) return true;
  }
  return false;
};

export async function POST(request) {
  const fromScript = scriptAllowed(request);
  if (!fromScript) {
    const denied = checkAuth(request);
    if (denied) return denied;
  }
  const body = await request.json().catch(() => ({}));
  if (fromScript && !["nightly", "continue", "sweep_bg", "details_bg"].includes(body.action)) return json({ ok: false, error: "Inte tillåtet" }, 403);
  const origin = new URL(request.url).origin;
  if (!traderaConfigured()) return json({ ok: false, error: "Tradera är inte konfigurerat" }, 400);
  if (!["discover", "lots", "lots_check", "db_status", "dashboard", "competitors", "week", "league", "tradera_status", "tradera_connect", "tradera_sync", "own_refresh", "league_refresh", "products", "products_relink", "market", "purchases", "purchase_lookup", "purchase_save", "books", "inventory", "vinted", "scout", "status", "watch", "collect", "collect_all", "nightly", "continue", "sweep", "sweep_bg", "details_bg", "sweep_status"].includes(body.action) && !storageConfigured()) return json({ ok: false, error: "Google Sheet är inte konfigurerat" }, 400);

  try {
    switch (body.action) {
      case "discover": {
        const [found, sellers] = await Promise.all([discoverSellers({ niche: body.niche }), dbConfigured() ? listSellers().catch(() => []) : []]);
        const ids = new Set(sellers.filter((s) => s.watched).map((s) => s.id));
        return json({ ok: true, ...found, sellers: found.sellers.map((s) => ({ ...s, watched: ids.has(String(s.id)) })) });
      }
      case "singles": {
        // Till bevakningen (Cloudflare): styckförsäljning per nisch och köpreglerna.
        const ids = Array.isArray(body.niches) && body.niches.length ? body.niches.map(String) : ["djur"];
        return json({ ok: true, ...(await singlesForNiches(ids, { settings: mergeSettings(body.settings) })) });
      }
      case "lots_check":
        return json({ ok: true, ...(await checkLot(body.link)) });
      case "lots":
        return json({ ok: true, ...(await findLots({ niche: body.niche, settings: mergeSettings(body.settings) })) });
      case "db_status":
        if (!dbConfigured()) return json({ ok: false, error: "APP_TOKEN saknas på servern" }, 400);
        return json({ ok: true, db: await dbStatus() });
      case "dashboard":
        if (!dbConfigured()) return json({ ok: false, error: "APP_TOKEN saknas på servern" }, 400);
        return json({ ok: true, ...(await dbDashboard()) });
      case "competitors":
        if (!dbConfigured()) return json({ ok: false, error: "APP_TOKEN saknas på servern" }, 400);
        return json({ ok: true, ...(await dbCompetitors({ limit: body.limit, min: body.min })) });
      case "league":
        if (!dbConfigured()) return json({ ok: false, error: "APP_TOKEN saknas på servern" }, 400);
        return json({ ok: true, ...(await dbLeague({ period: body.period === "month" ? "month" : "week", offset: body.offset ?? body.week, metric: body.metric === "count" ? "count" : "revenue" })) });
      case "week":
        if (!dbConfigured()) return json({ ok: false, error: "APP_TOKEN saknas på servern" }, 400);
        {
          const w = await dbWeek({ days: body.days });
          if (!w.own) waitUntil(ensureOwnAccount(new URL(request.url).origin).catch(() => {}));
          return json({ ok: true, ...w });
        }
      case "purchases": {
        const d = await purchasesCall({ op: "list" });
        if (!d.own_seller) d.own_seller = await ensureOwnAccount(new URL(request.url).origin).catch(() => null);
        return json({ ok: true, ...d });
      }
      case "purchase_lookup":
        return json({ ok: true, purchase: await lookupPurchase(body.link) });
      case "purchase_save":
        return json({ ok: true, ...(await purchasesCall({ op: "save", purchase: body.purchase ?? {} })) });
      case "books": {
        const { action, ...rest } = body;
        return json({ ok: true, ...(await booksCall(rest)) });
      }
      case "inventory": {
        const { action, ...rest } = body;
        return json({ ok: true, ...(await inventoryCall(rest)) });
      }
      case "scout": {
        const { action, ...rest } = body;
        return json({ ok: true, ...(await scoutCall(rest)) });
      }
      case "vinted": {
        const { action, ...rest } = body;
        return json({ ok: true, ...(await vintedCall(rest)) });
      }
      case "tradera_status": {
        const status = dbConfigured() ? await dbOwn({ op: "status" }).catch((err) => ({ error: err.message })) : { error: "APP_TOKEN saknas på servern" };
        return json({ ok: true, ...status, login: connectInfo() });
      }
      case "tradera_connect": {
        if (!connectInfo()) return json({ ok: false, error: "TRADERA_PUBLIC_KEY saknas på servern (Vercel)" }, 400);
        const seller = await resolve({ alias: OWN_ALIAS });
        const token = await fetchUserToken({ userId: seller.id, skey: body.skey });
        await dbOwn({ op: "auth_set", auth: { user_id: seller.id, alias: seller.alias, ...token } });
        const sync = await syncOwnOrders().catch((err) => ({ error: err.message }));
        return json({ ok: true, alias: seller.alias, expires: token.expires, sync });
      }
      case "tradera_sync":
        return json({ ok: true, sync: await syncOwnOrders() });
      case "league_refresh": {
        // Schleich-sökningen (utan annonsdetaljer) + ditt konto. Högst var 10:e minut.
        const last = await dbLatestRun("schleich").catch(() => null);
        const since = last ? Date.now() - Date.parse(last.started_at) : Infinity;
        if (last?.status === "Pågår" && since < 10 * 60000) return json({ ok: true, started: false, running: true });
        if (since < LEAGUE_COOLDOWN_MS) return json({ ok: true, started: false, wait_min: Math.ceil((LEAGUE_COOLDOWN_MS - since) / 60000) });
        const seller = await resolve({ alias: OWN_ALIAS });
        waitUntil(
          Promise.allSettled([
            runSweep(),
            collectSeller({ alias: seller.alias, user_id: seller.id, own: true }),
            syncOwnOrders(),
          ]),
        );
        return json({ ok: true, started: true });
      }
      case "own_refresh": {
        // Bara ditt konto: annonserna (så att nya från ProLister syns) och ordrarna.
        const seller = await resolve({ alias: OWN_ALIAS });
        const [listings, sync] = await Promise.all([
          collectSeller({ alias: seller.alias, user_id: seller.id, own: true }),
          syncOwnOrders().catch((err) => ({ error: err.message })),
        ]);
        return json({ ok: true, listings: listings.items, sync });
      }
      case "market":
        if (!dbConfigured()) return json({ ok: false, error: "APP_TOKEN saknas på servern" }, 400);
        return json({ ok: true, ...(await dbMarket({ days: body.days === "all" ? null : body.days })) });
      case "products":
        if (!dbConfigured()) return json({ ok: false, error: "APP_TOKEN saknas på servern" }, 400);
        return json({ ok: true, ...(await dbProducts({ limit: body.limit })) });
      case "products_relink": {
        const [linked, categories] = await Promise.all([relinkProducts(), syncCategories().catch((err) => ({ error: err.message }))]);
        return json({ ok: true, ...linked, categories });
      }
      case "sweep": {
        const st = await sweepStatus();
        if (st?.running) return json({ ok: true, started: false, sweep: st });
        waitUntil(sweepThenDetails(origin));
        return json({ ok: true, started: true });
      }
      case "sweep_bg":
        if (!fromScript) return json({ ok: false, error: "Inte tillåtet" }, 403);
        waitUntil(sweepThenDetails(origin));
        return json({ ok: true });
      case "details_bg":
        if (!fromScript) return json({ ok: false, error: "Inte tillåtet" }, 403);
        waitUntil(detailStep(body.state ?? {}, { next: (state) => selfCall(origin, { action: "details_bg", state }) }).catch(() => {}));
        return json({ ok: true });
      case "sweep_status":
        return json({ ok: true, sweep: await sweepStatus() });
      case "watch": {
        const seller = await resolve({ ...(body.seller ?? {}) });
        const saved = await watchSeller(seller, body.watch !== false, { url: new URL(request.url).origin + "/api/marketdata" });
        return json({ ok: true, seller: saved });
      }
      case "collect": {
        const seller = await resolve({ id: body.user_id, alias: body.alias });
        const known = (await listSellers().catch(() => [])).find((s) => s.id === String(seller.id));
        return json({ ok: true, ...(await collectSeller({ alias: seller.alias, user_id: seller.id, own: Boolean(known?.own) })) });
      }
      case "collect_all":
      case "nightly": {
        if (body.action === "nightly" && !fromScript) return json({ ok: false, error: "Inte tillåtet" }, 403);
        const only = Array.isArray(body.only) && body.only.length ? body.only.map(String) : null;
        // Ditt konto kopplas av sig självt före insamlingen om det saknas – ingen app behöver vara öppen.
        if (body.action === "nightly" && !only) {
          const own = await purchasesCall({ op: "list" }).then((d) => d.own_seller).catch(() => null);
          if (!own) await ensureOwnAccount(origin).catch(() => {});
          // Dina ordrar (exakta försäljningspriser) – i bakgrunden, stoppar aldrig insamlingen.
          waitUntil(syncOwnOrders().catch(() => {}));
          // Visningar och bevakningar på dina annonser – en rad per annons och dag.
          waitUntil(snapshotOwnStats().catch(() => {}));
          // Prisstegen: daglig körning (simulering tills läget slås på i appen).
          waitUntil(priceStepRun().catch(() => {}));
        }
        const run = await startRun(only);
        if (run.started) waitUntil(chain(run.state, origin).catch(() => {}));
        // Schleich-sökningen och annonsdetaljerna, i ett eget anrop parallellt med säljarna.
        if (body.action === "nightly" && !only) waitUntil(selfCall(origin, { action: "sweep_bg" }));
        // more: false – Apps Script-timern behöver inte vänta, servern fortsätter själv.
        return json({ ok: true, started: run.started, running: !run.started, run: run.status ?? null, more: false });
      }
      case "continue":
        if (!fromScript) return json({ ok: false, error: "Inte tillåtet" }, 403);
        waitUntil(chain(body.state, origin).catch(() => {}));
        return json({ ok: true });
      case "status": {
        const [run, sellers] = await Promise.all([runStatus(), listSellers()]);
        return json({ ok: true, run, sellers });
      }
      default:
        return json({ ok: false, error: "Okänd action" }, 400);
    }
  } catch (err) {
    return json({ ok: false, error: err.message }, 502);
  }
}
