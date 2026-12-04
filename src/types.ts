export interface KV {
  key: string;
  value: string;
  enabled: boolean;
  /**
   * Solo variables: valor INICIAL (como Postman). `value` es el valor ACTUAL, el que se usa al enviar (si está vacío, se usa el inicial).
   * El inicial es lo que se comparte con el equipo y se exporta. Sin esto (lo guardado antes), el inicial es igual al actual.
   */
  initial?: string;
  /** Solo variables: valor secreto (se muestra oculto; se exporta a Postman como type "secret"). Opcional: lo guardado antes no lo tiene. */
  secret?: boolean;
  /** Solo form-data: "text" (por defecto) o "file" */
  kind?: "text" | "file";
  /** Ruta del archivo elegido con el selector nativo (kind === "file") */
  path?: string;
  /** Solo form-data: Content-Type de esa parte (p. ej. application/json). Vacío = automático. */
  contentType?: string;
}

/** Perfil de variables (como un Environment de Postman): conjunto con nombre que se activa con el selector junto a «Enviar». */
export interface VarProfile {
  id: string;
  name: string;
  vars: KV[];
}

/** Perfiles de un espacio de trabajo y el que está activo (null = ninguno). */
export interface ProfilesState {
  list: VarProfile[];
  active: string | null;
}

export type BodyMode = "none" | "json" | "text" | "formdata" | "urlencoded" | "graphql";

export interface BodyData {
  mode: BodyMode;
  raw: string;
  formdata: KV[];
  urlencoded: KV[];
  /** Modo GraphQL: consulta y variables (JSON en texto). */
  gqlQuery?: string;
  gqlVars?: string;
  /** Operación a ejecutar cuando la query tiene varias (operationName). */
  gqlOp?: string;
}

export type AuthType =
  | "none" | "inherit" | "bearer" | "basic" | "apikey"
  | "digest" | "ntlm" | "oauth1" | "oauth2" | "wsse" | "awsv4" | "akamai";

export interface AuthData {
  type: AuthType;
  token: string;
  username: string;
  password: string;
  key: string;
  value: string;
  in: "header" | "query";
  /** Campos propios de cada tipo (OAuth, AWS, NTLM…). */
  extra?: Record<string, string>;
}

export interface Settings {
  followRedirects: boolean;
  timeoutSecs: number;
  verifySsl: boolean;
  /** Versión de HTTP: automática (por defecto), 1.1 o 2. Opcional: lo guardado antes no la tiene. */
  httpVersion?: "auto" | "1.1" | "2";
}

/** Tipo de petición: HTTP (por defecto, también lo guardado antes), WebSocket o GraphQL. */
export type RequestKind = "http" | "ws" | "gql";

/** Formato del compositor de mensajes WebSocket. */
export type WsMsgFormat = "text" | "json" | "hex" | "base64";

export interface WsSavedMsg {
  id: string;
  name: string;
  format: WsMsgFormat;
  data: string;
}

/** Configuración propia de una petición WebSocket (se guarda con ella). */
export interface WsConfig {
  /** Sec-WebSocket-Protocol, separados por comas. */
  subprotocols: string;
  handshakeTimeoutSecs: number;
  verifySsl: boolean;
  autoReconnect: boolean;
  reconnectAttempts: number;
  reconnectDelaySecs: number;
  /** 0 = sin ping periódico. */
  pingIntervalSecs: number;
  /** Mensaje en el compositor. */
  draftFormat: WsMsgFormat;
  draft: string;
  /** Mensajes guardados (nombre + contenido). */
  saved: WsSavedMsg[];
}

/** Estado editable de una petición. `url` es la base SIN query; los params viven en `params`. */
export interface RequestState {
  method: string;
  url: string;
  params: KV[];
  headers: KV[];
  auth: AuthData;
  body: BodyData;
  settings: Settings;
  /** Script post-respuesta (Tests). Opcional: borradores antiguos no lo tienen. */
  tests?: string;
  /** Script pre-request: se ejecuta antes de enviar (puede cambiar variables y la petición). */
  prerequest?: string;
  /** "ws" = WebSocket (method vale "WS"). Ausente = http. */
  kind?: RequestKind;
  ws?: WsConfig;
}

export type TreeNode =
  | { type: "folder"; name: string; children: TreeNode[]; /** Id estable (para recordar si está desplegada aunque cambie su posición). */ uid?: string; /** Última modificación (ms), para el merge LWW. */ updatedAt?: number; /** Variables de la colección (solo carpeta raíz). */ variables?: KV[]; /** Colección compartida con un equipo (solo carpeta raíz): código, si la creó esta cuenta y marca de la última versión de la nube. */ team?: { code: string; owner: boolean; seen: number; /** Huella del contenido de la última versión sincronizada (evita subidas innecesarias). */ h?: string }; /** Autorización de la colección o carpeta (la heredan las peticiones con "Inherit"). */ auth?: Partial<AuthData> & { type?: string }; /** Scripts de la colección (solo carpeta raíz): se ejecutan antes que los de cada petición. */ prerequest?: string; tests?: string }
  | {
      type: "request";
      name: string;
      /** Id estable y última modificación (ms) para el merge LWW. */
      id?: string;
      updatedAt?: number;
      method: string;
      url: string;
      headers: KV[];
      body: Partial<BodyData> & { mode: string };
      auth: Partial<AuthData> & { type?: string };
      tests?: string;
      prerequest?: string;
      kind?: RequestKind;
      ws?: WsConfig;
    };

export type RequestNode = Extract<TreeNode, { type: "request" }>;

export interface ImportedCollection {
  root: TreeNode;
  variables: KV[];
  /** Scripts de la colección (Postman: event de la colección). */
  prerequest?: string;
  tests?: string;
  /** Entornos con nombre que trae el archivo (subentornos de Insomnia): se importan como perfiles. */
  profiles?: { name: string; vars: KV[] }[];
}

export interface ResponseData {
  status: number;
  statusText: string;
  timeMs: number;
  sizeBytes: number;
  truncated: boolean;
  headers: [string, string][];
  body: string;
  pretty: string | null;
  timeline: { id: string; label: string; ms: number; detail: string }[];
  /** "text" (JSON, XML, texto), "html", "pdf", "image", "audio", "video" o "binary". */
  kind: "text" | "html" | "pdf" | "image" | "audio" | "video" | "binary";
  contentType: string;
  /** Nombre sugerido al guardar la respuesta. */
  fileName: string;
  /** Bytes en base64 (todo salvo text y html). */
  bodyB64: string | null;
}

export interface StepState {
  id: string;
  label: string;
  state: "pending" | "active" | "done" | "error";
  ms: number;
  detail: string;
}

export interface ProgressEvent {
  id: string;
  label: string;
  state: "start" | "progress" | "done" | "error";
  ms: number;
  detail: string;
}

/** Estado del actualizador de la app. */
export type UpdateState =
  | { phase: "idle" }
  | { phase: "checking" }
  | { phase: "uptodate" }
  | { phase: "available"; version: string; current: string; notes: string | null }
  | { phase: "installing"; version: string; downloaded: number; total: number | null }
  | { phase: "error"; message: string };

/** Pestaña de petición abierta. `path` enlaza con el nodo guardado en la colección (null = borrador). */
export interface Tab {
  id: string;
  req: RequestState;
  path: string | null;
  name: string;
  dirty: boolean;
}

/** Lápida de un nodo borrado (merge LWW entre equipos). */
export interface Tombstone { id: string; at: number }
