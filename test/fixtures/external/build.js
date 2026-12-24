// Syntetiska sökresultat med den struktur som beskrivs i arbetsordern. Inga riktiga annonser,
// orter eller säljare. Används av testerna och av demon (node collector/cli.js demo).
const esc = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/"/g, "&quot;");

export const BLOCKET_URL = "https://www.blocket.se/recommerce/forsale/search?q=schleich&sort=PUBLISHED_DESC";
export const VINTED_URL = "https://www.vinted.se/catalog?catalog%5B%5D=1499&currency=SEK&brand_ids%5B%5D=291122&order=newest_first";

export function blocketCard({ id, title, price = "150&nbsp;kr", brand = "Schleich", area = "Testby", age = "4 min", ship = true, paid = false, img = "https://example.invalid/bild.jpg", owns = `search-ad-${id}` }) {
  return `<article class="card"><a class="sf-search-ad-link absolute" id="${id}" href="/recommerce/forsale/item/${id}" aria-owns="${owns}"></a>
  <div><a href="/recommerce/forsale/item/${id}"><img src="${esc(img)}" alt="Product image 1 of 2"></a></div>
  <div><div><div><span>${price}</span></div><h2 id="search-ad-${id}">${esc(title)}</h2><div><span> ${esc(brand)}</span></div></div>
  <div><div><span>${area}</span><span>${age}</span></div><div>${ship ? '<div><span class="flex"><w-icon name="Shipping" size="16px"></w-icon>Kan skickas</span></div>' : ""}${paid ? "<w-badge>Betald placering</w-badge>" : ""}</div></div></div></article>`;
}
export const blocketPage = (cards, { sort = "PUBLISHED_DESC" } = {}) =>
  `<!doctype html><html lang="sv"><body><select aria-label="Sortering"><option value="RELEVANCE"${sort === "RELEVANCE" ? " selected" : ""}>Relevans</option><option value="PUBLISHED_DESC"${sort === "PUBLISHED_DESC" ? " selected" : ""}>Senaste</option></select>
  <article class="reklam"><p>Annonsmodul utan länk</p></article>${cards.map((c) => (typeof c === "string" ? c : blocketCard(c))).join("\n")}</body></html>`;

export function vintedCard({ id, title, brand = "Schleich", condition = "Good", size = "One size", price = "100.00", fee = "112.50", slug = "-syntetisk-annons", label, alt = "", img = "https://example.invalid/b.jpg" }) {
  const text = label ?? `${title}, brand: ${brand}, condition: ${condition}, size: ${size}, ${price} kr, ${fee} kr`;
  return `<div data-testid="grid-item"><div class="box"><img src="${esc(img)}" alt="${esc(alt)}">
  <a data-testid="product-item-id-${id}--overlay-link" href="https://www.vinted.se/items/${id}${slug}?referrer=catalog" aria-labelledby="t-${id}"></a><p id="t-${id}">${esc(text)}</p></div></div>`;
}
export const closetCard = (id) => `<div data-testid="closet-item-${id}--container"><a data-testid="closet-item-${id}--overlay-link" href="https://www.vinted.se/items/${id}">Garderob</a></div>`;
export const vintedPage = (cards, closets = []) =>
  `<!doctype html><html lang="en"><body><main>${cards.map((c) => (typeof c === "string" ? c : vintedCard(c))).join("\n")}</main><section data-testid="closets">${closets.map(closetCard).join("")}</section></body></html>`;

// Demons två sidor per källa.
const B1 = [
  { id: "10000001", title: "Schleich 15 hästar", price: "1&nbsp;500&nbsp;kr" },
  { id: "10000002", title: "Schleich 5 st grimmor", price: "40 kr" },
  { id: "10000003", title: "Schleich häst 13773", price: "60 kr", ship: false },
];
const B2 = [
  { id: "10000009", title: "Schleich samling hästar", price: "300 kr", age: "4 dagar", paid: true },
  { id: "10000004", title: "Schleich 6 hästar och 2 ryttare med sadlar", price: "350&nbsp;kr" },
  { id: "10000005", title: "Schleich 8 ryttare och 20 hästar", price: "800 kr" },
  { ...B1[0], price: "1&nbsp;200&nbsp;kr", age: "9 min" },
  B1[1], B1[2],
];
const V1 = [
  { id: "20000001", title: "Schleich figur, liten", price: "50.00", fee: "60.00" },
  { id: "20000002", title: "Schleich hevosia", price: "250.00", fee: "270.00" },
];
const V2 = [
  { id: "20000003", title: "Häst med ryttare och utrustning", price: "72.02", fee: "83.12" },
  { id: "20000004", title: "Schleich", price: "120.00", fee: "134.00" },
  { ...V1[1], price: "200.00", fee: "217.50" },
  V1[0],
];
export const DEMO = {
  blocket: [{ url: BLOCKET_URL, html: blocketPage(B1) }, { url: BLOCKET_URL, html: blocketPage(B2) }],
  vinted: [{ url: VINTED_URL, html: vintedPage(V1, ["20000090"]) }, { url: VINTED_URL, html: vintedPage(V2, ["20000091"]) }],
};
