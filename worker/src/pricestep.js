// Prisstegen i databasen: inställningar, baspris och aktiv tid per exemplar, körningar,
// lås per exemplar och steg och annonsbudgeten per kalendermånad. Själva beräkningen
// finns i lib/pricestep.js och Tradera-anropen i lib/pricestep-run.js (Vercel).
import { DEFAULT_SETTINGS, budget, monthOf, startAllowed } from "../../lib/pricestep.js";
import { all, one } from "./inventory.js";

const int = (v) => (v == null || v === "" || !Number.isFinite(Number(v)) ? null : Math.round(Number(v)));
const inList = (n, offset = 0) => Array.from({ length: n }, (_, i) => `?${i + 1 + offset}`).join(", ");
const json = (v) => (v == null ? null : JSON.stringify(v));
const parse = (s, d = null) => {
  try {
    return s ? JSON.parse(s) : d;
  } catch {
    return d;
  }
};

export async function getSettings(db) {
  const row = await one(db, "SELECT data, version, updated_at FROM ps_settings WHERE id = 1");
  const saved = parse(row?.data, {});
  return {
    ...DEFAULT_SETTINGS,
    ...saved,
    fee: { ...DEFAULT_SETTINGS.fee, ...(saved.fee ?? {}) },
    verified: { ...DEFAULT_SETTINGS.verified, ...(saved.verified ?? {}) },
    budget: { ...DEFAULT_SETTINGS.budget, ...(saved.budget ?? {}), plan: DEFAULT_SETTINGS.budget.plan },
    rules: Object.fromEntries(Object.entries(DEFAULT_SETTINGS.rules).map(([k, r]) => [k, { ...r, ...(saved.rules?.[k] ?? {}) }])),
    rule_version: row?.version ?? 1,
    updated_at: row?.updated_at ?? null,
  };
}

// Sparar bara kända fält. Gränsen 500 och avgiftsmodellen ändras inte härifrån.
// Läget "auto" kräver verifierade Tradera-uppgifter.
async function saveSettings(db, body, now) {
  const cur = await getSettings(db);
  const s = body.settings ?? {};
  const next = { ...cur };
  if (["sim", "approve", "auto"].includes(s.mode)) next.mode = s.mode;
  if (typeof s.paused === "boolean") next.paused = s.paused;
  if (typeof s.round_nine === "boolean") next.round_nine = s.round_nine;
  if (typeof s.control_on === "boolean") next.control_on = s.control_on;
  for (const k of ["min_tb_ore", "pack_ore", "ship_net_ore", "other_ore"]) if (int(s[k]) != null && int(s[k]) >= 0) next[k] = int(s[k]);
  if (s.verified) next.verified = { ...cur.verified, ...Object.fromEntries(Object.entries(s.verified).filter(([k, v]) => k in cur.verified && typeof v === "boolean")) };
  if (s.rules) {
    next.rules = { ...cur.rules };
    for (const [k, r] of Object.entries(s.rules)) {
      if (!next.rules[k]) continue;
      const nr = { ...next.rules[k] };
      if (typeof r.enabled === "boolean") nr.enabled = nr.mode === "auto" ? r.enabled : false;
      if (int(r.max_pct) != null) nr.max_pct = Math.max(0, Math.min(60, int(r.max_pct)));
      if (Array.isArray(r.steps) && r.steps.length) {
        const steps = r.steps.map((x) => ({ from: int(x.from), pct: int(x.pct) })).filter((x) => x.from >= 1 && x.pct >= 0 && x.pct <= 60).sort((a, b) => a.from - b.from);
        if (!steps.length || steps[0].from !== 1 || steps.some((x, i) => i && x.pct < steps[i - 1].pct)) throw new Error("Stegen måste börja dag 1 och rabatten får inte minska");
        nr.steps = steps;
      }
      next.rules[k] = nr;
    }
  }
  if (next.mode === "auto" && !next.verified.quota_neutral_price_change) throw new Error("Automatiskt läge kräver verifierat att prisändringar inte räknas som annonsstart");
  const data = { ...next };
  for (const k of ["rule_version", "updated_at"]) delete data[k];
  await db
    .prepare("INSERT INTO ps_settings (id, data, version, updated_at) VALUES (1, ?1, 1, ?2) ON CONFLICT (id) DO UPDATE SET data = excluded.data, version = ps_settings.version + 1, updated_at = excluded.updated_at")
    .bind(JSON.stringify(data), now)
    .run();
  return { settings: await getSettings(db) };
}

