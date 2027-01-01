// Ta emot och sortera ett inköp, en låda i taget, byggt för iPhone i korta pass.
//
// Du skriver antalet hästar, föl, ryttare och övrigt i en låda (A1, A2 …) och trycker Klar. Allt
// annat är frivilligt och ligger hopfällt. "Nästa låda" sparar raden och börjar om på noll. Allt sparas direkt i telefonen och, en stund
// senare, som utkast på servern. Utkastet påverkar varken saldo eller resultat.
// Mottagnings-ID:t skapas en gång per utkast, så en bekräftelse som skickas igen
// (dubbeltryck, nätet bröts efter svaret) ger samma mottagning. En äldre version från en
// annan enhet skriver aldrig över en nyare.
import { boxCompare, columnOf, lookalikes, nextColumn, nextFree, normBox, sameBox } from "./boxes.js";
import { CATEGORIES, COUNTED, GROUP_KEYS, LARGE_CATS, LEGACY, categoryLabel, linesText, rowLines, rowTotal, sumLines } from "./categories.js";
import { face, loadPeople, personById, pickPerson } from "./people.js";
import { loadImages } from "./produkt.js";
import { clearResume, setResume } from "./resume.js";
import { thumbUrl } from "./thumb.js";

const OTHER = [
  { key: "bags", label: "Oräknad påse", hint: "blandat smått, räknas senare" },
  { key: "utred", label: "Utred", hint: "osäkert skick eller okänd modell" },
  { key: "kassation", label: "Kassation", hint: "oanvändbart, inget saldo" },
];
const LABEL = Object.fromEntries(OTHER.map((g) => [g.key, g.label]));
const SAVE_DELAY = 1500;

let d; // deps: { inv, esc, kr, status, shrinkImage, sthlm, onDone, openBoxPhoto }
let ctx = null; // receive_context
let draft = null;
let undo = [];
let saveTimer = 0;
let saving = false;
let saveState = { text: "", kind: "" };
let conflict = null;
let picking = false; // väljer plats för aktiv låda
let checked = null; // svar från box_check inför granskning

const $ = (id) => document.getElementById(id);
const key = (pid) => `lager_receive_${pid}`;
const rid = () => `r${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`;
const zero = () => Object.fromEntries(COUNTED.map((k) => [k, 0]));
// En lådrad: counts per kategori, star = varav ⭐, people = figurer med (eller utan) modell.
const newRow = (box) => ({ id: rid(), box, counts: zero(), star: {}, people: [] });
const fullRow = (r) => ({ ...r, counts: { ...zero(), ...r.counts }, star: { ...r.star }, people: (r.people ?? []).map((p) => ({ ...p })) });
const device = () => {
  try {
    let id = localStorage.getItem("lager_device");
    if (!id) localStorage.setItem("lager_device", (id = `${/iPhone|iPad/.test(navigator.userAgent) ? "iphone" : "enhet"}-${Math.random().toString(36).slice(2, 7)}`));
    return id;
  } catch {
    return "enhet";
  }
};
const readLocal = (pid) => {
  try {
    const v = JSON.parse(localStorage.getItem(key(pid)) || "null");
    return v ? upgradeDraft(v) : null;
  } catch {
    return null;
  }
};
const writeLocal = (dr) => {
  try {
    if (dr) localStorage.setItem(key(dr.purchase_id), JSON.stringify(dr));
  } catch {}
};
const clearLocal = (pid) => {
  try {
    localStorage.removeItem(key(pid));
  } catch {}
};

// Äldre utkast (en plats för allt och en plats per grupp) blir lådrader utan att något
// antal försvinner: varje plats blir en rad med gruppernas antal.
export function upgradeDraft(old) {
  // Version 2 (premium, standard, tillbehör per låda) saknar kategori och modell. Antalen
  // behålls som de är och visas som "utan kategori" tills du själv flyttar dem.
  if (old?.v >= 2) return { ...old, v: 3, rows: (old.rows ?? []).map(fullRow), active: old.active ? fullRow(old.active) : null, large: (Array.isArray(old.large) ? old.large : []).map((l) => ({ model: "", completeness: "", ...l })) };
  if (!old) return old;
  const c = old.counts ?? {};
  const rows = [];
  for (const g of GROUP_KEYS) {
    const n = Number(c[g]) || 0;
    if (!n) continue;
    const box = normBox(old.group_loc?.[g] || old.location) ?? "";
    let row = rows.find((r) => r.box === box);
    if (!row) rows.push((row = newRow(box)));
    row.counts[g] = (row.counts[g] ?? 0) + n;
  }
  const reuse = {};
  for (const [id, v] of Object.entries(old.reuse ?? {})) {
    const grp = typeof v === "string" ? v : v?.grp;
    if (grp) reuse[id] = { grp, row: typeof v === "object" ? v.row ?? null : rows.find((r) => r.counts[grp] > 0)?.id ?? null };
  }
  return {
    v: 3,
    purchase_id: old.purchase_id,
    receipt_id: old.receipt_id,
    base_version: old.base_version ?? 0,
    dirty: old.dirty ?? false,
    rows,
    active: null,
    column: columnOf(rows.at(-1)?.box) ?? null,
    other: { bags: Number(c.bags) || 0, utred: Number(c.utred) || 0, kassation: Number(c.kassation) || 0 },
    other_loc: { bags: normBox(old.group_loc?.bags) ?? null, utred: normBox(old.group_loc?.utred) ?? null },
    parts: (old.parts ?? []).map((l) => ({ ...l })),
    kassation_reason: old.kassation_reason ?? "",
    note: old.note ?? "",
    image: old.image ?? null,
    reuse,
    delivered: Boolean(old.delivered),
    parts_cost: old.parts_cost ?? "",
    paused_at: old.paused_at ?? null,
    large: [],
  };
}

