// Startlager från appens egna annonser: allt som publicerats från appen (Tradera API
// eller ProLister-exporten) blir exemplar i lagret, med titel, modell, bild och inköp.
//
// Regler:
// - API-annonser kopplas med sitt Tradera-ID. ProLister-annonser matchas mot dina
//   annonser på Tradera med exakt samma rubrik (ProLister använder appens rubrik).
// - Sålda annonser hoppas över. Utan säker träff blir raden "osäker" och hoppas över,
//   om du inte väljer att skapa exemplaret ändå (då utan annonskoppling).
// - Samma annons blir aldrig två exemplar: varje skapat exemplar loggas med annonsens id.
// - Exemplaren får ingen plats. De syns under filtret "Saknar plats" tills du flyttat dem.
// - Kostnaden fördelas i annonsens inköp (preliminär tills partiet stängs). Annonser
//   utan inköp, eller vars inköp är stängt, hamnar i partiet för ingående lager.
import { link, receive } from "./inventory.js";
import { OPENING_BATCH } from "./inventory-import.js";
import { syncTraderaSales, syncVintedSales } from "./inventory-sync.js";

const all = async (db, sql, ...args) => (await db.prepare(sql).bind(...args).all()).results;
const one = async (db, sql, ...args) => (await all(db, sql, ...args))[0] ?? null;
const norm = (t) => String(t ?? "").toLowerCase().replace(/\s+/g, " ").trim();
const KIND = "från annons";

async function sha(text) {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("").slice(0, 24);
}

function firstImage(images, base) {
  let list = [];
  try {
    list = JSON.parse(images || "[]");
  } catch {}
  const k = list.find((x) => typeof x === "string" && x);
  if (!k) return null;
  return k.startsWith("ads/") && base ? `${String(base).replace(/\/$/, "")}/${k}` : k;
}

