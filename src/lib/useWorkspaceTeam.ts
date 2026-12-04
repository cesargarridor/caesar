import { useEffect, useRef, useState, type Dispatch, type SetStateAction } from "react";
import { teamPull, teamPush } from "../api";
import { FOCUS_GAP_MS, hashJson } from "./useTeamSync";
import { ensureIds } from "./tree";
import { t } from "./i18n";
import type { WsMeta } from "./workspaces";
import type { KV, ProfilesState, TreeNode, VarProfile } from "../types";
import { normProfiles } from "./workspaces";
import { mergeShared, mergeSharedCollections, mergeSharedProfiles, sharedVars } from "./vars";

/**
 * Espacio de trabajo compartido con un equipo: usa el mismo código y la misma nube que las colecciones de equipo,
 * pero lo que se comparte es el espacio entero (todas sus colecciones y, si quien lo comparte lo elige, sus variables).
 * Solo se sincroniza el espacio que está abierto, y con la misma filosofía: subir en segundo plano tras guardar y bajar
 * al volver a la ventana y al pulsar «Actualizar» (primero la fecha; el contenido solo si hay algo más nuevo).
 * Si la nube tiene cambios más nuevos que la versión sobre la que se editó, la subida se frena y se marca un conflicto.
 */
export interface WsPayload {
  name: string;
  collections: TreeNode[];
  /** null = las variables no se comparten (cada persona conserva las suyas). */
  vars: KV[] | null;
  /** Perfiles de variables (sin el activo, que es de cada persona). null = no vienen (versión anterior o no se comparten). */
  envs: VarProfile[] | null;
}

/**
 * JSON que viaja a la nube. Las colecciones van sin marca de equipo. Los perfiles solo se añaden si hay alguno,
 * para que el contenido (y su huella) no cambie a quien no los usa.
 */
export function wsPayloadJson(name: string, collections: TreeNode[], vars: KV[] | null, envs: VarProfile[] | null = null): string {
  // Variables solo con su valor INICIAL: el actual es de cada persona (como Postman).
  const cols = collections.map((n) => {
    if (n.type !== "folder") return n;
    const { team: _t, ...rest } = n as TreeNode & { team?: unknown };
    void _t;
    return (rest.type === "folder" && rest.variables ? { ...rest, variables: sharedVars(rest.variables) } : rest) as TreeNode;
  });
  const sv = vars ? sharedVars(vars) : null;
  const se = envs && envs.length ? envs.map((p) => ({ ...p, vars: sharedVars(p.vars) })) : null;
  return JSON.stringify({ kind: "workspace", v: 1, name, collections: cols, vars: sv, ...(se ? { envs: se } : {}) });
}

export function parseWsPayload(json: string): WsPayload | null {
  try {
    const p = JSON.parse(json);
    if (p?.kind !== "workspace" || !Array.isArray(p.collections)) return null;
    return {
      name: typeof p.name === "string" && p.name ? p.name : t("Personal"),
      collections: p.collections,
      vars: Array.isArray(p.vars) ? p.vars : null,
      envs: Array.isArray(p.envs) ? normProfiles({ list: p.envs, active: null }).list : null,
    };
  } catch {
    return null;
  }
}

