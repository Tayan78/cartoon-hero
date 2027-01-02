// Lagret: exemplar med plats, inventering, order med reservation, uppgifter,
// partier och import. All logik som måste vara rätt (fördelning, reservation,
// idempotens) ligger i workern; här visas och samlas bara uppgifterna in.
import { isSchleich, parseVintedExport, parseVintedOrders, vintedFileKind } from "./vinted-export.js";
import { readXlsx } from "./xlsx.js";
import { readEntry, vintedPhotos, zipEntries } from "./zip-read.js";
import { loadPhotoBoxes, openBox, setupBoxPhoto } from "./boxphoto.js";
import { loadLarge, setupLarge } from "./large.js";
import { CATEGORIES, LARGE_CATS, PERSONS, categoryLabel } from "./categories.js";
import { pickPerson } from "./people.js";
import { leavePartier, openPartier, openParty, paintPhotoBack, setupPartier } from "./partier.js";
import { thumbUrl } from "./thumb.js";
import { ARROW, NO_IMG } from "./ui.js";

let api;
let campaignApi; // Tradera-åtgärder, /api/campaign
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

const state = { panel: "boxes", tab: "boxes", view: {}, selected: new Set(), items: [], enabled: null, saleRef: null, preview: null };

export function inv(op, body = {}) {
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
      status(`${r.error}${r.conflicts?.length ? `: ${r.conflicts.map((c) => `${c.item_id} ${c.reason}`).join(", ")}` : ""}`);
      return null;
    }
    if (busy && $("l-status").textContent === busy) status("");
    return r ?? {};
  } catch (err) {
    status(`${err.message}`);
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
// Ett nätfel är inte samma sak som att lagret saknas: svaret sparas bara när servern svarat.
export async function lagerEnabled() {
  state.enabled ??= Boolean((await inv("status")).enabled);
  return state.enabled;
}

export async function openLager(panel, opts = {}) {
  // Adressen eller bakåt: samma sida som historiken pekar på.
  if (opts.route) {
    state.routed = true;
    const h = history.state;
    if (h?.party) panel = "batches";
    else if (h?.panel) [panel, opts] = [h.panel, { ...h.opts, pop: true }];
  }
  showView("lager");
  $("l-off").hidden = true;
  let on = false;
  let error = null;
  try {
    on = await lagerEnabled();
  } catch (err) {
    error = err.message;
  }
  if (document.body.dataset.view !== "lager") return; // du hann gå vidare
  if (!on) {
    $("l-tabs").hidden = true;
    $("l-back").hidden = true;
    for (const p of document.querySelectorAll("#view-lager .l-panel")) p.hidden = true;
    $("l-off-text").textContent = error ?? "Lagret är inte aktiverat i databasen än.";
    $("l-off").hidden = false;
    $("l-retry").onclick = () => openLager(panel, opts);
    return;
  }
  setPanel(panel ?? state.tab, { ...opts, entry: true });
  // Hem eller Inköp → Ta emot: partiets sida, och mottagningen direkt.
  if (opts.batch) openParty(opts.batch, { receive: opts.receive });
}

// Fyra flikar. Allt annat är en egen sida med bakåt, och en egen post i historiken så att
// svepet bakåt leder rätt.
const TABS = ["boxes", "batches", "orders", "tasks"];
const TAB_NAME = { boxes: "Lådor", batches: "Partier", orders: "Order", tasks: "Reda ut" };
const SUB_KEYS = ["box", "filter", "q", "id"];
const isSub = (name) => !TABS.includes(name);

function remember(name, opts) {
  const own = Object.fromEntries(SUB_KEYS.filter((k) => opts[k] != null).map((k) => [k, opts[k]]));
  const sub = isSub(name);
  const now = history.state;
  // Öppnas sidan från Hem ligger Hem under i historiken, annars lagersidan du stod på.
  const replace = !sub || opts.entry;
  const next = { view: "lager", ...(sub ? { panel: name, opts: own, pushed: !opts.entry } : {}) };
  if (!sub && !now?.panel) return;
  try {
    history[replace ? "replaceState" : "pushState"](next, "", "#lager");
  } catch {}
}

function setPanel(name, opts = {}) {
  const sub = isSub(name);
  // Fotosidan som öppnas från ett parti har partiets egen historik (partier.js).
  const fromParty = name === "photo" && history.state?.party?.page === "photo";
  if (name === "items" && state.panel !== "items" && !opts.pop) state.itemsTop = 0;
  if (state.panel === "items") state.itemsTop = window.scrollY;
  if (!opts.pop && !fromParty && !(name === "batches" && opts.quiet)) remember(name, opts);
  state.panel = name;
  state.view = { box: opts.box ?? null, filter: opts.filter ?? "", q: opts.q ?? "", id: opts.id ?? null };
  if (!sub) state.tab = name;
  for (const b of document.querySelectorAll("#l-tabs .chip")) {
    b.classList.toggle("on", b.dataset.panel === name);
    b.setAttribute("aria-selected", String(b.dataset.panel === name));
  }
  for (const p of document.querySelectorAll("#view-lager .l-panel")) p.hidden = p.id !== `l-panel-${name}`;
  $("l-tabs").hidden = false;
  if (!opts.keepStatus) status("");
  // Partier ligger på egna sidor: flikraden visas igen när du går någon annanstans.
  if (name !== "batches") leavePartier();
  paintPhotoBack(name === "photo" && fromParty);
  if (name === "batches" && opts.quiet) return ($("l-back").hidden = true);
  $("view-lager").classList.toggle("l-sub", sub);
  $("l-back").hidden = !sub || fromParty;
  $("l-back-text").textContent = opts.back ?? (name === "item" || (name !== "items" && opts.box) ? (opts.box ? `Låda ${opts.box}` : "Figurer") : TAB_NAME[state.tab]);
  if (!(name === "items" && opts.pop)) window.scrollTo(0, 0);
  if (name === "photo") return opts.box ? openBox(opts.box, { start: opts.start }) : loadPhotoBoxes();
  if (name === "orders" && opts.order) return loadOrders().then(() => setPanel("order", { id: opts.order }));
  if (name === "order") return openOrder(opts.id);
  if (name === "item") return openItem(opts.id);
  if (name === "items") return showItems(opts);
  if (name === "solve") return openSolve(opts.id);
  ({ boxes: loadBoxList, count: () => restoreCount(opts.box), orders: loadOrders, tasks: loadTasks, batches: openPartier, large: loadLarge, parts: loadParts, import: loadImport })[name]?.();
}

// Ett steg upp: samma väg som svepet när sidan öppnades härifrån. text: besked som följer med.
function upOne(text) {
  state.keep = typeof text === "string" ? text : null;
  if (history.state?.panel && history.state.pushed) return history.back();
  setPanel(state.tab);
  if (state.keep) status(state.keep);
  state.keep = null;
}

// Bakåt i webbläsaren eller med svep. Partiernas egna sidor sköts i partier.js.
function onPop(e) {
  // Kom du från en annan vy har app.js redan öppnat rätt sida.
  if (state.routed) return (state.routed = false);
  if (location.hash !== "#lager" || e.state?.party || !state.enabled) return;
  if (e.state?.panel) setPanel(e.state.panel, { ...e.state.opts, pop: true });
  else if (isSub(state.panel)) setPanel(state.tab, { pop: true });
  if (state.keep) status(state.keep);
  state.keep = null;
}

// ---------- lådorna ----------
const boxTag = (code, size = "") => (code ? `<span class="box${size}">${esc(code)}</span>` : `<span class="box none${size}">–</span>`);
const figs = (n) => `${n} ${n === 1 ? "figur" : "figurer"}`;

async function loadBoxList() {
  if (!$("l-boxes2").children.length) $("l-boxes2").innerHTML = `<p class="hint">Hämtar lådorna…</p>`;
  const [r, ph, dash] = await Promise.all([run(() => inv("locations"), null), inv("photo_boxes").catch(() => null), inv("dashboard", { brief: true }).catch(() => null)]);
  if (dash) paintCounts({ orders: dash.to_pack, tasks: dash.tasks });
  if (!r?.locations) return $("l-boxes2").querySelector(".hint")?.replaceWith("");
  const left = new Map((ph?.boxes ?? []).map((b) => [b.location, b.left]));
  const rows = r.locations.filter((l) => l.items);
  rows.sort((a, b) => a.code.localeCompare(b.code, "sv", { numeric: true }));
  $("l-boxes2").innerHTML =
    rows.length || r.no_location
      ? `<div class="card-list">${rows
          .map((l) => `<button type="button" class="pa-row" data-box="${esc(l.code)}">${boxTag(l.code)}<span class="pa-main"><b>${figs(l.items)}</b>${left.get(l.code) ? `<span class="muted">${left.get(l.code)} att fota</span>` : ""}</span>${ARROW}</button>`)
          .join("")}${r.no_location ? `<button type="button" class="pa-row" data-filter="saknar_plats">${boxTag(null)}<span class="pa-main"><b>Utan låda</b><span class="muted">${figs(r.no_location)}</span></span>${ARROW}</button>` : ""}</div>`
      : `<p class="hint">Inga figurer i lagret än. Ta emot ett parti under Partier.</p>`;
  const sum = [...left.values()].reduce((a, b) => a + b, 0);
  $("l-photo-note").textContent = sum ? `${sum} kvar i ${left.size} ${left.size === 1 ? "låda" : "lådor"}` : "";
}

const paintCounts = ({ orders, tasks }) => {
  if (orders != null) $("l-n-orders").textContent = orders || "";
  if (tasks != null) $("l-n-tasks").textContent = tasks || "";
};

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

// ---------- reservdelar, påsar och utred ----------
// Åtgärds-ID per påse/beslut sparas tills servern svarat, så att ett omförsök efter
// nätfel aldrig registrerar samma sortering två gånger.
const pendingRef = (k) => {
  try {
    const all = JSON.parse(localStorage.getItem("lager_pending_refs") || "{}");
    if (!all[k]) {
      all[k] = newRef(k.split(":")[0]);
      localStorage.setItem("lager_pending_refs", JSON.stringify(all));
    }
    return all[k];
  } catch {
    return newRef("REF");
  }
};
const clearRef = (k) => {
  try {
    const all = JSON.parse(localStorage.getItem("lager_pending_refs") || "{}");
    delete all[k];
    localStorage.setItem("lager_pending_refs", JSON.stringify(all));
  } catch {}
};
const GROUP_LABEL = { premium: "Premium", standard: "Standard", tillbehor: "Tillbehör", del: "Reservdel", kassation: "Kassation" };

async function loadParts() {
  const r = await run(() => inv("parts", { q: $("l-parts-q").value.trim() || undefined }), null);
  if (!r) return;
  const articles = [...new Set(r.parts.map((p) => p.name))];
  $("l-utred").innerHTML = r.utred.length
    ? `<h3>Att utreda</h3>${r.utred
        .map(
          (u) => `<div class="home-card" data-upid="${u.purchase_id}"><div class="hc-head"><b>${esc(u.batch_code ?? "")} · ${u.qty} st</b><span class="muted small">${esc(u.title ?? "")}</span></div>
      <div class="l-row"><select data-uto>${Object.entries(GROUP_LABEL).map(([k, v]) => `<option value="${k}">${v}</option>`).join("")}</select><input data-uart placeholder="Del (om reservdel)" list="l-art"><input data-uloc placeholder="Plats" autocapitalize="characters" size="6"></div>
      <button type="button" class="secondary" data-resolve="${u.purchase_id}">Bedöm 1 st</button></div>`,
        )
        .join("")}`
    : "";
  const open = r.bags.filter((b) => b.status === "oräknad");
  const done = r.bags.filter((b) => b.status !== "oräknad");
  $("l-bags").innerHTML = `<datalist id="l-art">${articles.map((a) => `<option value="${esc(a)}">`).join("")}</datalist>
    ${open.length ? `<h3>Oräknade påsar (${open.length})</h3>` : ""}
    ${open
      .map(
        (b) => `<div class="home-card" data-bag="${esc(b.id)}"><div class="hc-head"><b>${esc(b.id)}</b><span class="muted small">${esc(b.location ?? "utan plats")} · ${esc(b.title ?? "")}</span></div>
      <div class="l-row"><input data-bart placeholder="Vad sorterade du fram?" list="l-art"><input data-bqty type="number" inputmode="numeric" min="1" placeholder="Antal" size="5"><input data-bloc placeholder="Plats" autocapitalize="characters" size="6"></div>
      <div class="l-row"><button type="button" class="primary" data-bsort="${esc(b.id)}">Lägg till i saldot</button><button type="button" class="secondary" data-bempty="${esc(b.id)}">Påsen är tom</button><button type="button" class="link" data-bsold="${esc(b.id)}">Hela påsen såld</button></div></div>`,
      )
      .join("")}
    ${done.length ? `<details class="fold"><summary>Tömda och sålda påsar (${done.length})</summary><ul class="small">${done.map((b) => `<li>${esc(b.id)} · ${esc(b.status)}</li>`).join("")}</ul></details>` : ""}`;
  $("l-parts").innerHTML = r.parts.length
    ? `<h3>Saldo</h3><div class="l-list">${r.parts
        .map((p) => `<div class="l-item"><span><b>${p.qty} ${esc(p.name)}</b>${p.condition ? ` · ${esc(p.condition)}` : ""}<br><span class="muted small">${esc(p.location ?? "utan plats")} · ${p.origins.map((o) => `${esc(o.short_code ?? "?")}: ${o.qty}`).join(", ")}</span></span></div>`)
        .join("")}</div>`
    : `<p class="hint">Inga räknade reservdelar${$("l-parts-q").value ? " som matchar" : " än"}.</p>`;
}

async function bagAction(e) {
  const ds = e.target.dataset;
  const card = e.target.closest("[data-bag], [data-upid]");
  if (ds.bsort) {
    const article = card.querySelector("[data-bart]").value.trim();
    const qty = Number(card.querySelector("[data-bqty]").value);
    if (!article || !(qty > 0)) return status("Skriv vad det är och hur många.");
    const k = `SORT:${ds.bsort}:${article}:${qty}`;
    const r = await run(() => inv("bag_sort", { bag_id: ds.bsort, ref: pendingRef(k), lines: [{ article, qty, location: card.querySelector("[data-bloc]").value.trim() || undefined }] }));
    if (!r) return;
    clearRef(k);
    status(`✓ ${qty} ${article} från ${ds.bsort}${r.repeated ? " (redan registrerat)" : ""}`);
    return loadParts();
  }
  if (ds.bempty || ds.bsold) {
    const id = ds.bempty ?? ds.bsold;
    const to = ds.bempty ? "tom" : "såld";
    if (!confirm(to === "tom" ? `Är påsen ${id} tom?` : `Är hela restpåsen ${id} såld? Inget mer kan sorteras ur den.`)) return;
    if (await run(() => inv("bag_status", { bag_id: id, status: to }))) loadParts();
    return;
  }
  if (ds.resolve) {
    const to = card.querySelector("[data-uto]").value;
    const article = card.querySelector("[data-uart]").value.trim();
    if (to === "del" && !article) return status("Skriv vilken del det är.");
    const k = `UTRED:${ds.resolve}`;
    const r = await run(() => inv("resolve_utred", { purchase_id: Number(ds.resolve), ref: pendingRef(k), to, article: article || undefined, location: card.querySelector("[data-uloc]").value.trim() || undefined }));
    if (!r) return;
    clearRef(k);
    const cost = r.cost_before_ore != null && r.cost_after_ore != null && r.cost_before_ore !== r.cost_after_ore ? ` · kostnad per exemplar ${kr(r.cost_before_ore)} → ${kr(r.cost_after_ore)}` : "";
    const sold = r.affected_sold?.length ? ` · ${r.affected_sold.length} redan sålda fick ny kostnad (${r.affected_sold.map((a) => a.id).join(", ")})` : "";
    status(`✓ Bedömd som ${GROUP_LABEL[to]}${r.created?.length ? `: ${r.created.join(", ")}` : ""}${cost}${sold}`);
    return loadParts();
  }
}

// ---------- lagerlistan ----------
let searchTimer;
// Listan ritas i omgångar, så att hela lagret aldrig ligger i minnet på en gång.
const PAGE = 40;
let shown = PAGE;
const FILTER_NAME = { saknar_plats: "Utan låda", utgangna: "Lägg ut igen", utan_foto: "Utan foto", opublicerat: "Inte utlagda", saknas: "Saknas", retur: "Returer" };

// Sidan med figurer: en låda, ett urval eller allt.
function showItems(opts) {
  const key = JSON.stringify([opts.box ?? null, opts.filter ?? "", opts.q ?? ""]);
  $("l-items-h").textContent = opts.box ? `Låda ${opts.box}` : (FILTER_NAME[opts.filter] ?? "Alla figurer");
  $("l-box-go").hidden = !opts.box;
  // Tillbaka från en figur: samma lista på samma ställe.
  if (opts.pop && state.itemsKey === key) {
    renderItems();
    return window.scrollTo(0, state.itemsTop ?? 0);
  }
  state.itemsKey = key;
  state.selected.clear();
  state.items = [];
  $("l-filter").value = opts.filter ?? "";
  $("l-q").value = opts.q ?? "";
  $("l-relist").hidden = true;
  $("l-restart-out").hidden = true;
  $("l-count").textContent = "";
  $("l-items").innerHTML = `<p class="hint">Hämtar…</p>`;
  return loadItems();
}

async function loadItems() {
  const r = await run(() => inv("items", { q: $("l-q").value.trim() || undefined, filter: $("l-filter").value || undefined, location: state.view.box ?? undefined }), null);
  if (!r) return;
  state.items = r.items ?? [];
  shown = PAGE;
  $("l-count").textContent = `${figs(state.items.length)}${state.items.length >= 300 ? " (de första 300)" : ""}`;
  $("l-relist").hidden = $("l-filter").value !== "utgangna" || !state.items.length;
  renderItems();
}

// Välj modell på ett exemplar som redan finns i lagret. Lager-ID, grupp och kostnad är desamma.
function identify(item, done) {
  pickPerson({
    kind: PERSONS.includes(item.category) ? item.category : "ryttare",
    title: `Vem är ${item.id}?`,
    once: true,
    unknown: Boolean(item.person_id),
    count: (id) => (id && id === item.person_id ? 1 : 0),
    onPick: async (p) => {
      const r = await inv("set_category", { ids: [item.id], category: p?.kind ?? item.category, person_id: p?.id ?? null, person_name: p?.full ?? null });
      status(`✓ ${item.id}: ${p ? p.full : "oidentifierad"}`);
      done(r.items[0]);
    },
  });
}

// Det du känner igen figuren på först: namn, sort och låda. Lager-ID sist.
const itemName = (i) => i.person_name || i.title || categoryLabel(i.category) || GROUP_LABEL[i.grp] || "Figur";
function itemLine(i) {
  const name = itemName(i);
  const kind = categoryLabel(i.category);
  const bits = [i.person_name && i.title ? i.title : null, kind && kind !== name ? kind : null, i.model_number, i.condition, i.batch_code, i.id].filter(Boolean).map(esc).join(" · ");
  const flags = [
    i.reserved_order ? `<span class="pill wait">order ${i.reserved_order}</span>` : "",
    i.status !== "i_lager" ? `<span class="pill ${i.status === "saknas" ? "err" : "wait"}">${STATUS[i.status] ?? i.status}</span>` : "",
  ].join("");
  return `<span><b>${esc(name)}</b><span class="muted small">${bits}${i.channels ? ` · ${esc(i.channels)}` : ""}</span>${flags}</span>${state.view.box ? "" : boxTag(i.location, " s")}${ARROW}`;
}

function renderItems() {
  $("l-items").innerHTML =
    state.items
      .slice(0, shown)
      .map(
        (i) => `<div class="l-item" data-id="${esc(i.id)}">
      <label class="l-check"><input type="checkbox" data-sel="${esc(i.id)}" ${state.selected.has(i.id) ? "checked" : ""} aria-label="Markera ${esc(i.id)}"></label>
      ${i.image ? `<img class="l-thumb" src="${esc(thumbUrl(i.image))}" alt="" loading="lazy">` : NO_IMG}
      <button type="button" class="l-open" data-open="${esc(i.id)}">${itemLine(i)}</button>
    </div>`,
      )
      .join("") || `<p class="hint">Inga figurer här.</p>`;
  const left = state.items.length - shown;
  if (left > 0) $("l-items").insertAdjacentHTML("beforeend", `<button type="button" class="secondary big" data-more>Visa fler (${left} kvar)</button>`);
  renderSelection();
}

function renderSelection() {
  const n = state.selected.size;
  $("l-actions").hidden = !n;
  $("l-sel").textContent = `${n} ${n === 1 ? "markerad" : "markerade"}`;
  // Bland de utgångna är omstarten huvudknappen.
  const expired = $("l-filter").value === "utgangna";
  $("l-restart").hidden = !expired;
  $("l-move").className = expired ? "secondary" : "primary";
}

// Starta om utgångna annonser på Tradera: först pris och vilka som går, sedan din bekräftelse,
// sedan en annons i taget (lib/relist.js).
const RESTART_MAX = 25;
async function restartSelected() {
  const btn = $("l-restart");
  const ids = [...state.selected];
  if (ids.length > RESTART_MAX) return status(`Markera högst ${RESTART_MAX} åt gången`);
  btn.disabled = true;
  try {
    const plan = await run(() => campaignApi({ action: "relist_plan", item_ids: ids }), "Hämtar priser från Tradera…");
    if (!plan) return;
    const why = (s) => `${s.title || s.item_ids.join(", ")}: ${s.reason}`;
    if (!plan.ready.length) return showRestart([], plan.skipped.map(why));
    const n = plan.ready.length;
    const list = plan.ready.slice(0, 10).map((r) => `• ${r.title}, ${r.price != null ? `${r.price} kr` : "okänt pris"}`);
    if (n > 10) list.push(`• och ${n - 10} till`);
    const skip = plan.skipped.length ? `\n\n${plan.skipped.length} hoppas över.` : "";
    if (!confirm(`Starta om ${n} ${n === 1 ? "annons" : "annonser"} på Tradera?\n\n${list.join("\n")}${skip}\n\nDe läggs ut direkt med samma text, bilder och pris. Tradera kan ta ut en avgift.`)) return;
    const done = [];
    const notes = plan.skipped.map(why);
    for (const [i, r] of plan.ready.entries()) {
      status(`Startar om ${i + 1} av ${n}…`);
      let res;
      try {
        res = await campaignApi({ action: "relist", listing_id: r.listing_id, item_ids: r.item_ids });
      } catch (err) {
        res = { state: "osäker", reason: `${err.message}. Titta i Mina annonser innan du försöker igen`, stop: true };
      }
      if (res.state === "klar") done.push({ ...r, ...res });
      else if (res.state === "väntar") notes.push(`${r.title}: omstartad, men syns inte på Tradera än. Den kopplas till figuren i natt.`);
      else notes.push(`${r.title}: ${res.reason}`);
      if (res.stop) {
        if (i + 1 < n) notes.push(`Resten (${n - i - 1}) startades inte om.`);
        break;
      }
    }
    state.selected.clear();
    showRestart(done, notes);
    await loadItems();
  } finally {
    btn.disabled = false;
  }
}

function showRestart(done, notes) {
  status(done.length ? `✓ ${done.length} ${done.length === 1 ? "annons omstartad" : "annonser omstartade"}` : "Inget startades om");
  const box = $("l-restart-out");
  box.hidden = false;
  box.innerHTML = `<b>${done.length ? `Omstartade: ${done.length}` : "Inget klart"}</b><ul>${done.map((r) => `<li><a href="${esc(r.url)}" target="_blank" rel="noopener">${esc(r.title)}</a>${r.price != null ? `, ${r.price} kr` : ""}</li>`).join("")}${notes.map((t) => `<li>${esc(t)}</li>`).join("")}</ul>`;
  box.scrollIntoView({ block: "center" });
}

// Figurens egen sida.
async function openItem(id) {
  let i = state.items.find((x) => x.id === id);
  if (!i) {
    const r = await run(() => inv("items", { ids: [id] }), null);
    i = r?.items?.[0];
    if (!i) return ($("l-item").innerHTML = `<p class="hint">${r ? "Figuren finns inte i lagret längre." : "Figuren kunde inte hämtas."}</p>`);
    state.items.push(i);
  }
  paintItem(i);
}

function paintItem(i) {
  const id = i.id;
  $("l-item").innerHTML = `<div class="l-detail" id="l-d-${esc(id)}">
    <div class="pa-head"><div><h2 class="page-h">${esc(itemName(i))}</h2><p class="muted">${esc([id, i.batch_code].filter(Boolean).join(" · "))}</p></div>${boxTag(i.location)}</div>
    <div class="p-grid">
      <label class="field"><span>Modellnummer</span><input data-f="model_number" value="${esc(i.model_number ?? "")}" inputmode="numeric"></label>
      <label class="field"><span>Skick</span><input data-f="condition" value="${esc(i.condition ?? "")}"></label>
      <label class="field"><span>Namn</span><input data-f="title" value="${esc(i.title ?? "")}"></label>
      <label class="field"><span>Etikett</span><input data-f="label" value="${esc(i.label ?? "")}"></label>
    </div>
    ${
      LARGE_CATS[i.grp] || i.grp === "tillbehor"
        ? ""
        : `<div class="l-row"><label class="field"><span>Kategori</span><select data-setcat="${esc(id)}">${["", ...Object.keys(CATEGORIES).filter((c) => c !== "tillbehor")].map((c) => `<option value="${c}" ${(i.category ?? "") === c ? "selected" : ""}>${c ? categoryLabel(c) : "Ingen kategori"}</option>`).join("")}</select></label>${PERSONS.includes(i.category) ? `<button type="button" class="secondary" data-identify="${esc(id)}">${i.person_name ? `${esc(i.person_name)} · ändra` : "Identifiera"}</button>` : ""}</div>`
    }
    <div class="l-photo">
      ${i.image ? `<img class="l-photo-img" src="${esc(i.image)}" alt="Foto av ${esc(id)}">` : `<p class="muted small">Inget foto än.</p>`}
      <label class="secondary big l-file">${i.image ? "Ta nytt foto" : "Ta foto"}<input data-photo="${esc(id)}" type="file" accept="image/*" capture="environment" hidden></label>
    </div>
    <details class="fold"><summary class="small">Fotolänk</summary><label class="field"><span>Egen bildadress (ersätts av fotot ovan)</span><input data-f="image" type="url" value="${esc(i.image ?? "")}"></label></details>
    <p class="muted small">Kostade ${kr(i.cost_ore)}${i.cost_source === "preliminär" ? " (preliminär)" : i.cost_source === "okänd" ? " (ingående lager)" : ""} · status ${STATUS[i.status] ?? i.status}</p>
    ${["stall", "fordon"].includes(i.grp) ? `<p class="small">${i.grp === "stall" ? "Stall och byggnader" : "Fordon"} · genomgång under <b>Stall</b></p>` : ""}<div class="l-row" ${["stall", "fordon"].includes(i.grp) ? "hidden" : ""}><label class="field"><span>Grupp</span><select data-setgrp="${esc(id)}">${["", "premium", "standard", "tillbehor"].map((g) => `<option value="${g}" ${(i.grp ?? "") === g ? "selected" : ""} ${g ? "" : "disabled"}>${g ? GROUP_LABEL[g] : "Ingen grupp (äldre)"}</option>`).join("")}</select></label></div>
    <div class="l-row"><button type="button" class="primary" data-save="${esc(id)}">Spara</button><button type="button" class="secondary" data-hist="${esc(id)}">Historik</button>${i.status === "i_lager" && !i.active_listings ? `<button type="button" class="secondary" data-createad="${esc(id)}" data-pid="${i.purchase_id ?? ""}">Skapa annons</button>` : ""}${i.model_number ? `<button type="button" class="secondary" data-product="${esc(i.model_number)}">Produktkort</button>` : ""}</div>
    ${
      i.status === "retur"
        ? `<div class="l-row"><input data-retloc placeholder="Låda efter kontroll" autocapitalize="characters"><button type="button" class="primary" data-retok="${esc(id)}">Godkänn retur</button><button type="button" class="secondary" data-retno="${esc(id)}">Underkänn</button></div>`
        : ""
    }
    <div class="l-hist"></div></div>`;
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
    if (i && state.panel === "item") paintItem(i);
  } catch (err) {
    status(`${err.message}`);
  }
}

