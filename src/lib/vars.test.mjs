// node --experimental-strip-types --test src/lib/vars.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { normVars, parsePostmanEnv, mergeGlobals, uniqueProfileName, profileFromEnv, collectNestedVars, foldNestedVars, importSummary, filterVarIdx, resolveVars } from "./vars.ts";
import { applyUrlEdit, buildUrl, encodeParam } from "./url.ts";
import { readFileSync } from "node:fs";

test("entorno de Postman -> perfil con secret", () => {
  const env = parsePostmanEnv({ name: "Dev", _postman_variable_scope: "environment", values: [
    { key: "host", value: "x", enabled: true, type: "default" },
    { key: "tok", value: "s", enabled: false, type: "secret" },
    { key: "", value: "no" },
  ] });
  assert.equal(env.kind, "environment");
  assert.deepEqual(env.vars, [{ key: "host", value: "x", initial: "x", enabled: true }, { key: "tok", value: "s", initial: "s", enabled: false, secret: true }]);
  const p = profileFromEnv(env, [{ id: "a", name: "dev", vars: [] }], "id1");
  assert.equal(p.name, "Dev (2)");
  assert.equal(p.id, "id1");
});

test("globals de Postman", () => {
  assert.equal(parsePostmanEnv({ name: "x", _postman_variable_scope: "globals", values: [] }).kind, "globals");
  assert.equal(parsePostmanEnv({ name: "Globals", values: [{ key: "a", value: "1" }] }).kind, "globals");
  assert.equal(parsePostmanEnv({ info: {}, item: [] }), null);
  assert.equal(parsePostmanEnv({ values: [] }), null);
});

test("fusión de globales actualiza y no borra", () => {
  const r = mergeGlobals([{ key: "a", value: "1", enabled: true, secret: true }, { key: "b", value: "2", enabled: true }], [{ key: "a", value: "9", enabled: true }, { key: "c", value: "3", enabled: true }]);
  assert.deepEqual(r.vars, [{ key: "a", value: "9", enabled: true }, { key: "b", value: "2", enabled: true }, { key: "c", value: "3", enabled: true }]);
  assert.equal(r.added, 1);
  assert.equal(r.updated, 1);
});

test("nombre único de perfil", () => {
  assert.equal(uniqueProfileName("Prod", []), "Prod");
  assert.equal(uniqueProfileName("Prod", ["Prod", "Prod (2)"]), "Prod (3)");
  assert.equal(uniqueProfileName("  ", []), "Perfil");
});

test("migración de KV: secret opcional", () => {
  assert.deepEqual(normVars([{ key: "a", value: "1", enabled: true }, { key: "b", value: 2, secret: true }, null, { key: "c", secret: "x" }]), [
    { key: "a", value: "1", enabled: true },
    { key: "b", value: "2", enabled: true, secret: true },
    { key: "c", value: "", enabled: true },
  ]);
  assert.deepEqual(normVars(undefined), []);
});

test("variables anidadas de colección v2.1 sin pisar", () => {
  const nested = collectNestedVars({ item: [{ variable: [{ key: "f", value: "1" }, { key: "dup", value: "n" }], item: [{ variable: [{ key: "r", value: "2", disabled: true }] }] }, { name: "req", variable: [{ key: "f", value: "otro" }] }] });
  assert.deepEqual(nested.map((v) => v.key), ["f", "dup", "r", "f"]);
  const out = foldNestedVars([{ key: "dup", value: "root", enabled: true }], nested);
  assert.deepEqual(out.map((v) => [v.key, v.value]), [["dup", "root"], ["f", "1"], ["r", "2"]]);
  assert.equal(out[2].enabled, false);
});

test("resumen de importación", () => {
  assert.equal(importSummary({ collections: 1, profiles: 2, globals: 5 }), "Importado: 1 colección, 2 perfiles, 5 variables globales");
  assert.equal(importSummary({ collections: 0, profiles: 1, globals: 1 }), "Importado: 1 perfil, 1 variable global");
  assert.equal(importSummary({ collections: 0, profiles: 0, globals: 0 }), "No se importó nada");
});

