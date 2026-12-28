// Partier i Inköparen (docs/GALLRING.md): kör gallringen på det som redan är insamlat, och kopplar Geminis svar till
// annonserna. Läser bara. Reglerna finns i lib/lotgate.js.
import { imageUrl, itemUrl } from "../../lib/external/contract.js";
import { KEEP_DAYS, LOW_SQL, externalAd, figuresIn, foundOf, gate, selected, traderaAd, wanted } from "../../lib/lotgate.js";
import { reviewOf } from "../../lib/review.js";

const DAY = 86_400_000;
const iso = (t) => new Date(t).toISOString();
const json = (s) => (s ? JSON.parse(s) : null);
const all = async (db, sql, ...p) => (await db.prepare(sql).bind(...p).all()).results;

// ---------- Geminis svar per annons ----------
// Den senaste analysen gäller. keys = null: alla.
export async function adLots(db, keys = null) {
  const sql = "SELECT id, ad_key, created_at, json_remove(agent, '$.figures') AS agent, mine FROM quick_lots WHERE ad_key IS NOT NULL AND agent IS NOT NULL";
  const rows = keys ? await all(db, `${sql} AND ad_key IN (SELECT value FROM json_each(?1)) ORDER BY created_at`, JSON.stringify(keys)) : await all(db, `${sql} ORDER BY created_at`);
  return new Map(rows.map((r) => [r.ad_key, { id: r.id, at: r.created_at, agent: json(r.agent), mine: json(r.mine) }]));
}
export async function adRun(db, key) {
  const [r] = await all(db, "SELECT * FROM gemini_runs WHERE ad_key = ?1 AND status IN ('klar', 'cache') ORDER BY created_at DESC LIMIT 1", key);
  return r ? { ...r, result: json(r.result) } : null;
}
// Det kortet visar.
export function lotView(lot) {
  if (!lot) return null;
  const { agent: a, mine } = lot;
  const e = a.engine;
  return { id: lot.id, at: lot.at, input: a.input, counts: a.counts, level: a.level, notes: a.notes ?? [], warnings: a.warnings ?? [], images: a.images.of, mine: mine?.checked ? mine.counts : null, model: e.model, model_version: e.model_version, cached: e.cached, cost_ukr: e.cost_ukr, cost_known: e.cost_known };
}

// Annonsen bakom ett kort. Pris och bildadress kommer alltid från databasen.
export async function adOf(db, key, shipping_ore = null) {
  const [, source, id] = /^(tradera|vinted|blocket):([1-9]\d{0,19})$/.exec(String(key ?? "")) ?? [];
  if (!source) throw new Error("Annonsen saknas");
  if (source === "tradera") {
    const [r] = await all(db, "SELECT price, buy_now FROM scout_hits WHERE id = ?1", Number(id));
    if (!r) throw new Error("Annonsen saknas");
    const kr = r.buy_now > 0 ? r.buy_now : r.price;
    return { key, source, external_id: id, images: null, input: { platform: source, url: `https://www.tradera.com/item/${id}`, price_ore: kr > 0 ? Math.round(kr * 100) : null, shipping_ore: Number.isInteger(shipping_ore) && shipping_ore >= 0 ? shipping_ore : null } };
  }
  const [r] = await all(db, "SELECT data FROM scout_external WHERE source = ?1 AND external_id = ?2", source, id);
  if (!r) throw new Error("Annonsen saknas");
  const d = JSON.parse(r.data);
  const image = imageUrl(source, d.image_url);
  const price = d.price_ore > 0 ? d.price_ore : null;
  return { key, source, external_id: id, images: image ? [image] : [], input: { platform: source, url: itemUrl(source, id), price_ore: price, shipping_ore: d.shipping_ore ?? null, fee_ore: price && d.incl_fee_ore >= price ? d.incl_fee_ore - price : null } };
}

// ---------- Vyn ----------
const JOINS = (source, id) => `LEFT JOIN image_jobs i ON i.source = ${source} AND i.external_id = ${id} AND i.status = 'klar'
    LEFT JOIN analysis_jobs a ON a.source = ${source} AND a.external_id = ${id}
    LEFT JOIN analysis_corrections c ON c.id = (SELECT MAX(x.id) FROM analysis_corrections x WHERE x.source = ${source} AND x.external_id = ${id})`;
