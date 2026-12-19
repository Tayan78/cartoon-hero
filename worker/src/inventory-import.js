// Import av befintligt lager från exporten "Tradera och Vinted export" (xlsx), utan dubbelräkning.
//
// Appen läser xlsx-filen i telefonen (public/xlsx.js) och skickar flikarna som rader.
// Här klassas varje rad som ny / matchad / osäker / fel innan något sparas.
// Regler:
// - Matcha i första hand på kanal + konto + externt ID. Titel är bara ett förslag.
// - Historik (osålda, gamla ordrar) skapar aldrig exemplar eller saldo.
// - En gammal export återaktiverar aldrig en såld eller avpublicerad annons.
// - Saknas order-ID sparas en källreferens, så att samma rad aldrig importeras två gånger.
// - Exemplar skapas först när du bekräftat innehåll och plats låda för låda.
// - Varje körning loggas och kan återställas utan att senare arbete raderas.
import { toOre } from "../../lib/inventory/alloc.js";
import { link, receive, upsertListing } from "./inventory.js";

const all = async (db, sql, ...args) => (await db.prepare(sql).bind(...args).all()).results;
const one = async (db, sql, ...args) => (await all(db, sql, ...args))[0] ?? null;
const s = (v) => (v == null ? "" : String(v).trim());
export const OPENING_BATCH = "INGÅENDE-LAGER-2026";

// Flikarna känns igen på namnet, så att små skillnader i exporten inte stoppar importen.
export function sheetKind(name) {
  const n = s(name).toLowerCase();
  if (n.includes("tradera") && n.includes("aktiv")) return "tradera_active";
  if (n.includes("tradera") && n.includes("osåld")) return "tradera_unsold";
  if (n.includes("tradera") && (n.includes("försälj") || n.includes("sålda"))) return "tradera_sales";
  if (n.includes("vinted") && n.includes("avbr")) return "vinted_cancelled";
  if (n.includes("vinted") && (n.includes("försälj") || n.includes("sålda"))) return "vinted_sales";
  return null;
}

// Kolumn ur en rad, tolerant mot små skillnader i rubriken.
const col = (row, ...names) => {
  const keys = Object.keys(row);
  for (const want of names) {
    const k = keys.find((x) => x.trim().toLowerCase() === want.toLowerCase()) ?? keys.find((x) => x.trim().toLowerCase().startsWith(want.toLowerCase()));
    if (k != null && s(row[k]) !== "") return row[k];
  }
  return null;
};
// "1 234,50 kr" → 123450 öre; tomt eller "flera" → null (okänt, inte noll).
export function parseKr(v) {
  if (v == null || s(v) === "") return null;
  if (typeof v === "number") return Math.round(v * 100);
  const t = s(v).toLowerCase().replace(/kr|sek|\s|\u00a0/g, "").replace(",", ".");
  return /^-?\d+(\.\d+)?$/.test(t) ? Math.round(Number(t) * 100) : null;
}
const parseCount = (v) => (/^\d+$/.test(s(v)) ? Number(s(v)) : null);
// Excel-datum (serienummer) eller text → ISO-datum.
export function parseDate(v) {
  if (v == null || s(v) === "") return null;
  if (typeof v === "number" || /^\d{5}(\.\d+)?$/.test(s(v))) return new Date(Math.round((Number(v) - 25569) * 864e5)).toISOString().slice(0, 10);
  const m = s(v).match(/(\d{4})-(\d{2})-(\d{2})/);
  return m ? `${m[1]}-${m[2]}-${m[3]}` : null;
}

async function sha(text) {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("").slice(0, 32);
}

