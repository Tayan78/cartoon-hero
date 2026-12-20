// Mottagning i grupper: ett inköp packas upp och sorteras i sex lådor.
//
//   Premium / Standard  → A, ett exemplar (lager-ID) per säljenhet
//   Tillbehör           → B, ett exemplar per säljenhet
//   Reservdelar         → C, antal per artikel (räknade) eller oräknad påse
//   Utred               → väntande beslut, spärrat tills det bedömts
//   Kassation           → D, bara antal, inget säljbart saldo
//
// Låda, plats, kategori, klass och kanal är olika egenskaper: gruppen styr klass och
// fotoprioritet, inget annat. Kostnaden fördelas lika på A och B (heltalsören, stabil
// ordning). C får noll om inget belopp avsatts för reservdelar; D får ingen egen andel.
// Allt som skrivs vid en åtgärd skrivs i en batch (en transaktion), och varje åtgärd har
// en nyckel (ref / mottagnings-ID) så att ett omförsök efter nätfel ger samma resultat.
import { toOre } from "../../lib/inventory/alloc.js";
import { Blocked, all, allocTotalOre, batchCostOre, code, ensureLocation, event, int, itemId, liveReservation, nextBatchCode, one, reallocate, str } from "./inventory.js";

export const GROUPS = {
  premium: { label: "Premium", class: "A", order: 0 },
  standard: { label: "Standard", class: "A", order: 1 },
  tillbehor: { label: "Tillbehör", class: "B", order: 2 },
};
const GROUP_KEYS = Object.keys(GROUPS);
const MAX_ITEMS = 1000;
const MAX_DRAFT = 60_000;

export const normArticle = (v) => str(v, 80)?.toLowerCase().replace(/\s+/g, " ") ?? null;
// P-2026-042 → P042, det korta partinumret på lådor och påsar.
export const shortCode = (batchCode) => (batchCode ? `P${String(batchCode).split("-").pop()}` : null);

const count = (v) => Math.max(0, int(v) ?? 0);

// Insats av en minusrörelse som bara går igenom om saldot räcker: annars blir qty NULL,
// NOT NULL-villkoret stoppar hela batchen och inget annat i den skrivs heller.
const guardedOut = (db, m) =>
  db
    .prepare(
      `INSERT INTO inv_qty_moves (ref, at, purchase_id, kind, article, article_name, location, qty, bag_id, source, reason)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7,
         CASE WHEN (SELECT COALESCE(SUM(qty), 0) FROM inv_qty_moves WHERE purchase_id = ?3 AND kind = ?4 AND article IS ?5) >= ?8 THEN -?8 ELSE NULL END,
         ?9, ?10, ?11)`,
    )
    .bind(m.ref, m.at, m.purchase_id, m.kind, m.article ?? null, m.article_name ?? null, m.location ?? null, m.qty, m.bag_id ?? null, m.source, m.reason ?? null);

const moveIn = (db, m) =>
  db
    .prepare(
      `INSERT INTO inv_qty_moves (ref, at, purchase_id, kind, article, article_name, part_ref, condition, location, qty, bag_id, receipt_id, source, reason)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14)`,
    )
    .bind(m.ref, m.at, m.purchase_id, m.kind, m.article ?? null, m.article_name ?? null, m.part_ref ?? null, m.condition ?? null, m.location ?? null, m.qty, m.bag_id ?? null, m.receipt_id ?? null, m.source, m.reason ?? null);

function itemInsert(db, f, purchaseId, receiptId, now) {
  return db
    .prepare(
      `INSERT INTO inventory_items (id, seq, purchase_id, receipt_id, location, status, cost_ore, cost_source, grp, class, received_at, created_at, updated_at)
       VALUES (?1, ?2, ?3, ?4, ?5, 'i_lager', ?6, ?7, ?8, ?9, ?10, ?10, ?10)`,
    )
    .bind(f.id, f.seq, purchaseId, receiptId, f.location, f.cost_ore, f.cost_source, f.grp, GROUPS[f.grp].class, now);
}

async function nextSeq(db) {
  return ((await one(db, "SELECT COALESCE(MAX(seq), 0) AS m FROM inventory_items"))?.m ?? 0) + 1;
}

// Sammanfattning som aldrig visar en exakt totalsumma när en påse inte är räknad.
export function summarize(s) {
  const items = (s.premium ?? 0) + (s.standard ?? 0) + (s.tillbehor ?? 0) + (s.reused ?? 0);
  const parts = s.parts_qty ?? 0;
  const bags = s.bags ?? 0;
  const total = bags ? null : items + parts + (s.utred ?? 0) + (s.kassation ?? 0);
  const bits = [`${items} exemplar`];
  if (parts) bits.push(`${parts} räknade delar`);
  if (bags) bits.push(`${bags} oräknad${bags === 1 ? "" : "e"} påse${bags === 1 ? "" : "ar"}`);
  if (s.utred) bits.push(`${s.utred} att utreda`);
  if (s.kassation) bits.push(`${s.kassation} kasserade`);
  return { ...s, items, total, text: bits.join(", ") };
}

