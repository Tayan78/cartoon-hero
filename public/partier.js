// Lager → Partier: lista efter nästa steg, och en egen sida per parti.
//
//   lista → parti → Ta emot → klart
//                 → Innehåll → Räkna om
//                 → Ekonomi
//         → Nytt inköp
//
// Varje sida är en egen post i webbläsarens historik, så att telefonens bakåtsvep går ett
// steg upp precis som länken överst. Steget (stage) och antalen räknas fram av servern.
import { CATEGORIES, PERSONS, categoryLabel } from "./categories.js";
import { clearLocal, closeReceive, hasLocalDraft, leaveReceive, openReceive } from "./receive.js";
import { ARROW } from "./ui.js";

const $ = (id) => document.getElementById(id);
const SOURCE = { facebook: "Marketplace", tradera: "Tradera", loppis: "Loppis", blocket: "Blocket", vinted: "Vinted", annat: "Annat", gammalt: "Fanns sedan tidigare" };
const GROUPS = [
  ["ta_emot", "Att ta emot"],
  ["fota", "Att fota"],
  ["lagg_ut", "Att lägga ut"],
  ["salj", "Säljs"],
  ["klart", "Klara"],
];
const STATUS = { i_lager: "i lager", saknas: "saknas", skickad: "skickad", retur: "retur", borta: "borta" };
const CHECK = `<svg class="pa-check" viewBox="0 0 24 24" role="img" aria-label="Klart"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>`;

// { inv, run, api, status, esc, kr, sthlm, shrinkImage, setPanel, panel, enabled, identify, openGroups, today }
let d;
let now = { page: "list" }; // sidan som visas: { page, id }
let list = null; // senaste listan, visas direkt medan en ny hämtas
const cache = new Map(); // parti-id → senaste svaret från servern
let listTop = 0;
let result = null; // det som just lades in, för klarsidan
let fix = null; // { rubrik: antal att ta bort } på sidan Räkna om
let photoFrom = null; // partiet som fotosidan öppnades från

const fig = (n) => `${n} ${n === 1 ? "figur" : "figurer"}`;
const day = (iso) => {
  const t = iso ? new Date(`${String(iso).slice(0, 10)}T12:00:00Z`) : null;
  if (!t || Number.isNaN(t.getTime())) return "";
  const year = t.getUTCFullYear() === new Date().getFullYear() ? {} : { year: "numeric" };
  return t.toLocaleDateString("sv-SE", { timeZone: "UTC", day: "numeric", month: "short", ...year });
};
const many = (k) => {
  const t = CATEGORIES[k]?.many ?? categoryLabel(k) ?? "Övrigt";
  return t[0].toUpperCase() + t.slice(1);
};
const title = (p) => p?.title || p?.batch_code || "Inköp";
// Appen kan vara nyare än servern under en uppdatering: då saknas framstegen.
const progressOf = (x, received, sold = 0) => x.progress ?? { stage: received || x.closed_at ? "salj" : "ta_emot", received, sold, expected: x.item_count ?? x.expected ?? null, accounted: received, old: received, large: 0, photo: null, boxes: [] };
const over = (g) => (g.expected && g.received > g.expected ? g.received - g.expected : 0);

// ---------- sidorna och historiken ----------
const PARENT = { party: "list", new: "list", receive: "party", done: "party", content: "party", money: "party", fix: "content" };
// Räkna om nås både från partiet och från Innehåll: då gäller sidan du kom ifrån.
const parentOf = (w) => w.from ?? PARENT[w.page] ?? "list";

function remember(where, { replace = false, pushed = true } = {}) {
  const state = { view: "lager", ...(where.page === "list" ? {} : { party: { ...where, pushed } }) };
  try {
    history[replace ? "replaceState" : "pushState"](state, "", "#lager");
  } catch {}
}

function go(page, id = now.id, { replace = false, pushed } = {}) {
  if (now.page === "list") listTop = window.scrollY;
  d.status("");
  const old = history.state?.party?.pushed ?? false;
  const where = { page, id, ...(page === "fix" ? { from: now.page } : {}) };
  remember(where, { replace, pushed: pushed ?? (replace ? old : true) });
  show(where);
}

// Ett steg upp: samma väg som bakåtsvepet när sidan öppnades härifrån.
function up() {
  if (history.state?.party?.pushed) return history.back();
  const page = parentOf(now);
  remember({ page, id: now.id }, { replace: true, pushed: false });
  show({ page, id: now.id });
}

