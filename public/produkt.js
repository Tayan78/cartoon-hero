// Produktregistret: sök en modell, jämför priser per land, välj annonstitel och granska osäkra poster.
import { openSuggestions, setupSuggestions } from "./forslag.js";

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

const LANG = { sv: "Svenska", fi: "Finska", nl: "Nederländska" };
const COUNTRY = { FI: "Finland", SE: "Sverige", NL: "Nederländerna" };
export const countryName = (c) => { try { return new Intl.DisplayNames(["sv"], { type: "region" }).of(c); } catch { return c; } };
const LINK = { candidate: "Numret stämmer", verified: "Bekräftad", ambiguous: "Flera modeller", unmatched: "Saknas i katalogen", review: "Osäker", rejected: "Avvisad" };
const COND = { ny: "ny", begagnad: "begagnad", okant: "skick ej angivet" };
const GROUP = { ny: "Nya varor", paket: "Paket och delar ur set", ledtrad: "Osäkra träffar, ingår inte i priset", utanfor: "Övrigt, ingår inte i priset" };
const SALE = { slutford: "slutförd", pa_vag: "såld, inte slutförd", okand: "status okänd", paket: "såld i paket" };
const TITLE = { catalog: "Ur din katalog", suggested: "Förslag ur butikernas rubriker", approved: "Din egen titel" };

let d = null; // { api, image }
let lang = "sv";
let current = null; // öppet produktkort
let useTitle = null; // { label, run } när ett annonsutkast väntar på en titel
let results = null;
let turn = 0;
let reviewStatus = "hints";
let reviewRows = [];
let reviewNext = null;

export const money = (minor, currency) => (minor == null ? "–" : `${(minor / 100).toLocaleString("sv-SE", { minimumFractionDigits: minor % 100 ? 2 : 0, maximumFractionDigits: 2 })} ${currency === "EUR" ? "€" : "kr"}`);
export const range = (low, high, currency) => (low === high ? money(low, currency) : `${money(low, currency).replace(/ \S+$/, "")}–${money(high, currency)}`);
const msg = (t) => ($("pr-msg").textContent = t);

async function copy(btn, text) {
  const was = btn.textContent;
  try {
    await navigator.clipboard.writeText(text);
    btn.textContent = "✓ Kopierad";
  } catch {
    btn.textContent = "Kunde inte kopiera";
  }
  setTimeout(() => (btn.textContent = was), 1500);
}

// Bilderna är privata och hämtas med appens lösenord, bara när de syns.
let seen = null;
export function loadImages(root) {
  seen ??= new IntersectionObserver((entries) => {
    for (const e of entries) {
      if (!e.isIntersecting) continue;
      seen.unobserve(e.target);
      d.image(e.target.dataset.sha).then((blob) => {
        const url = URL.createObjectURL(blob);
        e.target.onload = () => URL.revokeObjectURL(url);
        e.target.src = url;
      }).catch(() => e.target.replaceWith(Object.assign(document.createElement("span"), { className: "pr-noimg muted small", textContent: "Bilden gick inte att hämta" })));
    }
  }, { rootMargin: "200px" });
  for (const img of root.querySelectorAll("img[data-sha]:not([src])")) seen.observe(img);
}

// ---------- Sökning ----------
const postLine = (p) => `${esc(p.store)} · ${p.price ? `${range(p.price.low, p.price.high, p.price.currency)}${p.price.inStock === false ? ", slutsåld" : ""}` : "pris saknas"}`;
const postHtml = (p, act = "") => `<li class="pr-post">
    <span class="pr-post-main">${p.url ? `<a href="${esc(p.url)}" target="_blank" rel="noopener">${esc(p.title)}</a>` : esc(p.title)}
    <small class="muted">${postLine(p)} · ${COND[p.condition] ?? ""}</small>
    ${(p.options ?? []).length ? `<small class="muted">${p.options.map((o) => `${esc(o.label)}${o.price_minor == null ? "" : `: ${money(o.price_minor, p.price?.currency)}`}${o.available === 0 ? " (slut)" : ""}`).join(" · ")}</small>` : ""}</span>${act}
  </li>`;
const reviewButton = (p) => `<button type="button" class="chip" data-review="${esc(p.pid)}">Granska</button>`;