// ---------- underlag för mottagningsvyn ----------
async function receiveContext(db, body) {
  const p = await one(db, "SELECT * FROM purchases WHERE id = ?1", int(body.purchase_id));
  if (!p) throw new Error("Inköpet finns inte");
  const [reuse, locs, draft, receipts, articles] = await Promise.all([
    // Exemplar som annonsimporten redan skapat i inköpet och som inte sorterats i grupp.
    all(db, "SELECT id, title, image, model_number, location FROM inventory_items WHERE purchase_id = ?1 AND status = 'i_lager' AND grp IS NULL AND receipt_id LIKE 'APP-%' ORDER BY seq LIMIT 200", p.id),
    all(db, "SELECT location, MAX(updated_at) AS at FROM inventory_items WHERE location IS NOT NULL GROUP BY location ORDER BY at DESC LIMIT 8"),
    one(db, "SELECT * FROM inv_receipt_drafts WHERE purchase_id = ?1 ORDER BY updated_at DESC LIMIT 1", p.id),
    all(db, "SELECT id, received_at, count, summary FROM batch_receipts WHERE purchase_id = ?1 ORDER BY received_at", p.id),
    all(db, "SELECT article, MAX(article_name) AS name, COUNT(*) AS n FROM inv_qty_moves WHERE kind = 'del' AND article IS NOT NULL GROUP BY article ORDER BY n DESC LIMIT 200"),
  ]);
  return {
    purchase: { ...p, cost_ore: batchCostOre(p), short_code: shortCode(p.batch_code) },
    reuse,
    recent_locations: locs.map((l) => l.location),
    draft: draft ? { ...draft, data: JSON.parse(draft.data) } : null,
    receipts: receipts.map((r) => ({ ...r, summary: r.summary ? JSON.parse(r.summary) : null })),
    articles: articles.map((a) => a.name ?? a.article),
  };
}

// ---------- utkast ----------
// Ett utkast per inköp och mottagnings-ID. base_version skyddar mot att en äldre enhet
// skriver över en nyare version: då returneras serverns utkast som konflikt.
async function draftSave(db, body, now) {
  const receiptId = str(body.receipt_id, 60);
  const purchaseId = int(body.purchase_id);
  if (!receiptId || !purchaseId) throw new Error("Mottagnings-ID och inköp krävs");
  if (await one(db, "SELECT id FROM batch_receipts WHERE id = ?1", receiptId)) return { done: true };
  const data = JSON.stringify(body.data ?? {});
  if (data.length > MAX_DRAFT) throw new Error("Utkastet är för stort");
  const cur = await one(db, "SELECT * FROM inv_receipt_drafts WHERE receipt_id = ?1", receiptId);
  const base = int(body.base_version) ?? 0;
  if (cur && cur.version !== base) return { conflict: true, draft: { ...cur, data: JSON.parse(cur.data) } };
  const version = (cur?.version ?? 0) + 1;
  // Villkoret på versionen gör att två samtidiga sparningar inte båda går igenom.
  await db
    .prepare(
      `INSERT INTO inv_receipt_drafts (receipt_id, purchase_id, data, version, device, updated_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6)
       ON CONFLICT(receipt_id) DO UPDATE SET data = excluded.data, version = excluded.version, device = excluded.device, updated_at = excluded.updated_at
       WHERE inv_receipt_drafts.version = ?7`,
    )
    .bind(receiptId, purchaseId, data, version, str(body.device, 60), now, base)
    .run();
  const saved = await one(db, "SELECT * FROM inv_receipt_drafts WHERE receipt_id = ?1", receiptId);
  if (saved.version !== version) return { conflict: true, draft: { ...saved, data: JSON.parse(saved.data) } };
  return { version, updated_at: now };
}

async function draftDelete(db, body) {
  await db.prepare("DELETE FROM inv_receipt_drafts WHERE receipt_id = ?1").bind(str(body.receipt_id, 60)).run();
  return { deleted: true };
}

