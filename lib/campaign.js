// Kampanjverktyget: dina aktiva Tradera-annonser och prissänkning i klump.
//
// Traderas API (v4) har inga visningar eller bevakningar, så urvalet görs på det
// som finns: dagar ute, omstarter, typ, pris och bud.
//
// Säkerhet vid sänkning:
// - Det nya priset räknas alltid här på servern, från annonsens pris hos Tradera
//   just nu (inte från appens lista), och aldrig under ditt lägsta pris.
// - Auktioner med bud, avslutade annonser och annonser vars pris ändrats sedan
//   listan hämtades hoppas över.
// - Allt loggas (gammalt och nytt pris), så att kampanjen kan ångras.
import { adsCall } from "./ads.js";
import { dbCampaigns, dbCatalog, dbOwn } from "./db.js";
import { categorize, modelFromTitle, summarize } from "./ownclass.js";
import { call as traderaCall } from "./traderauser.js";

export const TYPES = { 1: "Auktion", 3: "Köp nu", 4: "Butik" };
export const MAX_PER_CALL = 25; // annonser per anrop (ryms i en Vercel-funktion)
const DAY = 86400000;

const pick = (o, k) => o?.[k] ?? o?.[k[0].toUpperCase() + k.slice(1)];
const int = (v) => (v == null || v === "" || !Number.isFinite(Number(v)) ? null : Math.round(Number(v)));

// Nytt pris: procent ned, avrundat nedåt (krona eller till närmaste …9), aldrig
// under lägsta pris. null = ingen sänkning (redan vid eller under golvet).
export function lowerPrice(price, percent, { minPrice = 1, rounding = "krona" } = {}) {
  const p = int(price);
  const pct = Number(percent);
  if (!p || !(pct > 0 && pct < 90)) return null;
  let next = Math.floor(p * (1 - pct / 100));
  if (rounding === "nio" && next >= 9) next = Math.floor((next + 1) / 10) * 10 - 1;
  next = Math.max(next, int(minPrice) ?? 1);
  return next < p ? next : null;
}

// Traderas annons → det appen behöver.
export function normalizeItem(it, now = Date.now()) {
  const status = pick(it, "status") ?? {};
  const type = int(pick(it, "itemType"));
  const start = pick(it, "startDate") ?? null;
  const bids = int(pick(it, "totalBids")) ?? 0;
  const bin = int(pick(it, "buyItNowPrice"));
  const opening = int(pick(it, "openingBid"));
  return {
    id: String(pick(it, "id")),
    title: String(pick(it, "shortDescription") ?? "").slice(0, 200),
    type,
    type_label: TYPES[type] ?? "Annan",
    price: type === 1 ? bin || opening : bin,
    bin,
    opening,
    bids,
    has_bids: bids > 0 || Boolean(pick(status, "gotBidders")),
    ended: Boolean(pick(status, "ended")),
    start,
    end: pick(it, "endDate") ?? null,
    days: start ? Math.max(0, Math.floor((now - Date.parse(start)) / DAY)) : null,
    restarts: int(pick(it, "restarts")) ?? 0,
    quantity: int(pick(it, "remainingQuantity")),
    ref: (pick(it, "ownReferences") ?? [])[0] ?? null,
    link: pick(it, "itemLink") ?? null,
    thumb: pick(it, "thumbnailLink") ?? null,
  };
}

// Vad som ska ändras för en annons, eller varför den hoppas över.
export function plan(item, percent, opts = {}) {
  if (item.ended) return { skip: "annonsen har avslutats" };
  if (![1, 3, 4].includes(item.type)) return { skip: "typen kan inte prisändras" };
  if (item.type === 1) {
    if (item.has_bids) return { skip: "auktionen har bud" };
    const opening = lowerPrice(item.opening, percent, opts);
    if (!opening) return { skip: "redan vid lägsta pris" };
    // Köp nu-priset på auktionen sänks lika mycket (om det finns och går).
    const bin = item.bin ? lowerPrice(item.bin, percent, opts) ?? item.bin : null;
    return { new_opening: opening, new_price: bin };
  }
  const price = lowerPrice(item.price, percent, opts);
  if (!price) return { skip: "redan vid lägsta pris" };
  return { new_price: price };
}

