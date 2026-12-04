// node --experimental-strip-types --test src/lib/postman.test.mjs
// Paridad con Postman: ámbitos, valor inicial/actual, pre-request, pm.sendRequest y orden de ejecución.
import { test } from "node:test";
import assert from "node:assert/strict";
import { runScript, runScriptAsync } from "./script.ts";
import { runRequestFlow, makeScopes, scopesToVars } from "./runFlow.ts";
import { effValue, initialOf, mergeShared, persistVars, resetVars, sharedVars, varMap, routeScriptVars, applyVarChanges } from "./vars.ts";
import { emptyRequest } from "./curl.ts";

const scopes = (o = {}) => ({ globals: new Map(), collection: new Map(), environment: new Map(), local: new Map(), data: new Map(), ...o });
const resp = (body = "{}", status = 200) => ({ body, status, statusText: "OK", timeMs: 5, headers: [["Content-Type", "application/json"]] });
const req = (o = {}) => ({ ...emptyRequest(), url: "https://api.test/x", ...o });

test("precedencia: local > datos > entorno > colección > globales", () => {
  const s = scopes({
    globals: new Map([["a", "g"], ["b", "g"], ["c", "g"], ["d", "g"], ["e", "g"]]),
    collection: new Map([["b", "c"], ["c", "c"], ["d", "c"], ["e", "c"]]),
    environment: new Map([["c", "e"], ["d", "e"], ["e", "e"]]),
    data: new Map([["d", "d"], ["e", "d"]]),
    local: new Map([["e", "l"]]),
  });
  const r = runScript('pm.test("x", () => pm.expect([pm.variables.get("a"),pm.variables.get("b"),pm.variables.get("c"),pm.variables.get("d"),pm.variables.get("e")].join()).to.eql("g,c,e,d,l"));', { event: "prerequest", scopes: s });
  assert.deepEqual(r.errors, []);
  assert.equal(r.tests[0].ok, true, JSON.stringify(r.tests));
  // cada ámbito solo lee lo suyo
  const r2 = runScript('pm.test("y", () => { pm.expect(pm.environment.get("a")).to.eql(undefined); pm.expect(pm.globals.get("e")).to.eql("g"); pm.expect(pm.collectionVariables.get("e")).to.eql("c"); pm.expect(pm.iterationData.get("e")).to.eql("d"); });', { event: "prerequest", scopes: s });
  assert.equal(r2.tests[0].ok, true, JSON.stringify(r2.tests));
  // scopesToVars sigue el mismo orden (la última gana)
  assert.equal(varMap(scopesToVars(s)).get("e"), "l");
});

test("pm.variables.set es local: no se guarda en ningún ámbito persistente", () => {
  const s = scopes();
  const r = runScript('pm.variables.set("t", "1"); pm.environment.set("e", "2");', { event: "prerequest", scopes: s });
  assert.equal(s.local.get("t"), "1");
  assert.equal(s.environment.get("e"), "2");
  const routed = routeScriptVars({ globals: [], coll: [], prof: [] }, r.changes);
  assert.deepEqual(routed.prof.map((c) => c.key), ["e"]);
  assert.equal(routed.coll.length + routed.globals.length, 0);
});

test("sin perfil activo pm.environment.set no guarda y avisa", () => {
  const s = scopes({ environment: null });
  const r = runScript('pm.environment.set("e", "2"); pm.test("lee", () => pm.expect(pm.environment.get("e")).to.eql(undefined));', { event: "prerequest", scopes: s });
  assert.ok(r.logs.some((l) => /⚠/.test(l)), r.logs.join("|"));
  assert.equal(r.tests[0].ok, true);
});

test("valor inicial y actual", () => {
  const v = { key: "k", value: "", initial: "ini", enabled: true };
  assert.equal(effValue(v), "ini");
  assert.equal(varMap([v]).get("k"), "ini");
  assert.equal(initialOf({ key: "k", value: "x", enabled: true }), "x");
  const list = [{ key: "a", value: "cur", initial: "ini", enabled: true }];
  assert.deepEqual(persistVars(list), [{ key: "a", value: "cur", initial: "cur", enabled: true }]);
  assert.deepEqual(resetVars(list), [{ key: "a", value: "ini", initial: "ini", enabled: true }]);
  assert.deepEqual(sharedVars(list), [{ key: "a", value: "ini", initial: "ini", enabled: true }]);
  // del equipo llega el inicial nuevo; el actual cambiado por mí se conserva
  assert.deepEqual(mergeShared(list, [{ key: "a", value: "ini2", initial: "ini2", enabled: true }]), [{ key: "a", value: "cur", initial: "ini2", enabled: true }]);
  // si no lo había cambiado, sigue al del equipo
  assert.deepEqual(mergeShared([{ key: "a", value: "ini", initial: "ini", enabled: true }], [{ key: "a", value: "n", initial: "n", enabled: true }]), [{ key: "a", value: "n", initial: "n", enabled: true }]);
  // los scripts cambian solo el valor actual
  assert.deepEqual(applyVarChanges(list, [{ key: "a", value: "s", scope: "environment" }]), [{ key: "a", value: "s", initial: "ini", enabled: true }]);
});

