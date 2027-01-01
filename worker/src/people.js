// Registret över ryttare och övriga människor (docs/PRODUKTREGISTER.md, "Ryttare och människor").
// Modellen ligger i katalogen (schleich). Lagret (loppis) bär bara ID och namn, så antal i
// lager räknas där för sig och slås ihop här. Inget i registret ändras av sig självt: varje
// namn, bild och koppling är ditt beslut. Likhetsförslagen läser färdiga vektorer, utan AI-anrop.
import { PERSON_ID } from "../../public/categories.js";
import { fold } from "../../lib/catalog/text.js";
import { dataUrlBytes, putImage } from "./ads.js";
import { activeVersion } from "./market-import.js";

const all = async (db, sql, ...p) => (await db.prepare(sql).bind(...p).all()).results;
const one = async (db, sql, ...p) => (await all(db, sql, ...p))[0] ?? null;
const str = (v, n) => String(v ?? "").replace(/\s+/g, " ").trim().slice(0, n) || null;
const words = (v, n, max = 20) => [...new Set((Array.isArray(v) ? v : String(v ?? "").split(",")).map((x) => str(x, n)).filter(Boolean))].slice(0, max);
const SHA = /^[0-9a-f]{64}$/;
const KINDS = ["ryttare", "manniska"];
export const fullName = (m) => (m.variant ? `${m.nickname} (${m.variant})` : m.nickname);

const row = (m, x) => ({
  id: m.id, kind: m.kind, name: m.nickname, variant: m.variant, full: fullName(m), name_fi: m.name_fi, name_sv: m.name_sv, item_number: m.item_number, status: m.status, note: m.note,
  aliases: x.aliases.filter((a) => a.model_id === m.id).map((a) => a.alias),
  sets: x.sets.filter((s) => s.model_id === m.id).map((s) => ({ number: s.set_number, confirmed: Boolean(s.confirmed) })),
  image: x.images.find((i) => i.model_id === m.id)?.ref ?? null,
  in_stock: x.stock.get(m.id)?.lager ?? 0, total: x.stock.get(m.id)?.n ?? 0, last_used: x.stock.get(m.id)?.at ?? null,
});

// Hela registret i ett svar (några hundra rader): appen söker i telefonen, även utan nät.
export async function people(env, { ids = null } = {}) {
  const db = env.CATALOG;
  const [models, aliases, sets, images, stock] = await Promise.all([
    all(db, "SELECT * FROM person_models WHERE status <> 'borttagen' ORDER BY nickname, id"),
    all(db, "SELECT * FROM person_aliases ORDER BY alias"),
    all(db, "SELECT * FROM person_sets ORDER BY set_number"),
    all(db, "SELECT model_id, ref FROM person_images WHERE status = 'kopplad' ORDER BY main DESC, source = 'egen' DESC, created_at, ref"),
    env.DB ? all(env.DB, "SELECT person_id, COUNT(*) AS n, SUM(status = 'i_lager') AS lager, MAX(created_at) AS at FROM inventory_items WHERE person_id IS NOT NULL AND status <> 'borta' GROUP BY person_id") : [],
  ]);
  const x = { aliases, sets, images, stock: new Map(stock.map((s) => [s.person_id, s])) };
  return { people: models.filter((m) => !ids || ids.includes(m.id)).map((m) => row(m, x)) };
}

async function model(env, id) {
  if (!PERSON_ID.test(String(id))) throw new Error("Ogiltigt modell-ID");
  const m = await one(env.CATALOG, "SELECT * FROM person_models WHERE id = ?1", id);
  if (!m) throw new Error("Modellen finns inte");
  return m;
}

export async function person(env, { id }) {
  const m = await model(env, id);
  const [{ people: [p] }, images] = await Promise.all([people(env, { ids: [m.id] }), all(env.CATALOG, "SELECT ref, source, status, main FROM person_images WHERE model_id = ?1 ORDER BY status = 'kopplad' DESC, main DESC, source = 'egen' DESC, created_at, ref", m.id)]);
  return { person: { ...(p ?? { id: m.id, kind: m.kind, name: m.nickname, full: fullName(m), aliases: [], sets: [] }), status: m.status, images } };
}

