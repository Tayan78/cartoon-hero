// Vinted-kön (POST /data/vinted { op, … }): från mobilfoto till publicerad Vinted-annons.
//
// Principer:
// - Kön, utkastet, ordningen och aktuell vara sparas här, så att mobil och dator delar kö.
// - Kopiering, bildhämtning och att Vinted öppnas ändrar ingen publiceringsstatus.
//   Först "Publicerad – nästa" (vq_confirm) registrerar annonsen i lagret, en gång,
//   även vid dubbelklick eller omförsök.
// - Ett exemplar som sålts eller reserverats under tiden kan inte bekräftas.
// - En publicering är ingen försäljning: inga order, kostnader eller resultat skapas.
import { all, event, int, one, str, upsertListing } from "./inventory.js";
import { isItemId, parseVintedUrl, refsIn, vintedTitle } from "../../public/vinted-ref.js";

const parse = (s, d) => {
  try {
    return JSON.parse(s ?? "") ?? d;
  } catch {
    return d;
  }
};
const adId = (v) => String(v ?? "").replace(/[^\w-]/g, "").slice(0, 40);
const TEXT_DONE = ["Klar", "Godkänd", "Exporterad"];
const OPEN = ["redo", "överhoppad"];

export async function vintedEnabled(db) {
  try {
    await db.prepare("SELECT 1 FROM vinted_queue LIMIT 1").all();
    return true;
  } catch {
    return false;
  }
}

const ROW_SQL = `SELECT q.*, a.title AS ad_title, a.description AS ad_desc, a.price AS ad_price, a.status AS ad_status, a.images AS ad_images,
    a.brand, a.category, a.confirmed, a.model_number, a.settings AS ad_settings,
    i.status AS item_status, i.location, i.grp, i.condition, i.title AS item_title, p.batch_code,
    (SELECT r.order_id FROM inv_reservations r WHERE r.item_id = q.item_id AND r.released_at IS NULL LIMIT 1) AS reserved_order,
    (SELECT GROUP_CONCAT(l.external_id) FROM inv_listing_items li JOIN inv_listings l ON l.id = li.listing_id
       WHERE li.item_id = q.item_id AND l.channel = 'vinted' AND l.status IN ('aktiv', 'spärrad') AND (q.listing_id IS NULL OR l.id <> q.listing_id)
       AND l.external_id <> 'app:' || q.ad_id AND l.external_id <> COALESCE(q.external_id, '')) AS other_vinted
  FROM vinted_queue q
  LEFT JOIN ads a ON a.id = q.ad_id
  LEFT JOIN inventory_items i ON i.id = q.item_id
  LEFT JOIN purchases p ON p.id = i.purchase_id`;

const SIZE = { premium: "Liten", standard: "Liten", tillbehor: "Liten", stall: "Medel", fordon: "Medel" };

function view(r, base) {
  const keys = parse(r.ad_images, []).filter((k) => typeof k === "string" && k);
  const title = r.title ?? r.ad_title ?? "";
  const vt = vintedTitle(title, r.item_id);
  const blocked =
    !r.item_id
      ? null
      : r.item_status == null
        ? "exemplaret finns inte i lagret"
        : r.reserved_order
          ? `reserverad i order ${r.reserved_order}`
          : r.item_status !== "i_lager"
            ? `exemplaret har status ${r.item_status}`
            : null;
  const sig = keys.join("|");
  return {
    ad_id: r.ad_id,
    item_id: r.item_id,
    state: r.state,
    position: r.position,
    version: r.version,
    title,
    description: r.description ?? r.ad_desc ?? "",
    price: r.price ?? r.ad_price ?? null,
    vinted_title: vt.title,
    title_shortened: vt.shortened,
    title_conflict: vt.conflict,
    images: keys.map((k, n) => ({ n, url: k.startsWith("ads/") ? `${base}/${k}` : k, stored: k.startsWith("ads/") })),
    images_sig: sig,
    images_saved: Boolean(r.images_saved_at) && r.images_sig === sig,
    images_saved_at: r.images_saved_at,
    text_pending: !TEXT_DONE.includes(r.ad_status),
    ad_status: r.ad_status ?? null,
    missing: [!keys.length ? "bilder" : null, !r.item_id ? "lagerkoppling" : null, r.ad_status == null ? "annonsen" : null].filter(Boolean),
    blocked,
    other_vinted: r.other_vinted ? String(r.other_vinted).split(",") : [],
    location: r.location ?? null,
    batch_code: r.batch_code ?? null,
    grp: r.grp ?? null,
    suggest: {
      brand: r.brand || "Schleich",
      category: r.category || null,
      condition: r.condition || null,
      size: SIZE[r.grp] ?? "Liten",
      model: r.confirmed || r.model_number || null,
    },
    opened_at: r.opened_at,
    published_at: r.published_at,
    published_title: r.published_title,
    published_price: r.published_price_ore != null ? r.published_price_ore / 100 : null,
    url: r.url,
    external_id: r.external_id,
  };
}

