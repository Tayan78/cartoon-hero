// Traderas fraktalternativ från Sverige för Schleich-kategorin (bara läsning, inga hemligheter
// Kör: lägg till ett steg "node scripts/shipping-options.mjs" med TRADERA_APP_ID/KEY i probe-search.yml och kör jobbet.
// Resultat 2026-12-09: 129 produkter, alla med mottagarland SE – inget färdigt fraktalternativ
// till Finland; "Alternative" (bolag 6, produkt 10) = annat fraktsätt med eget pris.
// skrivs ut): vilka fraktbolag och produkter som finns till Finland, med vikt och pris.
const BASE = process.env.TRADERA_BASE_URL || "https://api.tradera.com";
const url = `${BASE}/v4/reference-data/shipping-options?fromCountryCodes=SE&categoryIds=1000532`;
const res = await fetch(url, { headers: { "X-App-Id": String(process.env.TRADERA_APP_ID), "X-App-Key": process.env.TRADERA_APP_KEY, Accept: "application/json" } });
const data = await res.json().catch(() => null);
if (!res.ok) {
  console.log("Fel", res.status, JSON.stringify(data).slice(0, 500));
  process.exit(1);
}
const pick = (o, k) => o?.[k] ?? o?.[k[0].toUpperCase() + k.slice(1)];
const spans = pick(data, "productsPerWeightSpan") ?? [];
const rows = [];
for (const s of spans) {
  for (const p of pick(s, "products") ?? pick(s, "shippingProducts") ?? []) rows.push({ span: pick(s, "weight") ?? pick(s, "maxWeight") ?? null, ...p });
}
console.log("viktspann:", spans.length, "produkter:", rows.length, "nycklar i ett spann:", Object.keys(spans[0] ?? {}).join(","));
const to = (c) => rows.filter((r) => String(pick(r, "toCountry") ?? "").toUpperCase() === c);
for (const c of ["FI", "SE"]) {
  console.log(`\n=== till ${c} (${to(c).length} st) ===`);
  for (const r of to(c).sort((a, b) => (pick(a, "weight") ?? 0) - (pick(b, "weight") ?? 0) || (pick(a, "price") ?? 0) - (pick(b, "price") ?? 0))) {
    const d = pick(r, "deliveryInformation") ?? {};
    console.log(`${pick(r, "weight")} kg | ${pick(r, "shippingProvider")} (${pick(r, "shippingProviderId")}) | ${pick(r, "name")} (produkt ${pick(r, "id")}) | ${pick(r, "price")} kr | leverans: ${JSON.stringify(d).slice(0, 120)}`);
  }
}
const countries = [...new Set(rows.map((r) => pick(r, "toCountry")))];
console.log("\nländer:", countries.join(", "));

// Detaljer för "annat fraktsätt" och DHL Express (internationellt?).
const seen = new Set();
for (const r of rows) {
  const k = `${pick(r, "shippingProviderId")}:${pick(r, "id")}`;
  if (seen.has(k) || ![6, 20].includes(Number(pick(r, "shippingProviderId")))) continue;
  seen.add(k);
  console.log("\nDETALJ", k, JSON.stringify(r).slice(0, 1500));
}
