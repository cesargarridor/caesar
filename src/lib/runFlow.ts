// Ejecución de una petición como en Postman: scripts pre-request (colección → petición) → envío → scripts de tests
// (colección → petición). Lo usan el botón «Enviar» y el runner. Sin React: recibe las variables y devuelve los cambios.
import type { AuthData, KV, RequestState, ResponseData } from "../types";
import { buildExecuteArgs } from "./request.ts";
import { applyUrlEdit, buildUrl } from "./url.ts";
import { varMap, type ScriptVarChange } from "./vars.ts";
import { runScriptAsync, type ScriptRequest, type ScriptResponse, type ScriptResult, type ScriptScopes, type ScriptSendArgs } from "./script.ts";
import { defaultSettings } from "./curl.ts";

import type { ExecArgs } from "./authSign.ts";
export type Exec = (a: ExecArgs) => Promise<ResponseData>;
/** Firma o negocia la autorización (Digest, NTLM, AWS…) justo antes de enviar. */
export type Sign = (auth: AuthData, args: ExecArgs, vars: KV[]) => Promise<ExecArgs>;

/** Scripts de la colección (se ejecutan antes que los de la petición). */
export interface CollectionScripts {
  prerequest?: string;
  tests?: string;
}

export interface FlowInput {
  req: RequestState;
  /** Autorización efectiva (con «Inherit» ya resuelto). */
  auth: AuthData;
  name?: string;
  collection?: CollectionScripts | null;
  /** Valores por ámbito. Se modifican en el sitio: lo que escriben los scripts lo ve el siguiente paso (y la siguiente petición del runner). */
  scopes: ScriptScopes;
  envName?: string;
  iteration?: number;
  iterationCount?: number;
  exec: Exec;
  sign?: Sign;
}

export interface FlowResult {
  response: ResponseData | null;
  /** Error de red o de envío (la petición no llegó a tener respuesta). */
  error: string | null;
  /** pm.execution.skipRequest() en un pre-request. */
  skipped: boolean;
  /** Logs, tests, errores y variables de todos los scripts juntos (pre-request y tests). null = no había scripts. */
  script: ScriptResult | null;
  /** Escrituras en ámbitos que se guardan (pm.environment, pm.collectionVariables, pm.globals), en orden. */
  changes: ScriptVarChange[];
  nextRequest?: string | null;
  /** Lo que se envió de verdad (tras el pre-request), para el historial y la vista de la petición. */
  sent: RequestState;
}

/** Variables de los ámbitos en orden de precedencia de Postman (la última gana): globales < colección < entorno < datos < locales. */
export function scopesToVars(s: ScriptScopes): KV[] {
  const out: KV[] = [];
  for (const m of [s.globals, s.collection, s.environment, s.data, s.local]) if (m) for (const [key, value] of m) out.push({ key, value, enabled: true });
  return out;
}

/** Ámbitos a partir de las listas de variables (solo activadas, con su valor efectivo). */
export function makeScopes(globals: KV[], coll: KV[] | null, prof: KV[] | null, data: KV[] = [], local = new Map<string, string>()): ScriptScopes {
  return { globals: varMap(globals), collection: coll ? varMap(coll) : null, environment: prof ? varMap(prof) : null, data: varMap(data), local };
}

const toScriptReq = (req: RequestState, name?: string): ScriptRequest => ({
  name,
  method: req.method,
  url: buildUrl(req.url, req.params),
  headers: req.headers.map((h) => ({ key: h.key, value: h.value, enabled: h.enabled })),
  body: { mode: req.body.mode, raw: req.body.raw },
});

/** Petición de la UI con lo que haya cambiado el pre-request (URL y query, método, headers, body). */
function applyScriptReq(req: RequestState, rq: ScriptRequest): RequestState {
  const before = buildUrl(req.url, req.params);
  const url = rq.url === before ? { url: req.url, params: req.params } : applyUrlEdit(rq.url, req.params);
  const raw = rq.body?.raw ?? req.body.raw;
  const mode = raw !== req.body.raw && req.body.mode === "none" ? "text" : req.body.mode;
  return {
    ...req,
    method: rq.method || req.method,
    ...url,
    headers: rq.headers.map((h) => ({ ...h })),
    body: { ...req.body, mode, raw },
  };
}

