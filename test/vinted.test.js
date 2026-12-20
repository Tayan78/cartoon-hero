// Vinted-kön: från mobilfoto till publicerad annons, och försäljningsmejlet tillbaka
// till rätt exemplar. Bara syntetiska data: inga riktiga annonser publiceras.
import { test } from "node:test";
import assert from "node:assert/strict";
import { fakeD1 } from "./helpers/fake-d1.js";
import { inventory } from "../worker/src/inventory.js";
import { books } from "../worker/src/books.js";
import { vinted } from "../worker/src/vinted.js";
import { matchVintedSale, parseVintedUrl, priceText, refsIn, vintedTitle } from "../public/vinted-ref.js";

const NOW = "2026-12-20T09:00:00.000Z";
const LATER = "2026-12-20T10:00:00.000Z";
const BASE = "Schleich Horse Club Hannah";

function env(db) {
  const store = new Map([
    ["ads/G1/1.jpg", new Uint8Array([0xff, 0xd8, 0xff, 1, 2, 3])],
    ["ads/G1/2.jpg", new Uint8Array([0xff, 0xd8, 0xff, 4, 5, 6])],
  ]);
  return { DB: db, IMAGE_BASE: "https://bilder.test", IMAGES: { get: async (k) => (store.has(k) ? { arrayBuffer: async () => store.get(k).buffer, httpMetadata: { contentType: "image/jpeg" } } : null) } };
}
const vq = (e, body, now = NOW) => vinted(e, body, now);

async function seed() {
  const db = fakeD1();
  db.sqlite.prepare("INSERT INTO purchases (id, created_at, bought_at, source, title, price, item_count, status) VALUES (1, ?1, '2026-11-01', 'blocket', 'Hästlåda', 300, 3, 'öppen')").run(NOW);
  await inventory(db, { op: "receive", purchase_id: 1, receipt_id: "R1", count: 3, location: "A3" }, NOW);
  const ad = db.sqlite.prepare("INSERT INTO ads (id, created_at, updated_at, status, settings, images, title, description, price, source) VALUES (?1, ?2, ?2, ?3, ?4, ?5, ?6, ?7, ?8, 'app')");
  // Två exemplar av samma modell med samma grundrubrik men olika bilder och ID.
  ad.run("G1", NOW, "Klar", JSON.stringify({ inv_item: "S00001" }), JSON.stringify(["ads/G1/1.jpg", "ads/G1/2.jpg"]), BASE, "Fin häst. Hyvä kunto, äöå ÄÖÅ.", 129);
  ad.run("G2", NOW, "Klar", JSON.stringify({ inv_item: "S00002" }), JSON.stringify(["ads/G2/1.jpg"]), BASE, "Andra hästen.", 119);
  ad.run("G3", NOW, "Bearbetas", JSON.stringify({}), JSON.stringify([]), "", "", null);
  return db;
}

test("rubriken: lager-ID exakt en gång, plats reserverad, konflikt stoppar", () => {
  assert.equal(vintedTitle(BASE, "S00342").title, `${BASE} – S00342`);
  assert.equal(vintedTitle(`${BASE} – S00342`, "S00342").title, `${BASE} – S00342`, "aldrig två gånger");
  assert.equal(vintedTitle(`${BASE} - S00342 – S00342`, "S00342").title, `${BASE} – S00342`);
  const long = vintedTitle("Schleich Horse Club Hannah och Cayenne med sadel, träns och schabrak i fint skick", "S00342");
  assert.equal(long.title.length <= 80, true);
  assert.equal(long.shortened, true);
  assert.match(long.title, / – S00342$/);
  assert.match(vintedTitle(`${BASE} – S00001`, "S00342").conflict, /S00001/);
  assert.equal(vintedTitle("Hevonen ÄÖÅ äöå", "S00342").title, "Hevonen ÄÖÅ äöå – S00342", "finska tecken bevaras");
  assert.deepEqual(refsIn("Häst – S00342 och S00343, ej S1234 eller XS00344"), ["S00342", "S00343"]);
  assert.equal(priceText("129"), "129");
  assert.equal(priceText(129.4), "129");
  assert.equal(parseVintedUrl("https://www.vinted.se/items/4455667788-schleich-hast?ref=x").external_id, "4455667788");
  assert.equal(parseVintedUrl("https://www.vinted.fi/items/123456789").external_id, "123456789");
  assert.equal(parseVintedUrl("https://evil.example/items/123456").ok, false);
  assert.equal(parseVintedUrl("").ok, true);
});

