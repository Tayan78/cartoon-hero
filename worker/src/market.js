// Produktregistret: en gemensam tjänst för appen, inventeringen och Inköparen (docs/PRODUKTREGISTER.md).
// Läser katalogen (schleich) och appens databas (loppis) var för sig och slår ihop svaren här.
// Allt utom granskning och egna titlar är ren läsning. Inget här används av notiserna.
import { autoLink, byNumber, matchNumber, priceGroup } from "../../lib/catalog/match.js";
import { LANGS, condition, fold, makeTitle } from "../../lib/catalog/text.js";
import { countFigures } from "../../lib/lots.js";
import { swedishName } from "./catalog.js";
import { activeVersion, createImportKey, linkEvents, planNames } from "./market-import.js";
import { PEOPLE_OPS } from "./people.js";

export const MAX_QUERY = 80;
export const MAX_PAGE = 50;
export const MAX_RESOLVE = 200;
const MIN_MEDIAN = 3; // färre egna försäljningar än så ger ingen median
const LINKED = ["candidate", "verified"];
const all = async (db, sql, ...p) => (await db.prepare(sql).bind(...p).all()).results;
const list = (json) => JSON.parse(json ?? "[]");
const page = (v, d = 20) => Math.min(Math.max(Math.trunc(Number(v)) || d, 1), MAX_PAGE);
const langOf = (v) => (Object.hasOwn(LANGS, String(v)) ? v : "sv");

export const enabled = (env) => Boolean(env.CATALOG) && env.PRODUCT_REGISTER !== "0";
async function version(env) {
  if (!enabled(env)) throw new Error("Produktregistret är avstängt");
  const v = await activeVersion(env.CATALOG);
  if (!v) throw new Error("Produktregistret är inte importerat än");
  return v;
}

export async function marketStatus(env) {
  if (!enabled(env)) return { enabled: false, active: null };
  const db = env.CATALOG;
  try {
    const active = await activeVersion(db);
    if (!active) return { enabled: true, active: null };
    const [run, images, links] = await Promise.all([
      all(db, "SELECT snapshot, activated_at FROM market_import_runs WHERE version = ?1", active),
      all(db, "SELECT COUNT(*) AS n, SUM(status = 'redo') AS ready, SUM(blocked IS NOT NULL) AS blocked FROM reference_images"),
      all(db, "SELECT k.status, COUNT(*) AS n FROM market_listings l JOIN market_item_links k ON k.pid = l.pid WHERE l.version = ?1 GROUP BY k.status", active),
    ]);
    return { enabled: true, active, ...run[0], images: images[0], links: Object.fromEntries(links.map((l) => [l.status, l.n])) };
  } catch (err) {
    if (/no such table/i.test(err.message)) return { enabled: true, active: null };
    throw err;
  }
}

// ---------- Titlar ----------
// Svenska: din egen titel, annars katalogens. Andra språk: godkänd eller föreslagen titel, annars
// svenska med fallback utskrivet.
export function titleOf(item, locs, lang) {
  const own = locs.find((l) => l.lang === lang && l.item_id === item.item_id && l.item_number === item.item_number);
  if (own) return { lang, text: own.title, name: own.name, status: own.status, source: own.source, locked: Boolean(own.locked) };
  const name = swedishName(item) || item.name_en || item.name_de || null;
  const sv = item.title_sv ? { lang: "sv", text: item.title_sv, name, status: "catalog", source: "item" } : name ? { lang: "sv", text: makeTitle(name, item.item_number), name, status: "catalog", source: "item" } : null;
  if (lang === "sv" || !sv) return sv;
  return { ...titleOf(item, locs, "sv"), fallback: "sv", wanted: lang };
}
const titlesOf = (item, locs) => Object.fromEntries(Object.keys(LANGS).map((l) => [l, titleOf(item, locs, l)]));
const brief = (item, locs, lang) => ({
  itemId: item.item_id, itemNumber: item.item_number, type: item.item_type ?? null, years: item.years_text ?? null,
  name: titleOf(item, locs, "sv")?.name ?? null, title: titleOf(item, locs, lang),
});

const itemsById = (db, ids) => all(db, "SELECT * FROM item WHERE item_id IN (SELECT value FROM json_each(?1))", JSON.stringify(ids));
const locsById = (db, ids) => all(db, "SELECT * FROM item_localizations WHERE item_id IN (SELECT value FROM json_each(?1))", JSON.stringify(ids));

