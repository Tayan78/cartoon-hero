// Bevakningens logik (utan Cloudflare-beroenden, så att den kan testas i Node):
// vilka nya annonser som är kandidater, värdering med samma kod som Fynd
// (lib/lots.js) och notisen till ntfy.
import { mergeRules } from "../../lib/decision.js";
import { LOT, addShipping, countFigures, isLot, rankDeals, toLot } from "../../lib/lots.js";
import { getNiche } from "../../lib/niches.js";

// Nischer som bevakas. Fler läggs till här (se lib/niches.js), t.ex. "smurfar".
export const WATCH_NICHES = ["djur"];
// Kategorin Miniatyrer & leksaksfigurer, där Schleich och smurfar ligger.
export const CATEGORY = 1000532;
export const PAGE_SIZE = 50;

const pick = (obj, key) => obj?.[key] ?? obj?.[key[0].toUpperCase() + key.slice(1)];

// Sökningen: nyaste först. Traderas sorteringsnamn är inte dokumenterade i v4, så
// bevakningen provar dessa i ordning och använder den första som Tradera godtar.
// Köp nu-annonser ligger ute i 30 dagar, så senast slutdatum ≈ nyast.
export const ORDER_CANDIDATES = ["StartDateDescending", "EndDateDescending"];
export const searchBody = (orderBy) => ({ categoryId: CATEGORY, itemsPerPage: PAGE_SIZE, pageNumber: 1, ...(orderBy ? { orderBy } : {}) });

// Är sidan sorterad med nyaste först? Traderas annons-id är löpnummer, så nyare
// annonser har högre id: minst 80 % av grannparen ska vara fallande.
export function pageOrder(items) {
  const ids = (items ?? []).map((it) => Number(pick(it, "id"))).filter(Number.isFinite);
  const pairs = ids.slice(1).map((id, i) => ids[i] > id);
  return { newest_id: ids.length ? Math.max(...ids) : null, sorted_desc: pairs.length >= 5 && pairs.filter(Boolean).length / pairs.length >= 0.8 };
}

// Första sorteringen som Tradera både godtar och faktiskt sorterar efter.
// Godtas namnet men sidan inte är sorterad (Tradera ignorerar det) provas nästa.
export async function pickOrderBy(search) {
  let accepted = null;
  for (const orderBy of ORDER_CANDIDATES) {
    const data = await search(searchBody(orderBy)).catch(() => null);
    const errors = pick(data, "errors");
    if (!data || (Array.isArray(errors) && errors.length)) continue;
    if (pageOrder(pick(data, "items")).sorted_desc) return orderBy;
    accepted ??= orderBy;
  }
  return accepted;
}

// Dagens kandidaturval för EN annons, med kort orsakskod (används även av försöket i
// worker/src/scout.js): parti i en bevakad nisch, antal i rubriken och går att köpa direkt
// (Köp nu, eller auktion med Köp nu-pris). Orsaken gäller den sista nischen som provades.
export function candidateReason(item, niches = WATCH_NICHES) {
  const title = String(pick(item, "shortDescription") ?? "");
  let reason = "ej_nisch";
  for (const nicheId of niches) {
    const niche = getNiche(nicheId);
    if (!isLot(title, niche) || !countFigures(title)) {
      reason = !niche.match(title) ? "ej_nisch" : niche.exclude.test(title) ? "exkluderad" : !LOT.test(title) ? "ej_partiord" : "inget_antal";
      continue;
    }
    const lot = toLot(item, false, niche);
    if (lot.price_kind === "köp nu" || lot.buy_now) return { ok: true, reason: "kandidat", lot, niche: nicheId };
    return { ok: false, reason: "ej_kop_nu" };
  }
  return { ok: false, reason };
}

// Nya annonser som är partier i en bevakad nisch, har antal och går att köpa direkt.
export function candidates(items, seen, niches = WATCH_NICHES) {
  const out = [];
  for (const item of items ?? []) {
    const id = String(pick(item, "id"));
    if (seen.has(id)) continue;
    const r = candidateReason(item, niches);
    if (r.ok) out.push({ lot: r.lot, niche: r.niche });
  }
  return out;
}

