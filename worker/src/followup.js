// Uppföljning av Blockets sökning utan sortering (docs/EXTERNA-KALLOR.md): räknas ur sparade
// annonser när Drift öppnas och skriver ingenting. 14 dagar efter bytet jämförs med tiden före.
import { SEARCH } from "../../collector/blocket.js";
import { SOURCES } from "../../lib/external/contract.js";

export const FOLLOW_DAYS = 14;
const DAY = 86400_000;
const FRESH_MIN = 24 * 60;
// Relevant = märkt Räkna, eller sorterad som möjligt parti och inte bortvald.
const relevant = (r) => r.label === "rakna" || (r.label !== "ointressant" && r.tier !== "lag");
const median = (xs) => {
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return !s.length ? null : s.length % 2 ? s[m] : Math.round((s[m - 1] + s[m]) / 2);
};

function period(rows, from, to) {
  const days = Math.max(0, to - from) / DAY;
  const ages = rows.map((r) => r.age).filter((x) => x != null);
  const rel = rows.filter(relevant).length;
  // Under ett dygn säger ett snitt per dygn ingenting.
  const rate = (n) => (days >= 1 ? Math.round((n / days) * 10) / 10 : null);
  return { from: new Date(from).toISOString(), days: Math.round(days * 10) / 10, new: rows.length, relevant: rel, new_per_day: rate(rows.length), relevant_per_day: rate(rel), fresh: ages.filter((a) => a <= FRESH_MIN).length, aged: ages.length, median_min: median(ages) };
}

export async function followUp(db, searches, now) {
  const key = (v) => `blocket/${SEARCH.search_id}/${v}`;
  const cur = searches[key(SEARCH.filter_version)];
  const old = searches[key(SOURCES.blocket.continues[SEARCH.filter_version])];
  if (!cur?.started_at || !old?.baseline_at) return null;
  const since = Date.parse(cur.started_at);
  const until = since + FOLLOW_DAYS * DAY;
  const start = Math.max(Date.parse(old.baseline_at), since - FOLLOW_DAYS * DAY);
  const { results } = await db
    .prepare("SELECT first_seen, tier, label, json_extract(data, '$.seen_age_min') AS age FROM scout_external WHERE source = 'blocket' AND origin = 'live' AND +first_seen >= ?1 AND +first_seen < ?2")
    .bind(new Date(start).toISOString(), new Date(until).toISOString())
    .all();
  // Första läsningen utan sortering visar äldre annonser som aldrig synts. De är en engångspost.
  const takeover = results.filter((r) => r.first_seen === cur.started_at).length;
  const after = results.filter((r) => r.first_seen > cur.started_at);
  const end = Math.min(now, until);
  const days = [];
  for (let t = Date.parse(cur.started_at.slice(0, 10)); t < end; t += DAY) {
    const day = new Date(t).toISOString().slice(0, 10);
    const rows = after.filter((r) => r.first_seen.startsWith(day));
    days.push({ day, new: rows.length, relevant: rows.filter(relevant).length });
  }
  return { since: cur.started_at, until: new Date(until).toISOString(), done: now >= until, takeover, before: period(results.filter((r) => r.first_seen < cur.started_at), start, since), after: period(after, since, end), days };
}
