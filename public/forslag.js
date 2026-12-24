// Modellförslag: en butikspost i taget, butikens bild bredvid referensbilden. Godkänn, byt eller avvisa.
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const GROUPS = { hastar: "Hästar", ryttare: "Ryttare och människor", djur: "Djur", tillbehor: "Tillbehör och set" };
const LEVEL = { hog: "Säkert", medel: "Troligt", lag: "Osäkert" };

let d = null; // { api, loadImages, range, say }
let group = "hastar";
let rows = [];
let counts = [];
let skipped = 0;
let pick = 0; // valt förslag på kortet
let shot = 0; // vald butiksbild
let undo = null; // { text, run }
let busy = false;
let turn = 0;

const say = (t) => ($("pr-msg").textContent = t);
const total = (g) => counts.filter((c) => c.grp === g).reduce((s, c) => s + c.n, 0);
const label = (s) => `${s.itemNumber}${s.name ? ` · ${s.name}` : ""}`;

function cardHtml(p) {
  const s = p.suggestions[pick];
  const others = p.suggestions.filter((_, i) => i !== pick);
  return `<article class="home-card fs-card" data-pid="${esc(p.pid)}">
      <div class="fs-pair">
        <figure><button type="button" class="pr-img" data-fs="zoom" aria-label="Förstora butikens bild">${p.images[shot] ? `<img data-sha="${esc(p.images[shot])}" alt="Butikens bild">` : "Bild saknas"}</button><figcaption>Butikens bild</figcaption></figure>
        <figure><button type="button" class="pr-img" data-fs="zoom" aria-label="Förstora referensbilden">${!s ? "–" : s.refSha ? `<img data-sha="${esc(s.refSha)}" alt="Referens ${esc(s.itemNumber)}">` : s.refUrl ? `<img src="${esc(s.refUrl)}" referrerpolicy="no-referrer" alt="Referens ${esc(s.itemNumber)}">` : "Referensbild saknas"}</button><figcaption>${s ? `Referens ${esc(s.itemNumber)}` : "Inget förslag kvar"}</figcaption></figure>
      </div>
      ${p.images.length > 1 ? `<div class="fs-thumbs">${p.images.slice(0, 6).map((sha, i) => `<button type="button" class="pr-img${i === shot ? " on" : ""}" data-fs="shot" data-i="${i}" aria-label="Butiksbild ${i + 1}"><img data-sha="${esc(sha)}" alt=""></button>`).join("")}</div>` : ""}
      <div><b class="fs-title">${p.url ? `<a href="${esc(p.url)}" target="_blank" rel="noopener noreferrer">${esc(p.title)}</a>` : esc(p.title)}</b>
        <small class="muted">${esc(p.store)}${p.price ? ` · ${d.range(p.price.low, p.price.high, p.price.currency)}` : ""}</small></div>
      ${s ? `<div class="fs-suggest"><span class="fs-level ${s.level}">${LEVEL[s.level]} · ${Math.round(s.score * 100)} %</span><b>${esc(label(s))}</b>
        <small class="muted">${esc([s.years, ...s.reasons, s.inCatalog ? null : "Finns inte i katalogen"].filter(Boolean).join(" · "))}</small></div>` : `<p class="muted">Alla förslag är avvisade. Skriv numret om du vet det, eller välj Ingen modell.</p>`}
      ${s ? `<div class="fs-main"><button type="button" class="secondary" data-fs="wrong">Fel modell</button><button type="button" class="primary" data-fs="ok">Rätt modell</button></div>` : ""}
      ${others.length ? `<div class="fs-others"><small class="muted">Andra förslag</small>${others.map((x) => `<button type="button" class="pr-hit" data-fs="pick" data-i="${p.suggestions.indexOf(x)}">${esc(label(x))}<small class="muted">${LEVEL[x.level]} · ${Math.round(x.score * 100)} %</small></button>`).join("")}</div>` : ""}
      <form class="fs-number" data-fs-form><input type="text" inputmode="numeric" maxlength="8" placeholder="Annat modellnummer" aria-label="Annat modellnummer"><button type="submit" class="secondary">Koppla</button></form>
      <div class="fs-choices" hidden></div>
      <div class="fs-foot"><button type="button" class="link" data-fs="skip">Hoppa över</button><button type="button" class="link" data-fs="none">Ingen modell</button></div>
      ${p.description ? `<details><summary class="small muted">Butikens text</summary><p class="small">${esc(p.description)}</p></details>` : ""}
    </article>`;
}

function render() {
  const p = rows[0];
  const at = counts.filter((c) => c.grp === group);
  const n = (l) => at.find((c) => c.level === l)?.n ?? 0;
  $("pr-suggest").innerHTML = `
    <div class="chips" role="group" aria-label="Grupp">${Object.entries(GROUPS).map(([k, name]) => `<button type="button" class="chip${k === group ? " on" : ""}" data-fs="group" data-g="${k}" aria-pressed="${k === group}">${name} ${total(k)}</button>`).join("")}</div>
    <p class="muted small">${n("hog")} säkra, ${n("medel")} troliga och ${n("lag")} osäkra kvar. De säkraste visas först.</p>
    ${undo ? `<div class="fs-undo" role="status"><span>${esc(undo.text)}</span><button type="button" class="link" data-fs="undo">Ångra</button></div>` : ""}
    ${p ? cardHtml(p) : `<p class="muted">${skipped ? "Bara överhoppade poster är kvar." : "Inga förslag kvar i gruppen."}</p>${skipped ? `<button type="button" class="secondary" data-fs="again">Visa de överhoppade</button>` : ""}`}`;
  d.loadImages($("pr-suggest"));
}