// Klassar alla rader. Skriver ingenting.
export async function classify(db, sheets) {
  const rows = [];
  const plan = { listings: [], unsold: [], orders: [], cancels: [], review: [] };
  const add = (r) => (rows.push(r), r);
  // Försäljning före avbrutna, så att avbrott kan stämmas av mot ordrar i samma fil.
  const ORDER = ["tradera_active", "tradera_unsold", "tradera_sales", "vinted_sales", "vinted_cancelled"];
  const entries = Object.entries(sheets ?? {}).sort((a, b) => (ORDER.indexOf(sheetKind(a[0])) + 1 || 99) - (ORDER.indexOf(sheetKind(b[0])) + 1 || 99));
  for (const [name, list] of entries) {
    const kind = sheetKind(name);
    if (!kind) {
      add({ sheet: name, row: null, status: "fel", reason: "okänd flik – hoppas över" });
      continue;
    }
    if (kind === "tradera_active") {
      for (const [i, r] of (list ?? []).entries()) {
        const id = s(col(r, "Annons-ID", "Annonsid"));
        const row = { sheet: name, row: i + 2, key: id, title: s(col(r, "Titel")) };
        if (!/^\d{5,}$/.test(id)) {
          add({ ...row, status: "fel", reason: "Annons-ID saknas eller är ogiltigt" });
          continue;
        }
        const price = parseKr(col(r, "Pris (kr)", "Pris"));
        const ref = s(col(r, "Egen referens"));
        const existing = await one(db, "SELECT id, status, (SELECT COUNT(*) FROM inv_listing_items WHERE listing_id = inv_listings.id) AS items FROM inv_listings WHERE channel = 'tradera' AND account = '' AND external_id = ?1", id);
        let item = null;
        if (/^S\d{5}$/i.test(ref)) item = await one(db, "SELECT id FROM inventory_items WHERE id = ?1", ref.toUpperCase());
        const entry = { external_id: id, title: row.title, price_ore: price, url: s(col(r, "Länk")) || null, item_id: item?.id ?? null };
        plan.listings.push(entry);
        if (/^S\d{5}$/i.test(ref) && !item) add({ ...row, status: "osäker", reason: `Egen referens ${ref} finns inte i lagret` });
        else if (existing) add({ ...row, status: "matchad", reason: existing.status === "aktiv" ? "finns redan" : `finns redan (${existing.status}) – återaktiveras inte` });
        else add({ ...row, status: "ny", reason: item ? `kopplas till ${item.id}` : "ny annons – innehåll bekräftas låda för låda" });
      }
    } else if (kind === "tradera_unsold") {
      for (const [i, r] of (list ?? []).entries()) {
        const id = s(col(r, "Annons-ID", "Annonsid"));
        const row = { sheet: name, row: i + 2, key: id, title: s(col(r, "Titel")) };
        if (!/^\d{5,}$/.test(id)) {
          add({ ...row, status: "fel", reason: "Annons-ID saknas" });
          continue;
        }
        const existing = await one(db, "SELECT id, status FROM inv_listings WHERE channel = 'tradera' AND account = '' AND external_id = ?1", id);
        if (existing) {
          plan.unsold.push(existing.id);
          add({ ...row, status: "matchad", reason: "avslutad osåld – historik" });
        } else add({ ...row, status: "ny", reason: "historik – skapar inget saldo" });
      }
    } else if (kind === "tradera_sales") {
      const groups = new Map();
      for (const [i, r] of (list ?? []).entries()) {
        const nr = s(col(r, "Ordernr", "Order"));
        const key = nr || `rad:${await sha(JSON.stringify(r))}`;
        const g = groups.get(key) ?? { nr, rows: [], first: i + 2 };
        g.rows.push({ i: i + 2, r });
        groups.set(key, g);
      }
      for (const [key, g] of groups) {
        const ref = g.nr ? null : `tradera:${key}`;
        const row = { sheet: name, row: g.first, key: g.nr || ref, title: g.rows.map((x) => s(col(x.r, "Titel"))).join(" + ") };
        const lines = g.rows.map((x) => ({ external_id: s(col(x.r, "Annons-ID", "Annonsid")), title: s(col(x.r, "Titel")) || null, price_ore: parseKr(col(x.r, "Pris (kr)", "Pris")) }));
        if (lines.some((l) => !l.external_id)) {
          add({ ...row, status: "fel", reason: "rad utan Annons-ID" });
          continue;
        }
        const existing = g.nr ? await one(db, "SELECT id FROM inv_orders WHERE channel = 'tradera' AND account = '' AND external_order_id = ?1", g.nr) : await one(db, "SELECT id FROM inv_orders WHERE source_ref = ?1", ref);
        if (existing) {
          add({ ...row, status: "matchad", reason: "ordern finns redan" });
          continue;
        }
        // Annonser med exemplar som fortfarande finns i lager: försäljningen ska registreras så att de reserveras.
        const live = [];
        for (const l of lines) {
          const hit = await one(
            db,
            `SELECT COUNT(*) AS n FROM inv_listing_items li JOIN inv_listings x ON x.id = li.listing_id JOIN inventory_items i ON i.id = li.item_id
             WHERE x.channel = 'tradera' AND x.account = '' AND x.external_id = ?1 AND i.status = 'i_lager'
               AND NOT EXISTS (SELECT 1 FROM inv_reservations r WHERE r.item_id = i.id AND r.released_at IS NULL)`,
            l.external_id,
          );
          if (hit?.n) live.push(l.external_id);
        }
        const order = { external_order_id: g.nr || null, source_ref: ref, sold_at: parseDate(col(g.rows[0].r, "Datum", "Såld")), item_count: parseCount(col(g.rows[0].r, "Antal artiklar i ordern", "Antal artiklar")), lines };
        if (live.length) {
          plan.review.push({ sheet: name, row_ref: row.key, reason: `annons ${live.join(", ")} har exemplar i lager – registrera försäljningen`, data: order });
          add({ ...row, status: "osäker", reason: `annons ${live.join(", ")} har exemplar i lager – registrera försäljningen så att de reserveras` });
          continue;
        }
        plan.orders.push({ channel: "tradera", ...order });
        add({ ...row, status: "ny", reason: `historisk order, ${lines.length} ${lines.length === 1 ? "rad" : "rader"}` });
      }
    } else if (kind === "vinted_sales") {
      for (const [i, r] of (list ?? []).entries()) {
        const date = parseDate(col(r, "Datum"));
        const articles = s(col(r, "Artiklar")) || null;
        const amount = parseKr(col(r, "Belopp (kr)", "Belopp"));
        const statusText = s(col(r, "Status")).toLowerCase();
        const fp = await sha(JSON.stringify([date, articles, amount, s(col(r, "Artikellistan avkortad", "Artikellistan"))]));
        const ref = `vinted:${fp}`;
        const row = { sheet: name, row: i + 2, key: ref, title: articles ?? "(innehåll saknas)" };
        if (!date) {
          add({ ...row, status: "fel", reason: "datum saknas" });
          continue;
        }
        if (await one(db, "SELECT id FROM inv_orders WHERE source_ref = ?1", ref)) {
          add({ ...row, status: "matchad", reason: "finns redan" });
          continue;
        }
        // Möjlig dubblett från en annan export: samma dag och belopp men annan text.
        const twin = amount == null ? null : await one(db, "SELECT id FROM inv_orders WHERE channel = 'vinted' AND substr(sold_at, 1, 10) = ?1 AND total_ore = ?2", date, amount);
        const order = { channel: "vinted", external_order_id: null, source_ref: ref, sold_at: date, item_count: parseCount(col(r, "Antal artiklar")), status: statusText.includes("avbr") ? "avbruten" : "historik", lines: [{ external_id: null, title: articles, price_ore: amount }] };
        if (twin) {
          plan.review.push({ sheet: name, row_ref: ref, reason: `möjlig dubblett av order ${twin.id}`, data: order });
          add({ ...row, status: "osäker", reason: `möjlig dubblett av order ${twin.id} – granska` });
          continue;
        }
        plan.orders.push(order);
        add({ ...row, status: "ny", reason: [amount == null ? "belopp saknas (sparas som okänt)" : null, articles ? null : "innehåll saknas"].filter(Boolean).join(", ") || "historisk order" });
      }
    } else if (kind === "vinted_cancelled") {
      for (const [i, r] of (list ?? []).entries()) {
        const date = parseDate(col(r, "Datum"));
        const articles = s(col(r, "Artiklar")) || null;
        const row = { sheet: name, row: i + 2, key: `${date}:${articles}`, title: articles ?? "" };
        const hits = date ? await all(db, "SELECT o.id FROM inv_orders o JOIN inv_order_lines l ON l.order_id = o.id WHERE o.channel = 'vinted' AND substr(o.sold_at, 1, 10) = ?1 AND COALESCE(l.title, '') = COALESCE(?2, '')", date, articles) : [];
        const inFile = date ? plan.orders.filter((o) => o.channel === "vinted" && o.sold_at === date && (o.lines[0]?.title ?? "") === (articles ?? "")) : [];
        if (hits.length + inFile.length === 1) {
          if (hits.length) plan.cancels.push(hits[0].id);
          else inFile[0].status = "avbruten";
          add({ ...row, status: "matchad", reason: hits.length ? `stämmer med order ${hits[0].id}` : "stämmer med en försäljning i filen" });
        } else {
          plan.review.push({ sheet: name, row_ref: row.key, reason: hits.length ? "flera möjliga order" : "ingen säker träff", data: { date, articles } });
          add({ ...row, status: "osäker", reason: hits.length ? "flera möjliga order – granska" : "ingen säker träff – granska" });
        }
      }
    }
  }
  const counts = { ny: 0, matchad: 0, osäker: 0, fel: 0 };
  for (const r of rows) counts[r.status]++;
  return { rows, counts, plan };
}

