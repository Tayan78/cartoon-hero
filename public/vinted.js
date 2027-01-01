// Annonser → Vinted: redo att publicera. En vara åt gången, byggd för ett halvt
// Windows-fönster (480–960 px) bredvid Vinted.
//
// - Kön, utkastet och aktuell vara ligger på servern (worker/src/vinted.js), så mobil
//   och dator delar kö. Redigeringar sparas automatiskt.
// - Spara bilder skriver varans bilder till en vald rotmapp (File System Access API):
//   <rotmapp>\S00342\01.jpg, 02.jpg … Huvudbilden är alltid 01. Saknas stödet blir det
//   en ZIP per vara eller enskilda bilder. Inga publika länkar skapas.
// - Förbered bilder sparar hela köns bilder i en gemensam undermapp med lager-ID i namnet
//   (vinted-prep.js). Vad som är förberett gäller den här datorn och sparas i IndexedDB.
// - Kopiering och bildhämtning ändrar ingen status. "Publicerad – nästa" registrerar
//   annonsen en gång och går vidare först efter lyckat svar.
import { SHARED_DIR, filesPresent, folderSink, isPrepared, paceText, pickLine, planPrep, runPrep, zipSink } from "./vinted-prep.js";
import { thumbUrl } from "./thumb.js";
import { VINTED_TITLE_MAX, priceText, vintedTitle } from "./vinted-ref.js";

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const ls = {
  get: (k, d) => {
    try {
      const v = localStorage.getItem(k);
      return v == null ? d : JSON.parse(v);
    } catch {
      return d;
    }
  },
  set: (k, v) => {
    try {
      localStorage.setItem(k, JSON.stringify(v));
    } catch {}
  },
};

let d = null; // { api }
let q = null; // senaste kölistan
let cur = null; // aktuell vara
let showQueue = false;
let saveTimer = null;
let saving = null;
let confirming = false; // en statusändring pågår: inget annat får byta vara
let everything = []; // hela kön i alla lådor
let prep = {}; // ad_id → { sig, item_id, files | zip }
let prepAll = false; // hela kön i stället för vald låda
let prepRun = null; // { stop } medan en körning pågår
let prepFailed = [];
let shownAt = 0;
const paces = [];
const openedHere = new Set(); // varor öppnade i den här sessionen (för "Redan publicerad?")

// ---------- rotmappen (handtaget sparas i IndexedDB, sökvägen i localStorage) ----------
const IDB = "loppis-vinted";
function idb(mode, fn) {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open(IDB, 1);
    open.onupgradeneeded = () => open.result.createObjectStore("kv");
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      try {
        const tx = open.result.transaction("kv", mode);
        const req = fn(tx.objectStore("kv"));
        tx.oncomplete = () => resolve(req?.result);
        tx.onerror = () => reject(tx.error);
        tx.onabort = () => reject(tx.error);
      } catch (err) {
        reject(err); // t.ex. ett handtag som inte går att spara
      }
    };
  });
}
const getRoot = () => idb("readonly", (s) => s.get("root")).catch(() => null);
const setRoot = (h) => idb("readwrite", (s) => s.put(h, "root")).catch(() => {});
const loadPrep = () => idb("readonly", (s) => s.get("prep")).then((v) => (prep = v ?? {})).catch(() => {});
const storePrep = () => idb("readwrite", (s) => s.put(prep, "prep")).catch(() => {});
const canPickDir = () => typeof window.showDirectoryPicker === "function" && window.isSecureContext;

async function permitted(handle, ask) {
  if (!handle?.queryPermission) return false;
  const opts = { mode: "readwrite" };
  if ((await handle.queryPermission(opts)) === "granted") return true;
  return ask && (await handle.requestPermission(opts)) === "granted";
}

function showRoot(h) {
  $("vt-root-name").textContent = h.name;
  $("vt-root-name").dataset.name = h.name;
}
async function pickRoot() {
  const h = await window.showDirectoryPicker({ id: "vinted", mode: "readwrite", startIn: "documents" });
  const old = await getRoot();
  // I en annan mapp finns inga förberedda bilder.
  if (!(await old?.isSameEntry?.(h).catch(() => false))) {
    prep = {};
    await storePrep();
  }
  await setRoot(h);
  showRoot(h);
  return h;
}

// ---------- bilder ----------
const b64bytes = (b64) => Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
const isJpeg = (u8) => u8[0] === 0xff && u8[1] === 0xd8 && u8[2] === 0xff;

// Riktig JPEG: byter aldrig bara filändelse. Orienteringen följer bilden (from-image).
async function asJpeg(u8, type) {
  if (isJpeg(u8)) return new Blob([u8], { type: "image/jpeg" });
  const bmp = await createImageBitmap(new Blob([u8], { type: type || "image/png" }), { imageOrientation: "from-image" });
  const c = document.createElement("canvas");
  c.width = bmp.width;
  c.height = bmp.height;
  c.getContext("2d").drawImage(bmp, 0, 0);
  return await new Promise((res, rej) => c.toBlob((b) => (b ? res(b) : rej(new Error("kunde inte göra JPEG"))), "image/jpeg", 0.95));
}

const fileName = (n) => `${String(n + 1).padStart(2, "0")}.jpg`;
const folderOf = (it) => it.item_id ?? it.ad_id;

// Hämtar varans alla bilder ur appens lagring. → { files: [{name, blob}], failed: [n] }
async function fetchImages(it, onStep) {
  const files = [];
  const failed = [];
  for (const img of it.images) {
    try {
      const r = await d.api({ op: "vq_image", ad_id: it.ad_id, n: img.n });
      files.push({ name: fileName(img.n), blob: await asJpeg(b64bytes(r.data), r.type) });
    } catch (err) {
      failed.push({ n: img.n, error: err.message });
    }
    onStep?.(files.length + failed.length);
  }
  return { files, failed };
}