// Kampanjprodukt: annonsen ligger kvar på det pris kampanjen satte. Har du
// ändrat priset själv (eller lagt upp annonsen igen) räknas den inte längre.
export function onCampaign(item, change) {
  if (!change) return false;
  if (item.type === 1) return change.new_opening != null && item.opening === change.new_opening;
  return change.new_price != null && item.price === change.new_price;
}

export async function userAuth(own = dbOwn) {
  const { auth } = await own({ op: "auth_get" });
  if (!auth?.token) throw new Error("Tradera-kontot är inte kopplat – koppla det under Inställningar.");
  if (auth.expires && Date.parse(auth.expires) < Date.now()) throw new Error("Nyckeln till Tradera har gått ut – koppla kontot igen.");
  return auth;
}

export const friendly = (err) =>
  err.status === 401 || err.status === 403
    ? "Tradera godtar inte nyckeln för ändringar – koppla kontot igen (appen kan behöva skrivbehörighet)."
    : err.message;

const stockholmDay = (ms) => new Date(ms).toLocaleDateString("sv-SE", { timeZone: "Europe/Stockholm" });

// Visningar och bevakningar (minneslista) för upp till 100 annonser per anrop.
export async function itemStatistics(ids, auth, fetchImpl = fetch) {
  const out = new Map();
  for (let i = 0; i < ids.length; i += 100) {
    const chunk = ids.slice(i, i + 100);
    const res = await traderaCall(`/v4/listings/seller-items/statistics?itemIds=${chunk.join(",")}`, { user: auth }, fetchImpl);
    for (const r of Array.isArray(res) ? res : []) out.set(String(pick(r, "itemId")), { views: int(pick(r, "views")) ?? 0, wishlist: int(pick(r, "wishlistCount")) ?? 0 });
  }
  return out;
}

// Dina aktiva annonser med visningar, bevakningar, utvecklingen senaste 7 dagarna och
// när de senast sänktes av en kampanj. Dagens siffror sparas (en rad per annons och dag).
// Kategori per annons: appens annons (referensen) + katalogen, annars rubriken.
export async function addCategories(items, { kinds = (ids) => adsCall({ op: "kinds", ids }), catalog = (numbers) => dbCatalog({ op: "lookup", numbers }) } = {}) {
  const refs = items.map((i) => i.ref).filter(Boolean);
  const kindBy = new Map(refs.length ? ((await kinds(refs).catch(() => ({ kinds: [] }))).kinds ?? []).map((k) => [String(k.id), k]) : []);
  for (const i of items) {
    const k = i.ref ? kindBy.get(String(i.ref)) : null;
    i.kind = k?.kind ?? null;
    i.model = String(k?.model ?? "").match(/^\d{5}/)?.[0] ?? modelFromTitle(i.title);
  }
  const numbers = [...new Set(items.map((i) => i.model).filter(Boolean))];
  const found = numbers.length ? (await catalog(numbers).catch(() => ({ found: {} }))).found ?? {} : {};
  for (const i of items) i.category = categorize({ title: i.title, kind: i.kind, model: i.model, catalog: found[i.model] ?? null });
  return items;
}

// Dashboarden: dina aktiva annonser med kategori, och försäljningen senaste 30 dagarna.
export async function ownDashboard(deps = {}) {
  const { own = dbOwn, now = Date.now() } = deps;
  const res = await sellerItems(deps);
  await addCategories(res.items, deps.categories);
  const since = new Date(now - 30 * DAY).toISOString();
  // Ett fel ska synas som fel, inte som "0 sålda": ett nytt försök, sedan sales_error.
  let sales_error = null;
  const fetchSales = () => own({ op: "sales_since", since });
  const raw = await fetchSales()
    .catch(() => fetchSales())
    .catch((err) => {
      sales_error = err.message || "okänt fel";
      return { sales: [] };
    });
  const sales = (raw.sales ?? []).map((x) => ({
    ...x,
    category: categorize({ title: x.title, model: modelFromTitle(x.title) }),
  }));
  return { ...res, sales: sales.slice(0, 200), sales_error, summary: summarize(res.items, sales) };
}