async function preview(db, body) {
  const hash = await sha(JSON.stringify(body.sheets ?? {}));
  const prior = await one(db, "SELECT id, created_at FROM import_runs WHERE file_hash = ?1 AND undone_at IS NULL", hash);
  const { rows, counts } = await classify(db, body.sheets);
  return { file_hash: hash, already_imported: prior ? { run_id: prior.id, at: prior.created_at } : null, counts, rows: rows.slice(0, 2000) };
}

async function apply(db, body, now) {
  const hash = await sha(JSON.stringify(body.sheets ?? {}));
  const prior = await one(db, "SELECT id FROM import_runs WHERE file_hash = ?1 AND undone_at IS NULL", hash);
  if (prior) return { repeated: true, run_id: prior.id, created: { listings: 0, orders: 0 } };
  const { counts, plan } = await classify(db, body.sheets);
  const run = await one(db, "INSERT INTO import_runs (created_at, file_name, file_hash, summary) VALUES (?1, ?2, ?3, ?4) RETURNING id", now, String(body.file_name ?? "").slice(0, 200), hash, JSON.stringify(counts));
  const created = { listings: 0, orders: 0, linked: 0 };
  for (const l of plan.listings) {
    const before = await one(db, "SELECT id FROM inv_listings WHERE channel = 'tradera' AND account = '' AND external_id = ?1", l.external_id);
    const id = await upsertListing(db, { channel: "tradera", ...l, checked_at: now }, now);
    if (!before) {
      created.listings++;
      await db.prepare("INSERT OR IGNORE INTO import_created (run_id, entity, entity_id) VALUES (?1, 'listing', ?2)").bind(run.id, id).run();
    }
    if (l.item_id) {
      await db.prepare("INSERT OR IGNORE INTO inv_listing_items (listing_id, item_id, added_at) VALUES (?1, ?2, ?3)").bind(id, l.item_id, now).run();
      created.linked++;
    }
  }
  for (const id of plan.unsold) await db.prepare("UPDATE inv_listings SET status = 'avslutad', updated_at = ?2 WHERE id = ?1 AND status = 'aktiv'").bind(id, now).run();
  for (const o of plan.orders) {
    const total = o.lines.every((l) => l.price_ore != null) ? o.lines.reduce((a, l) => a + l.price_ore, 0) : null;
    const order = await one(
      db,
      `INSERT INTO inv_orders (channel, account, external_order_id, source_ref, sold_at, total_ore, item_count, status, created_at, updated_at)
       VALUES (?1, '', ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?8) ON CONFLICT DO NOTHING RETURNING id`,
      o.channel,
      o.external_order_id,
      o.source_ref,
      o.sold_at,
      total,
      o.item_count,
      o.status ?? "historik",
      now,
    );
    if (!order) continue;
    created.orders++;
    for (const l of o.lines) {
      const listing = l.external_id ? await one(db, "SELECT id FROM inv_listings WHERE channel = ?1 AND account = '' AND external_id = ?2", o.channel, l.external_id) : null;
      await db.prepare("INSERT INTO inv_order_lines (order_id, listing_id, title, price_ore) VALUES (?1, ?2, ?3, ?4)").bind(order.id, listing?.id ?? null, l.title, l.price_ore).run();
    }
    await db.prepare("INSERT INTO import_created (run_id, entity, entity_id) VALUES (?1, 'order', ?2)").bind(run.id, order.id).run();
  }
  for (const id of plan.cancels) await db.prepare("UPDATE inv_orders SET status = 'avbruten', updated_at = ?2 WHERE id = ?1 AND status = 'historik'").bind(id, now).run();
  for (const r of plan.review) await db.prepare("INSERT INTO import_review (run_id, sheet, row_ref, reason, data) VALUES (?1, ?2, ?3, ?4, ?5)").bind(run.id, r.sheet, r.row_ref, r.reason, JSON.stringify(r.data)).run();
  await db.prepare("UPDATE import_runs SET summary = ?2 WHERE id = ?1").bind(run.id, JSON.stringify({ ...counts, created, review: plan.review.length })).run();
  return { run_id: run.id, counts, created, review: plan.review.length };
}

