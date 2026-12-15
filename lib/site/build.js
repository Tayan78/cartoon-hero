// Finlandssajten: bygger alla filer som { "sökväg": innehåll } – skrivs till disk av
// scripts/site-build.mjs. Ren funktion, så att hela sajten kan testas utan nätverk.
import { LANGS, SITE_CATS, buildSite, catSlug } from "./model.js";
import { ABOUT, SEARCH, T, aboutPage, breedIntro, categoryIntro, homePage, listPage, notFoundPage, productPage, robots, searchIndex, searchPage, sitemap } from "./render.js";

export const noDash = (s) =>
  String(s)
    .replace(/(\d)\s*[–—]\s*(\d)/g, "$1-$2")
    .replace(/\s+[–—]\s+/g, ", ")
    .replace(/[–—]/g, "-");

const file = (path) => (path.endsWith("/") ? `${path}index.html` : path).replace(/^\//, "");

export function buildFiles(data, names, cfg) {
  const { sites } = buildSite(data, names);
  const files = {};
  const urls = [];
  const add = (path, html, indexable = true) => {
    files[file(path)] = html;
    if (indexable) urls.push(path);
  };
  for (const lang of LANGS) {
    const site = sites[lang];
    const ctx = { cfg, data, site, lang };
    add(`/${lang}/`, homePage(ctx));
    for (const c of site.cats) {
      const alt = Object.fromEntries(LANGS.filter((l) => sites[l].cats.some((x) => x.id === c.id)).map((l) => [l, `/${l}/${catSlug(c, l)}/`]));
      add(`/${lang}/${c.slug}/`, listPage({ ...ctx, title: c[lang], intro: categoryIntro(c.id, c.items, lang), path: `/${lang}/${c.slug}/`, items: c.items, alt, current: c.id }));
    }
    if (site.old.items.length) {
      const o = site.old;
      add(`/${lang}/${o.slug}/`, listPage({ ...ctx, title: o[lang], intro: categoryIntro("vanhat", o.items, lang), path: `/${lang}/${o.slug}/`, items: o.items, current: o.id }));
    }
    const horses = catSlug(SITE_CATS[0], lang);
    for (const b of site.breeds) {
      const path = `/${lang}/${horses}/${b.slug}/`;
      const title = `Schleich ${b.label.toLowerCase()}`;
      add(path, listPage({ ...ctx, title, intro: breedIntro(b, lang), path, items: b.items, current: SITE_CATS[0].id, crumbs: [[`/${lang}/${horses}/`, SITE_CATS[0][lang]]] }));
    }
    for (const p of site.products) add(p.langs[lang].path, productPage(p, ctx), !p.sold);
    add(`/${lang}/${SEARCH[lang]}/`, searchPage(ctx), false);
    add(`/${lang}/${ABOUT[lang]}/`, aboutPage(ctx));
    files[`${lang}/search.json`] = JSON.stringify(searchIndex(site, lang, data.eur_rate));
  }
  files["404.html"] = notFoundPage({ cfg, site: sites.fi });
  files["sitemap.xml"] = sitemap(cfg, urls);
  files["robots.txt"] = robots(cfg);
  // Ikonen när sajten läggs till på hemskärmen.
  files["site.webmanifest"] = JSON.stringify({
    name: cfg.name,
    short_name: cfg.name,
    start_url: "/fi/",
    display: "browser",
    background_color: "#ffffff",
    theme_color: "#fbe4ec",
    icons: [
      { src: "/assets/icons/icon-192.png", sizes: "192x192", type: "image/png" },
      { src: "/assets/icons/icon-512.png", sizes: "512x512", type: "image/png" },
    ],
  });
  files["_redirects"] = "/ /fi/ 302\n";
  // pages.dev-adresserna (projektets och förhandsversionernas) är alltid dolda för sökmotorer;
  // bara den egna domänen ska synas i Google.
  files["_headers"] =
    "/*\n  X-Content-Type-Options: nosniff\n  Referrer-Policy: strict-origin-when-cross-origin\n/img/*\n  Cache-Control: public, max-age=604800\n" +
    "https://:project.pages.dev/*\n  X-Robots-Tag: noindex\nhttps://:version.:project.pages.dev/*\n  X-Robots-Tag: noindex\n";
  // Inga tankstreck på sajten, inte heller i annonsernas egna titlar och texter:
  // "2013–16" → "2013-16", "träns – Brun" → "träns, Brun", övriga → bindestreck.
  for (const [f, body] of Object.entries(files)) {
    if (/\.(html|json)$/.test(f)) files[f] = noDash(body);
  }
  return { files, urls, sites };
}