export async function sellerItems({ own = dbOwn, campaignsDb = dbCampaigns, fetchImpl = fetch, now = Date.now() } = {}) {
  const auth = await userAuth(own);
  let raw;
  try {
    raw = await traderaCall("/v4/listings/seller-items?filterActive=1", { user: auth }, fetchImpl);
  } catch (err) {
    throw new Error(friendly(err));
  }
  const items = (Array.isArray(raw) ? raw : []).map((it) => normalizeItem(it, now)).filter((i) => !i.ended);
  const [changes, before, stats] = await Promise.all([
    campaignsDb({ op: "last_changes" }).then((d) => d.changes ?? [], () => []),
    campaignsDb({ op: "stats_since", day: stockholmDay(now - 7 * DAY) }).then((d) => d.stats ?? [], () => []),
    itemStatistics(items.map((i) => i.id), auth, fetchImpl).catch((err) => ({ error: friendly(err) })),
  ]);
  const last = new Map(changes.map((c) => [String(c.item_id), c]));
  const week = new Map(before.map((b) => [String(b.item_id), b]));
  for (const i of items) {
    const c = last.get(i.id);
    if (c) Object.assign(i, { lowered_at: c.at, lowered_times: c.times });
    if (c && onCampaign(i, c)) i.campaign = { id: c.campaign_id, label: c.label ?? null, percent: c.percent ?? null, at: c.at, before: c.item_type === 1 && !c.new_price ? c.old_opening : c.old_price };
    const st = stats instanceof Map ? stats.get(i.id) : null;
    if (st) {
      Object.assign(i, st);
      const w = week.get(i.id);
      if (w) Object.assign(i, { views_7d: Math.max(0, st.views - (w.views ?? 0)), wishlist_7d: st.wishlist - (w.wishlist ?? 0), since: w.day });
    }
  }
  if (stats instanceof Map && stats.size) {
    await campaignsDb({ op: "stats_put", day: stockholmDay(now), rows: items.filter((i) => stats.has(i.id)).map((i) => ({ item_id: i.id, views: i.views, wishlist: i.wishlist, price: i.price })) }).catch(() => {});
  }
  return { items, alias: auth.alias ?? null, stats_error: stats instanceof Map ? null : stats.error };
}

// Nattjobbet: sparar dagens visningar och bevakningar även när appen inte öppnats.
export async function snapshotOwnStats(deps = {}) {
  const { items } = await sellerItems(deps);
  return { items: items.length, with_stats: items.filter((i) => i.views != null).length };
}