async function writeFolder(root, it, files) {
  const dir = await root.getDirectoryHandle(folderOf(it), { create: true });
  for (const f of files) {
    const fh = await dir.getFileHandle(f.name, { create: true });
    const w = await fh.createWritable();
    await w.write(f.blob);
    await w.close();
  }
  // Gamla bilder från en tidigare uppsättning (t.ex. 05.jpg när det nu är 4) tas bort.
  // Bara numrerade bildfiler i varans egen mapp rörs, inget annat.
  const keep = new Set(files.map((f) => f.name));
  const stale = [];
  for await (const [name, h] of dir.entries()) if (h.kind === "file" && /^\d{2}\.jpe?g$/i.test(name) && !keep.has(name)) stale.push(name);
  for (const name of stale) await dir.removeEntry(name);
  return files.length;
}

// ZIP utan komprimering (bilderna är redan JPEG).
const CRC = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();
const crc32 = (u8) => {
  let c = 0xffffffff;
  for (let i = 0; i < u8.length; i++) c = CRC[(c ^ u8[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};
export async function makeZip(files) {
  const enc = new TextEncoder();
  const parts = [];
  const central = [];
  let offset = 0;
  for (const f of files) {
    const data = new Uint8Array(await f.blob.arrayBuffer());
    const name = enc.encode(f.name);
    const crc = crc32(data);
    const head = new DataView(new ArrayBuffer(30));
    head.setUint32(0, 0x04034b50, true);
    head.setUint16(4, 20, true);
    head.setUint16(8, 0, true);
    head.setUint32(14, crc, true);
    head.setUint32(18, data.length, true);
    head.setUint32(22, data.length, true);
    head.setUint16(26, name.length, true);
    parts.push(new Uint8Array(head.buffer), name, data);
    const cd = new DataView(new ArrayBuffer(46));
    cd.setUint32(0, 0x02014b50, true);
    cd.setUint16(4, 20, true);
    cd.setUint16(6, 20, true);
    cd.setUint32(16, crc, true);
    cd.setUint32(20, data.length, true);
    cd.setUint32(24, data.length, true);
    cd.setUint16(28, name.length, true);
    cd.setUint32(42, offset, true);
    central.push(new Uint8Array(cd.buffer), name);
    offset += 30 + name.length + data.length;
  }
  const size = central.reduce((a, p) => a + p.length, 0);
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true);
  end.setUint16(8, files.length, true);
  end.setUint16(10, files.length, true);
  end.setUint32(12, size, true);
  end.setUint32(16, offset, true);
  return new Blob([...parts, ...central, new Uint8Array(end.buffer)], { type: "application/zip" });
}

function download(blob, name) {
  const a = Object.assign(document.createElement("a"), { href: URL.createObjectURL(blob), download: name });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 30000);
}

// ---------- förbered bilder för hela kön ----------
const scopeItems = () => (prepAll ? everything : (q?.items ?? []));
const isReady = (it) => isPrepared(prep[it.ad_id], it);
const sharedPath = () => {
  const root = String(ls.get("vinted_root_path", "") ?? "").replace(/[\\/]+$/, "");
  return root ? `${root}\\${SHARED_DIR}` : "";
};
const remember = (it, rec) => ((prep[it.ad_id] = rec), storePrep());
const forget = (it) => (delete prep[it.ad_id], storePrep());
const prepFetch = async (it, n) => {
  const r = await d.api({ op: "vq_image", ad_id: it.ad_id, n });
  return asJpeg(b64bytes(r.data), r.type);
};
const latestSig = async (it) => (await d.api({ op: "vq_item", ad_id: it.ad_id })).item?.images_sig;

function renderPrep() {
  const box = $("vt-prep");
  box.hidden = !everything.length;
  if (box.hidden) return;
  const loc = ls.get("vinted_box", "");
  if (!loc) prepAll = false;
  const mine = planPrep(q.items, everything);
  const all = planPrep(everything, everything);
  $("vt-prep-scope").hidden = !loc;
  $("vt-prep-scope").innerHTML = loc
    ? [[false, loc === "-" ? "Utan låda" : `Låda ${loc}`, mine], [true, "Hela kön", all]].map(([v, t, p]) => `<button type="button" class="chip${prepAll === v ? " on" : ""}" aria-pressed="${prepAll === v}" data-scope="${v ? 1 : 0}">${esc(t)} (${p.ready.length})</button>`).join("")
    : "";
  const plan = prepAll ? all : mine;
  const left = plan.ready.filter((i) => !isReady(i));
  const pics = (n) => `${n} ${n === 1 ? "bild" : "bilder"}`;
  const ads = (n) => `${n} ${n === 1 ? "annons" : "annonser"}`;
  // Allt klart: kortet krymper till en rad, så att annonsen får plats.
  box.classList.toggle("done", Boolean(plan.ready.length) && !left.length && !prepRun);
  $("vt-prep-count").textContent = `${ads(plan.ready.length)} · ${pics(plan.images)} · ${plan.ready.length - left.length} förberedda`;
  const go = $("vt-prep-go");
  go.hidden = Boolean(prepRun) || !left.length;
  go.textContent = prepFailed.some((f) => left.some((i) => i.ad_id === f.ad_id)) ? `Försök igen (${ads(left.length)})` : `Förbered bilder (${ads(left.length)}, ${pics(left.reduce((s, i) => s + i.images.length, 0))})`;
  $("vt-prep-zip").hidden = Boolean(prepRun) || !left.length || canPickDir() && !box.dataset.denied;
  if (!canPickDir()) go.hidden = true;
  $("vt-prep-stop").hidden = !prepRun;
  $("vt-prep-bar").hidden = !prepRun;
  const li = (t) => `<li>${t}</li>`;
  const failed = prepFailed.filter((f) => left.some((i) => i.ad_id === f.ad_id));
  $("vt-prep-issues").innerHTML = `${failed.length ? `<p class="small bad">Misslyckades:</p><ul class="small">${failed.map((f) => li(`${esc(f.item_id)}: ${esc(f.error)}`)).join("")}</ul>` : ""}
    ${plan.issues.length ? `<details class="vt-more small"><summary class="warn">${ads(plan.issues.length)} behöver rättas</summary><ul>${plan.issues.map((i) => li(`<button type="button" class="link" data-fix="${esc(i.ad_id)}">${esc(i.item_id ?? "Utan lager-ID")}</button> ${esc(i.title)}: ${esc(i.why)}`)).join("")}</ul></details>` : ""}`;
  const root = $("vt-root-name").dataset.name;
  const p = sharedPath();
  $("vt-prep-dir").innerHTML = root ? `Öppna i Vinteds filväljare: <b>${esc(p || `${root}\\${SHARED_DIR}`)}</b>${p ? ` <button type="button" class="link" data-copy="shared">Kopiera</button>` : ""} <button type="button" class="link" data-act="pick-root">Byt mapp</button>` : "";
}

// Den gemensamma undermappen. ask = får visa webbläsarens frågor.
async function sharedDir(ask) {
  let root = await getRoot();
  if (!(await permitted(root, ask))) {
    if (!ask) return null;
    root = await pickRoot();
    if (!(await permitted(root, true))) throw Object.assign(new Error("nekad"), { name: "NotAllowedError" });
  }
  return root.getDirectoryHandle(SHARED_DIR, { create: true });
}

async function prepare(items, { zip = false } = {}) {
  if (prepRun || !items.length) return;
  const msg = $("vt-prep-msg");
  const run = (prepRun = { stop: false });
  const t0 = Date.now();
  try {
    let sink;
    if (zip) {
      let part = 0;
      sink = zipSink({ forget, remember, save: async (files) => download(await makeZip(files), `${SHARED_DIR}${++part > 1 ? `-${part}` : ""}.zip`) });
    } else {
      try {
        sink = folderSink(await sharedDir(true), { forget, remember });
      } catch (err) {
        $("vt-prep").dataset.denied = "1";
        msg.textContent = `${err.name === "AbortError" ? "Ingen mapp valdes" : err.name === "NotAllowedError" || err.name === "SecurityError" ? "Mappen kunde inte användas (behörighet nekades)" : `Mappen kunde inte användas: ${err.message}`}. Försök igen eller hämta en ZIP med samma filnamn.`;
        return;
      }
      delete $("vt-prep").dataset.denied;
    }
    const total = items.reduce((s, i) => s + i.images.length, 0);
    prepFailed = [];
    renderPrep();
    $("vt-prep-bar").max = total;
    $("vt-prep-bar").value = 0;
    const r = await runPrep(items, {
      fetchImage: prepFetch,
      latest: latestSig,
      sink,
      cancelled: () => run.stop,
      onProgress: (p) => {
        $("vt-prep-bar").value = p.images;
        msg.textContent = `${p.done} av ${p.total} annonser klara · ${p.images} av ${total} bilder${p.failed ? ` · ${p.failed} misslyckades` : ""}`;
      },
    });
    await sink.flush?.();
    prepFailed = r.failed;
    const s = Math.round((Date.now() - t0) / 1000);
    msg.textContent =
      `${r.cancelled ? "Avbrutet. " : r.failed.length ? "" : "✓ "}${r.done.length} av ${items.length} annonser ${zip ? "hämtade som ZIP" : "förberedda"} på ${s < 90 ? `${s} s` : `${Math.round(s / 60)} min`}.` +
      (zip && r.done.length ? ` Packa upp ZIP-filen: högerklicka på den och välj Extrahera alla. Öppna sedan den uppackade mappen på Vinted.` : "");
    // Bilder som ändrats under körningen: läs om kön så att nästa försök får rätt ordning.
    if (r.failed.some((f) => /ändrades/.test(f.error))) await refreshItems();
  } catch (err) {
    msg.textContent = `⚠️ Förberedelsen avbröts: ${err.message}`;
  } finally {
    prepRun = null;
    if (q) {
      renderPrep();
      renderQueue();
      renderPick();
    }
  }
}

// Nya uppgifter om bilderna utan att röra det du skriver i utkastet.
async function refreshItems() {
  const fresh = new Map((await d.api({ op: "vq_list" })).items.map((i) => [i.ad_id, i]));
  for (const it of new Set([...everything, ...(q?.items ?? [])])) {
    const f = fresh.get(it.ad_id);
    if (f) Object.assign(it, { images: f.images, images_sig: f.images_sig, images_saved: f.images_saved });
  }
  if (cur) renderImages();
}

function renderPick(note = "") {
  const it = cur;
  if (!it) return;
  const n = it.images.length;
  const bad = n ? planPrep([{ ...it, state: "redo" }], everything).issues[0]?.why : "saknar bilder";
  const ok = !bad && isReady(it);
  const btn = $("vt-pick");
  delete btn.dataset.label;
  clearTimeout(copyTimers.get(btn));
  btn.classList.remove("ok");
  btn.dataset.mode = ok ? "copy" : "prep";
  btn.textContent = ok || bad ? `Kopiera bildval (${n})` : `Förbered ${n} ${n === 1 ? "bild" : "bilder"}`;
  btn.disabled = Boolean(bad) || (!ok && Boolean(prepRun));
  $("vt-pick-line").hidden = !ok;
  $("vt-pick-line").value = ok ? pickLine(it) : "";
  $("vt-img-state").innerHTML = ok ? `${prep[it.ad_id].zip ? "ZIP hämtad" : "✓ förberedda"}<span class="vt-wide"> · klistra in i Filnamn, Enter</span>` : "";
  $("vt-pick-msg").textContent = note || (bad ? `Bilderna kan inte förberedas: ${bad}.` : ok ? (prep[it.ad_id].zip ? "Packa upp ZIP-filen först." : "") : "Bilderna är inte förberedda på den här datorn.");
}

// Filer som tagits bort ur mappen ska inte räknas som förberedda. Frågar aldrig om behörighet.
async function verifyPrepared(it) {
  const rec = prep[it.ad_id];
  if (!isPrepared(rec, it) || rec.zip) return;
  const dir = await sharedDir(false).catch(() => null);
  if (!dir || (await filesPresent(dir, rec)) || prep[it.ad_id] !== rec) return;
  await forget(it);
  if (cur === it) renderPick("Filerna finns inte kvar i mappen. Förbered dem igen.");
  renderPrep();
}

async function onPick() {
  const it = cur;
  const btn = $("vt-pick");
  if (btn.dataset.mode === "prep") return prepare([it], { zip: !canPickDir() });
  btn.disabled = true;
  try {
    // Bilderna kan ha ändrats på mobilen sedan kön lästes.
    const sig = await latestSig(it);
    if (cur !== it) return;
    if (sig !== it.images_sig) {
      await refreshItems();
      renderPrep();
      return renderPick("Bilderna har ändrats. Förbered dem igen innan du kopierar.");
    }
    await verifyPrepared(it);
    if (cur !== it || !isReady(it)) return;
  } catch (err) {
    if (cur === it) $("vt-pick-msg").textContent = `⚠️ Kunde inte kontrollera bilderna: ${err.message}. Försök igen.`;
    return;
  } finally {
    if (cur === it) btn.disabled = false;
  }
  return copy(btn, pickLine(it), $("vt-pick-line"));
}

async function saveImages() {
  const it = cur;
  if (!it?.images.length) return;
  const msg = $("vt-img-msg");
  const btn = $("vt-save-imgs");
  if (!canPickDir()) return saveZip("Webbläsaren kan inte spara i en mapp. ");
  let root;
  try {
    root = await getRoot();
    if (!(await permitted(root, true))) root = await pickRoot();
    if (!(await permitted(root, true))) throw Object.assign(new Error("Behörighet till mappen nekades"), { name: "NotAllowedError" });
  } catch (err) {
    if (err.name === "AbortError") return (msg.textContent = "Ingen mapp vald. Inget sparades.");
    return saveZip(`${err.name === "NotAllowedError" || err.name === "SecurityError" ? "Mappen kunde inte användas (behörighet nekades)." : `Mappen kunde inte användas: ${err.message}.`} `);
  }
  btn.disabled = true;
  const total = it.images.length;
  msg.textContent = `Hämtar bilder 0 av ${total} …`;
  try {
    const { files, failed } = await fetchImages(it, (k) => (msg.textContent = `Hämtar bilder ${k} av ${total} …`));
    if (failed.length) {
      msg.innerHTML = `⚠️ ${failed.map((f) => `Bild ${f.n + 1} saknas (${esc(f.error)})`).join(", ")}. Inget sparades. <button type="button" class="link" data-act="retry-imgs">Försök igen</button>`;
      return;
    }
    if (cur !== it) return; // bytt vara under tiden: blanda aldrig ihop två varor
    msg.textContent = `Sparar ${total} bilder i ${root.name}\\${folderOf(it)} …`;
    const n = await writeFolder(root, it, files);
    await d.api({ op: "vq_saved", ad_id: it.ad_id, sig: it.images_sig }).catch(() => {});
    it.images_saved = true;
    msg.textContent = `✓ ${n} av ${total} sparade i ${root.name}\\${folderOf(it)}`;
  } catch (err) {
    msg.innerHTML = `⚠️ Sparandet avbröts: ${esc(err.message)}. <button type="button" class="link" data-act="retry-imgs">Försök igen</button>`;
  } finally {
    btn.disabled = false;
  }
}

async function saveZip(prefix = "") {
  const it = cur;
  const msg = $("vt-img-msg");
  msg.textContent = `${prefix}Hämtar bilderna till en ZIP …`;
  const { files, failed } = await fetchImages(it);
  if (failed.length) {
    msg.innerHTML = `⚠️ ${failed.map((f) => `Bild ${f.n + 1} saknas`).join(", ")}. <button type="button" class="link" data-act="zip">Försök igen</button>`;
    return;
  }
  if (cur !== it) return;
  download(await makeZip(files), `${folderOf(it)}.zip`);
  msg.textContent = `${prefix}ZIP med ${files.length} ${files.length === 1 ? "bild" : "bilder"} hämtad (${folderOf(it)}.zip). Packa upp den innan du laddar upp bilderna på Vinted.`;
}

async function saveSingle(n) {
  const it = cur;
  try {
    const r = await d.api({ op: "vq_image", ad_id: it.ad_id, n });
    download(await asJpeg(b64bytes(r.data), r.type), `${folderOf(it)}-${fileName(n)}`);
  } catch (err) {
    $("vt-img-msg").textContent = `⚠️ Bild ${n + 1}: ${err.message}`;
  }
}

// ---------- kopiering ----------
function finalTitle() {
  return vintedTitle($("vt-title").value, cur?.item_id);
}
const copyTimers = new WeakMap();
async function copy(btn, text, field) {
  const label = btn.dataset.label ?? btn.textContent;
  btn.dataset.label = label;
  clearTimeout(copyTimers.get(btn)); // en äldre kopiering får inte släcka den här återkopplingen
  let wait = 1600;
  try {
    if (!text) throw new Error("tomt");
    await navigator.clipboard.writeText(text);
    btn.textContent = "Kopierat ✓";
    btn.classList.add("ok");
  } catch {
    // Nekad åtkomst: markera texten så att Ctrl+C fungerar.
    field?.focus();
    field?.select?.();
    if (!field && text) $("vt-img-msg").textContent = `Markera och kopiera själv: ${text}`;
    wait = 6000;
    btn.textContent = text ? "Tryck Ctrl+C" : "Inget att kopiera";
  }
  copyTimers.set(btn, setTimeout(() => {
    if (btn.dataset.label !== label) return; // knappen gäller redan en annan vara
    btn.textContent = label;
    btn.classList.remove("ok");
  }, wait));
}

async function onCopy(btn) {
  if (btn.dataset.copy === "shared") return copy(btn, sharedPath(), null);
  const it = cur;
  await flushSave();
  if (cur !== it) return;
  const kind = btn.dataset.copy;
  if (kind === "title") {
    const t = finalTitle();
    if (t.conflict) {
      $("vt-title-preview").innerHTML = `<span class="bad">⚠️ ${esc(t.conflict)}. Kopieringen stoppad.</span>`;
      return;
    }
    // En dold rad med hela rubriken markeras vid nekad åtkomst.
    const tmp = $("vt-title-copy") ?? Object.assign(document.createElement("input"), { id: "vt-title-copy", className: "vt-hidden-copy", readOnly: true });
    tmp.value = t.title;
    if (!tmp.isConnected) $("vt-title-preview").after(tmp);
    return copy(btn, t.title, tmp);
  }
  if (kind === "desc") return copy(btn, $("vt-desc").value, $("vt-desc"));
  if (kind === "price") return copy(btn, priceText($("vt-price").value), $("vt-price"));
  if (kind === "path") {
    const root = String(ls.get("vinted_root_path", "") ?? "").replace(/[\\/]+$/, "");
    const p = `${root}\\${folderOf(cur)}`;
    return copy(btn, p, null);
  }
}

// ---------- autospar ----------
function scheduleSave() {
  renderTitle();
  $("vt-saved").textContent = "Sparar …";
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => flushSave(), 700);
}
async function flushSave() {
  clearTimeout(saveTimer);
  saveTimer = null;
  if (!cur || cur.state === "publicerad") return true;
  const body = { op: "vq_save", ad_id: cur.ad_id };
  if ($("vt-title").value !== cur.title) body.title = $("vt-title").value;
  if ($("vt-desc").value !== cur.description) body.description = $("vt-desc").value;
  if ($("vt-price").value !== "" && Number($("vt-price").value) !== Number(cur.price)) body.price = $("vt-price").value;
  if (Object.keys(body).length === 2) {
    $("vt-saved").textContent = "";
    return true;
  }
  const it = cur;
  let ok = true;
  saving = d
    .api(body)
    .then((r) => {
      Object.assign(it, { title: r.item.title, description: r.item.description, price: r.item.price, version: r.item.version });
      if (cur === it) $("vt-saved").textContent = "✓ Sparat";
    })
    .catch((err) => {
      ok = false;
      if (cur === it) $("vt-saved").textContent = `⚠️ Inte sparat: ${err.message}`;
    });
  await saving;
  return ok;
}

