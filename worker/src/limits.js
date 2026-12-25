// Skrivtak för databasen (rader per dygn, UTC), samlade här så att alla delar räknar lika.
export const DAILY_WRITE_BUDGET = 1_000_000; // Workers Paid: 50 milj. per månad – spärren skyddar mot loopar
export const SCOUT_DAILY_MAX = 5000; // Inköparen
export const ANALYSIS_DAILY_JOBS = 300; // analyser per dygn (högst ett Tradera-anrop var)
export const ANALYSIS_DAILY_ROWS = 5000; // analyskön
// Bildanalysen (worker-bild/). Containern kostar bara tid: 1 GiB minne och högst 1/4 processor.
// 2 000 s per dygn är högst 17 av de 25 GiB-timmar och 258 av de 375 processorminuter som ingår per månad.
export const IMAGE_DAILY_SECONDS = 2000;
export const IMAGE_SESSION_SECONDS = 240;
// Av dygnets tid sparas så här mycket åt Snabbvärdera: bakgrunden får aldrig ta allt. Taket är oförändrat.
export const IMAGE_MANUAL_RESERVE = 500;
