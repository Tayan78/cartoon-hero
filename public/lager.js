// Lagret: exemplar med plats, inventering, order med reservation, uppgifter,
// partier och import. All logik som måste vara rätt (fördelning, reservation,
// idempotens) ligger i workern; här visas och samlas bara uppgifterna in.
import { isSchleich, parseVintedExport, parseVintedOrders, vintedFileKind } from "./vinted-export.js";
import { readXlsx } from "./xlsx.js";
import { readEntry, vintedPhotos, zipEntries } from "./zip-read.js";

let api;
let showView;
const $ = (id) => document.getElementById(id);
const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const kr = (ore) => (ore == null ? "okänt" : `${(ore / 100).toLocaleString("sv-SE", { minimumFractionDigits: ore % 100 ? 2 : 0, maximumFractionDigits: 2 })} kr`);
const toOre = (v) => (v === "" || v == null || Number.isNaN(Number(v)) ? null : Math.round(Number(v) * 100));
// Tider sparas i UTC och visas i svensk tid (Europe/Stockholm).
const TZ = "Europe/Stockholm";
const today = () => new Date().toLocaleDateString("sv-SE", { timeZone: TZ });
const sthlm = (iso) => {
  if (!iso) return "";
  if (/^\d{4}-\d{2}-\d{2}$/.test(iso)) return iso;
  const d = new Date(/[zZ]|[+-]\d\d:?\d\d$/.test(iso) ? iso : `${iso}Z`);
  return Number.isNaN(d.getTime()) ? String(iso).slice(0, 16) : d.toLocaleString("sv-SE", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" });
};
const sthlmDay = (iso) => sthlm(iso).slice(0, 10);
const newRef = (p) => `${p}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
const STATUS = { i_lager: "i lager", saknas: "saknas", skickad: "skickad", retur: "retur", borta: "borta" };
const DRAFT_KEY = "lager_count_draft";

const state = { panel: "items", selected: new Set(), items: [], enabled: null, saleRef: null, preview: null };

function inv(op, body = {}) {
  return api({ action: "inventory", op, ...body });
}
function status(text) {
  $("l-status").textContent = text ?? "";
}
// busy = null: tyst hämtning som inte skriver över ett nyss visat besked.
async function run(fn, busy = "Sparar…") {
  if (busy) status(busy);
  try {
    const r = await fn();
    if (r?.blocked) {
      status(`⛔ ${r.error}${r.conflicts?.length ? `: ${r.conflicts.map((c) => `${c.item_id} ${c.reason}`).join(", ")}` : ""}`);
      return null;
    }
    if (busy && $("l-status").textContent === busy) status("");
    return r ?? {};
  } catch (err) {
    status(`⚠️ ${err.message}`);
    return null;
  }
}
const readDraft = () => {
  try {
    return JSON.parse(localStorage.getItem(DRAFT_KEY) || "null");
  } catch {
    return null;
  }
};
const writeDraft = (d) => {
  try {
    if (d) localStorage.setItem(DRAFT_KEY, JSON.stringify(d));
    else localStorage.removeItem(DRAFT_KEY);
  } catch {}
};

// ---------- start ----------
export async function lagerEnabled() {
  if (state.enabled != null) return state.enabled;
  try {
    state.enabled = Boolean((await inv("status")).enabled);
  } catch {
    state.enabled = false;
  }
  return state.enabled;
}

export async function openLager(panel, opts = {}) {
  showView("lager");
  const on = await lagerEnabled();
  $("l-off").hidden = on;
  $("l-tabs").hidden = !on;
  for (const p of document.querySelectorAll("#view-lager .l-panel")) p.hidden = true;
  if (!on) return;
  if (opts.filter != null) $("l-filter").value = opts.filter;
  setPanel(panel ?? state.panel);
}

function setPanel(name) {
  state.panel = name;
  for (const b of document.querySelectorAll("#l-tabs .chip")) b.classList.toggle("on", b.dataset.panel === name);
  for (const p of document.querySelectorAll("#view-lager .l-panel")) p.hidden = p.id !== `l-panel-${name}`;
  status("");
  ({ items: loadItems, count: restoreCount, orders: loadOrders, tasks: loadTasks, batches: loadBatches, import: loadImport })[name]?.();
}

// Bundet kapital och takt (Etapp 4). Okänd kostnad visas som antal, aldrig som 0 kr.
const pct = (v) => `${Number(v).toLocaleString("sv-SE")} %`;
const krRound = (ore) => `${Math.round(ore / 100).toLocaleString("sv-SE")} kr`;
export function ecoLine(e) {
  if (!e) return "";
  const a = e.tied.available;
  const r = e.tied.reserved;
  const unknown = a.unknown_items + r.unknown_items;
  const parts = [
    `<b>Bundet kapital ${krRound(e.tied_ore)}</b>`,
    `tillgängligt ${krRound(a.known + a.estimated)}`,
    r.known + r.estimated ? `reserverat ${krRound(r.known + r.estimated)}` : "",
    a.estimated + r.estimated ? `varav uppskattat ${krRound(a.estimated + r.estimated)}` : "",
    unknown ? `${unknown} exemplar med okänd kostnad` : "",
  ].filter(Boolean);
  const pace = [
    e.cost_coverage != null ? `kostnad känd för ${pct(e.cost_coverage)}` : "",
    e.sell_through_30d != null ? `försäljningsgrad 30 d ${pct(e.sell_through_30d)} (${e.sold_30d} av ${e.sell_through_base})` : "försäljningsgrad 30 d: för kort historik än",
    e.stock_age_days != null ? `lagerålder ${e.stock_age_days} d (median)` : "",
    e.listing_age_days != null ? `annonsålder ${e.listing_age_days} d` : "",
  ].filter(Boolean);
  return `${parts.join(" · ")}<br>${pace.join(" · ")}`;
}

// Startsidan: vad som kräver åtgärd. Döljs helt tills lagret är aktiverat.
export async function renderHomeLager() {
  const card = $("h-lager");
  if (!(await lagerEnabled())) {
    card.hidden = true;
    return;
  }
  try {
    const d = await inv("dashboard");
    const rows = [
      ["risk", d.risk, "annons att avpublicera (risk för dubbelförsäljning)", "annonser att avpublicera (risk för dubbelförsäljning)", "tasks"],
      ["pack", d.to_pack, "order att packa", "order att packa", "orders"],
      ["noloc", d.no_location, "exemplar utan plats", "exemplar utan plats", "items:saknar_plats"],
      ["missing", d.missing, "exemplar saknas", "exemplar saknas", "items:saknas"],
      ["count", d.to_count, "låda att inventera", "lådor att inventera", "count"],
      ["unpub", d.unpublished, "exemplar ej publicerat", "exemplar ej publicerade", "items:opublicerat"],
    ].filter((r) => r[1]);
    $("h-lager-note").textContent = `${d.in_stock} i lager`;
    const checked = Object.entries(d.checked ?? {}).filter(([, at]) => at);
    $("h-lager-checked").textContent = checked.length ? `Kanalstatus senast kontrollerad: ${checked.map(([ch, at]) => `${ch} ${sthlm(at)}`).join(" · ")}` : "Kanalstatus inte kontrollerad än";
    $("h-lager-eco").innerHTML = ecoLine(d.economy);
    $("h-lager-rows").innerHTML = rows.length
      ? rows.map(([k, n, one, many, go]) => `<span class="hc-row todo${k === "risk" ? " l-risk" : ""}" data-go="${go}">${n} ${n === 1 ? one : many}</span>`).join("")
      : `<span class="muted">Inget att göra i lagret.</span>`;
    card.hidden = false;
  } catch {
    card.hidden = true;
  }
}

// ---------- lagerlistan ----------
let searchTimer;
async function loadItems() {
  const r = await run(() => inv("items", { q: $("l-q").value.trim() || undefined, filter: $("l-filter").value || undefined }), null);
  if (!r) return;
  state.items = r.items ?? [];
  $("l-count").textContent = `${state.items.length} exemplar${state.items.length >= 300 ? " (de första 300)" : ""}`;
  renderItems();
}

function itemLine(i) {
  const bits = [i.model_number, i.condition, i.batch_code].filter(Boolean).map(esc).join(" · ");
  const flags = [
    i.reserved_order ? `<span class="pill wait">order ${i.reserved_order}</span>` : "",
    i.status !== "i_lager" ? `<span class="pill ${i.status === "saknas" ? "err" : "wait"}">${STATUS[i.status] ?? i.status}</span>` : "",
    i.channels ? `<span class="pill ok">${esc(i.channels)}</span>` : "",
  ].join("");
  return `<b>${esc(i.id)}</b> ${esc(i.title ?? "")}<br><span class="muted small">${esc(i.location ?? "utan plats")}${bits ? ` · ${bits}` : ""}</span> ${flags}`;
}

function renderItems() {
  $("l-items").innerHTML =
    state.items
      .map(
        (i) => `<div class="l-item" data-id="${esc(i.id)}">
      <label class="l-check"><input type="checkbox" data-sel="${esc(i.id)}" ${state.selected.has(i.id) ? "checked" : ""} aria-label="Markera ${esc(i.id)}"></label>
      ${i.image ? `<img class="l-thumb" src="${esc(i.image)}" alt="" loading="lazy">` : `<span class="l-thumb l-nothumb">📷</span>`}
      <button type="button" class="l-open" data-open="${esc(i.id)}">${itemLine(i)}</button>
    </div><div class="l-detail" id="l-d-${esc(i.id)}" hidden></div>`,
      )
      .join("") || `<p class="hint">Inga exemplar här.</p>`;
  renderSelection();
}

function renderSelection() {
  const n = state.selected.size;
  $("l-actions").hidden = !n;
  $("l-sel").textContent = `${n} markerade`;
}

async function openItem(id) {
  const box = $(`l-d-${id}`);
  if (!box) return;
  if (!box.hidden) {
    box.hidden = true;
    return;
  }
  const i = state.items.find((x) => x.id === id);
  box.hidden = false;
  box.innerHTML = `
    <div class="p-grid">
      <label class="field"><span>Modellnummer</span><input data-f="model_number" value="${esc(i.model_number ?? "")}" inputmode="numeric"></label>
      <label class="field"><span>Skick</span><input data-f="condition" value="${esc(i.condition ?? "")}"></label>
      <label class="field"><span>Namn</span><input data-f="title" value="${esc(i.title ?? "")}"></label>
      <label class="field"><span>Etikett</span><input data-f="label" value="${esc(i.label ?? "")}"></label>
    </div>
    <div class="l-photo">
      ${i.image ? `<img class="l-photo-img" src="${esc(i.image)}" alt="Foto av ${esc(id)}">` : `<p class="muted small">Inget foto än.</p>`}
      <label class="secondary big l-file">📷 ${i.image ? "Ta nytt foto" : "Ta foto"}<input data-photo="${esc(id)}" type="file" accept="image/*" capture="environment" hidden></label>
    </div>
    <details class="fold"><summary class="small">Fotolänk</summary><label class="field"><span>Egen bildadress (ersätts av fotot ovan)</span><input data-f="image" type="url" value="${esc(i.image ?? "")}"></label></details>
    <p class="muted small">Kostnad ${kr(i.cost_ore)}${i.cost_source === "preliminär" ? " (preliminär)" : i.cost_source === "okänd" ? " (ingående lager)" : ""} · status ${STATUS[i.status] ?? i.status}</p>
    <div class="l-row"><button type="button" class="primary" data-save="${esc(id)}">Spara</button><button type="button" class="secondary" data-hist="${esc(id)}">Historik</button></div>
    ${
      i.status === "retur"
        ? `<div class="l-row"><input data-retloc placeholder="Plats efter kontroll" autocapitalize="characters"><button type="button" class="primary" data-retok="${esc(id)}">Godkänn retur</button><button type="button" class="secondary" data-retno="${esc(id)}">Underkänn</button></div>`
        : ""
    }
    <div class="l-hist"></div>`;
}

// Etapp 3: foto direkt från kameran, nedskalat i telefonen innan det laddas upp.
async function takePhoto(input) {
  const id = input.dataset.photo;
  const file = input.files?.[0];
  input.value = "";
  if (!file) return;
  status(`Laddar upp foto till ${id}…`);
  try {
    const r = await inv("item_photo", { item_id: id, image: await shrinkImage(file) });
    const i = state.items.find((x) => x.id === id);
    if (i) i.image = r.image;
    status(`✓ Foto sparat på ${id}`);
    renderItems();
    openItem(id);
  } catch (err) {
    status(`⚠️ ${err.message}`);
  }
}

async function saveItem(id) {
  const box = $(`l-d-${id}`);
  const patch = {};
  for (const el of box.querySelectorAll("[data-f]")) patch[el.dataset.f] = el.value.trim() || null;
  if (await run(() => inv("item_update", { ids: [id], patch }))) {
    status(`✓ ${id} sparad`);
    loadItems();
  }
}

async function showHistory(id) {
  const r = await run(() => inv("history", { item_id: id }), null);
  if (!r) return;
  $(`l-d-${id}`).querySelector(".l-hist").innerHTML = `<ul class="l-events">${r.events
    .map((e) => `<li><span class="muted small">${esc(sthlm(e.at))}</span> ${esc(e.kind)}: ${esc(e.old_value ?? "")} → ${esc(e.new_value ?? "")}${e.reason ? ` <span class="muted">(${esc(e.reason)})</span>` : ""}</li>`)
    .join("")}</ul>`;
}

async function moveSelected() {
  const to = $("l-move-to").value.trim().toUpperCase();
  if (!to) return status("Skriv platsen du flyttar till");
  const r = await run(() => inv("move", { ids: [...state.selected], to }));
  if (!r) return;
  const from = Object.entries(r.from ?? {}).map(([k, n]) => `${n} från ${k}`).join(", ");
  state.selected.clear();
  $("l-move-to").value = "";
  await loadItems();
  status(`✓ ${r.moved} flyttade till ${r.to}${from ? ` (${from})` : ""}${r.skipped ? `, ${r.skipped} låg redan där eller kan inte flyttas` : ""}`);
}

async function linkSelected(ev) {
  ev.preventDefault();
  const body = {
    item_ids: [...state.selected],
    channel: $("l-link-channel").value,
    external_id: $("l-link-ext").value.trim(),
    title: $("l-link-title").value.trim() || null,
    price_ore: toOre($("l-link-price").value),
    url: $("l-link-url").value.trim() || null,
  };
  const r = await run(() => inv("link", body));
  if (!r) return;
  $("l-link-form").reset();
  $("l-link-form").hidden = true;
  state.selected.clear();
  await loadItems();
  status(`✓ Kopplade till annonsen${r.warnings?.length ? ` · ⚠️ ${r.warnings.join(" · ")}` : ""}`);
}

// Etiketter: en utskriftssida med id, modell och plats för de markerade.
function printLabels() {
  const list = state.items.filter((i) => state.selected.has(i.id));
  let sheet = $("l-print");
  if (!sheet) {
    sheet = document.createElement("div");
    sheet.id = "l-print";
    document.body.append(sheet);
  }
  sheet.innerHTML = list.map((i) => `<div class="l-label"><b>${esc(i.id)}</b><span>${esc(i.model_number ?? "")} ${esc(i.title ?? "")}</span><small>${esc(i.batch_code ?? "")} · ${esc(i.location ?? "")}</small></div>`).join("");
  window.print();
}

// ---------- inventering ----------
function restoreCount() {
  const d = readDraft();
  if (d?.location) {
    $("l-count-loc").value = d.location;
    renderCount(d);
    status(`Fortsätter utkastet för ${d.location} (${d.found.length} hittade).`);
  } else renderCount(null);
}

async function loadCount() {
  const loc = $("l-count-loc").value.trim().toUpperCase();
  if (!loc) return status("Skriv platskoden");
  const prior = readDraft();
  const r = await run(() => inv("stocktake", { location: loc, found: [], dry_run: true }), null);
  if (!r) return;
  const d = { location: loc, items: r.items, found: prior?.location === loc ? prior.found : [], started: prior?.location === loc ? prior.started : new Date().toISOString() };
  writeDraft(d);
  renderCount(d);
}

function renderCount(d) {
  $("l-count-diff").innerHTML = "";
  $("l-count-save").disabled = true;
  if (!d) {
    $("l-count-body").innerHTML = "";
    return;
  }
  const extra = d.found.filter((id) => !d.items.some((i) => i.id === id));
  $("l-count-body").innerHTML = `<p class="small"><b>${esc(d.location)}</b>: ${d.items.length} väntade, ${d.found.length} hittade</p>
    <div class="l-list">${d.items
      .map(
        (i) => `<label class="l-item l-countrow"><input type="checkbox" data-found="${esc(i.id)}" ${d.found.includes(i.id) ? "checked" : ""}>
        ${i.image ? `<img class="l-thumb" src="${esc(i.image)}" alt="" loading="lazy">` : `<span class="l-thumb l-nothumb">📷</span>`}
        <span><b>${esc(i.id)}</b> ${esc(i.title ?? "")}<br><span class="muted small">${esc(i.model_number ?? "")} ${esc(i.condition ?? "")}${i.status === "saknas" ? " · saknades förut" : ""}</span></span></label>`,
      )
      .join("")}</div>
    ${extra.length ? `<p class="small">Också hittat här: ${extra.map((id) => `<button type="button" class="chip" data-unfound="${esc(id)}">${esc(id)} ✕</button>`).join(" ")}</p>` : ""}`;
}

function toggleFound(id, on) {
  const d = readDraft();
  if (!d) return;
  d.found = on ? [...new Set([...d.found, id])] : d.found.filter((x) => x !== id);
  writeDraft(d);
  renderCount(d);
}

async function previewCount(save) {
  const d = readDraft();
  if (!d) return status("Hämta en plats först");
  const r = await run(() => inv("stocktake", { location: d.location, found: d.found, dry_run: !save }), save ? "Sparar…" : "Jämför…");
  if (!r) return;
  if (save) {
    writeDraft(null);
    renderCount(null);
    $("l-count-loc").value = "";
    status(`✓ ${r.location} inventerad: ${r.found.length} hittade, ${r.missing.length} markerade som saknade, ${r.unexpected.length} flyttade hit.`);
    return;
  }
  const li = (arr, f) => arr.map((x) => `<li>${esc(f(x))}</li>`).join("");
  $("l-count-diff").innerHTML = `<div class="home-card">
    <p><b>Hittade:</b> ${r.found.length} av ${r.expected}</p>
    ${r.missing.length ? `<p><b>Saknas (blir spärrade och får en utredningsuppgift):</b></p><ul>${li(r.missing, (x) => x)}</ul>` : ""}
    ${r.unexpected.length ? `<p><b>Oväntade (flyttas hit):</b></p><ul>${li(r.unexpected, (x) => `${x.id} från ${x.from ?? "utan plats"}`)}</ul>` : ""}
    ${r.unknown.length ? `<p><b>Okända id (ignoreras):</b> ${esc(r.unknown.join(", "))}</p>` : ""}
  </div>`;
  $("l-count-save").disabled = false;
}

// ---------- order ----------
function saleLine() {
  const row = document.createElement("div");
  row.className = "l-row l-saleline";
  row.innerHTML = `<input data-ext placeholder="Annons-ID" inputmode="numeric" aria-label="Annons-ID"><input data-price type="number" inputmode="decimal" min="0" step="0.01" placeholder="Pris kr" aria-label="Pris"><button type="button" class="secondary" data-rmline aria-label="Ta bort raden">✕</button>`;
  $("l-sale-lines").append(row);
}
function resetSale() {
  $("l-sale-form").reset();
  $("l-sale-date").value = today();
  $("l-sale-lines").innerHTML = "";
  saleLine();
  state.saleRef = newRef("app");
}

async function submitSale(ev) {
  ev.preventDefault();
  const ch = $("l-sale-channel").value;
  const lines = [...document.querySelectorAll("#l-sale-lines .l-saleline")]
    .map((r) => ({ external_id: r.querySelector("[data-ext]").value.trim(), price_ore: toOre(r.querySelector("[data-price]").value), channel: ch }))
    .filter((l) => l.external_id);
  if (!lines.length) return status("Lägg till minst en annons");
  const body = {
    channel: ch,
    external_order_id: $("l-sale-ext").value.trim() || null,
    client_ref: state.saleRef,
    sold_at: $("l-sale-date").value || today(),
    total_ore: toOre($("l-sale-total").value),
    fees_ore: toOre($("l-sale-fees").value) ?? 0,
    shipping_ore: toOre($("l-sale-ship").value) ?? 0,
    lines,
  };
  const r = await run(() => inv("sale", body), "Reserverar…");
  if (!r) return;
  resetSale();
  $("l-sale").open = false;
  await loadOrders();
  renderOrder(r);
  const t = ((await inv("tasks").catch(() => ({ tasks: [] }))).tasks ?? []).filter((x) => x.order_id === r.order_id).length;
  $("l-n-tasks").textContent = t || $("l-n-tasks").textContent;
  status(`✓ Order ${r.order_id} reserverad${r.repeated ? " (fanns redan)" : ""}${t ? ` · ${t} annonser att avpublicera under Uppgifter` : ""}`);
}

// Etapp 2: Tradera-ordrar → lagerordrar (sker också varje natt och när ordrarna synkas).
async function syncTraderaSales() {
  const btn = $("l-trad-sync");
  btn.disabled = true;
  try {
    status("Hämtar försäljningar från Tradera…");
    const r1 = await inv("tradera_sales_sync");
    const before = r1.tradera_orders - (r1.created ?? 0);
    const fetched = await api({ action: "tradera_sync" }).catch((err) => ({ error: err.message }));
    const r2 = await inv("tradera_sales_sync");
    const added = r2.tradera_orders - before;
    const v = { created: (r1.vinted?.created ?? 0) + (r2.vinted?.created ?? 0), bundles: (r1.vinted?.bundles ?? 0) + (r2.vinted?.bundles ?? 0) };
    const blocked = (r1.blocked ?? 0) + (r2.blocked ?? 0) + (r1.vinted?.blocked ?? 0) + (r2.vinted?.blocked ?? 0);
    const warn = fetched?.sync?.skipped || fetched?.sync?.error || fetched?.error;
    const parts = [added ? `${added} nya order från Tradera` : "Inga nya från Tradera", v.created ? `${v.created} från Vinted` : null, v.bundles ? `${v.bundles} Vinted-paket att registrera (se Uppgifter)` : null].filter(Boolean);
    status(`✓ ${parts.join(", ")}.${blocked ? ` ⚠️ ${blocked} kunde inte reserveras, se Uppgifter.` : ""}${warn ? ` (Tradera: ${warn})` : ""}`);
    loadOrders();
    loadTasks();
  } catch (err) {
    status(`⚠️ ${err.message}`);
  } finally {
    btn.disabled = false;
  }
}

async function loadOrders() {
  if (!$("l-sale-lines").children.length) resetSale();
  const r = await run(() => inv("orders"), null);
  if (!r) return;
  $("l-n-orders").textContent = r.orders.length || "";
  $("l-orders").innerHTML =
    r.orders
      .map((o) => `<button type="button" class="home-card hc-button" data-order="${o.id}"><div class="hc-head"><b>Order ${o.id} · ${esc(o.channel)}${o.external_order_id ? ` ${esc(o.external_order_id)}` : ""}</b><span class="pill ${o.status === "packad" ? "ok" : "wait"}">${esc(o.status)}</span></div><small class="muted">${esc(sthlmDay(o.sold_at))} · ${o.items} exemplar · ${kr(o.total_ore)}</small></button>`)
      .join("") || `<p class="hint">Inga order att packa.</p>`;
}

async function openOrder(id) {
  const r = await run(() => inv("order", { order_id: id }), null);
  if (r) renderOrder(r);
}

function renderOrder(r) {
  const o = r.order;
  const open = ["reserverad", "packad"].includes(o.status);
  $("l-order").innerHTML = `<div class="home-card" id="l-order-card" data-id="${o.id}">
    <div class="hc-head"><b>Order ${o.id} · ${esc(o.channel)}${o.external_order_id ? ` ${esc(o.external_order_id)}` : ""}</b><span class="pill wait">${esc(o.status)}</span></div>
    <p class="small">${r.lines.map((l) => `${esc(l.title ?? `${l.channel ?? ""} ${l.external_id ?? "annons"}`)} · ${kr(l.price_ore)}`).join("<br>")}</p>
    <p class="small">Totalt ${kr(o.total_ore)}${o.refunds_ore ? ` · återbetalt ${kr(o.refunds_ore)}` : ""}</p>
    <h3>Plocklista</h3>
    <div class="l-list">${r.pick_list
      .map((p) => `<label class="l-item l-countrow"><input type="checkbox" data-pick="${esc(p.item_id)}" ${p.picked ? "checked" : ""} ${open ? "" : "disabled"}>${p.image ? `<img class="l-thumb" src="${esc(p.image)}" alt="" loading="lazy">` : `<span class="l-thumb l-nothumb">📷</span>`}<span><b>${esc(p.location ?? "utan plats")}</b> · ${esc(p.item_id)} ${esc(p.title ?? "")}<br><span class="muted small">${esc(p.model_number ?? "")} ${esc(p.condition ?? "")}</span></span></label>`)
      .join("")}</div>
    <div class="l-row">
      ${open ? `<button type="button" class="secondary" data-ost="packad">Packad</button><button type="button" class="primary" data-ost="skickad">Skickad</button><button type="button" class="secondary" data-ost="avbruten">Avbryt</button>` : ""}
      ${o.status === "skickad" ? `<button type="button" class="secondary" data-oret>Retur mottagen</button><button type="button" class="secondary" data-orefund>Återbetalning</button>` : ""}
    </div>
  </div>`;
}

async function orderAction(id, what) {
  if (what === "avbruten" && !confirm("Avbryta ordern? Exemplaren blir tillgängliga igen, men annonser återpubliceras inte automatiskt.")) return;
  if (what === "skickad" && document.querySelector("#l-order-card [data-pick]:not(:checked)") && !confirm("Alla exemplar är inte avbockade. Markera som skickad ändå?")) return;
  const r = await run(() => inv("order_status", { order_id: id, status: what }));
  if (!r) return;
  renderOrder(r);
  loadOrders();
  status(`✓ Order ${id}: ${what}`);
}

// ---------- uppgifter ----------
async function loadTasks() {
  const r = await run(() => inv("tasks"), null);
  if (!r) return;
  $("l-n-tasks").textContent = r.tasks.length || "";
  $("l-tasks").innerHTML =
    r.tasks
      .map((t) =>
        t.kind === "avpublicera"
          ? `<div class="home-card l-task-risk"><div class="hc-head"><b>Avpublicera ${esc(t.channel)} ${esc(t.external_id)}</b><span class="muted small">order ${t.order_id}</span></div>
            <p class="small">${esc(t.title ?? "")}${t.listing_status === "spärrad" ? " · spärrad här, men ligger kvar hos kanalen" : ""}</p>
            <div class="l-row">${t.url ? `<a class="secondary link-btn" href="${esc(t.url)}" target="_blank" rel="noopener">Öppna annonsen</a>` : ""}<button type="button" class="primary" data-task="${t.id}" data-confirm="1">✓ Borttagen hos ${esc(t.channel)}</button></div></div>`
          : `<div class="home-card"><div class="hc-head"><b>Utred ${esc(t.item_id ?? `${t.channel ?? ""} ${t.external_id ?? ""}`)}</b><span class="muted small">${esc(sthlmDay(t.created_at))}</span></div><p class="small">${esc(t.note ?? "Saknades vid inventering.")}</p><button type="button" class="secondary" data-task="${t.id}">Klar</button></div>`,
      )
      .join("") || `<p class="hint">Inga öppna uppgifter.</p>`;
}

// ---------- partier ----------
async function loadBatches() {
  if (!$("l-new-date").value) $("l-new-date").value = today();
  const r = await run(() => inv("batches"), null);
  if (!r) return;
  $("l-batches").innerHTML =
    r.batches
      .map((b) => `<button type="button" class="home-card hc-button" data-batch="${b.id}"><div class="hc-head"><b>${esc(b.batch_code ?? "Ej mottaget")}</b><span class="muted small">${b.received}${b.item_count ? ` av ${b.item_count}` : ""} mottagna${b.closed_at ? "" : " · öppet"}</span></div><small class="muted">${esc(b.title ?? "")} · ${esc(b.bought_at ?? "")}</small></button>`)
      .join("") || `<p class="hint">Inga inköp än.</p>`;
}

async function saveNewPurchase(ev) {
  ev.preventDefault();
  const purchase = {
    title: $("l-new-title").value.trim(),
    bought_at: $("l-new-date").value,
    source: $("l-new-source").value,
    price: Number($("l-new-price").value) || 0,
    shipping: Number($("l-new-ship").value) || 0,
    fees: Number($("l-new-fees").value) || 0,
    item_count: Number($("l-new-count").value) || null,
  };
  const r = await run(() => api({ action: "purchase_save", purchase }));
  if (!r) return;
  $("l-new-form").reset();
  $("l-new").open = false;
  await loadBatches();
  await openBatch(r.id);
  status("✓ Inköpet sparat. Ta emot exemplaren när du har räknat dem.");
}

async function openBatch(id) {
  const r = await run(() => inv("batch", { purchase_id: id }), null);
  if (!r) return;
  const p = r.purchase;
  const e = r.economics;
  const c = r.counts;
  $("l-batch").innerHTML = `<div class="home-card" id="l-batch-card" data-id="${p.id}">
    <div class="hc-head"><b>${esc(p.batch_code ?? "Inköp")} · ${esc(p.title ?? "")}</b><span class="pill ${p.closed_at ? "ok" : "wait"}">${p.closed_at ? "stängt" : "preliminärt"}</span></div>
    <div class="bk-scroll"><table class="bk-table"><tbody>
      <tr><td>Mottagna</td><td class="n">${c.received}${r.expected ? ` av ${r.expected}` : ""}</td></tr>
      <tr><td>Tillgängliga</td><td class="n">${c.available}</td></tr>
      <tr><td>Reserverade</td><td class="n">${c.reserved}</td></tr>
      <tr><td>Skickade</td><td class="n">${c.shipped}</td></tr>
      <tr><td>Retur / saknas</td><td class="n">${c.returned} / ${c.missing}</td></tr>
      <tr><td>Kostnad</td><td class="n">${kr(e.cost_ore)}</td></tr>
      <tr><td>Betalt netto (skickat)</td><td class="n">${kr(e.paid_net_ore)}</td></tr>
      <tr><td>Väntar (ej skickat)</td><td class="n">${kr(e.pending_net_ore)}</td></tr>
      <tr><td>Kvar att tjäna in</td><td class="n">${kr(e.remaining_to_recover_ore)}${e.recovered_share != null ? ` (${e.recovered_share} % inne)` : ""}</td></tr>
      <tr><td>Lager kvar till kostnad</td><td class="n">${kr(e.stock_cost_ore)}${e.stock_unknown_items ? ` + ${e.stock_unknown_items} okända` : ""}</td></tr>
    </tbody></table></div>
    ${r.missing_data.length ? `<p class="hint">Saknas: ${esc(r.missing_data.join(", "))}</p>` : ""}
    ${
      p.closed_at
        ? ""
        : `<form id="l-recv" class="l-form" data-receipt="${newRef(`R${p.id}`)}">
      <h3>Ta emot</h3>
      <div class="p-grid">
        <label class="field"><span>Antal du räknat</span><input id="l-recv-count" type="number" inputmode="numeric" min="1" required value="${r.expected && !c.received ? r.expected : ""}"></label>
        <label class="field"><span>Plats</span><input id="l-recv-loc" placeholder="t.ex. IN01" autocapitalize="characters"></label>
      </div>
      <label class="field"><span>Avvikelse eller anteckning</span><input id="l-recv-note"></label>
      <label class="l-check-line"><input id="l-recv-close" type="checkbox"> Allt är mottaget, stäng partiet</label>
      <button type="submit" class="primary big">Ta emot</button>
    </form>
    <div class="l-row"><button type="button" class="secondary" data-closebatch="${p.id}">Stäng partiet</button></div>`
    }
    <details class="fold"><summary>Exemplar (${r.items.length})</summary>
      <div class="l-list">${r.items
        .map((i) => `<div class="l-item"><span><b>${esc(i.id)}</b> ${esc(i.location ?? "utan plats")} · ${kr(i.cost_ore)} · ${STATUS[i.status] ?? i.status}</span>${["i_lager", "saknas"].includes(i.status) && !i.reserved_order ? `<button type="button" class="link" data-void="${esc(i.id)}">Rätta bort</button>` : ""}</div>`)
        .join("")}</div>
    </details>
  </div>`;
}

async function submitReceive(ev) {
  ev.preventDefault();
  const form = ev.target;
  const id = Number($("l-batch-card").dataset.id);
  const body = { purchase_id: id, receipt_id: form.dataset.receipt, count: Number($("l-recv-count").value), location: $("l-recv-loc").value.trim().toUpperCase() || null, note: $("l-recv-note").value.trim() || null, close: $("l-recv-close").checked };
  const r = await run(() => inv("receive", body), "Tar emot…");
  if (!r) return;
  await openBatch(id);
  loadBatches();
  const dev = r.deviation ? ` · avvikelse ${r.deviation > 0 ? "+" : ""}${r.deviation} mot väntat` : "";
  const sold = r.affected_sold?.length ? ` · ${r.affected_sold.length} redan sålda fick ny kostnad` : "";
  const ids = Array.isArray(r.created) ? r.created : [];
  const range = ids.length ? ` (${ids[0]}${ids.length > 1 ? `–${ids[ids.length - 1]}` : ""})` : "";
  status(`✓ ${r.batch_code}: ${ids.length} nya exemplar${range} · kostnad ${kr(r.cost_total_ore)}${r.preliminary ? " (preliminär)" : ""}${dev}${sold}${r.repeated ? " · redan mottaget" : ""}`);
}

async function voidItem(itemId) {
  const reason = prompt(`Varför ska ${itemId} bort? (t.ex. räknade fel, trasig)`);
  if (!reason) return;
  const r = await run(() => inv("void_item", { item_id: itemId, reason }));
  if (!r) return;
  await openBatch(Number($("l-batch-card").dataset.id));
  status(`✓ ${itemId} rättad bort, kostnaden fördelades om${r.affected_sold?.length ? ` (${r.affected_sold.length} sålda påverkas)` : ""}`);
}

// ---------- startlager från appens annonser ----------
async function previewAppAds() {
  const r = await run(() => inv("import_app_ads"), "Jämför med dina annonser på Tradera…");
  if (!r) return;
  state.appAds = r.rows;
  const label = { ny: "Hämtas och kopplas", osäker: "Osäkra (hoppas över)", såld: "Sålda (hoppas över)", finns: "Finns redan i lagret" };
  const n = r.counts.ny ?? 0;
  $("l-ads").innerHTML = `<div class="home-card">
    ${r.own_seller ? "" : `<p class="hint">⚠️ Ditt Tradera-konto är inte valt i Inköp, så ProLister-annonser kan inte matchas.</p>`}
    <p class="small">${Object.entries(label).map(([k, t]) => `${t}: <b>${r.counts[k] ?? 0}</b>`).join("<br>")}</p>
    ${Object.keys(label)
      .filter((k) => r.rows.some((x) => x.status === k))
      .map((k) => `<details class="fold"><summary>${label[k]} (${r.counts[k]})</summary><ul class="small">${r.rows.filter((x) => x.status === k).slice(0, 300).map((x) => `<li>${esc(x.title)} · <span class="muted">${esc(x.reason)}</span></li>`).join("")}</ul></details>`)
      .join("")}
    ${r.counts.osäker ? `<label class="l-check-line"><input id="l-ads-unsure" type="checkbox"> Skapa exemplar även för de osäkra (utan annonskoppling)</label>` : ""}
    <button id="l-ads-apply" type="button" class="primary big" ${n || r.counts.osäker ? "" : "disabled"}>Hämta ${n} annonser</button>
  </div>`;
}

async function applyAppAds() {
  const unsure = Boolean($("l-ads-unsure")?.checked);
  const ids = (state.appAds ?? []).filter((x) => x.status === "ny" || (unsure && x.status === "osäker")).map((x) => x.ad_id);
  if (!ids.length) return status("Inget att hämta");
  $("l-ads-apply").disabled = true;
  let created = 0;
  let linked = 0;
  const warnings = [];
  for (let i = 0; i < ids.length; i += 20) {
    status(`Hämtar ${Math.min(i + 20, ids.length)} av ${ids.length}…`);
    try {
      const r = await inv("import_app_ads", { dry_run: false, ad_ids: ids.slice(i, i + 20), include_uncertain: unsure });
      created += r.created;
      linked += r.linked;
      warnings.push(...(r.warnings ?? []));
    } catch (err) {
      status(`⚠️ Stannade efter ${created} exemplar: ${err.message}. Tryck Visa vad som hämtas och försök igen, inget blir dubbelt.`);
      return;
    }
  }
  $("l-ads").innerHTML = `<button id="l-ads-place" type="button" class="primary big">Ge exemplaren plats →</button>`;
  status(`✓ ${created} exemplar skapade, ${linked} kopplade till annonser${warnings.length ? ` · ⚠️ ${warnings.length} varningar` : ""}`);
}

// Övriga Tradera-annonser (skapade utanför appen) till Låda för låda.
async function importTradera() {
  const pre = await run(() => inv("import_tradera_listings"), "Räknar dina Tradera-annonser…");
  if (!pre) return;
  if (!pre.new_listings) {
    status(pre.without_items ? `${pre.without_items} annonser väntar redan nedan.` : "Alla dina aktiva Tradera-annonser har exemplar.");
    return loadBoxes();
  }
  if (!confirm(`${pre.new_listings} aktiva Tradera-annonser saknar exemplar. Lägga dem i Låda för låda?`)) return;
  const r = await run(() => inv("import_tradera_listings", { dry_run: false }), "Hämtar…");
  if (!r) return;
  status(`✓ ${r.added} annonser väntar nedan. Bekräfta antal och låda för var och en.`);
  loadBoxes();
}

// Vinteds dataexport → Låda för låda.
async function pickVintedFile(ev) {
  const files = [...(ev.target.files ?? [])];
  ev.target.value = "";
  try {
    for (const f of files) {
      const text = await f.text();
      const kind = vintedFileKind(text);
      if (kind === "listings") state.vinted = parseVintedExport(text);
      else if (kind === "orders") state.vintedSold = parseVintedOrders(text);
      else throw new Error(`${f.name} är varken Annonser eller Beställningar från Vinteds export`);
    }
  } catch (err) {
    return status(`⚠️ ${err.message}`);
  }
  if (!state.vinted) return status(`✓ ${state.vintedSold?.length ?? 0} sålda artiklar inlästa. Välj nu index.html med dina annonser.`);
  previewVinted(state.vintedOnlySchleich ?? true);
}

async function previewVinted(onlySchleich) {
  state.vintedOnlySchleich = onlySchleich;
  const list = onlySchleich ? state.vinted.filter(isSchleich) : state.vinted;
  const r = await run(() => inv("import_vinted_listings", { listings: list, sold: state.vintedSold }), "Jämför med lagret och försäljningarna…");
  if (!r) return;
  state.vintedPick = list;
  const label = { ny: "Läggs i Låda för låda", såld: "Sålda (hoppas över)", finns: "Finns redan", fel: "Fel" };
  const n = r.counts.ny ?? 0;
  $("l-vinted").innerHTML = `<div class="home-card">
    <p class="small">${state.vinted.length} annonser i filen, varav ${state.vinted.filter(isSchleich).length} Schleich.</p>
    <label class="l-check-line"><input id="l-vinted-schleich" type="checkbox" ${onlySchleich ? "checked" : ""}> Bara Schleich</label>
    <p class="small">${Object.entries(label).filter(([k]) => r.counts[k]).map(([k, t]) => `${t}: <b>${r.counts[k]}</b>`).join("<br>")}</p>
    ${Object.keys(label)
      .filter((k) => r.counts[k])
      .map((k) => `<details class="fold"><summary>${label[k]} (${r.counts[k]})</summary><ul class="small">${r.rows.filter((x) => x.status === k).slice(0, 300).map((x) => `<li>${esc(x.title)} · ${kr(x.price_ore)} · <span class="muted">${esc(x.reason)}</span></li>`).join("")}</ul></details>`)
      .join("")}
    <p class="hint">${state.vintedSold ? `Sålda stäms av mot ${state.vintedSold.length} sålda artiklar i Vinteds beställningar.` : "Välj också index.html med Beställningar, så hittas sålda säkrare. Nu används Vinted-försäljningarna i Verksamheten."} Ser du något sålt bland de nya, hoppa över det i Låda för låda.</p>
    <button id="l-vinted-apply" type="button" class="primary big" ${n ? "" : "disabled"}>Lägg ${n} i Låda för låda</button>
  </div>`;
}

// Bilder ur Vinteds zip-fil till exemplar som saknar bild. Zip-filen läses i telefonen;
// bara första bilden för de annonserna laddas upp, nedskalad till högst 1200 px.
async function shrinkImage(blob) {
  const bitmap = await createImageBitmap(blob);
  const scale = Math.min(1, 1200 / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(bitmap.width * scale);
  canvas.height = Math.round(bitmap.height * scale);
  canvas.getContext("2d").drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close?.();
  return canvas.toDataURL("image/jpeg", 0.85);
}

// Förloppet visas under knappen (statusraden högst upp syns inte så långt ned i Import).
function zipProgress(text, done = null, total = null, boxId = "l-vinted-img") {
  const box = $(boxId);
  box.hidden = false;
  box.innerHTML = `<p class="small">${esc(text)}</p>${total ? `<progress max="${total}" value="${done}" style="width:100%"></progress>` : ""}`;
}

async function pickVintedZip(ev) {
  const file = ev.target.files?.[0];
  ev.target.value = "";
  if (!file || state.zipBusy) return;
  state.zipBusy = true;
  $("l-vinted-zip-btn").classList.add("disabled");
  try {
    await uploadVintedPhotos(file);
  } catch (err) {
    zipProgress(`⚠️ ${err.message}`);
  } finally {
    state.zipBusy = false;
    $("l-vinted-zip-btn").classList.remove("disabled");
  }
}

async function uploadVintedPhotos(file) {
  zipProgress("Kollar vilka exemplar som saknar bild…");
  const t = await inv("vinted_image_targets");
  if (!t.external_ids?.length) return zipProgress("✓ Alla exemplar från Vinted har redan bild");
  zipProgress(`Läser zip-filen (${Math.round(file.size / 1e6)} MB)…`);
  const photos = [...vintedPhotos(await zipEntries(file), t.external_ids)];
  if (!photos.length) return zipProgress(`Hittade inga annonsbilder i ${file.name}. Välj hela zip-filen du fick från Vinted.`);
  let annonser = 0;
  let items = 0;
  let failed = 0;
  let handled = 0;
  let lastError = "";
  let stop = false;
  let next = 0;
  const show = () => zipProgress(`Laddar upp bilder: ${handled} av ${photos.length} klara${items ? `, ${items} exemplar har fått bild` : ""}. Låt appen vara öppen.`, handled, photos.length);
  show();
  // Tre bilder åt gången: snabbare, men inte så många att telefonen eller spärrarna tar stryk.
  const worker = async () => {
    while (!stop && next < photos.length) {
      const [id, entry] = photos[next++];
      try {
        const image = await shrinkImage(await readEntry(file, entry, "image/jpeg"));
        const r = await inv("vinted_image", { external_id: id, image });
        if (r.updated) (annonser += 1), (items += r.updated);
      } catch (err) {
        failed += 1;
        lastError = err.message;
        if (/gräns|full/i.test(err.message)) stop = true;
      }
      handled += 1;
      show();
    }
  };
  await Promise.all([worker(), worker(), worker()]);
  const missing = t.external_ids.length - photos.length;
  const text = `✓ Klart: ${items} exemplar fick bild (${annonser} annonser).${missing > 0 ? ` ${missing} annonser saknade bild i filen.` : ""}${failed ? ` ⚠️ ${failed} misslyckades (${lastError}). Kör igen så tas bara de som saknas.` : ""}`;
  zipProgress(text);
  status(text);
}

// Tradera-exemplar utan bild: workern hämtar första bilden ur annonsen och kopierar den.
async function traderaPhotos() {
  if (state.tradImgBusy) return;
  state.tradImgBusy = true;
  const btn = $("l-trad-img");
  btn.disabled = true;
  const box = "l-trad-img-box";
  try {
    zipProgress("Kollar vilka exemplar som saknar bild…", null, null, box);
    const t = await inv("tradera_image_targets");
    const ids = t.external_ids ?? [];
    if (!ids.length) return zipProgress("✓ Alla exemplar från Tradera har redan bild", null, null, box);
    let items = 0;
    let annonser = 0;
    let noImage = 0;
    let failed = 0;
    let lastError = "";
    let handled = 0;
    let next = 0;
    let stop = false;
    const show = () => zipProgress(`Hämtar bilder från Tradera: ${handled} av ${ids.length} klara${items ? `, ${items} exemplar har fått bild` : ""}. Låt appen vara öppen.`, handled, ids.length, box);
    show();
    const worker = async () => {
      while (!stop && next < ids.length) {
        const id = ids[next++];
        try {
          const r = await inv("tradera_image", { external_id: id });
          if (r.updated) (annonser += 1), (items += r.updated);
          if (r.no_image) noImage += 1;
        } catch (err) {
          failed += 1;
          lastError = err.message;
          if (/gräns|full/i.test(err.message)) stop = true;
        }
        handled += 1;
        show();
      }
    };
    await Promise.all([worker(), worker(), worker()]);
    const text = `✓ Klart: ${items} exemplar fick bild (${annonser} annonser).${noImage ? ` ${noImage} annonser hade ingen bild.` : ""}${failed ? ` ⚠️ ${failed} gick inte att hämta (${lastError}). Kör igen så tas bara de som saknas.` : ""}`;
    zipProgress(text, null, null, box);
    status(text);
  } catch (err) {
    zipProgress(`⚠️ ${err.message}`, null, null, box);
  } finally {
    state.tradImgBusy = false;
    btn.disabled = false;
  }
}

async function applyVinted() {
  const r = await run(() => inv("import_vinted_listings", { listings: state.vintedPick, sold: state.vintedSold, dry_run: false }));
  if (!r) return;
  $("l-vinted").innerHTML = "";
  status(`✓ ${r.added} Vinted-annonser väntar i Låda för låda nedan`);
  loadBoxes();
}

// ---------- import ----------
async function loadImport() {
  loadBoxes();
  const r = await run(() => inv("import_runs"), null);
  if (!r) return;
  $("l-runs").innerHTML =
    r.runs
      .map((x) => `<div class="l-item"><span>#${x.id} ${esc(x.file_name)} · ${esc(sthlm(x.created_at))}${x.undone_at ? " · ångrad" : ""}<br><span class="muted small">${Object.entries(x.summary).map(([k, n]) => `${k} ${n}`).join(", ")}</span></span>${x.undone_at ? "" : `<button type="button" class="link" data-undo="${x.id}">Ångra</button>`}</div>`)
      .join("") + (r.review.length ? `<p class="small"><b>Att granska (${r.review.length}):</b></p><ul class="small">${r.review.map((v) => `<li>${esc(v.sheet)} rad ${esc(v.row_ref)}: ${esc(v.reason)}</li>`).join("")}</ul>` : "") || `<p class="hint">Inga importer än.</p>`;
}