// ---------- vyn ----------
function renderTitle() {
  const t = finalTitle();
  $("vt-title-count").textContent = `${t.title.length}/${VINTED_TITLE_MAX}`;
  $("vt-title-preview").innerHTML = t.conflict
    ? `<span class="bad">⚠️ ${esc(t.conflict)}. Kopieringen stoppad.</span>`
    : `På Vinted: <b>${esc(t.title)}</b>${t.shortened ? ` <span class="warn">(förkortad för att lager-ID:t ska få plats)</span>` : ""}`;
  document.querySelector('[data-copy="title"]').disabled = Boolean(t.conflict);
}

const STATE_TEXT = { redo: "Redo", överhoppad: "Överhoppad", publicerad: "Publicerad" };
function flagsOf(it) {
  const f = [];
  if (it.blocked) f.push(["bad", `Kan inte publiceras: ${it.blocked}`]);
  if (it.other_vinted.length) f.push(["bad", `Har redan en aktiv Vinted-annons (${it.other_vinted.join(", ")})`]);
  if (it.missing.includes("bilder")) f.push(["warn", "Saknar bilder"]);
  if (it.missing.includes("lagerkoppling")) f.push(["warn", "Saknar lagerkoppling – bekräftelse spärrad"]);
  if (it.text_pending) f.push(["warn", "Väntar på annonstext (AI:n är inte klar)"]);
  return f;
}

