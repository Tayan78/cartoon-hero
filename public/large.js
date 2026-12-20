// Stall och fordon: arbetskö för genomgång, saknade delar, komplettering och försäljning.
//
// Varje stall eller fordon är ett exemplar med eget lager-ID. Det börjar som Ej kontrollerat
// och ligger här tills det är klart; först då hamnar det i fotokön. Reservdelar som monteras
// tas ur reservdelslagret med en åtgärdsnyckel (ett dubbeltryck tar dem en gång) och kan
// aldrig vara både lösa och monterade. Gamla stall kan registreras som ingående lager med
// okänd kostnad; ett tidigare försäljningspris är historik och förifylls aldrig som värde.
const CHECK = { ej_kontrollerat: "Ej kontrollerat", saknar_delar: "Saknar delar", klar: "Klar" };
const KIND = { stall: "Stall och byggnader", fordon: "Fordon" };
const CALC = { med: "med i budkalkylen", utanför: "inte med i budkalkylen" };
const RULE = { andel: "lika andel som övriga i partiet", oklar: "preliminär – fördelningen är inte fastställd", saknas: "okänd kostnad (ingående lager utan ursprung)" };

let d; // { inv, esc, status, kr, createAd }
let open = null; // öppet exemplar
let refs = {}; // åtgärdsnycklar som väntar på svar (samma nyckel vid omförsök)
let preview = null; // förhandsvisning inför registrering
const $ = (id) => document.getElementById(id);
const ref = (k) => (refs[k] ??= `${k}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`);

export function setupLarge(deps) {
  d = deps;
  $("l-panel-large").addEventListener("click", onClick);
  $("l-panel-large").addEventListener("change", onChange);
}

async function call(op, body, busy = "Sparar…") {
  if (busy) d.status(busy);
  try {
    const r = await d.inv(op, body);
    if (r?.blocked) {
      d.status(`⛔ ${r.error}`);
      return null;
    }
    if (busy) d.status("");
    return r;
  } catch (err) {
    d.status(`⚠️ ${err.message}`);
    return null;
  }
}

const cost = (it) => (it.cost_ore == null ? "okänd kostnad" : `${d.kr(it.cost_ore)}${it.cost_source === "fördelad" ? "" : " (preliminär)"}`);

export async function loadLarge() {
  const [q, parts, batches] = await Promise.all([call("large_queue", {}, null), d.inv("parts", {}).catch(() => null), d.inv("batches", {}).catch(() => null)]);
  if (!q) return;
  const { esc } = d;
  const c = q.counts;
  const openBuys = (batches?.batches ?? []).filter((b) => !b.closed_at && b.batch_code !== "INGÅENDE-LAGER-2026");
  const articles = [...new Set((parts?.parts ?? []).filter((p) => p.qty > 0).map((p) => p.name))];
  $("l-large").innerHTML = `
    <p class="hint">Stall och fordon väntar här på genomgång utan att hindra fotograferingen av annat. Först när de är <b>Klar</b> kommer de in i fotokön.</p>
    <p class="small" id="lg-counts">${c.ej_kontrollerat} ej kontrollerade · ${c.saknar_delar} saknar delar · ${c.klar} klara${c.unclear ? ` · ${c.unclear} med preliminär fördelning` : ""}</p>
    <datalist id="lg-art">${articles.map((a) => `<option value="${esc(a)}">`).join("")}</datalist>
    <div id="lg-list">${
      q.items
        .map(
          (it) => `<div class="home-card lg-card${open === it.id ? " on" : ""}" data-lid="${esc(it.id)}">
        <div class="hc-head"><b>${esc(it.id)} · ${esc(it.label)}</b><span class="pill ${it.check_status === "klar" ? "ok" : "wait"}">${CHECK[it.check_status]}</span></div>
        <div class="small muted">${[it.title || it.model_number ? esc([it.model_number, it.title].filter(Boolean).join(" ")) : "okänd modell", it.location ? `📍 ${esc(it.location)}` : "utan plats", it.opening ? "ingående lager" : esc(it.short_code ?? ""), cost(it)].join(" · ")}</div>
        ${it.missing.length ? `<div class="small">Saknas: ${esc(it.missing.map((m) => `${m.qty} ${m.name}`).join(", "))}</div>` : ""}
        ${open === it.id ? detail(it) : `<button type="button" class="link" data-lopen="${esc(it.id)}">Öppna</button>`}
      </div>`,
        )
        .join("") || `<p class="muted">Inga stall eller fordon i lagret.</p>`
    }</div>
    <details class="fold" id="lg-reg" ${preview ? "open" : ""}><summary>Registrera stall eller fordon</summary>
      <p class="hint">Gamla stall utan känt ursprung registreras som ingående lager med okänd kostnad, inte noll kr. Ett tidigare försäljningspris skriver du som historik.</p>
      <label class="field"><span>Vad</span><select id="lg-kind">${Object.entries(KIND).map(([k, v]) => `<option value="${k}">${v}</option>`).join("")}</select></label>
      <label class="field"><span>Ursprung</span><select id="lg-to"><option value="opening">Ingående lager (okänd kostnad)</option>${openBuys.map((b) => `<option value="${b.id}">${esc(b.batch_code ?? `Inköp ${b.id}`)} · ${esc(b.title ?? "")}</option>`).join("")}</select></label>
      <label class="field" id="lg-calc-f" hidden><span>Budkalkyl</span><select id="lg-calc"><option value="">Okänt om det var med i budkalkylen</option><option value="med">Med i budkalkylen</option><option value="utanför">Inte med i budkalkylen</option></select></label>
      <label class="field"><span>Plats (valfri)</span><input id="lg-loc" placeholder="t.ex. STALL-1" autocapitalize="characters"></label>
      <label class="field"><span>Modell och benämning (valfritt)</span><input id="lg-title" placeholder="okänd går bra"></label>
      <label class="field"><span>Historik (valfritt)</span><input id="lg-note" placeholder="t.ex. såldes tidigare för 450 kr"></label>
      <div id="lg-preview">${preview ?? ""}</div>
      <div class="l-row"><button type="button" class="secondary" data-lg="preview">Visa påverkan</button><button type="button" class="primary" data-lg="register">Registrera</button></div>
    </details>`;
}