test("kön: läggs till en gång, delas mellan enheter, hoppa över flyttar sist och redigering sparas", async () => {
  const db = await seed();
  const e = env(db);
  assert.equal((await vq(e, { op: "vq_add", ad_ids: ["G1", "G2", "G3"] })).added, 3);
  assert.equal((await vq(e, { op: "vq_add", ad_ids: ["G1"] })).added, 0, "samma annons två gånger");
  let q = await vq(e, { op: "vq_list", location: "A3" });
  assert.deepEqual(q.items.map((i) => i.ad_id), ["G1", "G2"]);
  assert.equal(q.items[0].vinted_title, `${BASE} – S00001`);
  assert.equal(q.items[1].vinted_title, `${BASE} – S00002`);
  assert.deepEqual(q.items[0].images.map((i) => i.url), ["https://bilder.test/ads/G1/1.jpg", "https://bilder.test/ads/G1/2.jpg"], "huvudbilden först");
  const all = await vq(e, { op: "vq_list" });
  const g3 = all.items.find((i) => i.ad_id === "G3");
  assert.deepEqual(g3.missing, ["bilder", "lagerkoppling"]);
  assert.equal(g3.text_pending, true);
  assert.deepEqual(all.boxes.map((b) => [b.location, b.total, b.left]), [["A3", 2, 2], [null, 1, 1]]);
  // Redigering på datorn: grundrubriken i annonsen (andra kanaler) ändras inte.
  const saved = await vq(e, { op: "vq_save", ad_id: "G1", title: "Schleich Hannah häst", price: "139" });
  assert.equal(saved.item.vinted_title, "Schleich Hannah häst – S00001");
  assert.equal(saved.item.price, 139);
  assert.equal(db.sqlite.prepare("SELECT title FROM ads WHERE id = 'G1'").get().title, BASE);
  await assert.rejects(vq(e, { op: "vq_save", ad_id: "G1", price: "0" }), /heltal/);
  // Hoppa över: sist i kön, inte publicerad, visas som överhoppad.
  await vq(e, { op: "vq_skip", ad_id: "G1" });
  q = await vq(e, { op: "vq_list", location: "A3" });
  assert.deepEqual(q.items.map((i) => [i.ad_id, i.state]), [["G2", "redo"], ["G1", "överhoppad"]]);
  assert.equal(q.published, 0);
  // Öppnat på en enhet syns som aktuellt på en annan.
  await vq(e, { op: "vq_open", ad_id: "G2" });
  assert.equal((await vq(e, { op: "vq_list" })).current, "G2");
});

test("bilder hämtas ur appens lagring, bara för annonser i kön, och fel bild anges", async () => {
  const db = await seed();
  const e = env(db);
  await assert.rejects(vq(e, { op: "vq_image", ad_id: "G1", n: 0 }), /inte i Vinted-kön/);
  await vq(e, { op: "vq_add", ad_ids: ["G1", "G2"] });
  const img = await vq(e, { op: "vq_image", ad_id: "G1", n: 0 });
  assert.equal(img.count, 2);
  assert.deepEqual([...Buffer.from(img.data, "base64")].slice(0, 3), [0xff, 0xd8, 0xff]);
  await assert.rejects(vq(e, { op: "vq_image", ad_id: "G2", n: 0 }), /Bild 1 hittades inte/);
  await assert.rejects(vq(e, { op: "vq_image", ad_id: "G1", n: 5 }), /Bild 6 saknas/);
  const sig = (await vq(e, { op: "vq_item", ad_id: "G1" })).item.images_sig;
  await vq(e, { op: "vq_saved", ad_id: "G1", sig });
  assert.equal((await vq(e, { op: "vq_item", ad_id: "G1" })).item.images_saved, true);
  // Ändrad bilduppsättning: sparat gäller inte längre.
  db.sqlite.prepare("UPDATE ads SET images = ?1 WHERE id = 'G1'").run(JSON.stringify(["ads/G1/2.jpg"]));
  assert.equal((await vq(e, { op: "vq_item", ad_id: "G1" })).item.images_saved, false);
});

