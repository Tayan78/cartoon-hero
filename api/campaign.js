// POST /api/campaign – kampanjverktyget för dina Tradera-annonser (lib/campaign.js):
//   { action: "items" }                                   dina aktiva annonser (med kategori)
//   { action: "publish", id, settings }                   publicera en godkänd annons via Traderas API
//   { action: "site" }                                    Finlandssajten: klick och sålt efter klick (30 dagar)
//   { action: "dashboard" }                               annonser + försäljning 30 dagar per kategori
//   { action: "apply", items: [{ id, price }], percent, min_price, rounding, label, campaign_id?, allow_repeat? }
//                                                         sänker upp till 25 åt gången
//   { action: "campaigns" }                               loggen
//   { action: "campaign", campaign_id }                   en kampanj med alla annonser
//   { action: "followup", campaign_id }                   uppföljning: sålt, visningar, jämförelse
//   { action: "undo", campaign_id }                       tillbaka till gamla priser (25 åt gången)
import { addCategories, applyCampaign, checkQueued, ownDashboard, sellerItems, undoCampaign } from "../lib/campaign.js";
import { dbCampaigns, dbConfigured, dbSite } from "../lib/db.js";
import { publishAd } from "../lib/publish.js";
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
      default:
        return json({ error: "Okänd action" }, 400);
    }
  } catch (err) {
    return json({ error: err.message }, 502);
  }
}
