// Inköparen – bedöm innehållet innan klassningen visas.
import { lookup, modelLines, numbersIn } from "./produkt.js";
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

export const FORMAT_TEXT = { auktion: "Auktion", auktion_kop_nu: "Auktion med Köp nu", fast_pris: "Fast pris", okand: "Okänd annonsform" };
// Granskningsfrågan och svaren. Koderna i databasen är oförändrade (rakna, ointressant, oklar).
export const QUESTION = "Är detta ett parti du skulle vilja köpa till rätt pris?";
export const LABEL_TEXT = { rakna: "Relevant", ointressant: "Irrelevant", oklar: "Osäker" };
// Blocket och Vinted: en bra affär som redan var såld är inte ett dåligt fynd.
const EXTERNAL_LABELS = { ...LABEL_TEXT, redan_sald: "Redan såld när jag öppnade" };
const TIER_TEXT = { granska_forst: "Granska först", kolla_bild: "Kolla bild", lag: "Låg prioritet" };
const isTradera = (r) => (r.source ?? "tradera") === "tradera";
// En server som inte är uppdaterad än svarar utan källa: då är allt Tradera.
const withKey = (r) => ({ ...r, source: r.source ?? "tradera", key: r.key ?? `tradera:${r.id}` });
const GROUP_TEXT = { parti: "Möjligt häst-/ryttarparti", oklart: "Oklart", enstaka: "Enstaka produkt", tillbehor: "Bara tillbehör", irrelevant: "Irrelevant" };
const COUNT_TEXT = { horses: "hästar", riders: "ryttare", accessories: "tillbehör", figures: "figurer", parts: "delar", unspecified: "ospecificerat" };

let d = null; // { api }
let filter = "open";
let source = "all";
let order = "newest";
let rows = [];
let next = null; // markör till nästa sida
let total = 0;
const PAGE = 50;

// Rubrik och bild hämtas från Tradera först när raden syns, och hålls bara i minnet.
const previews = new Map(); // id → { title, image, image_large, ended } | { gone } | { error }
const large = new Set(); // förstorade bilder: id (Tradera) eller nyckel (övriga)
const broken = new Set(); // bilder som källan inte lämnar ut längre
let queue = new Set();
let asking = new Set();
let timer = null;
let capped = false;
let seen = null; // IntersectionObserver
const PREVIEW_BATCH = 10;

function previewHtml(r) {
  const p = previews.get(r.id);
  if (!p) return `<p class="sc-title muted">${capped ? "Dagens hämtningar av bild och rubrik är slut." : "Hämtar rubrik och bild…"}</p>`;
  if (p.gone) return `<p class="sc-title muted">Annonsen finns inte kvar på Tradera.</p>`;
  if (p.error) return `<p class="sc-title muted">Rubrik och bild kunde inte hämtas. Tryck ↻ för att försöka igen.</p>`;
  const big = large.has(r.id);
  const src = big ? p.image_large : p.image;
  return `${src ? `<button type="button" class="sc-img${big ? " big" : ""}" data-zoom aria-expanded="${big}" aria-label="${big ? "Förminska bilden" : "Förstora bilden"}"><img src="${esc(src)}" alt="" referrerpolicy="no-referrer"></button>` : `<p class="muted">Ingen bild.</p>`}
    <p class="sc-title">${esc(p.title ?? "Rubrik saknas")}${p.ended ? ` <span class="sc-control">Avslutad</span>` : ""}</p>${modelBox(p.title)}`;
}

// Modellerna i rubriken, uppslagna i produktregistret. Fylls i efteråt och stoppar aldrig listan.
const modelBox = (title) => (numbersIn(title).length ? `<div class="sc-models" data-title="${esc(title)}">${modelLines(title)}</div>` : "");
async function showModels() {
  const boxes = [...document.querySelectorAll("#sc-list .sc-models:empty")];
  if (!boxes.length) return;
  await lookup(boxes.flatMap((b) => numbersIn(b.dataset.title)));
  for (const b of boxes) b.innerHTML = modelLines(b.dataset.title);
}

function paint(id) {
  const box = document.querySelector(`#sc-list .sc-row[data-key="tradera:${id}"] .sc-preview`);
  if (box) box.innerHTML = previewHtml({ id });
}

function want(id) {
  if (capped || previews.has(id) || asking.has(id)) return;
  queue.add(id);
  timer ??= setTimeout(fetchPreviews, 150);
}