function renderHead() {
  const loc = ls.get("vinted_box", "");
  $("vt-box").innerHTML = [`<option value="">Alla lådor</option>`, ...q.boxes.map((b) => `<option value="${esc(b.location ?? "-")}">${b.location ? `Låda ${esc(b.location)}` : "Utan låda"} · ${b.left} kvar</option>`)].join("");
  $("vt-box").value = loc;
  $("vt-box-label").textContent = loc ? (loc === "-" ? "Utan låda" : `Låda ${loc}`) : "Vinted";
  const pos = cur ? q.items.indexOf(cur) + 1 : 0;
  $("vt-progress").textContent = `${pos ? `· Annons ${pos} av ${q.items.length} ` : ""}· ${q.published} av ${q.total} publicerade · ${q.items.length} kvar${q.skipped ? ` (${q.skipped} överhoppade)` : ""}`;
  const n = q.items.length;
  const gn = document.getElementById("g-n-vinted");
  if (gn) gn.textContent = n ? `(${n})` : "";
}

function renderQueue() {
  const box = $("vt-queue");
  box.hidden = !showQueue;
  $("vt-show-queue").textContent = showQueue ? "Dölj kö" : "Visa kö";
  if (!showQueue) return;
  const row = (it) => {
    const fl = flagsOf(it);
    return `<li><button type="button" class="vt-qrow${cur?.ad_id === it.ad_id ? " on" : ""}" data-open="${esc(it.ad_id)}">
      <span class="vt-qthumb">${it.images[0] ? `<img src="${esc(thumbUrl(it.images[0].url))}" alt="" loading="lazy">` : "📷"}</span>
      <span><b>${esc(it.item_id ?? "utan lager-ID")}</b> ${esc(it.title || "(ingen rubrik än)")}<br><span class="muted small">${[it.location ? `Låda ${esc(it.location)}` : "", STATE_TEXT[it.state] ?? "", `${it.images.length} ${it.images.length === 1 ? "bild" : "bilder"}`, it.images.length ? (isReady(it) ? "✓ förberedda" : "ej förberedda") : ""].filter(Boolean).join(" · ")}</span>
      ${fl.length ? `<br>${fl.map(([c, t]) => `<span class="${c} small">${esc(t)}</span>`).join(" · ")}` : ""}</span></button></li>`;
  };
  const ready = q.items.filter((i) => i.state === "redo");
  const skipped = q.items.filter((i) => i.state === "överhoppad");
  box.innerHTML = `${ready.length ? `<ol class="vt-qlist">${ready.map(row).join("")}</ol>` : `<p class="muted small">Inga varor redo.</p>`}
    ${skipped.length ? `<p class="small"><b>Överhoppade</b></p><ol class="vt-qlist">${skipped.map(row).join("")}</ol>` : ""}
    ${q.recent.length ? `<p class="small"><b>Senast publicerade</b></p><ul class="vt-qlist">${q.recent.slice(0, 5).map((r) => `<li class="small">${esc(r.published_title)} · ${r.published_price} kr${r.url ? ` · <a href="${esc(r.url)}" target="_blank" rel="noopener">annons</a>` : ""}</li>`).join("")}</ul>` : ""}`;
}