// ---------- bekräfta mottagning ----------
export async function receiveGroups(db, body, now) {
  const receiptId = str(body.receipt_id, 60);
  if (!receiptId) throw new Error("Mottagnings-ID saknas");
  const done = await one(db, "SELECT * FROM batch_receipts WHERE id = ?1", receiptId);
  if (done) return { ...(await receiptView(db, done)), repeated: true };
  const purchase = await one(db, "SELECT * FROM purchases WHERE id = ?1", int(body.purchase_id));
  if (!purchase) throw new Error("Inköpet finns inte");
  if (purchase.closed_at) throw new Error("Kostnadsfördelningen är slutförd för inköpet");

  const groups = body.groups ?? {};
  const defaultLoc = code(body.location);
  const newCounts = Object.fromEntries(GROUP_KEYS.map((g) => [g, count(groups[g]?.count)]));
  const reuseIn = (Array.isArray(body.reuse) ? body.reuse : []).slice(0, 200).filter((r) => r && GROUPS[r.grp]);
  const reuse = [];
  if (reuseIn.length) {
    const ids = reuseIn.map((r) => String(r.item_id));
    const rows = await all(db, `SELECT id, purchase_id, status, grp, location FROM inventory_items WHERE id IN (${ids.map((_, i) => `?${i + 1}`).join(", ")})`, ...ids);
    for (const r of reuseIn) {
      const it = rows.find((x) => x.id === String(r.item_id));
      if (!it || it.purchase_id !== purchase.id || it.status !== "i_lager") throw new Error(`${r.item_id} kan inte återanvändas i det här inköpet`);
      if (!it.grp) reuse.push({ ...it, grp: r.grp });
    }
  }
  const parts = (Array.isArray(body.parts) ? body.parts : [])
    .slice(0, 200)
    .map((l) => ({ article: normArticle(l.article), name: str(l.article, 80), part_ref: str(l.part_ref, 40), qty: count(l.qty), location: code(l.location) ?? code(groups.reservdelar?.location) ?? defaultLoc, condition: str(l.condition, 40) }))
    .filter((l) => l.qty > 0);
  if (parts.some((l) => !l.article)) throw new Error("Ange vad delarna är (t.ex. rött äpple)");
  const bags = Math.min(50, count(body.bags?.count));
  const utred = count(body.utred?.count);
  const kassation = count(body.kassation?.count);
  const newTotal = GROUP_KEYS.reduce((a, g) => a + newCounts[g], 0);
  if (newTotal > MAX_ITEMS) throw new Error(`Högst ${MAX_ITEMS} exemplar per mottagning`);
  if (!newTotal && !reuse.length && !parts.length && !bags && !utred && !kassation) throw new Error("Inget att ta emot – ange minst ett antal");

  if (body.parts_cost != null && body.parts_cost !== "") purchase.parts_cost_ore = toOre(body.parts_cost);
  purchase.cost_method = purchase.cost_method ?? "ab";
  const batchCode = purchase.batch_code ?? (await nextBatchCode(db, purchase, now));
  const short = shortCode(batchCode);
  allocTotalOre(purchase); // stoppar ett avsatt belopp som är större än totalen

  const start = await nextSeq(db);
  const fresh = [];
  for (const g of GROUP_KEYS) {
    const loc = code(groups[g]?.location) ?? defaultLoc;
    for (let i = 0; i < newCounts[g]; i++) fresh.push({ seq: start + fresh.length, id: itemId(start + fresh.length), grp: g, location: loc });
  }
  const alloc = await reallocate(db, purchase, fresh, now, "ny mottagning");
  const summary = summarize({
    ...newCounts,
    reused: reuse.length,
    parts_qty: parts.reduce((a, l) => a + l.qty, 0),
    parts_lines: parts.length,
    bags,
    utred,
    kassation,
    kassation_reason: str(body.kassation?.reason, 200),
    parts_cost_ore: purchase.parts_cost_ore ?? null,
  });

  const stmts = [
    db
      .prepare("INSERT INTO batch_receipts (id, purchase_id, received_at, count, location, note, summary, image) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)")
      .bind(receiptId, purchase.id, now, fresh.length, defaultLoc, str(body.note, 300), JSON.stringify(summary), str(body.image, 300)),
    db
      .prepare("UPDATE purchases SET batch_code = ?2, cost_method = ?3, parts_cost_ore = ?4, delivered_at = COALESCE(delivered_at, ?5) WHERE id = ?1")
      .bind(purchase.id, batchCode, purchase.cost_method, purchase.parts_cost_ore ?? null, body.delivered ? now : null),
    db.prepare("DELETE FROM inv_receipt_drafts WHERE receipt_id = ?1").bind(receiptId),
  ];
  const locs = new Set([defaultLoc, ...fresh.map((f) => f.location), ...parts.map((l) => l.location), code(body.bags?.location), code(body.utred?.location)].filter(Boolean));
  for (const l of locs) stmts.push(ensureLocation(db, l));
  for (const f of fresh) {
    const c = alloc.fresh.get(f.id);
    stmts.push(itemInsert(db, { ...f, ...c }, purchase.id, receiptId, now), event(db, now, { item_id: f.id, purchase_id: purchase.id, kind: "mottagen", new: f.location, reason: GROUPS[f.grp].label, ref: receiptId }));
  }
  for (const r of reuse) {
    stmts.push(
      db.prepare("UPDATE inventory_items SET grp = ?2, class = ?3, location = COALESCE(location, ?4), updated_at = ?5 WHERE id = ?1").bind(r.id, r.grp, GROUPS[r.grp].class, code(groups[r.grp]?.location) ?? defaultLoc, now),
      event(db, now, { item_id: r.id, purchase_id: purchase.id, kind: "ändrad", old: null, new: GROUPS[r.grp].label, reason: "återanvänt vid mottagning (skapat från annonsen)", ref: receiptId }),
    );
  }
  parts.forEach((l, i) =>
    stmts.push(moveIn(db, { ref: `${receiptId}:del:${i}`, at: now, purchase_id: purchase.id, kind: "del", article: l.article, article_name: l.name, part_ref: l.part_ref, condition: l.condition, location: l.location, qty: l.qty, receipt_id: receiptId, source: "mottagning" })),
  );
  if (utred) stmts.push(moveIn(db, { ref: `${receiptId}:utred`, at: now, purchase_id: purchase.id, kind: "utred", location: code(body.utred?.location) ?? defaultLoc, qty: utred, receipt_id: receiptId, source: "mottagning", reason: str(body.utred?.note, 200) }));
  if (kassation) stmts.push(moveIn(db, { ref: `${receiptId}:kassation`, at: now, purchase_id: purchase.id, kind: "kassation", qty: kassation, receipt_id: receiptId, source: "mottagning", reason: summary.kassation_reason ?? "vid uppackning" }));
  if (bags) {
    const have = (await one(db, "SELECT COUNT(*) AS n FROM inv_bags WHERE purchase_id = ?1", purchase.id)).n;
    for (let i = 0; i < bags; i++) {
      const id = `${short}-${have + i + 1}`;
      stmts.push(
        db
          .prepare("INSERT INTO inv_bags (id, purchase_id, receipt_id, location, note, status, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, ?5, 'oräknad', ?6, ?6)")
          .bind(id, purchase.id, receiptId, code(body.bags?.location) ?? code(groups.reservdelar?.location) ?? defaultLoc, str(body.bags?.note, 200), now),
        event(db, now, { purchase_id: purchase.id, kind: "påse", new: "oräknad", reason: `påse ${id}`, ref: id }),
      );
    }
  }
  stmts.push(...alloc.stmts);
  try {
    await db.batch(stmts);
  } catch (err) {
    // Samma bekräftelse skickad två gånger samtidigt: den andra ger den förstas resultat.
    const again = await one(db, "SELECT * FROM batch_receipts WHERE id = ?1", receiptId);
    if (again) return { ...(await receiptView(db, again)), repeated: true };
    throw err;
  }
  return { ...(await receiptView(db, await one(db, "SELECT * FROM batch_receipts WHERE id = ?1", receiptId))), affected_sold: alloc.affected };
}

