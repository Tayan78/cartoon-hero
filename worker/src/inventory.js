// Lagret (POST /data/inventory { op, … }): unika exemplar från inköp till skickad order.
//
// Principer:
// - Fysiskt läge (status), arbetssteg (modell, foto) och kanalstatus (annonser) hålls isär.
// - Saldoändring och historik skrivs i samma batch (D1 kör en batch som en transaktion).
// - Databasen garanterar högst en levande reservation per exemplar (unikt delindex), så
//   två samtidiga order aldrig kan ta samma exemplar: hela batchen stoppas.
// - Upprepade anrop (dålig uppkoppling, samma order inläst igen) ger samma resultat.
// - Belopp i heltalsören. Tider i UTC. Inga köparuppgifter sparas.
import { splitEven, splitProportional, toOre } from "../../lib/inventory/alloc.js";
import { LARGE_OPS } from "./inventory-large.js";
import { RECEIVE_OPS, batchProgress, purchaseClasses } from "./inventory-receive.js";

export const int = (v) => (v == null || v === "" || !Number.isFinite(Number(v)) ? null : Math.round(Number(v)));
export const str = (v, n = 200) => (v == null || v === "" ? null : String(v).trim().slice(0, n));
export const code = (v) => str(v, 20)?.toUpperCase().replace(/\s+/g, "") || null;
export const itemId = (seq) => `S${String(seq).padStart(5, "0")}`;
export const CHANNELS = ["tradera", "vinted", "annat"];
const channel = (v) => (CHANNELS.includes(String(v ?? "").toLowerCase()) ? String(v).toLowerCase() : "annat");

export class Blocked extends Error {
  constructor(message, details) {
    super(message);
    this.details = details;
  }
}

export const all = async (db, sql, ...args) => (await db.prepare(sql).bind(...args).all()).results;
export const one = async (db, sql, ...args) => (await all(db, sql, ...args))[0] ?? null;
export const event = (db, now, e) =>
  db
    .prepare("INSERT INTO inventory_events (at, item_id, purchase_id, kind, old_value, new_value, reason, source, ref) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)")
    .bind(now, e.item_id ?? null, e.purchase_id ?? null, e.kind, e.old == null ? null : String(e.old), e.new == null ? null : String(e.new), e.reason ?? null, e.source ?? "app", e.ref ?? null);

// Partiets totala kostnad i ören: totalbeloppet om det finns, annars pris + frakt + övrigt.
export function batchCostOre(p) {
  if (p.total_cost != null) return toOre(p.total_cost);
  const parts = [p.price, p.shipping, p.fees].filter((x) => x != null);
  return parts.length ? toOre(parts.reduce((a, b) => a + Number(b), 0)) : null;
}

// Det som fördelas på exemplaren (A och B): totalen minus ett belopp som avsatts för
// reservdelar (C). Äldre inköp har inget avsatt belopp och fördelas som förut.
export function allocTotalOre(p) {
  const total = batchCostOre(p);
  if (total == null) return null;
  const parts = Number(p.parts_cost_ore) || 0;
  if (parts < 0 || parts > total) throw new Error("Beloppet för reservdelar kan inte vara större än inköpets totalkostnad");
  return total - parts;
}

// Ny kostnad för varje exemplar i partiet (stabil ID-ordning). Exemplar som tagits bort
// (borta) räknas inte. Returnerar satser för det som ändrats och vilka sålda som påverkas.
export async function reallocate(db, purchase, newIds, now, reason, rules = null) {
  const existing = (await all(db, "SELECT id, seq, cost_ore, cost_source, status, alloc_rule FROM inventory_items WHERE purchase_id = ?1 AND status <> 'borta' ORDER BY seq", purchase.id)).map((r) => (rules?.has(r.id) ? { ...r, alloc_rule: rules.get(r.id) } : r));
  const rows = [...existing, ...newIds.map((n) => ({ id: n.id, seq: n.seq, cost_ore: null, cost_source: "okänd", status: "i_lager", alloc_rule: n.alloc_rule ?? null, fresh: true }))].sort((a, b) => a.seq - b.seq);
  const total = allocTotalOre(purchase);
  // Ett stall eller fordon vars fördelning inte är fastställd (oklar) håller hela partiets
  // fördelning preliminär, även när partiet stängs.
  const unclear = rows.some((r) => r.alloc_rule === "oklar");
  const source = total == null ? "okänd" : purchase.closed_at && !unclear ? "fördelad" : "preliminär";
  const costs = total == null || !rows.length ? rows.map(() => null) : splitEven(total, rows.length);
  const stmts = [];
  const affected = [];
  const fresh = new Map();
  rows.forEach((r, i) => {
    const c = costs[i];
    if (r.fresh) return fresh.set(r.id, { cost_ore: c, cost_source: source });
    if (r.cost_ore === c && r.cost_source === source) return;
    stmts.push(db.prepare("UPDATE inventory_items SET cost_ore = ?2, cost_source = ?3, updated_at = ?4 WHERE id = ?1").bind(r.id, c, source, now));
    if (r.cost_ore !== c) {
      stmts.push(event(db, now, { item_id: r.id, purchase_id: purchase.id, kind: "kostnad", old: r.cost_ore, new: c, reason }));
      if (r.status === "skickad") affected.push({ id: r.id, old: r.cost_ore, new: c });
    }
  });
  return { stmts, fresh, affected, total, source, unclear, count: rows.length };
}

export async function nextBatchCode(db, purchase, now) {
  const year = String(purchase.bought_at ?? now).slice(0, 4);
  const rows = await all(db, "SELECT batch_code FROM purchases WHERE batch_code LIKE ?1", `P-${year}-%`);
  const max = rows.reduce((m, r) => Math.max(m, Number(String(r.batch_code).split("-")[2]) || 0), 0);
  return `P-${year}-${String(max + 1).padStart(3, "0")}`;
}

export const ensureLocation = (db, loc) => db.prepare("INSERT OR IGNORE INTO locations (code, name) VALUES (?1, ?1)").bind(loc);

export async function liveReservation(db, ids) {
  if (!ids.length) return new Map();
  const rows = await all(db, `SELECT item_id, order_id FROM inv_reservations WHERE released_at IS NULL AND item_id IN (${ids.map((_, i) => `?${i + 1}`).join(", ")})`, ...ids);
  return new Map(rows.map((r) => [r.item_id, r.order_id]));
}
const inList = (ids, offset = 0) => ids.map((_, i) => `?${i + 1 + offset}`).join(", ");

// ---------- mottagning ----------
export async function receive(db, body, now) {
  const receiptId = str(body.receipt_id, 60);
  if (!receiptId) throw new Error("Mottagnings-ID saknas");
  const done = await one(db, "SELECT * FROM batch_receipts WHERE id = ?1", receiptId);
  if (done) return { ...(await receiptResult(db, done)), repeated: true };
  const purchase = await one(db, "SELECT * FROM purchases WHERE id = ?1", int(body.purchase_id));
  if (!purchase) throw new Error("Inköpet finns inte");
  if (purchase.closed_at) throw new Error("Partiet är stängt");
  const count = int(body.count);
  if (!(count > 0)) throw new Error("Ange minst ett mottaget exemplar – kostnaden kan inte fördelas på noll");
  if (count > 1000) throw new Error("Högst 1000 exemplar per mottagning");
  const loc = code(body.location);
  const batch_code = purchase.batch_code ?? (await nextBatchCode(db, purchase, now));
  const start = ((await one(db, "SELECT COALESCE(MAX(seq), 0) AS m FROM inventory_items"))?.m ?? 0) + 1;
  const fresh = Array.from({ length: count }, (_, i) => ({ seq: start + i, id: itemId(start + i) }));
  if (body.close) purchase.closed_at = now;
  const alloc = await reallocate(db, purchase, fresh, now, "ny mottagning");
  const stmts = [
    db.prepare("INSERT INTO batch_receipts (id, purchase_id, received_at, count, location, note) VALUES (?1, ?2, ?3, ?4, ?5, ?6)").bind(receiptId, purchase.id, now, count, loc, str(body.note, 300)),
    db.prepare("UPDATE purchases SET batch_code = ?2, closed_at = ?3 WHERE id = ?1").bind(purchase.id, batch_code, purchase.closed_at ?? null),
  ];
  if (loc) stmts.push(ensureLocation(db, loc));
  for (const f of fresh) {
    const c = alloc.fresh.get(f.id);
    stmts.push(
      db
        .prepare(
          `INSERT INTO inventory_items (id, seq, purchase_id, receipt_id, location, status, cost_ore, cost_source, received_at, created_at, updated_at)
           VALUES (?1, ?2, ?3, ?4, ?5, 'i_lager', ?6, ?7, ?8, ?8, ?8)`,
        )
        .bind(f.id, f.seq, purchase.id, receiptId, loc, c.cost_ore, c.cost_source, now),
      event(db, now, { item_id: f.id, purchase_id: purchase.id, kind: "mottagen", new: loc, ref: receiptId }),
    );
  }
  stmts.push(...alloc.stmts);
  try {
    await db.batch(stmts);
  } catch (err) {
    // Samma mottagning skickad två gånger samtidigt: den andra ger den förstas resultat.
    const again = await one(db, "SELECT * FROM batch_receipts WHERE id = ?1", receiptId);
    if (again) return { ...(await receiptResult(db, again)), repeated: true };
    throw err;
  }
  return { ...(await receiptResult(db, await one(db, "SELECT * FROM batch_receipts WHERE id = ?1", receiptId))), affected_sold: alloc.affected };
}

