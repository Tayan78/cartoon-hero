// Import till produktregistret. Se docs/PRODUKTREGISTER.md.
//   node scripts/catalog-import.mjs <kommando> --env local|prod --data <startpaketet> [--archives <mapp>]
// Kommandon: dry-run, metadata, activate, images, status, rollback
//   local  --db <fil.sqlite>   en egen testdatabas och en mapp i stället för R2
//   prod   nyckeln ur CATALOG_IMPORT_KEY (eller tillagd av miljöns proxy); --url för en annan adress
import { parseArgs } from "node:util";
import { dryRun, httpTransport, importImages, importRows } from "./catalog/run.mjs";
import { readSource } from "./catalog/source.mjs";

const { values: o, positionals } = parseArgs({
  allowPositionals: true,
  options: { env: { type: "string" }, data: { type: "string" }, archives: { type: "string" }, db: { type: "string" }, url: { type: "string" }, limit: { type: "string" }, version: { type: "string" } },
});
const cmd = positionals[0];
const print = (x) => console.log(JSON.stringify(x, null, 1));
const fail = (m) => {
  console.error(`Fel: ${m}`);
  process.exit(1);
};

if (!["dry-run", "metadata", "activate", "images", "status", "rollback"].includes(cmd)) fail("Kommando saknas (dry-run, metadata, activate, images, status, rollback)");
if (!["local", "prod"].includes(o.env)) fail("Ange --env local eller --env prod");
if (o.env === "local" && !o.db) fail("Ange --db för den lokala databasen");
if (["dry-run", "metadata", "images"].includes(cmd) && !o.data) fail("Ange --data (mappen med manifest.json)");

const t = o.env === "local"
  ? await (await import("./catalog/local.mjs")).localTransport(o.db)
  : httpTransport({ url: o.url || process.env.DATA_URL || "https://loppis-bevakning.loppis.workers.dev", key: process.env.CATALOG_IMPORT_KEY });

try {
  if (cmd === "status") print(await t.send("status"));
  if (cmd === "rollback") print(await t.send("rollback"));
  if (cmd === "activate") {
    const { runs } = await t.send("status");
    const version = Number(o.version) || runs.at(-1)?.version;
    const r = await t.send("activate", { version });
    print(r);
    if (!r.activated) process.exitCode = 1;
  }
  if (o.data && ["dry-run", "metadata", "images"].includes(cmd)) {
    const src = await readSource(o.data);
    if (cmd === "dry-run") print(await dryRun(t, src, o.data));
    if (cmd === "metadata") print(await importRows(t, src, { log: console.error }));
    if (cmd === "images") {
      const r = await importImages(t, src.manifest, o.archives ?? o.data, { limit: Number(o.limit) || Infinity, log: console.error });
      print(r);
      if (r.problems.length) process.exitCode = 1;
    }
  }
} catch (err) {
  fail(err.message);
}