test("filtro y resolución por ámbito", () => {
  const rows = [{ key: "Host", value: "a", enabled: true }, { key: "tok", value: "zzz", enabled: true, secret: true }];
  assert.deepEqual(filterVarIdx(rows, "host"), [0]);
  assert.deepEqual(filterVarIdx(rows, "zzz"), []);
  const r = resolveVars([{ key: "a", value: "g", enabled: true }], [{ key: "a", value: "c", enabled: true }], [{ key: "a", value: "p", enabled: true }, { key: "off", value: "1", enabled: false }]);
  assert.equal(r.length, 1);
  assert.equal(r[0].scope, "profile");
  assert.deepEqual(r[0].shadowed, ["global", "collection"]);
});

test("URL con variables {{MS_MERCHANT}}/api/... y VarInput sin duplicación de texto al seleccionar", () => {
  const raw = "{{MS_MERCHANT}}/api/merchantAcquirer/merchant/validateMerchantByClient?terminal=1&merchant={{ID}}";
  const edit = applyUrlEdit(raw, []);
  assert.equal(edit.url, "{{MS_MERCHANT}}/api/merchantAcquirer/merchant/validateMerchantByClient");
  assert.equal(buildUrl(edit.url, edit.params), raw);
  assert.equal(encodeParam("{{ID}}"), "{{ID}}");

  // Comprueba que VarInput e index.css incluyen la protección contra el doble renderizado en selección (::selection transparente y translateX)
  const varInputSrc = readFileSync("src/components/VarInput.tsx", "utf8");
  const cssSrc = readFileSync("src/index.css", "utf8");
  assert.ok(varInputSrc.includes("caesar-transparent-text"));
  assert.ok(varInputSrc.includes("WebkitTextFillColor: \"transparent\""));
  assert.ok(varInputSrc.includes("translateX("));
  assert.ok(cssSrc.includes("input.caesar-transparent-text::selection"));
  assert.ok(cssSrc.includes("-webkit-text-fill-color: transparent !important"));
});

test("substitute: el perfil pisa, claves con espacios y variables anidadas", async () => {
  const { substitute } = await import("./vars.ts");
  const globals = [{ key: "host", value: "g.example", enabled: true }, { key: "base", value: "https://{{host}}/api", enabled: true }];
  const coll = [{ key: "token", value: "c", enabled: true }];
  const prof = [{ key: "host ", value: "p.example", enabled: true }, { key: "token", value: "p", enabled: false }];
  const all = [...globals, ...coll, ...prof];
  assert.equal(substitute("{{base}}/x?t={{ token }}", all), "https://p.example/api/x?t=c");
  assert.equal(substitute("{{nope}}", all), "{{nope}}");
  // ciclos: no se cuelga y deja la variable sin resolver
  assert.equal(substitute("{{a}}", [{ key: "a", value: "{{b}}", enabled: true }, { key: "b", value: "{{a}}", enabled: true }]), "{{a}}");
});

test("resolveVars da el valor final y missingProfileKeys", async () => {
  const { missingProfileKeys } = await import("./vars.ts");
  const r = resolveVars([{ key: "base", value: "{{host}}/v1", enabled: true }], [], [{ key: "host", value: "dev", enabled: true }]);
  assert.equal(r.find((x) => x.key === "base").final, "dev/v1");
  const a = { id: "a", name: "A", vars: [{ key: "host", value: "", enabled: true }] };
  const b = { id: "b", name: "B", vars: [{ key: "host", value: "", enabled: true }, { key: "token", value: "", enabled: true }] };
  assert.deepEqual(missingProfileKeys(a, [a, b]), ["token"]);
  assert.deepEqual(missingProfileKeys(b, [a, b]), []);
});