function show(where) {
  if (now.page === "receive" && where.page !== "receive") leaveReceive();
  now = { page: where.page, id: where.id, from: where.from };
  const sub = now.page !== "list";
  $("view-lager").classList.toggle("l-sub", sub);
  $("l-batches").hidden = sub;
  $("l-new").hidden = now.page !== "new";
  $("l-batch").hidden = !sub || now.page === "new";
  $("l-batch").innerHTML = "";
  const back = $("pa-back");
  back.hidden = !sub || now.page === "done";
  paintBack();
  if (!sub) {
    paintList();
    window.scrollTo(0, listTop);
    return loadList();
  }
  window.scrollTo(0, 0);
  if (now.page === "new") {
    if (!$("l-new-date").value) $("l-new-date").value = d.today();
    return;
  }
  if (now.page === "receive") return receive(now.id);
  if (now.page === "done") return paintDone();
  if (now.page === "fix") fix = {};
  paint();
  return load(now.id);
}

function paintBack() {
  const parent = parentOf(now);
  $("pa-back-text").textContent = parent === "party" ? title(cache.get(now.id)?.purchase ?? list?.find((b) => b.id === now.id)) : parent === "content" ? "Innehåll" : "Partier";
}

// Fliken Partier öppnas: alltid listan. Gamla poster i historiken ligger kvar.
export function openPartier() {
  if (history.state?.party) remember({ page: "list" }, { replace: true });
  return show({ page: "list" });
}
export function leavePartier() {
  if (now.page === "receive") leaveReceive();
  now = { page: "list" };
  $("view-lager").classList.remove("l-sub");
}

// Direkt till ett parti (Hem, Inköp): listan och partiet ligger under i historiken.
export function openParty(id, { receive: start = false, pushed = true } = {}) {
  go("party", id, { pushed });
  if (start) go("receive", id);
}

// ---------- listan ----------
async function loadList() {
  const r = await d.run(() => d.inv("batches"), null);
  if (!r?.batches) return;
  const same = JSON.stringify(list) === JSON.stringify(r.batches);
  list = r.batches;
  if (now.page === "list" && (!same || !$("l-batches").querySelector(".pa-row, .hint"))) paintList();
}

function rowOf(b) {
  const g = progressOf(b, b.received);
  const ph = g.photo;
  const s = g.stage;
  const [big, unit] =
    s === "ta_emot"
      ? g.expected
        ? [Math.max(0, g.expected - g.accounted), "kvar"]
        : ["?", "okänt antal"]
      : s === "fota"
        ? [ph.total - ph.done, "kvar"]
        : s === "lagg_ut"
          ? [ph.total - ph.listed, "kvar"]
          : s === "salj"
            ? [g.received - g.sold, "i lager"]
            : [g.sold, g.sold === 1 ? "såld" : "sålda"];
  const where = s === "salj" ? `${g.sold} ${g.sold === 1 ? "såld" : "sålda"}` : g.boxes.length ? `Låda ${g.boxes.map((x) => x.location).join(", ")}` : day(b.bought_at);
  return { b, stage: s, big, unit, sub: [SOURCE[b.source] ?? b.source, where].filter(Boolean).join(" · "), warn: over(g) ? `${over(g)} fler än du köpte` : "", draft: s === "ta_emot" && hasLocalDraft(b.id) };
}

function paintList() {
  const { esc } = d;
  const head = `<div class="pa-head"><h2 class="pa-h1">Partier</h2><button type="button" class="pa-pill" data-pa="new">Nytt inköp</button></div>`;
  if (!list) return ($("l-batches").innerHTML = `${head}<p class="muted">Hämtar partier…</p>`);
  const rows = list.map(rowOf);
  $("l-batches").innerHTML =
    head +
    (GROUPS.map(([k, name]) => {
      const mine = rows.filter((r) => r.stage === k);
      if (!mine.length) return "";
      const sum = mine.reduce((a, r) => a + (Number(r.big) || 0), 0);
      return `<section class="pa-group" data-stage="${k}"><div class="pa-ghead"><h3>${name}</h3><span class="muted">${sum ? fig(sum) : ""}</span></div><div class="pa-card">${mine
        .map(
          (r) => `<button type="button" class="pa-row" data-batch="${r.b.id}"><span class="pa-main"><b>${esc(title(r.b))}</b><span class="muted">${esc(r.sub)}</span>${r.draft ? `<span class="muted">Påbörjad mottagning</span>` : ""}${r.warn ? `<span class="pa-warn">${r.warn}</span>` : ""}</span>
            <span class="pa-num"><b>${r.big}</b><span class="muted">${r.unit}</span></span>${ARROW}</button>`,
        )
        .join("")}</div></section>`;
    }).join("") || `<p class="hint">Inga inköp än. Tryck Nytt inköp när du har köpt något.</p>`);
}

