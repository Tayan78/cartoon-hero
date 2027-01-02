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
import { boxCompare, normBox, parseBox, sameBox } from "../../public/boxes.js";
import { CATEGORIES, PERSONS, PERSON_ID, categoryLabel, groupOf, rowTotal } from "../../public/categories.js";
import { Blocked, all, allocTotalOre, batchCostOre, code, ensureLocation, event, int, itemId, liveReservation, nextBatchCode, one, reallocate, str } from "./inventory.js";

export const GROUPS = {
  premium: { label: "Premium", class: "A", order: 0 },
  standard: { label: "Standard", class: "A", order: 1 },
  tillbehor: { label: "Tillbehör", class: "B", order: 2 },
};
const GROUP_KEYS = Object.keys(GROUPS);
// Stall, byggnader och fordon: ett exemplar per styck med eget lager-ID, men de väntar på
// genomgång (Ej kontrollerat) och räknas inte i fotokön förrän de är klara.
export const LARGE = {
  stall: { label: "Stall och byggnader", class: "A", order: 3 },
  fordon: { label: "Fordon", class: "A", order: 4 },
};
export const LARGE_KEYS = Object.keys(LARGE);
export const ALL_GROUPS = { ...GROUPS, ...LARGE };
export const CALC = { med: "med i budkalkylen", utanför: "inte med i budkalkylen" };
// Fotokö och fotostatus: vanliga exemplar, och stall/fordon först när genomgången är klar.
export const PHOTO_READY = "(i.check_status IS NULL OR i.check_status = 'klar')";
const MAX_ITEMS = 1000;
const MAX_DRAFT = 60_000;

export const normArticle = (v) => str(v, 80)?.toLowerCase().replace(/\s+/g, " ") ?? null;
// P-2026-042 → P042, det korta partinumret på lådor och påsar.
export const shortCode = (batchCode) => (batchCode ? `P${String(batchCode).split("-").pop()}` : null);

const count = (v) => Math.max(0, int(v) ?? 0);

// Insats av en minusrörelse som bara går igenom om saldot räcker: annars blir qty NULL,
// NOT NULL-villkoret stoppar hela batchen och inget annat i den skrivs heller.
export const guardedOut = (db, m) =>
  db
    .prepare(
      `INSERT INTO inv_qty_moves (ref, at, purchase_id, kind, article, article_name, location, qty, bag_id, source, reason, item_id)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7,
         CASE WHEN (SELECT COALESCE(SUM(qty), 0) FROM inv_qty_moves WHERE purchase_id = ?3 AND kind = ?4 AND article IS ?5) >= ?8 THEN -?8 ELSE NULL END,
         ?9, ?10, ?11, ?12)`,
    )
    .bind(m.ref, m.at, m.purchase_id, m.kind, m.article ?? null, m.article_name ?? null, m.location ?? null, m.qty, m.bag_id ?? null, m.source, m.reason ?? null, m.item_id ?? null);

const moveIn = (db, m) =>
  db
    .prepare(
      `INSERT INTO inv_qty_moves (ref, at, purchase_id, kind, article, article_name, part_ref, condition, location, qty, bag_id, receipt_id, source, reason)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14)`,
    )
    .bind(m.ref, m.at, m.purchase_id, m.kind, m.article ?? null, m.article_name ?? null, m.part_ref ?? null, m.condition ?? null, m.location ?? null, m.qty, m.bag_id ?? null, m.receipt_id ?? null, m.source, m.reason ?? null);

export function itemInsert(db, f, purchaseId, receiptId, now) {
  return db
    .prepare(
      `INSERT INTO inventory_items (id, seq, purchase_id, receipt_id, location, status, cost_ore, cost_source, grp, class, received_at, created_at, updated_at,
         check_status, calc_status, alloc_rule, title, model_number, note, image, completeness, category, person_id, person_name)
       VALUES (?1, ?2, ?3, ?4, ?5, 'i_lager', ?6, ?7, ?8, ?9, ?10, ?10, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18, ?19, ?20, ?21)`,
    )
    .bind(
      f.id, f.seq, purchaseId, receiptId, f.location ?? null, f.cost_ore, f.cost_source, f.grp, ALL_GROUPS[f.grp].class, now,
      f.check_status ?? null, f.calc_status ?? null, f.alloc_rule ?? null, f.title ?? null, f.model_number ?? null, f.note ?? null, f.image ?? null,
      f.completeness ?? null, f.category ?? null, f.person_id ?? null, f.person_name ?? null,
    );
}

// Ett stall eller fordon vid mottagning: okänd modell och kompletthet är tillåtet.
// Budkalkylen (med/utanför/okänt) och fördelningsregeln hålls isär: bara "med i
// budkalkylen" ger direkt lika andel, annars är fördelningen oklar (preliminär) tills
// du fastställer den. Ingen nollkostnad läggs automatiskt.
export function largeEntry(l) {
  if (!l || !LARGE[l.kind]) return null;
  const calc = CALC[l.calc] ? l.calc : null;
  return {
    grp: l.kind,
    location: code(l.location),
    title: str(l.title, 120),
    model_number: str(l.model_number, 20),
    note: str(l.note, 300),
    image: str(l.image, 300),
    completeness: str(l.completeness, 200),
    category: l.kind,
    check_status: "ej_kontrollerat",
    calc_status: calc,
    alloc_rule: calc === "med" ? "andel" : "oklar",
  };
}

export async function nextSeq(db) {
  return ((await one(db, "SELECT COALESCE(MAX(seq), 0) AS m FROM inventory_items"))?.m ?? 0) + 1;
}

// Sammanfattning som aldrig visar en exakt totalsumma när en påse inte är räknad.
export function summarize(s) {
  const large = (s.stall ?? 0) + (s.fordon ?? 0);
  const items = (s.premium ?? 0) + (s.standard ?? 0) + (s.tillbehor ?? 0) + (s.reused ?? 0) + large;
  const parts = s.parts_qty ?? 0;
  const bags = s.bags ?? 0;
  const total = bags ? null : items + parts + (s.utred ?? 0) + (s.kassation ?? 0);
  const bits = [`${items} exemplar`];
  if (s.stall) bits.push(`varav ${s.stall} stall/byggnad${s.stall === 1 ? "" : "er"}`);
  if (s.fordon) bits.push(`${s.stall ? "" : "varav "}${s.fordon} fordon`);
  if (parts) bits.push(`${parts} räknade delar`);
  if (bags) bits.push(`${bags} oräknad${bags === 1 ? "" : "e"} påse${bags === 1 ? "" : "ar"}`);
  if (s.utred) bits.push(`${s.utred} att utreda`);
  if (s.kassation) bits.push(`${s.kassation} kasserade`);
  return { ...s, items, total, text: bits.join(", ") };
}