export const hasTeamCollections = (cols: TreeNode[]) => cols.some((c) => c.type === "folder" && c.team);

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export function useWorkspaceTeam(args: {
  wsList: WsMeta[];
  wsId: string;
  collections: TreeNode[];
  vars: KV[];
  setCollections: Dispatch<SetStateAction<TreeNode[]>>;
  setVars: Dispatch<SetStateAction<KV[]>>;
  profiles: ProfilesState;
  setProfiles: Dispatch<SetStateAction<ProfilesState>>;
  setWsList: Dispatch<SetStateAction<WsMeta[]>>;
  notify: (kind: "ok" | "err", text: string) => void;
}) {
  const a = useRef(args);
  a.current = args;
  const busy = useRef(false);
  const warned = useRef("");
  const [refreshing, setRefreshing] = useState(false);
  const [conflict, setConflict] = useState(false);
  const conflictRef = useRef(false);
  conflictRef.current = conflict;
  const lastFocus = useRef(0);
  const refreshHits = useRef<number[]>([]);

  const patch = (id: string, p: Partial<NonNullable<WsMeta["team"]>>) =>
    a.current.setWsList((list) => list.map((w) => (w.id === id && w.team ? { ...w, team: { ...w.team, ...p } } : w)));

  /** Lo que se comparte del espacio: con «compartir variables», las globales y los perfiles. */
  const payload = (name: string, shareVars: boolean | undefined, cols: TreeNode[], vars: KV[], envs: VarProfile[]) =>
    wsPayloadJson(name, cols, shareVars ? vars : null, shareVars ? envs : null);
  /** Perfiles que llegan: se sustituye la lista y se conserva el perfil elegido aquí si sigue existiendo. */
  const takeEnvs = (envs: VarProfile[]) =>
    a.current.setProfiles((cur) => ({ list: mergeSharedProfiles(cur.list, envs), active: cur.active && envs.some((p) => p.id === cur.active) ? cur.active : null }));

  /** Sincroniza el espacio abierto. `pull` = el usuario pidió actualizar. Devuelve "changed" | "same" | "failed". */
  const run = async (pull: boolean, silent = false): Promise<"changed" | "same" | "failed"> => {
    while (busy.current) await sleep(150);
    if (conflictRef.current) return "same"; // en conflicto: no se toca nada hasta que el usuario elija
    busy.current = true;
    // Se lee todo de golpe, antes de cualquier espera.
    const { wsList, wsId, collections, vars, profiles, setCollections, setVars, setWsList, notify } = a.current;
    const ws = wsList.find((w) => w.id === wsId);
    try {
      const team = ws?.team;
      if (!ws || !team) return "same";
      const code = team.code;
      const json = payload(ws.name, team.vars, collections, vars, profiles.list);
      const h = hashJson(json);
      const known = team.h;

      const doPush = async () => {
        const stamp = await teamPush(code, json, team.seen, false);
        patch(ws.id, { seen: stamp, h });
      };
      const doPull = async (): Promise<boolean> => {
        const doc = await teamPull(code, team.seen);
        if (!doc) return false;
        const p = parseWsPayload(doc.json);
        if (!p) throw new Error(t("El espacio compartido no es válido."));
        // Lo que llega trae solo valores iniciales: cada persona conserva su valor actual.
        const cols = mergeSharedCollections(collections, ensureIds(p.collections));
        const vs = team.vars && p.vars ? mergeShared(vars, p.vars) : null;
        const es = team.vars && p.envs ? mergeSharedProfiles(profiles.list, p.envs) : null;
        setCollections(cols);
        if (vs) setVars(vs);
        if (es) takeEnvs(es);
        setWsList((list) =>
          list.map((w) =>
            w.id === ws.id && w.team
              ? { ...w, name: p.name, team: { ...w.team, seen: doc.updatedAt, h: hashJson(payload(p.name, team.vars, cols, vs ?? vars, es ?? profiles.list)) } }
              : w,
          ),
        );
        return true;
      };

      if (known === undefined) {
        if (await doPull()) return "changed";
        await doPush();
      } else if (h !== known) {
        await doPush();
      } else if (pull) {
        if (await doPull()) return "changed";
      }
      warned.current = "";
      return "same";
    } catch (e) {
      const msg = typeof e === "string" ? e : e instanceof Error ? e.message : "";
      if (msg === "CONFLICT") {
        setConflict(true);
        return "same";
      }
      if (msg === "NOT_FOUND") {
        // El dueño dejó de compartirlo o eliminó su cuenta: se conserva la copia local, ya sin vínculo.
        setWsList((list) => list.map((w) => (w.id === ws?.id ? { ...w, team: undefined } : w)));
        notify("err", t("«{0}» ya no se comparte (su dueño la eliminó). Conservas tu copia local.", ws?.name ?? ""));
      } else if (pull && !silent) {
        notify("err", msg || t("Error desconocido"));
      } else if (warned.current !== msg) {
        warned.current = msg;
        if (msg && !/sin conexión|No has iniciado/i.test(msg)) notify("err", msg);
      }
      return "failed";
    } finally {
      busy.current = false;
    }
  };

  // Un conflicto pertenece al espacio abierto: al cambiar de espacio se olvida (se volverá a detectar al subir).
  useEffect(() => setConflict(false), [args.wsId]);

  // Subida en segundo plano tras guardar cambios (el arranque no cuenta: no hay nada nuevo).
  const first = useRef(true);
  useEffect(() => {
    if (first.current) {
      first.current = false;
      return;
    }
    if (!args.wsList.find((w) => w.id === args.wsId)?.team) return;
    const id = setTimeout(() => void run(false), 2000);
    return () => clearTimeout(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [args.collections, args.vars, args.profiles.list, args.wsId]);

  // Al volver a la ventana: una comprobación de fechas del espacio abierto (nunca sondeo con la ventana en segundo plano).
  useEffect(() => {
    const onFocus = () => {
      const now = Date.now();
      if (now - lastFocus.current < FOCUS_GAP_MS) return;
      const cur = a.current;
      if (!cur.wsList.find((w) => w.id === cur.wsId)?.team) return;
      lastFocus.current = now;
      void run(true, true);
    };
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const errMsg = (e: unknown) => (typeof e === "string" ? e : e instanceof Error ? e.message : t("Error desconocido"));

  return {
    conflict,
    /** Versión de la nube y versión local, para la vista de diferencias del conflicto. */
    loadDiff: async (): Promise<{ cloud: string; local: string } | null> => {
      const { wsList, wsId, collections, vars, profiles, notify } = a.current;
      const ws = wsList.find((w) => w.id === wsId);
      if (!ws?.team) return null;
      try {
        const doc = await teamPull(ws.team.code, 0);
        return doc ? { cloud: doc.json, local: payload(ws.name, ws.team.vars, collections, vars, profiles.list) } : null;
      } catch (e) {
        notify("err", errMsg(e));
        return null;
      }
    },
    /** «Sobrescribir mis cambios»: descarta lo local y baja la versión de la nube. */
    resolveKeepCloud: async () => {
      const { wsList, wsId, notify } = a.current;
      const ws = wsList.find((w) => w.id === wsId);
      if (!ws?.team) return setConflict(false);
      try {
        setConflict(false);
        const doc = await teamPull(ws.team.code, 0);
        if (!doc) return;
        const p = parseWsPayload(doc.json);
        if (!p) throw new Error(t("El espacio compartido no es válido."));
        const cols = mergeSharedCollections(a.current.collections, ensureIds(p.collections));
        const vs = ws.team.vars && p.vars ? mergeShared(a.current.vars, p.vars) : null;
        const es = ws.team.vars && p.envs ? mergeSharedProfiles(a.current.profiles.list, p.envs) : null;
        a.current.setCollections(cols);
        if (vs) a.current.setVars(vs);
        if (es) takeEnvs(es);
        a.current.setWsList((list) =>
          list.map((w) =>
            w.id === ws.id && w.team
              ? { ...w, name: p.name, team: { ...w.team, seen: doc.updatedAt, h: hashJson(payload(p.name, w.team.vars, cols, vs ?? a.current.vars, es ?? a.current.profiles.list)) } }
              : w,
          ),
        );
      } catch (e) {
        setConflict(true);
        notify("err", errMsg(e));
      }
    },
    /** «Forzar subida»: escribe lo local en la nube aunque pise lo del compañero. */
    resolveForce: async () => {
      const { wsList, wsId, collections, vars, profiles, notify } = a.current;
      const ws = wsList.find((w) => w.id === wsId);
      if (!ws?.team) return setConflict(false);
      try {
        const json = payload(ws.name, ws.team.vars, collections, vars, profiles.list);
        const stamp = await teamPush(ws.team.code, json, ws.team.seen, true);
        patch(ws.id, { seen: stamp, h: hashJson(json) });
        setConflict(false);
      } catch (e) {
        notify("err", errMsg(e));
      }
    },
    refreshing,
    /** Sube ya lo pendiente (antes de cambiar de espacio o cerrar sesión). */
    flush: async () => {
      await run(false);
    },
    /** Sincroniza (sube o baja) el espacio compartido actual si hace falta, sin mostrar aviso de «ya actualizado». */
    sync: async () => {
      await run(true, true);
    },
    /** Rueda de actualizar. */
    refresh: async () => {
      const now = Date.now();
      refreshHits.current = refreshHits.current.filter((x) => now - x < 60_000);
      if (refreshHits.current.length >= 3) return;
      refreshHits.current.push(now);
      setRefreshing(true);
      try {
        const r = await run(true);
        if (r !== "failed") a.current.notify("ok", r === "changed" ? t("Espacio actualizado.") : t("Ya tienes la última versión."));
      } finally {
        setRefreshing(false);
      }
    },
  };
}
