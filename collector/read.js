// Ett sidsvar eller ett JSON-underlag → en körning (run) för lib/external/compare.js.
// Hämtar ingenting själv: sidan kommer in som text. Allt oväntat ger complete: false och ett skäl.
import { normalizeCard } from "../lib/external/contract.js";
import * as blocket from "./blocket.js";
import * as vinted from "./vinted.js";

export const ADAPTERS = {
  blocket: { parse: blocket.parseBlocket, check: blocket.checkBlocket, search: blocket.SEARCH },
  vinted: { parse: vinted.parseVinted, check: vinted.checkVinted, search: vinted.SEARCH },
};
// De enda två sidor som läses (worker/src/external-run.js). Samma filter som kontrolleras i check.
export const SEARCH_URL = {
  blocket: "https://www.blocket.se/recommerce/forsale/search?q=schleich&sort=PUBLISHED_DESC",
  vinted: "https://www.vinted.se/catalog?catalog%5B%5D=1499&currency=SEK&brand_ids%5B%5D=291122&order=newest_first",
};
const PAUSE_MS = 15 * 60 * 1000;

const WALL = /captcha|verifiera att du|är du en robot|are you (a )?(human|robot)|verify you|logga in för att|log in to continue|access denied/i;

// Vad ett HTTP-svar betyder för källan. stop = kräver människa, pause_ms = vänta minst så länge.
export function responseState({ status = 200, retry_after = null } = {}, now = Date.now()) {
  if (status === 429) {
    const s = Number(retry_after);
    const ms = retry_after == null || retry_after === "" ? NaN : Number.isFinite(s) ? s * 1000 : Date.parse(retry_after) - now;
    return { reason: "for_manga_anrop", pause_ms: Number.isFinite(ms) && ms > 0 ? ms : PAUSE_MS };
  }
  if (status === 401 || status === 403) return { reason: "nekad", stop: true };
  if (status !== 200) return { reason: `http_${status}`, pause_ms: PAUSE_MS };
  return null;
}

const base = (source, { run_id, observed_at, search_id, filter_version }) => {
  const s = ADAPTERS[source]?.search;
  if (!s) throw new Error("Okänd källa");
  return { source, run_id, observed_at, search_id: search_id ?? s.search_id, filter_version: filter_version ?? s.filter_version };
};

// page = { status, retry_after, url (slutadressen), html, sort }
export function readPage(source, page, meta, now = Date.now()) {
  const run = { ...base(source, meta), complete: false, cards: [], stats: {} };
  const bad = responseState(page, now);
  if (bad) return { ...run, error: bad.reason, stop: bad.stop, pause_ms: bad.pause_ms };
  const { parse, check } = ADAPTERS[source];
  const p = parse(page.html);
  let wrong;
  try {
    wrong = check({ url: page.url, sort: page.sort ?? p.sort });
  } catch {
    wrong = "fel_adress";
  }
  if (!p.cards.length && WALL.test(String(page.html ?? "").replace(/<(script|style)[\s\S]*?<\/\1>/gi, ""))) return { ...run, error: "verifiering_eller_inloggning", stop: true };
  if (wrong) return { ...run, error: wrong, stop: wrong === "fel_adress" };
  const cards = [];
  const errors = [...p.errors];
  for (const c of p.cards) {
    try {
      cards.push(normalizeCard({ ...c, search_id: run.search_id, observed_at: run.observed_at }));
    } catch {
      errors.push("ogiltigt_kort");
    }
  }
  const noPrice = cards.filter((c) => c.price_ore == null).length;
  const stats = { raw: p.cards.length + p.errors.length, valid: cards.length, invalid: errors.length, skipped: p.skipped, price_missing: noPrice, title_missing: errors.filter((e) => e === "rubrik_saknas").length, promoted: cards.filter((c) => c.promoted).length, ...(p.langs ? { langs: p.langs } : {}) };
  let error = null;
  if (!cards.length) error = errors.length ? errors[0] : "tom_sida";
  else if (errors.length) error = `trasiga_kort:${errors[0]}`;
  // Enstaka "Säljes" är normalt. Saknar de flesta pris har sidan troligen ändrats.
  else if (cards.length >= 10 && noPrice > cards.length / 2) error = "pris_bortfall";
  return { ...run, cards, stats, complete: !error, error };
}

// Egna eller tillåtna underlag: en lista med kort i det gemensamma formatet. Prototypernas
// fältnamn fungerar också (id; price i hela kronor, location, age, shipping).
export function readRows(source, rows, meta) {
  if (!Array.isArray(rows)) throw new Error("Underlaget ska vara en lista");
  const run = base(source, meta);
  const cards = rows.map((raw) => {
    const { id, price, location, age, shipping, image_count, ...r } = raw ?? {};
    if (price != null && !Number.isSafeInteger(price)) throw new Error("price ska vara hela kronor");
    return normalizeCard({
      ...r, source,
      external_id: r.external_id ?? id,
      price_ore: r.price_ore ?? (price == null ? null : price * 100),
      area: r.area ?? location,
      age_text: r.age_text ?? age,
      shipping_available: r.shipping_available ?? (shipping === true ? true : null),
      search_id: run.search_id,
      observed_at: r.observed_at ?? run.observed_at,
    });
  });
  return { ...run, cards, complete: cards.length > 0, error: cards.length ? null : "tom_lista", stats: { raw: rows.length, valid: cards.length, invalid: 0, skipped: 0, price_missing: cards.filter((c) => c.price_ore == null).length } };
}
