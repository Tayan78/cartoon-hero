// Ryttare och övriga människor: välj modell med miniatyrbilder, och sköt registret.
//
// Hela registret hämtas en gång och ligger kvar i telefonen, så att sökningen är omedelbar och
// fungerar utan nät. Samma ruta används i mottagningen, i Lager, vid fotografering och under
// Produkter. Smeknamnet är ett sökord; kopplingen är alltid modellens ID (R0001 …).
import { loadImages } from "./produkt.js";

const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const fold = (s) => String(s ?? "").normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().trim();
const KIND = { ryttare: "Ryttare", manniska: "Övriga människor" };
const CACHE = "people_cache";
const RECENT = "people_recent";
const read = (k, d) => {
  try {
    return JSON.parse(localStorage.getItem(k) || "null") ?? d;
  } catch {
    return d;
  }
};
const write = (k, v) => {
  try {
    localStorage.setItem(k, JSON.stringify(v));
  } catch {}
};

let d = null; // { api, shrinkImage }
let list = null;
let st = {}; // { mode: list | edit | queue, kind, q, pick, edit, queue }
let busy = false;

export const allPeople = () => list ?? (list = read(CACHE, []));
export const personById = (id) => allPeople().find((p) => p.id === id) ?? null;
// Liten bild: din egen, butikens referens eller namnets första bokstav.
export const face = (p) =>
  !p ? `<span class="pp-face">❓</span>` : p.image ? (/^https?:/.test(p.image) ? `<img class="pp-face" src="${esc(p.image)}" alt="" loading="lazy">` : `<img class="pp-face" data-sha="${esc(p.image)}" alt="">`) : `<span class="pp-face">${esc((p.name ?? "?").slice(0, 1))}</span>`;

export async function loadPeople() {
  const r = await d.api({ op: "people" });
  list = r.people;
  write(CACHE, list);
  return list;
}

// Sökning på smeknamn, alias, artikelnummer, setnummer, namn och beskrivning.
export function searchPeople(people, { kind = null, q = "" } = {}) {
  const words = fold(q).split(/\s+/).filter(Boolean);
  return people.filter((p) => (!kind || p.kind === kind) && words.every((w) => [p.name, p.variant, p.name_sv, p.name_fi, p.item_number, p.id, ...(p.aliases ?? []), ...(p.sets ?? []).map((s) => s.number)].some((h) => fold(h).includes(w))));
}
// Senast använda först (i telefonen, sedan i lagret), och vanligast i lagret.
export function topPeople(people, recent = []) {
  const last = [...people].filter((p) => p.last_used).sort((a, b) => String(b.last_used).localeCompare(String(a.last_used)));
  const first = recent.map((id) => people.find((p) => p.id === id)).filter(Boolean);
  return { recent: [...new Set([...first, ...last])].slice(0, 6), common: people.filter((p) => p.total > 1).sort((a, b) => b.total - a.total).slice(0, 6) };
}

// ---------- rutan ----------
function box() {
  let el = document.getElementById("people");
  if (el) return el;
  el = Object.assign(document.createElement("dialog"), { id: "people", className: "sheet pp" });
  document.body.append(el);
  el.addEventListener("click", onClick);
  el.addEventListener("submit", (e) => (e.preventDefault(), save()));
  el.addEventListener("input", (e) => {
    if (e.target.id !== "pp-q") return;
    st.q = e.target.value;
    renderGrid();
  });
  el.addEventListener("change", (e) => e.target.id === "pp-photo" && addPhoto(e.target));
  el.addEventListener("close", () => {
    const done = st.pick?.onClose;
    st = {};
    done?.();
  });
  return el;
}
const say = (t) => {
  const el = document.getElementById("pp-msg");
  if (el) el.textContent = t;
};
const head = (title, back) => `<div class="sheet-head">${back ? `<button type="button" class="link" data-pp="back">← ${esc(back)}</button>` : `<h2>${esc(title)}</h2>`}<button type="button" class="sheet-close" data-pp="close" aria-label="Stäng">×</button></div><p id="pp-msg" class="hint" role="status"></p>`;

async function open() {
  render();
  if (!box().open) box().showModal();
  try {
    await loadPeople();
    if (st.mode === "list") renderGrid();
  } catch (err) {
    say(allPeople().length ? "Ingen kontakt med servern. Visar registret som det såg ut senast." : `⚠️ ${err.message}`);
  }
}

// Välj modell. once = stäng efter första valet. count(id) = antal att visa på kortet.
// onPick får modellen, eller null för "oidentifierad".
export function pickPerson({ kind = "ryttare", title, once = false, unknown = true, count = () => 0, onPick, onClose }) {
  st = { mode: "list", kind, q: "", pick: { title, once, unknown, count, onPick, onClose } };
  return open();
}
export function openRegister(kind = "ryttare") {
  st = { mode: "list", kind, q: "" };
  return open();
}

