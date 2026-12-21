// Läsande kontroll av Traderas REST v4 (arbetsorder 02, docs/PARTIFORSOK.md).
//
// Kör LOKALT på din egen dator med appens nycklar i miljön – aldrig i GitHub Actions
// (repot är publikt och loggarna syns för alla):
//
//   TRADERA_APP_ID=… TRADERA_APP_KEY=… node scripts/tradera-schema-check.mjs
//
// Gör högst 3 anrop: search/advanced (en sida, samma kategori som bevakningen),
// items/{id} (första träffen) och pricing/sold-items (en sökfras, senaste 7 dagarna).
// Skriver BARA fältnamn, typer, antal null/saknade och sammanräkningar (antal bildlänkar,
// fraktalternativ, annonsformer). Inga värden, rubriker, säljare, priser eller nycklar.
// Inget sparas på disk.

const BASE = process.env.TRADERA_BASE_URL || "https://api.tradera.com";
const ID = process.env.TRADERA_APP_ID;
const KEY = process.env.TRADERA_APP_KEY;
const CATEGORY = 1000532; // samma kategori som bevakningen (worker/src/watcher.js)
const SOLD_QUERY = process.env.SOLD_QUERY || "schleich häst";

if (!ID || !KEY) {
  console.error("Saknar TRADERA_APP_ID och TRADERA_APP_KEY i miljön. Inget anrop gjordes.");
  process.exit(2);
}

async function call(path, body) {
  const res = await fetch(`${BASE}${path}`, {
    method: body ? "POST" : "GET",
    headers: { "X-App-Id": String(ID), "X-App-Key": KEY, Accept: "application/json", ...(body ? { "Content-Type": "application/json" } : {}) },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(20000),
  });
  const text = await res.text();
  let data = null;
  try {
    data = JSON.parse(text);
  } catch {}
  return { status: res.status, data };
}

const typeOf = (v) => (v === null ? "null" : Array.isArray(v) ? "array" : typeof v);

// Fältnamn → typer och antal null/saknade över en lista objekt (nästlat med punkt).
export function schema(objs, prefix = "", out = new Map(), depth = 0) {
  const keys = new Set(objs.flatMap((o) => (o && typeof o === "object" && !Array.isArray(o) ? Object.keys(o) : [])));
  for (const k of keys) {
    const name = prefix + k;
    const vals = objs.map((o) => (o && typeof o === "object" ? o[k] : undefined));
    const e = out.get(name) ?? { types: new Set(), nulls: 0, missing: 0, n: 0 };
    for (const v of vals) {
      e.n++;
      if (v === undefined) e.missing++;
      else if (v === null) e.nulls++;
      else e.types.add(typeOf(v));
    }
    out.set(name, e);
    if (depth < 2) {
      const objsIn = vals.filter((v) => v && typeof v === "object" && !Array.isArray(v));
      if (objsIn.length) schema(objsIn, `${name}.`, out, depth + 1);
      const arrIn = vals.filter(Array.isArray).flat().filter((v) => v && typeof v === "object");
      if (arrIn.length) schema(arrIn, `${name}[].`, out, depth + 1);
    }
  }
  return out;
}

function printSchema(title, objs) {
  console.log(`\n## ${title} (${objs.length} objekt)`);
  for (const [name, e] of [...schema(objs)].sort(([a], [b]) => a.localeCompare(b))) {
    console.log(`  ${name}: ${[...e.types].join("|") || "–"}${e.nulls ? ` · null ${e.nulls}` : ""}${e.missing ? ` · saknas ${e.missing}` : ""}`);
  }
}

const tally = (vals) => Object.fromEntries([...vals.reduce((m, v) => m.set(String(v), (m.get(String(v)) ?? 0) + 1), new Map())]);
const arrLen = (o, ...keys) => {
  for (const k of keys) if (Array.isArray(o?.[k])) return o[k].length;
  return null;
};

// 1. search/advanced – samma anrop som bevakningen gör var 30:e sekund.
const s = await call("/v4/search/advanced", { categoryId: CATEGORY, itemsPerPage: 50, pageNumber: 1, orderBy: "StartDateDescending" });
console.log(`search/advanced: HTTP ${s.status}`);
const items = s.data?.items ?? s.data?.Items ?? [];
if (s.data && typeof s.data === "object") console.log(`  toppnivå: ${Object.keys(s.data).join(", ")}`);
if (items.length) {
  printSchema("search/advanced items[]", items);
  console.log(`  itemType: ${JSON.stringify(tally(items.map((i) => i.itemType ?? i.ItemType ?? "saknas")))}`);
  console.log(`  antal bildlänkar per träff: ${JSON.stringify(tally(items.map((i) => arrLen(i, "imageLinks", "ImageLinks", "images") ?? "saknas")))}`);
}

// 2. items/{id} – första träffen (detaljanropet bevakningen gör för frakt).
const firstId = items[0]?.id ?? items[0]?.Id;
if (firstId) {
  const d = await call(`/v4/items/${encodeURIComponent(firstId)}`);
  console.log(`\nitems/{id}: HTTP ${d.status}`);
  if (d.data && typeof d.data === "object") {
    printSchema("items/{id}", [d.data]);
    console.log(`  fraktalternativ: ${arrLen(d.data, "shippingOptions", "ShippingOptions") ?? "saknas"} · bildlänkar: ${arrLen(d.data, "imageLinks", "ImageLinks", "images") ?? "saknas"}`);
  }
} else console.log("\nitems/{id}: hoppades över (ingen träff)");

// 3. pricing/sold-items – licensierad prishistorik (kontroll av fälten, ingen statistik).
const from = new Date(Date.now() - 7 * 864e5).toISOString().slice(0, 10);
const p = await call(`/v4/pricing/sold-items?categoryId=${CATEGORY}&query=${encodeURIComponent(SOLD_QUERY)}&soldFrom=${from}`);
console.log(`\npricing/sold-items: HTTP ${p.status}`);
if (p.data && typeof p.data === "object") {
  console.log(`  toppnivå: ${Object.keys(p.data).join(", ")}`);
  const list = Object.values(p.data).find(Array.isArray) ?? [];
  if (list.length) printSchema("pricing/sold-items rader", list);
}
console.log("\nKlart. 3 anrop. Inga värden skrevs ut.");
