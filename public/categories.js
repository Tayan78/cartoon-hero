// Mottagningens kategorier. Används av både appen och workern, så att båda räknar likadant.
//
// Kategorin säger vad figuren är. Premium (⭐) är en egenskap för sig. De ekonomiska
// grupperna bakom kulisserna är oförändrade och styr klass, fotoordning och prissteg:
//   premium   = figur med ⭐      standard = figur utan ⭐      tillbehor = tillbehör
export const CATEGORIES = {
  hast: { label: "Häst", one: "häst", many: "hästar" },
  fol: { label: "Föl", one: "föl", many: "föl" },
  bayala_hast: { label: "Bayala häst", one: "Bayala häst", many: "Bayala hästar" },
  bayala_fol: { label: "Bayala föl", one: "Bayala föl", many: "Bayala föl" },
  ryttare: { label: "Ryttare", one: "ryttare", many: "ryttare", person: true, star: true },
  manniska: { label: "Övriga människor", one: "övrig människa", many: "övriga människor", person: true },
  djur: { label: "Övriga djur", one: "övrigt djur", many: "övriga djur" },
  tillbehor: { label: "Tillbehör", one: "tillbehör", many: "tillbehör", hint: "säljbara sadlar, träns, täcken" },
};
// Antal utan kategori. Standard är "Övrigt" i mottagningen. Premium finns bara i äldre utkast.
export const LEGACY = { premium: { label: "Premium (utan kategori)", one: "premium", many: "premium" }, standard: { label: "Övrigt (utan kategori)", one: "övrig", many: "övriga" } };
export const LARGE_CATS = { stall: "Stall och byggnader", fordon: "Fordon" };
export const COUNTED = Object.keys(CATEGORIES).filter((k) => !CATEGORIES[k].person); // räknas med ett enda antal
export const PERSONS = Object.keys(CATEGORIES).filter((k) => CATEGORIES[k].person); // räknas per modell
export const GROUP_KEYS = ["premium", "standard", "tillbehor"];
export const PERSON_ID = /^R\d{4,6}$/;

export const categoryLabel = (k) => CATEGORIES[k]?.label ?? LARGE_CATS[k] ?? null;
export const groupOf = (category, star) => (category === "tillbehor" ? "tillbehor" : star ? "premium" : "standard");

const n0 = (v) => Math.max(0, Math.round(Number(v) || 0));

// En lådrad som delrader: { grp, category, person_id, person_name, n }. Samma figur finns
// bara i en delrad, så summan räknar aldrig något två gånger. ⭐ blir en egen delrad.
export function rowLines(row) {
  const out = [];
  const add = (category, n, star, person) => {
    const stars = category === "tillbehor" ? 0 : Math.min(n0(n), n0(star));
    for (const [count, starred] of [[stars, true], [n0(n) - stars, false]]) {
      if (count) out.push({ grp: groupOf(category, starred), category, person_id: person?.id ?? null, person_name: person?.name ?? null, n: count });
    }
  };
  for (const k of Object.keys(LEGACY)) if (n0(row?.counts?.[k])) out.push({ grp: k, category: null, person_id: null, person_name: null, n: n0(row.counts[k]) });
  for (const k of ["hast", "fol", "bayala_hast", "bayala_fol"]) add(k, row?.counts?.[k], row?.star?.[k]);
  for (const cat of PERSONS) for (const p of row?.people ?? []) if (p.cat === cat) add(cat, p.n, p.star, p);
  for (const k of ["djur", "tillbehor"]) add(k, row?.counts?.[k], row?.star?.[k]);
  return out;
}
export const sumLines = (lines, match = () => true) => lines.reduce((a, l) => a + (match(l) ? l.n : 0), 0);
export const rowTotal = (row) => sumLines(rowLines(row));

// "13 hästar (3 ⭐), 5 ryttare (3 Milla, 2 oidentifierade)"
export function linesText(lines) {
  const bits = [];
  for (const [k, c] of [...Object.entries(LEGACY), ...Object.entries(CATEGORIES)]) {
    const mine = lines.filter((l) => (l.category ?? l.grp) === k);
    const n = sumLines(mine);
    if (!n) continue;
    const star = c.person || !CATEGORIES[k] ? 0 : sumLines(mine, (l) => l.grp === "premium");
    const names = new Map();
    if (c.person) for (const l of mine) names.set(l.person_id, { name: l.person_name, n: (names.get(l.person_id)?.n ?? 0) + l.n });
    const who = [...names].filter(([id]) => id).map(([, p]) => `${p.n} ${p.name}`);
    const unknown = names.get(null)?.n;
    if (who.length && unknown) who.push(`${unknown} oidentifierad${unknown === 1 ? "" : "e"}`);
    const extra = star ? `${star} ⭐` : who.join(", ");
    bits.push(`${n} ${n === 1 ? c.one : c.many}${extra ? ` (${extra})` : ""}`);
  }
  return bits.join(", ");
}
