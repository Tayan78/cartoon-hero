// Bildvektorer och modellförslag: tar emot det som räknats ut på en dator (scripts/catalog/suggest.mjs)
// och lämnar ut underlaget. Samma importnyckel som resten av importen. Inga bildanrop sker här.
import { activeVersion } from "./market-import.js";

const VEC = /^[A-Za-z0-9+/]{2048}$/; // 768 tal × float16
const SHA = /^[0-9a-f]{64}$/;
const all = async (db, sql, ...p) => (await db.prepare(sql).bind(...p).all()).results;
const one = async (db, sql, ...p) => (await all(db, sql, ...p))[0] ?? null;
const rowsOf = (body) => {
  if (!Array.isArray(body.rows) || !body.rows.length) throw new Error("rows saknas");
  return body.rows;
};

export const MATCH_OPS = {
  // Vilka bilder som redan har en vektor från samma bildmodell.
  vectors_have: async ({ CATALOG: db }, { encoder }) => ({ have: (await all(db, "SELECT sha256 FROM image_vectors WHERE encoder = ?1", String(encoder))).map((r) => r.sha256) }),
  vectors_put: async ({ CATALOG: db }, body, now) => {
    const rows = rowsOf(body);
    if (!body.encoder || rows.some((r) => !SHA.test(r.sha256 ?? "") || !VEC.test(r.vec ?? ""))) throw new Error("Ogiltig vektor");
    await db.prepare(`INSERT INTO image_vectors (sha256, encoder, vec, cropped, created_at)
      SELECT json_extract(j.value, '$.sha256'), ?2, json_extract(j.value, '$.vec'), COALESCE(json_extract(j.value, '$.cropped'), 0), ?3 FROM json_each(?1) j
      WHERE json_extract(j.value, '$.sha256') IN (SELECT sha256 FROM reference_images)
      ON CONFLICT(sha256) DO UPDATE SET encoder = excluded.encoder, vec = excluded.vec, cropped = excluded.cropped, created_at = excluded.created_at`)
      .bind(JSON.stringify(rows.map((r) => ({ sha256: r.sha256, vec: r.vec, cropped: r.cropped ? 1 : 0 }))), String(body.encoder), now).run();
    return { received: rows.length };
  },
  // Appens egna referenser, i sidor. Bara modell, bildlänk och vektor. Läses, ändras aldrig.
  figure_refs: async ({ DB: db }, { after }) => {
    const refs = await all(db, "SELECT id, model, source, image_url, vec FROM figure_refs WHERE id > ?1 ORDER BY id LIMIT 300", Number(after) || 0);
    return { refs, next: refs.length === 300 ? refs.at(-1).id : null };
  },
  // Kopplingar, avvisade förslag och katalogens namn: det som förslagen räknas på.
  match_state: async ({ CATALOG: db }) => {
    const [links, rejected, items] = await Promise.all([
      all(db, "SELECT pid, status, item_id, item_number FROM market_item_links"),
      all(db, "SELECT pid, item_number FROM market_rejected_models"),
      all(db, "SELECT item_id, item_number, item_type, animal_group, name_sv, name_en, name_de, breed_sv, release_year FROM item"),
    ]);
    return { links, rejected, items };
  },
  suggest_begin: async ({ CATALOG: db }, { encoder, expected, stats }, now) => {
    if (!encoder || !Number.isInteger(expected)) throw new Error("encoder eller expected saknas");
    const r = await one(db, "INSERT INTO market_suggestion_runs (encoder, status, expected, stats, created_at) VALUES (?1, 'laddar', ?2, ?3, ?4) RETURNING run", String(encoder), expected, JSON.stringify(stats ?? null), now);
    return { run: r.run };
  },
  suggest_put: async ({ CATALOG: db }, body) => {
    const rows = rowsOf(body);
    if ((await one(db, "SELECT status FROM market_suggestion_runs WHERE run = ?1", Number(body.run) || 0))?.status !== "laddar") throw new Error("Körningen tar inte emot rader");
    const cols = ["pid", "rank", "item_number", "item_id", "score", "level", "grp", "source", "reasons", "ref_sha", "ref_url"];
    await db.prepare(`INSERT INTO market_suggestions (run, ${cols.join(", ")}) SELECT ?2, ${cols.map((c) => `json_extract(value, '$.${c}')`).join(", ")} FROM json_each(?1) WHERE true ON CONFLICT DO NOTHING`).bind(JSON.stringify(rows), Number(body.run)).run();
    return { received: rows.length };
  },
  // Körningen börjar gälla först när alla rader är på plats. Den förra tas bort.
  suggest_done: async ({ CATALOG: db }, { run }, now) => {
    const r = await one(db, "SELECT expected FROM market_suggestion_runs WHERE run = ?1", Number(run) || 0);
    const { n } = await one(db, "SELECT COUNT(*) AS n FROM market_suggestions WHERE run = ?1", Number(run) || 0);
    if (!r || n !== r.expected) throw new Error(`Antalet stämmer inte (${n} av ${r?.expected ?? "?"})`);
    await db.batch([
      db.prepare("INSERT INTO market_state (key, value, updated_at) VALUES ('suggestions', ?1, ?2) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at").bind(String(run), now),
      db.prepare("UPDATE market_suggestion_runs SET status = 'klar' WHERE run = ?1").bind(run),
      db.prepare("DELETE FROM market_suggestions WHERE run <> ?1").bind(run),
    ]);
    return { active: run, rows: n };
  },
  match_status: async ({ CATALOG: db }) => {
    const v = await activeVersion(db);
    const [vectors, tiers, runs] = await Promise.all([
      all(db, "SELECT encoder, COUNT(*) AS n FROM image_vectors GROUP BY encoder"),
      all(db, "SELECT tier, COUNT(DISTINCT sha256) AS images, COUNT(DISTINCT item_number) AS models FROM image_references WHERE version = ?1 GROUP BY tier", v),
      all(db, "SELECT * FROM market_suggestion_runs ORDER BY run DESC LIMIT 5"),
    ]);
    return { vectors, tiers, runs: runs.map((r) => ({ ...r, stats: JSON.parse(r.stats ?? "null") })) };
  },
};
