import { soldAt } from "./soldat.js";
// Översikten: körningar, anrop per dygn och siffror om databasen (D1).

const today = (now = Date.now()) => new Date(now).toISOString().slice(0, 10);

// Lägger till anrop för dygnet: { tradera_search: 3, gemini: 1, … }.
export async function addUsage(db, counts, now = Date.now()) {
  const day = today(now);
  const rows = Object.entries(counts ?? {}).filter(([api, n]) => api && Number(n) > 0);
  if (!rows.length) return { added: 0 };
  await db.batch(
    rows.map(([api, n]) =>
      db.prepare("INSERT INTO usage (day, api, count) VALUES (?1, ?2, ?3) ON CONFLICT(day, api) DO UPDATE SET count = usage.count + excluded.count").bind(day, String(api).slice(0, 40), Math.round(Number(n))),
    ),
  );
  return { added: rows.length };
}

// En körning: utan id = start (ger id), med id + progress = livstecken (förloppet i
// summary), med id = klar/fel. latest = senaste körningen av ett slag.
export async function recordRun(db, { id, name, started_at, finished_at, status, summary, progress, latest }) {
  if (latest) {
    const { results } = await db.prepare("SELECT id, name, started_at, finished_at, updated_at, status, summary FROM runs WHERE name = ?1 ORDER BY started_at DESC LIMIT 1").bind(String(latest)).all();
    return { run: results[0] ?? null };
  }
  if (id && progress) {
    await db.prepare("UPDATE runs SET updated_at = ?2, summary = ?3 WHERE id = ?1").bind(Number(id), new Date().toISOString(), summary ?? null).run();
    return { id: Number(id) };
  }
  if (id) {
    await db.prepare("UPDATE runs SET finished_at = ?2, updated_at = ?2, status = ?3, summary = ?4 WHERE id = ?1").bind(Number(id), finished_at ?? null, status ?? null, summary ?? null).run();
    return { id: Number(id) };
  }
  if (!name) throw new Error("name saknas");
  // En körning som aldrig blev klar (servern dog) markeras som avbruten när nästa startar.
  await db
    .prepare("UPDATE runs SET status = 'Avbruten', finished_at = COALESCE(finished_at, ?2) WHERE name = ?1 AND status = 'Pågår' AND COALESCE(updated_at, started_at) < ?3")
    .bind(String(name), started_at ?? new Date().toISOString(), new Date(Date.parse(started_at ?? new Date().toISOString()) - 5 * 60000).toISOString())
    .run();
  const row = await db
    .prepare("INSERT INTO runs (name, started_at, updated_at, status, summary) VALUES (?1, ?2, ?2, ?3, ?4) RETURNING id")
    .bind(String(name), started_at ?? new Date().toISOString(), status ?? "Pågår", summary ?? null)
    .all();
  // Rensa: behåll de 50 senaste per typ.
  await db.prepare("DELETE FROM runs WHERE name = ?1 AND id NOT IN (SELECT id FROM runs WHERE name = ?1 ORDER BY started_at DESC LIMIT 50)").bind(String(name)).run();
  return { id: row.results[0]?.id };
}

const UNRESOLVED = `COALESCE(type, '') <> 'auktion' AND end_at IS NOT NULL AND end_at < ?1 AND (status IS NULL OR status = 'Aktiv')`;

// Alla annonser räknade i ett svep: totalt och per nisch, serie och källa. Svaret är drygt
// hundra rader, så summeringen görs här i stället för med en fråga per uppdelning.
// NOT INDEXED: alla rader behövs, och rakt igenom går fortare än att slå upp dem en och en.
export const LISTING_COUNTS = "SELECT niche, series, source, status, COUNT(*) AS n, MAX(last_seen) AS last_seen FROM listings NOT INDEXED GROUP BY niche, series, source, status";
export function foldCounts(rows) {
  const out = { listings: 0, sold: 0, unsold: 0, active: 0, last_change: null };
  const groups = { niches: new Map(), series: new Map(), sources: new Map() };
  for (const r of rows) {
    const sold = r.status === "Såld" ? r.n : 0;
    out.listings += r.n;
    out.sold += sold;
    if (r.status === "Osåld") out.unsold += r.n;
    if (r.status === "Aktiv") out.active += r.n;
    if (r.last_seen && (!out.last_change || r.last_seen > out.last_change)) out.last_change = r.last_seen;
    for (const [name, key] of [["niches", r.niche ?? ""], ["series", r.series ?? ""], ["sources", r.source ?? "arket"]]) {
      const g = groups[name].get(key) ?? { key, listings: 0, sold: 0 };
      g.listings += r.n;
      g.sold += sold;
      groups[name].set(key, g);
    }
  }
  for (const [name, m] of Object.entries(groups)) out[name] = [...m.values()].sort((a, b) => b.listings - a.listings);
  return out;
}