const EXTRA = "i.result AS image_result, a.result AS text_result, c.counts AS my_counts";

// Annonser med gallringens beslut. only = en enda annons, liked = alla du har märkt som relevanta, sellers = allt från de säljarna.
// De två första gäller oavsett ålder och urval, sellers oavsett urval.
async function judged(db, { sources, only = null, liked = false, sellers = null, values, now }) {
  const since = iso(now - KEEP_DAYS * DAY);
  const read = (sql, where, ...binds) => all(db, `${sql} WHERE ${where}`, ...binds);
  const H = `SELECT h.*, ${EXTRA} FROM scout_hits h ${JOINS("'tradera'", "CAST(h.id AS TEXT)")}`;
  const E = `SELECT e.*, ${EXTRA} FROM scout_external e ${JOINS("e.source", "e.external_id")}`;
  const mine = "e.source IN (SELECT value FROM json_each(?1))";
  const names = JSON.stringify(sources);
  const hits = !sources.includes("tradera") ? []
    : only ? read(H, "h.id = ?1", Number(only))
    : liked ? read(H, "h.label = 'rakna'")
    : sellers ? read(H, "h.seller_id IN (SELECT value FROM json_each(?1)) AND h.b_group <> 'irrelevant' AND datetime(h.end_at) > datetime(?2)", JSON.stringify(sellers.tradera ?? []), iso(now))
    : read(H, "h.b_group IN ('parti', 'oklart', 'enstaka') AND (h.first_seen >= ?1 OR datetime(h.end_at) > datetime(?2))", since, iso(now));
  const ext = only ? read(E, `${mine} AND e.external_id = ?2`, names, only)
    : liked ? read(E, `${mine} AND e.label = 'rakna'`, names)
    : sellers ? read(E, `${mine} AND e.title IS NOT NULL AND e.first_seen >= ?2 AND e.source || ':' || json_extract(e.data, '$.seller_id') IN (SELECT value FROM json_each(?3))`, names, since, JSON.stringify(sources.flatMap((s) => (sellers[s] ?? []).map((id) => `${s}:${id}`))))
    : read(E, `${mine} AND e.title IS NOT NULL AND e.first_seen >= ?2 AND (e.tier <> 'lag' OR e.origin = 'manual' OR (${LOW_SQL}))`, names, since);
  const [h, e, lots] = await Promise.all([hits, ext, adLots(db, only && [`${sources[0]}:${only}`])]);
  const judge = (source, id, r, toAd) => {
    const key = `${source}:${id}`;
    const ad = toAd(r, foundOf({ lot: lots.get(key), correction: json(r.my_counts), image: r.image_result }));
    const g = gate(ad, { values, now });
    // Utan Köp nu är priset bara budet just nu.
    const fixed = ad.buy_ore > 0;
    const unbranded = ad.reasons.includes("marke_okant") && !["du", "gemini"].includes(ad.found?.by);
    return {
      key, source, first_seen: r.first_seen, raw: r, gate: g, review: reviewOf(source, r), seller_id: (source === "tradera" ? r.seller_id : JSON.parse(r.data).seller_id) ?? null,
      wanted: Boolean(wanted(ad)), unbranded,
      offer: { price_ore: fixed ? ad.buy_ore : ad.bid_ore, fixed, figures: figuresIn(ad, g.code), pick: fixed && !unbranded && ad.label !== "ointressant" && g.code !== "annat" }, // pick = förvald i paketbudet
    };
  };
  const every = Boolean(only) || liked || Boolean(sellers);
  return [
    ...h.filter((r) => every || selected("tradera", r)).map((r) => judge("tradera", r.id, r, traderaAd)),
    ...e.filter((r) => every || selected(r.source, r)).map((r) => judge(r.source, r.external_id, r, externalAd)),
  ];
}

