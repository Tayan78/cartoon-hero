// Röktest: startar appen i en riktig webbläsare (Chromium via Playwright) med
// låtsade API-svar och kontrollerar att den startar utan fel och att flikarna
// och inställningarna går att öppna. Körs i GitHub Actions på varje PR.
import { quickGemini } from "../lib/quickgemini.js";
import { adGemini } from "../lib/adgemini.js";
import { scoutPreview } from "../lib/scoutpreview.js";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";
import { bookYear, taxCompare } from "../lib/books.js";
import { catalogD1, fakeD1 } from "../test/helpers/fake-d1.js";
import { memoryBucket, seedItems, sourcePackage } from "../test/helpers/catalog-source.js";
import { readSource } from "./catalog/source.mjs";
import { httpTransport, importRows } from "./catalog/run.mjs";
import { createImportKey, handleCatalogImport } from "../worker/src/market-import.js";
import { market } from "../worker/src/market.js";
import { inventory } from "../worker/src/inventory.js";
import { relistOne, relistPlan } from "../lib/relist.js";
import { IMPORT_OPS } from "../worker/src/inventory-import.js";
import { APP_ADS_OPS } from "../worker/src/inventory-ads.js";
import { purchases } from "../worker/src/purchases.js";
import { books } from "../worker/src/books.js";
import { pricestep } from "../worker/src/pricestep.js";
import { vinted } from "../worker/src/vinted.js";
import { smokePeople } from "./smoke-people.mjs";
import { smokeVintedQueue } from "./smoke-vinted.mjs";
import { saveForecasts, analysisStatus, runQueue } from "../worker/src/analysis.js";
import { recordPage, scout } from "../worker/src/scout.js";
import { externalStatus, ingest } from "../worker/src/external.js";
import { dashboard } from "../worker/src/monitor.js";
import { toBatches } from "../lib/external/batch.js";
import { ManualQueue } from "../worker-bild/src/manual.js";
import { runImages } from "../worker-bild/src/run.js";
import { fakeStorage } from "../test/helpers/fake-storage.js";
import { readPage } from "../collector/read.js";
import { BLOCKET_URL, VINTED_URL, blocketPage, vintedPage } from "../test/fixtures/external/build.js";
import { readFileSync } from "node:fs";
import { applyChanges, reconcile, simulate, undoChange } from "../lib/pricestep-run.js";
const SHOT_STYLE = "#tabbar, .ps-actions, .vt-foot { position: static !important; }";

// Notiserna i provläge, som bevakningen lämnar dem till Drift.
const NOTICE_DAY = new Date().toLocaleDateString("sv-SE", { timeZone: "Europe/Stockholm" });
const NOTICES = { live: false, ceiling: 0, waiting: 0, days: { [NOTICE_DAY]: { direkt: 1, dygnsnotis: 1, samlas: 3, sokord: 48 } }, log: [
  { at: new Date().toISOString(), outcome: "dygnsnotis", n: 3 },
  { at: new Date().toISOString(), outcome: "direkt", id: 101, kr: 149, prio: "B", why: "Antalet är okänt. Tecken på parti: hästar i plural." },
  { at: new Date().toISOString(), outcome: "sokord", id: 102, kr: 89, prio: "C", why: "Antalet är okänt. Rubriken är bara sökord." },
] };

// Lagret körs mot den riktiga logiken i en tom testdatabas (syntetiska data).
const lagerDb = fakeD1();
lagerDb.sqlite.exec(`INSERT INTO sellers (id, alias, own) VALUES ('s1', 'Jag', 1);
  INSERT INTO ads (id, status, title, images, price, published_via) VALUES ('G9', 'Exporterad', 'Schleich häst 13811', '[]', 99, 'prolister');
  INSERT INTO listings (id, seller_id, title, status, price) VALUES ('7001', 's1', 'Schleich häst 13811', 'Aktiv', 99);
  INSERT INTO listings (id, seller_id, title, status, price) VALUES ('7002', 's1', 'Schleich gammal annons 13700', 'Aktiv', 79);
  INSERT INTO listings (id, seller_id, title, status, price) VALUES ('7003', 's1', 'Schleich ko 13797', 'Aktiv', 59);
  INSERT INTO listings (id, seller_id, title, status, price) VALUES ('7004', 's1', 'Schleich kalv 13798', 'Aktiv', 49);`);

// Vinted-kön mot lagrets testdatabas. Bilderna "i R2" är appens ikon (PNG), så att
// konverteringen till riktig JPEG testas.
const ICON = readFileSync(fileURLToPath(new URL("../public/icons/icon-192.png", import.meta.url)));
const VT_ENV = { DB: lagerDb, IMAGE_BASE: "https://app.local/img", IMAGES: { get: async (k) => (String(k).startsWith("ads/") ? { arrayBuffer: async () => ICON.buffer.slice(ICON.byteOffset, ICON.byteOffset + ICON.byteLength), httpMetadata: { contentType: "image/png" } } : null) } };

// Partiförsöket: egen testdatabas med påhittade sökträffar (inga riktiga annonser).
const SC_ENV = { DB: fakeD1(), LOT_SCOUT: "1" };
await recordPage(SC_ENV.DB, [
  { id: 900000001, shortDescription: "Schleich 6 st hästar och 2 ryttare", itemType: "Auction", buyItNowPrice: 0, nextBid: 150, bidCount: 3, maxBid: 140, endDate: "2099-12-30T20:00:00+01:00" },
  { id: 900000002, shortDescription: "Schleich parti 10 st djur", itemType: "PureBuyItNow", buyItNowPrice: 450, endDate: "2099-12-30T20:00:00+01:00" },
  { id: 900000003, shortDescription: "Schleich häst 13773", itemType: "PureBuyItNow", buyItNowPrice: 99, endDate: "2099-12-30T20:00:00+01:00" },
]);

// Snabbvärdera: den riktiga kön och bildtjänstens körning, med en låtsad container.
const Q_ENV = { DB: fakeD1(), CATALOG: catalogD1(), LOT_SCOUT: "1" };
const qSeen = [];
{
  Q_ENV.CATALOG.sqlite.exec("INSERT INTO item (item_id, item_number, base_number, animal_group, item_type, sex_age) VALUES (1,'13773',13773,'Horses','figure','mare')");
  Q_ENV.DB.sqlite.prepare("INSERT INTO figure_refs (ref_key, model, source, vec, created_at) VALUES ('a','13773','egen',?1,'')").run("A".repeat(2048));
  const queue = new ManualQueue(fakeStorage(), { waitMs: 100 });
  const call = async (path, body) => {
    if (path !== "/analyse") return {};
    await new Promise((ok) => setTimeout(ok, 1000));
    if (globalThis.Q_DOWN) throw new Error("containern svarar inte");
    qSeen.push(Buffer.from(body));
    // Andra bilden visar färre figurer: den första räknas.
    await globalThis.Q_GATE?.shift();
    const groups = globalThis.Q_GROUPS?.shift() ?? (qSeen.length % 2 ? [...Array(12).fill("horse"), "foal", "foal", "rider", "person", "person", "other"] : ["horse", "horse", "person"]);
    const boxes = groups.map((g, i) => ({ b: [0.02 + (i % 6) * 0.16, 0.05 + Math.floor(i / 6) * 0.3, 0.14 + (i % 6) * 0.16, 0.3 + Math.floor(i / 6) * 0.3], g, s: 0.9 - i * 0.03, v: 0.9, m: "13773", ms: 0.5 }));
    const n = (g) => groups.filter((x) => x === g).length;
    return { counts: { horses: n("horse"), foals: n("foal"), riders: n("rider"), people: n("person"), other: n("other") }, figures: groups.length, models: [{ number: "13773", group: "horse", count: 1, score: 0.81 }], size: [600, 450], boxes };
  };
  let running = null;
  const kick = async () => {
    running ??= (async () => {
      while (await queue.wanted()) await runImages(Q_ENV, { start: async () => {}, stop: async () => {}, call }, { manual: queue }).catch(() => queue.strike());
      running = null;
    })();
  };
  Q_ENV.VISION = { idFromName: (n) => n, get: () => ({
    quickWarm: async () => (queue.keepWarm(), kick()),
    quickStart: async (...a) => (await queue.start(...a), kick()),
    quickImage: async (...a) => (await queue.put(...a), kick()),
    quickStatus: (id) => queue.status(id),
  }) };
}

// Produktregistret: påhittade butiksposter importerade med den riktiga koden. Bilderna är appens ikon.
const PR_ENV = { CATALOG: catalogD1(), DB: fakeD1(), REFS: memoryBucket() };
{
  seedItems(PR_ENV.CATALOG.sqlite);
  const { key } = await createImportKey(PR_ENV.CATALOG);
  const t = httpTransport({ url: "http://x", key, fetchImpl: (u, init) => handleCatalogImport(new Request(u, init), PR_ENV, new URL(u)) });
  await importRows(t, await readSource(sourcePackage().dir));
  await t.send("activate", { version: 1 });
  const { run } = await t.send("suggest_begin", { encoder: "test", expected: 3 });
  const sug = (pid, rank, item_number, item_id, score, level, source, reasons, ref_sha = null) => ({ pid, rank, item_number, item_id, score, level, grp: "hastar", source, reasons: JSON.stringify(reasons), ref_sha, ref_url: null });
  const { sha256: ref } = PR_ENV.CATALOG.sqlite.prepare("SELECT sha256 FROM market_listing_images WHERE pid = 'AA-1'").get();
  await t.send("suggest_put", { run, rows: [sug("BB-2", 1, "13003", 4, 0.93, "hog", "bild", ["Bildlikhet 91 %"], ref), sug("BB-2", 2, "13001", 1, 0.71, "medel", "bild", ["Bildlikhet 88 %", "Samma kön"], ref), sug("AA-4", 1, "19999", null, 0.7, "medel", "nummer", ["Numret står i rubriken"])] });
  await t.send("suggest_done", { run });
  PR_ENV.CATALOG.sqlite.exec("UPDATE reference_images SET status = 'redo', mime = 'image/png'; UPDATE market_listings SET title = title || ' <i>x</i>' WHERE pid = 'BB-2'");
}
let prDown = false; // registret svarar inte
let prImages = 0;

// Rubrik och bild i granskningen: låtsad annonsdetalj, en av annonserna är borttagen.
const SC_IMG = "data:image/svg+xml,<svg xmlns='http://www.w3.org/2000/svg' width='800' height='600'><rect width='800' height='600' fill='%23b08050'/></svg>";
let scAge = 10000; // sedan senaste körningen
let scItemCalls = 0;
const scItem = async (path) => {
  scItemCalls++;
  if (path.endsWith("900000002")) throw new Error("Tradera 404: Not found");
  return { shortDescription: "Schleich 6 st hästar <b>och</b> 2 ryttare", thumbnailLink: "https://img.test/t.svg", imageLinks: ["https://img.test/l.svg"], endDate: "2099-01-01T00:00:00Z", status: { ended: false } };
};

// Prisstegen: egen testdatabas och en låtsad Tradera med fastprisannonser (syntetiska data).
const psDb = fakeD1();
const PS_NOW = Date.now();
const psIso = (ms) => new Date(ms).toISOString();
{
  const t = psIso(PS_NOW);
  psDb.sqlite.exec(`INSERT INTO purchases (id, title, created_at) VALUES (1, 'Testparti', '${t}');`);
  const items = [
    ["PS1", "8001", "Schleich häst 13811 (test)", "standard", 2500, [7900, 7100, 1]],
    ["PS2", "8002", "Schleich föl 13812 (test)", "standard", 3000, [6900, 5500, 3]],
    ["PS3", "8003", "Schleich ko 13797 (test)", "standard", null, [6900, 6900, 0]],
    ["PS4", "8004", "Schleich kalv 13798 (test)", "standard", 1500, null],
    ["PS5", "8005", "Schleich sadel (test)", "tillbehor", 1000, [4900, 4900, 0]],
  ];
  items.forEach(([id, ext, title, grp, cost, base], i) => {
    psDb.sqlite.prepare("INSERT INTO inventory_items (id, seq, purchase_id, title, status, grp, cost_ore, cost_source, received_at, created_at, updated_at) VALUES (?1, ?2, 1, ?3, 'i_lager', ?4, ?5, ?6, ?7, ?7, ?7)").run(id, i + 1, title, grp, cost, cost == null ? "okänd" : "fördelad", t);
    psDb.sqlite.prepare("INSERT INTO inv_listings (id, channel, external_id, title, status, created_at, updated_at) VALUES (?1, 'tradera', ?2, ?3, 'aktiv', ?4, ?4)").run(i + 1, ext, title, t);
    psDb.sqlite.prepare("INSERT INTO inv_listing_items (listing_id, item_id, added_at) VALUES (?1, ?2, ?3)").run(i + 1, id, t);
    if (base) psDb.sqlite.prepare("INSERT INTO ps_base (item_id, start_price_ore, start_source, last_price_ore, last_step, created_at, updated_at) VALUES (?1, ?2, 'granskad', ?3, ?4, ?5, ?5)").run(id, base[0], base[1], base[2], t);
  });
}
const DAYMS = 86400000;
const psStore = new Map([
  ["8001", { id: 8001, itemType: 3, shortDescription: "Schleich häst 13811 (test)", buyItNowPrice: 71, startDate: psIso(PS_NOW - 29.5 * DAYMS), endDate: psIso(PS_NOW + 0.4 * DAYMS), status: { ended: false } }],
  ["8002", { id: 8002, itemType: 3, shortDescription: "Schleich föl 13812 (test)", buyItNowPrice: 55, startDate: psIso(PS_NOW - 25.5 * DAYMS), endDate: psIso(PS_NOW + 4 * DAYMS), status: { ended: false } }],
  ["8003", { id: 8003, itemType: 3, shortDescription: "Schleich ko 13797 (test)", buyItNowPrice: 69, startDate: psIso(PS_NOW - 20 * DAYMS), endDate: psIso(PS_NOW + 10 * DAYMS), status: { ended: false } }],
  ["8004", { id: 8004, itemType: 3, shortDescription: "Schleich kalv 13798 (test)", buyItNowPrice: 59, startDate: psIso(PS_NOW - 18 * DAYMS), endDate: psIso(PS_NOW + 12 * DAYMS), status: { ended: false } }],
  ["8005", { id: 8005, itemType: 3, shortDescription: "Schleich sadel (test)", buyItNowPrice: 49, startDate: psIso(PS_NOW - 40 * DAYMS + 30 * DAYMS), endDate: psIso(PS_NOW + 20 * DAYMS), status: { ended: false } }],
  ["8006", { id: 8006, itemType: 1, shortDescription: "Schleich auktion (test)", buyItNowPrice: 0, openingBid: 30, startDate: psIso(PS_NOW - 3 * DAYMS), endDate: psIso(PS_NOW + 4 * DAYMS), status: { ended: false } }],
]);
// 8002 har legat ute i en tidigare period (omstart): aktiv tid summeras.
psDb.sqlite.prepare("INSERT INTO ps_periods (period_id, item_id, start_at, end_at, ended, kind, source, month, seen_at) VALUES ('7992', 'PS2', ?1, ?2, 1, 'ny', 'tradera_aktiv', ?3, ?2)").run(psIso(PS_NOW - 60 * DAYMS), psIso(PS_NOW - 30 * DAYMS), psIso(PS_NOW - 60 * DAYMS).slice(0, 7));
const psWrites = [];
const psFetch = async (url, init = {}) => {
  const u = new URL(url);
  const body = init.body ? JSON.parse(init.body) : null;
  if ((init.method ?? "GET") !== "GET") psWrites.push([init.method, u.pathname, body]);
  let m;
  const reply = (data, status = 200) => new Response(JSON.stringify(data), { status });
  if (u.pathname === "/v4/listings/seller-items") return reply([...psStore.values()]);
  if ((m = u.pathname.match(/^\/v4\/listings\/items\/(\d+)$/))) return reply(psStore.get(m[1]));
  if ((m = u.pathname.match(/^\/v4\/listings\/items\/(\d+)\/price$/))) {
    psStore.get(m[1]).buyItNowPrice = body.binPrice;
    return reply({ isSuccessful: true });
  }
  return reply({}, 404);
};
const psDeps = () => ({ ps: (b) => pricestep(psDb, b), fetchImpl: psFetch, own: async () => ({ auth: { token: "x", user_id: 1 } }), campaignsDb: async () => ({ changes: [] }) });
await pricestep(psDb, { op: "settings_save", settings: { rules: { standard: { enabled: true } } } });
const PS_OPS = { ps_status: "status", ps_changes: "changes", ps_runs: "runs", ps_home: "home", ps_analysis: "analysis", ps_settings: "settings_save", ps_pause: "pause", ps_base_confirm: "base_confirm" };
async function psAction(body) {
  const { action, ...rest } = body;
  if (action === "ps_simulate") return simulate(psDeps());
  if (action === "ps_apply") return applyChanges(body.change_ids, psDeps());
  if (action === "ps_undo") return undoChange(body.change_id, psDeps());
  if (action === "ps_reconcile") return reconcile(psDeps());
  return pricestep(psDb, { ...rest, op: PS_OPS[action] });
}

