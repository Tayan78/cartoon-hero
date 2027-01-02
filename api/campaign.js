// POST /api/campaign – kampanjverktyget för dina Tradera-annonser (lib/campaign.js):
//   { action: "items" }                                   dina aktiva annonser (med kategori)
//   { action: "publish", id, settings }                   publicera en godkänd annons via Traderas API
//   { action: "relist_plan", item_ids }                   utgångna annonser som går att starta om, med pris
//   { action: "relist", listing_id, item_ids }            startar om en annons och kopplar den nya (lib/relist.js)
//   { action: "site" }                                    Finlandssajten: klick och sålt efter klick (30 dagar)
//   { action: "dashboard" }                               annonser + försäljning 30 dagar per kategori
//   { action: "apply", items: [{ id, price }], percent, min_price, rounding, label, campaign_id?, allow_repeat? }
//                                                         sänker upp till 25 åt gången
//   { action: "campaigns" }                               loggen
//   { action: "campaign", campaign_id }                   en kampanj med alla annonser
//   { action: "followup", campaign_id }                   uppföljning: sålt, visningar, jämförelse
//   { action: "undo", campaign_id }                       tillbaka till gamla priser (25 åt gången)
// Prisstegen (lib/pricestep-run.js, standard: simulering):
//   { action: "ps_status" } · { action: "ps_changes", run_id?, filter? } · { action: "ps_runs" }
//   { action: "ps_simulate" }                             ny simulering (inga skrivningar)
//   { action: "ps_apply", change_ids }                    godkända förslag (bara i läget Godkänn/Automatiskt)
//   { action: "ps_undo", change_id } · { action: "ps_reconcile" }
//   { action: "ps_settings", settings } · { action: "ps_pause", item_id, resume?, price_kr? }
//   { action: "ps_base_confirm", items: [{ item_id, price_kr }] } · { action: "ps_analysis", from?, to? } · { action: "ps_home" }
import { addCategories, applyCampaign, checkQueued, ownDashboard, sellerItems, undoCampaign } from "../lib/campaign.js";
import { dbCampaigns, dbConfigured, dbPricestep, dbSite } from "../lib/db.js";
import { applyChanges, reconcile, simulate, undoChange } from "../lib/pricestep-run.js";
import { publishAd } from "../lib/publish.js";
import { relistOne, relistPlan } from "../lib/relist.js";
import { checkAuth, json } from "../lib/http.js";

export async function POST(request) {
  const denied = checkAuth(request);
  if (denied) return denied;
  const body = await request.json().catch(() => ({}));
  if (!dbConfigured() || !process.env.TRADERA_APP_ID) return json({ error: "Tradera eller databasen är inte konfigurerad" }, 400);
  try {
    switch (body.action) {
      case "items": {
        const res = await sellerItems();
        await addCategories(res.items).catch(() => {});
        return json({ ok: true, ...res });
      }
      case "publish": // en godkänd annons direkt på Tradera (i stället för ProLister-exporten)
        return json({ ok: true, ...(await publishAd(String(body.id ?? ""), { settings: body.settings ?? {}, eu: body.eu === true, origin: new URL(request.url).origin })) });
      case "relist_plan":
        return json({ ok: true, ...(await relistPlan(body.item_ids)) });
      case "relist": // en åt gången, så att appen kan visa hur det går
        return json({ ok: true, ...(await relistOne(body.listing_id, body.item_ids)) });
      case "dashboard":
        return json({ ok: true, ...(await ownDashboard()) });
      case "site": // Finlandssajten: klick på köpknappen och sålt efter klick
        return json({ ok: true, ...(await dbSite({ op: "summary", days: 30 })) });
      case "apply":
        return json({ ok: true, ...(await applyCampaign(body)) });
      case "campaigns":
        await checkQueued().catch(() => {});
        return json({ ok: true, ...(await dbCampaigns({ op: "list", limit: 20 })) });
      case "campaign":
        return json({ ok: true, ...(await dbCampaigns({ op: "get", campaign_id: body.campaign_id })) });
      case "followup":
        return json({ ok: true, ...(await dbCampaigns({ op: "followup", campaign_id: body.campaign_id })) });
      case "undo":
        return json({ ok: true, ...(await undoCampaign(Number(body.campaign_id))) });
      case "ps_status":
        return json({ ok: true, ...(await dbPricestep({ op: "status" })) });
      case "ps_changes":
        return json({ ok: true, ...(await dbPricestep({ op: "changes", run_id: body.run_id ?? null, filter: body.filter ?? null })) });
      case "ps_runs":
        return json({ ok: true, ...(await dbPricestep({ op: "runs" })) });
      case "ps_home":
        return json({ ok: true, ...(await dbPricestep({ op: "home" })) });
      case "ps_analysis":
        return json({ ok: true, ...(await dbPricestep({ op: "analysis", from: body.from, to: body.to })) });
      case "ps_settings":
        return json({ ok: true, ...(await dbPricestep({ op: "settings_save", settings: body.settings ?? {} })) });
      case "ps_pause":
        return json({ ok: true, ...(await dbPricestep({ op: "pause", item_id: body.item_id, resume: body.resume === true, price_kr: body.price_kr, reason: body.reason })) });
      case "ps_base_confirm":
        return json({ ok: true, ...(await dbPricestep({ op: "base_confirm", items: body.items ?? [] })) });
      case "ps_simulate":
        return json({ ok: true, ...(await simulate()) });
      case "ps_apply":
        return json({ ok: true, ...(await applyChanges(body.change_ids)) });
      case "ps_undo":
        return json({ ok: true, ...(await undoChange(body.change_id)) });
      case "ps_reconcile":
        return json({ ok: true, ...(await reconcile()) });
      default:
        return json({ error: "Okänd action" }, 400);
    }
  } catch (err) {
    return json({ error: err.message }, 502);
  }
}
