// POST /api/scan  { images: [dataURL, …] (1–4 vinklar), buyPrice?: number, note?: string, settings?: {...} }
// Google Lens (annars Cloud Vision) → Gemini (identifiering + annonser till salu i Sverige)
// → Traderas egen sökning → beslut och motivering.
// Svarar med NDJSON (en JSON per rad) så att appen kan visa delresultat:
//   {"type":"status","text":"…"}      – vad som händer just nu
//   {"type":"prelim","item":{…}}      – identifieringen, innan priserna är klara
//   {"type":"result",…}               – färdigt resultatkort
//   {"type":"logged",…}               – raden är sparad i Google Sheet
//   {"type":"error","error":"…"}
import { randomBytes } from "node:crypto";
import { emptyUsage, finalizeResult } from "../lib/economics.js";
import { checkAuth, json, parseDataUrl } from "../lib/http.js";
import { geminiConfigured, geminiSentence } from "../lib/gemini.js";
import { mockLens, mockSentence, mockSimple, mockTradera, mockVisionRaw } from "../lib/mock.js";
import { checkExplanation, explainPrompt } from "../lib/decision.js";
import { debugData, geminiScan, simpleLinks, toPriceRaw, verifyArticle } from "../lib/simple.js";
import { findOnTradera, mergeListings, traderaConfigured } from "../lib/tradera.js";
import { LENS_USD, lensConfigured, lensListings, lensRetail, lensSearch, lensText } from "../lib/lens.js";
import { VISION_USD_PER_IMAGE } from "../lib/models.js";
import { formatArticle } from "../lib/market.js";
import { mergeSettings } from "../lib/settings.js";
import { callAppsScript } from "../lib/storage.js";
import { visionConfigured, visionText, webDetectRaw } from "../lib/vision.js";

const MOCK = process.env.MOCK === "1";
const MAX_IMAGES = 4;

function newScanId() {
  // "2026-10-24 16:36:05" i svensk tid → "20261024-163605"
  const stamp = new Date()
    .toLocaleString("sv-SE", { timeZone: "Europe/Stockholm" })
    .replace(/[-:]/g, "")
    .replace(" ", "-");
  return `S${stamp}-${randomBytes(2).toString("hex")}`;
}

const round = (n, d) => Number(n.toFixed(d));

export async function POST(request) {
  const denied = checkAuth(request);
  if (denied) return denied;

  let body;
  try {
    body = await request.json();
  } catch {
    return json({ error: "Ogiltig förfrågan" }, 400);
  }
  const dataUrls = (Array.isArray(body.images) ? body.images : [body.image]).filter(Boolean).slice(0, MAX_IMAGES);
  const images = dataUrls.map(parseDataUrl);
  if (!images.length || images.some((img) => !img)) return json({ error: "Bild saknas eller har fel format" }, 400);
  const buyPrice = Math.max(0, Math.round(Number(body.buyPrice) || 0));
  // Egna uppgifter om föremålet (märke, modell, storlek …), valfritt.
  const note = String(body.note ?? "").replace(/\s+/g, " ").trim().slice(0, 300);
  const settings = mergeSettings(body.settings);
  const scanId = newScanId();
  const started = Date.now();

  const encoder = new TextEncoder();
  const stream = new ReadableStream({
    async start(controller) {
      const send = (obj) => controller.enqueue(encoder.encode(JSON.stringify(obj) + "\n"));
      const steps = [];
      const flags = [];

      try {
        if (!(MOCK || geminiConfigured())) throw new Error("Gemini är inte konfigurerat (GEMINI_API_KEY saknas i Vercel).");
        const ctx = { images, note, buyPrice, settings, send, steps, flags, scanId };
        const { result, modelLabel: model } = await runSimple(ctx);
        await explain(result, steps, send);

        const totals = emptyUsage();
        for (const s of steps) {
          totals.input_tokens += s.tokens_in ?? 0;
          totals.output_tokens += s.tokens_out ?? 0;
          totals.web_searches += s.searches ?? 0;
        }
        const usd = steps.reduce((sum, s) => sum + s.usd, 0);
        const cost = {
          usd: round(usd, 4),
          sek: round(usd * settings.fx.USD, 2),
          ...totals,
          steps: steps.map((s) => ({ ...s, usd: round(s.usd, 4), sek: round(s.usd * settings.fx.USD, 2) })),
        };
        const durationMs = Date.now() - started;
        send({ type: "result", scan_id: scanId, result, cost, model, images: images.length, duration_ms: durationMs });

        // Logga alltid skanningen, så att inget går förlorat. (Huvudbilden sparas i Drive.)
        const logged = await callAppsScript("logScan", {
          scan_id: scanId,
          image: dataUrls[0],
          // Modellnumret (med källa) i Sheets kolumn Artikelnr, även när det är obekräftat.
          // Rådata stannar i appen (för stor för en cell i Sheet).
          result: { ...result, debug: undefined, item: { ...result.item, article_number: formatArticle(result.article) }, cost_steps: cost.steps },
          cost,
          model,
          duration_ms: durationMs,
        }).catch((err) => ({ ok: false, error: err.message }));
        send({ type: "logged", ok: Boolean(logged.ok), image_url: logged.image_url ?? "", error: logged.error });
      } catch (err) {
        console.error("scan misslyckades:", err);
        send({ type: "error", error: friendlyError(err) });
      } finally {
        controller.close();
      }
    },
  });

  return new Response(stream, {
    headers: { "Content-Type": "application/x-ndjson; charset=utf-8", "Cache-Control": "no-store" },
  });
}