const ROOT = fileURLToPath(new URL("../public/", import.meta.url)); // fungerar även på Windows
const fail = (msg) => {
  console.error(`✗ ${msg}`);
  process.exitCode = 1;
};

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
const errors = [];
page.on("pageerror", (e) => errors.push(e.message));
const handler = async (route) => {
  const url = new URL(route.request().url());
  if (url.pathname.startsWith("/api/")) {
    const body = JSON.parse(route.request().postData() || "{}");
    // Annonsdatabasen: en bildgrupp med lager-ID blir en annonsrad, bilderna i ordning.
    if (url.pathname === "/api/listings" && ["submit", "image", "commit"].includes(body.action)) {
      if (body.action === "submit") lagerDb.sqlite.prepare("INSERT OR REPLACE INTO ads (id, status, note, settings, purchase_id, images) VALUES (?1, 'Laddar upp', ?2, ?3, ?4, '[]')").run(body.id, body.note ?? "", JSON.stringify(body.settings ?? {}), body.purchase_id ?? null);
      // Som api/listings.js: markerad för Vinted i fotoflödet → Vinted-kön.
      if (body.action === "submit" && body.settings?.vinted) await vinted(VT_ENV, { op: "vq_add", ad_ids: [body.id] });
      if (body.action === "image") lagerDb.sqlite.prepare("UPDATE ads SET images = json_insert(images, '$[#]', ?2) WHERE id = ?1").run(body.id, `ads/${body.id}/${Date.now()}.jpg`);
      if (body.action === "commit") lagerDb.sqlite.prepare("UPDATE ads SET status = 'Väntar' WHERE id = ?1").run(body.id);
      return route.fulfill({ json: { ok: true } });
    }
    // En klar annons att granska, så att Granska och annonsvyn testas.
    if (url.pathname === "/api/listings" && body.action === "list") {
      return route.fulfill({ json: { ok: true, listings: [
        { id: "G1", status: "Klar", title: "Schleich Tinker sto 13773", price: 89, channel: "Tradera", image_urls: [], listing: { price: 89, list_basis: "sålt median", article: { number: "13773" }, market: { number: "13773", sold: 3, median: 89, active: 1, recent: [] }, fig_candidates: [
          { model: "13773", score: 0.81, image: null, name: "Tinker sto", title_sv: "Schleich Tinker sto häst 13773 (2014–19)", years: "2014–19" },
          { model: "13811", score: 0.78, image: null, name: "Arab hingst", title_sv: "Schleich Arab hingst häst 13811 (2017–21)", years: "2017–21" },
        ] } },
        // En reservdel (Fota → Reservdel): förslag med bilder ur byggbeskrivningarna.
        { id: "G2", status: "Klar", title: "Schleich reservdel", price: 29, channel: "Tradera", image_urls: [], listing: { kind: "part", price: 29, title: "Schleich reservdel", article: { number: "" }, flags: [], part_candidates: [
          { part_id: "10117303", name: "Äpplen, gröna", type: "foder", sets: ["42104", "42368"], set_names: [], image: "/icons/icon-192.png", score: 0.85 },
          { part_id: "10106079", name: "Morötter", type: "foder", sets: ["42368"], set_names: [], image: "/icons/icon-192.png", score: 0.7 },
        ] } },
      ] } });
    }
    if (url.pathname === "/api/listings" && body.action === "part_lookup") {
      return route.fulfill({ json: { ok: true, parts: [{ part_id: "10161209", name: "Ryktborste, svart", type: "hästvård", sets: ["42591"], set_names: [], image: "/icons/icon-192.png" }] } });
    }
    if (url.pathname === "/api/campaign" && String(body.action).startsWith("ps_")) {
      try {
        return route.fulfill({ json: { ok: true, ...(await psAction(body)) } });
      } catch (err) {
        return route.fulfill({ status: 502, json: { ok: false, error: err.message } });
      }
    }
    // Starta om utgångna annonser: riktiga lib/relist.js och lagret, låtsad Tradera.
    if (url.pathname === "/api/campaign" && ["relist_plan", "relist"].includes(body.action)) {
      const live = (id, ended) => ({ id, itemType: 3, shortDescription: "Schleich utgången häst", buyItNowPrice: 89, status: { ended } });
      const deps = {
        own: async () => ({ auth: { token: "t", user_id: 1 } }),
        inv: (b) => inventory(lagerDb, b),
        wait: async () => {},
        fetchImpl: async (u, o = {}) => Response.json(o.method === "POST" ? { isSuccessful: true, newItemId: 9902 } : live(Number(u.match(/\d+$/)[0]), u.endsWith("9901"))),
      };
      return route.fulfill({ json: { ok: true, ...(body.action === "relist" ? await relistOne(body.listing_id, body.item_ids, deps) : await relistPlan(body.item_ids, deps)) } });
    }
    if (url.pathname === "/api/campaign" && body.action === "dashboard") {
      const cat = (id, label, active, views, wishlist, sold) => ({ id, label, active, views, wishlist, watched: wishlist ? 1 : 0, value: active * 80, views_per_day: active ? 2.5 : null, wish_per_100: views ? 1.5 : null, sold, revenue: sold * 70, avg_sold: sold ? 70 : null, has_7d: 0, views_7d: 0 });
      return route.fulfill({ json: { ok: true, items: [{ id: "1", title: "Schleich sadel och träns", category: "sadlar", views: 40, wishlist: 2, price: 69, days: 10, link: "#" }], sales: [], summary: { all: cat("alla", "Alla", 3, 140, 4, 2), categories: [cat("hastar", "Hästar", 2, 100, 2, 1), cat("sadlar", "Sadlar & träns", 1, 40, 2, 1)] } } });
    }
    // Kampanj: en annons på kampanjpris (döljs i urvalet) och en kampanj med uppföljning.
    if (url.pathname === "/api/campaign" && body.action === "items") {
      return route.fulfill({ json: { ok: true, items: [
        { id: "11", title: "Schleich häst kampanj", type: 3, type_label: "Köp nu", price: 90, days: 40, restarts: 1, views: 50, wishlist: 1, link: "#", campaign: { id: 1, label: "−10 %", percent: 10, before: 100, at: "2026-12-01T10:00:00Z" } },
        { id: "12", title: "Schleich föl", type: 3, type_label: "Köp nu", price: 79, days: 35, restarts: 0, views: 20, wishlist: 0, link: "#" },
      ] } });
    }
    if (url.pathname === "/api/campaign" && body.action === "campaigns") {
      return route.fulfill({ json: { ok: true, campaigns: [{ id: 1, label: "−10 %", percent: 10, created_at: "2026-12-01T10:00:00Z", items: 3, lowered: 3, sold: 1 }] } });
    }
    if (url.pathname === "/api/campaign" && body.action === "followup") {
      return route.fulfill({ json: { ok: true, days: 9, summary: { lowered: 3, sold: 1, sold_share: 33, revenue: 90, discount: 10, median_days: 3, views: { items: 2, before: 3, after: 6 }, wishlist: null, others: { active: 20, sold: 2, sold_share: 10 } }, items: [
        { item_id: "1", title: "Häst A", from: 100, to: 90, sold_at: "2026-12-04T09:00:00", revenue: 90, days_to_sale: 3 },
        { item_id: "11", title: "Schleich häst kampanj", from: 100, to: 90 },
      ] } });
    }
    // Hem: försäljning och mål ur den riktiga logiken (testdatabasen).
    if (body.action === "books" && ["home", "goal_save"].includes(body.op)) {
      const { action, ...rest } = body;
      if (globalThis.HOME_FAIL) return route.fulfill({ status: 503, json: { ok: false, error: "Databasen svarar inte" } });
      return route.fulfill({ json: { ok: true, ...(await books(lagerDb, rest, globalThis.HOME_NOW)) } });
    }
    if (body.action === "tradera_status" && globalThis.HOME_FAIL) return route.fulfill({ json: { ok: true, connected: true, expires: "2026-01-01T00:00:00Z", sync: { synced_at: "2026-01-01T00:00:00Z" } } });
    if (body.action === "dashboard" && globalThis.EXT_STATUS) return route.fulfill({ json: { ok: true, ...(await dashboard(SC_ENV.DB)), watcher: { running: true, scout_enabled: true, scout_max_sek: 0, stats: {}, notices: NOTICES }, external: globalThis.EXT_STATUS, analysis: await analysisStatus(SC_ENV) } });
    if (body.action === "inventory" && body.op === "dashboard" && globalThis.HOME_FAIL) return route.fulfill({ status: 503, json: { ok: false, error: "D1 överbelastad" } });
    // Verksamheten: startlager och en kostnad med kvitto.
    if (body.action === "books" && body.op === "overview") {
      const book = bookYear({ year: 2027, opening: { value: 11870, item_count: 357 }, purchases: [{ bought_at: "2027-01-20", total_cost: 900, item_count: 30 }], expenses: [{ spent_at: "2027-01-05", amount: 149 }], sales: [{ sold_at: "2027-02-04", price: 4200, fee: 420, item_count: 45 }] });
      return route.fulfill({ json: { ok: true, year: 2027, first_year: 2027, book, tax: taxCompare(book, { salary: body.salary }) } });
    }
    if (body.action === "books" && body.op === "sales") {
      return route.fulfill({ json: { ok: true, year: 2027, sales: [
        { kind: "tradera", key: "1:701", sold_at: "2027-02-04", platform: "tradera", title: "Schleich häst 13773", price: 120, fee: 12, item_count: 1, private: 0 },
        { kind: "manual", key: "5", id: 5, sold_at: "2027-02-01", platform: "vinted", title: "Barnvagn", price: 300, fee: 0, item_count: 1, private: 1 },
      ], sales_totals: { price: 120, fee: 12, item_count: 1, count: 1, private_price: 300, by_platform: { tradera: 120 } } } });
    }
    if (body.action === "books" && (body.op ?? "list") === "list") {
      return route.fulfill({ json: { ok: true, year: 2027, expenses: [{ id: 1, spent_at: "2027-01-05", amount: 149, category: "förpackning", note: "Bubbelplast", receipt_id: 3 }], expenses_total: 149, by_category: { förpackning: 149 }, opening: [{ year: 2027, value: 11870, item_count: 357 }] } });
    }
    if (url.pathname === "/api/catalog" && url.searchParams.has("image")) {
      prImages++;
      if (route.request().headers()["x-app-token"] !== "test") return route.fulfill({ status: 401, json: { error: "nej" } });
      return route.fulfill({ contentType: "image/png", body: ICON });
    }
    if (body.action === "registry") {
      if (prDown) return; // hänger, som en långsam server
      try {
        const { action: _, ...rest } = body;
        return route.fulfill({ json: { ok: true, ...(await market(PR_ENV, rest)) } });
      } catch (err) {
        return route.fulfill({ status: 500, json: { ok: false, error: err.message } });
      }
    }
    if (body.action === "scout") {
      try {
        const { action, ...rest } = body;
        if (rest.op === "quick_gemini") return route.fulfill({ json: { ok: true, ...(await quickGemini(rest, { call: (b) => scout(Q_ENV, b), configured: () => true, ask: (...a) => globalThis.Q_GEMINI(...a) })) } });
        if (rest.op === "ad_gemini") return route.fulfill({ json: { ok: true, ...(await adGemini(rest, { call: (b) => scout(SC_ENV, b), configured: () => true, get: (path) => globalThis.AD_ITEM(path), fetchImpl: globalThis.AD_FETCH, ask: (...a) => globalThis.AD_GEMINI(...a) })) } });
        if (String(rest.op).startsWith("quick_")) return route.fulfill({ json: { ok: true, ...(await scout(globalThis.AD_ON ? SC_ENV : Q_ENV, rest)) } });
        if (rest.op === "scout_preview") return route.fulfill({ json: { ok: true, ...(await scoutPreview(rest.ids, { reserve: (ids) => scout(SC_ENV, { op: "scout_preview", ids }), get: scItem })) } });
        return route.fulfill({ json: { ok: true, ...(await scout(SC_ENV, rest)), ...(rest.watcher ? { last_poll: new Date(Date.now() - scAge).toISOString(), paused: false } : {}) } });
      } catch (err) {
        return route.fulfill({ status: 400, json: { ok: false, error: err.message } });
      }
    }
    if (body.action === "vinted") {
      try {
        const { action, ...rest } = body;
        if (globalThis.VT_OFFLINE && rest.op === "vq_confirm") {
          globalThis.VT_OFFLINE = false;
          await vinted(VT_ENV, rest); // servern hann spara, men svaret kom aldrig fram
          return route.abort("failed");
        }
        return route.fulfill({ json: { ok: true, ...(await vinted(VT_ENV, rest)) } });
      } catch (err) {
        return route.fulfill({ status: 400, json: { ok: false, error: err.message } });
      }
    }
    if (body.action === "inventory" || body.action === "purchase_save") {
      try {
        const { action, ...rest } = body;
        const r = action === "inventory" ? await inventory(lagerDb, rest, undefined, { ...IMPORT_OPS, ...APP_ADS_OPS }) : await purchases(lagerDb, { op: "save", purchase: body.purchase });
        return route.fulfill({ json: { ok: true, ...r } });
      } catch (err) {
        return route.fulfill({ status: 400, json: { ok: false, error: err.message } });
      }
    }
    return route.fulfill({ json: { ok: true, listings: [], sellers: [], purchases: [] } });
  }
  if (url.pathname.startsWith("/img/")) return route.fulfill({ path: join(ROOT, "icons/icon-192.png") });
  const file = join(ROOT, url.pathname === "/" ? "index.html" : url.pathname);
  return existsSync(file) ? route.fulfill({ path: file }) : route.fulfill({ status: 404, body: "" });
};
await page.route("**/*", handler);
await page.addInitScript(() => localStorage.setItem("token", JSON.stringify("test")));
await page.goto("http://app.local/");
await page.waitForTimeout(800);

// Skapa-arket: öppnas ovanpå vyn, raden väljer målet.
const create = async (pg, what) => {
  await pg.click('[data-tab="create"]');
  await pg.click(`#create-sheet [data-create="${what}"]`, { timeout: 3000 }).catch((e) => fail(`Skapa → ${what} går inte att välja: ${e.message}`));
  await pg.waitForTimeout(200);
};
// Lager: fyra flikar, resten nås från Lådor → Mer.
const lagerPanel = async (pg, name) => {
  await pg.click('[data-tab="lager"]'); // leder alltid ut till flikraden
  if (["boxes", "batches", "orders", "tasks"].includes(name)) return pg.click(`#l-tabs [data-panel="${name}"]`);
  await pg.click('#l-tabs [data-panel="boxes"]');
  await pg.click(`#l-more [data-panel="${name}"]`);
};
// Hem → Att göra: den stora knappen eller en rad under Sedan (fäller ut "Visa alla" vid behov).
const homeTask = async (pg, go) => {
  await pg.waitForSelector("#h-next-go", { timeout: 4000 }).catch(() => {});
  if ((await pg.getAttribute("#h-next-go", "data-go")) === go) return pg.click("#h-next-go");
  if (!(await pg.locator(`#h-todo-rows [data-go="${go}"]`).count()) && (await pg.isVisible("#h-todo-all"))) await pg.click("#h-todo-all");
  await pg.click(`#h-todo-rows [data-go="${go}"]`, { timeout: 4000 }).catch(async (e) => fail(`Hem visar inte uppgiften ${go}: ${await pg.textContent("#h-todo").catch(() => "")}`));
};
for (const tab of ["groups", "lager", "analytics", "home"]) {
  await page.click(`[data-tab="${tab}"]`, { timeout: 3000 }).catch((e) => fail(`fliken ${tab} går inte att klicka: ${e.message}`));
  await page.waitForTimeout(300);
}
// Fota → Tillbehör: läget visar typ/pris och en förhandsrubrik utan AI.
await create(page, "photo-new");
await page.click('#c-kind [data-kind="accessory"]', { timeout: 3000 }).catch((e) => fail(`Tillbehör går inte att välja: ${e.message}`));
await page.waitForTimeout(200);
if (!(await page.isVisible("#c-acc"))) fail("Tillbehörspanelen syns inte");
else if (!/sadel/i.test(await page.textContent("#c-acc-preview"))) fail("förhandsrubriken för tillbehör saknas");
await page.click('#c-kind [data-kind="part"]', { timeout: 3000 }).catch((e) => fail(`Reservdel går inte att välja: ${e.message}`));
await page.waitForTimeout(200);
if (!(await page.isVisible("#c-part-info"))) fail("Reservdelsinfon syns inte");
if (await page.isVisible("#c-acc")) fail("Tillbehörspanelen syns i läget Reservdel");
await page.click('#c-kind [data-kind="figure"]').catch(() => {});
// Analys: startsidan, Modeller (med sortering), Mina annonser (kategorier) och tillbaka.
await page.click('[data-tab="analytics"]');
await page.waitForTimeout(300);
if (!(await page.isVisible("#view-hub"))) fail("Analys-startsidan syns inte");
await page.click('#view-hub [data-go="models"]').catch((e) => fail(`Modeller går inte att öppna: ${e.message}`));
await page.waitForTimeout(300);
if (!(await page.isVisible("#view-models"))) fail("Modellvyn syns inte");
await page.selectOption("#m-sort", "median").catch((e) => fail(`sorteringen fungerar inte: ${e.message}`));
await page.click("#btn-back");
await page.waitForTimeout(200);
if (!(await page.isVisible("#view-hub"))) fail("tillbaka från Modeller leder inte till Analys");
await page.click('#view-hub [data-go="mydash"]').catch((e) => fail(`Mina annonser går inte att öppna: ${e.message}`));
await page.waitForTimeout(400);
if (!(await page.isVisible("#view-mydash"))) fail("Mina annonser syns inte");
if ((await page.locator("#md-cats .chip").count()) < 3) fail("kategoriknapparna saknas i Mina annonser");
await page.click('#md-cats .chip:has-text("Sadlar")').catch((e) => fail(`kategoriknappen går inte att trycka: ${e.message}`));
await page.click("#md-to-campaign").catch((e) => fail(`Kampanj går inte att öppna från dashboarden: ${e.message}`));
await page.waitForTimeout(300);
if ((await page.inputValue("#k-cat")) !== "sadlar") fail("kategorin följer inte med till Kampanj");
// Annonser → Granska: markera/avmarkera och öppna annonsen.
await page.click('[data-tab="groups"]');
await page.waitForTimeout(400);
await page.click('#g-tabs [data-panel="review"]').catch((e) => fail(`Granska går inte att öppna: ${e.message}`));
await page.waitForTimeout(300);
await page.click("#g-sent .open", { timeout: 3000 }).catch((e) => fail(`annonsen går inte att klicka: ${e.message}`));
await page.waitForTimeout(400);
if (!(await page.isVisible("#view-review"))) fail("annonsen öppnas inte i Granska");
// Liknande figurer: ett tryck byter modell och fyller i katalogens rubrik.
if (!(await page.isVisible("#v-figs-wrap"))) fail("Liknande figurer syns inte");
await page.click("#v-figs .part-card:nth-child(2)").catch((e) => fail(`figurkortet går inte att trycka: ${e.message}`));
if ((await page.inputValue("#v-title")) !== "Schleich Arab hingst häst 13811 (2017–21)") fail("rubriken byttes inte till katalogens");
if (!(await page.isVisible("#v-figs-reprice"))) fail("knappen för nytt pris syns inte");
// Reservdel: bildkort, Godkänn spärrat tills en del valts, valet fyller i rubriken.
await page.click('[data-tab="groups"]');
await page.click('#g-tabs [data-panel="review"]').catch(() => {});
await page.waitForTimeout(300);
await page.locator("#g-sent .open").nth(1).click({ timeout: 3000 }).catch((e) => fail(`reservdelen går inte att öppna: ${e.message}`));
await page.waitForTimeout(400);
if ((await page.locator("#v-candidates .part-card").count()) !== 2) fail("reservdelens förslag (bildkort) syns inte");
await page.click("#v-approve").catch(() => {});
await page.waitForTimeout(200);
if (!/välj rätt del/i.test(await page.textContent("#v-hint"))) fail("Godkänn är inte spärrat för reservdel utan vald del");
if (process.env.SMOKE_SHOT) await page.screenshot({ path: process.env.SMOKE_SHOT, fullPage: true, style: SHOT_STYLE });
await page.locator("#v-candidates .part-card").nth(1).click().catch((e) => fail(`förslaget går inte att välja: ${e.message}`));
await page.waitForTimeout(200);
if ((await page.inputValue("#v-title")) !== "Schleich reservdel Morötter 10106079") fail(`rubriken fylldes inte i: ${await page.inputValue("#v-title")}`);
await page.fill("#v-other", "10161209");
await page.click("#v-other-use");
await page.waitForTimeout(300);
if (!/Ryktborste/.test(await page.inputValue("#v-title"))) fail("sök på artikelnummer valde inte delen");
if (process.env.SMOKE_SHOT) await page.screenshot({ path: process.env.SMOKE_SHOT.replace(".png", "-vald.png"), fullPage: true, style: SHOT_STYLE });
// Klara → välj publicering: ProLister eller Tradera API.
await page.click('[data-tab="groups"]');
await page.click('#g-tabs [data-panel="ready"]').catch((e) => fail(`Klara går inte att öppna: ${e.message}`));
await page.click('#g-pub-choice [data-pub="api"]').catch((e) => fail(`Tradera API går inte att välja: ${e.message}`));
await page.waitForTimeout(200);
if (!(await page.isVisible("#g-api-publish"))) fail("knappen Publicera på Tradera syns inte");
await page.click('#g-pub-choice [data-pub="prolister"]').catch(() => {});
// Exporterade → Senaste exportfiler.
await page.click('[data-tab="groups"]');
await page.click('#g-tabs [data-panel="exported"]').catch((e) => fail(`Exporterade går inte att öppna: ${e.message}`));
await page.waitForTimeout(300);
if (!(await page.isVisible("#g-files-hint"))) fail("Senaste exportfiler syns inte");
await page.click("#g-go-campaign").catch((e) => fail(`Kampanj går inte att öppna: ${e.message}`));
await page.waitForTimeout(400);
if (!(await page.isVisible("#view-campaign"))) fail("Kampanjvyn syns inte");
await page.selectOption("#k-cat", ""); // kategorin från dashboarden ligger kvar
if ((await page.locator("#k-list .k-row").count()) !== 1) fail(`kampanjprodukten döljs inte i urvalet: ${await page.textContent("#k-sel")}`);
if (!/1 kampanjprodukt dold/.test(await page.textContent("#k-sel"))) fail("dolda kampanjprodukter visas inte");
await page.selectOption("#k-campf", "only");
if (!/Kampanj −10 %/.test(await page.textContent("#k-list"))) fail("kampanjprodukten märks inte");
await page.selectOption("#k-campf", "skip");
await page.click("#k-campaigns .k-camp > .secondary").catch((e) => fail(`Uppföljning går inte att öppna: ${e.message}`));
await page.waitForTimeout(300);
if (!/1 av 3/.test(await page.textContent("#k-campaigns .k-follow"))) fail("uppföljningen visar inte sålda");
if (!/säljer bättre/.test(await page.textContent("#k-campaigns .k-follow"))) fail("jämförelsen med övriga syns inte");
if (process.env.SHOT3) await page.screenshot({ path: process.env.SHOT3, fullPage: true, style: SHOT_STYLE });
await page.click('[data-tab="home"]');
await page.waitForTimeout(300);
const homeVisible = await page.isVisible("#view-home");
if (!homeVisible) fail("Hem syns inte efter klick på fliken");
await page.click("#h-gear");
await page.waitForTimeout(300);
if (!(await page.isVisible("#view-settings"))) fail("Inställningar syns inte från kugghjulet");
await page.click("#s-go-ops").catch((e) => fail(`Drift går inte att öppna från Inställningar: ${e.message}`));
await page.waitForTimeout(300);
if (!(await page.isVisible("#view-ops"))) fail("Drift syns inte");
await page.click("#o-go-settings", { timeout: 3000 }).catch((e) => fail(`Inställningar går inte att öppna från Drift: ${e.message}`));
await page.waitForTimeout(300);
if (!(await page.isVisible("#view-settings"))) fail("Inställningar syns inte");
// Inköp → Kostnader i verksamheten: startlagret och årets kostnader.
await create(page, "expense");
await page.waitForTimeout(500);
if (!/357 figurer/.test(await page.textContent("#e-opening"))) fail("startlagret syns inte under Kostnader");
if (!/149 kr/.test(await page.textContent("#e-list"))) fail("kostnaden syns inte i listan");
if (process.env.SHOT) await page.screenshot({ path: process.env.SHOT, fullPage: true, style: SHOT_STYLE });
// Hem → Verksamheten: försäljningen med Tradera och en privat försäljning.
await page.click('[data-tab="analytics"]');
await page.click('#view-hub [data-go="books"]').catch((e) => fail(`Verksamheten går inte att öppna från Analys: ${e.message}`));
await page.waitForTimeout(500);
if (!/sålt för 120 kr/.test(await page.textContent("#b-summary"))) fail("försäljningen summeras inte i Verksamheten");
if ((await page.locator("#b-list .pc.private").count()) !== 1) fail("privat försäljning markeras inte");
await page.selectOption("#b-list .b-land >> nth=0", "FI");
await page.waitForFunction(() => /Landet är sparat/.test(document.querySelector("#b-status").textContent), null, { timeout: 4000 }).catch(() => fail("köparens land sparas inte"));
if (process.env.SHOT_PR) await page.screenshot({ path: process.env.SHOT_PR.replace(".png", "-land.png"), fullPage: true, style: SHOT_STYLE });
if (!/kr/.test(await page.textContent("#o-result"))) fail("resultatet syns inte i översikten");
if ((await page.locator("#o-tax tr").count()) < 5) fail("skattejämförelsen syns inte");
if (process.env.SHOT2) await page.screenshot({ path: process.env.SHOT2, fullPage: true, style: SHOT_STYLE });

// Lagret i mobilbredd: Nytt inköp → Ta emot → Flytta → Koppla annonser → Order →
// Avpublicera → Plocka → Skickad, och ett inventeringsutkast som överlever omladdning.
page.on("dialog", (d) => d.accept());
const waitText = (sel, re, what) =>
  page.waitForFunction(([s, r]) => new RegExp(r, "s").test(document.querySelector(s)?.textContent ?? ""), [sel, re.source], { timeout: 4000 }).catch(async () => fail(`${what}: ${await page.textContent(sel).catch(() => "")}`));
