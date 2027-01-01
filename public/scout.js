// Inköparen – bedöm innehållet innan klassningen visas.
import { newId, orLater } from "./quick.js";
import { bids, summary } from "./bundle.js";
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
// Den enkla listan är förvald: nya Schleich-partier på Tradera med bild, pris, länk och två
// knappar. Alla verktyg (källor, kalkyl, Gemini, Snabbvärdera, provnotiser) ligger kvar och
// slås på med "Visa alla verktyg". Valet sparas i telefonen.
export const simpleScout = () => localStorage.getItem("scout_full") !== "1";
let simple = true;
function setMode(on) {
  simple = on;
  $("view-scout").classList.toggle("simple", on);
  $("sc-mode").textContent = on ? "Visa alla verktyg" : "Visa den enkla listan";
  filter = on ? "open" : "partier";
  source = on ? "tradera" : "all";
  order = "newest";
  reviewed = false;
  prio = null;
  rows = [];
}
let filter = "partier"; // partier | relevanta | sma (gallringen, lib/lotgate.js) | open | labeled | all | older
let prio = null; // A, B eller C i Partier
let prios = null;
let gemini = null; // läget från servern: { enabled, full, sources }
const counting = new Map(); // annonser som Gemini räknar just nu, eller felet: nyckel → text
let source = "all";
let order = "newest";
let reviewed = false; // visa även det du har granskat
let rows = [];
let next = null; // markör till nästa sida
let total = 0;
const PAGE = 60; // jämnt delbart med tre bilder per rad
const opened = new Set(); // rutor i galleriet som är utfällda till hela kortet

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
  for (const el of placesOf(`tradera:${id}`)) {
    if (el.matches(".sc-tile")) el.outerHTML = itemHtml(el);
    else el.querySelector(".sc-preview").innerHTML = previewHtml({ id });
  }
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
  if (capped) allAds().filter(isTradera).forEach((r) => paint(r.id));
  else ids.forEach(paint);
  showModels();
}

