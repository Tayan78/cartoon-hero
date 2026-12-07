import { test } from "node:test";
import assert from "node:assert/strict";
import jpeg from "jpeg-js";
import { cropPart } from "../lib/partcrop.js";
import { decodeJpeg, lookupParts, partInfo, partListingText, rankParts, researchPart, toTensorData } from "../lib/partmatch.js";
import { researchListing } from "../lib/listing.js";

// Grå bakgrund med lutande ljus och en grön "del" mitt i bilden.
function photo(w = 600, h = 800, box = [220, 300, 380, 460]) {
  const data = new Uint8Array(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      const inside = x >= box[0] && x < box[2] && y >= box[1] && y < box[3];
      const grey = 190 + Math.round((x / w) * 25 - (y / h) * 15); // ojämnt ljus
      data[i] = inside ? 40 : grey;
      data[i + 1] = inside ? 150 : grey;
      data[i + 2] = inside ? 60 : grey;
      data[i + 3] = 255;
    }
  }
  return { width: w, height: h, data };
}

test("beskärningen hittar delen trots ojämn bakgrund och gör bakgrunden vit", () => {
  const crop = cropPart(photo());
  assert.ok(crop, "ingen del hittades");
  // Delen är 160×160 px i originalet; i arbetsstorleken (längsta sida 800) samma + marginal.
  assert.ok(crop.width >= 160 && crop.width <= 200, `bredd ${crop.width}`);
  assert.ok(crop.height >= 160 && crop.height <= 200, `höjd ${crop.height}`);
  const corner = [crop.rgb[0], crop.rgb[1], crop.rgb[2]];
  assert.ok(corner.every((v) => v > 240), `hörnet är inte vitt: ${corner}`);
  const mid = ((crop.height >> 1) * crop.width + (crop.width >> 1)) * 3;
  assert.ok(crop.rgb[mid + 1] > crop.rgb[mid] + 50, "mitten ska vara grön");
});

test("beskärningen ger upp på en jämn bild utan del (hela bilden används då)", () => {
  const w = 300, h = 300;
  const data = new Uint8Array(w * h * 4).fill(200);
  assert.equal(cropPart({ width: w, height: h, data }), null);
});

test("JPEG avkodas och blir modellens indata 3×224×224", () => {
  const src = photo(120, 160, [40, 60, 80, 100]);
  const encoded = jpeg.encode({ width: src.width, height: src.height, data: src.data }, 90).data;
  const img = decodeJpeg(Buffer.from(encoded).toString("base64"));
  assert.equal(img.width, 120);
  const t = toTensorData({ rgb: Float32Array.from({ length: 10 * 20 * 3 }, () => 255), width: 10, height: 20 });
  assert.equal(t.length, 3 * 224 * 224);
  // Vitt → (1 - mean) / std i varje kanal.
  assert.ok(Math.abs(t[0] - (1 - 0.485) / 0.229) < 1e-4);
});

const fake = {
  dim: 2,
  refs: ["10117303", "10117303", "10106079", "10161209"],
  vecs: Float32Array.from([1, 0, 0.9, 0.1, 0, 1, 0.7, 0.7]),
  parts: {
    10117303: { name: "Äpplen, gröna", type: "foder", sets: "42104, 42368", image: "https://x/parts/10117303.png" },
    10106079: { name: "Morötter", type: "foder", sets: "42368", image: "https://x/parts/10106079.png" },
    10161209: { name: "Ryktborste, svart", type: "hästvård", sets: "42591, 42619", image: "" },
  },
  setNames: { 42368: "Horse Stall" },
};

test("rangordning: bästa referensbilden per del, flera foton slås ihop", () => {
  const top = rankParts([Float32Array.from([0, 1])], fake, 3);
  assert.deepEqual(top.map(([id]) => id), ["10106079", "10161209", "10117303"]);
  // Två foton: varje del får sitt bästa värde från något av dem.
  const both = rankParts([Float32Array.from([1, 0]), Float32Array.from([0, 1])], fake, 2);
  assert.deepEqual(both.map(([id]) => id), ["10117303", "10106079"]);
  const info = partInfo("10117303", fake, 0.8123);
  assert.deepEqual(info.sets, ["42104", "42368"]);
  assert.deepEqual(info.set_names, ["Horse Stall"]);
  assert.equal(info.score, 0.812);
  assert.equal(partInfo("10161209", fake).image.endsWith("/parts/10161209.png"), true);
});

test("sök del: artikelnummer, äldre 6-siffrigt nummer, setnummer och namn", () => {
  const list = { parts: fake.parts, setNames: fake.setNames };
  assert.deepEqual(lookupParts("10106079", list).map((p) => p.part_id), ["10106079"]);
  assert.deepEqual(lookupParts("117303", list).map((p) => p.part_id), ["10117303"]);
  assert.deepEqual(lookupParts("42368", list).map((p) => p.part_id).sort(), ["10106079", "10117303"]);
  assert.deepEqual(lookupParts("ryktborste", list).map((p) => p.part_id), ["10161209"]);
  assert.deepEqual(lookupParts("", list), []);
});

test("annonstext för vald del: nummer, set och din avslutning – aldrig 'egen samling'", () => {
  const { title, description } = partListingText(partInfo("10117303", fake), "Lite repig", "Samfraktar gärna.");
  assert.equal(title, "Schleich reservdel Äpplen, gröna 10117303");
  assert.match(description, /artikelnummer 10117303/);
  assert.match(description, /Ingår i set 42104, 42368\./);
  assert.match(description, /Lite repig/);
  assert.match(description, /\n\nSamfraktar gärna\.$/);
  assert.doesNotMatch(description, /samling/i);
  assert.ok(partListingText({ part_id: "1", name: "x".repeat(200) }).title.length <= 80);
});

const candidates = [partInfo("10117303", fake, 0.85), partInfo("10106079", fake, 0.7)];

test("reservdelsannonsen: kandidater, ingen vald del förrän du väljer", async () => {
  const l = await researchPart({ images: [{ data: "" }], settings: {} }, { match: async () => ({ candidates, cropped: 1 }) });
  assert.equal(l.kind, "part");
  assert.equal(l.part_candidates.length, 2);
  assert.equal(l.title, "Schleich reservdel");
  assert.equal(l.description, "");
  assert.equal(l.article.number, "");
  assert.deepEqual(l.flags, []);
  assert.equal(l.cost.sek, 0);
});

test("reservdelsannonsen med bekräftad del får rubrik och text; ingen beskärning ger en varning", async () => {
  const l = await researchPart(
    { images: [{ data: "" }], confirmed: "10106079", settings: { listing: { closing: "Hej" }, parts: { price: 35 } } },
    { match: async () => ({ candidates, cropped: 0 }) },
  );
  assert.equal(l.title, "Schleich reservdel Morötter 10106079");
  assert.match(l.description, /\n\nHej$/);
  assert.equal(l.price, 35);
  assert.equal(l.flags.length, 1);
});

test("researchListing skickar reservdelar till bildjämförelsen (ingen Lens eller Gemini)", async () => {
  const fail = () => {
    throw new Error("ska inte anropas");
  };
  const l = await researchListing(
    { images: [{ mediaType: "image/jpeg", data: "" }], settings: { capture: "part" } },
    { part: async () => ({ candidates, cropped: 1 }), lens: fail, gemini: fail, tradera: fail, write: fail, defect: fail },
  );
  assert.equal(l.kind, "part");
  assert.equal(l.part_candidates[0].part_id, "10117303");
});