await page.click('[data-tab="lager"]').catch((e) => fail(`Lager går inte att öppna: ${e.message}`));
await lagerPanel(page, "batches");
await page.click('#l-batches [data-pa="new"]');
await page.fill("#l-new-title", "Låda hästar (test)");
await page.fill("#l-new-price", "1299");
await page.fill("#l-new-count", "65");
await page.click('#l-new-form button[type="submit"]');
// Ta emot och sortera: väntar på mottagning, egen låda, avbrott efter 12, omladdning,
// fortsätt, granska och dubbeltryck.
await page.waitForSelector("[data-receive]", { timeout: 4000 }).catch(() => fail("Ta emot syns inte efter nytt inköp"));
await waitText("#l-batch", /Ta emot.*0 av 65/, "nytt inköp visas inte som väntande");
if (await page.isVisible("#l-batches")) fail("listan syns på partiets egen sida");
if (await page.locator("#l-batch [data-delivered], #l-batch [data-closebatch], #l-batch [data-loss]").count()) fail("leverans, kostnadsfördelning eller förlust syns före mottagning");
await page.click("[data-receive]");
await page.waitForSelector("#rc", { timeout: 4000 }).catch(() => fail("mottagningsvyn öppnas inte"));
await waitText("#rc-box", /^A1$/, "tomt lager föreslår inte A1");
await page.click('[data-rc="pick"]');
await page.fill("#rc-boxin", "in01");
await page.click('[data-rc="usebox"]');
await waitText("#rc-box", /^IN01$/, "egen lådkod används inte");
await page.fill('[data-num="hast"]', "11");
await page.click('[data-inc="hast"]');
await waitText("#rc-inbox", /^12$/, "räknaren visar inte 12 i lådan");
await page.waitForTimeout(300);
await page.reload();
await page.waitForTimeout(800);
await page.click('[data-tab="lager"]');
await lagerPanel(page, "batches");
await page.click('#l-batches [data-stage="ta_emot"] [data-batch]');
await waitText("[data-receive]", /^Fortsätt ta emot$/, "den påbörjade mottagningen går inte att fortsätta");
await page.click("[data-receive]");
await page.waitForSelector("#rc", { timeout: 4000 });
if ((await page.inputValue('[data-num="hast"]')) !== "12") fail("antalet överlevde inte omladdningen");
if ((await page.textContent("#rc-box")) !== "IN01") fail("lådan överlevde inte omladdningen");
await page.fill('[data-num="hast"]', "65");
await page.click('[data-rc="review"]');
await waitText("#rc-review", /Summa per grupp/, "granskningen visas inte");
await waitText("#rc-review", /Väntat 65 st · 65 exemplar/, "granskningen jämför inte väntat och mottaget");
await page.dblclick('[data-rc="confirm"]');
await waitText("#l-batch", /65 figurer i lagret.*Märk lådan IN01.*P001: 65 exemplar \(S00001–S00065\) i IN01/, "mottagningen visar inte partinummer, antal, id och låda");
// Klart → partiet → Innehåll och Ekonomi är egna sidor, och bakåt går ett steg i taget.
await page.click('#l-batch [data-pa="up"]');
await waitText("#l-batch", /Fota.*0 av 65/, "fotosteget visas inte efter mottagningen");
await waitText("#l-batch .pa-cta", /Fota låda IN01, 65 kvar/, "nästa steg är inte att fota lådan");
if (process.env.SHOT_PA) await page.screenshot({ path: process.env.SHOT_PA, fullPage: true, style: SHOT_STYLE });
await page.click('#l-batch [data-pa="content"]');
await waitText("#l-batch", /Innehåll.*Hästar\s*65.*Låda IN01\s*65/, "innehållet visar inte sorter och lådor");
if ((await page.textContent("#pa-back-text")) !== "Låda hästar (test)") fail("länken tillbaka visar inte partiet");
await page.goBack();
await page.click('#l-batch [data-pa="money"]');
await waitText("#l-batch-total", /^1\s299 kr$/, "ekonomin visar inte vad partiet kostade");
await page.click("#pa-back");
await waitText("#l-batch", /Lägg ut till salu/, "tillbaka från Ekonomi öppnar inte partiet");
await page.goBack();
await waitText("#l-batches", /Att fota\s*65 figurer.*Låda hästar \(test\)/, "bakåtsvepet leder inte till listan");
if (await page.isVisible("#l-batch")) fail("partiet ligger kvar under listan");
if (!(await page.isVisible("#l-tabs"))) fail("flikraden kommer inte tillbaka i listan");
await lagerPanel(page, "items");
await waitText("#l-count", /^65 figurer/, "lagerlistan visar inte 65 exemplar");
await page.check('[data-sel="S00001"]');
await page.check('[data-sel="S00002"]');
await page.fill("#l-move-to", "a01");
await page.click("#l-move");
await waitText("#l-status", /2 flyttade till A01 \(2 från IN01\)/, "flytten bekräftas inte");
for (const [ch, ext] of [["tradera", "111"], ["vinted", "222"]]) {
  await page.check('[data-sel="S00001"]');
  await page.click("#l-link-open");
  await page.selectOption("#l-link-channel", ch);
  await page.fill("#l-link-ext", ext);
  await page.fill("#l-link-price", "99");
  await page.click('#l-link-form button[type="submit"]');
  await waitText("#l-status", /Kopplade till annonsen/, `kopplingen till ${ch} bekräftas inte`);
}
// Utgången på Tradera: markera, bekräfta, och den nya annonsen kopplas till figuren.
await inventory(lagerDb, { op: "link", channel: "tradera", external_id: "9901", title: "Schleich utgången häst", item_ids: ["S00003"] });
lagerDb.sqlite.exec("UPDATE inv_listings SET status = 'avslutad' WHERE external_id = '9901'");
if (await page.isVisible("#l-restart")) fail("omstartsknappen syns utanför de utgångna");
await page.selectOption("#l-filter", "utgangna");
await waitText("#l-count", /^1 figur/, "den utgångna annonsen syns inte i urvalet");
await page.check('[data-sel="S00003"]');
if (process.env.SHOT_RE) await page.screenshot({ path: process.env.SHOT_RE, style: SHOT_STYLE });
let askedRestart = "";
page.once("dialog", (dlg) => (askedRestart = dlg.message()));
await page.click("#l-restart");
await waitText("#l-status", /1 annons omstartad/, "omstarten bekräftas inte");
if (!/Starta om 1 annons på Tradera\?[^]*Schleich utgången häst, 89 kr/.test(askedRestart)) fail(`omstarten visar inte annons och pris först: ${askedRestart}`);
await waitText("#l-restart-out", /Omstartade: 1.*Schleich utgången häst, 89 kr/, "resultatet av omstarten visas inte");
await waitText("#l-count", /^0 figurer/, "den omstartade figuren ligger kvar bland de utgångna");
if (process.env.SHOT_RE2) await page.screenshot({ path: process.env.SHOT_RE2, style: SHOT_STYLE });
if (lagerDb.sqlite.prepare("SELECT COUNT(*) AS n FROM inv_listing_items x JOIN inv_listings l ON l.id = x.listing_id WHERE x.item_id = 'S00003' AND l.external_id = '9902' AND l.status = 'aktiv'").get().n !== 1) fail("den nya annonsen kopplas inte till figuren");
await lagerPanel(page, "orders");
await page.click("#l-sale summary");
await page.fill("#l-sale-lines [data-ext]", "111");
await page.fill("#l-sale-lines [data-price]", "99");
await page.click('#l-sale-form button[type="submit"]');
await waitText("#l-status", /Order 1 reserverad · 1 annons att ta bort/, "försäljningen reserverar inte eller skapar ingen uppgift");
await lagerPanel(page, "tasks");
await waitText("#l-tasks", /Ta bort 1 annons.*vinted 222/, "uppgiften att avpublicera Vinted syns inte");
await page.click("#l-tasks [data-confirm]");
await waitText("#l-tasks", /Inget att reda ut/, "uppgiften stängs inte efter bekräftelse");
await lagerPanel(page, "orders");
await page.click('#l-orders [data-order="1"]').catch((e) => fail(`ordern går inte att öppna: ${e.message}`));
await waitText("#l-order", /S00001.*A01/, "plocklistan visar inte plats och id");
await page.check('#l-order [data-pick="S00001"]');
await page.waitForTimeout(200);
await page.click('#l-order [data-ost="skickad"]');
await waitText("#l-status", /Order 1: skickad/, "ordern markeras inte som skickad");
if (process.env.SHOT4) await page.screenshot({ path: process.env.SHOT4, fullPage: true, style: SHOT_STYLE });
// Inventering: utkastet ligger kvar efter omladdning.
await lagerPanel(page, "count");
await page.fill("#l-count-loc", "a01");
await page.click("#l-count-load");
await page.waitForSelector('[data-found="S00002"]', { timeout: 4000 }).catch(() => fail("inventeringen visar inte lådans exemplar"));
await page.check('[data-found="S00002"]');
await page.reload();
await page.waitForTimeout(800);
await page.click('[data-tab="lager"]');
await lagerPanel(page, "count");
await page.waitForSelector('[data-found="S00002"]', { timeout: 4000 }).catch(() => fail("inventeringsutkastet överlevde inte omladdningen"));
if (!(await page.isChecked('[data-found="S00002"]'))) fail("avbockningen i inventeringen försvann vid omladdning");
await page.click("#l-count-preview");
await waitText("#l-count-diff", /Hittade: 1 av 1/, "skillnaden visas inte före sparande");
await page.click("#l-count-save");
await waitText("#l-status", /A01 inventerad/, "inventeringen sparas inte");
const wide = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
if (wide) fail("lagervyn ger vågrät rullning i mobilbredd");
if (process.env.SHOT5) await page.screenshot({ path: process.env.SHOT5, fullPage: true, style: SHOT_STYLE });
// Startlager från appens annonser: ProLister-annonsen matchas på rubriken och kopplas.
await lagerPanel(page, "import");
await page.click("#l-ads-preview");
await waitText("#l-ads", /Hämtas och kopplas: 1/, "förhandsgranskningen av appens annonser visar inte träffen");
await page.click("#l-ads-apply");
await waitText("#l-status", /1 exemplar skapade, 1 kopplade/, "appens annonser blir inte exemplar");
await page.click("#l-ads-place");
await waitText("#l-items", /Schleich häst 13811/, "det hämtade exemplaret syns inte under Utan låda");
// Övriga Tradera-annonser → Låda för låda → bekräfta antal och låda.
await lagerPanel(page, "import");
await page.click("#l-trad");
await waitText("#l-boxes", /Schleich gammal annons 13700/, "övriga Tradera-annonser syns inte i Låda för låda");
await page.fill('#l-boxes [data-bcount]', "2");
await page.fill('#l-boxes [data-bloc]', "b02");
await page.click("#l-boxes [data-bsave]");
await waitText("#l-status", /2 exemplar skapade i B02/, "låda för låda skapar inte exemplar");
await page.click("#l-boxes-all").catch((e) => fail(`Lägg in alla utan låda går inte att trycka: ${e.message}`));
await waitText("#l-status", /2 exemplar skapade utan låda/, "Lägg in alla utan låda skapar inte exemplar");
await page.click("#l-boxes #l-ads-place");
await waitText("#l-items", /Schleich kalv 13798/, "exemplaren utan låda syns inte under Saknar plats");
// Vinteds dataexport (syntetisk index.html) → Låda för låda.
await lagerPanel(page, "import");
const cell = (id, title, brand) => `<div class="cell" itemscope><div class="cell-header" itemprop="title"> ${title} </div><span itemprop="brand">${brand}</span><span itemprop="created_at">2026-01-02 10:00:00 +0100</span><span itemprop="order_value">60.0 SEK</span><a href="photos/${id}/1.webp"></a></div>`;
await page.setInputFiles("#l-vinted-file", { name: "index.html", mimeType: "text/html", buffer: Buffer.from(`<html><body>${cell("6000000001", "Schleich gris 13782", "Schleich")}${cell("6000000002", "Barnbok", "")}</body></html>`) });
await waitText("#l-vinted", /2 annonser i filen, varav 1 Schleich/, "Vinted-exporten läses inte");
await page.click("#l-vinted-apply");
await waitText("#l-status", /1 Vinted-annonser väntar/, "Vinted-annonserna läggs inte i Låda för låda");
await waitText("#l-boxes", /Schleich gris 13782/, "Vinted-annonsen syns inte i Låda för låda");

// Blandparti: premium, reservdelar, oräknad påse och kassation; sortera sedan ur påsen.
await page.click('[data-tab="home"]');
await page.waitForTimeout(300);
await page.click('[data-tab="lager"]');
await lagerPanel(page, "batches");
await page.click('#l-batches [data-pa="new"]');
await page.fill("#l-new-title", "Blandlåda (test)");
await page.fill("#l-new-price", "300");
await page.click('#l-new-form button[type="submit"]');
await page.waitForSelector("[data-receive]", { timeout: 4000 });
await page.click("[data-receive]");
await page.waitForSelector("#rc", { timeout: 4000 });
await page.click('[data-inc="ryttare"]');
await page.click('[data-inc="ryttare"]');
await page.click('[data-fold="mer"] > summary');
await page.click("#rc .rc-other summary");
await page.click('[data-rc="addpart"]');
await page.fill('[data-part-name="0"]', "Rött äpple");
await page.fill('[data-part-qty="0"]', "16");
await page.click('[data-oinc="bags"]');
await page.click('[data-oinc="kassation"]');
await waitText("#rc-sum", / 2 exemplar i 1 låda, 16 delar, 1 påse, 1 kass\.$/, "blandpartiets sammanfattning stämmer inte");
if (process.env.SHOT_RC4) await page.screenshot({ path: process.env.SHOT_RC4, fullPage: true, style: SHOT_STYLE });
await page.click('[data-rc="review"]');
await waitText("#rc-review", /Kan inte jämföras exakt|Oräknade påsar/, "granskningen visar inte påsen");
await page.click('[data-rc="confirm"]');
await waitText("#l-batch", /P002: 2 exemplar, 16 räknade delar, 1 oräknad påse, 1 kasserade/, "blandpartiet tas inte emot");
await page.click('[data-tab="lager"]'); // fliken Lager leder alltid ut till flikraden
await lagerPanel(page, "parts");
await page.waitForSelector('[data-bag="P002-1"]', { timeout: 4000 }).catch(() => fail("påsen syns inte under Reservdelar"));
await page.fill('[data-bag="P002-1"] [data-bart]', "Rött äpple");
await page.fill('[data-bag="P002-1"] [data-bqty]', "12");
await page.click('[data-bsort="P002-1"]');
await waitText("#l-status", /12 Rött äpple från P002-1/, "sorteringen ur påsen bekräftas inte");
await waitText("#l-parts", /28 Rött äpple/, "saldot för äpplen blir inte 28");
if (process.env.SHOT_RC5) await page.screenshot({ path: process.env.SHOT_RC5, fullPage: true, style: SHOT_STYLE });
const wide2 = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
if (wide2) fail("reservdelsvyn ger vågrät rullning i mobilbredd");

// En låda i taget: "Hästar, ryttare, stall" 1 600 + 99 + 102 kr, okänt antal.
await lagerPanel(page, "batches");
await page.click('#l-batches [data-pa="new"]');
await page.fill("#l-new-title", "Hästar, ryttare, stall");
await page.fill("#l-new-price", "1600");
await page.fill("#l-new-ship", "99");
await page.fill("#l-new-fees", "102");
await page.click('#l-new-form button[type="submit"]');
await waitText("#l-batch", /Väntat antal okänt/, "okänt väntat antal visas inte");
await page.click('#l-batch [data-pa="money"]');
await waitText("#l-batch-total", /^1\s801 kr$/, "totalen blir inte 1 801 kr");
if (await page.locator("#l-batch [data-delivered], #l-batch [data-closebatch], #l-batch [data-loss]").count()) fail("beslut syns före mottagning");
if (/Alla exemplar|kasserat/.test(await page.textContent("#l-batch"))) fail("foto- eller kassationstext syns före mottagning");
await page.click("#pa-back");
await page.waitForSelector("[data-receive]", { timeout: 4000 });
if (process.env.SHOT_BX0) await page.screenshot({ path: process.env.SHOT_BX0, fullPage: true, style: SHOT_STYLE });
// Öppna och stäng utan att trycka något: inget utkast, ingen upptagen låda.
await page.click("[data-receive]");
await page.waitForSelector("#rc", { timeout: 4000 });
const first = (await page.textContent("#rc-box")).trim();
if (!/^A\d+$/.test(first)) fail(`första förslaget är inte en A-låda: ${first}`);
await page.click("#pa-back");
await waitText("[data-receive]", /^Ta emot partiet$/, "att bara öppna och stänga skapade ett utkast");
await page.click("[data-receive]");
await page.waitForSelector("#rc", { timeout: 4000 });
if ((await page.textContent("#rc-box")).trim() !== first) fail("förslaget ändrades av att öppna och stänga");
const n0 = Number(first.slice(1));
const box = (k) => `A${n0 + k}`;
for (let i = 0; i < 3; i++) await page.click('[data-inc="ryttare"]');
await page.fill('[data-num="hast"]', "10");
await page.click('[data-fold="detalj"] > summary');
await page.fill('[data-num="tillbehor"]', "2");
await waitText("#rc-inbox", /^15$/, "lådan visar inte 15");
if (process.env.SHOT_BX1) await page.screenshot({ path: process.env.SHOT_BX1, fullPage: true, style: SHOT_STYLE });
await waitText("#rc-next", new RegExp(`ta nästa: ${box(1)}$`), "knappen föreslår inte nästa låda");
await page.click("#rc-next");
await waitText("#rc-box", new RegExp(`^${box(1)}$`), "nästa låda blir inte aktiv");
if ((await page.inputValue('[data-num="hast"]')) !== "0") fail("nästa låda börjar inte på noll");
await page.fill('[data-num="hast"]', "12");
await page.click("#pa-back"); // tillbaka pausar
await waitText("#l-status", new RegExp(`Pausat i ${box(1)}`), "pausen bekräftas inte");
await page.reload();
await page.waitForTimeout(800);
await page.click('[data-tab="lager"]');
await lagerPanel(page, "batches");
await page.click('#l-batches [data-batch]:has-text("Hästar, ryttare")');
await waitText("#l-batch", new RegExp(`Påbörjad mottagning: ${box(0)} \\(15\\), ${box(1)} \\(12\\)`), "påbörjad mottagning visar inte lådorna");
await page.click("[data-receive]");
await page.waitForSelector("#rc", { timeout: 4000 });
await waitText("#rc-box", new RegExp(`^${box(1)}$`), "aktiv låda överlevde inte omladdningen");
await page.click("#rc-next");
await page.fill('[data-num="hast"]', "8");
await waitText(".rc-boxes", new RegExp(`${box(0)}.*15 st.*${box(1)}.*12 st`), "lådlistan visar inte tidigare lådor");
if (process.env.SHOT_BX2) await page.screenshot({ path: process.env.SHOT_BX2, fullPage: true, style: SHOT_STYLE });
await page.click('[data-rc="review"]');
await waitText("#rc-review", /3 premium, 30 standard, 2 tillbehör/, "summan per grupp stämmer inte");
await waitText("#rc-review", /1\s801 kr fördelas lika på 35 exemplar: 25 × 51,46 kr och 10 × 51,45 kr/, "kostnaden för hela köpet visas inte");
if (process.env.SHOT_BX3) await page.screenshot({ path: process.env.SHOT_BX3, fullPage: true, style: SHOT_STYLE });
await page.dblclick('[data-rc="confirm"]');
await waitText("#l-batch", new RegExp(`35 exemplar .* i ${box(0)}, ${box(1)}, ${box(2)}`), "lådorna bokas inte");

// Fotografera en låda: Hem → Väntar på fotografering → låda → Fortsätt.
await page.click('[data-tab="home"]');
await page.waitForTimeout(400);
await homeTask(page, "lager:photo");
await waitText("#l-photo", new RegExp(`${box(0)}0 av 15 klara · 15 kvar`), "lådan syns inte i fotokön");
await page.click(`#l-photo [data-box="${box(0)}"]`);
await waitText("#bp", /0 av 15 klara · 15 kvar/, "lådan öppnas inte");
await waitText(".bp-id", /Ryttare ★/, "premium kommer inte först");
await page.click('#bp [data-hand="standard"]');
await waitText(".bp-id", /Häst/, "valet av grupp i handen styr inte kön");
// Gemensamt val för lådan: varorna som fotograferas läggs i Vinted-kön.
await page.check("#bp [data-vinted]");
const shot = (await page.getAttribute("#bp [data-shoot]", "data-shoot")) ?? "";
await page.click("#bp [data-shoot]");
await waitText("#c-next", /Spara och ta nästa/, "kameran visar inte Spara och ta nästa");
await waitText("#c-hint", new RegExp(`${shot} · låda ${box(0)}`), "kameran visar inte lager-ID och låda");
await page.setInputFiles("#c-gallery", join(ROOT, "icons/icon-192.png"));
await page.waitForFunction(() => !document.querySelector("#c-next")?.disabled, null, { timeout: 4000 }).catch(() => fail("bilden läggs inte till"));
await page.click("#c-next");
await waitText("#bp", /1 av 15 klara · 14 kvar/, "bildgruppen räknas inte som klar");
if (process.env.SHOT_BX4) await page.screenshot({ path: process.env.SHOT_BX4, fullPage: true, style: SHOT_STYLE });
await page.click('#bp [data-pb="pause"]');
await waitText("#l-status", /1 klara, 14 kvar\. Håll de fotograferade åtskilda i lådan\./, "pausen visar inte kvar och avdelare");
await waitText("#l-photo", /pausad/, "listan visar inte var arbetet pausades");
await page.waitForTimeout(800);
const adRow = lagerDb.sqlite.prepare("SELECT json_extract(settings, '$.inv_item') AS item, json_array_length(images) AS n FROM ads WHERE json_extract(settings, '$.inv_item') = ?1").get(shot);
if (!adRow || adRow.n !== 1) fail(`bildgruppen kopplades inte till ${shot} på servern`);
const wide3 = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
if (wide3) fail("fotovyn ger vågrät rullning i mobilbredd");

// Hem → Fortsätt: lådan återupptas efter omladdning, nästa bild går 1/15 → 2/15 utan nytt lagerexemplar.
const stockBefore = lagerDb.sqlite.prepare("SELECT COUNT(*) AS n FROM inventory_items").get().n;
await page.reload();
await page.waitForTimeout(800);
await page.click('[data-tab="home"]');
await waitText("#h-resume-text", new RegExp(`Fortsätt fota i ${box(0)}`), "Fortsätt visar inte lådan efter omladdning");
await waitText("#h-resume-sub", /1 av 15 klara · 14 kvar/, "Fortsätt visar inte läget i lådan");
if (/Fotografera[^\n]*${box(0)}/.test((await page.textContent("#h-todo").catch(() => "")) ?? "")) fail("lådan i Fortsätt räknas också i fotokön");
if (process.env.SHOT_HOME_RESUME) await page.screenshot({ path: process.env.SHOT_HOME_RESUME, fullPage: true, style: SHOT_STYLE });
await page.click("#h-resume-go");
await waitText("#c-hint", new RegExp(`låda ${box(0)}`), "Fortsätt öppnar inte kameran för nästa exemplar");
await page.setInputFiles("#c-gallery", join(ROOT, "icons/icon-192.png"));
await page.waitForFunction(() => !document.querySelector("#c-next")?.disabled, null, { timeout: 4000 }).catch(() => fail("bilden läggs inte till"));
await page.click("#c-next");
await waitText("#bp", /2 av 15 klara · 13 kvar/, "nästa bild räknas inte 1/15 → 2/15");
if (lagerDb.sqlite.prepare("SELECT COUNT(*) AS n FROM inventory_items").get().n !== stockBefore) fail("fotografering från lager skapade ett nytt lagerexemplar");
await page.click('#bp [data-pb="pause"]');
await page.waitForTimeout(300);

// En separat desktopsession ser samma läge utan telefonens lokala data.
const desk = await browser.newPage({ viewport: { width: 1280, height: 800 } });
desk.on("pageerror", (e) => errors.push(e.message));
await desk.route("**/*", handler);
await desk.addInitScript(() => localStorage.setItem("token", JSON.stringify("test")));
await desk.goto("http://app.local/");
await desk.waitForTimeout(800);
await desk.click('[data-tab="lager"]');
await lagerPanel(desk, "photo");
await desk.waitForFunction((re) => new RegExp(re).test(document.querySelector("#l-photo")?.textContent ?? ""), `${box(0)}2 av 15 klara · 13 kvar`, { timeout: 4000 }).catch(async () => fail(`datorn ser inte samma fotoläge: ${await desk.textContent("#l-photo")}`));
await desk.click(`#l-photo [data-box="${box(0)}"]`);
await desk.waitForSelector("#bp", { timeout: 4000 });
if (process.env.SHOT_DESK) await desk.screenshot({ path: process.env.SHOT_DESK, fullPage: true, style: SHOT_STYLE });
await desk.close();

