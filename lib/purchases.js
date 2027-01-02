// Inköp: dina köpta partier, loppisfynd och gammalt lager. Ett inköp kan fyllas
// i från en Tradera-länk (pris, frakt, köparskydd, antal, bild) och sparas i
// databasen; annonserna kopplas till inköpet när de fotas.
import { dbConfigured, retryOverloaded } from "./db.js";
import { buyerFee, countFigures } from "./lots.js";
import { traderaGet } from "./tradera.js";

// Ditt eget Tradera-konto – fast, behöver aldrig ändras.
export const OWN_ALIAS = "Joulupukkin";

const pick = (o, k) => o?.[k] ?? o?.[k[0].toUpperCase() + k.slice(1)];
const num = (v) => (Number.isFinite(Number(v)) && Number(v) > 0 ? Math.round(Number(v)) : 0);

// Annons-id ur en Tradera-länk (…/item/<kategori>/<id>/… eller …/item/<id>) eller ett rent nummer.
export function traderaItemId(link) {
  const s = String(link ?? "").trim();
  return s.match(/tradera\.com\/item\/(?:\d+\/)?(\d{6,})/i)?.[1] ?? s.match(/^\d{6,}$/)?.[0] ?? null;
}

// Tradera-annonsen → förslag på inköp (du kan ändra allt innan du sparar).
export function purchaseFromItem(item, link = "") {
  const title = String(pick(item, "shortDescription") ?? "").trim();
  const auction = /auction|^1$/i.test(String(pick(item, "itemType") ?? "")) || num(pick(item, "totalBids")) > 0;
  const price = auction ? num(pick(item, "maxBid")) || num(pick(item, "buyItNowPrice")) : num(pick(item, "buyItNowPrice")) || num(pick(item, "maxBid"));
  const costs = (pick(item, "shippingOptions") ?? []).map((o) => Number(pick(o, "cost"))).filter((c) => Number.isFinite(c) && c > 0);
  const shipping = costs.length ? Math.min(...costs) : 0;
  const fees = price ? buyerFee(price) : 0;
  const end = pick(item, "endDate");
  return {
    source: "tradera",
    url: link || pick(item, "itemLink") || "",
    tradera_id: String(pick(item, "id") ?? ""),
    title,
    price,
    shipping,
    fees,
    total_cost: price + shipping + fees,
    item_count: countFigures(title) ?? null,
    thumbnail: pick(item, "thumbnailLink") ?? (pick(item, "imageLinks") ?? [])[0] ?? null,
    bought_at: end ? String(end).slice(0, 10) : new Date().toISOString().slice(0, 10),
  };
}

export async function lookupPurchase(link, { get = traderaGet } = {}) {
  const id = traderaItemId(link);
  if (!id) throw new Error("Hittar inget annons-id i länken");
  return purchaseFromItem(await get(`/v4/items/${id}`), String(link ?? "").startsWith("http") ? link : "");
}

// Workerns /data/purchases (lista, spara, koppla annons, eget konto).
export const purchasesCall = (body, opts) => workerCall("purchases", body, opts);

// Workerns /data/books (verksamheten: startlager, kostnader, kvitton).
export const BOOK_OPS = ["list", "expense_save", "expense_delete", "receipt", "opening_save", "sales", "sale_save", "sale_delete", "sale_private", "sale_country", "sales_import", "overview", "home", "goal_save"];
export function booksCall(body, opts) {
  if (!BOOK_OPS.includes(body?.op ?? "list")) throw new Error("Okänd åtgärd för verksamheten");
  return workerCall("books", body, opts);
}