async function receiptResult(db, r) {
  const p = await one(db, "SELECT * FROM purchases WHERE id = ?1", r.purchase_id);
  const items = await all(db, "SELECT id, cost_ore, cost_source FROM inventory_items WHERE receipt_id = ?1 ORDER BY seq", r.id);
  const received = (await one(db, "SELECT COUNT(*) AS n FROM inventory_items WHERE purchase_id = ?1 AND status <> 'borta'", p.id)).n;
  return {
    receipt_id: r.id,
    purchase_id: p.id,
    batch_code: p.batch_code,
    location: r.location,
    created: items.map((i) => i.id),
    expected: p.item_count ?? null,
    received,
    deviation: p.item_count == null ? null : received - p.item_count,
    cost_total_ore: batchCostOre(p),
    preliminary: !p.closed_at,
  };
}

async function closeBatch(db, body, now) {
  const purchase = await one(db, "SELECT * FROM purchases WHERE id = ?1", int(body.purchase_id));
  if (!purchase) throw new Error("Inköpet finns inte");
  const n = (await one(db, "SELECT COUNT(*) AS n FROM inventory_items WHERE purchase_id = ?1 AND status <> 'borta'", purchase.id)).n;
  if (!n) throw new Error("Inga mottagna exemplar – kostnaden kan inte fördelas");
  purchase.closed_at = purchase.closed_at ?? now;
  const alloc = await reallocate(db, purchase, [], now, "partiet stängt");
  await db.batch([db.prepare("UPDATE purchases SET closed_at = ?2 WHERE id = ?1").bind(purchase.id, purchase.closed_at), ...alloc.stmts]);
  return { purchase_id: purchase.id, closed_at: purchase.closed_at, items: n, affected_sold: alloc.affected };
}

// Korrigering: ett exemplar som inte finns (felräknat). Kostnaden fördelas om med historik.
async function voidItem(db, body, now) {
  const it = await one(db, "SELECT * FROM inventory_items WHERE id = ?1", str(body.item_id, 20));
  if (!it) throw new Error("Exemplaret finns inte");
  if ((await liveReservation(db, [it.id])).size) throw new Error("Exemplaret är reserverat i en order");
  if (it.status === "skickad") throw new Error("Exemplaret är redan skickat");
  const purchase = await one(db, "SELECT * FROM purchases WHERE id = ?1", it.purchase_id);
  const reason = str(body.reason, 200) ?? "korrigering";
  const stmts = [db.prepare("UPDATE inventory_items SET status = 'borta', cost_ore = NULL, updated_at = ?2 WHERE id = ?1").bind(it.id, now), event(db, now, { item_id: it.id, purchase_id: it.purchase_id, kind: "status", old: it.status, new: "borta", reason })];
  // Räkna om partiets kostnad utan exemplaret.
  const others = await all(db, "SELECT id, cost_ore, cost_source, status FROM inventory_items WHERE purchase_id = ?1 AND status <> 'borta' AND id <> ?2 ORDER BY seq", it.purchase_id, it.id);
  const total = allocTotalOre(purchase);
  const source = total == null ? "okänd" : purchase.closed_at ? "fördelad" : "preliminär";
  const costs = total == null || !others.length ? others.map(() => null) : splitEven(total, others.length);
  const affected = [];
  others.forEach((o, i) => {
    if (o.cost_ore === costs[i] && o.cost_source === source) return;
    stmts.push(db.prepare("UPDATE inventory_items SET cost_ore = ?2, cost_source = ?3, updated_at = ?4 WHERE id = ?1").bind(o.id, costs[i], source, now));
    if (o.cost_ore !== costs[i]) {
      stmts.push(event(db, now, { item_id: o.id, purchase_id: it.purchase_id, kind: "kostnad", old: o.cost_ore, new: costs[i], reason: `korrigering: ${it.id} borttaget` }));
      if (o.status === "skickad") affected.push({ id: o.id, old: o.cost_ore, new: costs[i] });
    }
  });
  await db.batch(stmts);
  return { item_id: it.id, remaining: others.length, affected_sold: affected };
}

// ---------- lager, flytt, inventering ----------
const ITEM_SQL = `SELECT i.*, p.batch_code,
  (SELECT r.order_id FROM inv_reservations r WHERE r.item_id = i.id AND r.released_at IS NULL) AS reserved_order,
  (SELECT COUNT(*) FROM inv_listing_items li JOIN inv_listings l ON l.id = li.listing_id WHERE li.item_id = i.id AND l.status = 'aktiv') AS active_listings,
  (SELECT group_concat(l.channel, ',') FROM inv_listing_items li JOIN inv_listings l ON l.id = li.listing_id WHERE li.item_id = i.id AND l.status IN ('aktiv', 'spärrad')) AS channels
  FROM inventory_items i LEFT JOIN purchases p ON p.id = i.purchase_id`;

// Löpt ut osåld på Tradera och inte utlagd där igen (en Vinted-annons räknas inte).
// CROSS JOIN låser ordningen: exemplarets egna annonser först, inte alla Tradera-annonser.
const ON_TRADERA = "SELECT 1 FROM inv_listing_items xi CROSS JOIN inv_listings xl ON xl.id = xi.listing_id WHERE xi.item_id = i.id AND xl.channel = 'tradera' AND xl.status";
export const EXPIRED_ITEM = `i.status = 'i_lager' AND EXISTS (${ON_TRADERA} = 'avslutad') AND NOT EXISTS (${ON_TRADERA} IN ('aktiv', 'spärrad', 'såld')) AND NOT EXISTS (SELECT 1 FROM inv_reservations xr WHERE xr.item_id = i.id AND xr.released_at IS NULL)`;

const FILTERS = {
  utgangna: EXPIRED_ITEM,
  saknar_plats: "i.location IS NULL AND i.status = 'i_lager'",
  opublicerat: "i.status = 'i_lager' AND reserved_order IS NULL AND active_listings = 0",
  reserverat: "reserved_order IS NOT NULL",
  saknas: "i.status = 'saknas'",
  retur: "i.status = 'retur'",
  utan_modell: "i.model_number IS NULL AND i.status = 'i_lager'",
  utan_foto: "i.image IS NULL AND i.status = 'i_lager'",
  oidentifierade: "i.category IN ('ryttare', 'manniska') AND i.person_id IS NULL AND i.status = 'i_lager'",
};

async function items(db, body) {
  const where = ["i.status NOT IN ('borta', 'skickad')"];
  const args = [];
  const q = str(body.q, 60);
  if (q) {
    args.push(`%${q.toLowerCase()}%`);
    const n = args.length;
    where.push(`(lower(i.id) LIKE ?${n} OR lower(COALESCE(i.model_number, '')) LIKE ?${n} OR lower(COALESCE(i.title, '')) LIKE ?${n} OR lower(COALESCE(p.batch_code, '')) LIKE ?${n} OR lower(COALESCE(i.location, '')) LIKE ?${n} OR lower(COALESCE(i.label, '')) LIKE ?${n} OR lower(COALESCE(i.person_name, '')) LIKE ?${n} OR lower(COALESCE(i.person_id, '')) LIKE ?${n})`);
  }
  if (body.location) {
    args.push(code(body.location));
    where.push(`i.location = ?${args.length}`);
  }
  if (body.purchase_id != null) {
    args.push(int(body.purchase_id));
    where.push(`i.purchase_id = ?${args.length}`);
  }
  if (body.ids?.length) {
    const ids = body.ids.map((x) => String(x)).slice(0, 500);
    where.push(`i.id IN (${inList(ids, args.length)})`);
    args.push(...ids);
  }
  const filter = FILTERS[body.filter] ?? null;
  args.push(Math.min(int(body.limit) ?? 300, 1000));
  const rows = await all(db, `SELECT * FROM (${ITEM_SQL} WHERE ${where.join(" AND ")}) i ${filter ? `WHERE ${filter}` : ""} ORDER BY COALESCE(i.location, 'ÖÖÖ'), i.seq LIMIT ?${args.length}`, ...args);
  return { items: rows };
}

