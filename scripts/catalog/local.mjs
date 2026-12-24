// Lokal miljö: samma worker-kod mot en egen SQLite-fil och en mapp i stället för R2.
import { mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { dirname, join } from "node:path";
import { catalogD1 } from "../../test/helpers/fake-d1.js";
import { createImportKey, handleCatalogImport } from "../../worker/src/market-import.js";
import { httpTransport } from "./run.mjs";

export function dirBucket(dir) {
  const file = (key) => join(dir, key);
  const stat = (key) => {
    try {
      return statSync(file(key));
    } catch {
      return null;
    }
  };
  return {
    async put(key, data, { sha256 } = {}) {
      if (sha256 && createHash("sha256").update(data).digest("hex") !== sha256) throw new Error("Kontrollsumman stämmer inte");
      mkdirSync(dirname(file(key)), { recursive: true });
      writeFileSync(file(key), data);
    },
    head: async (key) => (stat(key) ? { size: stat(key).size } : null),
    get: async (key) => (stat(key) ? { size: stat(key).size, body: readFileSync(file(key)) } : null),
  };
}

export async function localTransport(dbFile) {
  const env = { CATALOG: catalogD1(dbFile), REFS: dirBucket(`${dbFile}-bilder`) };
  const { key } = await createImportKey(env.CATALOG);
  return httpTransport({ url: "http://lokal", key, fetchImpl: (u, init) => handleCatalogImport(new Request(u, init), env, new URL(u)) });
}
