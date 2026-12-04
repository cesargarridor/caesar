import { useRef, useState } from "react";
import { FileSpreadsheet, Play, Square, X } from "lucide-react";
import { executeRequest, runnerPickCsv, type CsvData } from "../api";
import type { KV, TreeNode } from "../types";
import { requestFromNode, resolveInherit } from "../lib/request";
import type { ScriptVarChange } from "../lib/vars";
import { SIGNED_TYPES, signRequest } from "../lib/authSign";
import { makeScopes, runRequestFlow, type CollectionScripts } from "../lib/runFlow";
import { t } from "../lib/i18n";

interface Item { name: string; path: string; node: Extract<TreeNode, { type: "request" }> }
interface Row { n: number; label: string; request: string; status: number | null; ms: number; size: number; ok: boolean; note: string }

const btn = "rounded-xl px-4 py-2 text-sm font-medium text-white shadow-sm hover:brightness-110 disabled:opacity-50 bg-[var(--t-iris)]";
const ghost = "rounded-xl px-4 py-2 text-sm font-medium text-mist ring-1 ring-fg/30 hover:ring-fg/60 disabled:opacity-50";

/** Peticiones HTTP de la carpeta (en orden), con su ruta para heredar la autorización. */
function flatten(nodes: TreeNode[], base: string): Item[] {
  return nodes.flatMap((n, i) => {
    const path = `${base}/${i}`;
    if (n.type === "folder") return flatten(n.children, path);
    return n.kind === "ws" ? [] : [{ name: n.name, path, node: n }];
  });
}

const fmtSize = (b: number) => (b < 1024 ? `${b} B` : b < 1048576 ? `${(b / 1024).toFixed(1)} KB` : `${(b / 1048576).toFixed(1)} MB`);

interface Props {
  folder: Extract<TreeNode, { type: "folder" }>;
  path: string;
  /** Todas las colecciones (para heredar la autorización). */
  collections: TreeNode[];
  /** Variables de cada ámbito al empezar (null = no existe: sin perfil activo). */
  globals: KV[];
  collVars: KV[] | null;
  profVars: KV[] | null;
  envName?: string;
  /** Scripts de la colección (se ejecutan antes que los de cada petición). */
  collection: CollectionScripts | null;
  /** Guarda lo que escriben los scripts en el perfil, la colección o las globales (como Postman: los cambios se quedan). */
  onChanges: (changes: ScriptVarChange[]) => void;
  onClose: () => void;
}

/** Máximo de pasos por iteración con pm.execution.setNextRequest (evita bucles infinitos). */
const MAX_JUMPS = 1000;

