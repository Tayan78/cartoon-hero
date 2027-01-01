// Deploy-filtren: en fil som en tjänst importerar måste finnas i workflowens `paths`.
// Annars startar ingen deploy när den ändras, och Cloudflare kör kvar den gamla versionen.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { builtinModules } from "node:module";
import { dirname, join } from "node:path/posix";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const read = (file) => readFileSync(join(ROOT, file), "utf8");
const IMPORT = /^\s*(?:import|export)\s(?:[^"';]*?\sfrom\s*)?["']([^"']+)["']|\bimport\(\s*["']([^"']+)["']\s*\)/gm;

/** Alla filer i repot som nås från startfilen, och om något npm-paket används. */
function bundle(entry) {
  const files = new Set();
  let packages = false;
  const queue = [entry];
  while (queue.length) {
    const file = queue.pop();
    if (files.has(file)) continue;
    assert.ok(existsSync(join(ROOT, file)), `${file} saknas`);
    files.add(file);
    for (const m of read(file).matchAll(IMPORT)) {
      const spec = m[1] ?? m[2];
      if (spec.startsWith(".")) queue.push(join(dirname(file), spec));
      else if (!spec.startsWith("node:") && !spec.startsWith("cloudflare:") && !builtinModules.includes(spec)) packages = true;
    }
  }
  return { files, packages };
}

/** Filtren är antingen en exakt fil eller en hel mapp (mapp/**). */
const covers = (path, file) => (path.endsWith("/**") ? file.startsWith(path.slice(0, -2)) : file === path);

/** Filtren under on → push → paths. */
function pushPaths(workflow) {
  const block = read(workflow).match(/^ {2}push:\n(?: {4}.*\n)*? {4}paths:\n((?: {6}.*\n)+)/m);
  assert.ok(block, `hittar inte push → paths i ${workflow}`);
  return [...block[1].matchAll(/^ {6}- ["']?([^"'\s#]+)/gm)].map((m) => m[1]);
}

for (const [workflow, entry] of [
  [".github/workflows/deploy-watcher.yml", "worker/src/index.js"],
  [".github/workflows/deploy-bild.yml", "worker-bild/src/index.js"],
]) {
  test(`${workflow} deployar när något som ${entry} importerar ändras`, () => {
    const { files, packages } = bundle(entry);
    assert.ok(files.size > 10, "importerna följdes inte");
    if (packages) files.add("package-lock.json");
    const paths = pushPaths(workflow);
    const missing = [...files].filter((f) => !paths.some((p) => covers(p, f))).sort();
    assert.deepEqual(missing, [], `lägg till under paths i ${workflow}`);
  });
}
