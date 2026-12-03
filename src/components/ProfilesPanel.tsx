import { useEffect, useRef, useState } from "react";
import { AlertTriangle, Check, Copy, Download, MoreHorizontal, Pencil, Plus, Power, Trash2, X } from "lucide-react";
import { saveTextFile } from "../api";
import { useToast } from "./Toast";
import VarTable from "./VarTable";
import { newProfileId } from "../lib/workspaces";
import { missingProfileKeys, profileToPostmanEnv, uniqueProfileName } from "../lib/vars";
import type { KV, ProfilesState, VarProfile } from "../types";
import { t } from "../lib/i18n";

interface Props {
  profiles: ProfilesState;
  onChange: (p: ProfilesState) => void;
  /** Pestaña grande: lista a la izquierda y tabla a la derecha. Sin esto (sidebar), la tabla va debajo de la lista. */
  wide?: boolean;
  /** Perfil seleccionado al abrir. */
  initialId?: string | null;
}

/** Nombres que se ofrecen al empezar (se traducen al crear). */
const STARTERS = ["Desarrollo", "Pruebas", "Producción"];

/** Gestor de perfiles de variables (como los Environments de Postman): crear, renombrar, duplicar, borrar, activar y editar sus variables. */
export default function ProfilesPanel({ profiles, onChange, wide = false, initialId = null }: Props) {
  const [selId, setSelId] = useState<string | null>(initialId && profiles.list.some((p) => p.id === initialId) ? initialId : (profiles.active ?? profiles.list[0]?.id ?? null));
  const [menu, setMenu] = useState<string | null>(null);
  const [confirmDel, setConfirmDel] = useState<string | null>(null);
  const [renaming, setRenaming] = useState<string | null>(null);
  /** Formulario «Nuevo perfil»: nombre y si se copian las claves (sin valores) del perfil seleccionado. */
  const [creating, setCreating] = useState<null | { name: string; copyKeys: boolean }>(null);
  const sel = profiles.list.find((p) => p.id === selId) ?? null;

  useEffect(() => {
    if (selId && !profiles.list.some((p) => p.id === selId)) setSelId(profiles.active ?? profiles.list[0]?.id ?? null);
    else if (!selId && profiles.list.length) setSelId(profiles.active ?? profiles.list[0].id);
  }, [profiles.list, profiles.active, selId]);

  // Si se cambia el perfil activo desde el selector junto a «Enviar», el editor pasa a mostrar ese.
  const lastActive = useRef(profiles.active);
  useEffect(() => {
    if (profiles.active !== lastActive.current && profiles.active) setSelId(profiles.active);
    lastActive.current = profiles.active;
  }, [profiles.active]);

  const patch = (id: string, f: (p: VarProfile) => VarProfile) => onChange({ ...profiles, list: profiles.list.map((p) => (p.id === id ? f(p) : p)) });
  const names = (skip?: string) => profiles.list.filter((p) => p.id !== skip).map((p) => p.name);

  const startCreate = () => {
    setMenu(null);
    setCreating({ name: uniqueProfileName(`${t("Perfil")} ${profiles.list.length + 1}`, names()), copyKeys: !!sel && sel.vars.some((v) => v.key.trim()) });
  };
  /** Crea un perfil. El primero que se crea queda activo, para que sus variables se usen sin más pasos. */
  const create = (rawName: string, vars: KV[] = []) => {
    const p: VarProfile = { id: newProfileId(), name: uniqueProfileName(rawName, names()), vars };
    const first = profiles.list.length === 0;
    onChange({ list: [...profiles.list, p], active: first ? p.id : profiles.active });
    setSelId(p.id);
    setCreating(null);
    return p;
  };
  const submitCreate = () => {
    if (!creating) return;
    const keys = creating.copyKeys && sel ? sel.vars.filter((v) => v.key.trim()).map((v) => ({ key: v.key, value: "", enabled: v.enabled, ...(v.secret ? { secret: true } : {}) })) : [];
    create(creating.name.trim() || `${t("Perfil")} ${profiles.list.length + 1}`, keys);
  };
  const createStarters = () => {
    const list = [...profiles.list];
    for (const n of STARTERS) list.push({ id: newProfileId(), name: uniqueProfileName(t(n), list.map((p) => p.name)), vars: [] });
    onChange({ list, active: profiles.active ?? list[0]?.id ?? null });
    setSelId(list[0]?.id ?? null);
  };
  const dup = (src: VarProfile) => {
    const p: VarProfile = { id: newProfileId(), name: uniqueProfileName(`${src.name} (${t("copia")})`, names()), vars: src.vars.map((v) => ({ ...v })) };
    onChange({ ...profiles, list: [...profiles.list, p] });
    setSelId(p.id);
  };
  const del = (id: string) => {
    onChange({ list: profiles.list.filter((p) => p.id !== id), active: profiles.active === id ? null : profiles.active });
    setConfirmDel(null);
  };
  const toast = useToast();
  const exportProfile = async (p: VarProfile) => {
    try {
      const name = `${p.name.replace(/[<>:"/\\|?*\x00-\x1f]/g, "_").trim() || "perfil"}.postman_environment.json`;
      const saved = await saveTextFile(name, profileToPostmanEnv(p), "json");
      if (saved) toast.show(`${t("Perfil exportado")}: ${saved}`);
    } catch (e) {
      toast.show(String((e as Error)?.message ?? e), "err");
    }
  };
  const toggleActive = (id: string) => onChange({ ...profiles, active: profiles.active === id ? null : id });
  const activate = (id: string) => onChange({ ...profiles, active: id });

  const newForm = creating && (
    <form
      className="space-y-1.5 rounded-lg p-2 ring-1 ring-aqua/60"
      onSubmit={(e) => {
        e.preventDefault();
        submitCreate();
      }}
    >
      <div className="flex items-center gap-1.5">
        <input
          autoFocus
          value={creating.name}
          onChange={(e) => setCreating({ ...creating, name: e.target.value })}
          onFocus={(e) => e.currentTarget.select()}
          onKeyDown={(e) => {
            if (e.key === "Escape") {
              e.preventDefault();
              e.stopPropagation();
              setCreating(null);
            }
          }}
          spellCheck={false}
          placeholder={t("Nombre del perfil")}
          aria-label={t("Nombre del perfil")}
          className="min-w-0 flex-1 rounded-md bg-deep px-2 py-1 text-sm text-mist outline-none ring-1 ring-fg/10 focus:ring-aqua"
        />
        <button type="submit" className="rounded-md p-1 text-aqua hover:bg-aqua/15" title={t("Crear")} aria-label={t("Crear")}>
          <Check size={15} />
        </button>
        <button type="button" onClick={() => setCreating(null)} className="rounded-md p-1 text-slate hover:bg-fg/10 hover:text-mist" title={t("Cancelar")} aria-label={t("Cancelar")}>
          <X size={15} />
        </button>
      </div>
      {sel && sel.vars.some((v) => v.key.trim()) && (
        <label className="flex cursor-pointer items-center gap-1.5 px-0.5 text-xs text-slate">
          <input type="checkbox" checked={creating.copyKeys} onChange={(e) => setCreating({ ...creating, copyKeys: e.target.checked })} className="accent-[var(--t-accent)]" />
          <span className="truncate">{t("Copiar los nombres de variable de")} «{sel.name}» ({t("sin valores")})</span>
        </label>
      )}
    </form>
  );

  const list = (
    <div className="space-y-1" role="listbox" aria-label={t("Perfiles de variables")}>
      {profiles.list.map((p) => {
        const on = profiles.active === p.id;
        const isSel = sel?.id === p.id;
        const count = p.vars.filter((v) => v.key.trim()).length;
        return (
          <div key={p.id} role="option" aria-selected={isSel} className={`relative rounded-lg ring-1 ${isSel ? "bg-fg/5 ring-iris/60" : "ring-fg/10 hover:ring-fg/20"}`}>
            <div className="flex items-center gap-1.5 px-2 py-1.5">
              <button
                onClick={() => toggleActive(p.id)}
                className={`flex h-4 w-4 shrink-0 items-center justify-center rounded-full ring-1 focus-visible:outline focus-visible:outline-2 focus-visible:outline-aqua ${on ? "bg-aqua/20 text-aqua ring-aqua" : "text-transparent ring-fg/30 hover:text-slate"}`}
                title={on ? t("Perfil activo: clic para desactivarlo") : t("Activar este perfil")}
                aria-label={on ? t("Desactivar este perfil") : t("Activar este perfil")}
                aria-pressed={on}
              >
                <Check size={10} />
              </button>
              {renaming === p.id ? (
                <input
                  autoFocus
                  defaultValue={p.name}
                  spellCheck={false}
                  aria-label={t("Nombre del perfil")}
                  onFocus={(e) => e.currentTarget.select()}
                  onBlur={(e) => {
                    const v = e.currentTarget.value.trim();
                    if (v && v !== p.name) patch(p.id, (x) => ({ ...x, name: uniqueProfileName(v, names(p.id)) }));
                    setRenaming(null);
                  }}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") e.currentTarget.blur();
                    else if (e.key === "Escape") {
                      e.preventDefault();
                      e.stopPropagation();
                      e.currentTarget.value = p.name;
                      e.currentTarget.blur();
                    }
                  }}
                  className="min-w-0 flex-1 rounded bg-deep px-1 text-sm text-mist outline-none ring-1 ring-aqua"
                />
              ) : (
                <button onClick={() => setSelId(p.id)} onDoubleClick={() => setRenaming(p.id)} className={`min-w-0 flex-1 truncate text-left text-sm focus-visible:outline focus-visible:outline-2 focus-visible:outline-aqua ${on ? "font-semibold text-mist" : "text-silver"}`} title={t("Doble clic para renombrar")}>
                  {p.name || t("Sin nombre")}
                </button>
              )}
              {on && <span className="rounded-md bg-aqua/20 px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-[0.025em] text-aqua">{t("Activo")}</span>}
              <span className="min-w-[1.25rem] rounded-md bg-fg/5 px-1 text-center text-[10px] text-slate" title={`${count} ${t(count === 1 ? "variable" : "variables")}`}>{count}</span>
              <button onClick={() => setMenu(menu === p.id ? null : p.id)} className="text-slate hover:text-mist" title={t("Acciones del perfil")} aria-label={t("Acciones del perfil")} aria-haspopup="menu" aria-expanded={menu === p.id}>
                <MoreHorizontal size={15} />
              </button>
            </div>
            {confirmDel === p.id && (
              <div className="flex items-center gap-2 border-t border-fg/10 px-2 py-1.5 text-xs" role="alert">
                <span className="flex-1 text-slate">{t("¿Eliminar este perfil y sus variables?")}</span>
                <button autoFocus onClick={() => del(p.id)} className="font-semibold uppercase text-rose">{t("Eliminar")}</button>
                <button onClick={() => setConfirmDel(null)} className="uppercase text-slate hover:text-mist">{t("Cancelar")}</button>
              </div>
            )}
            {menu === p.id && (
              <>
                <div className="fixed inset-0 z-40" onMouseDown={() => setMenu(null)} />
                <div role="menu" className="absolute right-1 top-8 z-50 min-w-[10rem] rounded-lg bg-kelp p-1 text-sm shadow-lg ring-1 ring-fg/15">
                  {[
                    { icon: <Power size={13} />, label: on ? t("Desactivar") : t("Activar"), run: () => toggleActive(p.id) },
                    { icon: <Pencil size={13} />, label: t("Renombrar"), run: () => { setSelId(p.id); setRenaming(p.id); } },
                    { icon: <Copy size={13} />, label: t("Duplicar"), run: () => dup(p) },
                    { icon: <Download size={13} />, label: t("Exportar (Postman)"), run: () => void exportProfile(p) },
                    { icon: <Trash2 size={13} />, label: t("Eliminar"), run: () => setConfirmDel(p.id), danger: true },
                  ].map((a) => (
                    <button
                      key={a.label}
                      role="menuitem"
                      onClick={() => {
                        setMenu(null);
                        a.run();
                      }}
                      className={`flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left hover:bg-fg/10 ${a.danger ? "text-rose" : "text-silver hover:text-mist"}`}
                    >
                      {a.icon} {a.label}
                    </button>
                  ))}
                </div>
              </>
            )}
          </div>
        );
      })}
      {newForm ?? (
        profiles.list.length > 0 && (
          <button onClick={startCreate} className="flex w-full items-center justify-center gap-1 rounded-lg py-1.5 text-xs text-silver border border-dashed border-fg/15 hover:border-aqua/50 hover:text-aqua focus-visible:outline focus-visible:outline-2 focus-visible:outline-aqua">
            <Plus size={13} /> {t("Nuevo perfil")}
          </button>
        )
      )}
    </div>
  );

  const missing = sel ? missingProfileKeys(sel, profiles.list) : [];
  const selOn = !!sel && profiles.active === sel.id;
  const editor = sel ? (
    <div className="space-y-1.5">
      <div className="flex items-center gap-2 px-1">
        <p className="eyebrow min-w-0 flex-1 truncate" title={sel.name}>{t("Variables de")} «{sel.name}»</p>
      </div>
      {!selOn && (
        <div className="flex items-start gap-1.5 rounded-lg bg-amber-500/10 px-2 py-1.5 text-xs text-silver ring-1 ring-amber-500/30" role="status">
          <AlertTriangle size={13} className="mt-0.5 shrink-0 text-amber-400" aria-hidden />
          <span className="flex-1">{t("Este perfil no está activo: sus variables no se usan al enviar.")}</span>
          <button onClick={() => activate(sel.id)} className="shrink-0 font-semibold text-aqua hover:underline">{t("Activar")}</button>
        </div>
      )}
      {missing.length > 0 && (
        <div className="flex items-start gap-1.5 rounded-lg bg-fg/5 px-2 py-1.5 text-xs text-slate ring-1 ring-fg/10" role="status">
          <span className="min-w-0 flex-1">
            {t("Otros perfiles tienen variables que este no:")}{" "}
            <span className="font-mono text-silver">{missing.slice(0, 4).join(", ")}{missing.length > 4 ? ` +${missing.length - 4}` : ""}</span>
          </span>
          <button
            onClick={() => patch(sel.id, (x) => ({ ...x, vars: [...x.vars.filter((v) => v.key.trim() || v.value), ...missing.map((key) => ({ key, value: "", enabled: true }))] }))}
            className="shrink-0 font-semibold text-aqua hover:underline"
          >
            {t("Añadir")}
          </button>
        </div>
      )}
      <VarTable key={sel.id} compact={!wide} rows={sel.vars} onChange={(vars) => patch(sel.id, (x) => ({ ...x, vars }))} />
    </div>
  ) : null;

  const empty = (
    <div className="space-y-2 px-1 py-1">
      <p className="text-xs text-slate">
        {t("Crea perfiles (Desarrollo, Pruebas, Producción…) y cambia entre ellos desde el selector junto a «Enviar». También puedes importar un entorno de Postman con «Importar».")}
      </p>
      {newForm ?? (
        <div className="flex flex-wrap gap-1.5">
          <button onClick={startCreate} className="flex items-center gap-1 rounded-lg bg-aqua/15 px-2.5 py-1 text-xs font-semibold text-aqua hover:bg-aqua/25">
            <Plus size={13} /> {t("Nuevo perfil")}
          </button>
          <button onClick={createStarters} className="rounded-lg px-2.5 py-1 text-xs text-silver ring-1 ring-fg/15 hover:text-aqua hover:ring-aqua/50" title={STARTERS.map((n) => t(n)).join(", ")}>
            {t("Crear Desarrollo, Pruebas y Producción")}
          </button>
        </div>
      )}
    </div>
  );

  return wide ? (
    <div className="grid min-h-0 grid-cols-[minmax(12rem,16rem)_minmax(0,1fr)] gap-4">
      <div className="space-y-2">
        {profiles.list.length === 0 ? empty : list}
      </div>
      <div>{editor ?? (profiles.list.length > 0 ? <p className="text-xs text-slate">{t("Selecciona un perfil para editar sus variables.")}</p> : null)}</div>
    </div>
  ) : (
    <div className="space-y-2">
      {profiles.list.length === 0 ? empty : list}
      {editor && <div className="border-t border-fg/10 pt-2">{editor}</div>}
    </div>
  );
}