test("Publicerad – nästa: en gång vid dubbelklick, kopiering ändrar inget, ingen försäljning", async () => {
  const db = await seed();
  const e = env(db);
  await vq(e, { op: "vq_add", ad_ids: ["G1", "G2"] });
  await vq(e, { op: "vq_open", ad_id: "G1" });
  await vq(e, { op: "vq_saved", ad_id: "G1", sig: "x" });
  assert.equal(db.sqlite.prepare("SELECT COUNT(*) AS n FROM inv_listings").get().n, 0, "öppna och spara bilder publicerar inget");
  await assert.rejects(vq(e, { op: "vq_confirm", ad_id: "G1", url: "https://example.com/x" }), /länk till vinted/);
  const [a, b] = await Promise.all([
    vq(e, { op: "vq_confirm", ad_id: "G1", title: `${BASE} – S00001`, price: 129, url: "https://www.vinted.se/items/4455667788-hannah" }),
    vq(e, { op: "vq_confirm", ad_id: "G1", title: `${BASE} – S00001`, price: 129, url: "https://www.vinted.se/items/4455667788-hannah" }),
  ]);
  assert.equal([a, b].filter((r) => r.confirmed).length, 1);
  assert.equal([a, b].filter((r) => r.repeated).length, 1);
  const l = db.sqlite.prepare("SELECT channel, external_id, title, price_ore, status, url FROM inv_listings").all();
  assert.deepEqual(l.map((x) => ({ ...x })), [{ channel: "vinted", external_id: "4455667788", title: `${BASE} – S00001`, price_ore: 12900, status: "aktiv", url: "https://www.vinted.se/items/4455667788-hannah" }]);
  assert.deepEqual(db.sqlite.prepare("SELECT item_id FROM inv_listing_items").all().map((r) => r.item_id), ["S00001"]);
  assert.equal(db.sqlite.prepare("SELECT COUNT(*) AS n FROM inv_orders").get().n, 0, "publicering är ingen försäljning");
  // Omförsök efter nätverksfel: samma svar, inget nytt.
  assert.equal((await vq(e, { op: "vq_confirm", ad_id: "G1" }, LATER)).repeated, true);
  // Rättad rubrik och pris (ändrat direkt på Vinted) sparas exakt, utan länk.
  const c = await vq(e, { op: "vq_confirm", ad_id: "G2", title: `Schleich Hannah – S00002`, price: 109 }, LATER);
  assert.equal(c.confirmed, true);
  assert.deepEqual({ ...db.sqlite.prepare("SELECT external_id, title, price_ore FROM inv_listings WHERE external_id LIKE 'app:%'").get() }, { external_id: "app:G2", title: "Schleich Hannah – S00002", price_ore: 10900 });
  const q = await vq(e, { op: "vq_list", location: "A3" });
  assert.deepEqual([q.items.length, q.published], [0, 2]);
  assert.equal(q.recent[0].published_title, "Schleich Hannah – S00002");
});

test("bekräftelse blockeras: såld på annan kanal, redan på Vinted, fel lager-ID i rubriken", async () => {
  const db = await seed();
  const e = env(db);
  await vq(e, { op: "vq_add", ad_ids: ["G1", "G2", "G3"] });
  // S00001 säljs på Tradera medan utkastet är öppet.
  await inventory(db, { op: "link", channel: "tradera", external_id: "7001", title: BASE, item_ids: ["S00001"] }, NOW);
  await inventory(db, { op: "sale", channel: "tradera", external_order_id: "T1", lines: [{ external_id: "7001", price: 150 }] }, NOW);
  const item = (await vq(e, { op: "vq_item", ad_id: "G1" })).item;
  assert.match(item.blocked, /reserverad/);
  const r = await vq(e, { op: "vq_confirm", ad_id: "G1", price: 129 });
  assert.equal(r.blocked, true);
  assert.equal(db.sqlite.prepare("SELECT COUNT(*) AS n FROM inv_listings WHERE channel = 'vinted'").get().n, 0);
  // S00002 har redan en aktiv Vinted-annons (t.ex. från exporten): ingen dubbelpublicering.
  await inventory(db, { op: "link", channel: "vinted", external_id: "880002", title: BASE, item_ids: ["S00002"] }, NOW);
  assert.match((await vq(e, { op: "vq_confirm", ad_id: "G2" })).error, /redan en aktiv Vinted-annons \(880002\)/);
  // Utan lagerkoppling, och med annat lager-ID i rubriken.
  assert.match((await vq(e, { op: "vq_confirm", ad_id: "G3", price: 50, title: "x" })).error, /lagerkoppling/);
  db.sqlite.prepare("DELETE FROM inv_listing_items WHERE item_id = 'S00002'").run();
  assert.match((await vq(e, { op: "vq_confirm", ad_id: "G2", title: `${BASE} – S00001` })).error, /S00001 men varan är S00002/);
});

