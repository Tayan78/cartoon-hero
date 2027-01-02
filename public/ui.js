// Delat av vyerna: ikoner i samma linjestil och begripliga fel.
const svg = (cls, d) => `<svg class="${cls}" viewBox="0 0 24 24" aria-hidden="true">${d}</svg>`;
// Ett steg vidare är alltid en pil. Saknad bild är alltid samma ram.
export const ARROW = svg("pa-arrow", '<path d="M9 5l7 7-7 7"/>');
export const CAMERA = svg("ico-in", '<path d="M4 8h3l2-3h6l2 3h3v11H4z"/><circle cx="12" cy="13" r="3.5"/>');
export const NO_IMG = `<span class="l-thumb l-nothumb">${svg("ico-in", '<rect x="4" y="5" width="16" height="14" rx="2"/><path d="M4 16l4.5-4 3.5 3 3-2.5 5 4"/>')}</span>`;

// Databasens råa fel säger inget om vad du ska göra.
export const felText = (text) => (/D1_ERROR|SQLITE|database is locked|overloaded|storage operation/i.test(String(text ?? "")) ? "Databasen svarar inte just nu. Försök igen om en stund." : text);

// Alla anrop till appens server går hit, så att en bruten kontakt alltid sägs likadant.
// Det är fortfarande ett TypeError: kön för uppladdningar känner igen nätfel på det.
export async function apiFetch(url, init) {
  try {
    return await fetch(url, init);
  } catch (err) {
    if (err?.name === "AbortError") throw err;
    throw new TypeError("Ingen kontakt. Kolla nätet och försök igen.");
  }
}