/** Collection Runner: ejecuta cada petición de la carpeta por cada fila del CSV, inyectando las columnas como variables. */
export default function RunnerDialog({ folder, path, collections, globals, collVars, profVars, envName, collection, onChanges, onClose }: Props) {
  const [csv, setCsv] = useState<CsvData | null>(null);
  const [rows, setRows] = useState<Row[]>([]);
  const [running, setRunning] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const stop = useRef(false);
  const [iterations, setIterations] = useState(1);
  const items = flatten(folder.children, path);
  const iters = csv ? csv.rows.length : Math.max(1, iterations);
  const total = iters * items.length;

  const pick = async () => {
    setErr(null);
    try {
      const d = await runnerPickCsv();
      if (d) { setCsv(d); setRows([]); }
    } catch (e) {
      setErr(typeof e === "string" ? e : e instanceof Error ? e.message : t("Error desconocido"));
    }
  };

  /**
   * Como el Collection Runner de Postman: cada iteración (una por fila del CSV, o las que elijas) ejecuta las peticiones en orden,
   * con su pre-request y sus tests. Las variables locales (pm.variables) duran toda la ejecución; las del perfil, la colección y
   * las globales se van guardando; las columnas del CSV son pm.iterationData.
   */
  const run = async () => {
    if (running || items.length === 0) return;
    stop.current = false;
    setRunning(true);
    setRows([]);
    let n = 0;
    const local = new Map<string, string>();
    const scopes = makeScopes(globals, collVars, profVars, [], local);
    outer: for (let r = 0; r < iters; r++) {
      scopes.data = new Map(csv ? csv.headers.map((h, j): [string, string] => [h.trim(), csv.rows[r][j] ?? ""]).filter(([k]) => k) : []);
      let i = 0;
      let jumps = 0;
      while (i < items.length) {
        if (stop.current) break outer;
        if (++jumps > MAX_JUMPS) break;
        const it = items[i];
        const req = requestFromNode(it.node);
        const auth = resolveInherit(req.auth, collections, it.path);
        const row: Row = { n: ++n, label: csv ? String(csv.rows[r][0] ?? r + 1) : String(r + 1), request: it.name, status: null, ms: 0, size: 0, ok: false, note: "" };
        const flow = await runRequestFlow({
          req,
          auth,
          name: it.name,
          collection,
          scopes,
          envName,
          iteration: r,
          iterationCount: iters,
          exec: executeRequest,
          sign: (au, base, vs) => (SIGNED_TYPES.includes(au.type) ? signRequest(au, base, vs, executeRequest) : Promise.resolve(base)),
        });
        if (flow.changes.length) onChanges(flow.changes);
        const sc = flow.script;
        if (flow.response) {
          row.status = flow.response.status;
          row.ms = flow.response.timeMs;
          row.size = flow.response.sizeBytes;
          row.ok = flow.response.status < 400;
        } else row.note = flow.skipped ? t("Omitida (skipRequest)") : flow.error ?? t("Error desconocido");
        if (flow.skipped) row.ok = true;
        if (sc) {
          const failed = sc.tests.filter((x) => !x.ok).length;
          if (sc.tests.length) row.note = `${sc.tests.length - failed}/${sc.tests.length} tests`;
          if (failed || sc.errors.length) row.ok = false;
          if (sc.errors.length) row.note = [row.note, sc.errors[0]].filter(Boolean).join(" · ");
        }
        setRows((cur) => [...cur, row]);
        // pm.execution.setNextRequest("nombre") salta a esa petición; null termina esta iteración.
        const next = flow.nextRequest;
        if (next === null) break;
        if (typeof next === "string") {
          const j = items.findIndex((x) => x.name === next);
          if (j < 0) break;
          i = j;
        } else i++;
      }
    }
    setRunning(false);
  };

  const okN = rows.filter((r) => r.ok).length;
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4" role="dialog" aria-modal="true" aria-label={t("Collection Runner")}>
      <div className="flex max-h-[90vh] w-full max-w-3xl flex-col gap-4 overflow-hidden rounded-2xl bg-kelp p-5 ring-1 ring-fg/15">
        <div className="flex items-center justify-between gap-3">
          <h2 className="truncate text-base font-medium text-mist">{t("Collection Runner")} · {folder.name}</h2>
          <button onClick={() => { stop.current = true; onClose(); }} className="text-slate hover:text-mist" aria-label={t("Cerrar")}><X size={18} /></button>
        </div>

        <>
            <p className="text-xs text-slate">{t("Elige un CSV: la primera fila son los nombres de columna. Cada fila ejecuta las {0} petición(es) de esta carpeta, y cada columna se usa como variable (por ejemplo {{id}}).", items.length)}</p>
            <div className="flex flex-wrap items-center gap-2">
              <button className={ghost} onClick={pick} disabled={running}><FileSpreadsheet size={14} className="mr-2 inline" />{csv ? t("Cambiar CSV") : t("Elegir CSV")}</button>
              {csv && !running && <button className="text-xs text-slate hover:text-mist" onClick={() => setCsv(null)}>{t("Quitar CSV")}</button>}
              {!csv && (
                <label className="flex items-center gap-1.5 text-xs text-slate">
                  {t("Iteraciones")}
                  <input
                    type="number"
                    min={1}
                    max={1000}
                    value={iterations}
                    disabled={running}
                    onChange={(e) => setIterations(Math.min(1000, Math.max(1, Math.floor(Number(e.target.value) || 1))))}
                    className="w-16 rounded-lg bg-deep px-2 py-1 text-sm text-mist outline-none ring-1 ring-fg/10 focus:ring-aqua"
                  />
                </label>
              )}
              {!running && <button className={btn} onClick={run} disabled={items.length === 0}><Play size={14} className="mr-2 inline" />{t("Ejecutar")}</button>}
              {running && <button className={ghost} onClick={() => { stop.current = true; }}><Square size={14} className="mr-2 inline" />{t("Detener")}</button>}
              {csv && <span className="text-xs text-slate">{csv.name} · {csv.rows.length} {t("filas")}{csv.truncated ? ` (${t("recortado")})` : ""}</span>}
            </div>
            {err && <p className="text-xs text-red-400">{err}</p>}
            {items.length === 0 && <p className="text-xs text-red-400">{t("Esta carpeta no tiene peticiones HTTP.")}</p>}

            {csv && rows.length === 0 && (
              <div className="min-h-0 overflow-auto rounded-xl ring-1 ring-fg/10">
                <table className="w-full text-left text-xs text-silver">
                  <thead className="bg-deep text-slate"><tr>{csv.headers.map((h, i) => <th key={i} className="px-3 py-2 font-medium">{`{{${h}}}`}</th>)}</tr></thead>
                  <tbody>{csv.rows.slice(0, 5).map((r, i) => <tr key={i} className="border-t border-fg/10">{r.map((c, j) => <td key={j} className="max-w-[12rem] truncate px-3 py-1.5">{c}</td>)}</tr>)}</tbody>
                </table>
              </div>
            )}

            {rows.length > 0 && (
              <>
                <div className="h-1.5 w-full overflow-hidden rounded-full bg-fg/10"><div className="h-full rounded-full bg-[var(--t-iris)] transition-all" style={{ width: `${Math.min(100, (rows.length / total) * 100)}%` }} /></div>
                <p className="text-xs text-slate" role="status">{rows.length}/{total} · {okN} OK · {rows.length - okN} {t("con fallo")}</p>
                <div className="min-h-0 overflow-auto rounded-xl ring-1 ring-fg/10">
                  <table className="w-full text-left text-xs text-silver">
                    <thead className="sticky top-0 bg-deep text-slate"><tr><th className="px-3 py-2">#</th><th className="px-3 py-2">{t("Fila")}</th><th className="px-3 py-2">{t("Petición")}</th><th className="px-3 py-2">{t("Estado")}</th><th className="px-3 py-2">{t("Tiempo")}</th><th className="px-3 py-2">{t("Tamaño")}</th><th className="px-3 py-2" /></tr></thead>
                    <tbody>
                      {rows.slice(-1000).map((r) => (
                        <tr key={r.n} className="border-t border-fg/10">
                          <td className="px-3 py-1.5 text-slate">{r.n}</td>
                          <td className="max-w-[8rem] truncate px-3 py-1.5">{r.label}</td>
                          <td className="max-w-[10rem] truncate px-3 py-1.5">{r.request}</td>
                          <td className={`px-3 py-1.5 font-medium ${r.ok ? "text-emerald-400" : "text-red-400"}`}>{r.status ?? "—"}</td>
                          <td className="px-3 py-1.5">{r.ms} ms</td>
                          <td className="px-3 py-1.5">{fmtSize(r.size)}</td>
                          <td className="max-w-[12rem] truncate px-3 py-1.5 text-slate" title={r.note}>{r.note}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </>
            )}
        </>
      </div>
    </div>
  );
}
