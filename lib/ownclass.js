// Kategorier för dina egna annonser och försäljningar – efter hur du köper och säljer,
// inte Traderas kategorier eller Schleichs serier.
//
// Ordning: appens annons (via referensen) säger om det är en reservdel; rubriken fångar
// sadlar, tillbehör och partier; katalogen (modellnumret) ger linje och djurgrupp.
export const CATEGORIES = [
  { id: "hastar", label: "Hästar" },
  { id: "djur", label: "Gård & vilda djur" },
  { id: "fantasy", label: "Bayala & fantasy" },
  { id: "smurfar", label: "Smurfar" },
  { id: "sadlar", label: "Sadlar & träns" },
  { id: "tillbehor", label: "Övriga tillbehör" },
  { id: "reservdelar", label: "Reservdelar" },
  { id: "partier", label: "Partier" },
];

const SADDLE = /\b(sadel|sadlar|sadeln|träns|tränset|westernsadel|ponnysadel)\b/i;
const PART = /\breservdel(ar|en)?\b/i;
const LOT = /\b(parti|paket|samling|lot|bundle|mix|stycken)\b|\b\d+\s*st\b|\b\d+\s*(figurer|djur|hästar)\b/i;
const ACCESSORY = /\b(täcke|hästtäcke|grimma|tillbehör|staket|hinder|foder|höbal|halmbal|hink|borste|vattenhink|stall|häststall|ridhus|box|släp|hästsläp|vagn|traktor|byggnad|lekset|set)\b/i;
const SMURF = /\b(smurf|smurfen|smurfar|smurfarna|smölf|peyo|gargamel)\b/i;
const FANTASY = /\b(bayala|eldrador|enhörning|unicorn|pegasus|drake|älva|harry potter|hogwarts|fantasy)\b/i;
const HORSE = /\b(häst|hästar|föl|ponny|sto|hingst|valack|åring|horse club)\b/i;
const FANTASY_LINES = new Set(["Bayala", "Eldrador", "Harry Potter"]);

// it: { title, kind?, model?, catalog? } där catalog = katalogens uppslag för modellen
// ({ line, animal_group_sv, item_type }).
export function categorize({ title = "", kind = null, catalog = null, model = null } = {}) {
  const t = String(title);
  if (kind === "part" || PART.test(t)) return "reservdelar";
  if (SADDLE.test(t)) return "sadlar";
  if (LOT.test(t)) return "partier";
  const base = Number(String(model ?? "").slice(0, 5));
  if (SMURF.test(t) || catalog?.line === "Smurf" || (base >= 20000 && base < 21000) || (base >= 40000 && base < 41000)) return "smurfar";
  if (FANTASY.test(t) || FANTASY_LINES.has(catalog?.line) || catalog?.animal_group_sv === "Fantasy") return "fantasy";
  if (catalog?.item_type === "accessory" || (ACCESSORY.test(t) && !catalog?.item_type)) return "tillbehor";
  if (catalog?.animal_group_sv === "Hästar" || HORSE.test(t)) return "hastar";
  if (catalog?.item_type === "set" && ACCESSORY.test(t)) return "tillbehor";
  return "djur";
}

export const modelFromTitle = (title) => String(title ?? "").match(/\b(\d{5})\b/)?.[1] ?? null;

// Summering per kategori: aktiva, visningar per annons och dag, bevakningar per
// 100 visningar, och försäljning senaste 30 dagarna (dina ordrar).
export function summarize(items, sales = []) {
  const by = new Map(CATEGORIES.map((c) => [c.id, { ...c, active: 0, views: 0, views_7d: 0, has_7d: 0, wishlist: 0, watched: 0, value: 0, view_days: 0, sold: 0, revenue: 0 }]));
  const all = { id: "alla", label: "Alla", active: 0, views: 0, views_7d: 0, has_7d: 0, wishlist: 0, watched: 0, value: 0, view_days: 0, sold: 0, revenue: 0 };
  for (const i of items) {
    for (const s of [by.get(i.category), all]) {
      if (!s) continue;
      s.active += 1;
      s.value += i.price ?? 0;
      if (i.views != null) {
        s.views += i.views;
        s.wishlist += i.wishlist ?? 0;
        s.watched += i.wishlist > 0 ? 1 : 0;
        s.view_days += Math.max(1, i.days ?? 1);
        if (i.views_7d != null) {
          s.views_7d += i.views_7d;
          s.has_7d += 1;
        }
      }
    }
  }
  for (const x of sales) {
    for (const s of [by.get(x.category), all]) {
      if (!s) continue;
      s.sold += x.quantity ?? 1;
      s.revenue += (x.unit_price ?? 0) * (x.quantity ?? 1);
    }
  }
  const finish = (s) => ({
    ...s,
    views_per_day: s.view_days ? Math.round((10 * s.views) / s.view_days) / 10 : null,
    wish_per_100: s.views ? Math.round((1000 * s.wishlist) / s.views) / 10 : null,
    avg_sold: s.sold ? Math.round(s.revenue / s.sold) : null,
  });
  return { all: finish(all), categories: [...by.values()].map(finish) };
}
