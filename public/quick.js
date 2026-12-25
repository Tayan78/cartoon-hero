// Snabbvärdera: egna bilder av ett parti → antal, värde, vinst och maxbud (docs/SNABBVARDERA.md).
// Bilderna läses av bildtjänsten. Allt efter det räknas här i telefonen med samma formel som servern.
import { QUICK_COUNTS, quickValue } from "./lotcalc.js";
import { LEVEL_TEXT, LEVEL_WHY, SOURCE_TEXT, calcRows, evalHtml, ore } from "./scout.js";
import { SHOT_WIDTH, findPhoto } from "./shotcrop.js";

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const MAX = 10;
const NAMES = { horses: "Hästar", foals: "Föl", riders: "Ryttare", people: "Övriga människor", unknown: "Övriga figurer" };
const GROUPS = { horse: "häst", foal: "föl", rider: "ryttare", person: "människa", other: "annat djur" };
// Arbetsbild (beskärs), uppladdning och sparad bild.
const WORK = { side: 2400, maxBytes: 3e6, steps: [[2400, 0.9], [2000, 0.85]] };
const SEND = { side: 1600, maxBytes: 1.1e6, steps: [[1600, 0.88], [1600, 0.75], [1200, 0.75]] };
const KEEP = { side: 1200, maxBytes: 420e3, steps: [[1200, 0.8], [1000, 0.7], [800, 0.6]] };
const HINT = "Högst tio bilder. De raderas så fort de är lästa, om du inte väljer att spara dem.";
const GIVE_UP_MS = 150_000; // utan att en enda bild blivit läst

let d = null; // { api, decode, toJpeg, openProduct, bought }
// [{ url, original, box, auto, kind }], i ordning. original = hela bilden, url = det som läses, båda data-URL:er.
// box = beskärningen i andelar av originalet (null = hela), auto = den föreslagna, kind från findPhoto.
let photos = [];
let input = {};
let lot = null; // { id, agent, counts, extra_ore, extra_note, title, checked, saved, purchase, photos }
let values = null; // schablonerna just nu, för platshållare
let run = 0; // höjs när en analys inte längre gäller
let busy = false;
let moving = null; // kategorin som figurer flyttas från
let buying = false;
let note = "";

const blank = () => ({ platform: "annat", url: null, pickup: false, price_ore: null, shipping_ore: null, fee_ore: null });
const toOre = (v) => (String(v).trim() === "" || !Number.isFinite(Number(v)) || Number(v) < 0 ? null : Math.round(Number(v) * 100));
const toKr = (o) => (o == null ? "" : String(o / 100));
const say = (t) => ($("q-msg").textContent = t);
const api = (op, body = {}) => d.api({ op: `quick_${op}`, ...body });

// ---------- Bilder ----------
const isHeic = async (file) => {
  const b = new Uint8Array(await file.slice(4, 12).arrayBuffer());
  const t = String.fromCharCode(...b);
  return t.startsWith("ftyp") && /hei[cxms]|hev[cx]|mif1|msf1/.test(t.slice(4));
};

// iPhone öppnar HEIC själv. Andra webbläsare får hjälp av libheif, som bara laddas då.
async function heicCanvas(file) {
  const lib = (await import("./vendor/libheif.mjs")).default();
  if (lib.ready) await lib.ready;
  const [img] = new lib.HeifDecoder().decode(new Uint8Array(await file.arrayBuffer()));
  if (!img) throw new Error("Bilden går inte att läsa");
  const [w, h] = [img.get_width(), img.get_height()];
  const canvas = Object.assign(document.createElement("canvas"), { width: w, height: h });
  const ctx = canvas.getContext("2d");
  const data = ctx.createImageData(w, h);
  await new Promise((ok, no) => img.display(data, (r) => (r ? ok() : no(new Error("Bilden går inte att läsa")))));
  ctx.putImageData(data, 0, 0);
  return { source: canvas, width: w, height: h, release: () => (canvas.width = 0) };
}

async function shrink(file, profile, look) {
  let img;
  try {
    img = await d.decode(file, profile.side);
  } catch (err) {
    if (!(await isHeic(file))) throw err;
    img = await heicCanvas(file);
  }
  try {
    look?.(img);
    return d.toJpeg(img.source, img.width, img.height, profile);
  } finally {
    img.release();
  }
}
// Är bilden en skärmdump? Läses ur en liten kopia i telefonen. Går något fel används bilden som den är.
function inspect(img) {
  const canvas = document.createElement("canvas");
  try {
    canvas.width = SHOT_WIDTH;
    canvas.height = Math.round((img.height * SHOT_WIDTH) / img.width);
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(img.source, 0, 0, canvas.width, canvas.height);
    const { kind, box } = findPhoto(ctx.getImageData(0, 0, canvas.width, canvas.height));
    return { kind, auto: box };
  } catch {
    return { kind: "foto", auto: null };
  } finally {
    canvas.width = 0;
  }
}
const resize = async (url, profile) => shrink(await (await fetch(url)).blob(), profile);

