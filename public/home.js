// Hem: hur försäljningen ligger till, vad som brådskar och var du kan fortsätta.
//
// Ordning: sidhuvud, försäljning, att göra (högst tre rader), fortsätt där du slutade,
// senaste försäljningar. Varje källa hämtas för sig: långsam statistik stoppar aldrig
// packkön, och "Du är ikapp!" visas först när alla relevanta källor svarat utan fel och
// varken uppgifter eller pågående arbete finns.
import { queueOf } from "./boxphoto.js";
import { MONTHS, diffText, fmtKr, fmtPct, goalsFor, greeting, grossText, progress, sthlmParts, swedishDate, validateGoals } from "./home-goals.js";
import { clearResume, getResume } from "./resume.js";
import { ARROW } from "./ui.js";

let d; // beroenden från app.js
let gen = 0; // senaste renderingen; äldre svar ritas inte
let expanded = false;
let lastTasks = [];
const $ = (id) => document.getElementById(id);
const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

// ---------- uppgifter ----------
// src: { sync: {error, stale_at}, lager: {risk, to_pack, unmatched, large_waiting} | null,
//        photoBoxes: [{location}] | null, listings: {ready, approved} | null, unsent, resume }
// Prioritet: synkfel, dubbelförsäljning, packa, omatchade, foto, utgångna, granska, exportera,
// skicka till AI. Samma arbete räknas en gång: lådan i Fortsätt räknas inte i fotokön.
// Det som inte brådskar (Vinted-paket att reda ut, stall och fordon) finns bara i Lager.
export function buildTasks(src) {
  const t = [];
  const add = (key, n, text, go, level = "") => n && t.push({ key, n, text, go, level });
  if (src.sync?.error) t.push({ key: "sync", n: 1, text: src.sync.error, go: "ops", level: "bad" });
  for (const f of src.failed ?? []) t.push({ key: `fail:${f}`, n: 1, text: `Kunde inte hämta ${f} – försök igen om en stund`, go: f === "lagret" ? "lager" : f === "annonserna" ? "groups:review" : "ops", level: "bad" });
  if (src.sync?.stale) t.push({ key: "stale", n: 1, text: `Ordrarna kan vara inaktuella. Senaste lyckade hämtning: ${src.sync.stale}`, go: "ops", level: "warn" });
  const l = src.lager ?? {};
  add("risk", l.risk, `Ta bort ${plural(l.risk, "såld annons", "sålda annonser")}, annars kan figuren säljas två gånger`, "lager:tasks", "bad");
  add("pack", l.to_pack, `Packa ${plural(l.to_pack, "order", "ordrar")}`, "lager:orders");
  add("unmatched", l.unmatched, `Koppla ${plural(l.unmatched, "Tradera-försäljning", "Tradera-försäljningar")} till lagret`, "lager:tasks");
  const resumeBox = src.resume?.kind === "photo" ? src.resume.box : null;
  const boxes = (src.photoBoxes ?? []).filter((b) => b.location !== resumeBox);
  add("photo", boxes.length, `Fotografera ${plural(boxes.length, "låda", "lådor")}${boxes.length <= 3 ? ` (${boxes.map((b) => b.location).join(", ")})` : ""}`, "lager:photo");
  add("expired", l.expired, `Lägg ut ${plural(l.expired, "utgången annons", "utgångna annonser")} igen`, "lager:items:utgangna");
  const li = src.listings ?? {};
  add("review", li.ready, `Granska ${plural(li.ready, "annons", "annonser")}`, "groups:review");
  add("approved", li.approved, `Exportera ${plural(li.approved, "godkänd annons", "godkända annonser")} (Tradera-export)`, "groups:ready");
  const draftId = src.resume?.kind === "draft" ? src.resume.id : null;
  const unsent = Math.max(0, (src.unsent ?? 0) - (draftId ? 1 : 0));
  add("send", unsent, `Skicka ${plural(unsent, "annons", "annonser")} till AI`, "groups:send");
  // Prisstegen: bara beslut som kräver åtgärd och budgetvarning (inga kvittenser).
  const ps = src.priceSteps;
  if (ps) {
    const b = ps.budget ?? {};
    if (b.level && b.level !== "normal") t.push({ key: "ps_budget", n: 1, text: `Annonsbudget: ${b.used + b.planned} av ${b.limit} starter${b.level === "block_all" ? " – alla automatiska starter spärrade" : b.level === "block_restart" ? " – automatiska omstarter spärrade" : ""}`, go: "campaign:auto", level: b.level === "warn" ? "warn" : "bad" });
    add("ps_failed", ps.failed, `Stäm av ${plural(ps.failed, "prisändring", "prisändringar")} med okänt utfall`, "campaign:auto", "warn");
    const dec = (ps.jumps ?? 0) + (ps.decisions ?? 0);
    add("ps_decide", dec, `Besluta om ${plural(dec, "prissänkning", "prissänkningar")} (flera steg eller sista steget)`, "campaign:auto");
    add("ps_paket", ps.paket, `Bedöm ${plural(ps.paket, "annons", "annonser")} för paket`, "campaign:auto");
  }
  return t;
}

