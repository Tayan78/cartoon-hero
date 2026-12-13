// Tillfälligt: hämtar säljarens egna betyg och omdömen från Traderas API (bara läsning).
// Köparnas användarnamn skrivs aldrig ut – bara betyg, datum och text.
const H = { "X-App-Id": String(process.env.TRADERA_APP_ID), "X-App-Key": process.env.TRADERA_APP_KEY, Accept: "application/json" };
const get = async (p) => {
  const r = await fetch(`https://api.tradera.com${p}`, { headers: H, signal: AbortSignal.timeout(15000) });
  const t = await r.text();
  console.log(`\n== ${p.replace(/\d{5,}/, "{id}")} → ${r.status}`);
  try { return JSON.parse(t); } catch { console.log(t.slice(0, 300)); return null; }
};
const user = await get("/v4/users/by-alias/Joulupukkin");
if (!user?.id) process.exit(1);
console.log(JSON.stringify({ id: user.id, alias: user.alias, totalRating: user.totalRating }));
const info = await get(`/v4/users/${user.id}/seller-info`);
if (info) console.log(JSON.stringify({ totalRating: info.totalRating, positiveFeedbackPercent: info.positiveFeedbackPercent, detailedSellerRating: info.detailedSellerRating, isCompany: info.isCompany, hasShop: info.hasShop }));
const sum = await get(`/v4/users/${user.id}/feedback/summary`);
if (sum) console.log(JSON.stringify({ lastMonth: sum.lastMonth, lastSixMonth: sum.lastSixMonth, lastTwelveMonth: sum.lastTwelveMonth }));
const fb = await get(`/v4/users/${user.id}/feedback?role=Seller&maxNumberOfItems=40`);
if (Array.isArray(fb)) {
  console.log("antal hämtade", fb.length, "roller", [...new Set(fb.map((f) => f.feedbackRole))], "betyg", [...new Set(fb.map((f) => f.feedbackRating))]);
  for (const f of fb) console.log([String(f.created).slice(0, 10), f.feedbackRole, f.feedbackRating, (f.comment ?? "").replace(/\s+/g, " ").slice(0, 160)].join(" | "));
}
