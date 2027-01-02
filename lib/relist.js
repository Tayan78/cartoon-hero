// Starta om utgångna Tradera-annonser från Lager → Utgångna på Tradera (docs/LAGER.md).
//
// relistPlan: vilka av de markerade figurerna som går att starta om, med pris direkt från Tradera.
// relistOne:  startar om EN annons (POST /v4/listings/items/{id}/restart). Tradera lägger upp den
//             som en ny annons med nytt id, och den kopplas till samma exemplar i lagret.
//
// Säkerhet:
// - Körs bara när du trycker. Ingen nattkörning eller automatik anropar det här.
// - Lagret prövas igen precis före varje omstart: sålt, reserverat, utlagt på annan kanal eller
//   redan aktivt på Tradera hoppas över (relist_plan i worker/src/inventory.js).
// - Tradera startar aldrig om samma annons två gånger. Tappas svaret slås den nya annonsen upp
//   i omstartshistoriken i stället för att försöka igen.
// - Den nya annonsen kopplas först när den syns på Tradera. Syns den inte än ligger figuren kvar
//   i listan, och ett nytt tryck (eller nattens hämtning) kopplar den.
import { MAX_PER_CALL, friendly, normalizeItem, userAuth } from "./campaign.js";
import { dbOwn } from "./db.js";
import { inventoryCall } from "./purchases.js";
import { call as traderaCall } from "./traderauser.js";

const pick = (o, k) => o?.[k] ?? o?.[k[0].toUpperCase() + k.slice(1)];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const CHECKS = 5;

const defaults = (deps) => ({ own: dbOwn, inv: inventoryCall, fetchImpl: fetch, wait: sleep, now: Date.now(), ...deps });
const ownItem = async (id, auth, d) => normalizeItem(await traderaCall(`/v4/listings/items/${id}`, { user: auth }, d.fetchImpl), d.now);

async function plan(itemIds, d) {
  const ids = [...new Set((Array.isArray(itemIds) ? itemIds : []).map(String))];
  if (!ids.length) throw new Error("Markera minst en figur");
  if (ids.length > MAX_PER_CALL) throw new Error(`Högst ${MAX_PER_CALL} åt gången`);
  return d.inv({ op: "relist_plan", ids });
}

// { ready: [{ listing_id, title, price, item_ids }], skipped: [{ item_ids, title, reason }] }
export async function relistPlan(itemIds, deps = {}) {
  const d = defaults(deps);
  const { ready: candidates, skipped } = await plan(itemIds, d);
  if (!candidates.length) return { ready: [], skipped };
  const auth = await userAuth(d.own);
  const ready = [];
  const out = [...skipped];
  for (let i = 0; i < candidates.length; i += 5) {
    await Promise.all(
      candidates.slice(i, i + 5).map(async (c) => {
        try {
          const live = await ownItem(c.listing_id, auth, d);
          if (!live.ended) return out.push({ ...c, reason: "annonsen är fortfarande aktiv på Tradera" });
          ready.push({ ...c, title: live.title || c.title, price: live.price });
        } catch (err) {
          if (err.status !== 404) throw new Error(friendly(err));
          out.push({ ...c, reason: "annonsen finns inte kvar hos Tradera" });
        }
      }),
    );
  }
  return { ready, skipped: out };
}

// Annonsen som den gamla startades om som, eller null.
async function restartedAs(oldId, auth, d) {
  const h = await traderaCall(`/v4/items/${oldId}/restarts`, { user: auth }, d.fetchImpl).catch(() => null);
  const hit = (pick(h, "restartedItems") ?? []).find((r) => String(pick(r, "restartedItemId")) === String(oldId));
  const id = Number(pick(hit, "restartedAsItemId"));
  return id > 0 && id !== Number(oldId) ? String(id) : null;
}

// state: "klar" (kopplad), "väntar" (omstartad men syns inte än), "nej" (gick inte),
// "osäker" (inget svar). stop = resten ska inte heller köras.
export async function relistOne(listingId, itemIds, deps = {}) {
  const d = defaults(deps);
  const oldId = String(listingId ?? "");
  if (!/^\d+$/.test(oldId)) throw new Error("Ogiltigt annons-ID");
  const { ready, skipped } = await plan(itemIds, d);
  const c = ready.find((r) => r.listing_id === oldId);
  if (!c) return { state: "nej", reason: skipped[0]?.reason ?? "figuren har en annan annons nu" };
  const auth = await userAuth(d.own);

  let newId = null;
  let reason = null;
  let lost = false;
  try {
    const r = await traderaCall(`/v4/listings/items/${oldId}/restart`, { method: "POST", user: auth }, d.fetchImpl);
    if (pick(r, "isSuccessful") && pick(r, "newItemId")) newId = String(pick(r, "newItemId"));
    else if (pick(r, "isSuccessful") !== false) lost = true;
    else reason = pick(r, "validationError") || "Tradera gav ingen förklaring";
  } catch (err) {
    if (err.status === 404) return { state: "nej", reason: "annonsen finns inte kvar hos Tradera" };
    if (err.status && err.status < 500) return { state: "nej", reason: friendly(err), stop: true };
    lost = true;
  }
  // Redan omstartad, eller tappat svar: Traderas historik vet vilken annons det blev.
  newId ??= await restartedAs(oldId, auth, d);
  if (!newId) return lost ? { state: "osäker", reason: "Tradera svarade inte. Titta i Mina annonser innan du försöker igen", stop: true } : { state: "nej", reason: `Tradera: ${reason}` };

  const url = `https://www.tradera.com/item/${newId}`;
  let live = null;
  for (let i = 0; i < CHECKS && !live; i++) {
    if (i) await d.wait(1500);
    live = await ownItem(newId, auth, d).catch(() => null);
  }
  if (!live) return { state: "väntar", new_id: newId, url };
  if (live.ended) return { state: "nej", reason: `redan omstartad som ${newId}, som också är avslutad` };
  const linked = await d
    .inv({ op: "link", channel: "tradera", external_id: newId, title: live.title || c.title, price_ore: live.price != null ? live.price * 100 : null, url: live.link ?? url, item_ids: c.item_ids })
    .catch(() => null);
  return linked && !linked.blocked ? { state: "klar", new_id: newId, url, price: live.price } : { state: "väntar", new_id: newId, url };
}