// "Du är ikapp!" bara när alla källor svarat, inget fel finns och inget väntar.
export const caughtUp = (tasks, resume, allAnswered) => allAnswered && !tasks.length && !resume;

// ---------- försäljning ----------
function paintSales(h) {
  const now = sthlmParts();
  const card = $("h-sales");
  const title = MONTHS[now.month - 1];
  $("h-sales-title").textContent = `${title[0].toUpperCase()}${title.slice(1)} ${now.year}`;
  if (!h?.month_totals) {
    $("h-sales-month").textContent = "–";
    for (const id of ["h-sales-goal", "h-sales-year", "h-sales-stats"]) $(id).textContent = "";
    $("h-bar-month").hidden = true;
    return;
  }
  const m = h.month_totals;
  const goals = goalsFor(h.year, h.goal);
  const p = progress(goals, { month: m.revenue, year: h.year_totals.revenue }, now.year === h.year && now.month === h.month ? now : { year: h.year, month: h.month, day: 1 });
  $("h-sales-month").textContent = fmtKr(m.revenue);
  const bar = (id, s, label) => {
    const el = $(id);
    el.hidden = !s.goal;
    if (!s.goal) return;
    el.querySelector(".h2-fill").style.width = `${(s.bar * 100).toFixed(1)}%`;
    el.setAttribute("aria-label", `${label}: ${fmtKr(s.actual)} av ${fmtKr(s.goal)}, plan hittills ${fmtKr(s.plan)}`);
  };
  const g = $("h-sales-goal");
  if (p.month.goal) {
    const dt = diffText(p.month.diff);
    const cls = Math.round(p.month.diff) > 0 ? "pos" : Math.round(p.month.diff) < 0 ? "neg" : "";
    g.innerHTML = `av ${fmtKr(p.month.goal)} · ${fmtPct(p.month.pct)} · <b class="h2-${cls || "even"}">${Math.round(p.month.diff) > 0 ? "▲ " : Math.round(p.month.diff) < 0 ? "▼ " : ""}${dt}</b>`;
  } else g.textContent = "";
  bar("h-bar-month", p.month, `${title} ${h.year}`);
  $("h-sales-year").textContent = p.year.goal ? `${h.year}: ${fmtKr(p.year.actual)} av ${fmtKr(p.year.goal)} · ${fmtPct(p.year.pct)}` : `${h.year}: ${fmtKr(p.year.actual)}`;
  const gross = grossText(m);
  $("h-sales-stats").innerHTML = [
    gross.value == null ? "" : `<span>Bruttovinst <b>${fmtKr(gross.value)}</b>${gross.cover ? ` <small>(${gross.cover})</small>` : ""}</span>`,
    `<span><b>${m.units}</b> sålda</span>`,
    `<span><b>${m.orders}</b> ${m.orders === 1 ? "order" : "ordrar"}</span>`,
  ].join("");
  card.setAttribute("aria-label", `${title}: ${fmtKr(m.revenue)} sålt. Öppna i Analys`);
}

async function loadSales(my) {
  const now = sthlmParts();
  const key = `home_sales_${now.year}_${now.month}`;
  paintSales(d.store.get(key, null));
  try {
    const h = await d.marketApi({ action: "books", op: "home", year: now.year, month: now.month, fee: d.fee() });
    if (my !== gen) return h;
    d.store.set(key, h);
    paintSales(h);
    paintRecent(h.recent);
    return h;
  } catch (err) {
    if (my === gen && !d.store.get(key, null)) $("h-status").textContent = `Kunde inte hämta försäljningen: ${err.message}`;
    if (my === gen) paintRecent(d.store.get(key, null)?.recent ?? null);
    return null;
  }
}

