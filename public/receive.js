// Ta emot ett inköp i grupper, byggt för iPhone i korta pass.
//
// Allt du trycker sparas direkt i telefonen och, en stund senare, som utkast på servern.
// Utkastet påverkar varken saldo eller resultat. Mottagnings-ID:t skapas en gång per
// utkast, så en bekräftelse som skickas igen (dubbeltryck, nätet bröts efter svaret)
// ger samma mottagning. En äldre version från en annan enhet skriver aldrig över en nyare.
const GROUPS = [
  { key: "premium", label: "Premium", hint: "ryttare, fjordingar, samlarobjekt", always: true },
  { key: "standard", label: "Standard", hint: "övriga hästar, föl och djur", always: true },
  { key: "tillbehor", label: "Tillbehör", hint: "säljbara sadlar, träns, täcken" },
  { key: "bags", label: "Oräknad påse", hint: "blandat smått, räknas senare" },
  { key: "utred", label: "Utred", hint: "osäkert skick eller okänd modell" },
  { key: "kassation", label: "Kassation", hint: "oanvändbart, inget saldo" },
];
const MOVABLE = ["premium", "standard", "tillbehor", "utred", "kassation"];
const SAVE_DELAY = 1500;

let d; // deps: { inv, esc, kr, status, shrinkImage, sthlm, onDone }
let ctx = null; // receive_context
let draft = null;
let undo = [];
let saveTimer = 0;
let saving = false;
let saveState = { text: "", kind: "" };
let conflict = null;

const $ = (id) => document.getElementById(id);
const key = (pid) => `lager_receive_${pid}`;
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
    return JSON.parse(localStorage.getItem(key(pid)) || "null");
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
const lastDefaults = () => {
  try {
    return JSON.parse(localStorage.getItem("lager_receive_defaults") || "{}");
  } catch {
    return {};
  }
};
const saveDefaults = (x) => {
  try {
    localStorage.setItem("lager_receive_defaults", JSON.stringify({ ...lastDefaults(), ...x }));
  } catch {}
};