// Skapa (utan id) eller ändra. Samma smeknamn är tillåtet, men först visas de modeller som
// redan heter så eller har numret, så att en befintlig modell inte läggs in två gånger.
export async function personSave(env, body, now = new Date().toISOString()) {
  const db = env.CATALOG;
  const kind = KINDS.includes(body.kind) ? body.kind : "ryttare";
  const nickname = str(body.name, 60);
  const variant = str(body.variant, 60);
  const number = str(body.item_number, 20);
  if (!nickname) throw new Error("Skriv ett smeknamn");
  const old = body.id ? await model(env, body.id) : null;
  const aliases = words(body.aliases, 60).filter((a) => fold(a) !== fold(nickname));
  if (!old || fold(old.nickname) !== fold(nickname) || (old.variant ?? "") !== (variant ?? "") || (old.item_number ?? "") !== (number ?? "")) {
    const names = [nickname, ...aliases].map(fold);
    const same = (await people(env)).people.filter((p) => p.id !== old?.id && ([p.name, ...p.aliases].some((n) => names.includes(fold(n))) || (number && p.item_number === number)));
    if (same.length && body.confirm !== true) return { exists: same };
    if (same.some((p) => fold(p.name) === fold(nickname) && fold(p.variant ?? "") === fold(variant ?? ""))) throw new Error(`${nickname} finns redan. Skriv vad som skiljer dem åt, till exempel färgen på tröjan.`);
  }
  let id = old?.id;
  const vals = [kind, nickname, variant, str(body.name_fi, 80), str(body.name_sv, 80), number, str(body.note, 300), now];
  if (old) {
    await db.prepare("UPDATE person_models SET kind = ?2, nickname = ?3, variant = ?4, name_fi = ?5, name_sv = ?6, item_number = ?7, note = ?8, updated_at = ?9, status = 'godkand' WHERE id = ?1").bind(id, ...vals).run();
  } else {
    // Numret räknas i samma sats som raden skrivs, så att två samtidiga sparningar inte får samma.
    id = (await one(db, `INSERT INTO person_models (id, kind, nickname, variant, name_fi, name_sv, item_number, note, status, created_at, updated_at)
      SELECT printf('R%04d', COALESCE(MAX(CAST(substr(id, 2) AS INTEGER)), 0) + 1), ?1, ?2, ?3, ?4, ?5, ?6, ?7, 'godkand', ?8, ?8 FROM person_models RETURNING id`, ...vals)).id;
  }
  const keep = body.sets === undefined ? null : words(body.sets, 20);
  await db.batch([
    ...(body.aliases === undefined ? [] : [db.prepare("DELETE FROM person_aliases WHERE model_id = ?1").bind(id), ...aliases.map((a) => db.prepare("INSERT OR IGNORE INTO person_aliases (model_id, alias) VALUES (?1, ?2)").bind(id, a))]),
    ...(keep ? [db.prepare("DELETE FROM person_sets WHERE model_id = ?1").bind(id), ...keep.map((s) => db.prepare("INSERT INTO person_sets (model_id, set_number, confirmed) VALUES (?1, ?2, 1)").bind(id, s))] : []),
    db.prepare("UPDATE person_models SET updated_at = ?2 WHERE id = ?1").bind(id, now),
  ]);
  // Namnet på lagerexemplaren följer med. Kopplingen är ID:t och ändras inte.
  const full = fullName({ nickname, variant });
  if (old && env.DB && full !== fullName(old)) await env.DB.prepare("UPDATE inventory_items SET person_name = ?2 WHERE person_id = ?1").bind(id, full).run();
  return person(env, { id });
}

// Ta bort ur listan. Raden ligger kvar, så att ID:t aldrig används igen.
export async function personRemove(env, { id }, now = new Date().toISOString()) {
  const m = await model(env, id);
  const n = env.DB ? (await one(env.DB, "SELECT COUNT(*) AS n FROM inventory_items WHERE person_id = ?1 AND status <> 'borta'", m.id)).n : 0;
  if (n) throw new Error(`${n} exemplar i lagret är kopplade till ${fullName(m)}. Byt modell på dem först.`);
  await env.CATALOG.batch([env.CATALOG.prepare("UPDATE person_models SET status = 'borttagen', updated_at = ?2 WHERE id = ?1").bind(m.id, now), env.CATALOG.prepare("DELETE FROM person_posts WHERE model_id = ?1").bind(m.id)]);
  return { removed: m.id };
}

