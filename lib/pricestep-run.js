// Prisstegen mot Tradera: simulering, godkännande i grupp, automatisk körning, avstämning
// av osäkra utfall och ångra. Beräkningen är alltid lib/pricestep.js (propose).
//
// Skrivningar till Tradera görs bara som prisändring på befintlig fastprisannons
// (PUT /v4/listings/items/{id}/price med binPrice). Inget här avslutar, publicerar eller
// startar om en annons. I simuleringsläget (standard) görs inga skrivningar alls.
import { MAX_PER_CALL, normalizeItem, onCampaign, userAuth } from "./campaign.js";
import { dbCampaigns, dbOwn, dbPricestep } from "./db.js";
import { categorize, modelFromTitle } from "./ownclass.js";
import { propose } from "./pricestep.js";
import { call as traderaCall } from "./traderauser.js";

const pick = (o, k) => o?.[k] ?? o?.[k[0].toUpperCase() + k.slice(1)];

const defaults = (deps = {}) => ({
  own: deps.own ?? dbOwn,
  campaignsDb: deps.campaignsDb ?? dbCampaigns,
  ps: deps.ps ?? dbPricestep,
  fetchImpl: deps.fetchImpl ?? fetch,
  now: deps.now ?? Date.now(),
});

// Bygger förslag för en lista med Tradera-annonser (normaliserade).
async function proposalsFor(items, d, settings) {
  const ctx = (await d.ps({ op: "context", listing_ids: items.map((i) => i.id) })).listings ?? {};
  const changes = new Map(((await d.campaignsDb({ op: "last_changes" }).catch(() => ({}))).changes ?? []).map((c) => [String(c.item_id), c]));
  return items.map((l) => {
    const c = ctx[l.id] ?? { links: 0 };
    const campaign = onCampaign(l, changes.get(l.id)) ? changes.get(l.id) : null;
    return propose(
      { item_id: c.item_id, listing: { id: l.id, type: l.type, price: l.price, ended: l.ended, end: l.end, title: l.title }, exemplar: c.exemplar, links: c.links, base: c.base, periods: c.periods, campaign, category: categorize({ title: l.title, model: modelFromTitle(l.title) }) },
      settings,
      d.now,
    );
  });
}

const summarize = (rows) => {
  const s = { total: rows.length, proposals: 0, skipped: 0, jumps: 0, decisions: 0, at_floor: 0, missing_cost: 0, missing_base: 0, lowered_kr: 0, reasons: {} };
  for (const r of rows) {
    if (r.skip) {
      s.skipped++;
      s.reasons[r.reason] = (s.reasons[r.reason] ?? 0) + 1;
    } else {
      s.proposals++;
      s.lowered_kr += r.before_kr - r.after_kr;
    }
    if (r.jump) s.jumps++;
    if (r.decision) s.decisions++;
    if (r.at_floor || r.limited_by_floor) s.at_floor++;
    if (r.missing_cost) s.missing_cost++;
    if (r.missing_base) s.missing_base++;
  }
  return s;
};

// Simulering (och första steget i de andra lägena): hämtar aktiva annonser, registrerar
// annonsperioder, räknar förslag och sparar dem. Inga skrivningar till Tradera.
export async function simulate(deps = {}, mode = "sim") {
  const d = defaults(deps);
  const { settings } = await d.ps({ op: "settings_get" });
  const auth = await userAuth(d.own);
  const raw = await traderaCall("/v4/listings/seller-items?filterActive=1", { user: auth }, d.fetchImpl);
  const items = (Array.isArray(raw) ? raw : []).map((it) => normalizeItem(it, d.now)).filter((i) => !i.ended);
  await d.ps({ op: "observe", listings: items.map((i) => ({ id: i.id, start: i.start, end: i.end, type: i.type, price: i.price, source: "tradera_aktiv" })) });
  const rows = await proposalsFor(items, d, settings);
  const summary = summarize(rows);
  const { run_id } = await d.ps({ op: "run_save", mode, rows, summary });
  return { run_id, mode, summary, writes: 0 };
}

const writesAllowed = (s) => (s.mode === "approve" || s.mode === "auto") && !s.paused;