async function itemUpdate(db, body, now) {
  const ids = (Array.isArray(body.ids) ? body.ids : [body.id]).filter(Boolean).map(String).slice(0, 500);
  const patch = body.patch ?? {};
  const fields = { model_number: (v) => str(v, 20), title: (v) => str(v, 200), condition: (v) => str(v, 60), label: (v) => str(v, 60), image: (v) => str(v, 400) };
  const keys = Object.keys(patch).filter((k) => fields[k]);
  if (!ids.length || !keys.length) throw new Error("Inget att ändra");
  const rows = await all(db, `SELECT * FROM inventory_items WHERE id IN (${inList(ids)})`, ...ids);
  const stmts = [];
  for (const r of rows) {
    for (const k of keys) {
      const v = fields[k](patch[k]);
      if (r[k] === v) continue;
      stmts.push(db.prepare(`UPDATE inventory_items SET ${k} = ?2, updated_at = ?3 WHERE id = ?1`).bind(r.id, v, now), event(db, now, { item_id: r.id, purchase_id: r.purchase_id, kind: "ändrad", old: r[k], new: v, reason: k }));
    }
  }
  if (stmts.length) await db.batch(stmts);
  return { updated: rows.length };
}

async function move(db, body, now) {
  const to = code(body.to);
  if (!to) throw new Error("Välj en plats att flytta till");
  const ids = (Array.isArray(body.ids) ? body.ids : []).map(String).slice(0, 500);
  if (!ids.length) throw new Error("Inga exemplar markerade");
  const rows = await all(db, `SELECT id, purchase_id, location, status FROM inventory_items WHERE id IN (${inList(ids)})`, ...ids);
  const from = {};
  const stmts = [ensureLocation(db, to)];
  let moved = 0;
  for (const r of rows) {
    if (r.status === "skickad" || r.status === "borta" || r.location === to) continue;
    from[r.location ?? "utan plats"] = (from[r.location ?? "utan plats"] ?? 0) + 1;
    stmts.push(db.prepare("UPDATE inventory_items SET location = ?2, updated_at = ?3 WHERE id = ?1").bind(r.id, to, now), event(db, now, { item_id: r.id, purchase_id: r.purchase_id, kind: "flytt", old: r.location, new: to, reason: str(body.reason, 200) }));
    moved++;
  }
  if (moved) await db.batch(stmts);
  return { moved, from, to, skipped: rows.length - moved, unknown: ids.length - rows.length };
}

async function locations(db) {
  return {
    locations: await all(
      db,
      `SELECT l.*, (SELECT COUNT(*) FROM inventory_items i WHERE i.location = l.code AND i.status IN ('i_lager', 'saknas', 'retur')) AS items
       FROM locations l WHERE l.active = 1 ORDER BY l.code`,
    ),
    no_location: (await one(db, "SELECT COUNT(*) AS n FROM inventory_items WHERE location IS NULL AND status = 'i_lager'")).n,
  };
}

// Inventera en låda: jämför förväntade exemplar med det du hittat. dry_run visar skillnaden.
async function stocktake(db, body, now) {
  const loc = code(body.location);
  if (!loc) throw new Error("Ange platskoden");
  const found = new Set((Array.isArray(body.found) ? body.found : []).map((x) => String(x).trim().toUpperCase()).filter(Boolean));
  const expected = await all(db, "SELECT id, purchase_id, status, image, model_number, title, condition FROM inventory_items WHERE location = ?1 AND status IN ('i_lager', 'saknas') ORDER BY seq", loc);
  const expectedIds = new Set(expected.map((e) => e.id));
  const extraIds = [...found].filter((id) => !expectedIds.has(id));
  const extra = extraIds.length ? await all(db, `SELECT id, purchase_id, status, location FROM inventory_items WHERE id IN (${inList(extraIds)})`, ...extraIds) : [];
  const diff = {
    location: loc,
    expected: expected.length,
    found: expected.filter((e) => found.has(e.id)).map((e) => e.id),
    missing: expected.filter((e) => !found.has(e.id)).map((e) => e.id),
    unexpected: extra.filter((e) => e.status !== "skickad" && e.status !== "borta").map((e) => ({ id: e.id, from: e.location })),
    unknown: extraIds.filter((id) => !extra.some((e) => e.id === id)),
    items: expected,
  };
  if (body.dry_run !== false) return { ...diff, saved: false };
  const stmts = [ensureLocation(db, loc), db.prepare("UPDATE locations SET counted_at = ?2 WHERE code = ?1").bind(loc, now)];
  for (const e of expected) {
    if (found.has(e.id) && e.status === "saknas") stmts.push(db.prepare("UPDATE inventory_items SET status = 'i_lager', updated_at = ?2 WHERE id = ?1").bind(e.id, now), event(db, now, { item_id: e.id, purchase_id: e.purchase_id, kind: "inventering", old: "saknas", new: "i_lager", reason: `återfunnen i ${loc}` }));
    if (!found.has(e.id) && e.status === "i_lager") {
      stmts.push(
        db.prepare("UPDATE inventory_items SET status = 'saknas', updated_at = ?2 WHERE id = ?1").bind(e.id, now),
        event(db, now, { item_id: e.id, purchase_id: e.purchase_id, kind: "inventering", old: "i_lager", new: "saknas", reason: `saknades vid inventering av ${loc}` }),
        db.prepare("INSERT OR IGNORE INTO inv_tasks (kind, item_id, status, created_at) SELECT 'utred', ?1, 'öppen', ?2 WHERE NOT EXISTS (SELECT 1 FROM inv_tasks WHERE kind = 'utred' AND item_id = ?1 AND status = 'öppen')").bind(e.id, now),
      );
    }
  }
  for (const u of extra) {
    if (u.status === "skickad" || u.status === "borta") continue;
    stmts.push(db.prepare("UPDATE inventory_items SET location = ?2, status = CASE WHEN status = 'saknas' THEN 'i_lager' ELSE status END, updated_at = ?3 WHERE id = ?1").bind(u.id, loc, now), event(db, now, { item_id: u.id, purchase_id: u.purchase_id, kind: "inventering", old: u.location, new: loc, reason: "hittad vid inventering" }));
    stmts.push(db.prepare("UPDATE inv_tasks SET status = 'klar', done_at = ?2 WHERE kind = 'utred' AND item_id = ?1 AND status = 'öppen'").bind(u.id, now));
  }
  for (const id of diff.found) stmts.push(db.prepare("UPDATE inv_tasks SET status = 'klar', done_at = ?2 WHERE kind = 'utred' AND item_id = ?1 AND status = 'öppen'").bind(id, now));
  await db.batch(stmts);
  return { ...diff, saved: true };
}

// ---------- annonser ----------
export async function upsertListing(db, l, now) {
  const ch = channel(l.channel);
  const ext = str(l.external_id, 80);
  if (!ext) throw new Error("Annons-ID eller intern referens saknas");
  const row = await one(
    db,
    `INSERT INTO inv_listings (channel, account, external_id, title, price_ore, url, status, first_published_at, checked_at, created_at, updated_at)
     VALUES (?1, ?2, ?3, ?4, ?5, ?6, 'aktiv', ?7, ?8, ?9, ?9)
     ON CONFLICT (channel, account, external_id) DO UPDATE SET
       title = COALESCE(excluded.title, inv_listings.title), price_ore = COALESCE(excluded.price_ore, inv_listings.price_ore),
       url = COALESCE(excluded.url, inv_listings.url), checked_at = COALESCE(excluded.checked_at, inv_listings.checked_at), updated_at = excluded.updated_at
     RETURNING id`,
    ch,
    str(l.account, 60) ?? "",
    ext,
    str(l.title, 200),
    l.price_ore ?? toOre(l.price),
    str(l.url, 400),
    str(l.first_published_at, 40),
    str(l.checked_at, 40),
    now,
  );
  return row.id;
}

export async function link(db, body, now) {
  const ids = (Array.isArray(body.item_ids) ? body.item_ids : []).map(String).slice(0, 100);
  if (!ids.length) throw new Error("Välj minst ett exemplar");
  const known = await all(db, `SELECT id FROM inventory_items WHERE id IN (${inList(ids)}) AND status NOT IN ('borta', 'skickad')`, ...ids);
  if (known.length !== ids.length) throw new Error(`Okända eller ej tillgängliga exemplar: ${ids.filter((i) => !known.some((k) => k.id === i)).join(", ")}`);
  const listing_id = await upsertListing(db, body, now);
  await db.batch(ids.map((id) => db.prepare("INSERT OR IGNORE INTO inv_listing_items (listing_id, item_id, added_at) VALUES (?1, ?2, ?3)").bind(listing_id, id, now)));
  return { listing_id, warnings: await overlapWarnings(db, ids) };
}

