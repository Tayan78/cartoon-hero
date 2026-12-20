// Prisstegen: ren beräkning utan nätverk eller databas. Samma funktioner används i
// simulering, godkännande i grupp och automatisk körning, på servern och i testerna.
//
// Belopp räknas i ören. Priser på Tradera är hela kronor.
//
// Huvudregel: endast prisändring på den befintliga fastprisannonsen (typ 3).
// Ingenting här avslutar, publicerar eller startar om en annons.

export const DAY = 86400000;
export const TZ = "Europe/Stockholm";

// Stegen räknas från sparat startpris, aldrig från aktuellt pris.
export const DEFAULT_STEPS = [
  { from: 1, pct: 0 },
  { from: 15, pct: 10 },
  { from: 30, pct: 20 },
  { from: 45, pct: 30 },
  { from: 55, pct: 40 },
];
export const DECISION_DAY = 61; // från dag 61: ingen ytterligare sänkning, beslut om nästa steg

// Produktgrupper och startregler. Bara "standard" kan bli automatisk, och även den är
// avstängd tills Mattias slår på den.
export const RULE_GROUPS = {
  standard: { label: "Standardhästar, föl och enklare djur", mode: "auto", enabled: false, max_pct: 40, steps: DEFAULT_STEPS },
  tillbehor: { label: "Tillbehör", mode: "auto", enabled: false, max_pct: 40, steps: DEFAULT_STEPS },
  ryttare: { label: "Ryttare och fjordingar", mode: "manual", enabled: false, max_pct: 20, steps: [{ from: 1, pct: 0 }, { from: 30, pct: 20 }], note: "Prioriteras på Vinted, hanteras manuellt" },
  stall: { label: "Stall och fordon", mode: "manual", enabled: false, max_pct: 25, steps: [{ from: 1, pct: 0 }, { from: 30, pct: 25 }], note: "Bedöms manuellt, riktvärde dag 30 och max 25 %" },
  samlar: { label: "Samlarobjekt (premium)", mode: "manual", enabled: false, max_pct: 0, steps: [{ from: 1, pct: 0 }], note: "Hanteras manuellt" },
  reservdelar: { label: "Reservdelar och partier", mode: "paket", enabled: false, max_pct: 0, steps: [{ from: 1, pct: 0 }], note: "Går till paketbedömning" },
  ovrigt: { label: "Övrigt", mode: "manual", enabled: false, max_pct: 0, steps: [{ from: 1, pct: 0 }], note: "Osäker grupp, hanteras manuellt" },
};

// Standardinställningar. Avgiftsmodellen är privatpersonens provision på Tradera (10 %).
// Minimiavgift och tak för privatpersoner är inte verifierade och står därför på 0/ingen.
export const DEFAULT_SETTINGS = {
  mode: "sim", // sim / approve / auto
  paused: true,
  verified: { quota_neutral_price_change: false, external_starts: false },
  min_tb_ore: 1500,
  pack_ore: 200,
  ship_net_ore: 0,
  other_ore: 0,
  fee: { pct: 10, min_ore: 0, max_ore: null },
  round_nine: false,
  control_pct: 10, // jämförelsegrupp: andel av behöriga exemplar som följer ordinarie pris
  control_on: false,
  budget: { limit: 500, warn: 400, block_restart: 450, plan: { nya: 300, omstarter: 100, paket: 50, reserv: 50 } },
  rules: RULE_GROUPS,
  rule_version: 1,
};

const kr = (ore) => Math.round(ore / 100);

// Vilken regelgrupp ett exemplar hör till: lagrets grupp först, sedan rubriken.
export function ruleGroup({ grp = null, title = "", category = null } = {}) {
  const t = String(title).toLowerCase();
  if (grp === "stall" || grp === "fordon") return "stall";
  if (/ryttare|ryttarinna|fjording/.test(t)) return "ryttare";
  if (category === "reservdelar" || category === "partier" || /reservdel|paket|parti\b/.test(t)) return "reservdelar";
  if (grp === "tillbehor" || category === "tillbehor" || category === "sadlar") return "tillbehor";
  if (grp === "premium") return "samlar";
  if (grp === "standard" && (category == null || ["hastar", "djur"].includes(category))) return "standard";
  return "ovrigt";
}

