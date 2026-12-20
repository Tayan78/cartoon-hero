// Fortsätt där du slutade (Hem): en referens till senaste aktiviteten, sparad automatiskt i
// telefonens användartillstånd. Bara stabila id:n (låda, inköp, mottagnings-ID, bildgrupp);
// aktuell status hämtas alltid på nytt när Hem visas.
const KEY = "home_resume";

export function setResume(r) {
  try {
    localStorage.setItem(KEY, JSON.stringify({ ...r, at: new Date().toISOString() }));
  } catch {}
}
export function getResume() {
  try {
    return JSON.parse(localStorage.getItem(KEY) || "null");
  } catch {
    return null;
  }
}
export function clearResume(match = () => true) {
  const r = getResume();
  if (!r || !match(r)) return;
  try {
    localStorage.removeItem(KEY);
  } catch {}
}
