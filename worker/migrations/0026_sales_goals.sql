-- Försäljningsmål per år (Hem). Bara tillägg. Ett sparat mål skrivs bara när du sparar det;
-- startförslaget för 2027 lagras aldrig automatiskt.
CREATE TABLE IF NOT EXISTS sales_goals (
  year INTEGER PRIMARY KEY,
  months TEXT NOT NULL,      -- JSON med tolv belopp i kronor (jan–dec)
  updated_at TEXT NOT NULL
);