// ---------- bilder ----------
// Avvisa en felaktig bild, koppla tillbaka den eller välj den som miniatyr.
export async function personImage(env, { id, ref, set }) {
  const m = await model(env, id);
  const db = env.CATALOG;
  if (!["kopplad", "avvisad", "main"].includes(set)) throw new Error("Okänt val");
  if (!(await one(db, "SELECT ref FROM person_images WHERE model_id = ?1 AND ref = ?2", m.id, String(ref)))) throw new Error("Bilden finns inte på modellen");
  await db.batch(
    set === "main"
      ? [db.prepare("UPDATE person_images SET main = (ref = ?2) WHERE model_id = ?1").bind(m.id, String(ref)), db.prepare("UPDATE person_images SET status = 'kopplad' WHERE model_id = ?1 AND ref = ?2").bind(m.id, String(ref))]
      : [db.prepare("UPDATE person_images SET status = ?3, main = CASE WHEN ?3 = 'avvisad' THEN 0 ELSE main END WHERE model_id = ?1 AND ref = ?2").bind(m.id, String(ref), set)],
  );
  return person(env, { id: m.id });
}

// Din egen referensbild, i samma bildlagring och med samma spärrar som övriga foton.
export async function personPhoto(env, { id, image }, now = new Date().toISOString()) {
  const m = await model(env, id);
  const key = await putImage(env, `inv/people/${m.id}-${Date.parse(now).toString(36)}-${crypto.randomUUID().slice(0, 8)}.jpg`, dataUrlBytes(image));
  await env.CATALOG.prepare("INSERT INTO person_images (model_id, ref, source, created_at) VALUES (?1, ?2, 'egen', ?3)").bind(m.id, `${String(env.IMAGE_BASE ?? "").replace(/\/$/, "")}/${key}`, now).run();
  return person(env, { id: m.id });
}

// ---------- koppla butiksbilder ----------
const IS_RIDER = "(l.norm LIKE '%ratsastaj%' OR l.norm LIKE '%vikelt%')";
const IS_PERSON = "(lower(COALESCE(l.category, '')) LIKE '%ihmis%' OR lower(COALESCE(l.category, '')) LIKE '%ratsast%')";
const WAITING = {
  ryttare: IS_RIDER,
  manniska: `${IS_PERSON} AND NOT ${IS_RIDER}`,
};

// float16 i base64 → tal. Samma kodning som lib/figmatch.js.
function decode(b64) {
  const s = atob(b64);
  const out = new Float32Array(s.length / 2);
  for (let i = 0; i < out.length; i++) {
    const h = s.charCodeAt(2 * i) | (s.charCodeAt(2 * i + 1) << 8);
    const e = (h >> 10) & 31;
    const f = h & 1023;
    out[i] = (h & 0x8000 ? -1 : 1) * (e ? 2 ** (e - 15) * (1 + f / 1024) : 2 ** -24 * f);
  }
  return out;
}
const dot = (a, b) => {
  let s = 0;
  for (let i = 0; i < a.length; i++) s += a[i] * b[i];
  return s;
};

