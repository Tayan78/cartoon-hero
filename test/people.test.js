// Registret över ryttare och övriga människor (påhittade butiksposter).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { PEOPLE_OPS as P } from "../worker/src/people.js";
import { isMarketOp, market } from "../worker/src/market.js";
import { searchPeople, topPeople } from "../public/people.js";
import { sha, unit, world } from "./helpers/people.js";

const NOW = "2027-01-10T18:00:00.000Z";
test("Startförslagen: 25 ryttare med permanenta ID:n, alias och nummer, och migreringen kan köras om", async () => {
  const { env, c } = world();
  const { people } = await P.people(env);
  assert.equal(people.length, 25);
  assert.ok(people.every((p) => p.status === "forslag" && p.kind === "ryttare" && /^R\d{4}$/.test(p.id)));
  const by = (n) => people.find((p) => p.name === n);
  assert.deepEqual([by("Milla").id, by("Milla").item_number, by("Eerika").aliases, by("Sini").kind], ["R0013", "42162", ["Erika"], "ryttare"]);
  assert.deepEqual(by("Elina").sets, [{ number: "41434", confirmed: false }, { number: "42056", confirmed: false }]);
  await P.person_save(env, { id: "R0013", name: "Milla", variant: "röd tröja" });
  const file = (p) => readFileSync(new URL(`../worker/${p}`, import.meta.url), "utf8");
  c.exec(file("migrations-catalog/0003_personer.sql"));
  assert.equal((await P.person(env, { id: "R0013" })).person.variant, "röd tröja", "dina ändringar skrivs aldrig över");
  c.exec(file("rollback/catalog-0003_personer.down.sql"));
  c.exec(file("migrations-catalog/0003_personer.sql"));
});

test("Samma smeknamn på flera modeller: först visas den som finns, sedan krävs det som skiljer dem åt", async () => {
  const { env } = world();
  const first = await P.person_save(env, { name: "milla", kind: "ryttare" });
  assert.deepEqual(first.exists.map((p) => p.id), ["R0013"], "stor och liten bokstav spelar ingen roll");
  await assert.rejects(P.person_save(env, { name: "Milla", confirm: true }), /skiljer dem åt/);
  const { person } = await P.person_save(env, { name: "Milla", variant: "blå tröja", confirm: true, aliases: ["Mila"], sets: ["42344", "42345"] });
  assert.deepEqual([person.id, person.full, person.status, person.item_number, person.aliases, person.sets.map((s) => s.number)], ["R0026", "Milla (blå tröja)", "godkand", null, ["Mila"], ["42344", "42345"]]);
  assert.deepEqual((await P.person_save(env, { name: "Rosa" })).exists.map((p) => p.name), ["Roosa"], "även alias fångas");
  assert.deepEqual((await P.person_save(env, { name: "Nytt namn", item_number: "42162" })).exists.map((p) => p.id), ["R0013"], "samma artikelnummer fångas");
});

test("Människor i samma register, och borttagna ID:n återanvänds aldrig", async () => {
  const { env } = world();
  const a = (await P.person_save(env, { name: "Testlärare", kind: "manniska" })).person;
  assert.deepEqual([a.id, a.kind], ["R0026", "manniska"]);
  await P.person_remove(env, { id: a.id });
  assert.equal((await P.people(env)).people.some((p) => p.id === a.id), false);
  assert.equal((await P.person_save(env, { name: "Testskötare", kind: "manniska" })).person.id, "R0027");
});

test("Antal i lager räknas på modellen, nytt namn följer med, och en modell som används går inte att ta bort", async () => {
  const { env } = world();
  const add = env.DB.sqlite.prepare("INSERT INTO inventory_items (id, seq, purchase_id, status, cost_ore, cost_source, grp, category, person_id, person_name, received_at, created_at, updated_at) VALUES (?1, ?2, 1, ?3, 500, 'fördelad', 'premium', 'ryttare', 'R0013', 'Milla', ?4, ?4, ?4)");
  env.DB.sqlite.exec("INSERT INTO purchases (id, title, created_at) VALUES (1, 'Test', '')");
  add.run("S1", 1, "i_lager", NOW);
  add.run("S2", 2, "skickad", NOW);
  const m = (await P.people(env)).people.find((p) => p.id === "R0013");
  assert.deepEqual([m.in_stock, m.total, m.last_used], [1, 2, NOW]);
  await P.person_save(env, { id: "R0013", name: "Milla", variant: "röd tröja", item_number: "42162" });
  const row = env.DB.sqlite.prepare("SELECT person_name, cost_ore, updated_at FROM inventory_items WHERE id = 'S1'").get();
  assert.deepEqual({ ...row }, { person_name: "Milla (röd tröja)", cost_ore: 500, updated_at: NOW });
  await assert.rejects(P.person_remove(env, { id: "R0013" }), /2 exemplar/);
});

