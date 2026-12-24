// Ett litet påhittat startpaket med samma form som det riktiga: källdatabas, manifest och bildarkiv.
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { crc32, deflateRawSync } from "node:zlib";

export const sha = (b) => createHash("sha256").update(b).digest("hex");

export function zip(files) {
  const parts = [];
  const dir = [];
  let at = 0;
  for (const [name, data] of Object.entries(files)) {
    const n = Buffer.from(name);
    const body = deflateRawSync(data);
    const h = Buffer.alloc(30);
    h.writeUInt32LE(0x04034b50, 0);
    h.writeUInt16LE(8, 8);
    h.writeUInt32LE(crc32(data), 14);
    h.writeUInt32LE(body.length, 18);
    h.writeUInt32LE(data.length, 22);
    h.writeUInt16LE(n.length, 26);
    const c = Buffer.alloc(46);
    c.writeUInt32LE(0x02014b50, 0);
    h.copy(c, 10, 8, 28);
    c.writeUInt16LE(n.length, 28);
    c.writeUInt32LE(at, 42);
    parts.push(h, n, body);
    dir.push(c, n);
    at += 30 + n.length + body.length;
  }
  const d = Buffer.concat(dir);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(Object.keys(files).length, 10);
  end.writeUInt32LE(d.length, 12);
  end.writeUInt32LE(at, 16);
  return Buffer.concat([...parts, d, end]);
}

const png = (i) => Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10]), Buffer.from(`testbild ${i}`)]);
const STORES = [["AA", "Affär A", "FI", "https://a.example"], ["BB", "Affär B", "FI", "https://b.example"], ["NN", "Winkel N", "NL", "https://n.example"]];
// [pid, titel, modell, ledtrådar, pris lågt, pris högt, i lager, bild, övrigt]
export const POSTS = [
  ["AA-1", "Schleich 13001 Testihevonen Felix - Second Hand", "13001", "", 8990, 8990, 1, 1],
  ["BB-1", "Schleich Testihevonen Felix 13001", "13001", "", 6499, 6499, 1, 2, { description: "käytetty" }],
  ["BB-2", "Schleich ori Felix", null, "13001", 6490, 6490, 1, 3],
  ["NN-1", "Test hengst 13001", "13001", "", 3295, 3795, 0, 4],
  ["NN-2", "Test hengst uit set 42001", "13001", "", 1500, 1500, 1, 5],
  ["AA-2", "Schleich 13002 Kaksonen", "13002", "", 1000, 1000, 1, 6], // två modeller har numret
  ["AA-3", "Schleich 13003 Varsa", "13003", "", 2000, 2000, 1, 7], // 13003 och 13004 har samma bild
  ["BB-3", "Schleich 13004 Tamma", "13004", "", 2100, 2100, 1, 7],
  ["AA-4", "Schleich 19999 Tuntematon", "19999", "", 900, 900, 1, 8], // finns inte i katalogen
  ["BB-4", "Lahjakortti", null, "", 0, 0, 1, null],
  ["AA-5", "Schleich 13001 Testihevonen", "13001", "", 12900, 12900, 1, 9, { tagged_new: 1 }],
];
export const ITEMS = [[1, "13001", "Testhäst hingst"], [2, "13002", "Tvilling A"], [3, "13002", "Tvilling B"], [4, "13003", "Föl"], [5, "13004", "Sto"], [6, "42001", "Hästset"]];

export function seedItems(sqlite) {
  const s = sqlite.prepare("INSERT INTO item (item_id, item_number, base_number, name_sv, title_sv, item_type) VALUES (?, ?, ?, ?, ?, 'figure')");
  for (const [id, n, name] of ITEMS) s.run(id, n, Number(n), name, `Schleich ${name} ${n}`);
}

