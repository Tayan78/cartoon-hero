// Modellkatalogen som CSV (Google Sheets, Excel) och den fasta exportlänken.
// Länken bär en egen nyckel som bara ger den här läsbara exporten – aldrig
// appens lösenord (APP_TOKEN) – så att den kan ligga i ett kalkylark.
import { createHmac, timingSafeEqual } from "node:crypto";

export const CSV_COLUMNS = [
  ["model", "Modellnr"], ["name", "Namn"], ["title_sv", "Föreslagen rubrik"], ["line", "Linje"], ["name_de", "Namn (tyska)"], ["group", "Djurgrupp"], ["breed", "Ras"], ["type", "Typ"],
  ["released", "Släppt"], ["retired", "Utgick"], ["status", "Status"], ["series", "Serie"], ["variants", "Varianter"],
  ["in_catalog", "I katalogen"], ["listings", "Annonser"], ["sold", "Sålda (enstaka)"], ["sold_any", "Sålda (alla)"], ["sold_90", "Sålda 90 dagar"],
  ["unsold", "Osålda"], ["sell_through", "Andel såld %"], ["median", "Median kr"], ["p25", "Undre kvartil kr"], ["p75", "Övre kvartil kr"],
  ["days_to_sell", "Dagar till såld"], ["active", "Till salu nu"], ["active_low", "Billigast nu kr"], ["last_sold", "Senast såld"],
  ["own_sold", "Du sålt"], ["own_sek", "Du sålt för kr"],
];

const cell = (v) => {
  if (v == null) return "";
  if (typeof v === "boolean") return v ? "ja" : "nej";
  const s = String(v);
  return /[",\n;]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

export function modelsCsv(models) {
  const head = CSV_COLUMNS.map(([, h]) => h).join(",");
  const rows = models.map((m) => CSV_COLUMNS.map(([k]) => cell(k === "last_sold" && m[k] ? String(m[k]).slice(0, 10) : m[k])).join(","));
  return `${head}\n${rows.join("\n")}\n`;
}

export function exportKey(secret = process.env.APP_TOKEN) {
  return createHmac("sha256", String(secret ?? "")).update("modellkatalog-csv").digest("hex").slice(0, 32);
}

export function validKey(key, secret = process.env.APP_TOKEN) {
  if (!secret) return false;
  const a = Buffer.from(String(key ?? ""));
  const b = Buffer.from(exportKey(secret));
  return a.length === b.length && timingSafeEqual(a, b);
}
