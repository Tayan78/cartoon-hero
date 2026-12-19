// Fördelning i heltalsören som alltid summerar exakt.

// Jämnt på n poster. Restören går till de första i den ordning som ges
// (anroparen sorterar stabilt, t.ex. på lager-ID).
export function splitEven(total, n) {
  if (!(n > 0)) throw new Error("Kan inte fördela på noll exemplar");
  const t = Math.round(total);
  const base = Math.floor(t / n);
  const rest = t - base * n;
  return Array.from({ length: n }, (_, i) => base + (i < rest ? 1 : 0));
}

// Proportionellt mot vikter (t.ex. radbelopp). Jämnt om vikterna summerar till noll.
// Restören fördelas efter störst decimaldel, vid lika efter ordningen.
export function splitProportional(total, weights) {
  const n = weights.length;
  if (!n) return [];
  const w = weights.map((x) => Math.max(0, Number(x) || 0));
  const sum = w.reduce((a, b) => a + b, 0);
  if (!sum) return splitEven(total, n);
  const t = Math.round(total);
  const exact = w.map((x) => (t * x) / sum);
  const out = exact.map(Math.floor);
  let rest = t - out.reduce((a, b) => a + b, 0);
  const order = exact.map((x, i) => [x - Math.floor(x), i]).sort((a, b) => b[0] - a[0] || a[1] - b[1]);
  for (let k = 0; rest > 0; k = (k + 1) % n, rest--) out[order[k][1]]++;
  return out;
}

export const toOre = (kr) => (kr == null || kr === "" || !Number.isFinite(Number(kr)) ? null : Math.round(Number(kr) * 100));