function render() {
  const el = box();
  if (st.mode === "edit") el.innerHTML = editHtml();
  else if (st.mode === "queue") el.innerHTML = queueHtml();
  else {
    el.innerHTML = `${head(st.pick?.title ?? "Ryttare och människor", st.queue ? "Koppla bilder" : "")}
      <div class="chips" role="group" aria-label="Typ">${Object.entries(KIND).map(([k, l]) => `<button type="button" class="chip${k === st.kind ? " on" : ""}" data-kind="${k}" aria-pressed="${k === st.kind}">${l}</button>`).join("")}</div>
      <input id="pp-q" type="search" placeholder="Smeknamn eller nummer" aria-label="Sök" autocapitalize="off" autocomplete="off" value="${esc(st.q)}">
      <div id="pp-grid"></div>
      <div class="pp-foot">${st.pick ? `<button type="button" class="primary big" data-pp="close">Klar</button>` : st.queue ? "" : `<button type="button" class="secondary big" data-pp="queue">Koppla butikernas bilder</button>`}</div>`;
    renderGrid();
  }
  loadImages(el);
}

const card = (p) => {
  const n = st.pick ? st.pick.count(p.id) : 0;
  return `<button type="button" class="pp-card${n ? " on" : ""}" data-id="${esc(p.id)}">${face(p)}<b>${esc(p.name)}</b><small class="muted">${esc([p.variant, p.item_number].filter(Boolean).join(" · ") || p.id)}</small>${p.status === "forslag" ? `<small class="pp-tag">förslag</small>` : ""}${n ? `<span class="pp-n">${n}</span>` : ""}</button>`;
};
function renderGrid() {
  const el = document.getElementById("pp-grid");
  if (!el) return;
  const people = searchPeople(allPeople(), { kind: st.kind });
  const hits = searchPeople(people, { q: st.q });
  const top = st.q ? { recent: [], common: [] } : topPeople(people, read(RECENT, []));
  const extra = `${st.pick?.unknown && !st.q ? `<button type="button" class="pp-card" data-pp="unknown">${face(null)}<b>Oidentifierad</b><small class="muted">går att ändra senare</small>${st.pick.count(null) ? `<span class="pp-n">${st.pick.count(null)}</span>` : ""}</button>` : ""}<button type="button" class="pp-card" data-pp="new"><span class="pp-face">＋</span><b>Ny modell</b><small class="muted">${st.q ? `”${esc(st.q)}”` : "utan nummer går bra"}</small></button>`;
  const part = (t, rows) => (rows.length ? `<h3>${t}</h3><div class="pp-cards">${rows.map(card).join("")}</div>` : "");
  el.innerHTML = `${part("Senast använda", top.recent)}${part("Vanligast i ditt lager", top.common)}<h3>${st.q ? `${hits.length} träffar` : `Alla (${hits.length})`}</h3><div class="pp-cards">${extra}${hits.map(card).join("")}</div>`;
  loadImages(el);
}