async function pickImportFile(ev) {
  const file = ev.target.files?.[0];
  ev.target.value = "";
  if (!file) return;
  status("Läser filen…");
  let sheets;
  try {
    sheets = await readXlsx(await file.arrayBuffer());
  } catch (err) {
    return status(`⚠️ Kunde inte läsa filen: ${err.message}`);
  }
  const r = await run(() => inv("import_preview", { sheets }), "Jämför med lagret…");
  if (!r) return;
  state.preview = { sheets, file_name: file.name };
  const groups = ["ny", "matchad", "osäker", "fel"];
  $("l-import-preview").innerHTML = `<div class="home-card">
    <p><b>${esc(file.name)}</b>${r.already_imported ? ` · redan importerad ${esc(sthlmDay(r.already_imported.at))}` : ""}</p>
    <p class="small">${groups.map((g) => `${g}: <b>${r.counts[g] ?? 0}</b>`).join(" · ")}</p>
    ${groups
      .filter((g) => g !== "ny" && r.rows.some((x) => x.status === g))
      .map((g) => `<details class="fold"><summary>${g} (${r.rows.filter((x) => x.status === g).length})</summary><ul class="small">${r.rows.filter((x) => x.status === g).slice(0, 200).map((x) => `<li>${esc(x.sheet)} rad ${esc(x.row ?? "")}: ${esc(x.title ?? x.key ?? "")} · ${esc(x.reason)}</li>`).join("")}</ul></details>`)
      .join("")}
    <button id="l-import-apply" type="button" class="primary big" ${r.already_imported ? "disabled" : ""}>Importera</button>
  </div>`;
}

