// Annonser → Kampanjer → Automatisering: prisstegen (lib/pricestep.js) i appen.
// Läge, nästa körning, annonsbudget, regler, förhandsgranskning med filter, godkännande i
// grupp, inställningar, logg och analys. Standardläget är simulering: inga priser ändras.
let d;
let filter = "förslag";
let runId = null; // null = senaste körningen
let rows = [];
let status = null;
const picked = new Set();
const $ = (id) => document.getElementById(id);
const kr = (ore) => (ore == null ? "–" : `${(ore / 100).toLocaleString("sv-SE", { maximumFractionDigits: 2 })} kr`);
const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
const MODE = { sim: "Simulering", approve: "Godkänn i grupp", auto: "Automatiskt" };
const LEVEL = { normal: "Normal drift", warn: "Varning", block_restart: "Omstarter spärrade", block_all: "Alla starter spärrade" };
const STATUS = { förslag: "Förslag", hoppad: "Ingen ändring", skickas: "Skickas", bekräftad: "Sänkt", osäker: "Osäkert utfall", fel: "Fel", avbruten: "Avbruten", ångrad: "Ångrad" };

export function setupPriceStep(deps) {
  d = deps;
  for (const b of document.querySelectorAll("#k-tabs [data-ktab]")) {
    b.addEventListener("click", () => showTab(b.dataset.ktab));
  }
  $("ps-filter").addEventListener("click", (e) => {
    const b = e.target.closest("[data-psf]");
    if (!b) return;
    filter = b.dataset.psf;
    for (const c of document.querySelectorAll("#ps-filter .chip")) c.classList.toggle("on", c === b);
    loadRows();
  });
  $("ps-list").addEventListener("change", (e) => {
    const cb = e.target.closest("[data-pick]");
    if (!cb) return;
    const id = Number(cb.dataset.pick);
    if (cb.checked) picked.add(id);
    else picked.delete(id);
    paintTotals();
  });
  $("ps-list").addEventListener("click", async (e) => {
    const b = e.target.closest("[data-undo],[data-resume],[data-pause]");
    if (!b) return;
    try {
      if (b.dataset.undo) msg((await d.api({ action: "ps_undo", change_id: Number(b.dataset.undo) })).reason || "Ångrad – regeln är pausad för exemplaret");
      if (b.dataset.pause) await d.api({ action: "ps_pause", item_id: b.dataset.pause, reason: "pausad i appen" });
      if (b.dataset.resume) await d.api({ action: "ps_pause", item_id: b.dataset.resume, resume: true, price_kr: Number(b.dataset.price) || undefined });
      loadRows();
    } catch (err) {
      msg(`⚠️ ${err.message}`);
    }
  });
  $("ps-runs").addEventListener("click", (e) => {
    const b = e.target.closest("[data-run]");
    if (!b) return;
    runId = Number(b.dataset.run);
    filter = "";
    for (const c of document.querySelectorAll("#ps-filter .chip")) c.classList.toggle("on", c.dataset.psf === "");
    loadRows();
    $("ps-list").scrollIntoView({ block: "start" });
  });
  $("ps-simulate").addEventListener("click", async () => {
    $("ps-simulate").disabled = true;
    msg("Simulerar…");
    try {
      const r = await d.api({ action: "ps_simulate" });
      msg(`Simulering klar: ${r.summary.proposals} förslag, ${r.summary.skipped} utan ändring. Inga priser ändrades.`);
      await openAutomation();
    } catch (err) {
      msg(`⚠️ ${err.message}`);
    } finally {
      $("ps-simulate").disabled = false;
    }
  });
  $("ps-reconcile").addEventListener("click", async () => {
    try {
      const r = await d.api({ action: "ps_reconcile" });
      msg(`${r.checked} osäkra utfall avstämda`);
      openAutomation();
    } catch (err) {
      msg(`⚠️ ${err.message}`);
    }
  });
  $("ps-apply").addEventListener("click", async () => {
    const ids = [...picked];
    if (!ids.length) return;
    const total = rows.filter((r) => picked.has(r.id)).reduce((a, r) => a + (r.before_ore - r.after_ore), 0);
    if (!confirm(`Sänk ${ids.length} annonser med totalt ${kr(total)}? Varje pris kontrolleras mot Tradera precis före ändringen.`)) return;
    $("ps-apply").disabled = true;
    try {
      const out = [];
      for (let i = 0; i < ids.length; i += 25) out.push(...(await d.api({ action: "ps_apply", change_ids: ids.slice(i, i + 25) })).results);
      const ok = out.filter((r) => r.status === "bekräftad").length;
      const stop = out.filter((r) => r.status !== "bekräftad");
      msg(`${ok} sänkta${stop.length ? `, ${stop.length} stoppade: ${stop.slice(0, 3).map((r) => r.reason).join(" · ")}` : ""}`);
      picked.clear();
      openAutomation();
    } catch (err) {
      msg(`⚠️ ${err.message}`);
      paintTotals();
    }
  });
  $("ps-base").addEventListener("click", async () => {
    const items = rows.filter((r) => r.flags?.missing_base && r.item_id && !r.item_id.startsWith("annons:") && r.before_ore).map((r) => ({ item_id: r.item_id, price_kr: r.before_ore / 100 }));
    if (!items.length) return;
    if (!confirm(`Godkänn aktuellt pris som baspris för ${items.length} exemplar? Inga priser sänks nu; stegen räknas från dessa priser och aktiv tid från verifierade annonsperioder.`)) return;
    try {
      const r = await d.api({ action: "ps_base_confirm", items });
      msg(`${r.confirmed} baspriser sparade. Kör en ny simulering för att se förslagen.`);
    } catch (err) {
      msg(`⚠️ ${err.message}`);
    }
  });
  $("ps-rules").addEventListener("change", async (e) => {
    const cb = e.target.closest("[data-rule]");
    if (!cb) return;
    try {
      await d.api({ action: "ps_settings", settings: { rules: { [cb.dataset.rule]: { enabled: cb.checked } } } });
      openAutomation();
    } catch (err) {
      cb.checked = !cb.checked;
      msg(`⚠️ ${err.message}`);
    }
  });
  $("ps-set-save").addEventListener("click", async () => {
    const settings = {
      mode: $("ps-set-mode").value,
      paused: $("ps-set-paused").checked,
      min_tb_ore: Math.round(Number($("ps-set-mintb").value) * 100),
      pack_ore: Math.round(Number($("ps-set-pack").value) * 100),
      round_nine: $("ps-set-nine").checked,
      control_on: $("ps-set-control").checked,
    };
    try {
      await d.api({ action: "ps_settings", settings });
      $("ps-set-msg").textContent = "✓ Sparat";
      openAutomation();
    } catch (err) {
      $("ps-set-msg").textContent = `⚠️ ${err.message}`;
    }
  });
}