function newDraft(pid) {
  return {
    v: 3,
    purchase_id: pid,
    receipt_id: `R${pid}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
    base_version: 0,
    dirty: false,
    rows: [],
    active: null,
    column: null,
    other: { bags: 0, utred: 0, kassation: 0 },
    other_loc: { bags: null, utred: null },
    parts: [],
    kassation_reason: "",
    note: "",
    image: null,
    reuse: {},
    delivered: false,
    parts_cost: "",
    paused_at: null,
    large: [],
  };
}

// Data som skickas till servern (utan lokala fält).
const payload = (dr) => {
  const { purchase_id, receipt_id, base_version, dirty, ...rest } = dr;
  return rest;
};

// Lådraderna som de ser ut just nu: sparade rader, med aktiv låda inräknad exakt en gång.
export function effectiveRows(dr) {
  const rows = dr.rows.map((r) => (dr.active && r.id === dr.active.id ? dr.active : r));
  if (dr.active && !dr.rows.some((r) => r.id === dr.active.id)) rows.push(dr.active);
  return rows.filter((r) => rowTotal(r) > 0);
}

// Upptagna lådor: fysiskt innehåll enligt servern, och lådor i det här utkastet.
function taken(except = null) {
  const own = effectiveRows(draft).filter((r) => r.id !== except).map((r) => r.box);
  return [...(ctx?.occupied ?? []).map((o) => o.location), ...own, ...(draft.active && draft.active.id !== except ? [draft.active.box] : [])].filter(Boolean);
}
// Aktuell kolumn: utkastets, annars den du senast arbetade i (sparas i telefonen), annars A.
const lastColumn = () => {
  try {
    return localStorage.getItem("lager_box_column") || null;
  } catch {
    return null;
  }
};
const rememberColumn = (c) => {
  try {
    if (c) localStorage.setItem("lager_box_column", c);
  } catch {}
};
const currentColumn = () => draft.column ?? columnOf(draft.active?.box) ?? columnOf(effectiveRows(draft).at(-1)?.box) ?? lastColumn() ?? "A";
const suggest = (col = currentColumn()) => nextFree(taken(draft.active?.id), col);
// Förslaget efter den aktiva lådan, för knappen "Klar med A2 – fortsätt till A3".
const suggestAfter = () => nextFree([...taken(), draft.active?.box].filter(Boolean), currentColumn());

// live: mottagningen syns. Ett svar som kommer efter att du gått tillbaka får aldrig rita
// över en annan sida. asking: frågan om resten när färre än väntat räknats.
let live = false;
let asking = null;

// Tillbaka: frågan om resten stängs, annars pausas det påbörjade eller så stängs sidan.
export function closeReceive() {
  if (asking) {
    asking = null;
    return render();
  }
  if (!draft || hasContent()) return draft ? pause() : undefined;
  d.onDone(draft.purchase_id, false);
}
// Sidan lämnas på annat sätt (svep, annan flik): spara det som inte hunnit iväg.
export function leaveReceive() {
  live = false;
  asking = null;
  if (!draft?.dirty) return;
  clearTimeout(saveTimer);
  saveRemote();
}

let opening = 0;
export async function openReceive(deps, purchaseId) {
  const turn = ++opening;
  live = true;
  asking = null;
  d = deps;
  undo = [];
  conflict = null;
  picking = false;
  opened = {};
  checked = null;
  d.status("Hämtar inköpet…");
  try {
    ctx = await d.inv("receive_context", { purchase_id: purchaseId });
    d.status("");
  } catch (err) {
    // Utan nät: fortsätt på det som finns i telefonen.
    ctx = ctx?.purchase?.id === purchaseId ? ctx : null;
    if (!ctx && !readLocal(purchaseId)) return d.status(`⚠️ ${err.message}`);
    d.status("⚠️ Ingen kontakt med servern – du arbetar på det som finns sparat i telefonen.");
  }
  if (!live || turn !== opening) return; // du hann gå tillbaka
  const local = readLocal(purchaseId);
  const server = ctx?.draft ? { ...ctx.draft, data: upgradeDraft({ ...ctx.draft.data, purchase_id: purchaseId }) } : null;
  draft = null;
  if (local && server && server.receipt_id === local.receipt_id && server.version > local.base_version) {
    if (local.dirty) conflict = server;
    else draft = { ...local, ...server.data, purchase_id: purchaseId, receipt_id: local.receipt_id, base_version: server.version, dirty: false };
  }
  if (!draft) draft = local ?? (server ? { ...newDraft(purchaseId), ...server.data, purchase_id: purchaseId, receipt_id: server.receipt_id, base_version: server.version } : newDraft(purchaseId));
  if (!Object.keys(draft.reuse ?? {}).length) for (const r of ctx?.reuse ?? []) (draft.reuse ??= {})[r.id] = { grp: "standard", row: null };
  // Att öppna och stänga utan att trycka något sparar ingenting: den aktiva lådan är
  // bara ett förslag tills du räknat något i den.
  if (!draft.active) draft.active = newRow(suggest());
  setSave(draft.dirty ? "Inte sparat på servern än – sparas när nätet finns" : draft.base_version ? "Sparat" : "", draft.dirty ? "warn" : "ok");
  render();
  if (draft.dirty) scheduleSave(0);
  // Registret hämtas i bakgrunden, så att väljaren öppnas direkt och namnen får bilder.
  loadPeople().then(() => draft && !picking && !$("rc")?.contains(document.activeElement) && render()).catch(() => {});
}

function setSave(text, kind = "") {
  saveState = { text, kind };
  const el = $("rc-save");
  if (el) {
    el.textContent = text;
    el.className = `rc-save ${kind}`;
  }
}

// Varje ändring: spara lokalt direkt, på servern efter en kort stund.
function change(fn, { rerender = true } = {}) {
  undo.push(JSON.stringify(draft));
  if (undo.length > 50) undo.shift();
  fn(draft);
  draft.dirty = true;
  draft.paused_at = null;
  writeLocal(draft);
  setResume({ kind: "receive", purchase_id: draft.purchase_id, receipt_id: draft.receipt_id });
  setSave("Sparat i telefonen", "local");
  scheduleSave();
  if (rerender) render();
  else renderBar();
}

function scheduleSave(delay = SAVE_DELAY) {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(saveRemote, delay);
}

// confirming: inget utkast skickas medan mottagningen bekräftas. En sparning som redan är på
// väg (inflight) väntas in först, annars kan den komma fram efter bekräftelsen.
let confirming = false;
let inflight = null;
const saveRemote = () => {
  if (saving || confirming || !draft?.dirty || conflict) return Promise.resolve(false);
  return (inflight = sendDraft().finally(() => (inflight = null)));
};
async function sendDraft() {
  saving = true;
  const sent = JSON.stringify(payload(draft));
  try {
    const r = await d.inv("receive_draft_save", { purchase_id: draft.purchase_id, receipt_id: draft.receipt_id, data: payload(draft), base_version: draft.base_version, device: device() });
    if (r.done) {
      clearLocal(draft.purchase_id);
      setSave("Redan mottaget", "ok");
    } else if (r.conflict) {
      conflict = { ...r.draft, data: upgradeDraft({ ...r.draft.data, purchase_id: draft.purchase_id }) };
      render();
    } else {
      draft.base_version = r.version;
      if (JSON.stringify(payload(draft)) === sent) draft.dirty = false;
      writeLocal(draft);
      setSave(`Sparat ${d.sthlm(r.updated_at).slice(11)}`, "ok");
      if (draft.dirty) scheduleSave();
      return true;
    }
  } catch {
    setSave("⚠️ Bara sparat i telefonen – försöker igen", "warn");
    scheduleSave(8000);
  } finally {
    saving = false;
  }
  return false;
}

const reusedIn = (rowId) => Object.values(draft.reuse ?? {}).filter((x) => x.grp && x.row === rowId).length;
const partsQty = () => draft.parts.reduce((a, l) => a + (Number(l.qty) || 0), 0);
const groupLine = (r) => linesText(rowLines(r));

function totals() {
  const rows = effectiveRows(draft);
  const lines = rows.flatMap(rowLines);
  return { rows, by: Object.fromEntries(GROUP_KEYS.map((g) => [g, sumLines(lines, (l) => l.grp === g)])), items: sumLines(lines) };
}

function summaryText() {
  const { items, rows } = totals();
  const o = draft.other;
  const bits = [`${items} exemplar i ${rows.length} ${rows.length === 1 ? "låda" : "lådor"}`];
  if (partsQty()) bits.push(`${partsQty()} delar`);
  if (o.bags) bits.push(`${o.bags} påse${o.bags === 1 ? "" : "ar"}`);
  if (o.utred) bits.push(`${o.utred} utred`);
  if (o.kassation) bits.push(`${o.kassation} kass.`);
  if (draft.large?.length) bits.push(`${draft.large.length} stall/fordon`);
  return bits.join(", ");
}

// Hela mottagningens antal mot det som återstår av inköpet: "12 av 29".
const bookedCount = () => (ctx?.booked ?? []).reduce((a, b) => a + GROUP_KEYS.reduce((s, k) => s + (b.counts?.[k] ?? 0), 0) + (b.counts?.["äldre"] ?? 0), 0);
const countedNow = () => totals().items + (draft.large?.length ?? 0) + (Number(draft.other.utred) || 0) + (Number(draft.other.kassation) || 0);
const wantNow = () => (Number(ctx?.purchase?.item_count) ? Math.max(0, Number(ctx.purchase.item_count) - bookedCount()) : 0);

function render() {
  const box = $("l-batch");
  if (!box || !draft || !live) return;
  const { esc, kr } = d;
  const p = ctx?.purchase ?? { id: draft.purchase_id };
  const a = draft.active;
  const rows = effectiveRows(draft);
  const next = suggestAfter();
  if (asking) return paintAsk(box);
  box.innerHTML = `<div class="rc pa-page" id="rc">
    <div class="pa-head"><div><h2 class="pa-h1">Låda <span id="rc-box">${esc(a.box || "–")}</span></h2><span class="muted">${a.fill ? "Påfyllning · " : ""}<button type="button" class="link" data-rc="pick">Byt låda</button></span></div>
      <div class="pa-total"><b id="rc-total">${countedNow()}</b><span class="muted">${wantNow() ? `av ${wantNow()}` : "räknade"}</span></div></div>
    <div class="rc-saveline"><p id="rc-save" class="rc-save ${saveState.kind}">${esc(saveState.text)}</p><button type="button" class="link" data-rc="undo" ${undo.length ? "" : "disabled"}>Ångra</button></div>
    ${
      conflict
        ? `<div class="rc-conflict"><p class="small">⚠️ En nyare version sparades ${esc(d.sthlm(conflict.updated_at))}${conflict.device ? ` (${esc(conflict.device)})` : ""}.</p>
           <div class="l-row"><button type="button" class="primary" data-rc="take">Använd den</button><button type="button" class="secondary" data-rc="keep">Behåll min</button></div></div>`
        : ""
    }
    ${picking ? pickBlock() : ""}
    <div class="pa-card rc-groups">${SIMPLE.map((k) => simpleRow(a, k)).join("")}</div>
    <p class="muted rc-inbox">I låda ${esc(a.box || "–")}: <b id="rc-inbox">${rowTotal(a)}</b>${reusedIn(a.id) ? ` varav ${reusedIn(a.id)} från annonser` : ""}</p>
    <button type="button" class="secondary big" data-rc="nextbox" id="rc-next">Lådan är full, ta nästa: ${esc(next)}</button>
    ${boxList(rows)}
    ${(ctx?.reuse ?? []).length ? reuseBlock() : ""}
    ${fold("detalj", "Namn på ryttare, premium och fler sorter", detailTotal(a), detailBlock(a), detailTotal(a) > 0)}
    ${fold(
      "mer",
      "Stall, fordon, reservdelar och foto",
      extraTotal(),
      `${largeBlock("stall")}${largeBlock("fordon")}${otherBlock()}
    <details class="fold"><summary>Översiktsfoto, anteckning och reservdelsbelopp</summary>
      <label class="l-file secondary">📷 ${draft.image ? "Byt översiktsfoto" : "Översiktsfoto (frivilligt)"}<input id="rc-photo" type="file" accept="image/*" capture="environment" hidden></label>
      ${draft.image ? `<img class="rc-thumb" src="${esc(draft.image)}" alt="Översiktsfoto">` : ""}
      <label class="field"><span>Avvikelse mot annonsen eller anteckning</span><input id="rc-note" value="${esc(draft.note)}"></label>
      <label class="field"><span>Belopp du betalat särskilt för reservdelar (kr, dras av före fördelningen)</span><input id="rc-pcost" type="number" inputmode="decimal" min="0" value="${esc(draft.parts_cost)}"></label>
    </details>`,
      extraTotal() > 0,
    )}
    <button type="button" class="link" data-rc="review">Granska kostnad och lådor först</button>
    <div id="rc-review"></div>
    <p id="rc-sum" class="muted small">${esc(p.title ?? "Inköp")} · ${kr(p.cost_ore)} · <span>${esc(summaryText())}</span>${p.url ? ` · <a href="${esc(p.url)}" target="_blank" rel="noopener">annonsen</a>` : ""}</p>
    <div class="pa-cta rc-cta"><button type="button" class="primary big" data-rc="done" id="rc-done" ${canFinish() ? "" : "disabled"}>${doneText()}</button></div>
  </div>`;
  wire();
  loadImages(box);
}

// Färre än väntat: den enda frågan som behövs. Svaret avgör om partiet ligger kvar.
function paintAsk(box) {
  const { got, want } = asking;
  box.innerHTML = `<div class="rc pa-page" id="rc"><div><h2 class="pa-h1">${want - got} saknas</h2><p class="muted">Du räknade ${got} av ${want}. Vad gäller för resten?</p></div>
    <div class="pa-stack" id="rc-ask"><button type="button" class="primary big" data-rc="later">Resten kommer senare</button><button type="button" class="secondary big" data-rc="nomore">Det var allt, resten finns inte</button><button type="button" class="secondary big" data-rc="recount">Jag räknar en gång till</button></div></div>`;
  wire();
}

// ---------- kategorierna i den aktiva lådan ----------
// Det frivilliga är hopfällt varje gång du öppnar ett parti, om det inte redan är ifyllt.
// Det du fäller ut ligger kvar utfällt medan du räknar.
let opened = {};
const fold = (id, title, n, body, open = false) => `<details class="fold rc-fold" data-fold="${id}" ${opened[id] ?? open ? "open" : ""}><summary><span>${title}</span><b data-total="${id}">${n || ""}</b></summary>${body}</details>`;

// Det enda som behövs när du packar upp: fyra antal. "Övrigt" är allt annat och får ingen
// kategori. Ryttare räknas som oidentifierade; namnet kan väljas här eller när du fotar.
const SIMPLE = ["hast", "fol", "ryttare", "standard"];
const SIMPLE_TEXT = { hast: ["Hästar"], fol: ["Föl"], ryttare: ["Ryttare"], standard: ["Övrigt", "andra djur, människor och tillbehör"] };
const countOf = (a, k) => (CATEGORIES[k]?.person ? peopleOf(a, k).find((p) => !p.id)?.n ?? 0 : Number(a.counts[k]) || 0);

const countBox = (k, label, n, five = false) => `<div class="rc-count">
        <button type="button" class="rc-btn" data-dec="${k}" aria-label="En mindre: ${label}">−</button>
        <input type="number" inputmode="numeric" min="0" class="rc-num" data-num="${k}" value="${n}" aria-label="${label}">
        <button type="button" class="rc-btn" data-inc="${k}" aria-label="En till: ${label}">+</button>${five ? `<button type="button" class="rc-btn rc-five" data-inc5="${k}" aria-label="Fem till: ${label}">+5</button>` : ""}
      </div>`;

function simpleRow(a, k) {
  const [label, hint] = SIMPLE_TEXT[k];
  const named = k === "ryttare" ? sumLines(rowLines(a), (l) => l.category === k && l.person_id) : 0;
  const note = named ? `och ${named} med namn` : hint;
  return `<div class="rc-row" data-g="${k}"><div class="rc-label"><b>${label}</b>${note ? `<span class="muted small">${note}</span>` : ""}</div>${countBox(k, label, countOf(a, k), true)}</div>`;
}

const starLine = (a, k) => {
  const n = Number(a.counts[k]) || 0;
  const star = Number(a.star[k]) || 0;
  return `<div class="rc-stars">${star ? `<button type="button" class="rc-mini" data-sdec="${k}" aria-label="En mindre premium">−</button><span>⭐ <b>${star}</b> premium av <span data-of="${k}">${n}</span></span><button type="button" class="rc-mini" data-sinc="${k}" aria-label="En till premium">+</button>` : `<button type="button" class="rc-star" data-sinc="${k}">☆ Markera premium</button>`}</div>`;
};

function counter(a, k) {
  const c = CATEGORIES[k] ?? LEGACY[k];
  const n = Number(a.counts[k]) || 0;
  return `<div class="rc-row${n ? "" : " empty"}" data-g="${k}">
      <div class="rc-label"><b>${c.label}</b>${c.hint ? `<span class="muted small">${c.hint}</span>` : ""}</div>
      ${countBox(k, c.label, n)}
      ${CATEGORIES[k] && k !== "tillbehor" ? starLine(a, k) : ""}
    </div>`;
}

// Ryttare och övriga människor: en rad per modell och en för oidentifierade. Summan räknas
// alltid fram ur raderna, så ingen figur kan räknas dubbelt.
const peopleOf = (a, cat) => a.people.filter((p) => p.cat === cat);
function peopleRows(a, cat) {
  const { esc } = d;
  const mine = peopleOf(a, cat);
  const unknown = mine.find((p) => !p.id) ?? { id: null, cat, n: 0, star: 0 };
  const line = (p) => {
    const key = `${cat}|${p.id ?? ""}`;
    const m = p.id ? personById(p.id) : null;
    return `<div class="rc-person" data-person="${esc(key)}">${face(p.id ? m ?? p : null)}
      <span class="rc-label"><b>${p.id ? esc(p.name) : "Oidentifierad"}</b>${p.n ? `<button type="button" class="rc-star" data-pstar="${esc(key)}" aria-pressed="${p.star > 0}">${p.star ? `⭐ Premium${p.star < p.n ? ` ${p.star} av ${p.n}` : ""}` : "☆ Markera premium"}</button>` : ""}</span>
      <div class="rc-count"><button type="button" class="rc-btn" data-udec="${esc(key)}" aria-label="En mindre" ${p.n ? "" : "disabled"}>−</button><b class="rc-n">${p.n}</b><button type="button" class="rc-btn" data-uinc="${esc(key)}" aria-label="En till">+</button></div></div>`;
  };
  // Ryttare utan namn räknas i huvudraden.
  return `${mine.filter((p) => p.id).map(line).join("")}${cat === "ryttare" ? "" : line(unknown)}
    <div class="l-row"><button type="button" class="primary big" data-pick="${cat}">＋ ${cat === "ryttare" ? "Lägg till ryttare" : "Välj med smeknamn"}</button>${unknown.n ? `<button type="button" class="secondary" data-identify="${cat}">Identifiera ${unknown.n}</button>` : ""}</div>`;
}

// Det frivilliga: namn, premium och finare sorter.
const DETAIL = ["bayala_hast", "bayala_fol", "djur", "tillbehor"];
const detailTotal = (a) => sumLines(rowLines(a), (l) => DETAIL.includes(l.category) || l.category === "manniska" || l.person_id || (!l.category && l.grp === "premium"));
function detailBlock(a) {
  return `<p class="hint">Frivilligt. Det går lika bra att fylla i när du fotar.</p>
    ${a.counts.premium > 0 ? `<div class="rc-legacy">${counter(a, "premium")}</div>` : ""}
    <div class="rc-sub"><b>Ryttare med namn</b></div>${peopleRows(a, "ryttare")}
    ${["hast", "fol"].map((k) => `<div class="rc-sub"><b>${SIMPLE_TEXT[k][0]}</b>${starLine(a, k)}</div>`).join("")}
    ${DETAIL.map((k) => counter(a, k)).join("")}
    <div class="rc-sub"><b>Övriga människor</b> <span class="muted small">ridlärare, hästskötare och andra</span></div>${peopleRows(a, "manniska")}`;
}

const extraTotal = () => (draft.large?.length ?? 0) + partsQty() + OTHER.reduce((n, g) => n + (Number(draft.other[g.key]) || 0), 0);
const hasContent = () => totals().items + extraTotal() + draft.parts.length > 0;
const canFinish = () => totals().items + extraTotal() > 0;
const doneText = () => {
  const n = totals().items + (draft.large?.length ?? 0);
  return n ? `Klar, lägg in ${n} ${n === 1 ? "figur" : "figurer"}` : canFinish() ? "Klar, lägg in" : "Räkna figurerna först";
};

// En figur till eller färre av en modell. ⭐ följer raden: nya ryttare får den från början.
function stepPerson(x, key, by, name) {
  const [cat, id] = key.split("|");
  let p = x.active.people.find((y) => y.cat === cat && (y.id ?? "") === id);
  if (!p && by > 0) x.active.people.push((p = { id: id || null, name: id ? name ?? personById(id)?.full ?? id : null, cat, n: 0, star: 0 }));
  if (!p) return;
  if (by > 0 && (p.n ? p.star === p.n : CATEGORIES[cat].star)) p.star++;
  p.n += by;
  p.star = Math.min(p.star, p.n);
  if (p.n <= 0) x.active.people = x.active.people.filter((y) => y !== p);
}

// Väljaren ligger öppen så att du kan trycka en gång per figur. move = identifiera de
// oidentifierade: varje tryck flyttar en, och rutan stängs när ingen är kvar.
function pickPeople(cat, move = false) {
  const left = () => peopleOf(draft.active, cat).find((p) => !p.id)?.n ?? 0;
  const opts = {
    kind: cat,
    title: move ? `Identifiera · ${left()} kvar` : cat === "ryttare" ? "Lägg till ryttare" : "Lägg till människa",
    unknown: !move,
    once: move && left() === 1,
    count: (id) => draft.active.people.find((p) => p.id === id && (id || p.cat === cat))?.n ?? 0,
    onPick: (p) => {
      change((x) => {
        if (move) stepPerson(x, `${cat}|`, -1);
        stepPerson(x, `${p?.kind ?? cat}|${p?.id ?? ""}`, 1, p?.full);
      });
      if (move) {
        opts.once = left() === 0;
        const h = document.querySelector("#people h2");
        if (h) h.textContent = `Identifiera · ${left()} kvar`;
      }
    },
  };
  pickPerson(opts);
}

// Platsval: föreslagen ledig låda, nästa kolumn, senaste lådor eller egen kod.
function pickBlock() {
  const { esc } = d;
  const col = currentColumn();
  const here = suggest(col);
  const other = nextFree(taken(draft.active.id), nextColumn(col));
  const recent = [...new Set(effectiveRows(draft).map((r) => r.box).filter(Boolean))].sort(boxCompare);
  return `<div class="rc-pick">
    <div class="rc-chips"><button type="button" class="chip on" data-setbox="${esc(here)}">${esc(here)} (ledig)</button><button type="button" class="chip" data-setbox="${esc(other)}" data-col="${esc(columnOf(other) ?? "")}">Byt kolumn → ${esc(other)}</button>${recent.map((b) => `<button type="button" class="chip" data-setbox="${esc(b)}">${esc(b)}</button>`).join("")}</div>
    <div class="l-row"><input id="rc-boxin" placeholder="Egen kod, t.ex. A7 eller STALL-1" autocapitalize="characters" aria-label="Lådkod"><button type="button" class="secondary" data-rc="usebox">Använd</button></div>
    <p class="hint">Lådor med innehåll föreslås aldrig. Du kan ändå välja en använd låda och fylla på.</p>
  </div>`;
}

// Alla lådor: utkast (kan redigeras) och redan bokade.
function boxList(rows) {
  const { esc } = d;
  const booked = (ctx?.booked ?? []).filter((b) => b.location);
  // En enda låda syns redan överst.
  if (!booked.length && !rows.some((r) => r.id !== draft.active.id)) return "";
  return `<div class="rc-boxes"><b>Lådor</b>
    ${rows
      .sort((x, y) => boxCompare(x.box, y.box))
      .map(
        (r) => `<div class="rc-boxrow${r.id === draft.active.id ? " on" : ""}"><span><b>${esc(r.box || "utan plats")}</b> · ${esc(groupLine(r))} · ${rowTotal(r)} st <span class="pill wait">utkast</span></span>${r.id === draft.active.id ? `<span class="muted small">aktiv</span>` : `<button type="button" class="link" data-edit="${esc(r.id)}">Redigera</button>`}</div>`,
      )
      .join("")}
    ${booked.map((b) => `<div class="rc-boxrow"><span><b>${esc(b.location)}</b> · ${b.n} st <span class="pill ok">bokad</span></span>${d.openBoxPhoto ? `<button type="button" class="link" data-boxphoto="${esc(b.location)}">📷 Fotografera</button>` : ""}</div>`).join("")}
  </div>`;
}

function otherBlock() {
  const { esc } = d;
  const o = draft.other;
  const has = o.bags || o.utred || o.kassation || draft.parts.length;
  const list = (ctx?.articles ?? []).map((x) => `<option value="${esc(x)}">`).join("");
  return `<details class="fold rc-other" ${has ? "open" : ""}><summary>Reservdelar, påse, utred och kassation${has ? ` (${[partsQty() && `${partsQty()} delar`, o.bags && `${o.bags} påse`, o.utred && `${o.utred} utred`, o.kassation && `${o.kassation} kasserade`].filter(Boolean).join(", ")})` : ""}</summary>
    <p class="hint">Räknas inte som fotoexemplar.</p>
    ${OTHER.map(
      (g) => `<div class="rc-row" data-g="${g.key}">
        <div class="rc-label"><b>${g.label}</b><span class="muted small">${g.hint}${g.key !== "kassation" && o[g.key] ? ` · 📍 ${esc(draft.other_loc[g.key] ?? draft.active.box ?? "")}` : ""}</span></div>
        <div class="rc-count"><button type="button" class="rc-btn" data-odec="${g.key}" aria-label="En mindre ${g.label}">−</button><input type="number" inputmode="numeric" min="0" class="rc-num" data-onum="${g.key}" value="${Number(o[g.key]) || 0}" aria-label="${g.label}"><button type="button" class="rc-btn" data-oinc="${g.key}" aria-label="En till ${g.label}">+</button></div>
        ${g.key !== "kassation" && o[g.key] ? `<div class="rc-tools"><button type="button" class="link small" data-oloc="${g.key}">📍 Ändra plats</button></div>` : ""}
      </div>`,
    ).join("")}
    ${o.kassation ? `<label class="field"><span>Varför kasserat? (frivilligt)</span><input id="rc-kass" value="${esc(draft.kassation_reason)}"></label>` : ""}
    <div class="rc-parts"><b>Räknade reservdelar</b> <span class="muted small">antal per artikel · ${partsQty()} st</span>
      <datalist id="rc-articles">${list}</datalist>
      ${draft.parts
        .map(
          (l, i) => `<div class="rc-part"><input list="rc-articles" data-part-name="${i}" value="${esc(l.article)}" placeholder="t.ex. rött äpple" aria-label="Del">
          <div class="rc-count"><button type="button" class="rc-btn" data-pdec="${i}">−</button><input type="number" inputmode="numeric" min="0" class="rc-num" data-part-qty="${i}" value="${Number(l.qty) || 0}" aria-label="Antal"><button type="button" class="rc-btn" data-pinc="${i}">+</button></div>
          ${l.location ? `<span class="muted small">📍 ${esc(l.location)}</span>` : ""}</div>`,
        )
        .join("")}
      <button type="button" class="link" data-rc="addpart">＋ Ny artikel</button></div>
  </details>`;
}

// Stall och byggnader samt fordon: ett exemplar var med egen valfri plats (t.ex. STALL-1).
// De väntar på genomgång (Ej kontrollerat) och räknas aldrig i lådans räknare eller fotokö.
export const LARGE_LABEL = LARGE_CATS;
function largeBlock(kind) {
  const { esc } = d;
  const list = (draft.large ?? []).map((l, i) => [l, i]).filter(([l]) => l.kind === kind);
  return `<details class="fold rc-fold rc-large" data-large="${kind}" ${list.length ? "open" : ""}><summary><span>${LARGE_LABEL[kind]}</span><b>${list.length || ""}</b></summary>
    <p class="hint">Ett lager-ID var. Allt får lämnas tomt: de väntar på genomgång utan att hindra fotograferingen av resten.</p>
    ${list
      .map(
        ([l, i], k) => `<div class="rc-largerow">
        <div class="l-row"><b>${kind === "stall" ? "Stall" : "Fordon"} ${k + 1}</b><button type="button" class="link small" data-ldel="${i}" aria-label="Ta bort">✕ Ta bort</button></div>
        <input data-lmodel="${i}" value="${esc(l.model ?? "")}" placeholder="Modell eller nummer (frivilligt)" aria-label="Modell">
        <input data-lloc="${i}" value="${esc(l.location ?? "")}" placeholder="Plats, valfri (t.ex. ${kind === "stall" ? "STALL-1" : "FORDON-1"})" autocapitalize="characters" aria-label="Plats">
        <select data-lcomp="${i}" aria-label="Kompletthet">${["", "Komplett", "Delar saknas"].map((v) => `<option value="${v}" ${(l.completeness ?? "") === v ? "selected" : ""}>${v || "Okänd kompletthet"}</option>`).join("")}</select>
        <select data-lcalc="${i}" aria-label="Budkalkyl">
          <option value="" ${!l.calc ? "selected" : ""}>Okänt om det var med i budkalkylen</option>
          <option value="med" ${l.calc === "med" ? "selected" : ""}>Med i budkalkylen</option>
          <option value="utanför" ${l.calc === "utanför" ? "selected" : ""}>Inte med i budkalkylen</option>
        </select>
        <input data-lnote="${i}" value="${esc(l.note ?? "")}" placeholder="Anteckning (frivilligt)" aria-label="Anteckning">
      </div>`,
      )
      .join("")}
    <button type="button" class="secondary big" data-rc="add${kind}">＋ ${kind === "stall" ? "Lägg till stall eller byggnad" : "Lägg till fordon"}</button>
  </details>`;
}

function reuseBlock() {
  const { esc } = d;
  const rows = effectiveRows(draft);
  // Kategorin får väljas, annars behåller exemplaret bara sin grupp.
  const options = (v) => [["", "Inte med"], ...GROUP_KEYS.slice(0, 2).map((g) => [`${g}|`, LEGACY[g].label]), ...Object.keys(CATEGORIES).flatMap((c) => (c === "tillbehor" ? [["tillbehor|tillbehor", "Tillbehör"]] : [[`standard|${c}`, categoryLabel(c)], [`premium|${c}`, `${categoryLabel(c)} ⭐`]]))]
    .map(([val, label]) => `<option value="${val}" ${v?.grp && (val === `${v.grp}|${v.cat ?? ""}` || (val === "tillbehor|tillbehor" && v.grp === "tillbehor")) ? "selected" : ""}>${label}</option>`).join("");
  const where = (v) => (v?.row ? rows.find((r) => r.id === v.row)?.box ?? draft.active.box : null);
  return `<details class="fold"><summary>${ctx.reuse.length} exemplar finns redan från dina annonser i inköpet</summary>
    <p class="hint">Återanvänds i stället för att skapas igen. Räkna dem i lådan som vanligt; appen skapar bara det som saknas. Ett val gäller den aktiva lådan.</p>
    ${ctx.reuse
      .map(
        (r) => `<label class="l-item rc-reuse">${r.image ? `<img class="l-thumb" src="${esc(thumbUrl(r.image))}" alt="" loading="lazy">` : `<span class="l-thumb l-nothumb">📷</span>`}<span><b>${esc(r.id)}</b> ${esc(r.title ?? "")}${where(draft.reuse[r.id]) ? ` · 📍 ${esc(where(draft.reuse[r.id]))}` : ""}</span>
        <select data-reuse="${esc(r.id)}">${options(draft.reuse[r.id])}</select></label>`,
      )
      .join("")}
  </details>`;
}

function renderBar() {
  const s = document.querySelector("#rc-sum > span");
  const all = $("rc-total");
  if (all) all.textContent = countedNow();
  if (s) s.textContent = summaryText();
  const i = $("rc-inbox");
  if (i) i.textContent = String(rowTotal(draft.active));
  // Siffror som skrivs in uppdaterar resten utan att ritas om, så att fältet behåller fokus.
  for (const [id, n] of [["detalj", detailTotal(draft.active)], ["mer", extraTotal()]]) {
    const el = document.querySelector(`[data-total="${id}"]`);
    if (el) el.textContent = n || "";
  }
  const done = $("rc-done");
  if (done) {
    done.textContent = doneText();
    done.disabled = !canFinish();
  }
  for (const [k, n] of Object.entries(draft.active.counts)) {
    document.querySelector(`.rc-row[data-g="${k}"]`)?.classList.toggle("empty", !n);
    const of = document.querySelector(`[data-of="${k}"]`);
    if (of) of.textContent = n;
  }
  const u = document.querySelector('[data-rc="undo"]');
  if (u) u.disabled = !undo.length;
}

function wire() {
  const box = $("rc");
  box.addEventListener("click", onClick);
  box.addEventListener("change", onChange);
  box.addEventListener("input", onInput);
  for (const el of box.querySelectorAll("[data-fold]"))
    el.addEventListener("toggle", () => (opened[el.dataset.fold] = el.open));
}

// Sparar den aktiva lådan som rad (tomma rader sparas inte).
function commitActive(x) {
  const a = x.active;
  const i = x.rows.findIndex((r) => r.id === a.id);
  if (rowTotal(a) > 0) {
    if (i >= 0) x.rows[i] = fullRow(a);
    else x.rows.push(fullRow(a));
  } else if (i >= 0) x.rows.splice(i, 1);
}

// Välj låda för den aktiva raden. En låda som redan finns i utkastet öppnas för redigering;
// en låda med innehåll kräver att du bekräftar påfyllning. Inget befintligt flyttas.
function chooseBox(code, col = null) {
  const b = normBox(code);
  if (!b) return;
  const inDraft = effectiveRows(draft).find((r) => r.id !== draft.active.id && sameBox(r.box, b));
  if (inDraft) {
    picking = false;
    return change((x) => {
      commitActive(x);
      x.active = fullRow(inDraft);
      x.column = columnOf(inDraft.box) ?? x.column;
    });
  }
  const occ = (ctx?.occupied ?? []).find((o) => sameBox(o.location, b));
  let fill = false;
  if (occ) {
    const mixed = (occ.purchases ?? []).some((pid) => pid !== draft.purchase_id);
    const msg = `${b} innehåller redan ${occ.text}.\n\nFylla på ${b}? Inget befintligt flyttas.${mixed ? "\n\nTips: lägg det nya i en separat märkt påse om exemplaren inte går att skilja från det som redan ligger där, eller välj en ny låda." : ""}`;
    if (!confirm(msg)) return;
    fill = true;
  }
  const like = lookalikes(b, ctx?.known_locations ?? []);
  if (like.length && !occ && !confirm(`${like.join(", ")} finns redan. Är ${b} en annan låda?\n\nAvbryt om det är samma låda och välj ${like[0]} i stället.`)) return;
  picking = false;
  change((x) => {
    x.active = { ...x.active, box: b, fill };
    x.column = col || columnOf(b) || x.column;
  });
  rememberColumn(draft.column);
}

// ⭐ kan aldrig vara fler än antalet.
function setCount(row, k, n) {
  if (CATEGORIES[k]?.person) {
    const by = Math.min(999, Math.max(0, n)) - countOf(row, k);
    for (let i = 0; i < Math.abs(by); i++) stepPerson({ active: row }, `${k}|`, Math.sign(by));
    return;
  }
  row.counts[k] = Math.max(0, n);
  row.star[k] = Math.min(Number(row.star[k]) || 0, row.counts[k]);
}

function onClick(e) {
  const t = e.target.closest("button");
  if (!t) return;
  const ds = t.dataset;
  if (ds.inc) return change((x) => setCount(x.active, ds.inc, countOf(x.active, ds.inc) + 1));
  if (ds.inc5) return change((x) => setCount(x.active, ds.inc5, countOf(x.active, ds.inc5) + 5));
  if (ds.dec) return change((x) => setCount(x.active, ds.dec, countOf(x.active, ds.dec) - 1));
  if (ds.sinc) return change((x) => (x.active.star[ds.sinc] = Math.min(Number(x.active.counts[ds.sinc]) || 0, (Number(x.active.star[ds.sinc]) || 0) + 1)));
  if (ds.sdec) return change((x) => (x.active.star[ds.sdec] = Math.max(0, (Number(x.active.star[ds.sdec]) || 0) - 1)));
  if (ds.uinc) return change((x) => stepPerson(x, ds.uinc, 1));
  if (ds.udec) return change((x) => stepPerson(x, ds.udec, -1));
  if (ds.pstar)
    return change((x) => {
      const p = x.active.people.find((y) => `${y.cat}|${y.id ?? ""}` === ds.pstar);
      if (p) p.star = p.star ? 0 : p.n;
    });
  if (ds.pick) return pickPeople(ds.pick);
  if (ds.identify) return pickPeople(ds.identify, true);
  if (ds.oinc)
    return change((x) => {
      x.other[ds.oinc] = (Number(x.other[ds.oinc]) || 0) + 1;
      if (ds.oinc !== "kassation" && !x.other_loc[ds.oinc]) x.other_loc[ds.oinc] = x.active.box || null;
    });
  if (ds.odec) return change((x) => (x.other[ds.odec] = Math.max(0, (Number(x.other[ds.odec]) || 0) - 1)));
  if (ds.oloc) {
    const v = prompt(`Plats för ${LABEL[ds.oloc]}`, draft.other_loc[ds.oloc] ?? draft.active.box ?? "");
    if (v == null) return;
    return change((x) => (x.other_loc[ds.oloc] = normBox(v)));
  }
  if (ds.pinc) return change((x) => (x.parts[ds.pinc].qty = (Number(x.parts[ds.pinc].qty) || 0) + 1));
  if (ds.pdec) return change((x) => (x.parts[ds.pdec].qty = Math.max(0, (Number(x.parts[ds.pdec].qty) || 0) - 1)));
  if (ds.setbox) return chooseBox(ds.setbox, ds.col || null);
  if (ds.edit)
    return change((x) => {
      const r = x.rows.find((y) => y.id === ds.edit);
      if (!r) return;
      commitActive(x);
      x.active = fullRow(r);
      picking = false;
    });
  if (ds.boxphoto) return d.openBoxPhoto?.(ds.boxphoto);
  if (ds.ldel) return change((x) => x.large.splice(Number(ds.ldel), 1));
  switch (ds.rc) {
    case "pick":
      picking = !picking;
      return render();
    case "usebox":
      return chooseBox($("rc-boxin").value);
    case "nextbox":
      return change((x) => {
        const next = suggestAfter();
        commitActive(x);
        x.active = newRow(next);
        picking = false;
      });
    case "later":
    case "nomore":
      return answer(ds.rc === "nomore");
    case "recount":
      asking = null;
      return render();
    case "undo": {
      const prev = undo.pop();
      if (!prev) return;
      draft = { ...JSON.parse(prev), dirty: true, base_version: draft.base_version };
      writeLocal(draft);
      scheduleSave();
      return render();
    }
    case "addstall":
    case "addfordon":
      return change((x) => (x.large = [...(x.large ?? []), { id: rid(), kind: ds.rc === "addstall" ? "stall" : "fordon", model: "", location: "", completeness: "", calc: "", note: "" }]));
    case "addpart":
      return change((x) => x.parts.push({ article: "", qty: 0, location: x.active.box || null }));
    case "take":
      draft = { ...draft, ...conflict.data, purchase_id: draft.purchase_id, receipt_id: draft.receipt_id, base_version: conflict.version, dirty: false };
      if (!draft.active) draft.active = newRow(suggest());
      conflict = null;
      writeLocal(draft);
      setSave("Hämtade den nyare versionen", "ok");
      return render();
    case "keep":
      draft.base_version = conflict.version;
      conflict = null;
      draft.dirty = true;
      writeLocal(draft);
      scheduleSave(0);
      return render();
    case "done":
      return finish();
    case "review":
      return review();
    case "confirm":
      return confirmReceive();
    case "fillall":
      change(
        (x) => {
          for (const c of checked?.boxes ?? []) {
            if (!c.conflict) continue;
            for (const r of [...x.rows, x.active]) if (sameBox(r.box, c.location)) r.fill = true;
          }
        },
        { rerender: false },
      );
      return review();
    case "back":
      $("rc-review").innerHTML = "";
      $("rc").classList.remove("reviewing");
      return;
  }
}

// Pausa: allt sparas (rader, aktiv låda, mottagnings-ID). Visar om det bara finns i telefonen.
async function pause() {
  draft.paused_at = new Date().toISOString();
  draft.dirty = true;
  writeLocal(draft);
  clearTimeout(saveTimer);
  setSave("Sparar…", "local");
  // Utan nät väntar ingen: utkastet finns redan i telefonen och skickas senare.
  const ok = await Promise.race([saveRemote(), new Promise((res) => setTimeout(res, 4000, false))]);
  if (!live) return;
  const rows = effectiveRows(draft);
  const where = ok || !draft.dirty ? "Sparat på servern – du kan fortsätta på vilken enhet som helst." : "⚠️ Bara sparat i telefonen än – öppna inköpet med nät så skickas det.";
  d.status(`⏸ Pausat i ${draft.active.box || "lådan"}: ${rows.length} ${rows.length === 1 ? "låda" : "lådor"} i utkastet. ${where} `.trim());
  d.onDone(draft.purchase_id, false);
}

function onChange(e) {
  const t = e.target;
  if (t.dataset.reuse)
    return change((x) => (t.value ? (x.reuse[t.dataset.reuse] = { grp: t.value.split("|")[0], cat: t.value.split("|")[1] || null, row: x.active.id }) : delete x.reuse[t.dataset.reuse]), { rerender: false });
  if (t.id === "rc-photo") return photo(t);
  if (t.dataset.lcomp) return change((x) => (x.large[t.dataset.lcomp].completeness = t.value), { rerender: false });
  if (t.dataset.lcalc) return change((x) => (x.large[t.dataset.lcalc].calc = t.value), { rerender: false });
}

function onInput(e) {
  const t = e.target;
  const quiet = { rerender: false };
  const num = (v) => Math.max(0, Math.round(Number(v) || 0));
  if (t.dataset.num) return change((x) => setCount(x.active, t.dataset.num, num(t.value)), quiet);
  if (t.dataset.onum) return change((x) => (x.other[t.dataset.onum] = num(t.value)), quiet);
  if (t.dataset.partQty) return change((x) => (x.parts[t.dataset.partQty].qty = num(t.value)), quiet);
  if (t.dataset.partName) return change((x) => (x.parts[t.dataset.partName].article = t.value), quiet);
  if (t.id === "rc-kass") return change((x) => (x.kassation_reason = t.value), quiet);
  if (t.dataset.lmodel) return change((x) => (x.large[t.dataset.lmodel].model = t.value), quiet);
  if (t.dataset.lloc) return change((x) => (x.large[t.dataset.lloc].location = t.value), quiet);
  if (t.dataset.lnote) return change((x) => (x.large[t.dataset.lnote].note = t.value), quiet);
  if (t.id === "rc-note") return change((x) => (x.note = t.value), quiet);
  if (t.id === "rc-pcost") return change((x) => (x.parts_cost = t.value), quiet);
}

async function photo(input) {
  const file = input.files?.[0];
  input.value = "";
  if (!file) return;
  setSave("Laddar upp översiktsfoto…", "local");
  try {
    const r = await d.inv("receipt_photo", { receipt_id: draft.receipt_id, image: await d.shrinkImage(file) });
    change((x) => (x.image = r.image));
  } catch (err) {
    setSave(`⚠️ Fotot sparades inte: ${err.message}`, "warn");
  }
}

// Jämn fördelning i hela ören, som i workern: resten går till de första exemplaren.
export function splitText(totalOre, n, kr) {
  if (totalOre == null || !n) return "";
  const base = Math.floor(totalOre / n);
  const rest = totalOre - base * n;
  return rest ? `${rest} × ${kr(base + 1)} och ${n - rest} × ${kr(base)}` : `${n} × ${kr(base)}`;
}

// Klar: bokar direkt när inget behöver ett beslut. Annars visas granskningen med det som
// behöver redas ut (upptagen låda, annat antal än väntat, stall, exemplar från annonser).
let finishing = false;
async function finish() {
  if (finishing || confirming) return;
  finishing = true;
  d.status("Kontrollerar…");
  try {
    const r = await review({ quiet: true });
    if (!r || !live) return;
    if (!r.clear) return d.status("Kontrollera och bekräfta nedan.");
    d.status("");
    if (r.short) {
      asking = r.short;
      render();
      return window.scrollTo(0, 0);
    }
    // Allt du väntade på har kommit, eller fler än så: leveransen är klar.
    if (r.complete && !draft.delivered) change((x) => (x.delivered = true), { rerender: false });
    await confirmReceive();
  } finally {
    finishing = false;
  }
}

// Svaret på frågan om resten.
async function answer(nomore) {
  if (finishing || confirming) return;
  for (const b of document.querySelectorAll("#rc-ask button")) b.disabled = true;
  change((x) => (x.delivered = nomore), { rerender: false });
  await confirmReceive();
  if (draft && live && asking) {
    // Inget bokades (nätfel eller upptagen låda): tillbaka till räkningen, med beskedet kvar.
    asking = null;
    render();
  }
}

// Granskning: antal per låda, summa per grupp, övrigt innehåll och kostnaden för hela köpet.
// quiet: visa den bara om något behöver redas ut.
async function review({ quiet = false } = {}) {
  if (asking) {
    asking = null;
    render();
  }
  const { esc, kr } = d;
  const p = ctx?.purchase ?? {};
  const { rows, by, items } = totals();
  const booked = bookedCount();
  const o = draft.other;
  const pc = Number(draft.parts_cost) > 0 ? Math.round(Number(draft.parts_cost) * 100) : 0;
  const large = draft.large ?? [];
  const unclear = large.filter((l) => l.calc !== "med").length;
  const allItems = items + booked + large.length;
  const cost = p.cost_ore;
  const costLine =
    cost == null
      ? `inköpskostnaden saknas${large.length ? " – stall och fordon får okänd kostnad, inte noll" : ""}`
      : allItems
        ? `${kr(cost - pc)} fördelas lika på ${allItems} exemplar${booked ? ` (varav ${booked} redan bokade)` : ""}${large.length ? ` (varav ${large.length} stall/fordon)` : ""}: ${splitText(cost - pc, allItems, kr)}${pc ? ` · ${kr(pc)} avsatt för reservdelar` : ""} · preliminärt`
        : partsQty() || o.bags
          ? `${kr(cost)} ligger på reservdelarna`
          : `${kr(cost)} ofördelat`;
  const missingNames = draft.parts.some((l) => l.qty > 0 && !String(l.article).trim());
  const empty = !items && !large.length && !partsQty() && !o.bags && !o.utred && !o.kassation;
  const expected = p.item_count;
  const open = () => $("rc")?.classList.add("reviewing");
  if (!quiet) {
    $("rc-review").innerHTML = `<div class="rc-review"><h3>Granska mottagning</h3><p class="muted small">Kontrollerar lådorna…</p></div>`;
    open();
  }
  checked = rows.length ? await d.inv("box_check", { purchase_id: draft.purchase_id, receipt_id: draft.receipt_id, locations: rows.map((r) => r.box) }).catch(() => null) : null;
  if (!draft || !live) return null;
  const info = (b) => (checked?.boxes ?? []).find((c) => sameBox(c.location, b));
  const conflicts = rows.filter((r) => info(r.box)?.conflict && !r.fill);
  // Antalet avgörs av frågan om resten (färre) eller på partiets sida (fler).
  const got = countedNow();
  const want = wantNow();
  const short = expected && got < want && !draft.delivered ? { got, want } : null;
  const clear =
    !conflict && !conflicts.length && !missingNames && !empty && !large.length && !(ctx?.reuse ?? []).length && (!rows.length || Boolean(checked)) && !(checked?.boxes ?? []).some((c) => c.lookalikes?.length);
  const verdict = { clear, short, complete: Boolean(expected) && got >= want };
  if (quiet && clear) return verdict;
  open();
  // Hur stall och fordon påverkar fördelningen, från servern (räknar även tidigare bokade).
  let effect = "";
  if (large.length && cost != null) {
    const ask = (add, un) => d.inv("alloc_preview", { purchase_id: draft.purchase_id, add, unclear: un, ...(draft.parts_cost !== "" ? { parts_cost: draft.parts_cost } : {}) }).catch(() => null);
    const [withL, without] = await Promise.all([ask(items + large.length, unclear), ask(items, 0)]);
    const each = (x) => (x ? (x.min_ore === x.max_ore ? kr(x.min_ore) : `${kr(x.min_ore)}–${kr(x.max_ore)}`) : "–");
    if (withL?.after)
      effect = `<p class="small rc-effect">Med ${large.length} stall/fordon: ${withL.after.n} exemplar à ${each(withL.after)}${without?.after ? ` · utan: ${without.after.n} à ${each(without.after)}` : ""}.${unclear ? ` <b>Fördelningen markeras preliminär</b>: ${unclear} är inte med i budkalkylen eller okänt. Fastställ senare under Stall och fordon.` : ""}</p>`;
  }
  const other = [
    ...large.map((l) => [esc(LARGE_LABEL[l.kind] ?? l.kind), 1, [l.model ? esc(l.model) : null, l.location ? `📍 ${esc(normBox(l.location))}` : "utan plats", l.calc === "med" ? "med i budkalkylen" : l.calc === "utanför" ? "inte med i budkalkylen" : "okänt om budkalkylen", l.completeness ? esc(l.completeness.toLowerCase()) : null, "Ej kontrollerat"].filter(Boolean).join(" · ")]),
    partsQty() ? [`Räknade reservdelar`, partsQty(), draft.parts.filter((l) => l.qty > 0).map((l) => `${l.qty} ${esc(l.article || "?")}`).join(", ")] : null,
    o.bags ? [`Oräknade påsar`, o.bags, "räknas när du har tid"] : null,
    o.utred ? [`Utred`, o.utred, "spärrat tills du bedömt dem"] : null,
    o.kassation ? [`Kassation`, o.kassation, esc(draft.kassation_reason)] : null,
  ].filter(Boolean);
  $("rc-review").innerHTML = `<div class="rc-review">
    <h3>Granska mottagning</h3>
    <table class="bk-table"><tbody>
      ${rows
        .sort((x, y) => boxCompare(x.box, y.box))
        .map((r) => {
          const c = info(r.box);
          return `<tr><td><b>${esc(r.box || "utan plats")}</b> <span class="muted small">${esc(groupLine(r))}</span>${c?.occupied ? `<br><span class="small ${c.conflict && !r.fill ? "warn" : "muted"}">${c.conflict && !r.fill ? "⚠️ " : ""}innehåller redan ${esc(c.text)}${r.fill ? " · påfyllning" : ""}</span>` : ""}${c?.lookalikes?.length ? `<br><span class="small muted">möjlig dubbelbeteckning: ${esc(c.lookalikes.join(", "))}</span>` : ""}</td><td class="n"><b>${rowTotal(r)}</b></td></tr>`;
        })
        .join("") || `<tr><td class="muted">Inga exemplar i lådor</td><td class="n">0</td></tr>`}
      <tr><td>Summa per grupp<br><span class="muted small">${by.premium} premium, ${by.standard} standard, ${by.tillbehor} tillbehör</span></td><td class="n"><b>${items}</b></td></tr>
      ${other.map(([t, v, note]) => `<tr><td>${t}${note ? `<br><span class="muted small">${note}</span>` : ""}</td><td class="n"><b>${v}</b></td></tr>`).join("")}
    </tbody></table>
    ${expected ? `<p class="small">Väntat ${esc(expected)} st · ${items + booked} exemplar${o.bags ? " (en oräknad påse gör att det inte kan jämföras exakt)" : ""}</p>` : ""}
    <p class="small">Kostnad: ${costLine}</p>
    ${effect}
    ${conflicts.length ? `<div class="rc-conflict"><p class="small">⚠️ ${esc(conflicts.map((r) => r.box).join(", "))} har innehåll från annat. Fyll på (inget flyttas) eller byt låda med Redigera.</p><button type="button" class="secondary" data-rc="fillall">Fyll på ${esc(conflicts.map((r) => r.box).join(", "))}</button></div>` : ""}
    ${missingNames ? `<p class="hint">⚠️ Skriv vad varje reservdel är innan du bekräftar.</p>` : ""}
    <label class="l-check-line"><input id="rc-delivered" type="checkbox" ${draft.delivered ? "checked" : ""}> Allt är levererat (inget mer kommer)</label>
    <p class="hint">En full låda betyder inte att leveransen är klar. Kryssa bara om allt i paketet är mottaget.</p>
    <div class="l-row"><button type="button" class="secondary" data-rc="back">Tillbaka</button><button type="button" class="primary big" data-rc="confirm" ${missingNames || empty || conflicts.length ? "disabled" : ""}>Bekräfta mottagning</button></div>
  </div>`;
  $("rc-delivered").addEventListener("change", (e) => change((x) => (x.delivered = e.target.checked), { rerender: false }));
  $("rc-review").scrollIntoView({ behavior: "smooth", block: "start" });
  return verdict;
}

// Antal utan kategori går som förut per grupp, övriga per kategori, ⭐ och modell.
const sendLines = (lines) => ({
  counts: Object.fromEntries(GROUP_KEYS.map((g) => [g, sumLines(lines, (l) => !l.category && l.grp === g)])),
  lines: lines.filter((l) => l.category && l.n > 0).map((l) => ({ category: l.category, premium: l.grp === "premium", n: l.n, ...(l.person_id ? { person_id: l.person_id, person_name: l.person_name } : {}) })),
});

// Bodyn till receive_groups: lådrader med nya exemplar per grupp, och återanvända exemplar
// knutna till exakt en rad.
export function confirmBody(dr) {
  const rows = effectiveRows(dr);
  const reuse = [];
  const lines = new Map(rows.map((r) => [r.id, rowLines(r)]));
  for (const [item_id, v] of Object.entries(dr.reuse ?? {})) {
    if (!v?.grp) continue;
    // Ett exemplar som redan finns ersätter ett av de räknade: samma kategori först, annars
    // samma grupp. Kategori och modell följer bara med när de är entydiga i lådan.
    const fits = (l) => l.n > 0 && l.grp === v.grp && (!v.cat || l.category === v.cat);
    let row = rows.find((r) => r.id === v.row);
    // Utan vald låda: första lådan med plats för gruppen, annars första lådan.
    if (!row) row = rows.find((r) => lines.get(r.id).some(fits)) ?? rows[0] ?? null;
    const mine = row ? lines.get(row.id) : [];
    const exact = mine.filter(fits);
    const hits = exact.length ? exact : mine.filter((l) => l.n > 0 && v.cat && l.category === v.cat);
    const only = hits.length === 1 ? hits[0] : null;
    if (hits.length) hits.at(-1).n--;
    const category = v.cat ?? only?.category ?? null;
    reuse.push({ item_id, grp: v.grp, row_id: row?.id ?? null, ...(category ? { category } : {}), ...(only?.person_id ? { person_id: only.person_id, person_name: only.person_name } : {}) });
  }
  const loc = (k) => dr.other_loc?.[k] || rows[0]?.box || dr.active?.box || null;
  return {
    v: 3,
    purchase_id: dr.purchase_id,
    receipt_id: dr.receipt_id,
    location: rows[0]?.box || dr.active?.box || null,
    boxes: rows.map((r) => ({ row_id: r.id, location: r.box || null, fill: Boolean(r.fill), ...sendLines(lines.get(r.id)) })),
    reuse,
    parts: dr.parts.filter((l) => Number(l.qty) > 0).map((l) => ({ article: l.article, qty: Number(l.qty), location: l.location || loc("bags") })),
    bags: { count: Number(dr.other.bags) || 0, location: loc("bags") },
    utred: { count: Number(dr.other.utred) || 0, location: loc("utred") },
    kassation: { count: Number(dr.other.kassation) || 0, reason: dr.kassation_reason || undefined },
    note: dr.note || null,
    image: dr.image || null,
    delivered: Boolean(dr.delivered),
    // Stall och fordon: ett exemplar per post, egen valfri plats, aldrig i lådans räknare.
    large: (dr.large ?? []).map((l) => ({ row_id: l.id, kind: l.kind, location: normBox(l.location) || null, calc: l.calc || null, note: l.note || null, title: l.model || null, model_number: /(?<!\d)\d{5}(?!\d)/.exec(l.model ?? "")?.[0] ?? null, completeness: l.completeness || null })),
    ...(dr.parts_cost !== "" && dr.parts_cost != null ? { parts_cost: dr.parts_cost } : {}),
  };
}

async function confirmReceive() {
  if (confirming) return;
  const btn = document.querySelector('[data-rc="confirm"]');
  if (btn) btn.disabled = true;
  confirming = true;
  clearTimeout(saveTimer);
  await inflight;
  try {
    await sendConfirm(btn);
  } finally {
    confirming = false;
    if (draft?.dirty) scheduleSave();
  }
}

async function sendConfirm(btn) {
  const body = confirmBody(draft);
  d.status("Tar emot…");
  // Under en uppdatering kan appen vara nyare än servern, som då inte förstår kategorierna.
  if (!ctx?.lines) ctx = (await d.inv("receive_context", { purchase_id: draft.purchase_id }).catch(() => null)) ?? ctx;
  if (!ctx?.lines) {
    d.status("⚠️ Servern svarar inte eller uppdateras just nu. Utkastet ligger kvar – försök igen om en stund.");
    if (btn) btn.disabled = false;
    return;
  }
  // Samma mottagnings-ID vid varje försök: ett nytt försök efter nätfel ger samma resultat.
  let r = null;
  for (let i = 0; i < 3 && !r; i++) {
    try {
      r = await d.inv("receive_groups", body);
    } catch (err) {
      if (i === 2 || !/fetch|network|nät|timeout|abort|överbelast|overloaded/i.test(err.message)) {
        d.status(`⚠️ ${err.message}. Utkastet ligger kvar – tryck Bekräfta igen, inget blir dubbelt.`);
        if (btn) btn.disabled = false;
        return;
      }
      await new Promise((res) => setTimeout(res, 1500 * (i + 1)));
    }
  }
  if (r.blocked) {
    // En låda fick innehåll under tiden (t.ex. från en annan enhet): visa och låt dig välja.
    d.status(`⛔ ${r.error}`);
    if (ctx && r.box_conflicts) for (const c of r.box_conflicts) if (!ctx.occupied.some((o) => sameBox(o.location, c.location))) ctx.occupied.push({ location: c.location, text: c.text, purchases: [] });
    return review();
  }
  clearLocal(draft.purchase_id);
  clearResume((x) => x.kind === "receive" && x.purchase_id === draft.purchase_id);
  rememberColumn(columnOf(effectiveRows(draft).at(-1)?.box));
  const ids = r.created ?? [];
  const sold = r.affected_sold?.length ? ` · ${r.affected_sold.length} redan sålda fick ny kostnad` : "";
  const boxes = (r.summary?.boxes ?? []).map((b) => b.location).filter(Boolean);
  const text = `✓ ${r.short_code ?? r.batch_code}: ${r.summary?.text ?? `${ids.length} exemplar`}${ids.length ? ` (${ids[0]}${ids.length > 1 ? `–${ids[ids.length - 1]}` : ""})` : ""}${boxes.length ? ` i ${boxes.join(", ")}` : ""}${r.repeated ? " · redan mottaget" : ""}${sold}`;
  draft = null;
  // Har du redan gått tillbaka visas beskedet där du är.
  if (!live) return d.status(text);
  d.onDone(r.purchase_id, true, { n: ids.length, boxes: [...new Set(boxes)], text: text.slice(2) });
}

// Finns ett påbörjat utkast i telefonen för inköpet?
export function hasLocalDraft(pid) {
  const l = readLocal(pid);
  if (!l) return false;
  return Boolean(effectiveRows(l).length || l.large?.length || Object.values(l.other ?? {}).some((x) => x > 0) || (l.parts ?? []).length);
}
