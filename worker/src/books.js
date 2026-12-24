// Verksamheten: startlager, kostnader, kvittofoton och försäljning (POST /data/books { op, … }).
// Inköpen ligger kvar i purchases (se purchases.js) och kan också få ett kvitto.
// Försäljningen på Tradera kommer ur own_sales (hämtas automatiskt); resten ligger i sales.
import { bookYear, taxCompare } from "../../lib/books.js";
import { categorize } from "../../lib/ownclass.js";
import { syncVintedSales } from "./inventory-sync.js";

export const SALE_PLATFORMS = ["vinted", "blocket", "marketplace", "loppis", "annat"];
export const EXPENSE_CATEGORIES = ["förpackning", "utrustning", "app", "frakt", "annat"];
export const MAX_RECEIPT_CHARS = 600_000; // ca 450 kB bild, långt under D1:s 2 MB per rad

const int = (v) => (v === "" || v == null || !Number.isFinite(Number(v)) ? null : Math.round(Number(v)));
const day = (v) => (/^\d{4}-\d{2}-\d{2}$/.test(String(v ?? "")) ? String(v) : null);

// Sparar ett kvittofoto (data-URL) och ger dess id, eller null om inget foto skickades.
export async function saveReceipt(db, dataUrl, now = new Date().toISOString()) {
  if (!dataUrl) return null;
  const s = String(dataUrl);
  if (!/^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/.test(s)) throw new Error("Ogiltigt kvittofoto");
  if (s.length > MAX_RECEIPT_CHARS) throw new Error("Kvittofotot är för stort");
  const r = await db.prepare("INSERT INTO receipts (created_at, data) VALUES (?1, ?2) RETURNING id").bind(now, s).all();
  return r.results[0]?.id ?? null;
}

// Importtext → försäljningar. Antingen en JSON-lista [{ sold_at, platform, title, price, fee,
// item_count, private, ref, buyer_country }] eller en rad per försäljning:
// datum; plattform; pris; rubrik; ref; antal; land (ref, antal och land valfria). Rader som inte går att läsa returneras som fel, resten sparas.
export function parseSales(text) {
  const src = String(text ?? "").trim();
  if (!src) return { rows: [], errors: [] };
  let items;
  if (src.startsWith("[")) {
    try {
      items = JSON.parse(src);
    } catch {
      return { rows: [], errors: ["JSON-listan går inte att läsa"] };
    }
  } else {
    items = src.split(/\r?\n/).filter((l) => l.trim() && !l.trim().startsWith("#")).map((l) => {
      const [sold_at, platform, price, title, ref, item_count, buyer_country] = l.split(";").map((x) => x.trim());
      return { sold_at, platform, price, title, ref, item_count, buyer_country, line: l.trim() };
    });
  }
  const rows = [];
  const errors = [];
  for (const it of Array.isArray(items) ? items.slice(0, 1000) : []) {
    try {
      rows.push(cleanSale(it));
    } catch (err) {
      errors.push(`${it?.line ?? JSON.stringify(it).slice(0, 80)}: ${err.message}`);
    }
  }
  return { rows, errors };
}

// Bara landskoden sparas. Allt annat än två bokstäver blir okänt.
const country = (v) => (/^[A-Z]{2}$/.test(String(v ?? "").trim().toUpperCase()) ? String(v).trim().toUpperCase() : null);

function cleanSale(s = {}) {
  const price = int(String(s.price ?? "").replace(/\s|kr/gi, "").replace(",", "."));
  const sold_at = day(s.sold_at);
  if (!sold_at) throw new Error("datum saknas (ÅÅÅÅ-MM-DD)");
  if (price == null || price < 0) throw new Error("pris saknas");
  const platform = String(s.platform ?? "").toLowerCase();
  return {
    sold_at,
    platform: SALE_PLATFORMS.includes(platform) ? platform : "annat",
    title: s.title == null ? null : String(s.title).slice(0, 200),
    price,
    fee: Math.max(0, int(s.fee) ?? 0),
    item_count: Math.max(1, int(s.item_count) ?? 1),
    private: s.private ? 1 : 0,
    ref: s.ref ? String(s.ref).slice(0, 120) : null,
    note: s.note == null ? null : String(s.note).slice(0, 300),
    buyer_country: country(s.buyer_country),
  };
}
const SALE_FIELDS = ["sold_at", "platform", "title", "price", "fee", "item_count", "private", "ref", "note", "buyer_country"];