function renderResults() {
  const r = results;
  $("pr-results").innerHTML = !r ? "" : `
    ${r.items.length ? `<ul class="pr-list">${r.items.map((i) => `<li><button type="button" class="pr-hit" data-item="${i.itemId}"><strong>${esc(i.itemNumber)} · ${esc(i.name ?? "utan namn")}</strong><small class="muted">${esc([i.title?.text, i.title?.fallback ? "(svensk titel)" : ""].filter(Boolean).join(" "))}</small></button></li>`).join("")}</ul>` : `<p class="muted">Ingen modell i katalogen stämmer.</p>`}
    ${r.items_total > r.items.length ? `<p class="muted small">Visar ${r.items.length} av ${r.items_total}. Skriv mer för att begränsa.</p>` : ""}
    ${r.linked.length ? `<details class="fold"><summary>Butiksposter med modell (${r.linked.length}${r.next ? "+" : ""})</summary><ul class="pr-list">${r.linked.map((p) => postHtml(p, `<button type="button" class="chip" data-item="${p.link.itemId}">Öppna</button>`)).join("")}</ul></details>` : ""}
    ${r.unlinked.length ? `<div class="home-card"><b>Butiksposter utan säker modell</b><ul class="pr-list">${r.unlinked.map((p) => postHtml(p, reviewButton(p))).join("")}</ul></div>` : ""}
    ${r.next ? `<button type="button" class="secondary" data-more>Visa fler butiksposter</button>` : ""}`;
}

async function search(more = false) {
  const q = $("pr-q").value.trim();
  const mine = ++turn;
  if (!more) {
    current = null;
    $("pr-card").hidden = true;
    $("pr-review").hidden = true;
    $("pr-suggest").hidden = true;
    $("pr-results").hidden = false;
  }
  if (q.length < 2) {
    results = null;
    msg("");
    return renderResults();
  }
  msg("Söker…");
  try {
    const r = await d.api({ op: "search", q, lang, offset: more ? results.next : 0 });
    if (mine !== turn) return;
    results = more ? { ...results, linked: [...results.linked, ...r.linked], unlinked: [...results.unlinked, ...r.unlinked], next: r.next } : r;
    msg("");
    renderResults();
    // Ett exakt nummer på en enda modell öppnas direkt. Flera modeller: du väljer.
    const exact = r.items.filter((i) => i.exact);
    if (!more && exact.length === 1) await openCard(exact[0].itemId, mine);
  } catch (err) {
    if (mine === turn) msg(`⚠️ ${err.message}`);
  }
}

// ---------- Produktkort ----------
function titleHtml(p) {
  const t = p.titles[lang];
  return `<div class="home-card pr-title">
      <div class="chips seg" role="group" aria-label="Språk">${Object.entries(LANG).map(([k, n]) => `<button type="button" class="chip${k === lang ? " on" : ""}" data-lang="${k}" aria-pressed="${k === lang}">${n}</button>`).join("")}</div>
      <label class="field"><span>Annonstitel</span><textarea id="pr-title" rows="2" maxlength="120">${esc(t?.text ?? "")}</textarea></label>
      <p class="muted small">${t?.fallback ? `${LANG[lang]} titel saknas. Den svenska visas.` : t ? TITLE[t.status] : "Titel saknas."}</p>
      <div class="pr-acts">
        ${useTitle ? `<button type="button" class="primary" data-use>${esc(useTitle.label)}</button>` : ""}
        <button type="button" class="${useTitle ? "secondary" : "primary"}" data-copy>Kopiera titel</button>
        <button type="button" class="secondary" data-save-title>Spara som min titel</button>
        ${t?.status === "approved" ? `<button type="button" class="link" data-reset-title>Ångra min titel</button>` : ""}
      </div>
    </div>`;
}

function marketHtml(code, m) {
  const g = m.groups;
  const l = m.listPrice;
  const extra = Object.entries(GROUP).filter(([k]) => g[k].length);
  if (!l && !extra.length) return `<div class="home-card"><b>${COUNTRY[code]}</b><p class="muted">Inga butikspriser. Slutpris saknas.</p></div>`;
  return `<div class="home-card pr-market" data-country="${code}">
      <div class="hc-head"><b>${COUNTRY[code]}</b><strong>${l ? range(l.low, l.high, m.currency) : "–"}</strong></div>
      <p class="muted small">${l ? `Butikernas utropspris · ${l.count} ${l.count === 1 ? "butikspost" : "butiksposter"} · ${l.inStock} i lager, ${l.soldOut} slutsålda när priset lästes ${esc(l.observedOn)}` : "Inget jämförbart butikspris."} · Slutpris saknas</p>
      ${g.underlag.length ? `<ul class="pr-list">${g.underlag.map((p) => postHtml(p)).join("")}</ul>` : ""}
      ${extra.map(([k, name]) => `<p class="pr-group"><b>${name}</b></p><ul class="pr-list">${g[k].map((p) => postHtml(p, k === "ledtrad" ? reviewButton(p) : "")).join("")}</ul>`).join("")}
    </div>`;
}