// Varning: samma exemplar i både styckannons och paket som är aktiva samtidigt.
async function overlapWarnings(db, ids) {
  const rows = await all(
    db,
    `SELECT li.item_id, l.id, l.channel, l.external_id, (SELECT COUNT(*) FROM inv_listing_items x WHERE x.listing_id = l.id) AS size
     FROM inv_listing_items li JOIN inv_listings l ON l.id = li.listing_id
     WHERE l.status = 'aktiv' AND li.item_id IN (${inList(ids)})`,
    ...ids,
  );
  const by = new Map();
  for (const r of rows) by.set(r.item_id, [...(by.get(r.item_id) ?? []), r]);
  const out = [];
  for (const [item, ls] of by) if (ls.some((l) => l.size === 1) && ls.some((l) => l.size > 1)) out.push(`${item} ligger samtidigt i styckannons och paket (${ls.map((l) => `${l.channel} ${l.external_id}`).join(", ")})`);
  return out;
}

// Starta om på Tradera (lib/relist.js): exemplarens senaste utgångna annons, eller varför inte.
// En annons med flera exemplar startas bara om när alla är lediga. Ändrar ingenting.
async function relistPlan(db, body) {
  const ids = [...new Set((Array.isArray(body.ids) ? body.ids : []).map(String))].slice(0, 100);
  if (!ids.length) throw new Error("Välj minst ett exemplar");
  const ready = new Map();
  const skipped = [];
  for (const id of ids) {
    if ([...ready.values()].some((r) => r.item_ids.includes(id))) continue;
    const l = await one(
      db,
      `SELECT l.id, l.external_id, l.title FROM inv_listing_items x JOIN inv_listings l ON l.id = x.listing_id
       WHERE x.item_id = ?1 AND l.channel = 'tradera' AND l.status = 'avslutad' ORDER BY CAST(l.external_id AS INTEGER) DESC LIMIT 1`,
      id,
    );
    if (!l || !/^\d+$/.test(l.external_id)) {
      skipped.push({ item_ids: [id], title: l?.title ?? null, reason: "har ingen utgången Tradera-annons" });
      continue;
    }
    const figures = await all(
      db,
      `SELECT i.id, (${EXPIRED_ITEM}) AS free,
         EXISTS (SELECT 1 FROM inv_listing_items o JOIN inv_listings ol ON ol.id = o.listing_id WHERE o.item_id = i.id AND ol.channel <> 'tradera' AND ol.status IN ('aktiv', 'spärrad')) AS elsewhere
       FROM inv_listing_items x JOIN inventory_items i ON i.id = x.item_id WHERE x.listing_id = ?1 ORDER BY i.seq`,
      l.id,
    );
    const row = { listing_id: l.external_id, title: l.title, item_ids: figures.map((i) => i.id) };
    const taken = figures.find((i) => !i.free);
    const other = figures.find((i) => i.elsewhere);
    if (taken) skipped.push({ ...row, reason: `${taken.id} är inte ledig längre` });
    else if (other) skipped.push({ ...row, reason: `${other.id} ligger ute på en annan kanal` });
    else ready.set(l.external_id, row);
  }
  return { ready: [...ready.values()], skipped };
}

async function unlink(db, body) {
  await db.prepare("DELETE FROM inv_listing_items WHERE listing_id = ?1 AND item_id = ?2").bind(int(body.listing_id), String(body.item_id)).run();
  return { ok: true };
}

async function listings(db, body) {
  const args = [];
  let where = "1 = 1";
  if (body.item_id) {
    args.push(String(body.item_id));
    where = `l.id IN (SELECT listing_id FROM inv_listing_items WHERE item_id = ?${args.length})`;
  } else if (body.q) {
    args.push(`%${String(body.q).toLowerCase()}%`);
    where = `(lower(COALESCE(l.title, '')) LIKE ?1 OR l.external_id LIKE ?1)`;
  }
  for (const k of ["status", "channel"]) {
    if (!body[k]) continue;
    args.push(String(body[k]));
    where += ` AND l.${k} = ?${args.length}`;
  }
  args.push(Math.min(int(body.limit) ?? 100, 500));
  const rows = await all(
    db,
    `SELECT l.*, (SELECT group_concat(item_id, ',') FROM inv_listing_items WHERE listing_id = l.id) AS item_ids,
       (SELECT i.image FROM inv_listing_items x JOIN inventory_items i ON i.id = x.item_id WHERE x.listing_id = l.id AND i.image IS NOT NULL LIMIT 1) AS image,
       (SELECT i.location FROM inv_listing_items x JOIN inventory_items i ON i.id = x.item_id WHERE x.listing_id = l.id AND i.location IS NOT NULL LIMIT 1) AS location
     FROM inv_listings l WHERE ${where} ORDER BY l.updated_at DESC LIMIT ?${args.length}`,
    ...args,
  );
  return { listings: rows.map((r) => ({ ...r, item_ids: r.item_ids ? r.item_ids.split(",") : [] })) };
}

// ---------- order ----------
async function findOrder(db, ch, account, ext, ref) {
  if (ext) return one(db, "SELECT * FROM inv_orders WHERE channel = ?1 AND account = ?2 AND external_order_id = ?3", ch, account, ext);
  if (ref) return one(db, "SELECT * FROM inv_orders WHERE source_ref = ?1", ref);
  return null;
}

