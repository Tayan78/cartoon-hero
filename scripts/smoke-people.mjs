// Inleverans med kategorier och ryttare i en riktig webbläsare: väljaren, oidentifierade,
// paus och omladdning, bekräftelse, fotografering, identifiering i efterhand och registret.
// Allt är påhittat; bilderna är ritade figurer. Går även att köra ensamt:
//   SHOT_PP=<mapp> node scripts/smoke-people.mjs
import { existsSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { sha, unit, world } from "../test/helpers/people.js";
import { market } from "../worker/src/market.js";
import { inventory } from "../worker/src/inventory.js";
import { purchases } from "../worker/src/purchases.js";

// Lager: fyra flikar, resten nås från Lådor → Mer.
const lagerPanel = async (pg, name) => {
  await pg.click('[data-tab="lager"]');
  await pg.click('#l-tabs [data-panel="boxes"]');
  await pg.click(`#l-more [data-panel="${name}"]`);
};

const ROOT = fileURLToPath(new URL("../public/", import.meta.url));
const avatar = (n) => `<svg xmlns="http://www.w3.org/2000/svg" width="300" height="300" viewBox="0 0 52 52"><rect width="52" height="52" fill="#e9e6df"/><circle cx="26" cy="16" r="7" fill="#e8b994"/><path d="M18 15a8 8 0 0 1 16 0z" fill="hsl(${n * 53} 45% 30%)"/><rect x="18" y="24" width="16" height="14" rx="4" fill="hsl(${n * 97} 60% 50%)"/><path d="M19 37h6l-3 12h-5zM27 37h6l2 12h-5z" fill="hsl(${n * 31} 30% 45%)"/></svg>`;

function seed() {
  const w = world();
  w.env.DB.sqlite.exec("INSERT INTO purchases (id, created_at, bought_at, source, title, price, status) VALUES (1, '2027-01-01', '2027-01-01', 'tradera', 'Testparti', 900, 'öppen')");
  const img = w.c.prepare("INSERT INTO person_images (model_id, ref, source, main, created_at) VALUES (?1, ?2, 'egen', 1, '')");
  for (const n of [1, 5, 9, 13, 18, 20]) img.run(`R${String(n).padStart(4, "0")}`, `https://app.local/pp/${n}.svg`);
  w.post("AA-1", "Testbutik ratsastaja milla", [[1, unit(1)], [2, unit(2)]]);
  w.post("AA-2", "Testbutik ratsastaja vanlig", [[3, unit(1, 5)]]);
  return w;
}

export async function smokePeople({ browser, handler, fail, errors, shots, style }) {
  const { env } = seed();
  const sql = env.DB.sqlite;
  const submitted = [];
  let hold = null; // håller kvar en utkastsparning
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: shots ? 2 : 1, serviceWorkers: "block" });
  await ctx.addInitScript(() => localStorage.setItem("token", JSON.stringify("test")));
  const pg = await ctx.newPage();
  pg.setDefaultTimeout(5000);
  pg.on("pageerror", (e) => errors.push(e.message));
  pg.on("dialog", (d) => d.accept());
  await pg.route("**/*", handler);
  const svg = (r, n) => r.fulfill({ contentType: "image/svg+xml", body: avatar(n) });
  await pg.route("https://app.local/pp/**", (r) => svg(r, parseInt(r.request().url().split("/").at(-1), 10)));
  await pg.route("**/api/**", async (r) => {
    const image = new URL(r.request().url()).searchParams.get("image");
    if (image) return svg(r, Number(image));
    let body = {};
    try {
      body = r.request().postDataJSON() ?? {};
    } catch {}
    const { action, ...rest } = body;
    const answer = (p) => p.then((x) => r.fulfill({ json: { ok: true, ...x } }), (e) => r.fulfill({ status: 502, json: { ok: false, error: e.message } }));
    if (action === "submit") submitted.push(body);
    if (action === "registry") return answer(Promise.resolve().then(() => market(env, rest)));
    if (action === "purchase_save") return answer(purchases(env.DB, { op: "save", purchase: rest.purchase }));
    if (action === "inventory") {
      if (rest.op === "receive_draft_save" && hold) await hold;
      return answer(inventory(env.DB, rest, new Date().toISOString()));
    }
    return r.fallback();
  });
  const wait = (sel, re, msg) => pg.waitForFunction(([s, src]) => new RegExp(src, "s").test(document.querySelector(s)?.textContent ?? ""), [sel, re.source], { timeout: 4000 }).catch(async () => fail(`Ryttare: ${msg}: ${(await pg.textContent(sel).catch(() => "")).slice(0, 200)}`));
  const shot = async (name, full = true) => shots && (await pg.waitForTimeout(250), await pg.screenshot({ path: join(shots, `${name}.png`), fullPage: full, style: full ? style : "" }));
  const overflow = async (what) => (await pg.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1 || [...document.querySelectorAll("dialog[open]")].some((d) => d.scrollWidth > d.clientWidth + 1))) && fail(`Ryttare: ${what} ger vågrät rullning`);
  const toReceive = async () => {
    await pg.goto("https://app.local/");
    await pg.click('[data-tab="lager"]');
    await pg.click('#l-tabs [data-panel="batches"]');
    await pg.click('#l-batches [data-batch="1"]');
    await pg.click("[data-receive]");
    await pg.waitForSelector("#rc", { timeout: 4000 });
  };
  const draft = () => JSON.parse(sql.prepare("SELECT data FROM inv_receipt_drafts").get()?.data ?? "null");
  const saved = async (ok, msg) => {
    for (let i = 0; i < 40; i++) {
      const d = draft();
      if (d && ok(d)) return d;
      await pg.waitForTimeout(150);
    }
    fail(`Ryttare: ${msg}: ${JSON.stringify(draft())?.slice(0, 300)}`);
  };

  // Mottagning: hästar, tre Milla, en okänd, Bayala för sig, en ridlärare, stall och fordon.
  await toReceive();
  await pg.fill('[data-num="hast"]', "3");
  await pg.click('[data-fold="detalj"] > summary');
  await pg.click('[data-sinc="hast"]');
  await pg.fill('[data-num="bayala_hast"]', "2");
  await pg.click('[data-inc="bayala_fol"]');
  await wait("#rc-inbox", /^6$/, "hästarnas summa stämmer inte");
  await pg.click('[data-pick="ryttare"]');
  await pg.waitForSelector('#people [data-id="R0013"]', { timeout: 4000 });
  await pg.waitForTimeout(300);
  for (let i = 0; i < 3; i++) await pg.click('#people [data-id="R0013"]');
  await wait('#people [data-id="R0013"] .pp-n', /^3$/, "tre tryck ger inte tre Milla");
  await pg.click('#people [data-pp="unknown"]');
  await shot("2-valj-ryttare", false);
  await overflow("väljaren");
  await pg.fill("#pp-q", "erika");
  if ((await pg.locator("#pp-grid [data-id]").count()) !== 1) fail("Ryttare: sökning på alias ger inte en träff");
  await pg.fill("#pp-q", "42162");
  await wait("#pp-grid [data-id]", /Milla/, "sökning på artikelnummer hittar inte Milla");
  await pg.click('#people .pp-foot [data-pp="close"]');
  await wait('[data-g="ryttare"]', /och 3 med namn/, "raden visar inte ryttare med namn");
  if ((await pg.inputValue('[data-num="ryttare"]')) !== "1") fail("Ryttare: den oidentifierade räknas inte i huvudraden");
  // Stjärnan går att ta bort på en ryttare och sätts på nytt.
  await pg.click('[data-pstar="ryttare|R0013"]');
  await wait('[data-person="ryttare|R0013"]', /☆/, "premium går inte att ta bort på en ryttare");
  await pg.click('[data-pstar="ryttare|R0013"]');
  await pg.click('[data-pick="manniska"]');
  await pg.fill("#pp-q", "Testlärare");
  await pg.click('#people [data-pp="new"]');
  if ((await pg.inputValue('#pp-form [name="name"]')) !== "Testlärare") fail("Ryttare: sökordet följer inte med till ny modell");
  await pg.click('#pp-form button[type="submit"]');
  await pg.waitForSelector("#pp-q", { timeout: 4000 }).catch(() => fail("Ryttare: ny modell går inte att lägga till under mottagningen"));
  await pg.click('#people .pp-foot [data-pp="close"]');
  await wait('[data-person="manniska|R0026"]', /Testlärare.*1/, "den nya modellen räknas inte");
  await wait("#rc-inbox", /^11$/, "lådans summa stämmer inte");
  await pg.click('[data-fold="mer"] > summary');
  for (const k of ["stall", "fordon"]) {
    await pg.click(`[data-large="${k}"] summary`);
    await pg.click(`[data-rc="add${k}"]`);
  }
  await pg.fill('[data-lmodel="0"]', "Ridhall 42344");
  await pg.selectOption('[data-lcomp="0"]', "Delar saknas");
  await overflow("mottagningen");
  await shot("1-mottagning");

  // Pausa och ladda om: allt finns kvar.
  await saved((d) => d.active?.people?.some((p) => p.id === "R0026") && d.large.length === 2 && d.large[0].completeness, "utkastet sparas inte");
  await toReceive();
  await wait('[data-person="ryttare|R0013"]', /Milla.*3/, "Milla finns inte kvar efter omladdning");
  if ((await pg.inputValue('[data-num="ryttare"]')) !== "1") fail("Ryttare: den oidentifierade finns inte kvar efter omladdning");
  if ((await pg.inputValue('[data-lmodel="0"]')) !== "Ridhall 42344") fail("Ryttare: stallets modell finns inte kvar");

  // Fortsätt på Hem öppnar mottagningen med partiet under sig.
  await pg.goto("https://app.local/");
  await pg.click("#h-resume-go");
  await pg.waitForSelector("#rc", { timeout: 4000 }).catch(() => fail("Inleverans: Fortsätt på Hem öppnar inte mottagningen"));
  await pg.goBack();
  await wait("[data-receive]", /Fortsätt ta emot/, "bakåtsvepet från mottagningen leder inte till partiet");
  await pg.click("[data-receive]");
  await pg.waitForSelector("#rc", { timeout: 4000 });

  // En sparning är på väg när mottagningen bekräftas: inget utkast blir kvar.
  let release;
  hold = new Promise((ok) => (release = ok));
  await pg.click('[data-inc="bayala_fol"]');
  await pg.waitForTimeout(1500);
  await pg.click('[data-rc="review"]');
  await wait("#rc-review", /7 hästar|3 Milla/, "granskningen visar inte kategorierna");
  await shot("3-granska");
  await pg.click('[data-rc="confirm"]');
  setTimeout(() => ((hold = null), release()), 400);
  await wait("#l-batch", /14 figurer i lagret/, "klarsidan visar inte antalet");
  await pg.click('#l-batch [data-pa="up"]');
  await pg.click('#l-batch [data-pa="content"]');
  await wait("#l-batch", /Ryttare.*3 Milla, 1 utan namn\s*4/, "partiet visar inte ryttarna");
  await pg.waitForTimeout(600);
  if (sql.prepare("SELECT COUNT(*) AS n FROM inv_receipt_drafts").get().n) fail("Ryttare: utkastet ligger kvar efter bekräftelsen");
  const rows = sql.prepare("SELECT id, category, person_name, grp FROM inventory_items ORDER BY seq").all();
  const n = (f) => rows.filter(f).length;
  if (rows.length !== 14 || n((r) => r.person_name === "Milla" && r.grp === "premium") !== 3 || n((r) => r.category === "bayala_hast") !== 2 || n((r) => r.category === "bayala_fol") !== 2 || n((r) => r.grp === "stall") !== 1 || n((r) => r.grp === "fordon") !== 1)
    fail(`Ryttare: exemplaren stämmer inte: ${JSON.stringify(rows)}`);
  await shot("4-parti");

  // Det vanliga fallet: välj parti, skriv antalen, tryck Klar. Inget annat behövs.
  sql.exec("INSERT INTO purchases (id, created_at, bought_at, source, title, price, item_count, status) VALUES (2, '2027-01-02', '2027-01-02', 'tradera', 'Snabbparti', 600, 6, 'öppen')");
  await pg.click('[data-tab="lager"]');
  await pg.click('#l-batches [data-batch="2"]');
  await pg.click("[data-receive]");
  await pg.waitForSelector("#rc", { timeout: 4000 });
  if (!(await pg.isDisabled("#rc-done"))) fail("Inleverans: Klar går att trycka utan antal");
  await pg.fill('[data-num="hast"]', "3");
  await pg.fill('[data-num="ryttare"]', "2");
  await pg.click('[data-inc="standard"]');
  await wait("#rc-done", /lägg in 6 figurer/, "knappen visar inte antalet");
  await shot("9-snabb-mottagning");
  await pg.dblclick("#rc-done");
  await wait("#l-batch", /6 figurer i lagret/, "Klar bokar inte partiet direkt");
  const quick = sql.prepare("SELECT category, grp, COUNT(*) AS n FROM inventory_items WHERE purchase_id = 2 GROUP BY category, grp ORDER BY category").all().map((r) => `${r.category}/${r.grp}/${r.n}`).join(" ");
  if (quick !== "null/standard/1 hast/standard/3 ryttare/premium/2") fail(`Inleverans: fel exemplar: ${quick}`);
  if (!sql.prepare("SELECT delivered_at FROM purchases WHERE id = 2").get().delivered_at) fail("Inleverans: allt har kommit men leveransen är inte klar");
  sql.exec("UPDATE inventory_items SET status = 'borta' WHERE purchase_id = 2"); // stör inte kontrollerna nedan
  // Färre än väntat: en fråga om resten, och inget bokas förrän du svarat.
  const add = (id, title, count) => sql.prepare("INSERT INTO purchases (id, created_at, bought_at, source, title, price, item_count, status) VALUES (?1, '2027-01-03', '2027-01-03', 'tradera', ?2, 600, ?3, 'öppen')").run(id, title, count);
  const count = (id) => sql.prepare("SELECT COUNT(*) AS n FROM inventory_items WHERE purchase_id = ?1 AND status <> 'borta'").get(id).n;
  const receive = async (id, n) => {
    await pg.click('[data-tab="lager"]');
    await pg.click(`#l-batches [data-batch="${id}"]`);
    await pg.click("[data-receive]");
    await pg.fill('[data-num="hast"]', String(n));
    await pg.click("#rc-done");
  };
  add(3, "För få", 6);
  await receive(3, 4);
  await wait("#rc", /2 saknas.*Du räknade 4 av 6/, "frågan om resten visas inte");
  if (count(3)) fail("Inleverans: bokas utan svar trots att något saknas");
  await shot("10-saknas");
  await pg.click('[data-rc="later"]');
  await wait("#l-batch", /4 figurer i lagret.*ligger kvar under Att ta emot/, "klarsidan säger inte att resten väntas");
  await shot("11-klart");
  await pg.click('#l-batch [data-pa="up"]');
  await wait("#l-batch", /Ta emot.*4 av 6.*Ta emot resten.*Fota låda/, "partiet väntar inte på resten");
  await shot("12-parti");
  await pg.click("#l-batch [data-delivered]");
  await wait("#l-batch", /2 fanns inte med/, "det som saknas visas inte");

  // Fler än väntat: bokas direkt, och partiet frågar om antalet stämmer.
  add(4, "För många", 3);
  await receive(4, 5);
  await pg.click('#l-batch [data-pa="up"]');
  await wait("#l-batch", /2 fler än du köpte.*Du köpte 3 och räknade in 5/, "avvikelsen visas inte");
  await pg.click('#l-batch .pa-two [data-pa="fix"]');
  await pg.click('#l-batch [data-by="1"]');
  await wait('[data-pa="savefix"]', /Ta bort 1 figur$/, "knappen visar inte hur många som tas bort");
  if ((await pg.textContent("#pa-back-text")) !== "För många") fail("Inleverans: Räkna om leder inte tillbaka till partiet");
  await overflow("räkna om");
  await shot("13-rakna-om");
  await pg.click('[data-pa="savefix"]');
  await wait("#l-batch", /1 fler än du köpte/, "antalet rättas inte");
  if (count(4) !== 4) fail(`Inleverans: fel antal efter Räkna om: ${count(4)}`);
  await shot("14-avvikelse");
  await pg.click('[data-pa="accept"]');
  await wait("#l-status", /partiet har 4 figurer/, "antalet godkänns inte");
  if (/fler än/.test(await pg.textContent("#l-batch")) || sql.prepare("SELECT item_count FROM purchases WHERE id = 4").get().item_count !== 4) fail("Inleverans: avvikelsen ligger kvar efter Ja, stämmer");
  await pg.goBack();
  await pg.waitForSelector("#l-batches .pa-row");
  await overflow("listan över partier");
  await shot("15-lista");
  // Från partiet till lådan, och tillbaka till partiet.
  await pg.click('#l-batches [data-batch="4"]');
  await pg.click("#l-batch [data-photo]");
  await wait("#l-photo-back", /För många/, "fotovyn visar inte vägen tillbaka");
  await pg.waitForSelector("#bp");
  await pg.click("#l-photo-back");
  await wait("#l-batch", /Fota.*0 av 4/, "tillbaka från foto öppnar inte partiet");
  sql.exec("UPDATE inventory_items SET status = 'borta' WHERE purchase_id IN (3, 4)"); // stör inte kontrollerna nedan
  await pg.click('[data-tab="lager"]');

  // Fotografering: modellen är ifylld, och följer med till annonsen.
  await lagerPanel(pg, "photo");
  await pg.click("#l-photo [data-box]");
  const milla = rows.find((r) => r.person_name === "Milla").id;
  for (const r of rows.slice(0, rows.findIndex((x) => x.id === milla))) await pg.click(`[data-skip="${r.id}"]`);
  await wait(".bp-person", /Milla/, "fotopasset visar inte modellen");
  await shot("5-fotografera", false);
  await pg.click("#bp [data-shoot]");
  await wait("#c-hint", new RegExp(`${milla} · Milla`), "kameran visar inte modellen");
  if (!/Milla/.test(await pg.inputValue("#c-note"))) fail("Ryttare: namnet står inte i anteckningen");
  await pg.setInputFiles("#c-gallery", join(ROOT, "icons/icon-192.png"));
  await pg.waitForFunction(() => !document.querySelector("#c-next")?.disabled, null, { timeout: 4000 });
  await pg.click("#c-next");
  for (let i = 0; i < 20 && !submitted.length; i++) await pg.waitForTimeout(150);
  const s = submitted[0]?.settings;
  if (s?.inv_item !== milla || s?.person_id !== "R0013" || s?.person_name !== "Milla") fail(`Ryttare: modellen följer inte med till annonsen: ${JSON.stringify(s)}`);

  // Identifiera den okända i efterhand, i lagret.
  await pg.goto("https://app.local/");
  await pg.click('[data-tab="lager"]');
  await lagerPanel(pg, "items");
  await pg.selectOption("#l-filter", "oidentifierade");
  await pg.waitForFunction(() => document.querySelectorAll("#l-items [data-open]").length === 1, null, { timeout: 4000 }).catch(() => fail("Ryttare: filtret Oidentifierade ger inte ett exemplar"));
  const lost = rows.find((r) => r.category === "ryttare" && !r.person_name).id;
  await pg.click("#l-items [data-open]");
  await pg.click("#l-item [data-identify]");
  await pg.click('#people [data-id="R0020"]');
  await wait("#l-status", new RegExp(`${lost}: Siiri`), "identifieringen bekräftas inte");
  await shot("6-identifierad");
  const after = sql.prepare("SELECT person_id, grp FROM inventory_items WHERE id = ?1").get(lost);
  if (after.person_id !== "R0020" || after.grp !== "premium") fail("Ryttare: identifieringen sparas inte");

  // Registret och butikernas bilder.
  await pg.click('[data-tab="analytics"]');
  await pg.click('#view-hub [data-go="product"]');
  await pg.click("#pr-go-people");
  await pg.waitForSelector('#people [data-id="R0013"]', { timeout: 4000 });
  await pg.click('#people [data-pp="queue"]');
  await wait("#people", /Koppla bilder · 2 kvar/, "bildkön visas inte");
  await shot("8-koppla-bilder", false);
  if ((await pg.locator('#people .pp-sug[data-to="R0013"]').count()) === 1) {
    await pg.click('#people .pp-sug[data-to="R0013"]');
    await wait("#people", /Koppla bilder · 1 kvar/, "kopplingen sparas inte");
  } else fail("Ryttare: namnet i rubriken ger inget förslag");
  await pg.click('#people [data-pp="back"]');
  await pg.click('#people [data-id="R0013"]');
  await pg.waitForSelector("#pp-form", { timeout: 4000 });
  await pg.click(`#people [data-img="avvisad"][data-ref="${sha(2)}"]`);
  await pg.waitForSelector("#people figure.avvisad", { timeout: 4000 }).catch(() => fail("Ryttare: fel bild går inte att avvisa"));
  await pg.fill('#pp-form [name="variant"]', "röd tröja");
  await pg.fill('#pp-form [name="aliases"]', "Mila");
  await pg.click('#pp-form button[type="submit"]');
  await wait("#pp-msg", /Sparat/, "modellen sparas inte");
  await pg.evaluate(() => document.querySelector("#people").scrollTo(0, 0));
  await shot("7-modell", false);
  await overflow("modellsidan");
  if (sql.prepare("SELECT COUNT(*) AS n FROM inventory_items WHERE person_name = 'Milla (röd tröja)'").get().n !== 3) fail("Ryttare: namnbytet når inte lagret");
  // Samma smeknamn igen: den befintliga visas först.
  await pg.click('#people [data-pp="back"]');
  await pg.fill("#pp-q", "Milla");
  await pg.click('#people [data-pp="new"]');
  await pg.click('#pp-form button[type="submit"]');
  await wait("#pp-exists", /Finns redan i registret.*Milla/, "dubbletten stoppas inte");
  await shot("9-samma-namn", false);
  await pg.click('#people [data-pp="close"]');
  await ctx.close();
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { chromium } = await import("playwright");
  const errors = [];
  const fail = (m) => (console.error(`✗ ${m}`), (process.exitCode = 1));
  const browser = await chromium.launch();
  const handler = (route) => {
    const u = new URL(route.request().url());
    if (u.pathname.startsWith("/api/")) return route.fulfill({ json: { ok: true } });
    const f = join(ROOT, u.pathname === "/" ? "index.html" : u.pathname);
    return existsSync(f) ? route.fulfill({ path: f }) : route.fulfill({ status: 404, body: "" });
  };
  await smokePeople({ browser, handler, fail, errors, shots: process.env.SHOT_PP, style: "#tabbar { position: static !important; }" }).catch((e) => fail(e.message));
  for (const e of errors) fail(`fel i webbläsaren: ${e}`);
  if (!process.exitCode) console.log("✓ Ryttare och kategorier");
  await browser.close();
}