// Klassar varje publicerad annons. Skriver ingenting.
export async function classifyAds(db, imageBase) {
  const ads = await all(
    db,
    `SELECT id, title, confirmed, model_number, images, price, purchase_id, tradera_item_id, published_via, exported_at, settings
     FROM ads WHERE status = 'Exporterad' ORDER BY COALESCE(exported_at, updated_at), id`,
  );
  // Annonser som skapats från ett exemplar i lagret (Fota med lager-ID): kopplas till
  // just det exemplaret, aldrig till ett nytt.
  const invItemOf = (ad) => {
    try {
      const id = JSON.parse(ad.settings || "{}").inv_item;
      return /^S\d{5,}$/.test(String(id ?? "")) ? String(id) : null;
    } catch {
      return null;
    }
  };
  const wanted = [...new Set(ads.map(invItemOf).filter(Boolean))];
  const invItems = new Map();
  for (let i = 0; i < wanted.length; i += 90) {
    const part = wanted.slice(i, i + 90);
    for (const r of await all(db, `SELECT id, status FROM inventory_items WHERE id IN (${part.map((_, k) => `?${k + 1}`).join(", ")})`, ...part)) invItems.set(r.id, r);
  }
  const own = await one(db, "SELECT id FROM sellers WHERE own = 1");
  const listings = own ? await all(db, "SELECT id, title, status, price, url FROM listings WHERE seller_id = ?1", own.id) : [];
  const byId = new Map(listings.map((l) => [String(l.id), l]));
  const byTitle = new Map();
  for (const l of listings) byTitle.set(norm(l.title), [...(byTitle.get(norm(l.title)) ?? []), l]);
  const soldIds = new Set((await all(db, "SELECT DISTINCT item_id FROM own_sales")).map((r) => String(r.item_id)));
  const ownSold = new Set((await all(db, "SELECT id FROM own_items WHERE status = 'såld'")).map((r) => r.id));
  const done = new Set((await all(db, "SELECT DISTINCT ref FROM inventory_events WHERE kind = ?1", KIND)).map((r) => r.ref));
  const linkedExt = new Set((await all(db, "SELECT DISTINCT l.external_id FROM inv_listings l JOIN inv_listing_items li ON li.listing_id = l.id WHERE l.channel = 'tradera'")).map((r) => r.external_id));
  const purchases = new Map((await all(db, "SELECT id, closed_at FROM purchases")).map((p) => [p.id, p]));
  const used = new Set();
  const isSold = (l) => l.status === "Såld" || soldIds.has(String(l.id));

  const rows = [];
  for (const ad of ads) {
    const p = ad.purchase_id != null ? purchases.get(Number(ad.purchase_id)) : null;
    const row = {
      ad_id: ad.id,
      title: ad.title ?? "",
      model_number: ad.confirmed || ad.model_number || null,
      image: firstImage(ad.images, imageBase),
      price: ad.price ?? null,
      via: ad.published_via ?? (ad.tradera_item_id ? "api" : "prolister"),
      purchase_id: p && !p.closed_at ? p.id : null,
      listing: null,
      item_id: null,
    };
    const inv = invItemOf(ad);
    if (inv && invItems.get(inv)?.status && invItems.get(inv).status !== "borta") row.item_id = inv;
    const add = (status, reason) => rows.push({ ...row, status, reason });
    if (done.has(ad.id)) {
      add("finns", "redan i lagret");
      continue;
    }
    if (ownSold.has(ad.id)) {
      add("såld", "såld enligt Inköp");
      continue;
    }
    let listing = null;
    if (ad.tradera_item_id) {
      const id = String(ad.tradera_item_id);
      const known = byId.get(id);
      if (soldIds.has(id) || known?.status === "Såld") {
        add("såld", `Tradera ${id} är såld`);
        continue;
      }
      if (!known || known.status === "Aktiv") listing = known ?? { id, title: ad.title, price: ad.price, url: null, status: "Aktiv" };
    }
    if (!listing) {
      const cands = byTitle.get(norm(ad.title)) ?? [];
      const active = cands.filter((l) => l.status === "Aktiv" && !isSold(l) && !used.has(String(l.id)));
      if (active.length) listing = active[0];
      else if (cands.some(isSold)) {
        add("såld", "annonsen med samma rubrik är såld");
        continue;
      } else if (row.item_id) {
        add("ny", `kopplas till ${row.item_id} (annonsen hittas inte på Tradera än)`);
        continue;
      } else if (cands.length) {
        add("osäker", "annonsen avslutades osåld, ligger figuren kvar?");
        continue;
      } else {
        add("osäker", row.via === "api" ? "Tradera-annonsen hittas inte bland dina annonser" : "hittar ingen Tradera-annons med samma rubrik");
        continue;
      }
    }
    const ext = String(listing.id);
    if (linkedExt.has(ext)) {
      add("finns", `Tradera ${ext} har redan exemplar`);
      continue;
    }
    used.add(ext);
    rows.push({ ...row, listing: { external_id: ext, title: listing.title ?? ad.title, price_ore: listing.price != null ? Math.round(Number(listing.price) * 100) : null, url: listing.url ?? null }, status: "ny", reason: `kopplas till Tradera ${ext}${row.item_id ? ` och ${row.item_id}` : row.purchase_id ? "" : ", utan inköp"}` });
  }
  const counts = {};
  for (const r of rows) counts[r.status] = (counts[r.status] ?? 0) + 1;
  return { rows, counts, own_seller: Boolean(own) };
}

async function openingPurchase(db, now) {
  return (
    (await one(db, "SELECT * FROM purchases WHERE batch_code = ?1", OPENING_BATCH)) ??
    (await one(db, "INSERT INTO purchases (created_at, bought_at, source, title, status, legacy, batch_code, note) VALUES (?1, NULL, 'gammalt', 'Ingående lager 2026', 'öppen', 1, ?2, 'Okänd historik från importen') RETURNING *", now, OPENING_BATCH))
  );
}

