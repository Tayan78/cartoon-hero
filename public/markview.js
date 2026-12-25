// Markeringarna på bilden i Snabbvärdera: numrerade ramar, zoom och rättning med fingret.
// Räkningen ligger i marks.js. Här ritas bara det som gäller, och varje ändring går via c.change.
import { GROUPS, addFigure, basisOf, counts, figures, setGroup, unsure } from "./marks.js";

const $ = (id) => document.getElementById(id);
const MAX_ZOOM = 6;
let c = null; // { photos, agent(), marks(), change(marks), summary(), readonly }
let at = 0; // bilden
let picked = null; // figurens id
let zoom = 1;
let adding = false;

const here = () => figures(c.agent(), c.marks()).filter((f) => f.i === at && !(f.added && !f.g));
const area = (b) => (b[2] - b[0]) * (b[3] - b[1]);
const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

export function openMarks(ctx, i) {
  c = ctx;
  show(i);
  $("q-marks").showModal();
  setZoom(1);
}
// Fler bilder har blivit lästa medan vyn är öppen.
export const refreshMarks = () => $("q-marks").open && c && draw();

function show(i) {
  at = i;
  picked = null;
  adding = false;
  $("qm-img").src = c.photos[i].url;
  draw();
}

function draw() {
  const [agent, marks] = [c.agent(), c.marks()];
  const all = here();
  const read = Boolean(agent.sizes?.[at]);
  const n = c.photos.length;
  $("qm-title").textContent = `Bild ${at + 1} av ${n}`;
  $("qm-prev").disabled = at === 0;
  $("qm-next").disabled = at === n - 1;
  const used = read && counts(agent, marks, at);
  const all_count = basisOf(agent, marks) == null;
  $("qm-basis").className = `qm-basis${used ? " on" : ""}`;
  $("qm-basis").innerHTML = !read ? "Bilden är inte läst." : used ? `<b>✓ ${all_count ? "Räknas i kalkylen" : "Kalkylen räknar på den här bilden"}</b>` : `<span>Jämförelse. Kalkylen räknar på bild ${basisOf(agent, marks) + 1}.</span> <button type="button" class="link" data-basis>Räkna på den här</button>`;
  // Minst överst, så att en liten figur framför en stor går att trycka på.
  const order = [...all].sort((a, b) => area(b.b) - area(a.b));
  $("qm-layer").innerHTML = order.filter((f) => f.g || f.id === picked).map((f, z) => {
    const [x0, y0, x1, y1] = f.b.map((v) => v * 100);
    return `<button type="button" class="qm-box g-${f.g ?? "gone"}${unsure(f) ? " unsure" : ""}${f.id === picked ? " on" : ""}" data-id="${f.id}" style="left:${x0}%;top:${y0}%;width:${x1 - x0}%;height:${y1 - y0}%;z-index:${f.id === picked ? 999 : z}" aria-label="${label(f)}"><span>${f.no}${f.g ? GROUPS[f.g].letter : "×"}</span></button>`;
  }).join("");
  $("qm-layer").classList.toggle("adding", adding);
  $("qm-list").innerHTML = [...all].sort((a, b) => a.no - b.no).map((f) => `<button type="button" class="qm-chip g-${f.g ?? "gone"}${unsure(f) ? " unsure" : ""}${f.id === picked ? " on" : ""}" data-id="${f.id}" aria-label="${label(f)}">${f.no} ${f.g ? GROUPS[f.g].letter : "×"}</button>`).join("");
  $("qm-add").hidden = !read;
  $("qm-add").textContent = adding ? "Avbryt" : "+ Lägg till figur";
  drawEdit(all, read);
  $("qm-sum").innerHTML = c.summary();
}

const label = (f) => `${f.no}, ${f.g ? GROUPS[f.g].name : "borttagen"}${unsure(f) ? ", osäker" : ""}`;