// Aktiva dagar: unionen av verifierade annonsperioder för samma exemplar på Tradera
// (överlapp räknas en gång, tid offline räknas inte). Dag 1 börjar vid aktivering:
// genomförda 24-timmarsperioder plus ett.
export function activeDays(periods, now = Date.now()) {
  const spans = (periods ?? [])
    .map((p) => [Date.parse(p.start_at), p.end_at ? Math.min(Date.parse(p.end_at), now) : now])
    .filter(([a, b]) => Number.isFinite(a) && Number.isFinite(b) && b > a)
    .sort((x, y) => x[0] - y[0]);
  if (!spans.length) return null;
  let ms = 0;
  let [cs, ce] = spans[0];
  for (const [a, b] of spans.slice(1)) {
    if (a <= ce) ce = Math.max(ce, b);
    else {
      ms += ce - cs;
      [cs, ce] = [a, b];
    }
  }
  ms += ce - cs;
  return Math.floor(ms / DAY) + 1;
}

// Steget för ett antal aktiva dagar. index = stegets plats i listan.
export function stepFor(days, steps = DEFAULT_STEPS, maxPct = 40) {
  if (days == null) return null;
  if (days >= DECISION_DAY) {
    const last = steps.length - 1;
    return { index: last, pct: Math.min(steps[last].pct, maxPct), decision: true };
  }
  let index = 0;
  for (let i = 0; i < steps.length; i++) if (days >= steps[i].from) index = i;
  return { index, pct: Math.min(steps[index].pct, maxPct), decision: false };
}

// Nominellt pris i steget: startpris × (100 − rabatt) / 100, nedåt till hel krona.
export const nominal = (startKr, pct) => Math.floor((startKr * (100 - pct)) / 100);

// Traderas provision i ören på ett pris i kronor: procent, minimiavgift och tak,
// avrundat till hela ören.
export function traderaFee(priceKr, fee = DEFAULT_SETTINGS.fee) {
  let f = Math.round(priceKr * 100 * (Number(fee.pct) || 0) / 100);
  if (fee.min_ore) f = Math.max(f, fee.min_ore);
  if (fee.max_ore != null) f = Math.min(f, fee.max_ore);
  return f;
}

// Beräknat TB = varupris − provision − fördelad varukostnad − emballage − säljarens
// nettofrakt − övriga direkta kostnader. null när kostnaden är okänd.
export function tbOre(priceKr, c, s = DEFAULT_SETTINGS) {
  if (c.cost_ore == null) return null;
  return priceKr * 100 - traderaFee(priceKr, s.fee) - c.cost_ore - (s.pack_ore ?? 0) - (s.ship_net_ore ?? 0) - (c.other_ore ?? s.other_ore ?? 0);
}

// Prisgolv: lägsta hela krona som ger minst valt minimi-TB och når ett eventuellt
// manuellt golv. null när kostnaden är okänd.
export function priceFloor(c, s = DEFAULT_SETTINGS, ceilingKr = 100000) {
  if (c.cost_ore == null) return null;
  const manual = c.manual_floor_kr ?? 0;
  // Grov start nedanför: priset måste minst täcka kostnaderna.
  let p = Math.max(1, manual, Math.floor((c.cost_ore + (s.pack_ore ?? 0) + (s.ship_net_ore ?? 0) + (s.min_tb_ore ?? 0)) / 100) - 1);
  while (p <= ceilingKr && tbOre(p, c, s) < (s.min_tb_ore ?? 0)) p++;
  return p > ceilingKr ? null : Math.max(p, manual);
}

// Valfri avrundning till pris som slutar på 9: högsta …9 som ryms mellan målpriset
// (inklusive golv) och aktuellt pris. Annars målpriset.
export function nineWithin(targetKr, currentKr) {
  for (let p = currentKr - 1; p >= targetKr; p--) if (p % 10 === 9) return p;
  return targetKr;
}