// Sänker ett urval. items = [{ id, price }] där price är priset appen visade –
// har det ändrats hos Tradera sedan dess hoppas annonsen över.
export async function applyCampaign(body, { own = dbOwn, campaignsDb = dbCampaigns, fetchImpl = fetch } = {}) {
  const percent = Number(body.percent);
  if (!(percent >= 1 && percent <= 50)) throw new Error("Välj mellan 1 och 50 %.");
  const opts = { minPrice: Math.max(1, int(body.min_price) ?? 1), rounding: body.rounding === "nio" ? "nio" : "krona" };
  const wanted = (Array.isArray(body.items) ? body.items : []).slice(0, MAX_PER_CALL).filter((x) => /^\d+$/.test(String(x?.id ?? "")));
  if (!wanted.length) throw new Error("Inga annonser valda.");
  const auth = await userAuth(own);
  const campaign_id =
    int(body.campaign_id) ??
    (await campaignsDb({ op: "create", label: String(body.label ?? `−${percent} %`), percent, min_price: opts.minPrice, rounding: opts.rounding })).campaign_id;

  // Spärr: kampanjprodukter sänks inte igen, om du inte uttryckligen valt dem.
  const last = body.allow_repeat === true ? new Map() : new Map(((await campaignsDb({ op: "last_changes" }).catch(() => ({}))).changes ?? []).map((c) => [String(c.item_id), c]));
  const results = [];
  const shop = [];
  for (const w of wanted) {
    const row = { item_id: String(w.id), status: "fel" };
    try {
      // Färsk kopia från Tradera: rätt pris, typ och budstatus.
      const item = normalizeItem(await traderaCall(`/v4/listings/items/${w.id}`, { user: auth }, fetchImpl));
      // Auktion: old_price = Köp nu-priset (kan saknas), old_opening = utropet.
      Object.assign(row, { title: item.title, item_type: item.type, old_price: item.type === 1 ? item.bin || null : item.price, old_opening: item.type === 1 ? item.opening : null });
      const p = plan(item, percent, opts);
      const prev = last.get(row.item_id);
      if (p.skip) Object.assign(row, { status: "hoppad", error: p.skip });
      else if (onCampaign(item, prev)) Object.assign(row, { status: "hoppad", error: `redan kampanjpris (${prev.label || `kampanj ${prev.campaign_id}`})` });
      else if (int(w.price) != null && int(w.price) !== item.price) Object.assign(row, { status: "hoppad", error: `priset har ändrats (${item.price} kr)` });
      else if (item.type === 4) {
        Object.assign(row, { new_price: p.new_price, status: "köad" });
        shop.push(row);
      } else {
        const res = await traderaCall(
          `/v4/listings/items/${w.id}/price`,
          { method: "PUT", user: auth, body: item.type === 1 ? { openingPrice: p.new_opening, ...(p.new_price ? { binPrice: p.new_price } : {}) } : { binPrice: p.new_price } },
          fetchImpl,
        );
        if (res && pick(res, "isSuccessful") === false) throw new Error(validation(res) || "Tradera godtog inte priset");
        Object.assign(row, { new_price: p.new_price ?? null, new_opening: p.new_opening ?? null, status: "sänkt" });
      }
    } catch (err) {
      row.error = friendly(err);
    }
    results.push(row);
  }
  if (shop.length) await sendShopPrices(shop, auth, fetchImpl);
  await campaignsDb({ op: "items_put", campaign_id, items: results });
  return { campaign_id, results };
}

const validation = (res) =>
  (pick(res, "validationErrors") ?? [])
    .map((e) => (typeof e === "string" ? e : pick(e, "errorMessage") ?? pick(e, "message") ?? ""))
    .filter(Boolean)
    .join("; ");

// Butiksannonser: ett anrop för alla, Tradera lägger ändringarna i kö.
async function sendShopPrices(rows, auth, fetchImpl, field = "new_price") {
  try {
    const res = await traderaCall("/v4/listings/shop-items/prices", { method: "PUT", user: auth, body: { shopItems: rows.map((r) => ({ id: Number(r.item_id), price: r[field] })) } }, fetchImpl);
    const queued = new Map((pick(res, "queuedRequestResponses") ?? []).map((q) => [String(pick(q, "itemId")), int(pick(q, "requestId"))]));
    const errors = new Map((pick(res, "validationErrors") ?? []).map((e) => [String(pick(pick(e, "item") ?? {}, "id")), pick(e, "errorMessage") ?? "fel"]));
    for (const r of rows) {
      if (errors.has(r.item_id)) Object.assign(r, { status: "fel", error: errors.get(r.item_id) });
      else r.request_id = queued.get(r.item_id) ?? null;
    }
  } catch (err) {
    for (const r of rows) Object.assign(r, { status: "fel", error: friendly(err) });
  }
}