function drawEdit(all, read) {
  const f = all.find((x) => x.id === picked);
  if (adding) return void ($("qm-edit").innerHTML = `<p>Tryck på figuren, eller dra en ram runt den.</p>`);
  if (!f) {
    const live = all.filter((x) => x.g);
    const weak = live.filter(unsure).length;
    $("qm-edit").innerHTML = read ? `<p>${plural(live.length, "figur", "figurer")}${weak ? `, ${weak} osäkra (streckad ram)` : ""}. Tryck på en för att ändra.</p>
      <label class="q-check"><input type="checkbox" id="qm-ok" ${c.marks().reviewed.includes(at) ? "checked" : ""}> Alla figurer på bilden är rätt nu</label>` : "";
    return;
  }
  const said = f.added ? "Tillagd av dig" : f.g !== f.ai ? `Ändrad av dig. Systemet sa ${GROUPS[f.ai].name.toLowerCase()}` : unsure(f) ? `Osäker. Stämmer det? Tryck ${GROUPS[f.g].name}` : f.sure ? "Bekräftad av dig" : "Systemets svar";
  $("qm-edit").innerHTML = `<p><b>${f.no} ${f.g ? GROUPS[f.g].name : "Borttagen"}</b> <span class="muted">${said}</span></p>
    <div class="qm-groups">${Object.entries(GROUPS).map(([g, x]) => `<button type="button" class="chip${f.g === g ? " on" : ""}" data-g="${g}" aria-pressed="${f.g === g}">${x.name}</button>`).join("")}<button type="button" class="chip qm-del" data-g="" ${f.g ? "" : "disabled"}>Ta bort</button></div>`;
}

// ---------- Zoom ----------
// Bilden blir bredare på riktigt och rullas som en sida: ramarna följer med och texten förblir läsbar.
function setZoom(z, px, py) {
  const box = $("qm-scroll");
  const img = $("qm-img");
  const r = box.getBoundingClientRect();
  const [mx, my] = [(px ?? r.left + r.width / 2) - r.left, (py ?? r.top + r.height / 2) - r.top];
  const inner = $("qm-inner");
  const [w0, h0] = [inner.offsetWidth || 1, inner.offsetHeight || 1];
  const [fx, fy] = [(box.scrollLeft + mx - inner.offsetLeft) / w0, (box.scrollTop + my - inner.offsetTop) / h0];
  zoom = Math.min(MAX_ZOOM, Math.max(1, z));
  const ratio = img.naturalWidth / (img.naturalHeight || 1) || 1;
  inner.style.width = `${Math.min(box.clientWidth, box.clientHeight * ratio) * zoom}px`;
  box.scrollLeft = fx * inner.offsetWidth + inner.offsetLeft - mx;
  box.scrollTop = fy * inner.offsetHeight + inner.offsetTop - my;
  $("qm-out").disabled = zoom <= 1;
  $("qm-in").disabled = zoom >= MAX_ZOOM;
}

const change = (marks) => (c.change(marks), draw());
function pick(id, reveal) {
  picked = id === picked ? null : id;
  draw();
  if (reveal && picked) $("qm-layer").querySelector(".on")?.scrollIntoView({ block: "nearest", inline: "nearest" });
  $("qm-list").querySelector(".on")?.scrollIntoView({ block: "nearest", inline: "center" });
}