// Registrera försäljning: en eller flera annonser i samma order. Alla berörda exemplar
// reserveras i en enda batch – vid konflikt stoppas allt och avvikelsen visas.
export async function sale(db, body, now) {
  const ch = channel(body.channel);
  const account = str(body.account, 60) ?? "";
  const ext = str(body.external_order_id, 80);
  const ref = str(body.source_ref, 120) ?? (ext ? null : str(body.client_ref, 120));
  const existing = await findOrder(db, ch, account, ext, ref);
  if (existing) return { order_id: existing.id, repeated: true, ...(await orderView(db, existing.id)) };
  const lines = (Array.isArray(body.lines) ? body.lines : []).slice(0, 50);
  if (!lines.length) throw new Error("Välj minst en annons");
  const resolved = [];
  for (const l of lines) {
    const listing = l.listing_id
      ? await one(db, "SELECT * FROM inv_listings WHERE id = ?1", int(l.listing_id))
      : await one(db, "SELECT * FROM inv_listings WHERE channel = ?1 AND account = ?2 AND external_id = ?3", channel(l.channel ?? ch), str(l.account, 60) ?? account, str(l.external_id, 80));
    if (!listing) throw new Error(`Annonsen ${l.external_id ?? l.listing_id} finns inte i lagret – koppla exemplar först`);
    const itemIds = (await all(db, "SELECT item_id FROM inv_listing_items WHERE listing_id = ?1 ORDER BY item_id", listing.id)).map((r) => r.item_id);
    if (!itemIds.length) throw new Error(`Annonsen ${listing.external_id} har inga kopplade exemplar`);
    resolved.push({ listing, itemIds, price_ore: l.price_ore ?? toOre(l.price) ?? listing.price_ore ?? null });
  }
  const ids = [...new Set(resolved.flatMap((r) => r.itemIds))];
  if (ids.length !== resolved.reduce((a, r) => a + r.itemIds.length, 0)) throw new Blocked("Samma exemplar finns i två av annonserna i ordern", { conflicts: [] });
  const state = await all(db, `SELECT id, status, purchase_id FROM inventory_items WHERE id IN (${inList(ids)})`, ...ids);
  const reserved = await liveReservation(db, ids);
  const conflicts = [];
  for (const id of ids) {
    const s = state.find((x) => x.id === id);
    if (!s) conflicts.push({ item_id: id, reason: "finns inte" });
    else if (reserved.has(id)) conflicts.push({ item_id: id, reason: `reserverad i order ${reserved.get(id)}` });
    else if (s.status !== "i_lager") conflicts.push({ item_id: id, reason: s.status === "saknas" ? "saknas – spärrad tills den återfunnits" : `status ${s.status}` });
  }
  if (conflicts.length) throw new Blocked("Ordern stoppades: exemplar är inte tillgängliga", { conflicts });

  // Egna id:n i förväg, så att alla rader kan skrivas i samma batch.
  const orderId = ((await one(db, "SELECT COALESCE(MAX(id), 0) AS m FROM inv_orders"))?.m ?? 0) + 1;
  let lineId = (await one(db, "SELECT COALESCE(MAX(id), 0) AS m FROM inv_order_lines"))?.m ?? 0;
  const total = body.total_ore ?? toOre(body.total) ?? (resolved.every((r) => r.price_ore != null) ? resolved.reduce((a, r) => a + r.price_ore, 0) : null);
  const stmts = [
    db
      .prepare(
        `INSERT INTO inv_orders (id, channel, account, external_order_id, source_ref, sold_at, total_ore, fees_ore, shipping_ore, item_count, status, note, created_at, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, 'reserverad', ?11, ?12, ?12)`,
      )
      .bind(orderId, ch, account, ext, ref, str(body.sold_at, 40) ?? now, total, body.fees_ore ?? toOre(body.fees) ?? 0, body.shipping_ore ?? toOre(body.shipping) ?? 0, ids.length, str(body.note, 300), now),
  ];
  const sold = new Set();
  for (const r of resolved) {
    lineId++;
    sold.add(r.listing.id);
    stmts.push(db.prepare("INSERT INTO inv_order_lines (id, order_id, listing_id, title, price_ore) VALUES (?1, ?2, ?3, ?4, ?5)").bind(lineId, orderId, r.listing.id, r.listing.title, r.price_ore));
    for (const id of r.itemIds) {
      const s = state.find((x) => x.id === id);
      stmts.push(
        db.prepare("INSERT INTO inv_order_line_items (line_id, item_id) VALUES (?1, ?2)").bind(lineId, id),
        db.prepare("INSERT INTO inv_reservations (item_id, order_id, created_at) VALUES (?1, ?2, ?3)").bind(id, orderId, now),
        event(db, now, { item_id: id, purchase_id: s.purchase_id, kind: "reserverad", new: `order ${orderId}`, source: `order:${orderId}` }),
      );
    }
    stmts.push(db.prepare("UPDATE inv_listings SET status = 'såld', updated_at = ?2 WHERE id = ?1").bind(r.listing.id, now));
  }
  // Andra aktiva annonser med något av exemplaren: spärra lokalt och skapa en uppgift.
  const others = await all(
    db,
    `SELECT DISTINCT l.id FROM inv_listing_items li JOIN inv_listings l ON l.id = li.listing_id
     WHERE l.status IN ('aktiv', 'spärrad') AND li.item_id IN (${inList(ids)})`,
    ...ids,
  );
  for (const o of others) {
    if (sold.has(o.id)) continue;
    stmts.push(
      db.prepare("UPDATE inv_listings SET status = 'spärrad', updated_at = ?2 WHERE id = ?1 AND status = 'aktiv'").bind(o.id, now),
      db.prepare("INSERT OR IGNORE INTO inv_tasks (kind, listing_id, order_id, status, created_at) VALUES ('avpublicera', ?1, ?2, 'öppen', ?3)").bind(o.id, orderId, now),
    );
  }
  try {
    await db.batch(stmts);
  } catch (err) {
    // En annan order hann före (unik reservation eller samma ordernummer).
    const raced = await findOrder(db, ch, account, ext, ref);
    if (raced) return { order_id: raced.id, repeated: true, ...(await orderView(db, raced.id)) };
    const now2 = await liveReservation(db, ids);
    if (now2.size) throw new Blocked("Ordern stoppades: en annan order reserverade samma exemplar", { conflicts: [...now2].map(([item_id, o]) => ({ item_id, reason: `reserverad i order ${o}` })) });
    throw err;
  }
  return { order_id: orderId, ...(await orderView(db, orderId)) };
}

async function orderView(db, id) {
  const order = await one(db, "SELECT * FROM inv_orders WHERE id = ?1", id);
  if (!order) throw new Error("Ordern finns inte");
  const lines = await all(db, "SELECT ol.*, l.channel, l.external_id, l.url FROM inv_order_lines ol LEFT JOIN inv_listings l ON l.id = ol.listing_id WHERE ol.order_id = ?1 ORDER BY ol.id", id);
  const picks = await all(
    db,
    `SELECT x.line_id, x.item_id, x.picked, i.location, i.image, i.condition, i.model_number, i.title, i.label, i.status
     FROM inv_order_line_items x JOIN inv_order_lines ol ON ol.id = x.line_id JOIN inventory_items i ON i.id = x.item_id
     WHERE ol.order_id = ?1 ORDER BY COALESCE(i.location, 'ÖÖÖ'), i.seq`,
    id,
  );
  const refunds = (await one(db, "SELECT COALESCE(SUM(amount_ore), 0) AS s FROM inv_payments WHERE order_id = ?1 AND kind = 'återbetalning'", id)).s;
  return { order: { ...order, refunds_ore: refunds }, lines, pick_list: picks };
}

// Öppna ordrar med sin packlista: figur, bild och låda.
async function orders(db, body) {
  const status = body.status ? String(body.status).split(",") : ["reserverad", "packad"];
  const rows = await all(
    db,
    `SELECT o.*, (SELECT COUNT(*) FROM inv_order_lines WHERE order_id = o.id) AS lines,
       (SELECT COUNT(*) FROM inv_order_line_items x JOIN inv_order_lines ol ON ol.id = x.line_id WHERE ol.order_id = o.id) AS items
     FROM inv_orders o WHERE o.status IN (${inList(status)}) ORDER BY o.sold_at DESC, o.id DESC LIMIT 100`,
    ...status,
  );
  const ids = rows.slice(0, 50).map((o) => o.id);
  const picks = ids.length
    ? await all(
        db,
        `SELECT ol.order_id, x.item_id, x.picked, ol.title AS listing_title, i.title, i.person_name, i.model_number, i.location, i.image
         FROM inv_order_line_items x JOIN inv_order_lines ol ON ol.id = x.line_id JOIN inventory_items i ON i.id = x.item_id
         WHERE ol.order_id IN (${inList(ids)}) ORDER BY COALESCE(i.location, 'ÖÖÖ'), x.item_id`,
        ...ids,
      )
    : [];
  return { orders: rows.map((o) => ({ ...o, picks: picks.filter((p) => p.order_id === o.id) })) };
}

async function pick(db, body) {
  await db
    .prepare("UPDATE inv_order_line_items SET picked = ?3 WHERE item_id = ?2 AND line_id IN (SELECT id FROM inv_order_lines WHERE order_id = ?1)")
    .bind(int(body.order_id), String(body.item_id), body.picked === false ? 0 : 1)
    .run();
  return orderView(db, int(body.order_id));
}

async function orderItems(db, orderId) {
  return all(db, "SELECT x.item_id, i.purchase_id, i.status FROM inv_order_line_items x JOIN inv_order_lines ol ON ol.id = x.line_id JOIN inventory_items i ON i.id = x.item_id WHERE ol.order_id = ?1", orderId);
}

// packad / skickad / avbruten. Avbrott före utskick frigör reservationerna, men inga
// annonser återpubliceras automatiskt.
export async function orderStatus(db, body, now) {
  const id = int(body.order_id);
  const order = await one(db, "SELECT * FROM inv_orders WHERE id = ?1", id);
  if (!order) throw new Error("Ordern finns inte");
  const to = String(body.status);
  const list = await orderItems(db, id);
  const stmts = [db.prepare("UPDATE inv_orders SET status = ?2, updated_at = ?3 WHERE id = ?1").bind(id, to, now)];
  if (to === "packad") {
    if (!["reserverad", "packad"].includes(order.status)) throw new Error(`Ordern är ${order.status}`);
  } else if (to === "skickad") {
    if (!["reserverad", "packad"].includes(order.status)) throw new Error(`Ordern är ${order.status}`);
    for (const it of list) {
      stmts.push(
        db.prepare("UPDATE inventory_items SET status = 'skickad', updated_at = ?2 WHERE id = ?1").bind(it.item_id, now),
        event(db, now, { item_id: it.item_id, purchase_id: it.purchase_id, kind: "skickad", old: it.status, new: "skickad", source: `order:${id}` }),
      );
    }
    stmts.push(db.prepare("UPDATE inv_reservations SET released_at = ?2, reason = 'skickad' WHERE order_id = ?1 AND released_at IS NULL").bind(id, now));
  } else if (to === "avbruten") {
    if (!["reserverad", "packad"].includes(order.status)) throw new Error(order.status === "skickad" ? "Ordern är skickad – registrera en retur i stället" : `Ordern är ${order.status}`);
    for (const it of list) stmts.push(event(db, now, { item_id: it.item_id, purchase_id: it.purchase_id, kind: "frigjord", old: `order ${id}`, new: "tillgänglig", reason: str(body.reason, 200) ?? "order avbruten", source: `order:${id}` }));
    stmts.push(
      db.prepare("UPDATE inv_reservations SET released_at = ?2, reason = 'avbruten' WHERE order_id = ?1 AND released_at IS NULL").bind(id, now),
      db.prepare("UPDATE inv_listings SET status = 'avslutad', updated_at = ?2 WHERE status = 'såld' AND id IN (SELECT listing_id FROM inv_order_lines WHERE order_id = ?1)").bind(id, now),
      db.prepare("UPDATE inv_tasks SET status = 'avbruten', done_at = ?2 WHERE order_id = ?1 AND status = 'öppen'").bind(id, now),
    );
  } else throw new Error("Okänd orderstatus");
  await db.batch(stmts);
  return orderView(db, id);
}

