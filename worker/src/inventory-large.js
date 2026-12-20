// Stall, byggnader och fordon (P1).
//
// Ett stall eller fordon är ett exemplar med eget lager-ID och parti. Hyllplats och
// översiktsfoto är valfria, och okänd modell och kompletthet är tillåtet. Allt börjar som
// Ej kontrollerat och väntar i en egen arbetskö (kontroll, saknade delar, komplettering)
// utan att blockera fotografering av övriga exemplar; först när genomgången är klar
// kommer det in i fotokön.
//
// Ekonomi: "med i budkalkylen" (calc_status) och hur kostnaden fördelas (alloc_rule) hålls
// isär. Lika andel är befintlig metod; en oklar regel gör partiets fördelning preliminär.
// Ingående lager utan ursprung får okänd kostnad (saknas), aldrig noll kr. Stängda partier
// tar inte emot nya stall i efterhand.
//
// Monterade reservdelar tas ur saldot med saldovillkor och en åtgärdsnyckel, så att samma
// del aldrig räknas både som lös och monterad och aldrig tas två gånger.
import { splitEven } from "../../lib/inventory/alloc.js";
import { Blocked, all, allocTotalOre, code, ensureLocation, event, int, itemId, nextBatchCode, one, reallocate, str } from "./inventory.js";
import { OPENING_BATCH } from "./inventory-import.js";
import { LARGE, CALC, guardedOut, itemInsert, largeEntry, nextSeq, normArticle, shortCode } from "./inventory-receive.js";

export const CHECK = { ej_kontrollerat: "Ej kontrollerat", saknar_delar: "Saknar delar", klar: "Klar" };

const parseMissing = (v) => {
  try {
    const a = JSON.parse(v || "[]");
    return Array.isArray(a) ? a : [];
  } catch {
    return [];
  }
};
const cleanMissing = (list) =>
  (Array.isArray(list) ? list : [])
    .slice(0, 50)
    .map((m) => ({ article: normArticle(m.article ?? m.name), name: str(m.name ?? m.article, 80), qty: Math.max(0, int(m.qty) ?? 1) }))
    .filter((m) => m.article && m.qty > 0);

function split(total, n) {
  if (total == null || !n) return null;
  const s = splitEven(total, n);
  return { n, min_ore: Math.min(...s), max_ore: Math.max(...s) };
}

// Hur fördelningen påverkas om nya exemplar läggs till, visas före bekräftelse.
// add = antal nya exemplar totalt (vanliga + stall/fordon), unclear = antal av dem vars
// regel är oklar (inte med i budkalkylen eller okänt).
export async function allocPreview(db, body) {
  const p = await one(db, "SELECT * FROM purchases WHERE id = ?1", int(body.purchase_id));
  if (!p) throw new Error("Inköpet finns inte");
  const add = Math.max(0, int(body.add) ?? 0);
  const addUnclear = Math.min(add, Math.max(0, int(body.unclear) ?? 0));
  const cur = await one(db, "SELECT COUNT(*) AS n, SUM(CASE WHEN alloc_rule = 'oklar' THEN 1 ELSE 0 END) AS unclear FROM inventory_items WHERE purchase_id = ?1 AND status <> 'borta'", p.id);
  if (body.parts_cost != null && body.parts_cost !== "") p.parts_cost_ore = Math.round(Number(body.parts_cost) * 100);
  const total = allocTotalOre(p);
  const unclear = (cur.unclear ?? 0) + addUnclear;
  return {
    purchase_id: p.id,
    total_ore: total,
    before: split(total, cur.n),
    after: split(total, cur.n + add),
    unknown_cost: total == null,
    preliminary: total != null && (!p.closed_at || unclear > 0),
    reason: total == null ? "inköpskostnaden saknas – kostnaden blir okänd, inte noll" : unclear ? `${unclear} stall/fordon utan fastställd fördelning – fördelningen markeras preliminär` : !p.closed_at ? "preliminär tills kostnadsfördelningen slutförs" : null,
  };
}