// Lagerläge för Tradera-annonser: koppling, exemplar, kostnad, reservation, försäljning i
// annan kanal, baspris och annonsperioder.
async function context(db, body) {
  const ids = (body.listing_ids ?? []).map(String).filter((x) => /^\d+$/.test(x)).slice(0, 1000);
  if (!ids.length) return { listings: {} };
  const links = await all(
    db,
    `SELECT l.external_id, li.item_id FROM inv_listings l JOIN inv_listing_items li ON li.listing_id = l.id
     WHERE l.channel = 'tradera' AND l.external_id IN (${inList(ids.length)})`,
    ...ids,
  );
  const itemIds = [...new Set(links.map((r) => r.item_id))];
  const q = (sql) => (itemIds.length ? all(db, sql.replace("$IN", inList(itemIds.length)), ...itemIds) : Promise.resolve([]));
  const [items, reserved, elsewhere, bases, periods] = await Promise.all([
    q("SELECT id, title, status, grp, cost_ore, cost_source, model_number FROM inventory_items WHERE id IN ($IN)"),
    q("SELECT item_id, order_id FROM inv_reservations WHERE released_at IS NULL AND item_id IN ($IN)"),
    q(`SELECT li.item_id, o.channel FROM inv_order_line_items li JOIN inv_order_lines ol ON ol.id = li.line_id JOIN inv_orders o ON o.id = ol.order_id
       WHERE o.channel <> 'tradera' AND o.status <> 'avbruten' AND li.item_id IN ($IN)`),
    q("SELECT * FROM ps_base WHERE item_id IN ($IN)"),
    q("SELECT period_id, item_id, start_at, end_at, ended, sold FROM ps_periods WHERE item_id IN ($IN) ORDER BY start_at"),
  ]);
  const by = (rows, k = "item_id") => rows.reduce((m, r) => m.set(r[k], [...(m.get(r[k]) ?? []), r]), new Map());
  const itemBy = new Map(items.map((i) => [i.id, i]));
  const resBy = new Set(reserved.map((r) => r.item_id));
  const elseBy = new Map(elsewhere.map((r) => [r.item_id, r.channel]));
  const baseBy = new Map(bases.map((b) => [b.item_id, b]));
  const perBy = by(periods);
  const linkBy = by(links, "external_id");
  const out = {};
  for (const id of ids) {
    const l = linkBy.get(id) ?? [];
    const itemId = l.length === 1 ? l[0].item_id : null;
    const e = itemId ? itemBy.get(itemId) : null;
    const b = itemId ? baseBy.get(itemId) : null;
    out[id] = {
      links: l.length,
      item_id: itemId,
      exemplar: e
        ? { status: e.status, grp: e.grp, title: e.title, cost_ore: e.cost_ore, cost_source: e.cost_source, reserved: resBy.has(itemId), sold_elsewhere: elseBy.get(itemId) ? { vinted: "Vinted", blocket: "Blocket" }[elseBy.get(itemId)] ?? elseBy.get(itemId) : null }
        : null,
      base: b
        ? { start_price_kr: b.start_price_ore != null ? b.start_price_ore / 100 : null, last_price_kr: b.last_price_ore != null ? b.last_price_ore / 100 : null, last_step: b.last_step, manual_floor_kr: b.manual_floor_ore != null ? b.manual_floor_ore / 100 : null, paused_at: b.paused_at, pause_reason: b.pause_reason, start_source: b.start_source }
        : null,
      periods: itemId ? (perBy.get(itemId) ?? []).map((p) => ({ start_at: p.start_at, end_at: p.ended ? p.end_at : null, period_id: p.period_id })) : [],
    };
  }
  return { listings: out };
}