// Enkelt läge: Vision → ett Gemini-anrop (identifiering + annonser till salu i
// Sverige). Inga sålda priser; utpris = lägsta Tradera/eBay-annons.
async function runSimple({ images, note, buyPrice, settings, send, steps, flags, scanId }) {
  // 1. Google Lens (SerpApi) – annars Cloud Vision som reserv.
  const useLens = settings.lens && (MOCK || lensConfigured());
  let useVision = !useLens && settings.vision && (MOCK || visionConfigured());
  let lens = null;
  let lensRaw = null;
  let vision = null;
  let visionRaw = null;
  if (useLens) {
    send({ type: "status", text: "Google Lens…", scan_id: scanId });
    try {
      const l = await (MOCK ? mockLens(settings.fx) : lensSearch(images[0], settings.fx));
      lens = l.summary;
      lensRaw = l.raw;
      steps.push({ step: "Google Lens", model: "serpapi-google-lens", searches: 1, usd: LENS_USD });
    } catch (err) {
      // T.ex. slut på månadens gratissökningar: bildsöket (Cloud Vision) tar över.
      useVision = settings.vision && (MOCK || visionConfigured());
      flags.push(`Google Lens misslyckades (${err.message})${useVision ? " – bildsöket användes i stället" : ""}.`);
    }
  }
  if (useVision) {
    send({ type: "status", text: "Bildsök…", scan_id: scanId });
    try {
      const v = await (MOCK ? mockVisionRaw() : webDetectRaw(images));
      vision = v.summary;
      visionRaw = v.raw;
      steps.push({ step: "Bildsök", model: "google-vision", images: images.length, usd: images.length * VISION_USD_PER_IMAGE });
    } catch (err) {
      flags.push(`Bildsöket misslyckades (${err.message}).`);
    }
  }
  const lensHints = lens ? lensText(lens) : "";
  const visionHints = useVision ? visionText(vision) : "";
  const hints = [lensHints, visionHints].filter(Boolean).join("\n\n");

  // 2. Gemini: identifiering (och annonser bara om Lens saknas).
  send({ type: "status", text: lens ? "Identifierar…" : "Söker på Google…", scan_id: scanId });
  const g = await (MOCK ? mockSimple : geminiScan)(
    { images, hints, note, buyPrice, settings, lens: Boolean(lens) },
    (text) => send({ type: "status", text }),
  );
  steps.push({ step: "Gemini", model: g.model, tokens_in: g.tokensIn, tokens_out: g.tokensOut, searches: g.queries.length, usd: g.usd });
  if (!g.grounded && !lens) flags.push("Gemini sökte inte på Google – svaret bygger på modellens minne och är osäkert.");

  const priceRaw = toPriceRaw(g.raw, lens ? lensListings(lens) : null);
  const article = verifyArticle({ article: g.raw?.item?.article_number, visionHints, lensHints, note });
  if (priceRaw.item) priceRaw.item.article_number = article?.verified ? article.number : "";
  send({ type: "prelim", item: priceRaw.item ?? {} });

  // 3. Traderas egna sökning: riktiga aktiva annonser (gratis, bara appnycklar).
  let tradera = null;
  if (settings.tradera && (MOCK || traderaConfigured())) {
    send({ type: "status", text: "Söker på Tradera…" });
    try {
      tradera = MOCK
        ? await findOnTradera({ item: priceRaw.item, article, lens: null }, mockTradera)
        : await findOnTradera({ item: priceRaw.item, article, lens });
      priceRaw.sources = mergeListings(tradera.listings, priceRaw.sources);
      steps.push({ step: "Tradera", model: "tradera-api", searches: 0, usd: 0 });
      if (!tradera.listings.length) flags.push(`Inga aktiva Tradera-annonser för ${tradera.queries.map((x) => `"${x}"`).join(" eller ")}.`);
    } catch (err) {
      flags.push(`Tradera-sökningen misslyckades (${err.message}).`);
    }
  }

  const result = finalizeResult(priceRaw, { buyPrice, settings, mode: "listings" });
  result.article = article;
  result.note = note;
  result.flags.push(...flags);
  const brand = (result.item.brand ?? "").replace(/\(.*?\)/g, "").trim();
  result.search_urls = simpleLinks(article?.verified ? `${brand} ${article.number}`.trim() : result.item.name);
  if (g.sources?.length) result.price_google_sources = g.sources;
  if (vision) result.vision = vision;
  if (lens) {
    result.lens = { matches: lens.matches.length, priced: lens.priced.length, numbers: lens.numbers };
    result.retail = lensRetail(lens);
  }
  result.debug = debugData({ visionRaw, lensRaw, gemini: g });
  if (tradera) {
    result.tradera = { query: tradera.query, total: tradera.total, shown: tradera.listings.length, matched_number: tradera.matched_number };
    result.debug.tradera = { ...result.tradera, tried: tradera.tried, listings: tradera.listings };
  }
  return { result, modelLabel: `Enkelt · ${lens ? "Lens · " : ""}${g.model}${tradera ? " · Tradera" : ""}${vision ? " · Vision" : ""}` };
}