// P1: stall och fordon. Ett stall utanför budkalkylen: fördelningen visas före bekräftelse
// och markeras preliminär; stallet väntar på genomgång utan att hamna i fotokön.
await page.click('[data-tab="home"]');
await page.waitForTimeout(300);
await page.click('[data-tab="lager"]');
await lagerPanel(page, "batches");
// Ett testinköp går att ta bort så länge det är tomt. Annars förklarar appen varför.
await page.click('#l-batches [data-pa="new"]');
await page.fill("#l-new-title", "Felköp");
await page.fill("#l-new-price", "100");
await page.click('#l-new-form button[type="submit"]');
await page.waitForSelector('#l-batch [data-pa="delete"]', { timeout: 4000 }).catch(() => fail("Ta bort inköpet saknas"));
if (process.env.SHOT_DEL) await page.screenshot({ path: process.env.SHOT_DEL, fullPage: true, style: SHOT_STYLE });
const asked = []; // rutorna besvaras av lyssnaren ovan, här noteras bara texten
const note = (dlg) => asked.push(`${dlg.type()}: ${dlg.message()}`);
page.on("dialog", note);
await page.click('#l-batch [data-pa="delete"]');
await waitText("#l-status", /Felköp är borttaget/, "inköpet tas inte bort");
if (!/confirm: Ta bort Felköp\?/.test(asked[0] ?? "")) fail("borttagningen bekräftas inte först");
await page.waitForSelector("#l-batches .pa-row", { timeout: 4000 });
if (/Felköp/.test(await page.textContent("#l-batches"))) fail("det borttagna inköpet ligger kvar i listan");
if (lagerDb.sqlite.prepare("SELECT COUNT(*) AS n FROM purchases WHERE title = 'Felköp'").get().n) fail("inköpet ligger kvar i databasen");
await page.click('#l-batches [data-batch]:has-text("Hästar, ryttare")');
await page.click('#l-batch [data-pa="delete"]');
if (!/alert: Hästar, ryttare, stall går inte att ta bort: det har figurer/.test(asked[1] ?? "")) fail(`det förklaras inte varför partiet inte går att ta bort: ${asked[1]}`);
page.off("dialog", note);
await page.click("#pa-back");
await page.click('#l-batches [data-pa="new"]');
await page.fill("#l-new-title", "Stallparti");
await page.fill("#l-new-price", "500");
await page.click('#l-new-form button[type="submit"]');
await page.waitForSelector("[data-receive]", { timeout: 4000 }).catch(() => fail("stallpartiet visas inte"));
await page.click("[data-receive]");
await page.waitForSelector("#rc", { timeout: 4000 });
await page.fill('[data-num="hast"]', "4");
await page.click('[data-fold="mer"] > summary');
await page.click('[data-large="stall"] summary');
await page.click('[data-rc="addstall"]');
await page.fill('[data-lloc="0"]', "stall-1");
await page.selectOption('[data-lcalc="0"]', "utanför");
await waitText("#rc-sum", /1 stall\/fordon/, "stallet räknas inte i summeringen");
if ((await page.textContent("#rc-inbox")).trim() !== "4") fail("stallet räknas i lådans räknare");
if (process.env.SHOT_LG1) await page.screenshot({ path: process.env.SHOT_LG1, fullPage: true, style: SHOT_STYLE });
await page.click('[data-rc="review"]');
await waitText("#rc-review", /Med 1 stall\/fordon: 5 exemplar à 100 kr · utan: 4 à 125 kr/, "påverkan på fördelningen visas inte");
await waitText("#rc-review", /Fördelningen markeras preliminär/, "preliminär fördelning markeras inte");
await waitText("#rc-review", /STALL-1 · inte med i budkalkylen · Ej kontrollerat/, "stallet syns inte i granskningen");
if (process.env.SHOT_LG2) await page.screenshot({ path: process.env.SHOT_LG2, fullPage: true, style: SHOT_STYLE });
await page.dblclick('[data-rc="confirm"]');
await waitText("#l-batch", /5 exemplar/, "stallpartiet bokas inte");
await page.click('#l-batch [data-pa="up"]');
await waitText("#l-batch", /1 större del gås igenom för sig/, "stallet nämns inte vid fotosteget");
await page.click('#l-batch [data-pa="money"]');
await waitText("#l-batch", /1 stall\/fordon utan fastställd fördelning/, "partiet visar inte preliminär fördelning");
// Stall och fordon brådskar inte: de finns i Lager, inte på Hem.
await page.click("#pa-back");
await page.click('#l-batch [data-pa="large"]');
await waitText("#lg-counts", /1 ej kontrollerade/, "arbetskön visar inte stallet");
await page.click("#lg-list [data-lopen]");
await page.fill("#lg-miss-name", "Tak");
await page.click('[data-lg="missadd"]');
await waitText("#lg-list", /Saknas: 1 Tak/, "saknad del sparas inte");
await waitText("#lg-counts", /1 saknar delar/, "saknad del flyttar inte stallet i kön");
await page.click('[data-lstatus="klar"]');
await waitText("#l-status", /Saknade delar finns kvar/, "klar trots saknade delar");
if (process.env.SHOT_LG3) await page.screenshot({ path: process.env.SHOT_LG3, fullPage: true, style: SHOT_STYLE });
await page.click("[data-lmissdel]");
await waitText("#lg-list", /Inga registrerade/, "saknad del tas inte bort");
await page.click('[data-lstatus="klar"]');
await waitText("#lg-counts", /1 klara/, "stallet blir inte klart");
await page.click("#lg-reg summary");
await page.fill("#lg-note", "såldes tidigare för 450 kr");
await page.click('[data-lg="preview"]');
await waitText("#lg-preview", /okänd kostnad/, "ingående lager visar inte okänd kostnad");
await page.click('[data-lg="register"]');
await waitText("#l-status", /registrerat som stall och byggnader/, "gammalt stall registreras inte");
await waitText("#lg-list", /ingående lager · okänd kostnad/, "ingående lager visas inte med okänd kostnad");
if (await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1)) fail("stallvyn ger vågrät rullning i mobilbredd");
const deskL = await browser.newPage({ viewport: { width: 1280, height: 800 } });
deskL.on("pageerror", (e) => errors.push(e.message));
await deskL.route("**/*", handler);
await deskL.addInitScript(() => localStorage.setItem("token", JSON.stringify("test")));
await deskL.goto("http://app.local/");
await deskL.waitForTimeout(800);
await deskL.click('[data-tab="lager"]');
await lagerPanel(deskL, "large");
await deskL.waitForFunction(() => /1 ej kontrollerade · 0 saknar delar · 1 klara/.test(document.querySelector("#lg-counts")?.textContent ?? ""), null, { timeout: 4000 }).catch(async () => fail(`datorn ser inte samma stallkö: ${await deskL.textContent("#l-large")}`));
if (process.env.SHOT_LG_DESK) await deskL.screenshot({ path: process.env.SHOT_LG_DESK, fullPage: true, style: SHOT_STYLE });
await deskL.close();

// Hem i 320/390/430 och desktop: normal vy (mål, att göra, senaste försäljningar) och felvy.
lagerDb.sqlite.exec(`INSERT INTO sales (sold_at, platform, title, price, fee, item_count, private, created_at) VALUES ('2027-01-03', 'vinted', 'Schleich häst 13811', 1850, 0, 1, 0, '2027-01-03'), ('2027-01-15', 'loppis', 'Schleich ko och kalv', 3000, 0, 2, 0, '2027-01-15');`);
globalThis.HOME_NOW = "2027-01-18T10:00:00Z";
const homePage = async (width, height, fail_ = false) => {
  globalThis.HOME_FAIL = fail_;
  const pg = await browser.newPage({ viewport: { width, height } });
  pg.on("pageerror", (e) => errors.push(e.message));
  await pg.route("**/*", handler);
  await pg.addInitScript(() => {
    localStorage.setItem("token", JSON.stringify("test"));
    localStorage.setItem("first_name", JSON.stringify("Mattias"));
  });
  await pg.clock.install({ time: new Date("2027-01-18T10:00:00+01:00") });
  await pg.goto("http://app.local/");
  await pg.waitForTimeout(1200);
  return pg;
};
for (const [w, h] of [[320, 640], [390, 844], [430, 932], [1280, 800]]) {
  const pg = await homePage(w, h);
  await pg.waitForFunction(() => /4\s850 kr/.test(document.querySelector("#h-sales-month")?.textContent ?? ""), null, { timeout: 4000 }).catch(async () => fail(`Hem ${w}: månadens försäljning stämmer inte: ${await pg.textContent("#h-sales-month")}`));
  const goal = await pg.textContent("#h-sales-goal");
  if (!/6\s000 kr · 81\s% · ▲ 1\s366 kr före plan/.test(goal)) fail(`Hem ${w}: målraden stämmer inte: ${goal}`);
  if (!/4,85\s%/.test(await pg.textContent("#h-sales-year"))) fail(`Hem ${w}: årsraden stämmer inte`);
  if (!/2027: 4\s850 kr av 100\s000 kr/.test(await pg.textContent("#h-sales-year"))) fail(`Hem ${w}: årets mål saknas`);
  if (!/(Hej|God morgon), Mattias/.test(await pg.textContent("#h-greet"))) fail(`Hem ${w}: hälsningen saknar förnamnet`);
  if (!(await pg.isVisible("#h-recent"))) fail(`Hem ${w}: senaste försäljningar syns inte`);
  if (await pg.isVisible("#h-caught") && (await pg.isVisible("#h-next"))) fail(`Hem ${w}: Du är ikapp visas samtidigt som uppgifter`);
  if (await pg.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1)) fail(`Hem ${w}: vågrät rullning`);
  // Målet och första uppgiften syns direkt i 390×844.
  if (w === 390) {
    const below = await pg.evaluate(() => [document.querySelector("#h-sales-goal"), document.querySelector("#h-next:not([hidden]) button")].filter(Boolean).some((el) => el.getBoundingClientRect().bottom > window.innerHeight - document.querySelector("#tabbar").offsetHeight));
    if (below) fail("Hem 390: målet eller första uppgiften hamnar under menyn");
  }
  // Menyn täcker aldrig sista raden.
  await pg.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
  const covered = await pg.evaluate(() => {
    const last = [...document.querySelectorAll("#view-home .h2-card:not([hidden]), #view-home .h2-caught:not([hidden])")].at(-1);
    return last ? last.getBoundingClientRect().bottom > document.querySelector("#tabbar").getBoundingClientRect().top + 1 : false;
  });
  if (covered) fail(`Hem ${w}: menyn täcker sista kortet`);
  await pg.evaluate(() => window.scrollTo(0, 0));
  if (process.env.SHOT_HOME) await pg.screenshot({ path: process.env.SHOT_HOME.replace(".png", `-${w}.png`), fullPage: true, style: SHOT_STYLE });
  if (w === 390) {
    // Skapa-arket behåller fliken och vyn under.
    await pg.click('[data-tab="create"]');
    if (!(await pg.isVisible("#create-sheet"))) fail("Skapa-arket öppnas inte");
    if (!(await pg.isVisible("#view-home"))) fail("vyn under Skapa-arket byts");
    if (process.env.SHOT_HOME) await pg.screenshot({ path: process.env.SHOT_HOME.replace(".png", "-skapa.png") });
    await pg.click('#create-sheet [data-create="close"]');
    // Försäljningskortet öppnar perioden i Analys; webbläsarens bakåt går tillbaka till Hem.
    await pg.click("#h-sales");
    await pg.waitForTimeout(300);
    if (!(await pg.isVisible("#view-books"))) fail("försäljningskortet öppnar inte Verksamheten");
    await pg.goBack();
    await pg.waitForTimeout(400);
    if (!(await pg.isVisible("#view-home"))) fail("webbläsarens bakåt går inte till Hem");
    await pg.waitForFunction(() => document.getElementById("h-scout-count")?.textContent === "2");
    if (!(await pg.isVisible("#h-scout-count"))) fail("Antalet ogranskade partier saknas på Hem");
    await pg.click("#h-scout");
    await pg.waitForSelector("#view-scout");
    await pg.click("#btn-back");
    await pg.waitForSelector("#view-home");
    // Flyttade funktioner: Marknad, Inköparen, Inköp, Drift, Annonser.
    await pg.click('[data-tab="analytics"]');
    await pg.click('#view-hub [data-go="bi"]');
    await pg.waitForTimeout(300);
    if (!(await pg.isVisible("#view-bi")) || !(await pg.locator("#view-bi #h-week").count())) fail("marknadens vecka finns inte i Analys → Marknad");
    await pg.click("#btn-back");
    await pg.click('#view-hub [data-go="scout"]');
    await pg.waitForTimeout(200);
    if (!(await pg.isVisible("#view-scout"))) fail("Inköparen nås inte från Analys");
    await pg.click("#btn-back");
    if (!(await pg.isVisible("#view-hub"))) fail("Inköparen ska gå tillbaka till Analys");
    await pg.click('#view-hub [data-go="purchases"]');
    await pg.waitForTimeout(200);
    if (!(await pg.isVisible("#view-purchases"))) fail("Inköp och break-even nås inte från Analys");
    await pg.close();
    // Direktlänk.
    const dl = await browser.newPage({ viewport: { width: 390, height: 844 } });
    await dl.route("**/*", handler);
    await dl.addInitScript(() => localStorage.setItem("token", JSON.stringify("test")));
    await dl.goto("http://app.local/#lots");
    await dl.waitForTimeout(600);
    if (!(await dl.isVisible("#view-scout"))) fail("direktlänken #lots öppnar inte Inköparen");
    await dl.close();
    continue;
  }
  await pg.close();
}
// Felvy: utloggat Tradera-konto och lagret svarar inte → fel först, aldrig "Du är ikapp!".
{
  const pg = await homePage(390, 844, true);
  await pg.waitForTimeout(600);
  const first = await pg.textContent("#h-next-text").catch(() => "");
  const rows = await pg.textContent("#h-todo-rows").catch(() => "");
  if (!/utloggat/.test(first)) fail(`felvyn visar inte synkfelet först: ${first}`);
  if (!/Kunde inte hämta lagret/.test(rows)) fail("felvyn visar inte att lagret inte svarade");
  if (await pg.isVisible("#h-caught")) fail("Du är ikapp visas trots fel");
  if (process.env.SHOT_HOME) await pg.screenshot({ path: process.env.SHOT_HOME.replace(".png", "-fel.png"), fullPage: true, style: SHOT_STYLE });
  await pg.close();
  globalThis.HOME_FAIL = false;
}

// Prisstegen: Annonser → Kampanjer → Automatisering. Simulering först (noll skrivningar),
// (Skärmbilder: fasta menyn och den klistrade knappraden läggs i flödet.)
// nästan full budget, stoppad regel och till sist godkännande i grupp.
{
  const pg = await browser.newPage({ viewport: { width: 390, height: 844 } });
  pg.on("pageerror", (e) => errors.push(e.message));
  pg.on("dialog", (dl) => dl.accept());
  await pg.route("**/*", handler);
  await pg.addInitScript(() => localStorage.setItem("token", JSON.stringify("test")));
  await pg.goto("http://app.local/");
  await pg.waitForTimeout(600);
  const openAuto = async () => {
    await pg.goto("http://app.local/#campaign");
    await pg.reload();
    await pg.waitForSelector("#view-campaign:not([hidden])", { timeout: 5000 }).catch(() => {});
    await pg.click('#k-tabs [data-ktab="auto"]', { timeout: 5000 });
  };
  const wt = (sel, re, what) => pg.waitForFunction(([q, r]) => new RegExp(r).test(document.querySelector(q)?.textContent ?? ""), [sel, re.source], { timeout: 5000 }).catch(async () => fail(`${what}: ${(await pg.textContent(sel).catch(() => "")).slice(0, 300)}`));
  await openAuto();
  await wt("#ps-mode", /Simulering/, "läget är inte simulering");
  await pg.click("#ps-simulate");
  await wt("#ps-msg", /Simulering klar: 2 förslag/, "simuleringen ger inte två förslag");
  await wt("#ps-list", /71 kr → 63 kr/, "förslaget 71 → 63 kr syns inte");
  await wt("#ps-list", /begränsad av golvet/, "golvet markeras inte");
  if (!(await pg.isDisabled("#ps-apply"))) fail("Godkänn går att trycka i simuleringsläget");
  if (psWrites.length) fail("simuleringen skrev till Tradera");
  await pg.click('#ps-filter [data-psf=""]');
  await wt("#ps-list", /Kostnad saknas/, "saknad kostnad visas inte");
  await wt("#ps-list", /Baspris eller historik saknas/, "saknat baspris visas inte");
  await wt("#ps-list", /Auktion – ingår inte/, "auktionen visas inte som utesluten");
  if (!(await pg.isVisible("#ps-base"))) fail("knappen för baspris syns inte");
  if (await pg.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1)) fail("automatiseringen ger vågrät rullning");
  if (process.env.SHOT_PS) await pg.screenshot({ path: process.env.SHOT_PS.replace(".png", "-normal.png"), fullPage: true, style: SHOT_STYLE });
  // Nästan full budget: 460 starter i månaden.
  const month = new Date().toLocaleDateString("sv-SE", { timeZone: "Europe/Stockholm", year: "numeric", month: "2-digit" }).slice(0, 7);
  const insP = psDb.sqlite.prepare("INSERT INTO ps_periods (period_id, start_at, kind, source, month, seen_at) VALUES (?1, ?2, 'ny', 'tradera_aktiv', ?3, ?2)");
  for (let i = 0; i < 455; i++) insP.run(`B${i}`, psIso(PS_NOW), month);
  await openAuto();
  await wt("#ps-b-level", /Omstarter spärrade/, "budgetnivån visar inte spärrade omstarter");
  await wt("#ps-b-avail", /^\d+$/, "disponibelt saknas");
  if (process.env.SHOT_PS) await pg.screenshot({ path: process.env.SHOT_PS.replace(".png", "-budget.png"), fullPage: true, style: SHOT_STYLE });
  // Hem visar budgetvarningen som ett beslut.
  await pg.click('[data-tab="home"]');
  await wt("#view-home", /Annonsbudget: \d+ av 500/, "Hem visar inte budgetvarningen");
  // Stoppad regel: läge Godkänn men global paus, och standardregeln avstängd.
  await pricestep(psDb, { op: "settings_save", settings: { mode: "approve", paused: true } });
  await openAuto();
  await wt("#ps-mode", /pausad/, "pausen syns inte");
  await pg.uncheck('#ps-rules [data-rule="standard"]');
  await pg.waitForTimeout(400);
  await pg.click("#ps-simulate");
  await wt("#ps-msg", /0 förslag/, "avstängd regel ger förslag");
  await pg.click('#ps-filter [data-psf=""]');
  await wt("#ps-list", /avstängd/, "avstängd regel förklaras inte");
  if (process.env.SHOT_PS) await pg.screenshot({ path: process.env.SHOT_PS.replace(".png", "-stoppad.png"), fullPage: true, style: SHOT_STYLE });
  // Godkänn i grupp: hävd paus, regeln på, en vald rad skrivs.
  await pricestep(psDb, { op: "settings_save", settings: { paused: false, rules: { standard: { enabled: true } } } });
  await openAuto();
  await pg.click("#ps-simulate");
  await wt("#ps-msg", /2 förslag/, "förslagen kommer inte tillbaka");
  await pg.check('#ps-list [data-pick]:near(:text("71 kr → 63 kr"))').catch(() => pg.check("#ps-list [data-pick] >> nth=0"));
  await pg.click("#ps-apply");
  await wt("#ps-msg", /1 sänkta/, "godkännandet skriver inte");
  if (psWrites.length !== 1 || !/\/price$/.test(psWrites[0][1])) fail(`fel antal skrivningar: ${JSON.stringify(psWrites)}`);
  await pg.close();
  // Desktop (bred vy).
  const dk = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  await dk.route("**/*", handler);
  await dk.addInitScript(() => localStorage.setItem("token", JSON.stringify("test")));
  await dk.goto("http://app.local/#campaign");
  await dk.reload();
  await dk.waitForTimeout(500);
  await dk.click('#k-tabs [data-ktab="auto"]');
  await dk.waitForTimeout(800);
  if (process.env.SHOT_PS) await dk.screenshot({ path: process.env.SHOT_PS.replace(".png", "-desktop.png"), fullPage: true, style: SHOT_STYLE });
  await dk.close();
  await pricestep(psDb, { op: "settings_save", settings: { mode: "sim", paused: true } });
}