// Årets försäljning: Tradera (own_sales, avgiften beräknad med fee_percent/fee_fixed)
// och övriga (sales). Privata räknas inte i summorna.
async function salesList(db, year, fee = {}) {
  const pct = Number(fee.fee_percent ?? 10) || 0;
  const fixed = Number(fee.fee_fixed ?? 0) || 0;
  const from = `${year}-01-01`;
  const to = `${year + 1}-01-01`;
  const [tradera, other] = await db.batch([
    db
      .prepare(
        `SELECT order_id, item_id, title, COALESCE(quantity, 1) AS item_count, unit_price * COALESCE(quantity, 1) AS price, private, buyer_country,
                substr(COALESCE(paid_at, created_at), 1, 10) AS sold_at
         FROM own_sales WHERE COALESCE(paid_at, created_at) >= ?1 AND COALESCE(paid_at, created_at) < ?2 ORDER BY sold_at DESC LIMIT 3000`,
      )
      .bind(from, to),
    db.prepare("SELECT * FROM sales WHERE sold_at >= ?1 AND sold_at < ?2 ORDER BY sold_at DESC, id DESC LIMIT 3000").bind(from, to),
  ]);
  const list = [
    ...tradera.results.map((r) => ({
      kind: "tradera",
      key: `${r.order_id}:${r.item_id}`,
      sold_at: r.sold_at,
      platform: "tradera",
      title: r.title,
      price: Number(r.price) || 0,
      fee: Math.round(((Number(r.price) || 0) * pct) / 100 + fixed),
      item_count: Number(r.item_count) || 1,
      private: Number(r.private) || 0,
      buyer_country: r.buyer_country ?? null,
    })),
    ...other.results.map((r) => ({ kind: "manual", key: String(r.id), id: r.id, sold_at: r.sold_at, platform: r.platform, title: r.title, price: r.price, fee: r.fee, item_count: r.item_count, private: r.private, note: r.note, buyer_country: r.buyer_country ?? null })),
  ].sort((a, b) => (a.sold_at < b.sold_at ? 1 : a.sold_at > b.sold_at ? -1 : 0));
  const totals = { price: 0, fee: 0, item_count: 0, count: 0, private_price: 0, by_platform: {} };
  for (const s of list) {
    if (s.private) {
      totals.private_price += s.price;
      continue;
    }
    totals.price += s.price;
    totals.fee += s.fee;
    totals.item_count += s.item_count;
    totals.count++;
    totals.by_platform[s.platform] = (totals.by_platform[s.platform] ?? 0) + s.price;
  }
  return { sales: list, sales_totals: totals };
}

// Exemplarens kostnad för försäljningar som är kopplade till lagret: Tradera via ordernumret
// och annonsen, Vinted-mejlen via sales:<id>. Ger nyckel → { cost (kr, eller null om någon
// kostnad är okänd), items }. Tomt om lagret inte är aktiverat.
export async function itemCosts(db) {
  const out = new Map();
  let rows;
  try {
    rows = (
      await db
        .prepare(
          `SELECT o.channel, o.external_order_id, o.source_ref, l.external_id, i.cost_ore
           FROM inv_orders o JOIN inv_order_lines ol ON ol.order_id = o.id JOIN inv_order_line_items x ON x.line_id = ol.id
           JOIN inventory_items i ON i.id = x.item_id LEFT JOIN inv_listings l ON l.id = ol.listing_id
           WHERE o.status <> 'avbruten' AND ((o.channel = 'tradera' AND o.external_order_id IS NOT NULL) OR o.source_ref LIKE 'sales:%')`,
        )
        .all()
    ).results;
  } catch {
    return out;
  }
  for (const r of rows) {
    const key = r.source_ref?.startsWith("sales:") ? r.source_ref.slice(6) : `${r.external_order_id}:${r.external_id}`;
    const c = out.get(key) ?? { ore: 0, items: 0, unknown: 0 };
    c.items++;
    if (r.cost_ore == null) c.unknown++;
    else c.ore += r.cost_ore;
    out.set(key, c);
  }
  for (const c of out.values()) c.cost = c.unknown ? null : Math.round(c.ore) / 100;
  return out;
}