function observe() {
  seen?.disconnect();
  seen = new IntersectionObserver((entries) => {
    for (const e of entries) if (e.isIntersecting) want(Number(e.target.dataset.key.split(":")[1]));
  }, { rootMargin: "300px 0px" });
  for (const li of document.querySelectorAll('#sc-list [data-key^="tradera:"]')) seen.observe(li);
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

// ---------- Kalkylen ----------
// Infälld: vinst och ROI. Utfälld: säkerhet, hela uträkningen och dina egna antal.
export const LEVEL_TEXT = { hog: "Hög", medel: "Medel", lag: "Låg", manuell: "Dina antal" };
export const LEVEL_WHY = { hog: "text och bild säger samma sak", medel: "antalet kommer från en källa", lag: "antalet är osäkert, lita inte på vinsten", manuell: "du har rättat eller bekräftat antalen" };
const FROM_TEXT = { text: "annonstexten", bild: "bilden", modellnummer: "modellnumren i texten" };
const LINE_TEXT = { horse: "Hästar", foal: "Föl", rider: "Ryttare", person: "Övriga människor", unknown: "Okända figurer", accessory: "Tillbehör", extra: "Eget värde" };
const FIELDS = [["horses", "Hästar"], ["foals", "Föl"], ["riders", "Ryttare"], ["people", "Övriga människor"]];
// Statusen räknas ut på servern (lib/cardstate.js). Här finns bara orden.
const STATE_TEXT = { vantar: "Väntar på bildanalys", pagar: "Bildanalys pågår", inga: "Inga hästar eller ryttare identifierade", otillrackligt: "Otillräckligt underlag", granska: "Kräver manuell granskning", klar: "Färdig värdering", dygnstak: "Dygnstak uppnått", pausad: "Automatisk värdering pausad", vilande: "Inte värderad: låg i kön under pausen" };
const WHY_TEXT = { pris_saknas: "pris saknas", prisgrund_oklar: "oklart om priset gäller hela partiet", bild_saknas: "antalet framgår inte och ingen bild är läst", bild_olasbar: "bilden gick inte att läsa", analysen_misslyckades: "annonsen gick inte att analysera" };
const BLOCKED_TEXT = { ingen_kalkyl: "ingen kalkyl", ingen_vinst: "ingen vinst", bud: "priset är ett bud", lag_sakerhet: "låg säkerhet", under_gransen: "under gränserna" };
const RULE_LEVEL = { medel: "Medel eller hög", hog: "Bara hög" };
const openCalc = new Set(); // utfällda kalkyler
export const ore = (n) => kr(n / 100).replace("-", "−");
const countList = (c) => FIELDS.filter(([k]) => c?.[k] > 0).map(([k, t]) => `${c[k]} ${t.toLowerCase()}`).join(", ") || "inga";

function calcHead(c) {
  const e = c.estimate;
  const why = WHY_TEXT[c.why] ?? (c.state === "dygnstak" ? "fortsätter i natt" : "");
  const state = `<span class="sc-state s-${esc(c.state)}">${STATE_TEXT[c.state] ?? "Ingen kalkyl"}${why ? `: ${why}` : ""}</span>`;
  if (e?.status !== "klar") return state;
  const sure = c.level !== "lag";
  return `<b class="sc-profit${sure && !e.preliminary ? (e.profit_ore > 0 ? " plus" : " minus") : ""}">${e.profit_ore > 0 ? "+" : ""}${ore(e.profit_ore)}</b> <span>ROI ${String(e.roi_percent).replace("-", "−")} %</span>${e.preliminary ? ` <span class="muted">vid nuvarande bud</span>` : ""} ${state}`;
}

export function calcRows(e) {
  const guess = (k) => (e.assumed?.includes(k) ? ` <span class="muted">(antaget)</span>` : "");
  const row = (name, value, cls = "") => `<tr${cls ? ` class="${cls}"` : ""}><td>${name}</td><td>${value}</td></tr>`;
  const minus = (n) => (n ? `−${ore(n)}` : ore(0));
  const name = (g) => (e.manual && g === "unknown" ? "Övriga figurer" : LINE_TEXT[g]);
  return `<table class="sc-table"><tbody>
    ${e.lines.map((l) => row(`${name(l.group)}${l.group === "extra" ? "" : `: ${l.count} st`}${l.by_model ? ` <span class="muted">(${l.by_model} med eget modellpris)</span>` : ""}`, ore(l.value_ore))).join("")}
    ${row("Försäljningsvärde", ore(e.revenue_ore), "sum")}
    ${row(`Försäljningsavgift${guess("forsaljningsavgift")}`, minus(e.sale_fee_ore))}
    ${row("Riskreserv", minus(e.risk_ore))}
    ${e.status === "utan_pris" ? "" : `${row(`Pris${e.preliminary ? ` <span class="muted">(nuvarande bud eller utrop)</span>` : ""}`, minus(e.price_ore))}
    ${row(`Köparskydd${guess("koparskydd")}`, minus(e.buyer_fee_ore))}
    ${row(`Frakt${guess("frakt")}`, minus(e.shipping_ore))}
    ${e.manual ? row("Total investering", ore(e.cost_ore), "sum") : ""}
    ${row("Vinst", ore(e.profit_ore), "sum")}
    ${row("ROI på det du betalar", e.roi_percent == null ? "–" : `${String(e.roi_percent).replace("-", "−")} %`)}`}
  </tbody></table>`;
}

// Under en paus visas den sparade värderingen, med priset som gällde då.
const savedHtml = (s) => {
  if (!s) return "";
  const moved = s.price_ore != null && s.now_ore != null && s.price_ore !== s.now_ore;
  return `<p${moved ? "" : ` class="muted"`}>${moved ? `<b>Äldre pris:</b> räknad på ${ore(s.price_ore)}, nu ${ore(s.now_ore)}. ` : ""}Värderad ${clockText(s.at)}. Automatisk värdering är pausad.</p>`;
};

function calcHtml(r) {
  const c = r.calc;
  // Gallringen och Gemini säger redan det viktiga: visa bara en gammal värdering om den finns och inget nyare gör det.
  if (!c || r.gemini || (r.gate && (!c.estimate || (c.saved?.now_ore != null && c.saved.price_ore !== c.saved.now_ore)))) return "";
  const open = openCalc.has(r.key);
  const from = [FROM_TEXT[c.count_source], c.images ? `${c.images.read} av ${c.images.of} bilder lästa` : null].filter(Boolean).join(", ");
  // Inget att fälla ut.
  if ((c.state === "pausad" || c.state === "vilande") && !c.estimate) return `<p class="sc-calc sc-rest">${calcHead(c)}</p>`;
  return `<details class="sc-calc" ${open ? "open" : ""}><summary>${calcHead(c)}${c.saved && c.saved.now_ore != null && c.saved.price_ore !== c.saved.now_ore ? ` <span class="muted">äldre pris</span>` : ""}</summary>
    ${savedHtml(c.saved)}
    ${c.level ? `<p><b>Säkerhet:</b> ${LEVEL_TEXT[c.level]} <span class="muted">(${LEVEL_WHY[c.level]})</span></p>` : ""}
    ${c.agent ? `<p><b>Systemet sa:</b> ${esc(countList(c.agent.counts))}${c.agent.profit_ore != null ? `, vinst ${ore(c.agent.profit_ore)}` : ""}</p>` : from ? `<p class="muted">Antalet kommer från ${esc(from)}.</p>` : ""}
    ${c.trial?.length ? `<p><b>Provläge:</b> hade gett en notis enligt ${esc(c.trial.join(" och "))}. Inget skickas.</p>` : ""}
    ${c.estimate?.status === "klar" ? calcRows(c.estimate) : ""}
    ${c.estimate ? `<form class="sc-fix" novalidate>
      <p><b>Rätt antal</b> <span class="muted">Din rättelse sparas och används för att mäta systemet.</span></p>
      <div class="sc-fix-grid">${FIELDS.map(([k, t]) => `<label class="field"><span>${t}</span><input type="number" name="${k}" min="0" max="500" step="1" inputmode="numeric" value="${Number(c.counts?.[k]) || 0}"></label>`).join("")}</div>
      <div class="sc-labels"><button type="submit" class="chip">${c.corrected_at ? "Spara nya antal" : "Antalen stämmer"}</button>${c.corrected_at ? `<button type="button" class="link" data-uncorrect>Ångra rättelsen</button>` : ""}</div>
      <p class="hint" role="status"></p>
    </form>` : ""}
  </details>`;
}

// ---------- Gallringen och Gemini ----------
const GEMINI_FIELDS = [...FIELDS, ["unknown", "Övriga"]];
const allCounts = (c) => GEMINI_FIELDS.filter(([k]) => c[k] > 0).map(([k, t]) => `${c[k]} ${t.toLowerCase()}`).join(", ") || "inga figurer";
const PRIO_TEXT = { A: "Minst sex kända figurer och lönsamt till priset just nu", B: "Tydliga tecken på ett parti, eller ett parti där priset inte är klart", C: "Svagare tecken, titta om du har tid" };

function gateHtml(r) {
  const g = r.gate;
  if (!g) return "";
  return `<div class="sc-gate"><b class="sc-prio p-${g.prio ? esc(g.prio) : "x"}" title="${esc(PRIO_TEXT[g.prio] ?? "Bortsorterad")}">${g.prio ? `Prio ${esc(g.prio)}` : "Bortsorterad"}</b>
    <p>${esc(g.why.join(" "))}</p>${g.price.map((t) => `<p>${esc(t)}</p>`).join("")}</div>`;
}

const costText = (g) => (g.cached ? "0 kr, återanvänt svar" : `${g.cost_known ? "" : "högst "}${(g.cost_ukr / 1e6).toLocaleString("sv-SE", { minimumFractionDigits: 3, maximumFractionDigits: 3 })} kr`);
function geminiHtml(r) {
  const g = r.gemini;
  const name = isTradera(r) ? "Tradera" : r.source_name;
  const state = counting.get(r.key);
  const off = !gemini?.enabled ? "Gemini är avstängd. Den slås på i Drift." : gemini.sources?.[r.source] !== true ? `Gemini är avstängt för ${name}. Det ändras i Drift.` : gemini.full ? "Månadens kostnadstak för Gemini är nått." : null;
  const status = `<p class="hint" role="status">${esc(state?.text ?? "")}</p>`;
  if (!g) {
    return `<div class="sc-gemini"><button type="button" class="secondary" data-gemini ${off || state?.busy ? "disabled" : ""}>${state?.busy ? "Gemini räknar…" : "Räkna med Gemini"}</button>
      ${state?.text ? status : `<p class="hint" role="status">${off ?? `${isTradera(r) ? "Annonsens bilder skickas, högst tio" : "Annonsens omslagsbild skickas"}, till Google.`}</p>`}</div>`;
  }
  const c = g.mine ?? g.counts;
  const e = r.gate?.estimate;
  return `<div class="sc-gemini"><p><b>${g.mine ? "Dina antal" : "Gemini"}:</b> ${esc(allCounts(c))}</p>
    ${g.mine ? `<p class="muted">Gemini sa: ${esc(allCounts(g.counts))}.</p>` : `<p>Säkerhet: ${LEVEL_TEXT[g.level] ?? "saknas"}${g.warnings.length ? `. <span class="muted">${esc(g.warnings.join(" "))}</span>` : ""}</p>`}
    <details class="sc-calc sc-gcalc" ${openCalc.has(r.key) ? "open" : ""}><summary>${e?.status === "klar" ? `<b class="sc-profit ${e.profit_ore > 0 ? "plus" : "minus"}">${e.profit_ore > 0 ? "+" : ""}${ore(e.profit_ore)}</b> ROI ${String(e.roi_percent).replace("-", "−")} %${e.preliminary ? ` <span class="muted">vid nuvarande bud</span>` : ""}` : "Rätta antalen"}</summary>
      ${e?.status === "klar" ? calcRows(e) : ""}
      ${g.notes.length ? `<ul class="sc-trial">${g.notes.map((t) => `<li>${esc(t)}</li>`).join("")}</ul>` : ""}
      <form class="sc-gfix" novalidate><p><b>Rätt antal</b> <span class="muted">Sparas som facit.${isTradera(r) ? " Annonser från Tradera räknas inte i träffsäkerheten." : ""}</span></p>
        <div class="sc-fix-grid">${GEMINI_FIELDS.map(([k, t]) => `<label class="field"><span>${t}</span><input type="number" name="${k}" min="0" max="500" step="1" inputmode="numeric" value="${Number(c[k]) || 0}"></label>`).join("")}</div>
        <div class="sc-labels"><button type="submit" class="chip">${g.mine ? "Spara nya antal" : "Antalen stämmer"}</button>${g.mine || off || state?.busy ? "" : `<button type="button" class="link" data-gemini-again>Räkna igen</button>`}</div></form>
      <p class="muted">${esc(`${g.images} ${g.images === 1 ? "bild" : "bilder"} · ${costText(g)} · ${g.model_version ?? g.model} · ${clockText(g.at)}`)}</p></details>
    ${state?.text ? status : ""}</div>`;
}

const repaint = (key) => {
  for (const el of placesOf(key)) el.outerHTML = itemHtml(el);
  observe();
  showModels();
};
const refreshCard = async (key) => {
  const { row } = await d.api({ op: "scout_card", v: 2, key });
  change(key, (x) => ({ ...x, system: undefined, ...withKey(row), gate: x.gate ? row.gate : undefined }));
  full.add(key);
};

// Ett tryck, en annons. Finns svaret redan visas det utan nytt anrop; det avgör servern.
async function countWithGemini(key, fresh = false) {
  if (counting.get(key)?.busy) return;
  counting.set(key, { busy: true, text: "Hämtar bilderna och räknar. Det tar oftast några sekunder." });
  repaint(key);
  try {
    const id = newId();
    await orLater(d.api({ op: "ad_gemini", id, key, fresh }), () => d.api({ op: "quick_status", id, engine: "gemini" }));
    await refreshCard(key);
    counting.delete(key);
    openCalc.add(key);
  } catch (err) {
    counting.set(key, { busy: false, text: err.message });
  }
  repaint(key);
}

async function saveFacit(key, form) {
  const r = adOf(key);
  const button = form.querySelector("[type=submit]");
  button.disabled = true;
  try {
    const counts = Object.fromEntries(GEMINI_FIELDS.map(([k]) => [k, form.elements[k].value.trim() === "" ? null : Number(form.elements[k].value)]));
    const title = isTradera(r) ? `Tradera ${r.id}` : r.title;
    await d.api({ op: "quick_save", id: r.gemini.id, title, input: r.gemini.input, counts, checked: true });
    await refreshCard(key);
    counting.set(key, { text: "Sparat." });
  } catch (err) {
    counting.set(key, { text: `Antalen sparades inte: ${err.message}` });
    button.disabled = false;
  }
  repaint(key);
}

function drawPrios() {
  $("sc-prio").hidden = !prios;
  if (!prios) return;
  const all = prios.A + prios.B + prios.C;
  $("sc-prio").innerHTML = [[null, `Alla ${all}`], ...["A", "B", "C"].map((p) => [p, `${p} ${prios[p]}`])].map(([p, t]) => `<button type="button" class="chip${prio === p ? " on" : ""}" data-prio="${p ?? ""}" aria-pressed="${prio === p}"${p ? ` title="${PRIO_TEXT[p]}"` : ""}>${t}</button>`).join("");
}

// Din köpbedömning till dagens pris. Den påverkar inte kalkylen, den mäter vad systemet missar.
const BUY_TEXT = { ja: "Ja", kanske: "Kanske", nej: "Nej" };
const buyHtml = (r) => !r.calc?.estimate ? "" : `<div class="sc-buy"><p class="sc-q">Köpintressant till dagens pris?</p><div class="sc-labels" role="group" aria-label="Köpintressant till dagens pris?">
      ${Object.entries(BUY_TEXT).map(([k, t]) => `<button type="button" class="chip${r.calc.interest === k ? " on" : ""}" data-want="${k}" aria-pressed="${r.calc.interest === k}">${t}</button>`).join("")}
    </div><p class="hint" role="status"></p></div>`;
async function saveBuy(key, box, picked) {
  const buttons = [...box.querySelectorAll("button")];
  buttons.forEach((b) => (b.disabled = true));
  try {
    const old = adOf(key)?.calc?.interest;
    const r = await d.api({ op: "analysis_interest", v: 2, key, interest: old === picked ? null : picked });
    change(key, (x) => ({ ...x, calc: r.calc }));
    if (box.isConnected) box.outerHTML = buyHtml(adOf(key));
  } catch (err) {
    box.querySelector("[role=status]").textContent = `Bedömningen sparades inte: ${err.message}`;
    buttons.forEach((b) => (b.disabled = false));
  }
}

async function saveCounts(key, form, counts) {
  const msg = form.querySelector("[role=status]");
  const buttons = [...form.querySelectorAll("button")];
  buttons.forEach((b) => (b.disabled = true));
  msg.textContent = "";
  try {
    const r = await d.api({ op: "analysis_correct", v: 2, key, counts });
    change(key, (x) => ({ ...x, calc: r.calc }));
    const el = form.closest(".sc-calc");
    if (el) el.outerHTML = calcHtml(adOf(key));
  } catch (err) {
    msg.textContent = `Rättelsen sparades inte: ${err.message}`;
    buttons.forEach((b) => (b.disabled = false));
  }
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
    ${reviewHtml(r)}${gateHtml(r)}${geminiHtml(r)}${calcHtml(r)}${buyHtml(r)}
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
  for (const el of placesOf(key)) {
    if (el.matches(".sc-tile")) el.outerHTML = itemHtml(el);
    else el.querySelector(":is(.sc-ext-img, .sc-noimg)").outerHTML = externalImage(adOf(key));
  }
}

// ---------- Galleriet ----------
// Prio C i Partier: tre bilder per rad. Ett tryck på bilden fäller ut hela kortet på samma plats.
const inGallery = (r) => filter === "partier" && r.gate?.prio === "C";
const KIND_TEXT = { bud: "bud", utrop: "utrop", fast: "Köp nu" };
function tileHtml(r) {
  const p = isTradera(r) ? (previews.get(r.id) ?? { wait: !capped }) : { title: r.title_sv ?? r.title, image: broken.has(r.key) ? null : r.image };
  const name = isTradera(r) ? "Tradera" : r.source_name;
  const price = isTradera(r) ? `${kr(r.price ?? r.buy_now)}${KIND_TEXT[r.price_kind] ? ` <span class="muted">${KIND_TEXT[r.price_kind]}</span>` : ""}` : esc(r.price_text);
  return `<li class="sc-tile" data-key="${esc(r.key)}">
    <button type="button" class="sc-thumb" data-open aria-expanded="false" aria-label="Visa mer om ${esc(p.title ?? `annonsen på ${name}`)}">${p.image ? `<img src="${esc(p.image)}" alt="" loading="lazy" referrerpolicy="no-referrer">` : `<span class="muted">${p.wait ? "Hämtar…" : p.gone ? "Borttagen" : "Ingen bild"}</span>`}</button>
    <p class="sc-tprice">${price}</p>${tileState(r)}
    <a href="${esc(r.url)}" target="_blank" rel="noopener" aria-label="Öppna annonsen på ${esc(name)}">${esc(name)} ↗</a>
  </li>`;
}

const inside = (html, more) => html.replace(/<\/li>\s*$/, () => `${more}</li>`);
const foldable = (r) => inside(cardHtml(r), `<button type="button" class="secondary sc-fold" data-fold>Visa som liten bild</button>`);
const SIMPLE_LABELS = { rakna: "Intressant", ointressant: "Inte intressant" };
const simpleHtml = (r) => `<li class="sc-row" data-key="${esc(r.key)}">
    <div class="sc-preview">${previewHtml(r)}</div>
    <p class="sc-price">${priceLine(r)}</p>
    <p class="sc-open"><a href="${esc(r.url)}" target="_blank" rel="noopener">Öppna på Tradera ↗</a></p>
    ${r.label ? `<button type="button" class="link" data-unlabel>Ta bort från Intressanta</button>` : `<div class="sc-labels">${Object.entries(SIMPLE_LABELS).map(([k, t]) => `<button type="button" class="chip" data-label="${k}">${t}</button>`).join("")}</div>`}
  </li>`;
function rowHtml(r) {
  if (simple) return simpleHtml(r);
  if (r.ads) return sellerHtml(r);
  if (!inGallery(r)) return cardHtml(r);
  return opened.has(r.key) ? foldable(r) : tileHtml(r);
}

// ---------- Granskad ----------
// Du har sett annonsen. Den döljs tills priset sänks. Märkningen Relevant och Irrelevant är en annan sak.
const drop = (r) => (r.review && !r.review.hidden ? `Sänkt pris: ${ore(r.review.from_ore)} → ${ore(r.review.to_ore)}` : "");
const tileState = (r) => (r.review ? `<p class="sc-tstate${r.review.hidden ? " muted" : ""}">${drop(r) || "Granskad"}</p>` : "");
const reviewHtml = (r) => `<div class="sc-review">${r.review?.hidden
    ? `<span class="muted">Granskad ${esc(clockText(r.review.at))}</span> <button type="button" class="link" data-review="0">Ångra</button>`
    : `${drop(r) ? `<b>${drop(r)}</b> <span class="muted">sedan du granskade</span>` : ""}<button type="button" class="chip" data-review="1">Markera som granskad</button>`}</div>`;

const allAds = () => rows.flatMap((r) => r.ads ?? [r]);
const adOf = (key) => allAds().find((x) => x.key === key);
const change = (key, fn) => (rows = rows.map((x) => (x.ads ? { ...x, ads: x.ads.map((a) => (a.key === key ? fn(a) : a)) } : x.key === key ? fn(x) : x)));
// Samma annons kan ha ett eget kort (A eller B) och finnas hos säljaren.
const placesOf = (key) => document.querySelectorAll(`#sc-list [data-key="${key}"]`);
function itemHtml(el) {
  const g = sellerOf(el);
  return g ? sellerItem(g.ads.find((a) => a.key === el.dataset.key), g) : rowHtml(rows.find((r) => r.key === el.dataset.key));
}

// A och B döljs aldrig genom säljarens kort eller som en del av ett galleri: de har egna kort.
const isTop = (r) => ["A", "B"].includes(r.gate?.prio);
const unseen = (list) => list.filter((r) => !r.review?.hidden);
const markable = () => [...new Set(rows.flatMap((r) => (r.ads ? r.ads.filter((a) => !isTop(a)) : [r])).filter((r) => !r.review?.hidden).map((r) => r.key))];
async function setReviewed(keys, reviewed) {
  const r = await d.api({ op: "scout_review", v: 2, keys, reviewed });
  for (const key of keys) change(key, (x) => ({ ...x, review: reviewed ? { at: r.at, hidden: true, from_ore: null, to_ore: null } : null }));
}
// Kortet ligger kvar tills listan läses om, så att det går att ångra.
async function reviewHere(keys, reviewed, draw) {
  $("sc-msg").textContent = "";
  try {
    await setReviewed(keys, reviewed);
    draw();
    drawMark();
    loadStatus().catch(() => {});
  } catch (err) {
    $("sc-msg").textContent = `Granskningen sparades inte: ${err.message}`;
  }
}
function drawMark() {
  const n = markable().length;
  $("sc-mark-all").hidden = !n || filter === "relevanta";
  $("sc-mark-all").textContent = `Markera ${n === 1 ? "den visade annonsen" : `alla ${n} visade annonser`} som granskade`;
}
let undoKeys = [];
function drawUndo(text = "") {
  $("sc-undo").hidden = !text;
  $("sc-undo").innerHTML = text ? `${esc(text)}${undoKeys.length ? ` <button type="button" class="link" data-undo>Ångra</button>` : ""}` : "";
}
async function markAll() {
  const keys = markable();
  const button = $("sc-mark-all");
  button.disabled = true;
  try {
    for (let i = 0; i < keys.length; i += 500) await setReviewed(keys.slice(i, i + 500), true);
    undoKeys = keys;
    await load();
    drawUndo(`${keys.length} ${keys.length === 1 ? "annons är granskad" : "annonser är granskade"}.`);
    $("sc-undo").scrollIntoView({ block: "center" });
  } catch (err) {
    $("sc-msg").textContent = `Granskningen sparades inte: ${err.message}`;
  } finally {
    button.disabled = false;
  }
}
async function undoAll() {
  try {
    for (let i = 0; i < undoKeys.length; i += 500) await setReviewed(undoKeys.slice(i, i + 500), false);
    undoKeys = [];
    await load();
    drawUndo("Ångrat.");
  } catch (err) {
    drawUndo(`Kunde inte ångra: ${err.message}`);
  }
}

// ---------- Säljare med flera annonser ----------
// Ett kort per säljare och plattform, från det som redan är insamlat. Inga nya anrop till plattformen.
const picks = new Map(); // säljare → { on: valda annonser, known: annonser som fått sitt förval }
const owns = new Map(); // säljare → ditt eget bud, som du skrev det
const wide = new Set(); // utfällda säljare
const full = new Set(); // annonser vars hela kort är hämtat
const sellerOf = (el) => {
  const key = el.closest(".sc-seller")?.dataset.seller;
  return key ? rows.find((r) => r.key === key) : null;
};
// Förvalt: allt med ett fast pris, utom det du märkt som irrelevant, en annan serie och okänt märke (worker/src/lots.js).
const picked = (g) => {
  const p = picks.get(g.key) ?? { on: new Set(), known: new Set() };
  // En annons som tillkommit sedan sist får sitt förval, dina egna val ligger kvar.
  for (const a of g.ads) if (!p.known.has(a.key) && p.known.add(a.key) && a.pick) p.on.add(a.key);
  picks.set(g.key, p);
  return p.on;
};
const active = (g) => g.ads.filter((a) => a.label !== "redan_sald");
const adCount = (n) => `${n} ${n === 1 ? "annons" : "annonser"}`;

function sellerItem(a, g) {
  const open = wide.has(g.key);
  if (open && opened.has(a.key) && full.has(a.key)) return foldable(a);
  const tags = [g.ads.some((x) => x.review) && !a.review ? "Ny" : null, isTop(a) ? `Prio ${a.gate.prio}` : null].filter(Boolean).join(" · ");
  return inside(tileHtml(a), `${tags ? `<p class="sc-tstate">${tags}</p>` : ""}${open ? `<label class="sc-pick"><input type="checkbox" data-pick ${picked(g).has(a.key) ? "checked" : ""} ${a.price_ore > 0 ? "" : "disabled"}> ${a.price_ore > 0 ? "Välj" : "Utan pris"}</label>` : ""}`);
}

function bidsHtml(g) {
  const chosen = active(g).filter((a) => picked(g).has(a.key));
  const own = Number(String(owns.get(g.key) ?? "").replace(/\s/g, "").replace(",", "."));
  const b = bids(chosen, own > 0 ? Math.round(own * 100) : null);
  if (!b.ads) return `<p class="muted">Välj minst en annons med pris.</p>`;
  const row = (name, x, cls = "") => `<tr${cls}><td>${name}</td><td>${ore(x.bid_ore)}</td><td>${ore(x.per_ad_ore)}</td></tr>`;
  const pct = (v) => `${String(v).replace(".", ",")} %`;
  return `<p><b>${adCount(b.ads)} valda:</b> ${ore(b.total_ore)}, i snitt ${ore(b.avg_ore)} per annons</p>
    <table class="sc-table"><thead><tr><th>Rabatt</th><th>Paketbud</th><th>Per annons</th></tr></thead><tbody>
      ${b.rows.map((x) => row(`${x.discount} %`, x)).join("")}
      ${b.own ? row(b.own.discount >= 0 ? `Ditt bud, ${pct(b.own.discount)}` : `Ditt bud, ${pct(-b.own.discount)} över priset`, b.own, ' class="sum"') : ""}
    </tbody></table>
    <p class="hint">Före köparskydd och frakt.${b.auctions ? ` ${b.auctions === 1 ? "En auktion är med: där är priset" : `${b.auctions} auktioner är med: där är priset`} bud just nu, inte slutpriset.` : ""} Appen kontaktar aldrig säljaren.</p>`;
}

function sellerHtml(g) {
  const open = wide.has(g.key);
  const s = summary(active(g));
  const fresh = g.ads.filter((a) => !a.review).length;
  const left = unseen(g.ads.filter((a) => !isTop(a)));
  const show = open ? g.ads : g.ads.slice(0, 3);
  const prices = g.source === "tradera" ? "Köp nu, annars bud just nu" : "utan köparskydd och frakt";
  return `<li class="sc-row sc-seller" data-seller="${esc(g.key)}">
    <div class="sc-top"><span class="sc-source">${esc(g.source_name)}</span><b>Säljare med ${adCount(s.ads)}</b>${fresh && fresh < g.ads.length ? `<span class="sc-format">${fresh} ${fresh === 1 ? "ny" : "nya"} sedan du granskade</span>` : ""}</div>
    <ul class="sc-ads">${show.map((a) => sellerItem(a, g)).join("")}</ul>
    <table class="sc-table"><tbody>
      <tr><td>Aktiva annonser</td><td>${s.ads}</td></tr>
      <tr><td>Figurer i annonserna</td><td>${s.uncounted === s.ads ? "okänt" : `${s.uncounted ? "minst " : ""}${s.figures}${s.uncounted ? ` <span class="muted">(okänt i ${adCount(s.uncounted)})</span>` : ""}`}</td></tr>
      <tr><td>Annonserat totalt <span class="muted">(${prices})</span></td><td>${ore(s.total_ore)}${s.unpriced ? ` <span class="muted">(${adCount(s.unpriced)} utan pris)</span>` : ""}</td></tr>
      <tr><td>Snitt per annons</td><td>${s.avg_ore == null ? "–" : ore(s.avg_ore)}</td></tr>
    </tbody></table>
    <button type="button" class="secondary sc-fold" data-wide aria-expanded="${open}">${open ? "Visa mindre" : `Visa alla ${s.ads} och räkna på paketbud`}</button>
    ${open ? `<div class="sc-labels"><button type="button" class="chip" data-all="1">Välj alla</button><button type="button" class="chip" data-all="0">Välj inga</button></div>
      <div class="sc-bids">${bidsHtml(g)}</div>
      <label class="field"><span>Eget paketbud i kronor</span><input type="text" inputmode="decimal" data-own value="${esc(owns.get(g.key) ?? "")}"></label>
      <p class="hint">${g.source === "tradera" ? "Aktiva: annonser vi har sett som inte är avslutade. En annons kan redan vara såld till Köp nu." : "Aktiva: annonser vi har sett de senaste 14 dagarna. En annons kan ha sålts sedan dess. Öppna den och märk den som såld, så räknas den inte med."}</p>` : ""}
    <div class="sc-review">${left.length ? `<button type="button" class="chip" data-review="1">Markera säljaren som granskad</button>` : `<span class="muted">Säljaren är granskad.</span> <button type="button" class="link" data-review="0">Ångra</button>`}</div>
  </li>`;
}
const drawSeller = (key) => {
  const g = rows.find((r) => r.key === key);
  document.querySelector(`#sc-list [data-seller="${key}"]`).outerHTML = sellerHtml(g);
  observe();
  showModels();
};
const drawBids = (g) => (document.querySelector(`#sc-list [data-seller="${g.key}"] .sc-bids`).innerHTML = bidsHtml(g));

// Knapparna på säljarens eget kort. Svarar true om trycket är hanterat.
function sellerClick(e) {
  const g = sellerOf(e.target);
  if (!g) return false;
  const on = (sel) => e.target.closest(sel);
  if (on("[data-wide]")) {
    wide.has(g.key) ? wide.delete(g.key) : wide.add(g.key);
    drawSeller(g.key);
    if (!wide.has(g.key)) document.querySelector(`#sc-list [data-seller="${g.key}"]`).scrollIntoView({ block: "nearest" });
  } else if (on("[data-all]")) {
    const p = picked(g);
    for (const a of g.ads) on("[data-all]").dataset.all === "1" && a.price_ore > 0 ? p.add(a.key) : p.delete(a.key);
    drawSeller(g.key);
  } else if (on("[data-review]") && !on("[data-key]")) {
    const reviewed = on("[data-review]").dataset.review === "1";
    const list = g.ads.filter((a) => !isTop(a));
    reviewHere((reviewed ? unseen(list) : list).map((a) => a.key), reviewed, () => drawSeller(g.key));
  } else return false;
  return true;
}
// Hela kortet för en annons hos en säljare hämtas när du öppnar den.
async function openInSeller(key, button) {
  button.disabled = true;
  try {
    if (!full.has(key)) await refreshCard(key);
    opened.add(key);
  } catch (err) {
    $("sc-msg").textContent = `Annonsen kunde inte öppnas: ${err.message}`;
  }
  repaint(key);
}

function cardHtml(r) {
  if (!isTradera(r)) return externalHtml(r);
  return `<li class="sc-row" data-key="${esc(r.key)}">
    <div class="sc-top">
      <span class="sc-source">Tradera</span>
      <a href="${esc(r.url)}" target="_blank" rel="noopener">Annons ${r.id}</a>
      <span class="sc-format">${esc(FORMAT_TEXT[r.format] ?? r.format)}</span>
    </div>
    <div class="sc-preview">${previewHtml(r)}</div>
    <p class="sc-price">${priceLine(r)}</p>
    ${reviewHtml(r)}${gateHtml(r)}${geminiHtml(r)}${calcHtml(r)}${buyHtml(r)}
    ${r.label ? "" : labelButtons(LABEL_TEXT)}
    ${verdict(r)}
  </li>`;
}

function render() {
  const list = $("sc-list");
  list.innerHTML = rows.map(rowHtml).join("");
  observe();
  showModels();
  drawPrios();
  drawMark();
  $("sc-reviewed").hidden = !["partier", "sma", "open", "older"].includes(filter);
  $("sc-reviewed").classList.toggle("on", reviewed);
  $("sc-reviewed").setAttribute("aria-pressed", reviewed);
  $("sc-empty").hidden = rows.length > 0;
  $("sc-empty").textContent = simple && filter === "open" ? "Inga nya annonser just nu." : filter === "partier" ? "Inga nya partier just nu. Resten finns under Visa granskade och Små och bortsorterade." : filter === "relevanta" ? "Du har inte märkt någon annons som relevant än." : "Inget att visa här.";
  $("sc-more").hidden = !next;
  $("sc-count").textContent = total ? `Visar ${rows.length} av ${total}` : "";
  for (const b of document.querySelectorAll("#sc-simple .chip")) b.classList.toggle("on", b.dataset.simple === filter);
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
    full.clear();
    drawUndo();
    // Ny laddning: försök igen med det som inte gick att hämta.
    capped = false;
    for (const [id, p] of previews) if (p.error) previews.delete(id);
  }
  try {
    if (!more) await loadStatus();
    const r = await d.api({ op: "scout_list", v: 2, source, filter, order, reviewed, sellers: !simple, ...(filter === "partier" && prio ? { prio } : {}), limit: PAGE, after: more ? next : null });
    if (version !== loadVersion) return; // ett nyare filter har valts under tiden
    const got = (r.rows ?? []).map(withKey);
    rows = more ? [...rows, ...got.filter((x) => !rows.some((y) => y.key === x.key))] : got;
    next = r.next ?? null;
    total = r.total ?? rows.length;
    prios = r.prios ?? null;
    gemini = r.gemini ?? null;
    render();
  } catch (err) {
    $("sc-msg").textContent = `Kunde inte hämta bevakningen: ${err.message}`;
  }
}

