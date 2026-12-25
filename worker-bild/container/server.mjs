// Tar emot bilder från bildtjänsten och svarar med antal. Containern har ingen internetåtkomst
// och sparar ingenting. Den stänger av sig själv, så att en bortglömd körning aldrig kostar något.
import { createServer } from "node:http";
import { addRefs, analyse, load } from "./vision.mjs";

const MAX_SECONDS = Math.min(Number(process.env.MAX_SECONDS) || 240, 600);
const IDLE_MS = 30_000;
const MAX_BYTES = 12 * 1024 * 1024;
setTimeout(() => process.exit(0), MAX_SECONDS * 1000);
let idle = setTimeout(() => process.exit(0), IDLE_MS);
let busy = 0;

const model = load(process.env.MODEL_DIR || "models");
model.catch((err) => {
  console.error(err);
  process.exit(1);
});

async function read(req) {
  const parts = [];
  let size = 0;
  for await (const p of req) {
    size += p.length;
    if (size > MAX_BYTES) throw new Error("För stort");
    parts.push(p);
  }
  return Buffer.concat(parts);
}

createServer(async (req, res) => {
  const send = (status, body) => res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body));
  clearTimeout(idle);
  busy++;
  try {
    const m = await model;
    if (req.url === "/health") send(200, { ok: true });
    else if (req.method === "POST" && req.url === "/refs") send(200, { refs: addRefs(m, JSON.parse(await read(req))) });
    else if (req.method === "POST" && req.url === "/analyse") send(200, await analyse(m, await read(req)));
    else send(404, { error: "Finns inte" });
  } catch (err) {
    send(422, { error: String(err?.message ?? err).slice(0, 200) });
  } finally {
    if (--busy === 0) {
      clearTimeout(idle);
      idle = setTimeout(() => process.exit(0), IDLE_MS);
    }
  }
}).listen(8080);
process.on("SIGTERM", () => process.exit(0));
