// Läser D1-databasen "schleich" (bara läsning): tabeller, kolumner, antal rader och exempelrader.
import { execFileSync } from "node:child_process";

const W = ["--yes", "wrangler@4.150.0"];
const run = (args) => execFileSync("npx", [...W, ...args], { cwd: "worker", maxBuffer: 64 * 1024 * 1024 }).toString();
const q = (sql) => {
  try {
    return JSON.parse(run(["d1", "execute", "schleich", "--remote", "--json", "--command", sql]))[0].results;
  } catch (err) {
    return [{ error: String(err.stderr || err.message).slice(0, 400) }];
  }
};
try {
  console.log("DATABASER:", run(["d1", "list", "--json"]));
} catch (err) {
  console.log("d1 list:", String(err.stderr || err.message).slice(0, 300));
}
const tables = q("SELECT name, sql FROM sqlite_master WHERE type IN ('table','view') AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%' AND name != 'd1_migrations'");
console.log("TABELLER:", JSON.stringify(tables, null, 2));
for (const t of tables) {
  if (!t.name) continue;
  const n = q(`SELECT COUNT(*) AS n FROM "${t.name}"`);
  const sample = q(`SELECT * FROM "${t.name}" LIMIT 5`);
  console.log(`\n=== ${t.name}: ${JSON.stringify(n)}\n${JSON.stringify(sample, null, 2).slice(0, 6000)}`);
}
