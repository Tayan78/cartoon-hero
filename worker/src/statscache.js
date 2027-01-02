// Färdigräknade siffror (tabellen stats_cache, migration 0043). Statistiken läser hela
// listings, och databasen tar en fråga i taget. Därför räknas den om högst en gång per ttl.

const MINUTE = 60000;
export const TTL = { drift: 15 * MINUTE, marknad: 60 * MINUTE, produkter: 60 * MINUTE };

// Svaret är compute() plus counted_at. Går omräkningen fel visas de förra siffrorna med sin tid.
// fresh = räkna om direkt (knappen ↻ i Drift).
export async function cachedStats(db, key, ttl, compute, { now = Date.now(), fresh = false } = {}) {
  const row = await db
    .prepare("SELECT value, counted_at FROM stats_cache WHERE key = ?1")
    .bind(key)
    .all()
    .then((r) => r.results[0])
    .catch(() => null);
  const old = row && { ...JSON.parse(row.value), counted_at: row.counted_at };
  if (old && !fresh && now - Date.parse(old.counted_at) < ttl) return old;
  let value;
  try {
    value = await compute();
  } catch (err) {
    if (old) return old;
    throw err;
  }
  const counted_at = new Date(now).toISOString();
  await db
    .prepare("INSERT INTO stats_cache (key, value, counted_at) VALUES (?1, ?2, ?3) ON CONFLICT(key) DO UPDATE SET value = excluded.value, counted_at = excluded.counted_at")
    .bind(key, JSON.stringify(value), counted_at)
    .run()
    .catch(() => {});
  return { ...value, counted_at };
}

// En insamling är klar: nästa visning räknar om. Siffrorna ligger kvar som reserv.
export async function expireStats(db) {
  await db.prepare("UPDATE stats_cache SET counted_at = '2000-01-01T00:00:00.000Z'").run().catch(() => {});
}