test("Koppla butiksbilder: namnet i rubriken först, sedan likhet; fel bild kan avvisas och beslutet ångras", async () => {
  const { env, post } = world();
  post("AA-1", "schleich ratsastaja milla", [[1, unit(1)], [2, unit(2)]]);
  post("AA-2", "schleich ratsastaja", [[3, unit(1, 5)]]);
  post("AA-3", "papo ratsastaja", [[4]]);
  post("AA-4", "schleich ratsastaja avvisad", [[5]], { status: "rejected" });
  post("AA-5", "schleich ratsastajan opettaja anni", [[6]]);
  post("AA-6", "schleich hoitaja", [[7]], { category: "Ihmiset" });
  let q = await P.people_queue(env, { kind: "ryttare" });
  assert.deepEqual([q.left, q.rows.map((r) => r.pid).sort()], [3, ["AA-1", "AA-2", "AA-5"]], "andra märken och avvisade poster är inte med");
  assert.deepEqual((await P.people_queue(env, { kind: "manniska" })).rows.map((r) => r.pid), ["AA-6"]);
  const first = q.rows.find((r) => r.pid === "AA-1");
  assert.deepEqual(first.suggestions.map((s) => [s.id, s.in_title, s.likeness]), [["R0013", true, null]]);
  await P.people_decide(env, { pid: "AA-1", decision: "kopplad", id: "R0013", images: [sha(1), sha(2)] });
  q = await P.people_queue(env, { kind: "ryttare" });
  assert.equal(q.left, 2);
  assert.deepEqual(q.rows.find((r) => r.pid === "AA-2").suggestions.map((s) => [s.id, s.in_title, s.likeness]), [["R0013", false, 80]], "likheten räknas mot kopplade bilder");
  // Fel bild: den försvinner som miniatyr och ur likheten, men kan kopplas tillbaka.
  let { person } = await P.person_image(env, { id: "R0013", ref: sha(1), set: "avvisad" });
  assert.deepEqual([person.image, person.images.find((i) => i.ref === sha(1)).status], [sha(2), "avvisad"]);
  assert.deepEqual((await P.people_queue(env, { kind: "ryttare" })).rows.find((r) => r.pid === "AA-2").suggestions, []);
  ({ person } = await P.person_image(env, { id: "R0013", ref: sha(1), set: "main" }));
  assert.equal(person.image, sha(1));
  await P.people_decide(env, { pid: "AA-5", decision: "ingen" });
  assert.equal((await P.people_queue(env, { kind: "ryttare" })).left, 1);
  await P.people_decide(env, { pid: "AA-1", decision: "reset" });
  assert.deepEqual([(await P.people_queue(env, { kind: "ryttare" })).left, (await P.person(env, { id: "R0013" })).person.images], [2, []]);
});

test("Egen bild sparas i bildlagringen och går före butikens som miniatyr", async () => {
  const { env, post } = world();
  post("AA-1", "schleich ratsastaja milla", [[1]]);
  await P.people_decide(env, { pid: "AA-1", decision: "kopplad", id: "R0013" });
  const { person } = await P.person_photo(env, { id: "R0013", image: "data:image/jpeg;base64,AAAA" });
  assert.match(person.image, /^https:\/\/img\.test\/inv\/people\/R0013-/);
  assert.deepEqual(person.images.map((i) => i.source), ["egen", "butik"]);
});

test("Sök på smeknamn, alias, artikel- och setnummer; senast använda och vanligast överst", async () => {
  const { env } = world();
  const { people } = await P.people(env);
  const names = (q, kind) => searchPeople(people, { q, kind }).map((p) => p.name);
  assert.deepEqual([names("mill"), names("erika"), names("42162"), names("42056"), names("R0021"), names("milla", "manniska")], [["Milla"], ["Eerika"], ["Milla"], ["Elina"], ["Sini"], []]);
  const used = people.map((p) => ({ ...p, total: { Milla: 5, Siiri: 2 }[p.name] ?? 0, last_used: p.name === "Siiri" ? NOW : null }));
  const top = topPeople(used, ["R0001"]);
  assert.deepEqual([top.recent.map((p) => p.name), top.common.map((p) => p.name)], [["Aada", "Siiri"], ["Milla", "Siiri"]]);
});

test("Appen når bara registrets egna åtgärder, och avstängt register stoppar dem", () => {
  const api = readFileSync(new URL("../api/catalog.js", import.meta.url), "utf8");
  for (const op of Object.keys(P)) assert.ok(isMarketOp(op) && api.includes(`"${op}"`), op);
  assert.throws(() => market({ CATALOG: {}, PRODUCT_REGISTER: "0" }, { op: "people" }), /avstängt/);
});