// Lagret (worker/src/inventory.js). Listan speglar workerns operationer.
export const INVENTORY_OPS = ["status", "receive", "close_batch", "void_item", "items", "item_update", "move", "locations", "stocktake", "link", "unlink", "listings", "sale", "order", "orders", "pick", "order_status", "return", "return_check", "refund", "tasks", "task_done", "solve_sale", "batch", "batches", "purchase_delete", "relist_plan", "dashboard", "history", "import_preview", "import_apply", "import_undo", "import_runs", "import_boxes", "import_create_items", "import_create_all", "import_app_ads", "import_tradera_listings", "import_vinted_listings", "vinted_image_targets", "vinted_image", "tradera_image_targets", "tradera_image", "tradera_sales_sync", "item_photo", "receive_context", "receive_draft_save", "receive_draft_delete", "receive_groups", "delivered", "parts_cost", "bag_sort", "bag_status", "bag", "resolve_utred", "parts_out", "parts", "decide_loss", "photo_queue", "set_group", "set_category", "receipt_photo", "box_check", "photo_boxes", "box_photo", "alloc_preview", "large_queue", "large_item", "large_register", "large_update", "large_mount", "large_alloc"];
export function inventoryCall(body, opts) {
  if (!INVENTORY_OPS.includes(body?.op)) throw new Error("Okänd lageråtgärd");
  return workerCall("inventory", body, opts);
}

// Försöket med partiurval (worker/src/scout.js, docs/PARTIFORSOK.md).
export const SCOUT_OPS = ["scout_status", "scout_list", "scout_card", "scout_label", "scout_review", "scout_report", "scout_preview", "scout_add", "scout_source", "analysis_status", "analysis_list", "analysis_save", "analysis_forecasts", "analysis_correct", "analysis_eval", "analysis_interest", "analysis_notify", "quick_open", "quick_start", "quick_image", "quick_status", "quick_save", "quick_photo", "quick_photos", "quick_buy", "quick_get", "quick_list", "quick_delete"];
export function scoutCall(body, opts) {
  if (!SCOUT_OPS.includes(body?.op)) throw new Error("Okänd åtgärd för försöket");
  return workerCall("scout", body, opts);
}

// Gemini i Snabbvärdera och på annonskorten (lib/quickgemini.js, lib/adgemini.js). Bara servern gör dessa, aldrig telefonen.
export const GEMINI_OPS = ["quick_gemini_ad", "quick_gemini_reserve", "quick_gemini_settle"];
export function geminiCall(body, opts) {
  if (!GEMINI_OPS.includes(body?.op)) throw new Error("Okänd åtgärd för Gemini");
  return workerCall("scout", body, opts);
}

// Vinted-kön (worker/src/vinted.js). Listan speglar workerns operationer.
export const VINTED_OPS = ["vq_status", "vq_list", "vq_item", "vq_add", "vq_save", "vq_open", "vq_skip", "vq_remove", "vq_image", "vq_saved", "vq_confirm"];
export function vintedCall(body, opts) {
  if (!VINTED_OPS.includes(body?.op)) throw new Error("Okänd åtgärd för Vinted-kön");
  return workerCall("vinted", body, opts);
}

// Läsningar som får försökas igen om databasen är överbelastad (se retryOverloaded).
const READ_OPS = new Set(["quick_status", "quick_photos", "quick_get", "quick_list", "analysis_status", "analysis_eval", "analysis_notify", "analysis_list", "analysis_forecasts", "scout_status", "scout_list", "scout_card", "scout_report", "vq_status", "vq_list", "vq_item", "vq_image", "home", "receive_context", "alloc_preview", "large_queue", "large_item", "box_check", "photo_boxes", "box_photo", "parts", "bag", "photo_queue", "list", "overview", "sales", "status", "items", "locations", "listings", "order", "orders", "tasks", "batch", "batches", "relist_plan", "dashboard", "history", "import_runs", "import_boxes", "vinted_image_targets", "tradera_image_targets"]);

function workerCall(path, body, opts = {}) {
  return retryOverloaded(() => workerCallOnce(path, body, opts), { canRetry: READ_OPS.has(body?.op ?? "list"), ...(opts.retry ?? {}) });
}

async function workerCallOnce(path, body, { fetchImpl = fetch } = {}) {
  if (!dbConfigured()) throw new Error("APP_TOKEN saknas på servern");
  const url = process.env.DATA_URL || "https://loppis-bevakning.loppis.workers.dev";
  const res = await fetchImpl(`${url}/data/${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-app-token": process.env.APP_TOKEN },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(20000),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.ok) throw new Error(`Databasen: ${data.error || res.status}`);
  return data;
}
