// Skärmdumpar i Snabbvärdera: hitta fotot, och låt allt annat vara. Alla bilder ritas här.
import { test } from "node:test";
import assert from "node:assert/strict";
import { SHOT_WIDTH, findPhoto } from "../public/shotcrop.js";

const W = SHOT_WIDTH;
const LIGHT = { bg: [255, 255, 255], fg: [30, 30, 30] };
const DARK = { bg: [24, 25, 26], fg: [228, 230, 235] };
const BLACK = { bg: [0, 0, 0], fg: [240, 240, 240] };

// Slumpen är låst, så att testet alltid ser samma bilder.
function random(seed) {
  let s = seed;
  return () => ((s = (s * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
}
function screen(height, { bg }) {
  const data = new Uint8ClampedArray(W * height * 4);
  for (let i = 0; i < W * height; i++) data.set([...bg, 255], i * 4);
  return { data, width: W, height };
}
function fill(im, x0, y0, x1, y1, color) {
  for (let y = Math.max(0, y0); y < Math.min(im.height, y1); y++) for (let x = Math.max(0, x0); x < Math.min(W, x1); x++) im.data.set(typeof color === "function" ? color(x, y) : color, (y * W + x) * 4);
}
// Ett foto: bord med brus och färgade figurer.
function photo(im, x0, y0, x1, y1, seed = 1, base = [150, 110, 80]) {
  const r = random(seed);
  fill(im, x0, y0, x1, y1, () => { const n = (r() - 0.5) * 70; return base.map((c) => c + n); });
  for (let i = 0; i < 9; i++) {
    const [cx, cy, s] = [x0 + r() * (x1 - x0), y0 + r() * (y1 - y0), 6 + r() * (x1 - x0) * 0.1];
    const c = [r() * 255, r() * 255, r() * 255];
    for (let y = Math.max(y0, cy - s | 0); y < Math.min(y1, cy + s); y++) for (let x = Math.max(x0, cx - s | 0); x < Math.min(x1, cx + s); x++) if ((x - cx) ** 2 + (y - cy) ** 2 < s * s) im.data.set(c.map((v) => v + (r() - 0.5) * 40), (y * W + x) * 4);
  }
}
// Text: korta streck med luft emellan.
function text(im, x, y, width, { fg }, size = 10) {
  for (let i = 0; i < width; i += 7) fill(im, x + i, y, x + i + 4, y + size, fg);
}
function page(im, y, theme) {
  text(im, 16, y + 14, 150, theme, 16);
  text(im, 16, y + 42, 60, theme, 14);
  fill(im, 16, y + 70, W - 16, y + 108, [8, 102, 255]);
  for (let i = 0; i < 3; i++) text(im, 16, y + 124 + i * 20, 300, theme);
}
const status = (im, theme) => (text(im, 28, 15, 40, theme), fill(im, W - 50, 16, W - 28, 26, theme.fg));

function assertBox(im, want, what) {
  const { kind, box, reason } = findPhoto(im);
  assert.equal(kind, "skarmdump", `${what}: ${reason}`);
  const got = [box.x0 * W, box.y0 * im.height, box.x1 * W, box.y1 * im.height];
  got.forEach((v, i) => assert.ok(Math.abs(v - want[i]) <= 3, `${what}: ${got.map(Math.round)} i stället för ${want}`));
}
const assertWhole = (im, kind, what) => assert.deepEqual([findPhoto(im).kind, findPhoto(im).box], [kind, null], what);

test("Ljust och mörkt läge: rubrikrad, pris, knappar och text följer inte med", () => {
  for (const [name, theme] of Object.entries({ LIGHT, DARK, BLACK })) {
    const im = screen(780, theme);
    status(im, theme);
    text(im, 46, 58, 110, theme, 16);
    photo(im, 0, 92, W, 400);
    page(im, 400, theme);
    assertBox(im, [0, 92, W, 400], name);
  }
});

test("Miniatyrer under fotot, direkt intill eller längre ner, följer inte med", () => {
  for (const [name, theme] of Object.entries({ LIGHT, DARK })) {
    const im = screen(780, theme);
    status(im, theme);
    photo(im, 40, 90, 320, 420);
    for (let i = 0; i < 4; i++) photo(im, 10 + i * 82, 427, 84 + i * 82, 501, i + 5);
    page(im, 501, theme);
    for (let i = 0; i < 2; i++) photo(im, i * 184, 690, i * 184 + 176, 780, i + 9);
    assertBox(im, [40, 90, 320, 420], name);
  }
});

test("Helskärmsvisning: svarta marginaler runt fotot tas bort", () => {
  const im = screen(780, BLACK);
  status(im, BLACK);
  photo(im, 0, 255, W, 525);
  text(im, 160, 730, 40, BLACK);
  assertBox(im, [0, 255, W, 525], "liggande");
});

test("Fotot når skärmens överkant, bakom klockan", () => {
  const im = screen(780, LIGHT);
  photo(im, 0, 0, W, 430);
  text(im, 28, 15, 40, BLACK);
  page(im, 430, LIGHT);
  assertBox(im, [0, 0, W, 430], "kant i kant");
});

test("Ett mörkt foto på svart bakgrund beskärs hellre inte än fel", () => {
  const im = screen(780, BLACK);
  status(im, BLACK);
  photo(im, 0, 200, W, 560, 3, [45, 30, 50]);
  const r = findPhoto(im);
  if (r.box) assertBox(im, [0, 200, W, 560], "mörkt");
  else assert.equal(r.kind, "osaker");
});

test("Vanliga foton rörs inte, inte ens höga eller med enfärgad bakgrund", () => {
  const wide = screen(270, LIGHT);
  photo(wide, 0, 0, W, 270);
  assertWhole(wide, "foto", "liggande");
  const tall = screen(780, LIGHT);
  photo(tall, 0, 0, W, 780);
  assertWhole(tall, "foto", "högt");
  // Skärmdumpens innehåll men i vanlig bildform: ingen telefonskärm.
  const square = screen(480, LIGHT);
  photo(square, 0, 100, W, 400);
  assertWhole(square, "foto", "vit ram");
  // Studiobakgrund som sakta tonar över i ett golv: ingen tvär kant.
  const studio = screen(640, LIGHT);
  const r = random(4);
  fill(studio, 0, 0, W, 640, (x, y) => { const v = 150 + Math.max(0, y - 130) * 0.2 + (y > 130 ? (r() - 0.5) * 6 : 0); return [v, v, v]; });
  photo(studio, 120, 300, 240, 480, 6);
  assert.equal(findPhoto(studio).box, null, "studio");
});

test("Osäkra fall behåller originalet: sökresultat, chatt och för litet foto", () => {
  const grid = screen(780, LIGHT);
  status(grid, LIGHT);
  for (let i = 0; i < 6; i++) photo(grid, (i % 2) * 184, 90 + (i >> 1) * 225, (i % 2) * 184 + 176, 266 + (i >> 1) * 225, i + 1);
  assertWhole(grid, "osaker", "rutnät");
  const two = screen(780, LIGHT);
  photo(two, 0, 60, W, 350, 1);
  photo(two, 0, 400, W, 690, 2);
  assertWhole(two, "osaker", "två lika stora");
  const chat = screen(780, DARK);
  for (let i = 0; i < 12; i++) fill(chat, i % 2 ? 16 : 110, 90 + i * 50, i % 2 ? 250 : 344, 128 + i * 50, [0, 120, 255]);
  assertWhole(chat, "osaker", "chatt");
  const small = screen(780, LIGHT);
  photo(small, 120, 100, 240, 220);
  assertWhole(small, "osaker", "litet");
});