async function addFiles(files) {
  const list = [...files].filter((f) => f.type.startsWith("image/") || /\.(heic|heif|jpe?g|png|webp)$/i.test(f.name ?? ""));
  if (!list.length) return say("Välj en bild: HEIC, JPEG, PNG eller WebP.");
  const room = MAX - photos.length;
  let failed = 0;
  let added = 0;
  const fresh = [];
  // Starta bildtjänsten medan du väljer och beskär, så att svaret kommer snabbare.
  api("open", { warm: true }).catch(() => {});
  for (const f of list.slice(0, room)) {
    say(`Läser in bild ${added + failed + 1} av ${Math.min(list.length, room)}…`);
    try {
      let seen;
      const original = await shrink(f, WORK, (img) => (seen = inspect(img))); // en i taget, så att minnet räcker
      const p = { url: original, original, box: null, ...seen };
      if (p.auto) await cut(p, p.auto).catch(() => (p.auto = null));
      if (photos.length < MAX) photos.push(p), fresh.push(p), added++;
    } catch {
      failed++;
    }
    drawPhotos();
  }
  say([failed ? `${failed} bilder gick inte att läsa.` : "", list.length > room ? `Högst ${MAX} bilder. ${list.length - room} togs inte med.` : "", `${photos.length} av ${MAX} bilder valda.`, shotText(fresh)].filter(Boolean).join(" "));
}

const count = (n, one, many) => (n === 1 ? one : `${n} ${many}`);
function shotText(list) {
  const cropped = list.filter((p) => p.box).length;
  const unsure = list.filter((p) => p.kind === "osaker").length;
  return [
    cropped ? `${count(cropped, "En skärmdump", "skärmdumpar")} beskars till fotot. Tryck på bilden för att kontrollera, ändra eller återställa.` : "",
    unsure ? `${count(unsure, "En bild", "bilder")} liknar en skärmdump men fotot gick inte att avgränsa säkert. Hela bilden används, beskär själv om det behövs.` : "",
  ].filter(Boolean).join(" ");
}
const photoState = (p) => (p.box ? (p.box === p.auto ? "Skärmdump, beskuren" : "Beskuren") : p.auto ? "Hela bilden" : p.kind === "osaker" ? "Kontrollera" : "Beskär");

function drawPhotos() {
  $("q-photos").hidden = !photos.length;
  $("q-photos").innerHTML = photos.map((p, i) => `<li><button type="button" class="q-thumb" data-crop="${i}" aria-label="${lot ? "Visa" : "Visa och beskär"} bild ${i + 1}${lot ? "" : `. ${photoState(p)}`}"><img src="${p.url}" alt="Bild ${i + 1}">${lot ? "" : `<span>${photoState(p)}</span>`}</button>${lot ? "" : `<button type="button" class="q-x" data-remove="${i}" aria-label="Ta bort bild ${i + 1}">×</button>`}</li>`).join("");
  // När svaret finns ligger bilderna kvar att jämföra med, men urvalet är klart.
  for (const id of ["q-pick", "q-msg", "q-go"]) $(id).hidden = Boolean(lot);
  $("q-mode").hidden = photos.length < 2 || Boolean(lot);
  $("q-go").disabled = !photos.length || busy;
  $("q-go").textContent = photos.length > 1 ? `Värdera ${photos.length} bilder` : "Värdera";
}