const n = (v) => Number(v) || 0;
// Systemets antal mot dina. Målen gäller innan vinsten får styra några notiser.
export const SOURCE_TEXT = { tradera: "Tradera", vinted: "Vinted", blocket: "Blocket", facebook: "Marketplace", privat: "Privat säljare", loppis: "Loppis", annat: "Annat" };
export function evalHtml(e, { what = "annonser", id = "sc-eval" } = {}) {
  if (!e) return "";
  const pct = (a, b) => (b ? `${Math.round((100 * a) / b)} %` : "–");
  const row = (name, x) => `<tr><td>${esc(name)}</td><td>${n(x.n)}</td><td>${pct(x.close, x.n)}</td><td>${pct(x.exact, x.n)}</td><td>${pct(x.too_high, x.priced)}</td></tr>`;
  return `<div id="${id}"><p><b>Systemets träffsäkerhet:</b> ${n(e.n)} av minst 100 ${what} kontrollerade av dig</p>
    ${e.n ? `<table class="sc-table"><thead><tr><th></th><th>Antal</th><th>Nästan rätt</th><th>Helt rätt</th><th>För hög vinst</th></tr></thead><tbody>
      ${row("Alla", e)}${Object.entries(e.by_source).map(([k, x]) => row(SOURCE_TEXT[k] ?? k, x)).join("")}${Object.entries(e.by_level).map(([k, x]) => row(`Säkerhet: ${(LEVEL_TEXT[k] ?? k).toLowerCase()}`, x)).join("")}
    </tbody></table>` : ""}
    <p class="hint">Mål: nästan rätt i minst 85 % och för hög vinst i högst 10 %. Nästan rätt är hästar och föl på en när, eller 10 %. För hög vinst är mer än en häst för mycket.</p></div>`;
}

