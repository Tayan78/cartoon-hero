import assert from "node:assert/strict";
import test from "node:test";
import { DEFAULT_SETTINGS, activeDays, budget, inControl, nominal, priceFloor, propose, ruleGroup, startAllowed, stepFor, tbOre, unsoldFeeRisk, nineWithin } from "../lib/pricestep.js";

const DAY = 86400000;
const T0 = Date.parse("2027-01-01T08:00:00Z");
const on = { ...DEFAULT_SETTINGS, rules: { ...DEFAULT_SETTINGS.rules, standard: { ...DEFAULT_SETTINGS.rules.standard, enabled: true } } };
const atDay = (d) => T0 + (d - 1) * DAY + 3600000; // mitt i dag d
const item = (over = {}) => ({
  item_id: "S00001",
  listing: { id: "9001", type: 3, price: 79, ended: false, end: "2027-12-31T00:00:00Z", title: "Schleich häst 13811" },
  exemplar: { status: "i_lager", reserved: false, cost_ore: 1000, cost_source: "fördelad", grp: "standard", title: "Schleich häst 13811" },
  links: 1,
  base: { start_price_kr: 79 },
  periods: [{ start_at: new Date(T0).toISOString(), end_at: null }],
  category: "hastar",
  ...over,
});

test("Prisstege: dag 14, 15, 30, 45, 55 och 61 ger 79, 71, 63, 55, 47 kr och beslut; dag 30 räknas från 79 kr", () => {
  assert.deepEqual([14, 15, 30, 45, 55].map((d) => nominal(79, stepFor(d).pct)), [79, 71, 63, 55, 47]);
  assert.equal(stepFor(61).decision, true);
  assert.equal(nominal(79, stepFor(61).pct), 47);
  // Dag 30 med livepris 71 (efter steg 15): målet räknas från startpriset 79.
  const p = propose(item({ listing: { ...item().listing, price: 71 }, base: { start_price_kr: 79, last_price_kr: 71, last_step: 1 } }), on, atDay(30));
  assert.equal(p.after_kr, 63);
  assert.equal(p.jump, false);
  const d14 = propose(item(), on, atDay(14));
  assert.equal(d14.skip, true);
  assert.equal(d14.reason, "Inget steg än");
  // Hoppar flera steg (dag 45 utan tidigare sänkning): ett förslag, kräver godkännande.
  const j = propose(item(), on, atDay(45));
  assert.equal(j.after_kr, 55);
  assert.equal(j.jump, true);
  const dec = propose(item({ listing: { ...item().listing, price: 47 }, base: { start_price_kr: 79, last_price_kr: 47, last_step: 4 } }), on, atDay(61));
  assert.equal(dec.skip, true);
  assert.match(dec.reason, /beslut/);
});

test("Prisgolv: kontrollfallet 46 kr ger 14,40 kr TB och 47 kr ger 15,30 kr; golvet stoppar 69 kr vid 47 och höjer aldrig 45 kr", () => {
  const c = { cost_ore: 2500 };
  const s = { ...on, pack_ore: 200, min_tb_ore: 1500, fee: { pct: 10, min_ore: 0, max_ore: null } };
  assert.equal(tbOre(46, c, s), 1440);
  assert.equal(tbOre(47, c, s), 1530);
  assert.equal(priceFloor(c, s), 47);
  assert.equal(priceFloor({ cost_ore: 0 }, s), 19); // verifierad kostnad 0 kr är tillåten
  assert.equal(priceFloor({ cost_ore: null }, s), null);
  const p69 = propose(item({ listing: { ...item().listing, price: 69 }, exemplar: { ...item().exemplar, cost_ore: 2500 }, base: { start_price_kr: 69, last_price_kr: 69, last_step: 3 } }), s, atDay(56));
  assert.equal(p69.nominal_kr, 41);
  assert.equal(p69.after_kr, 47);
  assert.equal(p69.limited_by_floor, true);
  const p45 = propose(item({ listing: { ...item().listing, price: 45 }, exemplar: { ...item().exemplar, cost_ore: 2500 }, base: { start_price_kr: 69, last_price_kr: 45, last_step: 3 } }), s, atDay(56));
  assert.equal(p45.skip, true);
  assert.equal(p45.after_kr, 45);
  assert.match(p45.reason, /golvet/i);
});

