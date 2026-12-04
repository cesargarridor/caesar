import { useEffect, useId, useRef, useState } from "react";
import { Eye, EyeOff, Lock, RotateCcw, Save, Search, Trash2 } from "lucide-react";
import type { KV } from "../types";
import { t } from "../lib/i18n";
import { filterVarIdx, initialOf, normKey, persistVars, resetVars } from "../lib/vars";
import VarInput from "./VarInput";

interface Props {
  rows: KV[];
  onChange: (rows: KV[]) => void;
  /** Sidebar estrecha: solo el valor actual, y el tipo se cambia con un candado en vez de un desplegable. */
  compact?: boolean;
  /** Texto del estado vacío. */
  empty?: string;
}

const input =
  "w-full bg-kelp border border-fg/10 rounded-md px-2 py-1 text-sm focus:outline-none focus-visible:border-aqua focus-visible:ring-1 focus-visible:ring-aqua";

/**
 * Tabla de variables al estilo de Postman: activar, Variable, Tipo (default/secret), Valor inicial, Valor actual, buscador,
 * fila vacía al final y borrar. El valor ACTUAL es el que se usa al enviar (si está vacío, el inicial); el INICIAL es el que
 * se comparte con el equipo y se exporta. «Persistir todo» copia los actuales a los iniciales; «Restablecer todo», al revés.
 */