// ---------- Beskärning ----------
// Rutan i andelar av bilden: dra i ett hörn eller flytta hela.
let crop = null; // { i, x0, y0, x1, y1 }
const MIN = 0.08;
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
function drawBox() {
  const s = $("q-box").style;
  [s.left, s.top, s.width, s.height] = [crop.x0, crop.y0, crop.x1 - crop.x0, crop.y1 - crop.y0].map((v) => `${v * 100}%`);
}
const WHOLE = { x0: 0, y0: 0, x1: 1, y1: 1 };
const setBox = (b) => (Object.assign(crop, { x0: b.x0, y0: b.y0, x1: b.x1, y1: b.y1 }), drawBox());
function openCrop(i) {
  const p = photos[i];
  crop = { i };
  // Rutan visar beskärningen som gäller, på hela originalet. Efter analysen visas bilden bara.
  $("q-crop-img").src = lot ? p.url : p.original;
  $("q-box").hidden = $("q-crop-ok").hidden = Boolean(lot);
  $("q-crop-whole").hidden = Boolean(lot);
  $("q-crop-auto").hidden = Boolean(lot) || !p.auto;
  $("q-crop-note").textContent = lot ? "" : p.auto ? "Förslag för skärmdumpen: bara det ljusa området läses. Dra i hörnen för att ändra." : p.kind === "osaker" ? "Bilden liknar en skärmdump, men fotot gick inte att avgränsa säkert. Hela bilden används om du inte beskär." : "Dra i hörnen. Bara det ljusa området läses.";
  $("q-crop-cancel").textContent = lot ? "Stäng" : "Avbryt";
  setBox(p.box ?? WHOLE);
  $("q-crop").showModal();
}
function dragStart(e) {
  e.preventDefault();
  const h = e.target.dataset.h;
  const r = $("q-crop-img").getBoundingClientRect();
  const from = { ...crop, px: e.clientX, py: e.clientY };
  const box = $("q-box");
  box.setPointerCapture(e.pointerId);
  const move = (ev) => {
    const dx = (ev.clientX - from.px) / r.width;
    const dy = (ev.clientY - from.py) / r.height;
    if (h) {
      if (h.includes("w")) crop.x0 = clamp(from.x0 + dx, 0, crop.x1 - MIN);
      else crop.x1 = clamp(from.x1 + dx, crop.x0 + MIN, 1);
      if (h.includes("n")) crop.y0 = clamp(from.y0 + dy, 0, crop.y1 - MIN);
      else crop.y1 = clamp(from.y1 + dy, crop.y0 + MIN, 1);
    } else {
      const mx = clamp(dx, -from.x0, 1 - from.x1);
      const my = clamp(dy, -from.y0, 1 - from.y1);
      Object.assign(crop, { x0: from.x0 + mx, x1: from.x1 + mx, y0: from.y0 + my, y1: from.y1 + my });
    }
    drawBox();
  };
  const end = () => {
    box.removeEventListener("pointermove", move);
    box.removeEventListener("pointerup", end);
    box.removeEventListener("pointercancel", end);
  };
  box.addEventListener("pointermove", move);
  box.addEventListener("pointerup", end);
  box.addEventListener("pointercancel", end);
}
// Klipper alltid ur originalet, så att en ny beskärning aldrig bygger på en gammal.
async function cut(p, box) {
  const img = new Image();
  img.src = p.original;
  await img.decode();
  const [x, y] = [Math.round(box.x0 * img.naturalWidth), Math.round(box.y0 * img.naturalHeight)];
  const canvas = Object.assign(document.createElement("canvas"), { width: Math.round(box.x1 * img.naturalWidth) - x, height: Math.round(box.y1 * img.naturalHeight) - y });
  canvas.getContext("2d").drawImage(img, x, y, canvas.width, canvas.height, 0, 0, canvas.width, canvas.height);
  p.url = canvas.toDataURL("image/jpeg", 0.9);
  p.box = box;
  canvas.width = 0;
}
async function applyCrop() {
  const p = photos[crop.i];
  const box = { x0: crop.x0, y0: crop.y0, x1: crop.x1, y1: crop.y1 };
  const same = (b) => ["x0", "y0", "x1", "y1"].every((k) => Math.abs(b[k] - box[k]) < 0.002);
  if (same(WHOLE)) Object.assign(p, { url: p.original, box: null });
  else await cut(p, p.auto && same(p.auto) ? p.auto : box);
  $("q-crop").close();
  drawPhotos();
}

// ---------- Uppgifterna ----------
function readField(el) {
  const k = el.dataset.q;
  if (k === "pickup") input.pickup = el.checked;
  else input[`${k}_ore`] = toOre(el.value);
}
// Samma fält finns både före analysen och i resultatet: håll dem lika.
function syncFields(except) {
  for (const el of document.querySelectorAll("#view-quick [data-q]")) {
    const k = el.dataset.q;
    if (k === "shipping") {
      el.placeholder = input.pickup ? "0" : `${values?.shipping ?? 99} (schablon)`;
      el.disabled = input.pickup;
    }
    if (el === except) continue;
    if (k === "pickup") el.checked = input.pickup;
    else el.value = k === "shipping" && input.pickup ? "" : toKr(input[`${k}_ore`]);
  }
  $("q-platform").value = input.platform;
  if (except !== $("q-url")) $("q-url").value = input.url ?? "";
}
const HOSTS = [[/(^|\.)(facebook\.com|fb\.com|fb\.me)$/, "facebook"], [/(^|\.)tradera\.com$/, "tradera"], [/(^|\.)blocket\.se$/, "blocket"], [/(^|\.)vinted\.\w+$/, "vinted"]];
function readUrl() {
  input.url = $("q-url").value.trim() || null;
  try {
    const hit = HOSTS.find(([re]) => re.test(new URL(input.url).hostname));
    if (hit && input.platform === "annat") input.platform = hit[1];
  } catch {}
}