// Registrerar Tradera-annonser som annonsperioder (en per annons-id) och baspris för nya
// annonser. Ett baspris sätts automatiskt bara när annonsen ses inom två dygn från start och
// exemplaret saknar tidigare perioder; annars krävs granskning ("Baspris eller historik saknas").
async function observe(db, body, now) {
  const rows = (body.listings ?? []).filter((l) => /^\d+$/.test(String(l.id ?? "")) && l.start).slice(0, 1000);
  if (!rows.length) return { observed: 0 };
  const ctx = (await context(db, { listing_ids: rows.map((r) => String(r.id)) })).listings;
  const known = new Set((await all(db, `SELECT period_id FROM ps_periods WHERE period_id IN (${inList(rows.length)})`, ...rows.map((r) => String(r.id)))).map((r) => r.period_id));
  const stmts = [];
  let bases = 0;
  for (const l of rows) {
    const id = String(l.id);
    const c = ctx[id];
    const itemId = c?.item_id ?? null;
    const isNew = !known.has(id);
    const kind = isNew ? (itemId && c.periods.length ? "omstart" : "ny") : null;
    stmts.push(
      db
        .prepare(
          `INSERT INTO ps_periods (period_id, item_id, start_at, end_at, ended, sold, kind, source, month, seen_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)
           ON CONFLICT (period_id) DO UPDATE SET item_id = COALESCE(ps_periods.item_id, excluded.item_id), end_at = excluded.end_at, ended = MAX(ps_periods.ended, excluded.ended), sold = MAX(ps_periods.sold, excluded.sold), seen_at = excluded.seen_at`,
        )
        .bind(id, itemId, l.start, l.end ?? null, l.ended ? 1 : 0, l.sold ? 1 : 0, kind ?? "okänd", l.source ?? "tradera_aktiv", monthOf(l.start), now),
    );
    // Planerad start som nu syns: reservationen blir bekräftad.
    if (l.reservation_key) stmts.push(db.prepare("UPDATE ps_reservations SET status = 'bekräftad', updated_at = ?2 WHERE key = ?1 AND status = 'reserverad'").bind(l.reservation_key, now));
    const fresh = Date.parse(now) - Date.parse(l.start) <= 2 * 86400000;
    if (itemId && !c.base && l.type === 3 && int(l.price) && fresh && !c.periods.length) {
      bases++;
      stmts.push(
        db.prepare("INSERT OR IGNORE INTO ps_base (item_id, start_price_ore, start_source, last_price_ore, last_step, created_at, updated_at) VALUES (?1, ?2, 'observerad', ?2, 0, ?3, ?3)").bind(itemId, int(l.price) * 100, now),
      );
    }
  }
  await db.batch(stmts);
  return { observed: rows.length, bases };
}

// Gemensam granskning: godkänn aktuellt pris som baspris för valda exemplar (inga sänkningar görs här).
async function baseConfirm(db, body, now) {
  const rows = (body.items ?? []).filter((r) => r.item_id && int(r.price_kr) > 0).slice(0, 200);
  if (!rows.length) return { confirmed: 0 };
  await db.batch(
    rows.map((r) =>
      db
        .prepare(
          `INSERT INTO ps_base (item_id, start_price_ore, start_source, last_price_ore, last_step, created_at, updated_at) VALUES (?1, ?2, 'granskad', ?2, ?3, ?4, ?4)
           ON CONFLICT (item_id) DO UPDATE SET start_price_ore = COALESCE(ps_base.start_price_ore, excluded.start_price_ore), start_source = COALESCE(ps_base.start_source, 'granskad'), last_price_ore = COALESCE(ps_base.last_price_ore, excluded.last_price_ore), updated_at = excluded.updated_at`,
        )
        .bind(String(r.item_id), int(r.price_kr) * 100, int(r.step) ?? 0, now),
    ),
  );
  return { confirmed: rows.length };
}

const CHANGE_COLS = "run_id, rule_version, item_id, listing_id, grp, title, start_price_ore, days, step, pct, before_ore, after_ore, floor_ore, tb_ore, status, reason, flags, created_at, updated_at";
const ore = (k) => (k == null ? null : Math.round(k * 100));