export async function judgeOne(db, key, opts) {
  const [, source, id] = /^(tradera|vinted|blocket):([1-9]\d{0,19})$/.exec(String(key ?? "")) ?? [];
  const [row] = source ? await judged(db, { ...opts, sources: [source], only: id }) : [];
  if (!row) throw new Error("Annonsen saknas");
  return row;
}

const cmp = (x, y) => (x < y ? -1 : x > y ? 1 : 0);
const newest = (x, y) => cmp(y.first_seen, x.first_seen) || cmp(y.key, x.key);
const isHidden = (r) => Boolean(r.review?.hidden);
const top = (r) => ["A", "B"].includes(r.gate.prio);
const sellerKey = (r) => (r.seller_id ? `${r.source}:${r.seller_id}` : null);

// Ordningen i Partier: A, B och sedan C i fyra delar.
const RANK = { A: 0, B: 1, wanted: 2, seller: 3, other: 4, unbranded: 5 };
const rankOf = (r) => RANK[r.gate.prio === "C" ? (r.unbranded ? "unbranded" : r.wanted ? "wanted" : "other") : r.gate.prio] ?? 9;

// Säljare i C med minst två aktiva annonser hos oss. Kortet har allt från säljaren, även enstaka figurer och A och B.
// A och B visas dessutom som egna kort, och därför räknas de inte som osedda här.
async function sellerCards(db, rows, { reviewed, ...opts }) {
  const ids = {};
  for (const r of rows) if (r.gate.prio === "C" && r.seller_id) (ids[r.source] ??= new Set()).add(r.seller_id);
  if (!Object.keys(ids).length) return [];
  const groups = new Map();
  for (const r of await judged(db, { ...opts, sellers: Object.fromEntries(Object.entries(ids).map(([s, x]) => [s, [...x]])) })) {
    if (r.raw.label !== "redan_sald") groups.set(sellerKey(r), [...(groups.get(sellerKey(r)) ?? []), r]);
  }
  return [...groups].filter(([, ads]) => ads.length > 1).map(([id, ads]) => {
    const c = ads.filter((r) => r.gate.prio === "C");
    const rank = c.some((r) => r.wanted && !r.unbranded) ? RANK.wanted : c.every((r) => r.unbranded) ? RANK.unbranded : RANK.seller;
    return {
      key: `seller:${id}`, id, source: ads[0].source, rank, first_seen: ads.map((r) => r.first_seen).sort().at(-1),
      seen: !reviewed && !ads.some((r) => !top(r) && !isHidden(r) && r.gate.code !== "annat" && r.raw.label !== "ointressant"),
      ads: ads.sort((x, y) => isHidden(x) - isHidden(y) || y.wanted - x.wanted || newest(x, y)),
    };
  });
}

// filter: partier = A, B och C i den ordningen. sma = resten. relevanta = allt du har märkt som relevant, med gallringens skäl.
// reviewed = visa även granskade. Mina relevanta visar dem alltid. sellers = samla säljare med flera annonser i C.
export async function gated(db, { filter, prio = null, oldest = false, reviewed = false, sellers = false, ...opts }) {
  const liked = filter === "relevanta";
  const rows = await judged(db, { ...opts, liked });
  const mine = liked ? rows : rows.filter((r) => (filter === "partier") === Boolean(r.gate.prio));
  let shown = mine.filter((r) => liked || reviewed || !isHidden(r)).map((r) => ({ ...r, rank: liked ? 0 : rankOf(r) }));
  const counts = { A: 0, B: 0, C: 0 };
  if (filter === "partier") {
    for (const r of shown) counts[r.gate.prio]++;
    if (sellers && prio !== "A" && prio !== "B") {
      const cards = await sellerCards(db, mine, { ...opts, reviewed });
      const taken = new Set(cards.map((g) => g.id));
      shown = [...shown.filter((r) => r.gate.prio !== "C" || !taken.has(sellerKey(r))), ...cards.filter((g) => !g.seen)];
    }
  }
  const order = (x, y) => x.rank - y.rank || (oldest ? newest(y, x) : newest(x, y));
  return { counts, rows: shown.filter((r) => !prio || r.ads || r.gate.prio === prio).sort(order), order };
}
