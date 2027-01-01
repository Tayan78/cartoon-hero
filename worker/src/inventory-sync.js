// Etapp 2: Tradera-försäljning till lagret. Dina Tradera-ordrar hämtas redan till
// bokföringen (own_sales, varje natt och när appen synkar). Här blir varje ny order med
// en annons som finns i lagret en lagerorder: exemplaren reserveras, annonsen markeras
// såld och samma figur på andra kanaler (Vinted) får en uppgift om att tas bort.
//
// Regler:
// - Samma Tradera-order blir aldrig två lagerordrar (ordernumret är unikt i lagret).
// - Annonser som redan har en order (t.ex. registrerad för hand) hoppas över.
// - Går exemplaret inte att reservera (saknas, redan reserverat) skapas en
//   utredningsuppgift med förklaring, en gång per order. Inget skrivs över.
// - Bara försäljningar från 30 dagar före lagrets start räknas (äldre är historik).
// - Köparens uppgifter finns inte i own_sales och läses aldrig.
import { Blocked, enabled, orderStatus, sale } from "./inventory.js";
import { matchVintedSale } from "../../public/vinted-ref.js";

const all = async (db, sql, ...args) => (await db.prepare(sql).bind(...args).all()).results;
const one = async (db, sql, ...args) => (await all(db, sql, ...args))[0] ?? null;
const MAX_ORDERS = 50; // per körning; resten tas nästa gång

export async function syncTraderaSales(db, now = new Date().toISOString()) {
  if (!(await enabled(db))) return { skipped: "lagret är inte aktiverat" };
  const start = await one(db, "SELECT MIN(created_at) AS at FROM inventory_items");
  if (!start?.at) return { created: 0, blocked: 0 };
  const cutoff = new Date(Date.parse(start.at) - 30 * 864e5).toISOString();
  const rows = await all(
    db,
    `SELECT s.order_id, s.item_id, s.title, s.quantity, s.unit_price, s.created_at, l.id AS listing_id
       FROM own_sales s
       JOIN inv_listings l ON l.channel = 'tradera' AND l.account = '' AND l.external_id = s.item_id
      WHERE s.created_at >= ?1
        AND EXISTS (SELECT 1 FROM inv_listing_items x WHERE x.listing_id = l.id)
        AND NOT EXISTS (SELECT 1 FROM inv_order_lines ol WHERE ol.listing_id = l.id)
        AND NOT EXISTS (SELECT 1 FROM inv_orders o WHERE o.channel = 'tradera' AND o.account = '' AND o.external_order_id = CAST(s.order_id AS TEXT))
        AND NOT EXISTS (SELECT 1 FROM inv_tasks t WHERE t.kind = 'utred' AND t.note LIKE 'Tradera-order ' || s.order_id || ':%')
      ORDER BY s.created_at, s.order_id, s.item_id
      LIMIT 500`,
    cutoff,
  );
  const orders = new Map();
  for (const r of rows) {
    if (!orders.has(r.order_id)) orders.set(r.order_id, []);
    orders.get(r.order_id).push(r);
  }
  let created = 0;
  let blocked = 0;
  const errors = [];
  for (const [orderId, lines] of [...orders].slice(0, MAX_ORDERS)) {
    try {
      const r = await sale(
        db,
        {
          channel: "tradera",
          external_order_id: String(orderId),
          sold_at: lines[0].created_at,
          note: "Hämtad automatiskt från Tradera",
          lines: lines.map((l) => ({ listing_id: l.listing_id, price_ore: l.unit_price != null ? Math.round(Number(l.unit_price) * (Number(l.quantity) || 1) * 100) : null })),
        },
        now,
      );
      if (!r.repeated) created += 1;
    } catch (err) {
      if (!(err instanceof Blocked)) {
        errors.push(`order ${orderId}: ${err.message}`);
        continue;
      }
      blocked += 1;
      const why = (err.details?.conflicts ?? []).map((c) => `${c.item_id} ${c.reason}`).join(", ") || err.message;
      const note = `Tradera-order ${orderId}: såld på Tradera (${lines.map((l) => l.title ?? l.item_id).join(", ")}) men kunde inte reserveras: ${why}`;
      await db
        .prepare("INSERT INTO inv_tasks (kind, listing_id, status, created_at, note) VALUES ('utred', ?1, 'öppen', ?2, ?3)")
        .bind(lines[0].listing_id, now, note.slice(0, 500))
        .run();
    }
  }
  return { created, blocked, remaining: Math.max(0, orders.size - MAX_ORDERS), ...(errors.length ? { errors: errors.slice(0, 5) } : {}) };
}