// dry_run (standard): visa vad som skulle hända. Annars: skapa exemplar för ad_ids
// (högst 25 per anrop, appen skickar i omgångar) eller för alla nya.
async function importAppAds(db, body, now) {
  const { rows, counts, own_seller } = await classifyAds(db, body.image_base);
  if (body.dry_run !== false) return { counts, own_seller, rows: rows.slice(0, 2000) };
  const want = Array.isArray(body.ad_ids) ? new Set(body.ad_ids.map(String)) : null;
  const pick = rows.filter((r) => (r.status === "ny" || (body.include_uncertain && r.status === "osäker")) && (!want || want.has(r.ad_id))).slice(0, 25);
  if (!pick.length) return { created: 0, linked: 0, items: [] };

  const out = [];
  let linked = 0;
  const warnings = [];
  // Annonser från ett befintligt exemplar: samma lager-ID, ingen ny mottagning, ingen ny
  // kostnadsfördelning. Exemplarets egen bild behålls (annonsens bildserie ligger kvar i annonsen).
  for (const r of pick.filter((x) => x.item_id)) {
    const it = await one(db, "SELECT id, purchase_id FROM inventory_items WHERE id = ?1", r.item_id);
    await db.batch([
      db.prepare("UPDATE inventory_items SET title = COALESCE(title, ?2), model_number = COALESCE(model_number, ?3), image = COALESCE(image, ?4), updated_at = ?5 WHERE id = ?1").bind(it.id, r.title || null, r.model_number, r.image, now),
      db.prepare("INSERT INTO inventory_events (at, item_id, purchase_id, kind, new_value, source, ref) VALUES (?1, ?2, ?3, ?4, ?5, 'app', ?6)").bind(now, it.id, it.purchase_id, KIND, r.title || null, r.ad_id),
    ]);
    out.push({ ad_id: r.ad_id, item_id: it.id, listing: r.listing?.external_id ?? null, existing: true });
    if (!r.listing) continue;
    const l = await link(db, { channel: "tradera", external_id: r.listing.external_id, title: r.listing.title, price_ore: r.listing.price_ore, url: r.listing.url, item_ids: [it.id] }, now);
    linked++;
    warnings.push(...(l.warnings ?? []));
  }
  const groups = new Map();
  for (const r of pick.filter((x) => !x.item_id)) {
    const k = r.purchase_id ?? "opening";
    groups.set(k, [...(groups.get(k) ?? []), r]);
  }
  for (const [k, list] of groups) {
    const pid = k === "opening" ? (await openingPurchase(db, now)).id : k;
    const receipt = `APP-${await sha(list.map((r) => r.ad_id).sort().join(","))}`;
    const res = await receive(db, { purchase_id: pid, receipt_id: receipt, count: list.length, note: "från appens annonser" }, now);
    const stmts = [];
    list.forEach((r, i) => {
      const id = res.created[i];
      if (!id) return;
      r.item_id = id;
      stmts.push(
        db.prepare("UPDATE inventory_items SET title = COALESCE(title, ?2), model_number = COALESCE(model_number, ?3), image = COALESCE(image, ?4), updated_at = ?5 WHERE id = ?1").bind(id, r.title || null, r.model_number, r.image, now),
        db.prepare("INSERT INTO inventory_events (at, item_id, purchase_id, kind, new_value, source, ref) VALUES (?1, ?2, ?3, ?4, ?5, 'app', ?6)").bind(now, id, pid, KIND, r.title || null, r.ad_id),
      );
    });
    if (stmts.length) await db.batch(stmts);
    for (const r of list) {
      if (!r.item_id) continue;
      out.push({ ad_id: r.ad_id, item_id: r.item_id, listing: r.listing?.external_id ?? null });
      if (!r.listing) continue;
      const l = await link(db, { channel: "tradera", external_id: r.listing.external_id, title: r.listing.title, price_ore: r.listing.price_ore, url: r.listing.url, item_ids: [r.item_id] }, now);
      linked++;
      warnings.push(...(l.warnings ?? []));
    }
  }
  return { created: out.filter((o) => !o.existing).length, reused: out.filter((o) => o.existing).length, linked, items: out, warnings };
}

// Övriga aktiva Tradera-annonser (skapade utanför appen): läggs in som annonser utan
// exemplar, så att de syns i Låda för låda. dry_run visar bara antalet. Sålda (enligt
// dina försäljningar) och annonser som redan har exemplar tas inte med.
async function importTraderaListings(db, body, now) {
  const own = await one(db, "SELECT id FROM sellers WHERE own = 1");
  if (!own) throw new Error("Välj ditt Tradera-konto under Inköp först");
  const rows = await all(
    db,
    `SELECT l.id, l.title, l.price, l.url FROM listings l
     WHERE l.seller_id = ?1 AND l.status = 'Aktiv'
       AND NOT EXISTS (SELECT 1 FROM own_sales s WHERE s.item_id = l.id)
       AND NOT EXISTS (SELECT 1 FROM inv_listings x JOIN inv_listing_items li ON li.listing_id = x.id WHERE x.channel = 'tradera' AND x.account = '' AND x.external_id = l.id)
     ORDER BY l.title`,
    own.id,
  );
  const known = new Set((await all(db, "SELECT external_id FROM inv_listings WHERE channel = 'tradera' AND account = ''")).map((r) => r.external_id));
  const fresh = rows.filter((r) => !known.has(String(r.id)));
  if (body.dry_run !== false) return { without_items: rows.length, new_listings: fresh.length };
  const stmts = fresh.map((r) =>
    db
      .prepare(
        `INSERT INTO inv_listings (channel, account, external_id, title, price_ore, url, status, checked_at, created_at, updated_at)
         VALUES ('tradera', '', ?1, ?2, ?3, ?4, 'aktiv', ?5, ?5, ?5) ON CONFLICT (channel, account, external_id) DO NOTHING`,
      )
      .bind(String(r.id), r.title ?? null, r.price != null ? Math.round(Number(r.price) * 100) : null, r.url ?? null, now),
  );
  for (let i = 0; i < stmts.length; i += 100) await db.batch(stmts.slice(i, i + 100));
  return { without_items: rows.length, added: fresh.length };
}

