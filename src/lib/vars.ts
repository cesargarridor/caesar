// Lógica pura (sin React ni Tauri) de variables: entornos/globales de Postman, perfiles, fusión y resumen de importación.
import type { KV, VarProfile } from "../types";

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);
const str = (v: unknown): string => (typeof v === "string" ? v : v == null ? "" : typeof v === "object" ? JSON.stringify(v) : String(v));

/** Migración transparente: acepta cualquier cosa y devuelve variables válidas; `secret` solo si es true (lo guardado antes no cambia). */
export function normVars(raw: unknown): KV[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((r): r is Obj => isObj(r))
    .map((r) => {
      const out: KV = { key: str(r.key), value: str(r.value), enabled: r.enabled !== false };
      if (r.secret === true) out.secret = true;
      return out;
    });
}

export type PostmanEnv =
  | { kind: "environment"; name: string; vars: KV[] }
  | { kind: "globals"; vars: KV[] };

function envValues(doc: Obj): KV[] {
  const list = Array.isArray(doc.values) ? doc.values.filter(isObj) : [];
  const out: KV[] = [];
  for (const v of list) {
    const key = str(v.key);
    if (!key) continue;
    const value = [v.value, v.currentValue, v.initialValue].map(str).find((s) => s !== "") ?? "";
    const kv: KV = { key, value, enabled: v.enabled !== false && v.disabled !== true };
    if (v.type === "secret") kv.secret = true;
    out.push(kv);
  }
  return out;
}

/** Reconoce un entorno o unas globales de Postman ({name, values[]}). null = no lo es. */
export function parsePostmanEnv(doc: unknown): PostmanEnv | null {
  if (!isObj(doc) || !Array.isArray(doc.values)) return null;
  const scope = str(doc._postman_variable_scope);
  const name = str(doc.name).trim();
  if (!name && !scope) return null;
  const vars = envValues(doc);
  if (scope === "globals" || (scope === "" && name.toLowerCase() === "globals")) return { kind: "globals", vars };
  return { kind: "environment", name: name || "Environment", vars };
}

/** Fusiona globales importadas: si la clave existe se actualiza su valor (y secret/enabled); no se borra nada. */
export function mergeGlobals(existing: KV[], incoming: KV[]): { vars: KV[]; added: number; updated: number } {
  let added = 0;
  let updated = 0;
  const vars = existing.map((v) => ({ ...v }));
  for (const inc of incoming) {
    if (!inc.key) continue;
    const i = vars.findIndex((v) => v.key === inc.key);
    if (i >= 0) {
      const { secret: _s, ...rest } = vars[i];
      vars[i] = { ...rest, value: inc.value, enabled: inc.enabled, ...(inc.secret ? { secret: true } : {}) };
      updated++;
    } else {
      vars.push({ ...inc });
      added++;
    }
  }
  return { vars, added, updated };
}

/** Nombre libre: «X», «X (2)», «X (3)»… (sin distinguir mayúsculas). */
export function uniqueProfileName(name: string, taken: string[]): string {
  const base = name.trim() || "Perfil";
  const set = new Set(taken.map((n) => n.trim().toLowerCase()));
  if (!set.has(base.toLowerCase())) return base;
  for (let n = 2; ; n++) {
    const c = `${base} (${n})`;
    if (!set.has(c.toLowerCase())) return c;
  }
}

/** Perfil nuevo a partir de un entorno de Postman. Nunca queda activo. */
export function profileFromEnv(env: { name: string; vars: KV[] }, existing: VarProfile[], id: string): VarProfile {
  return { id, name: uniqueProfileName(env.name, existing.map((p) => p.name)), vars: env.vars.map((v) => ({ ...v })) };
}

/** Variables `variable` de carpetas y peticiones de una colección v2.1 (la de la raíz ya la procesa Rust). */
export function collectNestedVars(doc: unknown): KV[] {
  const out: KV[] = [];
  const walk = (items: unknown) => {
    if (!Array.isArray(items)) return;
    for (const it of items) {
      if (!isObj(it)) continue;
      if (Array.isArray(it.variable)) {
        for (const v of it.variable) {
          if (!isObj(v)) continue;
          const key = str(v.key ?? v.id);
          if (key) out.push({ key, value: str(v.value), enabled: v.disabled !== true });
        }
      }
      walk(it.item);
    }
  };
  if (isObj(doc)) walk(doc.item);
  return out;
}

/** Añade las variables anidadas a las de la colección sin pisar claves ya definidas (la primera aparición gana). */
export function foldNestedVars(rootVars: KV[], nested: KV[]): KV[] {
  const have = new Set(rootVars.map((v) => v.key));
  const out = [...rootVars];
  for (const v of nested) {
    if (have.has(v.key)) continue;
    have.add(v.key);
    out.push(v);
  }
  return out;
}