// ---------- ett parti ----------
async function load(id) {
  const r = await d.run(() => d.inv("batch", { purchase_id: id }), null);
  if (!r?.purchase) {
    if (now.id === id && !cache.has(id)) $("l-batch").innerHTML = `<p class="hint">Partiet gick inte att hämta.</p><button type="button" class="secondary big" data-pa="retry">Försök igen</button>`;
    return;
  }
  const same = JSON.stringify(cache.get(id)) === JSON.stringify(r);
  cache.set(id, r);
  if (now.id !== id) return;
  paintBack();
  if (!same || !$("l-batch").firstElementChild) paint();
}
const refresh = () => load(now.id);

const PAGES = { party: partyPage, content: contentPage, money: moneyPage, fix: fixPage };
function paint() {
  const html = PAGES[now.page];
  if (!html) return;
  const r = cache.get(now.id);
  if (r) return ($("l-batch").innerHTML = html(r));
  const b = list?.find((x) => x.id === now.id);
  $("l-batch").innerHTML = `<h2 class="pa-h1">${d.esc(now.page === "party" && b ? title(b) : "")}</h2><p class="muted">Hämtar…</p>`;
}

const rows = (xs) => `<div class="pa-card">${xs.map(([a, b, cls = ""]) => `<div class="pa-line"><span>${a}</span><b class="${cls}">${b}</b></div>`).join("")}</div>`;
const section = (name, xs) => (xs.length ? `<section class="pa-group"><div class="pa-ghead"><h3>${name}</h3></div>${rows(xs)}</section>` : "");
const linkRow = (attr, name, val = "") => `<button type="button" class="pa-row" ${attr}><span class="pa-main"><b>${name}</b></span><span class="muted pa-val">${val}</span>${ARROW}</button>`;

const infoOf = (r) => {
  const p = r.purchase;
  const c = r.counts;
  return { p, x: r.classes, c, e: r.economics, st: r.classes?.state ?? { received: c.received > 0, can_receive: !p.closed_at, can_deliver: !p.delivered_at, can_close: !p.closed_at }, g: progressOf({ ...p, progress: r.progress }, c.received, c.shipped + c.reserved) };
};