async function applyImport() {
  if (!state.preview) return;
  const r = await run(() => inv("import_apply", state.preview), "Importerar…");
  if (!r) return;
  state.preview = null;
  $("l-import-preview").innerHTML = "";
  status(r.repeated ? "Filen var redan importerad, inget nytt skapades." : `✓ Import #${r.run_id}: ${r.created.listings} annonser, ${r.created.orders} order${r.review ? `, ${r.review} rader att granska` : ""}`);
  loadImport();
}

async function loadBoxes() {
  const r = await run(() => inv("import_boxes", { q: $("l-boxes-q").value.trim() || undefined }), null);
  if (!r) return;
  state.boxes = r.listings.map((l) => l.id);
  $("l-boxes").innerHTML =
    (r.listings.length > 1 ? `<button id="l-boxes-all" type="button" class="secondary big">Lägg in alla ${r.listings.length} utan låda (1 st per annons)</button>` : "") +
    r.listings
      .slice(0, 300)
      .map((l) => `<div class="home-card" data-box="${l.id}"><b>${esc(l.title ?? l.external_id)}</b><br><span class="muted small">${esc(l.channel)} ${esc(l.external_id)} · ${kr(l.price_ore)}</span>
        <div class="l-row"><input data-bcount type="number" inputmode="numeric" min="1" max="50" value="1" aria-label="Antal exemplar"><input data-bloc placeholder="Låda (valfri)" autocapitalize="characters" aria-label="Låda (valfri)"><button type="button" class="primary" data-bsave="${l.id}">Bekräfta</button></div></div>`)
      .join("") || `<p class="hint">Alla aktiva annonser har exemplar.</p>`;
}

