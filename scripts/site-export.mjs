// Finlandssajten: hämtar allt sajten behöver till site/build/data.json och bilderna till
// site/dist/img/. Körs varje natt i GitHub Actions (.github/workflows/site.yml).
// Bara läsning: D1 (dina annonser + katalogen) via wrangler, Traderas API med appnycklarna.
// Köparnas användarnamn hämtas aldrig in – bara omdömenas text och datum.
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";

const cfg = JSON.parse(readFileSync("site/config.json", "utf8"));
const alias = cfg.tradera.alias;

const d1 = (db, sql) =>
  JSON.parse(execFileSync("npx", ["--yes", "wrangler@4.150.0", "d1", "execute", db, "--remote", "--json", "--command", sql], { cwd: "worker", maxBuffer: 512 * 1024 * 1024 }).toString())[0].results;
const sq = (s) => `'${String(s).replace(/'/g, "''")}'`;

const H = { "X-App-Id": String(process.env.TRADERA_APP_ID), "X-App-Key": process.env.TRADERA_APP_KEY, Accept: "application/json" };
async function tradera(path) {
  const r = await fetch(`https://api.tradera.com${path}`, { headers: H, signal: AbortSignal.timeout(20000) });
  if (!r.ok) throw new Error(`Tradera ${r.status} ${path.replace(/\d{6,}/g, "{id}")}`);
  return r.json();
}
async function pool(items, n, fn) {
  const out = [];
  let i = 0;
  await Promise.all(Array.from({ length: n }, async () => {
    while (i < items.length) {
      const k = i++;
      out[k] = await fn(items[k]).catch((e) => ({ error: e.message }));
    }
  }));
  return out;
}

// 1. Dina Schleich-annonser: aktiva + sålda senaste dagarna.
const since = new Date(Date.now() - cfg.sold_days * 864e5).toISOString().slice(0, 10);
const rows = d1(
  "loppis",
  `SELECT id, title, model_number, price, type, status, end_at, url, condition, description, raw FROM listings
   WHERE seller = ${sq(alias)} AND title LIKE '%schleich%'
     AND (status = 'Aktiv' OR (status = 'Såld' AND COALESCE(sold_seen, end_at) >= ${sq(since)}))`,
);
console.log("annonser", rows.length, "aktiva", rows.filter((r) => r.status === "Aktiv").length);

// 2. Traderas egna uppgifter för de aktiva: EU-öppen?, fraktval, slutdatum, bilder.
const details = await pool(rows.filter((r) => r.status === "Aktiv"), 4, (r) => tradera(`/v4/items/${r.id}`));
const byId = new Map(details.filter((d) => d?.id).map((d) => [String(d.id), d]));
console.log("objekt från Tradera", byId.size, "fel", details.filter((d) => d?.error).length);

const parse = (s) => {
  try {
    return JSON.parse(s);
  } catch {
    return null;
  }
};
const listings = rows
  .map((r) => {
  const d = byId.get(String(r.id));
  const raw = parse(r.raw) ?? {};
  return {
    id: String(r.id),
    title: r.title,
    model: /^\d{5}/.test(r.model_number ?? "") ? String(r.model_number).slice(0, 5) : null,
    price: d?.buyItNowPrice || d?.maxBid || r.price,
    type: r.type,
    status: r.status !== "Aktiv" ? "Såld" : new Date(d?.endDate ?? r.end_at) > new Date() ? "Aktiv" : "Avslutad",
    end_at: d?.endDate ?? r.end_at,
    url: d?.itemLink ?? r.url,
    condition: r.condition,
    description: r.description,
    accepted: d?.acceptedBuyerId ?? null,
    shipping_options: d?.shippingOptions ?? [],
    image_links: (d?.imageLinks ?? raw.imageLinks ?? []).slice(0, cfg.max_images),
  };
  })
  .filter((l) => l.status !== "Avslutad");
console.log("EU-öppna", listings.filter((l) => l.accepted === 3 || l.accepted === 4).length);

