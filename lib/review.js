// Granskad: du har sett annonsen (docs/GALLRING.md). Skild från märkningen Relevant och Irrelevant.
// En granskad annons döljs tills priset är lägre än när du granskade den. Samma regel i SQL och i JS.
// Tradera: Köp nu jämförs med Köp nu och bud med bud. Köp nu försvinner vid första budet, och det är ingen sänkning.
export const HIDDEN_SQL = {
  tradera: "(reviewed_at IS NOT NULL AND NOT COALESCE(buy_now < reviewed_buy OR price < reviewed_price, 0))",
  external: "(reviewed_at IS NOT NULL AND NOT COALESCE(json_extract(data, '$.price_ore') < reviewed_ore, 0))",
};

const lower = (now, then) => now != null && then != null && now < then;

// row ur scout_hits eller scout_external → { at, hidden, from_ore, to_ore }, eller null om den inte är granskad.
export function reviewOf(source, row) {
  if (!row.reviewed_at) return null;
  const pairs = source === "tradera"
    ? [[row.buy_now, row.reviewed_buy], [row.price, row.reviewed_price]].map((p) => p.map((v) => (v == null ? null : v * 100)))
    : [[(typeof row.data === "string" ? JSON.parse(row.data) : row.data)?.price_ore, row.reviewed_ore]];
  const drop = pairs.find(([now, then]) => lower(now, then));
  return { at: row.reviewed_at, hidden: !drop, from_ore: drop?.[1] ?? null, to_ore: drop?.[0] ?? null };
}