// Vinteds dataexport (index.html, "Annonser"): appen läser filen i telefonen och skickar
// annons-ID, rubrik, pris och datum. Exporten säger inte vilka som är sålda, så de
// stäms av mot dina Vinted-försäljningar i Verksamheten (samma rubrik, såld efter att
// annonsen lades upp). Varje försäljning räknas bara mot en annons.
async function importVintedListings(db, body, now) {
  const input = (Array.isArray(body.listings) ? body.listings : []).slice(0, 2000);
  const known = new Set((await all(db, "SELECT external_id FROM inv_listings WHERE channel = 'vinted' AND account = ''")).map((r) => r.external_id));
  // Försäljningar ur exportens Beställningar (om filen valts), annars Verksamheten.
  const given = Array.isArray(body.sold) ? body.sold.slice(0, 5000) : null;
  const sales = given
    ? given.map((x, i) => ({ id: `e${i}`, sold_at: String(x.sold_at ?? ""), title: String(x.title ?? "") })).sort((a, b) => a.sold_at.localeCompare(b.sold_at))
    : await all(db, "SELECT id, sold_at, title FROM sales WHERE platform = 'vinted' ORDER BY sold_at");
  const usedSale = new Set();
  const seen = new Set();
  const rows = [];
  const sorted = [...input].sort((a, b) => String(a.created ?? "").localeCompare(String(b.created ?? "")));
  for (const l of sorted) {
    const id = String(l.external_id ?? "").trim();
    const row = { external_id: id, title: String(l.title ?? "").slice(0, 200), price_ore: Number.isFinite(l.price_ore) ? Math.round(l.price_ore) : null, created: String(l.created ?? "").slice(0, 10) || null };
    if (!/^\d{5,}$/.test(id) || seen.has(id)) {
      rows.push({ ...row, status: "fel", reason: seen.has(id) ? "dubblett i filen" : "annons-ID saknas" });
      continue;
    }
    seen.add(id);
    if (known.has(id)) {
      rows.push({ ...row, status: "finns", reason: "finns redan i lagret" });
      continue;
    }
    const sale = sales.find((s) => !usedSale.has(s.id) && norm(s.title) === norm(row.title) && (!row.created || s.sold_at >= row.created));
    if (sale) {
      usedSale.add(sale.id);
      rows.push({ ...row, status: "såld", reason: `såld ${sale.sold_at} enligt ${given ? "Vinteds beställningar" : "Verksamheten"}` });
      continue;
    }
    rows.push({ ...row, status: "ny", reason: "läggs i Låda för låda" });
  }
  const counts = {};
  for (const r of rows) counts[r.status] = (counts[r.status] ?? 0) + 1;
  if (body.dry_run !== false) return { counts, rows, sold_source: given ? "export" : "verksamheten" };
  const fresh = rows.filter((r) => r.status === "ny");
  const stmts = fresh.map((r) =>
    db
      .prepare(
        `INSERT INTO inv_listings (channel, account, external_id, title, price_ore, url, status, first_published_at, checked_at, created_at, updated_at)
         VALUES ('vinted', '', ?1, ?2, ?3, ?4, 'aktiv', ?5, ?6, ?6, ?6) ON CONFLICT (channel, account, external_id) DO NOTHING`,
      )
      .bind(r.external_id, r.title || null, r.price_ore, `https://www.vinted.se/items/${r.external_id}`, r.created, now),
  );
  for (let i = 0; i < stmts.length; i += 100) await db.batch(stmts.slice(i, i + 100));
  return { counts, added: fresh.length };
}

