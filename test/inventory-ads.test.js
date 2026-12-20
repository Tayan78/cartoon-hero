// Startlager från appens egna annonser (syntetiska data).
import { test } from "node:test";
import assert from "node:assert/strict";
import { fakeD1 } from "./helpers/fake-d1.js";
import { inventory } from "../worker/src/inventory.js";
import { APP_ADS_OPS } from "../worker/src/inventory-ads.js";

const NOW = "2026-12-19T12:00:00.000Z";
const inv = (db, body) => inventory(db, { image_base: "https://bilder.test", ...body }, NOW, APP_ADS_OPS);

function seed() {
  const db = fakeD1();
  const x = (sql, ...a) => db.sqlite.prepare(sql).run(...a);
  x("INSERT INTO purchases (id, created_at, bought_at, source, title, price, item_count, status) VALUES (1, ?1, '2026-11-01', 'blocket', 'Hästlåda', 300, 3, 'öppen')", NOW);
  x("INSERT INTO sellers (id, alias, own) VALUES ('s1', 'Jag', 1)");
  const ad = (id, title, extra = {}) =>
    x(
      "INSERT INTO ads (id, status, title, confirmed, model_number, images, price, purchase_id, tradera_item_id, published_via, exported_at) VALUES (?1, 'Exporterad', ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)",
      id, title, extra.confirmed ?? null, extra.model ?? null, JSON.stringify(extra.images ?? [`ads/${id}/1.jpg`]), extra.price ?? 99, extra.purchase ?? null, extra.tid ?? null, extra.via ?? null, NOW,
    );
  const listing = (id, title, status, price = 99) => x("INSERT INTO listings (id, seller_id, title, status, price, url) VALUES (?1, 's1', ?2, ?3, ?4, ?5)", id, title, status, price, `https://tradera.test/${id}`);
  ad("G1", "Schleich häst 13811", { tid: "5001", via: "api", purchase: 1, confirmed: "13811" });
  ad("G2", "Schleich föl 13812", { via: "prolister", purchase: 1, model: "13812" });
  ad("G3", "Schleich hingst 13813", { via: "prolister", purchase: 1 });
  ad("G4", "Schleich sto 13814", { via: "prolister" });
  ad("G5", "Schleich ponny 13815", { tid: "5005", via: "api" });
  ad("G6", "Schleich ändrad rubrik", { via: "prolister" });
  x("INSERT INTO ads (id, status, title) VALUES ('G7', 'Godkänd', 'inte publicerad')");
  listing("5001", "Schleich häst 13811", "Aktiv");
  listing("5002", "Schleich föl 13812", "Aktiv", 129);
  listing("5003", "Schleich hingst 13813", "Såld");
  listing("5004", "Schleich sto 13814", "Aktiv");
  x("INSERT INTO own_sales (order_id, item_id, title, quantity, unit_price) VALUES (1, '5005', 'Schleich ponny 13815', 1, 99)");
  return db;
}

test("Förhandsgranskning: API och ProLister matchas, sålda och osäkra hoppas över", async () => {
  const db = seed();
  const r = await inv(db, { op: "import_app_ads" });
  assert.deepEqual(r.counts, { ny: 3, såld: 2, osäker: 1 });
  const by = Object.fromEntries(r.rows.map((x) => [x.ad_id, x]));
  assert.equal(by.G1.listing.external_id, "5001");
  assert.equal(by.G2.listing.external_id, "5002");
  assert.equal(by.G2.listing.price_ore, 12900);
  assert.equal(by.G3.status, "såld");
  assert.equal(by.G5.status, "såld");
  assert.equal(by.G6.status, "osäker");
  assert.equal(by.G1.image, "https://bilder.test/ads/G1/1.jpg");
  assert.equal((await db.prepare("SELECT COUNT(*) AS n FROM inventory_items").all()).results[0].n, 0, "förhandsgranskningen skriver inget");
});