// ---------- Poster ----------
const POST = `SELECT l.pid, l.store, s.name AS store_name, s.country, l.title, l.description, l.category, l.url, l.model_candidate, l.number_hints, l.tagged_new, l.kind,
    p.price_type, p.observed_on, p.currency, p.low_minor, p.high_minor, p.available,
    k.status AS link_status, k.item_id AS link_item, k.item_number AS link_number, k.candidates, k.reason, k.reviewed_at, k.revision
  FROM market_listings l JOIN market_sources s ON s.version = l.version AND s.store = l.store
  LEFT JOIN market_prices p ON p.version = l.version AND p.pid = l.pid AND p.price_type = 'listing'
  LEFT JOIN market_item_links k ON k.pid = l.pid`;
const link = (r) => ({ status: r.link_status ?? "review", item_id: r.link_item });
const post = (r) => ({
  pid: r.pid, title: r.title, store: r.store_name, country: r.country, url: /^https:\/\//.test(r.url ?? "") ? r.url : null, kind: r.kind, condition: condition(r),
  price: r.currency ? { type: "listpris", currency: r.currency, low: r.low_minor, high: r.high_minor, inStock: r.available == null ? null : r.available === 1, observedOn: r.observed_on } : null,
  link: { status: r.link_status ?? "review", itemId: r.link_item, itemNumber: r.link_number, candidates: list(r.candidates), reason: r.reason, revision: r.revision },
});

// ---------- Sökning ----------
// Katalogen är liten (2 500 rader). Den läses en gång i minuten och söks i minnet, eftersom
// databasen inte kan jämföra å, ä och ö utan accenter.
let cache = null;
async function catalogIndex(db, v) {
  if (cache?.db === db && cache.v === v && Date.now() - cache.at < 60_000) return cache;
  const [items, locs] = await Promise.all([all(db, "SELECT * FROM item"), all(db, "SELECT * FROM item_localizations")]);
  const by = new Map();
  for (const l of locs) by.has(l.item_id) ? by.get(l.item_id).push(l) : by.set(l.item_id, [l]);
  const rows = items.map((it) => {
    const own = (by.get(it.item_id) ?? []).filter((l) => l.item_number === it.item_number);
    return { it, locs: own, number: fold(it.item_number), base: String(it.base_number ?? ""), hay: ` ${fold([it.item_number, it.title_sv, it.name_sv, it.name_en, it.name_de, it.breed_sv, it.breed, ...own.flatMap((l) => [l.title, ...list(l.aliases)])].filter(Boolean).join(" "))} ` };
  });
  cache = { db, v, at: Date.now(), rows };
  return cache;
}
const forget = () => (cache = null);

export async function search(env, { q, lang, store, country, in_stock, link_status, kind, limit, offset } = {}) {
  const v = await version(env);
  const text = String(q ?? "").trim();
  if (text.length > MAX_QUERY) throw new Error(`Sökningen får vara högst ${MAX_QUERY} tecken`);
  const words = [...new Set(fold(text).split(" ").filter(Boolean))].slice(0, 6);
  if (words.join("").length < 2) throw new Error("Skriv minst två tecken");
  const l = langOf(lang);
  const n = page(limit);
  const from = Math.max(Math.trunc(Number(offset)) || 0, 0);
  const { rows } = await catalogIndex(env.CATALOG, v);
  const whole = fold(text);
  const hits = rows
    .map((r) => ({ r, rank: r.number === whole ? 0 : r.base === whole ? 1 : words.every((w) => r.hay.includes(` ${w}`)) ? 2 : words.every((w) => r.hay.includes(w)) ? 3 : 9 }))
    .filter((h) => h.rank < 9)
    .sort((a, b) => a.rank - b.rank || a.r.it.item_id - b.r.it.item_id);
  // Ordet får stå var som helst i rubriken: "hevonen" hittar "Vuonohevonen".
  const cond = words.map((_, i) => `l.norm LIKE ?${i + 2} ESCAPE '\\'`);
  const args = words.map((w) => `%${w.replace(/[\\%_]/g, "\\$&")}%`);
  const filter = (sql, value) => {
    args.push(value);
    cond.push(sql.replace("?", `?${args.length + 1}`));
  };
  if (store) filter("l.store = ?", String(store));
  if (country) filter("s.country = ?", String(country));
  if (kind) filter("l.kind = ?", String(kind));
  if (link_status) filter("k.status = ?", String(link_status));
  if (typeof in_stock === "boolean") filter("p.available = ?", in_stock ? 1 : 0);
  const posts = await all(env.CATALOG, `${POST} WHERE l.version = ?1 AND ${cond.join(" AND ")} ORDER BY k.status NOT IN ('candidate', 'verified'), l.pid LIMIT ${n + 1} OFFSET ${from}`, v, ...args);
  const shown = posts.slice(0, n).map(post);
  return {
    query: text, lang: l,
    items: hits.slice(0, n).map((h) => ({ ...brief(h.r.it, h.r.locs, l), exact: h.rank === 0 })),
    items_total: hits.length,
    // Poster utan säker modell visas för sig.
    linked: shown.filter((p) => LINKED.includes(p.link.status)),
    unlinked: shown.filter((p) => !LINKED.includes(p.link.status)),
    next: posts.length > n ? from + n : null,
  };
}

