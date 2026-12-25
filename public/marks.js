// Figurerna på Snabbvärderas bilder och dina rättelser (docs/SNABBVARDERA.md). Ren logik, gemensam för
// telefonen och servern. Systemets figurer (agent.figures) ändras aldrig: rättelserna ligger bredvid.
//
// agent.figures = [{ id, i, b, g, s, v, m, ms }]   i = bildens plats, b = [x0, y0, x1, y1] i andelar av bilden
// marks = { basis, reviewed, edits: [{ id, g, b?, model?, price_ore?, ref? }] }
//   g = din grupp, null = ingen figur, samma som systemets = bekräftad.
//   reviewed = bilder där du gått igenom alla figurer. b finns bara på figurer du lagt till.
//   id = "bild.nummer" och byter aldrig figur, så att modell, pris och referensbild kan kopplas till den.
export const GROUPS = {
  horse: { name: "Häst", letter: "H", field: "horses" },
  foal: { name: "Föl", letter: "F", field: "foals" },
  rider: { name: "Ryttare", letter: "R", field: "riders" },
  person: { name: "Människa", letter: "M", field: "people" },
  other: { name: "Övrigt", letter: "Ö", field: "unknown" },
};
export const MAX_EDITS = 400;
export const blankMarks = () => ({ basis: null, reviewed: [], edits: [] });

const number = (id) => Number(id.split(".")[1]);
const imageOf = (id) => Number(id.split(".")[0]);
// Hittad med tvekan, eller referensbilderna är oense om gruppen, och inte bekräftad av dig.
export const unsure = (f) => !f.added && !f.sure && (f.s < 0.5 || f.v < 0.6);

// Alla figurer som de är nu: { …systemets uppgifter, no, ai: systemets grupp, g: gällande grupp, sure, added }.
// sure = du har ändrat eller bekräftat figuren, eller gått igenom hela bilden.
export function figures(agent, marks) {
  const edits = new Map((marks?.edits ?? []).map((e) => [e.id, e]));
  const out = (agent.figures ?? []).map((f) => {
    const e = edits.get(f.id);
    edits.delete(f.id);
    return { ...f, no: number(f.id), ai: f.g, g: e ? e.g : f.g, sure: Boolean(e || marks?.reviewed.includes(f.i)), added: false };
  });
  for (const e of edits.values()) if (e.b) out.push({ id: e.id, i: imageOf(e.id), b: e.b, no: number(e.id), ai: null, g: e.g, sure: true, added: true });
  return out;
}

// Bilden kalkylen räknar på. null = alla, när bilderna visar olika grupper.
export const basisOf = (agent, marks) => (agent.basis == null ? null : (marks?.basis ?? agent.basis));
export const counts = (agent, marks, i) => (basisOf(agent, marks) ?? i) === i;

// Medan bilder återstår kan systemet byta bild. Din första rättelse eller genomgång låser den som gäller nu,
// så att arbetet inte faller ur kalkylen. Du kan byta själv. Summeras bilderna finns inget att låsa.
export const lockBasis = (agent, marks) => (agent.basis != null && marks.basis == null && (marks.edits.length || marks.reviewed.length) ? { ...marks, basis: agent.basis } : marks);
// Är varje bild som räknas genomgången? En bild som inte gick att läsa går inte att gå igenom.
export const allReviewed = (agent, marks) => agent.sizes.every((_, i) => !counts(agent, marks, i) || marks.reviewed.includes(i));

export function tally(agent, marks) {
  const n = { horses: 0, foals: 0, riders: 0, people: 0, unknown: 0 };
  for (const f of figures(agent, marks)) if (f.g && counts(agent, marks, f.i)) n[GROUPS[f.g].field]++;
  return n;
}

// Byt grupp, eller ta bort med g = null. Systemets egen grupp bekräftar figuren, eller ångrar en rättelse.
export function setGroup(agent, marks, id, g) {
  const f = figures(agent, marks).find((x) => x.id === id);
  if (!f) return marks;
  const old = marks.edits.find((e) => e.id === id);
  const rest = marks.edits.filter((e) => e.id !== id);
  return { ...marks, edits: !f.added && old && old.g !== g && g === f.ai ? rest : [...rest, { ...old, id, g }] };
}

// En missad figur. Numret fortsätter efter bildens högsta och återanvänds inte.
export function addFigure(agent, marks, i, b, g = "horse") {
  const last = Math.max(0, ...figures(agent, marks).filter((f) => f.i === i).map((f) => f.no));
  const id = `${i}.${last + 1}`;
  return { id, marks: { ...marks, edits: [...marks.edits, { id, g, b: b.map((v) => Math.round(v * 1000) / 1000) }] } };
}