async function confirmBox(id) {
  const card = document.querySelector(`[data-box="${id}"]`);
  const location = card.querySelector("[data-bloc]").value.trim().toUpperCase() || null;
  const r = await run(() => inv("import_create_items", { listing_id: id, count: Number(card.querySelector("[data-bcount]").value) || 1, location }));
  if (!r) return;
  loadBoxes();
  status(`✓ ${Array.isArray(r.created) ? r.created.length : r.created} exemplar skapade ${location ? `i ${location}` : "utan låda"}${r.warnings?.length ? ` · ⚠️ ${r.warnings.join(" · ")}` : ""}`);
}

// Alla på en gång, ett exemplar per annons och utan låda. Platsen ges senare under
// Lager → Saknar plats. Högst 50 annonser per anrop.
async function confirmAllBoxes() {
  const ids = [...(state.boxes ?? [])];
  if (!ids.length || !confirm(`Lägga in ${ids.length} annonser med 1 exemplar var och utan låda? Annonser med flera figurer kan du rätta efteråt.`)) return;
  let done = 0;
  for (let i = 0; i < ids.length; i += 50) {
    status(`Lägger in ${Math.min(i + 50, ids.length)} av ${ids.length}…`);
    try {
      const r = await inv("import_create_all", { listing_ids: ids.slice(i, i + 50) });
      if (!r.repeated) done += r.created;
    } catch (err) {
      status(`⚠️ Stannade efter ${done} av ${ids.length}: ${err.message}. Tryck igen, inget blir dubbelt.`);
      return loadBoxes();
    }
  }
  await loadBoxes();
  $("l-boxes").insertAdjacentHTML("afterbegin", `<button id="l-ads-place" type="button" class="primary big">Ge exemplaren plats →</button>`);
  status(`✓ ${done} exemplar skapade utan låda och kopplade till sina annonser`);
}