// ---------- Köpnotiser i provläge ----------
const adLink = (x) => `<a href="${esc(x.url)}" target="_blank" rel="noopener">${esc(x.title ?? `${SOURCE_TEXT[x.source] ?? x.source} ${x.key.split(":")[1]}`)}</a>`;
const ruleHtml = (r) => `<fieldset class="sc-rule"><label class="field wide"><span>Regel</span><input name="name" maxlength="40" value="${esc(r.name)}"></label>
      <label class="field"><span>Lägsta vinst, kr</span><input name="min_profit" type="number" min="0" step="1" inputmode="numeric" value="${esc(r.min_profit)}"></label>
      <label class="field"><span>Lägsta ROI, %</span><input name="min_roi" type="number" min="0" step="1" inputmode="numeric" value="${esc(r.min_roi)}"></label>
      <label class="field"><span>Säkerhet</span><select name="level">${Object.entries(RULE_LEVEL).map(([k, t]) => `<option value="${k}"${k === r.level ? " selected" : ""}>${t}</option>`).join("")}</select></label>
      <button type="button" class="link" data-rule-del>Ta bort regeln</button></fieldset>`;
export function trialHtml(t) {
  return `<p class="hint">Provläge: listan visar vilka annonser som hade gett en notis de senaste ${n(t.days)} dagarna. Inget skickas, och dina vanliga notiser är oförändrade. Låg säkerhet och bud ger aldrig en träff.</p>
    <form id="sc-rules" novalidate><div>${t.rules.map(ruleHtml).join("")}</div>
      <div class="sc-labels"><button type="submit" class="chip">Spara gränser</button><button type="button" class="link" data-rule-add>Lägg till regel</button></div><p class="hint" role="status"></p></form>
    <p><b>Hade gett en notis:</b> ${n(t.count)} av ${n(t.valued)} värderade annonser</p>
    ${t.hits.length ? `<ul class="sc-trial">${t.hits.map((x) => `<li>${adLink(x)}<br><b>+${ore(x.profit_ore)}</b>, ROI ${x.roi_percent} %, säkerhet ${(LEVEL_TEXT[x.level] ?? x.level).toLowerCase()}. <span class="muted">Regel: ${esc(x.rules.join(" och "))} · ${clockText(x.at)}</span></li>`).join("")}</ul>` : ""}
    ${Object.keys(t.blocked).length ? `<p class="muted">Övriga: ${Object.entries(t.blocked).sort((a, b) => b[1] - a[1]).map(([k, v]) => `${n(v)} ${BLOCKED_TEXT[k] ?? k}`).join(", ")}.</p>` : ""}`;
}
async function loadTrial() {
  const box = $("sc-trial");
  if (!box.innerHTML) box.innerHTML = `<p class="hint">Hämtar…</p>`;
  try {
    box.innerHTML = trialHtml((await d.api({ op: "analysis_notify", v: 2 })).trial);
  } catch (err) {
    box.innerHTML = `<p class="hint">Kunde inte hämta provläget: ${esc(err.message)}</p>`;
  }
}
async function saveRules(form) {
  const msg = form.querySelector("[role=status]");
  const whole = (v) => (v.trim() === "" ? null : Number(v));
  const rules = [...form.querySelectorAll(".sc-rule")].map((f) => {
    const v = (k) => f.querySelector(`[name="${k}"]`).value;
    return { name: v("name"), min_profit: whole(v("min_profit")), min_roi: whole(v("min_roi")), level: v("level") };
  });
  msg.textContent = "Sparar…";
  try {
    await d.api({ op: "analysis_save", v: 2, rules });
    await loadTrial();
    const done = $("sc-trial").querySelector("#sc-rules [role=status]");
    if (done) done.textContent = "Sparat.";
  } catch (err) {
    msg.textContent = `Gränserna sparades inte: ${err.message}`;
  }
}

