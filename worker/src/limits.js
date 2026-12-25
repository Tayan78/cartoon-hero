// Skrivtak för databasen (rader per dygn, UTC), samlade här så att alla delar räknar lika.
export const DAILY_WRITE_BUDGET = 1_000_000; // Workers Paid: 50 milj. per månad – spärren skyddar mot loopar
export const SCOUT_DAILY_MAX = 5000; // Inköparen
export const ANALYSIS_DAILY_JOBS = 300; // analyser per dygn (högst ett Tradera-anrop var)
export const ANALYSIS_DAILY_ROWS = 5000; // analyskön
// Bildanalysen (worker-bild/). Containern kostar bara tid: 1 GiB minne och högst 1/4 processor.
// 2 000 s per dygn är högst 17 av de 25 GiB-timmar och 258 av de 375 processorminuter som ingår per månad.
export const IMAGE_DAILY_SECONDS = 2000;
export const IMAGE_SESSION_SECONDS = 240;
export const IMAGE_MIN_SECONDS = 90; // kortare omgång än så hinner inte bli klar: då vilar kön till nästa dygn
// Av dygnets tid sparas så här mycket åt Snabbvärdera: bakgrunden får aldrig ta allt. Taket är oförändrat.
export const IMAGE_MANUAL_RESERVE = 500;

// Så länge får en annons bilder vänta på att containern startar. Tiden är också prioriteten: kortast först.
// Schemat tittar varje minut, så "normal" börjar inom tre minuter.
export const IMAGE_WAIT_MS = { direkt: 0, normal: 2 * 60_000, lag: 30 * 60_000 };

// Högsta månadskostnad i dollar utöver Workers Paid för ett dygnstak (31 dygn, processorn fullt belastad).
// Priserna och det som ingår: developers.cloudflare.com/containers/platform/pricing
export function imageMonthlyUsd(secondsPerDay, days = 31) {
  const s = secondsPerDay * days;
  const over = (used, included) => Math.max(0, used - included);
  return over(s * 1, 25 * 3600) * 0.0000025 + over(s / 4, 375 * 60) * 0.00002 + over(s * 4, 200 * 3600) * 0.00000007;
}
