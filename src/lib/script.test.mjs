// node --experimental-strip-types --test src/lib/script.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { runScript } from "./script.ts";

const ctx = () => ({ body: "{}", status: 200, statusText: "OK", timeMs: 1, headers: [], vars: new Map() });

test("recursión infinita -> error controlado", () => {
  const r = runScript("function f(){ return f(); }\nf();", ctx());
  assert.ok(r.errors.some((e) => e.includes("Recursión demasiado profunda")), r.errors.join("|"));
});

test("padStart enorme -> error", () => {
  const r = runScript('const s = "a".padStart(2000000, "x");', ctx());
  assert.ok(r.errors.length > 0);
});

test("padStart normal funciona", () => {
  const r = runScript('pm.variables.set("k", "7".padStart(3, "0"));', ctx());
  assert.deepEqual(r.errors, []);
  assert.equal(r.sets[0].value, "007");
});

test("ámbitos: pm.environment, pm.globals, pm.collectionVariables y pm.variables", () => {
  const r = runScript(
    'pm.environment.set("tok", "e"); pm.globals.set("g", 1); pm.collectionVariables.set("c", "x"); pm.variables.set("v", "y"); postman.setEnvironmentVariable("old", "z"); pm.environment.unset("gone");',
    { ...ctx(), scopes: { globals: new Map(), collection: new Map(), environment: new Map(), local: new Map(), data: new Map() } },
  );
  assert.deepEqual(
    r.changes.map((c) => [c.key, c.scope, c.unset ? "unset" : c.value]),
    [["tok", "environment", "e"], ["g", "globals", "1"], ["c", "collection", "x"], ["v", "local", "y"], ["old", "environment", "z"], ["gone", "environment", "unset"]],
  );
});
