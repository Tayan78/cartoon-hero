// Modellkatalogen: din Schleich-katalog (D1 schleich) med försäljningsdata.
//   POST { action: "models", fresh? }   alla modeller (appen filtrerar och sorterar)
//   POST { action: "link" }             fast CSV-länk för Google Sheets (IMPORTDATA)
//   GET  ?key=…                         CSV (nyckeln ger bara den här exporten)
import { modelsCsv, exportKey, validKey } from "../lib/catalogcsv.js";
import { dbCatalog, dbConfigured } from "../lib/db.js";
import { checkAuth, json } from "../lib/http.js";

export async function POST(request) {
  const denied = checkAuth(request);
  if (denied) return denied;
  const body = await request.json().catch(() => ({}));
  if (!dbConfigured()) return json({ error: "Databasen är inte konfigurerad" }, 400);
  try {
    if (body.action === "link") return json({ ok: true, url: `${new URL(request.url).origin}/api/catalog?key=${exportKey()}` });
    if (body.action === "models") return json({ ok: true, ...(await dbCatalog({ op: "models", fresh: Boolean(body.fresh) })) });
    return json({ error: "Okänd action" }, 400);
  } catch (err) {
    return json({ error: err.message }, 502);
  }
}

export async function GET(request) {
  const url = new URL(request.url);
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
