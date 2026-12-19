// Läser "Annonser" ur Vinteds dataexport (index.html i zip-filen du får från Vinted).
// Varje annons ligger i <div class="cell" itemscope> med itemprop-fält, och bilderna i
// mappen photos/<annons-id>/. Ingen köpardata finns i den här delen av exporten.
const decode = (s) =>
  String(s ?? "")
    .replace(/<[^>]+>/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&#x27;/g, "'")
    .replace(/\s+/g, " ")
    .trim();

export function parseVintedExport(html) {
  const text = String(html ?? "");
  if (!/itemprop="title"/.test(text)) throw new Error("Hittar inga annonser. Välj index.html från Vinteds dataexport.");
  const blocks = text.split(/<div class="cell" itemscope>/).slice(1);
  return blocks.map((b) => {
    const get = (k) => decode(b.match(new RegExp(`itemprop="${k}"[^>]*>([\\s\\S]*?)</`))?.[1]);
    const price = get("order_value").match(/(\d+(?:[.,]\d+)?)/)?.[1];
    return {
      external_id: b.match(/photos\/(\d+)\//)?.[1] ?? null,
      title: get("title"),
      brand: get("brand"),
      condition: get("status"),
      price_ore: price != null ? Math.round(Number(price.replace(",", ".")) * 100) : null,
      created: get("created_at").slice(0, 10) || null,
    };
  });
}

export const isSchleich = (l) => /schleich/i.test(`${l.title} ${l.brand}`);

// Läser "Beställningar" ur samma export och returnerar bara dina slutförda försäljningar:
// datum och artikelrubriker. Köparens namn läses aldrig. Du är den som står som säljare
// på flest beställningar (köp du själv gjort har andra säljare). Avbrutna räknas inte.
export function parseVintedOrders(html) {
  const text = String(html ?? "");
  if (!/itemprop="item_title"/.test(text)) throw new Error("Hittar inga beställningar i filen.");
  const blocks = text.split(/<div class="cell" itemscope>/).slice(1);
  const one = (b, k) => decode(b.match(new RegExp(`itemprop="${k}"[^>]*>([\\s\\S]*?)</`))?.[1]);
  const counts = new Map();
  for (const b of blocks) {
    const s = one(b, "seller");
    if (s) counts.set(s, (counts.get(s) ?? 0) + 1);
  }
  const me = [...counts].sort((a, b) => b[1] - a[1])[0]?.[0];
  const sold = [];
  for (const b of blocks) {
    if (one(b, "seller") !== me || /avbruten/i.test(one(b, "status"))) continue;
    const sold_at = one(b, "order_purchased").slice(0, 10) || null;
    for (const m of b.matchAll(/itemprop="item_title"[^>]*>([\s\S]*?)<\//g)) sold.push({ title: decode(m[1]), sold_at });
  }
  return sold;
}

// Vilken del av exporten en fil är.
export const vintedFileKind = (html) => (/itemprop="item_title"/.test(html) ? "orders" : /itemprop="title"/.test(html) ? "listings" : null);