function ownHtml(o) {
  if (!o.sales.length) return `<div class="home-card"><b>Dina försäljningar</b><p class="muted">Inga som är kopplade till modellen.</p></div>`;
  return `<div class="home-card pr-own"><div class="hc-head"><b>Dina försäljningar</b><strong>${o.medianMinor != null ? `median ${money(o.medianMinor, "SEK")}` : ""}</strong></div>
      <p class="muted small">${o.completed} slutförda, ${o.pending} på väg${o.medianMinor == null ? ` · median visas från ${o.medianNeeds} slutförda` : ""}.</p>
      ${o.byCountry.length ? `<p class="small">${o.byCountry.map((c) => `${c.country ? esc(countryName(c.country)) : "Okänt land"}: ${c.completed} slutförda${c.medianMinor != null ? `, median ${money(c.medianMinor, "SEK")}` : ""}`).join(" · ")}</p>` : ""}
      <ul class="pr-list">${o.sales.map((s) => `<li class="pr-post"><span class="pr-post-main">${esc(s.channel)} · ${money(s.priceMinor, "SEK")}<small class="muted">${esc(s.soldAt ?? "datum saknas")} · ${SALE[s.state]}${s.country ? ` · ${esc(countryName(s.country))}` : ""}</small></span></li>`).join("")}</ul></div>`;
}

function renderCard() {
  const p = current;
  $("pr-card").innerHTML = `
    <div class="pr-headline"><h2>${esc(p.itemNumber)} · ${esc(p.name ?? "utan namn")}</h2>
      <p class="muted">${esc([p.breed, p.years, p.stock ? `${p.stock.inStock} i ditt lager` : ""].filter(Boolean).join(" · "))}</p></div>
    ${p.sameNumber.length ? `<p class="pr-warn">Numret finns på fler modeller i katalogen. ${p.sameNumber.map((id) => `<button type="button" class="link" data-item="${id}">Visa nästa</button>`).join(" ")}</p>` : ""}
    ${p.images.length ? `<div class="pr-images">${p.images.map((i) => `<button type="button" class="pr-img" data-zoom aria-label="Förstora bilden"><img data-sha="${i.sha256}" alt="Referensbild från butik"></button>`).join("")}</div><p class="muted small">Butikernas bilder, bara som referens. Använd dina egna i annonsen.</p>` : p.imagesMissing ? `<p class="muted small">${p.imagesMissing} referensbilder är inte uppladdade än.</p>` : ""}
    ${titleHtml(p)}
    ${["FI", "NL", "SE"].map((c) => marketHtml(c, p.markets[c])).join("")}
    ${ownHtml(p.own)}`;
  loadImages($("pr-card"));
}

async function openCard(id, mine = ++turn) {
  msg("Hämtar…");
  try {
    const [p, prices] = await Promise.all([d.api({ op: "item", item_id: Number(id), lang }), d.api({ op: "prices", item_id: Number(id) })]);
    if (mine !== turn) return;
    current = { ...p, markets: prices.markets };
    msg("");
    $("pr-results").hidden = true;
    $("pr-review").hidden = true;
    $("pr-suggest").hidden = true;
    $("pr-card").hidden = false;
    renderCard();
  } catch (err) {
    if (mine === turn) msg(`⚠️ ${err.message}`);
  }
}

const titleText = () => $("pr-title").value.replace(/\s+/g, " ").trim();
async function saveTitle(text) {
  try {
    const r = await d.api({ op: "title_save", item_id: current.itemId, lang, text });
    current.titles[lang] = r.title;
    renderCard();
    msg(text ? "Titeln är sparad." : "Din titel är borttagen.");
  } catch (err) {
    msg(`⚠️ Titeln sparades inte: ${err.message}`);
  }
}