async function row(db, id, base) {
  const r = await one(db, `${ROW_SQL} WHERE q.ad_id = ?1`, adId(id));
  return r ? view(r, base) : null;
}

const nextPos = async (db) => ((await one(db, "SELECT COALESCE(MAX(position), 0) AS m FROM vinted_queue"))?.m ?? 0) + 1;

// Lägg annonser i kön (från fotoflödet eller Granska). Upprepning gör inget.
async function add(db, body, now) {
  const ids = (Array.isArray(body.ad_ids) ? body.ad_ids : []).map(adId).filter(Boolean).slice(0, 200);
  if (!ids.length) throw new Error("Välj minst en annons");
  let added = 0;
  let pos = await nextPos(db);
  for (const id of ids) {
    const ad = await one(db, "SELECT id, settings FROM ads WHERE id = ?1", id);
    if (!ad) continue;
    const inv = parse(ad.settings, {}).inv_item;
    const item = isItemId(inv) ? inv : null;
    const ex = await one(db, "SELECT state FROM vinted_queue WHERE ad_id = ?1", id);
    if (ex && ex.state !== "borttagen") continue;
    if (ex) await db.prepare("UPDATE vinted_queue SET state = 'redo', position = ?2, item_id = COALESCE(item_id, ?3), updated_at = ?4 WHERE ad_id = ?1").bind(id, pos++, item, now).run();
    else await db.prepare("INSERT OR IGNORE INTO vinted_queue (ad_id, item_id, position, state, created_at, updated_at) VALUES (?1, ?2, ?3, 'redo', ?4, ?4)").bind(id, item, pos++, now).run();
    added++;
  }
  return { added };
}

// Kön: redo först i ordning, sedan överhoppade. Valfritt filter på låda.
async function list(db, body, base) {
  const loc = str(body.location, 20);
  const rows = (await all(db, `${ROW_SQL} WHERE q.state <> 'borttagen' ORDER BY q.position`)).map((r) => view(r, base));
  const boxes = new Map();
  for (const r of rows) {
    const k = r.location ?? "";
    const b = boxes.get(k) ?? { location: r.location, total: 0, published: 0, left: 0 };
    b.total++;
    if (r.state === "publicerad") b.published++;
    else b.left++;
    boxes.set(k, b);
  }
  const mine = rows.filter((r) => !loc || r.location === loc);
  const open = mine.filter((r) => OPEN.includes(r.state));
  const ready = open.filter((r) => r.state === "redo");
  const skipped = open.filter((r) => r.state === "överhoppad");
  const current = open.filter((r) => r.opened_at).sort((a, b) => String(b.opened_at).localeCompare(String(a.opened_at)))[0] ?? null;
  return {
    location: loc,
    items: [...ready, ...skipped],
    ready: ready.length,
    skipped: skipped.length,
    published: mine.filter((r) => r.state === "publicerad").length,
    total: mine.length,
    current: current?.ad_id ?? null,
    recent: mine.filter((r) => r.state === "publicerad").sort((a, b) => String(b.published_at).localeCompare(String(a.published_at))).slice(0, 20),
    boxes: [...boxes.values()].sort((a, b) => (a.location == null) - (b.location == null) || String(a.location ?? "").localeCompare(String(b.location ?? ""), "sv", { numeric: true })),
  };
}