// Bilder i rätt ordning: huvudbilden först, numrerade.
function renderImages() {
  const it = cur;
  $("vt-img-count").textContent = `· ${it.images.length}`;
  $("vt-main").innerHTML = it.images[0] ? `<img src="${esc(it.images[0].url)}" alt="Omslagsbild"><figcaption class="small muted">Omslag (01)</figcaption>` : `<p class="muted">Inga bilder</p>`;
  $("vt-thumbs").innerHTML = it.images.map((img) => `<span class="vt-thumb"><img src="${esc(img.url)}" alt="" loading="lazy"><i>${img.n + 1}</i></span>`).join("");
  $("vt-save-imgs").textContent = `Spara ${it.images.length} ${it.images.length === 1 ? "bild" : "bilder"} i egen mapp`;
  $("vt-save-imgs").disabled = !it.images.length;
  $("vt-zip").disabled = !it.images.length;
  $("vt-copy-path").hidden = !ls.get("vinted_root_path", "");
  $("vt-img-msg").textContent = it.images_saved ? "Sparade i egen mapp tidigare." : "";
  $("vt-singles").innerHTML = it.images.length ? `<p class="small">Enskilda bilder: ${it.images.map((img) => `<button type="button" class="link" data-single="${img.n}">${fileName(img.n)}</button>`).join(" ")}</p>` : "";
  renderPick();
}