function newDraft(pid) {
  const def = lastDefaults();
  return {
    purchase_id: pid,
    receipt_id: `R${pid}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
    base_version: 0,
    dirty: false,
    counts: { premium: 0, standard: 0, tillbehor: 0, bags: 0, utred: 0, kassation: 0 },
    shown: def.shown ?? [],
    location: def.location ?? "",
    group_loc: {},
    parts: [],
    kassation_reason: "",
    note: "",
    image: null,
    reuse: {},
    delivered: false,
    parts_cost: "",
  };
}

// Data som skickas till servern (utan lokala fält).
const payload = (dr) => ({ counts: dr.counts, shown: dr.shown, location: dr.location, group_loc: dr.group_loc, parts: dr.parts, kassation_reason: dr.kassation_reason, note: dr.note, image: dr.image, reuse: dr.reuse, delivered: dr.delivered, parts_cost: dr.parts_cost });

export async function openReceive(deps, purchaseId) {
  d = deps;
  undo = [];
  conflict = null;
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
  const server = ctx?.draft;
  if (local && server && server.receipt_id === local.receipt_id && server.version > local.base_version) {
    if (local.dirty) conflict = server;
    else draft = { ...local, ...server.data, base_version: server.version, dirty: false };
  }
  if (!draft || draft.purchase_id !== purchaseId) draft = local ?? (server ? { ...newDraft(purchaseId), ...server.data, receipt_id: server.receipt_id, base_version: server.version } : newDraft(purchaseId));
  if (!draft.reuse || !Object.keys(draft.reuse).length) for (const r of ctx?.reuse ?? []) (draft.reuse ??= {})[r.id] = "standard";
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
  writeLocal(draft);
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
  if (saving || !draft?.dirty || conflict) return;
  saving = true;
  const sent = JSON.stringify(payload(draft));
  try {
    const r = await d.inv("receive_draft_save", { purchase_id: draft.purchase_id, receipt_id: draft.receipt_id, data: payload(draft), base_version: draft.base_version, device: device() });
    if (r.done) {
      clearLocal(draft.purchase_id);
      setSave("Redan mottaget", "ok");
    } else if (r.conflict) {
      conflict = r.draft;
      render();
    } else {
      draft.base_version = r.version;
      if (JSON.stringify(payload(draft)) === sent) draft.dirty = false;
      writeLocal(draft);
      setSave(`Sparat ${d.sthlm(r.updated_at).slice(11)}`, "ok");
      if (draft.dirty) scheduleSave();
    }
  } catch {
    setSave("⚠️ Bara sparat i telefonen – försöker igen", "warn");
    scheduleSave(8000);
  } finally {
    saving = false;
  }
}

const n = (k) => draft.counts[k] ?? 0;
const reusedBy = (g) => Object.values(draft.reuse ?? {}).filter((x) => x === g).length;
const partsQty = () => draft.parts.reduce((a, l) => a + (Number(l.qty) || 0), 0);

function summaryText() {
  const items = n("premium") + n("standard") + n("tillbehor");
  const bits = [`${items} exemplar`];
  if (partsQty()) bits.push(`${partsQty()} räknade delar`);
  if (n("bags")) bits.push(`${n("bags")} oräknad${n("bags") === 1 ? "" : "e"} påse${n("bags") === 1 ? "" : "ar"}`);
  if (n("utred")) bits.push(`${n("utred")} att utreda`);
  if (n("kassation")) bits.push(`${n("kassation")} kasserade`);
  return bits.join(", ");
}

function render() {
  const box = $("l-batch");
  if (!box || !draft) return;
  const { esc, kr } = d;
  const p = ctx?.purchase ?? { id: draft.purchase_id };
  const shown = (g) => g.always || draft.shown.includes(g.key) || n(g.key) > 0;
  const recent = [...new Set([draft.location, ...(ctx?.recent_locations ?? [])].filter(Boolean))].slice(0, 6);
  const row = (g) => `<div class="rc-row" data-g="${g.key}">
      <div class="rc-label"><b>${g.label}</b><span class="muted small">${g.hint}${draft.group_loc[g.key] ? ` · 📍 ${esc(draft.group_loc[g.key])}` : ""}${reusedBy(g.key) ? ` · varav ${reusedBy(g.key)} från annonser` : ""}</span></div>
      <div class="rc-count">
        <button type="button" class="rc-btn" data-dec="${g.key}" aria-label="En mindre ${g.label}">−</button>
        <input type="number" inputmode="numeric" min="0" class="rc-num" data-num="${g.key}" value="${n(g.key)}" aria-label="${g.label}">
        <button type="button" class="rc-btn" data-inc="${g.key}" aria-label="En till ${g.label}">+</button>
      </div>
      <div class="rc-tools">
        <button type="button" class="link small" data-loc="${g.key}">📍 Plats</button>
        ${MOVABLE.includes(g.key) ? `<select class="rc-move" data-move="${g.key}" aria-label="Flytta en ${g.label}"><option value="">↔ Flytta 1 till…</option>${MOVABLE.filter((k) => k !== g.key).map((k) => `<option value="${k}">${GROUPS.find((x) => x.key === k).label}</option>`).join("")}</select>` : ""}
      </div>
    </div>`;
  const hidden = GROUPS.filter((g) => !shown(g));
  box.innerHTML = `<div class="home-card rc" id="rc">
    <div class="hc-head"><b>Ta emot ${esc(p.short_code ?? p.batch_code ?? "")} ${esc(p.title ?? "")}</b><button type="button" class="link" data-rc="close">Stäng</button></div>
    ${p.thumbnail ? `<img class="rc-thumb" src="${esc(p.thumbnail)}" alt="Säljarens bild" loading="lazy">` : ""}
    <p class="small">Betalt ${kr(p.cost_ore)}${p.price != null ? ` (pris ${esc(p.price)} kr${p.shipping ? ` + frakt ${esc(p.shipping)} kr` : ""}${p.fees ? ` + ${esc(p.fees)} kr avgifter` : ""})` : ""}${p.item_count ? ` · väntat ${esc(p.item_count)} st enligt annonsen` : ""}${p.url ? ` · <a href="${esc(p.url)}" target="_blank" rel="noopener">annonsen</a>` : ""}</p>
    ${(ctx?.receipts ?? []).length ? `<p class="hint">Tidigare mottaget: ${ctx.receipts.map((r) => esc(r.summary?.text ?? `${r.count} exemplar`)).join(" · ")}</p>` : ""}
    <p id="rc-save" class="rc-save ${saveState.kind}">${esc(saveState.text)}</p>
    ${
      conflict
        ? `<div class="rc-conflict"><p class="small">⚠️ En nyare version sparades ${esc(d.sthlm(conflict.updated_at))}${conflict.device ? ` (${esc(conflict.device)})` : ""}.</p>
           <div class="l-row"><button type="button" class="primary" data-rc="take">Använd den</button><button type="button" class="secondary" data-rc="keep">Behåll min</button></div></div>`
        : ""
    }
    <label class="field"><span>Plats för allt (lådan eller hyllan)</span><input id="rc-loc" value="${esc(draft.location)}" placeholder="t.ex. IN01" autocapitalize="characters"></label>
    ${recent.length ? `<div class="rc-chips">${recent.map((l) => `<button type="button" class="chip${l === draft.location ? " on" : ""}" data-setloc="${esc(l)}">${esc(l)}</button>`).join("")}</div>` : ""}
    ${(ctx?.reuse ?? []).length ? reuseBlock() : ""}
    <div class="rc-groups">${GROUPS.filter(shown).map(row).join("")}</div>
    ${draft.shown.includes("parts") || draft.parts.length ? partsBlock() : ""}
    ${n("kassation") ? `<label class="field"><span>Varför kasserat? (frivilligt)</span><input id="rc-kass" value="${esc(draft.kassation_reason)}"></label>` : ""}
    ${hidden.length || !(draft.shown.includes("parts") || draft.parts.length) ? `<div class="rc-add"><span class="muted small">Lägg till:</span> ${hidden.map((g) => `<button type="button" class="chip" data-show="${g.key}">＋ ${g.label}</button>`).join("")}${draft.shown.includes("parts") || draft.parts.length ? "" : `<button type="button" class="chip" data-show="parts">＋ Räknade reservdelar</button>`}</div>` : ""}
    <details class="fold"><summary>Översiktsfoto, anteckning och reservdelsbelopp</summary>
      <label class="l-file secondary">📷 ${draft.image ? "Byt översiktsfoto" : "Översiktsfoto (frivilligt)"}<input id="rc-photo" type="file" accept="image/*" capture="environment" hidden></label>
      ${draft.image ? `<img class="rc-thumb" src="${esc(draft.image)}" alt="Översiktsfoto">` : ""}
      <label class="field"><span>Avvikelse mot annonsen eller anteckning</span><input id="rc-note" value="${esc(draft.note)}"></label>
      <label class="field"><span>Belopp du betalat särskilt för reservdelar (kr, dras av före fördelningen)</span><input id="rc-pcost" type="number" inputmode="decimal" min="0" value="${esc(draft.parts_cost)}"></label>
    </details>
    <div id="rc-review"></div>
    <div class="rc-bar"><button type="button" class="secondary" data-rc="undo" ${undo.length ? "" : "disabled"}>↶ Ångra</button><span id="rc-sum" class="small">${esc(summaryText())}</span><button type="button" class="primary" data-rc="review">Granska</button></div>
  </div>`;
  wire();
}

function reuseBlock() {
  const { esc } = d;
  return `<details class="fold" open><summary>${ctx.reuse.length} exemplar finns redan från dina annonser i inköpet</summary>
    <p class="hint">Återanvänds i stället för att skapas igen. Räkna dem i gruppen ovan som vanligt; appen skapar bara det som saknas.</p>
    ${ctx.reuse
      .map(
        (r) => `<label class="l-item rc-reuse">${r.image ? `<img class="l-thumb" src="${esc(r.image)}" alt="" loading="lazy">` : `<span class="l-thumb l-nothumb">📷</span>`}<span><b>${esc(r.id)}</b> ${esc(r.title ?? "")}</span>
        <select data-reuse="${esc(r.id)}"><option value="">Inte med</option>${["premium", "standard", "tillbehor"].map((g) => `<option value="${g}" ${draft.reuse[r.id] === g ? "selected" : ""}>${GROUPS.find((x) => x.key === g).label}</option>`).join("")}</select></label>`,
      )
      .join("")}
  </details>`;
}

function partsBlock() {
  const { esc } = d;
  const list = (ctx?.articles ?? []).map((a) => `<option value="${esc(a)}">`).join("");
  return `<div class="rc-parts"><b>Räknade reservdelar</b> <span class="muted small">antal per artikel · ${partsQty()} st</span>
    <datalist id="rc-articles">${list}</datalist>
    ${draft.parts
      .map(
        (l, i) => `<div class="rc-part"><input list="rc-articles" data-part-name="${i}" value="${esc(l.article)}" placeholder="t.ex. rött äpple" aria-label="Del">
        <div class="rc-count"><button type="button" class="rc-btn" data-pdec="${i}">−</button><input type="number" inputmode="numeric" min="0" class="rc-num" data-part-qty="${i}" value="${Number(l.qty) || 0}" aria-label="Antal"><button type="button" class="rc-btn" data-pinc="${i}">+</button></div></div>`,
      )
      .join("")}
    <button type="button" class="link" data-rc="addpart">＋ Ny artikel</button></div>`;
}

function renderBar() {
  const s = $("rc-sum");
  if (s) s.textContent = summaryText();
  const u = document.querySelector('[data-rc="undo"]');
  if (u) u.disabled = !undo.length;
}

function wire() {
  const box = $("rc");
  box.addEventListener("click", onClick);
  box.addEventListener("change", onChange);
  box.addEventListener("input", onInput);
}

function onClick(e) {
  const t = e.target.closest("button");
  if (!t) return;
  const ds = t.dataset;
  if (ds.inc) return change((x) => (x.counts[ds.inc] = n(ds.inc) + 1));
  if (ds.dec) return change((x) => (x.counts[ds.dec] = Math.max(0, n(ds.dec) - 1)));
  if (ds.pinc) return change((x) => (x.parts[ds.pinc].qty = (Number(x.parts[ds.pinc].qty) || 0) + 1));
  if (ds.pdec) return change((x) => (x.parts[ds.pdec].qty = Math.max(0, (Number(x.parts[ds.pdec].qty) || 0) - 1)));
  if (ds.show) return change((x) => (x.shown = [...new Set([...x.shown, ds.show])], ds.show === "parts" && !x.parts.length && x.parts.push({ article: "", qty: 0 })));
  if (ds.setloc) {
    saveDefaults({ location: ds.setloc });
    return change((x) => (x.location = ds.setloc));
  }
  if (ds.loc) {
    const cur = draft.group_loc[ds.loc] ?? "";
    const v = prompt(`Plats för ${GROUPS.find((g) => g.key === ds.loc)?.label ?? ds.loc} (tomt = samma som allt)`, cur);
    if (v == null) return;
    return change((x) => (v.trim() ? (x.group_loc[ds.loc] = v.trim().toUpperCase()) : delete x.group_loc[ds.loc]));
  }
  switch (ds.rc) {
    case "close":
      return d.onDone(draft.purchase_id, false);
    case "undo": {
      const prev = undo.pop();
      if (!prev) return;
      draft = { ...JSON.parse(prev), dirty: true, base_version: draft.base_version };
      writeLocal(draft);
      scheduleSave();
      return render();
    }
    case "addpart":
      return change((x) => x.parts.push({ article: "", qty: 0 }));
    case "take":
      draft = { ...draft, ...conflict.data, base_version: conflict.version, dirty: false };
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
    case "back":
      $("rc-review").innerHTML = "";
      $("rc").classList.remove("reviewing");
      return;
  }
}

function onChange(e) {
  const t = e.target;
  if (t.dataset.move) {
    const from = t.dataset.move;
    const to = t.value;
    t.value = "";
    if (!to || !n(from)) return;
    return change((x) => {
      x.counts[from] = n(from) - 1;
      x.counts[to] = n(to) + 1;
      x.shown = [...new Set([...x.shown, to])];
    });
  }
  if (t.dataset.reuse) return change((x) => (t.value ? (x.reuse[t.dataset.reuse] = t.value) : delete x.reuse[t.dataset.reuse]), { rerender: false });
  if (t.id === "rc-photo") return photo(t);
  // Ingen omritning när ett fält lämnas: nästa fält du trycker på ska finnas kvar.
  if (t.id === "rc-loc") saveDefaults({ location: t.value.trim().toUpperCase() });
}

function onInput(e) {
  const t = e.target;
  const quiet = { rerender: false };
  if (t.dataset.num) return change((x) => (x.counts[t.dataset.num] = Math.max(0, Math.round(Number(t.value) || 0))), quiet);
  if (t.dataset.partQty) return change((x) => (x.parts[t.dataset.partQty].qty = Math.max(0, Math.round(Number(t.value) || 0))), quiet);
  if (t.dataset.partName) return change((x) => (x.parts[t.dataset.partName].article = t.value), quiet);
  if (t.id === "rc-loc") return change((x) => (x.location = t.value.trim().toUpperCase()), quiet);
  if (t.id === "rc-kass") return change((x) => (x.kassation_reason = t.value), quiet);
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

// Sammanfattning före bekräftelse: varje sorts innehåll för sig.
function review() {
  const { esc, kr } = d;
  const p = ctx?.purchase ?? {};
  const a = n("premium") + n("standard");
  const b = n("tillbehor");
  const items = a + b;
  const reused = Object.keys(draft.reuse ?? {}).length;
  const fresh = Math.max(0, a + b - reused);
  const cost = p.cost_ore;
  const pc = Number(draft.parts_cost) > 0 ? Math.round(Number(draft.parts_cost) * 100) : 0;
  const lines = [
    [`Kostnadsbärande exemplar (A och B)`, `${items}`, `${n("premium")} premium, ${n("standard")} standard, ${b} tillbehör${reused ? ` · ${reused} finns redan, ${fresh} nya lager-ID` : ""}`],
    [`Räknade reservdelar (C)`, `${partsQty()}`, draft.parts.filter((l) => l.qty > 0).map((l) => `${l.qty} ${esc(l.article || "?")}`).join(", ")],
    [`Oräknade påsar`, `${n("bags")}`, n("bags") ? "räknas när du har tid, stoppar ingenting" : ""],
    [`Utred`, `${n("utred")}`, n("utred") ? "spärrat tills du bedömt dem" : ""],
    [`Kassation (D)`, `${n("kassation")}`, esc(draft.kassation_reason)],
  ].filter((l) => l[1] !== "0" || l[0].startsWith("Kostnads"));
  const expected = p.item_count;
  const cmp = expected ? (n("bags") ? `Väntat ${expected} st enligt annonsen. Kan inte jämföras exakt så länge en påse är oräknad.` : `Väntat ${expected} st enligt annonsen · ${items} exemplar mottagna${items !== expected ? ` (${items - expected > 0 ? "+" : ""}${items - expected})` : ""}.`) : "";
  const per = cost != null && items ? `${kr(Math.round((cost - pc) / items))} per exemplar (lika på A och B${pc ? `, ${kr(pc)} avsatt för reservdelar` : ""}, preliminärt)` : cost != null && (partsQty() || n("bags")) ? `${kr(cost)} ligger på reservdelarna` : cost != null ? `${kr(cost)} ofördelat – ${n("kassation") ? "kräver beslut om förlust" : "fördelas när exemplar tas emot"}` : "inköpskostnaden saknas";
  const missingNames = draft.parts.some((l) => l.qty > 0 && !String(l.article).trim());
  $("rc-review").innerHTML = `<div class="rc-review">
    <h3>Granska</h3>
    <table class="bk-table"><tbody>${lines.map(([t, v, note]) => `<tr><td>${t}${note ? `<br><span class="muted small">${note}</span>` : ""}</td><td class="n"><b>${v}</b></td></tr>`).join("")}</tbody></table>
    ${cmp ? `<p class="small">${esc(cmp)}</p>` : ""}
    <p class="small">Kostnad: ${per}</p>
    ${missingNames ? `<p class="hint">⚠️ Skriv vad varje reservdel är innan du bekräftar.</p>` : ""}
    <label class="l-check-line"><input id="rc-delivered" type="checkbox" ${draft.delivered ? "checked" : ""}> Allt är levererat (Utred kan återstå)</label>
    <div class="l-row"><button type="button" class="secondary" data-rc="back">Tillbaka</button><button type="button" class="primary big" data-rc="confirm" ${missingNames || (!items && !partsQty() && !n("bags") && !n("utred") && !n("kassation")) ? "disabled" : ""}>Bekräfta mottagning</button></div>
  </div>`;
  $("rc").classList.add("reviewing");
  $("rc-delivered").addEventListener("change", (e) => change((x) => (x.delivered = e.target.checked), { rerender: false }));
  $("rc-review").scrollIntoView({ behavior: "smooth", block: "start" });
}

async function confirmReceive() {
  const btn = document.querySelector('[data-rc="confirm"]');
  if (btn) btn.disabled = true;
  // Återanvända räknas in i gruppernas antal: bara det som saknas skapas.
  const reuse = Object.entries(draft.reuse ?? {}).map(([item_id, grp]) => ({ item_id, grp }));
  const groups = {};
  for (const g of ["premium", "standard", "tillbehor"]) groups[g] = { count: Math.max(0, n(g) - reusedBy(g)), location: draft.group_loc[g] || undefined };
  groups.reservdelar = { location: draft.group_loc.bags || undefined };
  const body = {
    purchase_id: draft.purchase_id,
    receipt_id: draft.receipt_id,
    location: draft.location || null,
    groups,
    reuse,
    parts: draft.parts.filter((l) => Number(l.qty) > 0).map((l) => ({ article: l.article, qty: Number(l.qty) })),
    bags: { count: n("bags"), location: draft.group_loc.bags || undefined },
    utred: { count: n("utred"), location: draft.group_loc.utred || undefined },
    kassation: { count: n("kassation"), reason: draft.kassation_reason || undefined },
    note: draft.note || null,
    image: draft.image || null,
    delivered: draft.delivered,
    ...(draft.parts_cost !== "" ? { parts_cost: draft.parts_cost } : {}),
  };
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
  clearLocal(draft.purchase_id);
  saveDefaults({ shown: draft.shown.filter((k) => k !== "parts"), location: draft.location });
  const ids = r.created ?? [];
  const sold = r.affected_sold?.length ? ` · ${r.affected_sold.length} redan sålda fick ny kostnad` : "";
  d.status(`✓ ${r.short_code ?? r.batch_code}: ${r.summary?.text ?? `${ids.length} exemplar`}${ids.length ? ` (${ids[0]}${ids.length > 1 ? `–${ids[ids.length - 1]}` : ""})` : ""}${r.repeated ? " · redan mottaget" : ""}${sold}`);
  draft = null;
  d.onDone(r.purchase_id, true);
}

// Finns ett påbörjat utkast i telefonen för inköpet?
export function hasLocalDraft(pid) {
  const l = readLocal(pid);
  return Boolean(l && (Object.values(l.counts ?? {}).some((x) => x > 0) || (l.parts ?? []).length));
}
