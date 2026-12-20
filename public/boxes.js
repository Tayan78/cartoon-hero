// Lådkoder: bokstav = kolumn från vänster, siffra = rad uppifrån. A1 överst till vänster,
// A2 direkt under, B1 direkt till höger. Ingen lagerkonfiguration krävs.
//
// Används både i appen (förslag även utan nät) och i workern (kontroll vid bekräftelse),
// så att båda räknar likadant.

// Normaliserad kod: versaler utan mellanslag ("a 2" → "A2"). Befintliga koder som A01
// behålls som de är; jämförelsen nedan ser A01 och A1 som samma låda.
export const normBox = (v) => String(v ?? "").toUpperCase().replace(/\s+/g, "").slice(0, 20) || null;

// { col: "A", row: 2 } för koder av typen A2 och A02 (en bokstav per kolumn). Andra koder
// (IN01, B-HYLLA, STALL-1) är egna platser och påverkar inte förslagen.
export function parseBox(v) {
  const m = /^([A-Z])0*(\d{1,3})$/.exec(normBox(v) ?? "");
  return m ? { col: m[1], row: Number(m[2]) } : null;
}

// Samma fysiska låda trots olika skrivsätt (A1 och A01).
export function sameBox(a, b) {
  const x = parseBox(a);
  const y = parseBox(b);
  return x && y ? x.col === y.col && x.row === y.row : normBox(a) === normBox(b);
}

// Naturlig sortering: A2 före A10, A-kolumnen före B.
export function boxCompare(a, b) {
  const x = parseBox(a);
  const y = parseBox(b);
  if (x && y) return x.col.localeCompare(y.col) || x.row - y.row;
  if (x) return -1;
  if (y) return 1;
  return String(a ?? "").localeCompare(String(b ?? ""), "sv", { numeric: true });
}

// Nästa kolumn till höger; efter Z börjar det om på A.
export const nextColumn = (col) => String.fromCharCode(65 + (((col || "A").charCodeAt(0) - 64) % 26));

// Första lediga rad i kolumnen. taken = koder som har innehåll eller är upptagna i utkast.
// A1 och A3 upptagna → A2. Utan fastställd hyllhöjd fortsätter kolumnen nedåt.
export function nextFree(taken, col = "A") {
  const used = new Set();
  for (const t of taken ?? []) {
    const p = parseBox(t);
    if (p && p.col === col) used.add(p.row);
  }
  let row = 1;
  while (used.has(row)) row++;
  return `${col}${row}`;
}

// Kolumnen att fortsätta i: den senast använda lådans, annars A.
export const columnOf = (v) => parseBox(v)?.col ?? null;

// Befintliga koder som kan vara samma låda men skrivs annorlunda (A01 när du skrev A1).
export function lookalikes(code, existing) {
  const n = normBox(code);
  return [...new Set((existing ?? []).filter((e) => e && normBox(e) !== n && sameBox(e, n)))];
}