// Översikten för ett år: startlagret är det sparade (första året) eller förra årets
// utgående lager. Inköpen räknas från första bokföringsåret; gammalt lager räknas inte.
async function overview(db, year, body) {
  const { results: openings } = await db.prepare("SELECT year, value, item_count FROM book_opening ORDER BY year").all();
  const first = openings[0]?.year;
  if (!first || year < first) return { year, before_start: true, first_year: first ?? null };
  let opening = openings[0];
  let y = null;
  const costs = await itemCosts(db);
  for (let yr = first; yr <= year; yr++) {
    const stored = openings.find((o) => o.year === yr);
    if (stored && yr !== first) opening = stored;
    const from = `${yr}-01-01`;
    const to = `${yr + 1}-01-01`;
    const [purchases, expenses] = await db.batch([
      db.prepare("SELECT bought_at, COALESCE(total_cost, price, 0) AS total_cost, item_count FROM purchases WHERE COALESCE(legacy, 0) = 0 AND bought_at >= ?1 AND bought_at < ?2").bind(from, to),
      db.prepare("SELECT spent_at, amount FROM expenses WHERE spent_at >= ?1 AND spent_at < ?2").bind(from, to),
    ]);
    const { sales } = await salesList(db, yr, body.fee);
    for (const s of sales) {
      const c = costs.get(s.key);
      if (c) s.item_cost = c.cost;
      if (categorize({ title: s.title ?? "" }) === "reservdelar") s.part = true;
    }
    y = bookYear({ year: yr, opening, purchases: purchases.results, expenses: expenses.results, sales });
    opening = y.closing;
  }
  return { year, first_year: first, book: y, tax: taxCompare(y, { salary: body.salary, fasta: body.ab_fasta, first: year === first }) };
}

// Ordern i lagret för en försäljning (samma nycklar som itemCosts), för orderdetaljen på Hem.
async function orderOf(db) {
  const out = new Map();
  try {
    const { results } = await db
      .prepare(
        `SELECT o.id, o.external_order_id, o.source_ref, l.external_id FROM inv_orders o
         JOIN inv_order_lines ol ON ol.order_id = o.id LEFT JOIN inv_listings l ON l.id = ol.listing_id
         WHERE (o.channel = 'tradera' AND o.external_order_id IS NOT NULL) OR o.source_ref LIKE 'sales:%'`,
      )
      .all();
    for (const r of results) out.set(r.source_ref?.startsWith("sales:") ? r.source_ref.slice(6) : `${r.external_order_id}:${r.external_id}`, r.id);
  } catch {}
  return out;
}

// Hem: månadens och årets försäljning med samma definitioner som Verksamheten (Tradera-ordrar
// och övriga försäljningar, privata räknas inte, frakt ingår inte). Enheter och unika ordrar
// räknas för sig. Bruttovinst = omsättning − fördelad kostnad för sålda varor; täckningen
// redovisas när någon kostnad är okänd eller försäljningen inte är kopplad till lagret.
async function home(db, body, now) {
  const year = int(body.year) ?? Number(now.slice(0, 4));
  const month = Math.min(12, Math.max(1, int(body.month) ?? Number(now.slice(5, 7))));
  const prefix = `${year}-${String(month).padStart(2, "0")}`;
  const [{ sales }, costs, orders] = await Promise.all([salesList(db, year, body.fee), itemCosts(db), orderOf(db)]);
  const open = sales.filter((s) => !s.private);
  const m = { revenue: 0, units: 0, orders: 0, cost: 0, cost_known_units: 0 };
  const seen = new Set();
  let yearRevenue = 0;
  for (const s of open) {
    yearRevenue += s.price;
    if (!s.sold_at?.startsWith(prefix)) continue;
    m.revenue += s.price;
    m.units += s.item_count;
    const order = s.kind === "tradera" ? `t:${s.key.split(":")[0]}` : `m:${s.key}`;
    if (!seen.has(order)) seen.add(order), m.orders++;
    const c = costs.get(s.key);
    if (c && c.cost != null) {
      m.cost += c.cost;
      m.cost_known_units += s.item_count;
    }
  }
  m.cost = Math.round(m.cost * 100) / 100;
  let recentList = open;
  if (recentList.length < 3) recentList = [...open, ...(await salesList(db, year - 1, body.fee)).sales.filter((s) => !s.private)];
  const recent = recentList.slice(0, 3).map((s) => ({ key: s.key, kind: s.kind, sold_at: s.sold_at, platform: s.platform, title: s.title, price: s.price, item_count: s.item_count, order_id: orders.get(s.key) ?? null }));
  const goal = (await db.prepare("SELECT months, updated_at FROM sales_goals WHERE year = ?1").bind(year).all().catch(() => ({ results: [] }))).results?.[0] ?? null;
  return { year, month, month_totals: m, year_totals: { revenue: yearRevenue }, recent, goal: goal ? { months: JSON.parse(goal.months), updated_at: goal.updated_at } : null };
}