// Jämförelsegrupp: stabil slumpning per exemplar inom produktgrupp.
export function inControl(itemId, group, pct = 10) {
  let h = 2166136261;
  for (const ch of `${group}:${itemId}`) h = Math.imul(h ^ ch.charCodeAt(0), 16777619) >>> 0;
  return h % 100 < pct;
}

// Förslag för ett exemplar. Returnerar { skip, reason } eller ett förslag.
// x = {
//   item_id, listing: { id, type, price, ended, end, bids }, live,         Tradera nu
//   exemplar: { status, reserved, cost_ore, cost_source, grp, title, sold_elsewhere },
//   links: antal exemplar i annonsen, base: { start_price_kr, last_price_kr, last_step, paused_at, pause_reason },
//   periods: [{ start_at, end_at }], campaign: aktiv manuell kampanj, category
// }
export function propose(x, s = DEFAULT_SETTINGS, now = Date.now()) {
  const skip = (reason, extra = {}) => ({ item_id: x.item_id, listing_id: x.listing?.id ?? null, skip: true, reason, ...extra });
  const l = x.listing;
  const e = x.exemplar;
  const group = ruleGroup({ grp: e?.grp, title: e?.title ?? l?.title, category: x.category });
  const rule = { ...RULE_GROUPS[group], ...(s.rules?.[group] ?? {}) };
  const base = x.base ?? {};
  const days = activeDays(x.periods, now);
  const ctx = { group, days };
  if (!l) return skip("Ingen aktiv Tradera-annons", ctx);
  if (l.ended || (l.end && Date.parse(l.end) <= now)) return skip("Annonsen har avslutats – läggs för bedömning, prisjobbet stoppas", ctx);
  if (l.type !== 3) return skip(l.type === 1 ? "Auktion – ingår inte" : l.type === 4 ? "Butiksannons – ingår inte" : "Annonstypen ingår inte", ctx);
  if (x.links == null || x.links === 0) return skip("Annonsen är inte kopplad till något lagerexemplar", ctx);
  if (x.links > 1) return skip("Paket med flera exemplar – ingår inte", ctx);
  if (!e) return skip("Exemplaret hittades inte i lagret", ctx);
  if (e.sold_elsewhere) return skip(`Såld i en annan kanal (${e.sold_elsewhere})`, ctx);
  if (e.reserved) return skip("Exemplaret är reserverat för en order", ctx);
  if (e.status !== "i_lager") return skip(`Exemplaret är inte tillgängligt (${e.status})`, ctx);
  if (rule.mode === "manual") return skip(`${rule.label}: ${rule.note ?? "hanteras manuellt"}`, ctx);
  if (rule.mode === "paket") return skip(`${rule.label}: paketbedömning`, { ...ctx, paket: true });
  if (!rule.enabled) return skip(`Regeln för ${rule.label.toLowerCase()} är avstängd`, ctx);
  if (s.control_on && inControl(x.item_id, group, s.control_pct)) return skip("Jämförelsegrupp – följer ordinarie pris", { ...ctx, control: true });
  if (base.paused_at) return skip(`Pausad: ${base.pause_reason || "pausad för exemplaret"}`, { ...ctx, paused: true });
  if (x.campaign) return skip("Aktiv manuell kampanj – lämnas i fred", ctx);
  if (e.cost_ore == null) return skip("Kostnad saknas", { ...ctx, missing_cost: true });
  if (e.cost_source && e.cost_source !== "fördelad") return skip("Kostnaden är inte slutlig", { ...ctx, missing_cost: true });
  if (!base.start_price_kr) return skip("Baspris eller historik saknas", { ...ctx, missing_base: true });
  if (days == null) return skip("Baspris eller historik saknas (ingen verifierad annonsperiod)", { ...ctx, missing_base: true });
  const current = x.live?.price ?? l.price;
  // Manuellt ändrat pris: livepriset avviker från senast bekräftade pris (eller startpriset).
  const expected = base.last_price_kr ?? base.start_price_kr;
  if (current !== expected) return skip(`Livepriset ${current} kr avviker från senast kända ${expected} kr – kräver aktiv återupptagning`, { ...ctx, deviating: true });
  const step = stepFor(days, rule.steps, rule.max_pct);
  const c = { cost_ore: e.cost_ore, other_ore: e.other_ore, manual_floor_kr: base.manual_floor_kr };
  const floor = priceFloor(c, s);
  const nominalKr = nominal(base.start_price_kr, step.pct);
  let target = Math.max(nominalKr, floor ?? 0);
  const out = { item_id: x.item_id, listing_id: l.id, title: e.title ?? l.title, ...ctx, step: step.index, pct: step.pct, decision: step.decision, start_kr: base.start_price_kr, before_kr: current, nominal_kr: nominalKr, floor_kr: floor };
  if (target >= current) {
    const reason = step.pct === 0 ? "Inget steg än" : floor != null && floor >= current ? "Prisgolvet nås – ingen sänkning" : step.decision ? "Sista steget nått – beslut om nästa steg" : "Redan på stegets pris";
    return { ...out, skip: true, reason, at_floor: floor != null && floor >= current, after_kr: current, tb_ore: tbOre(current, c, s) };
  }
  if (s.round_nine) target = nineWithin(target, current);
  const lastStep = base.last_step ?? 0;
  return {
    ...out,
    after_kr: target,
    actual_pct: Math.round(((base.start_price_kr - target) / base.start_price_kr) * 1000) / 10,
    tb_ore: tbOre(target, c, s),
    limited_by_floor: floor != null && target === floor && floor > nominalKr,
    // Flera steg sedan senaste körning: ett förslag för aktuell nivå, kräver godkännande.
    jump: step.index - lastStep > 1,
    reason: step.decision ? "Sista steget – därefter beslut" : `Dag ${days}: steg ${step.pct} %`,
  };
}

