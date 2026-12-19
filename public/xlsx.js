// Liten xlsx-läsare utan bibliotek: packar upp filen med webbläsarens
// DecompressionStream och läser flikarna som rader { rubrik: värde }.
// Räcker för exporter (text, tal, datum som serienummer). Formler läses som sina värden.

const dec = new TextDecoder();
const u16 = (b, o) => b[o] | (b[o + 1] << 8);
const u32 = (b, o) => (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0;

async function inflate(data) {
  const stream = new Blob([data]).stream().pipeThrough(new DecompressionStream("deflate-raw"));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

// Zip: central katalogen i slutet pekar ut varje fil.
export async function unzip(buffer) {
  const b = new Uint8Array(buffer);
  let eocd = -1;
  for (let i = b.length - 22; i >= Math.max(0, b.length - 65557); i--) if (u32(b, i) === 0x06054b50) { eocd = i; break; }
  if (eocd < 0) throw new Error("Filen är inte en giltig xlsx (zip)");
  const n = u16(b, eocd + 10);
  let p = u32(b, eocd + 16);
  const files = {};
  for (let k = 0; k < n; k++) {
    if (u32(b, p) !== 0x02014b50) throw new Error("Trasig zip-katalog");
    const method = u16(b, p + 10);
    const size = u32(b, p + 20);
    const nameLen = u16(b, p + 28);
    const extra = u16(b, p + 30);
    const comment = u16(b, p + 32);
    const local = u32(b, p + 42);
    const name = dec.decode(b.subarray(p + 46, p + 46 + nameLen));
    const start = local + 30 + u16(b, local + 26) + u16(b, local + 28);
    const raw = b.subarray(start, start + size);
    files[name] = { method, raw };
    p += 46 + nameLen + extra + comment;
  }
  const read = async (name) => {
    const f = files[name];
    if (!f) return null;
    return dec.decode(f.method === 0 ? f.raw : await inflate(f.raw));
  };
  return { names: Object.keys(files), read };
}

const ENT = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
const text = (s) => s.replace(/&(#x?[0-9a-f]+|\w+);/gi, (m, e) => (e[0] === "#" ? String.fromCodePoint(e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : Number(e.slice(1))) : ENT[e] ?? m));
const attr = (tag, name) => tag.match(new RegExp(`\\b${name}="([^"]*)"`))?.[1] ?? null;
const colIndex = (ref) => [...ref.replace(/\d+/g, "")].reduce((n, c) => n * 26 + c.charCodeAt(0) - 64, 0) - 1;

export async function readXlsx(buffer) {
  const zip = await unzip(buffer);
  const wb = await zip.read("xl/workbook.xml");
  if (!wb) throw new Error("Hittar inga flikar i filen");
  const rels = (await zip.read("xl/_rels/workbook.xml.rels")) ?? "";
  const target = new Map([...rels.matchAll(/<Relationship\b[^>]*>/g)].map((m) => [attr(m[0], "Id"), attr(m[0], "Target")]));
  const shared = [...((await zip.read("xl/sharedStrings.xml")) ?? "").matchAll(/<si>([\s\S]*?)<\/si>/g)].map((m) => text([...m[1].matchAll(/<t\b[^>]*>([\s\S]*?)<\/t>/g)].map((t) => t[1]).join("")));
  const out = {};
  for (const m of wb.matchAll(/<sheet\b[^>]*>/g)) {
    const name = text(attr(m[0], "name") ?? "");
    const rid = attr(m[0], "r:id");
    let path = target.get(rid) ?? "";
    path = path.startsWith("/") ? path.slice(1) : `xl/${path.replace(/^\.\//, "")}`;
    const xml = (await zip.read(path)) ?? "";
    const grid = [];
    for (const r of xml.matchAll(/<row\b[^>]*>([\s\S]*?)<\/row>/g)) {
      const row = [];
      for (const c of r[1].matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
        const ref = attr(c[1], "r");
        const t = attr(c[1], "t");
        const body = c[2] ?? "";
        const v = body.match(/<v>([\s\S]*?)<\/v>/)?.[1];
        let val = null;
        if (t === "s") val = shared[Number(v)] ?? "";
        else if (t === "inlineStr") val = text([...body.matchAll(/<t\b[^>]*>([\s\S]*?)<\/t>/g)].map((x) => x[1]).join(""));
        else if (t === "str" || t === "e") val = v == null ? null : text(v);
        else if (t === "b") val = v === "1";
        else if (v != null) val = Number(v);
        row[ref ? colIndex(ref) : row.length] = val;
      }
      grid.push(row);
    }
    const head = (grid[0] ?? []).map((h) => String(h ?? "").trim());
    out[name] = grid
      .slice(1)
      .filter((r) => r.some((v) => v != null && v !== ""))
      .map((r) => Object.fromEntries(head.map((h, i) => [h, r[i] ?? null]).filter(([h]) => h)));
  }
  return out;
}
