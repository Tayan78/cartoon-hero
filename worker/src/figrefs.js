// Figurigenkänningens referenser (tabellen figure_refs). Vercel hämtar alla och
// jämför i minnet; nya läggs till av indexjobbet och när du godkänner en annons.
const MAX_ADD = 500;
// Fingeravtryck: float16 i base64. Bildmodellen ger 768 tal (1 536 byte → 2 048 tecken);
// 384 tal (1 024 tecken) godtas också.
const VEC = /^[A-Za-z0-9+/]+={0,2}$/;
const validVec = (v) => VEC.test(v) && (v.length === 1024 || v.length === 2048);

export async function figrefs(db, body = {}, now = new Date().toISOString()) {
  switch (body.op) {
    case "list": {
      const { results } = await db.prepare("SELECT model AS m, image_url AS u, vec AS v, source AS s FROM figure_refs").all();
      return { refs: results };
    }
    case "keys": {
      // Vilka annonser som redan finns (indexjobbet hoppar över dem).
      const { results } = await db.prepare("SELECT ref_key FROM figure_refs WHERE ref_key LIKE ?1").bind(`${String(body.prefix ?? "")}%`).all();
      return { keys: results.map((r) => r.ref_key) };
    }
    case "add": {
      const all = (Array.isArray(body.refs) ? body.refs : []).slice(0, MAX_ADD);
      const rows = all.filter((r) => r?.ref_key && /^\d{5}$/.test(String(r.model)) && validVec(String(r.vec ?? "")));
      if (rows.length) {
        await db.batch(
          rows.map((r) =>
            db
              .prepare(
                `INSERT INTO figure_refs (ref_key, model, source, image_url, vec, created_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6)
                 ON CONFLICT(ref_key) DO UPDATE SET model = excluded.model, image_url = excluded.image_url, vec = excluded.vec`,
              )
              .bind(String(r.ref_key).slice(0, 80), String(r.model), String(r.source ?? "tradera").slice(0, 20), r.image_url ? String(r.image_url).slice(0, 500) : null, String(r.vec), now),
          ),
        );
      }
      return { added: rows.length, rejected: all.length - rows.length };
    }
    case "stats": {
      const { results } = await db.prepare("SELECT source, COUNT(*) n, COUNT(DISTINCT model) models FROM figure_refs GROUP BY source").all();
      return { stats: results };
    }
    default:
      throw new Error("Okänd op");
  }
}

// En godkänd annons med bekräftat modellnummer blir en referens (fotot ur R2).
export async function addOwnRefs(env, ids) {
  const list = (ids ?? []).map(String).filter(Boolean).slice(0, 200);
  if (!list.length) return 0;
  const { results } = await env.DB.prepare(
    `SELECT id, confirmed, model_number, images, result FROM ads WHERE status = 'Godkänd' AND id IN (${list.map((_, i) => `?${i + 1}`).join(", ")})`,
  )
    .bind(...list)
    .all();
  const base = String(env.IMAGE_BASE ?? "").replace(/\/$/, "");
  const refs = [];
  for (const a of results) {
    const model = String(a.confirmed || a.model_number || "").slice(0, 5);
    let l = null;
    try {
      l = JSON.parse(a.result ?? "null");
    } catch {}
    if (!/^\d{5}$/.test(model) || !l?.fig_vec || l.kind === "part") continue;
    let first = null;
    try {
      first = JSON.parse(a.images ?? "[]")[0] ?? null;
    } catch {}
    refs.push({ ref_key: `ad:${a.id}`, model, source: "egen", image_url: first ? (/^https?:/.test(first) ? first : `${base}/${first}`) : null, vec: l.fig_vec });
  }
  if (refs.length) await figrefs(env.DB, { op: "add", refs });
  return refs.length;
}