test("Hämtning: exemplar utan plats, i rätt inköp, kopplade; igen skapar inget nytt", async () => {
  const db = seed();
  const r = await inv(db, { op: "import_app_ads", dry_run: false });
  assert.equal(r.created, 3);
  assert.equal(r.linked, 3);
  const items = (await inv(db, { op: "items", filter: "saknar_plats" })).items;
  assert.equal(items.length, 3);
  const g1 = items.find((i) => i.title === "Schleich häst 13811");
  assert.equal(g1.model_number, "13811");
  assert.equal(g1.image, "https://bilder.test/ads/G1/1.jpg");
  assert.equal(g1.purchase_id, 1);
  assert.equal(g1.cost_source, "preliminär");
  assert.equal(g1.channels, "tradera");
  const inPurchase = items.filter((i) => i.purchase_id === 1).map((i) => i.cost_ore);
  assert.deepEqual(inPurchase, [15000, 15000], "300 kr fördelas på de två exemplaren i inköpet");
  const g4 = items.find((i) => i.title === "Schleich sto 13814");
  assert.equal(g4.batch_code, "INGÅENDE-LAGER-2026");
  assert.equal(g4.cost_ore, null);

  const again = await inv(db, { op: "import_app_ads", dry_run: false });
  assert.equal(again.created, 0);
  const pre = await inv(db, { op: "import_app_ads" });
  assert.equal(pre.counts.finns, 3);
  assert.equal(pre.counts.ny, undefined);
});

test("Osäkra kan tas med utan koppling, och i omgångar per annons-id", async () => {
  const db = seed();
  const a = await inv(db, { op: "import_app_ads", dry_run: false, ad_ids: ["G1"] });
  assert.equal(a.created, 1);
  const b = await inv(db, { op: "import_app_ads", dry_run: false, ad_ids: ["G6"], include_uncertain: true });
  assert.equal(b.created, 1);
  assert.equal(b.linked, 0);
  const left = await inv(db, { op: "import_app_ads" });
  assert.deepEqual(left.counts, { finns: 2, ny: 2, såld: 2 });
});

test("En annons som redan har exemplar (via låda för låda) får inget nytt", async () => {
  const db = seed();
  await inventory(db, { op: "receive", purchase_id: 1, receipt_id: "R1", count: 1, location: "A01" }, NOW);
  await inventory(db, { op: "link", channel: "tradera", external_id: "5002", item_ids: ["S00001"] }, NOW);
  const r = await inv(db, { op: "import_app_ads" });
  assert.equal(r.rows.find((x) => x.ad_id === "G2").status, "finns");
});

test("Övriga Tradera-annonser hamnar i Låda för låda, utan sålda och utan dubbletter", async () => {
  const db = seed();
  db.sqlite.prepare("INSERT INTO listings (id, seller_id, title, status, price) VALUES ('5100', 's1', 'Schleich gammal annons 13700', 'Aktiv', 79)").run();
  db.sqlite.prepare("INSERT INTO listings (id, seller_id, title, status, price) VALUES ('5101', 's2', 'Någon annans', 'Aktiv', 50)").run();
  await inv(db, { op: "import_app_ads", dry_run: false });
  const pre = await inv(db, { op: "import_tradera_listings" });
  assert.deepEqual(pre, { without_items: 1, new_listings: 1 }, "bara egen aktiv annons utan exemplar (5001, 5002, 5004 har exemplar; 5003 såld)");
  const r = await inv(db, { op: "import_tradera_listings", dry_run: false });
  assert.equal(r.added, 1);
  assert.equal((await inv(db, { op: "import_tradera_listings", dry_run: false })).added, 0);
  const boxes = (await inventory(db, { op: "import_boxes" }, NOW, (await import("../worker/src/inventory-import.js")).IMPORT_OPS)).listings;
  assert.deepEqual(boxes.map((b) => [b.external_id, b.price_ore]), [["5100", 7900]]);
  const made = await inventory(db, { op: "import_create_items", listing_id: boxes[0].id, count: 2, location: "B02" }, NOW, (await import("../worker/src/inventory-import.js")).IMPORT_OPS);
  assert.equal(made.created.length, 2);
  const items = (await inv(db, { op: "items", location: "B02" })).items;
  assert.equal(items[0].model_number, "13700");
});