async function saveItem(id) {
  const box = $(`l-d-${id}`);
  const patch = {};
  for (const el of box.querySelectorAll("[data-f]")) patch[el.dataset.f] = el.value.trim() || null;
  if (await run(() => inv("item_update", { ids: [id], patch }))) {
    const item = state.items.find((x) => x.id === id);
    if (item) Object.assign(item, patch), paintItem(item);
    status(`✓ ${id} sparad`);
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
  status(`✓ Kopplade till annonsen${r.warnings?.length ? ` · ${r.warnings.join(" · ")}` : ""}`);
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
function restoreCount(box) {
  const d = readDraft();
  // Från lådans sida: hämta lådan direkt, om inget utkast för en annan låda ligger kvar.
  if (box && (!d?.found?.length || d.location === box)) {
    $("l-count-loc").value = box;
    return loadCount();
  }
  if (d?.location) {
    $("l-count-loc").value = d.location;
    renderCount(d);
    status(`Fortsätter utkastet för ${d.location} (${d.found.length} hittade).`);
  } else renderCount(null);
}

async function loadCount() {
  const loc = $("l-count-loc").value.trim().toUpperCase();
  if (!loc) return status("Skriv vilken låda");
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
        ${i.image ? `<img class="l-thumb" src="${esc(thumbUrl(i.image))}" alt="" loading="lazy">` : NO_IMG}
        <span><b>${esc(itemName(i))}</b><br><span class="muted small">${esc([i.model_number, i.condition, i.id].filter(Boolean).join(" · "))}${i.status === "saknas" ? " · saknades förut" : ""}</span></span></label>`,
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
  if (!d) return status("Hämta en låda först");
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
  setPanel("order", { id: r.order_id });
  renderOrder(r);
  const t = ((await inv("tasks").catch(() => ({ tasks: [] }))).tasks ?? []).filter((x) => x.order_id === r.order_id).length;
  status(`✓ Order ${r.order_id} reserverad${r.repeated ? " (fanns redan)" : ""}${t ? ` · ${t} ${t === 1 ? "annons" : "annonser"} att ta bort, se Reda ut` : ""}`);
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
    const parts = [added ? `${added} nya order från Tradera` : "Inga nya från Tradera", v.created ? `${v.created} från Vinted` : null, v.bundles ? `${v.bundles} Vinted-paket att registrera (se Reda ut)` : null].filter(Boolean);
    status(`✓ ${parts.join(", ")}.${blocked ? ` ${blocked} kunde inte reserveras, se Reda ut.` : ""}${warn ? ` (Tradera: ${warn})` : ""}`);
    loadOrders();
    loadTasks();
  } catch (err) {
    status(`${err.message}`);
  } finally {
    btn.disabled = false;
  }
}

async function loadOrders() {
  if (!$("l-sale-lines").children.length) resetSale();
  const r = await run(() => inv("orders"), null);
  if (!r) return;
  paintCounts({ orders: r.orders.length });
  // Äldst först, det som redan är packat sist.
  const rank = (o) => (o.status === "packad" ? 1 : 0);
  const list = [...r.orders].sort((a, b) => rank(a) - rank(b) || String(a.sold_at).localeCompare(String(b.sold_at)) || a.id - b.id);
  const day = (iso) => new Date(`${sthlmDay(iso)}T12:00:00`).toLocaleDateString("sv-SE", { day: "numeric", month: "short" });
  const shop = (c) => c[0].toUpperCase() + c.slice(1);
  $("l-orders").innerHTML =
    list
      .map((o, n) => {
        const packed = o.status === "packad";
        const figures = (o.picks ?? []).map(
          (p) => `<div class="pack-fig">${p.image ? `<img class="l-thumb" src="${esc(thumbUrl(p.image, 200))}" alt="" loading="lazy">` : NO_IMG}<span><b>${esc(p.person_name || p.title || p.listing_title || "Figur")}</b><span class="muted small">${esc([p.model_number, p.item_id].filter(Boolean).join(" · "))}</span></span>${boxTag(p.location)}</div>`,
        );
        return `<div class="pack" data-oid="${o.id}"><div class="pack-head"><span class="muted">${esc(shop(o.channel))} · ${esc(day(o.sold_at))}</span><b>${kr(o.total_ore)}</b></div>
          ${figures.join("") || `<p>${figs(o.items)}</p>`}
          <button type="button" class="${n ? "secondary" : "primary"} big" data-pack="${packed ? "skickad" : "packad"}">${packed ? "Skickad" : "Packad"}</button>
          <button type="button" class="link" data-order="${o.id}">Visa ordern</button></div>`;
      })
      .join("") || `<p class="hint">Inga ordrar att packa.</p>`;
}

async function openOrder(id) {
  const r = await run(() => inv("order", { order_id: id }), null);
  if (r) renderOrder(r);
}

function renderOrder(r) {
  const o = r.order;
  const open = ["reserverad", "packad"].includes(o.status);
  $("l-order").innerHTML = `<div class="l-detail" id="l-order-card" data-id="${o.id}">
    <div class="pa-head"><h2 class="page-h">Order ${o.id}</h2><span class="pill wait">${esc(o.status)}</span></div>
    <p class="muted">${esc(o.channel)}${o.external_order_id ? ` ${esc(o.external_order_id)}` : ""} · ${esc(sthlmDay(o.sold_at))}</p>
    <p class="small">${r.lines.map((l) => `${esc(l.title ?? `${l.channel ?? ""} ${l.external_id ?? "annons"}`)} · ${kr(l.price_ore)}`).join("<br>")}</p>
    <p class="small">Totalt ${kr(o.total_ore)}${o.refunds_ore ? ` · återbetalt ${kr(o.refunds_ore)}` : ""}</p>
    <h3>Figurer</h3>
    <div class="l-list">${r.pick_list
      .map((p) => `<label class="l-item l-countrow"><input type="checkbox" data-pick="${esc(p.item_id)}" ${p.picked ? "checked" : ""} ${open ? "" : "disabled"}>${p.image ? `<img class="l-thumb" src="${esc(thumbUrl(p.image))}" alt="" loading="lazy">` : NO_IMG}<span><b>${esc(p.title || "Figur")}</b><br><span class="muted small">${esc([p.model_number, p.condition, p.item_id].filter(Boolean).join(" · "))}</span></span>${boxTag(p.location)}</label>`)
      .join("")}</div>
    <div class="l-row">
      ${open ? `<button type="button" class="${o.status === "packad" ? "secondary" : "primary"}" data-ost="packad">Packad</button><button type="button" class="${o.status === "packad" ? "primary" : "secondary"}" data-ost="skickad">Skickad</button><button type="button" class="secondary" data-ost="avbruten">Avbryt ordern</button>` : ""}
      ${o.status === "skickad" ? `<button type="button" class="secondary" data-oret>Retur mottagen</button><button type="button" class="secondary" data-orefund>Återbetalning</button>` : ""}
    </div>
  </div>`;
}

// Ett tryck på kortet: packad, sedan skickad.
async function packOrder(id, to, btn) {
  btn.disabled = true;
  const r = await run(() => inv("order_status", { order_id: id, status: to }));
  if (r) {
    await loadOrders();
    status(to === "packad" ? "✓ Packad. Skickas den på Tradera stängs den av sig själv." : "✓ Skickad");
  } else btn.disabled = false;
}

async function orderAction(id, what) {
  if (what === "avbruten" && !confirm("Avbryta ordern? Figurerna blir tillgängliga igen. Annonserna läggs inte ut av sig själva.")) return;
  if (what === "skickad" && document.querySelector("#l-order-card [data-pick]:not(:checked)") && !confirm("Alla figurer är inte avbockade. Markera som skickad ändå?")) return;
  const r = await run(() => inv("order_status", { order_id: id, status: what }));
  if (!r) return;
  renderOrder(r);
  status(`✓ Order ${id}: ${what}`);
}

// ---------- uppgifter ----------
// Samlat per slag: annonser att ta bort, Vinted-köp utan figurer och resten.
const TASK_PAGE = 10;
let taskShown = 5;
// Läser försäljningen ur uppgiftens text (worker/src/inventory-sync.js skriver den).
export function saleOf(note) {
  const m = /^Vinted-försäljning (\d+): (paketköp|såld) (\d{4}-\d{2}-\d{2})/.exec(note ?? "");
  if (!m) return null;
  const count = Number(/\bmed (\d+)/i.exec(note)?.[1]);
  const price = /, (\d+(?:\.\d+)?) kr\)/.exec(note)?.[1];
  return { sale: Number(m[1]), bundle: m[2] === "paketköp", sold_at: m[3], count: m[2] === "paketköp" ? count || null : 1, price: price == null ? null : Number(price) };
}
const dayText = (d) => new Date(`${d}T12:00:00`).toLocaleDateString("sv-SE", { day: "numeric", month: "long" });

async function loadTasks() {
  const r = await run(() => inv("tasks"), null);
  if (!r) return;
  state.tasks = r.tasks;
  paintTasks();
}

function paintTasks() {
  const all = state.tasks ?? [];
  paintCounts({ tasks: all.length });
  const remove = all.filter((t) => t.kind === "avpublicera");
  const sold = all.map((t) => ({ t, s: saleOf(t.note) })).filter((x) => x.s).sort((a, b) => b.s.sold_at.localeCompare(a.s.sold_at));
  const rest = all.filter((t) => t.kind !== "avpublicera" && !saleOf(t.note));
  const parts = [];
  if (remove.length)
    parts.push(`<div class="pa-group"><h2 class="row-h">Ta bort ${remove.length === 1 ? "1 annons" : `${remove.length} annonser`}</h2><p class="muted">Figuren är såld på ett annat ställe. Ta bort annonsen, annars kan den säljas två gånger.</p>${remove
      .map(
        (t, n) => `<div class="pack l-task-risk"><div><b>${esc(t.title || t.external_id)}</b><p class="muted small">${esc(t.channel)} ${esc(t.external_id)} · order ${t.order_id}</p></div>
          <div class="pa-two">${t.url ? `<a class="${n ? "secondary" : "primary"} link-btn" href="${esc(t.url)}" target="_blank" rel="noopener">Öppna</a>` : ""}<button type="button" class="${n || t.url ? "secondary" : "primary"}" data-task="${t.id}" data-confirm="1">Borttagen</button></div></div>`,
      )
      .join("")}</div>`);
  if (sold.length)
    parts.push(`<div class="pa-group"><h2 class="row-h">${sold.length} Vinted-köp saknar figurer</h2><p class="muted">Välj vilka figurer som såldes, så stämmer lagret.</p>
      <div class="card-list">${sold
        .slice(0, taskShown)
        .map(({ t, s }) => `<button type="button" class="pa-row" data-solve="${t.id}"><span class="pa-main"><b>${s.count ? figs(s.count) : "Paket"}</b><span class="muted">${esc(dayText(s.sold_at))}</span></span>${s.price != null ? `<span class="num">${esc(s.price.toLocaleString("sv-SE"))} kr</span>` : ""}${ARROW}</button>`)
        .join("")}</div>
      ${sold.length > taskShown ? `<button type="button" class="link" data-moretasks>Visa ${Math.min(TASK_PAGE, sold.length - taskShown)} till</button>` : ""}
      ${remove.length ? "" : `<button type="button" class="primary big" data-solve="${sold[0].t.id}">Börja med den första</button>`}</div>`);
  if (rest.length)
    parts.push(`<div class="pa-group"><h2 class="row-h">Övrigt att kolla</h2>${rest
      .map((t) => `<div class="pack"><div><b>${esc(t.item_id ?? `${t.channel ?? ""} ${t.external_id ?? ""}`.trim() ?? "Kolla")}</b><p class="muted small">${esc(t.note ?? "Saknades vid inventeringen.")}</p></div><button type="button" class="secondary" data-task="${t.id}">Klar</button></div>`)
      .join("")}</div>`);
  $("l-tasks").innerHTML = parts.join("") || `<p class="hint">Inget att reda ut.</p>`;
}

// ---------- Vinted-köp utan figurer ----------
// Du väljer bland dina egna Vinted-annonser. Servern fördelar priset och bokför ordern.
let solve = null; // { task, sale, listings, picked }
async function openSolve(id) {
  solve = null;
  $("l-solve-h").textContent = "Vilka figurer såldes?";
  $("l-solve-sub").textContent = "";
  $("l-solve-q").value = "";
  $("l-solve-list").innerHTML = `<p class="hint">Hämtar dina Vinted-annonser…</p>`;
  if (!state.tasks) state.tasks = (await run(() => inv("tasks"), null))?.tasks;
  const task = state.tasks?.find((t) => t.id === Number(id));
  const s = saleOf(task?.note);
  if (!s) return setPanel("tasks", { pop: true });
  const r = await run(() => inv("listings", { channel: "vinted", limit: 500 }), null);
  if (!r || state.panel !== "solve") return;
  solve = { task, sale: s, picked: new Set(), listings: r.listings.filter((l) => ["aktiv", "spärrad"].includes(l.status) && l.item_ids.length) };
  $("l-solve-h").textContent = [s.count ? figs(s.count) : "Paket", s.price != null ? `för ${s.price.toLocaleString("sv-SE")} kr` : ""].filter(Boolean).join(" ");
  // Köp som inte är paket har en förklaring: varför det inte gick av sig självt.
  $("l-solve-sub").textContent = `Såld ${dayText(s.sold_at)}. ${s.bundle ? "Vinted säger inte vilka figurer det var." : task.note.replace(/^.*?\d{4}-\d{2}-\d{2} /, "").slice(0, 260)}`;
  paintSolve();
}

function paintSolve() {
  const q = $("l-solve-q").value.trim().toLowerCase();
  const hit = solve.listings.filter((l) => solve.picked.has(l.id) || !q || `${l.title} ${l.item_ids.join(" ")} ${l.location ?? ""}`.toLowerCase().includes(q));
  hit.sort((a, b) => solve.picked.has(b.id) - solve.picked.has(a.id) || String(a.title).localeCompare(String(b.title), "sv"));
  $("l-solve-list").innerHTML =
    hit
      .slice(0, 60)
      .map(
        (l) => `<label class="l-item l-countrow"><input type="checkbox" data-listing="${l.id}" ${solve.picked.has(l.id) ? "checked" : ""}>${l.image ? `<img class="l-thumb" src="${esc(thumbUrl(l.image))}" alt="" loading="lazy">` : NO_IMG}<span><b>${esc(l.title ?? "Annons")}</b><br><span class="muted small">${esc([l.price_ore ? kr(l.price_ore) : null, l.item_ids.join(", ")].filter(Boolean).join(" · "))}</span></span>${l.location ? boxTag(l.location, " s") : ""}</label>`,
      )
      .join("") + (hit.length > 60 ? `<p class="hint">${hit.length - 60} till. Sök för att hitta rätt.</p>` : "") || `<p class="hint">${solve.listings.length ? "Ingen annons matchar." : "Inga aktiva Vinted-annonser med figurer i lagret."}</p>`;
  paintSolveButton();
}
function paintSolveButton() {
  const n = solve?.picked.size ?? 0;
  const want = solve?.sale.count;
  $("l-solve-save").disabled = !n;
  $("l-solve-save").textContent = !n ? "Välj figurer" : want && n !== want ? `Spara ${n} av ${want}` : `Spara ${figs(n)}`;
}

async function saveSolve() {
  const { task, picked, sale: s } = solve;
  if (s.count && picked.size !== s.count && !confirm(`Köpet gällde ${figs(s.count)}, du har valt ${picked.size}. Spara ändå?`)) return;
  const r = await run(() => inv("solve_sale", { task_id: task.id, listing_ids: [...picked] }));
  if (!r) return window.scrollTo(0, 0);
  state.tasks = null;
  upOne(`✓ ${figs(r.items)} ${r.shipped ? "bokförda som sålda" : "sålda, packa dem under Order"}${r.to_remove ? `. ${r.to_remove} ${r.to_remove === 1 ? "annons" : "annonser"} ska tas bort på Tradera` : ""}`);
}
async function skipSolve() {
  if (!solve || !confirm("Ta bort köpet från listan? Figurerna ligger då kvar i lagret som osålda.")) return;
  if (!(await run(() => inv("task_done", { id: solve.task.id })))) return;
  state.tasks = null;
  upOne();
}
// ---------- startlager från appens annonser ----------
async function previewAppAds() {
  const r = await run(() => inv("import_app_ads"), "Jämför med dina annonser på Tradera…");
  if (!r) return;
  state.appAds = r.rows;
  const label = { ny: "Hämtas och kopplas", osäker: "Osäkra (hoppas över)", såld: "Sålda (hoppas över)", finns: "Finns redan i lagret" };
  const n = r.counts.ny ?? 0;
  $("l-ads").innerHTML = `<div class="home-card">
    ${r.own_seller ? "" : `<p class="hint">Ditt Tradera-konto är inte valt i Inköp, så ProLister-annonser kan inte matchas.</p>`}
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
      status(`Stannade efter ${created} exemplar: ${err.message}. Tryck Visa vad som hämtas och försök igen, inget blir dubbelt.`);
      return;
    }
  }
  $("l-ads").innerHTML = `<button id="l-ads-place" type="button" class="primary big">Ge exemplaren plats →</button>`;
  status(`✓ ${created} exemplar skapade, ${linked} kopplade till annonser${warnings.length ? ` · ${warnings.length} varningar` : ""}`);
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
    return status(`${err.message}`);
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
export async function shrinkImage(blob) {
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
    zipProgress(`${err.message}`);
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
  const text = `✓ Klart: ${items} exemplar fick bild (${annonser} annonser).${missing > 0 ? ` ${missing} annonser saknade bild i filen.` : ""}${failed ? ` ${failed} misslyckades (${lastError}). Kör igen så tas bara de som saknas.` : ""}`;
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
    const text = `✓ Klart: ${items} exemplar fick bild (${annonser} annonser).${noImage ? ` ${noImage} annonser hade ingen bild.` : ""}${failed ? ` ${failed} gick inte att hämta (${lastError}). Kör igen så tas bara de som saknas.` : ""}`;
    zipProgress(text, null, null, box);
    status(text);
  } catch (err) {
    zipProgress(`${err.message}`, null, null, box);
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
    return status(`Kunde inte läsa filen: ${err.message}`);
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
  status(`✓ ${Array.isArray(r.created) ? r.created.length : r.created} exemplar skapade ${location ? `i ${location}` : "utan låda"}${r.warnings?.length ? ` · ${r.warnings.join(" · ")}` : ""}`);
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
      status(`Stannade efter ${done} av ${ids.length}: ${err.message}. Tryck igen, inget blir dubbelt.`);
      return loadBoxes();
    }
  }
  await loadBoxes();
  $("l-boxes").insertAdjacentHTML("afterbegin", `<button id="l-ads-place" type="button" class="primary big">Ge exemplaren plats →</button>`);
  status(`✓ ${done} exemplar skapade utan låda och kopplade till sina annonser`);
}