async function openingPurchase(db, now) {
  return (
    (await one(db, "SELECT * FROM purchases WHERE batch_code = ?1", OPENING_BATCH)) ??
    (await one(db, "INSERT INTO purchases (created_at, bought_at, source, title, status, legacy, batch_code, note) VALUES (?1, NULL, 'gammalt', 'Ingående lager 2026', 'öppen', 1, ?2, 'Okänd historik från importen') RETURNING *", now, OPENING_BATCH))
  );
}

// Registrera ett stall eller fordon utanför en mottagning: i ett öppet parti eller som
// ingående lager med okänd kostnad (opening). Nyckeln (ref) gör omförsök ofarliga.
async function largeRegister(db, body, now) {
  const ref = str(body.ref, 60);
  if (!ref) throw new Error("Åtgärds-ID saknas");
  const done = await one(db, "SELECT id FROM inventory_items WHERE receipt_id = ?1 LIMIT 1", ref);
  if (done) return { ...(await largeView(db, done.id)), repeated: true };
  const entry = largeEntry(body);
  if (!entry) throw new Error("Välj Stall och byggnader eller Fordon");
  const opening = body.opening === true;
  const p = opening ? await openingPurchase(db, now) : await one(db, "SELECT * FROM purchases WHERE id = ?1", int(body.purchase_id));
  if (!p) throw new Error("Inköpet finns inte");
  if (p.closed_at) throw new Error("Kostnadsfördelningen är slutförd för partiet – gamla partier ändras inte i efterhand. Registrera som ingående lager i stället.");
  if (opening) Object.assign(entry, { calc_status: null, alloc_rule: "saknas" });
  const seq = await nextSeq(db);
  const fresh = { ...entry, seq, id: itemId(seq) };
  const alloc = await reallocate(db, p, [fresh], now, `${LARGE[entry.grp].label.toLowerCase()} tillagt`);
  const c = alloc.fresh.get(fresh.id);
  const stmts = [
    db.prepare("INSERT OR IGNORE INTO batch_receipts (id, purchase_id, received_at, count, location, note, summary) VALUES (?1, ?2, ?3, 1, ?4, ?5, ?6)").bind(ref, p.id, now, entry.location, entry.note, JSON.stringify({ [entry.grp]: 1, items: 1, text: `1 ${LARGE[entry.grp].label.toLowerCase()}` })),
    itemInsert(db, { ...fresh, ...c }, p.id, ref, now),
    event(db, now, { item_id: fresh.id, purchase_id: p.id, kind: "mottagen", new: entry.location, reason: opening ? `${LARGE[entry.grp].label}, ingående lager (okänd kostnad)` : LARGE[entry.grp].label, ref }),
    ...alloc.stmts,
  ];
  if (entry.location) stmts.push(ensureLocation(db, entry.location));
  if (!p.batch_code) stmts.push(db.prepare("UPDATE purchases SET batch_code = COALESCE(batch_code, ?2) WHERE id = ?1").bind(p.id, await nextBatchCode(db, p, now)));
  try {
    await db.batch(stmts);
  } catch (err) {
    const again = await one(db, "SELECT id FROM inventory_items WHERE receipt_id = ?1 LIMIT 1", ref);
    if (again) return { ...(await largeView(db, again.id)), repeated: true };
    throw err;
  }
  return { ...(await largeView(db, fresh.id)), affected_sold: alloc.affected };
}

const LARGE_SQL = `SELECT i.id, i.grp, i.title, i.model_number, i.location, i.image, i.status, i.check_status, i.completeness, i.missing, i.note,
    i.calc_status, i.alloc_rule, i.cost_ore, i.cost_source, i.purchase_id, i.received_at, p.batch_code, p.title AS purchase_title
  FROM inventory_items i LEFT JOIN purchases p ON p.id = i.purchase_id`;

async function withMounts(db, rows) {
  if (!rows.length) return [];
  const ids = rows.map((r) => r.id);
  const mounts = await all(db, `SELECT item_id, article, MAX(article_name) AS name, -SUM(qty) AS qty FROM inv_qty_moves WHERE item_id IN (${ids.map((_, i) => `?${i + 1}`).join(", ")}) GROUP BY item_id, article`, ...ids);
  return rows.map((r) => ({
    ...r,
    label: LARGE[r.grp]?.label ?? r.grp,
    short_code: shortCode(r.batch_code),
    opening: r.batch_code === OPENING_BATCH,
    missing: parseMissing(r.missing),
    mounted: mounts.filter((m) => m.item_id === r.id).map(({ item_id, ...m }) => m),
  }));
}

