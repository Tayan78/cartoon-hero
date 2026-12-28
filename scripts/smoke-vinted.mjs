// Vinted-kön med 30 påhittade annonser i en riktig webbläsare: förbered bilder, kopiera bildval och
// arbeta igenom kön. Filerna skrivs med webbläsarens riktiga filsystem (OPFS), inte en låtsad mapp.
// Windows filväljare och Vinteds uppladdare ingår inte: de måste provas för hand (docs/VINTED.md).
import { fakeD1 } from "../test/helpers/fake-d1.js";
import { inventory } from "../worker/src/inventory.js";
import { vinted } from "../worker/src/vinted.js";

const NOW = "2027-01-10T09:00:00.000Z";
const N = 30;
const COUNTS = [3, 10, 1, 5, 2, 4, 6];

async function seed() {
  const db = fakeD1();
  db.sqlite.prepare("INSERT INTO purchases (id, created_at, bought_at, source, title, price, item_count, status) VALUES (1, ?1, '2027-01-01', 'test', 'Testparti', 300, 40, 'öppen')").run(NOW);
  await inventory(db, { op: "receive", purchase_id: 1, receipt_id: "A", count: 20, location: "A1" }, NOW);
  await inventory(db, { op: "receive", purchase_id: 1, receipt_id: "B", count: 15, location: "B2" }, NOW);
  const put = db.sqlite.prepare("INSERT INTO ads (id, created_at, updated_at, status, settings, images, title, description, price, source, brand) VALUES (?1, ?2, ?2, 'Klar', ?3, ?4, ?5, ?6, ?7, 'app', 'Schleich')");
  const id = (n) => `S${String(n).padStart(5, "0")}`;
  const add = (ad, item, count, title, price) => put.run(ad, NOW, JSON.stringify(item ? { inv_item: item } : {}), JSON.stringify(Array.from({ length: count }, (_, k) => `ads/${ad}/${k + 1}.jpg`)), title, `Beskrivning av ${ad}.\nFint skick, hyvä kunto.${ad === "Q05" ? "\nRad".repeat(60) : ""}`, price);
  // 1 och 2: två lika Milla med olika lager-ID. 3: Fiona.
  for (let i = 1; i <= N; i++) add(`Q${String(i).padStart(2, "0")}`, id(i), COUNTS[(i - 1) % COUNTS.length], i <= 2 ? "Schleich Testihevonen Milla 13001" : i === 3 ? "Schleich Testihevonen Fiona 13002" : `Schleich Testidjur ${i}`, 50 + i);
  add("X1", null, 2, "Schleich utan lagerkoppling", 40);
  add("X2", id(31), 2, "Schleich överhoppad", 40);
  add("X3", id(32), 2, "Schleich publicerad", 40);
  add("X4", id(33), 2, "Schleich dubbel ett", 40);
  add("X5", id(33), 3, "Schleich dubbel två", 40);
  const env = { DB: db, IMAGE_BASE: "https://app.local/vq", IMAGES: { get: async (k) => ({ arrayBuffer: async () => new Uint8Array([0xff, 0xd8, 0xff, ...Buffer.from(k)]).buffer, httpMetadata: { contentType: "image/jpeg" } }) } };
  const ads = db.sqlite.prepare("SELECT id FROM ads WHERE id LIKE 'Q%' OR id LIKE 'X%' ORDER BY id").all().map((r) => r.id);
  await vinted(env, { op: "vq_add", ad_ids: ads }, NOW);
  await vinted(env, { op: "vq_skip", ad_id: "X2" }, NOW);
  await vinted(env, { op: "vq_confirm", ad_id: "X3", price: 40 }, NOW);
  return env;
}

