// Butikernas rubriker → sökbar text, slag av vara, skick och namnförslag. Bara regler, inga anrop.
export const LANGS = { sv: "svenska", fi: "finska", nl: "nederländska" };
export const LANG_OF = { FI: "fi", NL: "nl", SE: "sv" };

// "Fjordhäst" → "fjordhast". Samma omskrivning i databasen och i sökfrågan.
export const fold = (s) => String(s ?? "").normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();

const host = (u) => {
  try {
    return new URL(u).hostname.replace(/^www\./, "");
  } catch {
    return null;
  }
};

// Vad erbjudandet är. Bara "figur" och "set" kan jämföras med en modell i katalogen.
export function listingKind({ title = "", category = "", url = null, origin = null, type = null }) {
  const t = fold(title);
  const cats = String(category ?? "").toLowerCase();
  if (type === "external" || (url && origin && host(url) !== host(origin))) return "extern";
  if (/\b(lahjakortti|cadeaubon|cadeaukaart|giftcard|gift card|presentkort)\b/.test(t)) return "presentkort";
  if (/merchandise|sleutelhanger/.test(cats) || /\b(sleutelhanger|avaimenpera)\b/.test(t)) return "merch";
  if (/\b(uit|van) (de |het |een )?(\p{L}+ )?set\b|\bsetista\b/u.test(t)) return "del_av_set";
  if (/\bsetit\b/.test(cats) || /\b(set|setti|settia|setit|sets|paketti|pakket)\b/.test(t)) return "set";
  if (/tarvikkeet|varusteet|accessoires|tuig/.test(cats)) return "tillbehor";
  return "figur";
}

// En märkt nyvara är ny. Avsaknad av märkning bevisar inte att den är begagnad.
export function condition({ tagged_new, title = "", description = "", category = "" }) {
  if (tagged_new === 1) return "ny";
  return /second ?hand|kaytetty|tweedehands|gebruikt/.test(fold(`${title} ${category} ${description}`)) ? "begagnad" : "okant";
}

// Säljarens löften, skick och kampanjer hör inte till modellens namn.
const NOISE = [
  /\bsecond ?hand\b/giu, /\blue kuvaus\b/giu, /\bkäytetty\b/giu, /\bharvinainen\b/giu, /\buutuus\b/giu, /\bloppu(nut|unmyyty)\b/giu,
  /\btweedehands\b/giu, /\bnieuw!?(?=\s|$)/giu, /\bzeldzaam\b/giu, /\buitverkocht\b/giu, /\baanbieding\b/giu, /\bsale\b/giu, /\b(licht )?beschadigd\b/giu, /\bmet label\b/giu, /\bale\b/giu,
];
export function cleanName(title, number) {
  let s = String(title ?? "").replace(/schleich®?/giu, " ");
  for (const n of [number, String(number ?? "").match(/^\d+/)?.[0]].filter(Boolean)) s = s.split(n).join(" ");
  for (const re of NOISE) s = s.replace(re, " ");
  s = s.replace(/[()[\]!*]/g, " ").replace(/\s+/g, " ").replace(/^[\s\-–,.:/]+|[\s\-–,.:/]+$/g, "").replace(/\s[-–]\s(?=[-–])/g, " ").trim();
  return s.length >= 3 && /\p{L}{3}/u.test(s) ? s[0].toUpperCase() + s.slice(1) : null;
}
export const makeTitle = (name, number) => `Schleich ${name} ${number}`.replace(/\s+/g, " ").trim();

// Vanligaste namnet bland butikerna vinner; annars butikerna i bokstavsordning. rows: [{ pid, title }]
export function suggestName(rows, number) {
  const by = new Map();
  for (const r of [...rows].sort((a, b) => (a.pid < b.pid ? -1 : 1))) {
    const name = cleanName(r.title, number);
    if (!name) continue;
    const cur = by.get(fold(name)) ?? { name, pid: r.pid, n: 0 };
    cur.n++;
    by.set(fold(name), cur);
  }
  return [...by.values()].sort((a, b) => b.n - a.n)[0] ?? null;
}