// Skriver godkända förslag (högst MAX_PER_CALL per anrop). Varje rad: lås per exemplar och
// steg, färsk kopia från Tradera, samma beräkning igen; bara om förslaget är oförändrat
// skickas prisändringen. Genomfört först efter bekräftelse.
export async function applyChanges(changeIds, deps = {}) {
  const d = defaults(deps);
  const { settings } = await d.ps({ op: "settings_get" });
  if (!writesAllowed(settings)) throw new Error(settings.mode === "sim" ? "Simuleringsläge – inga priser ändras på Tradera." : "Prisstegen är pausade – inga priser ändras.");
  const ids = [...new Set((changeIds ?? []).map(Number).filter(Boolean))].slice(0, MAX_PER_CALL);
  if (!ids.length) throw new Error("Inga förslag valda.");
  const auth = await userAuth(d.own);
  const results = [];
  for (const id of ids) {
    const lk = await d.ps({ op: "lock", change_id: id });
    if (!lk.locked) {
      results.push({ change_id: id, status: "avbruten", reason: lk.reason === "lås" ? "Steget är redan sänkt eller under sändning" : `Kan inte skickas (${lk.reason})` });
      continue;
    }
    const c = lk.change;
    try {
      const live = normalizeItem(await traderaCall(`/v4/listings/items/${c.listing_id}`, { user: auth }, d.fetchImpl), d.now);
      const [p] = await proposalsFor([live], d, settings);
      const want = c.after_ore / 100;
      if (p.skip || p.after_kr !== want || p.step !== c.step) {
        const reason = p.skip ? `Förutsättningarna har ändrats: ${p.reason}` : `Förslaget har ändrats (${p.after_kr} kr i stället för ${want} kr) – räknas om till nästa granskning`;
        await d.ps({ op: "settle", change_id: id, outcome: "aborted", reason });
        results.push({ change_id: id, status: "avbruten", reason });
        continue;
      }
      let res;
      try {
        res = await traderaCall(`/v4/listings/items/${c.listing_id}/price`, { method: "PUT", user: auth, body: { binPrice: want } }, d.fetchImpl);
      } catch (err) {
        // Timeout eller nätfel: utfallet är okänt. Låset behålls tills det stämts av.
        if (!err.status || err.status >= 500) {
          await d.ps({ op: "settle", change_id: id, outcome: "uncertain", reason: `Okänt utfall (${err.message}) – stäms av före nytt försök` });
          results.push({ change_id: id, status: "osäker", reason: err.message });
          continue;
        }
        throw err;
      }
      if (res && pick(res, "isSuccessful") === false) throw new Error((pick(res, "validationErrors") ?? []).map((e) => pick(e, "errorMessage") ?? e).join("; ") || "Tradera godtog inte priset");
      await d.ps({ op: "settle", change_id: id, outcome: "ok" });
      results.push({ change_id: id, status: "bekräftad", before_kr: c.before_ore / 100, after_kr: want });
    } catch (err) {
      await d.ps({ op: "settle", change_id: id, outcome: "failed", reason: err.message });
      results.push({ change_id: id, status: "fel", reason: err.message });
    }
  }
  return { results, writes: results.filter((r) => r.status === "bekräftad").length };
}

// Avstämning av osäkra utfall: läser priset hos Tradera innan något skickas igen.
export async function reconcile(deps = {}) {
  const d = defaults(deps);
  const { rows } = await d.ps({ op: "uncertain" });
  const uncertain = (rows ?? []).slice(0, MAX_PER_CALL);
  if (!uncertain.length) return { checked: 0 };
  const auth = await userAuth(d.own);
  const out = [];
  for (const c of uncertain) {
    const live = normalizeItem(await traderaCall(`/v4/listings/items/${c.listing_id}`, { user: auth }, d.fetchImpl), d.now);
    const ok = live.price === c.after_ore / 100;
    await d.ps({ op: "settle", change_id: c.id, outcome: ok ? "ok" : "failed", reason: ok ? "Bekräftad vid avstämning" : `Avstämt: priset är ${live.price} kr – ändringen gick inte igenom` });
    out.push({ change_id: c.id, status: ok ? "bekräftad" : "fel" });
  }
  return { checked: out.length, results: out };
}

// Ångra en bekräftad sänkning: bara om annonsen är aktiv och priset fortfarande är det
// prisjobbet satte. Regeln pausas sedan för exemplaret.
export async function undoChange(changeId, deps = {}) {
  const d = defaults(deps);
  const { settings } = await d.ps({ op: "settings_get" });
  if (!writesAllowed(settings)) throw new Error("Simuleringsläge – inga priser ändras på Tradera.");
  const { change: c } = await d.ps({ op: "change", change_id: Number(changeId) });
  if (!c || c.status !== "bekräftad") throw new Error("Ingen bekräftad ändring att ångra");
  const auth = await userAuth(d.own);
  const live = normalizeItem(await traderaCall(`/v4/listings/items/${c.listing_id}`, { user: auth }, d.fetchImpl), d.now);
  if (live.ended) return { status: "rördes inte", reason: "Annonsen är inte längre aktiv" };
  if (live.price !== c.after_ore / 100) return { status: "rördes inte", reason: `Priset har ändrats sedan (${live.price} kr) – rördes inte` };
  await traderaCall(`/v4/listings/items/${c.listing_id}/price`, { method: "PUT", user: auth, body: { binPrice: c.before_ore / 100 } }, d.fetchImpl);
  await d.ps({ op: "undone", change_id: c.id });
  return { status: "ångrad", price_kr: c.before_ore / 100 };
}

// Daglig körning. Simulerar alltid. I automatiskt läge (aktiverat, verifierat och inte pausat)
// skrivs därefter enbart förslag från aktiverade regler som inte hoppar över steg och inte
// kräver beslut. Allt annat väntar på godkännande i appen.
export async function dailyRun(deps = {}) {
  const d = defaults(deps);
  const { settings } = await d.ps({ op: "settings_get" });
  const auto = settings.mode === "auto" && !settings.paused && settings.verified.quota_neutral_price_change;
  const sim = await simulate(d, auto ? "auto" : settings.mode === "approve" ? "approve" : "sim");
  if (!auto) return sim;
  await reconcile(d).catch(() => {});
  const { rows } = await d.ps({ op: "changes", run_id: sim.run_id, filter: "förslag" });
  const ok = (rows ?? []).filter((r) => !r.flags?.jump && !r.flags?.decision && settings.rules[r.grp]?.mode === "auto" && settings.rules[r.grp]?.enabled);
  const results = [];
  for (let i = 0; i < ok.length; i += MAX_PER_CALL) results.push(...(await applyChanges(ok.slice(i, i + MAX_PER_CALL).map((r) => r.id), d)).results);
  return { ...sim, applied: results };
}