export function showTab(tab) {
  for (const c of document.querySelectorAll("#k-tabs [data-ktab]")) {
    c.classList.toggle("on", c.dataset.ktab === tab);
    c.setAttribute("aria-selected", String(c.dataset.ktab === tab));
  }
  $("k-auto").hidden = tab !== "auto";
  $("k-manual").hidden = tab === "auto";
  if (tab === "auto") openAutomation();
}

const msg = (t) => ($("ps-msg").textContent = t);

export async function openAutomation() {
  runId = null;
  try {
    status = await d.api({ action: "ps_status" });
  } catch (err) {
    $("ps-mode-note").textContent = `⚠️ ${err.message}`;
    return;
  }
  paintStatus();
  loadRows();
  loadRuns();
  loadAnalysis();
}

function paintStatus() {
  const s = status.settings;
  const mode = $("ps-mode");
  mode.textContent = s.paused && s.mode !== "sim" ? `${MODE[s.mode]} · pausad` : MODE[s.mode];
  mode.className = `ps-pill ${s.mode === "sim" ? "sim" : s.paused ? "stop" : "live"}`;
  $("ps-mode-note").textContent =
    s.mode === "sim"
      ? "Simulering: förslag och förklaringar sparas, inga priser ändras på Tradera."
      : s.paused
        ? "Global paus: inga priser ändras förrän pausen hävs."
        : s.mode === "approve"
          ? "Godkänn i grupp: bara valda, fortfarande giltiga förslag skrivs."
          : "Automatiskt: aktiverade, verifierade regler körs vid nattkörningen.";
  const lr = status.last_run;
  $("ps-run").textContent = lr
    ? `Senaste körning ${new Date(lr.created_at).toLocaleString("sv-SE", { dateStyle: "short", timeStyle: "short" })} (${MODE[lr.mode] ?? lr.mode}): ${lr.summary?.proposals ?? 0} förslag, ${lr.summary?.skipped ?? 0} utan ändring. Nästa körning: vid nattkörningen.`
    : "Ingen körning än. Nästa körning: vid nattkörningen, eller tryck Simulera nu.";
  $("ps-reconcile").hidden = !status.failed;
  $("ps-version").textContent = `regelversion ${s.rule_version}`;
  // Budget
  const b = status.budget;
  $("ps-b-month").textContent = b.month;
  $("ps-b-used").textContent = String(b.used);
  $("ps-b-planned").textContent = String(b.planned);
  $("ps-b-avail").textContent = String(b.available);
  const lvl = $("ps-b-level");
  lvl.textContent = LEVEL[b.level];
  lvl.className = `ps-pill ${b.level === "normal" ? "ok" : b.level === "warn" ? "warn" : "stop"}`;
  const bar = $("ps-b-bar");
  bar.querySelector(".h2-fill").style.width = `${Math.min(100, ((b.used + b.planned) / b.limit) * 100)}%`;
  bar.querySelector(".h2-fill").className = `h2-fill ${b.level === "normal" ? "" : b.level === "warn" ? "warn" : "stop"}`;
  bar.querySelector(".ps-mk-warn").style.left = `${(s.budget.warn / b.limit) * 100}%`;
  bar.querySelector(".ps-mk-block").style.left = `${(s.budget.block_restart / b.limit) * 100}%`;
  bar.setAttribute("aria-label", `Annonsstarter ${b.used} använda och ${b.planned} planerade av ${b.limit}`);
  $("ps-b-note").textContent = `${b.verified ? "Verifierat" : "Uppskattat"}: starter som appen sett (aktiva annonser och omstarter). ${b.synced_at ? `Senast synkat ${new Date(b.synced_at).toLocaleString("sv-SE", { dateStyle: "short", timeStyle: "short" })}.` : "Inte synkat än."}${b.exceeded ? ` Överskridet med ${b.exceeded}.` : ""}${b.verified ? "" : " Starter som avslutats osålda utan att appen sett dem saknas – automatisk publicering och omstart är stoppade."}`;
  const p = b.plan;
  $("ps-b-plan").textContent = `Planeringsstöd: ${p.nya} nya · ${p.omstarter} omstarter · ${p.paket} paket · ${p.reserv} i reserv. Osåltavgift kan uppstå för osålda annonser från nummer ${b.limit + 1}.`;
  // Regler
  $("ps-rules").innerHTML = Object.entries(s.rules)
    .map(([k, r]) => {
      const c = status.per_group?.[k] ?? {};
      const counts = [c.förslag ? `${c.förslag} förslag` : "", c.golv ? `${c.golv} vid golv` : "", c.kostnad ? `${c.kostnad} saknar kostnad` : "", c.paus ? `${c.paus} pausade` : "", c.beslut ? `${c.beslut} beslut` : ""].filter(Boolean).join(" · ");
      const toggle = r.mode === "auto" ? `<label class="ps-switch"><input type="checkbox" data-rule="${k}" ${r.enabled ? "checked" : ""}><span>${r.enabled ? "På" : "Av"}</span></label>` : `<span class="ps-pill sim">${r.mode === "paket" ? "Paket" : "Manuell"}</span>`;
      const steps = r.steps.filter((x) => x.pct).map((x) => `dag ${x.from}: ${x.pct} %`).join(", ");
      return `<div class="ps-rule"><div><b>${esc(r.label)}</b><small>${esc(r.note ?? (steps ? `${steps} · max ${r.max_pct} %` : ""))}</small>${counts ? `<small>${counts}</small>` : ""}</div>${toggle}</div>`;
    })
    .join("");
  // Inställningar
  $("ps-set-mode").value = s.mode;
  $("ps-set-mode").querySelector('[value="auto"]').disabled = !s.verified.quota_neutral_price_change;
  $("ps-set-paused").checked = s.paused;
  $("ps-set-mintb").value = String(s.min_tb_ore / 100);
  $("ps-set-pack").value = String(s.pack_ore / 100);
  $("ps-set-nine").checked = s.round_nine;
  $("ps-set-control").checked = s.control_on;
  const v = s.verified;
  $("ps-verify").innerHTML = [
    ["ok", "Provision 10 % på sålda varor (privatperson) – Traderas hjälpcenter."],
    ["ok", "Osåltavgift för osålda annonser från nummer 501 per kalendermånad, räknat på startdatum; omstarter och automatiska repetitioner är nya perioder – Traderas hjälpcenter."],
    [v.quota_neutral_price_change ? "ok" : "no", "Att en prisändring på samma annons inte räknas som annonsstart – inte verifierat. Automatiskt läge är spärrat."],
    [v.external_starts ? "ok" : "no", "Fullständig lista över starter utanför appen (även osålda som avslutats) – saknas. Budgeten är en uppskattning."],
    ["no", "Minimiavgift och tak för privatpersoners provision – inte verifierat (räknas som 0 och inget tak)."],
    ["no", "Automatiska omstarter som Tradera styr kan inte spärras från appen – stäng av dem i annonsen om budgeten är nära gränsen."],
  ]
    .map(([k, t]) => `<li class="${k}">${k === "ok" ? "✓" : "✕"} ${esc(t)}</li>`)
    .join("");
}

