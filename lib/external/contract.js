// Gemensamt format för annonser från andra källor än Tradera (docs/EXTERNA-KALLOR.md).
// Insamlaren skickar kort; här kontrolleras de, och nyckel och länk härleds från källa och id.
// Alla belopp är heltal i öre. null = okänt, 0 = noll kronor. Inga nätanrop.

export const SCHEMA_VERSION = 1;
export const MODES = ["off", "import", "shadow", "live"];
export const PRICE_BASIS = ["lot", "unit", "unknown"];
const MAX_ORE = 100_000_000; // 1 miljon kr

export const SOURCES = {
  blocket: {
    name: "Blocket",
    host: "www.blocket.se",
    item: /^\/recommerce\/forsale\/item\/([1-9]\d{0,19})\/?$/,
    url: (id) => `https://www.blocket.se/recommerce/forsale/item/${id}`,
    // Kortets egen bild. Bara adressen sparas; bilden hämtas av din webbläsare när kortet visas.
    image: /^https:\/\/images\.blocketcdn\.se\/dynamic\/480w\/item\/\d{1,20}\/[0-9a-f-]{36}$/,
    // Prisändringar mindre än så räknas inte (andel av senast kända pris).
    price_noise: 0,
    drop: "PRICE_DROP",
    // Samma sökning i en annan ordning: tar vid där den förra slutade i stället för en ny baslinje.
    continues: { "relevance-1": "published-desc-1" },
  },
  vinted: {
    name: "Vinted",
    host: "www.vinted.se",
    item: /^\/items\/([1-9]\d{0,19})(?:-[^/]*)?\/?$/,
    url: (id) => `https://www.vinted.se/items/${id}`,
    image: /^https:\/\/images\d{0,2}\.vinted\.net\/t\/[\w.\/-]{1,200}(?:\?s=[0-9a-f]{1,80})?$/,
    price_noise: 0.03, // beloppen räknas om från säljarens valuta och rör sig med kursen
    drop: "SEK_DROP",
  },
};
const sourceOf = (source) => {
  if (!Object.hasOwn(SOURCES, String(source))) throw new Error("Okänd källa");
  return SOURCES[source];
};

// Blanksteg (även hårda) blir ett vanligt, styrtecken och osynliga riktningstecken tas bort.
export const clean = (s) =>
  String(s ?? "").normalize("NFC").replace(/\s+/gu, " ").replace(/[\p{Cc}\p{Cf}]/gu, "").trim();

// Bildadress från källans egen bildserver, annars null. Allt annat avvisas av normalizeCard.
export const imageUrl = (source, u) => (typeof u === "string" && !u.includes("..") && SOURCES[source]?.image?.test(u) ? u : null);

const validId = (id) => typeof id === "string" && /^[1-9]\d{0,19}$/.test(id);

export function itemKey(source, id) {
  sourceOf(source);
  if (!validId(id)) throw new Error("Ogiltigt annons-id");
  return `${source}:${id}`;
}

export function itemUrl(source, id) {
  itemKey(source, id);
  return SOURCES[source].url(id);
}

// Länk → { source, external_id }. Bara https, rätt värd och rätt sökväg. Hämtar aldrig sidan.
export function parseItemUrl(link) {
  let u;
  try {
    u = new URL(String(link ?? "").trim());
  } catch {
    throw new Error("Ogiltig länk");
  }
  for (const [source, s] of Object.entries(SOURCES)) {
    if (u.protocol !== "https:" || u.host !== s.host || u.username || u.password) continue;
    const id = u.pathname.match(s.item)?.[1];
    if (id) return { source, external_id: id };
  }
  throw new Error("Länken går inte till en annons på Blocket eller Vinted");
}

const FIELDS = ["schema_version", "source", "external_id", "search_id", "observed_at", "published_at", "title", "brand", "condition", "currency", "price_ore", "incl_fee_ore", "shipping_ore", "shipping_available", "price_basis", "area", "age_text", "promoted", "image_url", "seller_id", "key", "url"];

