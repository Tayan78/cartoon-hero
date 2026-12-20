// D1 "overloaded": läsningar försöks igen, skrivningar aldrig.
import { test } from "node:test";
import assert from "node:assert/strict";
import { retryOverloaded } from "../lib/db.js";

const flaky = (fails, msg = "Databasen: D1_ERROR: D1 DB is overloaded. Too many resources consumed within a 10 second window.") => {
  let n = 0;
  const fn = async () => {
    n++;
    if (n <= fails) throw new Error(msg);
    return "ok";
  };
  fn.calls = () => n;
  return fn;
};
const sleep = async () => {};

test("Läsning försöks igen när databasen är överbelastad", async () => {
  const fn = flaky(2);
  assert.equal(await retryOverloaded(fn, { sleep }), "ok");
  assert.equal(fn.calls(), 3);
});

test("Ger upp efter två nya försök, och andra fel försöks aldrig igen", async () => {
  const fn = flaky(5);
  await assert.rejects(retryOverloaded(fn, { sleep }), /overloaded/);
  assert.equal(fn.calls(), 3);
  const other = flaky(1, "Databasen: no such table");
  await assert.rejects(retryOverloaded(other, { sleep }), /no such table/);
  assert.equal(other.calls(), 1);
});

test("Skrivningar försöks inte igen", async () => {
  const fn = flaky(1);
  await assert.rejects(retryOverloaded(fn, { sleep, canRetry: false }), /overloaded/);
  assert.equal(fn.calls(), 1);
});