const PLATFORM = { tradera: "Tradera", vinted: "Vinted", blocket: "Blocket", marketplace: "Marketplace", loppis: "Loppis", annat: "Annat" };
function paintRecent(list) {
  const box = $("h-recent");
  box.hidden = !list?.length;
  if (!list?.length) return;
  $("h-recent-rows").replaceChildren(
    ...list.map((s) => {
      const b = Object.assign(document.createElement("button"), { type: "button", className: "h2-row" });
      b.dataset.order = s.order_id ?? "";
      const name = Object.assign(document.createElement("span"), { className: "h2-rowtext" });
      name.append(Object.assign(document.createElement("span"), { textContent: s.title || "Försäljning" }), Object.assign(document.createElement("small"), { textContent: `${PLATFORM[s.platform] ?? s.platform} · ${new Date(`${s.sold_at}T12:00:00`).toLocaleDateString("sv-SE", { day: "numeric", month: "short" })}${s.item_count > 1 ? ` · ${s.item_count} st` : ""}` }));
      b.append(name, Object.assign(document.createElement("b"), { className: "h2-amount", textContent: fmtKr(s.price) }));
      b.setAttribute("aria-label", `${s.title || "Försäljning"}, ${PLATFORM[s.platform] ?? s.platform}, ${fmtKr(s.price)}. Öppna`);
      return b;
    }),
  );
}

// ---------- fortsätt ----------
async function validResume() {
  const r = getResume();
  if (!r) return null;
  try {
    if (r.kind === "photo") {
      const [box, pending] = await Promise.all([d.inv("box_photo", { location: r.box }), d.pendingAds().catch(() => [])]);
      const q = queueOf(box.items, new Set(pending.map((p) => p.item)), {});
      if (!q.left) return clearResume((x) => x.kind === "photo" && x.box === r.box), null;
      return { ...r, title: `Fortsätt fota i ${box.location}`, sub: `${q.done} av ${q.total} klara · ${q.left} kvar${box.purchases.length ? ` · ${box.purchases.join(", ")}` : ""}`, button: `Fortsätt fota i ${box.location}` };
    }
    if (r.kind === "receive") {
      const ctx = await d.inv("receive_context", { purchase_id: r.purchase_id });
      const local = d.hasLocalDraft(r.purchase_id);
      if (!ctx.draft && !local) return clearResume((x) => x.kind === "receive" && x.purchase_id === r.purchase_id), null;
      const rows = ctx.draft?.data?.rows ?? [];
      const boxes = rows.filter((x) => x.box).map((x) => `${x.box} (${Object.values(x.counts ?? {}).reduce((a, b) => a + (Number(b) || 0), 0)} st)`);
      return { ...r, title: `Fortsätt ta emot ${ctx.purchase?.title ?? "inköpet"}`, sub: boxes.length ? `Påbörjat: ${boxes.join(", ")}` : "Påbörjad mottagning, sparad i telefonen", button: "Fortsätt mottagningen" };
    }
    if (r.kind === "draft") {
      const g = (await d.allGroups()).find((x) => x.id === r.id);
      if (!g || g.send || g.upload === "klar") return clearResume((x) => x.kind === "draft" && x.id === r.id), null;
      return { ...r, group: g, title: "Fortsätt med annonsutkastet", sub: `${plural(g.photos?.length ?? 0, "bild", "bilder")}${g.note ? ` · ${g.note.slice(0, 60)}` : ""}`, button: "Öppna utkastet" };
    }
  } catch {
    // Ingen kontakt: visa referensen utan siffror hellre än att tappa den.
    return { ...r, title: r.kind === "photo" ? `Fortsätt fota i ${r.box}` : "Fortsätt där du slutade", sub: "Aktuell status kunde inte hämtas", button: "Fortsätt", offline: true };
  }
  return null;
}

let resumeNow = null;
function paintResume(r) {
  resumeNow = r;
  $("h-resume").hidden = !r;
  if (!r) return;
  $("h-resume-text").textContent = r.title;
  $("h-resume-sub").textContent = r.sub ?? "";
  $("h-resume-go").textContent = r.button;
}