async function fetchPreviews() {
  timer = null;
  const ids = [...queue].slice(0, PREVIEW_BATCH);
  ids.forEach((id) => (queue.delete(id), asking.add(id)));
  if (queue.size) timer = setTimeout(fetchPreviews, 150);
  if (!ids.length) return;
  try {
    const r = await d.api({ op: "scout_preview", ids });
    for (const p of r.previews ?? []) previews.set(p.id, p);
    if (r.capped) {
      capped = true;
      queue.clear();
    }
  } catch {}
  for (const id of ids) {
    asking.delete(id);
    if (!previews.has(id) && !capped) previews.set(id, { error: true });
  }
  if (capped) rows.filter(isTradera).forEach((r) => paint(r.id));
  else ids.forEach(paint);
  showModels();
}

function observe() {
  seen?.disconnect();
  seen = new IntersectionObserver((entries) => {
    for (const e of entries) if (e.isIntersecting) want(Number(e.target.dataset.key.split(":")[1]));
  }, { rootMargin: "300px 0px" });
  for (const li of document.querySelectorAll('#sc-list .sc-row[data-key^="tradera:"]')) seen.observe(li);
}

const kr = (n) => (n == null ? "–" : `${Math.round(n).toLocaleString("sv-SE")} kr`);

function priceLine(r) {
  const parts = [];
  if (r.price != null) parts.push(`${kr(r.price)} – ${esc(r.price_meaning ?? "okänt pris")}`);
  if (r.buy_now != null && r.format === "auktion_kop_nu") parts.push(`Köp nu ${kr(r.buy_now)}`);
  if (r.bids != null && r.format !== "fast_pris") parts.push(`${r.bids} bud`);
  return parts.join(" · ") || "Pris saknas";
}

function verdict(r) {
  if (!r.label) return "";
  const counts = Object.entries(r.counts ?? {}).map(([k, v]) => `${v} ${COUNT_TEXT[k] ?? k}`).join(", ");
  return `<div class="sc-verdict">
    <p><b>Din bedömning:</b> ${esc(LABEL_TEXT[r.label] ?? r.label)}${r.control ? ` <span class="sc-control" title="Slumpat kontrollurval av annonser som båda urvalen sorterade bort">Kontroll</span>` : ""}</p>
    <p><b>Inköparen:</b> ${esc(GROUP_TEXT[r.b_group] ?? r.b_group)} <span class="muted">(${esc((r.b_reasons ?? []).join(", "))})</span></p>
    ${counts ? `<p><b>Antal i rubriken:</b> ${esc(counts)}${r.ambiguous ? " – osäkert" : ""}</p>` : `<p class="muted">Inget antal i rubriken.</p>`}
    ${r.model_numbers?.length ? `<p class="muted">Modellnummer: ${esc(r.model_numbers.join(", "))}</p>` : ""}
    <button type="button" class="link" data-unlabel>Ångra märkningen</button> <span class="muted">(en ny märkning är inte längre blind)</span>
  </div>`;
}

const labelButtons = (texts) => `<p class="sc-q">${QUESTION}</p><div class="sc-labels" role="group" aria-label="${QUESTION}">
      ${Object.entries(texts).map(([k, t]) => `<button type="button" class="chip" data-label="${k}">${t}</button>`).join("")}
    </div>`;

function clockText(iso) {
  const t = new Date(iso);
  const time = t.toLocaleTimeString("sv-SE", { hour: "2-digit", minute: "2-digit" });
  return t.toDateString() === new Date().toDateString() ? time : `${t.toLocaleDateString("sv-SE", { day: "numeric", month: "short" })} ${time}`;
}

// Kort från Blocket och Vinted. Rubrik, svensk översättning och bildadress följer med i svaret.
// Bilden laddas direkt från källan när kortet syns.
function externalImage(r) {
  if (!r.image) return `<p class="sc-noimg muted">Ingen bild</p>`;
  if (broken.has(r.key)) return `<p class="sc-noimg muted">Bilden finns inte kvar</p>`;
  const big = large.has(r.key);
  return `<button type="button" class="sc-img sc-ext-img${big ? " big" : ""}" data-zoom aria-expanded="${big}" aria-label="${big ? "Förminska bilden" : "Förstora bilden"}"><img src="${esc(r.image)}" alt="" loading="lazy" referrerpolicy="no-referrer"></button>`;
}
const originalText = (r) => (r.title_sv ? `<span class="sc-orig muted">Original (${esc(r.title_lang)}): ${esc(r.title)}</span>` : "");