test("routeScriptVars + applyVarChanges reparten por ámbito", async () => {
  const { routeScriptVars, applyVarChanges } = await import("./vars.ts");
  const g = [{ key: "shared", value: "g", enabled: true }];
  const c = [{ key: "cv", value: "1", enabled: true }];
  const p = [{ key: "tok", value: "old", enabled: false }];
  const r = routeScriptVars({ globals: g, coll: c, prof: p }, [
    { key: "tok", value: "new", scope: "environment" },
    { key: "cv", value: "2", scope: "collection" },
    { key: "loc", value: "n", scope: "local" },
    { key: "x", value: "1", scope: "globals" },
    { key: "shared", scope: "globals", unset: true },
  ]);
  assert.deepEqual(r.prof.map((x) => x.key), ["tok"]);
  assert.deepEqual(r.coll.map((x) => x.key), ["cv"]);
  assert.deepEqual(r.globals.map((x) => x.key), ["x", "shared"]);
  // al escribir queda activada y el valor inicial no cambia (solo el actual), como en Postman
  assert.deepEqual(applyVarChanges(p, r.prof), [{ key: "tok", value: "new", initial: "old", enabled: true }]);
  assert.deepEqual(applyVarChanges(g, r.globals), [{ key: "x", value: "1", initial: "", enabled: true }]);
  // sin perfil activo pm.environment no guarda nada (Postman: "no environment selected")
  const none = routeScriptVars({ globals: [], coll: [], prof: null }, [{ key: "a", value: "1", scope: "environment" }]);
  assert.equal(none.coll.length + none.globals.length, 0);
  // clear vacía el ámbito
  assert.deepEqual(applyVarChanges(c, [{ key: "", clear: true }]), []);
});

test("dinámicas, nombres con {{ }} y exportar perfil a Postman", async () => {
  const { substitute, normKey, profileToPostmanEnv } = await import("./vars.ts");
  assert.match(substitute("{{$guid}}", []), /^[0-9a-f-]{36}$/);
  assert.match(substitute("{{$timestamp}}", []), /^\d{10}$/);
  // si el usuario define $timestamp, manda la suya
  assert.equal(substitute("{{$timestamp}}", [{ key: "$timestamp", value: "1", enabled: true }]), "1");
  assert.equal(normKey(" {{ host }} "), "host");
  assert.equal(substitute("{{host}}", [{ key: "{{host}}", value: "h", enabled: true }]), "h");
  const env = parsePostmanEnv(JSON.parse(profileToPostmanEnv({ id: "p", name: "Dev", vars: [{ key: "a", value: "1", enabled: true, secret: true }, { key: "b", value: "2", enabled: false }] })));
  assert.deepEqual(env, { kind: "environment", name: "Dev", vars: [{ key: "a", value: "1", initial: "1", enabled: true, secret: true }, { key: "b", value: "2", initial: "2", enabled: false }] });
});

test("Insomnia: subentornos -> perfiles y exportar YAML con perfiles", async () => {
  const { detectAndParse, exportYaml, exportHar } = await import("./interchange.ts");
  const yaml = exportYaml(
    { type: "folder", name: "C", children: [{ type: "request", name: "r", method: "GET", url: "{{base}}/x", params: [], headers: [], body: { mode: "none", raw: "", formdata: [], urlencoded: [] }, auth: { type: "none" } }], variables: [{ key: "base", value: "https://{{host}}", enabled: true }] },
    [],
    [{ id: "1", name: "Dev", vars: [{ key: "host", value: "dev", enabled: true }] }, { id: "2", name: "Prod", vars: [{ key: "host", value: "prod", enabled: true }] }],
  );
  const back = detectAndParse(yaml);
  assert.equal(back.kind, "ready");
  assert.deepEqual(back.data.variables, [{ key: "base", value: "https://{{host}}", enabled: true }]);
  assert.deepEqual(back.data.profiles.map((p) => [p.name, p.vars[0].value]), [["Dev", "dev"], ["Prod", "prod"]]);
  // HAR: el perfil activo pisa y se resuelven anidadas
  const har = JSON.parse(exportHar({ type: "folder", name: "C", children: [{ type: "request", name: "r", method: "GET", url: "{{base}}/x", params: [], headers: [], body: { mode: "none", raw: "", formdata: [], urlencoded: [] }, auth: { type: "none" } }], variables: [{ key: "base", value: "https://{{host}}", enabled: true }, { key: "host", value: "coll", enabled: false }] }, [{ key: "host", value: "glob", enabled: true }], [{ key: "host", value: "prof", enabled: true }]));
  assert.equal(har.log.entries[0].request.url, "https://prof/x");
});