// ---------- vad som ligger var ----------
// Fysiskt innehåll per plats: exemplar i lager (även reserverade som ligger kvar),
// oräknade påsar, reservdelar och utredningar med saldo, samt lådor som sparade
// mottagningsutkast har tagit i anspråk. En enhets osynkade lokala utkast syns inte här.
const draftBoxes = (data) => {
  const out = [];
  const add = (loc, row) => {
    const n = rowTotal(row);
    if (normBox(loc) && n) out.push({ location: normBox(loc), n });
  };
  if (Array.isArray(data?.rows)) {
    for (const r of data.rows) add(r.box, r);
    if (data.active && !data.rows.some((r) => r.id === data.active.id)) add(data.active.box, data.active);
  } else if (data?.counts) {
    // Äldre utkast med en plats för allt och en plats per grupp.
    for (const g of GROUP_KEYS) add(data.group_loc?.[g] || data.location, { counts: { [g]: data.counts[g] } });
  }
  return out;
};

// Ett utkast vars mottagning redan är bekräftad är överflödigt och räknas aldrig med.
const OPEN_DRAFT = "NOT EXISTS (SELECT 1 FROM batch_receipts r WHERE r.id = d.receipt_id)";

export async function occupancy(db, { exceptReceipt = null } = {}) {
  const [items, bags, ins, bal, drafts] = await Promise.all([
    all(
      db,
      `SELECT i.location, i.purchase_id, p.batch_code, COUNT(*) AS n, SUM(CASE WHEN r.item_id IS NULL THEN 0 ELSE 1 END) AS reserved
       FROM inventory_items i LEFT JOIN purchases p ON p.id = i.purchase_id
       LEFT JOIN inv_reservations r ON r.item_id = i.id AND r.released_at IS NULL
       WHERE i.location IS NOT NULL AND i.status IN ('i_lager', 'saknas', 'retur') GROUP BY i.location, i.purchase_id`,
    ),
    all(db, "SELECT location, purchase_id, COUNT(*) AS n FROM inv_bags WHERE status = 'oräknad' AND location IS NOT NULL GROUP BY location, purchase_id"),
    all(db, "SELECT DISTINCT location, purchase_id, kind, article FROM inv_qty_moves WHERE qty > 0 AND location IS NOT NULL AND kind IN ('del', 'utred')"),
    all(db, "SELECT purchase_id, kind, article, SUM(qty) AS n FROM inv_qty_moves WHERE kind IN ('del', 'utred') GROUP BY purchase_id, kind, article HAVING SUM(qty) > 0"),
    all(db, `SELECT receipt_id, purchase_id, data FROM inv_receipt_drafts d WHERE ${OPEN_DRAFT}`),
  ]);
  const map = new Map();
  const at = (loc) => {
    const k = normBox(loc);
    if (!map.has(k)) map.set(k, { location: k, items: 0, reserved: 0, bags: 0, parts: 0, utred: 0, drafts: [], purchases: new Map() });
    return map.get(k);
  };
  for (const r of items) {
    const o = at(r.location);
    o.items += r.n;
    o.reserved += r.reserved;
    o.purchases.set(r.purchase_id, { purchase_id: r.purchase_id, short_code: shortCode(r.batch_code), n: (o.purchases.get(r.purchase_id)?.n ?? 0) + r.n });
  }
  for (const r of bags) {
    const o = at(r.location);
    o.bags += r.n;
    if (!o.purchases.has(r.purchase_id)) o.purchases.set(r.purchase_id, { purchase_id: r.purchase_id, n: 0 });
  }
  const live = new Set(bal.map((b) => `${b.purchase_id}|${b.kind}|${b.article ?? ""}`));
  for (const r of ins) {
    if (!live.has(`${r.purchase_id}|${r.kind}|${r.article ?? ""}`)) continue;
    const o = at(r.location);
    if (r.kind === "del") o.parts++;
    else o.utred++;
    if (!o.purchases.has(r.purchase_id)) o.purchases.set(r.purchase_id, { purchase_id: r.purchase_id, n: 0 });
  }
  for (const d of drafts) {
    if (d.receipt_id === exceptReceipt) continue;
    let data = null;
    try {
      data = JSON.parse(d.data);
    } catch {}
    for (const b of draftBoxes(data)) at(b.location).drafts.push({ receipt_id: d.receipt_id, purchase_id: d.purchase_id, n: b.n });
  }
  return map;
}

// Kort text om vad som ligger i en låda, t.ex. "4 exemplar (P003), 1 oräknad påse".
export function contentText(o) {
  if (!o) return "";
  const pur = [...o.purchases.values()].map((p) => p.short_code).filter(Boolean);
  const bits = [];
  if (o.items) bits.push(`${o.items} exemplar${pur.length ? ` (${pur.join(", ")})` : ""}${o.reserved ? `, varav ${o.reserved} reserverade` : ""}`);
  if (o.bags) bits.push(`${o.bags} oräknad${o.bags === 1 ? "" : "e"} påse${o.bags === 1 ? "" : "ar"}`);
  if (o.parts) bits.push("reservdelar");
  if (o.utred) bits.push("att utreda");
  if (o.drafts.length) bits.push(`påbörjad mottagning (${o.drafts.reduce((a, d) => a + d.n, 0)} st i utkast)`);
  return bits.join(", ");
}

const occupiedList = (map) =>
  [...map.values()]
    .filter((o) => o.items || o.bags || o.parts || o.utred || o.drafts.length)
    .map((o) => ({ location: o.location, text: contentText(o), items: o.items, reserved: o.reserved, bags: o.bags, parts: o.parts, utred: o.utred, drafts: o.drafts.length, purchases: [...o.purchases.keys()] }))
    .sort((a, b) => boxCompare(a.location, b.location));

// Lådor som redan bokats för inköpet: exemplar per plats och grupp.
async function bookedBoxes(db, purchaseId) {
  const rows = await all(db, "SELECT location, COALESCE(grp, 'äldre') AS grp, COUNT(*) AS n FROM inventory_items WHERE purchase_id = ?1 AND status <> 'borta' GROUP BY location, grp", purchaseId);
  const by = new Map();
  for (const r of rows) {
    const k = r.location ?? "";
    const b = by.get(k) ?? { location: r.location, counts: {}, n: 0 };
    b.counts[r.grp] = r.n;
    b.n += r.n;
    by.set(k, b);
  }
  return [...by.values()].sort((a, b) => boxCompare(a.location, b.location));
}