function externalHtml(r) {
  const s = r.system;
  const counts = Object.entries(s?.counts ?? {}).map(([k, v]) => `${v} ${COUNT_TEXT[k] ?? k}`).join(", ");
  return `<li class="sc-row" data-key="${esc(r.key)}">
    <div class="sc-top">
      <span class="sc-source">${esc(r.source_name)}</span>
      <span class="sc-format">${r.manual ? "Manuell" : `Upptäckt ${esc(clockText(r.first_seen))}`}${r.area ? ` · ${esc(r.area)}` : ""}${r.promoted ? " · Betald placering" : ""}</span>
    </div>
    <div class="sc-preview sc-ext">
      ${externalImage(r)}
      <p class="sc-title sc-ext-title">${r.title ? esc(r.title_sv ?? r.title) : `<span class="muted">Rubriken är borttagen efter lång tid.</span>`}${originalText(r)}</p>
    </div>
    <p class="sc-price"><b>${esc(r.price_text)}</b>${r.cost_text ? ` <span class="muted">${esc(r.cost_text)}</span>` : ""}</p>
    ${modelBox(r.title)}
    <p class="sc-open"><a href="${esc(r.url)}" target="_blank" rel="noopener">Öppna på ${esc(r.source_name)}</a></p>
    ${r.label ? "" : labelButtons(EXTERNAL_LABELS)}
    ${s ? `<div class="sc-verdict">
      <p><b>Din bedömning:</b> ${esc(EXTERNAL_LABELS[r.label] ?? r.label)}</p>
      <p><b>Inköparen:</b> ${esc(TIER_TEXT[s.tier] ?? s.tier)} <span class="muted">(${esc((s.reasons ?? []).join(", "))})</span></p>
      ${counts ? `<p><b>Antal i rubriken:</b> ${esc(counts)}${s.ambiguous ? " – osäkert" : ""}</p>` : `<p class="muted">Inget antal i rubriken.</p>`}
      ${s.quick_gross_text ? `<p class="muted">${esc(s.quick_gross_text)}</p>` : ""}
      <button type="button" class="link" data-unlabel>Ångra märkningen</button> <span class="muted">(en ny märkning är inte längre blind)</span>
    </div>` : ""}
  </li>`;
}

function paintImage(key) {
  const r = rows.find((x) => x.key === key);
  const el = document.querySelector(`#sc-list .sc-row[data-key="${key}"] :is(.sc-ext-img, .sc-noimg)`);
  if (r && el) el.outerHTML = externalImage(r);
}

function rowHtml(r) {
  if (!isTradera(r)) return externalHtml(r);
  return `<li class="sc-row" data-key="${esc(r.key)}">
    <div class="sc-top">
      <span class="sc-source">Tradera</span>
      <a href="${esc(r.url)}" target="_blank" rel="noopener">Annons ${r.id}</a>
      <span class="sc-format">${esc(FORMAT_TEXT[r.format] ?? r.format)}</span>
    </div>
    <div class="sc-preview">${previewHtml(r)}</div>
    <p class="sc-price">${priceLine(r)}</p>
    ${r.label ? "" : labelButtons(LABEL_TEXT)}
    ${verdict(r)}
  </li>`;
}

function render() {
  const list = $("sc-list");
  list.innerHTML = rows.map(rowHtml).join("");
  observe();
  showModels();
  $("sc-empty").hidden = rows.length > 0;
  $("sc-more").hidden = !next;
  $("sc-count").textContent = total ? `Visar ${rows.length} av ${total}` : "";
  for (const b of document.querySelectorAll("#sc-filter .chip")) b.classList.toggle("on", b.dataset.filter === filter);
  for (const b of document.querySelectorAll("#sc-source .chip")) b.classList.toggle("on", b.dataset.source === source);
  for (const b of document.querySelectorAll("#sc-order .chip")) b.classList.toggle("on", b.dataset.order === order);
}