// Tradera vet vilka köp du har markerat som skickade. En lagerorder stängs när alla dess
// annonser är skickade där. Har en rad ingen Tradera-annons lämnas ordern till dig.
export async function closeShipped(db, itemIds, now = new Date().toISOString()) {
  if (!(await enabled(db))) return { skipped: "lagret är inte aktiverat" };
  const shipped = new Set((Array.isArray(itemIds) ? itemIds : []).map(String));
  if (!shipped.size) return { closed: 0 };
  const rows = await all(
    db,
    `SELECT o.id, l.external_id FROM inv_orders o
       JOIN inv_order_lines ol ON ol.order_id = o.id
       LEFT JOIN inv_listings l ON l.id = ol.listing_id AND l.channel = 'tradera'
      WHERE o.channel = 'tradera' AND o.status IN ('reserverad', 'packad')`,
  );
  const orders = new Map();
  for (const r of rows) orders.set(r.id, (orders.get(r.id) ?? true) && r.external_id != null && shipped.has(String(r.external_id)));
  let closed = 0;
  for (const [id, done] of orders) {
    if (!done) continue;
    await orderStatus(db, { order_id: id, status: "skickad" }, now);
    closed += 1;
  }
  return { closed };
}

// Vinted: försäljningarna kommer in via Gmail-importen till Verksamheten (sales,
// platform = vinted) med datum, rubrik och pris. Mejlen saknar annons-ID. Kopplingen
// görs mot dina aktiva Vinted-annonser i lagret med exemplar, publicerade senast
// försäljningsdagen (public/vinted-ref.js, matchVintedSale):
// - Lager-ID i rubriken (" – S00342"): exakt en aktiv Vinted-annons för just det
//   exemplaret ger lagerorder. Flera, ingen, motstridiga eller avklippta ID: granskning.
// - Utan lager-ID (äldre annonser): en enda exakt rubrikträff (skiftläge och mellanrum
//   spelar ingen roll). Flera lika annonser: granskning, aldrig den äldsta som gissning.
// - Granskning = en Utred-uppgift med möjliga exemplar och låda. Inget reserveras.
// - Paketköp ("Bundle med 3 artiklar") säger inte vilka figurer det gällde: en
//   utredningsuppgift, så att du registrerar dem för hand under Order.
// - Ingen träff: hoppas över (oftast något som inte ligger i lagret).
// - Vinted kräver att du skickar inom 5 dagar. Äldre försäljningar markeras därför som
//   skickade direkt, så att den månatliga importen inte lämnar gamla order att packa.

const norm = (t) => String(t ?? "").toLowerCase().replace(/\s+/g, " ").trim();
const BUNDLE = /^bundle\b|\bpaket med \d+|\bbundle med \d+/i;
const SHIP_DAYS = 5;

