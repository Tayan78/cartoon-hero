// Lokala kommandon för Blocket och Vinted. Gör inga nätanrop och skickar inga riktiga notiser.
//   node collector/cli.js demo [mapp]
//   node collector/cli.js import blocket|vinted <fil.json|fil.html> [--url <sökadressen>] [--dir <mapp>]
//   node collector/cli.js add <annonslänk> "<rubrik>" [pris i kr] [--dir <mapp>]
//   node collector/cli.js list [--dir <mapp>]
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { SOURCES, kr, parseItemUrl } from "../lib/external/contract.js";
import { addManual, queue, setLabel } from "../lib/external/compare.js";
import { previewHtml } from "./preview.js";
import { readPage, readRows } from "./read.js";
import { runSource } from "./run.js";
import { fileStore } from "./store.js";

const out = (...a) => console.log(...a);
const summary = (r) => (r.skipped ? `hoppades över (${r.reason ?? r.health?.last_error?.reason ?? r.skipped})` : `${r.baseline ? "tyst baslinje" : "jämförd"} · ${r.health.last_run.unique} annonser · ${r.health.new} nya · ${r.events.length} händelser · ${r.changed.length} skrivna rader`);

export async function demo(dir) {
  const { DEMO } = await import("../test/fixtures/external/build.js");
  let t = Date.parse("2026-12-22T18:00:00Z");
  const now = () => t;
  const sent = [];
  // Simulerad transport: "live" gäller bara den här låtsaskörningen.
  const send = async (m) => (sent.push(m), true);
  const settings = () => ({ mode: "live", alerts: true, ceilingKr: 500 });
  const rows = [];
  const runs = [];
  for (const source of Object.keys(SOURCES)) {
    out(`\n${SOURCES[source].name}`);
    const store = fileStore(join(dir, "data"), source, { now });
    const steps = [["1. Baslinje", 0], ["2. Ny sida", 1], ["3. Samma sida igen", 1]];
    for (const [name, page] of steps) {
      t += 60_000;
      const before = sent.length;
      const r = await runSource({ source, store, settings, send, now, read: async (meta) => readPage(source, { status: 200, ...DEMO[source][page] }, meta, t) });
      runs.push({ source, step: name, events: r.events ?? [], changed: r.changed?.length ?? 0, alerts: sent.length - before, health: r.health });
      out(`  ${name}: ${summary(r)}`);
      for (const e of r.events) out(`     ${e.type.padEnd(13)} ${e.key}  ${e.previous_ore != null ? `${kr(e.previous_ore)} → ` : ""}${kr(e.price_ore)}`);
      if (Object.keys(r.blocked ?? {}).length) out(`     ingen notis: ${Object.entries(r.blocked).map(([k, n]) => `${k} ${n}`).join(", ")}`);
      for (const m of sent.slice(before)) out(`     SIMULERAD NOTIS: ${m.title} · ${m.message.replace("\n", " · ")} · ${m.click}`);
    }
    // Märk det översta kortet: bedömningen syns först nu, och kortet lämnar kön.
    const top = queue(await store.load())[0];
    await store.withLock(async () => store.save(setLabel(await store.load(), top.key, "rakna", t)));
    const state = await store.load();
    out(`  4. Märkte ${top.key} som Relevant · ${queue(state).length} kvar att granska`);
    rows.push(state.rows[top.key], ...queue(state));
  }
  const file = join(dir, "kort.html");
  writeFileSync(file, previewHtml(rows));
  out(`\nMobilkort: ${file}\nNätanrop: 0 · riktiga notiser: 0`);
  return { runs, sent, rows, file };
}

async function main(argv) {
  const { positionals: [cmd, ...args], values } = parseArgs({ args: argv, allowPositionals: true, options: { dir: { type: "string", default: ".inkop" }, url: { type: "string" } } });
  if (cmd === "demo") {
    // Alltid en ny mapp, så att demon börjar från noll varje gång.
    const parent = args[0] ?? tmpdir();
    mkdirSync(parent, { recursive: true });
    return demo(mkdtempSync(join(parent, "inkop-demo-")));
  }
  if (cmd === "import") {
    const [source, file] = args;
    if (!Object.hasOwn(SOURCES, String(source)) || !file) throw new Error("Ange blocket eller vinted och en fil");
    const text = readFileSync(file, "utf8");
    const json = file.endsWith(".json");
    if (!json && !values.url) throw new Error("HTML kräver --url med adressen sidan sparades från (den kontrolleras, hämtas aldrig)");
    const read = async (meta) => (json ? readRows(source, JSON.parse(text), { ...meta, filter_version: "import-1", search_id: "import" }) : readPage(source, { url: values.url, html: text }, meta));
    const r = await runSource({ source, store: fileStore(values.dir, source), settings: () => ({ mode: "import", alerts: false }), read });
    out(`${SOURCES[source].name}: ${summary(r)}${r.detail ? ` – ${r.detail}` : ""}`);
    for (const e of r.events ?? []) out(`  ${e.type} ${e.key} ${kr(e.price_ore) ?? "pris saknas"}`);
    if (r.skipped) process.exitCode = 1;
    return;
  }
  if (cmd === "add") {
    const [url, title, price] = args;
    if (price != null && !/^\d{1,6}$/.test(price)) throw new Error("Priset ska vara hela kronor");
    const { source } = parseItemUrl(url);
    const store = fileStore(values.dir, source);
    const r = await store.withLock(async () => {
      const a = addManual(await store.load(), { url, title, price_ore: price == null ? null : Number(price) * 100 });
      if (!a.existed) await store.save(a.state);
      return a;
    });
    if (r.skipped) throw new Error("En annan körning pågår");
    return out(r.existed ? `Fanns redan: ${r.row.key}` : `Tillagd: ${r.row.key} (Manuell)`);
  }
  if (cmd === "list") {
    for (const source of Object.keys(SOURCES)) for (const row of queue(await fileStore(values.dir, source).load())) out(`${row.key}\t${kr(row.price_ore) ?? "–"}\t${row.title}`);
    return;
  }
  throw new Error("Kommandon: demo, import, add, list");
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href)
  main(process.argv.slice(2)).catch((err) => {
    console.error(`Fel: ${err.message}`);
    process.exitCode = 1;
  });