// När bevakningen senast sökte på Tradera (normalt var 30:e sekund; efter 3 min varnar vi).
function runLine(s) {
  const at = Date.parse(s.last_poll ?? "");
  if (!Number.isFinite(at)) return { text: "Tradera, senaste körning: okänd", stale: true };
  const t = new Date(at);
  const min = Math.max(0, Math.floor((Date.now() - at) / 60000));
  const today = t.toDateString() === new Date().toDateString();
  const clock = t.toLocaleTimeString("sv-SE", { hour: "2-digit", minute: "2-digit" });
  const ago = min < 1 ? "nyss" : min < 60 ? `${min} min sedan` : min < 2880 ? `${Math.floor(min / 60)} h sedan` : `${Math.floor(min / 1440)} dagar sedan`;
  return { text: `Tradera, senaste körning: ${today ? "" : `${t.toLocaleDateString("sv-SE")} `}${clock} (${ago})${s.paused ? " · pausad" : ""}`, stale: min >= 3 };
}

let statusTimer = null;
let lastStatus = null;
function showRun() {
  if (!lastStatus) return;
  const run = runLine(lastStatus);
  $("sc-run").textContent = run.text;
  $("sc-run").classList.toggle("stale", run.stale);
  $("sc-run").hidden = false;
}
// Uppdateras varje minut så länge vyn är öppen.
function keepFresh() {
  clearTimeout(statusTimer);
  statusTimer = setTimeout(async () => {
    if ($("view-scout").hidden) return;
    if (!document.hidden) await loadStatus().catch(showRun); // utan täckning: tiden räknas ändå upp
    keepFresh();
  }, 60000);
}

async function loadStatus() {
  const s = await d.api({ op: "scout_status", v: 2, watcher: true });
  lastStatus = s;
  showRun();
  $("sc-status").textContent = s.hits
    ? `${s.hits} annonser sedda på Tradera sedan ${String(s.since ?? "").slice(0, 10)} · ${s.to_review} att granska${s.enabled ? "" : " · bevakningen är avstängd"}`
    : s.enabled
      ? "Bevakningen är på men har inte sett några annonser än."
      : "Bevakningen är avstängd.";
  const ext = s.external?.sources ?? [];
  $("sc-external").textContent = s.external?.external_error ? "Blocket och Vinted kunde inte läsas." : ext.map((x) => `${x.name}: ${x.mode === "off" ? "avstängd" : x.last_complete ? `senast ${clockText(x.last_complete)}` : "ingen körning än"}${x.mode !== "off" && x.last_error ? " (fel)" : ""}`).join(" · ");
  // Annonser som redan låg ute när en källa startade ligger utanför kön.
  document.querySelector('#sc-filter [data-filter="older"]').hidden = !ext.some((x) => x.older) && filter !== "older";
  return s;
}

// Första sidan (more = false) eller nästa sida efter markören. Äldst först gör att äldre
// omärkta annonser inte blir liggande när inflödet är stort.
let loadVersion = 0;
async function load(more = false) {
  $("sc-msg").textContent = "";
  const version = ++loadVersion;
  if (!more) {
    broken.clear();
    // Ny laddning: försök igen med det som inte gick att hämta.
    capped = false;
    for (const [id, p] of previews) if (p.error) previews.delete(id);
  }
  try {
    if (!more) await loadStatus();
    const r = await d.api({ op: "scout_list", v: 2, source, filter, order, limit: PAGE, after: more ? next : null });
    if (version !== loadVersion) return; // ett nyare filter har valts under tiden
    const got = (r.rows ?? []).map(withKey);
    rows = more ? [...rows, ...got.filter((x) => !rows.some((y) => y.key === x.key))] : got;
    next = r.next ?? null;
    total = r.total ?? rows.length;
    render();
  } catch (err) {
    $("sc-msg").textContent = `Kunde inte hämta bevakningen: ${err.message}`;
  }
}