// ---------- Priser ----------
export const median = (values) => {
  const s = [...values].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : Math.round((s[m - 1] + s[m]) / 2);
};

// Butikernas utropspriser per land. Nya varor, paket och ledtrådar hålls utanför underlaget.
export function markets(rows, item) {
  const out = { FI: null, SE: null, NL: null };
  const currency = { FI: "EUR", SE: "SEK", NL: "EUR" };
  for (const c of Object.keys(out)) out[c] = { currency: currency[c], verifiedSoldMedianMinor: null, listPrice: null, groups: { underlag: [], ny: [], paket: [], ledtrad: [], utanfor: [] } };
  for (const r of rows) out[r.country]?.groups[priceGroup(r, link(r), item)].push(post(r));
  for (const m of Object.values(out)) {
    const basis = m.groups.underlag.filter((p) => p.price && p.price.low > 0 && p.price.currency === m.currency);
    if (!basis.length) continue;
    m.listPrice = {
      low: Math.min(...basis.map((p) => p.price.low)), high: Math.max(...basis.map((p) => p.price.high)),
      count: basis.length, inStock: basis.filter((p) => p.price.inStock === true).length, soldOut: basis.filter((p) => p.price.inStock === false).length,
      observedOn: basis.map((p) => p.price.observedOn).sort().at(-1), sources: [...new Set(basis.map((p) => p.store))],
    };
  }
  return out;
}

// Poster som är kopplade till modellen, och poster där numret bara är en ledtråd.
const POSTS_FOR = `${POST} WHERE l.version = ?1 AND (k.item_id = ?2 AND k.item_number = ?3 OR (k.item_id IS NULL AND k.status <> 'rejected' AND instr('|' || COALESCE(l.number_hints, l.model_candidate, '') || '|', '|' || ?3 || '|') > 0)) AND COALESCE(k.status, '') <> 'rejected' ORDER BY p.low_minor, l.pid`;

const LOT = /\b(parti|paket|samling|lot|bundle|mix|set)\b/i;
const sale = (r) => ({ state: r.state, channel: r.channel, soldAt: r.sold_at, priceMinor: r.price, currency: "SEK", country: r.country ?? null });
// Dina försäljningar. Tradera kommer ur own_sales (Traderas ordrar), Vinted ur katalogens sale; samma
// försäljning kan ligga på båda ställena och räknas därför aldrig från båda. Köparens land
// registreras i appen; Vinted paras ihop på mejlets id, annars är landet okänt. Köparen och ordernumret läses aldrig.
async function ownSales(env, item, unique) {
  const [vinted, tradera] = await Promise.all([
    all(env.CATALOG, `SELECT s.channel, s.sold_at, s.price_sek, s.quantity, s.price_type, o.status, o.source_mail FROM sale s LEFT JOIN sales_order o ON o.order_id = s.order_id
      WHERE s.item_id = ?1 AND COALESCE(s.channel, '') <> 'Tradera' ORDER BY s.sold_at DESC`, item.item_id),
    unique && /^\d{5}$/.test(item.item_number)
      ? all(env.DB, `SELECT o.title, o.quantity, o.unit_price, o.paid_at, o.created_at, o.buyer_country FROM own_sales o JOIN listing_products lp ON lp.listing_id = o.item_id
          WHERE lp.product_key = ?1 AND o.private = 0 AND (SELECT COUNT(*) FROM listing_products x WHERE x.listing_id = o.item_id) = 1 ORDER BY o.created_at DESC LIMIT 200`, `SCHLEICH-${item.item_number}`)
      : [],
  ]);
  const refs = vinted.filter((r) => r.source_mail).map((r) => `vinted:${r.source_mail}`);
  const known = new Map(refs.length ? (await all(env.DB, "SELECT ref, buyer_country FROM sales WHERE ref IN (SELECT value FROM json_each(?1))", JSON.stringify(refs))).map((r) => [r.ref, r.buyer_country]) : []);
  const state = (done, pack) => (pack ? "paket" : done === true ? "slutford" : done === false ? "pa_vag" : "okand");
  const rows = [
    ...vinted.map((r) => ({ channel: r.channel, country: known.get(`vinted:${r.source_mail}`), sold_at: r.sold_at, price: r.price_sek == null ? null : Math.round(r.price_sek * 100), state: state(r.status === "Slutförd" ? true : /ej skickad|betald|skickad/i.test(r.status ?? "") ? false : null, r.price_type === "Bundle" || (r.quantity ?? 1) !== 1) })),
    ...tradera.map((r) => ({ channel: "Tradera", country: r.buyer_country, sold_at: String(r.created_at ?? r.paid_at ?? "").slice(0, 10), price: r.unit_price == null ? null : r.unit_price * 100, state: state(Boolean(r.paid_at), (r.quantity ?? 1) !== 1 || LOT.test(r.title ?? "") || Boolean(countFigures(r.title))) })),
  ].sort((a, b) => String(b.sold_at).localeCompare(String(a.sold_at)));
  const done = rows.filter((r) => r.state === "slutford" && r.price > 0);
  const stats = (list) => ({ completed: list.length, medianMinor: list.length >= MIN_MEDIAN ? median(list.map((r) => r.price)) : null });
  // Okänt land (null) visas för sig och räknas aldrig till något land.
  const byCountry = [...new Set(done.map((r) => r.country ?? null))].sort((a, b) => (a === null) - (b === null) || String(a).localeCompare(String(b))).map((c) => ({ country: c, ...stats(done.filter((r) => (r.country ?? null) === c)) }));
  return {
    ...stats(done), pending: rows.filter((r) => r.state === "pa_vag").length, currency: "SEK",
    medianNeeds: MIN_MEDIAN, byCountry, sales: rows.slice(0, 20).map(sale),
  };
}

