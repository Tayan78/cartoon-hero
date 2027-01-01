// Tomt register med påhittade butiksposter, för test och röktest.
import { vecToB64 } from "../../lib/figmatch.js";
import { catalogD1, fakeD1 } from "./fake-d1.js";

export const sha = (n) => String(n).padStart(64, "0");
export const unit = (i, j = i) => {
  const v = new Float32Array(768);
  v[i] = 0.8;
  v[j] += i === j ? 0.2 : 0.6;
  return v;
};
export function world() {
  const env = { CATALOG: catalogD1(), DB: fakeD1(), IMAGE_BASE: "https://img.test", IMAGES: { head: async () => null, put: async () => {} } };
  const c = env.CATALOG.sqlite;
  c.exec("INSERT INTO market_state (key, value, updated_at) VALUES ('active', '1', '')");
  const post = (pid, title, images, { category = "", kind = "figur", status = "review" } = {}) => {
    const cols = (t) => c.prepare(`PRAGMA table_info(${t})`).all();
    const put = (t, row) => {
      for (const k of cols(t)) if (k.notnull && k.dflt_value == null && !(k.name in row) && !(k.pk && k.type === "INTEGER")) row[k.name] = k.type === "TEXT" ? "" : 0;
      c.prepare(`INSERT INTO ${t} (${Object.keys(row).join(", ")}) VALUES (${Object.keys(row).map(() => "?").join(", ")})`).run(...Object.values(row));
    };
    put("market_listings", { version: 1, pid, store: "AA", title, norm: ` ${title.toLowerCase()} `, category, kind, url: "https://a.example/x" });
    put("market_item_links", { pid, status });
    for (const [n, vec] of images) {
      put("reference_images", { sha256: sha(n), status: "redo" });
      put("market_listing_images", { version: 1, pid, position: n, sha256: sha(n) });
      if (vec) put("image_vectors", { sha256: sha(n), encoder: "test", vec: vecToB64(vec) });
    }
  };
  return { env, c, post };
}
