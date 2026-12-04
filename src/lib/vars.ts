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
      if (typeof r.initial === "string") out.initial = r.initial;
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
    // Postman exporta «value» (el valor inicial); algunas versiones añaden initialValue/currentValue.
    const initial = [v.initialValue, v.value].map(str).find((s) => s !== "") ?? "";
    const value = str(v.currentValue) || initial;
    const kv: KV = { key, value, initial, enabled: v.enabled !== false && v.disabled !== true };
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
      map.set(key, { key, value: effValue(v), final: effValue(v), secret: !!v.secret, scope, shadowed });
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
    if (v.enabled && k) map.set(k, effValue(v));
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

/** Ámbito de una escritura de script: `pm.variables` (local, temporal), `pm.environment` (perfil), `pm.globals`, `pm.collectionVariables`. */
export type ScriptScope = "local" | "environment" | "globals" | "collection";
export interface ScriptVarChange {
  key: string;
  value?: string;
  scope?: ScriptScope;
  unset?: boolean;
  /** pm.<ámbito>.clear(): borra todas las variables de ese ámbito. */
  clear?: boolean;
}
export interface VarLayers { globals: KV[]; coll: KV[] | null; prof: KV[] | null }
type Layer = keyof VarLayers;

/**
 * Reparte lo que escribió un script entre las capas que se guardan, como Postman:
 * `pm.environment` → perfil activo, `pm.collectionVariables` → colección, `pm.globals` → globales.
 * `pm.variables` (local) no se guarda. Si la capa no existe (sin perfil o sin colección), el cambio se descarta.
 */
export function routeScriptVars(layers: VarLayers, changes: ScriptVarChange[]): Record<Layer, ScriptVarChange[]> {
  const out: Record<Layer, ScriptVarChange[]> = { globals: [], coll: [], prof: [] };
  for (const c of changes) {
    const k = c.key.trim();
    if (!k && !c.clear) continue;
    const l: Layer | null = c.scope === "globals" ? "globals" : c.scope === "collection" ? (layers.coll ? "coll" : null) : c.scope === "environment" ? (layers.prof ? "prof" : null) : null;
    if (l) out[l].push({ ...c, key: k });
  }
  return out;
}

/**
 * Aplica escrituras y borrados (en orden) a una lista, como Postman: un script cambia el VALOR ACTUAL; el inicial no se toca
 * (una variable nueva creada por un script tiene el inicial vacío). Al escribir, la variable queda activada. Sin cambios devuelve la misma lista.
 */
export function applyVarChanges(list: KV[], changes: ScriptVarChange[]): KV[] {
  if (!changes.length) return list;
  let next = list;
  for (const c of changes) {
    if (c.clear) {
      next = [];
      continue;
    }
    const same = (v: KV) => normKey(v.key) === c.key;
    if (c.unset) next = next.filter((v) => !same(v));
    else if (next.some(same)) next = next.map((v) => (same(v) ? { ...v, initial: initialOf(v), value: c.value ?? "", enabled: true } : v));
    else next = [...next, { key: c.key, value: c.value ?? "", initial: "", enabled: true }];
  }
  return next;
}

// ───── valor inicial y valor actual (como Postman) ─────
/** Valor inicial: el que se comparte (equipo, exportar). Lo guardado antes no lo tiene: entonces es igual al actual. */
export const initialOf = (v: KV): string => v.initial ?? v.value;
/** Valor que se usa al enviar: el actual; si está vacío, el inicial. */
export const effValue = (v: KV): string => (v.value !== "" ? v.value : (v.initial ?? ""));
/** «Persistir»: el valor actual pasa a ser también el inicial. */
export const persistVars = (list: KV[]): KV[] => list.map((v) => ({ ...v, initial: v.value }));
/** «Restablecer»: el valor actual vuelve al inicial. */
export const resetVars = (list: KV[]): KV[] => list.map((v) => ({ ...v, value: initialOf(v), initial: initialOf(v) }));
/** Lo que se comparte con el equipo o se exporta: solo valores iniciales (el actual es de cada persona). */
export const sharedVars = (list: KV[]): KV[] => list.map((v) => ({ ...v, value: initialOf(v), initial: initialOf(v) }));
/**
 * Variables que llegan del equipo (solo iniciales): se toman tal cual, pero cada persona conserva su valor actual
 * en las claves que ya tenía y lo había cambiado respecto al inicial.
 */
export function mergeShared(local: KV[], incoming: KV[]): KV[] {
  return incoming.map((v) => {
    const mine = local.find((l) => normKey(l.key) === normKey(v.key));
    return mine && mine.value !== initialOf(mine) ? { ...v, initial: initialOf(v), value: mine.value } : v;
  });
}

/** Colecciones que llegan del equipo: en cada una (por uid) se conserva el valor actual local de sus variables. */
export function mergeSharedCollections<T extends { type: string; uid?: string; variables?: KV[] }>(local: T[], incoming: T[]): T[] {
  return incoming.map((n) => {
    if (n.type !== "folder" || !n.variables) return n;
    const mine = local.find((l) => l.type === "folder" && l.uid && l.uid === n.uid);
    return mine?.variables ? { ...n, variables: mergeShared(mine.variables, n.variables) } : n;
  });
}

/** Perfiles que llegan del equipo: se conserva el valor actual local de cada perfil (por id). */
export function mergeSharedProfiles(local: VarProfile[], incoming: VarProfile[]): VarProfile[] {
  return incoming.map((p) => {
    const mine = local.find((l) => l.id === p.id);
    return mine ? { ...p, vars: mergeShared(mine.vars, p.vars) } : p;
  });
}

/** Perfil → entorno de Postman (v2.1), para exportarlo e importarlo en Postman, Caesar u otras herramientas. */
export function profileToPostmanEnv(p: VarProfile): string {
  const doc = {
    id: p.id,
    name: p.name,
    values: p.vars
      .filter((v) => v.key.trim())
      .map((v) => ({ key: v.key.trim(), value: initialOf(v), type: v.secret ? "secret" : "default", enabled: v.enabled })),
    _postman_variable_scope: "environment",
  };
  return JSON.stringify(doc, null, 2);
}