// De tunga siffrorna i Drift. Sparas en stund av /data/dashboard (statscache.js).
export async function dashboardNumbers(db, { now = Date.now() } = {}) {
  const [counts, sellers, prices, unresolved, growth, soldByMonth] = await db.batch([
    db.prepare(LISTING_COUNTS),
    db.prepare("SELECT COUNT(*) AS sellers, SUM(watched = 1) AS watched, (SELECT COUNT(DISTINCT seller_id) FROM listings) AS all_sellers FROM sellers"),
    db.prepare("SELECT COUNT(*) AS price_points FROM price_history"),
    db.prepare(`SELECT COUNT(*) AS n FROM listings WHERE ${UNRESOLVED}`).bind(new Date(now).toISOString()),
    db.prepare("SELECT substr(first_seen, 1, 10) AS day, COUNT(*) AS n FROM listings WHERE first_seen >= ?1 GROUP BY day ORDER BY day").bind(today(now - 59 * 86400000)),
    db.prepare(`SELECT substr(${soldAt()}, 1, 7) AS month, COUNT(*) AS n FROM listings WHERE status = 'Såld' AND end_at IS NOT NULL AND substr(${soldAt()}, 1, 10) <= date('now', '+1 day') GROUP BY month ORDER BY month`),
  ]);
  const s = sellers.results[0] ?? {};
  return {
    db: {
      ...foldCounts(counts.results),
      unresolved: unresolved.results[0]?.n ?? 0,
      price_points: prices.results[0]?.price_points ?? 0,
      sellers: s.sellers ?? 0,
      watched: s.watched ?? 0,
      all_sellers: s.all_sellers ?? 0,
      size_bytes: counts.meta?.size_after ?? null,
    },
    growth: growth.results,
    sold_by_month: soldByMonth.results,
  };
}

// Körningar, anrop och Tradera-kontot läses alltid färskt. numbers = siffrorna ovan.
export async function dashboard(db, { now = Date.now(), numbers } = {}) {
  const since = today(now - 13 * 86400000);
  const heavy = numbers ?? (await dashboardNumbers(db, { now }));
  const [runs, usage] = await db.batch([
    db.prepare(
      "SELECT name, started_at, finished_at, updated_at, status, summary FROM runs r WHERE (SELECT COUNT(*) FROM runs r2 WHERE r2.name = r.name AND r2.started_at > r.started_at) < 3 ORDER BY name, started_at DESC",
    ),
    db.prepare("SELECT day, api, count FROM usage WHERE day >= ?1 ORDER BY day").bind(since),
  ]);
  // Ditt Tradera-konto: när nyckeln går ut och senaste hämtningen av ordrar (aldrig själva nyckeln).
  let ownAuth = null;
  try {
    const [a, sync, n] = await db.batch([
      db.prepare("SELECT json_extract(value, '$.expires') AS expires FROM app_secrets WHERE key = 'tradera_user'"),
      db.prepare("SELECT json_extract(value, '$.synced_at') AS synced_at FROM app_secrets WHERE key = 'orders_sync'"),
      db.prepare("SELECT COUNT(*) AS n FROM own_sales"),
    ]);
    ownAuth = { connected: a.results.length > 0, expires: a.results[0]?.expires ?? null, synced_at: sync.results[0]?.synced_at ?? null, sales: n.results[0]?.n ?? 0 };
  } catch {
    /* tabellerna finns inte än */
  }
  const runsByName = {};
  for (const r of runs.results) (runsByName[r.name] ??= []).push(r);
  return {
    now: new Date(now).toISOString(),
    ...heavy,
    runs: runsByName,
    usage: usage.results,
    own_auth: ownAuth,
  };
}

// ---------- Förslag på konkurrenter ----------
// Säljare i databasen rankade efter sålda Schleich-annonser (nisch, serie eller
// Schleich-sökningen), med säljgrad, medianpris och vad de mest säljer.
const SCHLEICH_ROW = "(l.niche IS NOT NULL OR l.series IS NOT NULL OR l.source = 'sök')";
const median = (xs) => {
  const s = xs.filter((x) => x > 0).sort((a, b) => a - b);
  if (!s.length) return null;
  const m = Math.floor(s.length / 2);
  return Math.round(s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2);
};