export async function smokeVintedQueue({ browser, handler, fail, errors, shot, style }) {
  const env = await seed();
  const sql = env.DB.sqlite;
  const adRows = () => JSON.stringify(sql.prepare("SELECT * FROM ads WHERE id <> 'Q02' ORDER BY id").all());
  const adsBefore = adRows();
  const net = { failImage: null, lose: false, slow: 0, now: 0, max: 0 };
  const ctx = await browser.newContext({ viewport: { width: 680, height: 900 }, deviceScaleFactor: shot ? 2 : 1, acceptDownloads: true, serviceWorkers: "block" });
  const pg = await ctx.newPage();
  pg.on("pageerror", (e) => errors.push(e.message));
  await ctx.grantPermissions(["clipboard-read", "clipboard-write"], { origin: "https://app.local" });
  await pg.route("**/*", handler);
  await pg.route("https://app.local/vq/**", (r) => {
    const [, ad, n] = r.request().url().match(/ads\/(\w+)\/(\d+)/);
    return r.fulfill({ contentType: "image/svg+xml", body: `<svg xmlns="http://www.w3.org/2000/svg" width="600" height="600"><rect width="600" height="600" fill="hsl(${(Number(ad.slice(1)) * 47 + n * 12) % 360} 45% 45%)"/><text x="300" y="290" font-size="130" text-anchor="middle" fill="#fff" font-family="sans-serif">${ad}</text><text x="300" y="430" font-size="90" text-anchor="middle" fill="#fff" font-family="sans-serif">bild ${n}</text></svg>` });
  });
  await pg.route("**/api/**", async (r) => {
    let body = {};
    try {
      body = r.request().postDataJSON() ?? {};
    } catch {}
    if (body.action !== "vinted") return r.fallback();
    const { action, ...rest } = body;
    try {
      if (rest.op === "vq_image") {
        net.max = Math.max(net.max, ++net.now);
        await new Promise((ok) => setTimeout(ok, net.slow));
        net.now--;
        if (net.failImage === `${rest.ad_id}/${rest.n}`) throw new Error("bilden kunde inte hämtas");
      }
      const out = await vinted(env, rest);
      if (net.lose && rest.op === "vq_confirm") {
        net.lose = false;
        return r.abort("failed");
      }
      return r.fulfill({ json: { ok: true, ...out } });
    } catch (err) {
      return r.fulfill({ status: 400, json: { ok: false, error: err.message } });
    }
  });
  await pg.addInitScript(() => {
    localStorage.setItem("token", JSON.stringify("test"));
    localStorage.setItem("vinted_root_path", JSON.stringify("C:\\Vinted"));
    window.__picks = 0;
    // OPFS saknar behörighetsfrågan; annars är det samma riktiga handtag som en vald mapp ger.
    FileSystemHandle.prototype.queryPermission = async () => (localStorage.getItem("deny") ? "denied" : "granted");
    FileSystemHandle.prototype.requestPermission = FileSystemHandle.prototype.queryPermission;
    window.showDirectoryPicker = async () => {
      if (localStorage.getItem("deny")) throw new DOMException("nekad", "NotAllowedError");
      window.__picks++;
      return (await navigator.storage.getDirectory()).getDirectoryHandle("Vinted", { create: true });
    };
  });
  const is = (sel, re, what) =>
    pg.waitForFunction(([s, r]) => new RegExp(r).test(((e) => (e && "value" in e && e.tagName !== "BUTTON" ? e.value : e?.textContent) ?? "")(document.querySelector(s))), [sel, re.source], { timeout: 15000 }).catch(async () => fail(`Vinted 30: ${what}: ${(await pg.textContent(sel).catch(() => "")).slice(0, 240)}`));
  const dir = () =>
    pg.evaluate(async () => {
      const out = {};
      const d = await (await (await navigator.storage.getDirectory()).getDirectoryHandle("Vinted", { create: true })).getDirectoryHandle("Vinted-bilder", { create: true });
      for await (const [n, h] of d.entries()) out[n] = new TextDecoder().decode(new Uint8Array(await (await h.getFile()).arrayBuffer()).slice(3));
      return out;
    });
  const clip = () => pg.evaluate(() => navigator.clipboard.readText());
  const wide = async (what) => {
    if (await pg.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1)) fail(`Vinted 30: vågrät rullning ${what}`);
  };
  const snap = async (name, full = false) => {
    if (shot) await pg.screenshot({ path: shot.replace(".png", `-${name}.png`), fullPage: full, ...(full ? { style } : {}) });
  };
  const line = (item, n) => Array.from({ length: n }, (_, k) => `"${item}-${String(k + 1).padStart(2, "0")}.jpg"`).join(" ");

  await pg.goto("https://app.local/#vinted");
  // Användarens egna filer i den gemensamma mappen får aldrig röras.
  await pg.evaluate(async () => {
    const d = await (await (await navigator.storage.getDirectory()).getDirectoryHandle("Vinted", { create: true })).getDirectoryHandle("Vinted-bilder", { create: true });
    for (const n of ["semester.jpg", "S00001-omslag.jpg", "S00001-09.jpg"]) {
      const w = await (await d.getFileHandle(n, { create: true })).createWritable();
      await w.write("xxxegen");
      await w.close();
    }
  });

  // Lådfiltret styr urvalet, och hela kön är ett tydligt val.
  await is("#vt-prep-count", /30 annonser/, "förberedelsen visar inte 30 annonser");
  await pg.selectOption("#vt-box", "B2");
  await is("#vt-prep-count", /^10 annonser/, "lådfiltret följs inte");
  await is("#vt-prep-scope", /Låda B2 \(10\)[\s\S]*Hela kön \(30\)/, "valet Hela kön saknas");
  await pg.click('[data-scope="1"]');
  await is("#vt-prep-count", /^30 annonser · \d+ bilder · 0 förberedda/, "Hela kön ger fel antal");
  const issues = await pg.textContent("#vt-prep-issues");
  if (!/3 annonser behöver rättas/.test(issues) || !/saknar lager-ID/.test(issues) || !/S00033 finns på flera annonser/.test(issues)) fail(`Vinted 30: fel flaggor: ${issues}`);

  // En bild går inte att hämta: de andra 29 blir klara, och Försök igen tar bara den som saknas.
  net.failImage = "Q04/2";
  net.slow = 15;
  await pg.click("#vt-prep-go");
  await is("#vt-prep-msg", /29 av 30 annonser förberedda/, "lyckade annonser fortsätter inte");
  await is("#vt-prep-issues", /S00004: bild 3: bilden kunde inte hämtas/, "felet anges inte");
  if (net.max > 3) fail(`Vinted 30: ${net.max} samtidiga hämtningar`);
  net.failImage = null;
  await is("#vt-prep-go", /Försök igen \(1 annons\)/, "Försök igen saknas");
  await snap("fel");
  await pg.click("#vt-prep-go");
  await is("#vt-prep-count", /30 förberedda/, "omförsöket räcker inte");
  let files = await dir();
  const want = {};
  for (let i = 1; i <= N; i++) for (let k = 1; k <= COUNTS[(i - 1) % COUNTS.length]; k++) want[`S${String(i).padStart(5, "0")}-${String(k).padStart(2, "0")}.jpg`] = `ads/Q${String(i).padStart(2, "0")}/${k}.jpg`;
  const own = ["semester.jpg", "S00001-omslag.jpg"];
  for (const n of own) if (files[n] !== "egen") fail(`Vinted 30: användarens fil ${n} ändrades`);
  if (Object.keys(files).length !== Object.keys(want).length + own.length) fail(`Vinted 30: ${Object.keys(files).length} filer i mappen`);
  for (const [n, c] of Object.entries(want)) if (files[n] !== c) fail(`Vinted 30: ${n} innehåller ${files[n]}, väntade ${c}`);

  // Valet och det förberedda finns kvar efter omladdning, utan ny mappfråga.
  await pg.selectOption("#vt-box", "");
  await pg.waitForTimeout(200);
  await pg.reload();
  await is("#vt-prep-count", /30 förberedda/, "det förberedda minns inte omladdningen");
  await is("#vt-prep-dir", /C:\\Vinted\\Vinted-bilder/, "mappen att öppna visas inte");
  if (await pg.evaluate(() => window.__picks)) fail("Vinted 30: mappen efterfrågas igen");

  await pg.click("#vt-show-queue");
  await pg.click('[data-open="Q01"]');
  await pg.click("#vt-show-queue");
  await is("#vt-pick", /Kopiera bildval \(3\)/, "knappen visar fel antal");
  await pg.click("#vt-pick");
  await is("#vt-pick", /Kopierat/, "ingen återkoppling");
  if ((await clip()) !== line("S00001", 3)) fail(`Vinted 30: fel bildval ${await clip()}`);
  await wide("i 680 px");
  await snap("680");
  await pg.setViewportSize({ width: 960, height: 1000 });
  await wide("i 960 px");
  // Alla kopieringsknappar syns samtidigt, ovanför den fasta raden längst ned.
  const visible = async (what) => {
    await pg.evaluate(() => window.scrollTo(0, 0));
    const foot = (await pg.locator(".vt-foot").boundingBox()).y;
    for (const s of ["#vt-pick", '[data-copy="title"]', '[data-copy="desc"]', '[data-copy="price"]']) {
      const b = await pg.locator(s).boundingBox();
      if (!b || b.y + b.height > foot + 1) fail(`Vinted 30: ${s} döljs ${what} (${Math.round(b?.y + b?.height)} > ${Math.round(foot)})`);
    }
  };
  await snap("960");
  await pg.setViewportSize({ width: 680, height: 950 });
  await pg.click("#vt-show-queue");
  await pg.click('[data-open="Q07"]');
  await pg.click("#vt-show-queue");
  await pg.setViewportSize({ width: 960, height: 950 });
  await visible("i 960 × 950");
  await pg.setViewportSize({ width: 680, height: 950 });
  await visible("i 680 × 950");
  await snap("680-vara");
  // Lång beskrivning: knapparna för att gå vidare syns ändå.
  await pg.setViewportSize({ width: 680, height: 900 });
  await pg.click("#vt-show-queue");
  await pg.click('[data-open="Q05"]');
  await pg.click("#vt-show-queue");
  await pg.evaluate(() => window.scrollTo(0, 0));
  for (const s of ["#vt-prev", "#vt-skip", "#vt-confirm"]) {
    const b = await pg.locator(s).boundingBox();
    if (!b || b.y < 0 || b.y + b.height > 900) fail(`Vinted 30: ${s} syns inte utan att rulla`);
  }
  await pg.setViewportSize({ width: 390, height: 844 });
  await wide("i 390 px");
  await snap("390");
  await pg.setViewportSize({ width: 680, height: 900 });

  // Bilderna ändras på mobilen: kopieringen stoppas tills de är förberedda på nytt.
  await pg.click("#vt-prev");
  await is("#vt-title-preview", /S00004/, "Föregående går fel");
  await pg.click("#vt-prev");
  await is("#vt-title-preview", /Fiona 13002 – S00003/, "Föregående går fel");
  await pg.click("#vt-prev");
  await is("#vt-title-preview", /Milla 13001 – S00002/, "Föregående går fel");
  sql.prepare("UPDATE ads SET images = ?1 WHERE id = 'Q02'").run(JSON.stringify(["ads/Q02/4.jpg", "ads/Q02/1.jpg", "ads/Q02/2.jpg"]));
  await pg.evaluate(() => navigator.clipboard.writeText("orört"));
  await pg.click("#vt-pick");
  await is("#vt-pick-msg", /Bilderna har ändrats/, "ändrade bilder upptäcks inte");
  if ((await clip()) !== "orört") fail("Vinted 30: ett inaktuellt bildval kopierades");
  await is("#vt-pick", /Förbered 3 bilder/, "ny förberedelse erbjuds inte");
  await pg.click("#vt-pick");
  await is("#vt-pick", /Kopiera bildval \(3\)/, "den nya ordningen sparas inte");
  files = await dir();
  if (files["S00002-01.jpg"] !== "ads/Q02/4.jpg" || files["S00002-03.jpg"] !== "ads/Q02/2.jpg" || files["S00002-04.jpg"]) fail("Vinted 30: ordningen eller en borttagen bild slår inte igenom");

  // En fil försvinner ur mappen: varan räknas inte längre som förberedd.
  await pg.evaluate(async () => (await (await (await navigator.storage.getDirectory()).getDirectoryHandle("Vinted")).getDirectoryHandle("Vinted-bilder")).removeEntry("S00002-02.jpg"));
  await pg.click("#vt-pick");
  await is("#vt-pick-msg", /Filerna finns inte kvar/, "en saknad fil upptäcks inte");
  await pg.click("#vt-pick");
  await is("#vt-pick", /Kopiera bildval \(3\)/, "den saknade filen sparas inte om");

  // Nekat urklipp: raden markeras så att Ctrl+C fungerar. Varan byts inte.
  await pg.evaluate(() => ((window.__w = navigator.clipboard.writeText), (navigator.clipboard.writeText = async () => { throw new DOMException("nekad", "NotAllowedError"); })));
  await pg.click("#vt-pick");
  await is("#vt-pick", /Tryck Ctrl\+C/, "nekat urklipp förklaras inte");
  const sel = await pg.evaluate(() => { const e = document.activeElement; return e.value?.slice(e.selectionStart, e.selectionEnd); });
  if (sel !== line("S00002", 3)) fail(`Vinted 30: raden markeras inte vid nekat urklipp: ${sel}`);
  await pg.evaluate(() => delete navigator.clipboard.writeText);

  // Hela kön: rätt bilder, rubrik, text och pris för varje exemplar, även vid tappat svar och dubbeltryck.
  await pg.click("#vt-prev");
  const t0 = Date.now();
  for (let i = 1; i <= N; i++) {
    const item = `S${String(i).padStart(5, "0")}`;
    const count = i === 2 ? 3 : COUNTS[(i - 1) % COUNTS.length];
    await is("#vt-title-preview", new RegExp(`– ${item}$`), `annons ${i} visas inte`);
    if (i > 1 && (await clip()) !== String(49 + i)) fail(`Vinted 30: urklippet skrevs över när ${item} laddades`);
    await pg.click("#vt-pick");
    await is("#vt-pick", /Kopierat/, `${item}: bildvalet kopieras inte`);
    if ((await clip()) !== line(item, count)) fail(`Vinted 30: ${item} fick bildvalet ${await clip()}`);
    await pg.click('[data-copy="title"]');
    await is('[data-copy="title"]', /Kopierat/, `${item}: rubriken kopieras inte`);
    const title = await clip();
    if (!title.endsWith(` – ${item}`) || (i <= 2 && !/Milla/.test(title)) || (i === 3 && !/Fiona/.test(title))) fail(`Vinted 30: ${item} fick rubriken ${title}`);
    await pg.click('[data-copy="desc"]');
    await is('[data-copy="desc"]', /Kopierat/, `${item}: texten kopieras inte`);
    if (!(await clip()).startsWith(`Beskrivning av Q${String(i).padStart(2, "0")}.\nFint`)) fail(`Vinted 30: ${item} fick fel beskrivning`);
    await pg.click('[data-copy="price"]');
    await is('[data-copy="price"]', /Kopierat/, `${item}: priset kopieras inte`);
    if ((await clip()) !== String(50 + i)) fail(`Vinted 30: ${item} fick fel pris`);
    if (i === 7) {
      // Servern sparade men svaret försvann: samma vara ligger kvar, och omförsöket ger ingen ny post.
      net.lose = true;
      await pg.click("#vt-confirm");
      await is("#vt-msg", /Inte bekräftad/, "nätfelet visas inte");
      await is("#vt-title-preview", /S00007/, "varan byttes trots nätfel");
    }
    await pg.waitForFunction(() => !document.querySelector("#vt-confirm").disabled);
    if (i % 5 === 0) await pg.dblclick("#vt-confirm");
    else await pg.click("#vt-confirm");
    await is("#vt-msg", new RegExp(`${item} (publicerad|var redan)`), `${item} bekräftas inte`);
  }
  const ms = Date.now() - t0;
  const rows = sql.prepare("SELECT li.item_id, l.title, l.price_ore FROM inv_listings l JOIN inv_listing_items li ON li.listing_id = l.id WHERE l.external_id LIKE 'app:Q%' ORDER BY li.item_id").all();
  if (rows.length !== N || new Set(rows.map((r) => r.item_id)).size !== N) fail(`Vinted 30: ${rows.length} publiceringsposter`);
  for (const [k, r] of rows.entries()) if (!r.title.endsWith(r.item_id) || r.price_ore !== (51 + k) * 100) fail(`Vinted 30: fel post ${JSON.stringify(r)}`);
  if (sql.prepare("SELECT COUNT(*) AS n FROM inventory_items WHERE status <> 'i_lager'").get().n) fail("Vinted 30: en vara lämnade lagret vid publicering");
  if (adRows() !== adsBefore) fail("Vinted 30: en befintlig annons ändrades");
  console.log(`Vinted 30: appens egen tid ${Math.round(ms / N)} ms per annons (utan Vinted)`);

  // Avbrott och nekad mapp: ZIP med samma filnamn.
  sql.exec("UPDATE vinted_queue SET state = 'redo' WHERE ad_id IN ('X2'); UPDATE ads SET settings = json_object('inv_item', 'S00034') WHERE id = 'X5'; UPDATE vinted_queue SET item_id = 'S00034' WHERE ad_id = 'X5'");
  await pg.reload();
  await is("#vt-prep-go", /3 annonser/, "rättade annonser kommer inte med");
  net.slow = 400;
  await pg.click("#vt-prep-go");
  await pg.waitForSelector("#vt-prep-stop:not([hidden])");
  await pg.click("#vt-prep-stop");
  await is("#vt-prep-msg", /Avbrutet/, "Avbryt fungerar inte");
  net.slow = 0;
  await is("#vt-prep-count", / 0 förberedda/, "en avbruten annons räknas som förberedd");
  await pg.evaluate(() => localStorage.setItem("deny", "1"));
  await pg.click("#vt-prep-go");
  await is("#vt-prep-msg", /behörighet nekades/, "nekad mapp förklaras inte");
  const dl = pg.waitForEvent("download", { timeout: 8000 }).catch(() => null);
  await pg.click("#vt-prep-zip");
  const zip = await dl;
  if (zip?.suggestedFilename() !== "Vinted-bilder.zip") fail("Vinted 30: ingen ZIP för kön");
  else {
    const chunks = [];
    for await (const c of await zip.createReadStream()) chunks.push(c);
    const raw = Buffer.concat(chunks).toString("latin1");
    for (const n of ["S00031-01.jpg", "S00033-02.jpg", "S00034-03.jpg"]) if (!raw.includes(n)) fail(`Vinted 30: ${n} saknas i ZIP-filen`);
  }
  await is("#vt-prep-msg", /Extrahera alla/, "uppackningen förklaras inte");
  await is("#vt-pick", /Kopiera bildval/, "bildvalet fungerar inte med ZIP");
  await ctx.close();
  await phone({ browser, handler, fail, errors, shot });
}