export interface ImportCounts {
  collections: number;
  profiles: number;
  /** Variables globales añadidas o actualizadas. */
  globals: number;
}

/** «Importado: 1 colección, 2 perfiles, 5 variables globales». `tr` traduce (por defecto, español tal cual). */
export function importSummary(c: ImportCounts, tr: (s: string) => string = (s) => s): string {
  const parts: string[] = [];
  if (c.collections) parts.push(`${c.collections} ${tr(c.collections === 1 ? "colección" : "colecciones")}`);
  if (c.profiles) parts.push(`${c.profiles} ${tr(c.profiles === 1 ? "perfil" : "perfiles")}`);
  if (c.globals) parts.push(`${c.globals} ${tr(c.globals === 1 ? "variable global" : "variables globales")}`);
  return parts.length ? `${tr("Importado")}: ${parts.join(", ")}` : tr("No se importó nada");
}

/** Filtra filas por texto (clave o valor no secreto); devuelve los índices originales. */
export function filterVarIdx(rows: KV[], q: string): number[] {
  const s = q.trim().toLowerCase();
  const all = rows.map((_, i) => i);
  if (!s) return all;
  return all.filter((i) => rows[i].key.toLowerCase().includes(s) || (!rows[i].secret && rows[i].value.toLowerCase().includes(s)));
}

export type VarScope = "global" | "collection" | "profile";
export interface ResolvedVar {
  key: string;
  value: string;
  /** Valor final al enviar, con las {{x}} que contenga ya sustituidas. */
  final: string;
  secret: boolean;
  scope: VarScope;
  /** Ámbitos que define esta clave y quedan pisados. */
  shadowed: VarScope[];
}

/** Variables efectivas (precedencia: perfil > colección > globales) con su ámbito de origen. Solo las activadas. */
export function resolveVars(globals: KV[], coll: KV[], prof: KV[]): ResolvedVar[] {
  const order: [VarScope, KV[]][] = [["global", globals], ["collection", coll], ["profile", prof]];
  const map = new Map<string, ResolvedVar>();
  for (const [scope, list] of order) {
    for (const v of list) {
      const key = normKey(v.key);
      if (!key || !v.enabled) continue;
      const prev = map.get(key);
      // Dentro de un mismo ámbito, la última repetida gana (igual que al enviar), sin contarse como «pisada».
      const shadowed = prev ? (prev.scope === scope ? prev.shadowed : [...prev.shadowed, prev.scope]) : [];
      map.set(key, { key, value: v.value, final: v.value, secret: !!v.secret, scope, shadowed });
    }
  }
  const values = varMap([...globals, ...coll, ...prof]);
  for (const r of map.values()) r.final = substitute(r.value, values);
  return [...map.values()].sort((a, b) => a.key.localeCompare(b.key));
}

// ───── sustitución de {{variables}} ─────
const VAR_TOKEN = /\{\{\s*([^{}]+?)\s*\}\}/g;
/** Profundidad máxima al resolver variables que usan otras ({{baseUrl}} = "{{host}}/api"). Corta ciclos. */
const MAX_DEPTH = 10;

/** Nombre efectivo de una variable: sin espacios alrededor; se tolera escribirlo como «{{host}}» (se usa «host»). */
export const normKey = (key: string | undefined) => (key ?? "").trim().replace(/^\{\{\s*([^{}]*?)\s*\}\}$/, "$1");

/** Mapa clave → valor de las variables activadas. Las que van después pisan a las anteriores (globales < colección < perfil). */
export function varMap(vars: KV[]): Map<string, string> {
  const map = new Map<string, string>();
  for (const v of vars) {
    const k = normKey(v.key);
    if (v.enabled && k) map.set(k, v.value);
  }
  return map;
}

const hex = (n: number) => Array.from({ length: n }, () => Math.floor(Math.random() * 16).toString(16)).join("");
const uuid = () =>
  typeof crypto !== "undefined" && typeof crypto.randomUUID === "function" ? crypto.randomUUID() : `${hex(8)}-${hex(4)}-4${hex(3)}-${"89ab"[Math.floor(Math.random() * 4)]}${hex(3)}-${hex(12)}`;

/** Variables dinámicas de Postman: se generan al enviar si nadie define una variable con ese nombre. */
export const DYNAMIC_VARS: Record<string, () => string> = {
  $guid: uuid,
  $randomUUID: uuid,
  $timestamp: () => String(Math.floor(Date.now() / 1000)),
  $isoTimestamp: () => new Date().toISOString(),
  $randomInt: () => String(Math.floor(Math.random() * 1001)),
  $randomBoolean: () => String(Math.random() < 0.5),
};