// Butiksannonsernas kö: hämtar Traderas resultat och uppdaterar loggen.
export async function checkQueued({ own = dbOwn, campaignsDb = dbCampaigns, fetchImpl = fetch } = {}) {
  const { items = [] } = await campaignsDb({ op: "queued" });
  if (!items.length) return { checked: 0 };
  const auth = await userAuth(own);
  const ids = [...new Set(items.map((i) => i.request_id))].slice(0, 100);
  const res = await traderaCall(`/v4/listings/request-results?${ids.map((id) => `requestIds=${id}`).join("&")}`, { user: auth }, fetchImpl);
  const byId = new Map((Array.isArray(res) ? res : []).map((r) => [int(pick(r, "requestId")), r]));
  const byCampaign = new Map();
  for (const i of items) {
    const r = byId.get(i.request_id);
    const code = int(pick(r, "resultCode"));
    if (!r || code == null || code > 256) continue; // väntar fortfarande
    const ok = code === 1;
    const done = i.status === "återställs" ? (ok ? "återställd" : "fel") : ok ? "sänkt" : "fel";
    const list = byCampaign.get(i.campaign_id) ?? [];
    list.push({ item_id: i.item_id, status: done, error: ok ? null : pick(r, "message") ?? `Tradera: kod ${code}` });
    byCampaign.set(i.campaign_id, list);
  }
  for (const [campaign_id, list] of byCampaign) await campaignsDb({ op: "items_put", campaign_id, items: list });
  return { checked: items.length, done: [...byCampaign.values()].flat().length };
}

// Ångra: tillbaka till de gamla priserna, för annonser som fortfarande ligger ute
// och fortfarande har kampanjens pris (har du ändrat själv rörs de inte).
export async function undoCampaign(campaignId, { own = dbOwn, campaignsDb = dbCampaigns, fetchImpl = fetch } = {}) {
  await checkQueued({ own, campaignsDb, fetchImpl }).catch(() => {}); // köade butiksändringar först
  const { items } = await campaignsDb({ op: "get", campaign_id: campaignId });
  const todo = items.filter((i) => i.status === "sänkt").slice(0, MAX_PER_CALL);
  const auth = await userAuth(own);
  const results = [];
  const shop = [];
  for (const i of todo) {
    const row = { item_id: i.item_id, status: "sänkt" };
    try {
      const item = normalizeItem(await traderaCall(`/v4/listings/items/${i.item_id}`, { user: auth }, fetchImpl));
      if (item.ended) Object.assign(row, { status: "återställd", error: "avslutad – inget att återställa" });
      else if (item.type === 1 ? item.opening !== i.new_opening || (item.bin || null) !== (i.new_price ?? null) : item.price !== i.new_price) Object.assign(row, { status: "återställd", error: "priset har ändrats sedan kampanjen – rördes inte" });
      else if (item.type === 1 && item.has_bids) Object.assign(row, { status: "återställd", error: "auktionen har fått bud – rördes inte" });
      else if (item.type === 4) {
        Object.assign(row, { status: "återställs", old_price: i.old_price });
        shop.push(row);
      } else {
        await traderaCall(
          `/v4/listings/items/${i.item_id}/price`,
          { method: "PUT", user: auth, body: item.type === 1 ? { openingPrice: i.old_opening, ...(i.old_price ? { binPrice: i.old_price } : {}) } : { binPrice: i.old_price } },
          fetchImpl,
        );
        row.status = "återställd";
      }
    } catch (err) {
      Object.assign(row, { status: "fel", error: `Ångra misslyckades (priset är kvar sänkt): ${friendly(err)}` });
    }
    results.push(row);
  }
  if (shop.length) {
    await sendShopPrices(shop, auth, fetchImpl, "old_price");
    for (const r of shop) delete r.old_price;
  }
  await campaignsDb({ op: "items_put", campaign_id: campaignId, items: results });
  const more = items.filter((i) => i.status === "sänkt").length > todo.length;
  if (!more) await campaignsDb({ op: "undone", campaign_id: campaignId });
  return { results, more };
}