const text = (v, name, max) => {
  if (v == null) return null;
  if (typeof v !== "string") throw new Error(`${name} ska vara text`);
  const t = clean(v);
  if (t.length > max) throw new Error(`${name} är för lång`);
  return t || null;
};
const ore = (v, name) => {
  if (v == null) return null;
  if (!Number.isSafeInteger(v) || v < 0 || v > MAX_ORE) throw new Error(`${name} ska vara hela ören`);
  return v;
};
const bool = (v, name) => {
  if (v == null) return null;
  if (typeof v !== "boolean") throw new Error(`${name} ska vara sant eller falskt`);
  return v;
};
export const isoTime = (v, name) => {
  if (v == null) return null;
  if (typeof v !== "string" || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d{1,3})?Z$/.test(v) || Number.isNaN(Date.parse(v))) throw new Error(`${name} ska vara tid i UTC`);
  return new Date(v).toISOString();
};

// Kontrollerar ett kort och fyller i nyckel och länk. Okända fält avvisas, så att till
// exempel säljarnamn eller beskrivningar aldrig följer med av misstag.
export function normalizeCard(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error("Kortet är inte ett objekt");
  const extra = Object.keys(raw).find((k) => !FIELDS.includes(k));
  if (extra) throw new Error(`Okänt fält: ${clean(extra).slice(0, 40)}`);
  if ((raw.schema_version ?? SCHEMA_VERSION) !== SCHEMA_VERSION) throw new Error("Fel version av formatet");
  const key = itemKey(raw.source, raw.external_id);
  const url = itemUrl(raw.source, raw.external_id);
  if (raw.key != null && raw.key !== key) throw new Error("Nyckeln stämmer inte med källa och id");
  if (raw.url != null) {
    const p = parseItemUrl(raw.url);
    if (p.source !== raw.source || p.external_id !== raw.external_id) throw new Error("Länken stämmer inte med källa och id");
  }
  if ((raw.currency ?? "SEK") !== "SEK") throw new Error("Bara SEK stöds");
  if (raw.image_url != null && !imageUrl(raw.source, raw.image_url)) throw new Error("Bildlänken är inte tillåten");
  // Bara plattformens nummer på säljaren, aldrig namnet.
  if (raw.seller_id != null && !validId(raw.seller_id)) throw new Error("Ogiltigt säljar-id");
  const title = text(raw.title, "Rubriken", 300);
  if (!title) throw new Error("Rubrik saknas");
  const basis = raw.price_basis ?? "unknown";
  if (!PRICE_BASIS.includes(basis)) throw new Error("Okänd prisgrund");
  return {
    schema_version: SCHEMA_VERSION,
    source: raw.source,
    external_id: raw.external_id,
    key,
    url,
    search_id: text(raw.search_id, "search_id", 60),
    observed_at: isoTime(raw.observed_at, "observed_at"),
    published_at: isoTime(raw.published_at, "published_at"),
    title,
    brand: text(raw.brand, "Märket", 100),
    condition: text(raw.condition, "Skicket", 100),
    currency: "SEK",
    price_ore: ore(raw.price_ore, "Priset"),
    incl_fee_ore: ore(raw.incl_fee_ore, "Priset med avgift"),
    shipping_ore: ore(raw.shipping_ore, "Frakten"),
    shipping_available: bool(raw.shipping_available, "shipping_available"),
    price_basis: basis,
    area: text(raw.area, "Orten", 100),
    age_text: text(raw.age_text, "Åldern", 60),
    promoted: bool(raw.promoted, "promoted") ?? false,
    image_url: raw.image_url ?? null,
    seller_id: raw.seller_id ?? null,
  };
}

// Samma annons flera gånger på sidan: det ordinarie kortet går före det betalda.
export function dedupe(cards) {
  const out = new Map();
  for (const c of cards) {
    const prev = out.get(c.key);
    if (!prev || (prev.promoted && !c.promoted)) out.set(c.key, c);
  }
  return [...out.values()];
}

// Kända kostnader. Totalen räknas bara när paketpris, avgift och frakt är kända.
export function costs(card) {
  const missing = [];
  if (card.price_ore == null) missing.push("pris");
  if (card.incl_fee_ore == null) missing.push("avgift");
  if (card.shipping_ore == null) missing.push("frakt");
  if (card.price_basis !== "lot") missing.push("prisgrund");
  return { price_ore: card.price_ore, incl_fee_ore: card.incl_fee_ore, shipping_ore: card.shipping_ore, total_ore: missing.length ? null : card.incl_fee_ore + card.shipping_ore, missing };
}

export const kr = (n) => (n == null ? null : `${(n / 100).toLocaleString("sv-SE", { minimumFractionDigits: n % 100 ? 2 : 0, maximumFractionDigits: 2 })} kr`);