// Sparar en körning och alla rader. Simulerade förslag förbrukar inget steg och låser inget.
async function runSave(db, body, now) {
  const s = await getSettings(db);
  const mode = ["sim", "approve", "auto"].includes(body.mode) ? body.mode : "sim";
  const { results } = await db.prepare("INSERT INTO ps_runs (created_at, mode, rule_version, summary) VALUES (?1, ?2, ?3, ?4) RETURNING id").bind(now, mode, s.rule_version, json(body.summary ?? null)).all();
  const run_id = results[0].id;
  const rows = (body.rows ?? []).slice(0, 1000);
  const stmts = rows.map((r) =>
    db
      .prepare(`INSERT INTO ps_changes (${CHANGE_COLS}) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18, ?18)`)
      .bind(
        run_id, s.rule_version, String(r.item_id ?? `annons:${r.listing_id}`), r.listing_id ?? null, r.group ?? null, r.title ?? null, ore(r.start_kr), int(r.days), int(r.step), int(r.pct),
        ore(r.before_kr), r.skip ? null : ore(r.after_kr), ore(r.floor_kr), int(r.tb_ore), r.skip ? "hoppad" : "förslag", r.reason ?? null,
        json({ jump: r.jump || undefined, decision: r.decision || undefined, missing_cost: r.missing_cost || undefined, missing_base: r.missing_base || undefined, paused: r.paused || undefined, at_floor: r.at_floor || undefined, deviating: r.deviating || undefined, control: r.control || undefined, paket: r.paket || undefined, limited_by_floor: r.limited_by_floor || undefined, actual_pct: r.actual_pct }),
        now,
      ),
  );
  for (let i = 0; i < stmts.length; i += 50) await db.batch(stmts.slice(i, i + 50));
  return { run_id, rows: rows.length };
}

// Lås före skrivning: en unik rad per exemplar och steg. Misslyckas låset är steget redan
// skickat eller bekräftat av ett annat jobb.
async function lock(db, body, now) {
  const id = int(body.change_id);
  const c = await one(db, "SELECT * FROM ps_changes WHERE id = ?1", id);
  if (!c) throw new Error("Förslaget finns inte");
  if (c.status !== "förslag") return { locked: false, reason: `status ${c.status}` };
  try {
    await db.batch([
      db.prepare("INSERT INTO ps_locks (item_id, step, change_id, created_at) VALUES (?1, ?2, ?3, ?4)").bind(c.item_id, c.step, id, now),
      db.prepare("UPDATE ps_changes SET status = 'skickas', updated_at = ?2 WHERE id = ?1 AND status = 'förslag'").bind(id, now),
    ]);
  } catch {
    await db.prepare("UPDATE ps_changes SET status = 'avbruten', reason = 'Steget är redan sänkt eller under sändning (lås)', updated_at = ?2 WHERE id = ?1").bind(id, now).run();
    return { locked: false, reason: "lås" };
  }
  return { locked: true, change: c };
}

// Utfall efter skrivning. ok → bekräftad (stegets pris blir senast kända pris). fel → låset
// släpps. osäker (timeout, köad) → låset behålls tills utfallet är avstämt.
async function settle(db, body, now) {
  const id = int(body.change_id);
  const c = await one(db, "SELECT * FROM ps_changes WHERE id = ?1", id);
  if (!c) throw new Error("Förslaget finns inte");
  const out = body.outcome;
  if (out === "ok") {
    await db.batch([
      db.prepare("UPDATE ps_changes SET status = 'bekräftad', reason = COALESCE(?3, reason), updated_at = ?2 WHERE id = ?1").bind(id, now, body.reason ?? null),
      db.prepare("UPDATE ps_base SET last_price_ore = ?2, last_step = MAX(last_step, ?3), updated_at = ?4 WHERE item_id = ?1").bind(c.item_id, c.after_ore, c.step, now),
    ]);
  } else if (out === "uncertain") {
    await db.prepare("UPDATE ps_changes SET status = 'osäker', reason = ?3, updated_at = ?2 WHERE id = ?1").bind(id, now, body.reason ?? "Utfallet är okänt – stäms av före nytt försök").run();
  } else {
    await db.batch([
      db.prepare("UPDATE ps_changes SET status = ?3, reason = ?4, updated_at = ?2 WHERE id = ?1").bind(id, now, out === "aborted" ? "avbruten" : "fel", body.reason ?? null),
      db.prepare("DELETE FROM ps_locks WHERE change_id = ?1").bind(id),
    ]);
  }
  return { change_id: id, outcome: out };
}