function renderItem() {
  const it = cur;
  $("vt-card").hidden = !it;
  $("vt-done").hidden = Boolean(it);
  $("vt-resume").hidden = !(it && it.opened_at && !openedHere.has(it.ad_id));
  if (!it) {
    const loc = ls.get("vinted_box", "");
    const elsewhere = q.boxes.reduce((a, b) => a + ((b.location ?? "-") === loc ? 0 : b.left), 0);
    $("vt-done").innerHTML = `<p><b>${q.total ? "Kön är klar." : "Vinted-kön är tom."}</b> ${q.published} publicerade${loc ? ` i ${loc === "-" ? "varor utan låda" : `låda ${esc(loc)}`}` : ""}.</p>
      ${loc && elsewhere ? `<p class="small">${elsewhere} utkast kvar i andra lådor. <button type="button" class="link" data-act="allboxes">Visa alla lådor</button></p>` : ""}
      <p class="muted small">Lägg till varor: markera <b>Till Vinted</b> när du fotograferar en låda (Lager → Foto), eller tryck <b>Lägg i Vinted-kön</b> på en annons under Granska.</p>`;
    return;
  }
  const fl = flagsOf(it);
  $("vt-flags").innerHTML = `${it.state === "överhoppad" ? `<p class="vt-flag warn">Överhoppad tidigare</p>` : ""}${fl.map(([c, t]) => `<p class="vt-flag ${c}">${esc(t)}</p>`).join("")}`;
  renderImages();
  $("vt-title").value = it.title;
  $("vt-product").hidden = !modelOf(it);
  $("vt-desc").value = it.description;
  $("vt-price").value = it.price ?? "";
  $("vt-saved").textContent = "";
  renderTitle();
  const s = it.suggest;
  $("vt-suggest").innerHTML = [
    ["Kategori", s.category ?? "Leksaker → Figurer (välj närmaste)"],
    ["Varumärke", s.brand],
    ["Skick", s.condition ?? "Välj efter bilderna"],
    ["Paketstorlek", s.size],
  ]
    .map(([k, v]) => `<dt>${k}</dt><dd>${esc(v)}</dd>`)
    .join("");
  $("vt-internal-sum").textContent = [it.item_id, it.location].filter(Boolean).join(" · ");
  $("vt-internal").innerHTML = [
    ["Lager-ID", it.item_id ?? "saknas"],
    ["Låda", it.location ?? "ingen"],
    ["Inköpsparti", it.batch_code ?? "–"],
    ["Modell", s.model ?? "–"],
    ["Annons", it.ad_id],
  ]
    .map(([k, v]) => `<dt>${k}</dt><dd>${esc(v)}</dd>`)
    .join("");
  $("vt-url").value = "";
  $("vt-msg").textContent = "";
  const stop = it.blocked || it.other_vinted.length || !it.item_id;
  $("vt-confirm").disabled = Boolean(stop);
  $("vt-resume-confirm").disabled = Boolean(stop);
  $("vt-prev").disabled = q.items.indexOf(it) <= 0;
}