async function theItem(env, id) {
  const [it] = await itemsById(env.CATALOG, [Number(id)]);
  if (!it) throw new Error("Modellen finns inte i katalogen");
  const same = await all(env.CATALOG, "SELECT item_id FROM item WHERE item_number = ?1 ORDER BY item_id", it.item_number);
  return { it, same: same.map((s) => s.item_id) };
}

export async function item(env, { item_id, lang } = {}) {
  const v = await version(env);
  const { it, same } = await theItem(env, item_id);
  const [locs, posts, own, stock] = await Promise.all([
    locsById(env.CATALOG, [it.item_id]),
    all(env.CATALOG, POSTS_FOR, v, it.item_id, it.item_number),
    ownSales(env, it, same.length === 1),
    same.length === 1 ? all(env.DB, "SELECT status, COUNT(*) AS n FROM inventory_items WHERE model_number = ?1 GROUP BY status", it.item_number) : [],
  ]);
  const linked = posts.filter((r) => LINKED.includes(r.link_status) && r.link_item === it.item_id);
  const images = await all(env.CATALOG, `SELECT x.sha256, i.width, i.height, i.status, x.pid FROM market_listing_images x JOIN reference_images i ON i.sha256 = x.sha256
    WHERE x.version = ?1 AND i.blocked IS NULL AND x.pid IN (SELECT value FROM json_each(?2)) GROUP BY x.sha256 ORDER BY x.pid, x.position LIMIT 60`, v, JSON.stringify(linked.map((r) => r.pid)));
  return {
    ...brief(it, locs, langOf(lang)), sameNumber: same.filter((x) => x !== it.item_id),
    released: it.release_year ?? null, retired: it.retired_year ?? null, breed: it.breed_sv ?? null,
    titles: titlesOf(it, locs), markets: markets(posts, it), recommendedMarket: null, own,
    stock: same.length === 1 ? { inStock: stock.find((s) => s.status === "i_lager")?.n ?? 0, total: stock.reduce((a, s) => a + s.n, 0) } : null,
    images: images.filter((i) => i.status === "redo").map(({ sha256, width, height, pid }) => ({ sha256, width, height, pid })),
    imagesMissing: images.filter((i) => i.status !== "redo").length,
  };
}

export async function prices(env, { item_id } = {}) {
  const v = await version(env);
  const { it, same } = await theItem(env, item_id);
  const [posts, own] = await Promise.all([all(env.CATALOG, POSTS_FOR, v, it.item_id, it.item_number), ownSales(env, it, same.length === 1)]);
  const pids = JSON.stringify(posts.map((p) => p.pid));
  const [options, history] = await Promise.all([
    all(env.CATALOG, "SELECT pid, label, price_minor, available, confirmed FROM market_options WHERE version = ?1 AND pid IN (SELECT value FROM json_each(?2)) ORDER BY oid", v, pids),
    all(env.CATALOG, "SELECT DISTINCT pid, price_type, observed_on, currency, low_minor, high_minor, available FROM market_prices WHERE pid IN (SELECT value FROM json_each(?1)) ORDER BY pid, observed_on", pids),
  ]);
  const by = (rows, pid) => rows.filter((r) => r.pid === pid).map(({ pid: _, ...r }) => r);
  const m = markets(posts, it);
  // Varianterna ligger under sin post: de är samma erbjudande och räknas inte en gång till.
  for (const c of Object.values(m)) for (const g of Object.values(c.groups)) for (const p of g) Object.assign(p, { options: by(options, p.pid), history: by(history, p.pid) });
  return { itemId: it.item_id, itemNumber: it.item_number, markets: m, own };
}