// Mobilen (iPhone har inget mappstöd): samma kö, ZIP, enskilda bilder, redigering, hoppa över och bekräfta.
async function phone({ browser, handler, fail, errors, shot }) {
  const env = await seed();
  const sql = env.DB.sqlite;
  const before = JSON.stringify(sql.prepare("SELECT * FROM ads ORDER BY id").all());
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: shot ? 2 : 1, isMobile: true, hasTouch: true, acceptDownloads: true, serviceWorkers: "block" });
  const pg = await ctx.newPage();
  pg.on("pageerror", (e) => errors.push(e.message));
  await pg.route("**/*", handler);
  await pg.route("https://app.local/vq/**", (r) => r.fulfill({ contentType: "image/svg+xml", body: '<svg xmlns="http://www.w3.org/2000/svg" width="60" height="60"/>' }));
  await pg.route("**/api/**", async (r) => {
    const { action, ...rest } = r.request().method() === "POST" ? (r.request().postDataJSON() ?? {}) : {};
    if (action !== "vinted") return r.fallback();
    return vinted(env, rest).then((o) => r.fulfill({ json: { ok: true, ...o } }), (e) => r.fulfill({ status: 400, json: { ok: false, error: e.message } }));
  });
  await pg.addInitScript(() => {
    localStorage.setItem("token", JSON.stringify("test"));
    delete window.showDirectoryPicker;
  });
  const is = (sel, re, what) => pg.waitForFunction(([s, r]) => new RegExp(r).test(document.querySelector(s)?.textContent ?? ""), [sel, re.source], { timeout: 8000 }).catch(async () => fail(`Vinted mobil: ${what}: ${(await pg.textContent(sel).catch(() => "")).slice(0, 200)}`));
  const download = async (sel) => {
    const dl = pg.waitForEvent("download", { timeout: 8000 }).catch(() => null);
    await pg.tap(sel);
    return (await dl)?.suggestedFilename();
  };
  await pg.goto("https://app.local/#vinted");
  await is("#vt-title-preview", /S00001/, "kön öppnas inte");
  if (await pg.isVisible("#vt-prep-go")) fail("Vinted mobil: mappval erbjuds utan stöd");
  if (!(await pg.isVisible("#vt-prep-zip"))) fail("Vinted mobil: ZIP för kön saknas");
  await pg.tap("#vt-img-more > summary");
  const one = await download('[data-single="0"]');
  if (one !== "S00001-01.jpg") fail(`Vinted mobil: enskild bild heter ${one}`);
  const zip = await download("#vt-zip");
  if (zip !== "S00001.zip") fail(`Vinted mobil: varans ZIP heter ${zip}`);
  await pg.fill("#vt-title", "Schleich Testihevonen Milla ruskea");
  await is("#vt-saved", /Sparat/, "redigeringen sparas inte");
  await pg.tap("#vt-skip");
  await is("#vt-title-preview", /S00002/, "Hoppa över går inte vidare");
  await pg.waitForTimeout(700);
  await pg.tap("#vt-confirm");
  await is("#vt-title-preview", /S00003/, "Publicerad – nästa går inte vidare");
  if (await pg.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1)) fail("Vinted mobil: vågrät rullning");
  if (shot) await pg.screenshot({ path: shot.replace(".png", "-mobil.png") });
  // Annonserna själva (rubrik, bilder, pris) ändras aldrig av kön.
  if (JSON.stringify(sql.prepare("SELECT * FROM ads ORDER BY id").all()) !== before) fail("Vinted mobil: en befintlig annons ändrades");
  await ctx.close();
}