// Din köpbedömning mot systemet, och för sig vad köpta partier faktiskt gav.
export function purchaseHtml(p) {
  if (!p) return "";
  const pct = (x) => (x == null ? "–" : `${Math.round(100 * x)} %`);
  const { interest: i, missed, realized: z } = p;
  const row = (name, x) => `<tr><td>${name}</td><td>${pct(x.precision)}</td><td>${pct(x.recall)}</td><td>${n(x.fn)}</td></tr>`;
  const real = (name, x) => `<tr><td>${name}</td><td>${n(x.n)}</td><td>${n(x.profitable)}</td></tr>`;
  return `<div id="sc-buyeval"><p><b>Din köpbedömning:</b> ${n(i.n)} av minst 100 annonser bedömda (${n(i.ja)} ja, ${n(i.nej)} nej${i.kanske ? `, ${n(i.kanske)} kanske som inte räknas` : ""})</p>
    ${i.n ? `<table class="sc-table"><thead><tr><th>Systemets val</th><th>Precision</th><th>Recall</th><th>Missade</th></tr></thead><tbody>${row("Notis i provläge", i.notis)}${row("Vinst över noll", i.vinst)}</tbody></table>` : ""}
    <p class="hint">Precision: hur många av systemets val du ville köpa. Recall: hur många av dem du ville köpa som systemet valde. Gäller bara annonser du har bedömt.</p>
    ${missed.length ? `<p><b>Missade affärer</b></p><ul class="sc-trial">${missed.map((x) => `<li>${adLink(x)}<br><span class="muted">${x.price_ore != null ? `Pris ${ore(x.price_ore)}. ` : ""}${x.profit_ore != null ? `Systemet: ${ore(x.profit_ore)}. ` : ""}Ingen notis: ${BLOCKED_TEXT[x.blocked] ?? x.blocked}</span></li>`).join("")}</ul>` : ""}
    <p><b>Verkligt utfall:</b> ${n(z.sold_out)} av ${n(z.bought)} köpta partier är helt sålda${z.sold_out ? `, tillsammans ${ore(z.kr * 100)}` : ""}</p>
    ${z.sold_out ? `<table class="sc-table"><thead><tr><th></th><th>Helt sålda</th><th>Gav överskott</th></tr></thead><tbody>${real("Alla köpta", z.all)}${real("Notis i provläge", z.notis)}${real("Vinst över noll", z.vinst)}</tbody></table>` : ""}
    <p class="hint">Försäljning minus inköpspris, före försäljningsavgifter. Din bedömning räknas aldrig som utfall.</p></div>`;
}