function partyPage(r) {
  const { esc, kr } = d;
  const { p, x, e, st, g } = infoOf(r);
  const ph = g.photo;
  const order = ["ta_emot", "fota", "lagg_ut", "salj", "klart"];
  const at = order.indexOf(g.stage);
  const got = g.received > 0 || g.receipts > 0;
  const missing = got && g.expected && at > 0 ? Math.max(0, g.expected - g.accounted) : 0;
  const draft = x?.draft ? `Påbörjad mottagning${x.draft.boxes.length ? `: ${x.draft.boxes.map((b) => `${esc(b.location)} (${b.n})`).join(", ")}` : ""}` : hasLocalDraft(p.id) ? "Påbörjad mottagning i telefonen" : "";
  const older = g.old && !ph ? "Räknas inte för äldre partier" : "";
  const steps = [
    ["Ta emot", at === 0 ? (g.expected ? `${g.accounted} av ${g.expected}` : "") : g.received, g.expected ? g.accounted / g.expected : 0, [draft, missing ? `${missing} fanns inte med` : "", !got && !g.expected ? "Väntat antal okänt" : ""]],
    ["Fota", ph ? `${ph.done} av ${ph.total}` : "", ph ? ph.done / ph.total : 0, [got ? older : "", g.large ? `${g.large} större ${g.large === 1 ? "del" : "delar"} gås igenom för sig` : ""]],
    ["Lägg ut till salu", ph ? `${ph.listed} av ${ph.total}` : "", ph ? ph.listed / ph.total : 0, [got ? older : ""]],
    ["Sälj", g.received ? `${g.sold} av ${g.received}` : "", g.received ? g.sold / g.received : 0, []],
  ];
  const stepHtml = steps
    .map(([name, count, share, notes], i) => {
      const done = i < at && !(older && (i === 1 || i === 2));
      const on = i === at;
      const note = notes.filter(Boolean).join(" · ");
      return `<li class="pa-step${done ? " done" : ""}${on ? " on" : ""}"${on ? ' aria-current="step"' : ""}><span class="pa-dot">${done ? CHECK : i + 1}</span><div><div class="pa-steprow"><b>${name}</b><span>${count}</span></div>${on && count !== "" ? `<div class="pa-bar"><i style="width:${Math.min(100, Math.round(share * 100))}%"></i></div>` : ""}${note ? `<span class="muted">${note}</span>` : ""}</div></li>`;
    })
    .join("");
  const box = g.boxes.find((b) => b.left);
  const photo = box ? [`data-photo="${esc(box.location)}"`, `Fota låda ${esc(box.location)}, ${box.left} kvar`] : ph?.unplaced ? [`data-pa="place"`, `Ge ${fig(ph.unplaced)} en låda`] : null;
  const cta = [];
  if (g.stage === "ta_emot") {
    cta.push([`data-receive="${p.id}"`, draft ? "Fortsätt ta emot" : got ? "Ta emot resten" : "Ta emot partiet"]);
    if (got && photo) cta.push(photo);
    if (got && st.can_deliver && !draft) cta.push([`data-delivered="${p.id}"`, "Resten kommer inte"]);
  } else {
    if (draft && st.can_receive) cta.push([`data-receive="${p.id}"`, "Fortsätt ta emot"]);
    if (g.stage === "fota" && photo) cta.push(photo);
    if (g.stage === "lagg_ut") cta.push([`data-pa="publish"`, `Lägg ut ${fig(ph.total - ph.listed)}`]);
  }
  const meta = [p.batch_code, SOURCE[p.source] ?? p.source, day(p.bought_at), e.cost_ore == null ? "kostnad okänd" : kr(e.cost_ore)].filter(Boolean).map(esc).join(" · ");
  const back = e.paid_net_ore + e.pending_net_ore;
  return `<div id="l-batch-card" data-id="${p.id}" class="pa-page">
    <div><h2 class="pa-h1">${esc(title(p))}</h2><p class="muted">${meta}</p></div>
    ${over(g) ? `<div class="pa-card pa-pad"><div><h3 class="pa-warn">${over(g)} fler än du köpte</h3><p class="muted">Du köpte ${g.expected} och räknade in ${g.received}.</p></div><div class="pa-two"><button type="button" class="secondary" data-pa="accept">Ja, ${g.received} stämmer</button><button type="button" class="secondary" data-pa="fix">Räkna om</button></div></div>` : ""}
    <ol class="pa-card pa-steps">${stepHtml}</ol>
    <div class="pa-card">
      ${got ? linkRow('data-pa="content"', "Innehåll", g.boxes.length ? `Låda ${esc(g.boxes.map((b) => b.location).join(", "))}` : fig(g.received)) : ""}
      ${linkRow('data-pa="money"', "Ekonomi", back ? `${kr(back)} tillbaka` : "")}
      ${g.large ? linkRow('data-pa="large"', "Stall och fordon", `${g.large} att gå igenom`) : ""}
      ${x?.utred ? linkRow('data-pa="parts"', "Att utreda", `${x.utred} st`) : ""}
      ${got && g.stage !== "ta_emot" && !draft && st.can_receive ? linkRow(`data-receive="${p.id}"`, "Ta emot fler") : ""}
    </div>
    ${r.delete_block === undefined ? "" : `<button type="button" class="link danger" data-pa="delete">Ta bort inköpet</button>`}
    ${cta.length ? `<div class="pa-cta">${cta.map(([attr, text], i) => `<button type="button" class="${i ? "secondary" : "primary"} big" ${attr}>${text}</button>`).join("")}</div>` : ""}
  </div>`;
}