// ---------- att göra ----------
const WARN_ICON = `<svg class="ico" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3 2 21h20z"/><path d="M12 10v5M12 18v.01"/></svg>`;
// Det första du bör göra får sidans enda stora knapp. Resten ligger under Sedan.
const NEXT = { pack: "Packa", risk: "Visa annonserna", unmatched: "Koppla", photo: "Fota", expired: "Lägg ut igen", review: "Granska", approved: "Exportera", send: "Skicka", sync: "Koppla igen", ps_failed: "Stäm av", ps_decide: "Besluta", ps_paket: "Bedöm" };
function paintTasks(tasks) {
  lastTasks = tasks;
  const [first, ...rest] = tasks;
  $("h-next").hidden = !first;
  $("h-next").className = `h2-card ${first?.level ?? ""}`;
  if (first) {
    $("h-next-text").textContent = first.text;
    $("h-next-go").textContent = NEXT[first.key] ?? "Öppna";
    $("h-next-go").dataset.go = first.go;
  }
  const card = $("h-todo");
  card.hidden = !rest.length;
  if (!rest.length) return;
  const shown = expanded ? rest : rest.slice(0, 3);
  $("h-todo-rows").replaceChildren(
    ...shown.map((t) => {
      const b = Object.assign(document.createElement("button"), { type: "button", className: `h2-row h2-task ${t.level}` });
      b.dataset.go = t.go;
      const text = Object.assign(document.createElement("span"), { className: "h2-rowtext" });
      if (t.level) text.innerHTML = WARN_ICON;
      text.append(Object.assign(document.createElement("span"), { textContent: t.text }));
      b.append(text);
      b.insertAdjacentHTML("beforeend", ARROW);
      return b;
    }),
  );
  $("h-todo-count").textContent = rest.length > 3 ? `${rest.length} st` : "";
  $("h-todo-all").hidden = rest.length <= 3;
  $("h-todo-all").textContent = expanded ? "Visa färre" : `Visa alla (${rest.length})`;
}

export async function renderHome() {
  const my = ++gen;
  expanded = false;
  const name = d.store.get("first_name", "");
  $("h-greet").textContent = greeting(name);
  $("h-date").textContent = swedishDate();
  $("h-status").textContent = "";
  $("h-caught").hidden = true;
  if (!d.getToken()) {
    paintSales(null);
    paintTasks([]);
    paintResume(null);
    $("h-recent").hidden = true;
    $("h-status").textContent = "Ange lösenordet under Inställningar (kugghjulet) för att se försäljning och uppgifter.";
    return;
  }
  // Försäljningen laddar för sig och blockerar inte uppgifterna.
  loadSales(my);
  const failed = [];
  const [unsent, listings, lagerOn, ops, resume, priceSteps] = await Promise.all([
    d.allGroups().then((g) => g.filter((x) => !x.send).length).catch(() => 0),
    d.homeListings().catch(() => (failed.push("annonserna"), null)),
    d.lagerEnabled().catch(() => (failed.push("lagret"), false)),
    d.marketApi({ action: "tradera_status" }).catch(() => null),
    validResume(),
    d.priceSteps ? d.priceSteps().catch(() => null) : null,
  ]);
  let lager = null;
  let photoBoxes = null;
  if (lagerOn) {
    const [dash, ph] = await Promise.all([d.inv("dashboard", { brief: true }).catch(() => null), d.inv("photo_boxes").catch(() => null)]);
    if (!dash) failed.push("lagret");
    lager = dash;
    photoBoxes = ph?.boxes ?? null;
  }
  if (my !== gen) return;
  const sync = syncState(ops);
  const tasks = buildTasks({ sync, failed, lager, photoBoxes, listings, unsent, resume, priceSteps });
  paintTasks(tasks);
  paintResume(resume);
  $("h-caught").hidden = !caughtUp(tasks, resume, !failed.length && Boolean(ops));
  refreshOrders(my, lager, ops);
}

// Ligger ordrar och väntar frågar appen Tradera i bakgrunden om de redan är skickade
// (högst var 10:e minut). Stängs någon ritas Hem om.
const RESYNC_MS = 10 * 60000;
let resynced = 0;
async function refreshOrders(my, lager, ops) {
  if (!lager?.to_pack || !ops?.connected || Date.now() - resynced < RESYNC_MS) return;
  resynced = Date.now();
  const r = await d.marketApi({ action: "tradera_sync" }).catch(() => null);
  if (r?.sync?.shipped?.closed && my === gen) renderHome();
}

// Synkfel som påverkar order eller lager: Tradera-kontot (ordrarna) och hur gamla de är.
function syncState(ops) {
  if (!ops || ops.error) return null;
  const oa = { ...ops, synced_at: ops.sync?.synced_at };
  const left = oa.expires ? (Date.parse(oa.expires) - Date.now()) / 86400000 : null;
  if (oa.connected && left != null && left < 0) return { error: "Tradera-kontot är utloggat – nya ordrar hämtas inte. Koppla igen" };
  if (oa.synced_at && Date.now() - Date.parse(oa.synced_at) > 36 * 3600000) return { stale: d.ago(oa.synced_at) };
  return null;
}

function go(target) {
  const [view, panel, filter] = String(target).split(":");
  if (view === "lager") return d.openLager(panel, filter ? { filter } : {});
  if (view === "groups") return d.openGroups(panel);
  if (view === "ops") return d.openOps();
  if (view === "campaign") return d.openAutomation();
}

