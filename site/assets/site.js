// Finlandssajten: sökning (förslag medan man skriver + söksida), filter/sortering på
// kategorisidor och prickar under bildgalleriet. Sidorna fungerar utan skriptet.
(() => {
  const lang = document.documentElement.lang === "sv" ? "sv" : "fi";

  // --- Ägarens egna enheter: ?mina=1 markerar enheten, ?mina=0 tar bort markeringen.
  // Köpknapparna får då own=1 och klicken räknas inte i statistiken. Bara i den här webbläsaren.
  const KEY = "lelutalli_owner";
  try {
    const mine = new URLSearchParams(location.search).get("mina");
    if (mine === "1") localStorage.setItem(KEY, "1");
    if (mine === "0") localStorage.removeItem(KEY);
    if (localStorage.getItem(KEY) === "1") {
      for (const a of document.querySelectorAll("a.buy")) {
        if (a.href.includes("/go/")) a.href += (a.href.includes("?") ? "&" : "?") + "own=1";
      }
      if (mine === "1") {
        const note = Object.assign(document.createElement("p"), { className: "owner-note", textContent: "✓ Den här enheten är markerad som din. Dina klick räknas inte." });
        document.querySelector("main")?.prepend(note);
      }
    }
  } catch {}

  // --- Besöksräknare: en sidvisning per sida, utan cookies och utan att spara något i
  // webbläsaren. e=1 när besöket kommer utifrån (då skickas bara källans domän, t.ex.
  // google.com). Ägarens enheter och förhandsversionen räknas inte.
  try {
    const hit = document.querySelector('meta[name="lt-hit"]')?.content;
    const owner = (() => {
      try {
        return localStorage.getItem(KEY) === "1";
      } catch {
        return false;
      }
    })();
    // navigator.webdriver = automatiserad webbläsare (robot), räknas inte.
    if (hit && !owner && !navigator.webdriver && navigator.sendBeacon) {
      let ref = "";
      try {
        ref = document.referrer ? new URL(document.referrer).hostname : "";
      } catch {}
      const entrance = !ref || ref !== location.hostname;
      const q = new URLSearchParams({ p: location.pathname, e: entrance ? "1" : "0", r: entrance ? ref : "" });
      navigator.sendBeacon(`${hit}?${q}`);
    }
  } catch {}
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
  const norm = (s) =>
    String(s ?? "")
      .toLowerCase()
      .replace(/[åä]/g, "a")
      .replace(/ö/g, "o")
      .normalize("NFKD")
      .replace(/[̀-ͯ]/g, "")
      .replace(/[^a-z0-9]+/g, " ")
      .trim();

  // --- Sökning ---
  let index = null;
  const load = () => (index ??= fetch(`/${lang}/search.json`).then((r) => r.json()).catch(() => []));
  // Alla ord ska finnas (som början av ett ord); exakt nummer först, sedan titelträff.
  function find(all, q) {
    const words = norm(q).split(" ").filter(Boolean);
    if (!words.length) return [];
    const hits = [];
    for (const it of all) {
      const k = ` ${it.k} `;
      if (!words.every((w) => k.includes(` ${w}`))) continue;
      const score = (words.includes(it.m) ? 100 : 0) + words.filter((w) => ` ${norm(it.t)} `.includes(` ${w}`)).length;
      hits.push([score, it]);
    }
    return hits.sort((a, b) => b[0] - a[0]).map((h) => h[1]);
  }
  const cardHtml = (it) => `<a class="card" href="${esc(it.u)}"><span class="thumb">${it.i ? `<img src="${esc(it.i)}" alt="" loading="lazy">` : ""}</span><span class="ct">${esc(it.t)}</span><span class="cp">${esc(it.p)}</span></a>`;

  const form = document.querySelector("form.search");
  const input = form?.querySelector("input");
  const sugg = form?.querySelector(".sugg");
  if (input && sugg) {
    input.addEventListener("focus", load, { once: true });
    input.addEventListener("input", async () => {
      const q = input.value;
      const hits = find(await load(), q);
      if (input.value !== q) return;
      if (!q.trim()) {
        sugg.hidden = true;
        return;
      }
      const more = form.action + "?q=" + encodeURIComponent(q);
      sugg.innerHTML = hits.length
        ? hits.slice(0, 6).map((it) => `<a href="${esc(it.u)}"><span class="si">${it.i ? `<img src="${esc(it.i)}" alt="">` : ""}</span><span><b>${esc(it.t)}</b><small>${esc(it.p)}</small></span></a>`).join("") + (hits.length > 6 ? `<a class="all" href="${esc(more)}">${lang === "fi" ? "Näytä kaikki" : "Visa alla"} (${hits.length}) →</a>` : "")
        : `<p>${lang === "fi" ? "Ei osumia" : "Inga träffar"}</p>`;
      sugg.hidden = false;
    });
    document.addEventListener("click", (e) => {
      if (!form.contains(e.target)) sugg.hidden = true;
    });
    input.addEventListener("keydown", (e) => {
      if (e.key === "Escape") sugg.hidden = true;
    });
  }

  // Söksidan
  const res = document.getElementById("sres");
  if (res) {
    const q = new URLSearchParams(location.search).get("q") ?? "";
    if (input) input.value = q;
    const info = document.getElementById("sres-info");
    load().then((all) => {
      const hits = q.trim() ? find(all, q) : [];
      res.innerHTML = hits.map(cardHtml).join("");
      info.textContent = hits.length ? `"${q}" · ${info.dataset.tpl.replace("#", hits.length)}` : info.dataset.none;
    });
  }

  // --- Filter och sortering på kategorisidor ---
  const bar = document.querySelector(".filters");
  const grid = bar?.parentElement.querySelector(".grid");
  if (bar && grid) {
    const cards = [...grid.children];
    const shown = bar.querySelector(".shown");
    const sel = bar.querySelector("#sort");
    const active = { breed: new Set(), sex: new Set(), old: new Set() };
    const sorters = {
      new: (a, b) => b.dataset.end.localeCompare(a.dataset.end),
      cheap: (a, b) => a.dataset.price - b.dataset.price,
      dear: (a, b) => b.dataset.price - a.dataset.price,
      oldest: (a, b) => a.dataset.year - b.dataset.year,
    };
    const apply = () => {
      let n = 0;
      for (const c of cards) {
        const ok = (!active.breed.size || active.breed.has(c.dataset.breed)) && (!active.sex.size || active.sex.has(c.dataset.sex)) && (!active.old.size || c.dataset.old === "1");
        c.hidden = !ok;
        n += ok ? 1 : 0;
      }
      shown.textContent = shown.dataset.tpl.replace("#", n);
    };
    sel.addEventListener("change", () => {
      cards.sort(sorters[sel.value] ?? sorters.new).forEach((c) => grid.appendChild(c));
    });
    bar.addEventListener("click", (e) => {
      const b = e.target.closest(".chip");
      if (!b) return;
      const set = active[b.dataset.group];
      const on = b.getAttribute("aria-pressed") !== "true";
      b.setAttribute("aria-pressed", on);
      on ? set.add(b.dataset.value) : set.delete(b.dataset.value);
      apply();
    });
  }

  // --- Infällda rader (hästraserna på startsidan): visa data-rows rader, resten via knappen ---
  for (const box of document.querySelectorAll(".fold")) {
    const btn = box.nextElementSibling;
    const rows = Number(box.dataset.rows) || 3;
    const tops = [...new Set([...box.children].map((c) => c.offsetTop))];
    if (tops.length <= rows || !btn) continue;
    const limit = tops[rows] - tops[0] - 8; // .fold är position:relative, så offsetTop räknas från rutan
    const close = () => {
      box.style.maxHeight = `${limit}px`;
      box.classList.add("folded");
      btn.textContent = btn.dataset.more;
      btn.setAttribute("aria-expanded", "false");
    };
    close();
    btn.hidden = false;
    btn.addEventListener("click", () => {
      if (box.classList.contains("folded")) {
        box.style.maxHeight = "";
        box.classList.remove("folded");
        btn.textContent = btn.dataset.less;
        btn.setAttribute("aria-expanded", "true");
      } else close();
    });
  }

  // --- Prickar under galleriet (bläddra med fingret) ---
  const gal = document.querySelector(".gal");
  const dots = document.querySelectorAll(".dots span");
  if (gal && dots.length) {
    gal.addEventListener("scroll", () => {
      const i = Math.round(gal.scrollLeft / gal.clientWidth);
      dots.forEach((d, j) => d.classList.toggle("on", i === j));
    }, { passive: true });
    dots.forEach((d, j) => d.addEventListener("click", () => gal.scrollTo({ left: j * gal.clientWidth, behavior: "smooth" })));
  }
})();
