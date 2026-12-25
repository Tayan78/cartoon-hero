// Lagringen i ett Durable Object, så mycket som koden använder: nycklarna i ordning, prefix och gräns.
export function fakeStorage() {
  const m = new Map();
  return {
    get: async (k) => structuredClone(m.get(k)),
    put: async (k, v) => void (typeof k === "object" ? Object.entries(k) : [[k, v]]).forEach(([a, b]) => m.set(a, structuredClone(b))),
    delete: async (k) => m.delete(k),
    list: async ({ prefix = "", limit = Infinity } = {}) => new Map([...m.keys()].filter((k) => k.startsWith(prefix)).sort().slice(0, limit).map((k) => [k, structuredClone(m.get(k))])),
  };
}