async function loadRows() {
  $("ps-list").innerHTML = `<li class="muted small">Hämtar…</li>`;
  try {
    const r = await d.api({ action: "ps_changes", filter: filter || null, run_id: runId });
    rows = r.rows ?? [];
  } catch (err) {
    $("ps-list").innerHTML = `<li class="hint">⚠️ ${esc(err.message)}</li>`;
    return;
  }
  for (const id of [...picked]) if (!rows.some((r) => r.id === id && r.status === "förslag")) picked.delete(id);
  const canWrite = status && status.settings.mode !== "sim" && !status.settings.paused;
  $("ps-count").textContent = rows.length ? `${rows.length} rader` : "";
  $("ps-list").innerHTML = rows.length
    ? rows
        .map((r) => {
          const f = r.flags ?? {};
          const isProp = r.status === "förslag";
          const tags = [f.jump ? "flera steg – kräver godkännande" : "", f.decision ? "sista steget" : "", f.limited_by_floor ? "begränsad av golvet" : "", f.control ? "jämförelsegrupp" : ""].filter(Boolean);
          const price = isProp || r.status === "bekräftad" || r.status === "ångrad" ? `${kr(r.before_ore)} → <b>${kr(r.after_ore)}</b>${f.actual_pct != null ? ` <small>(−${String(f.actual_pct).replace(".", ",")} %)</small>` : ""}` : r.before_ore != null ? kr(r.before_ore) : "";
          const tb = r.tb_ore != null ? `TB ${kr(r.tb_ore)}` : "TB okänt";
          const act = r.status === "bekräftad" && canWrite ? `<button type="button" class="link" data-undo="${r.id}">Ångra</button>` : f.paused && r.item_id ? `<button type="button" class="link" data-resume="${esc(r.item_id)}" data-price="${r.before_ore ? r.before_ore / 100 : ""}">Återuppta</button>` : f.deviating && r.item_id ? `<button type="button" class="link" data-resume="${esc(r.item_id)}" data-price="${r.before_ore ? r.before_ore / 100 : ""}">Återuppta från ${kr(r.before_ore)}</button>` : "";
          return `<li class="ps-row ${isProp ? "prop" : ""} st-${esc(r.status)}">
            ${isProp ? `<input type="checkbox" data-pick="${r.id}" ${picked.has(r.id) ? "checked" : ""} ${canWrite ? "" : "disabled"} aria-label="Välj ${esc(r.title)}">` : `<span class="ps-dot" aria-hidden="true"></span>`}
            <span class="ps-main"><span class="ps-title">${esc(r.title ?? r.listing_id)}</span>
              <small>${r.days != null ? `${r.days} aktiva dagar · ` : ""}${esc(STATUS[r.status] ?? r.status)}${r.reason ? ` · ${esc(r.reason)}` : ""}</small>
              ${tags.length ? `<small class="ps-tags">${tags.map(esc).join(" · ")}</small>` : ""}${act}</span>
            <span class="ps-price">${price}<small>${isProp || r.status === "hoppad" ? tb : ""}</small></span>
          </li>`;
        })
        .join("")
    : `<li class="muted small">${filter === "förslag" ? "Inga förslag i senaste körningen." : "Inga rader."}</li>`;
  $("ps-base").hidden = !rows.some((r) => r.flags?.missing_base && r.item_id && !String(r.item_id).startsWith("annons:"));
  paintTotals();
}