export async function competitors(db, { limit = 40, min = 10, now = Date.now() } = {}) {
  const since = new Date(now - 90 * 86400000).toISOString();
  const { results: top } = await db
    .prepare(
      `SELECT l.seller_id AS id, MAX(l.seller) AS alias, COUNT(*) AS listings,
         SUM(l.status = 'Såld') AS sold, SUM(l.status = 'Osåld') AS unsold, SUM(l.status = 'Aktiv') AS active,
         SUM(l.status = 'Såld' AND ${soldAt("l.")} >= ?1) AS sold_90d, MAX(l.end_at) AS last_end,
         COALESCE(MAX(s.watched), 0) AS watched
       FROM listings l LEFT JOIN sellers s ON s.id = l.seller_id
       WHERE l.seller_id IS NOT NULL AND ${SCHLEICH_ROW} AND COALESCE(s.own, 0) = 0
       GROUP BY l.seller_id HAVING COUNT(*) >= ?2
       ORDER BY sold DESC, listings DESC LIMIT ?3`,
    )
    .bind(since, Math.max(1, Number(min) || 10), Math.min(Number(limit) || 40, 100))
    .all();
  if (!top.length) return { sellers: [] };
  const ids = top.map((t) => t.id);
  const { results: rows } = await db
    .prepare(`SELECT l.seller_id AS id, l.status, l.price, l.niche, l.series FROM listings l WHERE l.seller_id IN (${ids.map(() => "?").join(", ")}) AND ${SCHLEICH_ROW}`)
    .bind(...ids)
    .all();
  const by = new Map(ids.map((id) => [id, []]));
  for (const r of rows) by.get(r.id)?.push(r);
  return {
    sellers: top.map((t) => {
      const mine = by.get(t.id) ?? [];
      const mix = {};
      for (const r of mine) {
        const key = r.series ? r.series.split(",")[0] : r.niche || "övrigt";
        mix[key] = (mix[key] ?? 0) + 1;
      }
      const ended = (t.sold ?? 0) + (t.unsold ?? 0);
      return {
        ...t,
        watched: Boolean(t.watched),
        sell_through: ended ? Math.round((100 * t.sold) / ended) : null,
        median_sold: median(mine.filter((r) => r.status === "Såld").map((r) => r.price)),
        mix: Object.entries(mix).sort((a, b) => b[1] - a[1]).slice(0, 3).map(([key, n]) => ({ key, share: Math.round((100 * n) / mine.length) })),
      };
    }),
  };
}

// ---------- Produkter ----------
// Täckning (hur stor del av Schleich-annonserna som är kopplade till en produkt)
// och de mest sålda produkterna. Priser räknas bara på annonser med en enda
// produkt (ett paketpris säger inget om en enskild modell).
export async function productStats(db, { limit = 30 } = {}) {
  const [coverage, byMethod, top] = await db.batch([
    db.prepare(
      `SELECT (SELECT COUNT(*) FROM listings WHERE niche IS NOT NULL OR series IS NOT NULL OR source = 'sök') AS schleich,
              (SELECT COUNT(DISTINCT listing_id) FROM listing_products) AS linked,
              (SELECT COUNT(*) FROM products) AS products,
              (SELECT COUNT(*) FROM listing_snapshots) AS snapshots,
              (SELECT COUNT(*) FROM categories) AS categories,
              (SELECT COUNT(*) FROM listings WHERE detail_at IS NOT NULL AND (niche IS NOT NULL OR series IS NOT NULL OR source = 'sök')) AS detailed`,
    ),
    db.prepare("SELECT COALESCE(method, '') AS method, COUNT(*) AS n FROM listing_products GROUP BY method ORDER BY n DESC"),
    db
      .prepare(
        `SELECT lp.product_key AS key, COUNT(*) AS listings, SUM(l.status = 'Såld') AS sold, SUM(l.status = 'Aktiv') AS active
         FROM listing_products lp JOIN listings l ON l.id = lp.listing_id
         GROUP BY lp.product_key ORDER BY sold DESC, listings DESC LIMIT ?1`,
      )
      .bind(Math.min(Number(limit) || 30, 200)),
  ]);
  const keys = top.results.map((t) => t.key);
  let detail = [];
  if (keys.length) {
    detail = (
      await db
        .prepare(
          `SELECT lp.product_key AS key, l.title, l.status, l.price,
             (SELECT COUNT(*) FROM listing_products x WHERE x.listing_id = lp.listing_id) AS products_in_listing
           FROM listing_products lp JOIN listings l ON l.id = lp.listing_id WHERE lp.product_key IN (${keys.map(() => "?").join(", ")})`,
        )
        .bind(...keys)
        .all()
    ).results;
  }
  const by = new Map(keys.map((k) => [k, []]));
  for (const r of detail) by.get(r.key)?.push(r);
  const c = coverage.results[0] ?? {};
  return {
    coverage: { ...c, share: c.schleich ? Math.round((100 * c.linked) / c.schleich) : 0 },
    methods: byMethod.results,
    products: top.results.map((t) => {
      const rows = by.get(t.key) ?? [];
      const single = rows.filter((r) => r.products_in_listing === 1);
      const titles = {};
      for (const r of single) titles[r.title] = (titles[r.title] ?? 0) + 1;
      const ended = single.filter((r) => r.status === "Såld" || r.status === "Osåld").length;
      const soldPrices = single.filter((r) => r.status === "Såld").map((r) => r.price);
      return {
        ...t,
        name: Object.entries(titles).sort((a, b) => b[1] - a[1])[0]?.[0] ?? null,
        median_sold: median(soldPrices),
        sold_single: soldPrices.length,
        sell_through: ended ? Math.round((100 * soldPrices.length) / ended) : null,
      };
    }),
  };
}

