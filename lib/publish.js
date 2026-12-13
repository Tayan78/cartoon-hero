// Publicera en godkänd annons direkt på Tradera via API:et – ett alternativ till
// ProLister-exporten (som finns kvar). Samma inställningar som exporten: kategori,
// skick och frakt för Schleich (⚙︎ → Annonser), Köp nu i 30 dagar, ingen moms, och
// appens annons-id som referens (så kopplas försäljningen till inköpet som förut).
//
// Flöde (Traderas API v4): skapa annonsen (POST /v4/listings/items, utan autoCommit)
// → ladda upp bilderna en i taget → commit → annonsen ligger ute.
import { adsCall } from "./ads.js";
import { dbOwn } from "./db.js";
import { listingProblem, toHtmlText } from "./prolister.js";
import { purchasesCall } from "./purchases.js";
import { mergeSettings } from "./settings.js";
import { call as traderaCall } from "./traderauser.js";

export const MAX_IMAGES = 8;
const isSchleich = (l) => /schleich/i.test([l.title, l.listing?.item?.brand].filter(Boolean).join(" "));
const pick = (o, k) => o?.[k] ?? o?.[k[0].toUpperCase() + k.slice(1)];

// "0.5:2:101:49,…" (vikt:fraktbolag:produkt:pris, samma format som ProLister) → API:ets fraktval.
export function shippingOptions(text) {
  return String(text ?? "")
    .split(",")
    .map((s) => s.trim().split(":"))
    .filter((p) => p.length === 4 && p.every((x) => x !== "" && Number.isFinite(Number(x))))
    .map(([w, provider, product, cost]) => ({ shippingWeight: Number(w), shippingProviderId: Number(provider), shippingProductId: Number(product), cost: Math.round(Number(cost)) }));
}

export const categoryId = (text) => Number(String(text ?? "").match(/^\s*(\d+)/)?.[1]) || null;

// Skicket är ett kategoriattribut: hitta attributet som har värdet (t.ex. "Gott skick").
let attrCache = new Map();
export async function conditionAttribute(category, condition, auth, fetchImpl = fetch) {
  if (!condition) return null;
  const key = `${category}:${condition}`;
  if (attrCache.has(key)) return attrCache.get(key);
  const defs = await traderaCall(`/v4/categories/${category}/attribute-definitions`, { user: auth }, fetchImpl).catch(() => []);
  const want = condition.trim().toLowerCase();
  const def = (Array.isArray(defs) ? defs : []).find((d) => (pick(d, "possibleTermValues") ?? []).some((v) => String(v).toLowerCase() === want));
  const value = def ? (pick(def, "possibleTermValues") ?? []).find((v) => String(v).toLowerCase() === want) : null;
  const out = def ? { id: Number(pick(def, "id")), value: String(value) } : null;
  attrCache.set(key, out);
  return out;
}

// "Annat fraktsätt" hos Tradera (bolag 6, produkt 10): enda vägen till Finland/EU –
// Traderas fraktprodukter går bara inom Sverige.
export const ALTERNATIVE_SHIPPING = { shippingProviderId: 6, shippingProductId: 10 };
export const euShippingText = (s) => String(s.eu_shipping_text ?? "").replace(/\{pris\}/g, String(s.eu_shipping_cost));

// Annonsen → Traderas CreateItemRequest. eu: köpare i EU med eget fraktpris.
export function buildItemRequest(ad, settings, condition, { eu = false } = {}) {
  const s = mergeSettings(settings).listing;
  const shipping = shippingOptions(s.schleich_shipping);
  if (eu) shipping.push({ ...ALTERNATIVE_SHIPPING, cost: s.eu_shipping_cost, shippingWeight: 0.5 });
  return {
    title: String(ad.title).trim(),
    description: toHtmlText(ad.description),
    descriptionLanguageCodeIso2: "sv",
    ownReferences: [String(ad.id)],
    categoryId: categoryId(s.schleich_category),
    itemType: 3, // Köp nu
    duration: 30,
    restarts: 0,
    buyItNowPrice: Math.round(Number(ad.price)),
    vat: 0,
    acceptedBidderId: eu ? 4 : 1, // 1 = Sverige (ProListers "acceptedBidders 0"), 4 = EU, 3 = internationellt
    ...(eu ? { shippingCondition: euShippingText(s) } : {}),
    ...(shipping.length ? { shippingOptions: shipping } : {}),
    ...(condition ? { attributeValues: { terms: [{ id: condition.id, values: [condition.value] }] } } : {}),
    autoCommit: false,
  };
}