// Vinted: två exemplar från samma låda (fotograferade ovan med "Till Vinted") publiceras
// på datorn i ett halvt fönster. Katalogåtkomsten är låtsad i minnet; inget lämnar testet.
{
  const vq = lagerDb.sqlite.prepare("SELECT ad_id, item_id FROM vinted_queue ORDER BY position").all();
  if (vq.length !== 2) fail(`Vinted-kön har ${vq.length} varor efter fotograferingen, väntade 2`);
  // AI:n blir klar: samma grundrubrik på båda, finska tecken och lång rubrik på den andra.
  const setText = lagerDb.sqlite.prepare("UPDATE ads SET status = 'Klar', title = ?2, description = ?3, price = ?4, brand = 'Schleich' WHERE id = ?1");
  setText.run(vq[0]?.ad_id, "Schleich Horse Club Hannah", "Fin häst i gott skick.\nHyvä kunto – äöå ÄÖÅ.", 129);
  setText.run(vq[1]?.ad_id, "Schleich Horse Club Hannah och Cayenne med sadel, träns och schabrak i fint skick", "Andra hästen. Hevonen.", 119);
  lagerDb.sqlite.prepare("UPDATE ads SET model_number = '13001' WHERE id = ?").run(vq[0]?.ad_id);
  const fakeFs = () => {
    // Låtsad rotmapp (C:\Vinted) med en annan fil som aldrig får röras.
    const files = new Map([["Vinted/annat.txt", new Blob(["behåll"])], ["Vinted/__ID__/05.jpg", new Blob(["gammal"])]]);
    window.__fs = files;
    const dir = (path) => ({
      kind: "directory",
      name: path.split("/").pop(),
      queryPermission: async () => "granted",
      requestPermission: async () => "granted",
      getDirectoryHandle: async (n) => dir(`${path}/${n}`),
      getFileHandle: async (n) => ({ kind: "file", name: n, createWritable: async () => { let buf = null; return { write: async (b) => (buf = b), close: async () => { if (window.__failWrite) throw new Error("disken är full"); files.set(`${path}/${n}`, buf); } }; } }),
      entries: async function* () { for (const k of [...files.keys()]) if (k.startsWith(`${path}/`) && !k.slice(path.length + 1).includes("/")) yield [k.slice(path.length + 1), { kind: "file" }]; },
      removeEntry: async (n) => files.delete(`${path}/${n}`),
    });
    window.showDirectoryPicker = async () => { if (window.__denyDir) throw Object.assign(new Error("nekad"), { name: "NotAllowedError" }); return dir("Vinted"); };
  };
  // Service workern blockeras: dess förfrågningar går annars förbi de låtsade svaren.
  const vtCtx = await browser.newContext({ viewport: { width: 600, height: 900 }, acceptDownloads: true, serviceWorkers: "block" });
  const vt = await vtCtx.newPage();
  vt.on("pageerror", (e) => errors.push(e.message));
  await vt.context().grantPermissions(["clipboard-read", "clipboard-write"], { origin: "https://app.local" });
  await vt.route("**/*", handler);
  await vt.addInitScript(() => localStorage.setItem("token", JSON.stringify("test")));
  await vt.addInitScript(`(${fakeFs.toString().replace("__ID__", vq[0]?.item_id ?? "")})()`);
  // https: katalogåtkomst och urklipp kräver säker anslutning.
  await vt.goto("https://app.local/#vinted");
  const vw = (sel, re, what) => vt.waitForFunction(([q, r]) => new RegExp(r).test(((el) => (el && "value" in el && el.tagName !== "BUTTON" ? el.value : el?.textContent) ?? "")(document.querySelector(q))), [sel, re.source], { timeout: 5000 }).catch(async () => fail(`Vinted: ${what}: ${(await vt.textContent(sel).catch(() => "")).slice(0, 200)}`));
  await vw("#vt-progress", /0 av 2 publicerade · 2 kvar/, "kön visar inte 0 av 2");
  await vw("#vt-title-preview", new RegExp(`Schleich Horse Club Hannah – ${vq[0]?.item_id}`), "rubriken får inte lager-ID");
  if ((await vt.$$("#vt-thumbs .vt-thumb")).length !== 1) fail("miniatyrerna visas inte numrerade");
  if (!(await vt.isVisible("#vt-main img"))) fail("huvudbilden visas inte");
  // Titel ur produktregistret: hamnar i rubrikfältet och rör inget annat i utkastet.
  const vtBefore = await vt.evaluate(() => [document.querySelector("#vt-desc").value, document.querySelector("#vt-price").value, document.querySelectorAll("#vt-thumbs .vt-thumb").length]);
  await vt.click("#vt-product");
  await vt.waitForSelector("#pr-card [data-use]");
  await vt.click('#pr-card [data-lang="fi"]');
  await vt.click("#pr-card [data-use]");
  await vw("#vt-title", /^Schleich Testihevonen Felix 13001$/, "titeln ur registret hamnar inte i utkastet");
  const vtAfter = await vt.evaluate(() => [document.querySelector("#vt-desc").value, document.querySelector("#vt-price").value, document.querySelectorAll("#vt-thumbs .vt-thumb").length]);
  if (JSON.stringify(vtBefore) !== JSON.stringify(vtAfter)) fail("titelvalet ändrade annat i utkastet");
  await vt.click("#vt-img-more > summary");
  // Spara bilder: riktig JPEG i S000xx\01.jpg, gamla 05.jpg bort, andra filer orörda.
  await vt.click("#vt-save-imgs");
  await vw("#vt-img-msg", /1 av 1 sparade/, "bilderna sparas inte");
  const fsState = await vt.evaluate(async () => Promise.all([...window.__fs].map(async ([k, b]) => [k, [...new Uint8Array(await b.arrayBuffer())].slice(0, 3)])));
  const names = fsState.map(([k]) => k).sort();
  if (JSON.stringify(names) !== JSON.stringify(["Vinted/annat.txt", `Vinted/${vq[0]?.item_id}/01.jpg`].sort())) fail(`fel filer i bildmappen: ${names.join(", ")}`);
  const jpg = fsState.find(([k]) => k.endsWith("01.jpg"))?.[1];
  if (JSON.stringify(jpg) !== JSON.stringify([0xff, 0xd8, 0xff])) fail("bilden är ingen riktig JPEG");
  // Kopiera: hela fältet, även efter redigering, med lager-ID:t sist.
  await vt.fill("#vt-title", "Schleich Hannah häst");
  await vw("#vt-saved", /Sparat/, "redigeringen sparas inte automatiskt");
  await vt.click('[data-copy="title"]');
  await vw('[data-copy="title"]', /Kopierat/, "ingen Kopierat-bekräftelse");
  const clip = await vt.evaluate(() => navigator.clipboard.readText());
  if (clip !== `Schleich Hannah häst – ${vq[0]?.item_id}`) fail(`fel rubrik kopierad: ${clip}`);
  await vt.click('[data-copy="desc"]');
  if ((await vt.evaluate(() => navigator.clipboard.readText())) !== "Fin häst i gott skick.\nHyvä kunto – äöå ÄÖÅ.") fail("beskrivningen kopieras inte hel med finska tecken");
  await vt.click('[data-copy="price"]');
  if ((await vt.evaluate(() => navigator.clipboard.readText())) !== "129") fail("priset kopieras inte som bara 129");
  if (await vt.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1)) fail("Vinted-vyn ger vågrät rullning i 600 px");
  if (process.env.SHOT_VT) await vt.screenshot({ path: process.env.SHOT_VT.replace(".png", "-600.png"), fullPage: true, style: SHOT_STYLE });
  // Omladdning före bekräftelse: samma utkast, redigeringen kvar, "Redan publicerad?".
  await vt.reload();
  await vw("#vt-title", /Schleich Hannah häst/, "redigeringen finns inte kvar efter omladdning");
  if (!(await vt.isVisible("#vt-resume"))) fail("Redan publicerad? visas inte efter omladdning");
  // Svaret på bekräftelsen tappas (nätfel), sedan dubbelklick: en enda registrering.
  globalThis.VT_OFFLINE = true;
  await vt.fill("#vt-url", "https://www.vinted.se/items/4455667788-hannah");
  await vt.click("#vt-resume-confirm");
  await vw("#vt-msg", /Inte bekräftad/, "nätfelet visas inte");
  await vt.dblclick("#vt-confirm");
  await vw("#vt-progress", /1 av 2 publicerade · 1 kvar/, "Publicerad – nästa går inte vidare");
  const lst = lagerDb.sqlite.prepare("SELECT l.external_id, l.title FROM inv_listings l JOIN vinted_queue q ON q.listing_id = l.id").all();
  if (lst.length !== 1 || lst[0].external_id !== "4455667788" || lst[0].title !== `Schleich Hannah häst – ${vq[0]?.item_id}`) fail(`fel Vinted-registrering: ${JSON.stringify(lst)}`);
  // Nästa vara direkt: lång rubrik förkortas med lager-ID:t inom gränsen.
  await vw("#vt-title-preview", new RegExp(`förkortad`), "lång rubrik förkortas inte synligt");
  const t2 = await vt.textContent("#vt-title-preview");
  if (!t2.includes(`– ${vq[1]?.item_id}`)) fail("andra varans rubrik saknar sitt lager-ID");
  // Nekad katalogåtkomst: ZIP i stället, med uppmaning att packa upp.
  await vt.evaluate(() => (window.__denyDir = true));
  const dl = vt.waitForEvent("download", { timeout: 5000 }).catch(() => null);
  if (!(await vt.isVisible("#vt-save-imgs"))) await vt.click("#vt-img-more > summary");
  await vt.click("#vt-save-imgs");
  const zip = await dl;
  if (!zip || zip.suggestedFilename() !== `${vq[1]?.item_id}.zip`) fail("ZIP erbjuds inte när mappen nekas");
  await vw("#vt-img-msg", /Packa upp/, "uppmaningen att packa upp saknas");
  if (process.env.SHOT_VT) await vt.setViewportSize({ width: 480, height: 900 });
  await vt.setViewportSize({ width: 480, height: 900 });
  if (await vt.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1)) fail("Vinted-vyn ger vågrät rullning i 480 px");
  if (process.env.SHOT_VT) await vt.screenshot({ path: process.env.SHOT_VT.replace(".png", "-480.png"), fullPage: true, style: SHOT_STYLE });
  // Såld på annan kanal medan utkastet är öppet: bekräftelsen blockeras.
  const other = vq[1]?.item_id;
  await inventory(lagerDb, { op: "link", channel: "tradera", external_id: "T-VT", title: "Hannah", item_ids: [other] });
  await inventory(lagerDb, { op: "sale", channel: "tradera", external_order_id: "VT1", lines: [{ external_id: "T-VT", price: 150 }] });
  await vt.click("#vt-confirm");
  await vw("#vt-msg", /reserverad/, "bekräftelsen blockeras inte när varan sålts");
  if (lagerDb.sqlite.prepare("SELECT COUNT(*) AS n FROM vinted_queue WHERE state = 'publicerad'").get().n !== 1) fail("en såld vara registrerades på Vinted");
  await vt.setViewportSize({ width: 960, height: 900 });
  await vt.click("#vt-show-queue");
  await vw("#vt-queue", /reserverad/, "kön visar inte att varan är reserverad");
  if (process.env.SHOT_VT) await vt.screenshot({ path: process.env.SHOT_VT.replace(".png", "-960.png"), fullPage: true, style: SHOT_STYLE });
  await vtCtx.close();
}

await smokePeople({ browser, handler, fail, errors, shots: process.env.SHOT_PP, style: SHOT_STYLE });
await smokeVintedQueue({ browser, handler, fail, errors, shot: process.env.SHOT_VQ, style: SHOT_STYLE });

// Inköparen som den är förvald: nya partier på Tradera, två knappar, inget annat.
{
  const pg = await browser.newPage({ viewport: { width: 390, height: 844 }, deviceScaleFactor: process.env.SHOT_SI ? 2 : 1 });
  pg.on("pageerror", (e) => errors.push(e.message));
  await pg.route("**/*", handler);
  await pg.addInitScript(() => localStorage.setItem("token", JSON.stringify("test")));
  await pg.route("https://img.test/**", (r) => r.fulfill({ contentType: "image/svg+xml", body: decodeURIComponent(SC_IMG.split(",")[1]) }));
  const count = (n, what) => pg.waitForFunction((k) => document.querySelectorAll("#sc-list .sc-row").length === k, n, { timeout: 5000 }).catch(() => fail(`Enkla Inköparen: ${what}`));
  const labels = () => SC_ENV.DB.sqlite.prepare("SELECT label FROM scout_hits WHERE label IS NOT NULL").all().map((r) => r.label).join();
  await pg.goto("http://app.local/#lots");
  await pg.waitForSelector("#sc-list .sc-img img", { timeout: 5000 }).catch(() => fail("Enkla Inköparen: bilden saknas"));
  const n = await pg.locator("#sc-list .sc-row").count();
  for (const s of ["#sc-quick", "#sc-filter", "#sc-source", "#sc-trial-fold", "#sc-add-fold", "#sc-follow-fold", ".sc-calc", ".sc-gate", ".sc-buy"]) if (await pg.locator(s).first().isVisible()) fail(`Enkla Inköparen visar ${s}`);
  if (!/kr/.test(await pg.textContent("#sc-list .sc-price")) || !(await pg.locator('#sc-list a[href^="https://www.tradera.com/item/"]').count())) fail("Enkla Inköparen: pris eller länk saknas");
  if (await pg.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1)) fail("Enkla Inköparen ger vågrät rullning");
  if (process.env.SHOT_SI) await pg.screenshot({ path: process.env.SHOT_SI, fullPage: true, style: SHOT_STYLE });
  await pg.locator('#sc-list [data-label="ointressant"]').first().click();
  await count(n - 1, "annonsen försvinner inte efter Inte intressant");
  if (labels() !== "ointressant") fail(`Enkla Inköparen: svaret sparas inte: ${labels()}`);
  await pg.click("[data-undo-answer]");
  await count(n, "Ångra lägger inte tillbaka annonsen");
  await pg.locator('#sc-list [data-label="rakna"]').first().click();
  await count(n - 1, "annonsen försvinner inte efter Intressant");
  await pg.click('#sc-simple [data-simple="relevanta"]');
  await count(1, "annonsen finns inte under Intressanta");
  await pg.click("#sc-list [data-unlabel]");
  await count(0, "annonsen går inte att ta bort från Intressanta");
  if (labels()) fail("Enkla Inköparen: märkningen ligger kvar");
  // Alla verktyg finns kvar, och valet sparas.
  await pg.click("#sc-mode");
  await pg.waitForSelector("#sc-quick", { timeout: 4000 }).catch(() => fail("Visa alla verktyg fungerar inte"));
  await pg.reload();
  await pg.waitForSelector("#sc-filter", { timeout: 4000 }).catch(() => fail("valet av alla verktyg sparas inte"));
  await pg.click("#sc-mode");
  await pg.waitForSelector("#sc-simple", { timeout: 4000 }).catch(() => fail("den enkla listan går inte att välja igen"));
  await pg.close();
}