// Bilder till exemplar som saknar bild, från annonsen de är kopplade till.
// Vinted: appen läser zip-filen i telefonen och skickar bara första bilden.
// Tradera: workern hämtar första bilden ur annonsen (Traderas API) och kopierar den.
// Befintliga bilder skrivs aldrig över.
const imageless = (db, channel, externalId) =>
  all(
    db,
    `SELECT DISTINCT i.id, i.purchase_id FROM inv_listings l
       JOIN inv_listing_items x ON x.listing_id = l.id
       JOIN inventory_items i ON i.id = x.item_id
      WHERE l.channel = ?1 AND l.account = '' AND l.external_id = ?2 AND i.image IS NULL`,
    channel,
    externalId,
  );

const imageTargets = (channel) => async (db) => {
  const rows = await all(
    db,
    `SELECT DISTINCT l.external_id FROM inv_listings l
       JOIN inv_listing_items x ON x.listing_id = l.id
       JOIN inventory_items i ON i.id = x.item_id
      WHERE l.channel = ?1 AND l.account = '' AND i.image IS NULL`,
    channel,
  );
  return { external_ids: rows.map((r) => r.external_id) };
};

// getBytes() hämtar bilden först när det är klart att den behövs.
async function setListingImage(db, body, now, channel, getBytes, putImage) {
  const id = String(body.external_id ?? "");
  if (!/^\d{1,20}$/.test(id)) throw new Error("Ogiltigt annons-ID");
  const items = await imageless(db, channel, id);
  if (!items.length) return { updated: 0 };
  const bytes = await getBytes(id);
  if (!bytes) return { updated: 0, no_image: true };
  const key = await putImage(`inv/${channel}/${id}.jpg`, bytes);
  const url = `${String(body.image_base ?? "").replace(/\/$/, "")}/${key}`;
  await db.batch(
    items.flatMap((it) => [
      db.prepare("UPDATE inventory_items SET image = ?2, updated_at = ?3 WHERE id = ?1 AND image IS NULL").bind(it.id, url, now),
      db
        .prepare("INSERT INTO inventory_events (at, item_id, purchase_id, kind, old_value, new_value, reason, source, ref) VALUES (?1, ?2, ?3, 'ändrad', NULL, ?4, ?5, 'import', ?6)")
        .bind(now, it.id, it.purchase_id, url, channel === "vinted" ? "bild från Vinteds export" : "bild från Tradera-annonsen", id),
    ]),
  );
  return { updated: items.length, image: url };
}

export const vintedImage = (db, body, now, putImage) => setListingImage(db, body, now, "vinted", async () => body.image, putImage);

// fetchImage(id) → bildens bytes (eller null om annonsen saknar bild).
export const traderaImage = (db, body, now, fetchImage, putImage) => setListingImage(db, body, now, "tradera", fetchImage, putImage);

// Etapp 3: foto från kameran till ett exemplar. Appen skalar ned bilden i telefonen
// (högst 1200 px) och skickar den; den sparas i R2 med ett unikt namn och ersätter
// exemplarets bild. Ändringen loggas i historiken med den gamla bilden.
export async function itemPhoto(db, body, now, putImage) {
  const id = String(body.item_id ?? "");
  const item = await one(db, "SELECT id, purchase_id, image FROM inventory_items WHERE id = ?1", id);
  if (!item) throw new Error("Exemplaret finns inte");
  const key = await putImage(`inv/items/${id}-${Date.parse(now).toString(36)}.jpg`, body.image);
  const url = `${String(body.image_base ?? "").replace(/\/$/, "")}/${key}`;
  await db.batch([
    db.prepare("UPDATE inventory_items SET image = ?2, updated_at = ?3 WHERE id = ?1").bind(id, url, now),
    db
      .prepare("INSERT INTO inventory_events (at, item_id, purchase_id, kind, old_value, new_value, reason, source) VALUES (?1, ?2, ?3, 'ändrad', ?4, ?5, 'foto', 'app')")
      .bind(now, id, item.purchase_id, item.image, url),
  ]);
  return { image: url };
}

export const APP_ADS_OPS = {
  import_app_ads: importAppAds,
  import_tradera_listings: importTraderaListings,
  import_vinted_listings: importVintedListings,
  vinted_image_targets: imageTargets("vinted"),
  tradera_image_targets: imageTargets("tradera"),
  tradera_sales_sync: async (db, body, now) => ({
    ...(await syncTraderaSales(db, now)),
    vinted: await syncVintedSales(db, now),
    tradera_orders: (await one(db, "SELECT COUNT(*) AS n FROM inv_orders WHERE channel = 'tradera'")).n,
  }),
};