function expand(s: string, map: Map<string, string>, stack: string[]): string {
  if (!s.includes("{{")) return s;
  return s.replace(VAR_TOKEN, (m, k: string) => {
    const v = map.get(k) ?? (Object.prototype.hasOwnProperty.call(DYNAMIC_VARS, k) ? DYNAMIC_VARS[k]() : undefined);
    if (v === undefined || stack.includes(k) || stack.length >= MAX_DEPTH) return m;
    return expand(v, map, [...stack, k]);
  });
}

/**
 * Reemplaza {{variable}} usando las variables definidas; las desconocidas se dejan tal cual.
 * Si el valor de una variable contiene otras {{x}}, también se resuelven (p. ej. una de la colección que usa una del perfil).
 */
export function substitute(s: string, vars: KV[] | Map<string, string>): string {
  if (!s || !s.includes("{{")) return s;
  return expand(s, vars instanceof Map ? vars : varMap(vars), []);
}

/** Claves que tienen otros perfiles y este no (en orden de aparición, sin repetir). Útil para que todos los perfiles definan lo mismo. */
export function missingProfileKeys(profile: VarProfile, all: VarProfile[]): string[] {
  const own = new Set(profile.vars.map((v) => v.key.trim()).filter(Boolean));
  const out: string[] = [];
  for (const p of all) {
    if (p.id === profile.id) continue;
    for (const v of p.vars) {
      const k = v.key.trim();
      if (k && !own.has(k) && !out.includes(k)) out.push(k);
    }
  }
  return out;
}

/** A qué ámbito escribe un script: `pm.environment` → perfil, `pm.globals` → globales, `pm.collectionVariables` → colección, `pm.variables`/antiguas → donde ya exista. */
export type ScriptScope = "auto" | "environment" | "globals" | "collection";
export interface ScriptVarChange { key: string; value?: string; scope?: ScriptScope; unset?: boolean }
export interface VarLayers { globals: KV[]; coll: KV[] | null; prof: KV[] | null }
type Layer = keyof VarLayers;

/**
 * Reparte lo que escribió un script entre las tres capas (decide con las variables que había al enviar):
 * - `environment`: perfil activo (si no hay, colección; si no, globales).
 * - `collection`: colección abierta (si no hay, globales).
 * - `globals`: globales.
 * - `auto` (pm.variables): la capa más alta que ya la define (perfil > colección > globales); si no existe, globales.
 * Un borrado en `auto` quita la variable de la capa más alta que la tenga.
 */
export function routeScriptVars(layers: VarLayers, changes: ScriptVarChange[]): Record<Layer, ScriptVarChange[]> {
  const out: Record<Layer, ScriptVarChange[]> = { globals: [], coll: [], prof: [] };
  const has = (l: KV[] | null, k: string) => !!l?.some((v) => v.key.trim() === k);
  for (const c of changes) {
    const k = c.key.trim();
    if (!k) continue;
    const scope = c.scope ?? "auto";
    let l: Layer;
    if (scope === "globals") l = "globals";
    else if (scope === "collection") l = layers.coll ? "coll" : "globals";
    else if (scope === "environment") l = layers.prof ? "prof" : layers.coll ? "coll" : "globals";
    else l = has(layers.prof, k) ? "prof" : has(layers.coll, k) ? "coll" : "globals";
    out[l].push({ ...c, key: k });
  }
  return out;
}

/** Aplica escrituras y borrados (en orden) a una lista. Al escribir, la variable queda activada. Sin cambios devuelve la misma lista. */
export function applyVarChanges(list: KV[], changes: ScriptVarChange[]): KV[] {
  if (!changes.length) return list;
  let next = list;
  for (const c of changes) {
    const same = (v: KV) => v.key.trim() === c.key;
    if (c.unset) next = next.filter((v) => !same(v));
    else if (next.some(same)) next = next.map((v) => (same(v) ? { ...v, value: c.value ?? "", enabled: true } : v));
    else next = [...next, { key: c.key, value: c.value ?? "", enabled: true }];
  }
  return next;
}

/** Perfil → entorno de Postman (v2.1), para exportarlo e importarlo en Postman, Caesar u otras herramientas. */
export function profileToPostmanEnv(p: VarProfile): string {
  const doc = {
    id: p.id,
    name: p.name,
    values: p.vars
      .filter((v) => v.key.trim())
      .map((v) => ({ key: v.key.trim(), value: v.value, type: v.secret ? "secret" : "default", enabled: v.enabled })),
    _postman_variable_scope: "environment",
  };
  return JSON.stringify(doc, null, 2);
}
