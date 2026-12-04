import { useState } from "react";
import JsonEditor from "./JsonEditor";
import { t } from "../lib/i18n";

type Which = "prerequest" | "tests";

interface Props {
  prerequest: string;
  tests: string;
  onPrerequest: (s: string) => void;
  onTests: (s: string) => void;
  /** "collection": scripts de la colección (se ejecutan antes que los de cada petición). */
  scope?: "request" | "collection";
}

const PRE_EXAMPLE = `// Antes de enviar: variables, cabeceras, firmas…
pm.environment.set("timestamp", Date.now());
pm.request.headers.upsert({ key: "X-Request-Id", value: pm.variables.replaceIn("{{$guid}}") });`;

const PRE_TOKEN_EXAMPLE = `// Pide un token y lo guarda en el perfil activo antes de enviar
pm.sendRequest({
  url: pm.environment.get("authUrl"),
  method: "POST",
  header: { "Content-Type": "application/json" },
  body: { mode: "raw", raw: JSON.stringify({ user: pm.environment.get("user"), password: pm.environment.get("password") }) }
}, (err, res) => {
  if (err) { console.log(err); return; }
  pm.environment.set("token", res.json().access_token);
});`;

const TESTS_EXAMPLE = `pm.test("Status 200", () => pm.response.to.have.status(200));
const data = pm.response.json();
pm.environment.set("token", data.access_token);`;

/** Pestaña Scripts como la de Postman: «Pre-request» (antes de enviar) y «Post-response» (tests, tras la respuesta). */
export default function ScriptsEditor({ prerequest, tests, onPrerequest, onTests, scope = "request" }: Props) {
  const [which, setWhich] = useState<Which>(() => (!tests.trim() && prerequest.trim() ? "prerequest" : tests.trim() ? "tests" : "prerequest"));
  const value = which === "prerequest" ? prerequest : tests;
  const onChange = which === "prerequest" ? onPrerequest : onTests;
  const tab = (id: Which, label: string, has: boolean) => (
    <button
      role="tab"
      aria-selected={which === id}
      onClick={() => setWhich(id)}
      className={`flex items-center gap-1.5 rounded-lg px-2.5 py-1 text-xs ${which === id ? "bg-fg/10 font-semibold text-mist" : "text-slate hover:text-mist"}`}
    >
      {label}
      {has && <span className="h-1.5 w-1.5 rounded-full bg-aqua" aria-label={t("Tiene script")} />}
    </button>
  );
  return (
    <div className="flex h-full min-h-64 flex-col gap-2">
      <div role="tablist" className="flex items-center gap-1">
        {tab("prerequest", "Pre-request", !!prerequest.trim())}
        {tab("tests", "Post-response", !!tests.trim())}
      </div>
      <p className="text-xs text-slate">
        {which === "prerequest" ? (
          <>
            {scope === "collection" ? t("Se ejecuta antes de cada petición de la colección (antes que el pre-request de la petición):") : t("Se ejecuta antes de enviar:")}{" "}
            <code className="text-silver">pm.environment.set</code>, <code className="text-silver">pm.variables.set</code>,{" "}
            <code className="text-silver">pm.request.headers.upsert</code>, <code className="text-silver">pm.request.url.query.add</code>,{" "}
            <code className="text-silver">pm.sendRequest</code>, <code className="text-silver">pm.execution.skipRequest()</code>.
          </>
        ) : (
          <>
            {scope === "collection" ? t("Se ejecuta tras la respuesta de cada petición de la colección (antes que los tests de la petición):") : t("Se ejecuta tras recibir la respuesta:")}{" "}
            <code className="text-silver">pm.response.json()</code>, <code className="text-silver">pm.test / pm.expect</code>,{" "}
            <code className="text-silver">pm.environment.set</code>, <code className="text-silver">pm.collectionVariables.set</code>, <code className="text-silver">pm.globals.set</code>.
          </>
        )}{" "}
        {t("pm.environment guarda en el perfil activo; pm.variables solo vale para esta petición.")}
      </p>
      <JsonEditor
        key={which}
        value={value}
        onChange={onChange}
        highlight={false}
        autoClose={`{}[]()""''\`\``}
        placeholder={which === "prerequest" ? PRE_EXAMPLE : TESTS_EXAMPLE}
        className="min-h-48 flex-1"
      />
      {!value.trim() && (
        <div className="flex flex-wrap gap-3">
          {which === "prerequest" ? (
            <>
              <button onClick={() => onChange(PRE_EXAMPLE)} className="text-xs text-silver hover:text-mist">{t("Insertar ejemplo: variables y cabeceras")}</button>
              <button onClick={() => onChange(PRE_TOKEN_EXAMPLE)} className="text-xs text-silver hover:text-mist">{t("Insertar ejemplo: pedir un token con pm.sendRequest")}</button>
            </>
          ) : (
            <button onClick={() => onChange(TESTS_EXAMPLE)} className="text-xs text-silver hover:text-mist">{t("Insertar ejemplo: comprobar el status y guardar el token")}</button>
          )}
        </div>
      )}
    </div>
  );
}