// Kontroll inför granskning: innehåll i de lådor utkastet använder.
async function boxCheck(db, body) {
  const pid = int(body.purchase_id);
  const occ = await occupancy(db, { exceptReceipt: str(body.receipt_id, 60) });
  const known = await knownLocations(db);
  const locs = [...new Set((Array.isArray(body.locations) ? body.locations : []).map(normBox).filter(Boolean))].slice(0, 100);
  return {
    boxes: locs.map((l) => {
      const o = [...occ.values()].find((x) => sameBox(x.location, l));
      const foreign = o ? [...o.purchases.keys()].some((k) => k !== pid) || o.bags || o.parts || o.utred || o.drafts.length : false;
      return { location: l, text: contentText(o), occupied: Boolean(o && (o.items || o.bags || o.parts || o.utred || o.drafts.length)), conflict: Boolean(foreign), lookalikes: known.filter((k) => k !== l && sameBox(k, l)) };
    }),
  };
}

async function knownLocations(db) {
  const rows = await all(db, "SELECT code AS location FROM locations UNION SELECT DISTINCT location FROM inventory_items WHERE location IS NOT NULL LIMIT 2000");
  return rows.map((r) => r.location).filter(Boolean);
}

// ---------- underlag för mottagningsvyn ----------
async function receiveContext(db, body) {
  const p = await one(db, "SELECT * FROM purchases WHERE id = ?1", int(body.purchase_id));
  if (!p) throw new Error("Inköpet finns inte");
  const [reuse, locs, draft, receipts, articles] = await Promise.all([
    // Exemplar som annonsimporten redan skapat i inköpet och som inte sorterats i grupp.
    all(db, "SELECT id, title, image, model_number, location FROM inventory_items WHERE purchase_id = ?1 AND status = 'i_lager' AND grp IS NULL AND receipt_id LIKE 'APP-%' ORDER BY seq LIMIT 200", p.id),
    all(db, "SELECT location, MAX(updated_at) AS at FROM inventory_items WHERE location IS NOT NULL GROUP BY location ORDER BY at DESC LIMIT 8"),
    one(db, `SELECT * FROM inv_receipt_drafts d WHERE purchase_id = ?1 AND ${OPEN_DRAFT} ORDER BY updated_at DESC LIMIT 1`, p.id),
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
    lines: true, // tar emot kategorier och modeller; appen bekräftar inte mot en äldre server
    occupied: occupiedList(await occupancy(db, { exceptReceipt: draft?.receipt_id ?? null })),
    known_locations: await knownLocations(db),
    booked: await bookedBoxes(db, p.id),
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
  // Villkoret på versionen gör att två samtidiga sparningar inte båda går igenom. Villkoret på
  // mottagningen prövas i samma sats som raden skrivs: en sparning som var på väg när
  // mottagningen bekräftades kan då inte lägga tillbaka utkastet efteråt. Detsamma gäller ett
  // inköp som tagits bort.
  await db
    .prepare(
      `INSERT INTO inv_receipt_drafts (receipt_id, purchase_id, data, version, device, updated_at)
       SELECT ?1, ?2, ?3, ?4, ?5, ?6 WHERE NOT EXISTS (SELECT 1 FROM batch_receipts WHERE id = ?1) AND EXISTS (SELECT 1 FROM purchases WHERE id = ?2)
       ON CONFLICT(receipt_id) DO UPDATE SET data = excluded.data, version = excluded.version, device = excluded.device, updated_at = excluded.updated_at
       WHERE inv_receipt_drafts.version = ?7`,
    )
    .bind(receiptId, purchaseId, data, version, str(body.device, 60), now, base)
    .run();
  const saved = await one(db, "SELECT * FROM inv_receipt_drafts WHERE receipt_id = ?1", receiptId);
  if (!saved) return { done: true };
  if (saved.version !== version) return { conflict: true, draft: { ...saved, data: JSON.parse(saved.data) } };
  return { version, updated_at: now };
}

async function draftDelete(db, body) {
  await db.prepare("DELETE FROM inv_receipt_drafts WHERE receipt_id = ?1").bind(str(body.receipt_id, 60)).run();
  return { deleted: true };
}

// ---------- bekräfta mottagning ----------
// Figurerna i en lådrad, en post per blivande exemplar. counts = antal per grupp (äldre anrop
// och utkast från tiden före kategorierna), lines = antal per kategori, ⭐ och modell.
// Ordningen premium, standard, tillbehör är densamma som förut, så lager-ID och örena i
// fördelningen hamnar som tidigare.
function rowUnits(b) {
  const units = GROUP_KEYS.flatMap((grp) => Array.from({ length: Math.min(MAX_ITEMS + 1, count(b.counts?.[grp])) }, () => ({ grp })));
  for (const l of (Array.isArray(b.lines) ? b.lines : []).slice(0, 300)) {
    if (!CATEGORIES[l?.category]) throw new Error("Okänd kategori i mottagningen");
    const who = personOf(l, l.category);
    for (let i = 0; i < Math.min(MAX_ITEMS + 1, count(l.n)); i++) units.push({ grp: groupOf(l.category, l.premium === true), category: l.category, ...who });
  }
  return units.sort((x, y) => GROUPS[x.grp].order - GROUPS[y.grp].order);
}

// Modellen på en ryttare eller människa. Utan ID är figuren oidentifierad, och det är tillåtet.
function personOf(l, category) {
  if (l.person_id == null || l.person_id === "") return { person_id: null, person_name: null };
  if (!PERSONS.includes(category)) throw new Error("Bara ryttare och övriga människor kan ha ett smeknamn");
  if (!PERSON_ID.test(String(l.person_id))) throw new Error("Ogiltigt modell-ID");
  return { person_id: String(l.person_id), person_name: str(l.person_name, 120) };
}
const tally = (list, key) => list.reduce((m, x) => (x[key] ? { ...m, [x[key]]: (m[x[key]] ?? 0) + 1 } : m), {});

export async function receiveGroups(db, body, now) {
  const receiptId = str(body.receipt_id, 60);
  if (!receiptId) throw new Error("Mottagnings-ID saknas");
  const done = await one(db, "SELECT * FROM batch_receipts WHERE id = ?1", receiptId);
  if (done) return { ...(await receiptView(db, done)), repeated: true };
  const purchase = await one(db, "SELECT * FROM purchases WHERE id = ?1", int(body.purchase_id));
  if (!purchase) throw new Error("Inköpet finns inte");
  if (purchase.closed_at) throw new Error("Kostnadsfördelningen är slutförd för inköpet");

  // En app som är öppen sedan före uppdateringen ser inte kategorierna i utkastet och skulle
  // bekräfta färre figurer än du räknat. Då stoppas mottagningen och utkastet ligger kvar.
  const open = await one(db, "SELECT data FROM inv_receipt_drafts WHERE receipt_id = ?1", receiptId);
  if (open && body.v !== 3 && /"v":3\b/.test(open.data)) throw new Error("Appen har uppdaterats. Ladda om sidan och bekräfta igen, utkastet är sparat");

  const groups = body.groups ?? {};
  const defaultLoc = code(body.location);
  // Lådor: en rad per fysisk låda med antal per grupp. Äldre anrop (en plats per grupp)
  // blir en rad per grupp, så båda formerna går samma väg.
  const boxed = Array.isArray(body.boxes);
  const rows = (boxed ? body.boxes.slice(0, 200) : GROUP_KEYS.map((g) => ({ row_id: `g:${g}`, location: groups[g]?.location, counts: { [g]: groups[g]?.count } }))).map((b, i) => ({
    row_id: str(b.row_id, 40) ?? `r${i}`,
    location: code(b.location) ?? defaultLoc,
    fill: b.fill === true,
    units: rowUnits(b),
  })).map((r) => ({ ...r, counts: Object.fromEntries(GROUP_KEYS.map((g) => [g, r.units.filter((u) => u.grp === g).length])) }));
  if (new Set(rows.map((r) => r.row_id)).size !== rows.length) throw new Error("Två lådrader har samma id");
  const rowOf = new Map(rows.map((r) => [r.row_id, r]));
  const newCounts = Object.fromEntries(GROUP_KEYS.map((g) => [g, rows.reduce((a, r) => a + r.counts[g], 0)]));
  const reuseIn = (Array.isArray(body.reuse) ? body.reuse : []).slice(0, 200).filter((r) => r && GROUPS[r.grp]);
  const seen = new Set();
  for (const r of reuseIn) {
    if (seen.has(String(r.item_id))) throw new Error(`${r.item_id} finns i flera lådor – ett exemplar kan bara ligga i en`);
    seen.add(String(r.item_id));
  }
  const reuse = [];
  if (reuseIn.length) {
    const ids = reuseIn.map((r) => String(r.item_id));
    const found = await all(db, `SELECT id, purchase_id, status, grp, location FROM inventory_items WHERE id IN (${ids.map((_, i) => `?${i + 1}`).join(", ")})`, ...ids);
    for (const r of reuseIn) {
      const it = found.find((x) => x.id === String(r.item_id));
      if (!it || it.purchase_id !== purchase.id || it.status !== "i_lager") throw new Error(`${r.item_id} kan inte återanvändas i det här inköpet`);
      const row = rowOf.get(str(r.row_id, 40));
      const category = CATEGORIES[r.category] ? r.category : null;
      if (!it.grp) reuse.push({ ...it, grp: r.grp, category, ...personOf(r, category), to: row?.location ?? code(groups[r.grp]?.location) ?? defaultLoc });
    }
  }
  const parts = (Array.isArray(body.parts) ? body.parts : [])
    .slice(0, 200)
    .map((l) => ({ article: normArticle(l.article), name: str(l.article, 80), part_ref: str(l.part_ref, 40), qty: count(l.qty), location: code(l.location) ?? code(groups.reservdelar?.location) ?? defaultLoc, condition: str(l.condition, 40) }))
    .filter((l) => l.qty > 0);
  if (parts.some((l) => !l.article)) throw new Error("Ange vad delarna är (t.ex. rött äpple)");
  const largeIn = (Array.isArray(body.large) ? body.large : []).slice(0, 50);
  const large = largeIn.map(largeEntry);
  if (large.some((l) => !l)) throw new Error("Välj Stall och byggnader eller Fordon");
  const bags = Math.min(50, count(body.bags?.count));
  const utred = count(body.utred?.count);
  const kassation = count(body.kassation?.count);
  const newTotal = GROUP_KEYS.reduce((a, g) => a + newCounts[g], 0);
  if (newTotal + large.length > MAX_ITEMS) throw new Error(`Högst ${MAX_ITEMS} exemplar per mottagning`);
  if (!newTotal && !large.length && !reuse.length && !parts.length && !bags && !utred && !kassation) throw new Error("Inget att ta emot – ange minst ett antal");

  // Platsen kontrolleras på nytt vid bekräftelse: en låda som under tiden fått annat
  // innehåll (annat parti, påse, delar, en annan enhets utkast) kräver att du valt påfyllning.
  if (boxed) {
    const occ = await occupancy(db, { exceptReceipt: receiptId });
    const conflicts = [];
    for (const r of rows) {
      const used = GROUP_KEYS.some((g) => r.counts[g]) || reuse.some((x) => x.to === r.location);
      if (!used || r.fill || !r.location) continue;
      const o = [...occ.values()].find((x) => sameBox(x.location, r.location));
      if (o && ([...o.purchases.keys()].some((k) => k !== purchase.id) || o.bags || o.parts || o.utred || o.drafts.length)) conflicts.push({ location: r.location, row_id: r.row_id, text: contentText(o) });
    }
    if (conflicts.length) throw new Blocked(`${conflicts.map((c) => c.location).join(", ")} har redan innehåll – välj påfyllning eller en annan låda`, { box_conflicts: conflicts });
  }

  if (body.parts_cost != null && body.parts_cost !== "") purchase.parts_cost_ore = toOre(body.parts_cost);
  purchase.cost_method = purchase.cost_method ?? "ab";
  const batchCode = purchase.batch_code ?? (await nextBatchCode(db, purchase, now));
  const short = shortCode(batchCode);
  allocTotalOre(purchase); // stoppar ett avsatt belopp som är större än totalen

  const start = await nextSeq(db);
  // Kostnaden fördelas en gång för hela inköpet, aldrig per låda.
  const fresh = [];
  for (const r of rows)
    for (const u of r.units) fresh.push({ ...u, seq: start + fresh.length, id: itemId(start + fresh.length), location: r.location });
  for (const l of large) fresh.push({ ...l, seq: start + fresh.length, id: itemId(start + fresh.length) });
  const alloc = await reallocate(db, purchase, fresh, now, "ny mottagning");
  const summary = summarize({
    ...newCounts,
    ...Object.fromEntries(LARGE_KEYS.map((k) => [k, large.filter((l) => l.grp === k).length]).filter(([, n]) => n)),
    reused: reuse.length,
    categories: tally([...fresh, ...reuse], "category"),
    people: tally([...fresh, ...reuse], "person_id"),
    parts_qty: parts.reduce((a, l) => a + l.qty, 0),
    parts_lines: parts.length,
    bags,
    utred,
    kassation,
    kassation_reason: str(body.kassation?.reason, 200),
    parts_cost_ore: purchase.parts_cost_ore ?? null,
    boxes: rows
      .map((r) => ({ location: r.location, ...r.counts, reused: reuse.filter((x) => x.to === r.location).length, fill: r.fill || undefined }))
      .filter((b) => GROUP_KEYS.some((g) => b[g]) || b.reused),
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
  const locs = new Set([defaultLoc, ...fresh.map((f) => f.location), ...reuse.map((r) => r.to), ...parts.map((l) => l.location), code(body.bags?.location), code(body.utred?.location)].filter(Boolean));
  for (const l of locs) stmts.push(ensureLocation(db, l));
  for (const f of fresh) {
    const c = alloc.fresh.get(f.id);
    stmts.push(itemInsert(db, { ...f, ...c }, purchase.id, receiptId, now), event(db, now, { item_id: f.id, purchase_id: purchase.id, kind: "mottagen", new: f.location, reason: [ALL_GROUPS[f.grp].label, LARGE[f.grp] ? null : categoryLabel(f.category), f.person_name].filter(Boolean).join(" · "), ref: receiptId }));
  }
  for (const r of reuse) {
    stmts.push(
      db.prepare("UPDATE inventory_items SET grp = ?2, class = ?3, location = COALESCE(location, ?4), updated_at = ?5, category = ?6, person_id = ?7, person_name = ?8 WHERE id = ?1").bind(r.id, r.grp, GROUPS[r.grp].class, r.to, now, r.category, r.person_id, r.person_name),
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
  const items = await all(db, "SELECT id, grp, cost_ore, cost_source, location, category, person_id, person_name FROM inventory_items WHERE receipt_id = ?1 ORDER BY seq", r.id);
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
// att den är en förlust. Kräver att hela leveransen är bekräftad (Allt levererat), att
// inget säljbart finns kvar (exemplar, delar, påsar, utredningar) och body.confirm.
async function decideLoss(db, body, now) {
  const p = await one(db, "SELECT * FROM purchases WHERE id = ?1", int(body.purchase_id));
  if (!p) throw new Error("Inköpet finns inte");
  const x = await purchaseClasses(db, p);
  if (!p.loss_decided_at) {
    if (!x.state.can_decide_loss) throw new Error(x.state.loss_blocked_by ?? "Beslut om förlust går inte att ta för inköpet");
    if (body.confirm !== true) throw new Error("Bekräfta att hela kostnaden är en förlust");
    await db.batch([db.prepare("UPDATE purchases SET loss_decided_at = ?2 WHERE id = ?1").bind(p.id, now), event(db, now, { purchase_id: p.id, kind: "kostnad", new: "förlust", reason: "beslut: hela kostnaden är förlust (allt kasserat)" })]);
  }
  return { purchase_id: p.id, loss_decided_at: p.loss_decided_at ?? now, loss_ore: batchCostOre(p) };
}

// Partiets innehåll per klass och vart kostnaden tagit vägen. Hela kostnaden ska gå att
// stämma av: på A/B-exemplaren, avsatt för C, eller ofördelad (med vad som saknas).
// state är tydliga statusfält som styr knapparna i appen (ingen textmatchning).
export async function purchaseClasses(db, p) {
  const [items, moves, bags, receipts, photo, draft, large, cats] = await Promise.all([
    all(db, "SELECT COALESCE(grp, 'äldre') AS grp, COUNT(*) AS n, COALESCE(SUM(cost_ore), 0) AS cost FROM inventory_items WHERE purchase_id = ?1 AND status <> 'borta' GROUP BY 1", p.id),
    all(db, "SELECT kind, SUM(qty) AS qty, SUM(CASE WHEN qty > 0 THEN qty ELSE 0 END) AS qty_in FROM inv_qty_moves WHERE purchase_id = ?1 GROUP BY kind", p.id),
    all(db, "SELECT status, COUNT(*) AS n FROM inv_bags WHERE purchase_id = ?1 GROUP BY status", p.id),
    one(db, "SELECT COUNT(*) AS n FROM batch_receipts WHERE purchase_id = ?1", p.id),
    photoSummary(db, "i.purchase_id = ?1", [p.id]).catch(() => null),
    one(db, `SELECT receipt_id, data, device, updated_at FROM inv_receipt_drafts d WHERE purchase_id = ?1 AND ${OPEN_DRAFT} ORDER BY updated_at DESC LIMIT 1`, p.id),
    one(
      db,
      `SELECT COUNT(*) AS n, SUM(CASE WHEN check_status <> 'klar' THEN 1 ELSE 0 END) AS waiting, SUM(CASE WHEN alloc_rule = 'oklar' THEN 1 ELSE 0 END) AS unclear,
         SUM(CASE WHEN calc_status = 'utanför' THEN 1 ELSE 0 END) AS outside, SUM(CASE WHEN calc_status IS NULL THEN 1 ELSE 0 END) AS calc_unknown
       FROM inventory_items WHERE purchase_id = ?1 AND status <> 'borta' AND check_status IS NOT NULL`,
      p.id,
    ),
    all(db, "SELECT category, person_id, MAX(person_name) AS person_name, COUNT(*) AS n FROM inventory_items WHERE purchase_id = ?1 AND status <> 'borta' AND category IS NOT NULL GROUP BY category, person_id ORDER BY n DESC", p.id),
  ]);
  let draftData = null;
  try {
    draftData = draft ? JSON.parse(draft.data) : null;
  } catch {}
  const by = Object.fromEntries(items.map((r) => [r.grp, r]));
  const mv = Object.fromEntries(moves.map((r) => [r.kind, r]));
  const n = items.reduce((a, r) => a + r.n, 0);
  const onItems = items.reduce((a, r) => a + r.cost, 0);
  const total = batchCostOre(p);
  const bagsOpen = bags.find((b) => b.status === "oräknad")?.n ?? 0;
  const bagsAll = bags.reduce((a, b) => a + b.n, 0);
  const partsQty = mv.del?.qty ?? 0;
  const partsIn = mv.del?.qty_in ?? 0;
  const utredLeft = mv.utred?.qty ?? 0;
  const kassation = mv.kassation?.qty ?? 0;
  const received = (receipts?.n ?? 0) > 0 || n > 0;
  const allScrapped = received && kassation > 0 && !n && !partsIn && !bagsAll && !utredLeft;
  // C bär det avsatta beloppet; utan exemplar (rent reservdelsinköp) bär C hela kostnaden.
  const cOre = total == null ? null : n ? Number(p.parts_cost_ore) || 0 : partsIn || bagsAll ? total : 0;
  const unallocated = total == null ? null : Math.max(0, total - onItems - (cOre ?? 0));
  const lossBlockedBy = !received
    ? "Inget är mottaget än"
    : n || partsIn || bagsAll
      ? "Inköpet har säljbart innehåll – kostnaden fördelas på det i stället"
      : utredLeft
        ? "Utred först det som väntar på bedömning"
        : !kassation
          ? "Ingen kassation är registrerad"
          : !p.delivered_at
            ? "Markera Allt levererat först – mer kan komma"
            : null;
  return {
    groups: Object.fromEntries([...GROUP_KEYS, ...LARGE_KEYS, "äldre"].map((g) => [g, by[g]?.n ?? 0])),
    // Antal per kategori och vilka figurer som är identifierade (bara varor mottagna med kategori).
    categories: Object.keys(CATEGORIES)
      .map((k) => ({ category: k, label: CATEGORIES[k].label, n: cats.filter((c) => c.category === k).reduce((a, c) => a + c.n, 0), people: cats.filter((c) => c.category === k && c.person_id).map((c) => ({ id: c.person_id, name: c.person_name, n: c.n })) }))
      .filter((c) => c.n),
    // Stall och fordon: hur många väntar på genomgång och om fördelningen är fastställd.
    large: large?.n ? { total: large.n, waiting: large.waiting ?? 0, unclear: large.unclear ?? 0, outside_calc: large.outside ?? 0, calc_unknown: large.calc_unknown ?? 0 } : null,
    items: n,
    parts_qty: partsQty,
    parts_in: partsIn,
    bags_open: bagsOpen,
    bags: bagsAll,
    utred: utredLeft,
    kassation,
    // Påbörjat mottagningsutkast (sparat på servern), så att alla enheter ser var du är.
    draft: draft ? { receipt_id: draft.receipt_id, updated_at: draft.updated_at, device: draft.device, paused_at: draftData?.paused_at ?? null, boxes: draftBoxes(draftData) } : null,
    state: {
      stage: !received ? "väntar" : p.closed_at ? "stängt" : "påbörjad",
      received,
      delivered: Boolean(p.delivered_at),
      closed: Boolean(p.closed_at),
      can_receive: !p.closed_at,
      can_deliver: received && !p.delivered_at,
      can_close: received && !p.closed_at,
      all_scrapped: allScrapped,
      can_decide_loss: !p.loss_decided_at && !lossBlockedBy,
      loss_blocked_by: p.loss_decided_at ? null : lossBlockedBy,
      loss_decided: Boolean(p.loss_decided_at),
      // Fotostatus bara när det finns exemplar att fotografera.
      photo: n && photo?.total ? photo : null,
      expected: p.item_count ?? null,
    },
    cost: {
      total_ore: total,
      price_ore: p.price == null ? null : toOre(p.price),
      shipping_ore: p.shipping == null ? null : toOre(p.shipping),
      fees_ore: p.fees == null ? null : toOre(p.fees),
      method: p.cost_method === "ab" ? "lika på A och B" : "jämnt på alla exemplar",
      on_items_ore: onItems,
      parts_ore: cOre,
      unallocated_ore: received ? unallocated : null,
      // Fördelningen är preliminär så länge ett stall/fordon har oklar regel (även stängt parti).
      preliminary: total != null && (!p.closed_at || Boolean(large?.unclear)),
      preliminary_reason: large?.unclear ? `${large.unclear} stall/fordon utan fastställd fördelning – fördelningen är preliminär` : null,
      loss_decided: Boolean(p.loss_decided_at),
      note:
        total == null
          ? "inköpskostnaden saknas"
          : !received
            ? null
            : allScrapped
              ? p.loss_decided_at
                ? "allt kasserat – beslutad förlust"
                : p.delivered_at
                  ? "allt kasserat – kräver beslut om förlust"
                  : "allt kasserat hittills – markera Allt levererat om inget mer kommer"
              : unallocated
                ? "ofördelat tills exemplaren tagits emot"
                : null,
    },
  };
}

// ---------- fotostatus ----------
// Lagerfoto (en bild på exemplaret) är inte samma sak som en färdig bildgrupp för annonsen.
//   ingen       inget foto alls
//   lagerfoto   bara lagrets bild
//   synk        bildgruppen har börjat laddas upp
//   bildgrupp   alla bilder uppladdade, AI arbetar
//   granska     annonsutkast redo att granska (t.ex. på datorn)
//   publicerad  godkänd, exporterad eller kopplad till en aktiv annons
export const PHOTO_DONE = ["synk", "bildgrupp", "granska", "publicerad"];
const AD_STATE = { "Laddar upp": "synk", Väntar: "bildgrupp", Bearbetas: "bildgrupp", Klar: "granska", Fel: "granska", Godkänd: "publicerad", Exporterad: "publicerad" };
const STATE_RANK = { ingen: 0, lagerfoto: 1, synk: 2, bildgrupp: 3, granska: 4, publicerad: 5 };

const PHOTO_SQL = `SELECT i.id, i.title, i.image, i.grp, i.category, i.person_id, i.person_name, i.location, i.purchase_id, i.seq, p.batch_code,
    (SELECT r.order_id FROM inv_reservations r WHERE r.item_id = i.id AND r.released_at IS NULL LIMIT 1) AS reserved_order,
    (SELECT COUNT(*) FROM inv_listing_items li JOIN inv_listings l ON l.id = li.listing_id WHERE li.item_id = i.id AND l.status = 'aktiv') AS live
  FROM inventory_items i LEFT JOIN purchases p ON p.id = i.purchase_id`;

async function withPhotoState(db, rows) {
  const ids = rows.map((r) => r.id);
  const ads = new Map();
  for (let i = 0; i < ids.length; i += 90) {
    const part = ids.slice(i, i + 90);
    const found = await all(
      db,
      `SELECT id, status, images, json_extract(settings, '$.inv_item') AS item FROM ads WHERE json_extract(settings, '$.inv_item') IN (${part.map((_, k) => `?${k + 1}`).join(", ")})`,
      ...part,
    ).catch(() => []);
    for (const a of found) {
      const st = AD_STATE[a.status] ?? "synk";
      const cur = ads.get(a.item);
      if (!cur || STATE_RANK[st] > STATE_RANK[cur.state]) ads.set(a.item, { state: st, ad_id: a.id, images: (() => { try { return JSON.parse(a.images || "[]").length; } catch { return 0; } })() });
    }
  }
  return rows.map((r) => {
    const ad = ads.get(r.id);
    const state = r.live ? "publicerad" : ad ? ad.state : r.image ? "lagerfoto" : "ingen";
    return { ...r, short_code: shortCode(r.batch_code), reserved: Boolean(r.reserved_order), photo: state, ad_id: ad?.ad_id ?? null, ad_images: ad?.images ?? 0 };
  });
}

// Summering för exemplar som mottagits i grupp. Reserverade räknas för sig: de tas
// inte med i kön men räknas aldrig som fotograferade.
async function photoSummary(db, where, args) {
  const rows = await withPhotoState(db, await all(db, `${PHOTO_SQL} WHERE ${where} AND i.status = 'i_lager' AND i.grp IS NOT NULL AND ${PHOTO_READY}`, ...args));
  const open = rows.filter((r) => !r.reserved);
  const done = open.filter((r) => PHOTO_DONE.includes(r.photo)).length;
  const by = (k) => open.filter((r) => r.photo === k).length;
  return { total: open.length, done, left: open.length - done, reserved: rows.length - open.length, review: by("granska"), syncing: by("synk") + by("bildgrupp"), published: by("publicerad"), stock_photo_only: by("lagerfoto") };
}

// ---------- partiets steg ----------
// Ta emot → Fota → Lägg ut → Sälj. Steget räknas alltid fram ur exemplaren, så att listan
// över partier, partiets sida och fotokön aldrig kan säga olika saker.
//   ta_emot   inget mottaget än, eller färre än väntat och leveransen inte avslutad
//   fota      exemplar mottagna i grupp saknar bildgrupp
//   lagg_ut   allt fotat, men något är inte godkänt eller utlagt
//   salj      finns i lagret
//   klart     inget kvar
// Partier utan väntat antal är mottagna så fort något kommit. Äldre exemplar (utan grupp)
// räknas inte i foto och utlagt: appen vet inte hur de fotades.
export function stageOf(g) {
  if (!g.received && !g.receipts) return g.closed ? "klart" : "ta_emot";
  if (g.expected && g.accounted < g.expected && !g.delivered && !g.closed) return "ta_emot";
  if (g.photo && g.photo.done < g.photo.total) return "fota";
  if (g.photo && g.photo.listed < g.photo.total) return "lagg_ut";
  return g.sold < g.received ? "salj" : "klart";
}

// purchases = rader ur purchases. Svaret: Map(id → framsteg).
export async function batchProgress(db, purchases, only = null) {
  const w = only ? " AND i.purchase_id = ?1" : "";
  const a = only ? [only] : [];
  const SOLD = "(i.status = 'skickad' OR EXISTS (SELECT 1 FROM inv_reservations r WHERE r.item_id = i.id AND r.released_at IS NULL))";
  const [groups, photos, moves, receipts] = await Promise.all([
    all(
      db,
      `SELECT i.purchase_id, i.location, COUNT(*) AS n, SUM(${SOLD}) AS sold, SUM(i.status = 'i_lager') AS here, SUM(i.grp IS NULL) AS old,
         SUM(i.grp IS NOT NULL AND ${SOLD}) AS gone, SUM(i.status = 'i_lager' AND NOT ${PHOTO_READY}) AS large
       FROM inventory_items i WHERE i.status <> 'borta'${w} GROUP BY i.purchase_id, i.location`,
      ...a,
    ),
    all(db, `${PHOTO_SQL} WHERE i.status = 'i_lager' AND i.grp IS NOT NULL AND ${PHOTO_READY}${w}`, ...a).then((rows) => withPhotoState(db, rows)),
    all(db, `SELECT i.purchase_id, SUM(i.qty) AS n FROM inv_qty_moves i WHERE i.kind IN ('kassation', 'utred')${w} GROUP BY i.purchase_id`, ...a),
    all(db, `SELECT i.purchase_id, COUNT(*) AS n FROM batch_receipts i WHERE 1 = 1${w} GROUP BY i.purchase_id`, ...a),
  ]);
  const aside = new Map(moves.map((m) => [m.purchase_id, m.n]));
  const rec = new Map(receipts.map((m) => [m.purchase_id, m.n]));
  const out = new Map();
  for (const p of purchases) {
    const mine = groups.filter((g) => g.purchase_id === p.id);
    const sum = (k) => mine.reduce((t, g) => t + (Number(g[k]) || 0), 0);
    const open = photos.filter((r) => r.purchase_id === p.id && !r.reserved);
    const isDone = (r) => PHOTO_DONE.includes(r.photo);
    const gone = sum("gone"); // sålda ur gruppen har varit både fotade och utlagda
    const done = open.filter(isDone).length;
    const g = {
      received: sum("n"),
      sold: sum("sold"),
      expected: p.item_count ?? null,
      accounted: sum("n") + (aside.get(p.id) ?? 0),
      receipts: rec.get(p.id) ?? 0,
      delivered: Boolean(p.delivered_at),
      closed: Boolean(p.closed_at),
      old: sum("old"),
      large: sum("large"),
      photo: open.length + gone ? { total: open.length + gone, done: done + gone, listed: open.filter((r) => r.photo === "publicerad").length + gone, review: open.filter((r) => r.photo === "granska").length, unplaced: open.filter((r) => !r.location && !isDone(r)).length } : null,
      boxes: mine
        .filter((b) => b.location && b.here)
        .map((b) => ({ location: b.location, n: b.here, left: open.filter((r) => r.location === b.location && !isDone(r)).length }))
        .sort((x, y) => boxCompare(x.location, y.location)),
    };
    out.set(p.id, { stage: stageOf(g), ...g });
  }
  return out;
}

// Lådor med fotoarbete kvar, i lådordning: "A1 · 6 av 15 klara · 9 kvar".
async function photoBoxes(db) {
  const rows = await withPhotoState(db, await all(db, `${PHOTO_SQL} WHERE i.status = 'i_lager' AND i.grp IS NOT NULL AND i.location IS NOT NULL AND ${PHOTO_READY}`));
  const by = new Map();
  for (const r of rows) {
    const k = r.location;
    const b = by.get(k) ?? { location: k, total: 0, done: 0, reserved: 0, review: 0, purchases: new Set() };
    if (r.reserved) b.reserved++;
    else {
      b.total++;
      if (PHOTO_DONE.includes(r.photo)) b.done++;
      if (r.photo === "granska") b.review++;
    }
    if (r.short_code) b.purchases.add(r.short_code);
    by.set(k, b);
  }
  const list = [...by.values()].map((b) => ({ ...b, left: b.total - b.done, purchases: [...b.purchases] })).sort((a, b) => boxCompare(a.location, b.location));
  return { boxes: list.filter((b) => b.left > 0), done_boxes: list.filter((b) => b.total && !b.left).map((b) => ({ location: b.location, total: b.total, review: b.review })) };
}

// En låda: exemplaren i fotoordning (premium först), med fotostatus och ursprung.
async function boxPhoto(db, body) {
  const loc = code(body.location);
  if (!loc) throw new Error("Ange låda");
  const rows = await withPhotoState(
    db,
    await all(db, `${PHOTO_SQL} WHERE i.location = ?1 AND i.status = 'i_lager' AND i.grp IS NOT NULL AND ${PHOTO_READY} ORDER BY CASE i.grp WHEN 'premium' THEN 0 WHEN 'standard' THEN 1 ELSE 2 END, i.seq`, loc),
  );
  const open = rows.filter((r) => !r.reserved);
  const done = open.filter((r) => PHOTO_DONE.includes(r.photo)).length;
  return {
    location: loc,
    items: rows.map(({ live, seq, ...r }) => r),
    total: open.length,
    done,
    left: open.length - done,
    reserved: rows.length - open.length,
    review: open.filter((r) => r.photo === "granska").length,
    purchases: [...new Set(rows.map((r) => r.short_code).filter(Boolean))],
  };
}

// ---------- fotokö ----------
// Nästa ofotograferade exemplar: premium först, sedan övrigt säljbart, inom valt parti,
// grupp och plats.
async function photoQueue(db, body) {
  const where = ["i.status = 'i_lager'", PHOTO_READY, "i.image IS NULL", "NOT EXISTS (SELECT 1 FROM ads a WHERE json_extract(a.settings, '$.inv_item') = i.id)", "NOT EXISTS (SELECT 1 FROM inv_reservations r WHERE r.item_id = i.id AND r.released_at IS NULL)"];
  const args = [];
  if (int(body.purchase_id)) where.push(`i.purchase_id = ?${args.push(int(body.purchase_id))}`);
  if (ALL_GROUPS[body.grp]) where.push(`i.grp = ?${args.push(body.grp)}`);
  if (code(body.location)) where.push(`i.location = ?${args.push(code(body.location))}`);
  if (body.skip) where.push(`i.id <> ?${args.push(String(body.skip))}`);
  const cond = where.join(" AND ");
  const [next, left] = await Promise.all([
    one(
      db,
      `SELECT i.id, i.title, i.grp, i.category, i.person_id, i.person_name, i.location, i.purchase_id, p.batch_code FROM inventory_items i LEFT JOIN purchases p ON p.id = i.purchase_id WHERE ${cond}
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
  if (it.check_status) throw new Error("Stall och fordon byter inte grupp – de gås igenom under Stall");
  if ((await liveReservation(db, [it.id])).size && GROUPS[body.grp].class !== (it.class ?? "A")) throw new Error("Exemplaret är reserverat i en order");
  if (it.grp === body.grp) return { item_id: it.id, grp: it.grp };
  await db.batch([
    // Byts en figur till tillbehör, eller tvärtom, stämmer inte kategorin längre.
    db
      .prepare(`UPDATE inventory_items SET grp = ?2, class = ?3, updated_at = ?4${it.category && (body.grp === "tillbehor") !== (it.category === "tillbehor") ? ", category = NULL, person_id = NULL, person_name = NULL" : ""} WHERE id = ?1`)
      .bind(it.id, body.grp, GROUPS[body.grp].class, now),
    event(db, now, { item_id: it.id, purchase_id: it.purchase_id, kind: "ändrad", old: it.grp ? GROUPS[it.grp]?.label : null, new: GROUPS[body.grp].label, reason: "ny grupp" }),
  ]);
  return { item_id: it.id, grp: body.grp };
}

// Kategori och modell i efterhand: identifiera en ryttare, rätta en felvald kategori eller ta
// bort kopplingen (person_id null). Gruppen, och därmed kostnad och prissteg, ändras inte.
async function setCategory(db, body, now) {
  const ids = [...new Set((Array.isArray(body.ids) ? body.ids : [body.item_id]).filter(Boolean).map(String))].slice(0, 90);
  if (!ids.length) throw new Error("Inga exemplar valda");
  const rows = await all(db, `SELECT id, purchase_id, grp, check_status, category, person_id, person_name FROM inventory_items WHERE id IN (${ids.map((_, i) => `?${i + 1}`).join(", ")})`, ...ids);
  if (rows.length !== ids.length) throw new Error("Exemplaret finns inte");
  const stmts = [];
  for (const it of rows) {
    if (it.check_status) throw new Error("Stall och fordon har egna kategorier");
    const category = body.category === undefined ? it.category : body.category || null;
    if (category && !CATEGORIES[category]) throw new Error("Okänd kategori");
    if (category && (category === "tillbehor") !== (it.grp === "tillbehor") && it.grp) throw new Error("Byt grupp först: tillbehör och figurer är olika grupper");
    const who = body.person_id !== undefined ? personOf(body, category) : PERSONS.includes(category) ? { person_id: it.person_id, person_name: it.person_name } : { person_id: null, person_name: null };
    if (category === it.category && who.person_id === it.person_id && who.person_name === it.person_name) continue;
    const text = (c, name) => [categoryLabel(c), name].filter(Boolean).join(" · ") || null;
    stmts.push(
      db.prepare("UPDATE inventory_items SET category = ?2, person_id = ?3, person_name = ?4, updated_at = ?5 WHERE id = ?1").bind(it.id, category, who.person_id, who.person_name, now),
      event(db, now, { item_id: it.id, purchase_id: it.purchase_id, kind: "ändrad", old: text(it.category, it.person_name), new: text(category, who.person_name), reason: who.person_id ? `modell ${who.person_id}` : "kategori" }),
    );
  }
  if (stmts.length) await db.batch(stmts);
  return { items: await all(db, `SELECT id, grp, category, person_id, person_name FROM inventory_items WHERE id IN (${ids.map((_, i) => `?${i + 1}`).join(", ")}) ORDER BY seq`, ...ids) };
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
  set_category: setCategory,
  box_check: boxCheck,
  photo_boxes: photoBoxes,
  box_photo: boxPhoto,
};
