// Läser en zip-fil bit för bit (File.slice), så även Vinteds exportfil på flera hundra MB
// går bra i telefonen: bara innehållsförteckningen och de bilder som behövs läses in.
// Klarar lagrade och komprimerade (deflate) filer samt zip64.

const u16 = (v, o) => v.getUint16(o, true);
const u32 = (v, o) => v.getUint32(o, true);
const u64 = (v, o) => Number(v.getBigUint64(o, true));

async function view(file, start, end) {
  return new DataView(await file.slice(start, end).arrayBuffer());
}

export async function zipEntries(file) {
  const tailLen = Math.min(file.size, 65557);
  const tailStart = file.size - tailLen;
  const tail = await view(file, tailStart, file.size);
  let eocd = -1;
  for (let i = tailLen - 22; i >= 0; i--) {
    if (u32(tail, i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error("Filen är ingen zip-fil");
  let count = u16(tail, eocd + 10);
  let cdSize = u32(tail, eocd + 12);
  let cdOffset = u32(tail, eocd + 16);
  if ((count === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) && eocd >= 20 && u32(tail, eocd - 20) === 0x07064b50) {
    const at = u64(tail, eocd - 20 + 8);
    const z = await view(file, at, at + 56);
    if (u32(z, 0) !== 0x06064b50) throw new Error("Trasig zip64-fil");
    count = u64(z, 32);
    cdSize = u64(z, 40);
    cdOffset = u64(z, 48);
  }
  const cd = await view(file, cdOffset, cdOffset + cdSize);
  const dec = new TextDecoder();
  const entries = [];
  let p = 0;
  for (let n = 0; n < count && p + 46 <= cd.byteLength; n++) {
    if (u32(cd, p) !== 0x02014b50) throw new Error("Trasig innehållsförteckning i zip-filen");
    const method = u16(cd, p + 10);
    let compSize = u32(cd, p + 20);
    let size = u32(cd, p + 24);
    const nameLen = u16(cd, p + 28);
    const extraLen = u16(cd, p + 30);
    const commentLen = u16(cd, p + 32);
    let offset = u32(cd, p + 42);
    const name = dec.decode(new Uint8Array(cd.buffer, cd.byteOffset + p + 46, nameLen));
    // zip64: de fält som är 0xffffffff ligger i extrafältet 0x0001, i ordningen storlek, komprimerad, offset.
    let e = p + 46 + nameLen;
    const extraEnd = e + extraLen;
    while (e + 4 <= extraEnd) {
      const id = u16(cd, e);
      const len = u16(cd, e + 2);
      if (id === 0x0001) {
        let q = e + 4;
        if (size === 0xffffffff) (size = u64(cd, q)), (q += 8);
        if (compSize === 0xffffffff) (compSize = u64(cd, q)), (q += 8);
        if (offset === 0xffffffff) offset = u64(cd, q);
      }
      e += 4 + len;
    }
    if (!name.endsWith("/")) entries.push({ name, method, compSize, size, offset });
    p = extraEnd + commentLen;
  }
  return entries;
}

export async function readEntry(file, entry, type = "") {
  const head = await view(file, entry.offset, entry.offset + 30);
  if (u32(head, 0) !== 0x04034b50) throw new Error(`Trasig fil i zip: ${entry.name}`);
  const start = entry.offset + 30 + u16(head, 26) + u16(head, 28);
  const raw = file.slice(start, start + entry.compSize);
  if (entry.method === 0) return new Blob([raw], { type });
  if (entry.method !== 8) throw new Error(`Okänd komprimering i zip: ${entry.name}`);
  const out = await new Response(raw.stream().pipeThrough(new DecompressionStream("deflate-raw"))).arrayBuffer();
  return new Blob([out], { type });
}

// Vinteds export: bilderna till en annons ligger i photos/<annons-ID>/. Första bilden
// (lägst nummer i filnamnet) väljs. Bara de annons-ID som efterfrågas tas med.
const PHOTO = /(?:^|\/)photos\/(\d{5,})\/([^/]+\.(?:jpe?g|png|webp))$/i;
export function vintedPhotos(entries, wanted) {
  const want = new Set(wanted.map(String));
  const byId = new Map();
  for (const e of entries) {
    const m = PHOTO.exec(e.name);
    if (!m || !want.has(m[1])) continue;
    const prev = byId.get(m[1]);
    if (!prev || m[2].localeCompare(PHOTO.exec(prev.name)[2], undefined, { numeric: true }) < 0) byId.set(m[1], e);
  }
  return byId;
}
