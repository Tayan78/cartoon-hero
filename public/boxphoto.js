// Fotografera en låda i taget: Hem → Väntar på fotografering → A1 → Fortsätt.
//
// Appen visar bara den valda lådans exemplar, i fotoordning (premium först). Bilderna tas
// med den vanliga annonsfunktionen och bildgruppen bär exemplarets lager-ID, så att
// annonsen kopplas till samma exemplar och aldrig skapar ett nytt. Bildgruppen sparas i
// telefonen innan den laddas upp, så en nätstörning varken tappar foton eller skapar
// dubbletter. Vilka exemplar som återstår räknas fram av servern (annonser med lager-ID)
// och telefonens väntande bildgrupper; hoppade exemplar kommer tillbaka sist i kön.
import { PERSONS, categoryLabel } from "./categories.js";
import { clearResume, setResume } from "./resume.js";
import { thumbUrl } from "./thumb.js";

const DONE = ["synk", "bildgrupp", "granska", "publicerad"];
const GROUP_LABEL = { premium: "Premium", standard: "Standard", tillbehor: "Tillbehör" };
const PHOTO_TEXT = {
  ingen: "inget foto",
  lagerfoto: "bara lagerfoto – annonsbilderna saknas",
  synk: "bildgrupp laddas upp",
  bildgrupp: "bildgrupp klar, AI arbetar",
  granska: "redo att granska",
  publicerad: "publicerad",
};
const KEY = "lager_boxphoto";

let d; // { inv, esc, status, sthlm, createAd, pendingAds, identify }
let cur = null; // box_photo-svaret för öppen låda
let pending = []; // telefonens bildgrupper med lager-ID som inte är klara på servern
const $ = (id) => document.getElementById(id);

const readState = () => {
  try {
    return JSON.parse(localStorage.getItem(KEY) || "{}");
  } catch {
    return {};
  }
};
const boxState = (box) => readState()[box] ?? { skipped: [], hand: null, last: null, paused_at: null };
const writeBox = (box, patch) => {
  try {
    const all = readState();
    all[box] = { ...boxState(box), ...patch };
    localStorage.setItem(KEY, JSON.stringify(all));
  } catch {}
};

export function setupBoxPhoto(deps) {
  d = deps;
  $("l-panel-photo").addEventListener("click", onClick);
  $("l-panel-photo").addEventListener("change", onChange);
}

// Kön för lådan: ej klara exemplar (servern eller telefonen), hoppade sist.
export function queueOf(items, pendingIds, st) {
  const open = items.filter((i) => !i.reserved);
  const isDone = (i) => DONE.includes(i.photo) || pendingIds.has(i.id);
  const left = open.filter((i) => !isDone(i));
  const skipped = new Set(st.skipped ?? []);
  const order = [...left.filter((i) => !skipped.has(i.id)), ...(st.skipped ?? []).map((id) => left.find((i) => i.id === id)).filter(Boolean)];
  return { order, done: open.length - left.length, total: open.length, left: left.length };
}

async function loadPending() {
  try {
    pending = (await d.pendingAds()) ?? [];
  } catch {
    pending = [];
  }
}

// Listan: lådor med arbete kvar och var arbetet senast pausades.
export async function loadPhotoBoxes() {
  cur = null;
  const box = $("l-photo");
  box.innerHTML = `<p class="muted small">Hämtar lådor…</p>`;
  const [r] = await Promise.all([d.inv("photo_boxes").catch((err) => ({ error: err.message })), loadPending()]);
  if (r.error) return (box.innerHTML = `<p class="hint">⚠️ ${d.esc(r.error)}</p>`);
  const { esc, sthlm } = d;
  const st = readState();
  box.innerHTML = `<h3>📷 Väntar på fotografering</h3>
    ${
      r.boxes.length
        ? r.boxes
            .map((b) => {
              const s = st[b.location];
              return `<button type="button" class="home-card hc-button" data-box="${esc(b.location)}"><div class="hc-head"><b>${esc(b.location)}</b><span class="muted small">${b.done} av ${b.total} klara · ${b.left} kvar</span></div>
                <small class="muted">${esc(b.purchases.join(", "))}${b.reserved ? ` · ${b.reserved} reserverade (inte i kön)` : ""}${s?.paused_at ? ` · pausad ${esc(sthlm(s.paused_at))}${s.last ? ` vid ${esc(s.last)}` : ""}` : ""}</small>
                <span class="secondary rc-cont">${s?.paused_at ? "Fortsätt" : "Öppna"}</span></button>`;
            })
            .join("")
        : `<p class="hint">Ingen låda väntar på fotografering.</p>`
    }
    ${r.done_boxes.length ? `<details class="fold"><summary>Klara lådor (${r.done_boxes.length})</summary>${r.done_boxes.map((b) => `<p class="small">✓ <b>${esc(b.location)}</b> · ${b.total} klara${b.review ? ` · ${b.review} att granska på datorn` : ""}</p>`).join("")}</details>` : ""}
    ${pending.length ? `<p class="hint">⏫ ${pending.length} bildgrupper väntar på synk i telefonen.</p>` : ""}`;
}

