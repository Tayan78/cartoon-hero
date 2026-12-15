import { summarizeLens } from "./lens.js";
// Testläge (MOCK=1): fejkade svar så att appen kan provas utan API-nycklar.
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export async function mockVisionRaw() {
  const summary = await mockVision();
  return { summary, raw: [{ webDetection: { bestGuessLabels: [{ label: "rörstrand mon amie", languageCode: "sv" }] } }] };
}

// Enkelt läge i testläge: Schleich-hästen från testerna, annonser på flera sajter.
export async function mockSimple({ note }, onStatus) {
  await sleep(600);
  onStatus("Söker på Google…");
  await sleep(800);
  const none = note?.includes("inga annonser");
  const raw = {
    item: { name: "Schleich Pinto Yearling", category: "Leksaker / samlarfigurer", brand: "Schleich", model: "Pinto Jährling", article_number: "13695", article_number_source: "google", age: "ca 2010", production_years: "2010-2014", listing_name: "Pinto ettåring häst", condition: "Gott skick", confidence_id: "high" },
    candidates: [{ name: "Schleich Pinto föl", article_number: "13803" }],
    evidence: "Bildsöket och flera annonser visar samma figur med nummer 13695.",
    price_sek: { low: 45, median: 79, high: 150, confidence: "medium" },
    listings: none
      ? []
      : [
          { title: "Schleich 13695 Pinto Jährling", url: "https://www.tradera.com/item/1/1/schleich-13695", platform: "Tradera", price: 79, currency: "SEK", price_sek: 79 },
          { title: "Schleich häst pinto 13695", url: "https://www.tradera.com/item/1/2/schleich-pinto", platform: "Tradera", price: 99, currency: "SEK", price_sek: 99 },
          { title: "Schleich 13695 Pinto Yearling", url: "https://www.ebay.de/itm/13695", platform: "eBay", price: 6.5, currency: "EUR", price_sek: 75 },
          { title: "Schleich pintohäst", url: "https://www.blocket.se/annons/1", platform: "Blocket", price: 45, currency: "SEK", price_sek: 45 },
          { title: "Schleich häst 13695", url: "https://www.vinted.se/items/1", platform: "Vinted", price: 60, currency: "SEK", price_sek: 60 },
          { title: "Schleich Pinto Jährling OVP", url: "https://www.ebay.de/itm/13695b", platform: "eBay", price: 13, currency: "EUR", price_sek: 150 },
        ],
    market_note: "Lättsåld, utgången modell som samlare söker.",
    best_platform: "Tradera",
  };
  return {
    raw,
    model: "gemini-3.8-flash",
    queries: ["Schleich pinto föl figur", "Schleich 13695 tradera"],
    sources: [{ title: "tradera.com", url: "https://www.tradera.com" }],
    supported: ['"article_number": "13695"'],
    grounded: true,
    attempts: 1,
    tokensIn: 4200,
    tokensOut: 1100,
    usd: (4200 * 0.75 + 1100 * 3.75) / 1e6 + 2 * 0.014,
    response: { candidates: [{ content: { parts: [{ text: JSON.stringify(raw) }] }, groundingMetadata: { webSearchQueries: ["Schleich pinto föl figur", "Schleich 13695 tradera"] } }] },
  };
}

// Google Lens i testläge: svar i SerpApis format (visual_matches med price).
export async function mockLens(fx) {
  await sleep(500);
  const raw = {
    search_metadata: { status: "Success" },
    visual_matches: [
      { position: 1, title: "Schleich 13695 Pinto Jährling", link: "https://www.ebay.de/itm/2041", source: "eBay", price: { value: "6,50 €*", extracted_value: 6.5, currency: "€" }, in_stock: true },
      { position: 2, title: "Schleich Horse Club 13695 Pinto ettåring", link: "https://www.tradera.com/item/340/6611/schleich-13695", source: "Tradera", price: { value: "79 kr", extracted_value: 79, currency: "kr" } },
      { position: 3, title: "Schleich 13695 Pinto Yearling", link: "https://www.lekia.se/schleich-13695", source: "Lekia", price: { value: "129 kr*", extracted_value: 129 }, in_stock: false },
      { position: 4, title: "Schleich pinto häst", link: "https://www.blocket.se/annons/123", source: "Blocket", price: { value: "50 kr", extracted_value: 50, currency: "kr" } },
      { position: 5, title: "Schleich Pinto Foal 13803", link: "https://www.schleich-s.com/13803", source: "schleich-s.com" },
    ],
  };
  return { raw, summary: summarizeLens(raw, fx) };
}

export async function mockSentence(prompt) {
  await sleep(300);
  const color = /Beslut[^\n]*\((grön|gul|röd)\)/.exec(prompt)?.[1];
  const text = {
    grön: "Utgången modell som samlare söker, så den bör gå att sälja nära utpriset.",
    gul: "Går att sälja, men marginalen är tunn – pruta om du kan.",
    röd: "Avgifter och frakt äter upp marginalen vid det här inköpspriset.",
  }[color] ?? "Använd maxpriset som gräns när du prutar.";
  return { text, model: "gemini-3.8-flash", tokensIn: 300, tokensOut: 40, usd: (300 * 0.75 + 40 * 3.75) / 1e6 };
}

// Traderas sökning i testläge: två aktiva annonser för hästen.
export async function mockTradera({ queries, article }) {
  const query = queries[0];
  await sleep(300);
  const listings = [
    { title: "Schleich 13695 Pinto ettåring", url: "https://www.tradera.com/item/340211/700000001/schleich-13695", platform: "Tradera", price: 129, currency: "SEK", price_sek: 129, sold: false, via: "tradera", price_type: "köp nu", bids: 0, thumbnail: "" },
    { title: "Schleich häst 13695 pinto", url: "https://www.tradera.com/item/340211/700000002/schleich-hast", platform: "Tradera", price: 89, currency: "SEK", price_sek: 89, sold: false, via: "tradera", price_type: "bud", bids: 2, thumbnail: "" },
  ];
  return { query, listings, total: 2, matched_number: Boolean(article), tried: [{ query, found: 2, keys: ["items"] }] };
}

// Annonstext i testläge (innehåller medvetet en förbjuden formulering, som servern tar bort).
export async function mockListingText(images, prompt) {
  await sleep(300);
  const number = /"artikelnummer": "(\d+)"/.exec(prompt)?.[1] ?? "";
  return {
    raw: {
      title: `Schleich ${number} Pinto ettåring häst`.replace(/\s+/g, " "),
      description: `Schleich-häst i serien Horse Club: en pinto ettåring. Från min egen samling.\n\nMärke: Schleich\nModell: Pinto ettåring${number ? `\nArtikelnummer: ${number}` : ""}\n\nSkick: Begagnad i gott skick med lätt slitage.\n\nSamfraktar gärna vid köp av flera objekt.\n\nKommer från rökfritt och djurfritt hem.`,
    },
    usd: 0.0008,
  };
}

// Brist-meningen i testläge.
export async function mockDefect(prompt) {
  const note = /Anteckning: "(.*)"/.exec(prompt)?.[1] ?? "";
  const sentence = note ? `${note[0].toUpperCase()}${note.slice(1)}.` : "";
  return { raw: { sentence }, usd: 0.0001 };
}