// Bara tomma inköp går att ta bort. Annars förklarar appen varför.
async function deletePurchase(btn) {
  const { id } = now;
  const r = cache.get(id);
  const { p } = infoOf(r);
  if (r.delete_block) {
    const tip = r.items.some(removable) ? " Räknade du fel? Öppna Innehåll och tryck Rätta antalet." : "";
    return alert(`${title(p)} går inte att ta bort: ${r.delete_block}.${tip}`);
  }
  const draft = r.classes?.draft || hasLocalDraft(id) ? " Den påbörjade mottagningen försvinner också." : "";
  if (!confirm(`Ta bort ${title(p)}?${draft} Det går inte att ångra.`)) return;
  btn.disabled = true;
  if (!(await d.run(() => d.inv("purchase_delete", { purchase_id: id })))) {
    btn.disabled = false;
    return refresh();
  }
  clearLocal(id);
  cache.delete(id);
  list = list?.filter((b) => b.id !== id) ?? null;
  if (now.id !== id) return;
  up();
  d.status(`✓ ${title(p)} är borttaget`);
}

function contentPage(r) {
  const { esc, kr } = d;
  const { x, c, g } = infoOf(r);
  const people = (k) => [...k.people.map((p) => `${p.n} ${p.name}`), ...[k.n - k.people.reduce((a, p) => a + p.n, 0)].filter(Boolean).map((n) => `${n} utan namn`)].join(", ");
  const cats = (x?.categories ?? []).map((k) => [`${esc(many(k.category))}${PERSONS.includes(k.category) ? `<br><span class="muted">${esc(people(k))}</span>` : ""}`, k.n]);
  const rest = r.items.filter((i) => !i.category).length;
  if (rest) cats.push([cats.length ? "Övrigt" : "Utan sort", rest]);
  const noBox = r.items.filter((i) => i.status === "i_lager" && !i.location).length;
  const more = [
    x?.groups?.premium ? ["Premium", x.groups.premium] : null,
    x?.parts_qty ? ["Räknade reservdelar", x.parts_qty] : null,
    x?.bags ? ["Oräknade påsar", `${x.bags_open} av ${x.bags}`] : null,
    x?.utred ? ["Att utreda", x.utred] : null,
    x?.kassation ? ["Kasserade", x.kassation] : null,
    c.reserved ? ["Sålda, inte skickade", c.reserved] : null,
    c.shipped ? ["Skickade", c.shipped] : null,
    c.returned ? ["I retur", c.returned] : null,
    c.missing ? ["Saknas", c.missing] : null,
  ].filter(Boolean);
  return `<div class="pa-page"><h2 class="pa-h1">Innehåll</h2>
    ${section("Sorter", cats)}
    ${section("Lådor", [...g.boxes.map((b) => [`Låda ${esc(b.location)}`, b.n]), ...(noBox ? [["Ingen låda", noBox]] : [])])}
    ${section("Övrigt om partiet", more)}
    ${r.items.some(removable) ? `<button type="button" class="secondary big" data-pa="fix">Rätta antalet</button>` : ""}
    <details class="fold"><summary>Alla exemplar (${r.items.length})</summary>
      <div class="l-list">${r.items
        .map((i) => `<div class="l-item"><span><b>${esc(i.id)}</b> ${i.person_name ? `${esc(i.person_name)} · ` : i.category ? `${esc(categoryLabel(i.category))} · ` : ""}${esc(i.location ?? "utan plats")} · ${kr(i.cost_ore)} · ${STATUS[i.status] ?? i.status}</span>${PERSONS.includes(i.category) && !i.person_id ? `<button type="button" class="link" data-bidentify="${esc(i.id)}">Identifiera</button>` : ""}${["i_lager", "saknas"].includes(i.status) && !i.reserved_order ? `<button type="button" class="link" data-void="${esc(i.id)}">Rätta bort</button>` : ""}</div>`)
        .join("")}</div>
    </details></div>`;
}