// Partiförsöket: ingång i Inköparen, blind märkning, bedömningen visas först efter märkningen.
{
  const pg = await browser.newPage({ viewport: { width: 390, height: 844 } });
  pg.on("pageerror", (e) => errors.push(e.message));
  await pg.route("**/*", handler);
  await pg.addInitScript(() => (localStorage.setItem("token", JSON.stringify("test")), localStorage.setItem("scout_full", localStorage.getItem("scout_full") ?? "1")));
  await pg.route("https://img.test/**", (r) => r.fulfill({ contentType: "image/svg+xml", body: decodeURIComponent(SC_IMG.split(",")[1]) }));
  await pg.goto("http://app.local/#lots");
  await pg.waitForTimeout(600);
  await pg.waitForSelector("#sc-list .sc-row");
  // Partier visas först, med prio och skäl. Resten finns under Små och bortsorterade.
  const parts = await pg.textContent("#sc-list");
  if (!/Prio [ABC][\s\S]*figurer enligt annonstexten/.test(parts) || (await pg.locator("#sc-list .sc-row").count()) !== 1) fail(`Partier är fel: ${parts}`);
  if (!(await pg.locator('#sc-filter .on[data-filter="partier"]').count()) || !/Alla 1/.test(await pg.textContent("#sc-prio"))) fail("Partier är inte förvalt");
  if ((await pg.locator("[data-gemini]:not([disabled])").count()) || !/Gemini är avstängd/.test(parts)) fail("Gemini går att trycka på fast den är avstängd");
  await pg.click('#sc-filter [data-filter="open"]');
  await pg.waitForFunction(() => !document.querySelector(".sc-gate") && document.querySelector("#sc-list .sc-row"));
  await pg.waitForSelector("#sc-list .sc-img img");
  await pg.waitForFunction(() => !/Hämtar rubrik/.test(document.querySelector("#sc-list").textContent));
  const all = await pg.textContent("#sc-list");
  if (!all.includes("Schleich 6 st hästar <b>och</b> 2 ryttare")) fail(`rubriken saknas eller är inte skyddad: ${all}`);
  if (!/finns inte kvar på Tradera/.test(all)) fail("borttagen annons visas inte som borttagen");
  await pg.click("#sc-list .sc-img");
  if (!(await pg.getAttribute("#sc-list .sc-img.big img", "src"))?.endsWith("/l.svg")) fail("bilden går inte att förstora");
  if (await pg.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1)) fail("förstorad bild ger vågrät rullning");
  await pg.click("#sc-list .sc-img");
  if (!/^Tradera, senaste körning: (\S+ )?\d\d:\d\d \(nyss\)$/.test(await pg.textContent("#sc-run"))) fail(`senaste körning saknas: ${await pg.textContent("#sc-run")}`);
  if (/Svara innan|Öppna annonsen och svara/.test(await pg.textContent("#view-scout"))) fail("instruktionstexten finns kvar");
  scAge = 5 * 60000;
  const scCalls = scItemCalls;
  await pg.click("#sc-refresh");
  await pg.waitForTimeout(500);
  if (!/5 min sedan/.test(await pg.textContent("#sc-run")) || !(await pg.locator("#sc-run.stale").count())) fail("gammal körning markeras inte");
  scAge = 10000;
  await pg.click("#sc-refresh");
  await pg.waitForTimeout(300);
  if (scItemCalls !== scCalls) fail("rubrik och bild hämtas om fast de redan finns i minnet");
  const first = pg.locator("#sc-list .sc-row").first();
  const before = await first.textContent();
  if (/Inköparen:|Antal i rubriken/.test(before)) fail(`bedömningen syns före märkningen: ${before}`);
  if (!/ledande bud|fast pris|utropspris/.test(before)) fail(`prisets betydelse saknas: ${before}`);
  if (!/Är detta ett parti du skulle vilja köpa till rätt pris\?/.test(before) || !/Relevant/.test(before) || !/Osäker/.test(before)) fail(`granskningsfrågan saknas: ${before}`);
  if (/Kontroll/.test(await pg.textContent("#sc-list"))) fail("kontrollurvalet syns före bedömningen");
  if (process.env.SHOT_SC) await pg.screenshot({ path: process.env.SHOT_SC, fullPage: true, style: SHOT_STYLE });
  const id = Number((await first.getAttribute("data-key")).split(":")[1]);
  await first.locator('[data-label="rakna"]').click();
  await pg.waitForSelector(`.sc-row[data-key="tradera:${id}"] .sc-verdict`);
  const after = await pg.textContent(`.sc-row[data-key="tradera:${id}"]`);
  if (!/Inköparen:/.test(after)) fail(`bedömningen visas inte efter märkningen: ${after}`);
  const lab = SC_ENV.DB.sqlite.prepare("SELECT label FROM scout_hits WHERE id = ?").get(id);
  if (lab?.label !== "rakna") fail("märkningen sparades inte");
  if (SC_ENV.DB.sqlite.prepare("SELECT COUNT(*) AS n FROM scout_hits").get().n !== 3) fail("dubbletter i försökets tabell");
  // Kalkylen: infälld med vinst och ROI, utfälld med uträkning, rättelse och logg.
  await runQueue(SC_ENV, { get: async () => ({ shortDescription: "Schleich 10 hästar", shippingOptions: [{ cost: 65 }] }) });
  await pg.click("#sc-refresh");
  const card = pg.locator("#sc-list .sc-row:has(.sc-profit)").first();
  await card.waitFor();
  const cKey = await card.getAttribute("data-key");
  const calc = pg.locator(`.sc-row[data-key="${cKey}"] .sc-calc`);
  if (await calc.locator("table").isVisible()) fail("kalkylen är inte infälld från början");
  if (!/kr\s+ROI −?\d+ %/.test(await calc.locator("summary").textContent())) fail(`vinst och ROI saknas: ${await calc.locator("summary").textContent()}`);
  if (process.env.SHOT_SC) await pg.screenshot({ path: process.env.SHOT_SC.replace(".png", "-infalld.png"), fullPage: true, style: SHOT_STYLE });
  await calc.locator("summary").click();
  if (!/Säkerhet: Medel[\s\S]*Hästar: 10 st[\s\S]*Riskreserv[\s\S]*Köparskydd[\s\S]*Frakt[\s\S]*Vinst/.test(await calc.textContent())) fail(`hela kalkylen visas inte: ${await calc.textContent()}`);
  if ((await calc.locator("[type=submit]").textContent()) !== "Antalen stämmer") fail("bekräftelseknappen saknas");
  await calc.locator('input[name="horses"]').fill("");
  await calc.locator("[type=submit]").click();
  await pg.waitForFunction((k) => /sparades inte/.test(document.querySelector(`.sc-row[data-key="${k}"] .sc-fix [role=status]`).textContent), cKey, { timeout: 5000 }).catch(() => fail("ett tomt antal stoppas inte"));
  await calc.locator('input[name="horses"]').fill("4");
  if ((await calc.locator("[type=submit]").textContent()) !== "Spara rättelse") fail("knappen byter inte text vid ändring");
  await calc.locator("[type=submit]").click();
  await pg.waitForFunction((k) => /Systemet sa: 10 hästar/.test(document.querySelector(`.sc-row[data-key="${k}"] .sc-calc`).textContent), cKey, { timeout: 5000 }).catch(() => fail("rättelsen visas inte"));
  if (!(await calc.locator("table").isVisible()) || !/Hästar: 4 st/.test(await calc.textContent())) fail("kortet räknades inte om");
  if (await pg.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1)) fail("kalkylen ger vågrät rullning");
  if (process.env.SHOT_SC) await calc.screenshot({ path: process.env.SHOT_SC.replace(".png", "-kalkyl.png"), style: SHOT_STYLE });
  // Status, köpbedömning och provläget.
  if (!/Färdig värdering/.test(await calc.locator("summary").textContent())) fail(`statusen saknas: ${await calc.locator("summary").textContent()}`);
  const buy = pg.locator(`.sc-row[data-key="${cKey}"] .sc-buy`);
  await buy.locator('[data-want="ja"]').click();
  await pg.waitForFunction((k) => document.querySelector(`.sc-row[data-key="${k}"] [data-want="ja"]`)?.getAttribute("aria-pressed") === "true", cKey, { timeout: 5000 }).catch(() => fail("köpbedömningen sparades inte"));
  if (process.env.SHOT_SC) await pg.locator(`.sc-row[data-key="${cKey}"]`).screenshot({ path: process.env.SHOT_SC.replace(".png", "-kort.png"), style: SHOT_STYLE });
  // En värdering med vinst till fast pris, så att provläget får en träff. Annonsens pris återställs direkt.
  const cheap = (price) => SC_ENV.DB.sqlite.prepare("UPDATE scout_hits SET price = ?1, buy_now = ?1 WHERE id = 900000002").run(price);
  cheap(150);
  await saveForecasts(SC_ENV);
  cheap(450);
  await pg.click("#sc-trial-fold summary");
  await pg.waitForSelector("#sc-rules");
  if (!/Hade gett en notis: \d+ av [1-9]/.test(await pg.textContent("#sc-trial"))) fail(`provläget saknar siffror: ${await pg.textContent("#sc-trial")}`);
  await pg.locator('#sc-rules [name="min_profit"]').first().fill("");
  await pg.click("#sc-rules [type=submit]");
  await pg.waitForFunction(() => /sparades inte/.test(document.querySelector("#sc-rules [role=status]").textContent), null, { timeout: 5000 }).catch(() => fail("en tom gräns stoppas inte"));
  await pg.locator('#sc-rules [name="min_profit"]').first().fill("1");
  await pg.locator('#sc-rules [name="min_roi"]').first().fill("1");
  await pg.click("#sc-rules [type=submit]");
  await pg.waitForFunction(() => /Sparat/.test(document.querySelector("#sc-rules [role=status]")?.textContent), null, { timeout: 5000 }).catch(() => fail("gränserna gick inte att spara"));
  if (!/Regel: Bra vinst/.test(await pg.textContent("#sc-trial"))) fail(`provläget visar inte regeln: ${await pg.textContent("#sc-trial")}`);
  if (await pg.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1)) fail("provläget ger vågrät rullning");
  if (process.env.SHOT_SC) await pg.locator("#sc-trial-fold").screenshot({ path: process.env.SHOT_SC.replace(".png", "-prov.png"), style: SHOT_STYLE });
  await pg.click("#sc-trial-fold summary");
  // Äldst först och uppföljningen.
  await pg.click('#sc-order [data-order="oldest"]');
  await pg.waitForTimeout(300);
  const ids = await pg.$$eval("#sc-list .sc-row", (els) => els.map((e) => Number(e.dataset.key.split(":")[1])));
  if (ids.join() !== [...ids].sort((a, b) => a - b).join()) fail(`äldst först ger fel ordning: ${ids}`);
  await pg.click("#sc-follow-fold summary");
  await pg.waitForSelector("#sc-follow table");
  const fol = await pg.textContent("#sc-follow");
  if (!/Möjligt missade sökresultat/.test(fol) || !/Relevanta enligt dig/.test(fol) || !/Auktion/.test(fol)) fail(`uppföljningen saknar siffror: ${fol}`);
  if (!/träffsäkerhet: 1 av minst 100/.test(fol)) fail(`mätningen saknas: ${fol}`);
  if (!/Din köpbedömning: 1 av minst 100/.test(fol) || !/Verkligt utfall/.test(fol)) fail(`köpbedömningen saknas i uppföljningen: ${fol}`);
  if (process.env.SHOT_SC) await pg.locator("#sc-follow-fold").screenshot({ path: process.env.SHOT_SC.replace(".png", "-folj.png"), style: SHOT_STYLE });
  if (await pg.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1)) fail("Partiförsöket ger vågrät rullning i 390 px");
  if (process.env.SHOT_SC) await pg.screenshot({ path: process.env.SHOT_SC.replace(".png", "-markt.png"), fullPage: true, style: SHOT_STYLE });

  // Blocket och Vinted: ny träff, manuellt kort, källfilter, märkning. Inga anrop till Tradera för dem.
  const extCalls = scItemCalls;
  const at = (min) => Date.now() - min * 60000;
  const deliver = (cards, t) => ingest(SC_ENV, toBatches(readPage("blocket", { url: BLOCKET_URL, html: blocketPage(cards) }, { run_id: `smoke-${t}`, observed_at: new Date(t).toISOString() }))[0], t);
  SC_ENV.DB.sqlite.exec("UPDATE scout_sources SET mode = 'live' WHERE source = 'blocket'");
  await pg.route("https://images.blocketcdn.se/**", (route) => route.fulfill({ contentType: "image/png", path: "public/icons/icon-192.png" }));
  await deliver([{ id: "11", title: "Schleich samling hästar", price: "400 kr" }], at(3));
  await deliver([{ id: "12", title: "Schleich 8 ryttare & <i>20 hästar</i>", price: "800 kr", img: "https://images.blocketcdn.se/dynamic/default/item/12/24c146cf-51c8-4ff6-bc1a-8bf6c4b37c51" }, { id: "11", title: "Schleich samling hästar", price: "400 kr" }], at(2));
  await pg.click('#sc-filter [data-filter="open"]');
  await pg.click("#sc-add-fold summary");
  await pg.fill("#sc-add-url", "https://www.vinted.se/items/77-x");
  await pg.fill("#sc-add-title", "Häst med ryttare och utrustning");
  await pg.fill("#sc-add-price", "72,02");
  await pg.click("#sc-add-save");
  await pg.waitForSelector('.sc-row[data-key="vinted:77"]');
  const bl = await pg.textContent('.sc-row[data-key="blocket:12"]');
  if (!bl.includes("Schleich 8 ryttare & <i>20 hästar</i>") || !/800 kr/.test(bl) || /Inköparen:|brutto/.test(bl)) fail(`Blocketkortet är fel: ${bl}`);
  if ((await pg.getAttribute('.sc-row[data-key="blocket:12"] a', "href")) !== "https://www.blocket.se/recommerce/forsale/item/12") fail("fel länk till Blocket");
  if (!/kan skickas/.test(bl) || !/Testby/.test(bl) || !(await pg.getAttribute('.sc-row[data-key="blocket:12"] img', "src")).includes("/dynamic/480w/item/12/")) fail(`Blocketkortet saknar frakt, ort eller bild: ${bl}`);
  if (!/Manuell/.test(await pg.textContent('.sc-row[data-key="vinted:77"]'))) fail("manuellt kort märks inte ut");
  if (await pg.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1)) fail("externa kort ger vågrät rullning");
  await pg.click("#sc-add-fold summary");
  // Vinted: bild från källan, svensk rubrik med originalet under, förstoring och bild som försvunnit.
  const vImg = (n) => `https://images1.vinted.net/t/0${n}_x/310x430/${n}.webp?s=ab${n}`;
  await pg.route("https://images1.vinted.net/**", (route) => (route.request().url() === vImg(2) ? route.fulfill({ status: 404 }) : route.fulfill({ contentType: "image/png", path: "public/icons/icon-192.png" })));
  const vinted = (cards, t) => ingest(SC_ENV, toBatches(readPage("vinted", { url: VINTED_URL, html: vintedPage(cards) }, { run_id: `smoke-v-${t}`, observed_at: new Date(t).toISOString() }))[0], t);
  SC_ENV.DB.sqlite.exec("UPDATE scout_sources SET mode = 'live' WHERE source = 'vinted'");
  const v0 = { id: "80", title: "Schleich", price: "90.00", fee: "100.00" };
  await vinted([v0], at(3));
  await vinted([{ id: "81", title: "Schleich hevoset", img: vImg(1) }, { id: "82", title: "Zestaw koni Schleich <b>", img: vImg(2) }, v0], at(2));
  await pg.click('#sc-filter [data-filter="open"]');
  await pg.waitForSelector('.sc-row[data-key="vinted:81"] .sc-ext-img');
  const vt81 = await pg.textContent('.sc-row[data-key="vinted:81"]');
  if (!/Schleich hästar\s*Original \(finska\): Schleich hevoset/.test(vt81)) fail(`översättningen syns inte: ${vt81}`);
  if (!(await pg.textContent('.sc-row[data-key="vinted:82"]')).includes("Set hästar Schleich <b>")) fail("översatt rubrik är inte textkodad");
  await pg.locator('.sc-row[data-key="vinted:82"]').scrollIntoViewIfNeeded();
  await pg.waitForFunction(() => /Bilden finns inte kvar/.test(document.querySelector('.sc-row[data-key="vinted:82"]').textContent), null, { timeout: 5000 }).catch(() => fail("en försvunnen bild visas inte som text"));
  await pg.click('.sc-row[data-key="vinted:81"] [data-zoom]');
  await pg.waitForSelector('.sc-row[data-key="vinted:81"] .sc-ext-img.big');
  if (await pg.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1)) fail("förstorad bild ger vågrät rullning");
  await pg.click('.sc-row[data-key="vinted:81"] [data-zoom]');
  await pg.waitForSelector('.sc-row[data-key="vinted:81"] .sc-ext-img:not(.big)');
  SC_ENV.DB.sqlite.exec("UPDATE scout_sources SET mode = 'off' WHERE source = 'vinted'");
  if (process.env.SHOT_SC) await pg.screenshot({ path: process.env.SHOT_SC.replace(".png", "-extern.png"), fullPage: true, style: SHOT_STYLE });
  await pg.click('#sc-source [data-source="blocket"]');
  await pg.waitForFunction(() => document.querySelectorAll("#sc-list .sc-row").length === 1);
  await pg.click('.sc-row[data-key="blocket:12"] [data-label="redan_sald"]');
  await pg.waitForSelector('.sc-row[data-key="blocket:12"] .sc-verdict');
  if (!/Redan såld när jag öppnade[\s\S]*Granska först[\s\S]*800 kr brutto/.test(await pg.textContent('.sc-row[data-key="blocket:12"]'))) fail("bedömningen visas inte efter märkningen av Blocketkortet");
  await pg.click('#sc-filter [data-filter="older"]');
  await pg.waitForSelector('.sc-row[data-key="blocket:11"]');
  if (scItemCalls !== extCalls) fail("externa kort gav anrop till Tradera");
  // Drift: ett kort per källa, med läge och orsak till uteblivna notiser.
  await recordPage(SC_ENV.DB, [{ id: 768000001, shortDescription: "Schleich 10 hästar", itemType: "PureBuyItNow", buyItNowPrice: 200 }]);
  SC_ENV.DB.sqlite.exec("UPDATE scout_hits SET first_seen = '2020-01-01' WHERE id <> 768000001; UPDATE scout_external SET first_seen = '2020-01-01'");
  await runQueue(SC_ENV, { get: async () => ({ shortDescription: "Schleich 10 hästar", shippingOptions: [{ cost: 65 }] }) });
  // Uppföljningen av Blocket har egna siffror i testerna; här provas bara att kortet visas rätt.
  const follow = {
    since: "2026-12-10T10:00:00Z", until: "2026-12-24T10:00:00Z", done: false, takeover: 9, before: { days: 4.6, new: 19, relevant: 6, new_per_day: 4.1, relevant_per_day: 1.3 },
    after: { days: 6, new: 20, relevant: 9, new_per_day: 3.3, relevant_per_day: 1.5, fresh: 15, aged: 20, median_min: 90 }, days: Array.from({ length: 14 }, (_, i) => ({ day: `2026-12-${10 + i}`, new: (i * 5) % 7, relevant: 1 })),
  };
  globalThis.EXT_STATUS = { ...(await externalStatus(SC_ENV)), follow };
  await pg.evaluate(() => (location.hash = "#ops"));
  await pg.waitForFunction(() => /Inköparen · Vinted/.test(document.querySelector("#o-runs")?.textContent ?? ""), null, { timeout: 5000 }).catch(() => fail("Drift visar inte de externa källorna"));
  const ops = await pg.textContent("#o-runs");
  if (!/Inköparen · Blocket[\s\S]*Igång[\s\S]*ingen notis:[\s\S]*Inköparen · Vinted[\s\S]*Avstängd[\s\S]*1 manuella/.test(ops)) fail(`Drift är fel: ${ops}`);
  if (await pg.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1)) fail("Drift ger vågrät rullning");
  if (!/Blocket utan sortering[\s\S]*6 av 14 dagar[\s\S]*Före \(4,6 d\)[\s\S]*Nya annonser4,13,3−20 %[\s\S]*Relevanta1,31,5\+15 %[\s\S]*2 h i median\. 15 av 20[\s\S]*9 äldre annonser/.test(await pg.textContent("#o-follow"))) fail(`uppföljningen av Blocket är fel: ${await pg.textContent("#o-follow")}`);
  if (process.env.SHOT_SC) await pg.locator("#o-follow").screenshot({ path: process.env.SHOT_SC.replace(".png", "-blocket-uppfoljning.png") });
  // Analyskön: läget syns och schablonerna går att ändra.
  if (!/annonsnotiser pausade[\s\S]*Notiser från Tradera · provläge[\s\S]*Inget skickas[\s\S]*2 notiser \(A och B direkt 1, samlat per säljare 0, C samlat per dygn 1\)[\s\S]*bara sökord 48[\s\S]*Köp nu 149 kr/.test(ops)) fail(`Notiserna i provläge visas inte: ${ops}`);
  if (process.env.SHOT_SC) await pg.locator("#o-runs .notice-card").screenshot({ path: process.env.SHOT_SC.replace(".png", "-notiser.png") });
  if (!/Automatisk värdering[\s\S]*Igång[\s\S]*\d+ klara[\s\S]*\d+ med kalkyl/.test(ops)) fail(`Analyskön visas inte i Drift: ${ops}`);
  await pg.click("#o-analysis summary");
  if ((await pg.inputValue('#o-analysis input[name="horse"]')) !== "45") fail("fel startvärde för häst");
  if (process.env.SHOT_SC) await pg.locator("#o-runs").screenshot({ path: process.env.SHOT_SC.replace(".png", "-drift.png") });
  await pg.locator("#o-runs .ext-card").nth(1).getByRole("button", { name: "Prov" }).click();
  await pg.waitForFunction(() => /Inköparen · Vinted[\s\S]*Provläge/.test(document.querySelector("#o-runs").textContent));
  if (SC_ENV.DB.sqlite.prepare("SELECT mode FROM scout_sources WHERE source = 'vinted'").get().mode !== "shadow") fail("läget sparades inte");
  await pg.fill('#o-analysis input[name="horse"]', "50");
  await pg.click('#o-analysis button[type="submit"]');
  await pg.waitForFunction(() => !document.querySelector('#o-analysis button[type="submit"]').disabled, null, { timeout: 5000 }).catch(() => fail("schablonerna gick inte att spara"));
  if (JSON.parse(SC_ENV.DB.sqlite.prepare("SELECT data FROM analysis_settings").get().data).horse !== 50 || (await pg.inputValue('#o-analysis input[name="horse"]')) !== "50") fail("schablonen sparades inte");
  // Gemini: avstängd från början, slås på efter bekräftelse, och pausen rörs inte.
  if (!/Inköparen · Gemini[\s\S]*Avstängd[\s\S]*0,00 av 50,00 kr/.test(await pg.textContent("#o-gemini"))) fail(`Gemini är fel i Drift: ${await pg.textContent("#o-gemini")}`);
  pg.once("dialog", (d) => (/fakturering/.test(d.message()) ? d.accept() : d.dismiss()));
  await pg.click("#an-gemini");
  await pg.waitForFunction(() => /Gemini på/.test(document.querySelector("#an-gemini").textContent), null, { timeout: 5000 }).catch(() => fail("Gemini gick inte att slå på"));
  // En brytare per marknadsplats och eget tak. Tradera är av tills du slår på.
  if (!/Tradera av[\s\S]*Vinted på[\s\S]*Blocket på/.test(await pg.textContent("#o-gemini"))) fail("brytarna per marknadsplats är fel från början");
  await pg.click("#an-gemini-blocket");
  await pg.waitForFunction(() => /Blocket av/.test(document.querySelector("#an-gemini-blocket").textContent), null, { timeout: 5000 }).catch(() => fail("Blocket gick inte att stänga av"));
  await pg.click("#an-gemini-blocket");
  await pg.waitForFunction(() => /Blocket på/.test(document.querySelector("#an-gemini-blocket").textContent), null, { timeout: 5000 }).catch(() => fail("Blocket gick inte att slå på"));
  await pg.fill('#an-gemini-cap input[name="cap"]', "20");
  await pg.click('#an-gemini-cap [type="submit"]');
  await pg.waitForFunction(() => /av 20,00 kr/.test(document.querySelector("#o-gemini").textContent), null, { timeout: 5000 }).catch(() => fail("taket gick inte att ändra"));
  if (await pg.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1)) fail("reglagen för Gemini ger vågrät rullning");
  if (process.env.SHOT_SC) await pg.locator("#o-gemini").screenshot({ path: process.env.SHOT_SC.replace(".png", "-gemini-drift.png") });
  await pg.click("#an-vision");
  await pg.waitForFunction(() => /bildanalysen avstängd/.test(document.querySelector("#o-analysis").textContent), null, { timeout: 5000 }).catch(() => fail("bildanalysen gick inte att stänga av"));
  await saveForecasts(SC_ENV);
  await pg.click("#an-auto");
  await pg.waitForFunction(() => /Pausad sedan[\s\S]*Snabbvärdera fortsätter[\s\S]*Automatisk värdering av/.test(document.querySelector("#o-analysis").textContent), null, { timeout: 5000 }).catch(() => fail("den automatiska värderingen gick inte att pausa"));
  if (process.env.SHOT_SC) await pg.locator("#o-analysis").screenshot({ path: process.env.SHOT_SC.replace(".png", "-paus-drift.png") });
  // Pausad: en ny annons visas utan att kallas väntande, och den sparade värderingen märks när priset ändrats.
  await recordPage(SC_ENV.DB, [{ id: 768000002, shortDescription: "Schleich 6 hästar", itemType: "PureBuyItNow", buyItNowPrice: 150 }]);
  SC_ENV.DB.sqlite.exec("UPDATE scout_hits SET buy_now = 170 WHERE id = 768000001");
  await runQueue(SC_ENV, { get: async () => fail("analys under pausen") });
  await pg.evaluate(() => (location.hash = "#scout"));
  await pg.click('#sc-filter [data-filter="open"]').catch(() => {});
  await pg.click('#sc-source [data-source="tradera"]').catch(() => {});
  await pg.waitForFunction(() => /Automatisk värdering pausad/.test(document.querySelector('.sc-row[data-key="tradera:768000002"]')?.textContent ?? ""), null, { timeout: 5000 }).catch(() => fail("den nya annonsen visas inte som pausad"));
  const old = '.sc-row[data-key="tradera:768000001"]';
  if (await pg.$(`${old} .sc-calc summary`)) await pg.click(`${old} .sc-calc summary`);
  const paused = await pg.textContent(old);
  if (!/äldre pris[\s\S]*räknad på 200 kr, nu 170 kr/.test(paused.replace(/\u00a0/g, " "))) fail(`den äldre kalkylen märks inte: ${paused}`);
  if (await pg.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1)) fail("pausade kort ger vågrät rullning");
  // Räkna med Gemini på kortet: avstängt för Tradera, sedan ett anrop, facit och ingen ny kostnad.
  {
    globalThis.AD_ON = true;
    const ad = '.sc-row[data-key="tradera:768000001"]';
    const wait = (fn, msg) => pg.waitForFunction(fn, ad, { timeout: 5000 }).catch(async () => fail(`${msg}: ${await pg.textContent(ad).catch(() => "kortet saknas")}`));
    await pg.click('#sc-filter [data-filter="partier"]');
    await wait((s) => document.querySelector(`${s} .sc-prio`), "kortet saknas i Partier");
    if (!(await pg.isDisabled(`${ad} [data-gemini]`)) || !/avstängt för Tradera/.test(await pg.textContent(ad))) fail("Tradera är inte spärrat på kortet");
    SC_ENV.DB.sqlite.exec("UPDATE analysis_settings SET gemini_tradera = 1");
    await pg.click("#sc-refresh");
    await wait((s) => document.querySelector(`${s} [data-gemini]:not([disabled])`), "knappen går inte att trycka på");
    if (process.env.SHOT_SC) await pg.screenshot({ path: process.env.SHOT_SC.replace(".png", "-partier.png"), fullPage: true, style: SHOT_STYLE });
    let calls = 0;
    globalThis.AD_ITEM = async () => ({ id: 768000001, imageLinks: ["https://img.tradera.net/a.jpg"] });
    globalThis.AD_FETCH = async () => new Response(new Uint8Array([0xff, 0xd8, 0xff, 0xda, 0, 2, 1, 0xff, 0xd9]));
    globalThis.AD_GEMINI = async (model) => (calls++, { candidates: [{ content: { parts: [{ text: JSON.stringify({ counts: { horses: 7, foals: 1, riders: 4, people: 0, other: 0 }, confidence: "medium", notes: ["En ryttare ligger <b>ned</b>."], flags: [] }) }] }, finishReason: "STOP" }], usageMetadata: { promptTokenCount: 5200, candidatesTokenCount: 240 }, modelVersion: `${model}-001` });
    await pg.click(`${ad} [data-gemini]`);
    await wait((s) => /Gemini: 7 hästar, 1 föl, 4 ryttare/i.test(document.querySelector(s)?.textContent ?? ""), "Geminis antal visas inte");
    const shown = (await pg.textContent(ad)).replace(/\u00a0/g, " ");
    if (!/12 figurer enligt Gemini/.test(shown) || !/<b>ned<\/b>/.test(shown) || !/1 bild · 0,\d{3} kr · gemini[\w.-]+-001/.test(shown) || !/Räkna igen/.test(shown)) fail(`svaret från Gemini är ofullständigt: ${shown}`);
    if (await pg.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1)) fail("kortet med Gemini ger vågrät rullning");
    if (process.env.SHOT_SC) await pg.locator(ad).screenshot({ path: process.env.SHOT_SC.replace(".png", "-partier-gemini.png"), style: SHOT_STYLE });
    await pg.fill(`${ad} .sc-gfix [name="riders"]`, "5");
    await pg.click(`${ad} .sc-gfix [type="submit"]`);
    await wait((s) => /Dina antal: 7 hästar, 1 föl, 5 ryttare[\s\S]*Gemini sa: 7 hästar, 1 föl, 4 ryttare/i.test(document.querySelector(s)?.textContent ?? ""), "facit sparades inte");
    if (/Räkna igen/.test(await pg.textContent(ad))) fail("ett kontrollerat parti går att räkna igen");
    if (calls !== 1) fail(`Gemini anropades ${calls} gånger`);
    // Prio C: tre bilder per rad med pris, plattform och länk. Ett tryck fäller ut kortet med Gemini-knappen.
    {
      const data = (i) => JSON.stringify({ reasons: ["inga_partitecken", "bara_marke"], counts: {}, model_numbers: [], price_ore: 5000 + i * 1000, image_url: `https://images1.vinted.net/t/${i}.jpeg` });
      const put = SC_ENV.DB.sqlite.prepare("INSERT INTO scout_external (source, external_id, first_seen, changed_at, origin, tier, title, data) VALUES ('vinted', ?, ?, ?, 'live', 'kolla_bild', 'Schleich', ?)");
      const now = new Date().toISOString();
      for (let i = 1; i <= 7; i++) put.run(`99000${i}`, now, now, data(i));
      await pg.route("https://images1.vinted.net/**", (r) => r.fulfill({ contentType: "image/svg+xml", body: decodeURIComponent(SC_IMG.split(",")[1]) }));
      await pg.click('#sc-source [data-source="all"]');
      await pg.waitForFunction(() => document.querySelectorAll("#sc-list .sc-tile").length >= 7, null, { timeout: 5000 }).catch(() => fail("galleriet saknas"));
      const size = pg.viewportSize();
      await pg.setViewportSize({ width: 390, height: 844 });
      const perRow = await pg.evaluate(() => {
        const tops = [...document.querySelectorAll("#sc-list .sc-tile")].map((x) => Math.round(x.getBoundingClientRect().top));
        return tops.filter((t) => t === tops[0]).length;
      });
      if (perRow !== 3) fail(`galleriet har ${perRow} bilder per rad på mobil`);
      const tile = '.sc-tile[data-key="vinted:990001"]';
      const text = (await pg.textContent(tile)).replace(/\u00a0/g, " ");
      if (!/60 kr[\s\S]*Vinted/.test(text) || !/vinted\.se\/items\/990001/.test(await pg.getAttribute(`${tile} a`, "href"))) fail(`rutan är ofullständig: ${text}`);
      if (await pg.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1)) fail("galleriet ger vågrät rullning");
      if (process.env.SHOT_SC) await pg.screenshot({ path: process.env.SHOT_SC.replace(".png", "-galleri.png"), fullPage: true, style: SHOT_STYLE });
      await pg.click(`${tile} [data-open]`);
      const card = '.sc-row[data-key="vinted:990001"]';
      await pg.waitForSelector(`${card} [data-gemini]`);
      if (!/Prio C[\s\S]*Antalet är okänt/.test(await pg.textContent(card))) fail("det utfällda kortet saknar skälet");
      // Märkt som relevant: finns kvar i Mina relevanta.
      await pg.click(`${card} [data-label="rakna"]`);
      await pg.waitForSelector(`${card} [data-unlabel]`);
      await pg.click(`${card} [data-fold]`);
      await pg.waitForSelector(tile);
      await pg.click('#sc-filter [data-filter="relevanta"]');
      await pg.waitForFunction(() => document.querySelector('.sc-row[data-key="vinted:990001"]') && !document.querySelector(".sc-tile"), null, { timeout: 5000 }).catch(() => fail("Mina relevanta saknar den märkta annonsen"));
      if (calls !== 1) fail("galleriet anropade Gemini");
      // Säljare med flera annonser: ett kort, urval och paketbud. Markera alla visade, ångra, prissänkning och ny annons.
      {
        const db = SC_ENV.DB.sqlite;
        db.exec("UPDATE scout_external SET data = json_set(data, '$.seller_id', '5001') WHERE external_id IN ('990003', '990004', '990005', '990006', '990007')");
        const g = '.sc-seller[data-seller="seller:vinted:5001"]';
        const plain = async (sel) => (await pg.textContent(sel)).replace(/[\u00a0\u202f]/g, " ").replace(/\s+/g, " ");
        await pg.click('#sc-filter [data-filter="partier"]');
        await pg.waitForSelector(g, { timeout: 5000 }).catch(() => fail("säljarkortet saknas"));
        if (!/Säljare med 5 annonser[\s\S]*Aktiva annonser ?5[\s\S]*Figurer i annonserna ?okänt[\s\S]*500 kr[\s\S]*Snitt per annons ?100 kr/.test(await plain(g))) fail(`säljarkortet är ofullständigt: ${await plain(g)}`);
        if (await pg.locator('#sc-list [data-key="vinted:990007"]').count() !== 1) fail("samma annons visas två gånger");
        await pg.click(`${g} [data-wide]`);
        await pg.waitForSelector(`${g} .sc-bids`);
        if ((await pg.locator(`${g} .sc-tile`).count()) !== 5 || (await pg.locator(`${g} .sc-tile a[href*="vinted.se/items/"]`).count()) !== 5) fail("säljarens galleri saknar annonser eller länkar");
        if (!/5 annonser valda: 500 kr[\s\S]*20 % ?400 kr ?80 kr ?30 % ?350 kr ?70 kr ?40 % ?300 kr ?60 kr ?50 % ?250 kr ?50 kr/.test(await plain(`${g} .sc-bids`))) fail(`paketbuden är fel: ${await plain(`${g} .sc-bids`)}`);
        await pg.uncheck(`${g} [data-key="vinted:990007"] [data-pick]`);
        await pg.fill(`${g} [data-own]`, "185");
        if (!/4 annonser valda: 380 kr[\s\S]*Ditt bud, 51,3 % ?185 kr ?46 kr/.test(await plain(`${g} .sc-bids`))) fail(`eget bud är fel: ${await plain(`${g} .sc-bids`)}`);
        if (await pg.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1)) fail("säljarkortet ger vågrät rullning");
        if (process.env.SHOT_SC) await pg.locator(g).screenshot({ path: process.env.SHOT_SC.replace(".png", "-saljare.png"), style: SHOT_STYLE });
        // Hela kortet med Gemini-knappen öppnas inne hos säljaren.
        await pg.click(`${g} [data-key="vinted:990003"] [data-open]`);
        await pg.waitForSelector(`${g} .sc-row[data-key="vinted:990003"] [data-gemini]`, { timeout: 5000 }).catch(() => fail("annonsen öppnas inte hos säljaren"));
        await pg.click(`${g} [data-key="vinted:990003"] [data-fold]`);
        await pg.waitForSelector(`${g} .sc-tile[data-key="vinted:990003"]`);
        if (process.env.SHOT_SC) await pg.screenshot({ path: process.env.SHOT_SC.replace(".png", "-ordning.png"), fullPage: true, style: SHOT_STYLE });
        await pg.click("#sc-mark-all");
        await pg.waitForFunction(() => /annonser är granskade/.test(document.querySelector("#sc-undo").textContent) && !document.querySelector("#sc-list > li"), null, { timeout: 5000 }).catch(() => fail("granskade annonser döljs inte"));
        await pg.click("#sc-reviewed");
        await pg.waitForFunction((x) => /Säljaren är granskad/.test(document.querySelector(x)?.textContent ?? ""), g, { timeout: 5000 }).catch(() => fail("Visa granskade visar inte säljaren"));
        await pg.click("#sc-reviewed");
        await pg.waitForFunction(() => !document.querySelector("#sc-list > li"));
        // Sänkt pris och en ny annons visar säljaren igen.
        db.exec("UPDATE scout_external SET data = json_set(data, '$.price_ore', 4000) WHERE external_id = '990004'");
        put.run("990008", now, now, JSON.stringify({ ...JSON.parse(data(8)), seller_id: "5001" }));
        await pg.click("#sc-refresh");
        await pg.waitForFunction((x) => /1 ny sedan du granskade[\s\S]*5 annonser valda/.test(document.querySelector(x)?.textContent ?? "") && /Sänkt pris: 90/.test(document.querySelector(x).textContent), g, { timeout: 5000 }).catch(async () => fail(`säljaren kommer inte tillbaka: ${await pg.textContent("#sc-list")}`));
        if (process.env.SHOT_SC) await pg.locator(g).screenshot({ path: process.env.SHOT_SC.replace(".png", "-saljare-ny.png"), style: SHOT_STYLE });
        await pg.click(`${g} > .sc-review [data-review="1"]`);
        await pg.waitForFunction((x) => /Säljaren är granskad/.test(document.querySelector(x).textContent), g);
        db.exec("UPDATE scout_external SET reviewed_at = NULL, reviewed_ore = NULL; UPDATE scout_hits SET reviewed_at = NULL, reviewed_price = NULL, reviewed_buy = NULL");
        if (calls !== 1) fail("säljarkortet anropade Gemini");
      }
      SC_ENV.DB.sqlite.exec("DELETE FROM scout_external WHERE external_id LIKE '99000%'");
      await pg.setViewportSize(size);
      await pg.click('#sc-source [data-source="tradera"]');
    }
    globalThis.AD_ON = false;
    await pg.click('#sc-filter [data-filter="open"]');
    await pg.waitForFunction(() => document.querySelector('.sc-row[data-key="tradera:768000002"]') && !document.querySelector(".sc-gate"));
  }
  if (process.env.SHOT_SC) await pg.locator("#sc-list").screenshot({ path: process.env.SHOT_SC.replace(".png", "-paus.png"), style: SHOT_STYLE });
  if (await pg.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1)) fail("schablonerna ger vågrät rullning");
  await pg.close();
}

