// Vad är nytt sedan förra läsningen? Ren logik utan databas och nät: samma indata ger alltid
// samma svar, och en oförändrad sida ger inga ändringar. PR 2 använder compareCard mot D1.
import { MODES, SOURCES, dedupe, isoTime, normalizeCard, parseItemUrl } from "./contract.js";
import { ASSESS_VERSION, assess } from "./assess.js";
import { ageMinutes } from "./age.js";
import { alertDecision, queueAlert } from "./alert.js";

export const LABELS = ["rakna", "ointressant", "oklar", "redan_sald"];
// Annonser som samlats på hög (avbrott längre än så, eller en lucka) ger ingen snabbnotis.
export const CATCHUP_MS = 60 * 60 * 1000;
const KEEP_IDS = 300;
const KEEP_RUNS = 20;

export const emptyState = () => ({ version: 1, rows: {}, searches: {}, events: [], outbox: [], health: {} });
const searchKey = (r) => `${r.source}/${r.search_id}/${r.filter_version}`;

const ASSESSED = (a) => ({ tier: a.tier, group: a.group, reasons: a.reasons, counts: a.counts, wild: a.wild, ambiguous: a.ambiguous, model_numbers: a.model_numbers, price_basis: a.price_basis, quick_gross_ore: a.quick_gross_ore, version: a.version });

// Ett kort mot den sparade raden → { row, events, changed }. Märkning, first_seen och
// senast kända pris bevaras alltid.
export function compareCard(prev, card, { origin, now, run_id = null, eldrador = false }) {
  const iso = new Date(now).toISOString();
  const event = (type, revision, previous_ore, price_ore) => ({ id: `${card.key}:${revision}:${type}`, key: card.key, source: card.source, external_id: card.external_id, revision, type, previous_ore, price_ore, at: iso, run_id });
  if (!prev) {
    const row = {
      key: card.key, source: card.source, external_id: card.external_id, first_seen: iso, changed_at: iso, revision: 1, origin,
      title: card.title, brand: card.brand, condition: card.condition, area: card.area,
      price_ore: card.price_ore, last_price_ore: card.price_ore, incl_fee_ore: card.incl_fee_ore,
      shipping_ore: card.shipping_ore, shipping_available: card.shipping_available, card_basis: card.price_basis,
      promoted_first: card.promoted, published_at: card.published_at, image_url: card.image_url, seller_id: card.seller_id, label: null, labeled_at: null,
      seen_age_min: ageMinutes(card.age_text, now), // annonsens ålder när den upptäcktes
      ...ASSESSED(assess(card, { eldrador })),
    };
    return { row, changed: true, events: origin === "baseline" || origin === "manual" ? [] : [event("NEW_TO_US", 1, null, card.price_ore)] };
  }

  const row = { ...prev };
  const types = [];
  let changed = false;
  const set = (k, v) => {
    if (row[k] === v) return;
    row[k] = v;
    changed = true;
  };
  const ref = prev.last_price_ore;
  if (card.price_ore == null) {
    // Priset saknas tillfälligt: jämförelsepriset ligger kvar.
    set("price_ore", null);
    set("incl_fee_ore", null);
  } else {
    const moved = ref == null || (card.price_ore !== ref && Math.abs(card.price_ore - ref) >= ref * SOURCES[card.source].price_noise);
    if (moved) {
      if (ref == null) types.push(["PRICE_ADDED", null]);
      else if (card.price_ore < ref) types.push([SOURCES[card.source].drop, ref]);
      set("price_ore", card.price_ore);
      set("last_price_ore", card.price_ore);
      set("incl_fee_ore", card.incl_fee_ore);
    } else if (prev.price_ore == null || (prev.incl_fee_ore == null && card.incl_fee_ore != null)) {
      set("price_ore", card.price_ore);
      set("last_price_ore", card.price_ore);
      set("incl_fee_ore", card.incl_fee_ore);
    }
  }
  if (card.title !== prev.title) {
    if (prev.title != null) types.push(["TITLE_CHANGED", null]); // null = gallrad rubrik
    set("title", card.title);
  }
  // Uppgifter som saknas på kortet är okända, inte borttagna.
  for (const k of ["brand", "condition", "area", "shipping_ore", "shipping_available", "published_at"]) if (card[k] != null) set(k, card[k]);
  // Adressen sparas en gång: en ny signatur för samma bild ska inte ge skrivningar.
  if (card.image_url && !prev.image_url) set("image_url", card.image_url);
  if (card.seller_id && !prev.seller_id) set("seller_id", card.seller_id);
  if (card.price_basis !== "unknown") set("card_basis", card.price_basis);
  if (!changed && prev.version === ASSESS_VERSION) return { row: prev, changed: false, events: [] };
  Object.assign(row, ASSESSED(assess({ ...row, price_basis: row.card_basis }, { eldrador })), { changed_at: iso, revision: prev.revision + 1 });
  return { row, changed: true, events: types.map(([type, before]) => event(type, row.revision, before, row.price_ore)) };
}

