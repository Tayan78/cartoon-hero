// Loppisskannern – fas 1: fota (1–4 vinklar) → (inköpspris) → skanna → resultatkort.

import { renderGoalsEditor, renderHome, setupGoalsEditor, setupHome } from "./home.js";
import { inv, lagerEnabled, openLager, setupLager, shrinkImage } from "./lager.js";
import { hasLocalDraft } from "./receive.js";
import { setResume } from "./resume.js";
import { setupPriceStep, showTab as campaignTab } from "./pricestep.js";
import { openVinted, setupVinted, vintedCount } from "./vinted.js";
import { openQuick, setupQuick } from "./quick.js";
import { openScout, setupScout, simpleScout } from "./scout.js";
import { countryName, openProduct, setupProduct } from "./produkt.js";
import { goalsFor } from "./home-goals.js";
import { openRegister, setupPeople } from "./people.js";
import { apiFetch, felText } from "./ui.js";
import { allGroups, allScans, askPersistent, deleteGroup, deleteScan, filterScans, getGroup, getScan, putGroup, putScan, thumbnail, updateScan } from "./history.js";

// Samma standardvärden som lib/settings.js på servern.
const DEFAULT_SETTINGS = {
  platforms: {
    Tradera: { fee_percent: 10, fee_fixed: 0, shipping: 59 },
    Vinted: { fee_percent: 0, fee_fixed: 0, shipping: 0 },
    Blocket: { fee_percent: 0, fee_fixed: 0, shipping: 59 },
    Annan: { fee_percent: 0, fee_fixed: 0, shipping: 59 },
  },
  fx: { USD: 10.5, EUR: 11.5, GBP: 13.5 },
  listing: {
    closing: "Samfraktar gärna om du köper flera eller vinner flera auktioner. Packas väl i bubbelkuvert eller spårbart brevlådepaket. Titta gärna på mina andra annonser!",
    schleich_category: "1000532 : Miniatyrer & leksaksfigurer",
    schleich_condition: "Gott skick",
    schleich_shipping: "0.5:2:101:49,0.5:19:100:49,0.5:12:22:59,0.5:12:33:59,0.5:7:1:49,0.5:19:101:49",
    eu_default: false,
  },
  decision: { min_profit: 100, min_multiple: 2, big_buy: 200, small_green: 2, small_yellow: 1.3, small_price: 100, small_brands: ["Schleich"] },
};
const RULE_FIELDS = [
  ["min_profit", "Minsta vinst för grön (kr)"],
  ["min_multiple", "Minsta multipel för grön"],
  ["big_buy", "Stort köp: inköp från (kr), multipel krävs inte"],
  ["small_green", "Småfigur: grön från multipel"],
  ["small_yellow", "Småfigur: gul från multipel"],
  ["small_price", "Småfigur: utpris under (kr)"],
];
const MAX_PHOTOS = 4;
// Två bildprofiler. Skanning: bilden går direkt till Google Lens, som tar max 500 kB.
// Annons: bilden blir annonsbild på Tradera, så den sparas stor och skarp (servern
// gör själv en mindre kopia till Google Lens). Servern tar max 1 MB per bild.
const SCAN = { side: 1500, maxBytes: 480 * 1024, steps: [[1500, 0.82], [1500, 0.7], [1200, 0.7], [1000, 0.65]] };
// Kvitton i verksamheten: läsbar text räcker, sparas i databasen (max ca 450 kB).
const RECEIPT = { side: 1600, maxBytes: 380 * 1024, steps: [[1600, 0.75], [1400, 0.65], [1200, 0.6], [1000, 0.55]] };
const LISTING = { side: 2400, maxBytes: 950 * 1024, steps: [[2400, 0.9], [2400, 0.82], [2000, 0.82], [1600, 0.8], [1500, 0.7]] };

const $ = (id) => document.getElementById(id);
const kr = (n) => `${Math.round(n).toLocaleString("sv-SE")} kr`;

// ---------- lagring i telefonen ----------
const store = {
  get(key, fallback) {
    try {
      const v = localStorage.getItem(key);
      return v == null ? fallback : JSON.parse(v);
    } catch {
      return fallback;
    }
  },
  set(key, value) {
    try {
      localStorage.setItem(key, JSON.stringify(value));
    } catch {}
  },
};
const getToken = () => store.get("token", "");
const getSettings = () => {
  const s = store.get("settings", null);
  return {
    platforms: { ...structuredClone(DEFAULT_SETTINGS.platforms), ...(s?.platforms ?? {}) },
    fx: { ...DEFAULT_SETTINGS.fx, ...(s?.fx ?? {}) },
    vision: s?.vision ?? true,
    lens: s?.lens ?? true,
    tradera: s?.tradera ?? true,
    decision: { ...DEFAULT_SETTINGS.decision, ...(s?.decision ?? {}) },
    listing: { ...DEFAULT_SETTINGS.listing, ...(s?.listing ?? {}) },
    // Startsidans budget: saldo och förbrukat enligt Google Cloud, och när du läste av.
    budget: { google_limit: 50, google_spent: 0, google_spent_at: "", ...(s?.budget ?? {}) },
  };
};

// ---------- vyer ----------
const views = ["home", "scan", "result", "history", "capture", "groups", "review", "settings", "seller", "market", "ops", "bi", "purchases", "campaign", "models", "hub", "mydash", "site", "books", "lager", "vinted", "scout", "quick", "product"];
const TITLES = {
  home: "Loppisskannern",
  scan: "Skanna",
  result: "Resultat",
  history: "Historik",
  capture: "Fota annonser",
  groups: "Annonser",
  review: "Granska annons",
  settings: "Inställningar",
  seller: "Konkurrenter",
  market: "Säljare och insamling",
  ops: "Drift",
  bi: "Marknaden",
  purchases: "Inköp",
  campaign: "Kampanj",
  models: "Modeller",
  hub: "Analys",
  mydash: "Mina annonser",
  site: "Lelutalli",
  books: "Verksamheten",
  lager: "Lager",
  vinted: "Vinted",
  scout: "Inköparen",
  quick: "Snabbvärdera",
  product: "Produktregister",
};
let currentView = "home";
// Flikraden: vilken flik som lyser för varje vy.
// Menyn: Hem, Lager, Skapa (ark), Annonser, Analys. Drift och inställningar nås från
// kugghjulet på Hem, Verksamheten och Inköp från Analys.
const TAB_ROOTS = ["home", "lager", "groups", "hub"];
const TAB_OF = { result: "home", scan: "home", history: "home", review: "groups", settings: "home", ops: "home", market: "home", purchases: "analytics", books: "analytics", campaign: "groups", vinted: "groups", bi: "analytics", scout: "analytics", quick: "analytics", seller: "analytics", models: "analytics", product: "analytics", hub: "analytics", mydash: "analytics", site: "analytics" };
let scoutFrom = "hub";
function markTab(name) {
  if (["scout", "quick"].includes(name) && scoutFrom === "home") name = "home";
  const tab = name === "capture" ? (captureFrom === "groups" ? "groups" : captureFrom === "lager" ? "lager" : "home") : name in TAB_OF ? TAB_OF[name] : name;
  for (const b of document.querySelectorAll("#tabbar .tab")) b.classList.toggle("on", b.dataset.tab === tab);
}
function show(name) {
  if (name !== "capture") stopCamera();
  for (const v of views) $(`view-${v}`).hidden = v !== name;
  currentView = name;
  refreshScoutBadge();
  document.body.dataset.view = name;
  $("top-title").textContent = TITLES[name] ?? "Loppisskannern";
  // Tillbaka-pilen behövs bara under en flik (resultat, granskning, inställningar …).
  $("btn-back").hidden = TAB_ROOTS.includes(name) && !(name === "capture" && ["groups", "lager"].includes(captureFrom));
  markTab(name);
  $("btn-settings").hidden = true; // inställningarna nås från kugghjulet på Hem
  route(name);
  window.scrollTo(0, 0);
}

// Webbläsarens bakåtknapp och direktlänkar (#lager, #books …): varje vy får en
// historikpost. Bakåtpilen i appen ersätter posten i stället för att lägga till en.
let routing = false; // true medan en vy öppnas från adressen (popstate/start)
let replaceRoute = false;
function route(name) {
  if (routing || location.hash === `#${name}`) return;
  try {
    if (replaceRoute || !history.state) history.replaceState({ view: name }, "", `#${name}`);
    else history.pushState({ view: name }, "", `#${name}`);
  } catch {}
  replaceRoute = false;
}

// ---------- bilder ----------
let photos = []; // dataURL:er efter komprimering, första = huvudbild

// Bilder från telefonens bildbibliotek är 12–24 megapixel. De avkodas direkt i
// mindre storlek, så att minnet räcker även för 8 bilder i rad (annars kraschar
// Safari). Stöds det inte används <img> som förut.
async function decodeSmall(file, side) {
  // Små bilder (under ~1 MB) behöver inte krympas vid avkodningen.
  if ("createImageBitmap" in window && file.size > 1024 * 1024) {
    try {
      // Bredden räcker för både liggande och stående bilder; toJpeg krymper resten.
      const bitmap = await createImageBitmap(file, { resizeWidth: side, resizeQuality: "high", imageOrientation: "from-image" });
      return { source: bitmap, width: bitmap.width, height: bitmap.height, release: () => bitmap.close() };
    } catch {}
  }
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise((resolve, reject) => {
      const i = new Image();
      i.onload = () => resolve(i);
      i.onerror = () => reject(new Error("Kunde inte läsa bilden"));
      i.src = url;
    });
    // iOS roterar enligt EXIF när bilden ritas, så naturalWidth/Height stämmer.
    return { source: img, width: img.naturalWidth, height: img.naturalHeight, release: () => img.removeAttribute("src") };
  } finally {
    URL.revokeObjectURL(url);
  }
}

async function compress(file, profile = SCAN) {
  const { source, width, height, release } = await decodeSmall(file, profile.side);
  try {
    return toJpeg(source, width, height, profile);
  } finally {
    release();
  }
}

// Bild eller videobild → JPEG. Krymp kvalitet och storlek bara om bilden inte ryms
// inom profilens gräns (oftast räcker första försöket).
function toJpeg(source, width, height, profile = SCAN) {
  const canvas = document.createElement("canvas");
  let dataUrl = "";
  try {
    for (const [side, quality] of profile.steps) {
      const scale = Math.min(1, side / Math.max(width, height));
      canvas.width = Math.round(width * scale);
      canvas.height = Math.round(height * scale);
      canvas.getContext("2d").drawImage(source, 0, 0, canvas.width, canvas.height);
      dataUrl = canvas.toDataURL("image/jpeg", quality);
      if (dataUrl.length * 0.75 <= profile.maxBytes) break;
    }
  } finally {
    // Safari har ett tak för bildminne; en bortglömd canvas räknas tills den städas bort.
    canvas.width = 0;
    canvas.height = 0;
  }
  return dataUrl;
}

// Låter telefonen andas mellan tunga bilder (uppdaterar skärmen och städar minne).
const nextFrame = () => new Promise((r) => setTimeout(r, 30));

async function addPhoto(file, replaceMain) {
  $("btn-scan").disabled = true;
  $("scan-hint").textContent = "Förbereder bild…";
  let error = "";
  try {
    const url = await compress(file);
    if (replaceMain && photos.length) photos[0] = url;
    else photos.push(url);
  } catch (err) {
    error = err.message;
  }
  renderPhotos();
  // Visa felet efter renderPhotos, som annars skriver över det.
  if (error) $("scan-hint").textContent = `${error}`;
}

function renderPhotos() {
  const has = photos.length > 0;
  $("preview").hidden = !has;
  if (has) $("preview").src = photos[0];
  else $("preview").removeAttribute("src");
  $("camera-label").classList.toggle("has-photo", has);
  if (has) $("camera-text").textContent = "Tryck för att fota om huvudbilden";
  else $("camera-text").innerHTML = "Fota föremål";

  $("angles").hidden = !has;
  $("angle-list").replaceChildren(
    ...photos.slice(1).map((url, i) => {
      const wrap = Object.assign(document.createElement("div"), { className: "angle" });
      const img = Object.assign(document.createElement("img"), { src: url, alt: `Vinkel ${i + 2}` });
      const del = Object.assign(document.createElement("button"), { type: "button", textContent: "×", ariaLabel: "Ta bort" });
      del.addEventListener("click", () => {
        photos.splice(i + 1, 1);
        renderPhotos();
      });
      wrap.append(img, del);
      return wrap;
    }),
  );
  $("add-angle").hidden = photos.length >= MAX_PHOTOS;
  $("pick-gallery").hidden = photos.length >= MAX_PHOTOS;
  $("pick-gallery-text").textContent = has ? "Lägg till från bilder" : "Välj från bilder";
  $("add-angle-text").textContent = `+ Vinkel (${photos.length}/${MAX_PHOTOS})`;

  $("btn-scan").disabled = !has;
  const kb = photos.reduce((sum, p) => sum + p.length * 0.75, 0) / 1024;
  $("scan-hint").textContent = has ? `${photos.length} ${photos.length === 1 ? "bild" : "bilder"} · ${Math.round(kb)} kB` : "";
}

$("photo").addEventListener("change", async (e) => {
  const file = e.target.files?.[0];
  e.target.value = "";
  if (file) await addPhoto(file, true);
});

$("photo-more").addEventListener("change", async (e) => {
  const file = e.target.files?.[0];
  e.target.value = "";
  if (file) await addPhoto(file, false);
});

// Bilder som redan finns i telefonen; första blir huvudbild om ingen finns.
$("photo-gallery").addEventListener("change", async (e) => {
  const files = [...(e.target.files ?? [])].slice(0, MAX_PHOTOS - photos.length);
  e.target.value = "";
  for (const file of files) {
    await addPhoto(file, false);
    await nextFrame();
  }
});

function resetScan() {
  leaveHistoryCard();
  photos = [];
  $("buy-price").value = "";
  $("note").value = "";
  renderPhotos();
  show("scan");
}

// ---------- skanning ----------
let current = null; // { scan_id, result, image_url }

function setStatus(text, busy = true) {
  $("status").hidden = !text;
  $("status-text").textContent = text ?? "";
  $("status").querySelector(".spinner").hidden = !busy;
}

function resetCard(image = photos[0]) {
  $("card-img").src = image;
  $("r-name").textContent = "Identifierar…";
  $("r-sub").textContent = "";
  for (const id of ["r-price", "r-verdict-row", "r-article", "r-details", "r-sources-title", "r-debug", "btn-save"]) $(id).hidden = true;
  for (const id of ["r-reason", "r-evidence", "r-cost"]) $(id).textContent = "";
  $("r-flags").replaceChildren();
  $("r-sources").replaceChildren();
  $("r-details").replaceChildren();
  $("btn-save").textContent = "Spara till lager";
  $("btn-save").classList.remove("saved");
  $("btn-save").disabled = false;
}

function renderPrelim(item) {
  $("r-name").textContent = item.name || "Okänt föremål";
  $("r-sub").textContent = [item.brand, item.model, item.category].filter(Boolean).join(" · ");
}

const multiple = (m) => `${(Math.floor(m * 10 + 1e-9) / 10).toFixed(1).replace(".", ",")}×`;
const confText = { high: "hög", medium: "medel", low: "låg" };

// Prispanelen: utpris (lägsta till salu), budgräns (sålt median) och en
// prislinje med annonserna som prickar och det sålda spannet som grönt fält.
function renderPrice(r) {
  const p = r.price_sek;
  const e = r.economics;
  const fs = r.for_sale ?? { low: 0, high: 0, count: 0 };
  const listings = r.mode === "listings";
  const hasSold = !listings && p.comparables > 0 && e.bid_floor > 0;
  const asks = r.sources.filter((s) => !s.sold && s.price_sek > 0).map((s) => s.price_sek);

  $("r-price").hidden = false;
  $("r-list").textContent = e.list_price > 0 ? kr(e.list_price) : "–";
  $("r-floor-label").textContent = listings ? "Mittpris annonser" : hasSold ? "Bud ned till" : "Sålt (median)";
  $("r-floor").textContent = hasSold ? kr(e.bid_floor) : listings && p.median > 0 ? kr(p.median) : "–";
  $("r-floor").className = `floor ${hasSold ? "has" : listings && p.median > 0 ? "" : "none"}`;
  $("r-basis").textContent =
    e.list_basis === "lägsta Tradera/eBay"
      ? "Lägsta pris på Tradera/eBay just nu. Bud under det kan accepteras."
      : listings && e.list_basis === "lägsta till salu"
        ? "Lägsta pris till salu just nu (inga Tradera/eBay-annonser hittades)."
        : e.list_basis === "lägsta till salu"
      ? hasSold
        ? `Lägsta till salu just nu. Säljs oftast för ${kr(p.median)} – bud ned dit är rimliga.`
        : "Lägsta till salu just nu. Bud under det kan accepteras."
      : e.list_basis === "sålt median"
        ? "Inga annonser till salu just nu – priset bygger på sålda objekt."
        : e.list_price > 0
          ? "Inga annonser eller försäljningar hittades – priset är en uppskattning."
          : "Inget pris hittades.";

  // Skala för prislinjen, med lite luft på båda sidor.
  const values = [...asks, fs.low, fs.high, hasSold ? p.low : 0, hasSold ? p.high : 0, p.median].filter((v) => v > 0);
  const bar = $("r-bar");
  const labels = $("r-bar-labels");
  if (values.length < 2) {
    bar.hidden = true;
    labels.hidden = true;
  } else {
    bar.hidden = false;
    labels.hidden = false;
    const lo = Math.min(...values);
    const hi = Math.max(...values);
    const pad = (hi - lo) * 0.1 || hi * 0.1 || 1;
    const pos = (v) => `${(((v - lo + pad) / (hi - lo + 2 * pad)) * 100).toFixed(1)}%`;
    const span = (cls, left, width) => {
      const el = Object.assign(document.createElement("span"), { className: cls });
      el.style.left = left;
      if (width) el.style.width = width;
      return el;
    };
    const parts = [span("track", "0")];
    if (hasSold && p.low > 0 && p.high > 0) {
      parts.push(span("sold-range", pos(p.low), `calc(${pos(p.high)} - ${pos(p.low)})`));
    }
    if (fs.low > 0 && fs.high > fs.low) parts.push(span("ask-range", pos(fs.low), `calc(${pos(fs.high)} - ${pos(fs.low)})`));
    if (p.median > 0) parts.push(span(hasSold ? "median" : "estimate", pos(p.median)));
    for (const a of asks) parts.push(span("dot", pos(a)));
    if (e.list_basis.startsWith("lägsta")) parts.push(span("list-dot", pos(e.list_price)));
    bar.replaceChildren(...parts);

    const label = (html) => Object.assign(document.createElement("span"), { innerHTML: html });
    const range = fs.low && fs.high && fs.high !== fs.low ? `${kr(fs.low)}–${kr(fs.high)}` : kr(fs.low || fs.high);
    labels.replaceChildren(
      ...(hasSold
        ? [label(`<span class="sold">sålt ${kr(p.low)}–${kr(p.high)}</span>`), fs.count ? label(`<b>${range}</b> till salu`) : label("")]
        : [
            fs.low ? label(`<b>${kr(fs.low)}</b> lägst`) : label(""),
            p.median > 0 ? label(`<span class="est">${listings ? "mittpris" : "uppskattat"} ${kr(p.median)}</span>`) : label(""),
            fs.high && fs.high !== fs.low ? label(`<b>${kr(fs.high)}</b> högst`) : label(""),
          ]),
    );
  }
  const perSite = {};
  for (const s of r.sources.filter((x) => !x.sold)) perSite[s.platform] = (perSite[s.platform] ?? 0) + 1;
  const where = Object.entries(perSite).map(([k, n]) => `${k} ${n}`).join(" · ");
  $("r-counts").textContent = listings
    ? `${fs.count} annonser till salu${where ? `: ${where}` : ""}`
    : `${fs.count} annonser till salu${where ? ` (${where})` : ""} · ${p.comparables} sålda`;
  $("r-nosold").textContent = listings
    ? "Priset bygger på annonser till salu just nu – inte på sålda priser."
    : "Inga bekräftade försäljningar – priset följer marknaden just nu.";
  $("r-nosold").hidden = hasSold;
  $("r-retail").hidden = !r.retail;
  if (r.retail) {
    const span = r.retail.low === r.retail.high ? kr(r.retail.low) : `${kr(r.retail.low)}–${kr(r.retail.high)}`;
    $("r-retail").textContent = `Nypris i butik: ${span} (${r.retail.count} butiker) – räknas inte som begagnatpris.`;
  }

  renderDecision(r.decision);
}

// Beslutet kommer färdigt från servern (lib/decision.js) – appen visar det bara.
function renderDecision(d) {
  $("r-verdict-row").hidden = false;
  $("r-verdict-row").className = `decision ${d.color}`;
  $("r-verdict").textContent = d.verdict;
  $("r-net").textContent = d.known
    ? `${d.profit > 0 ? "Vinst" : "Förlust"} ${kr(Math.abs(d.profit))} · ${multiple(d.multiple)}`
    : d.max_buy.yellow > 0
      ? `Grön upp till ${kr(d.max_buy.green)} · vinst upp till ${kr(d.max_buy.yellow)}`
      : "Ingen marginal efter avgift och frakt";
  const tags = [];
  if (d.uncertain) tags.push(d.capped ? "Osäkert pris – sänkt från grön" : "Osäkert pris");
  if (d.small) tags.push("Bulkaffär – räkna på hela lotten");
  $("r-tags").replaceChildren(...tags.map((t) => Object.assign(document.createElement("span"), { className: "tag", textContent: t })));
}

function renderResult(data, { track = true } = {}) {
  const r = data.result;
  const p = r.price_sek;
  renderPrelim(r.item);
  if (r.item.condition) $("r-sub").textContent += (r.item.age ? ` · ${r.item.age}` : "") + ` · ${r.item.condition}`;
  if (r.article) {
    $("r-article").hidden = false;
    $("r-article").textContent = `Modellnummer ${r.article.number} · ${r.article.source}${r.article.verified ? "" : " (obekräftat)"}`;
  }

  renderPrice(r);
  $("r-reason").textContent = r.reason;
  $("r-reason").title = r.reason_source === "ai" ? "Motivering av Gemini utifrån beslutet" : "Regelstyrd motivering";
  $("r-evidence").textContent = [r.note && `Din info: ${r.note}`, r.evidence && `Identifiering: ${r.evidence}`]
    .filter(Boolean)
    .join(" · ");

  // "Inga sålda" visas redan i prispanelen.
  $("r-flags").replaceChildren(
    ...r.flags
      .filter((f) => !f.startsWith("Inga sålda jämförelser"))
      .map((f) => Object.assign(document.createElement("li"), { textContent: f })),
  );

  const e = r.economics;
  const rows = [
    ["Jämförelser", `${p.comparables} sålda · säkerhet ${confText[p.confidence]}`],
    ["Identifiering", `säkerhet ${confText[r.item.confidence_id]}`],
  ];
  if (r.gemini?.name) {
    rows.push(["Google (Gemini)", [r.gemini.name, r.gemini.article_number].filter(Boolean).join(" · ")]);
  }
  const others = (r.candidates ?? []).filter((c) => c.name && c.name !== r.item.name);
  if (others.length) {
    rows.push(["Andra kandidater", others.map((c) => [c.name, c.article_number].filter(Boolean).join(" ")).join("; ")]);
  }
  if (p.international.median > 0) {
    rows.push(["Internationellt (eBay)", `${kr(p.international.median)} (${kr(p.international.low)}–${kr(p.international.high)})`]);
  }
  rows.push(
    ["Bästa plattform", r.best_platform],
    ["Utpris", kr(e.list_price)],
    ["Avgift", `−${kr(e.fees)}`],
    ["Frakt", `−${kr(e.shipping)}`],
    ["Netto före inköp", kr(e.net_before_buy ?? e.net_profit + e.buy_price)],
  );
  if (e.buy_price > 0) rows.push(["Inköpspris", `−${kr(e.buy_price)}`], ["Vinst", kr(e.net_profit)]);
  if (r.decision?.known && r.decision.pay_max > 0) rows.push(["Betala inte mer än", kr(r.decision.pay_max)]);
  $("r-details").replaceChildren(
    ...rows.flatMap(([k, v]) => [
      Object.assign(document.createElement("dt"), { textContent: k }),
      Object.assign(document.createElement("dd"), { textContent: v }),
    ]),
  );
  $("r-details").hidden = false;

  $("r-sources-title").hidden = r.sources.length === 0 && !r.search_urls?.length;
  $("r-sources").replaceChildren(
    ...[...r.sources].sort((a, b) => Number(b.sold) - Number(a.sold)).map((s) => {
      const li = document.createElement("li");
      const a = Object.assign(document.createElement("a"), { href: s.url, target: "_blank", rel: "noopener" });
      const title = document.createElement("span");
      title.append(Object.assign(document.createElement("span"), { className: "tag", textContent: s.platform }), s.title || s.url);
      const price = document.createElement("span");
      price.textContent = (s.price_sek ? kr(s.price_sek) : "") + (s.sold ? "" : s.price_type === "bud" ? ` · bud${s.bids ? ` (${s.bids})` : ""}` : " · till salu") + (s.price_type === "såld" ? " · såld" : "");
      a.append(title, price);
      li.append(a);
      return li;
    }),
    // Geminis Google-källor för identifieringen och (om Gemini sökte priset) prissökningen.
    ...[...(r.gemini?.sources ?? []).slice(0, 3), ...(r.price_google_sources ?? []).slice(0, 3)].map((g) => {
      const li = document.createElement("li");
      const a = Object.assign(document.createElement("a"), { href: g.url, target: "_blank", rel: "noopener", className: "search-link" });
      a.append(Object.assign(document.createElement("span"), { textContent: g.title || "Google-källa" }));
      li.append(a);
      return li;
    }),
    // Söksidorna, så att du själv kan kontrollera på Tradera/eBay.
    ...(r.search_urls ?? []).map((u) => {
      const li = document.createElement("li");
      const a = Object.assign(document.createElement("a"), { href: u.url, target: "_blank", rel: "noopener", className: "search-link" });
      a.append(Object.assign(document.createElement("span"), { textContent: u.label }));
      li.append(a);
      return li;
    }),
  );

  const secs = (data.duration_ms / 1000).toFixed(1);
  const sek = (n) => `${n.toFixed(2).replace(".", ",")} kr`;
  const short = (m) => {
    if (m === "serpapi-google-lens" || m === "tradera-api") return "";
    const flash = m?.match(/gemini-([\d.]+)-flash/);
    if (flash) return `Flash ${flash[1]}`;
    return (m?.match(/opus|sonnet|haiku/i)?.[0] ?? "").replace(/^./, (c) => c.toUpperCase());
  };
  const parts = data.cost.steps
    .map((st) => `${st.step}${short(st.model) ? ` (${short(st.model)})` : ""} ${sek(st.sek)}`)
    .join(" · ");
  $("r-cost").textContent =
    `Kostnad ${sek(data.cost.sek)} (${parts}) · ${data.cost.web_fetches ?? 0} sidor lästa · ${data.cost.web_searches} sökningar · ${data.images} bild${data.images === 1 ? "" : "er"} · ${secs} s`;
  $("btn-save").hidden = false;
  $("r-debug").hidden = !r.debug;
  $("r-debug").open = false;
  $("r-debug-pre").textContent = r.debug ? JSON.stringify(r.debug, null, 2) : "";
  if (track) trackCost(data.cost.sek);
}

function trackCost(sek) {
  const month = new Date().toISOString().slice(0, 7);
  const c = store.get("costs", {});
  c[month] = { sek: (c[month]?.sek ?? 0) + sek, scans: (c[month]?.scans ?? 0) + 1 };
  store.set("costs", c);
}

async function readNdjson(res, onMessage) {
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buf = "";
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += decoder.decode(value, { stream: true });
    let nl;
    while ((nl = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      if (line) onMessage(JSON.parse(line));
    }
  }
  if (buf.trim()) onMessage(JSON.parse(buf));
}

