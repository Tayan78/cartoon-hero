// Minimal D1 över node:sqlite (samma motor som D1), med alla migreringar i ordning.
import { readdirSync, readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";

const DIR = new URL("../../worker/migrations/", import.meta.url);
const MIGRATIONS = readdirSync(DIR).filter((f) => f.endsWith(".sql")).sort();

export function fakeD1() {
  const sqlite = new DatabaseSync(":memory:");
  for (const f of MIGRATIONS) sqlite.exec(readFileSync(new URL(f, DIR), "utf8"));
  return wrap(sqlite);
}

// Katalogdatabasen "schleich": tabellerna som finns sedan tidigare plus appens migreringar.
export function catalogD1(file = ":memory:") {
  const sqlite = new DatabaseSync(file);
  sqlite.exec(readFileSync(new URL("./catalog-base.sql", import.meta.url), "utf8"));
  const dir = new URL("../../worker/migrations-catalog/", import.meta.url);
  for (const f of readdirSync(dir).filter((x) => x.endsWith(".sql")).sort()) sqlite.exec(readFileSync(new URL(f, dir), "utf8"));
  return wrap(sqlite);
}

// Minimal D1: prepare().bind().all()/run() och batch() i en transaktion.
function wrap(sqlite) {
  const prepare = (sql) => {
    let params = [];
    const s = {
      bind: (...p) => ((params = p), s),
      all: async () => ({ results: sqlite.prepare(sql).all(...params) }),
      run: async () => (sqlite.prepare(sql).run(...params), { success: true }),
    };
    return s;
  };
  // D1 kör en batch i taget per databas: köa dem, så att två samtidiga anrop inte blandas.
  let queue = Promise.resolve();
  const batch = (list) => {
    const run = queue.then(() => runBatch(list));
    queue = run.catch(() => {});
    return run;
  };
  const runBatch = async (list) => {
    sqlite.exec("BEGIN");
    try {
      const out = [];
      for (const st of list) out.push(await st.all());
      sqlite.exec("COMMIT");
      return out;
    } catch (err) {
      sqlite.exec("ROLLBACK");
      throw err;
    }
  };
  return { prepare, batch, sqlite };
}

// Insamlingens beroenden mot den riktiga worker-koden.
export async function dataApi(db) {
  const { recordRun } = await import("../../worker/src/monitor.js");
  const { sellerList, upsertListings, upsertSellers } = await import("../../worker/src/data.js");
  return {
    list: (o = {}) => sellerList(db, o).then((d) => d.sellers),
    put: (table, rows) => (table === "sellers" ? upsertSellers(db, rows) : upsertListings(db, rows)),
    latest: (name) => recordRun(db, { latest: name }).then((d) => d.run),
    run: (body) => recordRun(db, body).then((d) => d.id),
  };
}