async function load() {
  const mine = ++turn;
  say("Hämtar…");
  const r = await d.api({ op: "suggestions", group, offset: skipped, limit: 10 });
  if (mine !== turn) return;
  if (r.run == null) {
    $("pr-suggest").innerHTML = `<p class="muted">Det finns inga modellförslag än.</p>`;
    return say("");
  }
  ({ rows, counts } = r);
  pick = shot = 0;
  say("");
  render();
}

async function next(p, text, back) {
  rows = rows.filter((x) => x.pid !== p.pid);
  const c = counts.find((x) => x.grp === p.group && x.level === p.level);
  if (c) c.n--;
  undo = { text, run: back };
  pick = shot = 0;
  if (rows.length) render();
  else await load();
}

// Sparar ett beslut för posten och går vidare. Ångra lägger tillbaka den.
async function save(p, body, text) {
  const { row } = await d.api({ op: "review_save", pid: p.pid, revision: p.link.revision, ...body });
  await next(p, text, () => d.api({ op: "review_save", pid: p.pid, decision: "reset", revision: row.link.revision }));
}

async function connect(p, number, itemId = null) {
  if (itemId) return save(p, { decision: "verify", item_id: itemId }, `Sparad som ${number}.`);
  const { results: [hit] } = await d.api({ op: "resolve", numbers: [number] });
  if (hit?.status === "found") return save(p, { decision: "verify", item_id: hit.items[0].itemId }, `Sparad som ${number}.`);
  if (hit?.status === "ambiguous") {
    const box = $("pr-suggest").querySelector(".fs-choices");
    box.hidden = false;
    box.innerHTML = `<small class="muted">Numret finns på flera modeller. Välj rätt.</small>${hit.items.map((i) => `<button type="button" class="pr-hit" data-fs="item" data-id="${i.itemId}" data-n="${esc(i.itemNumber)}">${esc(i.itemNumber)} · ${esc(i.name ?? "utan namn")}<small class="muted">${esc(i.years ?? "")}</small></button>`).join("")}`;
    return;
  }
  if (!/^\d{4,6}$/.test(number)) return say("Skriv ett modellnummer med 4–6 siffror.");
  if (p.suggestions.some((s) => s.itemNumber === number) || confirm(`${number} finns inte i katalogen. Vill du spara numret ändå?`)) await save(p, { decision: "number", item_number: number }, `Sparad som ${number}, som saknas i katalogen.`);
}

async function act(run) {
  if (busy) return;
  busy = true;
  $("pr-suggest").classList.add("busy");
  try {
    say("");
    await run();
  } catch (err) {
    say(`⚠️ Sparades inte: ${err.message}`);
  } finally {
    busy = false;
    $("pr-suggest").classList.remove("busy");
  }
}

function onClick(e) {
  const t = e.target.closest("[data-fs]");
  if (!t) return;
  const p = rows[0];
  const s = p?.suggestions[pick];
  const go = {
    zoom: () => t.classList.toggle("big") && t.closest("figure").parentElement.classList.toggle("one"),
    shot: () => ((shot = Number(t.dataset.i)), render()),
    pick: () => ((pick = Number(t.dataset.i)), render()),
    group: () => act(async () => {
      group = t.dataset.g;
      skipped = 0;
      undo = null;
      await load();
    }),
    again: () => act(async () => ((skipped = 0), load())),
    skip: () => act(async () => {
      skipped++;
      undo = null;
      rows = rows.slice(1);
      pick = shot = 0;
      if (rows.length) render();
      else await load();
    }),
    ok: () => act(() => connect(p, s.itemNumber, s.itemId)),
    item: () => act(() => connect(p, t.dataset.n, Number(t.dataset.id))),
    none: () => act(() => save(p, { decision: "reject" }, "Posten är markerad som ingen modell.")),
    wrong: () => act(async () => {
      const at = pick;
      await d.api({ op: "suggestion_reject", pid: p.pid, item_number: s.itemNumber });
      const was = [...p.suggestions];
      p.suggestions = p.suggestions.filter((x) => x !== s);
      pick = 0;
      undo = { text: `${s.itemNumber} är avvisad.`, run: () => d.api({ op: "suggestion_reject", pid: p.pid, item_number: s.itemNumber, undo: true }), local: () => ((p.suggestions = was), (pick = at)) };
      render();
    }),
    undo: () => act(async () => {
      const u = undo;
      await u.run();
      undo = null;
      if (u.local) {
        u.local();
        render();
      } else await load();
    }),
  }[t.dataset.fs];
  go?.();
}

export async function openSuggestions() {
  skipped = 0;
  undo = null;
  await act(load);
}

export function setupSuggestions(deps) {
  d = deps;
  $("pr-suggest").addEventListener("click", onClick);
  $("pr-suggest").addEventListener("submit", (e) => {
    e.preventDefault();
    const number = e.target.querySelector("input").value.trim();
    if (number) act(() => connect(rows[0], number));
  });
}