export function validRun(run, now) {
  if (!Object.hasOwn(SOURCES, String(run?.source))) throw new Error("Okänd källa");
  for (const k of ["run_id", "search_id", "filter_version"]) if (typeof run[k] !== "string" || !/^[\w.:-]{1,80}$/.test(run[k])) throw new Error(`${k} saknas eller är ogiltigt`);
  const at = isoTime(run.observed_at, "observed_at");
  if (!at) throw new Error("observed_at saknas");
  if (Date.parse(at) > now + 5 * 60000) throw new Error("Körningen är daterad i framtiden");
  if (!Array.isArray(run.cards)) throw new Error("Kort saknas");
}

// En hel körning mot läget. Ändrar inte state; returnerar ett nytt.
//   run = { source, search_id, filter_version, run_id, observed_at, complete, error, cards, stats }
export function applyRun(state, run, { mode = "off", now = Date.now(), eldrador = false, alerts = {} } = {}) {
  if (!MODES.includes(mode)) throw new Error("Okänt läge");
  if (mode === "off") return { state, skipped: "avstangd", events: [], changed: [], outbox: [] };
  validRun(run, now);
  const sk = searchKey(run);
  const mine = state.searches[sk];
  const before = SOURCES[run.source].continues?.[run.filter_version];
  const prior = !mine && before ? state.searches[searchKey({ ...run, filter_version: before })] : null;
  const takeover = Boolean(prior?.baseline_at);
  const old = mine ?? prior ?? { baseline_at: null, last_complete_at: null, last_ids: [], run_ids: [] };
  if (old.run_ids.includes(run.run_id)) return { state, skipped: "repris", events: [], changed: [], outbox: [] };
  if (old.last_complete_at && Date.parse(run.observed_at) < Date.parse(old.last_complete_at)) return { state, skipped: "aldre", events: [], changed: [], outbox: [] };

  const iso = new Date(now).toISOString();
  const next = { ...state, rows: { ...state.rows }, searches: { ...state.searches }, events: [...state.events], outbox: [...state.outbox], health: { ...state.health } };
  const all = run.cards.map((c) => normalizeCard({ ...c, search_id: c.search_id ?? run.search_id, observed_at: c.observed_at ?? run.observed_at }));
  if (all.some((c) => c.source !== run.source)) throw new Error("Kort från fel källa");
  const cards = dedupe(all);
  const health = { ...(state.health[run.source] ?? {}), mode, last_attempt: iso, last_run: { ...(run.stats ?? {}), unique: cards.length, duplicates: all.length - cards.length } };
  next.health[run.source] = health;

  // Tomt eller trasigt svar: baslinjen, raderna och kontrollpunkten lämnas orörda.
  if (!run.complete || !cards.length) {
    health.last_error = { at: iso, reason: run.error ?? "tom_sida" };
    return { state: next, skipped: "ofullstandig", events: [], changed: [], outbox: [], diagnostics: cards };
  }

  const baseline = !old.baseline_at;
  const ordinary = cards.filter((c) => !c.promoted).map((c) => c.external_id);
  const known = new Set(old.last_ids);
  const overlap = ordinary.filter((id) => known.has(id)).length;
  const gap = !baseline && old.last_ids.length > 0 && ordinary.length > 0 && overlap === 0;
  const catchup = gap || takeover || (!baseline && Date.parse(run.observed_at) - Date.parse(old.last_complete_at) > CATCHUP_MS);
  const origin = baseline ? "baseline" : mode;
  const events = [];
  const changed = [];
  const outbox = [];
  const blocked = {};
  for (const card of cards) {
    const r = compareCard(next.rows[card.key], card, { origin, now, run_id: run.run_id, eldrador });
    if (!r.changed) continue;
    next.rows[card.key] = r.row;
    changed.push(r.row);
    for (const e of r.events) {
      events.push(e);
      if (e.type !== "NEW_TO_US") continue;
      const d = alertDecision(r.row, { ...alerts, mode, catchup, now, outbox: next.outbox });
      if (!d.send) for (const b of d.blocked) blocked[b] = (blocked[b] ?? 0) + 1;
      else {
        const entry = queueAlert(r.row, e, now);
        next.outbox.push(entry);
        outbox.push(entry);
      }
    }
  }
  next.events.push(...events);
  // Betalda kort räknas inte som överlapp. Saknas ordinarie kort behålls den förra listan.
  next.searches[sk] = {
    started_at: mine ? mine.started_at : iso,
    baseline_at: old.baseline_at ?? run.observed_at,
    last_complete_at: run.observed_at,
    last_ids: ordinary.length ? ordinary.slice(0, KEEP_IDS) : old.last_ids,
    run_ids: [...old.run_ids, run.run_id].slice(-KEEP_RUNS),
  };
  Object.assign(health, { last_complete: iso, last_error: null, baseline, overlap, gap, new: events.filter((e) => e.type === "NEW_TO_US").length, blocked });
  return { state: next, baseline, gap, catchup, events, changed, outbox, blocked };
}