// Produktregistret: sök numret, jämför, välj språk, granska. Och Inköparen när registret inte svarar.
{
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, serviceWorkers: "block" });
  const pg = await ctx.newPage();
  pg.on("pageerror", (e) => errors.push(e.message));
  await ctx.grantPermissions(["clipboard-read", "clipboard-write"], { origin: "https://app.local" });
  await pg.route("**/*", handler);
  await pg.addInitScript(() => (localStorage.setItem("token", JSON.stringify("test")), localStorage.setItem("scout_full", localStorage.getItem("scout_full") ?? "1")));
  const shot = async (name) => process.env.SHOT_PR && (await pg.waitForTimeout(300), await pg.screenshot({ path: process.env.SHOT_PR.replace(".png", `-${name}.png`), fullPage: true, style: SHOT_STYLE }));
  const wide = async (what) => (await pg.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1)) && fail(`${what} ger vågrät rullning`);
  await pg.goto("https://app.local/#hub");
  await pg.click('#view-hub [data-go="product"]');
  await pg.fill("#pr-q", "13001");
  await pg.waitForSelector("#pr-card .pr-headline").catch(() => fail("numret öppnar inte modellen"));
  const card = await pg.textContent("#pr-card");
  if (!/13001 · Testhäst hingst/.test(card)) fail(`fel modell: ${card}`);
  const fi = (await pg.textContent('.pr-market[data-country="FI"]')).replace(/\s+/g, " ");
  if (!/64,99–89,90 €/.test(fi) || !/2 butiksposter/.test(fi) || !/Slutpris saknas/.test(fi) || !/2026-12-01/.test(fi)) fail(`finska priser är fel: ${fi}`);
  if (!/Osäkra träffar, ingår inte i priset.*ori Felix <i>x<\/i>/.test(fi)) fail(`ledtråden saknas eller är inte skyddad: ${fi}`);
  await pg.waitForSelector("#pr-card .pr-images img[src^='blob:']").catch(() => fail("referensbilderna visas inte"));
  if (!prImages) fail("bilderna hämtas inte genom servern");
  await pg.click('#pr-card [data-lang="fi"]');
  if ((await pg.inputValue("#pr-title")) !== "Schleich Testihevonen Felix 13001") fail("den finska titeln är fel");
  await pg.click("#pr-card [data-copy]");
  if ((await pg.evaluate(() => navigator.clipboard.readText())) !== "Schleich Testihevonen Felix 13001") fail("titeln kopieras inte");
  await wide("produktkortet");
  await shot("kort");
  // Flera modeller med samma nummer: inget väljs åt dig.
  await pg.fill("#pr-q", "13002");
  await pg.waitForFunction(() => document.querySelectorAll("#pr-results .pr-hit").length === 2).catch(() => fail("båda modellerna med samma nummer visas inte"));
  if (await pg.isVisible("#pr-card")) fail("ett tvetydigt nummer öppnade ett kort");
  await shot("flera");
  // Modellförslag: avvisa, ångra, avvisa, godkänn nästa, ångra, hoppa över och spara ett nummer utanför katalogen.
  await pg.click("#pr-go-suggest");
  const fs = async (re, what) => pg.waitForFunction((r) => new RegExp(r).test(document.querySelector("#pr-suggest").textContent.replace(/\s+/g, " ")), re, { timeout: 4000 }).catch(async () => fail(`${what}: ${(await pg.textContent("#pr-suggest")).replace(/\s+/g, " ").slice(0, 300)}`));
  await fs("Säkert · 93 %.*13003 · Föl", "modellförslaget visas inte");
  await pg.waitForFunction(() => document.querySelectorAll("#pr-suggest .fs-pair img[src^='blob:']").length === 2).catch(() => fail("bilderna i förslaget visas inte"));
  if (await pg.locator("#pr-suggest i").count()) fail("rubriken i förslaget är inte skyddad");
  await wide("förslagen");
  await shot("forslag");
  await pg.click('#pr-suggest [data-fs="wrong"]');
  await fs("13003 är avvisad.*71 %.*13001 · Testhäst hingst", "nästa förslag visas inte");
  await pg.click('#pr-suggest [data-fs="undo"]');
  await fs("93 %.*13003 · Föl.*Andra förslag", "avvisningen ångras inte");
  await pg.click('#pr-suggest [data-fs="wrong"]');
  await fs("71 %.*13001", "förslaget avvisas inte");
  await pg.click('#pr-suggest [data-fs="ok"]');
  await fs("Sparad som 13001.*19999", "godkännandet sparas inte");
  if (PR_ENV.CATALOG.sqlite.prepare("SELECT status, item_id FROM market_item_links WHERE pid = 'BB-2'").get().item_id !== 1) fail("förslaget sparade fel modell");
  await pg.click('#pr-suggest [data-fs="undo"]');
  await fs("71 %.*13001", "godkännandet ångras inte");
  await pg.click('#pr-suggest [data-fs="skip"]');
  await fs("Finns inte i katalogen", "hoppa över fungerar inte");
  await shot("forslag-saknas");
  await pg.click('#pr-suggest [data-fs="ok"]');
  await fs("Bara överhoppade poster är kvar", "kön tar inte slut");
  if (PR_ENV.CATALOG.sqlite.prepare("SELECT status, item_number FROM market_item_links WHERE pid = 'AA-4'").get().item_number !== "19999") fail("numret utanför katalogen sparas inte");
  await pg.click('#pr-suggest [data-fs="again"]');
  await fs("71 %.*13001", "överhoppade poster kommer inte tillbaka");
  // Granska ledtråden och bekräfta.
  await pg.click("#pr-go-review");
  await pg.waitForSelector('.pr-rev[data-pid="BB-2"] [data-decide="verify"]');
  await wide("granskningen");
  await shot("granska");
  await pg.click('.pr-rev[data-pid="BB-2"] [data-decide="verify"]');
  await pg.waitForSelector('.pr-rev[data-pid="BB-2"] [data-decide="reset"]').catch(() => fail("beslutet sparades inte"));
  if (PR_ENV.CATALOG.sqlite.prepare("SELECT status, item_id FROM market_item_links WHERE pid = 'BB-2'").get().item_id !== 1) fail("fel modell sparades");
  // Inköparen: modellen slås upp efteråt, och listan fungerar när registret hänger.
  const live = Date.now();
  const card2 = (id, title) => ({ id, title, price: "90 kr" });
  await ingest(SC_ENV, toBatches(readPage("blocket", { url: BLOCKET_URL, html: blocketPage([card2("31", "Schleich parti 13001 3 hästar"), card2("12", "Schleich 8 ryttare")]) }, { run_id: `smoke-pr-${live}`, observed_at: new Date(live).toISOString() }))[0], live);
  const lots = async () => {
    await pg.goto("https://app.local/#lots");
    await pg.reload();
    await pg.waitForSelector("#sc-list .sc-row");
    await pg.click('#sc-source [data-source="blocket"]');
    await pg.click('#sc-filter [data-filter="open"]');
    await pg.waitForSelector('.sc-row[data-key="blocket:31"]', { timeout: 5000 }).catch(() => fail("Inköparen visar inte kortet"));
  };
  prDown = true;
  await lots();
  if (await pg.locator('.sc-row[data-key="blocket:31"] [data-product]').count()) fail("modellrad utan svar");
  if (!(await pg.isVisible('.sc-row[data-key="blocket:31"] [data-label]'))) fail("Inköparen stannar när registret inte svarar");
  prDown = false;
  await lots();
  await pg.waitForSelector('.sc-row[data-key="blocket:31"] [data-product]', { timeout: 6000 }).catch(() => fail("Inköparen visar inte modellen"));
  if (!/13001 Testhäst hingst · butikspris FI/.test(await pg.textContent('.sc-row[data-key="blocket:31"]'))) fail("fel modellrad i Inköparen");
  await shot("inkoparen");
  await pg.click('.sc-row[data-key="blocket:31"] [data-product]');
  await pg.waitForSelector("#pr-card .pr-headline");
  await pg.click("#btn-back");
  if (!(await pg.isVisible("#view-scout"))) fail("Tillbaka leder inte till Inköparen");
  await ctx.close();
}