async function receiptView(db, r) {
  const p = await one(db, "SELECT * FROM purchases WHERE id = ?1", r.purchase_id);
  const items = await all(db, "SELECT id, grp, cost_ore, cost_source, location FROM inventory_items WHERE receipt_id = ?1 ORDER BY seq", r.id);
  const bags = await all(db, "SELECT id, location FROM inv_bags WHERE receipt_id = ?1 ORDER BY id", r.id);
  return {
    receipt_id: r.id,
    purchase_id: p.id,
    batch_code: p.batch_code,
    short_code: shortCode(p.batch_code),
    created: items.map((i) => i.id),
    items,
    bags,
    summary: r.summary ? JSON.parse(r.summary) : null,
    cost_total_ore: batchCostOre(p),
    preliminary: !p.closed_at,
    delivered: Boolean(p.delivered_at),
  };
}

// Allt levererat: leveransen är komplett (Utred kan återstå, kostnaden kan vara preliminär).
async function delivered(db, body, now) {
  const p = await one(db, "SELECT * FROM purchases WHERE id = ?1", int(body.purchase_id));
  if (!p) throw new Error("Inköpet finns inte");
  if (!p.delivered_at) await db.batch([db.prepare("UPDATE purchases SET delivered_at = ?2 WHERE id = ?1").bind(p.id, now), event(db, now, { purchase_id: p.id, kind: "leverans", new: "allt levererat" })]);
  return { purchase_id: p.id, delivered_at: p.delivered_at ?? now };
}

// Belopp som avsätts för reservdelar före fördelningen (t.ex. betalat särskilt för dem).
async function partsCost(db, body, now) {
  const p = await one(db, "SELECT * FROM purchases WHERE id = ?1", int(body.purchase_id));
  if (!p) throw new Error("Inköpet finns inte");
  if (p.closed_at) throw new Error("Kostnadsfördelningen är slutförd för inköpet");
  const old = p.parts_cost_ore ?? null;
  p.parts_cost_ore = body.parts_cost == null || body.parts_cost === "" ? null : toOre(body.parts_cost);
  p.cost_method = p.cost_method ?? "ab";
  const alloc = await reallocate(db, p, [], now, "belopp för reservdelar ändrat");
  await db.batch([
    db.prepare("UPDATE purchases SET parts_cost_ore = ?2, cost_method = ?3 WHERE id = ?1").bind(p.id, p.parts_cost_ore, p.cost_method),
    event(db, now, { purchase_id: p.id, kind: "kostnad", old, new: p.parts_cost_ore, reason: "belopp för reservdelar" }),
    ...alloc.stmts,
  ]);
  return { purchase_id: p.id, parts_cost_ore: p.parts_cost_ore, affected_sold: alloc.affected };
}