// Kontroll före publicering (samma som exporten + det API:et kräver).
export function publishProblem(ad, settings, { eu = false } = {}) {
  if (!ad) return "annonsen finns inte";
  if (eu && !(mergeSettings(settings).listing.eu_shipping_cost > 0)) return "ange fraktpris till EU under ⚙︎ → Annonser";
  if (ad.status !== "Godkänd") return `annonsen är ${String(ad.status).toLowerCase()}, inte godkänd`;
  if ((ad.channel || "Tradera") !== "Tradera") return "kanalen är inte Tradera";
  if (ad.tradera_item_id) return "redan publicerad";
  if (!isSchleich(ad)) return "bara Schleich-annonser kan publiceras via API:et än – använd ProLister";
  if (!categoryId(mergeSettings(settings).listing.schleich_category)) return "kategorin saknas i inställningarna";
  return listingProblem(ad);
}

async function userAuth(own = dbOwn) {
  const { auth } = await own({ op: "auth_get" });
  if (!auth?.token) throw new Error("Tradera-kontot är inte kopplat – koppla det under Inställningar.");
  if (auth.expires && Date.parse(auth.expires) < Date.now()) throw new Error("Nyckeln till Tradera har gått ut – koppla kontot igen.");
  return auth;
}

async function imageBytes(url, origin, fetchImpl) {
  const abs = /^https?:/.test(url) ? url : `${origin}${url}`;
  const res = await fetchImpl(abs, { signal: AbortSignal.timeout(20000) });
  if (!res.ok) throw new Error(`Bilden kunde inte hämtas (${res.status})`);
  const type = res.headers.get("content-type") ?? "";
  return { data: Buffer.from(await res.arrayBuffer()).toString("base64"), format: type.includes("png") ? 2 : type.includes("gif") ? 0 : 1 };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Publicerar en annons. Svarar { item_id, url } eller kastar ett fel med förklaring.
export async function publishAd(id, { settings = {}, origin = "", eu = false, ads = adsCall, own = dbOwn, purchases = purchasesCall, fetchImpl = fetch, wait = sleep } = {}) {
  const { listing: ad } = await ads({ op: "one", id });
  const problem = publishProblem(ad, settings, { eu });
  if (problem) throw new Error(problem);
  const auth = await userAuth(own);
  const s = mergeSettings(settings).listing;
  const condition = await conditionAttribute(categoryId(s.schleich_category), s.schleich_condition, auth, fetchImpl);
  const request = buildItemRequest(ad, settings, condition, { eu });
  const friendly = (err) => (err.status === 401 || err.status === 403 ? "Tradera godtar inte nyckeln för att lägga upp annonser – koppla kontot igen." : err.message);

  let created;
  try {
    created = await traderaCall("/v4/listings/items", { method: "POST", user: auth, body: request }, fetchImpl);
  } catch (err) {
    throw new Error(friendly(err));
  }
  const requestId = pick(created, "requestId");
  const itemId = pick(created, "itemId");
  if (!requestId) throw new Error("Tradera gav inget förfrågnings-id");
  for (const url of ad.image_urls.slice(0, MAX_IMAGES)) {
    const img = await imageBytes(url, origin, fetchImpl);
    await traderaCall(`/v4/listings/items/${requestId}/images`, { method: "POST", user: auth, body: { imageData: img.data, imageFormat: img.format } }, fetchImpl);
  }
  await traderaCall(`/v4/listings/items/${requestId}/commit`, { method: "POST", user: auth }, fetchImpl);

  // Tradera behandlar annonsen i kö: vänta på svaret (oftast några sekunder).
  let result = null;
  for (let i = 0; i < 10; i++) {
    const res = await traderaCall(`/v4/listings/request-results?requestIds=${requestId}`, { user: auth }, fetchImpl).catch(() => []);
    result = (Array.isArray(res) ? res : []).find((r) => String(pick(r, "requestId")) === String(requestId)) ?? null;
    const code = Number(pick(result, "resultCode"));
    if (code === 1) break;
    if ([2, 4, 8, 32, 64].includes(code)) throw new Error(`Tradera: ${pick(result, "message") || `kod ${code}`}`);
    await wait(2000);
  }
  const done = Number(pick(result, "resultCode")) === 1;
  await ads({ op: "published", id, item_id: itemId ?? null });
  // Rubriken till inköpets objekt – samma som exporten gör.
  await purchases({ op: "titles", items: [{ id: ad.id, title: ad.title }] }).catch(() => {});
  return { item_id: itemId ?? null, request_id: requestId, done, eu, url: itemId ? `https://www.tradera.com/item/${itemId}` : null };
}
