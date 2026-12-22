// Lokal lagring för PR 1: en JSON-fil per källa och ett tidsbegränsat lås. Ersätts av D1 i PR 2.
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { SOURCES } from "../lib/external/contract.js";
import { emptyState } from "../lib/external/compare.js";

export const LOCK_MS = 2 * 60 * 1000;

export function fileStore(dir, source, { now = Date.now, lockMs = LOCK_MS } = {}) {
  if (!Object.hasOwn(SOURCES, source)) throw new Error("Okänd källa");
  mkdirSync(dir, { recursive: true });
  const file = join(dir, `${source}.json`);
  const lockFile = `${file}.lock`;
  const token = randomUUID();
  const readLock = () => {
    try {
      return JSON.parse(readFileSync(lockFile, "utf8"));
    } catch {
      return null;
    }
  };
  const take = () => {
    try {
      writeFileSync(lockFile, JSON.stringify({ token, expires: now() + lockMs }), { flag: "wx" });
      return true;
    } catch (err) {
      if (err.code === "EEXIST") return false;
      throw err;
    }
  };
  return {
    async load() {
      return existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : emptyState();
    },
    async save(state) {
      if (readLock()?.token !== token) throw new Error("Låset har gått till en annan körning");
      const tmp = `${file}.${token}.tmp`;
      writeFileSync(tmp, JSON.stringify(state, null, 1));
      renameSync(tmp, file);
    },
    // Aldrig två körningar samtidigt för samma källa. Ett lås som gått ut tas över.
    async withLock(fn) {
      if (!take()) {
        const held = readLock();
        if (held && held.expires > now()) return { skipped: "last" };
        const aside = `${lockFile}.${token}`;
        try {
          renameSync(lockFile, aside);
          rmSync(aside, { force: true });
        } catch {}
        if (!take()) return { skipped: "last" };
      }
      try {
        return await fn();
      } finally {
        if (readLock()?.token === token) rmSync(lockFile, { force: true });
      }
    },
  };
}

export function memoryStore(state = emptyState()) {
  let busy = false;
  return {
    load: async () => structuredClone(state),
    save: async (s) => void (state = structuredClone(s)),
    async withLock(fn) {
      if (busy) return { skipped: "last" };
      busy = true;
      try {
        return await fn();
      } finally {
        busy = false;
      }
    },
  };
}