// ---------- kopplingar ----------
export function setupLager(deps) {
  api = deps.marketApi;
  showView = deps.show;
  $("l-tabs").addEventListener("click", (e) => {
    const b = e.target.closest("[data-panel]");
    if (b) setPanel(b.dataset.panel);
  });
  $("h-lager").addEventListener("click", (e) => {
    const go = e.target.closest("[data-go]")?.dataset.go ?? "items";
    const [panel, filter] = go.split(":");
    openLager(panel, { filter: filter ?? (panel === "items" ? "" : undefined) });
  });
  $("h-go-lager").addEventListener("click", () => openLager());
  $("l-q").addEventListener("input", () => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(loadItems, 300);
  });
  $("l-filter").addEventListener("change", loadItems);
  $("l-items").addEventListener("change", (e) => {
    if (e.target.dataset.photo) return takePhoto(e.target);
    const id = e.target.dataset.sel;
    if (!id) return;
    if (e.target.checked) state.selected.add(id);
    else state.selected.delete(id);
    renderSelection();
  });
  $("l-items").addEventListener("click", (e) => {
    const t = e.target.closest("[data-open],[data-save],[data-hist],[data-retok],[data-retno]");
    if (!t) return;
    if (t.dataset.open) openItem(t.dataset.open);
    else if (t.dataset.save) saveItem(t.dataset.save);
    else if (t.dataset.hist) showHistory(t.dataset.hist);
    else if (t.dataset.retok) {
      const loc = t.closest(".l-detail").querySelector("[data-retloc]").value.trim().toUpperCase();
      run(() => inv("return_check", { item_id: t.dataset.retok, ok: true, location: loc })).then((r) => r && (status(`✓ ${t.dataset.retok} godkänd och säljbar i ${loc}`), loadItems()));
    } else if (t.dataset.retno) {
      const reason = prompt("Vad är fel?");
      if (reason) run(() => inv("return_check", { item_id: t.dataset.retno, ok: false, reason })).then((r) => r && (status(`${t.dataset.retno} underkänd`), loadItems()));
    }
  });
  $("l-move").addEventListener("click", moveSelected);
  $("l-link-open").addEventListener("click", () => ($("l-link-form").hidden = !$("l-link-form").hidden));
  $("l-link-form").addEventListener("submit", linkSelected);
  $("l-labels").addEventListener("click", printLabels);
  $("l-clear").addEventListener("click", () => {
    state.selected.clear();
    renderItems();
  });

  $("l-count-load").addEventListener("click", loadCount);
  $("l-count-body").addEventListener("change", (e) => e.target.dataset.found && toggleFound(e.target.dataset.found, e.target.checked));
  $("l-count-body").addEventListener("click", (e) => e.target.dataset.unfound && toggleFound(e.target.dataset.unfound, false));
  $("l-count-add-btn").addEventListener("click", () => {
    const id = $("l-count-add").value.trim().toUpperCase();
    if (!id) return;
    if (!readDraft()) return status("Hämta en plats först");
    $("l-count-add").value = "";
    toggleFound(id, true);
  });
  $("l-count-preview").addEventListener("click", () => previewCount(false));
  $("l-count-save").addEventListener("click", () => previewCount(true));
  $("l-count-reset").addEventListener("click", () => {
    if (!confirm("Rensa utkastet för inventeringen?")) return;
    writeDraft(null);
    renderCount(null);
  });

  $("l-sale-add-line").addEventListener("click", saleLine);
  $("l-sale-lines").addEventListener("click", (e) => e.target.dataset.rmline != null && e.target.closest(".l-saleline").remove());
  $("l-sale-form").addEventListener("submit", submitSale);
  $("l-orders").addEventListener("click", (e) => {
    const b = e.target.closest("[data-order]");
    if (b) openOrder(Number(b.dataset.order));
  });
  $("l-order").addEventListener("change", (e) => {
    const id = Number($("l-order-card")?.dataset.id);
    if (e.target.dataset.pick) inv("pick", { order_id: id, item_id: e.target.dataset.pick, picked: e.target.checked }).catch((err) => status(`⚠️ ${err.message}`));
  });
  $("l-order").addEventListener("click", async (e) => {
    const id = Number($("l-order-card")?.dataset.id);
    const t = e.target;
    if (t.dataset.ost) orderAction(id, t.dataset.ost);
    else if (t.dataset.oret != null) {
      if (!confirm("Registrera att returen kommit tillbaka? Exemplaren måste kontrolleras innan de kan säljas igen.")) return;
      const r = await run(() => inv("return", { order_id: id }));
      if (r) status(`✓ ${r.returned} exemplar väntar på kontroll (filter Retur under Lager)`);
    } else if (t.dataset.orefund != null) {
      const amount = prompt("Återbetalt belopp i kr");
      if (!amount) return;
      const r = await run(() => inv("refund", { order_id: id, amount: Number(amount.replace(",", ".")), ref: newRef("ref") }));
      if (r) renderOrder(r);
    }
  });

  $("l-tasks").addEventListener("click", async (e) => {
    const t = e.target.closest("[data-task]");
    if (!t) return;
    if (t.dataset.confirm && !confirm("Har du tagit bort annonsen hos kanalen?")) return;
    if (await run(() => inv("task_done", { id: Number(t.dataset.task), confirmed: Boolean(t.dataset.confirm) }))) loadTasks();
  });

  $("l-new-form").addEventListener("submit", saveNewPurchase);
  $("l-batches").addEventListener("click", (e) => {
    const b = e.target.closest("[data-batch]");
    if (b) openBatch(Number(b.dataset.batch));
  });
  $("l-batch").addEventListener("submit", (e) => e.target.id === "l-recv" && submitReceive(e));
  $("l-batch").addEventListener("click", async (e) => {
    if (e.target.dataset.void) voidItem(e.target.dataset.void);
    if (e.target.dataset.closebatch) {
      if (!confirm("Stänga partiet? Kostnaden räknas då som slutlig.")) return;
      const id = Number(e.target.dataset.closebatch);
      if (await run(() => inv("close_batch", { purchase_id: id }))) openBatch(id);
    }
  });

  $("l-ads-preview").addEventListener("click", previewAppAds);
  $("l-trad").addEventListener("click", importTradera);
  $("l-ads").addEventListener("click", (e) => {
    if (e.target.id === "l-ads-apply") applyAppAds();
    if (e.target.id === "l-ads-place") openLager("items", { filter: "saknar_plats" });
  });
  $("l-vinted-file").addEventListener("change", pickVintedFile);
  $("l-vinted-zip").addEventListener("change", pickVintedZip);
  $("l-trad-img").addEventListener("click", traderaPhotos);
  $("l-trad-sync").addEventListener("click", syncTraderaSales);
  $("l-vinted").addEventListener("change", (e) => e.target.id === "l-vinted-schleich" && previewVinted(e.target.checked));
  $("l-vinted").addEventListener("click", (e) => e.target.id === "l-vinted-apply" && applyVinted());
  $("l-import-file").addEventListener("change", pickImportFile);
  $("l-import-preview").addEventListener("click", (e) => e.target.id === "l-import-apply" && applyImport());
  $("l-boxes-q").addEventListener("input", () => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(loadBoxes, 300);
  });
  $("l-boxes").addEventListener("click", (e) => {
    if (e.target.dataset.bsave) confirmBox(Number(e.target.dataset.bsave));
    if (e.target.id === "l-boxes-all") confirmAllBoxes();
    if (e.target.id === "l-ads-place") openLager("items", { filter: "saknar_plats" });
  });
  $("l-runs").addEventListener("click", async (e) => {
    if (!e.target.dataset.undo || !confirm("Ångra importen? Bara det som inte använts sedan tas bort.")) return;
    const r = await run(() => inv("import_undo", { run_id: Number(e.target.dataset.undo) }));
    if (r) status(`✓ Ångrad${r.kept ? `, ${JSON.stringify(r.kept)} behölls eftersom de använts` : ""}`);
    loadImport();
  });
}