const n = (v) => Number(v) || 0;
// Uppföljning: missade sökresultat, kandidater per annonsform och relevanta som bara B hittade.
async function loadFollowup() {
  const box = $("sc-follow");
  box.innerHTML = `<p class="hint">Hämtar…</p>`;
  try {
    const r = await d.api({ op: "scout_report" });
    const f = r.followup ?? {};
    const rowsF = (f.per_format ?? []).map((x) => `<tr><td>${esc(FORMAT_TEXT[x.format] ?? x.format)}</td><td>${n(x.total)}</td><td>${n(x.b)}</td></tr>`).join("");
    box.innerHTML = `
      <p><b>Möjligt missade sökresultat:</b> ${n(f.overflow_pages)} sökningar där hela sidan (50) var ny. Vid varje sådan kan fler annonser ha lagts ut än sidan rymde; exakt antal går inte att se utan extra sökningar.</p>
      <p><b>Kandidater per annonsform</b></p>
      ${rowsF ? `<table class="sc-table"><thead><tr><th>Form</th><th>Sedda</th><th>Partier inkl. osäkra</th></tr></thead><tbody>${rowsF}</tbody></table>` : `<p class="hint">Inga träffar än.</p>`}
      <p><b>Relevanta enligt dig:</b> ${n(f.labeled?.relevant)} av ${n(f.labeled?.total)} granskade</p>`;
  } catch (err) {
    box.innerHTML = `<p class="hint">Kunde inte hämta uppföljningen: ${esc(err.message)}</p>`;
  }
}

async function setLabel(key, label) {
  const old = rows.find((r) => r.key === key);
  if (!old) return;
  $("sc-msg").textContent = "";
  try {
    const r = await d.api({ op: "scout_label", v: 2, key, label, ...(isTradera(old) ? { id: old.id } : {}) });
    rows = rows.map((x) => (x.key === key ? withKey(r.row) : x));
    render();
    loadStatus().catch(() => {});
  } catch (err) {
    $("sc-msg").textContent = `Märkningen sparades inte: ${err.message}`;
  }
}

// Lägg till en annons själv. Sidan besöks inte; rubrik och pris är det du skriver.
async function addManual(e) {
  e.preventDefault();
  const msg = $("sc-add-msg");
  const button = $("sc-add-save");
  button.disabled = true;
  msg.textContent = "";
  try {
    const r = await d.api({ op: "scout_add", v: 2, url: $("sc-add-url").value.trim(), title: $("sc-add-title").value.trim(), price: $("sc-add-price").value.trim() });
    $("sc-add").reset();
    msg.textContent = r.existed ? "Annonsen fanns redan i Inköparen." : "Tillagd.";
    load();
  } catch (err) {
    msg.textContent = `Annonsen sparades inte: ${err.message}`;
  } finally {
    button.disabled = false;
  }
}

export function openScout() {
  load();
  keepFresh();
  if ($("sc-follow-fold").open) loadFollowup();
}

export function setupScout({ api, openProduct }) {
  d = { api };
  $("sc-filter").addEventListener("click", (e) => {
    const b = e.target.closest("[data-filter]");
    if (!b) return;
    filter = b.dataset.filter;
    load();
  });
  $("sc-source").addEventListener("click", (e) => {
    const b = e.target.closest("[data-source]");
    if (!b) return;
    source = b.dataset.source;
    load();
  });
  $("sc-add").addEventListener("submit", addManual);
  $("sc-order").addEventListener("click", (e) => {
    const b = e.target.closest("[data-order]");
    if (!b) return;
    order = b.dataset.order;
    load();
  });
  $("sc-more").addEventListener("click", () => load(true));
  $("sc-follow-fold").addEventListener("toggle", (e) => {
    if (e.target.open) loadFollowup();
  });
  $("sc-list").addEventListener("click", (e) => {
    const li = e.target.closest(".sc-row");
    if (!li) return;
    const { key } = li.dataset;
    const model = e.target.closest("[data-product]");
    if (model) return openProduct(model.dataset.product);
    const lb = e.target.closest("[data-label]");
    if (lb) return setLabel(key, lb.dataset.label);
    if (e.target.closest("[data-zoom]")) {
      const tradera = key.startsWith("tradera:");
      const id = tradera ? Number(key.split(":")[1]) : key;
      large.has(id) ? large.delete(id) : large.add(id);
      return tradera ? paint(id) : paintImage(key);
    }
    if (e.target.closest("[data-unlabel]")) return setLabel(key, null);
  });
  // Bildfel bubblar inte, därför fångas de på vägen ner.
  $("sc-list").addEventListener("error", (e) => {
    const key = e.target.closest?.(".sc-ext-img") && e.target.closest(".sc-row")?.dataset.key;
    if (!key) return;
    broken.add(key);
    paintImage(key);
  }, true);
  // Tillbaka till appen: visa en färsk tid direkt.
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden && !$("view-scout").hidden) loadStatus().catch(showRun);
  });
  $("sc-refresh").addEventListener("click", () => load());
}