function moneyPage(r) {
  const { esc, kr } = d;
  const { p, x, e, st, g } = infoOf(r);
  const cc = x?.cost ?? {};
  const extra = (cc.shipping_ore ?? 0) + (cc.fees_ore ?? 0);
  const n = x?.items ?? g.received;
  const alloc = x
    ? [
        ["Fördelning", esc(cc.method)],
        ["På figurerna", kr(cc.on_items_ore)],
        ...(cc.parts_ore ? [["På reservdelarna", kr(cc.parts_ore)]] : []),
        ...(cc.unallocated_ore ? [["Ofördelat", kr(cc.unallocated_ore)]] : []),
        ["Kostnad för det som är kvar", `${kr(e.stock_cost_ore)}${e.stock_unknown_items ? ` + ${e.stock_unknown_items} okända` : ""}`],
      ]
    : [];
  const note = [cc.note ? `${cc.note}${st.can_decide_loss ? ". Kostnaden räknas inte som förlust förrän du beslutat det." : ""}` : "", cc.preliminary_reason ? `${cc.preliminary_reason}.` : "", r.missing_data.length && st.received ? `Saknas: ${r.missing_data.join(", ")}` : ""].filter(Boolean);
  const buttons = [
    st.can_deliver ? `<button type="button" class="secondary" data-delivered="${p.id}">Allt är levererat</button>` : "",
    st.can_close ? `<button type="button" class="secondary" data-closebatch="${p.id}">Slutför kostnadsfördelningen</button>` : "",
    st.can_decide_loss ? `<button type="button" class="secondary" data-loss="${p.id}" data-total="${esc(kr(e.cost_ore))}">Beslut: förlust</button>` : "",
  ].join("");
  return `<div class="pa-page"><h2 class="pa-h1">Ekonomi</h2>
    ${rows([
      ["Betalat", `<span id="l-batch-total">${kr(e.cost_ore)}</span>`],
      ...(extra ? [["varav frakt", kr(cc.shipping_ore ?? 0), "pa-thin"], ["varav avgifter", kr(cc.fees_ore ?? 0), "pa-thin"]] : []),
      ["Per figur", e.cost_ore == null ? "okänt" : n ? kr(Math.round((e.cost_ore - (cc.parts_ore ?? 0)) / n)) : "räknas ut vid mottagning"],
      ["Sålt för, efter avgifter", kr(e.paid_net_ore)],
      ...(e.pending_net_ore ? [["Sålt men inte skickat", kr(e.pending_net_ore)]] : []),
      ["Kvar att tjäna in", e.remaining_to_recover_ore == null ? "okänt" : kr(Math.max(0, e.remaining_to_recover_ore))],
    ])}
    ${st.received ? section("Så är kostnaden fördelad", alloc) : ""}
    ${note.map((t) => `<p class="hint">${esc(t)}</p>`).join("")}
    ${buttons ? `<div class="pa-stack">${buttons}</div>` : ""}</div>`;
}

// ---------- räkna om ----------
// Fel antal i en låda: ta bort det som inte finns. Bara figurer som varken är sålda eller
// utlagda, helst utan bild. Kostnaden fördelas om av servern.
const removable = (i) => ["i_lager", "saknas"].includes(i.status) && !i.reserved_order && !i.active_listings;
const groupName = (i) => `${i.person_name ?? (i.category ? many(i.category) : "Övrigt")}${i.location ? ` · Låda ${i.location}` : " · Ingen låda"}`;
function fixGroups(r) {
  const out = new Map();
  for (const i of r.items.filter((x) => ["i_lager", "saknas"].includes(x.status))) {
    const g = out.get(groupName(i)) ?? { n: 0, free: [] };
    g.n++;
    if (removable(i)) g.free.push(i);
    out.set(groupName(i), g);
  }
  for (const g of out.values()) g.free.sort((a, b) => Number(Boolean(a.image)) - Number(Boolean(b.image)) || (b.seq ?? 0) - (a.seq ?? 0));
  return out;
}
const removing = () => Object.values(fix ?? {}).reduce((a, n) => a + n, 0);

function fixPage(r) {
  const { esc } = d;
  const { st, p } = infoOf(r);
  const n = removing();
  return `<div class="pa-page"><div><h2 class="pa-h1">Räkna om</h2><p class="muted">Skriv hur många som finns på riktigt.</p></div>
    <div class="pa-card">${[...fixGroups(r)]
      .map(([k, g]) => {
        const off = fix?.[k] ?? 0;
        return `<div class="pa-line"><span>${esc(k)}</span><span class="pa-count"><button type="button" class="pa-round" data-fix="${esc(k)}" data-by="1" aria-label="En mindre: ${esc(k)}" ${off < g.free.length ? "" : "disabled"}>−</button><b>${g.n - off}</b><button type="button" class="pa-round" data-fix="${esc(k)}" data-by="-1" aria-label="En till: ${esc(k)}" ${off ? "" : "disabled"}>+</button></span></div>`;
      })
      .join("")}</div>
    ${st.can_receive ? `<button type="button" class="link" data-receive="${p.id}">Det finns fler än så: ta emot fler</button>` : ""}
    <div class="pa-cta"><button type="button" class="primary big" data-pa="savefix" ${n ? "" : "disabled"}>${n ? `Ta bort ${fig(n)}` : "Inget ändrat"}</button></div></div>`;
}