// Ångrad ändring: senast kända pris tillbaka och regeln pausas för exemplaret.
async function undone(db, body, now) {
  const id = int(body.change_id);
  const c = await one(db, "SELECT * FROM ps_changes WHERE id = ?1 AND status = 'bekräftad'", id);
  if (!c) throw new Error("Ingen bekräftad ändring att ångra");
  await db.batch([
    db.prepare("UPDATE ps_changes SET status = 'ångrad', updated_at = ?2 WHERE id = ?1").bind(id, now),
    db.prepare("UPDATE ps_base SET last_price_ore = ?2, paused_at = ?3, pause_reason = 'återställd – återuppta manuellt', updated_at = ?3 WHERE item_id = ?1").bind(c.item_id, c.before_ore, now),
  ]);
  return { change_id: id };
}

// Paus och aktiv återupptagning (aktuellt livepris blir nytt utgångsläge, steget behålls).
async function pause(db, body, now) {
  const item = String(body.item_id ?? "");
  if (!item) throw new Error("item_id saknas");
  if (body.resume) {
    const price = int(body.price_kr);
    await db.prepare("UPDATE ps_base SET paused_at = NULL, pause_reason = NULL, last_price_ore = COALESCE(?2, last_price_ore), updated_at = ?3 WHERE item_id = ?1").bind(item, price != null ? price * 100 : null, now).run();
  } else {
    await db
      .prepare("INSERT INTO ps_base (item_id, paused_at, pause_reason, created_at, updated_at) VALUES (?1, ?2, ?3, ?2, ?2) ON CONFLICT (item_id) DO UPDATE SET paused_at = excluded.paused_at, pause_reason = excluded.pause_reason, updated_at = excluded.updated_at")
      .bind(item, now, String(body.reason ?? "pausad manuellt").slice(0, 200))
      .run();
  }
  return { item_id: item, paused: !body.resume };
}

// Annonsbudget för en månad: bekräftade perioder (alla starter, sålda och osålda, även
// utanför appen när de syns) och reserverade planerade starter.
async function budgetOf(db, body, now) {
  const s = await getSettings(db);
  const month = /^\d{4}-\d{2}$/.test(body.month ?? "") ? body.month : monthOf(now);
  const [p] = await all(db, "SELECT COUNT(*) AS used, MAX(seen_at) AS synced_at, SUM(CASE WHEN kind = 'okänd' THEN 1 ELSE 0 END) AS unknown FROM ps_periods WHERE month = ?1", month);
  const [r] = await all(db, "SELECT COUNT(*) AS planned FROM ps_reservations WHERE month = ?1 AND status = 'reserverad'", month);
  const b = budget({ used: p.used ?? 0, planned: r.planned ?? 0, verified: Boolean(s.verified.external_starts), synced_at: p.synced_at }, s.budget);
  return { month, ...b, unknown_kind: p.unknown ?? 0 };
}

// Atomisk reservation: en enda INSERT … SELECT som bara lyckas om gränsen tillåter. Två
// samtidiga jobb kan därför aldrig överboka. Samma nyckel två gånger = samma reservation.
async function reserve(db, body, now) {
  const s = await getSettings(db);
  const month = /^\d{4}-\d{2}$/.test(body.month ?? "") ? body.month : monthOf(now);
  const kind = ["ny", "omstart", "paket"].includes(body.kind) ? body.kind : "ny";
  const key = String(body.key ?? "");
  if (!key) throw new Error("key saknas");
  const cap = kind === "omstart" ? s.budget.block_restart : s.budget.limit;
  await db
    .prepare(
      `INSERT INTO ps_reservations (key, month, kind, status, created_at, updated_at)
       SELECT ?1, ?2, ?3, 'reserverad', ?4, ?4
       WHERE (SELECT COUNT(*) FROM ps_periods WHERE month = ?2) + (SELECT COUNT(*) FROM ps_reservations WHERE month = ?2 AND status = 'reserverad') < ?5
       ON CONFLICT (key) DO NOTHING`,
    )
    .bind(key, month, kind, now, cap)
    .run();
  const row = await one(db, "SELECT status FROM ps_reservations WHERE key = ?1", key);
  return { key, reserved: row?.status === "reserverad", status: row?.status ?? "nekad" };
}
async function release(db, body, now) {
  await db.prepare("UPDATE ps_reservations SET status = 'släppt', updated_at = ?2 WHERE key = ?1 AND status = 'reserverad'").bind(String(body.key ?? ""), now).run();
  return { key: body.key };
}