// ---------- påsar ----------
// Sortera fram delar ur en påse: registreras som sortering inom samma parti.
async function bagSort(db, body, now) {
  const bag = await one(db, "SELECT * FROM inv_bags WHERE id = ?1", str(body.bag_id, 30));
  if (!bag) throw new Error("Påsen finns inte");
  const ref = str(body.ref, 80);
  if (!ref) throw new Error("Åtgärds-ID saknas");
  if (await one(db, "SELECT id FROM inv_qty_moves WHERE ref LIKE ?1 LIMIT 1", `${ref}:%`)) return { bag_id: bag.id, repeated: true, ...(await bagView(db, bag.id)) };
  if (bag.status !== "oräknad") throw new Blocked(`Påsen ${bag.id} är ${bag.status} – inget mer kan tas ur den`, {});
  const lines = (Array.isArray(body.lines) ? body.lines : []).slice(0, 100).map((l) => ({ article: normArticle(l.article), name: str(l.article, 80), part_ref: str(l.part_ref, 40), qty: count(l.qty), location: code(l.location) ?? bag.location, condition: str(l.condition, 40) })).filter((l) => l.qty > 0);
  if (!lines.length) throw new Error("Ange minst en del och ett antal");
  if (lines.some((l) => !l.article)) throw new Error("Ange vad delarna är");
  const stmts = lines.flatMap((l, i) => [
    moveIn(db, { ref: `${ref}:${i}`, at: now, purchase_id: bag.purchase_id, kind: "del", article: l.article, article_name: l.name, part_ref: l.part_ref, condition: l.condition, location: l.location, qty: l.qty, bag_id: bag.id, source: "sortering", reason: `ur påse ${bag.id}` }),
    event(db, now, { purchase_id: bag.purchase_id, kind: "sortering", new: `${l.qty} ${l.name}`, reason: `ur påse ${bag.id}`, ref: bag.id }),
  ]);
  for (const l of new Set(lines.map((x) => x.location).filter(Boolean))) stmts.push(ensureLocation(db, l));
  stmts.push(db.prepare("UPDATE inv_bags SET updated_at = ?2 WHERE id = ?1").bind(bag.id, now));
  try {
    await db.batch(stmts);
  } catch (err) {
    if (await one(db, "SELECT id FROM inv_qty_moves WHERE ref LIKE ?1 LIMIT 1", `${ref}:%`)) return { bag_id: bag.id, repeated: true, ...(await bagView(db, bag.id)) };
    throw err;
  }
  return { bag_id: bag.id, ...(await bagView(db, bag.id)) };
}

// Påsen är tom, eller hela restpåsen såld: inget mer kan sorteras ur den.
async function bagStatus(db, body, now) {
  const bag = await one(db, "SELECT * FROM inv_bags WHERE id = ?1", str(body.bag_id, 30));
  if (!bag) throw new Error("Påsen finns inte");
  const to = String(body.status ?? "");
  if (!["tom", "såld"].includes(to)) throw new Error("Status måste vara tom eller såld");
  if (bag.status === to) return { bag_id: bag.id, status: to, repeated: true };
  if (bag.status !== "oräknad") throw new Blocked(`Påsen ${bag.id} är redan ${bag.status}`, {});
  await db.batch([
    db.prepare("UPDATE inv_bags SET status = ?2, updated_at = ?3 WHERE id = ?1 AND status = 'oräknad'").bind(bag.id, to, now),
    event(db, now, { purchase_id: bag.purchase_id, kind: "påse", old: bag.status, new: to, reason: to === "såld" ? "hela restpåsen såld" : "påsen är tom", ref: bag.id }),
  ]);
  return { bag_id: bag.id, status: to };
}

async function bagView(db, bagId) {
  const bag = await one(db, "SELECT b.*, p.batch_code FROM inv_bags b LEFT JOIN purchases p ON p.id = b.purchase_id WHERE b.id = ?1", bagId);
  const sorted = await all(db, "SELECT article, MAX(article_name) AS name, SUM(qty) AS qty FROM inv_qty_moves WHERE bag_id = ?1 AND kind = 'del' GROUP BY article ORDER BY name", bagId);
  return { bag, sorted };
}