// Nästa butiksposter att koppla till en modell. Förslag: namnet i rubriken först, sedan de
// modeller vars kopplade bilder liknar mest. Förslagen väljer aldrig något åt dig.
export async function peopleQueue(env, { kind, offset = 0, limit = 5 } = {}) {
  const db = env.CATALOG;
  const k = KINDS.includes(kind) ? kind : "ryttare";
  const v = await activeVersion(db);
  if (!v) return { rows: [], left: 0 };
  const from = `FROM market_listings l JOIN market_item_links i ON i.pid = l.pid
    WHERE l.version = ?1 AND l.kind IN ('figur', 'tillbehor') AND i.status <> 'rejected' AND l.norm NOT LIKE '% papo %' AND ${WAITING[k]}
      AND NOT EXISTS (SELECT 1 FROM person_posts d WHERE d.pid = l.pid)
      AND EXISTS (SELECT 1 FROM market_listing_images x JOIN reference_images r ON r.sha256 = x.sha256 AND r.status = 'redo' WHERE x.version = l.version AND x.pid = l.pid)`;
  const [{ n: left }, posts, { people: list }] = await Promise.all([
    one(db, `SELECT COUNT(*) AS n ${from}`, v),
    all(db, `SELECT l.pid, l.title, l.norm, l.store, l.url, i.item_number ${from} ORDER BY l.norm, l.pid LIMIT ?2 OFFSET ?3`, v, Math.min(Math.max(Math.trunc(Number(limit)) || 5, 1), 10), Math.max(Math.trunc(Number(offset)) || 0, 0)),
    people(env),
  ]);
  if (!posts.length) return { rows: [], left };
  const [images, refs] = await Promise.all([
    all(db, `SELECT x.pid, x.sha256, e.vec, e.encoder FROM market_listing_images x JOIN reference_images r ON r.sha256 = x.sha256 AND r.status = 'redo' LEFT JOIN image_vectors e ON e.sha256 = x.sha256
      WHERE x.version = ?1 AND x.pid IN (SELECT value FROM json_each(?2)) ORDER BY x.pid, x.position`, v, JSON.stringify(posts.map((p) => p.pid))),
    all(db, "SELECT p.model_id, e.vec, e.encoder FROM person_images p JOIN image_vectors e ON e.sha256 = p.ref WHERE p.status = 'kopplad' AND p.source = 'butik'"),
  ]);
  const known = refs.map((r) => ({ ...r, vec: decode(r.vec) }));
  const rows = posts.map((p) => {
    const mine = images.filter((x) => x.pid === p.pid).slice(0, 6);
    const vecs = mine.filter((x) => x.vec).map((x) => ({ encoder: x.encoder, vec: decode(x.vec) }));
    const like = new Map();
    for (const r of known) for (const x of vecs) if (r.encoder === x.encoder) like.set(r.model_id, Math.max(like.get(r.model_id) ?? 0, dot(r.vec, x.vec)));
    const title = ` ${fold(p.title)} `;
    const suggestions = list
      .map((m) => ({ id: m.id, name: m.name, full: m.full, image: m.image, in_title: [m.name, ...m.aliases].some((n) => title.includes(` ${fold(n)} `)), likeness: like.has(m.id) ? Math.round(like.get(m.id) * 100) : null }))
      .filter((s) => s.in_title || (s.likeness ?? 0) >= 60)
      .sort((a, b) => b.in_title - a.in_title || (b.likeness ?? 0) - (a.likeness ?? 0))
      .slice(0, 4);
    return { pid: p.pid, title: p.title, store: p.store, url: /^https:\/\//.test(p.url ?? "") ? p.url : null, item_number: p.item_number, images: mine.map((x) => x.sha256), suggestions };
  });
  return { rows, left };
}

// Ditt beslut om en butikspost: koppla bilderna till en modell, "ingen" av dem, eller ångra.
export async function peopleDecide(env, { pid, decision, id, images }, now = new Date().toISOString()) {
  const db = env.CATALOG;
  const post = await one(db, "SELECT version, pid FROM market_listings WHERE pid = ?1 AND version = ?2", String(pid), await activeVersion(db));
  if (!post) throw new Error("Posten finns inte");
  if (decision === "reset") {
    await db.batch([db.prepare("DELETE FROM person_images WHERE pid = ?1 AND source = 'butik'").bind(post.pid), db.prepare("DELETE FROM person_posts WHERE pid = ?1").bind(post.pid)]);
    return { pid: post.pid, decision: null };
  }
  const m = decision === "kopplad" ? await model(env, id) : null;
  if (!m && decision !== "ingen") throw new Error("Okänt beslut");
  const only = Array.isArray(images) ? images.filter((s) => SHA.test(s)) : null;
  await db.batch([
    db.prepare("INSERT INTO person_posts (pid, decision, model_id, at) VALUES (?1, ?2, ?3, ?4) ON CONFLICT(pid) DO UPDATE SET decision = excluded.decision, model_id = excluded.model_id, at = excluded.at").bind(post.pid, decision, m?.id ?? null, now),
    db.prepare("DELETE FROM person_images WHERE pid = ?1 AND source = 'butik'").bind(post.pid),
    ...(m
      ? [db.prepare(`INSERT OR IGNORE INTO person_images (model_id, ref, source, pid, created_at)
          SELECT ?1, x.sha256, 'butik', x.pid, ?4 FROM market_listing_images x JOIN reference_images r ON r.sha256 = x.sha256 AND r.status = 'redo'
          WHERE x.version = ?2 AND x.pid = ?3 AND (?5 IS NULL OR x.sha256 IN (SELECT value FROM json_each(?5)))`).bind(m.id, post.version, post.pid, now, only ? JSON.stringify(only) : null)]
      : []),
  ]);
  return { pid: post.pid, decision, model_id: m?.id ?? null };
}

export const PEOPLE_OPS = { people, person, person_save: personSave, person_remove: personRemove, person_image: personImage, person_photo: personPhoto, people_queue: peopleQueue, people_decide: peopleDecide };