export default function VarTable({ rows, onChange, compact = false, empty }: Props) {
  const [q, setQ] = useState("");
  const [shown, setShown] = useState<Set<number>>(new Set());
  const searchId = useId();
  const idx = filterVarIdx(rows, q);
  const named = rows.filter((r) => r.key).length;
  const differs = rows.some((r) => r.key && r.value !== initialOf(r));
  // Avisos por fila: clave repetida (solo cuenta la última activada) o con caracteres que impiden usarla como {{clave}}.
  const lastOf = new Map<string, number>();
  rows.forEach((r, i) => {
    const k = normKey(r.key);
    if (k && r.enabled) lastOf.set(k, i);
  });
  const keyIssue = (i: number): string | null => {
    const k = normKey(rows[i].key);
    if (!k) return null;
    if (/[{}]/.test(rows[i].key)) return t("El nombre no puede llevar llaves { }: escribe solo el nombre, sin {{ }}.");
    if (rows[i].enabled && lastOf.get(k) !== i) return t("Nombre repetido: se usa la última fila activada con este nombre.");
    return null;
  };

  const update = (i: number, patch: Partial<KV>) => onChange(rows.map((r, n) => (n === i ? { ...r, ...patch } : r)));
  /**
   * Valor actual: fija el inicial (lo guardado antes no lo tenía y era igual al actual). En la tabla compacta (sin columna de
   * inicial), si iban a la par el inicial lo sigue, como al escribir el inicial en Postman.
   */
  const setCurrent = (i: number, value: string) => {
    const r = rows[i];
    update(i, compact && r.value === initialOf(r) ? { initial: value, value } : { initial: initialOf(r), value });
  };
  /** Valor inicial: si el actual iba a la par, lo sigue (como en Postman al escribir en una variable nueva). */
  const setInitial = (i: number, initial: string) => {
    const r = rows[i];
    update(i, r.value === initialOf(r) ? { initial, value: initial } : { initial });
  };
  const setSecret = (i: number, on: boolean) => {
    const { secret: _s, ...rest } = rows[i];
    onChange(rows.map((r, n) => (n === i ? (on ? { ...rest, secret: true } : rest) : r)));
  };
  const toggleShow = (i: number) =>
    setShown((s) => {
      const n = new Set(s);
      if (n.has(i)) n.delete(i);
      else n.add(i);
      return n;
    });
  const remove = (i: number) => {
    onChange(rows.filter((_, n) => n !== i));
    setShown(new Set());
  };
  const box = useRef<HTMLDivElement>(null);
  const focus = useRef<{ i: number; f: "k" | "i" | "v"; pos: number } | null>(null);
  const addFrom = (f: "k" | "i" | "v", text: string) => {
    focus.current = { i: rows.length, f, pos: text.length };
    // Escribir el inicial rellena también el actual; escribir solo el actual deja el inicial vacío (como Postman).
    const row: KV = f === "k" ? { key: text, value: "", initial: "", enabled: true } : f === "i" ? { key: "", value: text, initial: text, enabled: true } : { key: "", value: text, initial: compact ? text : "", enabled: true };
    onChange([...rows, row]);
  };
  // La fila nueva toma el foco para seguir escribiendo sin perder el cursor.
  useEffect(() => {
    const f = focus.current;
    if (!f) return;
    focus.current = null;
    const el = box.current?.querySelector<HTMLInputElement>(`[data-vr="${f.f}${f.i}"]`);
    el?.focus();
    el?.setSelectionRange(f.pos, f.pos);
  });

  const grid = compact
    ? "grid-cols-[auto_minmax(0,1fr)_minmax(0,1.2fr)_auto_auto]"
    : "grid-cols-[auto_minmax(0,1fr)_6.5rem_minmax(0,1.3fr)_minmax(0,1.3fr)_auto]";

  /** Campo de valor (inicial o actual): oculto si es secreta y no se ha pedido verla. */
  const valueField = (i: number, which: "i" | "v") => {
    const row = rows[i];
    const val = which === "i" ? initialOf(row) : row.value;
    const set = which === "i" ? (v: string) => setInitial(i, v) : (v: string) => setCurrent(i, v);
    const label = which === "i" ? t("Valor inicial") : t("Valor actual");
    const placeholder = which === "v" && !compact ? initialOf(row) || t("Valor actual") : which === "v" && initialOf(row) ? initialOf(row) : t("Valor");
    return row.secret && !shown.has(i) ? (
      <input type="password" data-vr={`${which}${i}`} autoComplete="off" className={input} placeholder={label} aria-label={`${label} (${t("oculto")})`} value={val} onChange={(e) => set(e.target.value)} />
    ) : (
      <VarInput data-vr={`${which}${i}`} className={input} placeholder={placeholder} aria-label={label} title={which === "v" && row.value === "" && initialOf(row) ? t("Vacío: se usa el valor inicial") : undefined} value={val} onChange={(e) => set(e.target.value)} />
    );
  };

  return (
    <div ref={box} className="space-y-1.5" role="group" aria-label={t("Tabla de variables")}>
      <div className="flex items-center gap-2">
        <label htmlFor={searchId} className="relative min-w-0 flex-1">
          <Search size={13} className="pointer-events-none absolute left-2 top-1/2 -translate-y-1/2 text-slate" />
          <input
            id={searchId}
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder={t("Buscar variables")}
            aria-label={t("Buscar variables")}
            spellCheck={false}
            className={`${input} pl-7`}
          />
        </label>
        {!compact && (
          <>
            <button
              onClick={() => onChange(persistVars(rows))}
              disabled={!differs}
              className="flex shrink-0 items-center gap-1 rounded-md px-2 py-1 text-xs text-silver ring-1 ring-fg/15 hover:text-aqua disabled:opacity-40"
              title={t("Copia cada valor actual a su valor inicial (lo que se comparte y se exporta)")}
            >
              <Save size={12} /> {t("Persistir todo")}
            </button>
            <button
              onClick={() => onChange(resetVars(rows))}
              disabled={!differs}
              className="flex shrink-0 items-center gap-1 rounded-md px-2 py-1 text-xs text-silver ring-1 ring-fg/15 hover:text-aqua disabled:opacity-40"
              title={t("Devuelve cada valor actual a su valor inicial")}
            >
              <RotateCcw size={12} /> {t("Restablecer todo")}
            </button>
          </>
        )}
        <span className="shrink-0 text-[11px] text-slate" aria-live="polite">
          {q.trim() ? `${idx.length}/${rows.length}` : `${named} ${named === 1 ? t("variable") : t("variables")}`}
        </span>
      </div>

      {rows.length === 0 && !q && <p className="px-1 text-xs text-slate">{empty ?? t("Aún no hay variables. Escribe en la última fila para añadir la primera.")}</p>}
      {rows.length > 0 && idx.length === 0 && <p className="px-1 text-xs text-slate">{t("Ninguna variable coincide con la búsqueda.")}</p>}

      {!compact && rows.length > 0 && (
        <div className={`grid ${grid} items-center gap-2 px-0.5 text-[10px] font-semibold uppercase tracking-[0.025em] text-slate`}>
          <span className="w-4" />
          <span>{t("Variable")}</span>
          <span>{t("Tipo")}</span>
          <span title={t("Se comparte con el equipo y se exporta")}>{t("Valor inicial")}</span>
          <span title={t("El que se usa al enviar. Es tuyo: no se comparte")}>{t("Valor actual")}</span>
          <span className="w-4" />
        </div>
      )}

      {idx.map((i) => {
        const row = rows[i];
        const reveal = shown.has(i);
        const issue = keyIssue(i);
        return (
          <div key={i} className={`grid ${grid} items-center gap-1.5 ${row.enabled ? "" : "opacity-60"}`}>
            <input
              type="checkbox"
              checked={row.enabled}
              onChange={(e) => update(i, { enabled: e.target.checked })}
              className="accent-[var(--t-accent)]"
              aria-label={t("Activar variable")}
              title={t("Activar o desactivar esta variable")}
            />
            <VarInput
              data-vr={`k${i}`}
              className={`${input} ${issue ? "!border-rose/70" : ""}`}
              placeholder={t("nombre")}
              aria-label={t("Variable")}
              aria-invalid={issue ? true : undefined}
              title={issue ?? undefined}
              value={row.key}
              onChange={(e) => update(i, { key: e.target.value })}
            />
            {!compact && (
              <select value={row.secret ? "secret" : "default"} onChange={(e) => setSecret(i, e.target.value === "secret")} aria-label={t("Tipo")} className={input}>
                <option value="default">default</option>
                <option value="secret">secret</option>
              </select>
            )}
            {!compact && valueField(i, "i")}
            {valueField(i, "v")}
            {compact ? (
              <button
                onClick={() => setSecret(i, !row.secret)}
                className={`rounded p-0.5 ${row.secret ? "text-aqua" : "text-slate hover:text-mist"}`}
                title={row.secret ? t("Secreta: valor oculto (clic para hacerla normal)") : t("Marcar como secreta (oculta el valor)")}
                aria-pressed={!!row.secret}
                aria-label={t("Variable secreta")}
              >
                <Lock size={13} />
              </button>
            ) : (
              <span className="flex items-center gap-1">
                {row.secret ? (
                  <button onClick={() => toggleShow(i)} className="text-slate hover:text-mist" title={reveal ? t("Ocultar valor") : t("Mostrar valor")} aria-label={reveal ? t("Ocultar valor") : t("Mostrar valor")}>
                    {reveal ? <EyeOff size={14} /> : <Eye size={14} />}
                  </button>
                ) : (
                  <span className="w-[14px]" />
                )}
                <button onClick={() => remove(i)} className="text-slate hover:text-rose" title={t("Eliminar")} aria-label={t("Eliminar variable")}>
                  <Trash2 size={14} />
                </button>
              </span>
            )}
            {compact && (
              <button onClick={() => remove(i)} className="text-slate hover:text-rose" title={t("Eliminar")} aria-label={t("Eliminar variable")}>
                <Trash2 size={14} />
              </button>
            )}
          </div>
        );
      })}

      {/* Fila vacía al final: escribir en ella crea la variable. */}
      {!q.trim() && (
        <div className={`grid ${grid} items-center gap-1.5 opacity-80`}>
          <span className="w-4" />
          <input className={input} placeholder={t("Añadir variable")} aria-label={t("Añadir variable")} value="" onChange={(e) => addFrom("k", e.target.value)} />
          {!compact && <span />}
          {!compact && <input className={input} placeholder={t("Valor inicial")} aria-label={t("Valor inicial de la nueva variable")} value="" onChange={(e) => addFrom("i", e.target.value)} />}
          <input className={input} placeholder={compact ? t("Valor") : t("Valor actual")} aria-label={t("Valor de la nueva variable")} value="" onChange={(e) => addFrom("v", e.target.value)} />
          <span className="w-4" />
          {compact && <span className="w-4" />}
        </div>
      )}
    </div>
  );
}