// Återställ en körning: tar bort det körningen skapade, men bara sådant som inte fått
// senare arbete (kopplade exemplar, order på annonsen, reservationer, återbetalningar).
async function undo(db, body, now) {
  const run = await one(db, "SELECT * FROM import_runs WHERE id = ?1", Number(body.run_id));
  if (!run) throw new Error("Importen finns inte");
  if (run.undone_at) return { run_id: run.id, already: true };
  const created = await all(db, "SELECT * FROM import_created WHERE run_id = ?1", run.id);
  const kept = [];
  let removed = 0;
  for (const c of created.filter((x) => x.entity === "order")) {
    const busy = await one(db, "SELECT (SELECT COUNT(*) FROM inv_reservations WHERE order_id = ?1) + (SELECT COUNT(*) FROM inv_payments WHERE order_id = ?1) + (SELECT COUNT(*) FROM inv_order_line_items x JOIN inv_order_lines l ON l.id = x.line_id WHERE l.order_id = ?1) AS n", c.entity_id);
    if (busy.n) kept.push(`order ${c.entity_id}`);
    else {
      await db.batch([db.prepare("DELETE FROM inv_order_lines WHERE order_id = ?1").bind(c.entity_id), db.prepare("DELETE FROM inv_orders WHERE id = ?1").bind(c.entity_id)]);
      removed++;
    }
  }
  for (const c of created.filter((x) => x.entity === "listing")) {
    const busy = await one(db, "SELECT (SELECT COUNT(*) FROM inv_listing_items WHERE listing_id = ?1) + (SELECT COUNT(*) FROM inv_order_lines WHERE listing_id = ?1) + (SELECT COUNT(*) FROM inv_tasks WHERE listing_id = ?1) AS n", c.entity_id);
    if (busy.n) kept.push(`annons ${c.entity_id}`);
    else {
      await db.prepare("DELETE FROM inv_listings WHERE id = ?1").bind(c.entity_id).run();
      removed++;
    }
  }
  await db.batch([db.prepare("UPDATE import_runs SET undone_at = ?2 WHERE id = ?1").bind(run.id, now), db.prepare("UPDATE import_review SET status = 'återställd' WHERE run_id = ?1 AND status = 'öppen'").bind(run.id)]);
  return { run_id: run.id, removed, kept };
}