// Översikten: senaste körningen, antal per regel och status, nästa körning.
async function status(db, body, now) {
  const s = await getSettings(db);
  const last = await one(db, "SELECT * FROM ps_runs ORDER BY id DESC LIMIT 1");
  const rows = last ? await all(db, "SELECT grp, status, flags, COUNT(*) AS n FROM ps_changes WHERE run_id = ?1 GROUP BY grp, status, flags", last.id) : [];
  const per = {};
  for (const r of rows) {
    const g = (per[r.grp ?? "ovrigt"] ??= { förslag: 0, hoppad: 0, bekräftad: 0, fel: 0, golv: 0, kostnad: 0, paus: 0, beslut: 0, hopp: 0 });
    g[r.status] = (g[r.status] ?? 0) + r.n;
    const f = parse(r.flags, {});
    if (f.at_floor || f.limited_by_floor) g.golv += r.n;
    if (f.missing_cost) g.kostnad += r.n;
    if (f.paused) g.paus += r.n;
    if (f.decision) g.beslut += r.n;
    if (f.jump) g.hopp += r.n;
  }
  const failed = await one(db, "SELECT COUNT(*) AS n FROM ps_changes WHERE status IN ('fel', 'osäker')");
  return { settings: s, last_run: last ? { ...last, summary: parse(last.summary) } : null, per_group: per, failed: failed?.n ?? 0, budget: await budgetOf(db, {}, now) };
}

// Rader i en körning, med filter (golv, kostnad, paus, fel, förslag).
async function changes(db, body) {
  const run = int(body.run_id) ?? (await one(db, "SELECT id FROM ps_runs ORDER BY id DESC LIMIT 1"))?.id;
  if (!run) return { run_id: null, rows: [] };
  const f = body.filter;
  const where = {
    förslag: "status = 'förslag'",
    golv: "(flags LIKE '%\"at_floor\":true%' OR flags LIKE '%\"limited_by_floor\":true%')",
    kostnad: "flags LIKE '%\"missing_cost\":true%'",
    paus: "flags LIKE '%\"paused\":true%'",
    fel: "status IN ('fel', 'osäker', 'avbruten')",
    bas: "flags LIKE '%\"missing_base\":true%'",
  }[f];
  const rows = await all(db, `SELECT * FROM ps_changes WHERE run_id = ?1 ${where ? `AND ${where}` : ""} ORDER BY status = 'förslag' DESC, grp, title LIMIT 500`, run);
  return { run_id: run, rows: rows.map((r) => ({ ...r, flags: parse(r.flags, {}) })) };
}

async function change(db, body) {
  const r = await one(db, "SELECT * FROM ps_changes WHERE id = ?1", int(body.change_id));
  return { change: r ? { ...r, flags: parse(r.flags, {}) } : null };
}
async function uncertain(db) {
  const rows = await all(db, "SELECT * FROM ps_changes WHERE status = 'osäker' ORDER BY id LIMIT 100");
  return { rows };
}

async function runs(db, body) {
  const rows = await all(db, "SELECT * FROM ps_runs ORDER BY id DESC LIMIT ?1", Math.min(50, int(body.limit) ?? 20));
  return { runs: rows.map((r) => ({ ...r, summary: parse(r.summary) })) };
}