// Manuellt kort: din egen rubrik, länk och ditt pris. Ingen sida hämtas och ingen notis skickas.
export function addManual(state, { url, title, price_ore = null }, now = Date.now()) {
  const card = normalizeCard({ ...parseItemUrl(url), title, price_ore, observed_at: new Date(now).toISOString() });
  if (state.rows[card.key]) return { state, row: state.rows[card.key], existed: true };
  const { row } = compareCard(null, card, { origin: "manual", now });
  return { state: { ...state, rows: { ...state.rows, [row.key]: row } }, row, existed: false };
}

export function setLabel(state, key, label, now = Date.now()) {
  if (label !== null && !LABELS.includes(label)) throw new Error("Okänd märkning");
  if (!Object.hasOwn(state.rows, key)) throw new Error("Annonsen finns inte");
  const row = { ...state.rows[key], label, labeled_at: label ? new Date(now).toISOString() : null };
  return { ...state, rows: { ...state.rows, [key]: row } };
}

// Kön: omärkta annonser att bedöma. Baslinje, skugga och bortsorterade är inte med.
// Det du lagt in själv är alltid med, oavsett vad rubriken säger.
export const inQueue = (r) => r.label == null && (r.tier !== "lag" || r.origin === "manual") && !["baseline", "shadow"].includes(r.origin);
export const queue = (state) =>
  Object.values(state.rows)
    .filter(inQueue)
    .sort((a, b) => (a.first_seen < b.first_seen ? 1 : a.first_seen > b.first_seen ? -1 : a.source < b.source ? -1 : a.source > b.source ? 1 : BigInt(a.external_id) < BigInt(b.external_id) ? 1 : -1));