function render() {
  renderHead();
  renderPrep();
  renderQueue();
  renderItem();
}

async function select(it) {
  // Går ändringarna inte att spara stannar du kvar, så att de inte tappas.
  if (!(await flushSave())) return ($("vt-msg").textContent = "⚠️ Ändringarna är inte sparade. Försök igen innan du byter vara.");
  cur = it;
  render();
  shownAt = Date.now();
  if (it) {
    verifyPrepared(it);
    d.api({ op: "vq_open", ad_id: it.ad_id }).catch(() => {});
    // Ny vara: bannern "Redan publicerad?" gäller bara varor öppnade i en tidigare session.
    setTimeout(() => openedHere.add(it.ad_id), 0);
  }
}

async function load(prefer) {
  const loc = ls.get("vinted_box", "");
  try {
    const all = loc ? d.api({ op: "vq_list" }) : null;
    q = await d.api({ op: "vq_list", ...(loc && loc !== "-" ? { location: loc } : {}) });
    everything = all ? (await all).items : q.items;
  } catch (err) {
    $("vt-off").hidden = false;
    $("vt-off").innerHTML = `<p>⚠️ ${esc(err.message)}</p>`;
    $("vt-card").hidden = true;
    return;
  }
  $("vt-off").hidden = true;
  if (loc === "-") q = { ...q, items: q.items.filter((i) => !i.location) };
  const pick = (prefer && q.items.find((i) => i.ad_id === prefer)) ?? (q.current && q.items.find((i) => i.ad_id === q.current)) ?? q.items[0] ?? null;
  cur = null;
  await select(pick);
}

async function confirmCurrent() {
  if (!cur || confirming) return;
  await flushSave();
  const t = finalTitle();
  if (t.conflict) return ($("vt-msg").textContent = `⚠️ ${t.conflict}`);
  const price = priceText($("vt-price").value);
  if (!price) return ($("vt-msg").textContent = "⚠️ Ange priset");
  confirming = true;
  const spent = Date.now() - shownAt;
  const btn = $("vt-confirm");
  btn.disabled = true;
  $("vt-resume-confirm").disabled = true;
  $("vt-msg").textContent = "Sparar …";
  const it = cur;
  try {
    const r = await d.api({ op: "vq_confirm", ad_id: it.ad_id, title: t.title, price: Number(price), url: $("vt-url").value.trim() });
    if (r.blocked) {
      // Läget har ändrats (t.ex. såld på Tradera): läs om kön så att flaggorna stämmer.
      await load(it.ad_id);
      $("vt-msg").textContent = `⚠️ ${r.error}`;
      return;
    }
    const next = q.items[q.items.indexOf(it) + 1]?.ad_id;
    if (!r.repeated) paces.push(spent);
    forget(it); // bilderna behövs inte mer; filerna ligger kvar i mappen
    await load(next);
    // Ett sent andra klick (dubbelklick) får aldrig bekräfta nästa vara.
    if (cur) {
      const b = $("vt-confirm");
      const was = b.disabled;
      b.disabled = true;
      setTimeout(() => (b.disabled = was || Boolean(cur?.blocked || cur?.other_vinted.length || !cur?.item_id)), 900);
    }
    $("vt-msg").textContent = r.warning ?? (r.repeated ? `${it.item_id} var redan bekräftad – inget registrerades två gånger.` : `✓ ${it.item_id} publicerad${paceText(paces) ? ` (${paceText(paces)})` : ""}.`);
  } catch (err) {
    // Nätverksfel: stanna kvar. Ett nytt tryck ger samma registrering (aldrig två).
    $("vt-msg").textContent = `⚠️ Inte bekräftad: ${err.message}. Försök igen.`;
  } finally {
    confirming = false;
    if (cur === it) {
      btn.disabled = false;
      $("vt-resume-confirm").disabled = false;
    }
  }
}