// ---------- utred ----------
// Ett utrett objekt blir A/B (nytt exemplar), C eller D utan ny inleverans. Kostnaden
// fördelas om med historik; sålda exemplar som påverkas visas.
async function resolveUtred(db, body, now) {
  const p = await one(db, "SELECT * FROM purchases WHERE id = ?1", int(body.purchase_id));
  if (!p) throw new Error("Inköpet finns inte");
  const ref = str(body.ref, 80);
  if (!ref) throw new Error("Åtgärds-ID saknas");
  const to = String(body.to ?? "");
  if (!GROUPS[to] && !["del", "kassation"].includes(to)) throw new Error("Välj premium, standard, tillbehör, reservdel eller kassation");
  const qty = Math.max(1, count(body.qty) || 1);
  const prior = await one(db, "SELECT * FROM inv_qty_moves WHERE ref = ?1", ref);
  if (prior) return { repeated: true, ...(await resolvedView(db, p.id, ref)) };
  const loc = code(body.location);
  const stmts = [guardedOut(db, { ref, at: now, purchase_id: p.id, kind: "utred", qty, source: "beslut", reason: `utredd → ${GROUPS[to]?.label ?? to}` })];
  let alloc = null;
  let fresh = [];
  const before = (await one(db, "SELECT cost_ore FROM inventory_items WHERE purchase_id = ?1 AND status <> 'borta' ORDER BY seq LIMIT 1", p.id))?.cost_ore ?? null;
  if (GROUPS[to]) {
    const start = await nextSeq(db);
    fresh = Array.from({ length: qty }, (_, i) => ({ seq: start + i, id: itemId(start + i), grp: to, location: loc }));
    alloc = await reallocate(db, p, fresh, now, `utredd figur blev ${GROUPS[to].label.toLowerCase()}`);
    for (const f of fresh) stmts.push(itemInsert(db, { ...f, ...alloc.fresh.get(f.id) }, p.id, ref, now), event(db, now, { item_id: f.id, purchase_id: p.id, kind: "mottagen", new: loc, reason: `utredd → ${GROUPS[to].label}`, ref }));
    stmts.push(...alloc.stmts);
  } else if (to === "del") {
    const article = normArticle(body.article);
    if (!article) throw new Error("Ange vad delen är");
    stmts.push(moveIn(db, { ref: `${ref}:in`, at: now, purchase_id: p.id, kind: "del", article, article_name: str(body.article, 80), location: loc, qty, source: "beslut", reason: "utredd → reservdel" }));
  } else {
    stmts.push(moveIn(db, { ref: `${ref}:in`, at: now, purchase_id: p.id, kind: "kassation", qty, source: "beslut", reason: str(body.reason, 200) ?? "utredd → kassation" }));
  }
  if (loc) stmts.push(ensureLocation(db, loc));
  stmts.push(event(db, now, { purchase_id: p.id, kind: "utred", old: "utred", new: GROUPS[to]?.label ?? to, reason: `${qty} st`, ref }));
  try {
    await db.batch(stmts);
  } catch (err) {
    if (await one(db, "SELECT id FROM inv_qty_moves WHERE ref = ?1", ref)) return { repeated: true, ...(await resolvedView(db, p.id, ref)) };
    if (/NOT NULL/i.test(err.message)) throw new Blocked("Det finns inte så många kvar att utreda i inköpet", {});
    throw err;
  }
  const after = fresh.length ? alloc.fresh.get(fresh[0].id)?.cost_ore ?? null : before;
  return { ...(await resolvedView(db, p.id, ref)), cost_before_ore: before, cost_after_ore: after, affected_sold: alloc?.affected ?? [] };
}

async function resolvedView(db, purchaseId, ref) {
  const created = (await all(db, "SELECT id FROM inventory_items WHERE receipt_id = ?1 ORDER BY seq", ref)).map((r) => r.id);
  const left = (await one(db, "SELECT COALESCE(SUM(qty), 0) AS n FROM inv_qty_moves WHERE purchase_id = ?1 AND kind = 'utred'", purchaseId)).n;
  return { purchase_id: purchaseId, created, utred_left: left };
}

// ---------- uttag av reservdelar ----------
// FIFO per inköpsparti: äldsta partiets saldo först. Varje partis uttag skrivs med
// saldovillkor, så två enheter aldrig kan ta samma delar och saldot aldrig blir negativt.
async function partsOut(db, body, now) {
  const article = normArticle(body.article);
  const qty = count(body.qty);
  const ref = str(body.ref, 80);
  if (!article || !qty || !ref) throw new Error("Ange del, antal och åtgärds-ID");
  const prior = await all(db, "SELECT purchase_id, -qty AS qty FROM inv_qty_moves WHERE ref LIKE ?1", `${ref}:%`);
  if (prior.length) return { repeated: true, taken: prior };
  const balances = await all(
    db,
    `SELECT m.purchase_id, SUM(m.qty) AS qty FROM inv_qty_moves m LEFT JOIN purchases p ON p.id = m.purchase_id
     WHERE m.kind = 'del' AND m.article = ?1 ${int(body.purchase_id) ? "AND m.purchase_id = ?2" : ""}
     GROUP BY m.purchase_id HAVING SUM(m.qty) > 0 ORDER BY COALESCE(p.bought_at, p.created_at), m.purchase_id`,
    article,
    ...(int(body.purchase_id) ? [int(body.purchase_id)] : []),
  );
  const have = balances.reduce((a, b) => a + b.qty, 0);
  if (have < qty) throw new Blocked(`Bara ${have} ${article} i lager`, { have });
  let left = qty;
  const taken = [];
  for (const b of balances) {
    if (!left) break;
    const n = Math.min(left, b.qty);
    taken.push({ purchase_id: b.purchase_id, qty: n });
    left -= n;
  }
  const stmts = taken.map((t, i) => guardedOut(db, { ref: `${ref}:${i}`, at: now, purchase_id: t.purchase_id, kind: "del", article, location: code(body.location), qty: t.qty, source: "uttag", reason: str(body.reason, 200) ?? "uttag" }));
  try {
    await db.batch(stmts);
  } catch (err) {
    if (await one(db, "SELECT id FROM inv_qty_moves WHERE ref LIKE ?1 LIMIT 1", `${ref}:%`)) return { repeated: true, taken };
    if (/NOT NULL/i.test(err.message)) throw new Blocked("Saldot ändrades under tiden – försök igen", {});
    throw err;
  }
  return { taken };
}

