// Finlandssajten (Lelutalli): klick på köpknappen per dag, språk och figur, och vilka
// klickade figurer som sedan sålts (dina Tradera-ordrar). Bara läsning, inga personuppgifter.
const iso = (d) => d.toISOString().slice(0, 10);

export async function site(db, body = {}, now = new Date()) {
  switch (body.op) {
    case "summary": {
      const days = Math.min(Math.max(Number(body.days) || 30, 1), 90);
      const since = iso(new Date(now.getTime() - (days - 1) * 864e5));
      const [perDay, top, sold, vDay, vCountry, vSource, vLanding, vDevice, vCity, cDevice, cCity] = await db.batch([
        db.prepare("SELECT day, lang, SUM(clicks) AS clicks FROM site_clicks WHERE day >= ?1 GROUP BY day, lang ORDER BY day").bind(since),
        db
          .prepare(
            `SELECT c.item_id, SUM(c.clicks) AS clicks, SUM(CASE WHEN c.lang = 'fi' THEN c.clicks ELSE 0 END) AS fi, MIN(c.day) AS first_day,
               l.title, l.price, l.status, l.url
             FROM site_clicks c LEFT JOIN listings l ON l.id = c.item_id
             WHERE c.day >= ?1 GROUP BY c.item_id ORDER BY clicks DESC, first_day DESC LIMIT 15`,
          )
          .bind(since),
        // Såld efter första klicket = troligen via sajten (en uppskattning, inte exakt).
        db
          .prepare(
            `SELECT s.item_id, s.title, s.unit_price, COALESCE(s.quantity, 1) AS quantity, COALESCE(s.paid_at, s.created_at) AS at
             FROM own_sales s
             JOIN (SELECT item_id, MIN(day) AS first_day FROM site_clicks WHERE day >= ?1 GROUP BY item_id) c ON c.item_id = s.item_id
             WHERE substr(COALESCE(s.paid_at, s.created_at), 1, 10) >= c.first_day
             ORDER BY at DESC LIMIT 50`,
          )
          .bind(since),
        db.prepare("SELECT day, SUM(views) AS views, SUM(entrances) AS visits FROM site_views WHERE day >= ?1 GROUP BY day").bind(since),
        db.prepare("SELECT country, SUM(entrances) AS visits, SUM(views) AS views FROM site_views WHERE day >= ?1 GROUP BY country ORDER BY visits DESC, views DESC LIMIT 8").bind(since),
        db.prepare("SELECT source, SUM(entrances) AS visits FROM site_views WHERE day >= ?1 AND source <> 'intern' GROUP BY source ORDER BY visits DESC").bind(since),
        db.prepare("SELECT path, SUM(entrances) AS visits, SUM(views) AS views FROM site_views WHERE day >= ?1 GROUP BY path ORDER BY visits DESC, views DESC LIMIT 10").bind(since),
        db.prepare("SELECT device, SUM(entrances) AS visits, SUM(views) AS views FROM site_views WHERE day >= ?1 GROUP BY device ORDER BY visits DESC").bind(since),
        db.prepare("SELECT city, country, SUM(entrances) AS visits, SUM(views) AS views FROM site_views WHERE day >= ?1 GROUP BY city, country ORDER BY visits DESC, views DESC LIMIT 12").bind(since),
        db.prepare("SELECT device, SUM(clicks) AS clicks FROM site_clicks WHERE day >= ?1 GROUP BY device ORDER BY clicks DESC").bind(since),
        db.prepare("SELECT city, country, SUM(clicks) AS clicks FROM site_clicks WHERE day >= ?1 GROUP BY city, country ORDER BY clicks DESC LIMIT 12").bind(since),
      ]);
      const views = new Map(vDay.results.map((r) => [r.day, r]));
      const byDay = new Map();
      for (let i = 0; i < days; i++) byDay.set(iso(new Date(now.getTime() - (days - 1 - i) * 864e5)), { fi: 0, sv: 0 });
      for (const r of perDay.results) {
        const d = byDay.get(r.day);
        if (d) d[r.lang === "sv" ? "sv" : "fi"] += r.clicks;
      }
      const series = [...byDay].map(([day, v]) => ({ day, ...v, total: v.fi + v.sv, visits: views.get(day)?.visits ?? 0, views: views.get(day)?.views ?? 0 }));
      const sum = (list) => list.reduce((s, d) => s + d.total, 0);
      const soldRows = sold.results;
      return {
        since,
        days: series,
        totals: {
          d7: sum(series.slice(-7)),
          d30: sum(series),
          fi: series.reduce((s, d) => s + d.fi, 0),
          sv: series.reduce((s, d) => s + d.sv, 0),
          items: top.results.length,
        },
        top: top.results,
        visits: {
          d7: series.slice(-7).reduce((s, d) => s + d.visits, 0),
          d30: series.reduce((s, d) => s + d.visits, 0),
          views30: series.reduce((s, d) => s + d.views, 0),
          countries: vCountry.results,
          sources: vSource.results,
          landing: vLanding.results,
          devices: vDevice.results,
          cities: vCity.results,
        },
        clicks: { devices: cDevice.results, cities: cCity.results },
        sold: {
          count: soldRows.reduce((s, r) => s + r.quantity, 0),
          revenue: soldRows.reduce((s, r) => s + (r.unit_price ?? 0) * r.quantity, 0),
          items: soldRows.slice(0, 10),
        },
      };
    }
    default:
      throw new Error(`Okänd site-operation: ${body.op}`);
  }
}
