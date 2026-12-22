// Skrivtak för databasen (rader per dygn, UTC), samlade här så att alla delar räknar lika.
export const DAILY_WRITE_BUDGET = 1_000_000; // Workers Paid: 50 milj. per månad – spärren skyddar mot loopar
export const SCOUT_DAILY_MAX = 5000; // Inköparen