// Retur efter utskick: exemplaret blir säljbart först efter godkänd kontroll.
async function returnItems(db, body, now) {
  const id = int(body.order_id);
  const order = await one(db, "SELECT * FROM inv_orders WHERE id = ?1", id);
  if (order?.status !== "skickad") throw new Error("Bara skickade order kan få retur");
  const list = (await orderItems(db, id)).filter((i) => !body.item_ids || body.item_ids.includes(i.item_id));
  const stmts = [];
  for (const it of list) {
    if (it.status !== "skickad") continue;
    stmts.push(db.prepare("UPDATE inventory_items SET status = 'retur', location = NULL, updated_at = ?2 WHERE id = ?1").bind(it.item_id, now), event(db, now, { item_id: it.item_id, purchase_id: it.purchase_id, kind: "retur", old: "skickad", new: "retur", reason: "mottagen retur, väntar på kontroll", source: `order:${id}` }));
  }
  if (stmts.length) await db.batch(stmts);
  return { returned: stmts.length / 2 };
}

async function returnCheck(db, body, now) {
  const it = await one(db, "SELECT * FROM inventory_items WHERE id = ?1", String(body.item_id));
  if (it?.status !== "retur") throw new Error("Exemplaret väntar inte på returkontroll");
  const ok = body.ok !== false;
  const loc = code(body.location);
  if (ok && !loc) throw new Error("Välj plats för det godkända exemplaret");
  const stmts = [
    db.prepare("UPDATE inventory_items SET status = ?2, location = ?3, condition = COALESCE(?4, condition), updated_at = ?5 WHERE id = ?1").bind(it.id, ok ? "i_lager" : "borta", ok ? loc : null, str(body.condition, 60), now),
    event(db, now, { item_id: it.id, purchase_id: it.purchase_id, kind: "retur", old: "retur", new: ok ? "i_lager" : "borta", reason: ok ? `godkänd, placerad i ${loc}` : str(body.reason, 200) ?? "underkänd" }),
  ];
  if (loc) stmts.push(ensureLocation(db, loc));
  await db.batch(stmts);
  return { item_id: it.id, status: ok ? "i_lager" : "borta" };
}

async function refund(db, body, now) {
  const id = int(body.order_id);
  const amount = body.amount_ore ?? toOre(body.amount);
  if (!(amount > 0)) throw new Error("Ange belopp");
  const ref = str(body.ref, 80) ?? `${id}:${amount}`;
  await db.prepare("INSERT OR IGNORE INTO inv_payments (order_id, kind, amount_ore, at, ref, note) VALUES (?1, 'återbetalning', ?2, ?3, ?4, ?5)").bind(id, amount, now, ref, str(body.note, 200)).run();
  return orderView(db, id);
}

// ---------- uppgifter ----------
async function tasks(db) {
  return {
    tasks: await all(
      db,
      `SELECT t.*, l.channel, l.external_id, l.url, l.title, l.status AS listing_status, o.channel AS order_channel, o.external_order_id
       FROM inv_tasks t LEFT JOIN inv_listings l ON l.id = t.listing_id LEFT JOIN inv_orders o ON o.id = t.order_id
       WHERE t.status = 'öppen' ORDER BY CASE t.kind WHEN 'avpublicera' THEN 0 ELSE 1 END, t.created_at`,
    ),
  };
}

// Bekräftad avpublicering: du har tagit bort annonsen hos kanalen (skiljs från lokal spärr).
async function taskDone(db, body, now) {
  const t = await one(db, "SELECT * FROM inv_tasks WHERE id = ?1", int(body.id));
  if (!t) throw new Error("Uppgiften finns inte");
  const stmts = [db.prepare("UPDATE inv_tasks SET status = 'klar', done_at = ?2 WHERE id = ?1").bind(t.id, now)];
  if (t.kind === "avpublicera") {
    if (body.confirmed !== true) throw new Error("Bekräfta att annonsen är borttagen hos kanalen");
    stmts.push(db.prepare("UPDATE inv_listings SET status = 'avpublicerad', checked_at = ?2, updated_at = ?2 WHERE id = ?1").bind(t.listing_id, now));
  }
  await db.batch(stmts);
  return { ok: true };
}

// Ett Vinted-köp där mejlet inte sa vilka figurer det gällde: du väljer annonserna.
// Priset är det köparen betalade, fördelat efter annonsernas priser. Samma source_ref som
// i syncVintedSales, så att en försäljning aldrig blir två ordrar.
const SHIP_DAYS = 5;
async function solveSale(db, body, now) {
  const t = await one(db, "SELECT * FROM inv_tasks WHERE id = ?1", int(body.task_id));
  const saleId = Number(/^Vinted-försäljning (\d+):/.exec(t?.note ?? "")?.[1]);
  if (!saleId) throw new Error("Uppgiften är inte en Vinted-försäljning");
  const s = await one(db, "SELECT id, sold_at, title, price FROM sales WHERE id = ?1", saleId);
  if (!s) throw new Error("Försäljningen finns inte kvar");
  const ids = [...new Set((Array.isArray(body.listing_ids) ? body.listing_ids : []).map(Number).filter(Boolean))].slice(0, 50);
  if (!ids.length) throw new Error("Välj minst en figur");
  const found = await all(db, `SELECT id, price_ore FROM inv_listings WHERE channel = 'vinted' AND id IN (${inList(ids)})`, ...ids);
  if (found.length !== ids.length) throw new Error("En av annonserna finns inte kvar");
  const total = toOre(s.price);
  // Saknar någon annons pris delas beloppet lika.
  const shares = total == null ? null : found.every((l) => l.price_ore > 0) ? splitProportional(total, found.map((l) => l.price_ore)) : splitEven(total, found.length);
  const r = await sale(db, { channel: "vinted", source_ref: `sales:${s.id}`, sold_at: s.sold_at, note: "Figurerna valda för hand", lines: found.map((l, i) => ({ listing_id: l.id, price_ore: shares?.[i] ?? null })) }, now);
  // Vinted kräver att du skickar inom fem dagar: äldre köp är redan skickade.
  const shipBefore = new Date(Date.parse(now) - SHIP_DAYS * 864e5).toISOString().slice(0, 10);
  const shipped = String(s.sold_at).slice(0, 10) <= shipBefore;
  if (shipped && ["reserverad", "packad"].includes(r.order.status)) await orderStatus(db, { order_id: r.order_id, status: "skickad" }, now);
  await taskDone(db, { id: t.id }, now);
  const other = await one(db, "SELECT COUNT(*) AS n FROM inv_tasks WHERE kind = 'avpublicera' AND status = 'öppen' AND order_id = ?1", r.order_id);
  return { order_id: r.order_id, items: r.pick_list.length, shipped, to_remove: other.n };
}

// ---------- partivy och ekonomi ----------
// Fördelar varje orders belopp och kostnader på exemplaren: radens pris jämnt på radens
// exemplar (märkt "jämn"), orderns avgifter, frakt och återbetalningar proportionellt mot
// radbeloppen. Allt i ören och summerar exakt.
export function allocateOrder(order, lines, refunds = 0) {
  const out = new Map();
  const known = lines.every((l) => l.price_ore != null);
  const weights = lines.map((l) => l.price_ore ?? 0);
  const costs = splitProportional((order.fees_ore ?? 0) + (order.shipping_ore ?? 0) + refunds, weights);
  lines.forEach((l, i) => {
    if (!l.items.length) return;
    const rev = l.price_ore == null ? l.items.map(() => null) : splitEven(l.price_ore, l.items.length);
    const cost = splitEven(costs[i], l.items.length);
    l.items.forEach((id, k) => out.set(id, { revenue: rev[k], cost: cost[k], net: rev[k] == null ? null : rev[k] - cost[k], basis: l.items.length > 1 ? "jämn" : "rad", known }));
  });
  return out;
}