test("Prisstege: stopp med begriplig orsak och aktiv tid över omstarter", () => {
  const r = (over) => propose(item(over), on, atDay(20)).reason;
  assert.match(r({ exemplar: { ...item().exemplar, sold_elsewhere: "Vinted" } }), /Vinted/);
  assert.match(r({ listing: { ...item().listing, price: 75 } }), /avviker/);
  assert.match(r({ exemplar: { ...item().exemplar, cost_ore: null } }), /Kostnad saknas/);
  assert.match(r({ exemplar: { ...item().exemplar, cost_source: "preliminär" } }), /inte slutlig/);
  assert.match(r({ listing: { ...item().listing, ended: true } }), /avslutats/);
  assert.match(r({ listing: { ...item().listing, type: 1 } }), /Auktion/);
  assert.match(r({ listing: { ...item().listing, type: 4 } }), /Butik/);
  assert.match(r({ links: 2 }), /Paket/);
  assert.match(r({ links: 0 }), /inte kopplad/);
  assert.match(r({ exemplar: { ...item().exemplar, reserved: true } }), /reserverat/);
  assert.match(r({ base: {} }), /Baspris eller historik saknas/);
  assert.match(r({ campaign: { id: 3 } }), /manuell kampanj/);
  assert.match(r({ base: { start_price_kr: 79, paused_at: "x", pause_reason: "återställd" } }), /Pausad/);
  assert.match(propose(item(), DEFAULT_SETTINGS, atDay(20)).reason, /avstängd/);
  // Omstart: två perioder med 3 dagar offline emellan och överlapp räknas en gång.
  const periods = [
    { start_at: new Date(T0).toISOString(), end_at: new Date(T0 + 10 * DAY).toISOString() },
    { start_at: new Date(T0 + 9 * DAY).toISOString(), end_at: new Date(T0 + 12 * DAY).toISOString() },
    { start_at: new Date(T0 + 15 * DAY).toISOString(), end_at: null },
  ];
  assert.equal(activeDays(periods, T0 + 20 * DAY), 18); // 12 + 5 dagar aktiv tid = 17 hela + 1
  assert.equal(activeDays([], T0), null);
});

test("Regelgrupper, jämförelsegrupp och avrundning till 9", () => {
  assert.equal(ruleGroup({ grp: "standard", title: "Schleich föl", category: "hastar" }), "standard");
  assert.equal(ruleGroup({ grp: "standard", title: "Schleich ryttare", category: "hastar" }), "ryttare");
  assert.equal(ruleGroup({ grp: "stall" }), "stall");
  assert.equal(ruleGroup({ grp: "tillbehor" }), "tillbehor");
  assert.equal(ruleGroup({ grp: "premium" }), "samlar");
  assert.equal(ruleGroup({ title: "Schleich reservdel" }), "reservdelar");
  assert.equal(inControl("S1", "standard"), inControl("S1", "standard"));
  const n = Array.from({ length: 2000 }, (_, i) => inControl(`S${i}`, "standard", 10)).filter(Boolean).length;
  assert.ok(n > 140 && n < 260, `ungefär 10 %: ${n}`);
  assert.equal(nineWithin(63, 71), 69);
  assert.equal(nineWithin(63, 69), 63);
});

test("Annonsbudget: gränserna 399/400, 449/450, 499/500 och 347 + 42 ger 111 disponibla", () => {
  assert.equal(budget({ used: 347, planned: 42 }).available, 111);
  assert.equal(budget({ used: 399 }).level, "normal");
  assert.equal(budget({ used: 400 }).level, "warn");
  assert.equal(budget({ used: 449 }).level, "warn");
  assert.equal(budget({ used: 450 }).level, "block_restart");
  assert.equal(budget({ used: 499 }).level, "block_restart");
  assert.equal(budget({ used: 500 }).level, "block_all");
  assert.equal(budget({ used: 510 }).exceeded, 10);
  assert.equal(startAllowed("ny", 499), true);
  assert.equal(startAllowed("omstart", 449), true);
  assert.equal(startAllowed("omstart", 450), false);
  assert.equal(startAllowed("ny", 500), false);
});

test("Osåltavgift: sålda perioder över gränsen kostar inget, osålda från nummer 501 är risk", () => {
  const ps = Array.from({ length: 503 }, (_, i) => ({ start_at: new Date(T0 + i * 1000).toISOString(), ended: i >= 500, sold: i === 500 }));
  const r = unsoldFeeRisk(ps);
  assert.equal(r.over, 3);
  assert.equal(r.unsold, 2);
  assert.equal(r.risk_ore, 2000);
});
