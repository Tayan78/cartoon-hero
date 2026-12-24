// Läser enskilda filer ur ett ZIP-arkiv utan att packa upp eller ladda hela arkivet.
import { closeSync, createReadStream, fstatSync, openSync, readSync } from "node:fs";
import { createHash } from "node:crypto";
import { inflateRawSync } from "node:zlib";

export function openZip(file) {
  const fd = openSync(file, "r");
  try {
    const size = fstatSync(fd).size;
    const read = (pos, len) => {
      const b = Buffer.alloc(len);
      if (pos < 0 || readSync(fd, b, 0, len, pos) !== len) throw new Error("ZIP-filen är avkortad");
      return b;
    };
    const tail = read(Math.max(0, size - 65557), Math.min(size, 65557));
    const at = tail.lastIndexOf(Buffer.from([0x50, 0x4b, 5, 6]));
    if (at < 0) throw new Error("Inte en ZIP-fil");
    const count = tail.readUInt16LE(at + 10);
    const dir = read(tail.readUInt32LE(at + 16), tail.readUInt32LE(at + 12));
    const entries = new Map();
    for (let p = 0, i = 0; i < count; i++) {
      if (dir.readUInt32LE(p) !== 0x02014b50) throw new Error("Trasig ZIP-katalog");
      const [nameLen, extra, comment] = [dir.readUInt16LE(p + 28), dir.readUInt16LE(p + 30), dir.readUInt16LE(p + 32)];
      const name = dir.toString("utf8", p + 46, p + 46 + nameLen);
      if (entries.has(name)) throw new Error(`Dubblett i ZIP-filen: ${name}`);
      entries.set(name, { method: dir.readUInt16LE(p + 10), packed: dir.readUInt32LE(p + 20), size: dir.readUInt32LE(p + 24), offset: dir.readUInt32LE(p + 42) });
      p += 46 + nameLen + extra + comment;
    }
    return {
      entries,
      // max skyddar mot filer som packar upp till något helt annat än manifestet säger.
      read(name, max) {
        const e = entries.get(name);
        if (!e) throw new Error("Filen saknas i arkivet");
        if (e.size > max || e.packed > max * 2) throw new Error(`Fel storlek (${e.size} av ${max} byte)`);
        const head = read(e.offset, 30);
        if (head.readUInt32LE(0) !== 0x04034b50) throw new Error("Trasig fil i arkivet");
        const data = read(e.offset + 30 + head.readUInt16LE(26) + head.readUInt16LE(28), e.packed);
        if (e.method === 0) return data;
        if (e.method === 8) return inflateRawSync(data, { maxOutputLength: Math.max(1, max) });
        throw new Error("Okänd packning");
      },
      close: () => closeSync(fd),
    };
  } catch (err) {
    closeSync(fd);
    throw err;
  }
}

export async function fileSha256(file) {
  const h = createHash("sha256");
  for await (const c of createReadStream(file, { highWaterMark: 1 << 20 })) h.update(c);
  return h.digest("hex");
}