// start: öppna kameran direkt för första återstående exemplaret (Fortsätt på Hem).
export async function openBox(location, { start = false } = {}) {
  const box = $("l-photo");
  box.innerHTML = `<p class="muted small">Öppnar ${d.esc(location)}…</p>`;
  const [r] = await Promise.all([d.inv("box_photo", { location }).catch((err) => ({ error: err.message })), loadPending()]);
  if (r.error) return (box.innerHTML = `<p class="hint">⚠️ ${d.esc(r.error)}</p><button type="button" class="link" data-pb="list">← Alla lådor</button>`);
  cur = r;
  setResume({ kind: "photo", box: r.location });
  render();
  if (start) box.querySelector("[data-shoot]")?.click();
}

function render() {
  const { esc, sthlm } = d;
  const box = $("l-photo");
  const st = boxState(cur.location);
  const pend = new Map(pending.map((p) => [p.item, p]));
  const q = queueOf(cur.items, new Set(pend.keys()), st);
  const hand = st.hand && GROUP_LABEL[st.hand] ? st.hand : null;
  const inHand = hand ? q.order.filter((i) => i.grp === hand) : q.order;
  const next = inHand[0] ?? null;
  const leftBy = (g) => q.order.filter((i) => i.grp === g).length;
  const many = cur.purchases.length > 1;
  const waiting = cur.items.filter((i) => pend.has(i.id));
  box.innerHTML = `<div class="home-card bp" id="bp">
    <div class="hc-head"><b>Låda ${esc(cur.location)}</b><button type="button" class="link" data-pb="list">Alla lådor</button></div>
    <p class="bp-count"><b>${q.done} av ${q.total} klara · ${q.left} kvar</b>${cur.reserved ? ` <span class="muted small">· ${cur.reserved} reserverade (inte i kön, räknas inte som klara)</span>` : ""}</p>
    ${st.paused_at ? `<p class="muted small">Senast pausad ${esc(sthlm(st.paused_at))}${st.last ? ` vid ${esc(st.last)}` : ""}</p>` : ""}
    ${
      q.left
        ? `<p class="small">Vad har du i handen?</p>
      <div class="rc-chips" role="group" aria-label="Grupp i handen"><button type="button" class="chip${hand ? "" : " on"}" data-hand="">Alla (${q.left})</button>${Object.entries(GROUP_LABEL)
        .filter(([g]) => leftBy(g))
        .map(([g, l]) => `<button type="button" class="chip${hand === g ? " on" : ""}" data-hand="${g}">${l} (${leftBy(g)})</button>`)
        .join("")}</div>`
        : ""
    }
    ${
      next
        ? `<div class="bp-item">
        ${next.image ? `<img class="bp-img" src="${esc(thumbUrl(next.image, 400))}" alt="" loading="lazy">` : `<span class="bp-img l-nothumb">📷</span>`}
        <div><p class="bp-id"><b>${esc(next.id)}</b> · ${esc(next.category ? `${categoryLabel(next.category)}${next.grp === "premium" ? " ⭐" : ""}` : GROUP_LABEL[next.grp] ?? "Övrigt")}</p>
        ${PERSONS.includes(next.category) ? `<p class="bp-person">${next.person_name ? `<b>${esc(next.person_name)}</b>` : "❓ Oidentifierad"} <button type="button" class="link" data-identify="${esc(next.id)}">${next.person_name ? "Ändra" : "Identifiera"}</button></p>` : ""}
        <p class="small">${[next.title ? esc(next.title) : "", next.short_code ? `<span class="${many ? "" : "muted"}">${many ? "⚠️ " : ""}parti ${esc(next.short_code)}</span>` : ""].filter(Boolean).join(" · ")}</p>
        <p class="muted small">${esc(PHOTO_TEXT[next.photo] ?? "")}</p>
        <label class="small">Fel grupp? <select data-fixgrp="${esc(next.id)}">${Object.entries(GROUP_LABEL).map(([g, l]) => `<option value="${g}" ${g === next.grp ? "selected" : ""}>${l}</option>`).join("")}</select></label></div>
      </div>
      <button type="button" class="primary big" data-shoot="${esc(next.id)}">📷 Fotografera ${esc(next.id)}</button>
      <div class="l-row"><button type="button" class="secondary" data-pb="pause">Pausa</button><button type="button" class="link" data-skip="${esc(next.id)}">Hoppa över</button></div>`
        : q.left
          ? `<p class="hint">Inga fler ${esc((GROUP_LABEL[hand] ?? "").toLowerCase())} kvar i ${esc(cur.location)}. Välj en annan grupp.</p>`
          : `<p class="small">✓ Alla exemplar i ${esc(cur.location)} har bildgrupp.</p>`
    }
    ${waiting.length ? `<p class="hint">⏫ Väntar på synk: ${waiting.map((i) => `${esc(i.id)}${pend.get(i.id)?.error ? " ⚠️" : ""}`).join(", ")}${waiting.some((i) => pend.get(i.id)?.error) ? " – uppladdningen misslyckades, försöker igen när nätet finns" : ""}</p>` : ""}
    <label class="check bp-vinted"><input type="checkbox" data-vinted ${st.vinted ? "checked" : ""}> Till Vinted: lägg varorna jag fotograferar i ${esc(cur.location)} i Vinted-kön</label>
    <button type="button" class="secondary big" data-pb="done">Klar med ${esc(cur.location)}</button>
    <div id="bp-msg"></div>
  </div>`;
}

