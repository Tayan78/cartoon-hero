// Modellkatalogen: din Schleich-katalog (D1 schleich) med försäljningsdata.
//   POST { action: "models", fresh? }   alla modeller (appen filtrerar och sorterar)
//   POST { action: "link" }             fast CSV-länk för Google Sheets (IMPORTDATA)
//   POST { action: "registry", op, … }  produktregistret (docs/PRODUKTREGISTER.md)
//   GET  ?image=<sha256>             privat referensbild (kräver appens lösenord)
//   GET  ?key=…                         CSV (nyckeln ger bara den här exporten)
import { modelsCsv, exportKey, validKey } from "../lib/catalogcsv.js";
import { dbCatalog, dbCatalogImage, dbConfigured } from "../lib/db.js";
import { checkAuth, json } from "../lib/http.js";

// Bara de här når registret; importen har en egen väg och nyckel.
const REGISTRY = new Set(["status", "search", "item", "prices", "title", "title_save", "resolve", "reference_images", "review", "review_save", "suggestions", "suggestion_reject", "import_key",
  "people", "person", "person_save", "person_remove", "person_image", "person_photo", "people_queue", "people_decide"]);

export async function POST(request) {
  const denied = checkAuth(request);
  if (denied) return denied;
  const body = await request.json().catch(() => ({}));
  if (!dbConfigured()) return json({ error: "Databasen är inte konfigurerad" }, 400);
  try {
    if (body.action === "link") return json({ ok: true, url: `${new URL(request.url).origin}/api/catalog?key=${exportKey()}` });
    if (body.action === "models") return json({ ok: true, ...(await dbCatalog({ op: "models", fresh: Boolean(body.fresh) })) });
    if (body.action === "registry" && REGISTRY.has(body.op)) {
      const { action: _, ...rest } = body;
      return json({ ok: true, ...(await dbCatalog(rest)) });
    }
    return json({ error: "Okänd action" }, 400);
  } catch (err) {
    return json({ error: err.message }, 502);
  }
}

export async function GET(request) {
  const url = new URL(request.url);
  if (url.searchParams.has("image")) {
    const denied = checkAuth(request);
    if (denied) return denied;
    const sha = url.searchParams.get("image");
    if (!/^[0-9a-f]{64}$/.test(sha)) return json({ error: "Ogiltig bild" }, 400);
    const res = await dbCatalogImage(sha).catch(() => null);
    if (!res?.ok) return json({ error: "Bilden finns inte" }, 404);
    return new Response(res.body, { headers: { "Content-Type": res.headers.get("content-type"), "X-Content-Type-Options": "nosniff", "Cache-Control": "private, max-age=86400", Vary: "x-app-token" } });
  }
  if (!validKey(url.searchParams.get("key"))) return new Response("Fel nyckel", { status: 403 });
  try {
    const { models } = await dbCatalog({ op: "models" });
    return new Response(modelsCsv(models), {
      headers: { "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": 'inline; filename="schleich-modeller.csv"', "Cache-Control": "no-store" },
    });
  } catch (err) {
    return new Response(`Fel: ${err.message}`, { status: 502 });
  }
}
