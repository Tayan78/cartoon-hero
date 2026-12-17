// Priskampanjer (loggen): skapas av appens server, som sköter själva anropen
// mot Tradera. Här sparas bara vad som ändrades, så att det kan ångras.
const ITEM_COLS = ["item_id", "title", "item_type", "old_price", "new_price", "old_opening", "new_opening", "status", "error", "request_id"];
const int = (v) => (v == null || v === "" || !Number.isFinite(Number(v)) ? null : Math.round(Number(v)));
const DAY = 86400000;
// Annonser som faktiskt fick ett nytt pris (även om de senare återställdes).
const applied = (t) => `(${t}.new_price IS NOT NULL OR ${t}.new_opening IS NOT NULL) AND ${t}.status NOT IN ('fel', 'hoppad')`;
export const stockholmDay = (iso) => new Date(iso).toLocaleDateString("sv-SE", { timeZone: "Europe/Stockholm" });
const addDays = (day, n) => new Date(Date.parse(`${day}T12:00:00Z`) + n * DAY).toISOString().slice(0, 10);
const dayDiff = (a, b) => Math.round((Date.parse(`${b}T12:00:00Z`) - Date.parse(`${a}T12:00:00Z`)) / DAY);
const median = (xs) => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};

// Räknar ihop uppföljningen (ren funktion, testas för sig).
// - Sålda: ordrar på annonsen efter kampanjens start.
// - Rabatt: hur mycket lägre priset var än före kampanjen, på de sålda.
// - Visningar per dag: veckan före kampanjen mot tiden efter, för annonser med statistik båda gångerna.
// - Jämförelse: annonser som låg ute samma dag men inte sänktes, och hur stor del av dem som sålts sedan dess.
export function followup({ campaign, items, sales, stats, active, now = new Date().toISOString() }) {
  const cday = stockholmDay(campaign.created_at);
  const sold = new Map(sales.map((s) => [String(s.item_id), s]));
  const rows = new Map();
  for (const r of stats) {
    const list = rows.get(String(r.item_id)) ?? [];
    list.push(r);
    rows.set(String(r.item_id), list);
  }
  const at = (list, day) => [...list].reverse().find((r) => r.day <= day) ?? null;
  const days = Math.max(0, Math.floor((Date.parse(now) - Date.parse(campaign.created_at)) / DAY));
  const totals = { before: 0, after: 0, n: 0, wish_at: 0, wish_now: 0, wish_n: 0 };
  const out = items.map((i) => {
    const auction = i.item_type === 1 && !i.new_price;
    const from = auction ? i.old_opening : i.old_price;
    const to = auction ? i.new_opening : i.new_price;
    const s = sold.get(String(i.item_id));
    const row = { item_id: i.item_id, title: i.title, item_type: i.item_type, status: i.status, from, to, discount: from != null && to != null ? from - to : null };
    if (s) Object.assign(row, { sold_at: s.sold_at, revenue: s.revenue, days_to_sale: Math.max(0, Math.round((Date.parse(s.sold_at) - Date.parse(campaign.created_at)) / DAY)) });
    const list = rows.get(String(i.item_id)) ?? [];
    const before = at(list, addDays(cday, -7));
    const mid = at(list, cday);
    const last = list[list.length - 1];
    if (before && mid && last && last.day > mid.day && mid.day > before.day) {
      row.views_before = (mid.views - before.views) / dayDiff(before.day, mid.day);
      row.views_after = (last.views - mid.views) / dayDiff(mid.day, last.day);
      totals.before += row.views_before;
      totals.after += row.views_after;
      totals.n++;
    }
    if (mid && last && last.day > mid.day && !s) {
      Object.assign(row, { wish_at: mid.wishlist, wish_now: last.wishlist });
      totals.wish_at += mid.wishlist ?? 0;
      totals.wish_now += last.wishlist ?? 0;
      totals.wish_n++;
    }
    return row;
  });
  const soldRows = out.filter((r) => r.sold_at);
  const mine = new Set(items.map((i) => String(i.item_id)));
  const others = active.map(String).filter((id) => !mine.has(id));
  const othersSold = others.filter((id) => sold.has(id)).length;
  const share = (a, b) => (b ? Math.round((a / b) * 100) : null);
  return {
    campaign,
    days,
    summary: {
      lowered: out.length,
      sold: soldRows.length,
      sold_share: share(soldRows.length, out.length),
      revenue: soldRows.reduce((a, r) => a + (r.revenue ?? 0), 0),
      discount: soldRows.reduce((a, r) => a + (r.discount ?? 0), 0),
      median_days: median(soldRows.map((r) => r.days_to_sale)),
      views: totals.n ? { items: totals.n, before: Math.round(totals.before * 10) / 10, after: Math.round(totals.after * 10) / 10 } : null,
      wishlist: totals.wish_n ? { items: totals.wish_n, at: totals.wish_at, now: totals.wish_now } : null,
      others: others.length ? { active: others.length, sold: othersSold, sold_share: share(othersSold, others.length) } : null,
    },
    items: out,
  };
}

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
             SUM(i.status = 'återställd') AS restored, SUM(i.status = 'hoppad') AS skipped,
             (SELECT COUNT(DISTINCT s.item_id) FROM own_sales s JOIN campaign_items x ON x.item_id = s.item_id
               WHERE x.campaign_id = c.id AND ${applied("x")} AND s.created_at >= c.created_at) AS sold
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
      // Senaste sänkningen per annons, med kampanjens priser: annonsen är en
      // kampanjprodukt så länge den ligger kvar på det priset (se lib/campaign.js).
      const { results } = await db
        .prepare(
          `SELECT i.item_id, i.campaign_id, i.updated_at AS at, i.item_type, i.old_price, i.new_price, i.old_opening, i.new_opening, c.label, c.percent
           FROM campaign_items i JOIN campaigns c ON c.id = i.campaign_id
           WHERE i.status IN ('sänkt', 'köad') ORDER BY i.updated_at`,
        )
        .all();
      const by = new Map();
      for (const r of results) by.set(r.item_id, { ...r, times: (by.get(r.item_id)?.times ?? 0) + 1 });
      return { changes: [...by.values()] };
    }
    case "followup": {
      // Uppföljning: vad hände med annonserna efter sänkningen, jämfört med dem som inte sänktes.
      if (!id) throw new Error("campaign_id saknas");
      const c = (await db.prepare("SELECT * FROM campaigns WHERE id = ?1").bind(id).all()).results[0];
      if (!c) throw new Error("Kampanjen finns inte");
      const cday = stockholmDay(c.created_at);
      const [items, sales, stats, active] = await Promise.all([
        db.prepare(`SELECT * FROM campaign_items i WHERE campaign_id = ?1 AND ${applied("i")} ORDER BY title`).bind(id).all(),
        db
          .prepare("SELECT item_id, MIN(created_at) AS sold_at, SUM(unit_price * COALESCE(quantity, 1)) AS revenue FROM own_sales WHERE created_at >= ?1 GROUP BY item_id")
          .bind(c.created_at)
          .all(),
        db
          .prepare("SELECT item_id, day, views, wishlist FROM own_item_stats WHERE day >= ?2 AND item_id IN (SELECT item_id FROM campaign_items WHERE campaign_id = ?1) ORDER BY day")
          .bind(id, addDays(cday, -8))
          .all(),
        // Annonser som låg ute när kampanjen gjordes (sparas varje natt).
        db.prepare("SELECT DISTINCT item_id FROM own_item_stats WHERE day BETWEEN ?1 AND ?2").bind(addDays(cday, -3), cday).all(),
      ]);
      return followup({ campaign: c, items: items.results, sales: sales.results, stats: stats.results, active: active.results.map((r) => r.item_id), now });
    }
    case "stats_put": {
      // Dagens visningar och bevakningar (skriver över samma dag).
      const day = /^\d{4}-\d{2}-\d{2}$/.test(String(body.day)) ? String(body.day) : now.slice(0, 10);
      const rows = (Array.isArray(body.rows) ? body.rows : []).filter((r) => r?.item_id).slice(0, 2000);
      for (let i = 0; i < rows.length; i += 100) {
        await db.batch(
          rows.slice(i, i + 100).map((r) =>
            db
              .prepare(
                `INSERT INTO own_item_stats (item_id, day, views, wishlist, price, updated_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6)
                 ON CONFLICT(item_id, day) DO UPDATE SET views = excluded.views, wishlist = excluded.wishlist, price = excluded.price, updated_at = excluded.updated_at`,
              )
              .bind(String(r.item_id), day, int(r.views), int(r.wishlist), int(r.price), now),
          ),
        );
      }
      return { saved: rows.length, day };
    }
    case "stats_since": {
      // Läget för varje annons den senaste dagen på eller före `day` (t.ex. för 7 dagar sedan).
      const day = String(body.day ?? "");
      const { results } = await db
        .prepare(
          `SELECT s.item_id, s.day, s.views, s.wishlist, s.price FROM own_item_stats s
           JOIN (SELECT item_id, MAX(day) AS d FROM own_item_stats WHERE day <= ?1 GROUP BY item_id) m ON m.item_id = s.item_id AND m.d = s.day`,
        )
        .bind(day)
        .all();
      return { stats: results };
    }
    default:
      throw new Error("Okänd op");
  }
}