export async function title(env, { item_id, lang } = {}) {
  await version(env);
  const { it } = await theItem(env, item_id);
  return { itemId: it.item_id, itemNumber: it.item_number, languages: LANGS, title: titleOf(it, await locsById(env.CATALOG, [it.item_id]), langOf(lang)) };
}

export async function saveTitle(env, { item_id, lang, text } = {}, now = new Date().toISOString()) {
  await version(env);
  if (!Object.hasOwn(LANGS, String(lang))) throw new Error("Okänt språk");
  const { it } = await theItem(env, item_id);
  const t = String(text ?? "").replace(/\s+/g, " ").trim();
  if (t.length > 120) throw new Error("Titeln får vara högst 120 tecken");
  const db = env.CATALOG;
  if (t) {
    await db.prepare(`INSERT INTO item_localizations (item_id, lang, item_number, name, title, source, status, locked, updated_at) VALUES (?1, ?2, ?3, NULL, ?4, 'manuell', 'approved', 1, ?5)
      ON CONFLICT(item_id, lang) DO UPDATE SET item_number = excluded.item_number, title = excluded.title, source = excluded.source, status = excluded.status, locked = 1, updated_at = excluded.updated_at`).bind(it.item_id, lang, it.item_number, t, now).run();
  } else {
    // Tom titel = tillbaka till katalogens eller butikernas förslag.
    await db.prepare("DELETE FROM item_localizations WHERE item_id = ?1 AND lang = ?2").bind(it.item_id, lang).run();
    await rename(env, [it.item_id], now);
  }
  forget();
  return title(env, { item_id, lang });
}

// ---------- Uppslag i omgång (Inköparen och inventeringen) ----------
// Två frågor oavsett antal nummer. Svaren kommer i samma ordning som numren.
export async function resolve(env, { numbers, lang } = {}) {
  const v = await version(env);
  if (!Array.isArray(numbers)) throw new Error("numbers saknas");
  if (numbers.length > MAX_RESOLVE) throw new Error(`Högst ${MAX_RESOLVE} nummer per anrop`);
  const wanted = numbers.map((n) => String(n ?? "").trim());
  const valid = [...new Set(wanted.filter((n) => /^[\p{L}\p{N}][\p{L}\p{N} .-]{0,19}$/u.test(n)))];
  const items = valid.length ? await all(env.CATALOG, "SELECT * FROM item WHERE item_number IN (SELECT value FROM json_each(?1)) ORDER BY item_id", JSON.stringify(valid)) : [];
  const ids = items.map((i) => i.item_id);
  const [locs, posts] = ids.length ? await Promise.all([locsById(env.CATALOG, ids), all(env.CATALOG, `${POST} WHERE l.version = ?1 AND k.item_id IN (SELECT value FROM json_each(?2)) AND k.status IN ('candidate', 'verified')`, v, JSON.stringify(ids))]) : [[], []];
  const index = byNumber(items);
  return {
    results: wanted.map((number) => {
      if (!valid.includes(number)) return { number, status: "invalid", items: [] };
      const m = matchNumber(number, index);
      return {
        number, status: { candidate: "found", ambiguous: "ambiguous", unmatched: "unknown" }[m.status],
        items: (index.get(number) ?? []).map((it) => ({
          ...brief(it, locs, langOf(lang)),
          listPrices: Object.fromEntries(Object.entries(markets(posts.filter((p) => p.link_item === it.item_id && p.link_number === it.item_number), it)).filter(([, x]) => x.listPrice).map(([c, x]) => [c, { currency: x.currency, ...x.listPrice }])),
        })),
      };
    }),
  };
}