// ---------- Veckan (startsidan) ----------
// Sålda Schleich-annonser senaste N dygnen: hela marknaden, ditt eget konto och
// de fem konkurrenter som sålt mest. Föregående period för jämförelse.
const TOP_N = 10;
export async function weekStats(db, { days = 7, now = Date.now() } = {}) {
  const n = Math.min(Math.max(Number(days) || 7, 1), 90);
  const since = new Date(now - n * 86400000).toISOString();
  const before = new Date(now - 2 * n * 86400000).toISOString();
  const nowIso = new Date(now).toISOString();
  const SOLD = `l.status = 'Såld' AND ${SCHLEICH_ROW}`;
  const [market, mine, top, own] = await db.batch([
    db
      .prepare(
        `SELECT SUM(l.end_at >= ?1) AS sold, SUM(CASE WHEN l.end_at >= ?1 THEN l.price END) AS revenue, SUM(l.end_at < ?1) AS prev
         FROM listings l WHERE ${SOLD} AND l.end_at >= ?2 AND l.end_at <= ?3`,
      )
      .bind(since, before, nowIso),
    db
      .prepare(
        `SELECT SUM(l.end_at >= ?1) AS sold, SUM(CASE WHEN l.end_at >= ?1 THEN l.price END) AS revenue, SUM(l.end_at < ?1) AS prev
         FROM listings l JOIN sellers s ON s.id = l.seller_id AND s.own = 1 WHERE ${SOLD} AND l.end_at >= ?2 AND l.end_at <= ?3`,
      )
      .bind(since, before, nowIso),
    // Topplistan: alla säljare inklusive dig, rangordnade. Topp N + din rad om du är längre ner.
    db
      .prepare(
        `WITH ranked AS (
           SELECT l.seller_id AS id, MAX(l.seller) AS alias, COUNT(*) AS sold, SUM(l.price) AS revenue, COALESCE(MAX(s.own), 0) AS own,
             ROW_NUMBER() OVER (ORDER BY COUNT(*) DESC, SUM(l.price) DESC) AS rank
           FROM listings l LEFT JOIN sellers s ON s.id = l.seller_id
           WHERE ${SOLD} AND l.end_at >= ?1 AND l.end_at <= ?2 AND l.seller_id IS NOT NULL
           GROUP BY l.seller_id)
         SELECT * FROM ranked WHERE rank <= ?3 OR own = 1 ORDER BY rank`,
      )
      .bind(since, nowIso, TOP_N),
    db.prepare("SELECT id, alias FROM sellers WHERE own = 1 LIMIT 1"),
  ]);
  const m = market.results[0] ?? {};
  const y = mine.results[0] ?? {};
  const sold = m.sold ?? 0;
  return {
    days: n,
    since,
    own: own.results[0] ?? null,
    market: { sold, revenue: m.revenue ?? 0, prev: m.prev ?? 0 },
    mine: { sold: y.sold ?? 0, revenue: y.revenue ?? 0, prev: y.prev ?? 0, share: sold ? Math.round((1000 * (y.sold ?? 0)) / sold) / 10 : 0 },
    top: top.results.map((t) => ({ ...t, own: Number(t.own) === 1, share: sold ? Math.round((1000 * t.sold) / sold) / 10 : 0 })),
  };
}