// ---------- redigera ----------
const field = (k, label, v, more = "") => `<label class="field"><span>${label}</span><input name="${k}" value="${esc(v ?? "")}" autocomplete="off" ${more}></label>`;
function editHtml() {
  const p = st.edit;
  const images = p.images ?? [];
  return `${head("", st.pick ? "Välj modell" : st.queue ? "Koppla bilder" : "Registret")}
    <form id="pp-form">
      <h3>${p.id ? `${esc(p.full)} <span class="muted small">${esc(p.id)}</span>` : "Ny modell"}</h3>
      ${field("name", "Smeknamn", p.name, `required maxlength="60" autocapitalize="words"`)}
      ${field("variant", "Utseende som skiljer den från andra", p.variant, `maxlength="60" placeholder="t.ex. röd tröja"`)}
      <label class="field"><span>Typ</span><select name="kind">${Object.entries(KIND).map(([k, l]) => `<option value="${k}" ${k === p.kind ? "selected" : ""}>${l}</option>`).join("")}</select></label>
      <details class="fold" ${p.id ? "open" : ""}><summary>Nummer, alias och namn (frivilligt)</summary>
        ${field("item_number", "Artikelnummer", p.item_number, `inputmode="numeric" maxlength="20"`)}
        ${field("sets", "Originalset, med komma emellan", (p.sets ?? []).map((s) => s.number).join(", "))}
        ${(p.sets ?? []).some((s) => !s.confirmed) ? `<p class="hint">${esc(p.sets.filter((s) => !s.confirmed).map((s) => s.number).join(", "))} kommer ur butikernas rubriker. När du sparar räknas numren som bekräftade, så ta bort de som är fel.</p>` : ""}
        ${field("aliases", "Andra smeknamn, med komma emellan", (p.aliases ?? []).join(", "))}
        ${field("name_sv", "Svenskt namn", p.name_sv)}${field("name_fi", "Finskt namn", p.name_fi)}${field("note", "Anteckning", p.note)}
      </details>
      <div id="pp-exists"></div>
      <button type="submit" class="primary big">${p.id ? (p.status === "forslag" ? "Godkänn och spara" : "Spara") : "Lägg till"}</button>
    </form>
    ${
      p.id
        ? `<h3>Bilder</h3><p class="muted small">Butikernas bilder är bara referens och används aldrig i en annons.</p>
      <div class="pp-images">${images.map((i) => `<figure class="${i.status}">${i.source === "egen" ? `<img src="${esc(i.ref)}" alt="Din bild" loading="lazy">` : `<img data-sha="${esc(i.ref)}" alt="Butikens bild">`}<figcaption>${i.source === "egen" ? "Din bild" : "Butik"}${i.main ? " · visas" : ""}</figcaption>
        ${i.status === "avvisad" ? `<button type="button" class="link small" data-img="kopplad" data-ref="${esc(i.ref)}">Ångra</button>` : `${i.main ? "" : `<button type="button" class="link small" data-img="main" data-ref="${esc(i.ref)}">Visa den här</button>`}<button type="button" class="link small" data-img="avvisad" data-ref="${esc(i.ref)}">Fel bild</button>`}</figure>`).join("") || `<p class="muted small">Inga bilder än.</p>`}</div>
      <label class="secondary big l-file">📷 Lägg till egen bild<input id="pp-photo" type="file" accept="image/*" hidden></label>
      <button type="button" class="link" data-pp="remove">Ta bort ur registret</button>`
        : ""
    }`;
}

async function act(run) {
  if (busy) return;
  busy = true;
  box().classList.add("busy");
  try {
    say("");
    await run();
  } catch (err) {
    say(`⚠️ ${err.message}`);
  } finally {
    busy = false;
    box().classList.remove("busy");
  }
}

async function edit(id) {
  const { person } = await d.api({ op: "person", id });
  st.edit = person;
  st.mode = "edit";
  render();
  box().scrollTo(0, 0);
}
function create() {
  st.edit = { kind: st.kind, name: st.q.replace(/^\d+$/, ""), item_number: /^\d+$/.test(st.q) ? st.q : "" };
  st.mode = "edit";
  render();
}

const save = (confirm = false) =>
  act(async () => {
    const f = Object.fromEntries(new FormData(document.getElementById("pp-form")));
    const split = (v) => String(v ?? "").split(",").map((x) => x.trim()).filter(Boolean);
    const r = await d.api({ op: "person_save", ...f, aliases: split(f.aliases), sets: split(f.sets), ...(st.edit.id ? { id: st.edit.id } : {}), confirm });
    if (r.exists) {
      const el = document.getElementById("pp-exists");
      el.innerHTML = `<div class="rc-conflict"><p class="small"><b>Finns redan i registret.</b> Är det samma figur? Använd den i stället för att skapa en till.</p>
        <div class="pp-cards">${r.exists.map(card).join("")}</div>
        <button type="button" class="secondary" data-pp="another">Nej, det är en annan figur</button></div>`;
      loadImages(el);
      return el.scrollIntoView({ block: "nearest" });
    }
    await loadPeople().catch(() => {});
    if (st.edit.id) {
      st.edit = r.person;
      render();
      return say("✓ Sparat");
    }
    await chosen(r.person);
  });

// En modell är vald: i väljaren, i bildkön eller i registret.
async function chosen(p) {
  if (st.queue && st.mode !== "queue") return decide("kopplad", p);
  if (!st.pick) return p && edit(p.id);
  if (p) write(RECENT, [p.id, ...read(RECENT, []).filter((x) => x !== p.id)].slice(0, 12));
  const { pick } = st;
  await pick.onPick(p);
  if (pick.once) return box().close();
  if (st.mode === "list") return renderGrid();
  st.mode = "list";
  st.q = "";
  render();
}

const addPhoto = (input) =>
  act(async () => {
    const file = input.files?.[0];
    input.value = "";
    if (!file) return;
    say("Laddar upp…");
    const { person } = await d.api({ op: "person_photo", id: st.edit.id, image: await d.shrinkImage(file) });
    st.edit = person;
    render();
    say("✓ Bilden är sparad");
    await loadPeople().catch(() => {});
  });