test("Låda för låda utan låda: exemplaret skapas utan plats och syns under Saknar plats", async () => {
  const db = seed();
  const ops = (await import("../worker/src/inventory-import.js")).IMPORT_OPS;
  await inv(db, { op: "import_tradera_listings", dry_run: false });
  const box = (await inventory(db, { op: "import_boxes" }, NOW, ops)).listings[0];
  const made = await inventory(db, { op: "import_create_items", listing_id: box.id, count: 1 }, NOW, ops);
  assert.equal(made.created.length, 1);
  const again = await inventory(db, { op: "import_create_items", listing_id: box.id, count: 1 }, NOW, ops);
  assert.equal(again.repeated, true, "samma annons två gånger skapar inget nytt");
  const items = (await inv(db, { op: "items", filter: "saknar_plats" })).items;
  assert.ok(items.some((i) => i.id === made.created[0] && i.channels === "tradera"));
});

// Syntetisk Vinted-export i samma form som Vinteds index.html.
const vintedCell = (id, title, brand, price, created) => `<div class="cell" itemscope>
  <div class="cell-header" itemprop="title"> ${title} </div>
  <div class="cell-description">Varumärke: <span itemprop="brand"> ${brand} </span></div>
  <div class="cell-description">Skick: <span itemprop="status"> Mycket bra </span></div>
  <div class="cell-description">Uppladdningsdatum: <span itemprop="created_at"> ${created} 16:38:54 +0100 </span></div>
  <div class="cell-description">Pris: <span itemprop="order_value"> ${price} SEK </span></div>
  <div class="cell-images" itemscope><div class="cell-images__item"><a href="photos/${id}/01_x.webp"><img src="photos/${id}/01_x.webp" itemprop="item_photo"></a></div></div>
</div>`;
export const VINTED_HTML = `<html><body><div class="cell"><div class="cell-header cell-header--large"> Annonser </div></div>
${vintedCell("4970227283", "Schleich Kanin Liggande", "Schleich", "70.0", "2024-09-01")}
${vintedCell("5087036686", "Schleich riddare &amp; häst", "Schleich", "50.0", "2024-09-22")}
${vintedCell("5100000001", "Lattjo Laban spel", "", "25.0", "2024-03-10")}
${vintedCell("5200000002", "Häst", "Schleich", "45.5", "2025-01-03")}
</body></html>`;

test("Vinted-export: parsern läser id, rubrik, pris och datum", async () => {
  const { parseVintedExport, isSchleich } = await import("../public/vinted-export.js");
  const rows = parseVintedExport(VINTED_HTML);
  assert.equal(rows.length, 4);
  assert.deepEqual(rows[1], { external_id: "5087036686", title: "Schleich riddare & häst", brand: "Schleich", condition: "Mycket bra", price_ore: 5000, created: "2024-09-22" });
  assert.equal(rows[3].price_ore, 4550);
  assert.deepEqual(rows.filter(isSchleich).map((r) => r.external_id), ["4970227283", "5087036686", "5200000002"]);
  assert.throws(() => parseVintedExport("<html></html>"), /Vinteds dataexport/);
});

test("Vinted-export: sålda enligt Verksamheten hoppas över, resten till Låda för låda, utan dubbletter", async () => {
  const db = seed();
  const { parseVintedExport, isSchleich } = await import("../public/vinted-export.js");
  const listings = parseVintedExport(VINTED_HTML).filter(isSchleich);
  db.sqlite.prepare("INSERT INTO sales (created_at, sold_at, platform, title, price) VALUES (?1, '2024-10-01', 'vinted', 'Schleich Kanin Liggande', 70)").run(NOW);
  db.sqlite.prepare("INSERT INTO sales (created_at, sold_at, platform, title, price) VALUES (?1, '2024-01-01', 'vinted', 'Häst', 40)").run(NOW);
  const pre = await inv(db, { op: "import_vinted_listings", listings: [...listings, listings[1]] });
  assert.deepEqual(pre.counts, { såld: 1, ny: 2, fel: 1 }, "försäljning före uppladdning räknas inte; dubbletten i filen är fel");
  const r = await inv(db, { op: "import_vinted_listings", listings, dry_run: false });
  assert.equal(r.added, 2);
  const again = await inv(db, { op: "import_vinted_listings", listings });
  assert.equal(again.counts.finns, 2);
  const ops = (await import("../worker/src/inventory-import.js")).IMPORT_OPS;
  const boxes = (await inventory(db, { op: "import_boxes", q: "riddare" }, NOW, ops)).listings;
  assert.equal(boxes[0].channel, "vinted");
  assert.equal(boxes[0].url, "https://www.vinted.se/items/5087036686");
  assert.equal(boxes[0].price_ore, 5000);
});