async function runs(db) {
  return {
    runs: (await all(db, "SELECT * FROM import_runs ORDER BY id DESC LIMIT 20")).map((r) => ({ ...r, summary: JSON.parse(r.summary || "{}") })),
    review: (await all(db, "SELECT id, run_id, sheet, row_ref, reason FROM import_review WHERE status = 'öppen' ORDER BY id LIMIT 200")),
  };
}

// Låda för låda: aktiva annonser som saknar exemplar i lagret.
async function boxes(db, body) {
  const args = [];
  let where = "";
  if (body.q) {
    args.push(`%${String(body.q).toLowerCase()}%`);
    where = "AND (lower(COALESCE(l.title, '')) LIKE ?1 OR l.external_id LIKE ?1)";
  }
  return {
    listings: await all(
      db,
      `SELECT l.* FROM inv_listings l WHERE l.status = 'aktiv' AND NOT EXISTS (SELECT 1 FROM inv_listing_items li WHERE li.listing_id = l.id) ${where} ORDER BY l.title LIMIT 300`,
      ...args,
    ),
  };
}

// Bekräftat innehåll i en annons: skapar saknade exemplar i partiet för ingående lager
// (okänd kostnad) och kopplar dem. Samma bekräftelse två gånger skapar inget nytt.
async function createItems(db, body, now) {
  const listing = await one(db, "SELECT * FROM inv_listings WHERE id = ?1", Number(body.listing_id));
  if (!listing) throw new Error("Annonsen finns inte");
  const count = Math.max(1, Math.min(Number(body.count) || 1, 50));
  const loc = body.location ? String(body.location).toUpperCase().trim() : null;
  let p = await one(db, "SELECT * FROM purchases WHERE batch_code = ?1", OPENING_BATCH);
  if (!p) p = await one(db, "INSERT INTO purchases (created_at, bought_at, source, title, status, legacy, batch_code, note) VALUES (?1, NULL, 'gammalt', 'Ingående lager 2026', 'öppen', 1, ?2, 'Okänd historik från importen') RETURNING *", now, OPENING_BATCH);
  const r = await receive(db, { purchase_id: p.id, receipt_id: `IMP-${listing.id}`, count, location: loc, note: `annons ${listing.channel} ${listing.external_id}` }, now);
  const model = body.model_number ?? String(listing.title ?? "").match(/\b(1\d{4}|4\d{4}|7\d{4})\b/)?.[1] ?? null;
  await db.batch(r.created.map((id) => db.prepare("UPDATE inventory_items SET title = COALESCE(title, ?2), model_number = COALESCE(model_number, ?3) WHERE id = ?1").bind(id, listing.title, model)));
  const linked = await link(db, { channel: listing.channel, account: listing.account, external_id: listing.external_id, item_ids: r.created }, now);
  return { listing_id: listing.id, created: r.created, repeated: Boolean(r.repeated), warnings: linked.warnings };
}