async function goalSave(db, body, now) {
  const year = int(body.year);
  const months = Array.isArray(body.months) ? body.months.map((v) => int(v)) : null;
  if (!year || year < 2020 || year > 2100) throw new Error("Ange år");
  if (!months || months.length !== 12 || months.some((v) => v == null || v < 0)) throw new Error("Ange ett mål på 0 kr eller mer för varje månad");
  if (body.total != null && months.reduce((a, b) => a + b, 0) !== int(body.total)) throw new Error("Månaderna summerar inte till årsmålet");
  await db.prepare("INSERT INTO sales_goals (year, months, updated_at) VALUES (?1, ?2, ?3) ON CONFLICT(year) DO UPDATE SET months = excluded.months, updated_at = excluded.updated_at").bind(year, JSON.stringify(months), now).run();
  return { year, months, updated_at: now };
}

export async function books(db, body = {}, now = new Date().toISOString()) {
  const op = body.op ?? "list";
  if (op === "home") return home(db, body, now);
  if (op === "goal_save") return goalSave(db, body, now);
  if (op === "overview") return overview(db, int(body.year) ?? Number(now.slice(0, 4)), body);
  if (op === "sales") return { year: int(body.year) ?? Number(now.slice(0, 4)), ...(await salesList(db, int(body.year) ?? Number(now.slice(0, 4)), body.fee)) };
  if (op === "sale_save") {
    const s = cleanSale(body.sale ?? {});
    if (body.sale?.id) {
      const keys = SALE_FIELDS.filter((k) => k !== "ref");
      await db.prepare(`UPDATE sales SET ${keys.map((k, i) => `${k} = ?${i + 2}`).join(", ")} WHERE id = ?1`).bind(Number(body.sale.id), ...keys.map((k) => s[k])).run();
      return { id: Number(body.sale.id) };
    }
    const r = await db
      .prepare(`INSERT INTO sales (created_at, ${SALE_FIELDS.join(", ")}) VALUES (?1, ${SALE_FIELDS.map((_, i) => `?${i + 2}`).join(", ")}) RETURNING id`)
      .bind(now, ...SALE_FIELDS.map((k) => s[k]))
      .all();
    const inventory = s.platform === "vinted" ? await syncVintedSales(db, now).catch((err) => ({ error: err.message })) : undefined;
    return { id: r.results[0]?.id, inventory };
  }
  if (op === "sales_import") {
    // Samma ref läggs aldrig in två gånger (import av samma mejl igen gör inget).
    const { rows, errors } = parseSales(body.text);
    if (!rows.length) return { added: 0, skipped: 0, errors };
    const res = await db.batch(
      rows.map((s) =>
        db
          .prepare(`INSERT INTO sales (created_at, ${SALE_FIELDS.join(", ")}) VALUES (?1, ${SALE_FIELDS.map((_, i) => `?${i + 2}`).join(", ")}) ON CONFLICT(ref) DO NOTHING RETURNING id`)
          .bind(now, ...SALE_FIELDS.map((k) => s[k])),
      ),
    );
    const added = res.filter((r) => r.results?.length).length;
    // Lagret: nya Vinted-försäljningar blir lagerorder. Stoppar aldrig importen.
    const inventory = await syncVintedSales(db, now).catch((err) => ({ error: err.message }));
    return { added, skipped: rows.length - added, errors, inventory };
  }
  if (op === "sale_delete") {
    await db.prepare("DELETE FROM sales WHERE id = ?1").bind(Number(body.id)).run();
    return { deleted: 1 };
  }
  if (op === "sale_private") {
    // key = "order_id:item_id" för Tradera, annars försäljningens id.
    const flag = body.private ? 1 : 0;
    if (body.kind === "tradera") {
      const [order_id, item_id] = String(body.key ?? "").split(":");
      await db.prepare("UPDATE own_sales SET private = ?3 WHERE order_id = ?1 AND item_id = ?2").bind(Number(order_id), String(item_id), flag).run();
    } else await db.prepare("UPDATE sales SET private = ?2 WHERE id = ?1").bind(Number(body.key), flag).run();
    return { private: flag };
  }
  if (op === "sale_country") {
    // Tom kod = okänt land. key som i sale_private.
    const code = country(body.country);
    if (body.country && !code) throw new Error("Okänt land");
    if (body.kind === "tradera") {
      const [order_id, item_id] = String(body.key ?? "").split(":");
      await db.prepare("UPDATE own_sales SET buyer_country = ?3 WHERE order_id = ?1 AND item_id = ?2").bind(Number(order_id), String(item_id), code).run();
    } else await db.prepare("UPDATE sales SET buyer_country = ?2 WHERE id = ?1").bind(Number(body.key), code).run();
    return { buyer_country: code };
  }
  if (op === "expense_save") {
    const e = body.expense ?? {};
    const amount = int(e.amount);
    const spent_at = day(e.spent_at);
    if (!amount || amount < 0) throw new Error("Skriv beloppet");
    if (!spent_at) throw new Error("Datum saknas");
    const category = EXPENSE_CATEGORIES.includes(e.category) ? e.category : "annat";
    const note = e.note == null ? null : String(e.note).slice(0, 300);
    const receipt_id = await saveReceipt(db, e.receipt, now);
    if (e.id) {
      await db
        .prepare(`UPDATE expenses SET spent_at = ?2, amount = ?3, category = ?4, note = ?5${receipt_id ? ", receipt_id = ?6" : ""} WHERE id = ?1`)
        .bind(Number(e.id), spent_at, amount, category, note, ...(receipt_id ? [receipt_id] : []))
        .run();
      return { id: Number(e.id) };
    }
    const r = await db
      .prepare("INSERT INTO expenses (created_at, spent_at, amount, category, note, receipt_id) VALUES (?1, ?2, ?3, ?4, ?5, ?6) RETURNING id")
      .bind(now, spent_at, amount, category, note, receipt_id)
      .all();
    return { id: r.results[0]?.id };
  }
  if (op === "expense_delete") {
    const id = Number(body.id);
    const { results } = await db.prepare("SELECT receipt_id FROM expenses WHERE id = ?1").bind(id).all();
    if (!results.length) return { deleted: 0 };
    const stmts = [db.prepare("DELETE FROM expenses WHERE id = ?1").bind(id)];
    if (results[0].receipt_id) stmts.push(db.prepare("DELETE FROM receipts WHERE id = ?1").bind(results[0].receipt_id));
    await db.batch(stmts);
    return { deleted: 1 };
  }
  if (op === "receipt") {
    const { results } = await db.prepare("SELECT id, data FROM receipts WHERE id = ?1").bind(Number(body.id)).all();
    if (!results.length) throw new Error("Kvittot finns inte");
    return { receipt: results[0] };
  }
  if (op === "opening_save") {
    const o = body.opening ?? {};
    const year = int(o.year);
    const value = int(o.value);
    const item_count = int(o.item_count);
    if (!year || year < 2020 || year > 2100) throw new Error("Fel år");
    if (value == null || value < 0 || item_count == null || item_count < 0) throw new Error("Skriv värde och antal");
    await db
      .prepare(
        `INSERT INTO book_opening (year, value, item_count, note, updated_at) VALUES (?1, ?2, ?3, ?4, ?5)
         ON CONFLICT(year) DO UPDATE SET value = excluded.value, item_count = excluded.item_count, note = COALESCE(excluded.note, book_opening.note), updated_at = excluded.updated_at`,
      )
      .bind(year, value, item_count, o.note == null ? null : String(o.note).slice(0, 300), now)
      .run();
    return { year };
  }
  // list: årets kostnader (nyast först) och startlagret.
  const year = int(body.year) ?? Number(now.slice(0, 4));
  const [expenses, opening] = await db.batch([
    db.prepare("SELECT id, spent_at, amount, category, note, receipt_id FROM expenses WHERE spent_at >= ?1 AND spent_at < ?2 ORDER BY spent_at DESC, id DESC").bind(`${year}-01-01`, `${year + 1}-01-01`),
    db.prepare("SELECT * FROM book_opening ORDER BY year"),
  ]);
  const by_category = {};
  for (const e of expenses.results) by_category[e.category] = (by_category[e.category] ?? 0) + e.amount;
  return {
    year,
    expenses: expenses.results,
    expenses_total: expenses.results.reduce((s, e) => s + e.amount, 0),
    by_category,
    opening: opening.results,
  };
}