// Motiveringen: beslutet är redan fattat av servern. Gemini får beslutet och
// siffrorna och skriver en mening; en text som säger emot beslutet kastas och
// den regelstyrda motiveringen står kvar.
async function explain(result, steps, send) {
  result.reason_source = "regler";
  if (!(MOCK || geminiConfigured())) return;
  send({ type: "status", text: "Skriver motivering…" });
  try {
    const prompt = explainPrompt(result.decision, {
      name: result.item.name,
      listPrice: result.economics.list_price,
      marketNote: result.market_note,
    });
    const g = await (MOCK ? mockSentence : geminiSentence)(prompt);
    steps.push({ step: "Motivering", model: g.model, tokens_in: g.tokensIn, tokens_out: g.tokensOut, searches: 0, usd: g.usd });
    const text = checkExplanation(g.text, result.decision);
    if (text) {
      result.reason = text;
      result.reason_source = "ai";
    }
  } catch (err) {
    console.warn("Motiveringen misslyckades:", err.message);
  }
}

function friendlyError(err) {
  if (err?.source === "gemini") return `Gemini: ${err.message}`;
  const status = err?.status;
  if (status === 429) return "För många anrop just nu – vänta en stund och försök igen.";
  if (status >= 500) return "Tjänsten är överbelastad just nu – försök igen.";
  return err?.message || "Något gick fel.";
}