function paintTotals() {
  const sel = rows.filter((r) => picked.has(r.id));
  const canWrite = status && status.settings.mode !== "sim" && !status.settings.paused;
  const props = rows.filter((r) => r.status === "förslag");
  const sum = (list) => list.reduce((a, r) => a + (r.before_ore - r.after_ore), 0);
  $("ps-total").textContent = props.length
    ? canWrite
      ? `${sel.length} av ${props.length} valda · sänkning ${kr(sum(sel))}`
      : `${props.length} förslag · sänkning ${kr(sum(props))}. ${status?.settings.mode === "sim" ? "Simuleringsläge – godkännande är avstängt." : "Pausad – godkännande är avstängt."}`
    : "";
  $("ps-apply").disabled = !canWrite || !sel.length;
  $("ps-apply").textContent = sel.length ? `Godkänn ${sel.length} valda` : "Godkänn valda";
}

async function loadRuns() {
  try {
    const { runs } = await d.api({ action: "ps_runs" });
    $("ps-runs").innerHTML = runs.length
      ? runs.map((r) => `<li><button type="button" class="link" data-run="${r.id}">${new Date(r.created_at).toLocaleString("sv-SE", { dateStyle: "short", timeStyle: "short" })}</button> ${esc(MODE[r.mode] ?? r.mode)} · ${r.summary?.proposals ?? 0} förslag · ${r.summary?.skipped ?? 0} utan ändring${r.summary?.at_floor ? ` · ${r.summary.at_floor} vid golv` : ""}${r.summary?.missing_cost ? ` · ${r.summary.missing_cost} saknar kostnad` : ""}</li>`).join("")
      : `<li class="muted small">Ingen körning än.</li>`;
  } catch {
    $("ps-runs").innerHTML = "";
  }
}