// ---------- Granskning ----------
const REVIEW = { hints: "Med ledtråd", ambiguous: "Flera modeller", unmatched: "Saknas i katalogen", review: "Utan nummer", verified: "Bekräftade", rejected: "Avvisade" };
function reviewHtml(r) {
  const done = ["verified", "rejected"].includes(r.link.status);
  return `<li class="home-card pr-rev" data-pid="${esc(r.pid)}">
      <p class="muted small">${LINK[r.link.status]}${r.link.reason ? ` · ${esc(r.link.reason)}` : ""}</p>
      <ul class="pr-list">${postHtml(r)}</ul>
      ${r.images.some((i) => i.ready) ? `<div class="pr-images">${r.images.filter((i) => i.ready).slice(0, 6).map((i) => `<span class="pr-img"><img data-sha="${i.sha256}" alt="Butikens bild">${i.blocked ? `<small>Spärrad</small>` : ""}</span>`).join("")}</div>` : ""}
      ${r.images.some((i) => i.blocked) ? `<p class="pr-warn small">Bilden är spärrad som referens. ${esc(r.images.find((i) => i.blocked).blocked)}</p>` : ""}
      ${r.description ? `<details><summary class="small muted">Butikens text</summary><p class="small">${esc(r.description)}</p></details>` : ""}
      ${done ? `<button type="button" class="secondary" data-decide="reset">Ångra beslutet</button>` : `
      ${r.candidates.map((c) => `<button type="button" class="primary pr-pick" data-decide="verify" data-id="${c.itemId}">Det är ${esc(c.itemNumber)} · ${esc(c.name ?? "utan namn")}</button>`).join("")}
      <div class="pr-acts"><input type="text" class="pr-number" inputmode="numeric" placeholder="Annat modellnummer" aria-label="Annat modellnummer"><button type="button" class="secondary" data-decide="number">Koppla</button><button type="button" class="secondary" data-decide="reject">Avvisa</button></div>`}
    </li>`;
}

function renderReview() {
  $("pr-review").innerHTML = `
    <div class="chips" role="group" aria-label="Visa">${Object.entries(REVIEW).map(([k, n]) => `<button type="button" class="chip${k === reviewStatus ? " on" : ""}" data-rs="${k}">${n}</button>`).join("")}</div>
    <ul class="pr-list pr-revs">${reviewRows.map(reviewHtml).join("") || `<li class="muted">Inget att granska här.</li>`}</ul>
    ${reviewNext ? `<button type="button" class="secondary" data-rmore>Visa fler</button>` : ""}`;
  loadImages($("pr-review"));
}

async function openReview({ pid = null, more = false } = {}) {
  const mine = ++turn;
  msg("Hämtar…");
  try {
    const r = await d.api({ op: "review", ...(pid ? { pid } : { status: reviewStatus === "hints" ? "review" : reviewStatus, hints: reviewStatus === "hints", offset: more ? reviewNext : 0 }) });
    if (mine !== turn) return;
    reviewRows = more ? [...reviewRows, ...r.rows] : r.rows;
    reviewNext = r.next;
    msg("");
    $("pr-results").hidden = true;
    $("pr-card").hidden = true;
    $("pr-suggest").hidden = true;
    $("pr-review").hidden = false;
    renderReview();
  } catch (err) {
    if (mine === turn) msg(`⚠️ ${err.message}`);
  }
}

async function decide(btn) {
  const li = btn.closest("[data-pid]");
  const row = reviewRows.find((r) => r.pid === li.dataset.pid);
  let decision = btn.dataset.decide;
  let item_id = Number(btn.dataset.id) || null;
  try {
    if (decision === "number") {
      const number = li.querySelector(".pr-number").value.trim();
      const { results: [hit] } = await d.api({ op: "resolve", numbers: [number] });
      if (hit?.status !== "found") {
        // Flera modeller har samma nummer: visa valen i stället för att ta den första.
        if (hit?.status !== "ambiguous") return msg("Numret finns inte i katalogen.");
        row.candidates = hit.items;
        renderReview();
        return msg("Numret finns på flera modeller. Välj rätt.");
      }
      [decision, item_id] = ["verify", hit.items[0].itemId];
    }
    btn.disabled = true;
    const r = await d.api({ op: "review_save", pid: row.pid, decision, item_id, revision: row.link.revision });
    reviewRows = reviewRows.map((x) => (x.pid === row.pid ? r.row : x));
    renderReview();
    msg(decision === "reset" ? "Beslutet är ångrat." : "Sparat.");
  } catch (err) {
    btn.disabled = false;
    msg(`⚠️ Sparades inte: ${err.message}`);
  }
}