async function itemEconomics(db, purchaseId) {
  const rows = await all(
    db,
    `SELECT o.id AS order_id, o.status, o.fees_ore, o.shipping_ore, ol.id AS line_id, ol.price_ore, x.item_id, i.purchase_id
     FROM inv_orders o JOIN inv_order_lines ol ON ol.order_id = o.id JOIN inv_order_line_items x ON x.line_id = ol.id JOIN inventory_items i ON i.id = x.item_id
     WHERE o.status IN ('reserverad', 'packad', 'skickad') AND o.id IN (
       SELECT ol2.order_id FROM inv_order_lines ol2 JOIN inv_order_line_items x2 ON x2.line_id = ol2.id JOIN inventory_items i2 ON i2.id = x2.item_id WHERE i2.purchase_id = ?1)
     ORDER BY o.id, ol.id, x.item_id`,
    purchaseId,
  );
  const byOrder = new Map();
  for (const r of rows) {
    const o = byOrder.get(r.order_id) ?? { order: r, lines: new Map(), purchaseOf: new Map() };
    const l = o.lines.get(r.line_id) ?? { price_ore: r.price_ore, items: [] };
    l.items.push(r.item_id);
    o.lines.set(r.line_id, l);
    o.purchaseOf.set(r.item_id, r.purchase_id);
    byOrder.set(r.order_id, o);
  }
  const res = { paid: 0, pending: 0, unknown_orders: 0, items: new Map() };
  for (const [oid, o] of byOrder) {
    const refunds = (await one(db, "SELECT COALESCE(SUM(amount_ore), 0) AS s FROM inv_payments WHERE order_id = ?1", oid)).s;
    const alloc = allocateOrder(o.order, [...o.lines.values()], refunds);
    for (const [item, a] of alloc) {
      if (o.purchaseOf.get(item) !== purchaseId) continue;
      res.items.set(item, a);
      if (a.net == null) res.unknown_orders++;
      else if (o.order.status === "skickad") res.paid += a.net;
      else res.pending += a.net;
    }
  }
  return res;
}

// ---------- ta bort ett inköp ----------
// Bara tomma inköp: det som finns i lagret, i historiken eller i bokföringen får aldrig tappa
// sitt inköp. Första träffen är förklaringen som visas i appen.
const KEEPS = [
  ["inventory_items", "det har figurer i lagret"],
  ["inv_bags", "det har påsar i lagret"],
  ["inv_qty_moves", "det har reservdelar eller kasserade delar"],
  ["batch_receipts", "det är redan mottaget"],
  ["ads", "det har annonser"],
  ["own_items", "det har fotade annonser"],
  ["inventory_events", "det har historik i lagret"],
];
async function deleteBlock(db, p) {
  if (p.receipt_id) return "det har ett kvitto i bokföringen";
  const hit = await one(db, `SELECT ${KEEPS.map(([t], i) => `EXISTS (SELECT 1 FROM ${t} WHERE purchase_id = ?1) AS k${i}`).join(", ")}`, p.id);
  return KEEPS.find((_, i) => hit[`k${i}`])?.[1] ?? null;
}

async function purchaseDelete(db, body) {
  const id = int(body.purchase_id);
  const p = await one(db, "SELECT * FROM purchases WHERE id = ?1", id);
  if (!p) return { deleted: true }; // redan borttaget (dubbeltryck)
  const why = await deleteBlock(db, p);
  if (why) throw new Blocked(`Inköpet går inte att ta bort: ${why}.`);
  // Villkoren prövas igen i samma sats som raderingen, om något hinner läggas in emellan.
  // Påbörjad mottagning följer med. En sparad värdering ligger kvar men släpper inköpet.
  const gone = "NOT EXISTS (SELECT 1 FROM purchases WHERE id = ?1)";
  const [del] = await db.batch([
    db.prepare(`DELETE FROM purchases WHERE id = ?1 AND receipt_id IS NULL AND ${KEEPS.map(([t]) => `NOT EXISTS (SELECT 1 FROM ${t} WHERE purchase_id = ?1)`).join(" AND ")} RETURNING id`).bind(id),
    db.prepare(`DELETE FROM inv_receipt_drafts WHERE purchase_id = ?1 AND ${gone}`).bind(id),
    db.prepare(`UPDATE quick_lots SET purchase_id = NULL WHERE purchase_id = ?1 AND ${gone}`).bind(id),
  ]);
  if (!del.results.length) throw new Blocked("Inköpet ändrades just. Ladda om och försök igen.");
  return { deleted: true };
}

async function batchView(db, body) {
  const p = await one(db, "SELECT * FROM purchases WHERE id = ?1", int(body.purchase_id));
  if (!p) throw new Error("Inköpet finns inte");
  const list = await all(db, `SELECT * FROM (${ITEM_SQL} WHERE i.purchase_id = ?1 AND i.status <> 'borta') i ORDER BY i.seq`, p.id);
  const counts = { received: list.length, available: 0, reserved: 0, shipped: 0, returned: 0, missing: 0 };
  let stockCost = 0;
  let stockUnknown = 0;
  let reservedCost = 0;
  for (const i of list) {
    if (i.reserved_order) counts.reserved++;
    else if (i.status === "i_lager") counts.available++;
    if (i.status === "skickad") counts.shipped++;
    if (i.status === "retur") counts.returned++;
    if (i.status === "saknas") counts.missing++;
    if (["i_lager", "saknas", "retur"].includes(i.status)) {
      if (i.cost_ore == null) stockUnknown++;
      else if (i.reserved_order) reservedCost += i.cost_ore;
      else stockCost += i.cost_ore;
    }
  }
  const cost = batchCostOre(p);
  const eco = await itemEconomics(db, p.id);
  const missingData = [];
  if (cost == null) missingData.push("inköpskostnad");
  if (eco.unknown_orders) missingData.push(`belopp för ${eco.unknown_orders} sålda exemplar`);
  if (!p.closed_at) missingData.push("partiet är inte stängt – kostnaden är preliminär");
  return {
    purchase: { ...p, cost_ore: cost },
    classes: await purchaseClasses(db, p).catch(() => null), // null innan migreringen 0024 körts
    progress: (await batchProgress(db, [p], p.id).catch(() => null))?.get(p.id) ?? null,
    delete_block: await deleteBlock(db, p).catch(() => undefined), // varför inköpet inte går att ta bort, null = går bra
    counts,
    expected: p.item_count ?? null,
    economics: {
      cost_ore: cost,
      paid_net_ore: eco.paid,
      pending_net_ore: eco.pending,
      remaining_to_recover_ore: cost == null ? null : cost - eco.paid,
      recovered_share: cost ? Math.round((1000 * eco.paid) / cost) / 10 : null,
      cash_surplus_ore: cost == null ? null : eco.paid - cost,
      stock_cost_ore: stockCost,
      reserved_cost_ore: reservedCost,
      stock_unknown_items: stockUnknown,
      preliminary: !p.closed_at,
    },
    missing_data: missingData,
    items: list,
    orders: await all(
      db,
      `SELECT DISTINCT o.id, o.channel, o.external_order_id, o.status, o.total_ore, o.sold_at FROM inv_orders o JOIN inv_order_lines ol ON ol.order_id = o.id JOIN inv_order_line_items x ON x.line_id = ol.id JOIN inventory_items i ON i.id = x.item_id WHERE i.purchase_id = ?1 ORDER BY o.sold_at DESC`,
      p.id,
    ),
  };
}

async function batches(db) {
  const rows = await all(
    db,
    `SELECT p.id, p.batch_code, p.title, p.source, p.bought_at, p.item_count, p.closed_at, p.delivered_at, p.price, p.shipping, p.fees, p.total_cost,
       (SELECT COUNT(*) FROM inventory_items i WHERE i.purchase_id = p.id AND i.status <> 'borta') AS received
     FROM purchases p ORDER BY COALESCE(p.bought_at, p.created_at) DESC LIMIT 200`,
  );
  const progress = await batchProgress(db, rows);
  return { batches: rows.map((p) => ({ ...p, progress: progress.get(p.id) })) };
}

const TODO = {
  risk: "SELECT COUNT(*) FROM inv_tasks WHERE kind = 'avpublicera' AND status = 'öppen'",
  to_pack: "SELECT COUNT(*) FROM inv_orders WHERE status IN ('reserverad', 'packad')",
  unmatched: "SELECT COUNT(*) FROM inv_tasks WHERE kind = 'utred' AND status = 'öppen' AND note LIKE 'Tradera-order %'",
  tasks: "SELECT COUNT(*) FROM inv_tasks WHERE status = 'öppen'",
  expired: `SELECT COUNT(*) FROM inventory_items i WHERE ${EXPIRED_ITEM}`,
};
const todo = (db) => one(db, `SELECT ${Object.entries(TODO).map(([k, sql]) => `(${sql}) AS ${k}`).join(", ")}`);

