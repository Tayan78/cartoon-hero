// Modellkatalogen: din Schleich-databas (D1 "schleich", bara läsning) som grund,
// med försäljningsdata från marknadsdatabasen (loppis) per modellnummer.
// Varianter (16302-a, 16302-b) räknas ihop under grundnumret (16302).
import { isMarketOp, market } from "./market.js";
import { OTHER_BRAND, SCHLEICH, summarizeModel } from "./model.js";
export { OTHER_BRAND, SCHLEICH };

const SEX_SV = { mare: "sto", stallion: "hingst", foal: "föl", gelding: "valack", male: "hane", female: "hona", young: "unge", calf: "kalv", piglet: "kulting", puppy: "valp", kitten: "kattunge", lamb: "lamm", kid: "killing" };
const CACHE_KEY = "https://catalog.cache/models-v4";
export const isSchleichRow = (r) => {
  const t = String(r.title ?? "");
  if (OTHER_BRAND.test(t) && !SCHLEICH.test(t)) return false;
  return Boolean(r.linked) || SCHLEICH.test(t);
};
const CACHE_SECONDS = 600;

// Svenskt namn ur katalogen: name_sv, annars ras + kön/ålder – men bara för en
// figur av en riktig djurras (Tinker sto, Schäferhund). Annars null.
const BREED_GROUPS = new Set(["Hästar", "Hundar", "Katter", "Bondgårdsdjur", "Smådjur"]);
export function swedishName(it) {
  if (it.name_sv) return it.name_sv;
  if (!it.breed_sv || (it.item_type && it.item_type !== "figure") || (it.animal_group_sv && !BREED_GROUPS.has(it.animal_group_sv))) return null;
  const sex = SEX_SV[String(it.sex_age ?? "").toLowerCase()] ?? null;
  return [it.breed_sv, sex].filter(Boolean).join(" ");
}
// Katalogens engelska namn utan "Schleich 16301"-prefix.
export const cleanEnglish = (name) => String(name ?? "").replace(/^schleich\s+\d{5}\S*\s*/i, "").replace(/\(\s+/g, "(").trim() || null;
// Visningsnamn: svenskt där det finns (raser), annars engelska (personer, fantasy,
// set, vilda djur), sist tyska eller djurart.
export const displayName = (it) => swedishName(it) || cleanEnglish(it.name_en) || it.name_de || it.animal_sv || null;

// SELECT *: katalogens säljfält (name_sv, title_sv, status_norm, line, years_text från
// schleich-databas/scripts/enrich.py) används när de finns, annars räknas de fram här.
const CATALOG_SQL = "SELECT * FROM item WHERE base_number IS NOT NULL";

// Status: katalogens status_norm, annars wikins värde (active? / retiring 2026 / check).
export function lifeStatus(it) {
  const s = String(it.status_norm || it.status || "");
  if (s.startsWith("current") || s.startsWith("active") || s.startsWith("retiring")) return "current";
  if (s.startsWith("retired")) return "retired";
  return null;
}

// Katalogen grupperad per grundnummer.
export async function catalogItems(catalog) {
  const { results } = await catalog.prepare(CATALOG_SQL).all();
  const by = new Map();
  for (const it of results) {
    const key = String(it.base_number);
    const cur = by.get(key);
    if (!cur) {
      by.set(key, { ...it, model: key, variants: [it.item_number] });
      continue;
    }
    cur.variants.push(it.item_number);
    for (const k of Object.keys(it)) if (cur[k] == null && it[k] != null) cur[k] = it[k];
    if (it.release_year && (!cur.release_year || it.release_year < cur.release_year)) cur.release_year = it.release_year;
    if (it.retired_year && (!cur.retired_year || it.retired_year > cur.retired_year)) cur.retired_year = it.retired_year;
    if (lifeStatus(it) === "current") cur.status = it.status;
  }
  return by;
}

// Uppslag för Fota: vilka av numren finns i katalogen, och vad heter de.
export async function catalogLookup(catalog, numbers = []) {
  const nums = [...new Set(numbers.map((n) => String(n ?? "").match(/^\d{5}/)?.[0]).filter(Boolean))].slice(0, 400);
  if (!nums.length) return { found: {} };
  // D1 tar högst 100 parametrar per fråga: i omgångar om 90.
  const results = [];
  for (let i = 0; i < nums.length; i += 90) {
    const chunk = nums.slice(i, i + 90);
    results.push(...(await catalog.prepare(`${CATALOG_SQL} AND CAST(base_number AS INTEGER) IN (${chunk.map(() => "?").join(", ")})`).bind(...chunk.map(Number)).all()).results);
  }
  const found = {};
  for (const it of results) {
    const k = String(it.base_number);
    found[k] ??= {
      model: k, name_sv: swedishName(it), name_de: it.name_de, name_en: it.name_en, item_type: it.item_type,
      release_year: it.release_year == null ? null : Number(it.release_year), retired_year: it.retired_year == null ? null : Number(it.retired_year),
      status: lifeStatus(it), line: it.line ?? null, years_text: it.years_text ?? null, title_sv: it.title_sv ?? null, animal_group_sv: it.animal_group_sv,
    };
  }
  return { found };
}

const pct = (a, b) => (b ? Math.round((100 * a) / b) : null);

// En rad per modell: katalogens uppgifter + marknaden + din egen försäljning.
export async function catalogModels(env, { now = Date.now(), fresh = false } = {}) {
  const cache = typeof caches !== "undefined" ? caches.default : null;
  if (cache && !fresh) {
    const hit = await cache.match(CACHE_KEY);
    if (hit) return hit.json();
  }
  const [items, market, ownVinted] = await Promise.all([
    catalogItems(env.CATALOG),
    env.DB.prepare(
      `SELECT l.id, l.title, l.status, l.type, l.price, l.start_at, l.first_seen, l.end_at, l.reserve_met,
         COALESCE(p.model_number, l.model_number) AS model, p.model_number AS linked,
         (SELECT COUNT(*) FROM listing_products x WHERE x.listing_id = l.id) AS n_products,
         (SELECT own FROM sellers s WHERE s.id = l.seller_id) AS own,
         p.name AS product_name
       FROM listings l
       LEFT JOIN listing_products lp ON lp.listing_id = l.id
       LEFT JOIN products p ON p.key = lp.product_key
       WHERE p.model_number IS NOT NULL OR l.model_number IS NOT NULL`,
    ).all(),
    // Din försäljning utanför Tradera (Vinted m.fl.) ur katalogen. Bara artikel, pris och datum – aldrig köparen.
    env.CATALOG.prepare(
      `SELECT i.base_number AS model, s.product_name, s.price_sek, s.quantity, s.sold_at FROM sale s
       LEFT JOIN item i ON i.item_id = s.item_id WHERE COALESCE(s.channel, '') != 'Tradera'`,
    ).all().catch(() => ({ results: [] })),
  ]);

  const rowsBy = new Map();
  for (const r of market.results) {
    if (!isSchleichRow(r)) continue;
    const m = String(r.model ?? "").match(/^\d{5}/)?.[0];
    if (!m) continue;
    if (!rowsBy.has(m)) rowsBy.set(m, []);
    rowsBy.get(m).push(r);
  }
  const otherBy = new Map();
  for (const s of ownVinted.results) {
    const m = s.model ? String(s.model) : String(s.product_name ?? "").match(/\b(\d{5})\b/)?.[1];
    if (!m) continue;
    const o = otherBy.get(m) ?? { n: 0, sek: 0 };
    o.n += Number(s.quantity) || 1;
    o.sek += Number(s.price_sek) || 0;
    otherBy.set(m, o);
  }

  const since90 = now - 90 * 86400000;
  const out = [];
  const keys = new Set([...items.keys(), ...rowsBy.keys()]);
  for (const model of keys) {
    const it = items.get(model);
    const rows = rowsBy.get(model) ?? [];
    const s = summarizeModel(rows, { now });
    const sold = rows.filter((r) => r.status === "Såld" && r.reserve_met !== 0);
    const last = sold.map((r) => r.end_at).filter(Boolean).sort().at(-1) ?? null;
    const ownSold = sold.filter((r) => r.own === 1);
    const other = otherBy.get(model);
    if (!it && !rows.length) continue;
    out.push({
      model,
      in_catalog: Boolean(it),
      variants: it?.variants?.length > 1 ? it.variants.join(", ") : null,
      name: it ? displayName(it) : rows[0]?.product_name || rows[0]?.title || null,
      animal: it?.animal_sv ?? null,
      name_de: it?.name_de ?? null,
      name_en: it?.name_en ?? null,
      group: it?.animal_group_sv ?? null,
      breed: it?.breed_sv ?? null,
      type: it?.item_type ?? null,
      released: it?.release_year == null ? null : Number(it.release_year),
      retired: it?.retired_year == null ? null : Number(it.retired_year),
      status: it ? lifeStatus(it) : null,
      status_detail: it?.status_norm ?? null,
      line: it?.line ?? null,
      title_sv: it?.title_sv ?? null,
      series: it?.series ?? null,
      listings: rows.length,
      sold: s.sold,
      sold_any: sold.length, // även partier/paket
      sold_90: sold.filter((r) => Date.parse(r.end_at) >= since90).length,
      unsold: s.unsold,
      sell_through: s.sell_through,
      median: s.median,
      p25: s.p25,
      p75: s.p75,
      days_to_sell: s.days_to_sell,
      active: rows.filter((r) => r.status === "Aktiv" && (!r.end_at || Date.parse(r.end_at) > now)).length,
      active_low: s.active_low,
      last_sold: last,
      own_sold: ownSold.length + (other?.n ?? 0),
      own_sek: ownSold.reduce((a, r) => a + (r.price ?? 0), 0) + Math.round(other?.sek ?? 0),
    });
  }
  out.sort((a, b) => b.sold_any - a.sold_any || Number(a.model) - Number(b.model));
  const summary = {
    catalog: items.size,
    with_sales: out.filter((r) => r.in_catalog && r.sold_any).length,
    never_seen: out.filter((r) => r.in_catalog && !r.listings).length,
    not_in_catalog: out.filter((r) => !r.in_catalog).length,
    share_with_sales: pct(out.filter((r) => r.in_catalog && r.sold_any).length, items.size),
  };
  const data = { models: out, summary, generated: new Date(now).toISOString() };
  if (cache) await cache.put(CACHE_KEY, new Response(JSON.stringify(data), { headers: { "Content-Type": "application/json", "Cache-Control": `max-age=${CACHE_SECONDS}` } }));
  return data;
}

export async function catalog(env, body = {}) {
  if (!env.CATALOG) throw new Error("Katalogen (D1 schleich) är inte kopplad");
  if (body.op === "lookup") return catalogLookup(env.CATALOG, body.numbers);
  if (body.op === "models") return catalogModels(env, { fresh: Boolean(body.fresh) });
  if (isMarketOp(body.op)) return market(env, body); // produktregistret
  throw new Error("Okänd op");
}