// ---------- Analysen ----------
const sleep = (ms) => new Promise((ok) => setTimeout(ok, ms));
function progress(share, text) {
  $("q-progress").hidden = false;
  $("q-bar").style.width = `${Math.round(share * 100)}%`;
  $("q-step").textContent = text;
}

async function analyse() {
  const my = ++run;
  const n = photos.length;
  const current = () => my === run;
  busy = true;
  drawPhotos();
  $("q-byhand").hidden = true;
  $("q-result").hidden = true;
  const t0 = Date.now();
  const sec = () => `${Math.round((Date.now() - t0) / 1000)} s`;
  try {
    progress(0.05, "Skickar bilderna…");
    const { id } = await api("start", { count: n, mode: document.querySelector('[name="q-mode"]:checked').value, input });
    let sent = 0;
    const send = async (i) => {
      const image = await resize(photos[i].url, SEND);
      // En omsändning är ofarlig: servern läser aldrig samma bild två gånger.
      await api("image", { id, index: i, image }).catch(() => api("image", { id, index: i, image }));
      sent++;
    };
    // Första bilden först, sedan resten medan den läses.
    const upload = (async () => {
      for (let i = 0; i < n; i++) await send(i);
    })();
    let broke = null;
    upload.catch((err) => (broke = err));
    let moved = { read: 0, at: t0 };
    for (let misses = 0; ; ) {
      if (broke) throw broke;
      if (!current()) return;
      const s = await api("status", { id }).then((x) => ((misses = 0), x), (err) => {
        if (++misses > 4) throw err;
        return null;
      });
      if (!current()) return;
      if (s?.done) {
        lot = { id, agent: s.agent, counts: { ...s.agent.counts }, extra_ore: 0, extra_note: "", title: "", checked: false, saved: false, purchase: null, photos: 0 };
        break;
      }
      const p = s?.progress;
      if (p && p.read > moved.read) moved = { read: p.read, at: Date.now() };
      if (Date.now() - moved.at > GIVE_UP_MS) throw new Error("Det tog för lång tid");
      if (p) progress(0.1 + (0.9 * (p.read + (p.reading != null ? 0.5 : 0))) / p.of, p.read || p.reading != null ? `Läser bild ${Math.min(p.read + 1, p.of)} av ${p.of} · ${sec()}` : p.ready ? `Skickar bild ${Math.min(sent + 1, n)} av ${n} · ${sec()}` : `Startar bildtjänsten · ${sec()}`);
      await sleep(700);
    }
    $("q-progress").hidden = true;
    note = "";
    draw();
    $("q-result").scrollIntoView({ behavior: "smooth", block: "start" });
  } catch (err) {
    if (!current()) return;
    progress(0, `Bilderna kunde inte läsas: ${err.message}`);
    $("q-byhand").hidden = false;
  } finally {
    if (current()) busy = false;
    drawPhotos();
  }
}

// När bildtjänsten inte svarar går det ändå att räkna på partiet.
async function byHand() {
  $("q-byhand").disabled = true;
  try {
    const { id, agent } = await api("start", { count: 0, mode: "samma", input });
    lot = { id, agent, counts: { ...agent.counts }, extra_ore: 0, extra_note: "", title: "", checked: false, saved: false, purchase: null, photos: 0 };
    $("q-progress").hidden = true;
    $("q-byhand").hidden = true;
    draw();
  } catch (err) {
    progress(0, `Gick inte att starta: ${err.message}`);
  } finally {
    $("q-byhand").disabled = false;
  }
}

// ---------- Resultatet ----------
const level = () => (lot.checked ? "manuell" : lot.agent.level);
const changed = () => QUICK_COUNTS.some((k) => lot.counts[k] !== lot.agent.counts[k]);
const roiText = (r) => (r == null ? "–" : `${String(r).replace("-", "−")} %`);

function headHtml({ estimate: e, max }) {
  if (e.status === "antal_saknas") return `<p class="q-big muted">Fyll i antalen för att se värdet.</p>`;
  const unsure = level() === "lag" ? ` <span class="sc-control">Osäkert</span>` : "";
  const top = e.status === "klar"
    ? `<p class="q-big"><b class="sc-profit${unsure ? "" : e.profit_ore > 0 ? " plus" : " minus"}">${e.profit_ore > 0 ? "+" : ""}${ore(e.profit_ore)}</b> <span>ROI ${roiText(e.roi_percent)}</span>${unsure}</p>`
    : `<p class="q-big"><span>Försäljningsvärde</span> <b>${ore(e.revenue_ore)}</b>${unsure}</p><p class="hint">Fyll i priset för att se vinsten.</p>`;
  return `${top}
    <p><b>Högsta inköpspris</b> <span class="muted">${input.pickup ? "vid hämtning" : `efter frakt ${ore(e.shipping_ore)}`}</span></p>
    <div class="q-max">${max.map((m) => `<div><small>ROI ${m.roi} %</small><b>${m.price == null ? "–" : `${m.price.toLocaleString("sv-SE")} kr`}</b></div>`).join("")}</div>
    ${max.every((m) => m.price == null) ? `<p class="hint">Frakten är för dyr för partiets värde.</p>` : ""}`;
}