// ---------- Bilder ----------
// Referensurvalet inför bildmodellen: bara kontrollerade, ospärrade bilder av den enskilda modellen.
export async function referenceImages(env, { item_id } = {}) {
  const v = await version(env);
  const rows = await all(env.CATALOG, `SELECT DISTINCT i.sha256, i.width, i.height, i.mime, k.status AS link_status FROM market_item_links k JOIN item t ON t.item_id = k.item_id AND t.item_number = k.item_number
    JOIN market_listings l ON l.version = ?1 AND l.pid = k.pid JOIN market_listing_images x ON x.version = l.version AND x.pid = l.pid JOIN reference_images i ON i.sha256 = x.sha256
    WHERE k.item_id = ?2 AND k.status IN ('candidate', 'verified') AND l.kind = 'figur' AND i.status = 'redo' AND i.blocked IS NULL ORDER BY i.sha256`, v, Number(item_id) || 0);
  return { itemId: Number(item_id), images: rows };
}

// GET /data/catalog-image/<sha256>: bara färdiga bilder, aldrig en fri sökväg i R2.
export async function serveImage(env, sha) {
  const no = (status) => new Response("Bilden finns inte", { status, headers: { "Cache-Control": "no-store" } });
  if (!/^[0-9a-f]{64}$/.test(sha) || !enabled(env) || !env.REFS) return no(404);
  const [row] = await all(env.CATALOG, "SELECT r2_key, mime FROM reference_images WHERE sha256 = ?1 AND status = 'redo'", sha);
  const obj = row && (await env.REFS.get(row.r2_key));
  if (!obj) return no(404);
  return new Response(obj.body, { headers: { "Content-Type": row.mime, "X-Content-Type-Options": "nosniff", "Content-Security-Policy": "default-src 'none'", "Cache-Control": "private, max-age=86400" } });
}

// ---------- Granskning ----------
const REVIEW = ["review", "ambiguous", "unmatched", "candidate", "verified", "rejected"];
export async function review(env, { status = "review", hints = false, pid, limit, offset } = {}) {
  const v = await version(env);
  const n = page(limit);
  const from = Math.max(Math.trunc(Number(offset)) || 0, 0);
  if (!pid && !REVIEW.includes(status)) throw new Error("Okänd status");
  const rows = pid
    ? await all(env.CATALOG, `${POST} WHERE l.version = ?1 AND l.pid = ?2`, v, String(pid))
    : await all(env.CATALOG, `${POST} WHERE l.version = ?1 AND k.status = ?2${hints ? " AND l.number_hints IS NOT NULL" : ""} ORDER BY l.number_hints IS NULL, l.pid LIMIT ${n + 1} OFFSET ${from}`, v, status);
  const shown = rows.slice(0, n);
  const numbers = [...new Set(shown.flatMap((r) => [r.model_candidate, ...String(r.number_hints ?? "").split("|")]).filter(Boolean))];
  const pids = JSON.stringify(shown.map((r) => r.pid));
  const [items, images, events] = await Promise.all([
    all(env.CATALOG, "SELECT * FROM item WHERE item_number IN (SELECT value FROM json_each(?1)) OR item_id IN (SELECT value FROM json_each(?2)) ORDER BY item_id", JSON.stringify(numbers), JSON.stringify(shown.map((r) => r.link_item).filter(Boolean))),
    all(env.CATALOG, "SELECT x.pid, x.sha256, i.status, i.blocked FROM market_listing_images x JOIN reference_images i ON i.sha256 = x.sha256 WHERE x.version = ?1 AND x.pid IN (SELECT value FROM json_each(?2)) ORDER BY x.pid, x.position", v, pids),
    pid ? all(env.CATALOG, "SELECT at, actor, from_status, to_status, from_item, to_item, note FROM market_link_events WHERE pid = ?1 ORDER BY id DESC LIMIT 20", String(pid)) : [],
  ]);
  const locs = await locsById(env.CATALOG, items.map((i) => i.item_id));
  return {
    rows: shown.map((r) => {
      const own = [r.model_candidate, ...String(r.number_hints ?? "").split("|")].filter(Boolean);
      return {
        ...post(r), description: r.description, hints: own,
        candidates: items.filter((i) => own.includes(i.item_number) || i.item_id === r.link_item).map((i) => brief(i, locs, "sv")),
        images: images.filter((i) => i.pid === r.pid).map((i) => ({ sha256: i.sha256, ready: i.status === "redo", blocked: i.blocked })),
      };
    }),
    events, next: rows.length > n ? from + n : null,
  };
}

// Namnförslagen räknas om för de modeller som berörs.
async function rename(env, ids, now) {
  const v = await version(env);
  const only = new Set(ids.filter(Boolean));
  if (!only.size) return;
  const links = await all(env.CATALOG, "SELECT pid, status, item_id, item_number FROM market_item_links WHERE item_id IN (SELECT value FROM json_each(?1))", JSON.stringify([...only]));
  await env.CATALOG.batch((await planNames(env.CATALOG, v, new Map(links.map((l) => [l.pid, l])), now, only)).stmts);
}