// ---------- koppla butikernas bilder ----------
function queueHtml() {
  const q = st.queue;
  const p = q.rows[0];
  const why = (s) => [s.in_title ? "namnet står i rubriken" : "", s.likeness != null ? `liknar ${s.likeness} %` : ""].filter(Boolean).join(" · ");
  return `${head("", "Registret")}
    <h3>Koppla bilder · ${q.left} kvar</h3>
    <div class="chips" role="group" aria-label="Typ">${Object.entries(KIND).map(([k, l]) => `<button type="button" class="chip${k === st.kind ? " on" : ""}" data-kind="${k}">${l}</button>`).join("")}</div>
    ${q.undo ? `<div class="fs-undo" role="status"><span>${esc(q.undo.text)}</span><button type="button" class="link" data-pp="undo">Ångra</button></div>` : ""}
    ${
      p
        ? `<div class="pp-images">${p.images.map((sha) => `<button type="button" class="pr-img${q.off.has(sha) ? " off" : ""}" data-sel="${esc(sha)}" aria-pressed="${!q.off.has(sha)}"><img data-sha="${esc(sha)}" alt="Butikens bild"></button>`).join("")}</div>
      <p class="muted small">Tryck på en bild för att utelämna den.</p>
      <p><b>${p.url ? `<a href="${esc(p.url)}" target="_blank" rel="noopener noreferrer">${esc(p.title)}</a>` : esc(p.title)}</b>${p.item_number ? ` <span class="muted small">${esc(p.item_number)}</span>` : ""}</p>
      ${p.suggestions.length ? `<h3>Förslag</h3>${p.suggestions.map((s) => `<button type="button" class="pp-sug" data-to="${esc(s.id)}">${face(s)}<span><b>${esc(s.full)}</b><small class="muted">${esc(why(s))}</small></span></button>`).join("")}` : `<p class="muted small">Inget förslag. Förslagen blir fler när modellerna har bilder.</p>`}
      <div class="l-row"><button type="button" class="secondary" data-pp="other">Annan modell</button><button type="button" class="secondary" data-pp="qnew">Ny modell</button></div>
      <div class="l-row"><button type="button" class="link" data-pp="skip">Hoppa över</button><button type="button" class="link" data-pp="none">${st.kind === "ryttare" ? "Inte en ryttare" : "Ingen människa"}</button></div>`
        : `<p class="muted">${q.skipped ? "Bara överhoppade är kvar." : "Inget kvar att koppla."}</p>`
    }`;
}
async function loadQueue() {
  const r = await d.api({ op: "people_queue", kind: st.kind, offset: st.queue?.skipped ?? 0 });
  st.queue = { skipped: 0, undo: null, ...st.queue, rows: r.rows, left: r.left, off: new Set() };
  st.mode = "queue";
  render();
}
const openQueue = () => act(async () => ((st.queue = null), loadQueue()));
async function decide(decision, p = null) {
  const q = st.queue;
  const post = q.rows[0];
  await d.api({ op: "people_decide", pid: post.pid, decision, id: p?.id, images: post.images.filter((x) => !q.off.has(x)) });
  q.undo = { pid: post.pid, text: p ? `Kopplad till ${p.full}.` : "Markerad som ingen modell." };
  await loadQueue();
  loadPeople().catch(() => {});
}

function onClick(e) {
  if (e.target === box()) return box().close();
  const t = e.target.closest("button");
  if (!t) return;
  const s = t.dataset;
  if (s.kind) {
    st.kind = s.kind;
    return st.mode === "queue" ? openQueue() : render();
  }
  if (s.id) return act(() => chosen(personById(s.id) ?? { id: s.id }));
  if (s.img) return act(async () => ((st.edit = (await d.api({ op: "person_image", id: st.edit.id, ref: s.ref, set: s.img })).person), render(), loadPeople().catch(() => {})));
  if (s.sel) {
    st.queue.off.has(s.sel) ? st.queue.off.delete(s.sel) : st.queue.off.add(s.sel);
    return t.classList.toggle("off");
  }
  if (s.to) return act(() => decide("kopplad", personById(s.to)));
  const back = () => {
    if (st.mode === "queue") st.queue = null;
    st.mode = st.queue ? "queue" : "list";
    render();
  };
  ({
    close: () => box().close(),
    back,
    new: create,
    another: () => save(true),
    unknown: () => act(() => chosen(null)),
    queue: openQueue,
    other: () => ((st.mode = "list"), (st.q = ""), render()),
    qnew: create,
    skip: () => act(async () => (st.queue.skipped++, (st.queue.undo = null), loadQueue())),
    none: () => act(() => decide("ingen")),
    undo: () => act(async () => (await d.api({ op: "people_decide", pid: st.queue.undo.pid, decision: "reset" }), (st.queue.undo = null), loadQueue())),
    remove: () => confirm(`Ta bort ${st.edit.full} ur registret?`) && act(async () => (await d.api({ op: "person_remove", id: st.edit.id }), await loadPeople(), (st.mode = "list"), render())),
  })[s.pp]?.();
}

export function setupPeople(deps) {
  d = deps;
}