// Returen är avgjord: tillbaka till listan, som hämtas på nytt.
function leaveItem() {
  state.itemsKey = null;
  upOne($("l-status").textContent);
}

// ---------- kopplingar ----------
export function setupLager(deps) {
  api = deps.marketApi;
  campaignApi = deps.campaignApi;
  showView = deps.show;
  setupBoxPhoto({ inv, esc, status, sthlm, createAd: (item) => deps.createAd?.(item), pendingAds: deps.pendingAds ?? (async () => []), identify });
  setupLarge({ inv, esc, status, kr, createAd: (item) => deps.createAd?.(item) });
  setupPartier({
    inv, run, api, status, esc, kr, sthlm, shrinkImage, setPanel, identify, today,
    panel: () => state.panel,
    enabled: () => lagerEnabled().catch(() => false),
    openItems: (filter) => setPanel("items", { filter }),
    openGroups: (panel) => deps.openGroups?.(panel),
  });
  $("l-tabs").addEventListener("click", (e) => {
    const b = e.target.closest("[data-panel]");
    if (b) setPanel(b.dataset.panel);
  });
  $("l-back").addEventListener("click", () => upOne());
  window.addEventListener("popstate", onPop);
  $("l-more").addEventListener("click", (e) => {
    const b = e.target.closest("[data-panel]");
    if (b) setPanel(b.dataset.panel);
  });
  $("l-boxes2").addEventListener("click", (e) => {
    const b = e.target.closest("button");
    if (b) setPanel("items", b.dataset.box ? { box: b.dataset.box } : { filter: b.dataset.filter });
  });
  $("l-find").addEventListener("click", () => {
    setPanel("items");
    $("l-q").focus();
  });
  $("l-box-photo").addEventListener("click", () => setPanel("photo", { box: state.view.box }));
  $("l-box-count").addEventListener("click", () => setPanel("count", { box: state.view.box }));
  $("l-q").addEventListener("input", () => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(loadItems, 300);
  });
  $("l-filter").addEventListener("change", () => {
    $("l-restart-out").hidden = true;
    return loadItems();
  });
  const onItemChange = (e) => {
    if (e.target.dataset.photo) return takePhoto(e.target);
    if (e.target.dataset.setgrp) return run(() => inv("set_group", { item_id: e.target.dataset.setgrp, grp: e.target.value })).then((r) => r && status(`✓ ${r.item_id}: ${GROUP_LABEL[r.grp]}`));
    if (e.target.dataset.setcat) {
      const item = state.items.find((x) => x.id === e.target.dataset.setcat);
      return run(() => inv("set_category", { ids: [item.id], category: e.target.value || null })).then((r) => {
        if (r) Object.assign(item, r.items[0]);
        renderItems();
        paintItem(item);
        if (r) status(`✓ ${item.id}: ${categoryLabel(item.category) ?? "ingen kategori"}`);
      });
    }
    const id = e.target.dataset.sel;
    if (!id) return;
    if (e.target.checked) state.selected.add(id);
    else state.selected.delete(id);
    renderSelection();
  };
  const onItemClick = (e) => {
    if (e.target.closest("[data-more]")) {
      shown += PAGE;
      return renderItems();
    }
    const t = e.target.closest("[data-open],[data-save],[data-hist],[data-retok],[data-retno],[data-createad],[data-product],[data-identify]");
    if (t?.dataset.product) return deps.openProduct?.(t.dataset.product);
    if (!t) return;
    if (t.dataset.identify) {
      const item = state.items.find((x) => x.id === t.dataset.identify);
      return identify(item, (r) => (Object.assign(item, r), renderItems(), paintItem(item)));
    }
    if (t.dataset.createad) {
      const { category, person_id, person_name } = state.items.find((x) => x.id === t.dataset.createad) ?? {};
      return deps.createAd?.({ id: t.dataset.createad, purchase_id: Number(t.dataset.pid) || null, category, person_id, person_name });
    }
    if (t.dataset.open) setPanel("item", { id: t.dataset.open, box: state.view.box });
    else if (t.dataset.save) saveItem(t.dataset.save);
    else if (t.dataset.hist) showHistory(t.dataset.hist);
    else if (t.dataset.retok) {
      const loc = t.closest(".l-detail").querySelector("[data-retloc]").value.trim().toUpperCase();
      run(() => inv("return_check", { item_id: t.dataset.retok, ok: true, location: loc })).then((r) => r && (status(`✓ ${t.dataset.retok} godkänd och säljbar i ${loc}`), leaveItem()));
    } else if (t.dataset.retno) {
      const reason = prompt("Vad är fel?");
      if (reason) run(() => inv("return_check", { item_id: t.dataset.retno, ok: false, reason })).then((r) => r && (status(`${t.dataset.retno} underkänd`), leaveItem()));
    }
  };
  for (const el of [$("l-items"), $("l-item")]) {
    el.addEventListener("change", onItemChange);
    el.addEventListener("click", onItemClick);
  }
  $("l-move").addEventListener("click", moveSelected);
  $("l-restart").addEventListener("click", restartSelected);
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
    if (!readDraft()) return status("Hämta en låda först");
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
    const b = e.target.closest("[data-order], [data-pack]");
    if (!b) return;
    if (b.dataset.order) return setPanel("order", { id: Number(b.dataset.order) });
    packOrder(Number(b.closest("[data-oid]").dataset.oid), b.dataset.pack, b);
  });
  $("l-order").addEventListener("change", (e) => {
    const id = Number($("l-order-card")?.dataset.id);
    if (e.target.dataset.pick) inv("pick", { order_id: id, item_id: e.target.dataset.pick, picked: e.target.checked }).catch((err) => status(`${err.message}`));
  });
  $("l-order").addEventListener("click", async (e) => {
    const id = Number($("l-order-card")?.dataset.id);
    const t = e.target;
    if (t.dataset.ost) orderAction(id, t.dataset.ost);
    else if (t.dataset.oret != null) {
      if (!confirm("Registrera att returen kommit tillbaka? Exemplaren måste kontrolleras innan de kan säljas igen.")) return;
      const r = await run(() => inv("return", { order_id: id }));
      if (r) status(`✓ ${r.returned} exemplar väntar på kontroll (Lådor → Alla figurer → Retur)`);
    } else if (t.dataset.orefund != null) {
      const amount = prompt("Återbetalt belopp i kr");
      if (!amount) return;
      const r = await run(() => inv("refund", { order_id: id, amount: Number(amount.replace(",", ".")), ref: newRef("ref") }));
      if (r) renderOrder(r);
    }
  });

  $("l-tasks").addEventListener("click", async (e) => {
    const go = e.target.closest("[data-solve]");
    if (go) return setPanel("solve", { id: Number(go.dataset.solve) });
    if (e.target.closest("[data-moretasks]")) {
      taskShown += TASK_PAGE;
      return paintTasks();
    }
    const t = e.target.closest("[data-task]");
    if (!t) return;
    if (t.dataset.confirm && !confirm("Har du tagit bort annonsen hos kanalen?")) return;
    if (await run(() => inv("task_done", { id: Number(t.dataset.task), confirmed: Boolean(t.dataset.confirm) }))) loadTasks();
  });

  $("l-solve-q").addEventListener("input", () => solve && paintSolve());
  $("l-solve-list").addEventListener("change", (e) => {
    const id = Number(e.target.dataset.listing);
    if (e.target.checked) solve.picked.add(id);
    else solve.picked.delete(id);
    paintSolveButton();
  });
  $("l-solve-save").addEventListener("click", saveSolve);
  $("l-solve-skip").addEventListener("click", skipSolve);

  $("l-panel-parts").addEventListener("click", (e) => e.target.matches("button") && bagAction(e));
  $("l-parts-q").addEventListener("input", () => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(loadParts, 300);
  });
  $("l-ads-preview").addEventListener("click", previewAppAds);
  $("l-trad").addEventListener("click", importTradera);
  $("l-ads").addEventListener("click", (e) => {
    if (e.target.id === "l-ads-apply") applyAppAds();
    if (e.target.id === "l-ads-place") setPanel("items", { filter: "saknar_plats" });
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
    if (e.target.id === "l-ads-place") setPanel("items", { filter: "saknar_plats" });
  });
  $("l-runs").addEventListener("click", async (e) => {
    if (!e.target.dataset.undo || !confirm("Ångra importen? Bara det som inte använts sedan tas bort.")) return;
    const r = await run(() => inv("import_undo", { run_id: Number(e.target.dataset.undo) }));
    if (r) status(`✓ Ångrad${r.kept ? `, ${JSON.stringify(r.kept)} behölls eftersom de använts` : ""}`);
    loadImport();
  });
}