// ---------- annonsbudget ----------
const sthlmMonth = (iso) => new Date(iso).toLocaleDateString("sv-SE", { timeZone: TZ, year: "numeric", month: "2-digit" });
export const monthOf = (iso) => sthlmMonth(iso).slice(0, 7);

// used = bekräftade starter i månaden, planned = unika återstående planerade/reserverade.
export function budget({ used = 0, planned = 0, exceeded = 0, verified = false, synced_at = null } = {}, b = DEFAULT_SETTINGS.budget) {
  const total = used + planned;
  const level = total >= b.limit ? "block_all" : total >= b.block_restart ? "block_restart" : total >= b.warn ? "warn" : "normal";
  return {
    limit: b.limit,
    used,
    planned,
    available: Math.max(0, b.limit - used - planned),
    exceeded: Math.max(exceeded, used - b.limit, 0),
    level,
    label: { normal: "Normal drift", warn: "Varning: nära gränsen", block_restart: "Automatiska omstarter spärrade", block_all: "Alla automatiska starter spärrade" }[level],
    verified,
    synced_at,
    plan: b.plan,
  };
}

// Får en automatisk start av ett visst slag göras vid denna förbrukning (inklusive reserverade)?
export function startAllowed(kind, total, b = DEFAULT_SETTINGS.budget) {
  if (total >= b.limit) return false;
  if (kind === "omstart" && total >= b.block_restart) return false;
  return true;
}

// Osåltavgift: osålda perioder från nummer 501 i startmånaden. Risk, inte bokförd kostnad.
// Privatperson: 3–10 kr per osåld annons beroende på kategori (Traderas hjälpcenter).
export function unsoldFeeRisk(periods, { limit = 500, fee_ore = 1000 } = {}) {
  const sorted = [...periods].sort((a, b) => Date.parse(a.start_at) - Date.parse(b.start_at));
  const over = sorted.slice(limit);
  const unsold = over.filter((p) => p.ended && !p.sold);
  const open = over.filter((p) => !p.ended);
  return { over: over.length, unsold: unsold.length, open: open.length, risk_ore: unsold.length * fee_ore, max_ore: (unsold.length + open.length) * fee_ore };
}

export const fmtKr = (ore) => `${(ore / 100).toLocaleString("sv-SE", { minimumFractionDigits: ore % 100 ? 2 : 0, maximumFractionDigits: 2 })} kr`;
export { kr as oreToKr };