test("pre-request: modifica la petición (headers, query, método, body)", () => {
  const rq = { method: "GET", url: "https://api.test/x?a=1", headers: [{ key: "A", value: "1", enabled: true }], body: { mode: "none", raw: "" } };
  const r = runScript(
    'pm.request.headers.upsert({ key: "X-Id", value: "9" }); pm.request.headers.remove("A"); pm.request.url.query.add("b=2"); pm.request.method = "POST"; pm.request.body.raw = "{}"; pm.test("url", () => pm.expect(pm.request.url.toString()).to.include("b=2"));',
    { event: "prerequest", scopes: scopes(), request: rq },
  );
  assert.deepEqual(r.errors, []);
  assert.deepEqual(rq.headers.map((h) => h.key), ["X-Id"]);
  assert.equal(rq.method, "POST");
  assert.match(rq.url, /a=1&b=2$/);
  assert.equal(rq.body.raw, "{}");
  assert.equal(r.tests[0].ok, true);
});

test("pm.response no existe en pre-request; skipRequest solo en pre-request", () => {
  const r = runScript("pm.response.json();", { event: "prerequest", scopes: scopes() });
  assert.ok(r.errors.length > 0);
  const s = runScript("pm.execution.skipRequest();", { event: "prerequest", scopes: scopes() });
  assert.equal(s.skip, true);
});

test("pm.sendRequest con callback y el resultado guardado en el entorno", async () => {
  const s = scopes();
  const calls = [];
  const r = await runScriptAsync(
    'pm.sendRequest({ url: "https://auth.test/token", method: "POST", header: { "Content-Type": "application/json" }, body: { mode: "raw", raw: "{}" } }, (err, res) => { pm.environment.set("token", res.json().access_token); pm.test("code", () => pm.expect(res.code).to.eql(201)); });',
    { event: "prerequest", scopes: s, sendRequest: async (a) => { calls.push(a); return resp('{"access_token":"abc"}', 201); } },
  );
  assert.deepEqual(r.errors, []);
  assert.equal(calls[0].method, "POST");
  assert.equal(calls[0].url, "https://auth.test/token");
  assert.deepEqual(calls[0].headers, [["Content-Type", "application/json"]]);
  assert.equal(s.environment.get("token"), "abc");
  assert.equal(r.tests[0].ok, true);
});

test("pm.sendRequest con una URL de texto y error de red", async () => {
  const r = await runScriptAsync('pm.sendRequest("https://x.test", (err, res) => { pm.variables.set("e", err ? "si" : "no"); });', {
    event: "prerequest",
    scopes: scopes(),
    sendRequest: async () => { throw new Error("caída"); },
  });
  assert.equal(r.changes.find((c) => c.key === "e")?.value, "si");
});

test("flujo: colección → petición, pre-request y tests, variables y envío", async () => {
  const s = makeScopes([{ key: "host", value: "api.test", enabled: true }], [], [{ key: "tok", value: "", initial: "viejo", enabled: true }]);
  const order = [];
  let sent;
  const f = await runRequestFlow({
    req: req({ url: "https://{{host}}/x", headers: [{ key: "Authorization", value: "Bearer {{tok}}", enabled: true }], prerequest: 'console.log("pre-req"); pm.variables.set("q", "1"); pm.request.url.query.add("q={{q}}");', tests: 'console.log("test-req"); pm.test("ok", () => pm.response.to.have.status(200)); pm.environment.set("last", pm.response.json().id);' }),
    auth: { ...emptyRequest().auth, type: "none" },
    collection: { prerequest: 'console.log("pre-col"); pm.environment.set("tok", "nuevo");', tests: 'console.log("test-col");' },
    scopes: s,
    exec: async (a) => { sent = a; order.push("send"); return { ...resp('{"id":7}'), size: 8 }; },
  });
  assert.equal(f.error, null);
  assert.equal(f.skipped, false);
  assert.deepEqual(f.script.logs.map(String), ["pre-col", "pre-req", "test-col", "test-req"]);
  assert.equal(sent.url, "https://api.test/x?q=1");
  assert.deepEqual(sent.headers.find((h) => h.key === "Authorization").value, "Bearer nuevo");
  assert.equal(f.script.tests[0].ok, true);
  assert.deepEqual(f.changes.filter((c) => c.scope === "environment").map((c) => [c.key, c.value]), [["tok", "nuevo"], ["last", "7"]]);
  // la variable local no sale del flujo
  assert.ok(!f.changes.some((c) => c.scope !== "local" && c.key === "q"));
});

test("flujo: skipRequest no envía", async () => {
  let n = 0;
  const f = await runRequestFlow({ req: req({ prerequest: "pm.execution.skipRequest();" }), auth: emptyRequest().auth, scopes: makeScopes([], null, null), exec: async () => { n++; return resp(); } });
  assert.equal(n, 0);
  assert.equal(f.skipped, true);
  assert.equal(f.response, null);
});

test("flujo: error del pre-request no impide enviar (como Postman)", async () => {
  let n = 0;
  const f = await runRequestFlow({ req: req({ prerequest: "noExiste();" }), auth: emptyRequest().auth, scopes: makeScopes([], null, null), exec: async () => { n++; return resp(); } });
  assert.equal(n, 1);
  assert.ok(f.script.errors[0].startsWith("Pre-request:"));
});