// Försäljningsmejlet: samma rubrik på två exemplar, där den första annonsen är äldre.
async function published() {
  const db = await seed();
  const e = env(db);
  await vq(e, { op: "vq_add", ad_ids: ["G1", "G2"] });
  await vq(e, { op: "vq_confirm", ad_id: "G1", price: 129, url: "https://www.vinted.se/items/1000001" }, "2026-12-01T10:00:00.000Z");
  await vq(e, { op: "vq_confirm", ad_id: "G2", price: 119, url: "https://www.vinted.se/items/1000002" }, "2026-12-05T10:00:00.000Z");
  return db;
}
const importSales = (db, rows) => books(db, { op: "sales_import", text: JSON.stringify(rows) }, NOW);
const itemOfOrder = (db) => db.sqlite.prepare("SELECT li.item_id FROM inv_order_line_items li JOIN inv_order_lines l ON l.id = li.line_id ORDER BY l.id").all().map((r) => r.item_id);

test("mejlet för det andra exemplaret väljer rätt vara trots äldre annons, och samma mejl två gånger gör inget", async () => {
  const db = await published();
  // Anonymiserad rad som Gmail-importen ger för "Du har sålt en artikel på Vinted".
  const rows = [{ sold_at: "2026-12-19", platform: "vinted", price: 119, title: `${BASE} – S00002`, ref: "gmail:anon-1" }];
  const r = await importSales(db, rows);
  assert.equal(r.inventory.created, 1);
  assert.deepEqual(itemOfOrder(db), ["S00002"]);
  assert.equal(db.sqlite.prepare("SELECT total_ore FROM inv_orders").get().total_ore, 11900, "verkligt försäljningspris från mejlet");
  const again = await importSales(db, rows);
  assert.equal(again.added, 0);
  assert.equal(db.sqlite.prepare("SELECT COUNT(*) AS n FROM inv_orders").get().n, 1);
  // Samma försäljning med ny mejlreferens: exemplaret har ingen aktiv annons kvar → granskning, ingen dubbelorder.
  const dup = await importSales(db, [{ ...rows[0], ref: "gmail:anon-1b" }]);
  assert.equal(dup.inventory.created, 0);
  assert.equal(db.sqlite.prepare("SELECT COUNT(*) AS n FROM inv_orders").get().n, 1);
});

test("ofullständigt mejl, motstridiga ID och lika rubriker utan ID blir en granskning; entydiga äldre matchas", async () => {
  const db = await published();
  const r = await importSales(db, [
    { sold_at: "2026-12-19", platform: "vinted", price: 129, title: `${BASE} – S000`, ref: "gmail:cut" },
    { sold_at: "2026-12-19", platform: "vinted", price: 129, title: `${BASE} – S00001 S00002`, ref: "gmail:two" },
    { sold_at: "2026-12-19", platform: "vinted", price: 99, title: "Bundle med 2 artiklar", ref: "gmail:bundle" },
  ]);
  assert.deepEqual([r.inventory.created, r.inventory.review, r.inventory.bundles], [0, 2, 1]);
  const notes = (await inventory(db, { op: "tasks" }, NOW)).tasks.map((t) => t.note).join("\n");
  assert.match(notes, /avklippt.*Möjliga exemplar: S00001 \(A3\), S00002 \(A3\)/);
  assert.match(notes, /motstridiga lager-ID/);
  assert.equal(db.sqlite.prepare("SELECT COUNT(*) AS n FROM inv_reservations").get().n, 0, "inget reserveras på chans");
  // Äldre annonser utan lager-ID: två lika → granskning, en entydig → order.
  await inventory(db, { op: "link", channel: "vinted", external_id: "77", title: "Schleich ko", item_ids: ["S00003"] }, NOW);
  const m = matchVintedSale({ title: "Schleich Horse Club Hannah", sold_at: "2026-12-19" }, [
    { id: 1, title: BASE, items: ["S00001"] },
    { id: 2, title: BASE, items: ["S00002"] },
  ]);
  assert.equal(m.kind, "review");
  const old = await importSales(db, [{ sold_at: "2026-12-19", platform: "vinted", price: 60, title: "schleich  KO", ref: "gmail:ko" }]);
  assert.equal(old.inventory.created, 1);
  assert.deepEqual(itemOfOrder(db), ["S00003"]);
});