async function saveFix(btn) {
  const r = cache.get(now.id);
  const ids = [...fixGroups(r)].flatMap(([k, g]) => g.free.slice(0, fix[k] ?? 0).map((i) => i.id));
  btn.disabled = true;
  let n = 0;
  for (const id of ids) {
    if (!(await d.run(() => d.inv("void_item", { item_id: id, reason: "räknat om" }), `Rättar ${n + 1} av ${ids.length}…`))) break;
    n++;
  }
  const failed = n < ids.length ? $("l-status").textContent : "";
  fix = {};
  await refresh();
  if (failed) return paint(), d.status(`${failed} ${n} av ${ids.length} togs bort.`);
  up();
  d.status(`✓ ${fig(n)} borttagna, kostnaden är fördelad om`);
}

// ---------- mottagningen ----------
function receive(id) {
  $("l-batch").innerHTML = `<p class="muted">Hämtar inköpet…</p>`;
  return openReceive(
    {
      inv: d.inv, esc: d.esc, kr: d.kr, status: d.status, sthlm: d.sthlm, shrinkImage: d.shrinkImage,
      onDone: (pid, saved, res) => {
        if (now.page !== "receive" || now.id !== pid) return;
        if (!saved) return up();
        result = { pid, ...res };
        go("done", pid, { replace: true });
        load(pid).then(() => now.page === "done" && paintDone());
      },
      openBoxPhoto: (box) => openPhoto(box),
    },
    id,
  );
}

function paintDone() {
  const { esc } = d;
  const s = result?.pid === now.id ? result : null;
  if (!s) return up();
  const r = cache.get(now.id);
  const g = r ? infoOf(r).g : null;
  const box = g?.boxes.find((b) => s.boxes.includes(b.location) && b.left) ?? g?.boxes.find((b) => b.left);
  const marks = s.boxes.length ? `Märk ${s.boxes.length > 1 ? "lådorna" : "lådan"} ${new Intl.ListFormat("sv").format(s.boxes)}.` : "";
  const later = g?.stage === "ta_emot" ? " Partiet ligger kvar under Att ta emot tills resten kommer." : "";
  $("l-batch").innerHTML = `<div class="pa-page pa-done"><span class="pa-ok">${CHECK}</span>
    <h2 class="pa-h1">${s.n ? `${fig(s.n)} i lagret` : "Mottaget"}</h2>
    <p class="muted pa-big">${esc(marks)}${later}</p>
    <p class="muted" id="pa-receipt">${esc(s.text)}</p>
    <div class="pa-cta">${box ? `<button type="button" class="primary big" data-photo="${esc(box.location)}">Börja fota</button>` : ""}<button type="button" class="${box ? "secondary" : "primary"} big" data-pa="up">Till partiet</button></div></div>`;
}

// ---------- foto ----------
// Lådan öppnas i fotovyn. Länken överst leder tillbaka till partiet, även efter kameran.
function openPhoto(box) {
  photoFrom = { id: now.id, title: title(cache.get(now.id)?.purchase ?? list?.find((b) => b.id === now.id)) };
  const id = now.id;
  remember({ page: "photo", id, box });
  d.setPanel("photo", { box });
}
export function paintPhotoBack(keep) {
  if (!keep) photoFrom = null;
  $("l-photo-back").hidden = !photoFrom;
  if (photoFrom) $("l-photo-back-text").textContent = photoFrom.title;
}
function backFromPhoto() {
  const { id } = photoFrom;
  if (history.state?.party?.page === "photo") return history.back();
  d.setPanel("batches", { quiet: true, keepStatus: true });
  openParty(id, { pushed: false });
}

// ---------- nytt inköp ----------
async function saveNew(ev) {
  ev.preventDefault();
  const num = (id) => Number($(id).value) || 0;
  const purchase = {
    title: $("l-new-title").value.trim(),
    bought_at: $("l-new-date").value || d.today(),
    source: document.querySelector('input[name="l-new-source"]:checked')?.value ?? "annat",
    price: num("l-new-price"),
    shipping: num("l-new-ship"),
    fees: num("l-new-fees"),
    item_count: num("l-new-count") || null,
  };
  const btn = ev.target.querySelector('[type="submit"]');
  btn.disabled = true;
  const r = await d.run(() => d.api({ action: "purchase_save", purchase }));
  btn.disabled = false;
  if (!r) return;
  $("l-new-form").reset();
  if (now.page !== "new") return;
  go("party", r.id, { replace: true });
  d.status("✓ Inköpet är sparat");
}