// Uppföljning: missade sökresultat, kandidater per annonsform och relevanta som bara B hittade.
async function loadFollowup() {
  const box = $("sc-follow");
  box.innerHTML = `<p class="hint">Hämtar…</p>`;
  try {
    const [r, ev] = await Promise.all([d.api({ op: "scout_report" }), d.api({ op: "analysis_eval", v: 2 }).then((x) => x, () => null)]);
    const f = r.followup ?? {};
    const rowsF = (f.per_format ?? []).map((x) => `<tr><td>${esc(FORMAT_TEXT[x.format] ?? x.format)}</td><td>${n(x.total)}</td><td>${n(x.b)}</td></tr>`).join("");
    box.innerHTML = `
      <p><b>Möjligt missade sökresultat:</b> ${n(f.overflow_pages)} sökningar där hela sidan (50) var ny. Vid varje sådan kan fler annonser ha lagts ut än sidan rymde; exakt antal går inte att se utan extra sökningar.</p>
      <p><b>Kandidater per annonsform</b></p>
      ${rowsF ? `<table class="sc-table"><thead><tr><th>Form</th><th>Sedda</th><th>Partier inkl. osäkra</th></tr></thead><tbody>${rowsF}</tbody></table>` : `<p class="hint">Inga träffar än.</p>`}
      <p><b>Relevanta enligt dig:</b> ${n(f.labeled?.relevant)} av ${n(f.labeled?.total)} granskade</p>${evalHtml(ev?.evaluation)}${purchaseHtml(ev?.purchase)}`;
  } catch (err) {
    box.innerHTML = `<p class="hint">Kunde inte hämta uppföljningen: ${esc(err.message)}</p>`;
  }
}