test("Vinted-beställningar: bara dina slutförda försäljningar, aldrig köparens namn", async () => {
  const { parseVintedOrders, vintedFileKind, parseVintedExport, isSchleich } = await import("../public/vinted-export.js");
  const order = (seller, buyer, status, date, titles) => `<div class="cell" itemscope>
    <span itemprop="order_purchased"> ${date} 17:28:59 +0100 </span><span itemprop="status"> ${status} </span>
    <span itemprop="seller"> ${seller} </span><span itemprop="buyer"> ${buyer} </span>
    <ul itemprop="items">${titles.map((t) => `<li itemscope><span itemprop="item_title">${t}</span>: <span itemprop="item_price">10.0 SEK</span></li>`).join("")}</ul></div>`;
  const html = `<body>${order("jag", "Köpare Ett", "Beställningen är slutförd", "2024-10-01", ["Schleich Kanin Liggande", "Schleich riddare &amp; häst"])}
    ${order("jag", "Köpare Två", "Beställningen är avbruten", "2024-10-02", ["Häst"])}
    ${order("annan", "jag", "Beställningen är slutförd", "2024-10-03", ["Häst"])}
    ${order("jag", "Köpare Tre", "Beställningen är slutförd", "2024-10-04", ["Barnbok"])}</body>`;
  assert.equal(vintedFileKind(html), "orders");
  assert.equal(vintedFileKind(VINTED_HTML), "listings");
  const sold = parseVintedOrders(html);
  assert.deepEqual(sold, [
    { title: "Schleich Kanin Liggande", sold_at: "2024-10-01" },
    { title: "Schleich riddare & häst", sold_at: "2024-10-01" },
    { title: "Barnbok", sold_at: "2024-10-04" },
  ]);
  assert.ok(!JSON.stringify(sold).includes("Köpare"), "köparens namn följer aldrig med");
  const db = seed();
  const r = await inv(db, { op: "import_vinted_listings", listings: parseVintedExport(VINTED_HTML).filter(isSchleich), sold });
  assert.deepEqual(r.counts, { såld: 2, ny: 1 });
  assert.equal(r.sold_source, "export");
  assert.equal(r.rows.find((x) => x.status === "ny").title, "Häst", "avbruten och eget köp räknas inte som såld");
});

test("Lägg in alla: 50 annonser per anrop, ett exemplar var, utan låda och utan dubbletter", async () => {
  const db = seed();
  const ops = (await import("../worker/src/inventory-import.js")).IMPORT_OPS;
  for (let i = 0; i < 60; i++) db.sqlite.prepare("INSERT INTO listings (id, seller_id, title, status, price) VALUES (?1, 's1', ?2, 'Aktiv', 50)").run(String(9000 + i), `Schleich häst ${13700 + i}`);
  await inv(db, { op: "import_tradera_listings", dry_run: false });
  const ids = (await inventory(db, { op: "import_boxes" }, NOW, ops)).listings.map((l) => l.id);
  assert.equal(ids.length, 63);
  const a = await inventory(db, { op: "import_create_all", listing_ids: ids.slice(0, 50) }, NOW, ops);
  assert.deepEqual([a.created, a.listings], [50, 50]);
  const again = await inventory(db, { op: "import_create_all", listing_ids: ids.slice(0, 50) }, NOW, ops);
  assert.equal(again.created, 0, "samma omgång igen skapar inget");
  await inventory(db, { op: "import_create_all", listing_ids: ids.slice(50) }, NOW, ops);
  assert.equal((await inventory(db, { op: "import_boxes" }, NOW, ops)).listings.length, 0);
  const items = (await inv(db, { op: "items", filter: "saknar_plats", limit: 1000 })).items;
  assert.equal(items.length, 63);
  assert.ok(items.every((i) => i.channels === "tradera" && i.cost_source === "okänd"));
  assert.ok(items.some((i) => i.model_number === "13759"));
});