const countRow = (k) => {
  const n = lot.counts[k];
  const act = moving === null ? `<button type="button" class="chip" data-move="${k}" ${n ? "" : "disabled"} aria-label="Flytta från ${NAMES[k]}">Flytta</button>` : moving === k ? `<button type="button" class="chip on" data-move="${k}">Klar</button>` : `<button type="button" class="chip q-to" data-to="${k}" ${lot.counts[moving] ? "" : "disabled"}>Hit</button>`;
  return `<div class="q-count"><span>${NAMES[k]}</span><button type="button" class="q-step" data-minus="${k}" ${n ? "" : "disabled"} aria-label="En mindre: ${NAMES[k]}">−</button><output>${n}</output><button type="button" class="q-step" data-plus="${k}" aria-label="En till: ${NAMES[k]}">+</button>${act}</div>`;
};

const agentText = () => QUICK_COUNTS.filter((k) => lot.agent.counts[k] > 0).map((k) => `${lot.agent.counts[k]} ${NAMES[k].toLowerCase()}`).join(", ") || "inga figurer";

function countsHtml() {
  return `<p><b>Antal</b>${moving === null ? "" : ` <span class="muted">Tryck Hit där figuren ska vara. Ett tryck flyttar en från ${NAMES[moving].toLowerCase()}.</span>`}</p>
    ${QUICK_COUNTS.map(countRow).join("")}
    ${changed() ? `<p class="muted">Systemet sa: ${agentText()}. <button type="button" class="link" data-restore>Återställ</button></p>` : ""}
    <label class="q-check"><input type="checkbox" id="q-checked" ${lot.checked ? "checked" : ""}> Jag har kontrollerat antalen</label>`;
}

// Bara siffrorna ritas om när du skriver, så att markören står kvar i fältet.
function paint() {
  const v = quickValue({ counts: lot.counts, extra_ore: lot.extra_ore, input }, lot.agent.values);
  const lv = level();
  $("q-head").innerHTML = headHtml(v);
  $("q-counts").innerHTML = countsHtml();
  $("q-level").innerHTML = `${lv ? `<p><b>Säkerhet:</b> ${LEVEL_TEXT[lv]} <span class="muted">(${lv === "medel" ? "antalet kommer bara från bilderna" : lv === "manuell" ? "du har kontrollerat antalen" : LEVEL_WHY[lv]})</span></p>` : ""}${lot.checked ? "" : lot.agent.warnings.map((w) => `<p class="q-warn">${esc(w)}</p>`).join("")}`;
  $("q-table").innerHTML = v.estimate.lines ? calcRows(v.estimate) : "";
  return v;
}

const modelsHtml = () => {
  const m = lot.agent.models;
  if (!lot.agent.images.read) return "";
  if (!m.length) return `<p class="muted">Ingen modell gick att peka ut säkert.</p>`;
  return `<p><b>Troliga modeller</b> <span class="muted">Jämför själv. De ändrar inte priset.</span></p><ul class="q-models">${m.map((x) => `<li><button type="button" class="link" data-product="${esc(x.number)}">${esc(x.number)}</button> <span class="muted">${esc(GROUPS[x.group] ?? "")}${x.count > 1 ? `, ${x.count} st` : ""}, likhet ${Math.round(x.score * 100)} %</span></li>`).join("")}</ul>`;
};