// 3. Bilderna (dina egna foton) till sajten.
let saved = 0;
await pool(listings, 6, async (l) => {
  l.images = [];
  for (const [n, src] of l.image_links.entries()) {
    try {
      const r = await fetch(src, { signal: AbortSignal.timeout(20000) });
      if (!r.ok) continue;
      mkdirSync(`site/dist/img/${l.id}`, { recursive: true });
      writeFileSync(`site/dist/img/${l.id}/${n + 1}.jpg`, Buffer.from(await r.arrayBuffer()));
      l.images.push(`/img/${l.id}/${n + 1}.jpg`);
      saved++;
    } catch {}
  }
  // Mindre bild till figurkorten (Traderas "preview"-format av första bilden).
  if (l.image_links[0]) {
    try {
      const r = await fetch(l.image_links[0].replace("/images/", "/preview/"), { signal: AbortSignal.timeout(20000) });
      if (r.ok) {
        writeFileSync(`site/dist/img/${l.id}/c.jpg`, Buffer.from(await r.arrayBuffer()));
        l.thumb = `/img/${l.id}/c.jpg`;
      }
    } catch {}
  }
  delete l.image_links;
});
console.log("bilder", saved);

// 4. Katalogen: raderna för modellnumren + antal figurer per hästras.
const models = [...new Set(listings.map((l) => l.model).filter(Boolean))];
const catalog = {};
for (let i = 0; i < models.length; i += 90) {
  const part = models.slice(i, i + 90);
  for (const it of d1("schleich", `SELECT * FROM item WHERE base_number IN (${part.map(sq).join(",")}) ORDER BY item_id`)) catalog[String(it.base_number)] ??= it;
}
const breed_counts = Object.fromEntries(
  d1("schleich", `SELECT breed, COUNT(*) AS n, MIN(release_year) AS first, MAX(COALESCE(retired_year, release_year)) AS last FROM item WHERE animal_group = 'Horses' AND breed <> '' AND item_type = 'figure' GROUP BY breed`).map((b) => [b.breed, { n: b.n, first: b.first, last: b.last }]),
);
console.log("katalogträffar", Object.keys(catalog).length, "av", models.length);

// 5. Dina omdömen på Tradera (poäng, senaste 12 månaderna, senaste kommentarerna).
let feedback = null;
try {
  const u = await tradera(`/v4/users/by-alias/${encodeURIComponent(alias)}`);
  const sum = await tradera(`/v4/users/${u.id}/feedback/summary`);
  const list = await tradera(`/v4/users/${u.id}/feedback?role=Seller&maxNumberOfItems=60`);
  const pos = sum.lastTwelveMonth?.totalPositive ?? 0;
  const neg = sum.lastTwelveMonth?.totalNegative ?? 0;
  feedback = {
    total: u.totalRating,
    last12: { pos, neg },
    score: pos + neg ? Math.round((50 * pos) / (pos + neg)) / 10 : 5,
    comments: (Array.isArray(list) ? list : [])
      .filter((f) => f.feedbackRating === 3 && String(f.comment ?? "").trim().length >= 8)
      .map((f) => ({ date: String(f.created).slice(0, 10), text: String(f.comment).replace(/\s+/g, " ").trim().slice(0, 140) })),
  };
  console.log("omdömen", feedback.total, feedback.last12, "citat", feedback.comments.length);
} catch (e) {
  console.log("omdömen saknas:", e.message);
}

// 6. Växelkursen SEK per EUR (ECB), annars reservvärdet i config.
let eur_rate = cfg.eur_fallback;
try {
  const xml = await (await fetch("https://www.ecb.europa.eu/stats/eurofxref/eurofxref-daily.xml", { signal: AbortSignal.timeout(15000) })).text();
  const m = xml.match(/currency='SEK' rate='([\d.]+)'/);
  if (m) eur_rate = Number(m[1]);
} catch {}
console.log("SEK/EUR", eur_rate);

mkdirSync("site/build", { recursive: true });
writeFileSync("site/build/data.json", JSON.stringify({ generated: new Date().toISOString(), eur_rate, listings, catalog, breed_counts, feedback }));