export async function syncVintedSales(db, now = new Date().toISOString()) {
  if (!(await enabled(db))) return { skipped: "lagret är inte aktiverat" };
  const start = await one(db, "SELECT MIN(created_at) AS at FROM inventory_items");
  if (!start?.at) return { created: 0, bundles: 0, unmatched: 0 };
  const cutoff = new Date(Date.parse(start.at) - 30 * 864e5).toISOString().slice(0, 10);
  const sales = await all(
    db,
    `SELECT s.id, s.sold_at, s.title, s.price, s.ref FROM sales s
      WHERE s.platform = 'vinted' AND s.sold_at >= ?1
        AND NOT EXISTS (SELECT 1 FROM inv_orders o WHERE o.source_ref = 'sales:' || s.id)
        AND NOT EXISTS (SELECT 1 FROM inv_tasks t WHERE t.kind = 'utred' AND t.note LIKE 'Vinted-försäljning ' || s.id || ':%')
      ORDER BY s.sold_at, s.id LIMIT 500`,
    cutoff,
  );
  if (!sales.length) return { created: 0, bundles: 0, unmatched: 0 };
  const listings = (
    await all(
      db,
      `SELECT l.id, l.title, l.external_id, l.first_published_at,
         (SELECT GROUP_CONCAT(x.item_id) FROM inv_listing_items x WHERE x.listing_id = l.id) AS items
       FROM inv_listings l
       WHERE l.channel = 'vinted' AND l.status IN ('aktiv', 'spärrad')
         AND EXISTS (SELECT 1 FROM inv_listing_items x WHERE x.listing_id = l.id)
         AND NOT EXISTS (SELECT 1 FROM inv_order_lines ol WHERE ol.listing_id = l.id)
       ORDER BY l.id`,
    )
  ).map((l) => ({ ...l, items: String(l.items ?? "").split(",").filter(Boolean) }));
  const used = new Set();
  let created = 0;
  let bundles = 0;
  let unmatched = 0;
  let blocked = 0;
  let review = 0;
  const errors = [];
  const shipBefore = new Date(Date.parse(now) - SHIP_DAYS * 864e5).toISOString().slice(0, 10);
  const where = async (ids) => {
    if (!ids.length) return "";
    const rows = await all(db, `SELECT id, location FROM inventory_items WHERE id IN (${ids.map((_, i) => `?${i + 1}`).join(", ")})`, ...ids);
    return ids.map((id) => `${id} (${rows.find((r) => r.id === id)?.location ?? "ingen låda"})`).join(", ");
  };
  for (const s of sales) {
    if (created + bundles + blocked + review >= MAX_ORDERS) break;
    if (BUNDLE.test(String(s.title ?? ""))) {
      bundles += 1;
      await db
        .prepare("INSERT INTO inv_tasks (kind, status, created_at, note) VALUES ('utred', 'öppen', ?1, ?2)")
        .bind(now, `Vinted-försäljning ${s.id}: paketköp ${s.sold_at} (${s.title}, ${s.price} kr). Mejlet säger inte vilka figurer det gällde. Registrera dem under Order → Registrera försäljning.`)
        .run();
      continue;
    }
    const m = matchVintedSale(s, listings.filter((l) => !used.has(l.id)));
    if (m.kind === "none") {
      unmatched += 1;
      continue;
    }
    if (m.kind === "review") {
      review += 1;
      const ids = [...new Set(m.candidates.flatMap((l) => l.items))];
      const refItems = ids.length ? ids : (String(s.title ?? "").match(/S\d{5,6}/g) ?? []).slice(0, 3);
      const cands = await where(refItems);
      await db
        .prepare("INSERT INTO inv_tasks (kind, listing_id, status, created_at, note) VALUES ('utred', ?1, 'öppen', ?2, ?3)")
        .bind(m.candidates.length === 1 ? m.candidates[0].id : null, now, `Vinted-försäljning ${s.id}: såld ${s.sold_at} (${s.title}, ${s.price} kr) – ${m.reason}. ${cands ? `Möjliga exemplar: ${cands}.` : "Inga möjliga exemplar hittades."} Inget har reserverats: registrera under Order → Registrera försäljning.`.slice(0, 500))
        .run();
      continue;
    }
    const listing = m.listing;
    used.add(listing.id);
    try {
      const r = await sale(db, { channel: "vinted", source_ref: `sales:${s.id}`, sold_at: s.sold_at, note: "Hämtad från Vinted-mejlen", lines: [{ listing_id: listing.id, price_ore: s.price != null ? Math.round(Number(s.price) * 100) : null }] }, now);
      if (r.repeated) continue;
      created += 1;
      if (s.sold_at <= shipBefore) await orderStatus(db, { order_id: r.order_id, status: "skickad" }, now);
    } catch (err) {
      if (!(err instanceof Blocked)) {
        errors.push(`${s.title}: ${err.message}`);
        continue;
      }
      blocked += 1;
      const why = (err.details?.conflicts ?? []).map((c) => `${c.item_id} ${c.reason}`).join(", ") || err.message;
      await db
        .prepare("INSERT INTO inv_tasks (kind, listing_id, status, created_at, note) VALUES ('utred', ?1, 'öppen', ?2, ?3)")
        .bind(listing.id, now, `Vinted-försäljning ${s.id}: såld ${s.sold_at} (${s.title}) men kunde inte reserveras: ${why}`.slice(0, 500))
        .run();
    }
  }
  return { created, bundles, blocked, review, unmatched, ...(errors.length ? { errors: errors.slice(0, 5) } : {}) };
}