function draw() {
  const box = $("q-result");
  box.hidden = !lot;
  $("q-new").hidden = !lot;
  if (lot) $("q-info").open = false;
  drawPhotos();
  if (!lot) return;
  const locked = Boolean(lot.purchase);
  box.innerHTML = `
    <div class="q-card"><div id="q-head"></div></div>
    <div class="q-card">
      <div class="p-grid">
        <label class="field"><span>Inköpspris (kr)</span><input data-q="price" type="number" inputmode="numeric" min="0" placeholder="Okänt"></label>
        <label class="field"><span>Frakt (kr)</span><input data-q="shipping" type="number" inputmode="numeric" min="0"></label>
        <label class="field"><span>Eget värde (kr)</span><input id="q-extra" type="number" inputmode="numeric" min="0" value="${lot.extra_ore ? toKr(lot.extra_ore) : ""}" placeholder="Stall, tillbehör"></label>
        <label class="field"><span>Vad är det?</span><input id="q-extra-note" type="text" maxlength="100" value="${esc(lot.extra_note)}" placeholder="t.ex. stall"></label>
      </div>
      <label class="q-check"><input data-q="pickup" type="checkbox"> Jag hämtar på plats</label>
    </div>
    <div class="q-card" id="q-counts"></div>
    <div class="q-card"><div id="q-level"></div>${lot.agent.images.of ? `<p class="muted">${lot.agent.images.read} av ${lot.agent.images.of} bilder lästa.</p>` : ""}${modelsHtml()}</div>
    <details class="q-card" open><summary>Hela kalkylen</summary><div id="q-table"></div></details>
    <div class="q-card">
      <label class="field"><span>Namn</span><input id="q-title" type="text" maxlength="200" value="${esc(lot.title)}" placeholder="t.ex. Parti Marketplace, 20 hästar"></label>
      ${photos.length && !lot.photos ? `<label class="q-check"><input type="checkbox" id="q-keep"> Spara även bilderna</label>` : ""}
      ${lot.photos ? `<button type="button" class="link" data-photos>Visa ${lot.photos} sparade bilder</button><div id="q-saved-photos" class="q-photos"></div>` : ""}
      <div class="q-acts"><button type="button" class="secondary" data-save>${lot.saved ? "Spara ändringar" : "Spara värdering"}</button>${locked ? "" : `<button type="button" class="primary" data-buy>Registrera köp</button>`}</div>
      ${locked ? `<p>✓ Köpt för ${ore(lot.purchase.total_cost * 100)}${lot.purchase.sold ? `, ${lot.purchase.sold} sålda för ${ore(lot.purchase.sold_kr * 100)}` : ""}. Se Inköp.</p>` : ""}
      <form id="q-buy" ${buying && !locked ? "" : "hidden"} novalidate></form>
      <p id="q-note" class="hint" role="status">${esc(note)}</p>
    </div>`;
  syncFields();
  paint();
  if (buying && !locked) drawBuy();
}

function drawBuy() {
  const e = paint().estimate;
  const total = QUICK_COUNTS.reduce((s, k) => s + lot.counts[k], 0);
  const f = (name, label, value, type = "number") => `<label class="field"><span>${label}</span><input name="${name}" type="${type}" ${type === "number" ? 'inputmode="numeric" min="0" step="1"' : ""} value="${esc(value)}"></label>`;
  const kr = (o) => (o == null ? "" : Math.round(o / 100));
  $("q-buy").hidden = false;
  $("q-buy").innerHTML = `<p><b>Köpet</b> <span class="muted">Kontrollera beloppen. Det sparas under Inköp.</span></p>
    ${f("title", "Vad har du köpt?", $("q-title").value.trim() || `Parti ${SOURCE_TEXT[input.platform] ?? ""}`.trim(), "text")}
    <div class="p-grid">${f("price", "Pris (kr)", kr(input.price_ore))}${f("shipping", "Frakt (kr)", kr(e.shipping_ore ?? (input.pickup ? 0 : input.shipping_ore)))}${f("fees", "Köparskydd (kr)", kr(e.buyer_fee_ore ?? input.fee_ore))}${f("item_count", "Antal figurer", total || "")}${f("bought_at", "Datum", new Date().toLocaleDateString("sv-SE"), "date")}</div>
    <button type="submit" class="primary">Spara köpet</button>`;
}

const payload = () => ({ id: lot.id, title: $("q-title").value.trim(), counts: lot.counts, extra_ore: lot.extra_ore, extra_note: lot.extra_note, checked: lot.checked, input });

// Bilderna sparas bara om rutan är ikryssad.
async function keepPhotos(want) {
  if (!want) return "";
  let n = 0;
  try {
    for (; n < photos.length; n++) await api("photo", { id: lot.id, index: n, image: await resize(photos[n].url, KEEP) });
  } catch (err) {
    return ` ${photos.length - n} bilder sparades inte: ${err.message}`;
  } finally {
    lot.photos = n;
  }
  return ` ${n} bilder sparade.`;
}

async function guarded(button, text, work) {
  button.disabled = true;
  $("q-note").textContent = text;
  try {
    await work();
    draw();
  } catch (err) {
    $("q-note").textContent = `Sparades inte: ${err.message}`;
    button.disabled = false;
  }
}

const save = (button) => guarded(button, "Sparar…", async () => {
  const want = $("q-keep")?.checked;
  lot.title = $("q-title").value.trim();
  await api("save", payload());
  lot.saved = true;
  note = `✓ Värderingen är sparad.${await keepPhotos(want)}`;
  loadHistory();
});