// Hämtar frakten och värderar. Returnerar partierna som är värda minst WATCH_MULTIPLE:
// Köp nu-pris (+ köparskydd + frakt) inom "betala högst".
// Bevakningen plingar redan vid 1,5× (Fynd och appen räknar grönt från 2×).
export const WATCH_MULTIPLE = 1.5;

export async function evaluate(cands, { getItem, singles, rules }) {
  const deals = [];
  const merged = mergeRules({ ...rules, small_green: WATCH_MULTIPLE });
  for (const { lot, niche } of cands) {
    const nicheSingles = singles?.[niche];
    if (!nicheSingles) continue; // utan marknadsdata går det inte att värdera
    const { lots } = await addShipping([lot], { get: getItem, max: 1 });
    const [ranked] = rankDeals(lots, { all: { n: 0, median: null } }, { singles: nicheSingles, rules: merged });
    if (ranked?.deal && ranked.basis === "styckvis") deals.push({ ...ranked, niche });
  }
  return deals;
}

const kr = (n) => `${Math.round(n).toLocaleString("sv-SE")} kr`;

// Notisen (ntfy:s JSON-format, så att å/ä/ö fungerar; Telegram byggs av samma).
// Påhittat grönt parti för /test?annons=1 – samma notis som en riktig träff ger.
export const EXAMPLE_DEAL = {
  count: 24,
  price_kind: "köp nu",
  price: 349,
  total: 438,
  multiple: 2.4,
  title: "TEST – 24 st Schleich djur, hästar och blandat",
  value: 1050,
  pay_max: 525,
  url: "https://www.tradera.com/search?q=schleich%20paket",
};

export function notification(deal, topic) {
  const viaAuction = deal.price_kind === "bud";
  const price = viaAuction ? deal.buy_now : deal.price;
  const total = viaAuction ? deal.buy_now_total : deal.total;
  const multiple = viaAuction ? deal.buy_now_multiple : deal.multiple;
  return {
    topic,
    title: `💎 ${deal.count} st – Köp nu ${kr(price)} (${String(multiple).replace(".", ",")}×)`,
    message:
      `${deal.title}\n` +
      `Totalt ${kr(total)} inkl. köparskydd och frakt · värt ca ${kr(deal.value)} netto styckvis · betala högst ${kr(deal.pay_max)}`,
    click: deal.url,
    ...(deal.thumbnail ? { attach: deal.thumbnail } : {}),
    priority: 4, // 5 = "tidskänslig" på iPhone, som inte plingade hos oss; 4 gör det
    tags: ["moneybag"],
  };
}

// Telegram: samma notis som till ntfy, som foto med bildtext när det finns en bild,
// annars som textmeddelande – med en knapp som öppnar annonsen.
const esc = (s) => String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

export function telegramMessage(n, chatId) {
  const text = `<b>${esc(n.title)}</b>\n${esc(n.message)}`;
  const button = n.click ? { reply_markup: { inline_keyboard: [[{ text: "Öppna annonsen", url: n.click }]] } } : {};
  if (n.attach) return { method: "sendPhoto", body: { chat_id: chatId, photo: n.attach, caption: text, parse_mode: "HTML", ...button } };
  return { method: "sendMessage", body: { chat_id: chatId, text, parse_mode: "HTML", link_preview_options: { is_disabled: true }, ...button } };
}

// Den som senast skrev till boten i en privat chatt (för att koppla telefonen).
export function chatFromUpdates(updates) {
  for (const u of [...(updates ?? [])].reverse()) {
    const chat = (u.message ?? u.edited_message)?.chat;
    if (chat?.type === "private") return { id: chat.id, name: [chat.first_name, chat.last_name].filter(Boolean).join(" ") || chat.username || String(chat.id) };
  }
  return null;
}
