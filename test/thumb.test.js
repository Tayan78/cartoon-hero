import { test } from "node:test";
import assert from "node:assert/strict";
import jpeg from "jpeg-js";
import { GET, IMAGE_BASE, shrink } from "../api/thumb.js";
import { thumbUrl } from "../public/thumb.js";

const URL_ = `${IMAGE_BASE}/ads/G1/1.jpg`;
const photo = (w, h) => jpeg.encode({ width: w, height: h, data: new Uint8Array(w * h * 4).fill(200) }, 80).data;
const get = async (path, res) => {
  const real = globalThis.fetch;
  const asked = [];
  globalThis.fetch = async (u) => (asked.push(String(u)), res());
  try {
    return { res: await GET(new Request(new URL(path, "https://app.test"))), asked };
  } finally {
    globalThis.fetch = real;
  }
};

test("miniatyren: stort foto blir litet, med cache, och hämtas från den egna bildlagringen", async () => {
  const { res, asked } = await get(thumbUrl(URL_), () => new Response(photo(1500, 1125)));
  assert.equal(res.status, 200);
  assert.deepEqual(asked, [URL_]);
  assert.match(res.headers.get("cache-control"), /s-maxage/);
  const img = jpeg.decode(new Uint8Array(await res.arrayBuffer()));
  assert.deepEqual([img.width, img.height], [160, 120]);
});

test("miniatyren: andra adresser, mappar och bredder nekas utan hämtning", async () => {
  for (const q of ["src=https://annan.se/a.jpg", "src=ads/../hemligt/1.jpg", "src=inv/receipts/1.jpg", "src=ads/G1/1.png", "src=ads/G1/1.jpg&w=5000"]) {
    const { res, asked } = await get(`/api/thumb?${q}`, () => new Response(""));
    assert.equal(res.status, 400, q);
    assert.equal(asked.length, 0, q);
  }
});

test("miniatyren: saknad eller oläsbar bild ger fel som inte cachas", async () => {
  const missing = await get(thumbUrl(URL_), () => new Response("", { status: 404 }));
  assert.equal(missing.res.status, 404);
  const broken = await get(thumbUrl(URL_), () => new Response("inte en bild"));
  assert.equal(broken.res.status, 415);
  assert.equal(broken.res.headers.get("cache-control"), "no-store");
});

test("förminskningen räknar medelvärde och förstorar aldrig", () => {
  const two = { width: 2, height: 1, data: [0, 0, 0, 255, 100, 200, 50, 255] };
  assert.deepEqual([...shrink(two, 1).data], [50, 100, 25, 255]);
  assert.equal(shrink(two, 160).width, 2);
  assert.equal(thumbUrl("https://img.tradera.net/x.jpg"), "https://img.tradera.net/x.jpg");
  assert.equal(thumbUrl(null), null);
});