const buy = (form) => {
  const purchase = Object.fromEntries(new FormData(form));
  const want = $("q-keep")?.checked;
  return guarded(form.querySelector("[type=submit]"), "Sparar köpet…", async () => {
    if (purchase.price === "") throw new Error("Fyll i priset");
    // Priset du faktiskt betalade gäller även i värderingen.
    Object.assign(input, { price_ore: toOre(purchase.price), shipping_ore: input.pickup ? null : toOre(purchase.shipping), fee_ore: toOre(purchase.fees) });
    lot.title ||= purchase.title;
    const r = await api("buy", { ...payload(), title: lot.title, purchase });
    lot.saved = true;
    lot.purchase = { id: r.purchase_id, total_cost: ["price", "shipping", "fees"].reduce((s, k) => s + (Number(purchase[k]) || 0), 0) };
    buying = false;
    d.bought(r.purchase_id);
    note = `✓ Köpet är registrerat och kopplat till värderingen.${await keepPhotos(want)}`;
    loadHistory();
  });
};

// ---------- Historiken ----------
async function loadHistory() {
  if (!$("q-history").open) return;
  try {
    const r = await api("list");
    $("q-list").innerHTML = r.rows.map((x) => {
      const e = x.estimate;
      const what = e.status === "klar" ? `${e.profit_ore > 0 ? "+" : ""}${ore(e.profit_ore)}, ROI ${roiText(e.roi_percent)}` : e.status === "utan_pris" ? `värde ${ore(e.revenue_ore)}, inget pris` : "inget värde";
      return `<li class="sc-row"><div class="sc-top"><b>${esc(x.title ?? "Utan namn")}</b><span class="sc-format">${esc(new Date(x.created_at).toLocaleDateString("sv-SE"))} · ${esc(SOURCE_TEXT[x.platform] ?? x.platform)}</span></div>
        <p>${what}${x.level === "lag" ? ` <span class="sc-control">Osäkert</span>` : ""}${x.purchase ? ` · köpt för ${ore(x.purchase.total_cost * 100)}${x.purchase.sold ? `, ${x.purchase.sold} sålda för ${ore(x.purchase.sold_kr * 100)}` : ""}` : ""}</p>
        <button type="button" class="link" data-open="${x.id}">Öppna</button>${x.purchase ? "" : ` <button type="button" class="link" data-delete="${x.id}">Ta bort</button>`}</li>`;
    }).join("") || `<li class="hint">Inget sparat än.</li>`;
    $("q-eval").innerHTML = evalHtml(r.evaluation, { what: "manuella värderingar", id: "q-eval-box" });
  } catch (err) {
    $("q-list").innerHTML = `<li class="hint">Kunde inte hämta värderingarna: ${esc(err.message)}</li>`;
  }
}

async function openLot(id) {
  const { lot: x } = await api("get", { id });
  reset();
  input = { ...x.mine.input };
  lot = { id: x.id, agent: x.agent, counts: { ...x.mine.counts }, extra_ore: x.mine.extra_ore, extra_note: x.mine.extra_note ?? "", title: x.title ?? "", checked: x.mine.checked, saved: true, purchase: x.purchase, photos: x.photos };
  draw();
  $("q-result").scrollIntoView({ block: "start" });
}

function reset() {
  run++;
  busy = false;
  photos = [];
  lot = null;
  moving = null;
  buying = false;
  note = "";
  input = blank();
  document.querySelector('[name="q-mode"][value="samma"]').checked = true;
  $("q-progress").hidden = true;
  $("q-byhand").hidden = true;
  syncFields();
  draw();
}

export function openQuick() {
  api("open").then((r) => {
    values = r.values;
    syncFields(document.activeElement);
    if (!r.vision) say("Bildanalysen är avstängd i Drift. Du kan fylla i antalen själv.");
    if (!r.vision && !lot) $("q-byhand").hidden = false;
  }, () => {});
  loadHistory();
}