function detail(it) {
  const { esc } = d;
  return `<div class="lg-detail">
    <div class="l-row lg-status">${Object.entries(CHECK).map(([k, v]) => `<button type="button" class="chip${it.check_status === k ? " on" : ""}" data-lstatus="${k}">${v}</button>`).join("")}</div>
    <label class="field"><span>Modellnummer</span><input id="lg-f-model" value="${esc(it.model_number ?? "")}" inputmode="numeric" placeholder="okänt"></label>
    <label class="field"><span>Benämning</span><input id="lg-f-title" value="${esc(it.title ?? "")}" placeholder="okänt"></label>
    <label class="field"><span>Kompletthet</span><input id="lg-f-compl" value="${esc(it.completeness ?? "")}" placeholder="okänt, t.ex. komplett utom tak"></label>
    <label class="field"><span>Plats</span><input id="lg-f-loc" value="${esc(it.location ?? "")}" placeholder="valfri, t.ex. STALL-1" autocapitalize="characters"></label>
    <label class="field"><span>Historik</span><input id="lg-f-note" value="${esc(it.note ?? "")}" placeholder="t.ex. tidigare pris – förifylls aldrig som värde"></label>
    <div class="lg-missing"><b>Saknade delar</b>
      ${it.missing.map((m, i) => `<div class="l-row small"><span>${esc(`${m.qty} ${m.name}`)}</span><button type="button" class="link small" data-lmissdel="${i}">✕</button></div>`).join("") || `<p class="muted small">Inga registrerade.</p>`}
      <div class="l-row"><input id="lg-miss-name" placeholder="Del, t.ex. tak" list="lg-art"><input id="lg-miss-qty" type="number" inputmode="numeric" min="1" value="1" size="3" aria-label="Antal"><button type="button" class="secondary" data-lg="missadd">Lägg till</button></div>
    </div>
    <div class="lg-mount"><b>Montera reservdel ur lagret</b>
      ${it.mounted.length ? `<p class="small">Monterat: ${esc(it.mounted.map((m) => `${m.qty} ${m.name ?? m.article}`).join(", "))}</p>` : ""}
      <div class="l-row"><input id="lg-mount-name" placeholder="Del ur reservdelslagret" list="lg-art"><input id="lg-mount-qty" type="number" inputmode="numeric" min="1" value="1" size="3" aria-label="Antal"><button type="button" class="secondary" data-lg="mount">Montera</button></div>
      <p class="hint">Tas ur det lösa saldot en gång och stryks från saknade delar.</p>
    </div>
    <div class="lg-eco small">
      <label class="field"><span>Budkalkyl</span><select id="lg-f-calc"><option value="" ${!it.calc_status ? "selected" : ""}>Okänt</option>${Object.entries(CALC).map(([k, v]) => `<option value="${k}" ${it.calc_status === k ? "selected" : ""}>${v[0].toUpperCase()}${v.slice(1)}</option>`).join("")}</select></label>
      <p>Kostnad: ${cost(it)} · fördelning: ${RULE[it.alloc_rule] ?? "–"}</p>
      ${it.alloc_rule === "oklar" ? `<button type="button" class="secondary" data-lg="alloc">Fastställ: lika andel som övriga</button>` : ""}
    </div>
    <div class="l-row"><button type="button" class="primary" data-lg="save">Spara</button>${it.check_status === "klar" ? `<button type="button" class="secondary" data-lg="photo">📷 Fotografera</button>` : ""}<button type="button" class="link" data-lg="closeitem">Stäng</button></div>
  </div>`;
}