export function setupHome(deps) {
  d = deps;
  $("h-gear").addEventListener("click", () => d.openSettings());
  $("h-sales").addEventListener("click", () => d.openBooks());
  $("h-todo-rows").addEventListener("click", (e) => {
    const b = e.target.closest("[data-go]");
    if (b) go(b.dataset.go);
  });
  $("h-next-go").addEventListener("click", (e) => go(e.currentTarget.dataset.go));
  $("h-todo-all").addEventListener("click", () => {
    expanded = !expanded;
    paintTasks(lastTasks);
  });
  $("h-resume-go").addEventListener("click", () => {
    const r = resumeNow;
    if (!r) return;
    if (r.kind === "photo") return d.openLager("photo", { box: r.box, start: !r.offline });
    if (r.kind === "receive") return d.openLager("batches", { batch: r.purchase_id, receive: true });
    if (r.kind === "draft" && r.group) return d.openCapture(r.group);
  });
  $("h-recent-rows").addEventListener("click", (e) => {
    const b = e.target.closest(".h2-row");
    if (!b) return;
    if (b.dataset.order) return d.openLager("orders", { order: Number(b.dataset.order) });
    d.openBooks();
  });
  $("h-recent-all").addEventListener("click", () => d.openBooks());
}

// ---------- försäljningsmål (Inställningar) ----------
let goalYear = null;
export async function renderGoalsEditor() {
  const now = sthlmParts();
  const sel = $("s-goals-year");
  if (!sel.options.length) for (let y = Math.max(now.year, 2027) + 1; y >= 2025; y--) sel.append(Object.assign(document.createElement("option"), { value: String(y), textContent: String(y) }));
  goalYear ??= Math.max(now.year, 2027);
  sel.value = String(goalYear);
  $("s-goals-note").textContent = "Hämtar…";
  let saved = null;
  try {
    saved = (await d.marketApi({ action: "books", op: "home", year: goalYear, month: 1, fee: d.fee() })).goal;
  } catch (err) {
    $("s-goals-note").textContent = `${err.message}`;
  }
  const g = goalsFor(goalYear, saved);
  const months = g?.months ?? Array(12).fill(0);
  $("s-goals-note").textContent = saved ? `sparat ${new Date(saved.updated_at).toLocaleDateString("sv-SE")}` : g ? "startförslag – inte sparat" : "inget mål";
  $("s-goals-total").value = String(g?.total ?? 0);
  $("s-goals-months").innerHTML = months.map((v, i) => `<label class="field"><span>${MONTHS[i].slice(0, 3)}</span><input data-gm="${i}" type="number" inputmode="numeric" min="0" value="${v}"></label>`).join("");
  goalSum();
}
const goalMonths = () => [...document.querySelectorAll("#s-goals-months [data-gm]")].map((i) => Number(i.value) || 0);
function goalSum() {
  const months = goalMonths();
  const err = validateGoals(months, Number($("s-goals-total").value) || 0);
  $("s-goals-sum").textContent = err ?? `✓ Månaderna summerar till ${fmtKr(months.reduce((a, b) => a + b, 0))}`;
  $("s-goals-save").disabled = Boolean(err);
}
export function setupGoalsEditor() {
  $("s-goals-year").addEventListener("change", (e) => {
    goalYear = Number(e.target.value);
    renderGoalsEditor();
  });
  $("s-goals").addEventListener("input", goalSum);
  $("s-goals-spread").addEventListener("click", () => {
    // Fördela årsmålet med samma säsongsprofil som månaderna har nu (eller jämnt).
    const total = Number($("s-goals-total").value) || 0;
    const cur = goalMonths();
    const base = cur.reduce((a, b) => a + b, 0);
    const raw = cur.map((v) => (base ? (total * v) / base : total / 12));
    const out = raw.map((v) => Math.floor(v / 100) * 100);
    out[11] += total - out.reduce((a, b) => a + b, 0);
    for (const [i, el] of document.querySelectorAll("#s-goals-months [data-gm]").entries()) el.value = String(out[i]);
    goalSum();
  });
  $("s-goals-save").addEventListener("click", async () => {
    const months = goalMonths();
    const total = Number($("s-goals-total").value) || 0;
    const err = validateGoals(months, total);
    if (err) return ($("s-goals-sum").textContent = err);
    try {
      await d.marketApi({ action: "books", op: "goal_save", year: goalYear, months, total });
      $("s-goals-note").textContent = "✓ sparat";
    } catch (e) {
      $("s-goals-sum").textContent = `${e.message}`;
    }
  });
}
