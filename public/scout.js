// Inköparen – bedöm innehållet innan klassningen visas.
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

export const FORMAT_TEXT = { auktion: "Auktion", auktion_kop_nu: "Auktion med Köp nu", fast_pris: "Fast pris", okand: "Okänd annonsform" };
// Granskningsfrågan och svaren. Koderna i databasen är oförändrade (rakna, ointressant, oklar).
export const QUESTION = "Är detta ett parti du skulle vilja köpa till rätt pris?";
export const LABEL_TEXT = { rakna: "Relevant", ointressant: "Irrelevant", oklar: "Osäker" };
const GROUP_TEXT = { parti: "Möjligt häst-/ryttarparti", oklart: "Oklart", enstaka: "Enstaka produkt", tillbehor: "Bara tillbehör", irrelevant: "Irrelevant" };
const COUNT_TEXT = { horses: "hästar", riders: "ryttare", accessories: "tillbehör", figures: "figurer", parts: "delar", unspecified: "ospecificerat" };

let d = null; // { api }
let filter = "open";
let order = "newest";
let rows = [];
let next = null; // markör till nästa sida
let total = 0;
const PAGE = 50;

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
    <button type="button" class="link" data-unlabel="${r.id}">Ångra märkningen</button> <span class="muted">(en ny märkning är inte längre blind)</span>
  </div>`;
}

function rowHtml(r) {
  return `<li class="sc-row" data-id="${r.id}">
    <div class="sc-top">
      <a href="${esc(r.url)}" target="_blank" rel="noopener">Annons ${r.id}</a>
      <span class="sc-format">${esc(FORMAT_TEXT[r.format] ?? r.format)}</span>
    </div>
    <p class="sc-price">${priceLine(r)}</p>
    ${r.label ? "" : `<p class="sc-q">${QUESTION}</p><div class="sc-labels" role="group" aria-label="${QUESTION}">
      ${Object.entries(LABEL_TEXT).map(([k, t]) => `<button type="button" class="chip" data-label="${k}">${t}</button>`).join("")}
    </div>`}
    ${verdict(r)}
  </li>`;
}

function render() {
  const list = $("sc-list");
  list.innerHTML = rows.map(rowHtml).join("");
  $("sc-empty").hidden = rows.length > 0;
  $("sc-more").hidden = !next;
  $("sc-count").textContent = total ? `Visar ${rows.length} av ${total}` : "";
  for (const b of document.querySelectorAll("#sc-filter .chip")) b.classList.toggle("on", b.dataset.filter === filter);
  for (const b of document.querySelectorAll("#sc-order .chip")) b.classList.toggle("on", b.dataset.order === order);
}

async function loadStatus() {
  const s = await d.api({ op: "scout_status" });
  $("sc-status").textContent = s.hits
    ? `${s.hits} annonser sedda sedan ${String(s.since ?? "").slice(0, 10)} · ${s.to_review} att granska${s.enabled ? "" : " · bevakningen är avstängd"}`
    : s.enabled
      ? "Bevakningen är på men har inte sett några annonser än."
      : "Bevakningen är avstängd.";
  return s;
}

// Första sidan (more = false) eller nästa sida efter markören. Äldst först gör att äldre
// omärkta annonser inte blir liggande när inflödet är stort.
async function load(more = false) {
  $("sc-msg").textContent = "";
  try {
    if (!more) await loadStatus();
    const r = await d.api({ op: "scout_list", filter, order, limit: PAGE, after: more ? next : null });
    rows = more ? [...rows, ...(r.rows ?? []).filter((x) => !rows.some((y) => y.id === x.id))] : (r.rows ?? []);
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

async function setLabel(id, label) {
  const i = rows.findIndex((r) => r.id === id);
  if (i < 0) return;
  $("sc-msg").textContent = "";
  try {
    const r = await d.api({ op: "scout_label", id, label });
    rows[i] = r.row;
    render();
    loadStatus().catch(() => {});
  } catch (err) {
    $("sc-msg").textContent = `Märkningen sparades inte: ${err.message}`;
  }
}

export function openScout() {
  load();
  if ($("sc-follow-fold").open) loadFollowup();
}

export function setupScout({ api }) {
  d = { api };
  $("sc-filter").addEventListener("click", (e) => {
    const b = e.target.closest("[data-filter]");
    if (!b) return;
    filter = b.dataset.filter;
    load();
  });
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
    const id = Number(li.dataset.id);
    const lb = e.target.closest("[data-label]");
    if (lb) return setLabel(id, lb.dataset.label);
    if (e.target.closest("[data-unlabel]")) return setLabel(id, null);
  });
  $("sc-refresh").addEventListener("click", () => load());
}