// ---------- knapparna ----------
const ACTIONS = {
  new: () => go("new", null),
  up,
  retry: () => show(now),
  content: () => go("content"),
  money: () => go("money"),
  fix: () => go("fix"),
  savefix: saveFix,
  delete: deletePurchase,
  large: () => d.setPanel("large"),
  parts: () => d.setPanel("parts"),
  place: () => d.openItems("saknar_plats"),
  publish: () => d.openGroups(cache.get(now.id)?.progress?.photo?.review ? "review" : undefined),
  // Räknat antal stämmer: det väntade antalet var fel.
  accept: async () => {
    const id = now.id;
    const n = infoOf(cache.get(id)).g.received;
    if (await d.run(() => d.api({ action: "purchase_save", purchase: { id, item_count: n } }))) {
      await load(id);
      d.status(`✓ Sparat, partiet har ${fig(n)}`);
    }
  },
};

async function onClick(e) {
  const t = e.target.closest("button");
  if (!t || t.closest("#rc")) return; // mottagningen sköter sina egna knappar
  const ds = t.dataset;
  if (ds.pa) return ACTIONS[ds.pa]?.(t);
  if (ds.batch) return go("party", Number(ds.batch));
  if (ds.receive) return go("receive", Number(ds.receive));
  if (ds.photo) return openPhoto(ds.photo);
  if (ds.fix) {
    fix[ds.fix] = Math.max(0, (fix[ds.fix] ?? 0) + Number(ds.by));
    return paint();
  }
  if (ds.bidentify) return d.identify(cache.get(now.id).items.find((i) => i.id === ds.bidentify), refresh);
  if (ds.delivered) return (await d.run(() => d.inv("delivered", { purchase_id: Number(ds.delivered) }))) && refresh();
  if (ds.loss) {
    if (!confirm(`Hela leveransen är kasserad och inget mer kommer. Räkna hela kostnaden${ds.total ? ` (${ds.total})` : ""} som förlust? Det går inte att ångra här.`)) return;
    return (await d.run(() => d.inv("decide_loss", { purchase_id: Number(ds.loss), confirm: true }))) && refresh();
  }
  if (ds.closebatch) {
    if (!confirm("Slutföra kostnadsfördelningen? Kostnaden räknas då som slutlig. Utreds något senare fördelas den om, med historik.")) return;
    return (await d.run(() => d.inv("close_batch", { purchase_id: Number(ds.closebatch) }))) && refresh();
  }
  if (ds.void) {
    const reason = prompt(`Varför ska ${ds.void} bort? (t.ex. räknade fel, trasig)`);
    if (!reason) return;
    const r = await d.run(() => d.inv("void_item", { item_id: ds.void, reason }));
    if (!r) return;
    await refresh();
    d.status(`✓ ${ds.void} rättad bort, kostnaden fördelades om${r.affected_sold?.length ? ` (${r.affected_sold.length} sålda påverkas)` : ""}`);
  }
}

// Bakåt i webbläsaren eller med svep. app.js byter vy först när adressen ändrats.
async function onPop(e) {
  const p = e.state?.party;
  if (location.hash !== "#lager") return now.page === "receive" && leaveReceive();
  if (!(await d.enabled()) || document.body.dataset.view !== "lager") return;
  if (p?.page === "photo") return d.setPanel("photo", { box: p.box });
  // Klarsidan finns bara direkt efter mottagningen.
  if (p) {
    d.setPanel("batches", { quiet: true, keepStatus: true });
    history.replaceState(e.state, "", "#lager");
    return show(p.page === "done" && result?.pid !== p.id ? { page: "party", id: p.id } : p);
  }
  if (d.panel() === "batches" && now.page !== "list") show({ page: "list" });
}

export function setupPartier(deps) {
  d = deps;
  $("l-batches").addEventListener("click", onClick);
  $("l-batch").addEventListener("click", onClick);
  $("pa-back").addEventListener("click", () => (now.page === "receive" && $("rc") ? closeReceive() : up()));
  $("l-photo-back").addEventListener("click", backFromPhoto);
  $("l-new-form").addEventListener("submit", saveNew);
  window.addEventListener("popstate", onPop);
}