const val = (id) => $(id)?.value.trim() ?? "";
const current = async () => (await call("large_item", { item_id: open }, null))?.item;

async function save(extra = {}) {
  const r = await call("large_update", { item_id: open, model_number: val("lg-f-model") || null, title: val("lg-f-title") || null, completeness: val("lg-f-compl") || null, location: val("lg-f-loc") || null, note: val("lg-f-note") || null, calc_status: val("lg-f-calc") || null, ...extra });
  if (r) d.status(`✓ ${r.item.id} sparat · ${CHECK[r.item.check_status]}`);
  await loadLarge();
  return r;
}

async function onClick(e) {
  const t = e.target.closest("button");
  if (!t) return;
  const ds = t.dataset;
  if (ds.lopen) {
    open = ds.lopen;
    return loadLarge();
  }
  if (ds.lstatus) return save({ check_status: ds.lstatus });
  if (ds.lmissdel) {
    const it = await current();
    if (it) return save({ missing: it.missing.filter((_, i) => i !== Number(ds.lmissdel)) });
    return;
  }
  switch (ds.lg) {
    case "closeitem":
      open = null;
      return loadLarge();
    case "save":
      return save();
    case "missadd": {
      const name = val("lg-miss-name");
      if (!name) return d.status("Skriv vilken del som saknas");
      const it = await current();
      if (it) return save({ missing: [...it.missing, { name, qty: Number(val("lg-miss-qty")) || 1 }], ...(it.check_status === "ej_kontrollerat" ? { check_status: "saknar_delar" } : {}) });
      return;
    }
    case "mount": {
      const article = val("lg-mount-name");
      const qty = Number(val("lg-mount-qty")) || 0;
      if (!article || qty < 1) return d.status("Ange del och antal");
      const k = `MNT:${open}:${article}:${qty}`;
      const r = await call("large_mount", { item_id: open, article, qty, ref: ref(k) });
      if (r) {
        delete refs[k];
        d.status(r.repeated ? "✓ Redan monterat" : `✓ ${qty} ${article} monterad på ${r.item.id}`);
      }
      return loadLarge();
    }
    case "alloc": {
      const it = await current();
      if (!it) return;
      if (!confirm(`Fastställ att ${it.id} bär lika andel av partiets kostnad som övriga exemplar? Budkalkylen (${CALC[it.calc_status] ?? "okänt"}) ändras inte.`)) return;
      const r = await call("large_alloc", { item_id: open, rule: "andel" });
      if (r) d.status(`✓ Fördelningen fastställd · ${cost(r.item)}`);
      return loadLarge();
    }
    case "photo": {
      const it = await current();
      if (it) d.createAd?.({ id: it.id, purchase_id: it.purchase_id, box: it.location ?? null });
      return;
    }
    case "preview":
      return showPreview();
    case "register":
      return register();
  }
}

function onChange(e) {
  if (e.target.id === "lg-to") {
    $("lg-calc-f").hidden = e.target.value === "opening";
    preview = null;
    $("lg-preview").innerHTML = "";
  }
}

// Visar hur ett nytt stall påverkar partiets fördelning innan något sparas.
async function showPreview() {
  const to = val("lg-to");
  if (to === "opening") {
    preview = `<p class="small">Ingående lager: okänd kostnad. Inga andra partier ändras.</p>`;
  } else {
    const calc = val("lg-calc");
    const r = await call("alloc_preview", { purchase_id: Number(to), add: 1, unclear: calc === "med" ? 0 : 1 }, null);
    if (!r) return;
    const each = (x) => (x ? `${x.n} exemplar à ${x.min_ore === x.max_ore ? d.kr(x.min_ore) : `${d.kr(x.min_ore)}–${d.kr(x.max_ore)}`}` : "inga exemplar");
    preview = r.unknown_cost ? `<p class="small">Inköpskostnaden saknas: stallet får okänd kostnad.</p>` : `<p class="small">Fördelning: ${each(r.before)} → <b>${each(r.after)}</b>${r.preliminary ? ` · <b>preliminär</b>${r.reason ? `: ${d.esc(r.reason)}` : ""}` : ""}</p>`;
  }
  $("lg-preview").innerHTML = preview;
}

async function register() {
  const to = val("lg-to");
  if (!preview) return showPreview().then(() => d.status("Kontrollera påverkan och tryck Registrera igen"));
  const k = `REG:${to}:${val("lg-kind")}`;
  const r = await call("large_register", { ref: ref(k), kind: val("lg-kind"), ...(to === "opening" ? { opening: true } : { purchase_id: Number(to), calc: val("lg-calc") || null }), location: val("lg-loc") || null, title: val("lg-title") || null, note: val("lg-note") || null });
  if (!r) return;
  delete refs[k];
  preview = null;
  open = r.item.id;
  d.status(`✓ ${r.item.id} registrerat som ${KIND[r.item.grp].toLowerCase()} · Ej kontrollerat`);
  return loadLarge();
}
