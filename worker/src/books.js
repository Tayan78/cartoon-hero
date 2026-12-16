// Verksamheten: startlager, kostnader och kvittofoton (POST /data/books { op, … }).
// Inköpen ligger kvar i purchases (se purchases.js) och kan också få ett kvitto.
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

export async function books(db, body = {}, now = new Date().toISOString()) {
  const op = body.op ?? "list";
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
