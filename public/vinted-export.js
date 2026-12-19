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