// Snabbvärdera: välj, beskär, värdera, rätta, spara och köp. HEIC testas med en syntetisk bild.
{
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, serviceWorkers: "block", deviceScaleFactor: process.env.SHOT_Q ? 2 : 1 });
  await ctx.grantPermissions(["clipboard-read", "clipboard-write"], { origin: "https://app.local" });
  const pg = await ctx.newPage();
  pg.on("pageerror", (e) => errors.push(e.message));
  pg.on("dialog", (d) => d.accept());
  await pg.route("**/*", handler);
  await pg.addInitScript(() => (localStorage.setItem("token", JSON.stringify("test")), localStorage.setItem("scout_full", localStorage.getItem("scout_full") ?? "1")));
  const shot = async (name) => process.env.SHOT_Q && pg.screenshot({ path: process.env.SHOT_Q.replace(".png", `-${name}.png`), fullPage: true, style: SHOT_STYLE });
  const wide = async (where) => (await pg.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1)) && fail(`Snabbvärdera: vågrät rullning (${where})`);
  const sql = (q) => Q_ENV.DB.sqlite.prepare(q).all();
  const text = (s) => pg.textContent(s);
  const until = (f, arg, what) => pg.waitForFunction(f, arg, { timeout: 15000 }).catch(() => fail(`Snabbvärdera: ${what}`));
  const thumbs = (n) => until((k) => document.querySelectorAll("#q-photos li").length === k, n, `${n} bilder syns inte`);
  const makeImage = (type) => pg.evaluate(async (t) => {
    const c = Object.assign(document.createElement("canvas"), { width: 1200, height: 900 });
    c.getContext("2d").fillRect(0, 0, 600, 450);
    return (c.toDataURL(t).split(",")[1]);
  }, type);
  await pg.goto("https://app.local/#lots");
  await pg.waitForSelector("#view-scout:not([hidden])");
  if ((await pg.locator("#sc-quick").boundingBox()).y > 200) fail("Snabbvärdera ligger inte högst upp i Inköparen");
  await pg.click("#sc-quick");
  await pg.waitForSelector("#view-quick:not([hidden])");
  await pg.waitForFunction(() => /schablon/.test(document.querySelector('#q-info [data-q="shipping"]').placeholder));
  await wide("start");

  // JPEG, PNG, WebP och HEIC, högst tio.
  const files = [];
  for (const t of ["jpeg", "png", "webp"]) files.push({ name: `a.${t}`, mimeType: `image/${t}`, buffer: Buffer.from(await makeImage(`image/${t}`), "base64") });
  files.push({ name: "IMG_1.HEIC", mimeType: "", buffer: readFileSync(new URL("../test/fixtures/syntetisk.heic", import.meta.url)) });
  await pg.setInputFiles("#q-files", files);
  await until(() => /4 av 10 bilder valda/.test(document.querySelector("#q-msg").textContent), null, `bilderna lästes inte in: ${await text("#q-msg")}`);
  const px = await pg.evaluate(() => {
    const img = document.querySelectorAll("#q-photos img")[3];
    const c = Object.assign(document.createElement("canvas"), { width: img.naturalWidth, height: img.naturalHeight });
    c.getContext("2d").drawImage(img, 0, 0);
    return [img.naturalWidth, img.naturalHeight, ...c.getContext("2d").getImageData(img.naturalWidth / 2, img.naturalHeight / 2, 1, 1).data];
  });
  if (px[0] !== 1600 || px[1] !== 1200 || px[2] < 180 || px[3] > 90) fail(`HEIC blev fel: ${px}`);
  await pg.setInputFiles("#q-files", Array.from({ length: 8 }, (_, i) => ({ ...files[0], name: `b${i}.jpg` })));
  await until(() => /2 togs inte med.*10 av 10/.test(document.querySelector("#q-msg").textContent), null, "taket på tio bilder");
  await shot("bilder");
  for (let i = 9; i > 0; i--) await pg.click(`[data-remove="${i}"]`);
  await thumbs(1);

  // Inklistring: händelsen och knappen.
  await pg.evaluate(async (b64) => {
    const blob = await (await fetch(`data:image/png;base64,${b64}`)).blob();
    const dt = new DataTransfer();
    dt.items.add(new File([blob], "x.png", { type: "image/png" }));
    document.dispatchEvent(new ClipboardEvent("paste", { clipboardData: dt, bubbles: true, cancelable: true }));
    await navigator.clipboard.write([new ClipboardItem({ "image/png": blob })]);
  }, files[1].buffer.toString("base64"));
  await thumbs(2);
  await pg.click("#q-paste");
  await thumbs(3);
  await pg.click('[data-remove="2"]');

  // Skärmdump: fotot föreslås, originalet går att få tillbaka och förslaget att ändra. Vanliga foton rörs inte.
  if (/Skärmdump/.test(await text("#q-photos"))) fail("ett vanligt foto togs för en skärmdump");
  const shots = await pg.evaluate(() => {
    const make = (dark, grid) => {
      const c = Object.assign(document.createElement("canvas"), { width: 1170, height: 2532 });
      const x = c.getContext("2d");
      const [bg, fg] = dark ? ["#18191a", "#e4e6eb"] : ["#fff", "#111"];
      let s = 7;
      const r = () => (s = (s * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
      const photo = (px, py, w, h) => {
        for (let i = 0; i < w; i += 13) for (let j = 0; j < h; j += 13) (x.fillStyle = `rgb(${150 + r() * 60},${105 + r() * 60},${70 + r() * 60})`), x.fillRect(px + i, py + j, Math.min(13, w - i), Math.min(13, h - j));
        for (let i = 0; i < 9; i++) (x.fillStyle = `hsl(${r() * 360},50%,35%)`), x.beginPath(), x.ellipse(px + w * (0.12 + r() * 0.76), py + h * (0.15 + r() * 0.7), w * 0.07, w * 0.045, 0, 0, 7), x.fill();
      };
      const line = (t, px, py, size) => ((x.fillStyle = fg), (x.font = `${size}px sans-serif`), x.fillText(t, px, py));
      x.fillStyle = bg;
      x.fillRect(0, 0, 1170, 2532);
      line("09:41", 90, 90, 48);
      if (grid) for (let i = 0; i < 6; i++) photo((i % 2) * 600, 300 + (i >> 1) * 730, 570, 570);
      else {
        line("Marketplace", 150, 240, 54);
        photo(0, 300, 1170, 1000);
        line("Paket med figurer", 48, 1390, 66);
        line("450 kr", 48, 1480, 54);
        x.fillStyle = "#0866ff";
        x.fillRect(48, 1540, 1074, 120);
        for (let i = 0; i < 4; i++) photo(30 + i * 285, 1800, 255, 255);
      }
      return c.toDataURL("image/png").split(",")[1];
    };
    return [make(false), make(true), make(false, true)];
  });
  await pg.setInputFiles("#q-files", shots.map((b, i) => ({ name: `skarm${i}.png`, mimeType: "image/png", buffer: Buffer.from(b, "base64") })));
  await until(() => /2 skärmdumpar beskars/.test(document.querySelector("#q-msg").textContent) && /En bild liknar en skärmdump/.test(document.querySelector("#q-msg").textContent), null, `skärmdumparna: ${await text("#q-msg")}`);
  const shape = (i) => pg.evaluate((k) => { const m = document.querySelectorAll("#q-photos img")[k]; return m.naturalHeight / m.naturalWidth; }, i);
  const isShape = async (i, want, what) => { const got = await shape(i); if (Math.abs(got - want) > 0.03) fail(`${what}: form ${got}`); };
  await isShape(2, 1000 / 1170, "ljus skärmdump");
  await isShape(3, 1000 / 1170, "mörk skärmdump");
  await isShape(4, 2532 / 1170, "osäker bild ska vara hel");
  await wide("skärmdumpar");
  await shot("skarmdumpar");
  const openCrop = async (i) => {
    await pg.click(`[data-crop="${i}"]`);
    await until(() => document.querySelector("#q-crop[open] #q-crop-img")?.naturalWidth > 0, null, "beskärningen visar ingen bild");
  };
  await openCrop(2);
  if (process.env.SHOT_Q) await pg.screenshot({ path: process.env.SHOT_Q.replace(".png", "-forslag.png") });
  const last = await pg.locator("#q-crop-ok").boundingBox();
  if (last.y + last.height > pg.viewportSize().height) fail("beskärningens knappar syns inte utan att rulla");
  await pg.click("#q-crop-whole");
  await pg.click("#q-crop-ok");
  await until(() => /Hela bilden/.test(document.querySelector('[data-crop="2"]').textContent), null, "originalet återställdes inte");
  await isShape(2, 2532 / 1170, "återställd bild");
  await openCrop(2);
  await pg.click("#q-crop-auto");
  const box = await pg.locator("#q-box").boundingBox();
  await pg.mouse.move(box.x + box.width - 6, box.y + box.height - 6);
  await pg.mouse.down();
  await pg.mouse.move(box.x + box.width / 2 - 6, box.y + box.height - 6, { steps: 5 });
  await pg.mouse.up();
  await pg.click("#q-crop-ok");
  await until(() => document.querySelector('[data-crop="2"] span').textContent === "Beskuren", null, "den ändrade beskärningen syns inte");
  await isShape(2, 1000 / 585, "ändrad beskärning");
  for (const i of [4, 3, 2]) await pg.click(`[data-remove="${i}"]`);
  await thumbs(2);

  // Beskärning: dra nedre högra hörnet till mitten.
  await pg.click('[data-crop="0"]');
  await pg.waitForSelector("#q-crop[open]");
  await until(() => document.querySelector("#q-crop-img").naturalWidth > 0, null, "beskärningen visar ingen bild");
  const stage = await pg.locator("#q-crop-img").boundingBox();
  await pg.mouse.move(stage.x + stage.width * 0.98, stage.y + stage.height * 0.98);
  await pg.mouse.down();
  await pg.mouse.move(stage.x + stage.width * 0.48, stage.y + stage.height * 0.48, { steps: 5 });
  await pg.mouse.up();
  if (process.env.SHOT_Q) await pg.screenshot({ path: process.env.SHOT_Q.replace(".png", "-beskar.png") });
  await pg.click("#q-crop-ok");
  await until(() => Math.abs(document.querySelector("#q-photos img").naturalWidth - 600) < 15, null, "beskärningen gav fel storlek");

  // Utan pris: värde och maxbud.
  await pg.click("#q-info summary");
  await pg.fill("#q-url", "https://www.facebook.com/marketplace/item/1");
  await pg.locator("#q-url").blur();
  if ((await pg.inputValue("#q-platform")) !== "facebook") fail("plattformen känns inte igen ur länken");
  await wide("uppgifter");
  await pg.click("#q-go");
  await until(() => !document.querySelector("#q-progress").hidden && /bild/.test(document.querySelector("#q-step").textContent), null, "förloppet syns inte");
  // Ett preliminärt svar efter första bilden: går att läsa men inte spara.
  await pg.waitForSelector("#q-head .q-max", { timeout: 15000 });
  if (!/Preliminärt: 1 av 2/.test(await text("#q-head")) || (await pg.isVisible("#q-keepcard"))) fail(`det preliminära svaret saknas eller går att spara: ${await text("#q-head")}`);
  await until(() => document.querySelector("#q-keepcard")?.hidden === false, null, "det färdiga svaret kom inte");
  if (/Preliminärt/.test(await text("#q-head"))) fail("svaret är fortfarande preliminärt");
  if (qSeen.length !== 2 || qSeen.some((b) => b[0] !== 0xff || b[1] !== 0xd8)) fail(`bildtjänsten fick fel bilder: ${qSeen.length}`);
  // 12 hästar, 2 föl, 1 ryttare = 665 kr. 75 % = 498,75. ROI 50 %: 332 − 99 = 233.
  if (!/665 kr/.test(await text("#q-head")) || !/ROI 50 %233 kr/.test(await text("#q-head"))) fail(`fel värde utan pris: ${await text("#q-head")}`);
  if (sql("SELECT COUNT(*) AS n FROM quick_lots WHERE saved = 1")[0].n) fail("värderingen sparades utan att du valt det");
  await wide("resultat");
  await shot("utanpris");

  // Markeringarna: nummer, grupp och osäkra, zoom, rätta, lägga till, ta bort och byta bild. Kalkylen följer med.
  if (!/räknar på bild 1/.test(await text("#q-seen")) || !/18 figurer, räknas/.test(await text("#q-photos"))) fail(`det syns inte vilken bild som räknas: ${await text("#q-seen")}`);
  await pg.click('#q-photos [data-marks="0"]');
  await pg.waitForSelector("#q-marks[open]");
  await until(() => document.querySelector("#qm-inner").offsetWidth > 200, null, "bilden med markeringar visas inte");
  const n = (sel) => pg.locator(sel).count();
  if ((await n("#qm-layer .qm-box")) !== 18 || (await n("#qm-layer .unsure")) !== 4 || !/Kalkylen räknar på den här bilden/.test(await text("#qm-basis"))) fail(`markeringarna är fel: ${await n("#qm-layer .qm-box")}, ${await n("#qm-layer .unsure")} osäkra`);
  for (const [w, h] of [[320, 568], [430, 932], [390, 844]]) {
    await pg.setViewportSize({ width: w, height: h });
    const sum = await pg.locator("#qm-sum").boundingBox();
    if (sum.y + sum.height > h + 1 || (await pg.evaluate(() => document.querySelector("#q-marks").scrollWidth > innerWidth))) fail(`markeringarna ryms inte i ${w} punkter`);
  }
  const at = () => pg.evaluate(() => { const b = document.querySelector('.qm-box[data-id="0.8"]').getBoundingClientRect(), i = document.querySelector("#qm-img").getBoundingClientRect(); return [(b.left - i.left) / i.width, (b.top - i.top) / i.height, i.width]; });
  const flat = await at();
  await pg.click("#qm-in");
  await pg.click("#qm-in");
  const near = await at();
  if (near[2] < flat[2] * 2 || Math.abs(near[0] - flat[0]) > 0.01 || Math.abs(near[1] - flat[1]) > 0.01) fail(`ramarna följer inte med vid zoom: ${flat} ${near}`);
  await pg.click("#qm-out");
  await pg.click("#qm-out");
  const sum = async (re, what) => { const t = await text("#qm-sum"); if (!re.test(t)) fail(`${what}: ${t}`); };
  await pg.click('.qm-box[data-id="0.16"]');
  if (process.env.SHOT_Q) await pg.screenshot({ path: process.env.SHOT_Q.replace(".png", "-markering.png") });
  await pg.click('[data-g="rider"]');
  await sum(/värde 740 kr 12 hästar, 2 föl, 2 ryttare, 1 övriga människor/, "människa till ryttare");
  await pg.click('#qm-list [data-id="0.1"]');
  await pg.click('[data-g=""]');
  await sum(/695 kr 11 hästar/, "borttagen häst");
  await pg.click("#qm-add");
  const pic = await pg.locator("#qm-layer").boundingBox();
  await pg.mouse.click(pic.x + pic.width * 0.5, pic.y + pic.height * 0.97);
  await sum(/740 kr 12 hästar/, "tillagd häst med ett tryck");
  await pg.click("#qm-add");
  await pg.mouse.move(pic.x + pic.width * 0.7, pic.y + pic.height * 0.65);
  await pg.mouse.down();
  await pg.mouse.move(pic.x + pic.width * 0.9, pic.y + pic.height * 0.95, { steps: 4 });
  await pg.mouse.up();
  await pg.click('[data-g="foal"]');
  await sum(/765 kr 12 hästar, 3 föl/, "tillagt föl med en ram");
  if (!/^20 Föl/.test(await text("#qm-edit"))) fail(`numret fortsätter inte: ${await text("#qm-edit")}`);
  await pg.click('[data-g=""]'); // en egen figur försvinner helt
  if (await n('#qm-list [data-id="0.20"]')) fail("den tillagda figuren togs inte bort");
  await pg.check("#qm-ok");
  await pg.click("#qm-next");
  if (!/Jämförelse. Kalkylen räknar på bild 1/.test(await text("#qm-basis"))) fail(`jämförelsebilden är inte märkt: ${await text("#qm-basis")}`);
  await pg.click("[data-basis]");
  await sum(/värde 90 kr 2 hästar/, "byte av bild att räkna på");
  await pg.click("#qm-prev");
  await pg.click("[data-basis]");
  await sum(/740 kr 12 hästar, 2 föl, 2 ryttare/, "tillbaka till systemets bild");
  await pg.click("#qm-close");
  if (!/740 kr/.test(await text("#q-head")) || !(await pg.isChecked("#q-checked")) || !/Systemet sa: 12 hästar, 2 föl, 1 ryttare/.test(await text("#q-counts"))) fail(`kalkylen följer inte rättelserna: ${await text("#q-counts")}`);
  await pg.click('[data-plus="horses"]');
  if (!/Markeringarna på bilden ger 12 hästar/.test(await text("#q-counts"))) fail("skillnaden mot markeringarna visas inte");
  await wide("markeringar");
  await shot("markerat");
  await pg.click("[data-restore]");
  if (!/665 kr/.test(await text("#q-head"))) fail("återställningen tog inte bort rättelserna");
  await pg.click("[data-marks]");
  await pg.click('#qm-list [data-id="0.18"]');
  await pg.click('[data-g="person"]');
  await pg.click('[data-g="other"]'); // tillbaka till systemets svar: ingen rättelse kvar
  await pg.click('[data-g="other"]'); // en gång till: bekräftad
  if (!/Bekräftad av dig/.test(await text("#qm-edit")) || (await n("#qm-layer .unsure")) !== 3) fail(`en osäker figur går inte att bekräfta: ${await text("#qm-edit")}`);
  await pg.click('#qm-list [data-id="0.17"]');
  await pg.click('[data-g="other"]');
  await pg.click("#qm-close");
  await pg.click('[data-minus="unknown"]');
  await pg.click('[data-plus="people"]');

  // Rätta direkt, utan ny analys.
  await pg.fill('#q-result [data-q="price"]', "150");
  if (!/ROI 100 %/.test((await text("#q-head")).split("Högsta")[0])) fail(`vinsten räknas inte direkt: ${await text("#q-head")}`);
  await pg.click('[data-plus="foals"]');
  await pg.click('[data-minus="horses"]');
  await pg.click('[data-move="people"]');
  await pg.click('[data-to="riders"]');
  await shot("flytta");
  await pg.click('[data-to="riders"]');
  await pg.fill("#q-extra", "100");
  const counts = await pg.locator("#q-counts output").allTextContents();
  if (counts.join() !== "11,3,3,0,1") fail(`rättningen blev fel: ${counts}`);
  if (!/895 kr/.test(await text("#q-table")) || !/Systemet sa: 12 hästar, 2 föl/.test(await text("#q-counts"))) fail(`kalkylen följer inte med: ${await text("#q-table")}`);
  await pg.check('#q-result [data-q="pickup"]');
  if (!/Frakt0 kr/.test((await text("#q-table")).replace(/\s+/g, " ").replace(/> </g, "><")) || !(await pg.isDisabled('#q-result [data-q="shipping"]'))) fail(`hämtning tar inte bort frakten: ${await text("#q-table")}`);
  await wide("rättat");
  await shot("resultat");

  // Spara med bilder, registrera köpet och öppna ur historiken.
  await pg.fill("#q-title", "Parti <b>test</b>");
  await pg.check("#q-keep");
  await pg.click("[data-save]");
  await until(() => /sparad.*2 bilder sparade/.test(document.querySelector("#q-note").textContent), null, "värderingen sparades inte");
  const saved = sql("SELECT agent, mine FROM quick_lots WHERE saved = 1")[0];
  if (JSON.parse(saved.agent).counts.horses !== 12 || JSON.parse(saved.mine).counts.horses !== 11) fail("systemets bedömning skrevs över");
  if (JSON.parse(saved.agent).figures[16].g !== "person" || JSON.stringify(JSON.parse(saved.mine).marks) !== '{"basis":null,"reviewed":[],"edits":[{"id":"0.18","g":"other"},{"id":"0.17","g":"other"}]}') fail(`rättelsen på bilden sparades fel: ${JSON.stringify(JSON.parse(saved.mine).marks)}`);
  await pg.click("[data-buy]");
  if ((await pg.inputValue('#q-buy [name="price"]')) !== "150" || (await pg.inputValue('#q-buy [name="item_count"]')) !== "18" || (await pg.inputValue('#q-buy [name="shipping"]')) !== "0") fail("köpet är inte förifyllt");
  await wide("köp");
  await shot("kop");
  await pg.click("#q-buy [type=submit]");
  await until(() => /Köpet är registrerat/.test(document.querySelector("#q-note").textContent), null, "köpet registrerades inte");
  const bought = sql("SELECT p.title, p.source, p.total_cost FROM purchases p JOIN quick_lots q ON q.purchase_id = p.id");
  if (bought.length !== 1 || bought[0].source !== "facebook" || bought[0].total_cost !== 150) fail(`köpet blev fel: ${JSON.stringify(bought)}`);
  await pg.click("#q-new");
  await pg.click("#q-history summary");
  await pg.waitForSelector("#q-list [data-open]");
  if (!/Parti <b>test<\/b>/.test(await text("#q-list")) || !/köpt för 150 kr/.test(await text("#q-list"))) fail(`historiken är fel: ${await text("#q-list")}`);
  await wide("historik");
  await shot("historik");
  await pg.click("#q-list [data-open]");
  await pg.waitForSelector("#q-head .q-max");
  if (!/Köpt för 150 kr/.test(await text("#q-result"))) fail("köpet syns inte i den öppnade värderingen");
  await pg.click("[data-photos]");
  await until(() => document.querySelectorAll("#q-photos [data-marks] img").length === 2, null, "de sparade bilderna visas inte");
  await pg.click('#q-photos [data-marks="0"]');
  if (!/17 Övrigt.*Systemet sa människa/.test((await pg.click('#qm-list [data-id="0.17"]'), await text("#qm-edit")))) fail(`rättelsen syns inte i den öppnade värderingen: ${await text("#qm-edit")}`);
  await pg.click("#qm-close");

  // Arbete på en preliminär bild står kvar när en senare bild visar fler figurer.
  const early = async (mode) => {
    let release;
    globalThis.Q_GATE = [null, new Promise((ok) => (release = ok))];
    globalThis.Q_GROUPS = [["horse", "horse", "person"], [...Array(6).fill("horse"), "foal"]];
    await pg.click("#q-new");
    await pg.setInputFiles("#q-files", files.slice(0, 2));
    await thumbs(2);
    if (mode) await pg.check(`[name="q-mode"][value="${mode}"]`);
    await pg.click("#q-go");
    await until(() => /Preliminärt: 1 av 2/.test(document.querySelector("#q-head")?.textContent), null, "det preliminära svaret");
    await pg.click('#q-photos [data-marks="0"]');
    return async () => {
      release();
      await until(() => document.querySelector("#q-keepcard")?.hidden === false, null, "det färdiga svaret");
    };
  };
  const has = async (sel, re, what) => { const t = await text(sel); if (!re.test(t)) fail(`${what}: ${t}`); };
  let finish = await early();
  await pg.click('#qm-list [data-id="0.3"]');
  await pg.click('[data-g="rider"]');
  await sum(/165 kr 2 hästar, 1 ryttare/, "rättelse på preliminär bild");
  await finish(); // vyn är öppen när slutsvaret kommer
  await sum(/165 kr 2 hästar, 1 ryttare/, "rättelsen försvann ur kalkylen när en större bild lästs");
  await pg.click("#qm-close");
  await has("#q-head", /165 kr/, "kalkylen bytte bild");
  await has("#q-seen", /räknar på bild 1.*Systemet hade valt bild 2/s, "bytet redovisas inte");
  if (await pg.isChecked("#q-checked")) fail("en enstaka rättelse gjorde antalen kontrollerade");
  await wide("låst bild");
  await shot("last");
  await pg.click('#q-seen .q-warn [data-marks="1"]');
  await pg.click("[data-basis]");
  await sum(/295 kr 6 hästar, 1 föl/, "eget byte till den större bilden");
  await pg.click("#qm-prev");
  await pg.click("[data-basis]");
  await sum(/165 kr 2 hästar, 1 ryttare/, "rättelsen finns inte kvar efter byte tillbaka");
  await pg.click("#qm-close");

  finish = await early();
  await pg.check("#qm-ok");
  await pg.click("#qm-close");
  if (await pg.isChecked("#q-checked")) fail("antalen blev kontrollerade innan alla bilder lästs");
  await finish();
  if (!(await pg.isChecked("#q-checked"))) fail("genomgången bild gav inte kontrollerade antal i slutsvaret");
  await has("#q-level", /du har kontrollerat antalen/, "säkerheten");
  await has("#q-head", /90 kr/, "den genomgångna bilden räknas inte");
  await pg.click('#q-photos [data-marks="0"]');
  if (!(await pg.isChecked("#qm-ok"))) fail("genomgången försvann");
  await pg.click("#qm-close");
  await pg.fill("#q-title", "Genomgången");
  await pg.click("[data-save]");
  await until(() => /sparad/.test(document.querySelector("#q-note").textContent), null, "genomgången sparades inte");
  const looked = JSON.parse(sql("SELECT mine FROM quick_lots WHERE title = 'Genomgången'")[0].mine);
  if (!looked.checked || JSON.stringify(looked.marks) !== '{"basis":0,"reviewed":[0],"edits":[]}') fail(`genomgången sparades fel: ${JSON.stringify(looked)}`);

  // Summerade grupper: kontrollerat först när båda bilderna är genomgångna.
  finish = await early("olika");
  await pg.check("#qm-ok");
  await finish();
  await pg.click("#qm-close");
  await has("#q-head", /385 kr/, "summan");
  if (await pg.isChecked("#q-checked")) fail("summan blev kontrollerad med en bild kvar att gå igenom");
  await pg.click('#q-photos [data-marks="1"]');
  await pg.check("#qm-ok");
  await pg.click("#qm-close");
  if (!(await pg.isChecked("#q-checked"))) fail("summan blev inte kontrollerad när båda är genomgångna");
  globalThis.Q_GATE = globalThis.Q_GROUPS = null;

  // Bildtjänsten nere: besked, och antalen går att fylla i själv.
  globalThis.Q_DOWN = true;
  await pg.click("#q-new");
  await pg.setInputFiles("#q-files", files[0]);
  await thumbs(1);
  await pg.click("#q-go");
  await pg.waitForSelector("#q-counts output", { timeout: 15000 }).catch(() => fail("inget svar när bildtjänsten är nere"));
  if (!/Ingen bild kunde läsas/.test(await text("#q-level"))) fail(`beskedet saknas: ${await text("#q-level")}`);
  await pg.click('[data-plus="horses"]');
  if (!/45 kr/.test(await text("#q-head"))) fail("det går inte att räkna för hand");
  globalThis.Q_DOWN = false;

  // Gemini: avstängd tills den slås på. Alla bilder i ett anrop, containern rörs inte, och ett dåligt svar ger inga antal.
  await pg.click("#q-new");
  if (!(await pg.isDisabled('[name="q-engine"][value="gemini"]')) || !/slås på i Drift/.test(await text("#q-engine-note"))) fail("Gemini går att välja fast den är avstängd");
  Q_ENV.DB.sqlite.exec("UPDATE analysis_settings SET gemini = 1");
  await pg.click("#btn-back");
  await pg.click("#sc-quick");
  await until(() => !document.querySelector('[name="q-engine"][value="gemini"]').disabled, null, "Gemini går inte att välja");
  await pg.check('[name="q-engine"][value="gemini"]');
  if (!/skickas till Google/.test(await text("#q-engine-note"))) fail("det framgår inte att bilderna skickas till Google");
  const vision = Q_ENV.VISION;
  let touched = 0;
  Q_ENV.VISION = { ...vision, get: (...a) => (touched++, vision.get(...a)) };
  const asked = [];
  const google = (x) => async (model, body) => {
    asked.push(body.contents[0].parts.filter((p) => p.inline_data).map((p) => p.inline_data.data.length));
    await new Promise((ok) => setTimeout(ok, 700));
    return { candidates: [{ content: { parts: [{ text: x }] }, finishReason: "STOP" }], usageMetadata: { promptTokenCount: 5200, candidatesTokenCount: 240 }, modelVersion: model };
  };
  globalThis.Q_GEMINI = google("inte json");
  await pg.setInputFiles("#q-files", Array.from({ length: 10 }, (_, i) => ({ name: `s${i}.png`, mimeType: "image/png", buffer: Buffer.from(shots[1], "base64") })));
  await thumbs(10);
  await shot("gemini-val");
  const dialogs = [];
  pg.removeAllListeners("dialog");
  pg.on("dialog", (dl) => (dialogs.push(dl.message()), dialogs.length === 1 ? dl.dismiss() : dl.accept()));
  await pg.click("#q-go");
  if (asked.length || dialogs.length !== 1) fail("bilder skickades utan att källan bekräftats");
  await pg.click("#q-go");
  await until(() => /inte JSON.*Inga antal är registrerade/.test(document.querySelector("#q-step").textContent), null, "felet från Gemini visas inte");
  if (await pg.isVisible("#q-result")) fail("ett ogiltigt svar gav ett resultat");
  if (asked[0].length !== 10 || asked[0].reduce((a, b) => a + b) > 4.2e6) fail(`bilderna ryms inte i ett anrop: ${asked[0]}`);
  await pg.evaluate(() => (document.querySelector("#q-info").open = true));
  await pg.selectOption("#q-platform", "tradera");
  await pg.click("#q-go");
  if (!/avstängt för bilder från Tradera/.test(await text("#q-step")) || asked.length !== 1) fail("Tradera spärrades inte");
  await pg.selectOption("#q-platform", "facebook");
  await pg.fill("#q-info [data-q='price']", "150");
  for (let i = 9; i > 1; i--) await pg.click(`[data-remove="${i}"]`);
  globalThis.Q_GEMINI = google(JSON.stringify({ counts: { horses: 8, foals: 2, riders: 3, people: 1, other: 1 }, confidence: "medium", notes: ["Två lösa ryttare ligger till höger om hästarna.", "Bild 2 är en närbild av samma parti <b>x</b>."], flags: ["lying_or_sitting_rider", "multiple_views"] }));
  await pg.click("#q-go");
  await pg.waitForSelector("#q-facts dl", { timeout: 10000 }).catch(() => fail("inget svar från Gemini"));
  if ((await pg.locator("#q-counts output").allTextContents()).join() !== "8,2,3,1,1") fail("Geminis antal visas inte");
  await has("#q-counts", /Övriga djur/, "Geminis kategorier");
  await has("#q-facts", /Motor\s*Gemini.*Försäljningsvärde\s*635 kr.*Svarstid.*Gemini 0,\d s.*Kostnad\s*0,024 kr.*Två lösa ryttare.*<b>x<\/b>.*prompt 1/s, "fakta om analysen");
  await has("#q-level", /Medel.*Geminis egen bedömning.*Lösa ryttare/s, "Geminis säkerhet");
  await wide("Gemini");
  await shot("gemini");
  await pg.click('[data-plus="riders"]');
  await has("#q-head", /ROI/, "kalkylen efter rättning");
  await pg.fill("#q-title", "Med Gemini");
  await pg.click("[data-save]");
  await until(() => /sparad/.test(document.querySelector("#q-note").textContent), null, "Geminis värdering sparades inte");
  if (touched) fail("bildtjänsten användes fast bara Gemini var vald");
  Q_ENV.VISION = vision;
  await pg.click("#btn-back");
  if (!(await pg.isVisible("#view-scout"))) fail("Tillbaka leder inte till Inköparen från Snabbvärdera");
  if (sql("SELECT COUNT(*) AS n FROM scout_outbox")[0].n || sql("SELECT COUNT(*) AS n FROM scout_external")[0].n) fail("en manuell värdering hamnade bland annonserna");
  await ctx.close();
}

// Fel i appens egen kod räknas; låtsade API-svar kan ge följdfel i enskilda vyer
// men aldrig stoppa starten.
const fatal = errors.filter((m) => /before initialization|is not defined|is not a function|Unexpected token|SyntaxError/.test(m));
for (const m of fatal) fail(`fel i appen: ${m}`);
console.log(fatal.length || process.exitCode ? "Röktestet misslyckades" : `✓ Appen startar och flikarna fungerar${errors.length ? ` (${errors.length} följdfel av låtsade svar)` : ""}`);
await browser.close();