// Många annonser på en gång (högst 50 per anrop): ett exemplar per annons, utan låda.
// En mottagning för hela omgången i stället för en per annons. Annonser som redan har
// exemplar, eller inte är aktiva, hoppas över, så att en omgång kan köras om.
async function createAll(db, body, now) {
  const want = (Array.isArray(body.listing_ids) ? body.listing_ids : []).map(Number).filter(Number.isFinite).slice(0, 50);
  if (!want.length) return { created: 0, listings: 0 };
  const list = await all(
    db,
    `SELECT l.* FROM inv_listings l WHERE l.id IN (${want.map((_, i) => `?${i + 1}`).join(", ")}) AND l.status = 'aktiv'
       AND NOT EXISTS (SELECT 1 FROM inv_listing_items li WHERE li.listing_id = l.id) ORDER BY l.id`,
    ...want,
  );
  if (!list.length) return { created: 0, listings: 0 };
  let p = await one(db, "SELECT * FROM purchases WHERE batch_code = ?1", OPENING_BATCH);
  if (!p) p = await one(db, "INSERT INTO purchases (created_at, bought_at, source, title, status, legacy, batch_code, note) VALUES (?1, NULL, 'gammalt', 'Ingående lager 2026', 'öppen', 1, ?2, 'Okänd historik från importen') RETURNING *", now, OPENING_BATCH);
  const r = await receive(db, { purchase_id: p.id, receipt_id: `IMP-ALL-${await sha(list.map((l) => l.id).join(","))}`, count: list.length, note: `${list.length} annonser utan låda` }, now);
  const stmts = [];
  list.forEach((l, i) => {
    const id = r.created[i];
    if (!id) return;
    const model = String(l.title ?? "").match(/\b(1\d{4}|4\d{4}|7\d{4})\b/)?.[1] ?? null;
    stmts.push(
      db.prepare("UPDATE inventory_items SET title = COALESCE(title, ?2), model_number = COALESCE(model_number, ?3) WHERE id = ?1").bind(id, l.title, model),
      db.prepare("INSERT OR IGNORE INTO inv_listing_items (listing_id, item_id, added_at) VALUES (?1, ?2, ?3)").bind(l.id, id, now),
    );
  });
  if (stmts.length) await db.batch(stmts);
  return { created: r.created.length, listings: list.length, repeated: Boolean(r.repeated) };
}

export const IMPORT_OPS = { import_preview: preview, import_apply: apply, import_undo: undo, import_runs: runs, import_boxes: boxes, import_create_items: createItems, import_create_all: createAll };