// ---------- reservdelar och påsar i lagret ----------
async function parts(db, body) {
  const q = normArticle(body.q);
  const rows = await all(
    db,
    `SELECT m.article, MAX(m.article_name) AS name, m.location, m.condition, m.purchase_id, p.batch_code, SUM(m.qty) AS qty
     FROM inv_qty_moves m LEFT JOIN purchases p ON p.id = m.purchase_id
     WHERE m.kind = 'del' ${q ? "AND m.article LIKE ?1" : ""}
     GROUP BY m.article, m.location, m.condition, m.purchase_id HAVING SUM(m.qty) <> 0
     ORDER BY m.article, m.location LIMIT 2000`,
    ...(q ? [`%${q}%`] : []),
  );
  const byKey = new Map();
  for (const r of rows) {
    const k = `${r.article}|${r.location ?? ""}|${r.condition ?? ""}`;
    const a = byKey.get(k) ?? { article: r.article, name: r.name, location: r.location, condition: r.condition, qty: 0, origins: [] };
    a.qty += r.qty;
    a.origins.push({ purchase_id: r.purchase_id, batch_code: r.batch_code, short_code: shortCode(r.batch_code), qty: r.qty });
    byKey.set(k, a);
  }
  const [bags, utred] = await Promise.all([
    all(db, "SELECT b.*, p.batch_code, p.title FROM inv_bags b LEFT JOIN purchases p ON p.id = b.purchase_id ORDER BY b.status = 'oräknad' DESC, b.created_at DESC LIMIT 300"),
    all(db, "SELECT m.purchase_id, p.batch_code, p.title, SUM(m.qty) AS qty FROM inv_qty_moves m LEFT JOIN purchases p ON p.id = m.purchase_id WHERE m.kind = 'utred' GROUP BY m.purchase_id HAVING SUM(m.qty) > 0"),
  ]);
  return { parts: [...byKey.values()], bags: bags.map((b) => ({ ...b, short_code: shortCode(b.batch_code) })), utred };
}

// ---------- endast kassation ----------
// Ett inköp där allt kasserades: kostnaden ligger ofördelad tills du uttryckligen beslutar
// att den är en förlust.
async function decideLoss(db, body, now) {
  const p = await one(db, "SELECT * FROM purchases WHERE id = ?1", int(body.purchase_id));
  if (!p) throw new Error("Inköpet finns inte");
  const x = await purchaseClasses(db, p);
  if (x.items || x.parts_qty > 0 || x.bags_open || x.utred) throw new Error("Inköpet har säljbart innehåll – kostnaden fördelas på det i stället");
  if (!p.loss_decided_at) await db.batch([db.prepare("UPDATE purchases SET loss_decided_at = ?2 WHERE id = ?1").bind(p.id, now), event(db, now, { purchase_id: p.id, kind: "kostnad", new: "förlust", reason: "beslut: hela kostnaden är förlust (allt kasserat)" })]);
  return { purchase_id: p.id, loss_decided_at: p.loss_decided_at ?? now, loss_ore: batchCostOre(p) };
}

// Partiets innehåll per klass och vart kostnaden tagit vägen. Hela kostnaden ska gå att
// stämma av: på A/B-exemplaren, avsatt för C, eller ofördelad (med vad som saknas).
export async function purchaseClasses(db, p) {
  const [items, moves, bags] = await Promise.all([
    all(db, "SELECT COALESCE(grp, 'äldre') AS grp, COUNT(*) AS n, COALESCE(SUM(cost_ore), 0) AS cost FROM inventory_items WHERE purchase_id = ?1 AND status <> 'borta' GROUP BY 1", p.id),
    all(db, "SELECT kind, SUM(qty) AS qty, SUM(CASE WHEN qty > 0 THEN qty ELSE 0 END) AS qty_in FROM inv_qty_moves WHERE purchase_id = ?1 GROUP BY kind", p.id),
    all(db, "SELECT status, COUNT(*) AS n FROM inv_bags WHERE purchase_id = ?1 GROUP BY status", p.id),
  ]);
  const by = Object.fromEntries(items.map((r) => [r.grp, r]));
  const mv = Object.fromEntries(moves.map((r) => [r.kind, r]));
  const n = items.reduce((a, r) => a + r.n, 0);
  const onItems = items.reduce((a, r) => a + r.cost, 0);
  const total = batchCostOre(p);
  const bagsOpen = bags.find((b) => b.status === "oräknad")?.n ?? 0;
  const partsQty = mv.del?.qty ?? 0;
  const partsIn = mv.del?.qty_in ?? 0;
  // C bär det avsatta beloppet; utan exemplar (rent reservdelsinköp) bär C hela kostnaden.
  const cOre = total == null ? null : n ? Number(p.parts_cost_ore) || 0 : partsIn || bagsOpen || bags.length ? total : 0;
  const unallocated = total == null ? null : Math.max(0, total - onItems - (cOre ?? 0));
  return {
    groups: Object.fromEntries([...GROUP_KEYS, "äldre"].map((g) => [g, by[g]?.n ?? 0])),
    items: n,
    parts_qty: partsQty,
    parts_in: partsIn,
    bags_open: bagsOpen,
    bags: bags.reduce((a, b) => a + b.n, 0),
    utred: mv.utred?.qty ?? 0,
    kassation: mv.kassation?.qty ?? 0,
    cost: {
      total_ore: total,
      method: p.cost_method === "ab" ? "lika på A och B" : "jämnt på alla exemplar",
      on_items_ore: onItems,
      parts_ore: cOre,
      unallocated_ore: unallocated,
      loss_decided: Boolean(p.loss_decided_at),
      note:
        total == null
          ? "inköpskostnaden saknas"
          : unallocated && !n && !partsIn && !bags.length
            ? p.loss_decided_at
              ? "allt kasserat – beslutad förlust"
              : "allt kasserat – kräver beslut om förlust"
            : unallocated
              ? "ofördelat tills exemplaren tagits emot"
              : null,
    },
  };
}