export function setupQuick(deps) {
  d = deps;
  input = blank();
  syncFields();
  $("q-camera-btn").addEventListener("click", () => $("q-camera").click());
  $("q-files-btn").addEventListener("click", () => $("q-files").click());
  for (const id of ["q-camera", "q-files"]) {
    $(id).addEventListener("change", (e) => {
      const files = [...e.target.files];
      e.target.value = "";
      if (files.length) addFiles(files);
    });
  }
  $("q-paste").hidden = !navigator.clipboard?.read;
  $("q-paste").addEventListener("click", async () => {
    try {
      const files = [];
      for (const item of await navigator.clipboard.read()) {
        const type = item.types.find((t) => t.startsWith("image/"));
        if (type) files.push(await item.getType(type));
      }
      files.length ? await addFiles(files) : say("Det finns ingen bild att klistra in.");
    } catch {
      say("Webbläsaren tillät inte inklistring. Välj bilden i stället.");
    }
  });
  document.addEventListener("paste", (e) => {
    const files = [...(e.clipboardData?.files ?? [])].filter((f) => f.type.startsWith("image/"));
    if ($("view-quick").hidden || lot || busy || !files.length) return;
    e.preventDefault();
    addFiles(files);
  });
  $("q-photos").addEventListener("click", (e) => {
    if (busy) return;
    const rm = e.target.closest("[data-remove]");
    if (rm) {
      photos.splice(Number(rm.dataset.remove), 1);
      say(photos.length ? `${photos.length} av ${MAX} bilder valda.` : HINT);
      return drawPhotos();
    }
    const c = e.target.closest("[data-crop]");
    if (c) openCrop(Number(c.dataset.crop));
  });
  $("q-box").addEventListener("pointerdown", dragStart);
  $("q-crop-cancel").addEventListener("click", () => $("q-crop").close());
  $("q-crop-whole").addEventListener("click", () => setBox(WHOLE));
  $("q-crop-auto").addEventListener("click", () => setBox(photos[crop.i].auto));
  $("q-crop-ok").addEventListener("click", () => applyCrop().catch(() => ($("q-crop").close(), say("Bilden kunde inte beskäras."))));
  $("q-go").addEventListener("click", analyse);
  $("q-byhand").addEventListener("click", byHand);
  $("q-new").addEventListener("click", () => {
    if (lot && !lot.saved && !confirm("Värderingen är inte sparad. Börja om ändå?")) return;
    reset();
    say(HINT);
    window.scrollTo(0, 0);
  });
  $("q-platform").addEventListener("change", (e) => {
    input.platform = e.target.value;
    if (lot) paint();
  });
  $("q-url").addEventListener("change", (e) => {
    readUrl();
    syncFields(e.target);
    if (lot) paint();
  });
  const view = $("view-quick");
  view.addEventListener("input", (e) => {
    if (e.target.dataset.q) {
      readField(e.target);
      syncFields(e.target);
    } else if (!lot) return;
    else if (e.target.id === "q-extra") lot.extra_ore = toOre(e.target.value) ?? 0;
    else if (e.target.id === "q-extra-note") return void (lot.extra_note = e.target.value.trim());
    else if (e.target.id === "q-title") return void (lot.title = e.target.value);
    else if (e.target.id === "q-checked") lot.checked = e.target.checked;
    else return;
    if (lot) paint();
  });
  $("q-result").addEventListener("click", (e) => {
    const b = e.target.closest("button");
    if (!b || !lot) return;
    const { minus, plus, move, to, product } = b.dataset;
    const add = (k, n) => (lot.counts[k] = Math.min(500, Math.max(0, lot.counts[k] + n)));
    if (minus) add(minus, -1);
    else if (plus) add(plus, 1);
    else if (move) moving = moving === move ? null : move;
    else if (to) {
      add(moving, -1);
      add(to, 1);
      if (!lot.counts[moving]) moving = null;
    } else if ("restore" in b.dataset) {
      lot.counts = { ...lot.agent.counts };
      lot.checked = false;
    } else if (product) return d.openProduct(product);
    else if ("save" in b.dataset) return save(b);
    else if ("buy" in b.dataset) {
      buying = !buying;
      $("q-buy").hidden = !buying;
      if (buying) drawBuy();
      return;
    } else if ("photos" in b.dataset) {
      b.disabled = true;
      return api("photos", { id: lot.id }).then((r) => ($("q-saved-photos").innerHTML = r.photos.map((p) => `<img src="${esc(p)}" alt="">`).join("")), (err) => ((b.disabled = false), ($("q-note").textContent = err.message)));
    } else return;
    if (minus || plus || to) lot.checked = true; // du har tittat och ändrat
    paint();
  });
  $("q-result").addEventListener("submit", (e) => {
    e.preventDefault();
    if (e.target.id === "q-buy") buy(e.target);
  });
  $("q-history").addEventListener("toggle", loadHistory);
  $("q-list").addEventListener("click", async (e) => {
    const b = e.target.closest("button");
    if (!b) return;
    try {
      if (b.dataset.open) {
        if (lot && !lot.saved && !confirm("Den nya värderingen är inte sparad. Öppna ändå?")) return;
        await openLot(b.dataset.open);
      } else if (b.dataset.delete && confirm("Ta bort värderingen?")) {
        await api("delete", { id: b.dataset.delete });
        if (lot?.id === b.dataset.delete) reset();
        loadHistory();
      }
    } catch (err) {
      say(err.message);
    }
  });
}
