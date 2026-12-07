// Priskampanjer (loggen): skapas av appens server, som sköter själva anropen
// mot Tradera. Här sparas bara vad som ändrades, så att det kan ångras.
const ITEM_COLS = ["item_id", "title", "item_type", "old_price", "new_price", "old_opening", "new_opening", "status", "error", "request_id"];
const int = (v) => (v == null || v === "" || !Number.isFinite(Number(v)) ? null : Math.round(Number(v)));

export async function campaigns(db, body = {}, now = new Date().toISOString()) {
  const id = int(body.campaign_id);
  switch (body.op) {
    case "create": {
      const { results } = await db
        .prepare("INSERT INTO campaigns (created_at, label, percent, min_price, rounding) VALUES (?1, ?2, ?3, ?4, ?5) RETURNING id")
        .bind(now, String(body.label ?? "").slice(0, 200), Number(body.percent) || 0, int(body.min_price), String(body.rounding ?? "krona").slice(0, 10))
        .all();
      return { campaign_id: results[0].id };
    }
    case "items_put": {
      // Resultatet per annons (ny rad eller uppdaterad status).
      if (!id) throw new Error("campaign_id saknas");
      const rows = (Array.isArray(body.items) ? body.items : []).filter((r) => r?.item_id).slice(0, 500);
      if (rows.length) {
        await db.batch(
          rows.map((r) =>
            db
              .prepare(
                `INSERT INTO campaign_items (campaign_id, ${ITEM_COLS.join(", ")}, updated_at)
                 VALUES (?1, ${ITEM_COLS.map((_, i) => `?${i + 2}`).join(", ")}, ?${ITEM_COLS.length + 2})
                 ON CONFLICT(campaign_id, item_id) DO UPDATE SET
                   ${ITEM_COLS.slice(1).map((c) => `${c} = COALESCE(excluded.${c}, campaign_items.${c})`).join(", ")},
                   error = excluded.error, updated_at = excluded.updated_at`,
              )
              .bind(id, String(r.item_id), r.title == null ? null : String(r.title).slice(0, 200), int(r.item_type), int(r.old_price), int(r.new_price), int(r.old_opening), int(r.new_opening), r.status ?? null, r.error == null ? null : String(r.error).slice(0, 300), int(r.request_id), now),
          ),
        );
      }
      return { saved: rows.length };
    }
    case "undone": {
      if (!id) throw new Error("campaign_id saknas");
      await db.prepare("UPDATE campaigns SET undone_at = ?2 WHERE id = ?1").bind(id, now).run();
      return { undone: true };
    }
    case "list": {
      const { results } = await db
        .prepare(
          `SELECT c.*, COUNT(i.item_id) AS items,
             SUM(i.status = 'sänkt') AS lowered, SUM(i.status = 'köad') AS queued, SUM(i.status = 'fel') AS failed,
             SUM(i.status = 'återställd') AS restored, SUM(i.status = 'hoppad') AS skipped
           FROM campaigns c LEFT JOIN campaign_items i ON i.campaign_id = c.id
           GROUP BY c.id ORDER BY c.id DESC LIMIT ?1`,
        )
        .bind(Math.min(int(body.limit) ?? 20, 100))
        .all();
      return { campaigns: results };
    }
    case "get": {
      if (!id) throw new Error("campaign_id saknas");
      const [c, items] = await Promise.all([
        db.prepare("SELECT * FROM campaigns WHERE id = ?1").bind(id).all(),
        db.prepare("SELECT * FROM campaign_items WHERE campaign_id = ?1 ORDER BY title").bind(id).all(),
      ]);
      if (!c.results[0]) throw new Error("Kampanjen finns inte");
      return { campaign: c.results[0], items: items.results };
    }
    case "queued": {
      // Butiksannonser som väntar på Traderas kö.
      const { results } = await db.prepare("SELECT campaign_id, item_id, request_id, status FROM campaign_items WHERE request_id IS NOT NULL AND status IN ('köad', 'återställs') LIMIT 200").all();
      return { items: results };
    }
    case "last_changes": {
      // Senaste sänkningen per annons (visas i listan).
      const { results } = await db
        .prepare(
          `SELECT item_id, MAX(updated_at) AS at, COUNT(*) AS times FROM campaign_items
           WHERE status IN ('sänkt', 'köad') GROUP BY item_id`,
        )
        .all();
      return { changes: results };
    }
    default:
      throw new Error("Okänd op");
  }
}