// ---------- Modellförslag ----------
// Kön: poster utan säker modell med ett färdigt förslag, säkrast först. Hästar och ryttare är egna grupper.
const GRP = ["hastar", "ryttare", "djur", "tillbehor"];
const OPEN = "('review', 'unmatched', 'ambiguous')";
export async function suggestions(env, { group, level, offset, limit } = {}) {
  const v = await version(env);
  const db = env.CATALOG;
  const g = GRP.includes(group) ? group : null;
  const lv = ["hog", "medel", "lag"].includes(level) ? level : null;
  const n = page(limit, 10);
  const from = Math.max(Math.trunc(Number(offset)) || 0, 0);
  const [state] = await all(db, "SELECT value FROM market_state WHERE key = 'suggestions'");
  if (!state) return { run: null, counts: [], rows: [], next: null };
  const run = Number(state.value);
  // Första förslaget som du inte har avvisat gäller för posten.
  const FIRST = `SELECT s.pid, s.grp, s.level, s.score, s.source FROM market_suggestions s JOIN market_item_links k ON k.pid = s.pid AND k.status IN ${OPEN} JOIN market_listings l ON l.version = ?2 AND l.pid = s.pid
    WHERE s.run = ?1 AND s.rank = (SELECT MIN(x.rank) FROM market_suggestions x WHERE x.run = s.run AND x.pid = s.pid AND NOT EXISTS (SELECT 1 FROM market_rejected_models r WHERE r.pid = x.pid AND r.item_number = x.item_number))`;
  const [counts, queue] = await Promise.all([
    all(db, `SELECT grp, level, COUNT(*) AS n FROM (${FIRST}) GROUP BY grp, level`, run, v),
    all(db, `SELECT * FROM (${FIRST}) WHERE (?3 IS NULL OR grp = ?3) AND (?4 IS NULL OR level = ?4) ORDER BY CASE level WHEN 'hog' THEN 0 WHEN 'medel' THEN 1 ELSE 2 END, score DESC, pid LIMIT ${n + 1} OFFSET ${from}`, run, v, g, lv),
  ]);
  const pids = JSON.stringify(queue.slice(0, n).map((q) => q.pid));
  const [posts, found, images] = await Promise.all([
    all(db, `${POST} WHERE l.version = ?1 AND l.pid IN (SELECT value FROM json_each(?2))`, v, pids),
    all(db, `SELECT s.* FROM market_suggestions s WHERE s.run = ?1 AND s.pid IN (SELECT value FROM json_each(?2)) AND NOT EXISTS (SELECT 1 FROM market_rejected_models r WHERE r.pid = s.pid AND r.item_number = s.item_number) ORDER BY s.pid, s.rank`, run, pids),
    all(db, "SELECT x.pid, x.sha256 FROM market_listing_images x JOIN reference_images i ON i.sha256 = x.sha256 AND i.status = 'redo' WHERE x.version = ?1 AND x.pid IN (SELECT value FROM json_each(?2)) ORDER BY x.pid, x.position", v, pids),
  ]);
  const ids = found.map((s) => s.item_id).filter(Boolean);
  const [items, locs] = await Promise.all([itemsById(db, ids), locsById(db, ids)]);
  const titles = await all(db, "SELECT k.item_number, MIN(l.title) AS title FROM market_item_links k JOIN market_listings l ON l.version = ?1 AND l.pid = k.pid WHERE k.item_number IN (SELECT value FROM json_each(?2)) GROUP BY k.item_number", v, JSON.stringify(found.filter((s) => !s.item_id).map((s) => s.item_number)));
  return {
    run, counts, next: queue.length > n ? from + n : null,
    rows: queue.slice(0, n).map((q) => {
      const p = posts.find((x) => x.pid === q.pid);
      return {
        ...post(p), description: p.description, group: q.grp, level: q.level, images: images.filter((i) => i.pid === q.pid).map((i) => i.sha256),
        suggestions: found.filter((s) => s.pid === q.pid).map((s) => {
          const it = items.find((i) => i.item_id === s.item_id);
          return {
            itemNumber: s.item_number, itemId: s.item_id, inCatalog: Boolean(it), score: s.score, level: s.level, source: s.source, reasons: list(s.reasons), refSha: s.ref_sha, refUrl: /^https:\/\//.test(s.ref_url ?? "") ? s.ref_url : null,
            name: it ? brief(it, locs, "sv").name : titles.find((t) => t.item_number === s.item_number)?.title ?? null, years: it?.years_text ?? null,
          };
        }),
      };
    }),
  };
}

