// Vad ett kort visar i Inköparen. Bedömningen följer med först när du märkt annonsen
// (blind granskning). PR 2 lämnar ut den här formen till appen.
import { costs, itemUrl, kr } from "./contract.js";
import { sourceName } from "./assess.js";
import { inSwedish } from "./swedish.js";

const BASIS = { lot: "paketpris", unit: "styckpris", unknown: null };

export function cardView(row) {
  const c = costs(row);
  const sv = row.title ? inSwedish(row.title) : null;
  const base = {
    key: row.key,
    source: row.source,
    source_name: sourceName(row.source),
    url: itemUrl(row.source, row.external_id),
    title: row.title,
    title_sv: sv?.title ?? null,
    title_lang: sv?.lang ?? null,
    image: row.image_url ?? null,
    first_seen: row.first_seen,
    manual: row.origin === "manual",
    promoted: Boolean(row.promoted_first),
    price_text: kr(row.price_ore) ?? "Pris saknas",
    cost_text: [
      BASIS[row.price_basis],
      c.incl_fee_ore != null ? `${kr(c.incl_fee_ore)} inkl. avgift` : null,
      c.shipping_ore != null ? `${kr(c.shipping_ore)} frakt` : row.shipping_available ? "kan skickas, okänd frakt" : "okänd frakt",
      c.total_ore != null ? `totalt ${kr(c.total_ore)}` : null,
    ].filter(Boolean).join(" · "),
    area: row.area ?? null,
    missing: c.missing,
    label: row.label,
  };
  if (!row.label) return base;
  return {
    ...base,
    labeled_at: row.labeled_at,
    system: { tier: row.tier, group: row.group, reasons: row.reasons, counts: Object.fromEntries(Object.entries(row.counts).filter(([, v]) => v != null)), ambiguous: row.ambiguous, model_numbers: row.model_numbers, quick_gross_text: row.quick_gross_ore ? `${kr(row.quick_gross_ore)} brutto enligt tumregeln, före avgifter, frakt och osålda` : null },
  };
}

