// Partier i Inköparen (docs/GALLRING.md): kör gallringen på det som redan är insamlat, och kopplar Geminis svar till
// annonserna. Läser bara. Reglerna finns i lib/lotgate.js.
import { imageUrl, itemUrl } from "../../lib/external/contract.js";
import { KEEP_DAYS, LOW_SQL, externalAd, foundOf, gate, selected, traderaAd } from "../../lib/lotgate.js";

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
const rank = { A: 0, B: 1, C: 2 };

// Annonser med gallringens beslut. only = en enda annons, liked = alla du har märkt som relevanta. Båda oavsett ålder och urval.
async function judged(db, { sources, only = null, liked = false, values, now }) {
  const since = iso(now - KEEP_DAYS * DAY);
  const [hits, ext, lots] = await Promise.all([
    sources.includes("tradera") ? all(db, `SELECT h.*, ${EXTRA} FROM scout_hits h ${JOINS("'tradera'", "CAST(h.id AS TEXT)")}
      WHERE CASE WHEN ?3 IS NOT NULL THEN h.id = ?3 WHEN ?4 THEN h.label = 'rakna' ELSE h.b_group IN ('parti', 'oklart', 'enstaka') AND (h.first_seen >= ?1 OR datetime(h.end_at) > datetime(?2)) END`, since, iso(now), only && Number(only), Number(liked)) : [],
    all(db, `SELECT e.*, ${EXTRA} FROM scout_external e ${JOINS("e.source", "e.external_id")}
      WHERE e.source IN (SELECT value FROM json_each(?2)) AND CASE WHEN ?3 IS NOT NULL THEN e.external_id = ?3 WHEN ?4 THEN e.label = 'rakna' ELSE e.title IS NOT NULL AND e.first_seen >= ?1 AND (e.tier <> 'lag' OR e.origin = 'manual' OR (${LOW_SQL})) END`, since, JSON.stringify(sources), only, Number(liked)),
    adLots(db, only && [`${sources[0]}:${only}`]),
  ]);
  const judge = (source, id, r, ad) => {
    const key = `${source}:${id}`;
    const found = foundOf({ lot: lots.get(key), correction: json(r.my_counts), image: r.image_result });
    return { key, source, first_seen: r.first_seen, raw: r, gate: gate(ad(r, found), { values, now }) };
  };
  const mine = (source) => (r) => Boolean(only) || liked || selected(source ?? r.source, r);
  return [...hits.filter(mine("tradera")).map((r) => judge("tradera", r.id, r, traderaAd)), ...ext.filter(mine()).map((r) => judge(r.source, r.external_id, r, externalAd))];
}

export async function judgeOne(db, key, opts) {
  const [, source, id] = /^(tradera|vinted|blocket):([1-9]\d{0,19})$/.exec(String(key ?? "")) ?? [];
  const [row] = source ? await judged(db, { ...opts, sources: [source], only: id }) : [];
  if (!row) throw new Error("Annonsen saknas");
  return row;
}

// filter: partier = A, B och C i den ordningen. sma = resten. relevanta = allt du har märkt som relevant, med gallringens skäl.
export async function gated(db, { filter, prio = null, oldest = false, ...opts }) {
  const liked = filter === "relevanta";
  const rows = await judged(db, { ...opts, liked });
  const mine = liked ? rows : rows.filter((r) => (filter === "partier") === Boolean(r.gate.prio));
  const counts = { A: 0, B: 0, C: 0 };
  if (filter === "partier") for (const r of mine) counts[r.gate.prio]++;
  const cmp = (x, y) => (x < y ? -1 : x > y ? 1 : 0);
  const newest = (x, y) => cmp(y.first_seen, x.first_seen) || cmp(y.key, x.key);
  const order = (x, y) => (liked ? 0 : (rank[x.gate.prio] ?? 9) - (rank[y.gate.prio] ?? 9)) || (oldest ? newest(y, x) : newest(x, y));
  return { counts, rows: mine.filter((r) => !prio || r.gate.prio === prio).sort(order), order };
}