// Autospar av Vinted-utkastet. Grundrubriken på andra kanaler ändras inte.
async function save(db, body, now, base) {
  const id = adId(body.ad_id);
  const cur = await one(db, "SELECT state FROM vinted_queue WHERE ad_id = ?1", id);
  if (!cur) throw new Error("Annonsen finns inte i Vinted-kön");
  if (cur.state === "publicerad") throw new Error("Annonsen är redan bekräftad som publicerad");
  const sets = [];
  const vals = [];
  if (typeof body.title === "string") sets.push("title"), vals.push(body.title.replace(/\s+/g, " ").trim().slice(0, 200));
  if (typeof body.description === "string") sets.push("description"), vals.push(body.description.slice(0, 7000));
  if (body.price !== undefined) {
    const p = int(body.price);
    if (p == null || p <= 0) throw new Error("Priset måste vara ett heltal över 0");
    sets.push("price"), vals.push(p);
  }
  if (sets.length) {
    await db
      .prepare(`UPDATE vinted_queue SET ${sets.map((k, i) => `${k} = ?${i + 2}`).join(", ")}, version = version + 1, updated_at = ?${sets.length + 2} WHERE ad_id = ?1`)
      .bind(id, ...vals, now)
      .run();
  }
  return { item: await row(db, id, base) };
}

async function setState(db, body, now, to) {
  const id = adId(body.ad_id);
  const pos = await nextPos(db);
  await db.prepare(`UPDATE vinted_queue SET state = ?2, position = ?3, updated_at = ?4 WHERE ad_id = ?1 AND state IN ('redo', 'överhoppad')`).bind(id, to, pos, now).run();
  return { ad_id: id, state: to };
}

// En bild ur appens egen lagring (R2), för "Spara bilder" på datorn. Bara annonser i kön.
async function image(env, body) {
  const id = adId(body.ad_id);
  const r = await one(env.DB, "SELECT a.images FROM vinted_queue q JOIN ads a ON a.id = q.ad_id WHERE q.ad_id = ?1", id);
  if (!r) throw new Error("Annonsen finns inte i Vinted-kön");
  const keys = parse(r.images, []);
  const n = int(body.n);
  const key = keys[n];
  if (n == null || n < 0 || !key) throw new Error(`Bild ${Number(body.n) + 1} saknas`);
  if (!String(key).startsWith("ads/")) throw new Error(`Bild ${n + 1} ligger inte i appens lagring`);
  const obj = await env.IMAGES?.get(key);
  if (!obj) throw new Error(`Bild ${n + 1} hittades inte i lagringen`);
  const bytes = new Uint8Array(await obj.arrayBuffer());
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return { n, count: keys.length, type: obj.httpMetadata?.contentType ?? "image/jpeg", data: btoa(bin) };
}