// Den enkla listan: annonsen försvinner när du har svarat. Ångra finns tills nästa svar.
let lastAnswer = null;
function settled(key, label) {
  const row = adOf(key);
  rows = rows.filter((r) => r.key !== key);
  total = Math.max(0, total - 1);
  document.querySelector(`#sc-list [data-key="${key}"]`)?.remove();
  $("sc-count").textContent = total ? `Visar ${rows.length} av ${total}` : "";
  $("sc-empty").hidden = rows.length > 0;
  lastAnswer = { key, label: label === null ? "rakna" : null };
  $("sc-undo").hidden = false;
  $("sc-undo").innerHTML = `${esc(row && previews.get(row.id)?.title || "Annonsen")}: ${label ? SIMPLE_LABELS[label].toLowerCase() : "borttagen"}. <button type="button" class="link" data-undo-answer>Ångra</button>`;
  if (!rows.length && next) load();
}
async function undoAnswer() {
  const { key, label } = lastAnswer;
  try {
    await d.api({ op: "scout_label", v: 2, key, label, id: Number(key.split(":")[1]) });
    await load();
  } catch (err) {
    $("sc-msg").textContent = `Kunde inte ångra: ${err.message}`;
  }
}

async function setLabel(key, label) {
  const old = adOf(key);
  if (!old) return;
  $("sc-msg").textContent = "";
  try {
    const r = await d.api({ op: "scout_label", v: 2, key, label, ...(isTradera(old) ? { id: old.id } : {}) });
    change(key, (x) => ({ ...x, system: undefined, ...withKey(r.row), calc: x.calc, gate: x.gate, gemini: x.gemini }));
    if (simple) return settled(key, label);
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
  if (simple !== simpleScout() || !$("sc-mode").textContent) setMode(simpleScout());
  load();
  keepFresh();
  if (simple) return;
  if ($("sc-follow-fold").open) loadFollowup();
  if ($("sc-trial-fold").open) loadTrial();
}

export function setupScout({ api, openProduct, openQuick }) {
  d = { api };
  $("sc-quick").addEventListener("click", openQuick);
  $("sc-filter").addEventListener("click", (e) => {
    const b = e.target.closest("[data-filter]");
    if (!b) return;
    filter = b.dataset.filter;
    load();
  });
  $("sc-simple").addEventListener("click", (e) => {
    const b = e.target.closest("[data-simple]");
    if (!b) return;
    filter = b.dataset.simple;
    load();
  });
  $("sc-refresh2").addEventListener("click", () => load());
  $("sc-mode").addEventListener("click", () => {
    localStorage.setItem("scout_full", simple ? "1" : "0");
    setMode(simpleScout());
    $("sc-list").innerHTML = "";
    window.scrollTo(0, 0);
    load();
  });
  $("sc-prio").addEventListener("click", (e) => {
    const b = e.target.closest("[data-prio]");
    if (!b) return;
    prio = b.dataset.prio || null;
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
  $("sc-reviewed").addEventListener("click", () => {
    reviewed = !reviewed;
    load();
  });
  $("sc-mark-all").addEventListener("click", markAll);
  $("sc-undo").addEventListener("click", (e) => (e.target.closest("[data-undo-answer]") ? undoAnswer() : e.target.closest("[data-undo]") && undoAll()));
  $("sc-list").addEventListener("change", (e) => {
    const g = e.target.matches("[data-pick]") && sellerOf(e.target);
    if (!g) return;
    const { key } = e.target.closest("[data-key]").dataset;
    e.target.checked ? picked(g).add(key) : picked(g).delete(key);
    drawBids(g);
  });
  $("sc-list").addEventListener("input", (e) => {
    const g = e.target.matches("[data-own]") && sellerOf(e.target);
    if (!g) return;
    owns.set(g.key, e.target.value);
    drawBids(g);
  });
  $("sc-follow-fold").addEventListener("toggle", (e) => {
    if (e.target.open) loadFollowup();
  });
  $("sc-trial-fold").addEventListener("toggle", (e) => {
    if (e.target.open) loadTrial();
  });
  $("sc-trial").addEventListener("click", (e) => {
    if (e.target.closest("[data-rule-del]")) e.target.closest(".sc-rule").remove();
    if (e.target.closest("[data-rule-add]")) $("sc-rules").firstElementChild.insertAdjacentHTML("beforeend", ruleHtml({ name: "", min_profit: 100, min_roi: 50, level: "medel" }));
  });
  $("sc-trial").addEventListener("submit", (e) => {
    e.preventDefault();
    saveRules(e.target);
  });
  $("sc-list").addEventListener("click", (e) => {
    if (sellerClick(e)) return;
    const li = e.target.closest("[data-key]");
    if (!li) return;
    const { key } = li.dataset;
    const rv = e.target.closest("[data-review]");
    if (rv) return reviewHere([key], rv.dataset.review === "1", () => repaint(key));
    if (e.target.closest("[data-open]") && sellerOf(li)) {
      const g = sellerOf(li);
      if (wide.has(g.key)) return openInSeller(key, e.target.closest("[data-open]"));
      wide.add(g.key);
      return drawSeller(g.key);
    }
    if (e.target.closest("[data-open], [data-fold]")) {
      opened.has(key) ? opened.delete(key) : opened.add(key);
      repaint(key);
      return document.querySelector(`#sc-list [data-key="${key}"]`).scrollIntoView({ block: "nearest" });
    }
    const model = e.target.closest("[data-product]");
    if (model) return openProduct(model.dataset.product);
    if (e.target.closest("[data-gemini]")) return countWithGemini(key);
    if (e.target.closest("[data-gemini-again]")) return confirm("Räkna annonsen en gång till? Det blir ett nytt betalt anrop, och det nya svaret ersätter det gamla på kortet.") && countWithGemini(key, true);
    const lb = e.target.closest("[data-label]");
    if (lb) return setLabel(key, lb.dataset.label);
    const buy = e.target.closest("[data-want]");
    if (buy) return saveBuy(key, buy.closest(".sc-buy"), buy.dataset.want);
    if (e.target.closest("[data-zoom]")) {
      const tradera = key.startsWith("tradera:");
      const id = tradera ? Number(key.split(":")[1]) : key;
      large.has(id) ? large.delete(id) : large.add(id);
      return tradera ? paint(id) : paintImage(key);
    }
    if (e.target.closest("[data-unlabel]")) return setLabel(key, null);
    const undo = e.target.closest("[data-uncorrect]");
    if (undo) return saveCounts(key, undo.form, null);
  });
  // Utfällda kalkyler förblir utfällda när listan ritas om. toggle bubblar inte.
  $("sc-list").addEventListener("toggle", (e) => {
    if (!e.target.matches?.(".sc-calc")) return;
    const { key } = e.target.closest(".sc-row").dataset;
    e.target.open ? openCalc.add(key) : openCalc.delete(key);
  }, true);
  $("sc-list").addEventListener("input", (e) => {
    const form = e.target.closest(".sc-fix, .sc-gfix");
    if (!form) return;
    const same = [...form.querySelectorAll("input")].every(({ name: k }) => form.elements[k].value === form.elements[k].defaultValue);
    form.querySelector("[type=submit]").textContent = same ? "Antalen stämmer" : "Spara rättelse";
  });
  $("sc-list").addEventListener("submit", (e) => {
    const facit = e.target.closest(".sc-gfix");
    if (facit) {
      e.preventDefault();
      return saveFacit(facit.closest(".sc-row").dataset.key, facit);
    }
    const form = e.target.closest(".sc-fix");
    if (!form) return;
    e.preventDefault();
    const counts = Object.fromEntries(FIELDS.map(([k]) => [k, form.elements[k].value.trim() === "" ? null : Number(form.elements[k].value)]));
    saveCounts(form.closest(".sc-row").dataset.key, form, counts);
  });
  // Bildfel bubblar inte, därför fångas de på vägen ner.
  $("sc-list").addEventListener("error", (e) => {
    const key = e.target.closest?.(".sc-ext-img, .sc-thumb") && e.target.closest("[data-key]")?.dataset.key;
    if (!key || broken.has(key)) return;
    if (key.startsWith("tradera:")) return e.target.remove();
    broken.add(key);
    paintImage(key);
  }, true);
  // Tillbaka till appen: visa en färsk tid direkt.
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden && !$("view-scout").hidden) loadStatus().catch(showRun);
  });
  $("sc-refresh").addEventListener("click", () => load());
}