async function largeView(db, id) {
  const [it] = await withMounts(db, await all(db, `${LARGE_SQL} WHERE i.id = ?1`, id));
  if (!it) throw new Error("Exemplaret finns inte");
  return { item: it };
}

// Arbetskön: allt som är kvar i lager, i ordningen kontroll → saknade delar → klara.
async function largeQueue(db) {
  const rows = await withMounts(db, await all(db, `${LARGE_SQL} WHERE i.check_status IS NOT NULL AND i.status = 'i_lager' ORDER BY CASE i.check_status WHEN 'ej_kontrollerat' THEN 0 WHEN 'saknar_delar' THEN 1 ELSE 2 END, i.seq LIMIT 500`));
  const by = (k) => rows.filter((r) => r.check_status === k).length;
  return { items: rows, counts: { ej_kontrollerat: by("ej_kontrollerat"), saknar_delar: by("saknar_delar"), klar: by("klar"), unclear: rows.filter((r) => r.alloc_rule === "oklar").length } };
}

async function largeItem(db, id) {
  const it = await one(db, "SELECT * FROM inventory_items WHERE id = ?1", str(id, 20));
  if (!it || !it.check_status) throw new Error("Stallet eller fordonet finns inte");
  return it;
}

// Genomgång: status, modell, kompletthet, plats, historik och saknade delar.
async function largeUpdate(db, body, now) {
  const it = await largeItem(db, body.item_id);
  const set = {};
  if (body.check_status !== undefined) {
    if (!CHECK[body.check_status]) throw new Error("Okänd status");
    set.check_status = body.check_status;
  }
  for (const [k, n] of [["title", 120], ["completeness", 200], ["note", 300]]) if (body[k] !== undefined) set[k] = str(body[k], n);
  if (body.model_number !== undefined) set.model_number = str(body.model_number, 20);
  if (body.location !== undefined) set.location = code(body.location);
  if (body.calc_status !== undefined) {
    if (body.calc_status !== null && !CALC[body.calc_status]) throw new Error("Okänt val för budkalkylen");
    set.calc_status = body.calc_status;
  }
  if (body.missing !== undefined) set.missing = JSON.stringify(cleanMissing(body.missing));
  const missing = set.missing !== undefined ? JSON.parse(set.missing) : parseMissing(it.missing);
  const status = set.check_status ?? it.check_status;
  if (status === "klar" && missing.length) throw new Blocked("Saknade delar finns kvar – montera dem eller ta bort dem ur listan först", { missing });
  const keys = Object.keys(set).filter((k) => (set[k] ?? null) !== (it[k] ?? null));
  if (!keys.length) return largeView(db, it.id);
  const stmts = [db.prepare(`UPDATE inventory_items SET ${keys.map((k, i) => `${k} = ?${i + 2}`).join(", ")}, updated_at = ?${keys.length + 2} WHERE id = ?1`).bind(it.id, ...keys.map((k) => set[k]), now)];
  if (set.location) stmts.push(ensureLocation(db, set.location));
  if (keys.includes("check_status")) stmts.push(event(db, now, { item_id: it.id, purchase_id: it.purchase_id, kind: "ändrad", old: CHECK[it.check_status], new: CHECK[status], reason: "genomgång" }));
  if (keys.includes("location")) stmts.push(event(db, now, { item_id: it.id, purchase_id: it.purchase_id, kind: "flytt", old: it.location, new: set.location, reason: "genomgång" }));
  await db.batch(stmts);
  return largeView(db, it.id);
}