// ---------- Uppslag åt andra vyer ----------
// Ett anrop för alla nummer. Fel eller långsamt svar ger bara inga rader, aldrig ett stopp.
const known = new Map();
export const numbersIn = (title) => [...new Set(String(title ?? "").match(/(?<!\d)\d{5}(?!\d)(?! ?kr)/g) ?? [])];
export async function lookup(numbers) {
  const ask = [...new Set(numbers)].filter((n) => !known.has(n)).slice(0, 200);
  if (!ask.length || !d) return known;
  const slow = new Promise((_, no) => setTimeout(() => no(new Error("långsamt")), 4000));
  try {
    const { results: list } = await Promise.race([d.api({ op: "resolve", numbers: ask }), slow]);
    for (const r of list) known.set(r.number, r);
  } catch {}
  return known;
}
export function modelLines(title) {
  return numbersIn(title).map((n) => known.get(n)).filter((r) => ["found", "ambiguous"].includes(r?.status)).map((r) => {
    if (r.status === "ambiguous") return `<button type="button" class="link pr-line" data-product="${esc(r.number)}">${esc(r.number)}: flera modeller</button>`;
    const i = r.items[0];
    const prices = Object.entries(i.listPrices).map(([c, p]) => `${c} ${range(p.low, p.high, p.currency)}`).join(" · ");
    return `<button type="button" class="link pr-line" data-product="${esc(r.number)}">${esc(r.number)} ${esc(i.name ?? "")}${prices ? ` · butikspris ${prices}` : ""}</button>`;
  }).join("");
}

// ---------- Start ----------
async function showStatus() {
  const s = await d.api({ op: "status" });
  const ok = Boolean(s.active);
  $("pr-body").hidden = !ok;
  $("pr-off").hidden = ok;
  $("pr-off").textContent = s.enabled === false ? "Produktregistret är avstängt." : "Butikernas uppgifter är inte importerade än.";
  const n = s.links ?? {};
  $("pr-status").textContent = ok ? `Butikspriser från ${s.snapshot} · ${Object.values(n).reduce((a, b) => a + b, 0).toLocaleString("sv-SE")} poster, ${((n.candidate ?? 0) + (n.verified ?? 0)).toLocaleString("sv-SE")} med modell · ${(s.images?.ready ?? 0).toLocaleString("sv-SE")} av ${(s.images?.n ?? 0).toLocaleString("sv-SE")} bilder` : "";
  $("pr-import").hidden = s.enabled === false;
  return ok;
}

export async function openProduct({ q = "", use = null } = {}) {
  useTitle = use;
  msg("");
  $("pr-key").hidden = true;
  try {
    const ok = await showStatus();
    if (q) $("pr-q").value = q;
    if (ok && (q || !current)) await search();
    else if (ok) renderCard();
  } catch (err) {
    msg(`⚠️ ${err.message}`);
  }
}

export function setupProduct(deps) {
  d = deps;
  let timer = null;
  $("pr-form").addEventListener("submit", (e) => {
    e.preventDefault();
    clearTimeout(timer);
    search();
  });
  $("pr-q").addEventListener("input", () => {
    clearTimeout(timer);
    timer = setTimeout(search, 350);
  });
  $("pr-go-review").addEventListener("click", () => openReview());
  setupSuggestions({ api: d.api, loadImages, range });
  $("pr-go-suggest").addEventListener("click", () => {
    turn++; // ett pågående svar får inte byta vy
    for (const id of ["pr-results", "pr-card", "pr-review"]) $(id).hidden = true;
    $("pr-suggest").hidden = false;
    openSuggestions();
    window.scrollTo(0, 0);
  });
  $("pr-new-key").addEventListener("click", async () => {
    try {
      const r = await d.api({ op: "import_key" });
      $("pr-key").hidden = false;
      $("pr-key-value").value = r.key;
      $("pr-key-until").textContent = `Gäller till ${new Date(r.expires).toLocaleDateString("sv-SE")}. Den visas bara nu, och en ny nyckel ersätter den här.`;
    } catch (err) {
      msg(`⚠️ ${err.message}`);
    }
  });
  $("pr-key-copy").addEventListener("click", (e) => copy(e.target, $("pr-key-value").value));
  $("view-product").addEventListener("click", (e) => {
    const t = e.target.closest("button");
    if (!t) return;
    const s = t.dataset;
    if (s.item) return openCard(s.item);
    if (s.review) return openReview({ pid: s.review });
    if (s.more != null) return search(true);
    if (s.lang) {
      lang = s.lang;
      return renderCard();
    }
    if (s.copy != null) return copy(t, titleText());
    if (s.use != null) return useTitle.run(titleText());
    if (s.saveTitle != null) return titleText() ? saveTitle(titleText()) : msg("Skriv en titel först.");
    if (s.resetTitle != null) return saveTitle("");
    if (s.zoom != null) return t.classList.toggle("big");
    if (s.rs) {
      reviewStatus = s.rs;
      return openReview();
    }
    if (s.rmore != null) return openReview({ more: true });
    if (s.decide) return decide(t);
  });
}