/** Junta resultados de varios scripts en uno (para la pestaña Tests de la respuesta). */
function mergeResults(list: { label: string; r: ScriptResult }[]): ScriptResult | null {
  if (!list.length) return null;
  const out: ScriptResult = { sets: [], unsets: [], changes: [], logs: [], tests: [], errors: [] };
  for (const { label, r } of list) {
    for (const s of r.sets) {
      const i = out.sets.findIndex((x) => x.key === s.key && x.scope === s.scope);
      if (i >= 0) out.sets[i] = s;
      else out.sets.push(s);
    }
    for (const u of r.unsets) if (!out.unsets.includes(u)) out.unsets.push(u);
    out.changes.push(...r.changes);
    out.logs.push(...r.logs);
    out.tests.push(...r.tests);
    out.errors.push(...r.errors.map((e) => `${label}: ${e}`));
    if (r.skip) out.skip = true;
    if (r.nextRequest !== undefined) out.nextRequest = r.nextRequest;
  }
  return out;
}

const errMsg = (e: unknown) => (typeof e === "string" ? e : e instanceof Error ? e.message : String(e));

export async function runRequestFlow(f: FlowInput): Promise<FlowResult> {
  const results: { label: string; r: ScriptResult }[] = [];
  const rq = toScriptReq(f.req, f.name);
  /** pm.sendRequest: petición tal cual (Postman no sustituye {{variables}} aquí; para eso está pm.variables.replaceIn). */
  const sendRequest = async (a: ScriptSendArgs): Promise<ScriptResponse> => {
    const kv = (l: [string, string][]): KV[] => l.map(([key, value]) => ({ key, value, enabled: true }));
    const r = await f.exec({
      method: a.method,
      url: a.url,
      headers: kv(a.headers),
      body: { mode: a.body.mode === "raw" ? "text" : a.body.mode, raw: a.body.raw, formdata: kv(a.body.formdata), urlencoded: kv(a.body.urlencoded) },
      settings: { ...defaultSettings(), ...f.req.settings },
    });
    return { body: r.body, status: r.status, statusText: r.statusText, timeMs: r.timeMs, headers: r.headers };
  };
  const common = { scopes: f.scopes, request: rq, envName: f.envName, iteration: f.iteration, iterationCount: f.iterationCount, sendRequest };

  // 1) pre-request: colección y luego petición
  const pre: [string, string | undefined][] = [["Pre-request (colección)", f.collection?.prerequest], ["Pre-request", f.req.prerequest]];
  for (const [label, src] of pre) {
    if (!src?.trim()) continue;
    results.push({ label, r: await runScriptAsync(src, { ...common, event: "prerequest" }) });
  }
  const sent = applyScriptReq(f.req, rq);
  const merged = () => mergeResults(results);
  const changesOf = () => results.flatMap((x) => x.r.changes);
  if (results.some((x) => x.r.skip)) {
    const script = merged();
    return { response: null, error: null, skipped: true, script, changes: changesOf(), nextRequest: script?.nextRequest, sent };
  }

  // 2) envío, con las variables tal y como las dejó el pre-request
  let response: ResponseData;
  try {
    const vars = scopesToVars(f.scopes);
    const base = buildExecuteArgs({ ...sent, auth: f.auth }, vars);
    const args = f.sign ? await f.sign(f.auth, base, vars) : base;
    response = await f.exec(args);
  } catch (e) {
    const script = merged();
    return { response: null, error: errMsg(e), skipped: false, script, changes: changesOf(), nextRequest: script?.nextRequest, sent };
  }

  // 3) tests: colección y luego petición
  const resp = { body: response.body, status: response.status, statusText: response.statusText, timeMs: response.timeMs, headers: response.headers };
  const post: [string, string | undefined][] = [["Tests (colección)", f.collection?.tests], ["Tests", f.req.tests]];
  const reqAfter = toScriptReq(sent, f.name);
  for (const [label, src] of post) {
    if (!src?.trim()) continue;
    results.push({ label, r: await runScriptAsync(src, { ...common, request: reqAfter, event: "test", ...resp }) });
  }
  const script = merged();
  return { response, error: null, skipped: false, script, changes: changesOf(), nextRequest: script?.nextRequest, sent };
}