// En minimal zip-skrivare för testet (CRC kontrolleras inte av läsaren).
async function makeZip(files) {
  const { deflateRawSync } = await import("node:zlib");
  const local = [];
  const central = [];
  let offset = 0;
  for (const [name, text, deflate] of files) {
    const raw = Buffer.from(text);
    const data = deflate ? deflateRawSync(raw) : raw;
    const n = Buffer.from(name);
    const h = Buffer.alloc(30);
    h.writeUInt32LE(0x04034b50, 0); h.writeUInt16LE(deflate ? 8 : 0, 8); h.writeUInt32LE(data.length, 18); h.writeUInt32LE(raw.length, 22); h.writeUInt16LE(n.length, 26);
    const c = Buffer.alloc(46);
    c.writeUInt32LE(0x02014b50, 0); c.writeUInt16LE(deflate ? 8 : 0, 10); c.writeUInt32LE(data.length, 20); c.writeUInt32LE(raw.length, 24); c.writeUInt16LE(n.length, 28); c.writeUInt32LE(offset, 42);
    local.push(h, n, data);
    central.push(c, n);
    offset += h.length + n.length + data.length;
  }
  const cd = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(files.length, 8); end.writeUInt16LE(files.length, 10); end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(offset, 16);
  return new Blob([...local, cd, end]);
}

test("Vinted-bilder: zip läses bit för bit, första bilden per annons, bara exemplar utan bild", async () => {
  const { zipEntries, readEntry, vintedPhotos } = await import("../public/zip-read.js");
  const zip = await makeZip([
    ["tayan78/listings/index.html", "<html>", true],
    ["tayan78/listings/photos/123456789/20.jpeg", "andra", false],
    ["tayan78/listings/photos/123456789/3.jpeg", "första", true],
    ["tayan78/listings/photos/555555555/1.jpeg", "inte efterfrågad", false],
    ["tayan78/messages/köpare.txt", "privat", true],
  ]);
  const entries = await zipEntries(zip);
  assert.equal(entries.length, 5);
  const photos = vintedPhotos(entries, ["123456789", "987654321"]);
  assert.deepEqual([...photos.keys()], ["123456789"]);
  assert.equal(await (await readEntry(zip, photos.get("123456789"))).text(), "första", "lägst nummer, och deflate packas upp");
  assert.equal(await (await readEntry(zip, entries[1])).text(), "andra", "lagrad fil läses rakt av");

  const { vintedImage } = await import("../worker/src/inventory-ads.js");
  const db = seed();
  await inv(db, { op: "import_vinted_listings", listings: [{ external_id: "123456789", title: "Schleich häst", created: "2024-01-01" }, { external_id: "222222222", title: "Schleich ko", created: "2024-01-01" }], dry_run: false });
  const ops = (await import("../worker/src/inventory-import.js")).IMPORT_OPS;
  const ids = (await inventory(db, { op: "import_boxes" }, NOW, ops)).listings.map((l) => l.id);
  await inventory(db, { op: "import_create_all", listing_ids: ids }, NOW, ops);
  db.sqlite.prepare("UPDATE inventory_items SET image = 'https://bilder.test/egen.jpg' WHERE title = 'Schleich ko'").run();
  assert.deepEqual((await inv(db, { op: "vinted_image_targets" })).external_ids, ["123456789"], "exemplar med bild lämnas i fred");
  const puts = [];
  const put = async (key, image) => (puts.push([key, image]), key);
  const call = (body) => inventory(db, { image_base: "https://bilder.test", ...body }, NOW, { vinted_image: (d, b, now) => vintedImage(d, b, now, put) });
  const r = await call({ op: "vinted_image", external_id: "123456789", image: "data:image/jpeg;base64,AA==" });
  assert.equal(r.updated, 1);
  assert.equal(r.image, "https://bilder.test/inv/vinted/123456789.jpg");
  assert.equal((await call({ op: "vinted_image", external_id: "123456789", image: "x" })).updated, 0, "andra gången laddas inget upp");
  assert.equal((await call({ op: "vinted_image", external_id: "222222222", image: "x" })).updated, 0);
  assert.equal(puts.length, 1);
  assert.equal(db.sqlite.prepare("SELECT image FROM inventory_items WHERE title = 'Schleich ko'").get().image, "https://bilder.test/egen.jpg");
  assert.deepEqual((await inv(db, { op: "vinted_image_targets" })).external_ids, []);
});