// Det som kräver åtgärd, med antal som öppnar filtrerade listor.
async function dashboard(db, body, now) {
  // Hem visar bara det som ska göras. De tunga siffrorna räknas i Lager.
  if (body.brief) return todo(db);
  const since = new Date(Date.parse(now) - 30 * 864e5).toISOString();
  const [risk, pack, noLoc, missing, unpub, stale, checked, received] = await Promise.all([
    one(db, "SELECT COUNT(*) AS n FROM inv_tasks WHERE kind = 'avpublicera' AND status = 'öppen'"),
    one(db, "SELECT COUNT(*) AS n FROM inv_orders WHERE status IN ('reserverad', 'packad')"),
    one(db, "SELECT COUNT(*) AS n FROM inventory_items WHERE location IS NULL AND status = 'i_lager'"),
    one(db, "SELECT COUNT(*) AS n FROM inventory_items WHERE status = 'saknas'"),
    one(db, `SELECT COUNT(*) AS n FROM (${ITEM_SQL} WHERE i.status = 'i_lager') i WHERE reserved_order IS NULL AND active_listings = 0`),
    one(db, "SELECT COUNT(*) AS n FROM locations l WHERE l.active = 1 AND (l.counted_at IS NULL OR l.counted_at < ?1) AND EXISTS (SELECT 1 FROM inventory_items i WHERE i.location = l.code AND i.status IN ('i_lager', 'saknas'))", since),
    all(db, "SELECT channel, MAX(checked_at) AS at FROM inv_listings GROUP BY channel"),
    one(db, "SELECT COUNT(*) AS n FROM inventory_items WHERE status IN ('i_lager', 'saknas', 'retur')"),
  ]);
  return {
    economy: await economy(db, now),
    risk: risk.n,
    to_pack: pack.n,
    no_location: noLoc.n,
    missing: missing.n,
    to_count: stale.n,
    unpublished: unpub.n,
    in_stock: received.n,
    // Försäljningar som inte kunnat kopplas till ett exemplar (Tradera-order eller Vinted-mejl).
    unmatched: (await one(db, "SELECT COUNT(*) AS n FROM inv_tasks WHERE kind = 'utred' AND status = 'öppen' AND (note LIKE 'Tradera-order %' OR note LIKE 'Vinted-försäljning %')"))?.n ?? 0,
    large_waiting: (await one(db, "SELECT COUNT(*) AS n FROM inventory_items WHERE status = 'i_lager' AND check_status IN ('ej_kontrollerat', 'saknar_delar')"))?.n ?? 0,
    checked: Object.fromEntries(checked.map((c) => [c.channel, c.at])),
  };
}

// Bundet kapital och takt: kostnaden för det som ligger i lagret, uppdelat på tillgängligt och
// reserverat, och på känd (fördelad), uppskattad (preliminär, partiet inte stängt) och okänd.
// Lagerålder från mottagandet, annonsålder från första publiceringen.
async function economy(db, now) {
  const since = new Date(Date.parse(now) - 30 * 864e5).toISOString();
  const median = (xs) => {
    if (!xs.length) return null;
    const v = xs.map(Number).sort((a, b) => a - b);
    const m = Math.floor(v.length / 2);
    return Math.round(v.length % 2 ? v[m] : (v[m - 1] + v[m]) / 2);
  };
  const [stock, sold, ages, listingAges] = await Promise.all([
    all(
      db,
      `SELECT CASE WHEN r.order_id IS NULL THEN 'available' ELSE 'reserved' END AS part,
              CASE WHEN i.cost_ore IS NULL THEN 'unknown' WHEN i.cost_source = 'fördelad' THEN 'known' ELSE 'estimated' END AS kind,
              COUNT(*) AS n, COALESCE(SUM(i.cost_ore), 0) AS ore
       FROM inventory_items i LEFT JOIN inv_reservations r ON r.item_id = i.id AND r.released_at IS NULL
       WHERE i.status IN ('i_lager', 'saknas', 'retur') GROUP BY 1, 2`,
    ),
    // Försäljningsgrad: exemplar som var tillgängliga och annonserade vid periodstart, och hur
    // många av dem som sålts under perioden utan att ha kommit tillbaka i retur.
    one(
      db,
      `WITH cohort AS (
         SELECT i.id FROM inventory_items i
         WHERE i.status <> 'borta' AND i.received_at < ?1
           AND EXISTS (SELECT 1 FROM inv_listing_items li JOIN inv_listings l ON l.id = li.listing_id WHERE li.item_id = i.id AND COALESCE(l.first_published_at, l.created_at) < ?1)
           AND NOT EXISTS (SELECT 1 FROM inv_order_line_items x JOIN inv_order_lines ol ON ol.id = x.line_id JOIN inv_orders o ON o.id = ol.order_id
                           WHERE x.item_id = i.id AND o.status <> 'avbruten' AND o.sold_at < ?1))
       SELECT (SELECT COUNT(*) FROM cohort) AS base,
              (SELECT COUNT(*) FROM cohort c WHERE EXISTS (
                 SELECT 1 FROM inv_order_line_items x JOIN inv_order_lines ol ON ol.id = x.line_id JOIN inv_orders o ON o.id = ol.order_id
                 WHERE x.item_id = c.id AND o.status IN ('reserverad', 'packad', 'skickad') AND o.sold_at >= ?1)
               AND NOT EXISTS (SELECT 1 FROM inventory_events e WHERE e.item_id = c.id AND e.kind = 'retur' AND e.at >= ?1)) AS n`,
      since,
    ),
    all(db, "SELECT CAST(julianday(?1) - julianday(received_at) AS INTEGER) AS d FROM inventory_items WHERE status = 'i_lager'", now),
    all(db, "SELECT CAST(julianday(?1) - julianday(first_published_at) AS INTEGER) AS d FROM inv_listings WHERE status = 'aktiv' AND first_published_at IS NOT NULL", now),
  ]);
  const tied = { available: { known: 0, estimated: 0, unknown_items: 0 }, reserved: { known: 0, estimated: 0, unknown_items: 0 } };
  let items = 0;
  let withCost = 0;
  for (const s of stock) {
    items += s.n;
    if (s.kind === "unknown") tied[s.part].unknown_items += s.n;
    else {
      tied[s.part][s.kind] += s.ore;
      withCost += s.n;
    }
  }
  const base = sold?.base ?? 0;
  return {
    tied_ore: tied.available.known + tied.available.estimated + tied.reserved.known + tied.reserved.estimated,
    tied,
    cost_coverage: items ? Math.round((1000 * withCost) / items) / 10 : null,
    // null = otillräcklig historik (inget var annonserat i lagret för 30 dagar sedan).
    sold_30d: sold?.n ?? 0,
    sell_through_base: base,
    sell_through_30d: base ? Math.round((1000 * (sold?.n ?? 0)) / base) / 10 : null,
    stock_age_days: median(ages.map((a) => a.d)),
    listing_age_days: median(listingAges.map((a) => a.d)),
  };
}

async function history(db, body) {
  return { events: await all(db, "SELECT * FROM inventory_events WHERE item_id = ?1 ORDER BY id DESC LIMIT 100", String(body.item_id)) };
}

export async function enabled(db) {
  try {
    await db.prepare("SELECT 1 FROM inventory_items LIMIT 1").all();
    return true;
  } catch (err) {
    // Bara en tabell som saknas betyder "inte aktiverat". Ett tillfälligt databasfel ska synas som det är.
    if (/no such table/i.test(String(err?.message ?? err))) return false;
    throw err;
  }
}

const OPS = {
  receive, close_batch: closeBatch, void_item: voidItem, items, item_update: itemUpdate, move, locations, stocktake, link, unlink, listings,
  sale, order: (db, b) => orderView(db, int(b.order_id)), orders, pick, order_status: orderStatus, return: returnItems, return_check: returnCheck, refund,
  tasks, task_done: taskDone, solve_sale: solveSale, batch: batchView, batches, purchase_delete: purchaseDelete, relist_plan: relistPlan, dashboard, history,
  ...RECEIVE_OPS,
  ...LARGE_OPS,
};
export const INVENTORY_OPS = ["status", ...Object.keys(OPS)];

export async function inventory(db, body = {}, now = new Date().toISOString(), extra = {}) {
  if (body.op === "status") return { enabled: await enabled(db) };
  const fn = OPS[body.op] ?? extra[body.op];
  if (!fn) throw new Error(`Okänd lageråtgärd: ${body.op}`);
  if (!(await enabled(db))) throw new Error("Lagret är inte aktiverat än (migreringen 0022 är inte körd i databasen).");
  try {
    return await fn(db, body, now);
  } catch (err) {
    if (err instanceof Blocked) return { blocked: true, error: err.message, ...err.details };
    throw err;
  }
}
