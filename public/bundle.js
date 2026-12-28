// Paketbud till en säljare med flera annonser. Bara de annonserade priserna: ingen värdering, ingen frakt, inget köparskydd.
// ads = [{ key, price_ore, fixed, figures }]. Belopp i öre. Samma annons räknas en gång.
export const DISCOUNTS = [20, 30, 40, 50];
const once = (ads) => [...new Map(ads.map((a) => [a.key, a])).values()];
const krona = (ore) => Math.round(ore / 100) * 100;

export function summary(list) {
  const ads = once(list);
  const priced = ads.filter((a) => a.price_ore > 0);
  const total_ore = priced.reduce((s, a) => s + a.price_ore, 0);
  const counted = ads.filter((a) => a.figures != null);
  return {
    ads: ads.length, total_ore, avg_ore: priced.length ? Math.round(total_ore / priced.length) : null,
    unpriced: ads.length - priced.length, auctions: priced.filter((a) => !a.fixed).length,
    figures: counted.reduce((s, a) => s + a.figures, 0), uncounted: ads.length - counted.length,
  };
}

// own_ore = ditt eget bud för hela paketet, eller null.
export function bids(list, own_ore = null) {
  const s = summary(list.filter((a) => a.price_ore > 0));
  const bid = (bid_ore) => ({ bid_ore, per_ad_ore: Math.round(bid_ore / s.ads), discount: Math.round((1000 * (s.total_ore - bid_ore)) / s.total_ore) / 10 });
  if (!s.ads) return { ...s, rows: [], own: null };
  return { ...s, rows: DISCOUNTS.map((d) => ({ ...bid(krona(s.total_ore * (1 - d / 100))), discount: d })), own: own_ore > 0 ? bid(own_ore) : null };
}