test("Tradera-bilder: första bilden ur annonsen kopieras till exemplar utan bild", async () => {
  const { traderaImage } = await import("../worker/src/inventory-ads.js");
  const ops = (await import("../worker/src/inventory-import.js")).IMPORT_OPS;
  const db = seed();
  await inv(db, { op: "import_tradera_listings", dry_run: false });
  const ids = (await inventory(db, { op: "import_boxes" }, NOW, ops)).listings.map((l) => l.id);
  await inventory(db, { op: "import_create_all", listing_ids: ids }, NOW, ops);
  const targets = (await inv(db, { op: "tradera_image_targets" })).external_ids;
  assert.ok(targets.length >= 1);
  const fetched = [];
  const puts = [];
  const call = (body, image = new Uint8Array([1, 2, 3])) =>
    inventory(db, { image_base: "https://bilder.test", ...body }, NOW, {
      tradera_image: (d, b, now) => traderaImage(d, b, now, async (id) => (fetched.push(id), image), async (key, bytes) => (puts.push([key, bytes.length]), key)),
    });
  const [first, ...rest] = targets;
  const r = await call({ op: "tradera_image", external_id: first });
  assert.equal(r.image, `https://bilder.test/inv/tradera/${first}.jpg`);
  assert.equal((await call({ op: "tradera_image", external_id: first })).updated, 0, "redan klar: ingen ny hämtning");
  assert.equal(fetched.length, 1);
  if (rest.length) assert.deepEqual(await call({ op: "tradera_image", external_id: rest[0] }, null), { updated: 0, no_image: true });
  assert.ok(!(await inv(db, { op: "tradera_image_targets" })).external_ids.includes(first));
  assert.deepEqual(puts, [[`inv/tradera/${first}.jpg`, 3]]);
});

test("Foto från kameran ersätter exemplarets bild och loggas", async () => {
  const { itemPhoto } = await import("../worker/src/inventory-ads.js");
  const db = seed();
  await inventory(db, { op: "receive", purchase_id: 1, receipt_id: "F1", count: 1 }, NOW);
  db.sqlite.prepare("UPDATE inventory_items SET image = 'https://bilder.test/gammal.jpg' WHERE id = 'S00001'").run();
  const puts = [];
  const call = (body) => inventory(db, { image_base: "https://bilder.test", ...body }, NOW, { item_photo: (d, b, now) => itemPhoto(d, b, now, async (key, image) => (puts.push([key, image]), key)) });
  const r = await call({ op: "item_photo", item_id: "S00001", image: "data:image/jpeg;base64,AA==" });
  assert.match(r.image, /^https:\/\/bilder\.test\/inv\/items\/S00001-[0-9a-z]+\.jpg$/);
  assert.equal(db.sqlite.prepare("SELECT image FROM inventory_items WHERE id = 'S00001'").get().image, r.image);
  const ev = db.sqlite.prepare("SELECT old_value, new_value, reason FROM inventory_events WHERE item_id = 'S00001' AND reason = 'foto'").get();
  assert.deepEqual([ev.old_value, ev.new_value], ["https://bilder.test/gammal.jpg", r.image]);
  await assert.rejects(call({ op: "item_photo", item_id: "S99999", image: "x" }), /finns inte/);
  assert.equal(puts.length, 1);
});