// Hem: bara beslut som kräver åtgärd (hopp över flera steg, beslut efter sista steget,
// paketförslag, fel att stämma av) och budgetvarning. Inga kvittenser för lyckade ändringar.
async function home(db, body, now) {
  const last = await one(db, "SELECT id FROM ps_runs ORDER BY id DESC LIMIT 1");
  const [d] = last
    ? await all(
        db,
        `SELECT SUM(CASE WHEN flags LIKE '%"decision":true%' THEN 1 ELSE 0 END) AS decisions,
                SUM(CASE WHEN status = 'förslag' AND flags LIKE '%"jump":true%' THEN 1 ELSE 0 END) AS jumps,
                SUM(CASE WHEN flags LIKE '%"paket":true%' THEN 1 ELSE 0 END) AS paket
         FROM ps_changes WHERE run_id = ?1`,
        last.id,
      )
    : [{}];
  const failed = await one(db, "SELECT COUNT(*) AS n FROM ps_changes WHERE status IN ('fel', 'osäker')");
  const b = await budgetOf(db, {}, now);
  return { decisions: d.decisions ?? 0, jumps: d.jumps ?? 0, paket: d.paket ?? 0, failed: failed?.n ?? 0, budget: { level: b.level, used: b.used, planned: b.planned, available: b.available, limit: b.limit } };
}

// Analys per produktgrupp och steg: nått steget, sålda där, andel, faktisk rabatt, median
// aktiva dagar till försäljning och TB. Försäljning = Tradera-order på annonsen efter ändringen.
async function analysis(db, body) {
  const from = body.from ?? "2000-01-01";
  const to = body.to ?? "2999-12-31";
  const rows = await all(
    db,
    `SELECT c.grp, c.step, c.pct, c.item_id, c.start_price_ore, c.after_ore, c.tb_ore, c.days, c.updated_at,
            (SELECT MIN(s.created_at) FROM own_sales s WHERE s.item_id = c.listing_id AND s.created_at >= c.updated_at) AS sold_at,
            (SELECT s.unit_price FROM own_sales s WHERE s.item_id = c.listing_id AND s.created_at >= c.updated_at ORDER BY s.created_at LIMIT 1) AS sold_price
     FROM ps_changes c WHERE c.status = 'bekräftad' AND c.updated_at BETWEEN ?1 AND ?2`,
    from,
    to,
  );
  const per = new Map();
  for (const r of rows) {
    const k = `${r.grp}|${r.step}`;
    const g = per.get(k) ?? { grp: r.grp, step: r.step, pct: r.pct, reached: 0, sold: 0, discount: [], days: [], tb_ore: 0, tb_known: 0 };
    g.reached++;
    if (r.sold_at) {
      g.sold++;
      g.discount.push(r.start_price_ore ? (r.start_price_ore - r.after_ore) / r.start_price_ore : 0);
      g.days.push(r.days);
      if (r.tb_ore != null) {
        g.tb_ore += r.tb_ore;
        g.tb_known++;
      }
    }
    per.set(k, g);
  }
  const median = (a) => {
    const s = [...a].sort((x, y) => x - y);
    return s.length ? s[Math.floor(s.length / 2)] : null;
  };
  return {
    from,
    to,
    rows: [...per.values()].map((g) => ({ grp: g.grp, step: g.step, pct: g.pct, reached: g.reached, sold: g.sold, share: g.reached ? Math.round((g.sold / g.reached) * 100) : null, actual_discount: g.discount.length ? Math.round((g.discount.reduce((a, b) => a + b, 0) / g.discount.length) * 1000) / 10 : null, median_days: median(g.days), tb_ore: g.tb_ore, tb_cover: `${g.tb_known} av ${g.sold}`, estimated: true })),
  };
}

const OPS = { settings_get: async (db) => ({ settings: await getSettings(db) }), settings_save: saveSettings, context, observe, base_confirm: baseConfirm, run_save: runSave, lock, settle, undone, pause, budget: budgetOf, reserve, release, status, changes, change, uncertain, runs, home, analysis };
export const PS_READ_OPS = new Set(["settings_get", "context", "budget", "status", "changes", "change", "uncertain", "runs", "home", "analysis"]);

export async function pricestep(db, body = {}, now = new Date().toISOString()) {
  const fn = OPS[body.op];
  if (!fn) throw new Error(`Okänd op: ${body.op}`);
  return fn(db, body, now);
}
export { startAllowed };
