import { test } from "node:test";
import assert from "node:assert/strict";
import { buildItemRequest, categoryId, publishAd, publishProblem, shippingOptions } from "../lib/publish.js";
import { SCHLEICH_DEFAULTS } from "../lib/prolister.js";

const ad = (o = {}) => ({
  id: "G1", status: "Godkänd", channel: "Tradera", title: "Schleich Tinker sto häst 13773 (2014–19)",
  description: "Schleich Tinker sto häst 13773 (2014–19) i lekt men bra skick enligt bild.\n\nKommer från rökfritt och djurfritt hem.".replace(/rökfritt och djurfritt/, "ett"),
  price: 89, image_urls: ["https://pub-x.r2.dev/ads/G1/1.jpg", "https://pub-x.r2.dev/ads/G1/2.jpg"], tradera_item_id: null, ...o,
});

test("Inställningar som ProLister: frakt, kategori, Köp nu 30 dagar, referens, skick", () => {
  const ship = shippingOptions(SCHLEICH_DEFAULTS.shipping);
  assert.deepEqual(ship[0], { shippingWeight: 0.5, shippingProviderId: 2, shippingProductId: 101, cost: 49 });
  assert.equal(ship.length, 6);
  assert.equal(categoryId(SCHLEICH_DEFAULTS.category), 1000532);
  const r = buildItemRequest(ad(), {}, { id: 121, value: "Gott skick" });
  assert.deepEqual([r.itemType, r.duration, r.restarts, r.buyItNowPrice, r.vat, r.categoryId, r.autoCommit, r.acceptedBidderId], [3, 30, 0, 89, 0, 1000532, false, 1]);
  assert.deepEqual(r.ownReferences, ["G1"]);
  assert.deepEqual(r.attributeValues, { terms: [{ id: 121, values: ["Gott skick"] }] });
  assert.match(r.description, /<br>/, "radbrytningar som i exporten");
});

test("Kontroll före publicering", () => {
  assert.equal(publishProblem(ad(), {}), "");
  assert.match(publishProblem(ad({ status: "Klar" }), {}), /inte godkänd/);
  assert.match(publishProblem(ad({ tradera_item_id: "123" }), {}), /redan publicerad/);
  assert.match(publishProblem(ad({ title: "Rörstrand kopp" }), {}), /ProLister/);
  assert.match(publishProblem(ad({ image_urls: [] }), {}), /bilder/);
});

test("Publicera: skapa, bilder, commit, vänta på Tradera, markera som utlagd", async () => {
  process.env.TRADERA_APP_ID = "1";
  process.env.TRADERA_APP_KEY = "k";
  const calls = [];
  let polls = 0;
  const fetchImpl = async (url, init = {}) => {
    const u = new URL(url);
    const body = init.body ? JSON.parse(init.body) : null;
    calls.push([init.method ?? "GET", u.pathname, body]);
    const reply = (d, status = 200) => new Response(JSON.stringify(d), { status, headers: { "content-type": "application/json" } });
    if (u.hostname === "pub-x.r2.dev") return new Response(Buffer.from([0xff, 0xd8, 0xff]), { headers: { "content-type": "image/jpeg" } });
    if (u.pathname.endsWith("/attribute-definitions")) return reply([{ id: 121, name: "Skick", possibleTermValues: ["Oanvänt", "Gott skick"] }]);
    if (u.pathname === "/v4/listings/items") return reply({ requestId: 77, itemId: 555 });
    if (u.pathname.endsWith("/images") || u.pathname.endsWith("/commit")) return reply({});
    if (u.pathname === "/v4/listings/request-results") return reply([{ requestId: 77, resultCode: ++polls > 1 ? 1 : 256 }]);
    return reply({ title: "okänd" }, 404);
  };
  const marked = [];
  const out = await publishAd("G1", {
    ads: async (b) => (b.op === "one" ? { listing: ad() } : (marked.push(b), { marked: true })),
    own: async () => ({ auth: { user_id: "7", token: "tok" } }),
    purchases: async () => ({}),
    fetchImpl,
    wait: async () => {},
  });
  assert.deepEqual([out.item_id, out.done, out.url], [555, true, "https://www.tradera.com/item/555"]);
  const create = calls.find((c) => c[1] === "/v4/listings/items");
  assert.deepEqual(create[2].attributeValues.terms[0], { id: 121, values: ["Gott skick"] });
  assert.equal(calls.filter((c) => c[1].endsWith("/images")).length, 2);
  assert.equal(calls.filter((c) => c[1].endsWith("/images"))[0][2].imageFormat, 1);
  assert.ok(calls.findIndex((c) => c[1].endsWith("/commit")) > calls.findLastIndex((c) => c[1].endsWith("/images")), "commit efter bilderna");
  assert.deepEqual(marked, [{ op: "published", id: "G1", item_id: 555 }]);
  await assert.rejects(publishAd("G1", { ads: async () => ({ listing: ad({ status: "Exporterad" }) }) }), /inte godkänd/);
});

test("Köpare i EU: annat fraktsätt med ditt pris och din text, accepterade köpare 4", () => {
  const settings = { listing: { eu_shipping_cost: 99, eu_shipping_text: "Frakt till Finland och övriga EU: {pris} kr." } };
  const r = buildItemRequest(ad(), settings, null, { eu: true });
  assert.equal(r.acceptedBidderId, 4);
  assert.deepEqual(r.shippingOptions.at(-1), { shippingProviderId: 6, shippingProductId: 10, cost: 99, shippingWeight: 0.5 });
  assert.equal(r.shippingOptions.length, 7, "de svenska fraktvalen finns kvar");
  assert.equal(r.shippingCondition, "Frakt till Finland och övriga EU: 99 kr.");
  assert.equal(buildItemRequest(ad(), settings, null).acceptedBidderId, 1, "utan EU: Sverige");
  assert.match(publishProblem(ad(), {}, { eu: true }), /fraktpris till EU/);
  assert.equal(publishProblem(ad(), settings, { eu: true }), "");
});