export function setupMarks() {
  const dialog = $("q-marks");
  const layer = $("qm-layer");
  const scroll = $("qm-scroll");
  $("qm-img").addEventListener("load", () => setZoom(1));
  window.addEventListener("resize", () => dialog.open && setZoom(zoom));
  $("qm-close").addEventListener("click", () => dialog.close());
  $("qm-prev").addEventListener("click", () => show(at - 1));
  $("qm-next").addEventListener("click", () => show(at + 1));
  $("qm-in").addEventListener("click", () => setZoom(zoom * 1.6));
  $("qm-out").addEventListener("click", () => setZoom(zoom / 1.6));
  $("qm-add").addEventListener("click", () => {
    adding = !adding;
    picked = null;
    draw();
  });
  $("qm-list").addEventListener("click", (e) => e.target.dataset.id && pick(e.target.dataset.id, true));
  $("qm-basis").addEventListener("click", (e) => "basis" in e.target.dataset && change({ ...c.marks(), basis: at === c.agent().basis ? null : at }));
  $("qm-edit").addEventListener("click", (e) => {
    const g = e.target.closest("[data-g]")?.dataset.g;
    if (g == null || !picked) return;
    const id = picked;
    if (!g && figures(c.agent(), c.marks()).find((f) => f.id === id)?.added) picked = null;
    change(setGroup(c.agent(), c.marks(), id, g || null));
  });
  $("qm-edit").addEventListener("change", (e) => {
    if (e.target.id !== "qm-ok") return;
    const rest = c.marks().reviewed.filter((i) => i !== at);
    change({ ...c.marks(), reviewed: e.target.checked ? [...rest, at].sort((a, b) => a - b) : rest });
  });
  layer.addEventListener("click", (e) => {
    const id = e.target.closest("[data-id]")?.dataset.id;
    if (!adding && id) pick(id);
  });

  // Lägg till: ett tryck ger en ram i figurernas vanliga storlek, ett drag ger ramen du drar.
  let from = null;
  const point = (e) => {
    const r = layer.getBoundingClientRect();
    return [(e.clientX - r.left) / r.width, (e.clientY - r.top) / r.height].map((v) => Math.min(1, Math.max(0, v)));
  };
  const rect = (a, b) => [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[0], b[0]), Math.max(a[1], b[1])];
  layer.addEventListener("pointerdown", (e) => {
    if (!adding || !e.isPrimary) return;
    e.preventDefault();
    from = { p: point(e), x: e.clientX, y: e.clientY };
    layer.setPointerCapture(e.pointerId);
    layer.insertAdjacentHTML("beforeend", `<i class="qm-new"></i>`);
  });
  layer.addEventListener("pointermove", (e) => {
    if (!from) return;
    const [x0, y0, x1, y1] = rect(from.p, point(e)).map((v) => `${v * 100}%`);
    layer.querySelector(".qm-new").style.cssText = `left:${x0};top:${y0};width:calc(${x1} - ${x0});height:calc(${y1} - ${y0})`;
  });
  layer.addEventListener("pointerup", (e) => {
    if (!from) return;
    const [a, dragged] = [from, Math.abs(e.clientX - from.x) > 12 && Math.abs(e.clientY - from.y) > 12];
    from = null;
    let b = rect(a.p, point(e));
    if (!dragged) {
      const mid = (k) => here().map((f) => f.b[k + 2] - f.b[k]).sort((x, y) => x - y)[here().length >> 1] ?? 0.12;
      const [w, h] = [mid(0), mid(1)];
      const [x, y] = [Math.min(1 - w, Math.max(0, a.p[0] - w / 2)), Math.min(1 - h, Math.max(0, a.p[1] - h / 2))];
      b = [x, y, x + w, y + h];
    }
    const r = addFigure(c.agent(), c.marks(), at, b);
    adding = false;
    picked = r.id;
    change(r.marks);
  });
  layer.addEventListener("pointercancel", () => ((from = null), layer.querySelector(".qm-new")?.remove()));

  // Nyp med två fingrar. Ett finger rullar bilden som vanligt.
  let pinch = null;
  const spread = (t) => Math.hypot(t[0].clientX - t[1].clientX, t[0].clientY - t[1].clientY);
  scroll.addEventListener("touchstart", (e) => (pinch = e.touches.length === 2 ? { d: spread(e.touches), zoom } : null), { passive: true });
  scroll.addEventListener("touchmove", (e) => {
    if (!pinch || e.touches.length !== 2) return;
    if (e.cancelable) e.preventDefault();
    const [p, q] = e.touches;
    setZoom((pinch.zoom * spread(e.touches)) / (pinch.d || 1), (p.clientX + q.clientX) / 2, (p.clientY + q.clientY) / 2);
  }, { passive: false });
  scroll.addEventListener("wheel", (e) => {
    if (!e.ctrlKey) return;
    e.preventDefault();
    setZoom(zoom * (e.deltaY < 0 ? 1.15 : 1 / 1.15), e.clientX, e.clientY);
  }, { passive: false });
}