async function loadAnalysis() {
  try {
    const a = await d.api({ action: "ps_analysis" });
    $("ps-an-range").textContent = "bekräftade sänkningar · uppskattat TB";
    $("ps-analysis").innerHTML = a.rows.length
      ? `<table class="md-table"><thead><tr><th>Grupp</th><th>Steg</th><th>Nått</th><th>Sålda</th><th>Andel</th><th>Faktisk rabatt</th><th>Median dagar</th><th>TB</th></tr></thead><tbody>${a.rows
          .map((r) => `<tr><td>${esc(status?.settings.rules[r.grp]?.label ?? r.grp)}</td><td>${r.pct} %</td><td>${r.reached}</td><td>${r.sold}</td><td>${r.share == null ? "–" : `${r.share} %`}</td><td>${r.actual_discount == null ? "–" : `${r.actual_discount} %`}</td><td>${r.median_days ?? "–"}</td><td class="ps-nowrap">${kr(r.tb_ore)}<br><small>${esc(String(r.tb_cover))} med kostnad</small></td></tr>`)
          .join("")}</tbody></table>`
      : `<p class="muted small">Ingen analys än: den fylls när sänkningar bekräftats. Nämnare = exemplar som nått steget. Jämför med jämförelsegruppen innan du drar slutsatser om rabattens effekt.</p>`;
  } catch {
    $("ps-analysis").innerHTML = "";
  }
}
