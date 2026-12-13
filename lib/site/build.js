// Finlandssajten: bygger alla filer som { "sökväg": innehåll } – skrivs till disk av
// scripts/site-build.mjs. Ren funktion, så att hela sajten kan testas utan nätverk.
import { LANGS, SITE_CATS, buildSite, catSlug } from "./model.js";
import { T, homePage, listPage, notFoundPage, productPage, robots, sitemap } from "./render.js";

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
      add(`/${lang}/${c.slug}/`, listPage({ ...ctx, title: c[lang], intro: T[lang].tagline + ".", path: `/${lang}/${c.slug}/`, items: c.items, alt }));
    }
    if (site.old.items.length) {
      const o = site.old;
      add(`/${lang}/${o.slug}/`, listPage({ ...ctx, title: o[lang], intro: T[lang].oldIntro, path: `/${lang}/${o.slug}/`, items: o.items }));
    }
    const horses = catSlug(SITE_CATS[0], lang);
    for (const b of site.breeds) {
      const path = `/${lang}/${horses}/${b.slug}/`;
      const title = lang === "fi" ? `Schleich ${b.label.toLowerCase()}` : `Schleich ${b.label.toLowerCase()}`;
      add(path, listPage({ ...ctx, title, intro: T[lang].breedStats(b.stats, b.label), path, items: b.items }));
    }
    for (const p of site.products) add(p.langs[lang].path, productPage(p, ctx), !p.sold);
  }
  files["404.html"] = notFoundPage({ cfg, site: sites.fi });
  files["sitemap.xml"] = sitemap(cfg, urls);
  files["robots.txt"] = robots(cfg);
  files["_redirects"] = "/ /fi/ 302\n";
  files["_headers"] = "/*\n  X-Content-Type-Options: nosniff\n  Referrer-Policy: strict-origin-when-cross-origin\n/img/*\n  Cache-Control: public, max-age=604800\n";
  return { files, urls, sites };
}
