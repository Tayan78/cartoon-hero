// Små hjälpare ovanpå parse5 (samma tolkningsregler som webbläsaren). Kör aldrig sidans skript.
import { parse } from "parse5";

// Skripten är största delen av sidan (80 % hos Vinted) och används aldrig: bort med dem först.
export const parseHtml = (html) => parse(String(html ?? "").replace(/<script\b[^>]*>[\s\S]*?<\/script\s*>/gi, ""));
export const attr = (n, name) => n?.attrs?.find((a) => a.name === name)?.value ?? null;
export const isElement = (n) => Boolean(n?.tagName);
export const elements = (n) => (n?.childNodes ?? []).filter(isElement);
export const hasClass = (n, c) => (attr(n, "class") ?? "").split(/\s+/).includes(c);

export function* walk(n) {
  for (const c of n?.childNodes ?? []) {
    yield c;
    yield* walk(c);
  }
}
export const findAll = (n, test) => [...walk(n)].filter((x) => isElement(x) && test(x));
export const find = (n, test) => {
  for (const x of walk(n)) if (isElement(x) && test(x)) return x;
  return null;
};
export function closest(n, test) {
  for (let p = n; p; p = p.parentNode) if (isElement(p) && test(p)) return p;
  return null;
}
// Synlig text med blanksteg normaliserade (även hårda och smala).
export function textOf(n) {
  if (!n) return "";
  const parts = [];
  for (const x of walk(n)) if (x.nodeName === "#text" && !["script", "style"].includes(x.parentNode?.tagName)) parts.push(x.value);
  return parts.join(" ").replace(/\s+/gu, " ").trim();
}
