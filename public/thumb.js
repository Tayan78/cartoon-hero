// Liten version av en egen annonsbild (api/thumb.js). Listorna får aldrig ladda hela foton:
// några hundra uppackade foton är mer minne än en iPhone ger appen.
const OWN = /^https:\/\/pub-[a-z0-9]+\.r2\.dev\/((?:ads|inv\/(?:tradera|vinted|items|people))\/[^?#]+\.jpe?g)$/i;

export function thumbUrl(url, w = 160) {
  const m = OWN.exec(url ?? "");
  return m ? `/api/thumb?src=${encodeURIComponent(m[1])}&w=${w}` : url;
}