// ---------- fotokö ----------
// Nästa ofotograferade exemplar: premium först, sedan övrigt säljbart, inom valt parti,
// grupp och plats.
async function photoQueue(db, body) {
  const where = ["i.status = 'i_lager'", "i.image IS NULL", "NOT EXISTS (SELECT 1 FROM inv_reservations r WHERE r.item_id = i.id AND r.released_at IS NULL)"];
  const args = [];
  if (int(body.purchase_id)) where.push(`i.purchase_id = ?${args.push(int(body.purchase_id))}`);
  if (GROUPS[body.grp]) where.push(`i.grp = ?${args.push(body.grp)}`);
  if (code(body.location)) where.push(`i.location = ?${args.push(code(body.location))}`);
  if (body.skip) where.push(`i.id <> ?${args.push(String(body.skip))}`);
  const cond = where.join(" AND ");
  const [next, left] = await Promise.all([
    one(
      db,
      `SELECT i.id, i.title, i.grp, i.location, i.purchase_id, p.batch_code FROM inventory_items i LEFT JOIN purchases p ON p.id = i.purchase_id WHERE ${cond}
       ORDER BY CASE i.grp WHEN 'premium' THEN 0 WHEN 'standard' THEN 1 WHEN 'tillbehor' THEN 2 ELSE 3 END, i.seq LIMIT 1`,
      ...args,
    ),
    all(db, `SELECT COALESCE(i.grp, 'äldre') AS grp, COUNT(*) AS n FROM inventory_items i WHERE ${cond} GROUP BY 1`, ...args),
  ]);
  return { next: next ? { ...next, short_code: shortCode(next.batch_code) } : null, left: Object.fromEntries(left.map((r) => [r.grp, r.n])), total_left: left.reduce((a, r) => a + r.n, 0) };
}

// Översiktsfoto vid mottagning: sparas för sig, aldrig bland annonsbilderna.
export async function receiptPhoto(db, body, now, putImage) {
  const ref = str(body.receipt_id, 60);
  if (!ref || !/^[\w-]+$/.test(ref)) throw new Error("Mottagnings-ID saknas");
  const key = `inv/receipts/${ref}-${Date.parse(now).toString(36)}.jpg`;
  const stored = await putImage(key, body.image);
  return { image: `${String(body.image_base ?? "").replace(/\/$/, "")}/${stored}` };
}

// Ändra grupp för ett mottaget exemplar (A ↔ B), utan att totalen ändras.
async function setGroup(db, body, now) {
  const it = await one(db, "SELECT * FROM inventory_items WHERE id = ?1", str(body.item_id, 20));
  if (!it) throw new Error("Exemplaret finns inte");
  if (!GROUPS[body.grp]) throw new Error("Okänd grupp");
  if ((await liveReservation(db, [it.id])).size && GROUPS[body.grp].class !== (it.class ?? "A")) throw new Error("Exemplaret är reserverat i en order");
  if (it.grp === body.grp) return { item_id: it.id, grp: it.grp };
  await db.batch([
    db.prepare("UPDATE inventory_items SET grp = ?2, class = ?3, updated_at = ?4 WHERE id = ?1").bind(it.id, body.grp, GROUPS[body.grp].class, now),
    event(db, now, { item_id: it.id, purchase_id: it.purchase_id, kind: "ändrad", old: it.grp ? GROUPS[it.grp]?.label : null, new: GROUPS[body.grp].label, reason: "ny grupp" }),
  ]);
  return { item_id: it.id, grp: body.grp };
}

export const RECEIVE_OPS = {
  receive_context: receiveContext,
  receive_draft_save: draftSave,
  receive_draft_delete: draftDelete,
  receive_groups: receiveGroups,
  delivered,
  parts_cost: partsCost,
  bag_sort: bagSort,
  bag_status: bagStatus,
  bag: (db, b) => bagView(db, str(b.bag_id, 30)),
  resolve_utred: resolveUtred,
  parts_out: partsOut,
  parts,
  decide_loss: decideLoss,
  photo_queue: photoQueue,
  set_group: setGroup,
};