export function sourcePackage({ posts = POSTS, snapshot = "2026-12-01" } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "startpaket-"));
  const file = join(dir, "s.sqlite");
  const db = new DatabaseSync(file);
  db.exec(`CREATE TABLE stores(store TEXT PRIMARY KEY,name TEXT,country TEXT,origin TEXT);
    CREATE TABLE products(pid TEXT PRIMARY KEY,store TEXT,source_id TEXT,title TEXT,description TEXT,category TEXT,url TEXT,sku TEXT,model_candidate TEXT,match_status TEXT,number_hints TEXT,tagged_new INTEGER,source_json TEXT);
    CREATE TABLE prices(pid TEXT PRIMARY KEY,observed_on TEXT,currency TEXT,low_cents INTEGER,high_cents INTEGER,available INTEGER,price_type TEXT);
    CREATE TABLE options(oid TEXT PRIMARY KEY,pid TEXT,label TEXT,price_cents INTEGER,available INTEGER,confirmed INTEGER,source_json TEXT);
    CREATE TABLE images(sha256 TEXT PRIMARY KEY,width INTEGER,height INTEGER,byte_count INTEGER);
    CREATE TABLE files(path TEXT PRIMARY KEY,sha256 TEXT,archive TEXT);
    CREATE TABLE product_images(pid TEXT,position INTEGER,path TEXT,source_url TEXT,role TEXT,alt TEXT);
    CREATE TABLE option_images(oid TEXT,path TEXT);
    CREATE TABLE unavailable_urls(store TEXT,url TEXT,http_status INTEGER);
    INSERT INTO options VALUES ('NN-1-a','NN-1','normaal',3795,0,1,'{}'),('NN-1-b','NN-1','beschadigd',3295,0,1,'{}');
    INSERT INTO unavailable_urls VALUES ('NN','https://n.example/weg',404);`);
  for (const s of STORES) db.prepare("INSERT INTO stores VALUES (?,?,?,?)").run(...s);
  const archives = { "bilder-1.zip": {}, "bilder-2.zip": {} };
  const rows = [];
  for (const [pid, title, model, hints, low, high, available, img, extra = {}] of posts) {
    const [store, source] = pid.split("-");
    db.prepare("INSERT INTO products VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)").run(pid, store, source, title, extra.description ?? "", "", `${STORES.find((s) => s[0] === store)[3]}/${source}`, null, model, "x", hints, extra.tagged_new ?? null, `{"id":"${source}"}`);
    db.prepare("INSERT INTO prices VALUES (?,?,'EUR',?,?,?,'listing')").run(pid, snapshot, low, high, available);
    if (!img) continue;
    const [archive, path, data] = [img <= 4 ? "bilder-1.zip" : "bilder-2.zip", `images/${img}.png`, png(img)];
    if (!archives[archive][path]) {
      archives[archive][path] = data;
      db.prepare("INSERT INTO images VALUES (?,10,10,?)").run(sha(data), data.length);
      db.prepare("INSERT INTO files VALUES (?,?,?)").run(path, sha(data), archive);
      rows.push([archive, path, sha(data), data.length, 10, 10, `external/schleich/sha256/${sha(data).slice(0, 2)}/${sha(data)}`].join(";"));
    }
    db.prepare("INSERT INTO product_images VALUES (?,0,?,NULL,'main',NULL)").run(pid, path);
  }
  const count = (t) => db.prepare(`SELECT COUNT(*) AS n FROM ${t}`).get().n;
  const counts = Object.fromEntries(["stores", "products", "prices", "images", "files", "product_images", "options"].map((t) => [t, count(t)]));
  db.close();
  writeFileSync(join(dir, "Schleich-master.zip"), zip({ "Schleich.sqlite": readFileSync(file) }));
  writeFileSync(join(dir, "r2-manifest.csv"), `\uFEFFarchive;path;sha256;bytes;width;height;r2_key\n${rows.join("\n")}\n`);
  for (const [name, files] of Object.entries(archives)) writeFileSync(join(dir, name), zip(files));
  const hash = (f) => sha(readFileSync(join(dir, f)));
  writeFileSync(join(dir, "manifest.json"), JSON.stringify({
    snapshot, counts, files: { "Schleich-master.zip": hash("Schleich-master.zip"), "r2-manifest.csv": hash("r2-manifest.csv") },
    archives: Object.fromEntries(Object.keys(archives).map((a) => [a, { sha256: hash(a), images: Object.keys(archives[a]).length }])),
  }));
  return { dir, archives };
}

// Den privata bildytan i minnet. Räknar skrivningar och kontrollerar summan som R2 gör.
export function memoryBucket() {
  const files = new Map();
  return {
    files, puts: 0,
    async put(key, data, { sha256 } = {}) {
      if (sha256 && sha(data) !== sha256) throw new Error("fel summa");
      this.puts++;
      files.set(key, Buffer.from(data));
    },
    head: async (k) => (files.has(k) ? { size: files.get(k).length } : null),
    get: async (k) => (files.has(k) ? { size: files.get(k).length, body: files.get(k) } : null),
  };
}