async function skipCurrent() {
  if (!cur || confirming) return;
  confirming = true;
  const it = cur;
  try {
    if (!(await flushSave())) throw new Error("Ändringarna är inte sparade. Försök igen.");
    // Nästa i ordningen, annars den första som är kvar.
    const ready = q.items.filter((i) => i.state === "redo" && i !== it);
    const next = ready.find((i) => q.items.indexOf(i) > q.items.indexOf(it)) ?? ready[0];
    await d.api({ op: "vq_skip", ad_id: it.ad_id });
    await load(next?.ad_id ?? null);
    $("vt-msg").textContent = `${it.item_id ?? "Varan"} hoppades över.`;
    // Ett sent andra klick får inte hoppa över nästa vara också.
    await new Promise((r) => setTimeout(r, 600));
  } catch (err) {
    $("vt-msg").textContent = `⚠️ ${err.message}`;
  } finally {
    confirming = false;
  }
}

// Modellnumret ur annonsen, annars ur rubriken.
const modelOf = (it) => it?.suggest?.model || String(it?.title ?? "").match(/(?<!\d)\d{5}(?!\d)/)?.[0] || null;

export function setupVinted(deps) {
  d = deps;
  $("vt-product").addEventListener("click", () => {
    const it = cur;
    d.openProduct(String(modelOf(it)), (title) => {
      if (cur?.ad_id !== it.ad_id) return;
      $("vt-title").value = title;
      $("vt-title").dispatchEvent(new Event("input", { bubbles: true }));
    });
  });
  for (const id of ["vt-title", "vt-desc", "vt-price"]) $(id).addEventListener("input", scheduleSave);
  $("vt-save-imgs").addEventListener("click", saveImages);
  $("vt-zip").addEventListener("click", () => saveZip());
  const changeRoot = () => pickRoot().then(() => q && render(), (err) => ($("vt-prep-msg").textContent = err.name === "AbortError" ? "" : `⚠️ ${err.message}`));
  $("vt-root-pick").addEventListener("click", changeRoot);
  $("vt-root-path").value = ls.get("vinted_root_path", "") ?? "";
  $("vt-root-path").addEventListener("input", () => {
    ls.set("vinted_root_path", $("vt-root-path").value.trim());
    $("vt-copy-path").hidden = !$("vt-root-path").value.trim();
    renderPrep();
  });
  if (!canPickDir()) $("vt-root-pick").hidden = true;
  getRoot().then((h) => h && showRoot(h));
  $("vt-prep-go").addEventListener("click", () => prepare(planPrep(scopeItems(), everything).ready.filter((i) => !isReady(i))));
  $("vt-prep-zip").addEventListener("click", () => prepare(planPrep(scopeItems(), everything).ready.filter((i) => !isReady(i)), { zip: true }));
  $("vt-prep-stop").addEventListener("click", () => {
    if (prepRun) prepRun.stop = true;
    $("vt-prep-msg").textContent = "Avbryter …";
  });
  $("vt-pick").addEventListener("click", onPick);
  $("vt-pick-line").addEventListener("focus", (e) => e.target.select());
  $("vt-prev").addEventListener("click", () => {
    const it = q.items[q.items.indexOf(cur) - 1];
    if (it && !confirming) select(it);
  });
  $("vt-confirm").addEventListener("click", confirmCurrent);
  $("vt-resume-confirm").addEventListener("click", confirmCurrent);
  $("vt-skip").addEventListener("click", skipCurrent);
  $("vt-show-queue").addEventListener("click", () => {
    showQueue = !showQueue;
    renderQueue();
  });
  $("vt-box").addEventListener("change", async () => {
    if (confirming || !(await flushSave())) return ($("vt-box").value = ls.get("vinted_box", ""));
    prepAll = false;
    ls.set("vinted_box", $("vt-box").value);
    load();
  });
  $("vt-remove").addEventListener("click", async () => {
    if (!cur || !confirm(`Ta bort ${cur.item_id ?? cur.ad_id} ur Vinted-kön? Annonsen och exemplaret ändras inte.`)) return;
    await d.api({ op: "vq_remove", ad_id: cur.ad_id }).catch(() => {});
    load();
  });
  $("view-vinted").addEventListener("click", (e) => {
    const t = e.target.closest("button");
    if (!t) return;
    if (t.dataset.copy) return onCopy(t);
    if (t.dataset.scope != null) {
      prepAll = t.dataset.scope === "1";
      return renderPrep();
    }
    if (t.dataset.act === "pick-root") return prepRun ? null : changeRoot();
    if (confirming && (t.dataset.open || t.dataset.fix)) return;
    if (t.dataset.fix) {
      const it = q.items.find((i) => i.ad_id === t.dataset.fix);
      if (it) return select(it);
      ls.set("vinted_box", "");
      return load(t.dataset.fix);
    }
    if (t.dataset.open) {
      const it = q.items.find((i) => i.ad_id === t.dataset.open);
      return select(it);
    }
    if (t.dataset.single != null) return saveSingle(Number(t.dataset.single));
    if (t.dataset.act === "retry-imgs") return saveImages();
    if (t.dataset.act === "zip") return saveZip();
    if (t.dataset.act === "allboxes") {
      ls.set("vinted_box", "");
      return load();
    }
  });
}

export const openVinted = () => loadPrep().then(() => load());

// Antal i kön för Annonser-fliken (tyst om kön inte är aktiverad).
export async function vintedCount() {
  try {
    const r = await d.api({ op: "vq_list" });
    return r.items.length;
  } catch {
    return null;
  }
}
