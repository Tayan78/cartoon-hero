// Lokal förhandsvisning av korten i mobilbredd (en fristående HTML-fil). Appens egen vy
// byggs i PR 2 av samma cardView.
import { cardView } from "../lib/external/view.js";

const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const LABEL = { rakna: "Relevant", ointressant: "Irrelevant", oklar: "Osäker", redan_sald: "Redan såld när jag öppnade" };
const TIER = { granska_forst: "Granska först", kolla_bild: "Kolla bild", lag: "Låg prioritet" };
const clock = (iso) => new Date(iso).toLocaleTimeString("sv-SE", { timeZone: "Europe/Stockholm", hour: "2-digit", minute: "2-digit" });

export function previewHtml(rows) {
  const cards = rows.map(cardView).map((v) => `<li data-key="${esc(v.key)}"><p class="top"><b>${esc(v.source_name)}</b> · upptäckt ${clock(v.first_seen)}${v.promoted ? " · betald placering" : ""}${v.manual ? " · manuell" : ""}</p>
<h2>${esc(v.title_sv ?? v.title)}</h2>${v.title_sv ? `<p class="top">Original (${v.title_lang}): ${esc(v.title)}</p>` : ""}<p><b>${esc(v.price_text)}</b> <span>${esc(v.cost_text)}</span></p>
${v.label ? `<p class="sys">Din bedömning: ${LABEL[v.label]}<br>Inköparen: ${TIER[v.system.tier]} (${esc(v.system.reasons.join(", "))})${v.system.quick_gross_text ? `<br>${esc(v.system.quick_gross_text)}` : ""}</p>` : `<p class="btns">${Object.values(LABEL).map((t) => `<span>${t}</span>`).join("")}</p>`}
<a href="${esc(v.url)}" rel="noopener noreferrer">Öppna på ${esc(v.source_name)}</a></li>`);
  return `<!doctype html><html lang="sv"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Inköparen, lokalt test</title>
<style>body{margin:0;padding:16px;background:#101114;color:#eee;font:16px/1.45 system-ui}ul{list-style:none;margin:0;padding:0;display:grid;gap:12px;max-width:560px}li{background:#1b1c21;border:1px solid #2c2d33;border-radius:14px;padding:12px 14px;overflow-wrap:anywhere}h1{font-size:20px}h2{font-size:17px;margin:4px 0}p{margin:6px 0}.top,span,.sys{color:#a5a7b0;font-size:14px}.btns{display:flex;flex-wrap:wrap;gap:6px}.btns span{border:1px solid #3a3b42;border-radius:99px;padding:6px 12px;color:#eee}a{color:#8ab4ff}</style>
<h1>Inköparen · ${rows.length} annonser (lokalt test)</h1><ul>${cards.join("\n")}</ul></html>`;
}