// "Publicerad – nästa": registrerar annonsen en gång och kopplar den till exemplaret.
async function confirm(db, body, now, base) {
  const id = adId(body.ad_id);
  const cur = await row(db, id, base);
  if (!cur || cur.state === "borttagen") throw new Error("Annonsen finns inte i Vinted-kön");
  if (cur.state === "publicerad") return { repeated: true, item: cur };
  if (!cur.item_id) return { blocked: true, error: "Annonsen saknar lagerkoppling – koppla den till ett exemplar först" };
  if (cur.blocked) return { blocked: true, error: `${cur.item_id} kan inte publiceras: ${cur.blocked}` };
  const link = parseVintedUrl(body.url);
  if (!link.ok) throw new Error(link.error);
  const others = cur.other_vinted.filter((x) => x !== link.external_id);
  if (others.length) return { blocked: true, error: `${cur.item_id} har redan en aktiv Vinted-annons (${others.join(", ")})` };
  const title = String(body.title ?? cur.vinted_title).replace(/\s+/g, " ").trim().slice(0, 200);
  if (!title) throw new Error("Rubriken saknas");
  const refs = refsIn(title);
  const other = refs.filter((r) => r !== cur.item_id);
  if (other.length) return { blocked: true, error: `Rubriken innehåller ${other.join(", ")} men varan är ${cur.item_id}` };
  const price = int(body.price ?? cur.price);
  if (price == null || price <= 0) throw new Error("Priset saknas");
  const external = link.external_id ?? `app:${id}`;
  // Ett tidigare försök kan ha avbrutits efter att annonsen sparats utan länk. Samma post får då
  // annons-ID:t, i stället för att det blir två.
  if (link.external_id) await db.prepare("UPDATE OR IGNORE inv_listings SET external_id = ?1 WHERE channel = 'vinted' AND account = '' AND external_id = ?2").bind(external, `app:${id}`).run();
  const listing_id = await upsertListing(db, { channel: "vinted", external_id: external, title, price_ore: price * 100, url: link.url, first_published_at: now, checked_at: now }, now);
  await db.prepare("INSERT OR IGNORE INTO inv_listing_items (listing_id, item_id, added_at) VALUES (?1, ?2, ?3)").bind(listing_id, cur.item_id, now).run();
  const won = await all(
    db,
    `UPDATE vinted_queue SET state = 'publicerad', published_at = ?2, published_title = ?3, published_price_ore = ?4, url = ?5, external_id = ?6, listing_id = ?7,
       title = ?8, price = ?9, updated_at = ?2
     WHERE ad_id = ?1 AND state <> 'publicerad' RETURNING ad_id`,
    id,
    now,
    title,
    price * 100,
    link.url,
    link.external_id,
    listing_id,
    cur.title,
    price,
  );
  if (!won.length) return { repeated: true, item: await row(db, id, base) };
  await event(db, now, { item_id: cur.item_id, kind: "annons", new: `vinted ${external}`, reason: "publicerad på Vinted", source: "vinted-kön", ref: id }).run();
  return { confirmed: true, listing_id, warning: refs.includes(cur.item_id) ? null : `Rubriken saknar ${cur.item_id}: försäljningsmejlet kan bara matchas på rubrik`, item: await row(db, id, base) };
}

export const VINTED_OPS = ["vq_status", "vq_list", "vq_item", "vq_add", "vq_save", "vq_open", "vq_skip", "vq_remove", "vq_image", "vq_saved", "vq_confirm"];

export async function vinted(env, body = {}, now = new Date().toISOString()) {
  const db = env.DB;
  const base = String(env.IMAGE_BASE ?? "").replace(/\/$/, "");
  if (body.op === "vq_status") return { enabled: await vintedEnabled(db) };
  if (!(await vintedEnabled(db))) throw new Error("Vinted-kön är inte aktiverad än (migreringen 0028 är inte körd i databasen).");
  switch (body.op) {
    case "vq_list":
      return list(db, body, base);
    case "vq_item":
      return { item: await row(db, body.ad_id, base) };
    case "vq_add":
      return add(db, body, now);
    case "vq_save":
      return save(db, body, now, base);
    case "vq_open":
      await db.prepare("UPDATE vinted_queue SET opened_at = ?2 WHERE ad_id = ?1").bind(adId(body.ad_id), now).run();
      return { opened: true };
    case "vq_skip":
      return setState(db, body, now, "överhoppad");
    case "vq_remove":
      return setState(db, body, now, "borttagen");
    case "vq_image":
      return image(env, body);
    case "vq_saved":
      await db.prepare("UPDATE vinted_queue SET images_saved_at = ?2, images_sig = ?3 WHERE ad_id = ?1").bind(adId(body.ad_id), now, str(body.sig, 4000)).run();
      return { saved: true };
    case "vq_confirm":
      return confirm(db, body, now, base);
    default:
      throw new Error(`Okänd åtgärd för Vinted-kön: ${body.op}`);
  }
}