async function onClick(e) {
  const t = e.target.closest("button");
  if (!t) return;
  const ds = t.dataset;
  if (ds.box) return openBox(ds.box);
  if (ds.hand != null && cur) {
    writeBox(cur.location, { hand: ds.hand || null });
    return render();
  }
  if (ds.skip && cur) {
    const st = boxState(cur.location);
    writeBox(cur.location, { skipped: [...(st.skipped ?? []).filter((x) => x !== ds.skip), ds.skip] });
    return render();
  }
  if (ds.identify && cur) {
    const item = cur.items.find((i) => i.id === ds.identify);
    return d.identify(item, (r) => (Object.assign(item, r), render()));
  }
  if (ds.shoot && cur) {
    const item = cur.items.find((i) => i.id === ds.shoot);
    writeBox(cur.location, { last: ds.shoot, paused_at: null });
    return d.createAd({ id: item.id, purchase_id: item.purchase_id, box: cur.location, grp: item.grp, title: item.title, category: item.category, person_id: item.person_id, person_name: item.person_name, vinted: Boolean(boxState(cur.location).vinted) });
  }
  switch (ds.pb) {
    case "list":
      return loadPhotoBoxes();
    case "pause": {
      // Läget hämtas på nytt: en bildgrupp kan ha hunnit laddas upp och lämnat telefonen.
      cur = await d.inv("box_photo", { location: cur.location }).catch(() => cur);
      await loadPending();
      const q = queueOf(cur.items, new Set(pending.map((p) => p.item)), boxState(cur.location));
      writeBox(cur.location, { paused_at: new Date().toISOString(), last: q.order[0]?.id ?? null });
      d.status(`⏸ ${cur.location}: ${q.done} klara, ${q.left} kvar. Håll de fotograferade åtskilda i lådan.`);
      return loadPhotoBoxes();
    }
    case "done": {
      const r = await d.inv("box_photo", { location: cur.location }).catch(() => cur);
      await loadPending();
      cur = r;
      const pend = new Set(pending.map((p) => p.item));
      const q = queueOf(r.items, pend, boxState(cur.location));
      const sync = r.items.filter((i) => pend.has(i.id) || ["synk", "bildgrupp"].includes(i.photo)).length;
      writeBox(cur.location, { paused_at: q.left ? new Date().toISOString() : null, skipped: [] });
      if (!q.left) clearResume((x) => x.kind === "photo" && x.box === cur.location);
      $("bp-msg").innerHTML = `<div class="rc-review"><p><b>${q.done} av ${q.total} klara i ${d.esc(cur.location)}.</b></p>
        <p class="small">${r.review} annonsutkast kan granskas på datorn · ${sync} väntar på synk${q.left ? ` · ${q.left} kvar att fotografera` : ""}.</p>
        <p class="small">Ställ tillbaka ${d.esc(cur.location)} på samma ställe. Inget flyttas och inga nya lager-ID skapas.</p>
        <button type="button" class="secondary" data-pb="list">Till alla lådor</button></div>`;
      return;
    }
  }
}

async function onChange(e) {
  const t = e.target;
  // Gemensamt val för hela lådan: varor som fotograferas härnäst läggs i Vinted-kön.
  if (t.dataset.vinted != null && cur) return writeBox(cur.location, { vinted: t.checked });
  if (!t.dataset.fixgrp || !cur) return;
  try {
    await d.inv("set_group", { item_id: t.dataset.fixgrp, grp: t.value });
    const it = cur.items.find((i) => i.id === t.dataset.fixgrp);
    if (it) it.grp = t.value;
    d.status(`✓ ${t.dataset.fixgrp}: ${GROUP_LABEL[t.value]}`);
    render();
  } catch (err) {
    d.status(`⚠️ ${err.message}`);
  }
}
