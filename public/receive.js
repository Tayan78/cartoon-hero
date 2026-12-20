// Ta emot och sortera ett inköp, en låda i taget, byggt för iPhone i korta pass.
//
// Du fyller en aktiv låda (A1, A2 …) med premium, standard och tillbehör. "Klar med lådan"
// sparar raden och nästa låda börjar på noll. Allt sparas direkt i telefonen och, en stund
// senare, som utkast på servern. Utkastet påverkar varken saldo eller resultat.
// Mottagnings-ID:t skapas en gång per utkast, så en bekräftelse som skickas igen
// (dubbeltryck, nätet bröts efter svaret) ger samma mottagning. En äldre version från en
// annan enhet skriver aldrig över en nyare.
import { boxCompare, columnOf, lookalikes, nextColumn, nextFree, normBox, sameBox } from "./boxes.js";
import { clearResume, setResume } from "./resume.js";

const BOX_GROUPS = [
  { key: "premium", label: "Premium", hint: "ryttare, fjordingar, samlarobjekt" },
  { key: "standard", label: "Standard", hint: "övriga hästar, föl och djur" },
  { key: "tillbehor", label: "Tillbehör", hint: "säljbara sadlar, träns, täcken" },
];
const OTHER = [
  { key: "bags", label: "Oräknad påse", hint: "blandat smått, räknas senare" },
  { key: "utred", label: "Utred", hint: "osäkert skick eller okänd modell" },
  { key: "kassation", label: "Kassation", hint: "oanvändbart, inget saldo" },
];
const KEYS = BOX_GROUPS.map((g) => g.key);
const LABEL = Object.fromEntries([...BOX_GROUPS, ...OTHER].map((g) => [g.key, g.label]));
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
const zero = () => ({ premium: 0, standard: 0, tillbehor: 0 });
const sum = (c) => KEYS.reduce((a, k) => a + (Number(c?.[k]) || 0), 0);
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
  if (old?.v === 2) return { ...old, large: Array.isArray(old.large) ? old.large : [] };
  if (!old) return old;
  const c = old.counts ?? {};
  const rows = [];
  for (const g of KEYS) {
    const n = Number(c[g]) || 0;
    if (!n) continue;
    const box = normBox(old.group_loc?.[g] || old.location) ?? "";
    let row = rows.find((r) => r.box === box);
    if (!row) rows.push((row = { id: rid(), box, counts: zero() }));
    row.counts[g] += n;
  }
  const reuse = {};
  for (const [id, v] of Object.entries(old.reuse ?? {})) {
    const grp = typeof v === "string" ? v : v?.grp;
    if (grp) reuse[id] = { grp, row: typeof v === "object" ? v.row ?? null : rows.find((r) => r.counts[grp] > 0)?.id ?? null };
  }
  return {
    v: 2,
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
    v: 2,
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
  return rows.filter((r) => sum(r.counts) > 0);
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

export async function openReceive(deps, purchaseId) {
  d = deps;
  undo = [];
  conflict = null;
  picking = false;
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
  if (!draft.active) draft.active = { id: rid(), box: suggest(), counts: zero() };
  setSave(draft.dirty ? "Inte sparat på servern än – sparas när nätet finns" : draft.base_version ? "Sparat" : "", draft.dirty ? "warn" : "ok");
  render();
  if (draft.dirty) scheduleSave(0);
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

async function saveRemote() {
  if (saving || !draft?.dirty || conflict) return false;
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

const act = () => draft.active.counts;
const reusedIn = (rowId, g) => Object.values(draft.reuse ?? {}).filter((x) => x.grp === g && x.row === rowId).length;
const partsQty = () => draft.parts.reduce((a, l) => a + (Number(l.qty) || 0), 0);
const groupLine = (c) => KEYS.filter((k) => c[k]).map((k) => `${c[k]} ${LABEL[k].toLowerCase()}`).join(", ");

function totals() {
  const rows = effectiveRows(draft);
  const by = zero();
  for (const r of rows) for (const k of KEYS) by[k] += Number(r.counts[k]) || 0;
  return { rows, by, items: sum(by) };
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

function render() {
  const box = $("l-batch");
  if (!box || !draft) return;
  const { esc, kr } = d;
  const p = ctx?.purchase ?? { id: draft.purchase_id };
  const a = draft.active;
  const rows = effectiveRows(draft);
  const next = suggestAfter();
  const counter = (g) => `<div class="rc-row" data-g="${g.key}">
      <div class="rc-label"><b>${g.label}</b><span class="muted small">${g.hint}${reusedIn(a.id, g.key) ? ` · varav ${reusedIn(a.id, g.key)} från annonser` : ""}</span></div>
      <div class="rc-count">
        <button type="button" class="rc-btn" data-dec="${g.key}" aria-label="En mindre ${g.label}">−</button>
        <input type="number" inputmode="numeric" min="0" class="rc-num" data-num="${g.key}" value="${Number(a.counts[g.key]) || 0}" aria-label="${g.label}">
        <button type="button" class="rc-btn" data-inc="${g.key}" aria-label="En till ${g.label}">+</button>
      </div>
    </div>`;
  box.innerHTML = `<div class="home-card rc" id="rc">
    <div class="hc-head"><b>${esc(p.title ?? "Inköp")} · ${kr(p.cost_ore)}</b><button type="button" class="link" data-rc="close">Stäng</button></div>
    ${p.item_count ? `<p class="small muted">Väntat ${esc(p.item_count)} st${p.url ? ` · <a href="${esc(p.url)}" target="_blank" rel="noopener">annonsen</a>` : ""}</p>` : ""}
    <p id="rc-save" class="rc-save ${saveState.kind}">${esc(saveState.text)}</p>
    ${
      conflict
        ? `<div class="rc-conflict"><p class="small">⚠️ En nyare version sparades ${esc(d.sthlm(conflict.updated_at))}${conflict.device ? ` (${esc(conflict.device)})` : ""}.</p>
           <div class="l-row"><button type="button" class="primary" data-rc="take">Använd den</button><button type="button" class="secondary" data-rc="keep">Behåll min</button></div></div>`
        : ""
    }
    <div class="rc-active"><span class="small muted">Aktiv låda</span> <b id="rc-box" class="rc-boxcode">${esc(a.box || "–")}</b>${a.fill ? ` <span class="pill wait">påfyllning</span>` : ""} <button type="button" class="link" data-rc="pick">Byt plats</button></div>
    ${picking ? pickBlock() : ""}
    <div class="rc-groups">${BOX_GROUPS.map(counter).join("")}</div>
    <p class="rc-inbox">I ${esc(a.box || "lådan")}: <b id="rc-inbox">${sum(a.counts)}</b></p>
    <button type="button" class="primary big" data-rc="nextbox" id="rc-next">Klar med ${esc(a.box || "lådan")} – fortsätt till ${esc(next)}</button>
    <div class="l-row"><button type="button" class="secondary" data-rc="pause">Pausa</button><button type="button" class="secondary" data-rc="review">Granska mottagning</button></div>
    ${boxList(rows)}
    ${otherBlock()}
    ${largeBlock()}
    ${(ctx?.reuse ?? []).length ? reuseBlock() : ""}
    <details class="fold"><summary>Översiktsfoto, anteckning och reservdelsbelopp</summary>
      <label class="l-file secondary">📷 ${draft.image ? "Byt översiktsfoto" : "Översiktsfoto (frivilligt)"}<input id="rc-photo" type="file" accept="image/*" capture="environment" hidden></label>
      ${draft.image ? `<img class="rc-thumb" src="${esc(draft.image)}" alt="Översiktsfoto">` : ""}
      <label class="field"><span>Avvikelse mot annonsen eller anteckning</span><input id="rc-note" value="${esc(draft.note)}"></label>
      <label class="field"><span>Belopp du betalat särskilt för reservdelar (kr, dras av före fördelningen)</span><input id="rc-pcost" type="number" inputmode="decimal" min="0" value="${esc(draft.parts_cost)}"></label>
    </details>
    <div id="rc-review"></div>
    <div class="rc-bar"><button type="button" class="secondary" data-rc="undo" ${undo.length ? "" : "disabled"}>↶ Ångra</button><span id="rc-sum" class="small">${esc(summaryText())}</span></div>
  </div>`;
  wire();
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
  if (!rows.length && !booked.length) return "";
  return `<div class="rc-boxes"><b>Lådor</b>
    ${rows
      .sort((x, y) => boxCompare(x.box, y.box))
      .map(
        (r) => `<div class="rc-boxrow${r.id === draft.active.id ? " on" : ""}"><span><b>${esc(r.box || "utan plats")}</b> · ${esc(groupLine(r.counts))} · ${sum(r.counts)} st <span class="pill wait">utkast</span></span>${r.id === draft.active.id ? `<span class="muted small">aktiv</span>` : `<button type="button" class="link" data-edit="${esc(r.id)}">Redigera</button>`}</div>`,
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
  return `<details class="fold" ${has ? "open" : ""}><summary>Reservdelar, påse, utred och kassation${has ? ` (${[partsQty() && `${partsQty()} delar`, o.bags && `${o.bags} påse`, o.utred && `${o.utred} utred`, o.kassation && `${o.kassation} kasserade`].filter(Boolean).join(", ")})` : ""}</summary>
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
export const LARGE_LABEL = { stall: "Stall och byggnader", fordon: "Fordon" };
function largeBlock() {
  const { esc } = d;
  const list = draft.large ?? [];
  return `<details class="fold rc-large" ${list.length ? "open" : ""}><summary>Stall och fordon${list.length ? ` (${list.length})` : ""}</summary>
    <p class="hint">Ett exemplar var. Modell och kompletthet kan vara okänt: de väntar på genomgång utan att hindra fotograferingen av resten.</p>
    ${list
      .map(
        (l, i) => `<div class="rc-largerow">
        <div class="l-row"><b>${esc(LARGE_LABEL[l.kind] ?? l.kind)}</b><button type="button" class="link small" data-ldel="${i}" aria-label="Ta bort">✕ Ta bort</button></div>
        <input data-lloc="${i}" value="${esc(l.location ?? "")}" placeholder="Plats, valfri (t.ex. STALL-1)" autocapitalize="characters" aria-label="Plats">
        <select data-lcalc="${i}" aria-label="Budkalkyl">
          <option value="" ${!l.calc ? "selected" : ""}>Okänt om det var med i budkalkylen</option>
          <option value="med" ${l.calc === "med" ? "selected" : ""}>Med i budkalkylen</option>
          <option value="utanför" ${l.calc === "utanför" ? "selected" : ""}>Inte med i budkalkylen</option>
        </select>
        <input data-lnote="${i}" value="${esc(l.note ?? "")}" placeholder="Anteckning (frivilligt), t.ex. modell om du vet" aria-label="Anteckning">
      </div>`,
      )
      .join("")}
    <div class="l-row"><button type="button" class="secondary" data-rc="addstall">＋ Stall och byggnader</button><button type="button" class="secondary" data-rc="addfordon">＋ Fordon</button></div>
  </details>`;
}

function reuseBlock() {
  const { esc } = d;
  const rows = effectiveRows(draft);
  const where = (v) => (v?.row ? rows.find((r) => r.id === v.row)?.box ?? draft.active.box : null);
  return `<details class="fold"><summary>${ctx.reuse.length} exemplar finns redan från dina annonser i inköpet</summary>
    <p class="hint">Återanvänds i stället för att skapas igen. Räkna dem i lådan som vanligt; appen skapar bara det som saknas. Ett val gäller den aktiva lådan.</p>
    ${ctx.reuse
      .map(
        (r) => `<label class="l-item rc-reuse">${r.image ? `<img class="l-thumb" src="${esc(r.image)}" alt="" loading="lazy">` : `<span class="l-thumb l-nothumb">📷</span>`}<span><b>${esc(r.id)}</b> ${esc(r.title ?? "")}${where(draft.reuse[r.id]) ? ` · 📍 ${esc(where(draft.reuse[r.id]))}` : ""}</span>
        <select data-reuse="${esc(r.id)}"><option value="">Inte med</option>${KEYS.map((g) => `<option value="${g}" ${draft.reuse[r.id]?.grp === g ? "selected" : ""}>${LABEL[g]}</option>`).join("")}</select></label>`,
      )
      .join("")}
  </details>`;
}

function renderBar() {
  const s = $("rc-sum");
  if (s) s.textContent = summaryText();
  const i = $("rc-inbox");
  if (i) i.textContent = String(sum(act()));
  const u = document.querySelector('[data-rc="undo"]');
  if (u) u.disabled = !undo.length;
}

function wire() {
  const box = $("rc");
  box.addEventListener("click", onClick);
  box.addEventListener("change", onChange);
  box.addEventListener("input", onInput);
}

// Sparar den aktiva lådan som rad (tomma rader sparas inte).
function commitActive(x) {
  const a = x.active;
  const i = x.rows.findIndex((r) => r.id === a.id);
  if (sum(a.counts) > 0) {
    if (i >= 0) x.rows[i] = { ...a, counts: { ...a.counts } };
    else x.rows.push({ ...a, counts: { ...a.counts } });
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
      x.active = { ...inDraft, counts: { ...inDraft.counts } };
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

function onClick(e) {
  const t = e.target.closest("button");
  if (!t) return;
  const ds = t.dataset;
  if (ds.inc) return change((x) => (x.active.counts[ds.inc] = (Number(x.active.counts[ds.inc]) || 0) + 1));
  if (ds.dec) return change((x) => (x.active.counts[ds.dec] = Math.max(0, (Number(x.active.counts[ds.dec]) || 0) - 1)));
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
      x.active = { ...r, counts: { ...r.counts } };
      picking = false;
    });
  if (ds.boxphoto) return d.openBoxPhoto?.(ds.boxphoto);
  if (ds.ldel) return change((x) => x.large.splice(Number(ds.ldel), 1));
  switch (ds.rc) {
    case "close":
      clearTimeout(saveTimer);
      if (draft.dirty) saveRemote();
      return d.onDone(draft.purchase_id, false);
    case "pick":
      picking = !picking;
      return render();
    case "usebox":
      return chooseBox($("rc-boxin").value);
    case "nextbox":
      return change((x) => {
        const next = suggestAfter();
        commitActive(x);
        x.active = { id: rid(), box: next, counts: zero() };
        picking = false;
      });
    case "pause":
      return pause();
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
      return change((x) => (x.large = [...(x.large ?? []), { id: rid(), kind: ds.rc === "addstall" ? "stall" : "fordon", location: "", calc: "", note: "" }]));
    case "addpart":
      return change((x) => x.parts.push({ article: "", qty: 0, location: x.active.box || null }));
    case "take":
      draft = { ...draft, ...conflict.data, purchase_id: draft.purchase_id, receipt_id: draft.receipt_id, base_version: conflict.version, dirty: false };
      if (!draft.active) draft.active = { id: rid(), box: suggest(), counts: zero() };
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
  const ok = await saveRemote();
  const rows = effectiveRows(draft);
  const where = ok || !draft.dirty ? "Sparat på servern – du kan fortsätta på vilken enhet som helst." : "⚠️ Bara sparat i telefonen än – öppna inköpet med nät så skickas det.";
  d.status(`⏸ Pausat i ${draft.active.box || "lådan"}: ${rows.length} ${rows.length === 1 ? "låda" : "lådor"} i utkastet. ${where} Fortsätt med Ta emot och sortera.`);
  d.onDone(draft.purchase_id, false);
}

function onChange(e) {
  const t = e.target;
  if (t.dataset.reuse)
    return change((x) => (t.value ? (x.reuse[t.dataset.reuse] = { grp: t.value, row: x.active.id }) : delete x.reuse[t.dataset.reuse]), { rerender: false });
  if (t.id === "rc-photo") return photo(t);
  if (t.dataset.lcalc) return change((x) => (x.large[t.dataset.lcalc].calc = t.value), { rerender: false });
}

function onInput(e) {
  const t = e.target;
  const quiet = { rerender: false };
  const num = (v) => Math.max(0, Math.round(Number(v) || 0));
  if (t.dataset.num) return change((x) => (x.active.counts[t.dataset.num] = num(t.value)), quiet);
  if (t.dataset.onum) return change((x) => (x.other[t.dataset.onum] = num(t.value)), quiet);
  if (t.dataset.partQty) return change((x) => (x.parts[t.dataset.partQty].qty = num(t.value)), quiet);
  if (t.dataset.partName) return change((x) => (x.parts[t.dataset.partName].article = t.value), quiet);
  if (t.id === "rc-kass") return change((x) => (x.kassation_reason = t.value), quiet);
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

// Granskning: antal per låda, summa per grupp, övrigt innehåll och kostnaden för hela köpet.
async function review() {
  const { esc, kr } = d;
  const p = ctx?.purchase ?? {};
  const { rows, by, items } = totals();
  const booked = (ctx?.booked ?? []).reduce((a, b) => a + KEYS.reduce((s, k) => s + (b.counts?.[k] ?? 0), 0) + (b.counts?.["äldre"] ?? 0), 0);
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
  $("rc-review").innerHTML = `<div class="rc-review"><h3>Granska mottagning</h3><p class="muted small">Kontrollerar lådorna…</p></div>`;
  $("rc").classList.add("reviewing");
  checked = rows.length ? await d.inv("box_check", { purchase_id: draft.purchase_id, receipt_id: draft.receipt_id, locations: rows.map((r) => r.box) }).catch(() => null) : null;
  const info = (b) => (checked?.boxes ?? []).find((c) => sameBox(c.location, b));
  const conflicts = rows.filter((r) => info(r.box)?.conflict && !r.fill);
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
    ...large.map((l) => [esc(LARGE_LABEL[l.kind] ?? l.kind), 1, [l.location ? `📍 ${esc(normBox(l.location))}` : "utan plats", l.calc === "med" ? "med i budkalkylen" : l.calc === "utanför" ? "inte med i budkalkylen" : "okänt om budkalkylen", "Ej kontrollerat"].join(" · ")]),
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
          return `<tr><td><b>${esc(r.box || "utan plats")}</b> <span class="muted small">${esc(groupLine(r.counts))}</span>${c?.occupied ? `<br><span class="small ${c.conflict && !r.fill ? "warn" : "muted"}">${c.conflict && !r.fill ? "⚠️ " : ""}innehåller redan ${esc(c.text)}${r.fill ? " · påfyllning" : ""}</span>` : ""}${c?.lookalikes?.length ? `<br><span class="small muted">möjlig dubbelbeteckning: ${esc(c.lookalikes.join(", "))}</span>` : ""}</td><td class="n"><b>${sum(r.counts)}</b></td></tr>`;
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
}

// Bodyn till receive_groups: lådrader med nya exemplar per grupp, och återanvända exemplar
// knutna till exakt en rad.
export function confirmBody(dr) {
  const rows = effectiveRows(dr);
  const reuse = [];
  const used = new Map(rows.map((r) => [r.id, zero()]));
  for (const [item_id, v] of Object.entries(dr.reuse ?? {})) {
    if (!v?.grp) continue;
    let row = rows.find((r) => r.id === v.row);
    // Utan vald låda: första lådan med plats för gruppen, annars första lådan.
    if (!row) row = rows.find((r) => (r.counts[v.grp] ?? 0) > used.get(r.id)[v.grp]) ?? rows[0] ?? null;
    if (row) used.get(row.id)[v.grp]++;
    reuse.push({ item_id, grp: v.grp, row_id: row?.id ?? null });
  }
  const loc = (k) => dr.other_loc?.[k] || rows[0]?.box || dr.active?.box || null;
  return {
    purchase_id: dr.purchase_id,
    receipt_id: dr.receipt_id,
    location: rows[0]?.box || dr.active?.box || null,
    boxes: rows.map((r) => ({ row_id: r.id, location: r.box || null, fill: Boolean(r.fill), counts: Object.fromEntries(KEYS.map((k) => [k, Math.max(0, (Number(r.counts[k]) || 0) - used.get(r.id)[k])])) })),
    reuse,
    parts: dr.parts.filter((l) => Number(l.qty) > 0).map((l) => ({ article: l.article, qty: Number(l.qty), location: l.location || loc("bags") })),
    bags: { count: Number(dr.other.bags) || 0, location: loc("bags") },
    utred: { count: Number(dr.other.utred) || 0, location: loc("utred") },
    kassation: { count: Number(dr.other.kassation) || 0, reason: dr.kassation_reason || undefined },
    note: dr.note || null,
    image: dr.image || null,
    delivered: Boolean(dr.delivered),
    // Stall och fordon: ett exemplar per post, egen valfri plats, aldrig i lådans räknare.
    large: (dr.large ?? []).map((l) => ({ row_id: l.id, kind: l.kind, location: normBox(l.location) || null, calc: l.calc || null, note: l.note || null })),
    ...(dr.parts_cost !== "" && dr.parts_cost != null ? { parts_cost: dr.parts_cost } : {}),
  };
}

async function confirmReceive() {
  const btn = document.querySelector('[data-rc="confirm"]');
  if (btn) btn.disabled = true;
  const body = confirmBody(draft);
  d.status("Tar emot…");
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
  d.status(`✓ ${r.short_code ?? r.batch_code}: ${r.summary?.text ?? `${ids.length} exemplar`}${ids.length ? ` (${ids[0]}${ids.length > 1 ? `–${ids[ids.length - 1]}` : ""})` : ""}${boxes.length ? ` i ${boxes.join(", ")}` : ""}${r.repeated ? " · redan mottaget" : ""}${sold}`);
  draft = null;
  d.onDone(r.purchase_id, true);
}

// Finns ett påbörjat utkast i telefonen för inköpet?
export function hasLocalDraft(pid) {
  const l = readLocal(pid);
  if (!l) return false;
  return Boolean(effectiveRows(l).length || Object.values(l.other ?? {}).some((x) => x > 0) || (l.parts ?? []).length);
}