$("btn-scan").addEventListener("click", async () => {
  if (!photos.length) return;
  if (!getToken()) {
    openSettings("Ange lösenordet först.");
    return;
  }
  leaveHistoryCard();
  resetCard();
  show("result");
  setStatus("Skickar…");
  current = null;
  let gotResult = false;
  const buyPrice = Number($("buy-price").value) || 0;
  const note = $("note").value.trim();
  // Miniatyren till historiken görs medan servern arbetar.
  const thumb = thumbnail(photos[0]).catch(() => "");

  try {
    const res = await apiFetch("/api/scan", {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-app-token": getToken() },
      body: JSON.stringify({
        images: photos,
        buyPrice,
        note,
        settings: getSettings(),
      }),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(err.error || `Fel ${res.status}`);
    }
    await readNdjson(res, (msg) => {
      if (msg.type === "status") setStatus(msg.text);
      else if (msg.type === "prelim") {
        renderPrelim(msg.item);
        setStatus("Identifierad – söker sålda priser…");
      } else if (msg.type === "result") {
        gotResult = true;
        current = { scan_id: msg.scan_id, result: msg.result, image_url: "" };
        renderResult(msg);
        setStatus("Sparar i Sheet…");
        saveToHistory(msg, { buyPrice, note, thumb });
      } else if (msg.type === "logged") {
        if (current) {
          current.image_url = msg.image_url;
          if (msg.image_url) historyUpdate(current.scan_id, { image_url: msg.image_url });
        }
        setStatus(msg.ok ? "" : `Kunde inte logga i Sheet: ${msg.error ?? "okänt fel"}`, false);
      } else if (msg.type === "error") throw new Error(msg.error);
    });
    if (!gotResult) throw new Error("Svaret avbröts – försök igen.");
  } catch (err) {
    setStatus(gotResult ? `Loggning: ${err.message}` : `${err.message}`, false);
    if (!gotResult) $("r-name").textContent = "Skanningen misslyckades";
  }
});

$("btn-save").addEventListener("click", async () => {
  if (!current) return;
  const btn = $("btn-save");
  btn.disabled = true;
  btn.textContent = "Sparar…";
  try {
    const res = await apiFetch("/api/save", {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-app-token": getToken() },
      body: JSON.stringify(current),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.ok) throw new Error(felText(data.error) || `Fel ${res.status}`);
    btn.textContent = "✓ Sparad i lager";
    btn.classList.add("saved");
    historyUpdate(current.scan_id, { saved: true });
  } catch (err) {
    btn.disabled = false;
    btn.textContent = "Spara till lager";
    setStatus(`Kunde inte spara: ${err.message}`, false);
  }
});

$("btn-new").addEventListener("click", resetScan);

// ---------- historik ----------
// Varje skanning sparas i telefonen. Misslyckas lagringen märks det bara i
// historiken – skanningen och Sheet-loggningen påverkas inte.
async function saveToHistory(data, { buyPrice, note, thumb }) {
  try {
    await putScan({ id: data.scan_id, ts: Date.now(), buyPrice, note, thumb: await thumb, image_url: "", saved: false, data });
    askPersistent();
  } catch (err) {
    console.warn("Historiken kunde inte sparas:", err);
  }
}

function historyUpdate(id, fields) {
  updateScan(id, fields).catch((err) => console.warn("Historiken kunde inte uppdateras:", err));
}

const historyFilter = { color: "", saved: "", q: "" };
let historyIds = []; // id:n i den filtrerade listan, i visningsordning
let historyIndex = -1; // >= 0 när ett historikkort visas

const when = (ts) =>
  new Date(ts).toLocaleString("sv-SE", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });

function pillFor(d) {
  const pill = document.createElement("span");
  pill.className = `pill ${d?.color ?? "none"}`;
  pill.textContent = !d ? "–" : d.known || d.color === "red" ? d.verdict : `Max ${kr(d.pay_max)}`;
  return pill;
}

async function renderHistory() {
  let list = [];
  try {
    list = await allScans();
  } catch (err) {
    $("h-list").replaceChildren();
    $("h-empty").hidden = false;
    $("h-empty").textContent = `${err.message}`;
    return;
  }
  const shown = filterScans(list, historyFilter);
  historyIds = shown.map((rec) => rec.id);
  $("h-count").textContent = shown.length === list.length ? `${list.length} skanningar` : `${shown.length} av ${list.length}`;
  $("h-empty").hidden = shown.length > 0;
  $("h-empty").textContent = list.length ? "Inget matchar filtret." : "Inga skanningar ännu. De sparas här i telefonen när du skannar.";
  $("h-list").replaceChildren(
    ...shown.map((rec, i) => {
      const r = rec.data.result;
      const li = document.createElement("li");
      const row = Object.assign(document.createElement("button"), { type: "button", className: "hist-row" });
      const img = Object.assign(document.createElement("img"), { src: rec.thumb || "", alt: "" });
      const info = Object.assign(document.createElement("div"), { className: "info" });
      const number = r.article?.number ? `${r.article.number}${r.article.verified ? "" : "?"}` : "";
      info.append(
        Object.assign(document.createElement("div"), { className: "name", textContent: r.item?.name || "Okänt föremål" }),
        Object.assign(document.createElement("div"), {
          className: "line",
          textContent: [rec.saved ? "✓ lager" : "", number, r.economics?.list_price > 0 ? `Lägg ut för ${kr(r.economics.list_price)}` : ""]
            .filter(Boolean)
            .join(" · "),
        }),
      );
      const side = Object.assign(document.createElement("div"), { className: "side" });
      side.append(pillFor(r.decision), Object.assign(document.createElement("span"), { className: "muted", textContent: when(rec.ts) }));
      row.append(img, info, side);
      row.addEventListener("click", () => openHistoryCard(i));
      li.append(row);
      return li;
    }),
  );
}

function openHistory() {
  leaveHistoryCard();
  show("history");
  renderHistory();
}

// Visar ett sparat kort precis som det såg ut, med bläddring inom filtret.
async function openHistoryCard(index) {
  const id = historyIds[index];
  const rec = id && (await getScan(id).catch(() => null));
  if (!rec) return renderHistory();
  historyIndex = index;
  resetCard(rec.thumb || "");
  renderResult(rec.data, { track: false });
  setStatus("");
  current = { scan_id: rec.id, result: rec.data.result, image_url: rec.image_url ?? "" };
  if (rec.saved) {
    $("btn-save").textContent = "✓ Sparad i lager";
    $("btn-save").classList.add("saved");
    $("btn-save").disabled = true;
  }
  $("r-meta").hidden = false;
  $("r-meta").textContent = [when(rec.ts), rec.buyPrice > 0 ? `inköp ${kr(rec.buyPrice)}` : "inget inköpspris"].join(" · ");
  $("hist-nav").hidden = false;
  $("h-pos").textContent = `${index + 1} av ${historyIds.length}`;
  $("h-prev").disabled = index <= 0;
  $("h-next").disabled = index >= historyIds.length - 1;
  $("btn-delete").hidden = false;
  show("result");
}

function leaveHistoryCard() {
  historyIndex = -1;
  for (const id of ["hist-nav", "r-meta", "btn-delete"]) $(id).hidden = true;
}

function stepHistory(delta) {
  const next = historyIndex + delta;
  if (historyIndex >= 0 && next >= 0 && next < historyIds.length) openHistoryCard(next);
}

$("h-prev").addEventListener("click", () => stepHistory(-1));
$("h-next").addEventListener("click", () => stepHistory(1));

$("h-search").addEventListener("input", (e) => {
  historyFilter.q = e.target.value;
  renderHistory();
});
for (const [group, key] of [["h-colors", "color"], ["h-saved", "saved"]]) {
  $(group).addEventListener("click", (e) => {
    const chip = e.target.closest(".chip");
    if (!chip) return;
    for (const c of $(group).querySelectorAll(".chip")) c.classList.toggle("on", c === chip);
    historyFilter[key] = chip.dataset[key];
    renderHistory();
  });
}

$("btn-delete").addEventListener("click", async () => {
  if (historyIndex < 0 || !confirm("Ta bort skanningen från historiken? (Raden i Sheet finns kvar.)")) return;
  const index = historyIndex;
  await deleteScan(historyIds[index]).catch(() => {});
  historyIds.splice(index, 1);
  if (historyIds.length) openHistoryCard(Math.min(index, historyIds.length - 1));
  else openHistory();
});

// Svep åt sidan på kortet för att bläddra.
let touch = null;
$("card").addEventListener("touchstart", (e) => {
  const t = e.touches[0];
  touch = { x: t.clientX, y: t.clientY };
}, { passive: true });
$("card").addEventListener("touchend", (e) => {
  if (!touch || historyIndex < 0) return;
  const t = e.changedTouches[0];
  const dx = t.clientX - touch.x;
  const dy = t.clientY - touch.y;
  touch = null;
  if (Math.abs(dx) > 60 && Math.abs(dx) > Math.abs(dy) * 1.5) stepHistory(dx < 0 ? 1 : -1);
}, { passive: true });

$("btn-copy-debug").addEventListener("click", async () => {
  try {
    await navigator.clipboard.writeText($("r-debug-pre").textContent);
    $("btn-copy-debug").textContent = "✓ Kopierat";
  } catch {
    $("btn-copy-debug").textContent = "Markera texten och kopiera";
  }
});

// ---------- annonsläge: fota (max 8 bilder per annons, AI:n tittar på högst 3) ----------
const GROUP_PHOTOS = 8;
let groupPhotos = []; // första = huvudbild
let editingGroup = null; // gruppen som redigeras från listan, annars null (ny annons)
let stream = null;

async function startCamera() {
  const msg = $("c-cam-msg");
  if (stream) return;
  if (!navigator.mediaDevices?.getUserMedia) {
    msg.hidden = false;
    msg.textContent = "Kameran i appen stöds inte här – använd Kamera eller Album nedan.";
    return;
  }
  try {
    stream = await navigator.mediaDevices.getUserMedia({
      // Så hög upplösning som kameran ger i 4:3 (iPhone ger oftast 1920 × 1440 eller mer).
      video: { facingMode: { ideal: "environment" }, width: { ideal: 4032 }, height: { ideal: 3024 }, aspectRatio: { ideal: 4 / 3 } },
      audio: false,
    });
    // Vyn kan ha lämnats medan telefonen frågade om lov.
    if ($("view-capture").hidden) return stopCamera();
    $("c-video").srcObject = stream;
    msg.hidden = true;
  } catch (err) {
    stream = null;
    msg.hidden = false;
    msg.textContent = `Kameran gick inte att starta (${err.name === "NotAllowedError" ? "ingen behörighet" : err.message}) – använd Kamera eller Album nedan.`;
  }
}

function stopCamera() {
  if (!stream) return;
  for (const track of stream.getTracks()) track.stop();
  stream = null;
  $("c-video").srcObject = null;
}

// Fotovyn: kameran, en rad med miniatyrer och Nästa bredvid avtryckaren – allt
// i första vyn. En miniatyr tas bort med två tryck (första visar ×).
let newPhotoIndex = -1; // senast tillagda bilden poppar in i raden
async function renderCapture() {
  const n = groupPhotos.length;
  $("c-photos").replaceChildren(
    ...Array.from({ length: GROUP_PHOTOS }, (_, i) => {
      const slot = Object.assign(document.createElement("div"), { className: `c-slot${i === 0 ? " main" : ""}` });
      if (i < n) {
        slot.append(Object.assign(document.createElement("img"), { src: groupPhotos[i], alt: i === 0 ? "Huvudbild" : `Bild ${i + 1}` }));
        if (i === 0) slot.append(Object.assign(document.createElement("span"), { className: "star", textContent: "★" }));
        slot.append(Object.assign(document.createElement("span"), { className: "x", textContent: "×" }));
        if (i === newPhotoIndex) slot.classList.add("pop");
        slot.setAttribute("role", "button");
        slot.ariaLabel = `Ta bort bild ${i + 1}`;
        slot.addEventListener("click", () => {
          if (!slot.classList.contains("armed")) {
            for (const o of $("c-photos").querySelectorAll(".armed")) o.classList.remove("armed");
            slot.classList.add("armed");
            setTimeout(() => slot.classList.remove("armed"), 3000);
            return;
          }
          groupPhotos.splice(i, 1);
          newPhotoIndex = -1;
          renderCapture();
        });
      } else {
        slot.textContent = i === 0 ? "★" : String(i + 1);
      }
      return slot;
    }),
  );
  newPhotoIndex = -1;
  const full = n >= GROUP_PHOTOS;
  $("c-shutter").disabled = full;
  $("c-next").disabled = n === 0;
  $("c-next").textContent = editingGroup ? "Spara ✓" : captureFor?.box ? "Spara och ta nästa →" : "Nästa →";
  $("c-title").hidden = !editingGroup;
  const count = (await allGroups().catch(() => [])).length;
  const number = editingGroup ? editingGroup.number : count + 1;
  $("c-count").textContent = `Annons ${number} · ${n}/${GROUP_PHOTOS}`;
  $("c-list").textContent = count ? `Visa lista (${count})` : "Visa lista";
}

function addGroupPhoto(dataUrl, { camera = false } = {}) {
  if (groupPhotos.length >= GROUP_PHOTOS) return;
  groupPhotos.push(dataUrl);
  newPhotoIndex = groupPhotos.length - 1;
  $("c-hint").textContent = "";
  renderCapture();
  photoFeedback(dataUrl, camera);
}

// Synlig bekräftelse på varje bild: blixt i sökaren, bilden flyger ner till sin
// plats i raden och räknaren hoppar till.
const reducedMotion = () => matchMedia("(prefers-reduced-motion: reduce)").matches;
function restartAnimation(el, cls) {
  el.classList.remove(cls);
  void el.offsetWidth;
  el.classList.add(cls);
}
function photoFeedback(dataUrl, camera) {
  restartAnimation($("c-count"), "bump");
  navigator.vibrate?.(12);
  if (!camera) return;
  restartAnimation($("c-flash"), "on");
  restartAnimation($("c-shutter"), "snap");
  const slot = $("c-photos").children[groupPhotos.length - 1];
  if (!slot || reducedMotion()) return;
  const from = document.querySelector("#view-capture .cam").getBoundingClientRect();
  const to = slot.getBoundingClientRect();
  const img = Object.assign(document.createElement("img"), { src: dataUrl, className: "c-fly", alt: "" });
  Object.assign(img.style, { left: `${from.left}px`, top: `${from.top}px`, width: `${from.width}px`, height: `${from.height}px` });
  document.body.append(img);
  const s = to.width / from.width;
  img
    .animate(
      [{ transform: "none", opacity: 1 }, { transform: `translate(${to.left - from.left}px, ${to.top - from.top}px) scale(${s})`, opacity: 0.6 }],
      { duration: 380, easing: "cubic-bezier(.3,.7,.4,1)" },
    )
    .finished.finally(() => img.remove());
}

// Kort kvitto i sökaren när en annons sparats.
let toastTimer = 0;
function captureToast(text) {
  const t = $("c-toast");
  t.textContent = text;
  t.hidden = false;
  restartAnimation(t, "show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (t.hidden = true), 2000);
}

let captureFrom = "home"; // vart tillbaka-pilen leder från fotovyn
// Annons för ett exemplar som redan finns i lagret (Lager → Skapa annons): annonsen bär
// lager-ID:t, så att importen kopplar den till samma exemplar i stället för att skapa ett nytt.
let captureFor = null; // { item_id, purchase_id, box } – box: fotopass i en låda (Lager → Foto)

async function openCapture(group = null, from = currentView === "groups" ? "groups" : "home") {
  captureFrom = from;
  editingGroup = group;
  if (group) captureFor = null;
  groupPhotos = group ? [...group.photos] : [];
  // En identifierad ryttare följer med från lagret och står i anteckningen som AI:n läser.
  const who = captureFor?.person_name ?? null;
  $("c-note").value = group?.note ?? (who ? `${captureFor.category === "manniska" ? "Figuren" : "Ryttaren"} heter ${who}` : "");
  $("c-hint").textContent = captureFor ? `${captureFor.item_id}${who ? ` · ${who}` : ""}${captureFor.box ? ` · låda ${captureFor.box}` : ""} – bilderna kopplas till exemplaret i lagret.${captureFor.vinted ? " Läggs i Vinted-kön." : ""}` : "";
  renderPurchasePicker(group ? group.purchase_id ?? "" : captureFor?.purchase_id ?? null);
  show("capture");
  renderCapture();
  startCamera();
}

$("c-shutter").addEventListener("click", () => {
  const video = $("c-video");
  if (!stream || !video.videoWidth) {
    $("c-hint").textContent = "Kameran är inte igång än – vänta en sekund eller använd Kamera.";
    return;
  }
  addGroupPhoto(toJpeg(video, video.videoWidth, video.videoHeight, LISTING), { camera: true });
});

for (const id of ["c-gallery", "c-native"]) {
  $(id).addEventListener("change", async (e) => {
    const files = [...(e.target.files ?? [])].slice(0, GROUP_PHOTOS - groupPhotos.length);
    e.target.value = "";
    $("c-next").disabled = true;
    for (const [i, file] of files.entries()) {
      $("c-hint").textContent = files.length > 1 ? `Förbereder bild ${i + 1} av ${files.length}…` : "Förbereder bild…";
      try {
        addGroupPhoto(await compress(file, LISTING));
      } catch (err) {
        $("c-hint").textContent = `${err.message}`;
      }
      await nextFrame();
    }
    if ($("c-hint").textContent.startsWith("Förbereder")) $("c-hint").textContent = "";
    renderCapture();
  });
}

// Nästa: bilderna och anteckningen blir en annons, och nästa börjar tomt.
// ---------- Tillbehör: snabbannons utan AI ----------
// Sadlar, täcken och annat smått: ingen Lens/Gemini (ger inget för tillbehör),
// rubrik och text från en mall, och annonsen blir Klar direkt.
const ACCESSORIES = {
  saddle: { label: "Sadel & träns", title: "Schleich sadel och träns", price: 69 },
  pony: { label: "Ponnysadel & träns", title: "Schleich ponnysadel och träns", price: 69 },
  western: { label: "Westernsadel & träns", title: "Schleich westernsadel och träns", price: 69 },
  blanket: { label: "Hästtäcke", title: "Schleich hästtäcke", price: 29 },
  halter: { label: "Grimma", title: "Schleich grimma", price: 25 },
  other: { label: "Annat tillbehör", title: "Schleich tillbehör", price: 39 },
};
// Reservdel: appen jämför fotot med bilderna ur byggbeskrivningarna (ingen AI-kostnad)
// och föreslår de fem närmaste delarna. Du väljer rätt del när du granskar.
const CAPTURE_KINDS = ["figure", "accessory", "part"];
let captureKind = CAPTURE_KINDS.includes(store.get("capture_kind", "figure")) ? store.get("capture_kind", "figure") : "figure";

function accessoryListing({ type, color = "", price }, note = "") {
  const a = ACCESSORIES[type] ?? ACCESSORIES.other;
  const title = `${a.title}${color ? ` – ${color}` : ""}`.slice(0, 80);
  const extra = String(note ?? "").trim();
  const description = [`${title}, lekt men i bra skick enligt bild. Passar Schleich-hästar.${extra ? ` ${extra}` : ""}`, getSettings().listing?.closing ?? ""].filter(Boolean).join("\n\n");
  return { title, description, price: Number(price) || a.price, channel: "Tradera" };
}

function renderCaptureKind() {
  for (const b of document.querySelectorAll("#c-kind .chip")) b.classList.toggle("on", b.dataset.kind === captureKind);
  $("c-acc").hidden = captureKind !== "accessory";
  $("c-part-info").hidden = captureKind !== "part";
  if (captureKind === "accessory") renderAccPreview();
}
function renderAccPreview() {
  const l = accessoryListing({ type: $("c-acc-type").value, color: $("c-acc-color").value.trim(), price: $("c-acc-price").value });
  $("c-acc-preview").textContent = `Rubrik: ${l.title} · ${l.price} kr · ingen AI – klar direkt`;
}
$("c-acc-type").replaceChildren(...Object.entries(ACCESSORIES).map(([k, a]) => Object.assign(document.createElement("option"), { value: k, textContent: a.label })));
$("c-acc-type").value = store.get("acc_type", "saddle");
$("c-acc-price").value = ACCESSORIES[$("c-acc-type").value]?.price ?? 69;
$("c-acc-type").addEventListener("change", () => {
  store.set("acc_type", $("c-acc-type").value);
  $("c-acc-price").value = ACCESSORIES[$("c-acc-type").value]?.price ?? 39;
  renderAccPreview();
});
for (const id of ["c-acc-color", "c-acc-price"]) $(id).addEventListener("input", renderAccPreview);
for (const b of document.querySelectorAll("#c-kind .chip")) {
  b.addEventListener("click", () => {
    captureKind = CAPTURE_KINDS.includes(b.dataset.kind) ? b.dataset.kind : "figure";
    store.set("capture_kind", captureKind);
    renderCaptureKind();
  });
}
renderCaptureKind();

$("c-next").addEventListener("click", async () => {
  if (!groupPhotos.length) return;
  // version ökar vid varje ändring, så att en ändrad annons laddas upp på nytt.
  const purchase_id = $("c-purchase").value === "" ? null : Number($("c-purchase").value);
  const group = editingGroup
    ? { ...editingGroup, photos: groupPhotos, note: $("c-note").value.trim(), purchase_id, upload: "ny", version: (editingGroup.version ?? 0) + 1 }
    : {
        id: `G${Date.now()}`, ts: Date.now(), photos: groupPhotos, note: $("c-note").value.trim(), purchase_id, selected: true, upload: "ny", version: 1,
        ...(captureFor ? { inv_item: captureFor.item_id } : {}),
        ...(captureFor?.person_id ? { person: { id: captureFor.person_id, name: captureFor.person_name } } : {}),
        ...(captureFor?.vinted ? { vinted: true } : {}),
        // Tillbehör och reservdelar kostar ingen AI – skickas alltid direkt.
        ...(captureKind === "accessory"
          ? { send: true, accessory: { type: $("c-acc-type").value, color: $("c-acc-color").value.trim(), price: Number($("c-acc-price").value) || undefined } }
          : captureKind === "part"
            ? { send: true, part: true }
            : autoSend() ? { send: true } : {}),
      };
  delete group.number;
  try {
    await putGroup(group);
    askPersistent();
    // Ett utkast som inte skickas direkt kan återupptas från Hem.
    if (!group.send && !group.inv_item) setResume({ kind: "draft", id: group.id });
  } catch (err) {
    $("c-hint").textContent = `Kunde inte spara: ${err.message}`;
    return;
  }
  runUploads();
  if (editingGroup) return openGroups();
  groupPhotos = [];
  // Fotopass i en låda: bilderna är sparade i telefonen och kopplade till lager-ID:t;
  // tillbaka till lådan och nästa exemplar (uppladdningen fortsätter i bakgrunden).
  const box = captureFor?.box;
  captureFor = null; // nästa annons gäller inget särskilt exemplar
  if (box) {
    $("c-note").value = "";
    return openLager("photo", { box });
  }
  $("c-note").value = "";
  $("c-acc-color").value = "";
  if (captureKind === "accessory") renderAccPreview();
  const saved = (await allGroups().catch(() => [])).length;
  await renderCapture();
  $("c-hint").textContent = "";
  captureToast(
    captureKind === "accessory" ? `✓ Tillbehör ${saved} klart att granska`
      : captureKind === "part" ? `✓ Reservdel ${saved} skickad – välj rätt del när du granskar`
        : autoSend() ? `✓ Annons ${saved} skickad till AI` : `✓ Annons ${saved} sparad`,
  );
});

// Skicka till AI direkt vid "Nästa annons" (på från början): annonsen laddas upp
// och berikas medan du fotar nästa.
function autoSend() {
  return store.get("auto_send", true) !== false;
}
$("s-auto-send").checked = autoSend();
$("s-ads-db").checked = adsDb();
$("s-ads-db").addEventListener("change", () => {
  store.set("ads_db", $("s-ads-db").checked);
  sentLoaded = false;
  $("s-ads-db-status").textContent = $("s-ads-db").checked ? "✓ Nya annonser sparas i databasen och bilderna i Cloudflare." : "Annonserna sparas i Google Sheet och Drive som förut.";
});
async function renderAdsStorage() {
  try {
    const s = await listingsApi({ action: "storage" });
    const gb = (b) => (b / 1024 ** 3).toFixed(2).replace(".", ",");
    const run = s.import_run;
    $("s-ads-db-status").textContent =
      `Bildlagring: ${gb(s.r2?.bytes ?? 0)} GB av ${gb(s.max_bytes)} GB · ${s.r2?.objects ?? 0} bilder · ${s.puts_today} uppladdade i dag (gräns ${s.daily_puts}).` +
      (run ? ` Kopiering: ${run.status} – ${run.summary ?? ""}.` : "");
  } catch {
    /* databasen svarar inte – lämna texten */
  }
}
$("s-ads-import").addEventListener("click", async () => {
  $("s-ads-db-status").textContent = "Kopierar… (fortsätter i bakgrunden, se Drift → Körningar)";
  try {
    const r = await listingsApi({ action: "ads_import" });
    $("s-ads-db-status").textContent = `Kopieringen är igång: ${r.state.offset} av ${r.total} annonser hittills. Fortsätter i bakgrunden – du kan stänga appen.`;
  } catch (err) {
    $("s-ads-db-status").textContent = `${err.message}`;
  }
});
$("s-auto-send").addEventListener("change", () => store.set("auto_send", $("s-auto-send").checked));

$("c-list").addEventListener("click", () => {
  // Påbörjade bilder sparas inte automatiskt: fråga hellre än att tappa dem.
  if (groupPhotos.length && !editingGroup && !confirm("Bilderna för den här annonsen är inte sparade. Lämna ändå?")) return;
  openGroups();
});

// ---------- annonsläge: lista ----------
// Annonser i fyra steg: att skicka → att granska → klara (godkända) → exporterade.
// Fliken öppnas där det finns något att göra, om du inte valt själv.
let groupPanel = null;
function showGroupPanel(panel) {
  if (panel === "vinted") return openVintedView();
  groupPanel = panel;
  for (const b of document.querySelectorAll("#g-tabs .chip")) b.classList.toggle("on", b.dataset.panel === panel);
  for (const id of ["send", "review", "ready", "exported"]) $(`g-panel-${id}`).hidden = id !== panel;
  if (panel === "exported") renderExportFiles();
}
for (const b of document.querySelectorAll("#g-tabs .chip")) b.addEventListener("click", () => showGroupPanel(b.dataset.panel));

function groupCounts(unsent) {
  const by = (fn) => sentListings.filter(fn).length;
  return {
    send: unsent,
    review: by((l) => ["Väntar", "Bearbetas", "Klar", "Fel"].includes(l.status)),
    ready: by((l) => l.status === "Godkänd"),
    exported: by((l) => l.status === "Exporterad"),
  };
}
let sentLoaded = false; // fliken väljs först när de skickade annonserna hämtats
async function renderGroupTabs() {
  const unsent = (await allGroups().catch(() => [])).length;
  const n = groupCounts(unsent);
  for (const [k, v] of Object.entries(n)) $(`g-n-${k}`).textContent = v || "";
  if (!groupPanel && (sentLoaded || unsent)) showGroupPanel(n.send ? "send" : n.review ? "review" : n.ready ? "ready" : "send");
}

async function openGroups(panel = groupPanel) {
  editingGroup = null;
  groupPanel = panel;
  show("groups");
  if (panel) showGroupPanel(panel);
  else {
    showGroupPanel("send");
    groupPanel = null; // hamnar där det finns något att göra när antalen är hämtade
  }
  refreshVintedCount();
  await renderGroups();
  await renderSent();
}

async function renderGroups() {
  let groups = [];
  try {
    groups = await allGroups();
  } catch (err) {
    $("g-empty").hidden = false;
    $("g-empty").textContent = `${err.message}`;
    return;
  }
  const selected = groups.filter((g) => g.selected).length;
  $("g-count").textContent = groups.length ? `${selected} av ${groups.length} markerade` : "";
  renderGroupTabs();
  $("g-all").hidden = $("g-none").hidden = groups.length < 2;
  $("g-empty").hidden = groups.length > 0;
  $("g-send").disabled = selected === 0;
  $("g-send").textContent = selected ? `Skicka till AI (${selected})` : "Skicka till AI";
  $("g-list").replaceChildren(
    ...groups.map((g, i) => {
      const li = Object.assign(document.createElement("li"), { className: "g-row" });
      const check = Object.assign(document.createElement("input"), { type: "checkbox", checked: g.selected, ariaLabel: "Markera" });
      check.addEventListener("change", async () => {
        await putGroup({ ...g, selected: check.checked });
        renderGroups();
      });
      const open = Object.assign(document.createElement("button"), { type: "button", className: "open" });
      const info = Object.assign(document.createElement("div"), { className: "info" });
      info.append(
        Object.assign(document.createElement("div"), { className: "name", textContent: `Annons ${i + 1} · ${g.photos.length} ${g.photos.length === 1 ? "bild" : "bilder"}` }),
        Object.assign(document.createElement("div"), { className: "line", textContent: [uploadText(g), g.note || "Ingen anteckning"].filter(Boolean).join(" · ") }),
      );
      open.append(Object.assign(document.createElement("img"), { src: g.photos[0], alt: "" }), info);
      open.addEventListener("click", () => openCapture({ ...g, number: i + 1 }));
      const del = Object.assign(document.createElement("button"), { type: "button", className: "del", textContent: "✕", ariaLabel: "Ta bort annons" });
      del.addEventListener("click", async () => {
        if (!confirm(`Ta bort annons ${i + 1}?`)) return;
        await deleteGroup(g.id).catch(() => {});
        // Redan uppladdade bilder tas bort i Drive också.
        if (g.upload && g.upload !== "ny") listingsApi({ action: "delete", id: g.id }).catch(() => {});
        renderGroups();
      });
      li.append(check, open, del);
      return li;
    }),
  );
}

async function selectAll(selected) {
  const groups = await allGroups().catch(() => []);
  await Promise.all(groups.map((g) => putGroup({ ...g, selected })));
  renderGroups();
}

$("g-all").addEventListener("click", () => selectAll(true));
$("g-none").addEventListener("click", () => selectAll(false));
$("g-capture").addEventListener("click", () => openCapture());
// Uppladdningen sker i bakgrunden medan du fotar: varje annons laddas upp när
// du trycker Nästa. "Skicka till AI" lägger bara de uppladdade annonserna i kön.
// Avbryts något (skärmen släcks, täckningen försvinner) fortsätter det av sig
// självt nästa gång appen är öppen.
// Annonserna i databasen (Cloudflare) i stället för Google Sheet/Drive.
// (funktionsdeklarationer: används redan när inställningarna kopplas, högre upp i filen)
function adsDb() {
  return store.get("ads_db", false) === true;
}
function backend() {
  return adsDb() ? { backend: "db" } : {};
}

async function listingsApi(body) {
  const res = await apiFetch("/api/listings", {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-app-token": getToken() },
    body: JSON.stringify({ ...body, ...backend() }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.ok) throw new Error(felText(data.error) || `Fel ${res.status}`);
  return data;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const isNetworkError = (err) => err instanceof TypeError || /load failed|network|failed to fetch|ingen kontakt/i.test(err?.message ?? "");

// Nätverksfel provas igen några gånger; fel från servern direkt.
async function withRetry(fn, tries = 3) {
  for (let attempt = 1; ; attempt++) {
    try {
      return await fn();
    } catch (err) {
      if (attempt >= tries || !isNetworkError(err)) throw err;
      await sleep(1500 * attempt);
    }
  }
}

// Håller skärmen tänd medan något laddas upp (där telefonen stöder det).
let wakeLock = null;
async function keepAwake(on) {
  try {
    if (on && !wakeLock && "wakeLock" in navigator && document.visibilityState === "visible") {
      wakeLock = await navigator.wakeLock.request("screen");
      wakeLock.addEventListener("release", () => (wakeLock = null));
    } else if (!on && wakeLock) {
      await wakeLock.release();
      wakeLock = null;
    }
  } catch {}
}

function uploadText(g) {
  if (g.send) return g.upload === "fel" ? "skickas när nätet är tillbaka" : "Skickas…";
  return { ny: "väntar på uppladdning", pågår: "laddar upp…", klar: "uppladdad", fel: "laddas upp när nätet är tillbaka" }[g.upload] ?? "";
}

async function uploadGroup(g) {
  // En bild per anrop, så att även 8 bilder ryms.
  // capture: "part" styr servern till reservdelsjämförelsen i stället för Lens/Gemini.
  const settings = { ...getSettings(), ...(g.part ? { capture: "part" } : {}), ...(g.inv_item ? { inv_item: g.inv_item } : {}), ...(g.person ? { person_id: g.person.id, person_name: g.person.name } : {}), ...(g.vinted ? { vinted: true } : {}) };
  await withRetry(() => listingsApi({ action: "submit", id: g.id, note: g.note, settings, ...("purchase_id" in g ? { purchase_id: g.purchase_id } : {}) }));
  for (const image of g.photos) await withRetry(() => listingsApi({ action: "image", id: g.id, image }));
  // Ändrades annonsen under tiden laddas den upp igen i nästa varv.
  const now = await getGroup(g.id);
  if (now && (now.version ?? 0) === (g.version ?? 0)) await putGroup({ ...now, upload: "klar", uploadError: "" });
}

let uploading = false;
let uploadRetry = null;
async function runUploads() {
  if (uploading || !getToken() || !navigator.onLine) return;
  uploading = true;
  clearTimeout(uploadRetry);
  try {
    for (;;) {
      const groups = await allGroups().catch(() => []);
      // Annonser som ska skickas först, sedan resten i fotoordning.
      const next =
        groups.find((g) => g.send && g.upload !== "fel") ??
        groups.find((g) => g.upload !== "klar" && g.upload !== "fel") ??
        groups.find((g) => g.upload === "fel");
      if (!next || (next.upload === "fel" && !next.retryNow)) break;
      keepAwake(true);
      try {
        if (next.upload !== "klar") {
          await putGroup({ ...next, upload: "pågår", retryNow: false });
          refreshUploads();
          await uploadGroup(next);
        } else {
          // Tillbehör: rubrik, text och pris från mallen – klar direkt, ingen AI.
          if (next.accessory) {
            await withRetry(() => listingsApi({ action: "update", id: next.id, fields: { ...accessoryListing(next.accessory, next.note), status: "Klar" } }));
          } else {
            await withRetry(() => listingsApi({ action: "commit", id: next.id }));
          }
          await deleteGroup(next.id);
          refreshUploads(true);
        }
      } catch (err) {
        const cur = await getGroup(next.id);
        if (cur) {
          // Misslyckades uppladdningen: nytt försök senare. Gick inte att lägga i kön
          // av annat skäl än nätet (t.ex. raden saknas i Sheet): ladda upp på nytt.
          const upload = cur.upload !== "klar" ? "fel" : isNetworkError(err) ? "klar" : "ny";
          await putGroup({ ...cur, upload, uploadError: err.message, retryNow: false });
        }
        // Nytt försök om en halv minut (eller när appen öppnas / nätet kommer tillbaka).
        uploadRetry = setTimeout(retryFailed, 30000);
        break;
      }
    }
  } finally {
    uploading = false;
    keepAwake(false);
    refreshUploads();
  }
}

async function retryFailed() {
  const groups = await allGroups().catch(() => []);
  await Promise.all(groups.filter((g) => g.upload === "fel").map((g) => putGroup({ ...g, retryNow: true })));
  runUploads();
}

async function refreshUploads(sent = false) {
  const groups = await allGroups().catch(() => []);
  const busy = groups.filter((g) => g.upload !== "klar").length;
  const sending = groups.filter((g) => g.send).length;
  const failed = groups.find((g) => g.uploadError);
  $("c-upload").textContent = busy ? `${busy} ${busy === 1 ? "annons laddas" : "annonser laddas"} upp i bakgrunden` : groups.length ? "Alla annonser uppladdade" : "";
  if (!$("view-groups").hidden) {
    renderGroups();
    if (sending) $("g-hint").textContent = `Skickar ${sending} till AI… du kan fortsätta fota. Stängs appen fortsätter det nästa gång den öppnas.`;
    else if (failed) $("g-hint").textContent = `${failed.uploadError} – försöker igen automatiskt.`;
    else if (sent) $("g-hint").textContent = "✓ Skickade till AI. AI:n arbetar i bakgrunden – du kan stänga appen.";
    if (sent) renderSent();
  }
}

$("g-send").addEventListener("click", async () => {
  if (!getToken()) return openSettings("Ange lösenordet först.");
  const groups = (await allGroups().catch(() => [])).filter((g) => g.selected);
  if (!groups.length) return;
  await Promise.all(groups.map((g) => putGroup({ ...g, send: true, retryNow: true })));
  await refreshUploads();
  runUploads();
});

// Fortsätt där det slutade när appen öppnas igen eller nätet kommer tillbaka.
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible") retryFailed();
});
window.addEventListener("online", retryFailed);

// ---------- annonsläge: skickade och granskning ----------
const STATUS_PILL = { "Laddar upp": "wait", Väntar: "wait", Bearbetas: "wait", Klar: "done", Godkänd: "ok", Exporterad: "ok", Fel: "err" };
let sentListings = [];
let sentTimer = null;
// Klara annonser är markerade för "Godkänn markerade" tills du avmarkerar dem.
const approveSkip = new Set();

async function renderSent() {
  clearTimeout(sentTimer);
  try {
    // Annonser som fortfarande laddas upp visas i listan ovanför.
    sentListings = ((await listingsApi({ action: "list" })).listings ?? []).filter((l) => l.status !== "Laddar upp");
    sentLoaded = true;
  } catch (err) {
    $("g-sent-hint").textContent = `Kunde inte hämta skickade annonser: ${err.message}`;
    return;
  }
  const working = sentListings.filter((l) => l.status === "Väntar" || l.status === "Bearbetas").length;
  // Att granska (AI:n arbetar, klara, fel) · Klara (godkända) · Exporterade.
  const toReview = sentListings.filter((l) => ["Väntar", "Bearbetas", "Klar", "Fel"].includes(l.status));
  const approvedList = sentListings.filter((l) => l.status === "Godkänd");
  const done = sentListings.filter((l) => l.status === "Exporterad");
  $("g-sent-hint").textContent = working
    ? `AI:n arbetar med ${working} ${working === 1 ? "annons" : "annonser"} – du kan stänga appen.`
    : toReview.length
      ? "Tryck på en annons för att granska den."
      : "Inget att granska just nu.";
  $("g-sent").replaceChildren(...toReview.map(sentRow));
  $("g-ready").replaceChildren(...approvedList.map(sentRow));
  $("g-ready-hint").textContent = approvedList.length ? "Godkända annonser – publicera via ProLister eller Traderas API." : "Inga godkända annonser att exportera.";
  $("g-exported").hidden = !done.length;
  $("g-exported-count").textContent = done.length;
  $("g-exported-list").replaceChildren(...done.map(sentRow));
  renderGroupTabs();
  renderApproveBar();
  const approved = sentListings.filter((l) => l.status === "Godkänd" && (l.channel || "Tradera") === "Tradera").length;
  $("g-export").hidden = !approved && !done.length;
  $("g-export-all-label").hidden = !done.length;
  $("g-export").textContent = approved ? `Exportera till ProLister (${pubSelected().length})` : "Exportera till ProLister";
  renderPublishChoice();
  // Uppdatera av sig själv medan AI:n arbetar och listan visas.
  if (working && !$("view-groups").hidden) sentTimer = setTimeout(renderSent, 15000);
}

function sentRow(l) {
  const li = Object.assign(document.createElement("li"), { className: "g-row" });
  const open = Object.assign(document.createElement("button"), { type: "button", className: "open" });
  const info = Object.assign(document.createElement("div"), { className: "info" });
  info.append(
    Object.assign(document.createElement("div"), { className: "name", textContent: l.title || l.note || "Annons" }),
    Object.assign(document.createElement("div"), {
      className: "line",
      textContent: [l.price ? kr(l.price) : "", l.channel, l.confirmed ? `nr ${l.confirmed} ✓` : "", l.status === "Fel" ? l.error : ""]
        .filter(Boolean)
        .join(" · ") || (l.note ? `Anteckning: ${l.note}` : ""),
    }),
  );
  open.append(Object.assign(document.createElement("img"), { src: l.image_urls?.[0] ?? "", alt: "" }), info);
  const pill = Object.assign(document.createElement("span"), { className: `pill status ${STATUS_PILL[l.status] ?? "wait"}`, textContent: l.status });
  if (["Klar", "Godkänd", "Exporterad", "Fel"].includes(l.status)) open.addEventListener("click", () => openReview(l.id));
  if (l.status === "Godkänd" && (l.channel || "Tradera") === "Tradera" && !l.tradera_item_id) {
    // Klara: välj vilka som publiceras (Tradera API eller ProLister-exporten).
    const check = Object.assign(document.createElement("input"), { type: "checkbox", checked: !pubSkip.has(l.id), ariaLabel: "Markera för publicering" });
    check.addEventListener("click", (e) => e.stopPropagation());
    check.addEventListener("change", () => {
      if (check.checked) pubSkip.delete(l.id);
      else pubSkip.add(l.id);
      renderPublishChoice();
    });
    li.append(check);
  }
  if (l.status === "Klar") {
    const check = Object.assign(document.createElement("input"), { type: "checkbox", checked: !approveSkip.has(l.id), ariaLabel: "Markera för godkännande" });
    check.addEventListener("change", () => {
      if (check.checked) approveSkip.delete(l.id);
      else approveSkip.add(l.id);
      renderApproveBar();
    });
    li.append(check);
  }
  li.append(open, pill);
  return li;
}

// ---------- godkänn flera på en gång ----------
const readyListings = () => sentListings.filter((l) => l.status === "Klar");
const markedListings = () => readyListings().filter((l) => !approveSkip.has(l.id));

function renderApproveBar() {
  const ready = readyListings().length;
  const marked = markedListings().length;
  $("g-approve-tools").hidden = ready < 2;
  $("g-approve").hidden = ready === 0;
  $("g-approve").disabled = marked === 0;
  $("g-approve").textContent = `✓ Godkänn markerade (${marked})`;
}

// Markera/avmarkera direkt i listan (ingen ny hämtning – den gjorde att rutorna
// visade fel läge tills listan kom tillbaka).
function setAllMarked(on) {
  for (const l of readyListings()) on ? approveSkip.delete(l.id) : approveSkip.add(l.id);
  for (const box of document.querySelectorAll("#g-sent input[type=checkbox]")) box.checked = on;
  renderApproveBar();
}
$("g-approve-all").addEventListener("click", () => setAllMarked(true));
$("g-approve-none").addEventListener("click", () => setAllMarked(false));

// Godkänner med det modellnummer du bekräftat, annars det AI:n valt.
// Rätta de annonser som har fel modell först (öppna dem och tryck på rätt nummer).
$("g-approve").addEventListener("click", async () => {
  // Reservdelar godkänns bara med en del du själv valt – de utan val hoppas över.
  const marked = markedListings();
  const unchosen = marked.filter((l) => isPartListing(l) && !l.confirmed);
  const items = marked.filter((l) => !unchosen.includes(l)).map((l) => ({ id: l.id, confirmed: l.confirmed || l.listing?.article?.number || "" }));
  if (unchosen.length) $("g-approve-hint").textContent = `${unchosen.length} reservdel${unchosen.length === 1 ? "" : "ar"} utan vald del hoppas över – öppna och välj rätt del.`;
  if (!items.length) return;
  if (!confirm(`Godkänn ${items.length} ${items.length === 1 ? "annons" : "annonser"}? Modellnumret AI:n valt räknas som bekräftat – öppna och rätta dem som är fel först.`)) return;
  const btn = $("g-approve");
  btn.disabled = true;
  $("g-approve-hint").textContent = `Godkänner ${items.length}…`;
  try {
    try {
      await listingsApi({ action: "approve", items });
    } catch (err) {
      // Äldre Apps Script utan approveListings: en i taget.
      if (!/okänd action/i.test(err.message)) throw err;
      for (const [i, item] of items.entries()) {
        $("g-approve-hint").textContent = `Godkänner ${i + 1} av ${items.length}…`;
        await listingsApi({ action: "update", id: item.id, fields: { status: "Godkänd", confirmed: item.confirmed } });
      }
    }
    $("g-approve-hint").textContent = `✓ ${items.length} godkända och tillagda i Lager.${unchosen.length ? ` ${unchosen.length} reservdel${unchosen.length === 1 ? "" : "ar"} utan vald del hoppades över.` : ""}`;
  } catch (err) {
    $("g-approve-hint").textContent = `${err.message} – försök igen.`;
  }
  renderSent();
});

// ---------- Reservdelar i granskningen ----------
const isPartListing = (l) => l?.listing?.kind === "part";
let partExtra = []; // delar du lagt till via artikelnummer (utöver förslagen)

// Rubrik och text för vald del – samma regler som partListingText i lib/partmatch.js.
function partListingText(part, note = "") {
  const name = part.name || "reservdel";
  const sets = (part.sets ?? []).slice(0, 6);
  const title = `Schleich reservdel ${name} ${part.part_id}`.replace(/\s+/g, " ").slice(0, 80);
  const description = [
    [
      `Originaldel från Schleich: ${name} (artikelnummer ${part.part_id}).`,
      sets.length ? `Ingår i set ${sets.join(", ")}${(part.sets ?? []).length > sets.length ? " m.fl." : ""}.` : "",
      "Begagnad, i bra skick enligt bild.",
      String(note ?? "").trim(),
    ].filter(Boolean).join(" "),
    getSettings().listing?.closing ?? "",
  ].filter(Boolean).join("\n\n");
  return { title, description };
}

function partCandidates() {
  const list = [...(reviewing.listing?.part_candidates ?? [])];
  for (const p of partExtra) if (!list.some((c) => c.part_id === p.part_id)) list.unshift(p);
  return list;
}

function renderPartCandidates() {
  const list = partCandidates();
  $("v-candidates").className = "part-cands";
  $("v-candidates").replaceChildren(
    ...list.map((c, i) => {
      const on = c.part_id === reviewConfirmed;
      const card = Object.assign(document.createElement("button"), { type: "button", className: `part-card${on ? " on" : ""}` });
      card.append(
        Object.assign(document.createElement("img"), { src: c.image, alt: c.name || c.part_id, loading: "lazy" }),
        Object.assign(document.createElement("strong"), { textContent: `${on ? "✓ " : ""}${c.name || "Namnlös del"}` }),
        Object.assign(document.createElement("small"), { textContent: `${c.part_id}${c.sets?.length ? ` · set ${c.sets.slice(0, 3).join(", ")}${c.sets.length > 3 ? " …" : ""}` : ""}` }),
      );
      if (i === 0 && c.score !== undefined && !partExtra.includes(c)) card.append(Object.assign(document.createElement("span"), { className: "tag", textContent: "Bäst" }));
      card.addEventListener("click", () => selectPart(c));
      return card;
    }),
  );
  $("v-cand-hint").textContent = !list.length
    ? "Ingen del hittades – skriv artikelnumret (står i byggbeskrivningen)."
    : reviewConfirmed
      ? `Vald del: ${reviewConfirmed}. Rubrik och text är ifyllda – kontrollera och godkänn.`
      : "Jämför med ditt foto och tryck på rätt del. Godkänn går inte förrän du valt.";
}

function selectPart(part) {
  reviewConfirmed = part.part_id;
  const { title, description } = partListingText(part, reviewing.note);
  $("v-title").value = title;
  $("v-desc").value = description;
  $("v-title-count").textContent = `${title.length}/80`;
  $("v-hint").textContent = "";
  renderPartCandidates();
}

// Artikelnummer eller namn → slå upp delen (dellistan ligger på servern).
async function choosePartNumber(q) {
  const query = String(q ?? "").trim();
  if (!query) return;
  $("v-cand-hint").textContent = "Söker…";
  try {
    const { parts } = await listingsApi({ action: "part_lookup", q: query });
    if (!parts?.length) {
      $("v-cand-hint").textContent = `Hittade ingen del för "${query}".`;
      return;
    }
    partExtra = [...parts.slice(0, 6), ...partExtra.filter((p) => !parts.some((x) => x.part_id === p.part_id))];
    if (parts.length === 1) selectPart(parts[0]);
    else renderPartCandidates();
  } catch (err) {
    $("v-cand-hint").textContent = `${err.message}`;
  }
}

let reviewing = null; // annonsen som granskas
let reviewChannel = "Tradera";
let reviewConfirmed = "";

function openReview(id) {
  const l = sentListings.find((x) => x.id === id);
  if (!l) return;
  reviewing = l;
  const data = l.listing ?? {};
  $("v-status").textContent = l.status;
  $("v-images").replaceChildren(
    ...l.image_urls.map((url, i) => {
      const slot = Object.assign(document.createElement("div"), { className: "c-slot" });
      slot.append(Object.assign(document.createElement("img"), { src: url, alt: "" }));
      if (i === 0) slot.append(Object.assign(document.createElement("span"), { className: "tag", textContent: "Huvudbild" }));
      return slot;
    }),
  );
  $("v-note").textContent = l.note ? `Din anteckning: ${l.note}` : "";
  reviewConfirmed = l.confirmed || "";
  partExtra = [];
  $("v-candidates").className = "chips wrap";
  renderCandidates();
  renderFigCandidates();
  $("v-title").value = l.title || "";
  $("v-desc").value = l.description || "";
  $("v-price").value = l.price || "";
  $("v-title-count").textContent = `${$("v-title").value.length}/80`;
  const fs = data.for_sale;
  $("v-price-basis").textContent = data.price
    ? `Förslag ${kr(data.price)} (${data.list_basis})${fs?.count ? ` · ${fs.count} till salu ${kr(fs.low)}–${kr(fs.high)}` : ""}${data.retail ? ` · nypris ${kr(data.retail.low)}–${kr(data.retail.high)}` : ""}`
    : "";
  renderReviewMarket(data.market);
  reviewChannel = l.channel || data.channel || "Tradera";
  for (const c of $("v-channel").querySelectorAll(".chip")) c.classList.toggle("on", c.dataset.channel === reviewChannel);
  $("v-flags").replaceChildren(
    ...[...(l.status === "Fel" ? [l.error] : []), ...(data.fixes ?? []), ...(data.flags ?? [])].map((f) =>
      Object.assign(document.createElement("li"), { textContent: f }),
    ),
  );
  const sources = data.sources ?? [];
  $("v-sources-title").hidden = !sources.length;
  $("v-sources").replaceChildren(
    ...sources.map((s) => {
      const li = document.createElement("li");
      const a = Object.assign(document.createElement("a"), { href: s.url, target: "_blank", rel: "noopener" });
      const title = document.createElement("span");
      title.append(Object.assign(document.createElement("span"), { className: "tag", textContent: s.platform }), s.title || s.url);
      a.append(title, Object.assign(document.createElement("span"), { textContent: `${kr(s.price_sek)}${s.sold ? " · såld" : ""}` }));
      li.append(a);
      return li;
    }),
  );
  const failed = l.status === "Fel";
  $("v-retry").hidden = !failed;
  $("v-approve").hidden = failed;
  $("v-approve").textContent = l.status === "Godkänd" ? "✓ Godkänd – spara igen" : "Godkänn";
  $("v-hint").textContent = "";
  show("review");
}

// Liknande figurer: bildjämförelse mot Tradera-bilder och dina godkända annonser.
// Ett tryck byter modell och fyller i katalogens rubrik; priset hämtas på nytt bara om du vill.
function renderFigCandidates() {
  const list = isPartListing(reviewing) ? [] : reviewing.listing?.fig_candidates ?? [];
  $("v-figs-wrap").hidden = !list.length;
  if (!list.length) return;
  const used = reviewing.listing?.article?.number ?? "";
  $("v-figs").replaceChildren(
    ...list.map((c) => {
      const on = c.model === reviewConfirmed;
      const card = Object.assign(document.createElement("button"), { type: "button", className: `part-card${on ? " on" : ""}` });
      const img = c.image ? Object.assign(document.createElement("img"), { src: c.image, alt: c.name || c.model, loading: "lazy" }) : Object.assign(document.createElement("div"), { className: "fig-noimg", textContent: c.model });
      card.append(
        img,
        Object.assign(document.createElement("strong"), { textContent: `${on ? "✓ " : ""}${c.name || "Okänt namn"}` }),
        Object.assign(document.createElement("small"), { textContent: `${c.model}${c.years ? ` · ${c.years}` : ""} · ${c.own ? "ditt foto" : "Tradera"}` }),
      );
      if (c.model === used) card.append(Object.assign(document.createElement("span"), { className: "tag", textContent: "I texten" }));
      card.addEventListener("click", () => selectFigure(c));
      return card;
    }),
  );
  const top = list[0];
  $("v-figs-hint").textContent =
    top.model === used ? "Bilden liknar mest samma modell som texten bygger på." : `Bilden liknar mest ${top.model}${top.name ? ` (${top.name})` : ""} – texten bygger på ${used || "inget nummer"}. Jämför och tryck på rätt.`;
  $("v-figs-reprice").hidden = true;
}

function selectFigure(c) {
  const used = reviewing.listing?.article?.number ?? "";
  reviewConfirmed = c.model;
  if (c.model !== used && c.title_sv) {
    // Katalogens rubrik; texten börjar med rubriken (fast mall för Schleich) och följer med.
    const old = $("v-title").value;
    $("v-title").value = c.title_sv;
    $("v-title-count").textContent = `${c.title_sv.length}/80`;
    if (old && $("v-desc").value.includes(old)) $("v-desc").value = $("v-desc").value.split(old).join(c.title_sv);
  }
  renderCandidates();
  renderFigCandidates();
  if (c.model !== used) {
    $("v-figs-hint").textContent = `Bytt till ${c.model}.${c.title_sv ? " Rubriken kommer från katalogen." : " Katalogen saknar rubrik – skriv den själv eller hämta text på nytt."} Priset bygger fortfarande på ${used || "förra förslaget"}.`;
    $("v-figs-reprice").textContent = `Hämta pris och text för ${c.model}`;
    $("v-figs-reprice").hidden = false;
  }
}
$("v-figs-reprice").addEventListener("click", async () => {
  try {
    await listingsApi({ action: "requeue", id: reviewing.id, confirmed: reviewConfirmed });
    openGroups();
  } catch (err) {
    $("v-figs-hint").textContent = `${err.message}`;
  }
});

// Modellnummer: inget räknas som bekräftat förrän du trycker.
function renderCandidates() {
  const data = reviewing.listing ?? {};
  $("v-cand-label").textContent = isPartListing(reviewing) ? "Reservdel – tryck på rätt del" : "Modellnummer – tryck på rätt";
  $("v-other").placeholder = isPartListing(reviewing) ? "Annat artikelnummer (101…)" : "Annat nummer";
  if (isPartListing(reviewing)) return renderPartCandidates();
  const used = data.article?.number ?? "";
  const list = [...(data.candidates ?? [])];
  if (reviewConfirmed && !list.some((c) => c.number === reviewConfirmed)) list.unshift({ number: reviewConfirmed, source: "ditt val" });
  $("v-candidates").replaceChildren(
    ...list.map((c) => {
      const chip = Object.assign(document.createElement("button"), { type: "button", className: `chip${c.number === reviewConfirmed ? " on" : ""}` });
      chip.append(`${c.number === reviewConfirmed ? "✓ " : ""}${c.number}`, Object.assign(document.createElement("small"), { textContent: ` ${c.name || c.source || ""}` }));
      chip.addEventListener("click", () => chooseNumber(c.number));
      return chip;
    }),
  );
  $("v-cand-hint").textContent = !list.length
    ? "Inget modellnummer hittades."
    : reviewConfirmed
      ? `Bekräftat: ${reviewConfirmed}.`
      : `Texten använder ${used || "inget nummer"} – tryck på rätt nummer, eller godkänn utan om det är ett tillbehör eller parti.`;
}

async function chooseNumber(number) {
  if (isPartListing(reviewing)) return choosePartNumber(number);
  const used = reviewing.listing?.article?.number ?? "";
  if (number === used || number === reviewConfirmed) {
    reviewConfirmed = number;
    renderCandidates();
    return;
  }
  // Annat nummer än texten bygger på: hämta data, priser och text på nytt.
  if (!confirm(`Hämta priser och skriv om annonsen för ${number}?`)) return;
  try {
    await listingsApi({ action: "requeue", id: reviewing.id, confirmed: number });
    openGroups();
  } catch (err) {
    $("v-cand-hint").textContent = `${err.message}`;
  }
}

$("v-other-use").addEventListener("click", () => {
  const n = $("v-other").value.trim();
  if (n) chooseNumber(n);
});
$("v-title").addEventListener("input", () => ($("v-title-count").textContent = `${$("v-title").value.length}/80`));
$("v-channel").addEventListener("click", (e) => {
  const chip = e.target.closest(".chip");
  if (!chip) return;
  reviewChannel = chip.dataset.channel;
  for (const c of $("v-channel").querySelectorAll(".chip")) c.classList.toggle("on", c === chip);
});

async function saveReview(status) {
  // Reservdel: Godkänn är spärrat tills du valt rätt del (bilden ur byggbeskrivningen).
  if (status === "Godkänd" && isPartListing(reviewing) && !reviewConfirmed) {
    $("v-hint").textContent = "Välj rätt del först – tryck på bilden som stämmer, eller skriv artikelnumret.";
    $("v-candidates").scrollIntoView({ behavior: "smooth", block: "center" });
    return;
  }
  const hasCandidates = (reviewing.listing?.candidates ?? []).length > 0;
  // Tillbehör och partier har inget modellnummer: fråga, men tvinga inte.
  if (status === "Godkänd" && hasCandidates && !reviewConfirmed && !confirm("Godkänn utan modellnummer? (T.ex. tillbehör eller parti.)")) {
    $("v-hint").textContent = "Tryck på rätt modellnummer, eller godkänn utan.";
    return;
  }
  const fields = {
    title: $("v-title").value,
    description: $("v-desc").value,
    price: $("v-price").value,
    channel: reviewChannel,
    confirmed: reviewConfirmed,
    ...(status ? { status } : {}),
  };
  $("v-hint").textContent = "Sparar…";
  try {
    await listingsApi({ action: "update", id: reviewing.id, fields });
    Object.assign(reviewing, fields, status ? { status } : {});
    $("v-hint").textContent = status === "Godkänd" ? "✓ Godkänd och tillagd i Lager." : "✓ Sparat.";
    if (status) openGroups();
  } catch (err) {
    $("v-hint").textContent = `${err.message}`;
  }
}

$("v-approve").addEventListener("click", () => saveReview("Godkänd"));
$("v-save").addEventListener("click", () => saveReview(""));
$("v-retry").addEventListener("click", async () => {
  try {
    await listingsApi({ action: "requeue", id: reviewing.id, confirmed: reviewing.confirmed || "" });
    openGroups();
  } catch (err) {
    $("v-hint").textContent = `${err.message}`;
  }
});
$("v-delete").addEventListener("click", async () => {
  if (!confirm("Ta bort annonsen och dess bilder i Drive?")) return;
  try {
    await listingsApi({ action: "delete", id: reviewing.id });
    openGroups();
  } catch (err) {
    $("v-hint").textContent = `${err.message}`;
  }
});
$("g-refresh").addEventListener("click", renderSent);

// ---------- export till ProLister ----------
let exportFile = null;
$("g-export").addEventListener("click", async () => {
  const btn = $("g-export");
  btn.disabled = true;
  $("g-export-hint").textContent = "Skapar filen…";
  $("g-export-links").hidden = true;
  $("g-export-skipped").replaceChildren();
  try {
    const res = await apiFetch("/api/listings", {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-app-token": getToken() },
      body: JSON.stringify({ action: "export", include_exported: $("g-export-all").checked, ids: pubSelected().map((l) => l.id), settings: getSettings(), ...backend() }),
    });
    const data = await res.json().catch(() => ({}));
    showSkipped(data.skipped);
    if (!res.ok || !data.ok) throw new Error(felText(data.error) || `Fel ${res.status}`);
    exportFile = new File([data.csv], data.name, { type: "text/csv" });
    $("g-export-hint").textContent = adsDb()
      ? `✓ ${data.count} ${data.count === 1 ? "annons" : "annonser"} i ${data.name}. Spara eller dela filen och importera den i ProLister.${data.export_id ? " Filen finns också kvar under Utlagda → Senaste exportfiler." : ""}`
      : `✓ ${data.count} ${data.count === 1 ? "annons" : "annonser"} i ${data.name}. Filen ligger i Drive under Loppisskannern/Export – importera den i ProLister.`;
    $("g-export-links").hidden = false;
    $("g-export-drive").hidden = !data.url;
    if (data.url) $("g-export-drive").href = data.url;
    renderSent();
  } catch (err) {
    $("g-export-hint").textContent = `${err.message}`;
  } finally {
    btn.disabled = false;
  }
});

function showSkipped(skipped = []) {
  $("g-export-skipped").replaceChildren(
    ...skipped.map((s) => Object.assign(document.createElement("li"), { textContent: `Togs inte med: ${s.title || s.id} – ${s.reason}` })),
  );
}

// Dela-menyn på iPhone: spara i Filer, AirDrop till datorn, mejla …
async function shareFile(file) {
  try {
    if (navigator.canShare?.({ files: [file] })) return await navigator.share({ files: [file] });
  } catch (err) {
    if (err.name === "AbortError") return;
  }
  const a = Object.assign(document.createElement("a"), { href: URL.createObjectURL(file), download: file.name });
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 10000);
}
$("g-export-save").addEventListener("click", () => exportFile && shareFile(exportFile));

// Senaste exportfilerna (sparas i databasen) – hämta en igen om den inte sparades.
// Två tryck: först hämtas filen, sedan öppnas dela-menyn (iPhone kräver ett eget tryck).
const fileStamp = (iso) => new Date(iso).toLocaleString("sv-SE", { timeZone: "Europe/Stockholm", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
async function renderExportFiles() {
  const list = $("g-files");
  try {
    const { exports = [] } = await listingsApi({ action: "exports" });
    if (!exports.length) $("g-files-hint").textContent = "Inga sparade exportfiler än – nästa export sparas här.";
    list.replaceChildren(...exports.map(exportFileRow));
  } catch (err) {
    $("g-files-hint").textContent = `Exportfilerna kunde inte hämtas: ${err.message}`;
  }
}
function exportFileRow(x) {
  const li = document.createElement("li");
  li.className = "file-row";
  const label = Object.assign(document.createElement("span"), { className: "file-name" });
  label.append(x.name, Object.assign(document.createElement("small"), { textContent: `${x.count} ${x.count === 1 ? "annons" : "annonser"} · ${fileStamp(x.created_at)}` }));
  const btn = Object.assign(document.createElement("button"), { type: "button", className: "secondary", textContent: "Hämta" });
  let file = null;
  btn.addEventListener("click", async () => {
    if (file) return shareFile(file);
    btn.disabled = true;
    btn.textContent = "Hämtar…";
    try {
      const { export: e } = await listingsApi({ action: "export_file", export_id: x.id });
      file = new File([e.csv], e.name, { type: "text/csv" });
      btn.textContent = "Spara / dela";
    } catch (err) {
      btn.textContent = "Hämta";
      $("g-files-hint").textContent = `${err.message}`;
    } finally {
      btn.disabled = false;
    }
  });
  li.append(label, btn);
  return li;
}

// Annonser → Vinted: publiceringskön (public/vinted.js).
function openVintedView() {
  show("vinted");
  openVinted();
}
async function refreshVintedCount() {
  const n = await vintedCount();
  $("g-n-vinted").textContent = n ? n : "";
}
$("v-vinted").addEventListener("click", async () => {
  if (!reviewing) return;
  try {
    const r = await marketApi({ action: "vinted", op: "vq_add", ad_ids: [reviewing.id] });
    $("v-hint").textContent = r.added ? "✓ Lagd i Vinted-kön (Annonser → Vinted)." : "Finns redan i Vinted-kön.";
    refreshVintedCount();
  } catch (err) {
    $("v-hint").textContent = `${err.message}`;
  }
});

// Kopiera rubrik och text (t.ex. till Vinted, som saknar import).
$("v-copy").addEventListener("click", async () => {
  try {
    await navigator.clipboard.writeText(`${$("v-title").value}\n\n${$("v-desc").value}`);
    $("v-hint").textContent = "✓ Kopierat.";
  } catch {
    $("v-hint").textContent = "Markera texten och kopiera.";
  }
});

// ---------- inställningar ----------
let viewBeforeSettings = "home";

function numberInput(value) {
  return Object.assign(document.createElement("input"), {
    type: "number", inputMode: "decimal", min: 0, step: "any", value,
  });
}

function openSettings(message = "") {
  const visible = views.find((v) => !$(`view-${v}`).hidden);
  if (visible && visible !== "settings") viewBeforeSettings = visible;
  $("s-token").value = getToken();
  if (getToken()) renderAdsStorage();
  const s = getSettings();
  $("s-fees").replaceChildren(
    ...Object.entries(s.platforms).map(([name, p]) => {
      const tr = document.createElement("tr");
      tr.innerHTML = `<td>${name}</td>`;
      for (const key of ["fee_percent", "fee_fixed", "shipping"]) {
        const td = document.createElement("td");
        const input = numberInput(p[key]);
        input.dataset.platform = name;
        input.dataset.key = key;
        td.append(input);
        tr.append(td);
      }
      return tr;
    }),
  );
  $("s-fx").replaceChildren(
    ...Object.entries(s.fx).map(([cur, rate]) => {
      const label = document.createElement("label");
      label.textContent = cur;
      const input = numberInput(rate);
      input.dataset.fx = cur;
      label.append(input);
      return label;
    }),
  );
  $("s-rules").replaceChildren(
    ...RULE_FIELDS.map(([key, text]) => {
      const label = Object.assign(document.createElement("label"), { className: "field" });
      const input = numberInput(s.decision[key]);
      input.dataset.rule = key;
      label.append(Object.assign(document.createElement("span"), { textContent: text }), input);
      return label;
    }),
    (() => {
      const label = Object.assign(document.createElement("label"), { className: "field" });
      const input = Object.assign(document.createElement("input"), { type: "text", value: s.decision.small_brands.join(", "), id: "s-small-brands" });
      label.append(Object.assign(document.createElement("span"), { textContent: "Småfigurer: märken (kommaseparerade)" }), input);
      return label;
    })(),
  );
  $("s-closing").value = s.listing.closing;
  $("s-google-limit").value = s.budget.google_limit || "";
  $("s-google-spent").value = s.budget.google_spent || "";
  $("s-google-at").textContent = s.budget.google_spent_at
    ? `Senast avläst ${new Date(s.budget.google_spent_at).toLocaleString("sv-SE", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}. Ändrar du "förbrukat" räknas tiden från nu.`
    : "";
  $("s-schleich-category").value = s.listing.schleich_category;
  $("s-schleich-condition").value = s.listing.schleich_condition ?? s.listing.schleich_attributes?.replace(/^\s*\d+\s*:\s*/, "") ?? "";
  $("s-schleich-shipping").value = s.listing.schleich_shipping;
  $("s-eu-default").checked = Boolean(s.listing.eu_default);
  $("s-vision").checked = s.vision;
  $("s-lens").checked = s.lens;
  $("s-tradera").checked = s.tradera;
  const month = store.get("costs", {})[new Date().toISOString().slice(0, 7)];
  $("s-costs").textContent = month
    ? `Den här månaden (denna telefon): ${month.scans} skanningar, ${month.sek.toFixed(2).replace(".", ",")} kr. Exakt kostnad per skanning loggas i Sheet.`
    : "";
  $("s-test").textContent = message;
  $("s-firstname").value = store.get("first_name", "");
  show("settings");
  if (getToken()) {
    renderGoalsEditor();
    marketApi({ action: "dashboard" }).then(paintOpsNote).catch(() => paintOpsNote(null));
  }
}
$("s-firstname").addEventListener("change", (e) => store.set("first_name", e.target.value.trim()));

// Inställningar → Drift: en prick och kort status (fel och varningar från kanalerna).
function paintOpsNote(d) {
  if (!d) {
    $("s-ops-note").textContent = "kanalstatus, körningar och loggar";
    $("s-ops-dot").className = "dot";
    return;
  }
  const bad = opsHealth(d).filter(([l]) => l !== "ok");
  $("s-ops-note").textContent = bad.length ? `${bad.length} saker att titta på` : "Allt rullar";
  $("s-ops-dot").className = `dot ${bad.some(([l]) => l === "bad") ? "bad" : bad.length ? "warn" : "ok"}`;
}

// Annonsflödet för Hem: att granska och godkända att exportera.
async function homeListings() {
  const res = await apiFetch("/api/home", {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-app-token": getToken() },
    body: JSON.stringify({ since: getSettings().budget.google_spent_at, ...backend() }),
  });
  const data = await res.json();
  if (!res.ok) throw new Error(felText(data.error) || `Fel ${res.status}`);
  return data.listings ?? {};
}

$("btn-settings").addEventListener("click", () => openSettings());
// ---------- startsidan, menyn och tillbaka-pilen ----------
// Använd samma antal som granskningskön. Ett gammalt svar får inte skriva över ett nyare.
let badgeTimer;
let badgeVersion = 0;
async function refreshScoutBadge() {
  clearTimeout(badgeTimer);
  const version = ++badgeVersion;
  if (currentView !== "home" || document.hidden || !getToken()) return;
  const badge = $("h-scout-count");
  const button = $("h-scout");
  const clear = () => {
    badge.hidden = true;
    badge.textContent = "";
    button.removeAttribute("aria-label");
  };
  try {
    const s = await marketApi({ action: "scout", op: "scout_status", v: 2 });
    const count = simpleScout() ? (s.tradera_to_review ?? s.to_review) : s.to_review; // samma antal som i listan
    if (version !== badgeVersion) return;
    if (!Number.isSafeInteger(count) || count <= 0) return clear();
    badge.textContent = count > 99 ? "99+" : String(count);
    button.setAttribute("aria-label", "Inköparen, " + count + (count === 1 ? " parti" : " partier") + " att granska");
    badge.hidden = false;
  } catch {
    if (version === badgeVersion) clear();
  } finally {
    if (version === badgeVersion) badgeTimer = setTimeout(refreshScoutBadge, 60000);
  }
}
document.addEventListener("visibilitychange", refreshScoutBadge);

function openHome() {
  leaveHistoryCard();
  show("home");
  renderHome();
}

// Tillbaka går ett steg upp: granskning → annonser, kort i historiken → historik,
// resultat → skanna, drift → inställningar, Analys-vyer → Analys, allt annat → Hem.
function goBack() {
  if (currentView === "capture" && groupPhotos.length && !editingGroup && !confirm("Bilderna för den här annonsen är inte sparade. Lämna ändå?")) return;
  replaceRoute = true;
  if (currentView === "review") return openGroups();
  if (currentView === "result") return historyIndex >= 0 ? openHistory() : show("scan");
  if (currentView === "capture") return captureFrom === "groups" ? openGroups() : captureFrom === "lager" ? openLager("photo") : openHome();
  if (currentView === "settings" && !["home", "ops", "market"].includes(viewBeforeSettings)) return show(viewBeforeSettings);
  if (currentView === "ops") return openSettings();
  if (currentView === "market") return openOps();
  if (currentView === "vinted") return openGroups();
  if (currentView === "campaign") return campaignFrom === "hub" ? openHub() : openGroups("exported");
  if (currentView === "quick") return openScoutView(scoutFrom); // värderingen ligger kvar i vyn
  if (currentView === "scout" && scoutFrom === "home") return openHome();
  if (currentView === "product" && productBack) return productBack();
  if (["bi", "scout", "product", "seller", "models", "mydash", "site", "books"].includes(currentView)) return openHub();
  if (currentView === "purchases" && purchasesFrom === "hub") return openHub();
  openHome();
}

$("btn-back").addEventListener("click", goBack);
const leaveCapture = () => !(currentView === "capture" && groupPhotos.length && !editingGroup && !confirm("Bilderna för den här annonsen är inte sparade. Lämna ändå?"));
const TAB_OPEN = { home: openHome, lager: () => openLager(), create: openCreate, groups: () => openGroups(), analytics: () => openHub() };
for (const b of document.querySelectorAll("#tabbar .tab")) {
  b.addEventListener("click", () => {
    if (b.dataset.tab !== "create" && !leaveCapture()) return;
    TAB_OPEN[b.dataset.tab]();
  });
}

// Skapa: ett ark ovanpå vyn du står i. Fliken och scrollläget ligger kvar under arket.
const createSheet = $("create-sheet");
function openCreate() {
  if (createSheet.open) return;
  createSheet.showModal();
  $("tabbar").querySelector('[data-tab="create"]').setAttribute("aria-expanded", "true");
  createSheet.querySelector('[data-create="photo-stock"]').focus();
}
createSheet.addEventListener("close", () => $("tabbar").querySelector('[data-tab="create"]').setAttribute("aria-expanded", "false"));
const toForm = (id) => requestAnimationFrame(() => $(id)?.scrollIntoView({ block: "center" }));
const CREATE = {
  "photo-stock": () => openLager("photo"),
  "photo-new": () => openCapture(null),
  purchase: () => (openPurchases("home"), toForm("p-title")),
  receive: () => openLager("batches"),
  sale: () => (openBooks(), toForm("b-date")),
  expense: () => (openPurchases("home"), toForm("e-date")),
  scan: resetScan,
};
createSheet.addEventListener("click", (e) => {
  if (e.target === createSheet) return createSheet.close(); // tryck utanför arket
  const b = e.target.closest("[data-create]");
  if (!b) return;
  createSheet.close();
  if (b.dataset.create !== "close" && leaveCapture()) CREATE[b.dataset.create]?.();
});

// Direktlänkar: #vy öppnar vyn med sin egen laddning.
const OPEN_BY_HASH = {
  home: openHome, lager: () => openLager(null, { route: true }), groups: () => openGroups(), review: () => openGroups("review"), hub: () => openHub(), analytics: () => openHub(),
  bi: () => openAnalytics("bi"), lots: () => openAnalytics("lots"), scout: () => openScoutView(scoutFrom), quick: () => openQuickView(), seller: () => openAnalytics("seller"), models: () => openAnalytics("models"), product: () => openProductView(),
  mydash: () => openMyDash(), site: () => openSite(), campaign: () => openCampaign("hub"), vinted: () => openVintedView(), books: () => openBooks(), purchases: () => openPurchases("hub"),
  ops: () => openOps(), settings: () => openSettings(), market: () => openMarket(), scan: () => resetScan(), result: () => resetScan(), history: () => openHistory(), capture: () => openCapture(null, "home"),
};
function openFromHash() {
  const name = location.hash.slice(1);
  const open = OPEN_BY_HASH[name] ?? OPEN_BY_HASH.home;
  routing = true;
  try {
    open();
  } finally {
    routing = false;
  }
}
window.addEventListener("popstate", () => {
  if (createSheet.open) createSheet.close();
  if (location.hash.slice(1) === currentView) return;
  if (!leaveCapture()) return history.pushState({ view: currentView }, "", `#${currentView}`);
  openFromHash();
});
$("s-go-ops").addEventListener("click", openOps);
$("o-go-market").addEventListener("click", openMarket);
$("o-go-settings").addEventListener("click", () => openSettings());

// ---------- Analytics: Marknad, Inköparen och Konkurrenter ----------
function openAnalytics(sub = "bi") {
  if (sub === "lots" || sub === "scout") return openScoutView();
  if (sub === "seller") return openCompetitors();
  if (sub === "models") return openModels();
  if (sub === "product") return openProductView();
  show("bi");
  loadBi();
  renderHomeWeek(); // marknadens vecka/månad, andel och topplista (flyttat från Hem)
}

function openOps() {
  show("ops");
  loadOps();
}

const sek = (n) => `${n.toFixed(2).replace(".", ",")} kr`;
function meter(id, share) {
  const bar = $(id);
  const p = Math.max(0, Math.min(1, share));
  bar.style.width = `${Math.round(p * 100)}%`;
  bar.className = p <= 0.05 ? "empty" : p <= 0.2 ? "low" : "";
}

// Veckoligan: måndag–söndag, placering, förändring sedan i går och förra veckans resultat.
let leagueWeek = 0;
let leaguePeriod = store.get("league_period", "week") === "month" ? "month" : "week";
let leagueMetric = store.get("league_metric", "revenue") === "count" ? "count" : "revenue";
const MEDALS = { 1: "1", 2: "2", 3: "3" };
const shortDate = (iso) => new Date(iso).toLocaleDateString("sv-SE", { weekday: "short", day: "numeric", month: "numeric", timeZone: "Europe/Stockholm" });

function paintHomeWeek(w) {
  if (!w?.market || !(w.week || w.month)) return;
  if ((w.period ?? "week") !== leaguePeriod || (w.metric ?? "revenue") !== leagueMetric) return; // svar för en annan flik
  const monthly = w.period === "month";
  const days = w.days || 7;
  const name = monthly ? w.label : `vecka ${w.week}`;
  $("h-week").hidden = false;
  for (const b of document.querySelectorAll("#h-week-period .chip")) b.classList.toggle("on", b.dataset.period === leaguePeriod);
  for (const b of document.querySelectorAll("#h-week-metric .chip")) b.classList.toggle("on", b.dataset.metric === leagueMetric);
  const byCount = leagueMetric === "count";
  for (const b of document.querySelectorAll("#h-week-period .chip")) {
  b.addEventListener("click", () => {
    leaguePeriod = b.dataset.period === "month" ? "month" : "week";
    store.set("league_period", leaguePeriod);
    leagueWeek = 0;
    renderHomeWeek();
  });
}
// ↻ Hämta senaste försäljningarna nu (all Schleich + ditt konto), högst var 10:e minut.
$("h-week-refresh").addEventListener("click", async () => {
  const btn = $("h-week-refresh");
  const note = $("h-week-refresh-status");
  btn.disabled = true;
  note.hidden = false;
  note.textContent = "Hämtar senaste försäljningarna från Tradera…";
  try {
    const r = await marketApi({ action: "league_refresh" });
    if (r.started) {
      note.textContent = "Hämtar – listan uppdateras om ungefär en minut.";
      setTimeout(async () => {
        await renderHomeWeek();
        note.textContent = "✓ Uppdaterad nyss.";
        setTimeout(() => (note.hidden = true), 8000);
      }, 75000);
    } else {
      note.textContent = r.running ? "Hämtningen pågår redan – listan uppdateras snart." : `Uppdaterades nyss – försök igen om ${r.wait_min} min.`;
      setTimeout(() => (note.hidden = true), 8000);
    }
  } catch (err) {
    note.textContent = `${err.message}`;
  } finally {
    setTimeout(() => (btn.disabled = false), 10000);
  }
});

for (const b of document.querySelectorAll("#h-week-metric .chip")) {
  b.addEventListener("click", () => {
    leagueMetric = b.dataset.metric === "count" ? "count" : "revenue";
    store.set("league_metric", leagueMetric);
    renderHomeWeek();
  });
}
for (const b of document.querySelectorAll("#h-week-tabs .chip")) {
    b.classList.toggle("on", Number(b.dataset.week) === leagueWeek);
    b.textContent = Number(b.dataset.week) === 0 ? (monthly ? "Denna månad" : "Denna vecka") : monthly ? "Förra månaden" : "Förra veckan";
  }
  $("h-week-title").textContent = monthly ? `${w.label[0].toUpperCase()}${w.label.slice(1)} ${w.year}` : `Vecka ${w.week}`;
  $("h-week-dates").textContent = `${shortDate(w.start)} – ${shortDate(w.end)}`;
  $("h-week-day").style.width = `${Math.round((100 * w.day) / days)}%`;
  $("h-week-day-note").textContent = w.final ? "Slutresultat" : w.day === days ? "Sista dagen" : `Dag ${w.day} av ${days}`;
  const trend = (now, prev) => (prev ? `${now >= prev ? "▲" : "▼"} ${Math.abs(Math.round((100 * (now - prev)) / prev))} % mot samma dag förra ${monthly ? "månaden" : "veckan"}` : "");
  $("h-week-mine").textContent = w.own ? String(w.mine.sold) : "–";
  $("h-week-mine-note").textContent = w.own ? [w.mine.revenue ? kr(w.mine.revenue) : "", w.final ? "" : trend(w.mine.sold, w.mine.prev)].filter(Boolean).join(" · ") : "Ditt konto kopplas vid nattens insamling";
  $("h-week-market").textContent = w.market.sold.toLocaleString("sv-SE");
  $("h-week-market-note").textContent = [w.market.revenue ? kr(w.market.revenue) : "", w.final ? "" : trend(w.market.sold, w.market.prev)].filter(Boolean).join(" · ");

  const me = (w.top ?? []).find((t) => t.own);
  const move = (m) => (m == null ? "ny" : m > 0 ? `▲${m}` : m < 0 ? `▼${-m}` : "–");
  let rankLine = "";
  if (me) {
    rankLine = w.final
      ? `${MEDALS[me.rank] ?? ""} ${me.rank === 1 ? `Du vann ${name}!` : `Du kom på plats ${me.rank} av ${w.sellers}`}`.trim()
      : `Plats ${me.rank} av ${w.sellers}` + (me.move ? ` ${move(me.move)} sedan i går` : "") +
        (w.mine.to_next
          ? ` · ${w.mine.to_next.unit === "kr" ? kr(w.mine.to_next.needed) : `${w.mine.to_next.needed} st`} till för att gå om ${w.mine.to_next.alias}`
          : me.rank === 1
            ? " · du leder!"
            : "");
  } else if (w.own) {
    rankLine = w.final ? `Ingen försäljning ${monthly ? "den månaden" : "den veckan"}.` : `Ingen försäljning än ${monthly ? "den här månaden" : "den här veckan"}.`;
  }
  $("h-week-rank").textContent = rankLine;
  $("h-week-share").textContent = w.own ? `Din andel: ${String(w.mine.share).replace(".", ",")} % av alla sålda` : "";

  const rows = [];
  let last = 0;
  for (const [i, t0] of (w.top ?? []).entries()) {
    const t = { ...t0, rank: Number(t0.rank) || i + 1 };
    if (t.rank > last + 1 && last) rows.push(Object.assign(document.createElement("li"), { className: "wk-gap", textContent: "…" }));
    last = t.rank;
    const li = document.createElement("li");
    if (t.own) li.className = "wk-me";
    const name = Object.assign(document.createElement("span"), { className: "wk-name" });
    const line = Object.assign(document.createElement("span"), { className: "wk-line", textContent: t.own ? `${t.alias || t.id} (du)` : t.alias || t.id });
    if (!w.final && "move" in t) {
      line.append(" ", Object.assign(document.createElement("i"), { className: `wk-move ${t.move > 0 ? "up" : t.move < 0 ? "down" : ""}`, textContent: move(t.move) }));
    }
    name.append(line);
    // Det som rankas står i fetstil; under namnet antal och snitt per sålt.
    const avg = t.sold ? Math.round((t.revenue || 0) / t.sold) : 0;
    name.append(Object.assign(document.createElement("small"), { className: "wk-sub", textContent: byCount ? `${kr(t.revenue || 0)} · ${avg} kr/st` : `${t.sold} st · ${avg} kr/st` }));
    li.append(
      Object.assign(document.createElement("span"), { className: "wk-rank", textContent: w.final && MEDALS[t.rank] ? MEDALS[t.rank] : String(t.rank) }),
      name,
      Object.assign(document.createElement("b"), { textContent: byCount ? `${t.sold} st` : kr(t.revenue || 0) }),
    );
    rows.push(li);
  }
  $("h-week-top").replaceChildren(...rows);

  const h = w.history;
  $("h-week-history").textContent = h
    ? [
        h.best ? `Bästa placering: ${h.best.rank} (${monthly ? h.best.label : `v${h.best.week}`})` : "",
        h.top3_streak >= 2 ? `${h.top3_streak} ${monthly ? "månader" : "veckor"} i rad i topp 3` : "",
      ].filter(Boolean).join(" · ")
    : "";
}

for (const b of document.querySelectorAll("#h-week-tabs .chip")) {
  b.addEventListener("click", () => {
    leagueWeek = Number(b.dataset.week);
    renderHomeWeek();
  });
}

async function renderHomeWeek() {
  const key = `league_cache_${leaguePeriod}_${leagueWeek}_${leagueMetric}`;
  paintHomeWeek(store.get(key, null));
  try {
    const w = await marketApi({ action: "league", period: leaguePeriod, offset: leagueWeek, metric: leagueMetric });
    store.set(key, w);
    paintHomeWeek(w);
  } catch {
    /* kortet visar senaste kända siffror */
  }
}

// Granska: modellens siffror ur databasen (sålt senaste 4 mån, säljgrad, till salu nu).
function renderReviewMarket(m) {
  const box = $("v-market");
  box.hidden = !m;
  if (!m) return;
  const el = (tag, cls, text) => Object.assign(document.createElement(tag), { className: cls, textContent: text });
  const stat = (label, value, note = "") => {
    const d = el("div", "vm-stat", "");
    d.append(el("span", "metric-label", label), el("b", "", value), el("small", "", note));
    return d;
  };
  const head = el("p", "metric-label vm-head", `${m.number} i databasen · senaste 4 mån`);
  const grid = el("div", "vm-grid", "");
  grid.append(
    stat("Sålda", String(m.sold), m.sell_through != null ? `${m.sell_through} % säljs` : ""),
    stat("Median", m.median ? kr(m.median) : "–", m.p25 && m.p75 && m.p25 !== m.p75 ? `${m.p25}–${m.p75} kr` : ""),
    stat("Till salu nu", String(m.active), m.active_low ? `från ${kr(m.active_low)}` : ""),
    stat("Tid till såld", m.days_to_sell != null ? `${m.days_to_sell} d` : "–", "median"),
  );
  const list = el("ul", "vm-recent", "");
  for (const r of m.recent ?? []) {
    const li = document.createElement("li");
    const a = Object.assign(el("a", "", ""), { href: r.url || "#", target: "_blank", rel: "noopener" });
    a.append(el("span", "", r.title), el("b", "", kr(r.price)), el("small", "", String(r.end_at ?? "").slice(0, 10)));
    li.append(a);
    list.append(li);
  }
  box.replaceChildren(head, grid, ...(m.recent?.length ? [el("p", "metric-label vm-head", "Senast sålda"), list] : []));
}


$("btn-settings-save").addEventListener("click", () => {
  store.set("token", $("s-token").value.trim());
  const s = getSettings();
  for (const input of $("s-fees").querySelectorAll("input")) {
    s.platforms[input.dataset.platform][input.dataset.key] = Number(input.value) || 0;
  }
  for (const input of $("s-fx").querySelectorAll("input")) s.fx[input.dataset.fx] = Number(input.value) || 0;
  s.vision = $("s-vision").checked;
  s.lens = $("s-lens").checked;
  s.tradera = $("s-tradera").checked;
  for (const input of $("s-rules").querySelectorAll("input[data-rule]")) {
    const n = Number(input.value);
    if (input.value !== "" && Number.isFinite(n) && n >= 0) s.decision[input.dataset.rule] = n;
  }
  s.listing.closing = $("s-closing").value.trim();
  const limit = Number($("s-google-limit").value);
  const spent = Number($("s-google-spent").value);
  if (Number.isFinite(limit) && limit >= 0) s.budget.google_limit = limit;
  // Ny avläsning: appen räknar bara med det som körts efter den här tidpunkten.
  if (Number.isFinite(spent) && spent >= 0 && (spent !== s.budget.google_spent || !s.budget.google_spent_at)) {
    s.budget.google_spent = spent;
    s.budget.google_spent_at = new Date().toISOString();
  }
  s.listing.schleich_category = $("s-schleich-category").value.trim();
  s.listing.schleich_condition = $("s-schleich-condition").value.trim();
  delete s.listing.schleich_attributes;
  s.listing.schleich_shipping = $("s-schleich-shipping").value.replace(/\s+/g, "");
  s.listing.eu_default = $("s-eu-default").checked;
  s.decision.small_brands = $("s-small-brands").value.split(",").map((b) => b.trim()).filter(Boolean);
  store.set("settings", s);
  $("s-test").textContent = "Sparat.";
});

$("btn-test").addEventListener("click", async () => {
  const token = $("s-token").value.trim();
  $("s-test").textContent = "Testar…";
  try {
    const res = await apiFetch("/api/ping?check=1", { headers: { "x-app-token": token } });
    const data = await res.json();
    if (!res.ok) throw new Error(felText(data.error) || `Fel ${res.status}`);
    store.set("token", token);
    const c = data.checks;
    const line = (name, check, configured) =>
      c ? `${check.ok ? "✓" : "✕"} ${name}: ${check.detail}` : `${configured ? "✓" : "–"} ${name}: ${configured ? "konfigurerat" : "inte konfigurerat"}`;
    $("s-test").textContent = [
      "✓ Lösenordet stämmer.",
      line(`Gemini (${data.gemini_model})`, c?.gemini, data.gemini),
      line("Google Lens (SerpApi)", c?.lens, data.lens),
      line("Tradera", c?.tradera, data.tradera),
      line("Bildsök (Cloud Vision)", c?.vision, data.vision),
      line("Google Sheet", c?.sheet, data.storage),
      data.mock ? "(testläge)" : "",
    ].join("\n");
  } catch (err) {
    $("s-test").textContent = `✕ ${err.message}`;
  }
});

// ---------- Marknadsdata ----------
// Bevakade säljare samlas in varje natt (Apps Script-timer → /api/marketdata).
let marketSellers = [];
let marketNiche = store.get("market_niche", "djur");
let marketFound = store.get(`market_found_${marketNiche}`, null);
// Insamlingen körs i bakgrunden på servern. Appen visar bara status (fliken
// Körningar) och uppdaterar listan var 5:e sekund medan den pågår.
let marketRun = null;
let marketPoll = null;

async function marketApi(body) {
  const res = await apiFetch("/api/marketdata", {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-app-token": getToken() },
    body: JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.ok) throw new Error(felText(data.error) || `Fel ${res.status}`);
  return data;
}

function openMarket() {
  show("market");
  renderFound();
  loadMarketSellers();
  loadDbStatus();
  loadSweepStatus();
  loadSuggestions();
}

// Förslag på konkurrenter: mest sålt Schleich enligt databasen.
const MIX_LABELS = { djur: "djur", smurfar: "smurfar", övrigt: "övrigt" };
let suggestions = null;
async function loadSuggestions() {
  $("m-suggest-status").textContent = suggestions ? "" : "Hämtar…";
  try {
    suggestions = (await marketApi({ action: "competitors", limit: 40 })).sellers ?? [];
    renderSuggestions();
  } catch (err) {
    $("m-suggest-status").textContent = `${err.message}`;
  }
}

function renderSuggestions() {
  if (!suggestions) return;
  const watchedIds = new Set(marketSellers.filter((s) => s.watched).map((s) => String(s.id)));
  const fresh = suggestions.filter((s) => !s.watched && !watchedIds.has(String(s.id))).length;
  $("m-suggest-status").textContent = suggestions.length ? `${suggestions.length} säljare med minst 10 Schleich-annonser – ${fresh} bevakas inte.` : "Inga säljare i databasen än – kör Hämta all Schleich nu.";
  $("m-suggest").replaceChildren(
    ...suggestions.map((s) => {
      const li = Object.assign(document.createElement("li"), { className: "m-row" });
      const t = Object.assign(document.createElement("div"), { className: "t" });
      const mix = (s.mix ?? []).map((m) => `${SERIES_LABELS[m.key] ?? MIX_LABELS[m.key] ?? m.key}\u00a0${m.share}\u00a0%`).join(", ");
      t.append(
        Object.assign(document.createElement("b"), { textContent: s.alias || `Säljare ${s.id}` }),
        Object.assign(document.createElement("small"), {
          textContent:
            `${s.sold} sålda${s.sold_90d ? ` (${s.sold_90d} senaste 90 dagarna)` : ""} av ${s.listings} annonser · ${s.active} aktiva` +
            (s.sell_through != null ? ` · säljgrad ${s.sell_through}\u00a0%` : "") +
            (s.median_sold ? ` · median ${kr(s.median_sold)}` : "") +
            (mix ? ` · mest ${mix}` : ""),
        }),
      );
      const on = s.watched || watchedIds.has(String(s.id));
      const niche = s.mix?.find((m) => m.key === "smurfar" || m.key === "djur")?.key ?? "djur";
      li.append(
        t,
        on
          ? Object.assign(document.createElement("span"), { className: "chip on", textContent: "✓ Bevakas" })
          : smallBtn("Bevaka", "chip", () => watchSeller({ id: s.id, alias: s.alias, total: s.listings, active: s.active, ended: (s.sold ?? 0) + (s.unsold ?? 0), niche }, true)),
      );
      return li;
    }),
  );
}
$("m-suggest-refresh").addEventListener("click", loadSuggestions);

// Schleich-insamlingen (hela Tradera): status, uppdateras medan den pågår.
let sweepPoll = null;
async function loadSweepStatus() {
  clearTimeout(sweepPoll);
  try {
    const { sweep: st } = await marketApi({ action: "sweep_status" });
    const when = (iso) => (iso ? new Date(iso).toLocaleString("sv-SE", { dateStyle: "short", timeStyle: "short" }) : "");
    $("m-sweep").disabled = Boolean(st?.running);
    $("m-sweep-status").textContent = !st
      ? "Har inte körts än."
      : st.running
        ? `Hämtar sedan ${when(st.started)} – det tar någon minut. Du kan stänga appen.`
        : st.status === "Klar"
          ? `✓ ${when(st.last)}: ${st.listings} annonser – ${st.summary}`
          : `${st.status} (${when(st.last)})`;
    if (st?.running && !$("view-market").hidden) sweepPoll = setTimeout(loadSweepStatus, 5000);
    else if (st?.status === "Klar") loadDbStatus();
  } catch (err) {
    $("m-sweep-status").textContent = `${err.message}`;
  }
}

$("m-sweep").addEventListener("click", async () => {
  $("m-sweep-status").textContent = "Startar…";
  try {
    await marketApi({ action: "sweep" });
  } catch (err) {
    $("m-sweep-status").textContent = `${err.message}`;
    return;
  }
  await loadSweepStatus();
});

// Databasen (D1): antal annonser och sålda per nisch.
async function loadDbStatus() {
  try {
    const { db } = await marketApi({ action: "db_status" });
    const niches = (db.niches ?? []).filter((n) => n.niche).map((n) => `${n.niche} ${n.listings} (${n.sold} sålda)`).join(", ");
    $("m-db-status").textContent =
      `${db.listings} annonser, varav ${db.sold} sålda${niches ? ` – ${niches}` : ""} · ${db.sellers} säljare · ${db.price_points} prispunkter` +
      (db.last_seen ? ` · senast uppdaterad ${new Date(db.last_seen).toLocaleString("sv-SE", { dateStyle: "short", timeStyle: "short" })}` : "");
  } catch (err) {
    $("m-db-status").textContent = `${err.message}`;
  }
}



async function loadMarketSellers() {
  if (!marketSellers.length) $("m-status").textContent = "Hämtar…";
  try {
    const data = await marketApi({ action: "status" });
    marketSellers = data.sellers ?? [];
    marketRun = data.run ?? null;
    renderRun();
    renderWatched();
    renderFound();
    renderSuggestions();
  } catch (err) {
    $("m-status").textContent = `${err.message}`;
  }
  // Uppdatera av sig själv medan en insamling pågår och vyn visas.
  clearTimeout(marketPoll);
  if (marketRun?.running && !$("view-market").hidden) marketPoll = setTimeout(loadMarketSellers, 5000);
}

const hhmm = (iso) => (iso ? new Date(iso).toLocaleTimeString("sv-SE", { hour: "2-digit", minute: "2-digit" }) : "");

function renderRun() {
  const r = marketRun;
  $("m-collect-all").disabled = Boolean(r?.running);
  if (!marketSellers.some((s) => s.watched)) return ($("m-status").textContent = "Inga bevakade säljare ännu. Lägg till med alias eller via Hitta konkurrenter.");
  if (r?.running) return ($("m-status").textContent = `Insamling pågår i bakgrunden – ${r.done} klara${r.left ? `, ${r.left} kvar` : ""}. Du kan stänga appen.`);
  if (r?.status === "Klar") return ($("m-status").textContent = `✓ Senaste insamlingen klar ${hhmm(r.last)}.`);
  if (r?.status === "Avbruten") return ($("m-status").textContent = `Senaste insamlingen stannade ${hhmm(r.last)}. Tryck Samla alla för att fortsätta.`);
  $("m-status").textContent = "";
}

const smallBtn = (text, cls, onClick) => {
  const b = Object.assign(document.createElement("button"), { type: "button", className: cls, textContent: text });
  b.addEventListener("click", onClick);
  return b;
};

function renderWatched() {
  const watched = marketSellers.filter((s) => s.watched);
  $("m-watched").replaceChildren(
    ...watched.map((s) => {
      const li = Object.assign(document.createElement("li"), { className: "m-row" });
      const t = Object.assign(document.createElement("div"), { className: "t" });
      const when = s.collected ? new Date(s.collected).toLocaleString("sv-SE", { dateStyle: "short", timeStyle: "short" }) : "inte ännu";
      t.append(
        Object.assign(document.createElement("b"), { textContent: s.alias }),
        Object.assign(document.createElement("small"), {
          textContent: `${s.in_db} annonser i databasen (${s.sold_in_db} sålda) · insamlad ${when}${s.niches?.length ? ` · ${s.niches.map((n) => NICHE_LABELS[n] ?? n).join(", ")}` : ""}`,
        }),
      );
      // Insamlad under pågående körning = klar; annars väntar den på sin tur.
      const fresh = marketRun?.started && s.collected >= marketRun.started;
      if (marketRun?.running) t.append(Object.assign(document.createElement("small"), { className: "result", textContent: fresh ? "✓ Insamlad nu" : "Väntar på sin tur…" }));
      if (s.error) t.append(Object.assign(document.createElement("small"), { className: "result err", textContent: `${s.error}` }));
      const acts = Object.assign(document.createElement("div"), { className: "acts" });
      const busy = Boolean(marketRun?.running);
      const collectBtn = smallBtn(busy ? "Pågår…" : "Samla nu", "chip", () => collectNow(s));
      collectBtn.disabled = busy;
      acts.append(collectBtn, smallBtn("✕", "chip", () => watchSeller(s, false)));
      li.append(t, acts);
      return li;
    }),
  );
}

const NICHE_LABELS = { djur: "Schleich-djur", smurfar: "Smurfar" };

function renderFound() {
  for (const b of document.querySelectorAll("#m-niche .chip")) b.classList.toggle("on", b.dataset.niche === marketNiche);
  if (!marketFound) {
    $("m-discover-status").textContent = "";
    $("m-found").replaceChildren();
    return;
  }
  const watchedIds = new Set(marketSellers.filter((s) => s.watched).map((s) => String(s.id)));
  $("m-discover-status").textContent = `${marketFound.sellers.length} säljare med minst 15 annonser (av ${marketFound.sellers_found} säljare och ${marketFound.scanned} annonser).`;
  $("m-found").replaceChildren(
    ...marketFound.sellers.map((s) => {
      const li = Object.assign(document.createElement("li"), { className: "m-row" });
      const t = Object.assign(document.createElement("div"), { className: "t" });
      t.append(
        Object.assign(document.createElement("b"), { textContent: s.alias }),
        Object.assign(document.createElement("small"), {
          textContent: `${s.total} annonser (${s.active} aktiva, ${s.ended} avslutade) · ${s.number_share} % nummer i rubriken${s.rating ? ` · betyg ${String(s.rating).replace(".", ",")}` : ""}`,
        }),
      );
      const on = watchedIds.has(String(s.id));
      li.append(t, on ? Object.assign(document.createElement("span"), { className: "chip on", textContent: "✓ Bevakas" }) : smallBtn("Bevaka", "chip", () => watchSeller(s, true)));
      return li;
    }),
  );
}

async function watchSeller(s, watch) {
  if (!watch && !confirm(`Sluta bevaka ${s.alias}? Annonserna som redan samlats in ligger kvar i Sheet.`)) return false;
  $("m-status").textContent = watch ? `Lägger till ${s.alias}…` : `Tar bort ${s.alias}…`;
  try {
    const res = await marketApi({ action: "watch", seller: { id: s.id, alias: s.alias, total: s.total, active: s.active, ended: s.ended, number_share: s.number_share, rating: s.rating, niche: s.niche }, watch });
    await loadMarketSellers();
    // Första insamlingen direkt, så att databasen inte står tom till i natt.
    if (watch) await collectNow(res.seller ?? s);
    return true;
  } catch (err) {
    $("m-status").textContent = `${err.message}`;
    return false;
  }
}

// Startar insamling i bakgrunden: en säljare (Samla nu) eller alla (Samla alla).
// Servern svarar direkt; listan uppdateras medan den pågår.
async function startCollect(only = null) {
  $("m-status").textContent = "Startar insamling…";
  try {
    const res = await marketApi({ action: "collect_all", ...(only ? { only } : {}) });
    if (res.running) $("m-status").textContent = "En insamling pågår redan – vänta tills den är klar.";
  } catch (err) {
    $("m-status").textContent = `${err.message}`;
    return;
  }
  await loadMarketSellers();
}

const collectNow = (s) => startCollect([String(s.id)]);

$("m-refresh").addEventListener("click", loadMarketSellers);
for (const b of document.querySelectorAll("#m-niche .chip")) {
  b.addEventListener("click", () => {
    marketNiche = b.dataset.niche;
    store.set("market_niche", marketNiche);
    marketFound = store.get(`market_found_${marketNiche}`, null);
    renderFound();
  });
}
$("m-collect-all").addEventListener("click", () => startCollect());
$("m-add").addEventListener("click", () => {
  const alias = $("m-alias").value.trim();
  if (alias) watchSeller({ alias }, true).then(() => ($("m-alias").value = ""));
});
$("m-discover").addEventListener("click", async () => {
  $("m-discover").disabled = true;
  $("m-discover-status").textContent = "Söker igenom Schleich-annonser på Tradera… (10–30 sekunder)";
  try {
    const niche = marketNiche;
    const found = await marketApi({ action: "discover", niche });
    store.set(`market_found_${niche}`, found);
    if (niche === marketNiche) marketFound = found;
    renderFound();
  } catch (err) {
    $("m-discover-status").textContent = `${err.message}`;
  } finally {
    $("m-discover").disabled = false;
  }
});

// ---------- Konkurrent ----------
// En säljares annonser per modellnummer. Senaste hämtningen sparas i telefonen.
let seller = store.get("seller", null);
let sellerSort = "sold";
let sellerShown = 40;
const sellerOpen = new Set();

function openSeller() {
  show("seller");
  $("k-alias").value = seller?.alias ?? store.get("seller_alias", "");
  renderSeller();
}

// Konkurrenter (Analytics): rullista med bevakade säljare först och sedan förslag
// från databasen. Välj en säljare så hämtas hans/hennes annonser och modeller.
let competitorList = store.get("competitors_cache", []);
async function openCompetitors() {
  openSeller();
  renderCompetitorPicker();
  try {
    const [c, st] = await Promise.all([marketApi({ action: "competitors", limit: 40 }), marketApi({ action: "status" }).catch(() => null)]);
    const fromDb = new Map((c.sellers ?? []).map((x) => [String(x.id), x]));
    const watched = (st?.sellers ?? []).filter((x) => x.watched).map((x) => ({ ...(fromDb.get(String(x.id)) ?? {}), id: String(x.id), alias: x.alias, watched: true }));
    const ids = new Set(watched.map((x) => x.id));
    competitorList = [...watched.sort((a, b) => (b.sold ?? 0) - (a.sold ?? 0)), ...(c.sellers ?? []).filter((x) => !ids.has(String(x.id)) && !x.watched)];
    store.set("competitors_cache", competitorList);
    renderCompetitorPicker();
  } catch (err) {
    $("k-status").textContent = `${err.message}`;
  }
}

function renderCompetitorPicker() {
  const sel = $("k-pick");
  const option = (x) => Object.assign(document.createElement("option"), { value: x.alias, textContent: `${x.alias}${x.sold != null ? ` · ${x.sold} sålda` : ""}` });
  const group = (label, list) => {
    const g = Object.assign(document.createElement("optgroup"), { label });
    g.append(...list.map(option));
    return g;
  };
  const watched = competitorList.filter((x) => x.watched);
  const others = competitorList.filter((x) => !x.watched);
  sel.replaceChildren(
    Object.assign(document.createElement("option"), { value: "", textContent: "Välj säljare…" }),
    ...(watched.length ? [group("Bevakade", watched)] : []),
    ...(others.length ? [group("Förslag (mest sålt Schleich)", others)] : []),
  );
  sel.value = competitorList.some((x) => x.alias === seller?.alias) ? seller.alias : "";
  renderWatchButton();
}

function renderWatchButton() {
  const x = competitorList.find((c) => c.alias === $("k-pick").value);
  $("k-watch").hidden = !x;
  if (!x) return;
  $("k-watch").textContent = x.watched ? "✓ Bevakas" : "Bevaka";
  $("k-watch").classList.toggle("on", Boolean(x.watched));
}

$("k-pick").addEventListener("change", () => {
  renderWatchButton();
  if (!$("k-pick").value) return;
  $("k-alias").value = $("k-pick").value;
  fetchSeller();
});

$("k-watch").addEventListener("click", async () => {
  const x = competitorList.find((c) => c.alias === $("k-pick").value);
  if (!x) return;
  if (!(await watchSeller({ id: x.id, alias: x.alias, total: x.listings, active: x.active, ended: (x.sold ?? 0) + (x.unsold ?? 0), niche: "djur" }, !x.watched))) return;
  x.watched = !x.watched;
  store.set("competitors_cache", competitorList);
  renderCompetitorPicker();
});

async function fetchSeller() {
  const alias = $("k-alias").value.trim();
  if (!alias) return ($("k-status").textContent = "Skriv säljarens alias (namnet som syns på Tradera).");
  store.set("seller_alias", alias);
  $("k-status").textContent = "Hämtar säljarens annonser från Tradera…";
  $("k-fetch").disabled = true;
  try {
    const res = await apiFetch("/api/seller", {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-app-token": getToken() },
      body: JSON.stringify({ alias }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.ok) throw new Error(felText(data.error) || `Fel ${res.status}`);
    seller = data;
    store.set("seller", data);
    sellerOpen.clear();
    sellerShown = 40;
    renderSeller();
  } catch (err) {
    $("k-status").textContent = `${err.message}`;
  } finally {
    $("k-fetch").disabled = false;
  }
}

const SELLER_SORT = {
  sold: (a, b) => b.sold - a.sold || (b.median_sold ?? 0) - (a.median_sold ?? 0),
  price: (a, b) => (b.median_sold ?? -1) - (a.median_sold ?? -1),
  rate: (a, b) => (b.ended >= 3) - (a.ended >= 3) || (b.sell_through ?? -1) - (a.sell_through ?? -1) || b.sold - a.sold,
  fast: (a, b) => (a.days_to_sell ?? 9999) - (b.days_to_sell ?? 9999) || b.sold - a.sold,
};

function renderSeller() {
  for (const b of document.querySelectorAll("#k-sort .chip")) b.classList.toggle("on", b.dataset.sort === sellerSort);
  $("k-body").hidden = !seller;
  if (!seller) return;
  const s = seller;
  const when = new Date(s.fetched_at).toLocaleString("sv-SE", { dateStyle: "short", timeStyle: "short" });
  $("k-status").textContent =
    `${s.alias}: ${s.total} annonser (${s.active} aktiva, ${s.ended} avslutade), äldsta slutdatum ${String(s.oldest).slice(0, 10)}. ` +
    `Modellnummer i ${s.with_number} av ${s.total}` +
    (s.number_from_text ? ` (${s.number_from_text} ur annonstexten)` : "") +
    (s.number_ambiguous ? `, ${s.number_ambiguous} osäkra (flera nummer i texten)` : "") +
    (s.with_description != null ? `. Annonstext för ${s.with_description} av ${s.total}` : "") +
    (s.detail?.fetched ? ` (${s.detail.fetched} hämtade en och en${s.detail.errors ? `, ${s.detail.errors} fel` : ""})` : "") +
    `. Hämtat ${when}.`;
  $("k-sold").textContent = String(s.sold);
  $("k-sold-note").textContent = s.sell_through != null ? `${s.sell_through} % av de avslutade såldes` : "";
  $("k-median").textContent = s.median_sold ? kr(s.median_sold) : "–";
  $("k-median-note").textContent = s.days_to_sell != null ? `median ${s.days_to_sell} dagar till försäljning` : "";
  $("k-prices").replaceChildren(
    ...s.prices.map((p) => Object.assign(document.createElement("span"), { className: "chip", textContent: `${kr(p.price)} × ${p.count}` })),
  );
  const q = $("k-filter").value.trim().toLowerCase();
  const models = s.models.filter((m) => !q || m.number.includes(q) || m.title.toLowerCase().includes(q)).sort(SELLER_SORT[sellerSort]);
  $("k-models").replaceChildren(
    ...models.slice(0, sellerShown).map((m) => {
      const li = document.createElement("li");
      const row = Object.assign(document.createElement("button"), { type: "button", className: "row" });
      const t = Object.assign(document.createElement("div"), { className: "t" });
      t.append(
        Object.assign(document.createElement("b"), {
          textContent: `${m.number} · ${m.title.replace(m.number, "").replace(/^schleich\s+/i, "").replace(/\s+/g, " ").trim()}`,
        }),
        Object.assign(document.createElement("small"), {
          textContent:
            `${m.sold} sålda av ${m.ended} avslutade${m.sell_through != null ? ` (${m.sell_through} %)` : ""}` +
            (m.days_to_sell != null ? ` · ${m.days_to_sell} d` : "") +
            (m.active ? ` · ${m.active} aktiva à ${kr(m.active_price)}` : ""),
        }),
      );
      const k = Object.assign(document.createElement("div"), { className: "k", textContent: m.median_sold ? kr(m.median_sold) : "–" });
      k.append(Object.assign(document.createElement("small"), { textContent: m.low != null && m.high !== m.low ? `${m.low}–${m.high}` : "" }));
      row.append(t, k);
      row.addEventListener("click", () => {
        if (sellerOpen.has(m.number)) sellerOpen.delete(m.number);
        else sellerOpen.add(m.number);
        renderSeller();
      });
      li.append(row);
      if (sellerOpen.has(m.number)) {
        const sub = Object.assign(document.createElement("ul"), { className: "sub" });
        for (const i of s.items.filter((x) => x.number === m.number)) {
          const a = Object.assign(document.createElement("a"), { href: i.url, target: "_blank", rel: "noopener" });
          const it = Object.assign(document.createElement("div"), { className: "t" });
          it.append(
            Object.assign(document.createElement("b"), { textContent: i.title }),
            Object.assign(document.createElement("small"), {
              textContent: `${i.sold ? "såld" : i.ended ? "ej såld" : "aktiv"} · ${i.type}${i.bids ? ` · ${i.bids} bud` : ""} · ${String(i.end).slice(0, 10)}`,
            }),
          );
          a.append(it, Object.assign(document.createElement("div"), { className: "k", textContent: i.price ? kr(i.price) : "–" }));
          const subLi = document.createElement("li");
          subLi.append(a);
          sub.append(subLi);
        }
        li.append(sub);
      }
      return li;
    }),
  );
  $("k-more").hidden = models.length <= sellerShown;
  const types = Object.entries(s.types).map(([t, n]) => `${n} ${t}`).join(", ");
  $("k-info").textContent =
    `${s.models.length} modellnummer. ${s.total - s.with_number} annonser saknar nummer och visas inte i listan. ` +
    (s.with_description != null ? `Annonstext fanns för ${s.with_description} av ${s.total}. ` : "") +
    `Typer: ${types}. Äldsta: ${String(s.oldest).slice(0, 10)}.` +
    (s.with_status < s.total ? ` Status saknades för ${s.total - s.with_status} annonser – där räknas bud eller minskat antal som sålt.` : "");
}

$("k-fetch").addEventListener("click", fetchSeller);
$("k-alias").addEventListener("keydown", (e) => e.key === "Enter" && fetchSeller());
$("k-filter").addEventListener("input", () => {
  sellerShown = 40;
  renderSeller();
});
$("k-more").addEventListener("click", () => {
  sellerShown += 40;
  renderSeller();
});
for (const b of document.querySelectorAll("#k-sort .chip")) {
  b.addEventListener("click", () => {
    sellerSort = b.dataset.sort;
    renderSeller();
  });
}

// ---------- Drift: körningar, anrop och databasen ----------
const RUN_INFO = {
  marknad: { label: "Nattlig säljarinsamling", every: 26 },
  schleich: { label: "All Schleich på Tradera", every: 26 },
  detaljer: { label: "Annonsdetaljer (beskrivning m.m.)", every: 26 },
};
// Gränser per dygn (Tradera per metod, D1 gratisnivå). Övriga visas som antal.
const USAGE_INFO = [
  { api: "tradera_search", label: "Tradera – sökningar", limit: 10000 },
  { api: "tradera_item", label: "Tradera – annonsdetaljer", limit: 10000 },
  { api: "scout_preview", label: "  varav bild och rubrik i Inköparen", limit: 500 },
  { api: "tradera_seller", label: "Tradera – säljarnas annonser", limit: 10000 },
  { api: "d1_rows", label: "Databasen – skrivna rader", limit: 1000000 },
  { api: "r2_put", label: "Bilder uppladdade till Cloudflare", limit: 3000 },
  { api: "d1_rows_listings", label: "  varav annonser" },
  { api: "d1_rows_snapshots", label: "  varav observationer" },
  { api: "d1_rows_prices", label: "  varav prishistorik" },
  { api: "d1_rows_links", label: "  varav produktkopplingar" },
  { api: "gemini", label: "Gemini (AI)" },
  { api: "serpapi", label: "Google Lens (SerpApi)" },
  { api: "vision", label: "Google Vision" },
  { api: "notis_telegram", label: "Notiser via Telegram" },
  { api: "notis_ntfy", label: "Notiser via ntfy (reserv)" },
  { api: "fel_notis", label: "Notiser som inte gick fram", bad: true },
  { api: "fel_bevakning", label: "Fel i bevakningen", bad: true },
];
const SERIES_LABELS = {
  bayala: "Bayala", eldrador: "Eldrador", wizarding_world: "Harry Potter", riddare: "Riddartiden", vilda_vastern: "Vilda Västern",
  peanuts: "Snobben", star_wars: "Star Wars", smurfar: "Smurfar", horse_club: "Horse Club", wild_life: "Wild Life", farm_world: "Farm World", dinosaurs: "Dinosaurs",
};
const nf = (n) => Number(n ?? 0).toLocaleString("sv-SE");
const ago = (iso) => {
  const min = Math.round((Date.now() - Date.parse(iso)) / 60000);
  return min < 1 ? "nyss" : min < 60 ? `${min} min sedan` : min < 48 * 60 ? `${Math.round(min / 60)} h sedan` : `${Math.round(min / 1440)} dagar sedan`;
};
const fmtTime = (iso) => (iso ? new Date(iso).toLocaleString("sv-SE", { dateStyle: "short", timeStyle: "short" }) : "–");
const duration = (a, b) => {
  if (!a || !b) return "";
  const s = Math.round((Date.parse(b) - Date.parse(a)) / 1000);
  return s < 90 ? `${s} s` : `${Math.round(s / 60)} min`;
};

// Hälsokontroller: ok / warn / bad med en mening var.
function opsHealth(d) {
  const out = [];
  const w = d.watcher;
  if (!w) out.push(["bad", "Bevakningen svarar inte."]);
  else if (w.paused) out.push(["warn", "Bevakningen är pausad."]);
  else if (!w.stats?.last_poll || Date.now() - Date.parse(w.stats.last_poll) > 3 * 60000) out.push(["bad", `Bevakningen har inte sökt sedan ${w.stats?.last_poll ? ago(w.stats.last_poll) : "start"}.`]);
  else out.push(["ok", `Bevakningen söker – senast ${ago(w.stats.last_poll)}.`]);
  if (w?.last_error && Date.now() - Date.parse(w.last_error.at) < 6 * 3600000) out.push(["warn", `Fel i bevakningen ${ago(w.last_error.at)}: ${w.last_error.message}`]);
  if (w && !w.telegram?.linked) out.push(["warn", "Telegram är inte kopplat – notiserna går via ntfy."]);
  else if (w?.telegram?.error) out.push(["warn", `Telegram: ${w.telegram.error}`]);
  for (const [name, info] of Object.entries(RUN_INFO)) {
    const last = d.runs?.[name]?.[0];
    if (!last) out.push(["warn", `${info.label}: ingen körning registrerad än.`]);
    else if (last.status === "Pågår" && Date.now() - Date.parse(last.updated_at || last.started_at) > 15 * 60000) out.push(["bad", `${info.label} har stannat (startade ${ago(last.started_at)}).`]);
    else if (/^Fel/.test(last.status ?? "")) out.push(["bad", `${info.label}: ${last.status}`]);
    else if (Date.now() - Date.parse(last.started_at) > info.every * 3600000) out.push(["bad", `${info.label} har inte körts sedan ${ago(last.started_at)}.`]);
    else if (/fel/.test(last.status ?? "")) out.push(["warn", `${info.label}: ${last.status}`]);
    else out.push(["ok", `${info.label}: ${last.status === "Pågår" ? "pågår" : `klar ${ago(last.finished_at ?? last.started_at)}`}.`]);
  }
  const today = new Date().toISOString().slice(0, 10);
  for (const u of USAGE_INFO.filter((x) => x.limit)) {
    const n = d.usage?.find((r) => r.day === today && r.api === u.api)?.count ?? 0;
    if (n > u.limit * 0.8) out.push([n >= u.limit ? "bad" : "warn", `${u.label}: ${nf(n)} av ${nf(u.limit)} i dag.`]);
  }
  const oa = d.own_auth;
  if (oa) {
    const left = oa.expires ? (Date.parse(oa.expires) - Date.now()) / 86400000 : null;
    if (!oa.connected) out.push(["warn", "Ditt Tradera-konto är inte kopplat – koppla under Inköp för exakta försäljningspriser."]);
    else if (left != null && left < 0) out.push(["bad", "Nyckeln till ditt Tradera-konto har gått ut – koppla igen under Inköp."]);
    else if (left != null && left < 30) out.push(["warn", `Nyckeln till ditt Tradera-konto går ut om ${Math.ceil(left)} dagar – koppla igen under Inköp.`]);
    else if (oa.synced_at && Date.now() - Date.parse(oa.synced_at) > 36 * 3600000) out.push(["warn", `Dina ordrar hämtades senast ${ago(oa.synced_at)}.`]);
    else out.push(["ok", `Ditt Tradera-konto: ${oa.sales} försäljningar${oa.synced_at ? `, hämtade ${ago(oa.synced_at)}` : ""}.`]);
  }
  if (d.db?.unresolved > 1000) out.push(["warn", `${nf(d.db.unresolved)} avslutade Köp nu-annonser väntar på utfall.`]);
  return out;
}

// Stapeldiagram (en serie): tunna staplar med rundade toppar, 2 px mellanrum,
// baslinje, högsta värdet som skala. Tryck/hovra på en stapel visar värdet.
// labels: etikett under varje stapel (eller varannan) och värdet ovanför.
function barChart(points, { unit = "", labels = false } = {}) {
  const wrap = Object.assign(document.createElement("div"), { className: "bars" });
  if (!points.length) {
    wrap.append(Object.assign(document.createElement("p"), { className: "hint", textContent: "Ingen data än." }));
    return wrap;
  }
  const W = 320, H = labels ? 132 : 120, PAD_TOP = labels ? 18 : 14, PAD_BOTTOM = labels ? 20 : 18;
  const max = Math.max(...points.map((p) => p.value), 1);
  const step = W / points.length;
  const barW = Math.max(2, step - 2);
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  svg.setAttribute("viewBox", `0 0 ${W} ${H}`);
  svg.setAttribute("role", "img");
  const caption = Object.assign(document.createElement("p"), { className: "bars-caption" });
  const setCaption = (p) => (caption.textContent = p ? `${p.label}: ${nf(p.value)}${unit}` : `Högst ${nf(max)}${unit} · ${points[0].label} – ${points[points.length - 1].label}`);
  const base = H - PAD_BOTTOM;
  const line = document.createElementNS(ns, "line");
  Object.entries({ x1: 0, x2: W, y1: base + 0.5, y2: base + 0.5, class: "bars-axis" }).forEach(([k, v]) => line.setAttribute(k, v));
  svg.append(line);
  points.forEach((p, i) => {
    const h = p.value ? Math.max(2, ((base - PAD_TOP) * p.value) / max) : 0;
    const x = i * step + (step - barW) / 2;
    const r = Math.min(4, barW / 2, h);
    const g = document.createElementNS(ns, "g");
    if (h) {
      const bar = document.createElementNS(ns, "path");
      const y = base - h;
      bar.setAttribute("d", `M${x},${base} V${y + r} Q${x},${y} ${x + r},${y} H${x + barW - r} Q${x + barW},${y} ${x + barW},${y + r} V${base} Z`);
      bar.setAttribute("class", "bars-bar");
      g.append(bar);
    }
    if (labels) {
      const every = points.length > 10 ? 2 : 1;
      const lx = x + barW / 2;
      if (i % every === 0) {
        const tl = document.createElementNS(ns, "text");
        Object.entries({ x: lx, y: H - 6, "text-anchor": "middle", class: "bars-tick" }).forEach(([k, v]) => tl.setAttribute(k, v));
        tl.textContent = p.label;
        g.append(tl);
        if (h) {
          const tv = document.createElementNS(ns, "text");
          Object.entries({ x: lx, y: base - h - 4, "text-anchor": "middle", class: "bars-value" }).forEach(([k, v]) => tv.setAttribute(k, v));
          tv.textContent = p.value;
          g.append(tv);
        }
      }
    }
    // Träffytan är hela kolumnen, större än stapeln.
    const hit = document.createElementNS(ns, "rect");
    Object.entries({ x: i * step, y: 0, width: step, height: H, fill: "transparent" }).forEach(([k, v]) => hit.setAttribute(k, v));
    const title = document.createElementNS(ns, "title");
    title.textContent = `${p.label}: ${nf(p.value)}${unit}`;
    hit.append(title);
    hit.addEventListener("pointerenter", () => setCaption(p));
    hit.addEventListener("click", () => setCaption(p));
    g.append(hit);
    svg.append(g);
  });
  svg.addEventListener("pointerleave", () => setCaption(null));
  const labelRow = Object.assign(document.createElement("div"), { className: "bars-labels" });
  labelRow.append(Object.assign(document.createElement("span"), { textContent: points[0].label }), Object.assign(document.createElement("span"), { textContent: points[points.length - 1].label }));
  setCaption(null);
  wrap.append(caption, svg);
  if (!labels) wrap.append(labelRow);
  return wrap;
}

// Dagar utan nya annonser fylls med 0, så att tiden blir rätt.
function dailySeries(rows, days = 30) {
  const by = Object.fromEntries((rows ?? []).map((r) => [r.day, r.n]));
  return Array.from({ length: days }, (_, i) => {
    const day = new Date(Date.now() - (days - 1 - i) * 86400000).toISOString().slice(0, 10);
    return { label: day.slice(5), value: by[day] ?? 0 };
  });
}

// Drift: ett kort per extern källa i Inköparen (docs/EXTERNA-KALLOR.md).
const EXT_MODE = { off: "Avstängd", import: "Import", shadow: "Provläge (fynden syns under Äldre)", live: "Igång" };
const EXT_BUTTONS = { off: "Av", shadow: "Prov", live: "Igång" };
const EXT_ERROR = { tom_sida: "sidan var tom", nekad: "källan nekade", for_manga_anrop: "för många anrop", timeout: "svarade inte i tid", lasfel: "gick inte att läsa", verifiering_eller_inloggning: "krävde verifiering eller inloggning", fel_adress: "fel adress", fel_sortering: "fel sortering", fel_filter: "fel filter", pris_bortfall: "priser saknades", for_stor_sida: "sidan var för stor" };
const EXT_BLOCK = { notiser_av: "notiser avstängda", over_tak: "över pristaket", ej_tydlig: "inte tydligt parti", uppsamlad: "uppsamlad", aldre_annons: "äldre än ett dygn", betald_placering: "betald placering", lage_shadow: "provläge", lage_import: "import", timtak: "timtaket nått", tak_noll: "pristak 0" };
// Notiserna i provläge: vad som skulle ha skickats och vad som stoppades (docs/NOTISER.md).
const NOTICE_SENT = { direkt: "A och B direkt", saljarnotis: "samlat per säljare", dygnsnotis: "C samlat per dygn" };
const NOTICE_HELD = { sokord: "bara sökord", bort: "bortsorterade", samlas: "C, till dygnsnotisen", saljare: "över säljartaket", timtak: "över timtaket" };
function noticeCard(n) {
  if (!n) return [];
  const el = (tag, className, textContent) => Object.assign(document.createElement(tag), { className, textContent });
  const c = el("div", "metric wide ops-run notice-card", "");
  const from = new Date(Date.now() - 6 * 86400000).toLocaleDateString("sv-SE");
  const total = (k) => Object.entries(n.days).filter(([d]) => d >= from).reduce((s, [, x]) => s + (x[k] ?? 0), 0);
  const list = (names) => Object.entries(names).map(([k, text]) => `${text} ${nf(total(k))}`).join(", ");
  const sum = Object.keys(NOTICE_SENT).reduce((s, k) => s + total(k), 0);
  c.append(
    el("span", "metric-label", `Notiser från Tradera · ${n.live ? "påslagna" : "provläge"}`),
    el("span", "metric-note", `${n.live ? "Skickas till Telegram." : "Inget skickas. Så här hade det blivit."} Senaste 7 dygnen: ${nf(sum)} ${sum === 1 ? "notis" : "notiser"} (${list(NOTICE_SENT)}). Utan egen notis: ${list(NOTICE_HELD)}.`),
  );
  for (const r of n.log) {
    const row = el("div", "ops-run-row", "");
    const sent = r.outcome in NOTICE_SENT;
    row.append(el("b", "", `${fmtTime(r.at)} · ${sent ? "Notis" : "Ingen egen notis"}: ${NOTICE_SENT[r.outcome] ?? NOTICE_HELD[r.outcome]}${r.n ? ` (${nf(r.n)})` : ""}`));
    if (r.id) {
      row.append(Object.assign(el("a", "", `${r.prio ? `${r.prio} · ` : ""}Köp nu ${nf(r.kr)} kr · Öppna på Tradera`), { href: `https://www.tradera.com/item/${r.id}`, target: "_blank", rel: "noopener" }));
      row.append(el("small", "", r.why ?? ""));
    }
    c.append(row);
  }
  return [c];
}
function externalCards(ext) {
  const card = (label, text) => {
    const c = Object.assign(document.createElement("div"), { className: "metric wide ops-run" });
    c.append(Object.assign(document.createElement("span"), { className: "metric-label", textContent: label }), Object.assign(document.createElement("span"), { className: "metric-note", textContent: text }));
    return c;
  };
  if (!ext) return [];
  if (ext.error) return [card("Blocket och Vinted", `Kunde inte läsas: ${ext.error}`)];
  return ext.sources.map((x) => {
    const r = x.last_run ?? {};
    const parts = [x.halted ? `Stoppad: ${EXT_ERROR[x.halted] ?? x.halted}. Välj läge för att starta igen` : (EXT_MODE[x.mode] ?? x.mode)];
    if (ext.budget.full && ["shadow", "live"].includes(x.mode)) parts.push("Läser inte: dygnets skrivtak är nått");
    if (x.unfinished) parts.push("Senaste läsningen avbröts innan den sparades");
    if (x.next_at) parts.push(`nästa försök ${fmtTime(x.next_at)}`);
    if (x.stale) parts.push("Föråldrad");
    if (x.last_complete) parts.push(`senast klar ${ago(x.last_complete)}`);
    if (x.last_attempt && x.last_attempt !== x.last_complete) parts.push(`senaste försök ${ago(x.last_attempt)}`);
    if (x.last_error) parts.push(`fel: ${EXT_ERROR[x.last_error.reason] ?? x.last_error.reason}${x.error_since ? ` sedan ${fmtTime(x.error_since)}` : ""}`);
    if (x.last_run) parts.push(`${nf(r.unique)} annonser senast, ${nf(r.duplicates)} dubbletter${r.price_missing != null ? `, ${nf(r.price_missing)} utan pris` : ""}`);
    if (x.gap) parts.push("möjlig lucka");
    parts.push(`${nf(x.open)} att granska`);
    if (x.manual) parts.push(`${nf(x.manual)} manuella`);
    if (x.today) {
      parts.push(`${nf(x.today.new)} nya i dag`);
      const b = Object.entries(x.today.blocked).map(([k, n]) => `${EXT_BLOCK[k] ?? k} ${n}`);
      if (b.length) parts.push(`ingen notis: ${b.join(", ")}`);
    }
    const sent = Object.entries({ skickad: "skickade", misslyckad: "misslyckade", osaker: "osäkra" }).filter(([k]) => x.sent?.[k]).map(([k, t]) => `${nf(x.sent[k])} ${t}`);
    if (sent.length) parts.push(`notiser senaste dygnet: ${sent.join(", ")}`);
    parts.push(`${nf(ext.budget.used)} av ${nf(ext.budget.max)} databasrader i dag (båda källorna)`);
    const c = card(`Inköparen · ${x.name}`, parts.join(" · "));
    const row = Object.assign(document.createElement("div"), { className: "chips ext-ctl" });
    const button = (text, on, change) => {
      const b = Object.assign(document.createElement("button"), { type: "button", className: `chip${on ? " on" : ""}`, textContent: text });
      b.setAttribute("aria-pressed", String(on));
      b.addEventListener("click", async () => {
        for (const o of row.querySelectorAll("button")) o.disabled = true;
        try {
          const r = await marketApi({ action: "scout", op: "scout_source", v: 2, source: x.source, ...change });
          const cards = externalCards(r.external);
          document.querySelectorAll("#o-runs .ext-card").forEach((old, i) => old.replaceWith(cards[i]));
        } catch (err) {
          for (const o of row.querySelectorAll("button")) o.disabled = false;
          c.querySelector(".metric-note").textContent = `Ändringen sparades inte: ${err.message}`;
        }
      });
      return b;
    };
    row.append(...Object.entries(EXT_BUTTONS).map(([mode, text]) => button(text, x.mode === mode && !x.halted, { mode })), button(x.alerts ? "Notiser på" : "Notiser av", x.alerts, { alerts: !x.alerts }));
    c.classList.add("ext-card");
    c.append(row);
    return c;
  });
}

// Drift: uppföljningen av Blockets sökning utan sortering, 14 dagar efter bytet.
const minutes = (m) => (m == null ? "–" : m < 90 ? `${nf(m)} min` : m < 2880 ? `${nf(Math.round(m / 60))} h` : `${nf(Math.round(m / 1440))} dagar`);
function followCard(f) {
  if (!f) return [];
  const el = (tag, props) => Object.assign(document.createElement(tag), props);
  const c = el("div", { className: "metric wide ops-run", id: "o-follow" });
  const day = (iso) => new Date(iso).toLocaleDateString("sv-SE", { day: "numeric", month: "short" });
  const { before: b, after: a } = f;
  c.append(
    el("span", { className: "metric-label", textContent: "Inköparen · Blocket utan sortering" }),
    el("span", { className: "metric-note", textContent: `${f.done ? "Uppföljningen är klar" : `Uppföljning ${nf(Math.floor(a.days))} av 14 dagar, klar ${day(f.until)}`} · bytt ${day(f.since)}` }),
  );
  const num = (x) => (x == null ? "–" : nf(x));
  const change = (x, y) => (x == null || !y ? "–" : `${x >= y ? "+" : "−"}${nf(Math.abs(Math.round((x / y - 1) * 100)))} %`);
  const table = el("table", { className: "ops-table" });
  const row = (tag, cells) => {
    const tr = el("tr", {});
    tr.append(...cells.map((t, i) => el(i ? tag : "th", { textContent: t })));
    return tr;
  };
  table.append(
    row("th", ["Per dygn", `Före (${nf(b.days)} d)`, "Efter", "Skillnad"]),
    row("td", ["Nya annonser", num(b.new_per_day), num(a.new_per_day), change(a.new_per_day, b.new_per_day)]),
    row("td", ["Relevanta", num(b.relevant_per_day), num(a.relevant_per_day), change(a.relevant_per_day, b.relevant_per_day)]),
  );
  const notes = [
    `Hittills ${nf(a.new)} nya, varav ${nf(a.relevant)} relevanta.`,
    a.aged ? `Publicering till upptäckt: ${minutes(a.median_min)} i median. ${nf(a.fresh)} av ${nf(a.aged)} hittades inom ett dygn.` : "Tid från publicering till upptäckt visas när nya annonser har kommit in.",
    ...(f.takeover ? [`${nf(f.takeover)} äldre annonser dök upp vid bytet och räknas inte med.`] : []),
  ];
  c.append(table, ...notes.map((t) => el("span", { className: "metric-note", textContent: t })));
  if (f.days.length) c.append(barChart(f.days.map((d) => ({ label: d.day.slice(8), value: d.new })), { unit: " nya", labels: true }));
  return [c];
}

// Drift: analyskön och schablonerna till Inköparens kalkyl (docs/ANALYSKO.md).
const AN_FIELDS = [["horse", "Häst, kr"], ["rider", "Ryttare, kr"], ["person", "Övrig människa, kr"], ["foal", "Föl, kr"], ["unknown", "Okänd figur, kr"], ["accessory", "Tillbehör, kr"], ["shipping", "Okänd frakt, kr"], ["sale_fee_percent", "Försäljningsavgift, %"], ["risk_percent", "Riskreserv, %"], ["buyer_fee_percent", "Okänt köparskydd, %"], ["model_min_sales", "Minst antal sålda för modellpris"]];
const CLASS_TEXT = { direkt: "direkt", normal: "övriga", lag: "auktioner" };
const span = (s) => (s < 90 ? `${nf(s)} s` : `${nf(Math.round(s / 60))} min`);
const visionNote = ({ enabled, jobs: j, seconds, max_seconds, error, starts, start_seconds, answers }) =>
  !enabled ? "bildanalysen avstängd" : `bilder: ${nf(j.klar ?? 0)} klara, ${nf((j.vantar ?? 0) + (j.pagar ?? 0))} väntar, ${nf(j.fel ?? 0)} fel, ${nf(Math.round(seconds / 60))} av ${nf(Math.round(max_seconds / 60))} min i dag${seconds > max_seconds - 90 ? " (vilar till i morgon)" : ""}${error && j.fel ? ` (${error})` : ""}${starts ? ` · ${nf(starts)} starter, ${nf(Math.round(start_seconds / starts))} s per start` : ""}${Object.keys(answers ?? {}).length ? ` · svarstid senaste dygnet (median): ${Object.entries(CLASS_TEXT).filter(([k]) => answers[k]).map(([k, t]) => `${t} ${span(answers[k].median)}`).join(", ")}` : ""}`;
function analysisCard(a) {
  if (!a) return [];
  const el = (tag, props) => Object.assign(document.createElement(tag), props);
  const c = el("div", { className: "metric wide ops-run", id: "o-analysis" });
  const note = el("span", { className: "metric-note" });
  c.append(el("span", { className: "metric-label", textContent: "Inköparen · Automatisk värdering" }), note);
  if (a.error) {
    note.textContent = `Kunde inte läsas: ${a.error}`;
    return [c];
  }
  const j = a.jobs;
  const rest = a.resting ? `${nf(a.resting)} äldre köjobb vilar` : null;
  note.textContent = !a.enabled ? [
    `Pausad${a.paused_at ? ` sedan ${fmtTime(a.paused_at)}` : ""}`,
    "bevakning, vanliga notiser och Snabbvärdera fortsätter",
    rest,
    `${nf(a.forecasts)} sparade värderingar finns kvar`,
    "när du slår på den värderas bara annonser som hittas därefter",
  ].filter(Boolean).join(" · ") : [
    "Igång",
    rest,
    a.full ? "Vilar: dygnets skrivtak är nått" : a.today.used >= a.today.max ? "Vilar: dygnets tak är nått" : null,
    `senaste två dygnen: ${nf(j.klar ?? 0)} klara, ${nf((j.vantar ?? 0) + (j.pagar ?? 0))} väntar, ${nf(j.fel ?? 0)} fel`,
    `${nf(a.calculated)} med kalkyl, ${nf(a.no_count)} utan antal`,
    `${nf(a.today.used)} av ${nf(a.today.max)} analyser i dag`,
    a.vision ? visionNote(a.vision) : null,
    a.forecasts != null ? `${nf(a.forecasts)} sparade värderingar` : null,
    `${nf(a.model_prices)} modeller med eget pris`,
    a.last_at ? `senast ${ago(a.last_at)}` : null,
  ].filter(Boolean).join(" · ");
  const save = async (change, ctl) => {
    ctl.disabled = true;
    try {
      const r = await marketApi({ action: "scout", op: "analysis_save", ...change });
      const next = analysisCard(r.analysis)[0];
      next.querySelector("details").open = Boolean(change.values);
      c.replaceWith(next);
    } catch (err) {
      ctl.disabled = false;
      note.textContent = `Ändringen sparades inte: ${err.message}`;
    }
  };
  const row = el("div", { className: "chips ext-ctl" });
  const onoff = el("button", { type: "button", className: `chip${a.enabled ? " on" : ""}`, id: "an-auto", textContent: a.enabled ? "Automatisk värdering på" : "Automatisk värdering av" });
  onoff.setAttribute("aria-pressed", String(a.enabled));
  onoff.addEventListener("click", () => save({ enabled: !a.enabled }, onoff));
  row.append(onoff);
  if (a.vision) {
    const v = a.vision.enabled;
    const img = el("button", { type: "button", className: `chip${v ? " on" : ""}`, id: "an-vision", textContent: v ? "Bilder på" : "Bilder av" });
    img.setAttribute("aria-pressed", String(v));
    img.addEventListener("click", () => save({ vision: !v }, img));
    row.append(img);
  }
  const box = el("details", { className: "an-values" });
  const form = el("form");
  for (const [key, label] of AN_FIELDS) {
    const l = el("label", { className: "field" });
    l.append(el("span", { textContent: label }), el("input", { type: "number", name: key, min: "0", step: "1", required: true, inputMode: "numeric", value: String(a.values[key]) }));
    form.append(l);
  }
  const ok = el("button", { type: "submit", className: "primary", textContent: "Spara schabloner" });
  form.append(ok);
  form.addEventListener("submit", (e) => {
    e.preventDefault();
    save({ values: Object.fromEntries(AN_FIELDS.map(([key]) => [key, Number(form.elements[key].value)])) }, ok);
  });
  box.append(el("summary", { textContent: "Schabloner" }), form);
  c.append(row, box);
  return a.gemini ? [c, geminiCard(a.gemini)] : [c];
}

// Gemini: huvudbrytaren, en brytare per marknadsplats och månadens kostnad mot taket du själv sätter.
const GEMINI_SOURCES = { tradera: "Tradera", vinted: "Vinted", blocket: "Blocket" };
function geminiCard(g) {
  const el = (tag, props) => Object.assign(document.createElement(tag), props);
  const c = el("div", { className: "metric wide ops-run", id: "o-gemini" });
  const kr = (ukr) => (ukr / 1e6).toLocaleString("sv-SE", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const share = g.spent_ukr / g.cap_ukr;
  const note = el("span", { className: "metric-note", textContent: [
    g.full ? "Månadens tak är nått" : share >= 0.8 ? "Över 80 % av månadens tak" : g.enabled ? "På, används bara när du själv startar en analys" : "Avstängd",
    `${g.month}: ${kr(g.spent_ukr)} av ${kr(g.cap_ukr)} kr`, `${nf(g.runs)} anrop${g.failed ? `, ${nf(g.failed)} fel` : ""}`, `${g.model}, prompt ${g.prompt_version}`,
  ].join(" · ") });
  const row = el("div", { className: "chips ext-ctl" });
  const b = el("button", { type: "button", className: `chip${g.enabled ? " on" : ""}`, id: "an-gemini", textContent: g.enabled ? "Gemini på" : "Gemini av" });
  b.setAttribute("aria-pressed", String(g.enabled));
  const save = async (change, ctl) => {
    ctl.disabled = true;
    try {
      const r = await marketApi({ action: "scout", op: "analysis_save", ...change });
      c.replaceWith(geminiCard(r.analysis.gemini));
    } catch (err) {
      ctl.disabled = false;
      note.textContent = `Ändringen sparades inte: ${err.message}`;
    }
  };
  b.addEventListener("click", () => {
    if (!g.enabled && !confirm("Slå på Gemini?\n\nBilder du själv startar en analys av skickas då till Google och kan lagras där i upp till 55 dagar. Kontrollera först att Google-projektet har aktiv fakturering.")) return;
    save({ gemini: !g.enabled }, b);
  });
  row.append(b);
  const sources = el("div", { className: "chips ext-ctl" });
  for (const [k, name] of Object.entries(g.sources ? GEMINI_SOURCES : {})) {
    const on = g.sources[k];
    const s = el("button", { type: "button", className: `chip${on ? " on" : ""}`, id: `an-gemini-${k}`, textContent: `${name} ${on ? "på" : "av"}` });
    s.setAttribute("aria-pressed", String(on));
    s.setAttribute("aria-label", `Gemini för bilder från ${name}`);
    s.addEventListener("click", () => {
      if (k === "tradera" && !on && !confirm("Låta bilder från Tradera skickas till Gemini?\n\nTraderas villkor tillåter det bara när du själv ber om det för en annons, och bara om Google inte använder bilderna för träning. Det kräver att Google-projektet har aktiv fakturering.")) return;
      save({ gemini_sources: { [k]: !on } }, s);
    });
    sources.append(s);
  }
  const form = el("form", { className: "chips ext-ctl", id: "an-gemini-cap" });
  const field = el("label", { className: "field" });
  const [min, max] = g.cap_kr ?? [1, 500];
  field.append(el("span", { textContent: "Högst per månad, kr" }), el("input", { type: "number", name: "cap", min: String(min), max: String(max), step: "1", required: true, inputMode: "numeric", value: String(Math.round(g.cap_ukr / 1e6)) }));
  const ok = el("button", { type: "submit", className: "chip", textContent: "Spara tak" });
  form.append(field, ok);
  form.addEventListener("submit", (e) => {
    e.preventDefault();
    save({ gemini_cap_kr: Number(form.elements.cap.value) }, ok);
  });
  c.append(el("span", { className: "metric-label", textContent: "Inköparen · Gemini" }), note, row, sources, form);
  return c;
}

function renderOps(d) {
  $("o-health").replaceChildren(
    ...opsHealth(d).map(([level, text]) => {
      const li = Object.assign(document.createElement("li"), { className: `ops-${level}` });
      li.append(Object.assign(document.createElement("span"), { className: "ops-icon", textContent: level === "ok" ? "✓" : level === "warn" ? "!" : "✕" }), Object.assign(document.createElement("span"), { textContent: text }));
      return li;
    }),
  );
  paintOpsNote(d);

  // Körningar: de tre senaste per typ + bevakningen.
  const runCards = Object.entries(RUN_INFO).map(([name, info]) => {
    const card = Object.assign(document.createElement("div"), { className: "metric wide ops-run" });
    card.append(Object.assign(document.createElement("span"), { className: "metric-label", textContent: info.label }));
    const runs = d.runs?.[name] ?? [];
    if (!runs.length) card.append(Object.assign(document.createElement("span"), { className: "metric-note", textContent: "Ingen körning registrerad än." }));
    for (const r of runs) {
      const row = Object.assign(document.createElement("div"), { className: "ops-run-row" });
      row.append(
        Object.assign(document.createElement("b"), { textContent: `${fmtTime(r.started_at)}${r.finished_at ? ` · ${duration(r.started_at, r.finished_at)}` : ""}` }),
        Object.assign(document.createElement("span"), { className: /^Fel|fel/.test(r.status ?? "") ? "ops-bad-text" : "", textContent: r.status ?? "" }),
        Object.assign(document.createElement("small"), { textContent: r.summary ?? "" }),
      );
      card.append(row);
    }
    return card;
  });
  const w = d.watcher;
  const wc = Object.assign(document.createElement("div"), { className: "metric wide ops-run" });
  wc.append(Object.assign(document.createElement("span"), { className: "metric-label", textContent: "Bevakningen (var 30:e sekund)" }));
  wc.append(
    Object.assign(document.createElement("span"), {
      className: "metric-note",
      textContent: w
        ? `${w.running ? "Igång" : w.paused ? "Pausad" : "Stoppad"} · senaste sökning ${w.stats?.last_poll ? ago(w.stats.last_poll) : "–"} · ${nf(w.stats?.polls)} sökningar, ${nf(w.stats?.items)} nya annonser, ${nf(w.stats?.candidates)} kandidater, ${nf(w.stats?.deals)} notiser sedan start` +
          (w.stats?.last_deal ? ` · senaste träff ${fmtTime(w.stats.last_deal.at)}: ${w.stats.last_deal.title}` : "") +
          ` · Telegram: ${w.telegram?.linked ?? "inte kopplat"}${w.scout_enabled ? " · Inköparen " + (w.scout_max_sek > 0 ? w.scout_max_sek + " kr" : "annonsnotiser pausade") + " · " + (w.stats?.failed_alerts ?? 0) + " misslyckade utskick" : " · Inköparen avstängd"}`
        : "Svarar inte.",
    }),
  );
  $("o-runs").replaceChildren(...runCards, wc, ...noticeCard(w?.notices), ...externalCards(d.external), ...followCard(d.external?.follow), ...analysisCard(d.analysis));

  // Anrop i dag (mot gränsen) + summa senaste 7 dagarna.
  const today = new Date().toISOString().slice(0, 10);
  const weekAgo = new Date(Date.now() - 6 * 86400000).toISOString().slice(0, 10);
  const sum = (api, from) => (d.usage ?? []).filter((r) => r.api === api && r.day >= from).reduce((a, r) => a + r.count, 0);
  $("o-usage").replaceChildren(
    ...USAGE_INFO.filter((u) => u.limit || sum(u.api, weekAgo)).map((u) => {
      const n = sum(u.api, today);
      const row = Object.assign(document.createElement("div"), { className: "ops-usage-row" });
      const head = Object.assign(document.createElement("div"), { className: "ops-usage-head" });
      head.append(
        Object.assign(document.createElement("span"), { textContent: u.label }),
        Object.assign(document.createElement("b"), { className: u.bad && n ? "ops-bad-text" : "", textContent: `${nf(n)}${u.limit ? ` / ${nf(u.limit)}` : ""}` }),
      );
      row.append(head);
      if (u.limit) {
        const meter = Object.assign(document.createElement("div"), { className: "meter" });
        const share = n / u.limit;
        const fill = Object.assign(document.createElement("span"), { className: share >= 1 ? "empty" : share > 0.8 ? "low" : "" });
        fill.style.width = `${Math.min(100, Math.max(n ? 1 : 0, share * 100))}%`;
        meter.append(fill);
        row.append(meter);
      }
      row.append(Object.assign(document.createElement("small"), { className: "metric-note", textContent: `${nf(sum(u.api, weekAgo))} senaste 7 dagarna` }));
      return row;
    }),
  );

  // Databasen: siffror, tillväxt, sålda per månad och fördelning.
  const db = d.db ?? {};
  const tile = (label, value, note = "") => {
    const t = Object.assign(document.createElement("div"), { className: "metric" });
    t.append(Object.assign(document.createElement("span"), { className: "metric-label", textContent: label }), Object.assign(document.createElement("span"), { className: "metric-value", textContent: value }));
    if (note) t.append(Object.assign(document.createElement("span"), { className: "metric-note", textContent: note }));
    return t;
  };
  $("o-db-status").textContent = d.counted_at ? `Räknat ${fmtTime(d.counted_at)}.` : "";
  $("o-db").replaceChildren(
    tile("Annonser", nf(db.listings), `${nf(db.active)} aktiva`),
    tile("Sålda", nf(db.sold), `${nf(db.unsold)} osålda`),
    tile("Utan utfall", nf(db.unresolved), "avslutade Köp nu som väntar"),
    tile("Säljare", nf(db.all_sellers), `${nf(db.watched)} bevakade`),
    tile("Prispunkter", nf(db.price_points), "pris vid varje ändring"),
    tile("Storlek", db.size_bytes ? `${(db.size_bytes / 1e6).toLocaleString("sv-SE", { maximumFractionDigits: 1 })} MB` : "–", "av 5 000 MB gratis"),
  );
  $("o-growth").replaceChildren(barChart(dailySeries(d.growth, 30), { unit: " nya" }));
  const months = (d.sold_by_month ?? []).filter((m) => m.month && m.month >= "2023-01");
  $("o-sold").replaceChildren(barChart(months.map((m) => ({ label: m.month, value: m.n })), { unit: " sålda" }));
  const list = (title, rows, labelOf) => {
    const box = Object.assign(document.createElement("div"), { className: "metric wide" });
    box.append(Object.assign(document.createElement("span"), { className: "metric-label", textContent: title }));
    const ul = Object.assign(document.createElement("ul"), { className: "ops-list" });
    for (const r of rows ?? []) {
      const li = document.createElement("li");
      li.append(Object.assign(document.createElement("span"), { textContent: labelOf(r.key) }), Object.assign(document.createElement("b"), { textContent: `${nf(r.listings)}${r.sold != null ? ` · ${nf(r.sold)} sålda` : ""}` }));
      ul.append(li);
    }
    box.append(ul);
    return box;
  };
  $("o-breakdown").replaceChildren(
    list("Per nisch", db.niches, (k) => ({ djur: "Schleich-djur", smurfar: "Smurfar", "": "Övrigt (inte nisch)" })[k] ?? k),
    list("Per serie", db.series, (k) => (k ? k.split(",").map((s) => SERIES_LABELS[s] ?? s).join(" + ") : "Ingen serie")),
    list("Per källa", db.sources, (k) => ({ säljare: "Bevakade säljare", sök: "Schleich-sökningen", arket: "Kopierat från arket" })[k] ?? k),
  );
}

async function loadOps(fresh = false) {
  $("o-health").replaceChildren(Object.assign(document.createElement("li"), { className: "ops-ok", textContent: "Hämtar…" }));
  loadProducts(fresh);
  try {
    renderOps(await marketApi({ action: "dashboard", fresh }));
  } catch (err) {
    $("o-health").replaceChildren(Object.assign(document.createElement("li"), { className: "ops-bad", textContent: `${err.message}` }));
  }
}

// Produkter: hur stor del av Schleich-annonserna som är kopplade, och de mest sålda modellerna.
const METHOD_LABELS = { rubrik: "nummer i rubriken", text: "nummer i texten", ai: "AI" };
async function loadProducts(fresh = false) {
  try {
    const d = await marketApi({ action: "products", limit: 15, fresh });
    const c = d.coverage ?? {};
    const tile = (label, value, note = "") => {
      const t = Object.assign(document.createElement("div"), { className: "metric" });
      t.append(Object.assign(document.createElement("span"), { className: "metric-label", textContent: label }), Object.assign(document.createElement("span"), { className: "metric-value", textContent: value }));
      if (note) t.append(Object.assign(document.createElement("span"), { className: "metric-note", textContent: note }));
      return t;
    };
    $("o-products-status").textContent = (d.methods ?? []).length ? `Kopplingar: ${d.methods.map((m) => `${nf(m.n)} via ${METHOD_LABELS[m.method] ?? m.method}`).join(", ")}.` : "";
    $("o-products").replaceChildren(
      tile("Kopplade annonser", `${c.share ?? 0}\u00a0%`, `${nf(c.linked)} av ${nf(c.schleich)} Schleich-annonser`),
      tile("Med annonsdetalj", `${c.schleich ? Math.round((100 * (c.detailed ?? 0)) / c.schleich) : 0}\u00a0%`, `${nf(c.detailed)} av ${nf(c.schleich)} – beskrivning, startdatum, utropspris, frakt`),
      tile("Modeller", nf(c.products), "olika modellnummer"),
      tile("Observationer", nf(c.snapshots), "pris, bud och status över tid"),
      tile("Kategorier", nf(c.categories), "från Tradera"),
    );
    const box = Object.assign(document.createElement("div"), { className: "metric wide" });
    box.append(Object.assign(document.createElement("span"), { className: "metric-label", textContent: "Mest sålda modeller" }));
    const ul = Object.assign(document.createElement("ul"), { className: "ops-list ops-products" });
    for (const p of d.products ?? []) {
      const li = document.createElement("li");
      const left = document.createElement("span");
      left.append(Object.assign(document.createElement("b"), { textContent: p.key.replace("SCHLEICH-", "") }), Object.assign(document.createElement("small"), { textContent: ` ${p.name ?? ""}` }));
      li.append(
        left,
        Object.assign(document.createElement("b"), {
          textContent: `${nf(p.sold)} sålda${p.median_sold ? ` · ${kr(p.median_sold)}` : ""}${p.sell_through != null ? ` · ${p.sell_through}\u00a0%` : ""}`,
        }),
      );
      ul.append(li);
    }
    box.append(ul);
    $("o-top-products").replaceChildren(box);
  } catch (err) {
    $("o-products-status").textContent = `${err.message}`;
  }
}

$("o-relink").addEventListener("click", async () => {
  $("o-products-status").textContent = "Kopplar…";
  try {
    const r = await marketApi({ action: "products_relink" });
    $("o-products-status").textContent = `✓ ${nf(r.linked)} nya kopplingar av ${nf(r.scanned)} annonser utan produkt.`;
    setTimeout(() => loadProducts(true), 1500);
  } catch (err) {
    $("o-products-status").textContent = `${err.message}`;
  }
});


$("o-refresh").addEventListener("click", () => loadOps(true));

// ---------- Marknadsanalys (Schleich på Tradera) ----------
let biDays = store.get("bi_days", "30");

// Staplade staplar (sålda + osålda) – två serier, förklaring ovanför diagrammet.
function stackedChart(points) {
  const wrap = Object.assign(document.createElement("div"), { className: "bars" });
  if (!points.length) {
    wrap.append(Object.assign(document.createElement("p"), { className: "hint", textContent: "Ingen data för perioden." }));
    return wrap;
  }
  const W = 320, H = 130, PAD_TOP = 8, PAD_BOTTOM = 18;
  const base = H - PAD_BOTTOM;
  const max = Math.max(...points.map((p) => p.a + p.b), 1);
  const step = W / points.length;
  const barW = Math.max(2, step - 2);
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  svg.setAttribute("viewBox", `0 0 ${W} ${H}`);
  const caption = Object.assign(document.createElement("p"), { className: "bars-caption" });
  const total = (p) => p.a + p.b;
  const setCaption = (p) =>
    (caption.textContent = p
      ? `${p.label}: ${nf(p.a)} sålda, ${nf(p.b)} osålda (${total(p) ? Math.round((100 * p.a) / total(p)) : 0}\u00a0%)`
      : `${nf(points.reduce((s, p) => s + p.a, 0))} sålda av ${nf(points.reduce((s, p) => s + total(p), 0))} · tryck på en stapel`);
  const line = document.createElementNS(ns, "line");
  Object.entries({ x1: 0, x2: W, y1: base + 0.5, y2: base + 0.5, class: "bars-axis" }).forEach(([k, v]) => line.setAttribute(k, v));
  svg.append(line);
  points.forEach((p, i) => {
    const x = i * step + (step - barW) / 2;
    const ha = ((base - PAD_TOP) * p.a) / max;
    const hb = ((base - PAD_TOP) * p.b) / max;
    if (ha) {
      const r = document.createElementNS(ns, "rect");
      Object.entries({ x, y: base - ha, width: barW, height: ha, class: "bars-bar" }).forEach(([k, v]) => r.setAttribute(k, v));
      svg.append(r);
    }
    if (hb) {
      // Osålt ovanpå, 1 px mellanrum, rundad topp.
      const y = base - ha - hb - (ha ? 1 : 0);
      const rr = Math.min(3, barW / 2, hb);
      const top = document.createElementNS(ns, "path");
      top.setAttribute("d", `M${x},${y + hb} V${y + rr} Q${x},${y} ${x + rr},${y} H${x + barW - rr} Q${x + barW},${y} ${x + barW},${y + rr} V${y + hb} Z`);
      top.setAttribute("class", "bars-bar2");
      svg.append(top);
    }
    const hit = document.createElementNS(ns, "rect");
    Object.entries({ x: i * step, y: 0, width: step, height: H, fill: "transparent" }).forEach(([k, v]) => hit.setAttribute(k, v));
    const title = document.createElementNS(ns, "title");
    title.textContent = `${p.label}: ${p.a} sålda, ${p.b} osålda`;
    hit.append(title);
    hit.addEventListener("pointerenter", () => setCaption(p));
    hit.addEventListener("click", () => setCaption(p));
    svg.append(hit);
  });
  svg.addEventListener("pointerleave", () => setCaption(null));
  const labels = Object.assign(document.createElement("div"), { className: "bars-labels" });
  labels.append(Object.assign(document.createElement("span"), { textContent: points[0].label }), Object.assign(document.createElement("span"), { textContent: points[points.length - 1].label }));
  setCaption(null);
  wrap.append(caption, svg, labels);
  return wrap;
}

const DOW_LABELS = ["sön", "mån", "tis", "ons", "tor", "fre", "lör"];
const shortDay = (iso, bucket) => (bucket === "week" ? `v. ${iso.slice(5)}` : iso.slice(5));

function renderBi(d) {
  const k = d.kpi ?? {};
  const tile = (label, value, note = "") => {
    const t = Object.assign(document.createElement("div"), { className: "metric" });
    t.append(Object.assign(document.createElement("span"), { className: "metric-label", textContent: label }), Object.assign(document.createElement("span"), { className: "metric-value", textContent: value }));
    if (note) t.append(Object.assign(document.createElement("span"), { className: "metric-note", textContent: note }));
    return t;
  };
  $("bi-status").textContent = [
    d.days || !k.first_day ? "" : `Allt sedan ${k.first_day} (det mesta från slutet av juni 2026).`,
    d.counted_at ? `Räknat ${fmtTime(d.counted_at)}.` : "",
  ].filter(Boolean).join(" ");
  $("bi-kpi").replaceChildren(
    tile("Sålda", nf(k.sold), `av ${nf(k.ended)} avslutade`),
    tile("Säljgrad", k.sell_through != null ? `${k.sell_through}\u00a0%` : "–", "sålda av avslutade"),
    tile("Medianpris", k.median ? kr(k.median) : "–", "sålda annonser"),
    tile("Säljare", nf(k.sellers), "som sålt under perioden"),
  );
  $("bi-flow").replaceChildren(stackedChart((d.flow ?? []).map((r) => ({ label: shortDay(r.b, d.bucket), a: r.sold, b: r.unsold }))));
  $("bi-published").replaceChildren(barChart((d.published ?? []).map((r) => ({ label: shortDay(r.b, d.bucket), value: r.n })), { unit: " publicerade" }));
  const dow = [1, 2, 3, 4, 5, 6, 0].map((n) => d.dow?.find((r) => r.dow === n) ?? { dow: n, sell_through: 0, ended: 0 });
  $("bi-dow").replaceChildren(barChart(dow.map((r) => ({ label: DOW_LABELS[r.dow], value: r.sell_through ?? 0 })), { unit: "\u00a0% sålda", labels: true }));
  const hours = (d.hour ?? []).filter((r) => r.sell_through != null);
  $("bi-hour").replaceChildren(barChart(hours.map((r) => ({ label: String(r.hour), value: r.sell_through })), { unit: "\u00a0% sålda", labels: true }));
  const box = Object.assign(document.createElement("div"), { className: "metric wide" });
  box.append(Object.assign(document.createElement("span"), { className: "metric-label", textContent: "Sålda · säljgrad · median · utbud i månader" }));
  const ul = Object.assign(document.createElement("ul"), { className: "ops-list" });
  for (const s of d.segments ?? []) {
    const li = document.createElement("li");
    li.append(
      Object.assign(document.createElement("span"), { textContent: s.segment }),
      Object.assign(document.createElement("b"), {
        textContent: `${nf(s.sold)} · ${s.sell_through ?? "–"}\u00a0% · ${s.median ? kr(s.median) : "–"} · ${s.months_of_supply != null ? `${String(s.months_of_supply).replace(".", ",")}\u00a0mån` : "–"}`,
      }),
    );
    ul.append(li);
  }
  box.append(ul);
  $("bi-segments").replaceChildren(box);
  $("bi-upcoming").replaceChildren(barChart((d.upcoming ?? []).map((r) => ({ label: `v. ${r.b.slice(5)}`, value: r.n })), { unit: " slutar" }));
}

async function loadBi() {
  for (const b of document.querySelectorAll("#bi-period .chip")) b.classList.toggle("on", b.dataset.days === String(biDays));
  $("bi-status").textContent = "Hämtar…";
  try {
    renderBi(await marketApi({ action: "market", days: biDays === "all" ? "all" : Number(biDays) }));
  } catch (err) {
    $("bi-status").textContent = `${err.message}`;
  }
}


for (const b of document.querySelectorAll("#bi-period .chip")) {
  b.addEventListener("click", () => {
    biDays = b.dataset.days;
    store.set("bi_days", biDays);
    loadBi();
  });
}

// ---------- Inköp ----------
// Inköpen sparas i databasen; listan cachas på telefonen för väljaren i Fota.
let purchaseList = store.get("purchases_cache", []);

function renderPurchasePicker(selected = null) {
  const open = purchaseList.filter((p) => p.status !== "klar" || String(p.id) === String(selected));
  const current = selected ?? store.get("purchase_current", open[0]?.id ?? "");
  const sel = $("c-purchase");
  sel.replaceChildren(
    Object.assign(document.createElement("option"), { value: "", textContent: "Inget inköp" }),
    ...open.map((p) =>
      Object.assign(document.createElement("option"), { value: String(p.id), textContent: `${p.legacy ? "" : ""}${p.title || "Inköp"} · ${p.bought_at ?? ""}${p.item_count ? ` · ${p.items_registered ?? 0}/${p.item_count}` : ""}` }),
    ),
    Object.assign(document.createElement("option"), { value: "new", textContent: "＋ Nytt inköp…" }),
  );
  sel.value = open.some((p) => String(p.id) === String(current)) ? String(current) : "";
}

$("c-purchase").addEventListener("change", () => {
  if ($("c-purchase").value === "new") {
    renderPurchasePicker();
    return openPurchases();
  }
  if (!editingGroup) store.set("purchase_current", $("c-purchase").value);
});

async function loadPurchases() {
  try {
    const d = await marketApi({ action: "purchases" });
    purchaseList = d.purchases ?? [];
    store.set("purchase_totals", d.totals ?? null);
    store.set("purchases_cache", purchaseList);
    $("p-own-status").textContent = d.own_seller ? `✓ ${d.own_seller.alias} är kopplat.` : "Kopplas automatiskt så fort databasen svarar.";
    renderPurchases();
  } catch (err) {
    $("p-status").textContent = `${err.message}`;
  }
}

// Partiets utveckling: betalt, sålt för (efter Tradera-avgift), break-even, ute nu.
function purchaseNumbers(p) {
  const fee = getSettings().platforms?.Tradera ?? { fee_percent: 0, fee_fixed: 0 };
  const cost = Number(p.total_cost ?? p.price) || 0;
  const gross = Number(p.sold_revenue) || 0;
  const fees = Math.round((gross * (Number(fee.fee_percent) || 0)) / 100 + (Number(fee.fee_fixed) || 0) * (Number(p.sold_count) || 0));
  const net = gross - fees;
  return { cost, gross, fees, net, result: net - cost, share: cost ? Math.min(1, net / cost) : net > 0 ? 1 : 0 };
}

function purchaseCard(p) {
  const n = purchaseNumbers(p);
  const li = Object.assign(document.createElement("li"), { className: "pc" });
  const head = Object.assign(document.createElement("div"), { className: "pc-head" });
  head.append(
    Object.assign(document.createElement("b"), { textContent: `${p.legacy ? "" : ""}${p.title || "Inköp"}` }),
    smallBtn(p.status !== "klar" ? "Öppen" : "Klar", p.status !== "klar" ? "chip on" : "chip", () => savePurchase({ id: p.id, status: p.status !== "klar" ? "klar" : "öppen" })),
  );
  if (p.receipt_id) head.append(smallBtn("Kvitto", "chip", () => showReceipt(p.receipt_id)));
  if (!p.legacy && p.status !== "klar") head.append(smallBtn("Ta emot", "chip", () => openLager("batches", { batch: p.id, receive: true })));
  const sub = Object.assign(document.createElement("small"), {
    className: "pc-sub",
    textContent: `${p.bought_at ?? ""} · ${SOURCE_LABEL[p.source] ?? p.source ?? ""} · ${p.legacy ? "gammalt lager" : `betalt ${kr(n.cost)}`}${!p.legacy && p.item_count ? ` · ${p.item_count} st (${kr(n.cost / p.item_count)}/st)` : ""}`,
  });
  li.append(head, sub);
  if (!p.legacy) {
    const bar = Object.assign(document.createElement("div"), { className: `meter pc-bar${n.result >= 0 && n.net ? " done" : ""}` });
    bar.append(Object.assign(document.createElement("span"), { style: `width:${Math.round(n.share * 100)}%` }));
    const status = Object.assign(document.createElement("p"), {
      className: "pc-status",
      textContent:
        n.result >= 0 && n.net
          ? `Vinst ${kr(n.result)} · sålt ${p.sold_count} st för ${kr(n.gross)}`
          : `${Math.round(n.share * 100)} % till break-even · sålt ${p.sold_count ?? 0} st för ${kr(n.gross)} · kvar att tjäna in ${kr(n.cost - n.net)}`,
    });
    const extra = [
      p.sold_count ? `kostnad per sålt hittills ${kr(Math.round(n.cost / p.sold_count))}` : "",
      p.active_count ? `ute nu ${p.active_count} annonser för ${kr(p.active_value)}` : "",
      p.registered && p.registered > (p.matched ?? 0) ? `${p.registered - (p.matched ?? 0)} fotade som inte syns på Tradera än` : "",
      n.fees ? `Tradera-avgift ${kr(n.fees)} avdragen` : "",
    ].filter(Boolean);
    li.append(bar, status, Object.assign(document.createElement("small"), { className: "pc-sub", textContent: extra.join(" · ") }));
  }
  return li;
}
const SOURCE_LABEL = { facebook: "Marketplace", tradera: "Tradera", loppis: "Loppis", blocket: "Blocket", vinted: "Vinted", annat: "Annat", gammalt: "Gammalt lager" };

function renderPurchases() {
  $("p-list").replaceChildren(...purchaseList.map(purchaseCard));
  renderPurchasePicker();
}

function purchaseTotal() {
  const n = (id) => Number($(id).value) || 0;
  return n("p-price") + n("p-shipping") + n("p-fees");
}
for (const id of ["p-price", "p-shipping", "p-fees", "p-count"]) {
  $(id).addEventListener("input", () => {
    const total = purchaseTotal();
    const count = Number($("p-count").value) || 0;
    $("p-total").textContent = total ? `Totalt ${kr(total)}${count ? ` · ${kr(Math.round(total / count))} per objekt` : ""}` : "";
  });
}

$("p-lookup").addEventListener("click", async () => {
  $("p-status").textContent = "Hämtar annonsen…";
  try {
    const { purchase: p } = await marketApi({ action: "purchase_lookup", link: $("p-link").value });
    $("p-title").value = p.title ?? "";
    $("p-date").value = p.bought_at ?? "";
    $("p-source").value = "tradera";
    $("p-price").value = p.price ?? "";
    $("p-shipping").value = p.shipping ?? "";
    $("p-fees").value = p.fees ?? "";
    $("p-count").value = p.item_count ?? "";
    $("p-price").dispatchEvent(new Event("input"));
    lookedUp = p;
    $("p-status").textContent = "✓ Kontrollera uppgifterna (t.ex. vilken frakt du valde) och spara.";
  } catch (err) {
    $("p-status").textContent = `${err.message}`;
  }
});
let lookedUp = null;

async function savePurchase(purchase) {
  $("p-status").textContent = "Sparar…";
  try {
    const { id } = await marketApi({ action: "purchase_save", purchase });
    if (!purchase.id) store.set("purchase_current", String(id));
    $("p-status").textContent = purchase.id ? "" : "✓ Sparat – nya annonser i Fota kopplas till inköpet.";
    await loadPurchases();
    return id;
  } catch (err) {
    $("p-status").textContent = `${err.message}`;
  }
}

$("p-save").addEventListener("click", async () => {
  if (!$("p-title").value.trim()) return ($("p-status").textContent = "Skriv vad du köpt.");
  let receipt = null;
  try {
    receipt = await receiptFrom("p-receipt");
  } catch (err) {
    return ($("p-status").textContent = `${err.message}`);
  }
  const purchase = {
    ...(receipt ? { receipt } : {}),
    title: $("p-title").value.trim(),
    bought_at: $("p-date").value || new Date().toISOString().slice(0, 10),
    source: $("p-source").value,
    price: $("p-price").value,
    shipping: $("p-shipping").value,
    fees: $("p-fees").value,
    total_cost: purchaseTotal(),
    item_count: $("p-count").value,
    ...(lookedUp && $("p-source").value === "tradera" ? { url: lookedUp.url, tradera_id: lookedUp.tradera_id, thumbnail: lookedUp.thumbnail } : {}),
  };
  if (await savePurchase(purchase)) {
    for (const id of ["p-link", "p-title", "p-price", "p-shipping", "p-fees", "p-count", "p-receipt"]) $(id).value = "";
    receiptLabel("p");
    $("p-total").textContent = "";
    lookedUp = null;
  }
});

$("p-legacy").addEventListener("click", () => {
  if (purchaseList.some((p) => p.legacy && p.status !== "klar") && !confirm("Det finns redan ett öppet gammalt lager. Lägga till ett till?")) return;
  savePurchase({ title: "Gammalt lager", source: "gammalt", legacy: 1, total_cost: 0, bought_at: new Date().toISOString().slice(0, 10) });
});


// ---------- Verksamheten: kostnader, kvitton och startlager ----------
// Kostnaderna (allt utom inköpen) och startlagret ligger i databasen. Kvittot fotas
// eller väljs ur bildbiblioteket och krymps till läsbar storlek innan det skickas.
const EXPENSE_LABEL = { förpackning: "Förpackning", utrustning: "Utrustning", app: "App och sajt", frakt: "Frakt", annat: "Annat" };
const today = () => new Date().toISOString().slice(0, 10);

// Visar att ett kvitto är valt (filväljaren själv är dold).
const receiptLabel = (k) => ($(`${k}-receipt-label`).textContent = $(`${k}-receipt`).files?.length ? "✓ Kvitto valt" : "Fota kvitto");
for (const k of ["p", "e"]) $(`${k}-receipt`).addEventListener("change", () => receiptLabel(k));

async function receiptFrom(inputId) {
  const file = $(inputId).files?.[0];
  if (!file) return null;
  try {
    return await compress(file, RECEIPT);
  } catch {
    throw new Error("Kunde inte läsa kvittofotot");
  }
}

async function showReceipt(id) {
  try {
    const { receipt } = await marketApi({ action: "books", op: "receipt", id });
    $("receipt-img").src = receipt.data;
    $("receipt-view").hidden = false;
  } catch (err) {
    alert(err.message);
  }
}
$("receipt-close").addEventListener("click", () => {
  $("receipt-view").hidden = true;
  $("receipt-img").removeAttribute("src");
});

let books = store.get("books_cache", null);

function renderBooks() {
  if (!books) return;
  const o = (books.opening ?? []).find((x) => x.year === books.year) ?? (books.opening ?? []).at(-1);
  $("e-opening").replaceChildren();
  if (o) {
    $("e-opening").append(
      `Startlager 1/1 ${o.year}: ${o.item_count} figurer för ${kr(o.value)}${o.item_count ? ` (${kr(o.value / o.item_count)}/st)` : ""} `,
      smallBtn("Ändra", "chip", () => editOpening(o)),
    );
  }
  const list = books.expenses ?? [];
  $("e-list").replaceChildren(
    ...(list.length
      ? [
          Object.assign(document.createElement("li"), {
            className: "pc-sub",
            textContent: `Kostnader ${books.year}: ${kr(books.expenses_total ?? 0)} · ${Object.entries(books.by_category ?? {}).map(([k, v]) => `${EXPENSE_LABEL[k] ?? k} ${kr(v)}`).join(" · ")}`,
          }),
        ]
      : []),
    ...list.map((e) => {
      const li = Object.assign(document.createElement("li"), { className: "pc" });
      const head = Object.assign(document.createElement("div"), { className: "pc-head" });
      head.append(Object.assign(document.createElement("b"), { textContent: `${kr(e.amount)} · ${EXPENSE_LABEL[e.category] ?? e.category}` }));
      const acts = document.createElement("span");
      if (e.receipt_id) acts.append(smallBtn("Kvitto", "chip", () => showReceipt(e.receipt_id)));
      acts.append(smallBtn("✕", "chip", () => deleteExpense(e)));
      head.append(acts);
      li.append(head, Object.assign(document.createElement("small"), { className: "pc-sub", textContent: [e.spent_at, e.note].filter(Boolean).join(" · ") }));
      return li;
    }),
  );
}

async function loadBooks() {
  try {
    books = await marketApi({ action: "books", op: "list", year: Number(($("e-date").value || today()).slice(0, 4)) });
    store.set("books_cache", books);
    renderBooks();
  } catch (err) {
    $("e-status").textContent = `${err.message}`;
  }
}

$("e-save").addEventListener("click", async () => {
  const btn = $("e-save");
  if (!(Number($("e-amount").value) > 0)) return ($("e-status").textContent = "Skriv beloppet.");
  btn.disabled = true;
  $("e-status").textContent = "Sparar…";
  try {
    const receipt = await receiptFrom("e-receipt");
    await marketApi({
      action: "books",
      op: "expense_save",
      expense: { amount: $("e-amount").value, category: $("e-category").value, spent_at: $("e-date").value || today(), note: $("e-note").value.trim(), ...(receipt ? { receipt } : {}) },
    });
    for (const id of ["e-amount", "e-note", "e-receipt"]) $(id).value = "";
    receiptLabel("e");
    $("e-status").textContent = "✓ Sparat.";
    await loadBooks();
  } catch (err) {
    $("e-status").textContent = `${err.message}`;
  } finally {
    btn.disabled = false;
  }
});

async function deleteExpense(e) {
  if (!confirm(`Ta bort ${kr(e.amount)} (${EXPENSE_LABEL[e.category] ?? e.category}, ${e.spent_at})?`)) return;
  try {
    await marketApi({ action: "books", op: "expense_delete", id: e.id });
    await loadBooks();
  } catch (err) {
    $("e-status").textContent = `${err.message}`;
  }
}

async function editOpening(o) {
  const value = prompt(`Startlagrets värde 1/1 ${o.year} (kr)`, String(o.value));
  if (value == null) return;
  const count = prompt("Antal figurer i startlagret", String(o.item_count));
  if (count == null) return;
  try {
    await marketApi({ action: "books", op: "opening_save", opening: { year: o.year, value, item_count: count } });
    await loadBooks();
  } catch (err) {
    $("e-status").textContent = `${err.message}`;
  }
}

// ---------- Verksamheten: försäljning ----------
// Tradera kommer automatiskt ur dina ordrar; Vinted, Blocket, Marketplace och loppis
// läggs in här eller importeras (Claude läser Vinted-mejlen och ger dig raderna).
const PLATFORM_LABEL = { tradera: "Tradera", vinted: "Vinted", blocket: "Blocket", marketplace: "Marketplace", loppis: "Loppis", annat: "Annat" };
// Köparens land: bara landskoden sparas. Tomt = okänt.
const BUYER_COUNTRIES = ["SE", "FI", "DK", "NL", "DE", "PL", "LT", "LV", "EE", "FR", "BE", "AT", "IT", "ES", "PT", "CZ", "SK", "HU", "RO", "HR", "SI", "GR", "IE", "LU", "NO", "GB"];
function countrySelect(sel, value, empty) {
  const codes = value && !BUYER_COUNTRIES.includes(value) ? [value, ...BUYER_COUNTRIES] : BUYER_COUNTRIES;
  sel.replaceChildren(new Option(empty, ""), ...codes.map((c) => new Option(countryName(c), c)));
  sel.value = value ?? "";
  return sel;
}
countrySelect($("b-country"), "", "Okänt");
let sales = null;
let salesAll = false;

function booksYear() {
  return Number($("b-year").value) || new Date().getFullYear();
}

function renderSales() {
  if (!sales) return;
  const t = sales.sales_totals ?? {};
  $("b-summary").textContent =
    `${sales.year}: sålt för ${kr(t.price ?? 0)} (${t.item_count ?? 0} ${t.item_count === 1 ? "figur" : "figurer"}, ${t.count ?? 0} ${t.count === 1 ? "försäljning" : "försäljningar"})` +
    (t.fee ? ` · avgifter ${kr(t.fee)}` : "") +
    (Object.keys(t.by_platform ?? {}).length ? ` · ${Object.entries(t.by_platform).map(([k, v]) => `${PLATFORM_LABEL[k] ?? k} ${kr(v)}`).join(" · ")}` : "") +
    (t.private_price ? ` · privat (räknas inte) ${kr(t.private_price)}` : "");
  const list = sales.sales ?? [];
  const shown = salesAll ? list : list.slice(0, 60);
  $("b-more").hidden = shown.length >= list.length;
  $("b-more").textContent = `Visa alla ${list.length}`;
  $("b-list").replaceChildren(
    ...shown.map((x) => {
      const li = Object.assign(document.createElement("li"), { className: `pc${x.private ? " private" : ""}` });
      const head = Object.assign(document.createElement("div"), { className: "pc-head" });
      head.append(Object.assign(document.createElement("b"), { textContent: `${kr(x.price)} · ${PLATFORM_LABEL[x.platform] ?? x.platform}` }));
      const acts = document.createElement("span");
      acts.append(smallBtn(x.private ? "Privat" : "Verksamhet", x.private ? "chip" : "chip on", () => setSalePrivate(x, !x.private)));
      if (x.kind === "manual") acts.append(smallBtn("✕", "chip", () => deleteSale(x)));
      head.append(acts);
      const sub = [x.sold_at, x.title, x.item_count > 1 ? `${x.item_count} st` : "", x.fee ? `avgift ${kr(x.fee)}` : ""].filter(Boolean).join(" · ");
      const land = countrySelect(Object.assign(document.createElement("select"), { className: "b-land", ariaLabel: "Köparens land" }), x.buyer_country, "Land okänt");
      land.addEventListener("change", () => setSaleCountry(x, land.value));
      li.append(head, Object.assign(document.createElement("small"), { className: "pc-sub", textContent: sub }), land);
      return li;
    }),
  );
}

async function setSaleCountry(x, country) {
  const was = x.buyer_country;
  x.buyer_country = country || null;
  try {
    await marketApi({ action: "books", op: "sale_country", kind: x.kind, key: x.key, country });
    store.set(`sales_cache_${sales.year}`, sales);
    $("b-status").textContent = "✓ Landet är sparat.";
  } catch (err) {
    x.buyer_country = was;
    renderSales();
    $("b-status").textContent = `Landet sparades inte: ${err.message}`;
  }
}

async function loadSales() {
  try {
    sales = await marketApi({ action: "books", op: "sales", year: booksYear(), fee: getSettings().platforms?.Tradera ?? {} });
    store.set(`sales_cache_${sales.year}`, sales);
    renderSales();
    loadOverview(); // försäljningen styr resultatet
  } catch (err) {
    $("b-status").textContent = `${err.message}`;
  }
}

async function setSalePrivate(x, flag) {
  x.private = flag ? 1 : 0;
  renderSales();
  try {
    await marketApi({ action: "books", op: "sale_private", kind: x.kind, key: x.key, private: flag });
    await loadSales();
  } catch (err) {
    $("b-status").textContent = `${err.message}`;
  }
}

async function deleteSale(x) {
  if (!confirm(`Ta bort ${kr(x.price)} (${PLATFORM_LABEL[x.platform] ?? x.platform}, ${x.sold_at})?`)) return;
  try {
    await marketApi({ action: "books", op: "sale_delete", id: x.id });
    await loadSales();
  } catch (err) {
    $("b-status").textContent = `${err.message}`;
  }
}

$("b-save").addEventListener("click", async () => {
  if ($("b-price").value === "") return ($("b-status").textContent = "Skriv priset.");
  $("b-save").disabled = true;
  try {
    await marketApi({
      action: "books",
      op: "sale_save",
      sale: { platform: $("b-platform").value, price: $("b-price").value, sold_at: $("b-date").value || today(), item_count: $("b-count").value || 1, title: $("b-title").value.trim(), buyer_country: $("b-country").value },
    });
    $("b-country").value = "";
    for (const id of ["b-price", "b-title"]) $(id).value = "";
    $("b-count").value = "1";
    $("b-status").textContent = "✓ Sparat.";
    await loadSales();
  } catch (err) {
    $("b-status").textContent = `${err.message}`;
  } finally {
    $("b-save").disabled = false;
  }
});

// Vad importen gjorde i lagret (Vinted-försäljningar → lagerorder).
function lagerNote(x) {
  if (!x || x.skipped || x.error) return "";
  const parts = [x.created ? `${x.created} order i lagret` : null, x.bundles ? `${x.bundles} paketköp att registrera (Lager → Reda ut)` : null, x.blocked ? `${x.blocked} kunde inte reserveras` : null].filter(Boolean);
  return parts.length ? ` · Lager: ${parts.join(", ")}` : "";
}

$("b-import-go").addEventListener("click", async () => {
  if (!$("b-import").value.trim()) return;
  $("b-status").textContent = "Importerar…";
  try {
    const r = await marketApi({ action: "books", op: "sales_import", text: $("b-import").value });
    $("b-status").textContent = `✓ ${r.added} nya` + (r.skipped ? `, ${r.skipped} fanns redan` : "") + (r.errors?.length ? ` · ${r.errors.length} rader gick inte att läsa: ${r.errors.slice(0, 3).join(" | ")}` : "") + lagerNote(r.inventory);
    if (!r.errors?.length) $("b-import").value = "";
    await loadSales();
  } catch (err) {
    $("b-status").textContent = `${err.message}`;
  }
});

$("b-more").addEventListener("click", () => {
  salesAll = true;
  renderSales();
});
$("b-year").addEventListener("change", () => {
  salesAll = false;
  sales = store.get(`sales_cache_${booksYear()}`, null);
  renderSales();
  loadSales();
});

// ---------- Verksamheten: översikt och skattejämförelse ----------
// Beräkningen görs på servern (lib/books.js); här visas den. Lönen och AB:s fasta
// kostnader sparas bara i telefonen.
const MONTHS = ["jan", "feb", "mar", "apr", "maj", "jun", "jul", "aug", "sep", "okt", "nov", "dec"];
const signed = (n) => (n < 0 ? `−${kr(-n)}` : kr(n));
const overviewKey = (y) => `overview_${y}`;

async function fetchOverview(year) {
  const o = await marketApi({
    action: "books",
    op: "overview",
    year,
    fee: getSettings().platforms?.Tradera ?? {},
    salary: Number(store.get("books_salary", "")) || 0,
    ...(store.get("books_abfixed", "") !== "" ? { ab_fasta: Number(store.get("books_abfixed", "")) } : {}),
  });
  store.set(overviewKey(year), { ...o, at: Date.now() });
  return o;
}

function renderOverview(o) {
  $("o-title").textContent = `Översikt ${o?.year ?? booksYear()}`;
  if (!o) return;
  if (o.before_start) {
    $("o-overview").hidden = true;
    $("o-status").textContent = o.first_year ? `Bokföringen börjar 1/1 ${o.first_year}. Välj ${o.first_year} eller senare.` : "Lägg in ett startlager under Inköp för att börja.";
    return;
  }
  $("o-status").textContent = "";
  $("o-overview").hidden = false;
  const b = o.book;
  const t = o.tax;
  $("o-result").textContent = signed(b.result);
  $("o-result-note").textContent = b.sold ? `${kr(b.result / b.sold)} per såld figur` : "Inget sålt än";
  $("o-sales").textContent = kr(b.sales);
  $("o-sales-note").textContent = `${b.sold} ${b.sold === 1 ? "figur" : "figurer"}`;
  $("o-cogs").textContent = kr(b.cogs);
  const partsNote = b.parts_unmatched ? ` · ${b.parts_unmatched} reservdelsförsäljningar (${kr(b.parts_unmatched_sales)}) behöver matchas mot ett parti, kostnaden är inte avstämd` : "";
  $("o-cogs-note").textContent = (b.exact_sold
    ? `${b.exact_sold} av ${b.sold} med exemplarets kostnad (${Number(b.cost_coverage).toLocaleString("sv-SE")} %), resten snitt ${kr(b.avg_cost)}` + (b.contribution != null ? ` · täckningsbidrag för dem ${signed(b.contribution)}` : "")
    : `snitt ${kr(b.avg_cost)} per figur`) + partsNote;
  $("o-costs").textContent = kr(b.fees + b.expenses);
  $("o-costs-note").textContent = `avgifter ${kr(b.fees)} · kostnader ${kr(b.expenses)}`;
  $("o-stock").textContent = `${b.closing.item_count} st`;
  $("o-stock-note").textContent =
    `värde ${kr(b.closing.value)} · in ${b.opening.item_count} st, köpt ${b.bought_count}` + (b.missing_count ? ` · ${b.missing_count} inköp saknar antal (uppskattat)` : "") + (b.oversold ? " · fler sålda än i lager" : "");
  const thisMonth = new Date().getFullYear() === o.year ? new Date().getMonth() + 1 : 12;
  const row = (cells, cls = "") => {
    const tr = Object.assign(document.createElement("tr"), { className: cls });
    for (const [text, c] of cells) tr.append(Object.assign(document.createElement("td"), { textContent: text, className: c ?? "" }));
    return tr;
  };
  $("o-months").replaceChildren(
    ...b.months
      .filter((m) => m.month <= thisMonth || m.sales || m.purchases || m.expenses)
      .map((m) => row([[MONTHS[m.month - 1]], [m.sold ? `${m.sold} st` : "–", "n"], [signed(m.result), `n${m.result < 0 ? " neg" : ""}`], [signed(m.cash), `n${m.cash < 0 ? " neg" : ""}`]])),
    row([["Året"], [`${b.sold} st`, "n"], [signed(b.result), `n${b.result < 0 ? " neg" : ""}`], [signed(b.months.reduce((s, m) => s + m.cash, 0)), "n"]], "sum"),
  );
  const ef = t.ef;
  const ab = t.ab;
  const w = (k) => (t.better === k ? "n win" : "n");
  $("o-tax").replaceChildren(
    row([["Resultat"], [signed(b.result), "n"], [signed(b.result), "n"]]),
    ...(t.moms ? [row([["Moms på marginalen"], [`−${kr(t.moms)}`, "n"], [`−${kr(t.moms)}`, "n"]])] : []),
    ...(t.lager_avdrag ? [row([["Lageravdrag 3 %"], [signed(-t.lager_avdrag), "n"], [signed(-t.lager_avdrag), "n"]])] : []),
    row([["Överskott att beskatta"], [signed(t.overskott), "n"], [signed(t.overskott), "n"]], "sum"),
    row([["Egenavgifter / bolagsskatt"], [kr(ef.egenavgifter), "n"], [kr(ab.bolagsskatt), "n"]]),
    row([["Inkomstskatt / utdelningsskatt"], [kr(ef.skatt), "n"], [kr(ab.utdelningsskatt), "n"]]),
    row([["Fasta kostnader"], ["–", "n"], [kr(ab.fasta), "n"]]),
    row([["Kvar till dig"], [signed(ef.net), w("ef")], [signed(ab.net), w("ab")]], "sum"),
  );
  const be = t.break_even;
  $("o-verdict").textContent =
    (t.better === "ab" ? "Med årets resultat ger aktiebolaget mer kvar. " : "Med årets resultat lönar sig enskild firma bäst. ") +
    (be ? `Aktiebolaget blir lönsammare först vid ett överskott på ca ${kr(be)} per år${t.overskott > 0 ? ` (du ligger på ${kr(t.overskott)})` : ""}.` : "");
  $("o-warnings").replaceChildren(...t.warnings.map((x) => Object.assign(document.createElement("li"), { textContent: x })));
  $("o-salary").value = store.get("books_salary", "");
  $("o-abfixed").value = store.get("books_abfixed", "") === "" ? t.params.ab_fasta : store.get("books_abfixed", "");
}

async function loadOverview() {
  const year = booksYear();
  renderOverview(store.get(overviewKey(year), null));
  try {
    renderOverview(await fetchOverview(year));
  } catch (err) {
    $("o-status").textContent = `${err.message}`;
  }
}

let overviewTimer = null;
for (const [id, key] of [["o-salary", "books_salary"], ["o-abfixed", "books_abfixed"]]) {
  $(id).addEventListener("input", () => {
    store.set(key, $(id).value);
    clearTimeout(overviewTimer);
    overviewTimer = setTimeout(loadOverview, 600);
  });
}

function openBooks() {
  show("books");
  const now = new Date().getFullYear();
  if (!$("b-year").options.length) {
    for (let y = Math.max(now, 2027); y >= 2025; y--) $("b-year").append(Object.assign(document.createElement("option"), { value: String(y), textContent: String(y) }));
    $("b-year").value = String(now);
  }
  if (!$("b-date").value) $("b-date").value = today();
  sales = store.get(`sales_cache_${booksYear()}`, null);
  renderSales();
  loadSales();
}
const pendingAds = async () => (await allGroups().catch(() => [])).filter((g) => g.inv_item).map((g) => ({ item: g.inv_item, upload: g.upload, error: g.uploadError || "", photos: g.photos?.length ?? 0 }));
setupLager({
  marketApi,
  campaignApi,
  show,
  openGroups: (panel) => openGroups(panel),
  openProduct: (q) => openProductView({ q, back: () => openLager() }),
  // Lager → Skapa annons: Fota med exemplarets lager-ID och inköp.
  createAd: (item) => {
    captureFor = { item_id: item.id, purchase_id: item.purchase_id ?? null, box: item.box ?? null, vinted: Boolean(item.vinted), category: item.category ?? null, person_id: item.person_id ?? null, person_name: item.person_name ?? null };
    openCapture(null, item.box ? "lager" : "home");
  },
  // Bildgrupper i telefonen med lager-ID som inte är klara på servern än (fotopass i låda).
  pendingAds,
});

// ---------- Ditt Tradera-konto (token login) ----------
// Engångsnyckeln (skey) skapas här och sparas tills du godkänt, så att fönstret
// kan öppnas direkt när du trycker (iPhone blockerar fönster som öppnas efter ett nätanrop).
let traderaLogin = null;
const newSkey = () => (crypto.randomUUID?.() ?? `${Date.now()}-${Math.random()}`).replace(/[^\w-]/g, "") + (crypto.randomUUID?.() ?? `${Math.random()}`).replace(/[^\w-]/g, "");

function paintTradera(s) {
  const when = (iso) => new Date(iso).toLocaleDateString("sv-SE");
  const pending = store.get("tradera_skey", null);
  let text;
  if (s.error) text = `${s.error}`;
  else if (s.connected) {
    const left = s.expires ? Math.ceil((Date.parse(s.expires) - Date.now()) / 86400000) : null;
    text =
      `✓ Kopplat (${s.alias || "ditt konto"})` +
      (s.expires ? ` · nyckeln gäller till ${when(s.expires)}${left != null && left < 30 ? " " : ""}` : "") +
      ` · ${s.sales?.n ?? 0} försäljningar${s.sales?.revenue ? ` för ${kr(s.sales.revenue)}` : ""}` +
      (s.sync?.synced_at ? ` · hämtade ${ago(s.sync.synced_at)}` : "");
  } else if (!s.login) text = "Saknar Traderas publika nyckel på servern (TRADERA_PUBLIC_KEY i Vercel).";
  else text = pending ? "Godkänn appen i Tradera-fönstret och tryck sedan på knappen nedan." : "Inte kopplat än.";
  $("p-tradera-status").textContent = text;
  const expiring = s.connected && s.expires && Date.parse(s.expires) - Date.now() < 30 * 86400000;
  $("p-tradera-connect").hidden = !s.login || (s.connected && !expiring);
  $("p-tradera-connect").textContent = s.connected ? "Koppla igen (förnya nyckeln)" : "Koppla Tradera-konto";
  $("p-tradera-done").hidden = !pending || !s.login;
  $("p-tradera-sync").hidden = !s.connected;
}

async function loadTradera() {
  try {
    const s = await marketApi({ action: "tradera_status" });
    traderaLogin = s.login;
    paintTradera(s);
  } catch (err) {
    $("p-tradera-status").textContent = `${err.message}`;
  }
}

$("p-tradera-connect").addEventListener("click", () => {
  if (!traderaLogin) return;
  const skey = newSkey();
  store.set("tradera_skey", skey);
  const q = new URLSearchParams({ appId: traderaLogin.app_id, pkey: traderaLogin.pkey, skey });
  window.open(`${traderaLogin.url}?${q}`, "_blank", "noopener");
  $("p-tradera-status").textContent = "Godkänn appen i Tradera-fönstret och tryck sedan på knappen nedan.";
  $("p-tradera-done").hidden = false;
});

async function finishTradera({ quiet = false } = {}) {
  const skey = store.get("tradera_skey", null);
  if (!skey) return;
  if (!quiet) $("p-tradera-status").textContent = "Hämtar nyckeln från Tradera…";
  try {
    const r = await marketApi({ action: "tradera_connect", skey });
    store.set("tradera_skey", null);
    $("p-tradera-done").hidden = true;
    await loadTradera();
    if (r.sync?.error) $("p-tradera-status").textContent += ` · ${r.sync.error}`;
  } catch (err) {
    if (!quiet) $("p-tradera-status").textContent = `${err.message}`;
  }
}
$("p-tradera-done").addEventListener("click", () => finishTradera());
// Tillbaka i appen efter Tradera-fönstret: försök hämta nyckeln direkt.
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible" && store.get("tradera_skey", null) && !$("view-purchases").hidden) finishTradera({ quiet: true });
});

$("p-refresh-own").addEventListener("click", async () => {
  const btn = $("p-refresh-own");
  btn.disabled = true;
  $("p-refresh-own-status").textContent = "Hämtar dina annonser och försäljningar från Tradera…";
  try {
    const r = await marketApi({ action: "own_refresh" });
    await loadPurchases();
    $("p-refresh-own-status").textContent =
      `✓ ${r.listings} annonser på ditt konto uppdaterade` + (r.sync?.fetched != null ? ` · ${r.sync.fetched} försäljningar hämtade` : r.sync?.skipped ? ` · försäljningar: ${r.sync.skipped}` : "") + ".";
  } catch (err) {
    $("p-refresh-own-status").textContent = `${err.message}`;
  } finally {
    btn.disabled = false;
  }
});

$("p-tradera-sync").addEventListener("click", async () => {
  $("p-tradera-status").textContent = "Hämtar dina ordrar från Tradera…";
  try {
    const { sync } = await marketApi({ action: "tradera_sync" });
    await loadTradera();
    if (sync?.skipped || sync?.error) $("p-tradera-status").textContent += ` · ${sync.skipped || sync.error}`;
  } catch (err) {
    $("p-tradera-status").textContent = `${err.message}`;
  }
});

let purchasesFrom = "home";
function openPurchases(from = "home") {
  purchasesFrom = from;
  show("purchases");
  loadTradera();
  if (!$("p-date").value) $("p-date").value = new Date().toISOString().slice(0, 10);
  if (!$("e-date").value) $("e-date").value = today();
  renderPurchases();
  loadPurchases();
  renderBooks();
  loadBooks();
}

// ---------- start ----------
// Sist i filen, så att allt ovan är definierat.
if ("serviceWorker" in navigator) navigator.serviceWorker.register("/sw.js").catch(() => {});
setupHome({
  store, marketApi, getToken, inv, lagerEnabled, pendingAds, hasLocalDraft, ago,
  fee: () => getSettings().platforms?.Tradera ?? {},
  allGroups: () => allGroups(),
  homeListings,
  openSettings: () => openSettings(), openBooks: () => openBooks(), openOps: () => openOps(),
  openLager: (panel, opts) => openLager(panel, opts), openGroups: (panel) => openGroups(panel), openCapture: (group) => openCapture(group, "home"),
  priceSteps: () => campaignApi({ action: "ps_home" }),
  openAutomation: () => openCampaign("groups", null, "auto"),
});
setupGoalsEditor();
setupPriceStep({ api: (body) => campaignApi(body) });
// Vinted-utkastet: titeln läggs i rubrikfältet. Inget publiceras, och bilder, skick och text rörs inte.
setupVinted({
  api: (body) => marketApi({ action: "vinted", ...body }),
  openProduct: (q, setTitle) => openProductView({ q, back: () => show("vinted"), use: { label: "Använd i Vinted-utkastet", run: (t) => (show("vinted"), setTitle(t)) } }),
});
setupScout({ api: (body) => marketApi({ action: "scout", ...body }), openProduct: (q) => openProductView({ q, back: () => openScoutView(scoutFrom) }), openQuick: () => openQuickView() });
setupQuick({
  api: (body) => marketApi({ action: "scout", ...body }),
  decode: decodeSmall,
  toJpeg,
  openProduct: (q) => openProductView({ q, back: () => show("quick") }),
  bought: (id) => store.set("purchase_current", String(id)),
});
function openQuickView() {
  show("quick");
  openQuick();
}
let productBack = null;
function openProductView({ q = "", back = null, use = null } = {}) {
  productBack = back;
  show("product");
  openProduct({ q, use });
}
setupProduct({
  api: (body) => catalogApi({ action: "registry", ...body }),
  image: async (sha) => {
    const res = await apiFetch(`/api/catalog?image=${sha}`, { headers: { "x-app-token": getToken() } });
    if (!res.ok) throw new Error(`Fel ${res.status}`);
    return res.blob();
  },
});
setupPeople({ api: (body) => catalogApi({ action: "registry", ...body }), shrinkImage });
$("pr-go-people").addEventListener("click", () => openRegister());
$("h-scout").addEventListener("click", () => openScoutView("home"));
function openScoutView(from = "hub") {
  scoutFrom = from;
  show("scout");
  openScout();
}

if (!getToken()) openSettings("Välkommen! Ange ditt lösenord (APP_TOKEN) och tryck Spara.");
else {
  // Vänta tills hela modulen är laddad: vyer längre ner (t.ex. Kampanjer)
  // deklarerar sitt tillstånd efter den här raden.
  queueMicrotask(() => {
    if (location.hash.length > 1) openFromHash();
    else openHome();
    retryFailed();
  });
}

// ---------- Kampanj: sänk priser på dina Tradera-annonser ----------
// Listan hämtas från Tradera (dina aktiva annonser). Urvalet filtreras här; det
// nya priset räknas igen på servern från Traderas aktuella pris innan något ändras.
let kItems = [];
let kExcluded = new Set(); // annonser du avmarkerat i urvalet
const kTypes = new Set([1, 3, 4]);
const KAMPANJ_MAX = 25; // annonser per anrop till servern

async function campaignApi(body) {
  const res = await apiFetch("/api/campaign", {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-app-token": getToken() },
    body: JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.ok) throw new Error(felText(data.error) || `Fel ${res.status}`);
  return data;
}

// Samma regel som servern (lib/campaign.js), för förhandsvisningen.
function kLowerPrice(price, pct, floor, nine) {
  if (!price || !(pct > 0 && pct < 90)) return null;
  let next = Math.floor(price * (1 - pct / 100));
  if (nine && next >= 9) next = Math.floor((next + 1) / 10) * 10 - 1;
  next = Math.max(next, floor || 1);
  return next < price ? next : null;
}
function kSettings() {
  return { pct: Number($("k-pct").value), floor: Math.max(1, Number($("k-floor").value) || 1), nine: $("k-nine").checked };
}
function kPlan(it, s = kSettings()) {
  if (it.type === 1) {
    if (it.has_bids) return { skip: "har bud" };
    const opening = kLowerPrice(it.opening, s.pct, s.floor, s.nine);
    if (!opening) return { skip: "vid lägsta pris" };
    return { from: it.bin || it.opening, to: it.bin ? kLowerPrice(it.bin, s.pct, s.floor, s.nine) ?? it.bin : opening, opening };
  }
  const to = kLowerPrice(it.price, s.pct, s.floor, s.nine);
  return to ? { from: it.price, to } : { skip: "vid lägsta pris" };
}

function kFiltered() {
  const q = $("k-q").value.trim().toLowerCase();
  const days = Number($("k-days").value) || 0;
  const restarts = Number($("k-restarts").value) || 0;
  const pmin = $("k-pmin").value === "" ? null : Number($("k-pmin").value);
  const pmax = $("k-pmax").value === "" ? null : Number($("k-pmax").value);
  const campf = $("k-campf").value;
  const cat = $("k-cat").value;
  const wish = Number($("k-wish").value) || 0;
  const views = Number($("k-views").value) || 0;
  const sort = {
    days: (a, b) => (b.days ?? 0) - (a.days ?? 0),
    wish: (a, b) => (b.wishlist ?? -1) - (a.wishlist ?? -1) || (b.views ?? 0) - (a.views ?? 0),
    views: (a, b) => (b.views ?? -1) - (a.views ?? -1),
    views7: (a, b) => (b.views_7d ?? -1) - (a.views_7d ?? -1),
    cold: (a, b) => (a.wishlist ?? 99) - (b.wishlist ?? 99) || (b.views ?? 0) - (a.views ?? 0),
    price: (a, b) => (b.price ?? 0) - (a.price ?? 0),
  }[$("k-order").value];
  return kItems.filter(
    (it) =>
      kTypes.has(it.type) &&
      (!q || it.title.toLowerCase().includes(q)) &&
      (it.days ?? 0) >= days &&
      it.restarts >= restarts &&
      (pmin == null || (it.price ?? 0) >= pmin) &&
      (pmax == null || (it.price ?? 0) <= pmax) &&
      (campf === "all" || (campf === "only" ? Boolean(it.campaign) : !it.campaign)) &&
      (!cat || it.category === cat) &&
      (it.wishlist ?? 0) >= wish &&
      (it.views ?? 0) >= views,
  ).sort(sort ?? (() => 0));
}
function kSelected() {
  const s = kSettings();
  return kFiltered().filter((it) => !kExcluded.has(it.id) && !kPlan(it, s).skip);
}

function renderCampaignMetrics() {
  const n = kItems.length;
  $("k-metrics").hidden = !n;
  if (!n) return;
  const sum = kItems.reduce((a, i) => a + (i.price ?? 0), 0);
  const days = kItems.map((i) => i.days ?? 0).sort((a, b) => a - b);
  const by = (t) => kItems.filter((i) => i.type === t).length;
  $("k-m-count").textContent = n;
  $("k-m-types").textContent = [[3, "Köp nu"], [4, "butik"], [1, "auktion"]].filter(([t]) => by(t)).map(([t, l]) => `${by(t)} ${l}`).join(" · ");
  $("k-m-value").textContent = `${sum.toLocaleString("sv-SE")} kr`;
  $("k-m-avg").textContent = `snitt ${Math.round(sum / n)} kr`;
  $("k-m-days").textContent = days[Math.floor(days.length / 2)];
  $("k-m-days").title = "median";
  $("k-m-old").textContent = `median · ${days.filter((d) => d >= 30).length} st ≥ 30 dagar`;
  $("k-m-restarts").textContent = kItems.filter((i) => i.restarts > 0).length;
  const onCamp = kItems.filter((i) => i.campaign).length;
  $("k-m-lowered").textContent = onCamp ? `${onCamp} på kampanjpris` : "ingen på kampanjpris";
  const withStats = kItems.filter((i) => i.views != null);
  const total = (k) => withStats.reduce((a, i) => a + (i[k] ?? 0), 0);
  $("k-m-views").textContent = withStats.length ? total("views").toLocaleString("sv-SE") : "–";
  $("k-m-wish").textContent = withStats.length ? total("wishlist").toLocaleString("sv-SE") : "–";
  const week = withStats.filter((i) => i.views_7d != null);
  $("k-m-views-note").textContent = week.length ? `+${total("views_7d").toLocaleString("sv-SE")} senaste 7 dagarna` : withStats.length ? "utvecklingen syns om några dagar" : "";
  $("k-m-wish-note").textContent = withStats.length ? `${withStats.filter((i) => i.wishlist > 0).length} annonser bevakas` : "";
  renderInterest(withStats);
}

// Topplistor: mest bevakade, mest visade senaste veckan, och visningar utan bevakningar.
function renderInterest(list) {
  $("k-interest").hidden = !list.length;
  if (!list.length) return;
  const row = (it, value) => {
    const li = document.createElement("li");
    const a = Object.assign(document.createElement("a"), { href: it.link || "#", target: "_blank", rel: "noopener", textContent: it.title });
    li.append(a, Object.assign(document.createElement("span"), { textContent: value }));
    return li;
  };
  const top = (arr, n = 5) => arr.slice(0, n);
  $("k-top-wish").replaceChildren(...top([...list].filter((i) => i.wishlist > 0).sort((a, b) => b.wishlist - a.wishlist)).map((i) => row(i, `${i.wishlist} bevakar · ${i.price ?? "–"} kr`)));
  const byWeek = list.some((i) => i.views_7d != null) ? [...list].sort((a, b) => (b.views_7d ?? 0) - (a.views_7d ?? 0)) : [...list].sort((a, b) => b.views - a.views);
  $("k-top-views").replaceChildren(...top(byWeek).map((i) => row(i, `${i.views_7d ?? i.views} visn.`)));
  $("k-top-cold").replaceChildren(...top([...list].filter((i) => i.wishlist === 0 && i.views >= 30).sort((a, b) => b.views - a.views)).map((i) => row(i, `${i.views} visn. · ${i.price ?? "–"} kr`)));
  if (!$("k-top-wish").children.length) $("k-top-wish").append(Object.assign(document.createElement("li"), { className: "hint", textContent: "Inga bevakningar just nu." }));
  if (!$("k-top-cold").children.length) $("k-top-cold").append(Object.assign(document.createElement("li"), { className: "hint", textContent: "Inga annonser med många visningar utan bevakning." }));
}

function renderCampaignList() {
  const s = kSettings();
  const list = kFiltered();
  const selected = kSelected();
  const hidden = $("k-campf").value === "skip" ? kItems.filter((i) => i.campaign && kTypes.has(i.type)).length : 0;
  $("k-sel").textContent = kItems.length ? `${list.length} i urvalet · ${selected.length} markerade${hidden ? ` · ${hidden} ${hidden === 1 ? "kampanjprodukt dold" : "kampanjprodukter dolda"}` : ""}` : "";
  $("k-all").textContent = selected.length ? "Avmarkera alla" : "Markera alla";
  $("k-all").hidden = !list.length;
  $("k-apply").disabled = !selected.length || !(s.pct >= 1 && s.pct <= 50);
  $("k-apply").textContent = selected.length ? `Sänk ${selected.length} ${selected.length === 1 ? "annons" : "annonser"} med ${s.pct} %` : "Sänk priser";
  $("k-list").replaceChildren(
    ...list.slice(0, 300).map((it) => {
      const p = kPlan(it, s);
      const li = Object.assign(document.createElement("li"), { className: `g-row k-row${p.skip ? " skip" : ""}` });
      const box = Object.assign(document.createElement("input"), { type: "checkbox", checked: !p.skip && !kExcluded.has(it.id), disabled: Boolean(p.skip) });
      box.addEventListener("change", () => {
        if (box.checked) kExcluded.delete(it.id);
        else kExcluded.add(it.id);
        renderCampaignList();
      });
      const info = Object.assign(document.createElement("a"), { className: "open", href: it.link || "#", target: "_blank", rel: "noopener" });
      if (it.thumb) info.append(Object.assign(document.createElement("img"), { src: it.thumb, alt: "", loading: "lazy" }));
      const text = Object.assign(document.createElement("div"), { className: "info" });
      const meta = [it.campaign ? `Kampanj${it.campaign.percent ? ` −${it.campaign.percent} %` : ""}` : null, it.views != null ? `${it.views} visn.${it.views_7d ? ` (+${it.views_7d})` : ""} · ${it.wishlist} bevakar` : null, it.type_label, `${it.days ?? "?"} d`, it.restarts ? `${it.restarts} omstart${it.restarts === 1 ? "" : "er"}` : null, it.lowered_at ? `sänkt ${new Date(it.lowered_at).toLocaleDateString("sv-SE", { day: "numeric", month: "short" })}` : null].filter(Boolean).join(" · ");
      text.append(Object.assign(document.createElement("div"), { className: "name", textContent: it.title }), Object.assign(document.createElement("div"), { className: "line", textContent: meta }));
      if (it.campaign) li.classList.add("on-camp");
      info.append(text);
      const price = Object.assign(document.createElement("div"), { className: "k-price" });
      if (p.skip) price.append(Object.assign(document.createElement("span"), { textContent: `${it.price ?? "–"} kr` }), Object.assign(document.createElement("small"), { textContent: p.skip }));
      else if (it.campaign?.before) price.append(Object.assign(document.createElement("small"), { textContent: `ord. ${it.campaign.before} kr` }), Object.assign(document.createElement("s"), { textContent: `${p.from} kr` }), Object.assign(document.createElement("strong"), { textContent: `${p.to} kr` }));
      else price.append(Object.assign(document.createElement("s"), { textContent: `${p.from} kr` }), Object.assign(document.createElement("strong"), { textContent: `${p.to} kr` }));
      li.append(box, info, price);
      return li;
    }),
  );
}

async function loadCampaignItems() {
  $("kc-status").textContent = "Hämtar dina annonser från Tradera…";
  try {
    const { items = [], stats_error } = await campaignApi({ action: "items" });
    kItems = items;
    $("kc-status").textContent = items.length ? "" : "Inga aktiva annonser hittades på ditt Tradera-konto.";
    $("k-stats-hint").textContent = stats_error ? `Visningar och bevakningar kunde inte hämtas: ${stats_error}` : "Visningar och bevakningar från Tradera. Sparas varje natt, så att utvecklingen över tid syns.";
  } catch (err) {
    kItems = [];
    $("kc-status").textContent = `${err.message}`;
  }
  renderCampaignMetrics();
  renderCampaignList();
}

function kLabel(s) {
  const parts = [`−${s.pct} %`];
  if ($("k-q").value.trim()) parts.push(`”${$("k-q").value.trim()}”`);
  if (Number($("k-days").value)) parts.push(`ute ≥ ${$("k-days").value} d`);
  if (Number($("k-restarts").value)) parts.push(`omstart ≥ ${$("k-restarts").value}`);
  if ($("k-cat").value) parts.push(OWN_CATS.find((c) => c.id === $("k-cat").value)?.label ?? $("k-cat").value);
  if (Number($("k-wish").value)) parts.push(`bevakar ≥ ${$("k-wish").value}`);
  if (Number($("k-views").value)) parts.push(`visningar ≥ ${$("k-views").value}`);
  if ($("k-pmin").value || $("k-pmax").value) parts.push(`${$("k-pmin").value || 0}–${$("k-pmax").value || "∞"} kr`);
  if ($("k-campf").value === "only") parts.push("kampanjprodukter igen");
  if (kTypes.size < 3) parts.push([[3, "Köp nu"], [4, "butik"], [1, "auktion"]].filter(([t]) => kTypes.has(t)).map(([, l]) => l).join("+"));
  return parts.join(" · ");
}

$("k-apply").addEventListener("click", async () => {
  const s = kSettings();
  const sel = kSelected();
  if (!sel.length) return;
  const again = sel.filter((it) => it.campaign).length;
  if (!confirm(`Sänka ${sel.length} ${sel.length === 1 ? "annons" : "annonser"} med ${s.pct} % på Tradera nu?${again ? `\n\n${again} av dem ligger redan på kampanjpris och sänks en gång till.` : ""}\n\nLägsta pris ${s.floor} kr. Kan ångras under Kampanjer.`)) return;
  const btn = $("k-apply");
  btn.disabled = true;
  let campaign_id = null;
  const totals = { sänkt: 0, köad: 0, hoppad: 0, fel: 0 };
  const errors = [];
  try {
    for (let i = 0; i < sel.length; i += KAMPANJ_MAX) {
      $("k-apply-status").textContent = `Sänker ${Math.min(i + KAMPANJ_MAX, sel.length)} av ${sel.length}…`;
      const chunk = sel.slice(i, i + KAMPANJ_MAX).map((it) => ({ id: it.id, price: it.price }));
      const res = await campaignApi({ action: "apply", campaign_id, items: chunk, percent: s.pct, min_price: s.floor, rounding: s.nine ? "nio" : "krona", label: kLabel(s), allow_repeat: again > 0 });
      campaign_id = res.campaign_id;
      for (const r of res.results) {
        totals[r.status] = (totals[r.status] ?? 0) + 1;
        if (r.status === "fel") errors.push(r.error);
      }
      // Godtar Tradera inte nyckeln är det ingen idé att fortsätta.
      if (res.results.length && res.results.every((r) => r.status === "fel")) break;
    }
    $("k-apply-status").textContent =
      `✓ ${totals.sänkt} sänkta` + (totals.köad ? `, ${totals.köad} butiksannonser i Traderas kö` : "") + (totals.hoppad ? `, ${totals.hoppad} hoppades över` : "") + (totals.fel ? `, ${totals.fel} fel: ${[...new Set(errors)].slice(0, 2).join(" · ")}` : "") + ".";
  } catch (err) {
    $("k-apply-status").textContent = `${err.message}`;
  }
  kExcluded = new Set();
  await Promise.all([loadCampaignItems(), loadCampaigns()]);
});

const kStamp = (iso) => new Date(iso).toLocaleString("sv-SE", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
async function loadCampaigns() {
  try {
    const { campaigns = [] } = await campaignApi({ action: "campaigns" });
    $("k-campaigns").replaceChildren(...(campaigns.length ? campaigns.map(campaignRow) : [Object.assign(document.createElement("li"), { className: "hint", textContent: "Inga kampanjer än." })]));
  } catch (err) {
    $("k-campaigns").replaceChildren(Object.assign(document.createElement("li"), { className: "hint", textContent: `${err.message}` }));
  }
}
function campaignRow(c) {
  const li = Object.assign(document.createElement("li"), { className: "k-camp" });
  const head = Object.assign(document.createElement("button"), { type: "button", className: "k-camp-head" });
  const counts = [c.sold && `${c.sold} ${c.sold === 1 ? "såld" : "sålda"}`, c.lowered && `${c.lowered} sänkta`, c.queued && `${c.queued} i kö`, c.restored && `${c.restored} återställda`, c.skipped && `${c.skipped} hoppade`, c.failed && `${c.failed} fel`].filter(Boolean).join(" · ");
  head.append(
    Object.assign(document.createElement("strong"), { textContent: c.label || `−${c.percent} %` }),
    Object.assign(document.createElement("small"), { textContent: `${kStamp(c.created_at)} · ${counts || "inga annonser"}${c.undone_at ? " · ångrad" : ""}` }),
  );
  const details = Object.assign(document.createElement("ul"), { className: "k-camp-items", hidden: true });
  head.addEventListener("click", async () => {
    details.hidden = !details.hidden;
    if (details.hidden || details.childElementCount) return;
    try {
      const { items } = await campaignApi({ action: "campaign", campaign_id: c.id });
      details.replaceChildren(
        ...items.map((i) => {
          const from = i.item_type === 1 && !i.old_price ? i.old_opening : i.old_price;
          const to = i.item_type === 1 && !i.new_price ? i.new_opening : i.new_price;
          return Object.assign(document.createElement("li"), { textContent: `${i.title || i.item_id}: ${to ? `${from} → ${to} kr` : `${from ?? "–"} kr`} · ${i.status}${i.error ? ` (${i.error})` : ""}` });
        }),
      );
    } catch (err) {
      details.replaceChildren(Object.assign(document.createElement("li"), { textContent: `${err.message}` }));
    }
  });
  li.append(head);
  const follow = Object.assign(document.createElement("div"), { className: "k-follow", hidden: true });
  if (c.lowered || c.restored || c.queued) {
    const fbtn = Object.assign(document.createElement("button"), { type: "button", className: "secondary", textContent: "Uppföljning" });
    fbtn.addEventListener("click", async () => {
      follow.hidden = !follow.hidden;
      if (follow.hidden || follow.childElementCount) return;
      follow.replaceChildren(Object.assign(document.createElement("p"), { className: "hint", textContent: "Räknar…" }));
      try {
        renderFollowup(follow, await campaignApi({ action: "followup", campaign_id: c.id }));
      } catch (err) {
        follow.replaceChildren(Object.assign(document.createElement("p"), { className: "hint", textContent: `${err.message}` }));
      }
    });
    li.append(fbtn);
  }
  if (c.lowered && !c.undone_at) {
    const undo = Object.assign(document.createElement("button"), { type: "button", className: "secondary", textContent: "↩ Ångra" });
    undo.addEventListener("click", async () => {
      if (!confirm(`Återställ priserna för ${c.lowered} annonser till före kampanjen?\n\nAnnonser du ändrat själv sedan dess rörs inte.`)) return;
      undo.disabled = true;
      undo.textContent = "Återställer…";
      try {
        for (let more = true, n = 0; more && n < 40; n++) more = (await campaignApi({ action: "undo", campaign_id: c.id })).more;
      } catch (err) {
        alert(err.message);
      }
      await Promise.all([loadCampaignItems(), loadCampaigns()]);
    });
    li.append(undo);
  }
  li.append(follow, details);
  return li;
}

// Uppföljning av en kampanj: sålt, rabatt, visningar före/efter och jämförelse
// med annonser som inte sänktes. Osålda visas med pris nu (från listan ovan).
function renderFollowup(el, f) {
  const s = f.summary;
  const kr = (n) => `${Math.round(n).toLocaleString("sv-SE")} kr`;
  const metric = (label, value, note) => {
    const d = Object.assign(document.createElement("div"), { className: "metric" });
    d.append(Object.assign(document.createElement("span"), { className: "metric-label", textContent: label }), Object.assign(document.createElement("span"), { className: "metric-value", textContent: value }), Object.assign(document.createElement("span"), { className: "metric-note", textContent: note ?? "" }));
    return d;
  };
  const grid = Object.assign(document.createElement("div"), { className: "metrics" });
  grid.append(
    metric("Sålda", `${s.sold} av ${s.lowered}`, s.sold_share != null ? `${s.sold_share} % på ${f.days} ${f.days === 1 ? "dag" : "dagar"}` : ""),
    metric("Intäkt", kr(s.revenue), s.sold ? `rabatt ${kr(s.discount)} mot ord. pris` : "inget sålt än"),
    metric("Dagar till försäljning", s.median_days != null ? String(Math.round(s.median_days)) : "–", s.median_days != null ? "median" : ""),
    metric("Utan kampanj", s.others ? `${s.others.sold_share} %` : "–", s.others ? `${s.others.sold} av ${s.others.active} andra annonser sålda` : "statistik saknas för jämförelse"),
  );
  if (s.views) grid.append(metric("Visningar per dag", `${s.views.before} → ${s.views.after}`, `före → efter, ${s.views.items} annonser`));
  if (s.wishlist) grid.append(metric("Bevakningar", `${s.wishlist.at} → ${s.wishlist.now}`, `osålda annonser, vid kampanjen → nu`));
  const verdict = Object.assign(document.createElement("p"), { className: "hint" });
  if (s.others && s.sold_share != null && s.lowered >= 3) {
    const diff = s.sold_share - s.others.sold_share;
    verdict.textContent =
      diff >= 5 ? `✓ De sänkta säljer bättre: ${s.sold_share} % mot ${s.others.sold_share} % för övriga annonser under samma tid.`
      : diff <= -5 ? `De sänkta säljer inte bättre än övriga (${s.sold_share} % mot ${s.others.sold_share} %). Sänkningen verkar inte ha gjort skillnad än.`
      : `Ungefär som övriga annonser (${s.sold_share} % mot ${s.others.sold_share} %). För tidigt att säga om sänkningen hjälpte.`;
  } else verdict.textContent = f.days < 7 ? "Ge det minst en vecka innan du drar slutsatser." : "";
  const active = new Map(kItems.map((i) => [i.id, i]));
  const list = Object.assign(document.createElement("ul"), { className: "k-camp-items" });
  const order = (r) => (r.sold_at ? 0 : active.has(String(r.item_id)) ? 1 : 2);
  for (const r of [...f.items].sort((a, b) => order(a) - order(b))) {
    const now = active.get(String(r.item_id));
    const what = r.sold_at
      ? `✓ såld ${new Date(r.sold_at).toLocaleDateString("sv-SE", { day: "numeric", month: "short" })} för ${r.revenue} kr (${r.days_to_sale} d)`
      : now ? `osåld · ${now.price} kr nu${now.campaign ? " (kampanj)" : ""}${now.views != null ? ` · ${now.views} visn. · ${now.wishlist} bevakar` : ""}` : "osåld · inte aktiv längre";
    const views = r.views_before != null ? ` · visn./dag ${r.views_before.toFixed(1)} → ${r.views_after.toFixed(1)}` : "";
    list.append(Object.assign(document.createElement("li"), { className: r.sold_at ? "sold" : "", textContent: `${r.title || r.item_id}: ${r.from ?? "–"} → ${r.to ?? "–"} kr · ${what}${views}` }));
  }
  el.replaceChildren(grid, verdict, list);
}

let campaignFrom = "groups";
function openCampaign(from = "groups", preset = null, tab = "manual") {
  campaignFrom = from;
  show("campaign");
  campaignTab(tab);
  if (preset?.category !== undefined) $("k-cat").value = preset.category;
  loadCampaignItems();
  loadCampaigns();
}
$("g-go-campaign").addEventListener("click", () => openCampaign("groups"));
$("k-refresh").addEventListener("click", loadCampaignItems);
for (const id of ["k-q", "k-days", "k-restarts", "k-pmin", "k-pmax", "k-wish", "k-views", "k-pct", "k-floor"]) $(id).addEventListener("input", renderCampaignList);
for (const id of ["k-campf", "k-nine", "k-order", "k-cat"]) $(id).addEventListener("change", renderCampaignList);
for (const b of document.querySelectorAll("#k-types .chip")) {
  b.addEventListener("click", () => {
    const t = Number(b.dataset.type);
    if (kTypes.has(t)) kTypes.delete(t);
    else kTypes.add(t);
    b.classList.toggle("on", kTypes.has(t));
    renderCampaignList();
  });
}
$("k-all").addEventListener("click", () => {
  const list = kFiltered();
  if (kSelected().length) for (const it of list) kExcluded.add(it.id);
  else for (const it of list) kExcluded.delete(it.id);
  renderCampaignList();
});

// ---------- Modeller: din Schleich-katalog med försäljningsdata ----------
// Alla modeller hämtas en gång (cachas 10 min på servern); filter och sortering sker här.
let mModels = [];
let mShown = 150;
const M_PAGE = 150;
const M_FILTERS = ["m-q", "m-group", "m-type", "m-life", "m-sales", "m-sort"];
const M_TYPES = { figure: "Figur", accessory: "Tillbehör", set: "Set" };
const mNum = (v) => (v == null ? "–" : Number(v).toLocaleString("sv-SE"));

async function catalogApi(body) {
  const res = await apiFetch("/api/catalog", { method: "POST", headers: { "Content-Type": "application/json", "x-app-token": getToken() }, body: JSON.stringify(body) });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.ok) throw new Error(felText(data.error) || `Fel ${res.status}`);
  return data;
}

async function openModels() {
  show("models");
  const saved = store.get("models_filters", {});
  for (const id of M_FILTERS) if (saved[id] != null && $(id)) $(id).value = saved[id];
  if (mModels.length) return renderModels();
  $("mc-status").textContent = "Hämtar katalogen och försäljningen…";
  try {
    const { models = [], summary = {} } = await catalogApi({ action: "models" });
    mModels = models;
    renderModelMetrics(summary);
    const groups = [...new Set(models.map((m) => m.group).filter(Boolean))].sort((a, b) => a.localeCompare(b, "sv"));
    $("m-group").replaceChildren(new Option("Alla", ""), ...groups.map((g) => new Option(g, g)));
    if (saved["m-group"]) $("m-group").value = saved["m-group"];
    $("mc-status").textContent = "";
  } catch (err) {
    $("mc-status").textContent = `${err.message}`;
  }
  renderModels();
}

function renderModelMetrics(s) {
  $("m-metrics").hidden = !s.catalog;
  $("m-k-catalog").textContent = mNum(s.catalog);
  const by = (t) => mModels.filter((m) => m.in_catalog && m.type === t).length;
  $("m-k-types").textContent = `${mNum(by("figure"))} figurer · ${mNum(by("accessory"))} tillbehör · ${mNum(by("set"))} set`;
  $("m-k-sold").textContent = mNum(s.with_sales);
  $("m-k-sold-note").textContent = `${s.share_with_sales ?? 0} % av katalogen · ${mNum(s.never_seen)} aldrig sedda${s.not_in_catalog ? ` · ${mNum(s.not_in_catalog)} nummer saknas i katalogen` : ""}`;
}

const M_SORTS = {
  sold_any: (a, b) => b.sold_any - a.sold_any || b.sold_90 - a.sold_90,
  sold_90: (a, b) => b.sold_90 - a.sold_90 || b.sold_any - a.sold_any,
  median: (a, b) => (b.median ?? -1) - (a.median ?? -1),
  median_asc: (a, b) => (a.median ?? Infinity) - (b.median ?? Infinity),
  sell_through: (a, b) => (b.sell_through ?? -1) - (a.sell_through ?? -1) || b.sold - a.sold,
  active: (a, b) => b.active - a.active,
  last_sold: (a, b) => String(b.last_sold ?? "").localeCompare(String(a.last_sold ?? "")),
  own_sold: (a, b) => b.own_sold - a.own_sold || b.own_sek - a.own_sek,
  released: (a, b) => (b.released ?? 0) - (a.released ?? 0),
  released_asc: (a, b) => (a.released ?? 9999) - (b.released ?? 9999),
  model: (a, b) => Number(a.model) - Number(b.model),
};

function mFiltered() {
  const q = $("m-q").value.trim().toLowerCase();
  const group = $("m-group").value;
  const type = $("m-type").value;
  const life = $("m-life").value;
  const sales = $("m-sales").value;
  const list = mModels.filter((m) => {
    if (q && ![m.model, m.variants, m.name, m.name_de, m.name_en, m.breed, m.animal, m.group, m.series, m.line].some((v) => String(v ?? "").toLowerCase().includes(q))) return false;
    if (group && m.group !== group) return false;
    if (type && m.type !== type) return false;
    if (life && m.status !== life) return false;
    if (sales === "sold" && !m.sold_any) return false;
    if (sales === "never" && (m.sold_any || !m.in_catalog)) return false;
    if (sales === "active" && !m.active) return false;
    if (sales === "own" && !m.own_sold) return false;
    if (sales === "unknown" && m.in_catalog) return false;
    if (sales !== "unknown" && !m.in_catalog) return false; // katalogen är grunden; okända nummer bara i eget filter
    return true;
  });
  return list.sort(M_SORTS[$("m-sort").value] ?? M_SORTS.sold_any);
}

function renderModels() {
  const list = mFiltered();
  $("m-count").textContent = mModels.length ? `${mNum(list.length)} modeller` : "";
  $("m-list").replaceChildren(...list.slice(0, mShown).map(modelRow));
  $("m-more").hidden = list.length <= mShown;
  $("m-more").textContent = `Visa fler (${mNum(list.length - mShown)} kvar)`;
}

function modelRow(m) {
  const li = Object.assign(document.createElement("li"), { className: `mc-row${m.in_catalog ? "" : " unknown"}` });
  const head = Object.assign(document.createElement("button"), { type: "button", className: "m-head" });
  const left = Object.assign(document.createElement("div"), { className: "m-main" });
  const years = m.released ? `${m.released}${m.retired ? `–${m.retired}` : m.status === "current" ? "–" : ""}` : null;
  left.append(
    Object.assign(document.createElement("div"), { className: "name", textContent: `${m.model} · ${m.name ?? "okänt namn"}` }),
    Object.assign(document.createElement("div"), {
      className: "line",
      textContent: [m.in_catalog ? m.group : "Inte i katalogen", m.animal && !/^(människa|sagovarelse|växt|pusseldjur)$/i.test(m.animal) && !String(m.name ?? "").toLowerCase().includes(m.animal.toLowerCase()) && !String(m.group ?? "").toLowerCase().startsWith(m.animal.toLowerCase().slice(0, 4)) ? m.animal : null, M_TYPES[m.type] && m.type !== "figure" ? M_TYPES[m.type] : null, m.line && !["Farm World", "Wild Life"].includes(m.line) ? m.line : null, years, m.status_detail === "retiring" ? "utgår 2026" : m.status === "current" ? "i produktion" : m.status === "retired" ? "utgången" : null].filter(Boolean).join(" · "),
    }),
  );
  const right = Object.assign(document.createElement("div"), { className: "m-stats" });
  right.append(
    Object.assign(document.createElement("strong"), { textContent: m.median ? `${m.median} kr` : m.sold_any ? "–" : "" }),
    Object.assign(document.createElement("small"), { textContent: m.sold_any ? `${m.sold_any} sålda${m.sell_through != null ? ` · ${m.sell_through} %` : ""}` : m.listings ? "inga sålda" : "aldrig sedd" }),
  );
  head.append(left, right);
  const extra = [m.active ? `${m.active} till salu${m.active_low ? ` från ${m.active_low} kr` : ""}` : null, m.last_sold ? `senast såld ${new Date(m.last_sold).toLocaleDateString("sv-SE", { day: "numeric", month: "short" })}` : null, m.own_sold ? `du: ${m.own_sold} st, ${mNum(m.own_sek)} kr` : null].filter(Boolean);
  if (extra.length) left.append(Object.assign(document.createElement("div"), { className: "line m-extra", textContent: extra.join(" · ") }));
  const details = Object.assign(document.createElement("dl"), { className: "m-details", hidden: true });
  const add = (k, v) => v != null && v !== "" && details.append(Object.assign(document.createElement("dt"), { textContent: k }), Object.assign(document.createElement("dd"), { textContent: v }));
  head.addEventListener("click", () => {
    if (!details.childElementCount) {
      add("Föreslagen rubrik", m.title_sv);
      add("Linje", m.line);
      add("Tyska", m.name_de);
      add("Engelska", m.name_en);
      add("Ras", m.breed);
      add("Serie", m.series);
      add("Varianter", m.variants);
      add("Prisspann (sålda)", m.p25 ? `${m.p25}–${m.p75} kr` : null);
      add("Sålda 90 dagar", m.sold_any ? String(m.sold_90) : null);
      add("Enstaka / alla sålda", m.sold_any ? `${m.sold} / ${m.sold_any} (resten i partier)` : null);
      add("Osålda", m.unsold ? String(m.unsold) : null);
      add("Dagar till såld (median)", m.days_to_sell != null ? String(m.days_to_sell) : null);
      const a = Object.assign(document.createElement("a"), { href: `https://www.tradera.com/search?q=schleich+${m.model}`, target: "_blank", rel: "noopener", textContent: "Sök på Tradera ↗" });
      details.append(Object.assign(document.createElement("dt"), { textContent: "Tradera" }), Object.assign(document.createElement("dd"), {}));
      details.lastChild.append(a);
      const card = Object.assign(document.createElement("button"), { type: "button", className: "link", textContent: "Öppna produktkortet" });
      card.addEventListener("click", () => openProductView({ q: m.model, back: () => openAnalytics("models") }));
      details.append(Object.assign(document.createElement("dt"), { textContent: "Register" }), Object.assign(document.createElement("dd"), {}));
      details.lastChild.append(card);
    }
    details.hidden = !details.hidden;
  });
  li.append(head, details);
  return li;
}

const M_CSV = [["model", "Modellnr"], ["name", "Namn"], ["title_sv", "Föreslagen rubrik"], ["line", "Linje"], ["name_de", "Namn (tyska)"], ["group", "Djurgrupp"], ["breed", "Ras"], ["type", "Typ"], ["released", "Släppt"], ["retired", "Utgick"], ["status", "Status"], ["series", "Serie"], ["in_catalog", "I katalogen"], ["sold", "Sålda (enstaka)"], ["sold_any", "Sålda (alla)"], ["sold_90", "Sålda 90 dagar"], ["unsold", "Osålda"], ["sell_through", "Andel såld %"], ["median", "Median kr"], ["p25", "Undre kvartil kr"], ["p75", "Övre kvartil kr"], ["active", "Till salu nu"], ["active_low", "Billigast nu kr"], ["last_sold", "Senast såld"], ["own_sold", "Du sålt"], ["own_sek", "Du sålt för kr"]];
$("m-csv").addEventListener("click", () => {
  const cell = (v) => (v == null ? "" : typeof v === "boolean" ? (v ? "ja" : "nej") : /[",\n;]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : String(v));
  const rows = mFiltered().map((m) => M_CSV.map(([k]) => cell(k === "last_sold" && m[k] ? String(m[k]).slice(0, 10) : m[k])).join(","));
  const stamp = new Date().toLocaleDateString("sv-SE");
  shareFile(new File([`﻿${M_CSV.map(([, h]) => h).join(",")}\n${rows.join("\n")}\n`], `schleich-modeller-${stamp}.csv`, { type: "text/csv" }));
});
$("m-link").addEventListener("click", async () => {
  const hint = $("m-link-hint");
  hint.hidden = false;
  try {
    const { url } = await catalogApi({ action: "link" });
    const formula = `=IMPORTDATA("${url}")`;
    await navigator.clipboard.writeText(formula).catch(() => {});
    hint.textContent = `✓ Kopierat. Klistra in i cell A1 i ett Google-ark – hela katalogen med försäljning uppdateras automatiskt (ungefär varje timme): ${formula}`;
  } catch (err) {
    hint.textContent = `${err.message}`;
  }
});
for (const id of M_FILTERS) {
  $(id).addEventListener(id === "m-q" ? "input" : "change", () => {
    store.set("models_filters", Object.fromEntries(M_FILTERS.map((f) => [f, $(f).value])));
    mShown = M_PAGE;
    renderModels();
  });
}
$("m-more").addEventListener("click", () => {
  mShown += M_PAGE;
  renderModels();
});


// ---------- Analys: startsida över alla analyser ----------
// Ordnad efter frågor (mina annonser, marknaden, köpa) i stället för funktioner.
// Korten visar en levande siffra när den finns.
const OWN_CATS = [
  { id: "hastar", label: "Hästar" },
  { id: "djur", label: "Gård & vilda djur" },
  { id: "fantasy", label: "Bayala & fantasy" },
  { id: "smurfar", label: "Smurfar" },
  { id: "sadlar", label: "Sadlar & träns" },
  { id: "tillbehor", label: "Övriga tillbehör" },
  { id: "reservdelar", label: "Reservdelar" },
  { id: "partier", label: "Partier" },
];
$("k-cat").append(...OWN_CATS.map((c) => new Option(c.label, c.id)));

let ownDash = null; // { at, data }
async function loadOwnDashboard(force = false) {
  if (!force && ownDash && Date.now() - ownDash.at < 5 * 60 * 1000) return ownDash.data;
  const data = await campaignApi({ action: "dashboard" });
  ownDash = { at: Date.now(), data };
  return data;
}

function openHub() {
  show("hub");
  const now = new Date();
  marketApi({ action: "books", op: "home", year: now.getFullYear(), month: now.getMonth() + 1, fee: getSettings().platforms?.Tradera ?? {} })
    .then((h) => {
      $("hub-k-books").textContent = `${Math.round(h.year_totals?.revenue ?? 0).toLocaleString("sv-SE")} kr`;
      const goal = goalsFor(h.year, h.goal)?.total;
      $("hub-s-books").textContent = goal ? `av ${goal.toLocaleString("sv-SE")} kr` : "Resultat, kostnader och skatt";
    })
    .catch(() => {});
  loadOwnDashboard()
    .then((d) => {
      const a = d.summary?.all;
      if (!a) return;
      const nf = (v) => Number(v ?? 0).toLocaleString("sv-SE");
      $("hub-k-mydash").textContent = nf(a.active);
      $("hub-s-mydash").textContent = [a.value ? `värda ${nf(Math.round(a.value))} kr` : "", a.views_per_day != null ? `${nf(a.views_per_day)} visningar per annons och dag` : "", a.wishlist ? `${nf(a.wishlist)} bevakar` : ""].filter(Boolean).join(" · ");
      const old = (d.items ?? []).filter((i) => (i.days ?? 0) >= 30).length;
      $("hub-k-campaign").textContent = old ? `${old} äldre än 30 dagar` : "";
    })
    .catch(() => {});
  loadSite()
    .then((d) => {
      $("hub-k-site").textContent = `${(d.visits?.d7 ?? 0).toLocaleString("sv-SE")} besök`;
      $("hub-s-site").textContent = `${d.totals.d7} klick på köpknappen`;
    })
    .catch(() => {});
}
for (const card of document.querySelectorAll("#view-hub [data-go]")) {
  card.addEventListener("click", () => {
    const go = card.dataset.go;
    if (go === "mydash") return openMyDash();
    if (go === "site") return openSite();
    if (go === "campaign") return openCampaign("hub");
    if (go === "purchases") return openPurchases("hub");
    if (go === "books") return openBooks();
    openAnalytics(go);
  });
}

// ---------- Sajten (Lelutalli): klick på köpknappen och sålt efter klick ----------
let siteData = null;
async function loadSite(force = false) {
  if (!force && siteData && Date.now() - siteData.at < 5 * 60 * 1000) return siteData.data;
  const data = await campaignApi({ action: "site" });
  siteData = { at: Date.now(), data };
  return data;
}

async function openSite() {
  show("site");
  $("st-status").textContent = siteData ? "" : "Hämtar klicken…";
  try {
    renderSite(await loadSite());
  } catch (err) {
    $("st-status").textContent = `${err.message}`;
  }
}

const SITE_SOURCES = { google: "Google", bing: "Bing", duckduckgo: "DuckDuckGo", facebook: "Facebook", instagram: "Instagram", pinterest: "Pinterest", tradera: "Tradera", vinted: "Vinted", chatgpt: "ChatGPT", direkt: "Direkt (adress, bokmärke, app)", annan: "Andra sajter" };
const SITE_COUNTRIES = { FI: "Finland", SE: "Sverige", NO: "Norge", DK: "Danmark", DE: "Tyskland", EE: "Estland", US: "USA", XX: "Okänt" };

function renderSite(d) {
  const t = d.totals;
  const v = d.visits ?? { d7: 0, d30: 0, views30: 0, countries: [], sources: [], landing: [] };
  $("st-vmetrics").hidden = false;
  $("st-v-d7").textContent = String(v.d7);
  $("st-v-d30").textContent = String(v.d30);
  $("st-v-views").textContent = `${v.views30} sidvisningar${v.d30 ? ` · ${Math.round((100 * t.d30) / v.d30)} klick per 100 besök` : ""}`;
  const vmax = Math.max(1, ...d.days.map((x) => x.visits ?? 0));
  $("st-vbars").replaceChildren(
    ...d.days.map((x) => {
      const col = Object.assign(document.createElement("span"), { className: "st-day", title: `${x.day}: ${x.visits ?? 0} besök, ${x.views ?? 0} sidvisningar` });
      const bar = Object.assign(document.createElement("i"), { className: "vis" });
      bar.style.height = `${(100 * (x.visits ?? 0)) / vmax}%`;
      col.append(bar);
      return col;
    }),
  );
  const row = (label, note) => {
    const li = document.createElement("li");
    li.append(Object.assign(document.createElement("strong"), { textContent: label }), Object.assign(document.createElement("span"), { textContent: note }));
    return li;
  };
  const none = () => Object.assign(document.createElement("li"), { className: "hint", textContent: "Inga besök ännu" });
  $("st-sources").replaceChildren(...(v.sources.length ? v.sources.map((x) => row(SITE_SOURCES[x.source] ?? x.source, `${x.visits} besök`)) : [none()]));
  $("st-countries").replaceChildren(...(v.countries.length ? v.countries.map((x) => row(SITE_COUNTRIES[x.country] ?? x.country, `${x.visits} besök · ${x.views} sidvisningar`)) : [none()]));
  $("st-landing").replaceChildren(...(v.landing.length ? v.landing.map((x) => row(x.path, `${x.visits} besök · ${x.views} sidvisningar`)) : [none()]));
  const DEVICE = { mobil: "Mobil", dator: "Dator", surfplatta: "Surfplatta" };
  const clicksBy = (list, key) => new Map((list ?? []).map((x) => [key(x), x.clicks]));
  const cDev = clicksBy(d.clicks?.devices, (x) => x.device);
  const cCity = clicksBy(d.clicks?.cities, (x) => `${x.city}|${x.country}`);
  const devices = [...new Set([...(v.devices ?? []).map((x) => x.device), ...cDev.keys()])];
  $("st-devices").replaceChildren(
    ...(devices.length
      ? devices.map((dev) => {
          const x = (v.devices ?? []).find((y) => y.device === dev);
          return row(DEVICE[dev] ?? dev, `${x?.visits ?? 0} besök · ${cDev.get(dev) ?? 0} klick`);
        })
      : [none()]),
  );
  $("st-cities").replaceChildren(
    ...((v.cities ?? []).length
      ? v.cities.map((x) => row(`${x.city === "okänd" ? "Okänd ort" : x.city}${x.country && x.country !== "FI" ? ` (${x.country})` : ""}`, `${x.visits} besök · ${cCity.get(`${x.city}|${x.country}`) ?? 0} klick`))
      : [none()]),
  );
  const kr = (n) => `${Number(n).toLocaleString("sv-SE")} kr`;
  $("st-status").textContent = t.d30 || v.d30 ? "" : "Inga besök eller klick ännu. De syns här när någon hittar lelutalli.fi.";
  $("st-metrics").hidden = false;
  $("st-m-d7").textContent = String(t.d7);
  $("st-m-d7n").textContent = "på köpknappen";
  $("st-m-d30").textContent = String(t.d30);
  $("st-m-lang").textContent = `fi ${t.fi} · sv ${t.sv}`;
  $("st-m-sold").textContent = String(d.sold.count);
  $("st-m-rev").textContent = d.sold.count ? kr(d.sold.revenue) : "inga än";
  $("st-m-items").textContent = String(t.items);
  // Stapel per dag: finska och svenska klick staplade.
  const max = Math.max(1, ...d.days.map((x) => x.total));
  $("st-bars").replaceChildren(
    ...d.days.map((x) => {
      const col = Object.assign(document.createElement("span"), { className: "st-day", title: `${x.day}: ${x.total} klick (fi ${x.fi}, sv ${x.sv})` });
      const fi = Object.assign(document.createElement("i"), { className: "fi" });
      const sv = Object.assign(document.createElement("i"), { className: "sv" });
      fi.style.height = `${(100 * x.fi) / max}%`;
      sv.style.height = `${(100 * x.sv) / max}%`;
      col.append(sv, fi);
      return col;
    }),
  );
  const item = (title, url, note) => {
    const li = document.createElement("li");
    const a = Object.assign(document.createElement(url ? "a" : "strong"), { textContent: title || "Okänd annons" });
    if (url) Object.assign(a, { href: url, target: "_blank", rel: "noopener" });
    li.append(a, Object.assign(document.createElement("span"), { textContent: note }));
    return li;
  };
  const empty = (text) => Object.assign(document.createElement("li"), { className: "hint", textContent: text });
  $("st-top").replaceChildren(
    ...(d.top.length
      ? d.top.map((x) => item(x.title, x.url, `${x.clicks} klick${x.fi ? ` (${x.fi} från Finland)` : ""} · ${x.status === "Såld" ? "såld" : x.price ? kr(x.price) : ""}`))
      : [empty("Inga klick ännu")]),
  );
  $("st-sold").replaceChildren(...(d.sold.items.length ? d.sold.items.map((x) => item(x.title, null, `${kr(x.unit_price ?? 0)} · ${String(x.at).slice(0, 10)}`)) : [empty("Inga än")]));
}

// ---------- Mina annonser: visningar, bevakningar och försäljning per kategori ----------
let mdCat = store.get("mydash_cat", "alla");
const nfs = (n) => (n == null ? "–" : Number(n).toLocaleString("sv-SE"));

async function openMyDash() {
  show("mydash");
  $("md-status").textContent = ownDash ? "" : "Hämtar dina annonser från Tradera…";
  try {
    renderMyDash(await loadOwnDashboard());
  } catch (err) {
    $("md-status").textContent = `${err.message}`;
  }
}

function renderMyDash(d) {
  const cats = [d.summary.all, ...d.summary.categories];
  $("md-status").textContent = [
    d.stats_error && `Visningar och bevakningar kunde inte hämtas: ${d.stats_error}`,
    d.sales_error && "Försäljningen kunde inte hämtas just nu. Öppna vyn igen för att försöka på nytt.",
  ]
    .filter(Boolean)
    .join(" ");
  $("md-cats").replaceChildren(
    ...cats.filter((c) => c.id === "alla" || c.active || c.sold).map((c) => {
      const b = Object.assign(document.createElement("button"), { type: "button", className: `chip${c.id === mdCat ? " on" : ""}` });
      b.append(c.label, Object.assign(document.createElement("small"), { textContent: ` ${c.active}` }));
      b.addEventListener("click", () => {
        mdCat = c.id;
        store.set("mydash_cat", mdCat);
        renderMyDash(d);
      });
      return b;
    }),
  );
  const s = cats.find((c) => c.id === mdCat) ?? d.summary.all;
  $("md-metrics").hidden = false;
  $("md-m-active").textContent = nfs(s.active);
  $("md-m-value").textContent = s.active ? `till salu för ${nfs(s.value)} kr` : "";
  $("md-m-vpd").textContent = s.views_per_day == null ? "–" : String(s.views_per_day).replace(".", ",");
  $("md-m-views").textContent = s.views ? `${nfs(s.views)} visningar${s.has_7d ? ` · +${nfs(s.views_7d)} senaste 7 d` : ""}` : "";
  $("md-m-w100").textContent = s.wish_per_100 == null ? "–" : String(s.wish_per_100).replace(".", ",");
  $("md-m-wish").textContent = s.views ? `${nfs(s.wishlist)} bevakningar · ${s.watched} annonser bevakas` : "";
  $("md-m-sold").textContent = d.sales_error ? "–" : nfs(s.sold);
  $("md-m-rev").textContent = d.sales_error ? "kunde inte hämtas" : s.sold ? `${nfs(s.revenue)} kr · snitt ${nfs(s.avg_sold)} kr` : "inga sålda senaste 30 dagarna";
  // Jämförelse: alla kategorier, stapel för visningar per annons och dag.
  const rows = d.summary.categories.filter((c) => c.active || c.sold);
  const maxV = Math.max(1, ...rows.map((c) => c.views_per_day ?? 0));
  $("md-rows").replaceChildren(
    ...rows.map((c) => {
      const tr = document.createElement("tr");
      tr.className = c.id === mdCat ? "on" : "";
      const bar = Object.assign(document.createElement("span"), { className: "md-bar" });
      bar.style.width = `${Math.round((100 * (c.views_per_day ?? 0)) / maxV)}%`;
      const track = Object.assign(document.createElement("span"), { className: "md-track" });
      track.append(bar);
      const wrap = Object.assign(document.createElement("span"), { className: "md-vcell" });
      wrap.append(track, Object.assign(document.createElement("span"), { className: "md-num", textContent: c.views_per_day == null ? "–" : String(c.views_per_day).replace(".", ",") }));
      const vcell = document.createElement("td");
      vcell.append(wrap);
      tr.append(
        Object.assign(document.createElement("td"), { textContent: c.label }),
        Object.assign(document.createElement("td"), { className: "n", textContent: nfs(c.active) }),
        vcell,
        Object.assign(document.createElement("td"), { className: "n", textContent: c.wish_per_100 == null ? "–" : String(c.wish_per_100).replace(".", ",") }),
        Object.assign(document.createElement("td"), { className: "n", textContent: c.sold ? `${c.sold} st` : "–" }),
      );
      tr.addEventListener("click", () => {
        mdCat = c.id;
        store.set("mydash_cat", mdCat);
        renderMyDash(d);
      });
      return tr;
    }),
  );
  // Topplistor för vald kategori.
  const list = (d.items ?? []).filter((i) => (mdCat === "alla" || i.category === mdCat) && i.views != null);
  const row = (it, value) => {
    const li = document.createElement("li");
    li.append(Object.assign(document.createElement("a"), { href: it.link || "#", target: "_blank", rel: "noopener", textContent: it.title }), Object.assign(document.createElement("span"), { textContent: value }));
    return li;
  };
  const fill = (id, arr, fmt, empty) => $(id).replaceChildren(...(arr.length ? arr.slice(0, 5).map((i) => row(i, fmt(i))) : [Object.assign(document.createElement("li"), { className: "hint", textContent: empty })]));
  fill("md-top-wish", [...list].filter((i) => i.wishlist > 0).sort((a, b) => b.wishlist - a.wishlist), (i) => `${i.wishlist} bevakar · ${i.price ?? "–"} kr`, "Inga bevakningar just nu.");
  const hasWeek = list.some((i) => i.views_7d != null);
  fill("md-top-views", [...list].sort((a, b) => (hasWeek ? (b.views_7d ?? 0) - (a.views_7d ?? 0) : b.views - a.views)), (i) => `${hasWeek ? `+${i.views_7d ?? 0}` : i.views} visn.`, "Inga visningar än.");
  fill("md-top-cold", [...list].filter((i) => i.wishlist === 0 && i.views >= 30).sort((a, b) => b.views - a.views), (i) => `${i.views} visn. · ${i.price ?? "–"} kr`, "Inga annonser med många visningar utan bevakning.");
  $("md-to-campaign").textContent = mdCat === "alla" ? "Öppna i Kampanj" : `Öppna ${s.label.toLowerCase()} i Kampanj`;
}
$("md-to-campaign").addEventListener("click", () => openCampaign("hub", { category: mdCat === "alla" ? "" : mdCat }));


// ---------- Publicera: ProLister (CSV) eller direkt via Traderas API ----------
// Valet sparas. API:et lägger ut godkända Tradera-annonser en i taget, med samma
// inställningar som exporten. Kräver annonser i databasen och ett kopplat konto.
let pubMode = store.get("pub_mode", "prolister") === "api" ? "api" : "prolister";
var euTouched = false; // du har själv ändrat EU-rutan (annars följer den standardinställningen)
$("g-api-eu").addEventListener("change", () => (euTouched = true));
const pubSkip = new Set(); // godkända annonser du avmarkerat (gäller både API och ProLister)
const pubCandidates = () => sentListings.filter((l) => l.status === "Godkänd" && (l.channel || "Tradera") === "Tradera" && !l.tradera_item_id);
const pubSelected = () => pubCandidates().filter((l) => !pubSkip.has(l.id));
const apiCandidates = pubSelected;

function renderPublishChoice() {
  for (const b of document.querySelectorAll("#g-pub-choice .chip")) b.classList.toggle("on", b.dataset.pub === pubMode);
  const all = pubCandidates();
  const sel = pubSelected();
  $("g-pub-bar").hidden = !all.length;
  $("g-pub-sel").textContent = `${sel.length} av ${all.length} markerade`;
  $("g-pub-all").textContent = sel.length ? "Avmarkera alla" : "Markera alla";
  const api = pubMode === "api";
  $("g-api").hidden = !api;
  if (api) {
    $("g-export").hidden = true;
    $("g-export-all-label").hidden = true;
    $("g-export-links").hidden = true;
  } else if (all.length) {
    $("g-export").textContent = `Exportera ${sel.length} till ProLister`;
    $("g-export").disabled = !sel.length && !$("g-export-all").checked;
  }
  $("g-api-eu-label").textContent = "Tillåt köpare i EU (Tradera räknar frakten per land)";
  if (!euTouched) $("g-api-eu").checked = Boolean(getSettings().listing?.eu_default);
  const n = sel.length;
  $("g-api-publish").disabled = !adsDb() || !n;
  $("g-api-publish").textContent = n ? `Publicera ${n} ${n === 1 ? "annons" : "annonser"} på Tradera` : "Publicera på Tradera";
  if (!adsDb()) $("g-api-hint").textContent = "Publicering via API kräver att annonserna sparas i databasen (Inställningar → Annonser i databasen).";
  else if (!all.length && !$("g-api-results").childElementCount) $("g-api-hint").textContent = "Inga godkända Tradera-annonser att publicera.";
  else if (!n && !$("g-api-results").childElementCount) $("g-api-hint").textContent = "Markera de annonser som ska publiceras.";
  else if (!$("g-api-results").childElementCount) $("g-api-hint").textContent = "Tips: markera bara en annons första gången och kontrollera den på Tradera.";
}
$("g-pub-all").addEventListener("click", () => {
  const all = pubCandidates();
  if (pubSelected().length) for (const l of all) pubSkip.add(l.id);
  else for (const l of all) pubSkip.delete(l.id);
  renderSent();
});
for (const b of document.querySelectorAll("#g-pub-choice .chip")) {
  b.addEventListener("click", () => {
    pubMode = b.dataset.pub;
    store.set("pub_mode", pubMode);
    renderSent();
  });
}

$("g-api-publish").addEventListener("click", async () => {
  const todo = pubSelected();
  if (!todo.length) return;
  const s = getSettings().listing ?? {};
  const eu = $("g-api-eu").checked;
  const msg = `Publicera ${todo.length === 1 ? `"${todo[0].title}"` : `${todo.length} annonser`} direkt på Tradera?\n\nKöp nu i 30 dagar · ${s.schleich_category ?? ""} · ${s.schleich_condition ?? ""} · frakt enligt inställningarna.${eu ? "\nKöpare i EU: ja, Tradera räknar frakten per land." : "\nKöpare: Sverige."}`;
  if (!confirm(msg)) return;
  const btn = $("g-api-publish");
  btn.disabled = true;
  $("g-api-results").replaceChildren();
  let ok = 0;
  for (const [i, l] of todo.entries()) {
    $("g-api-hint").textContent = `Publicerar ${i + 1} av ${todo.length}: ${l.title}…`;
    const li = document.createElement("li");
    try {
      const r = await campaignApi({ action: "publish", id: l.id, settings: getSettings(), eu });
      ok++;
      li.append(`✓ ${l.title}${r.eu ? " (EU)" : ""} – `);
      if (r.url) li.append(Object.assign(document.createElement("a"), { href: r.url, target: "_blank", rel: "noopener", textContent: r.done ? "ute på Tradera" : "skickad (Tradera behandlar den)" }));
      else li.append(r.done ? "ute på Tradera" : "skickad till Tradera");
    } catch (err) {
      li.textContent = `${l.title}: ${err.message}`;
    }
    $("g-api-results").append(li);
  }
  $("g-api-hint").textContent = `${ok} av ${todo.length} publicerade.${ok ? " Kontrollera på Tradera att allt stämmer." : ""}`;
  await renderSent();
});