// "Fel modell": förslaget tas bort för posten och nästa visas. undo återställer.
export async function rejectSuggestion(env, { pid, item_number, undo } = {}, now = new Date().toISOString()) {
  await version(env);
  const db = env.CATALOG;
  if (!/^\d{4,6}(-[a-z0-9]+)?$/i.test(String(item_number ?? "")) || !(await all(db, "SELECT 1 FROM market_item_links WHERE pid = ?1", String(pid ?? ""))).length) throw new Error("Okänd post eller modell");
  await (undo ? db.prepare("DELETE FROM market_rejected_models WHERE pid = ?1 AND item_number = ?2").bind(pid, item_number) : db.prepare("INSERT OR IGNORE INTO market_rejected_models (pid, item_number, at) VALUES (?1, ?2, ?3)").bind(pid, item_number, now)).run();
  return { rejected: !undo };
}

// decision: verify (kräver item_id), number (ett nummer som saknas i katalogen), reject eller reset. revision skyddar mot att två skärmar skriver över varandra.
export async function saveReview(env, { pid, decision, item_id, item_number, revision, note } = {}, now = new Date().toISOString()) {
  await version(env);
  const db = env.CATALOG;
  const [old] = await all(db, "SELECT * FROM market_item_links WHERE pid = ?1", String(pid ?? ""));
  if (!old) throw new Error("Okänd post");
  if (Number(revision) !== old.revision) throw new Error("Posten har ändrats sedan du öppnade den. Ladda om.");
  let next;
  if (decision === "verify") {
    const { it } = await theItem(env, item_id);
    next = { status: "verified", item_id: it.item_id, item_number: it.item_number, reason: "Bekräftad av dig" };
  } else if (decision === "number") {
    // Rätt modell, men katalogen har den inte än. Posten kopplas till numret och räknas inte till någon katalogmodell.
    const number = String(item_number ?? "").trim();
    if (!/^\d{4,6}$/.test(number)) throw new Error("Skriv ett modellnummer med 4–6 siffror");
    if ((await all(db, "SELECT 1 FROM item WHERE item_number = ?1 LIMIT 1", number)).length) throw new Error("Numret finns i katalogen. Välj modellen i stället.");
    next = { status: "verified", item_id: null, item_number: number, reason: "Bekräftad av dig, saknas i katalogen" };
  } else if (decision === "reject") {
    next = { status: "rejected", item_id: null, item_number: old.item_number, reason: "Avvisad av dig" };
  } else if (decision === "reset") {
    const [l] = await all(db, "SELECT model_candidate, number_hints FROM market_listings WHERE pid = ?1 ORDER BY version DESC LIMIT 1", old.pid);
    const items = await all(db, "SELECT item_id, item_number FROM item WHERE item_number = ?1", l?.model_candidate ?? "");
    next = autoLink(l ?? {}, byNumber(items), new Set(old.set_number ? [old.set_number] : []));
  } else throw new Error("Okänt beslut");
  const text = String(note ?? "").trim().slice(0, 300) || null;
  await db.batch([
    // Fel revision ger NULL i en NOT NULL-kolumn, och då backas hela ändringen.
    db.prepare(`UPDATE market_item_links SET revision = CASE WHEN revision = ?2 THEN ?2 + 1 END, status = ?3, item_id = ?4, item_number = ?5, candidates = ?6, reason = ?7, method = ?8, reviewer = ?9, reviewed_at = ?10, updated_at = ?11 WHERE pid = ?1`)
      .bind(old.pid, old.revision, next.status, next.item_id, next.item_number, next.candidates ?? null, next.reason, decision === "reset" ? "nummer" : "manuell", decision === "reset" ? null : "app", decision === "reset" ? null : now, now),
    linkEvents(db, [{ pid: old.pid, from_status: old.status, to_status: next.status, from_item: old.item_id, to_item: next.item_id, note: text }], "app", now),
  ]);
  await rename(env, [old.item_id, next.item_id], now);
  forget();
  return { row: (await review(env, { pid: old.pid })).rows[0] ?? null };
}

const OPS = { status: marketStatus, search, item, prices, title, title_save: saveTitle, resolve, reference_images: referenceImages, review, review_save: saveReview, suggestions, suggestion_reject: rejectSuggestion, import_key: (env) => createImportKey(env.CATALOG), ...PEOPLE_OPS };
export const isMarketOp = (op) => Object.hasOwn(OPS, String(op));
export const market = (env, { op, ...body }) => {
  if (Object.hasOwn(PEOPLE_OPS, op) && !enabled(env)) throw new Error("Produktregistret är avstängt");
  return OPS[op](env, body);
};