// Montera reservdelar ur lagret på ett stall eller fordon. FIFO per parti, saldovillkor
// per uttag och en nyckel för hela åtgärden: dubbeltryck tar delarna en gång.
async function largeMount(db, body, now) {
  const it = await largeItem(db, body.item_id);
  const article = normArticle(body.article);
  const qty = Math.max(0, int(body.qty) ?? 0);
  const ref = str(body.ref, 80);
  if (!article || !qty || !ref) throw new Error("Ange del, antal och åtgärds-ID");
  if (await one(db, "SELECT id FROM inv_qty_moves WHERE ref LIKE ?1 LIMIT 1", `${ref}:%`)) return { ...(await largeView(db, it.id)), repeated: true };
  const balances = await all(
    db,
    `SELECT m.purchase_id, m.location, MAX(m.article_name) AS name, SUM(m.qty) AS qty FROM inv_qty_moves m LEFT JOIN purchases p ON p.id = m.purchase_id
     WHERE m.kind = 'del' AND m.article = ?1 GROUP BY m.purchase_id, m.location HAVING SUM(m.qty) > 0 ORDER BY COALESCE(p.bought_at, p.created_at), m.purchase_id, m.location`,
    article,
  );
  const have = balances.reduce((a, b) => a + b.qty, 0);
  if (have < qty) throw new Blocked(`Bara ${have} ${article} i reservdelslagret`, { have });
  let left = qty;
  const stmts = [];
  balances.forEach((b) => {
    if (!left) return;
    const n = Math.min(left, b.qty);
    left -= n;
    stmts.push(guardedOut(db, { ref: `${ref}:${stmts.length}`, at: now, purchase_id: b.purchase_id, kind: "del", article, article_name: b.name, location: b.location, qty: n, source: "montering", reason: `monterad på ${it.id}`, item_id: it.id }));
  });
  // Saknade delar som nu är på plats stryks från listan i samma transaktion.
  let rest = qty;
  const missing = parseMissing(it.missing)
    .map((m) => {
      if (m.article !== article || !rest) return m;
      const n = Math.min(rest, m.qty);
      rest -= n;
      return { ...m, qty: m.qty - n };
    })
    .filter((m) => m.qty > 0);
  stmts.push(
    db.prepare("UPDATE inventory_items SET missing = ?2, updated_at = ?3 WHERE id = ?1").bind(it.id, JSON.stringify(missing), now),
    event(db, now, { item_id: it.id, purchase_id: it.purchase_id, kind: "montering", new: `${qty} ${balances[0]?.name ?? article}`, reason: "reservdel ur lagret", ref }),
  );
  try {
    await db.batch(stmts);
  } catch (err) {
    if (await one(db, "SELECT id FROM inv_qty_moves WHERE ref LIKE ?1 LIMIT 1", `${ref}:%`)) return { ...(await largeView(db, it.id)), repeated: true };
    if (/NOT NULL/i.test(err.message)) throw new Blocked("Saldot ändrades under tiden – försök igen", {});
    throw err;
  }
  return largeView(db, it.id);
}

// Fastställ fördelningen för ett stall/fordon med oklar regel: lika andel som övriga
// exemplar i partiet (befintlig metod). Visas först med alloc_preview i appen.
async function largeAlloc(db, body, now) {
  const it = await largeItem(db, body.item_id);
  if (body.rule !== "andel") throw new Error("Välj lika andel");
  if (it.alloc_rule === "saknas") throw new Error("Ingående lager utan ursprung har okänd kostnad");
  if (it.alloc_rule === "andel") return largeView(db, it.id);
  const p = await one(db, "SELECT * FROM purchases WHERE id = ?1", it.purchase_id);
  const alloc = await reallocate(db, p, [], now, "fördelning fastställd för stall/fordon", new Map([[it.id, "andel"]]));
  await db.batch([db.prepare("UPDATE inventory_items SET alloc_rule = 'andel', updated_at = ?2 WHERE id = ?1").bind(it.id, now), event(db, now, { item_id: it.id, purchase_id: p.id, kind: "kostnad", old: "oklar", new: "lika andel", reason: "fördelning fastställd" }), ...alloc.stmts]);
  return { ...(await largeView(db, it.id)), affected_sold: alloc.affected };
}

export const LARGE_OPS = {
  alloc_preview: allocPreview,
  large_queue: largeQueue,
  large_item: (db, b) => largeView(db, str(b.item_id, 20)),
  large_register: largeRegister,
  large_update: largeUpdate,
  large_mount: largeMount,
  large_alloc: largeAlloc,
};
