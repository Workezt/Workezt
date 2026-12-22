"use client";

import { useActionState } from "react";
import { useFormStatus } from "react-dom";
import { btn } from "@/components/ui-base";
import { importRosterAction, type ImportState } from "../actions";

function Buttons() {
  const { pending } = useFormStatus();
  return (
    <div className="flex flex-wrap gap-2">
      <button name="mode" value="check" disabled={pending} className={btn.secondary}>{pending ? "Leyendo…" : "Revisar archivo"}</button>
      <button name="mode" value="save" disabled={pending} className={btn.primary}>{pending ? "Importando…" : "Importar"}</button>
    </div>
  );
}

/** Sube el Excel del personal: primero se revisa (sin guardar) y luego se importa. */
export function ImportRoster() {
  const [state, action] = useActionState<ImportState, FormData>(importRosterAction, undefined);
  const r = state?.report;
  const issues = r?.lines.filter((l) => l.issues.length) ?? [];
  return (
    <div className="space-y-3">
      <form action={action} className="space-y-3">
        <p className="text-sm text-slate-600">Usa los títulos del reporte: Número de Documento, Primer Apellido, Segundo Apellido, Nombre, Especialidad o Cargo, Área, Contrato, Turno (06:00 - 13:00), Supervisor, Lugares de trabajo y Código. Quien ya existe se actualiza por su documento.</p>
        <input type="file" name="file" accept=".xlsx,.csv" required className="block text-sm" />
        <label className="flex items-center gap-2 text-sm"><input type="checkbox" name="createMissing" defaultChecked className="h-5 w-5" />Crear la ficha básica de quien no exista en Talento Humano</label>
        <Buttons />
      </form>
      {state?.error && <div role="alert" className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-sm text-rose-700">{state.error}</div>}
      {r && (
        <div className="space-y-2 rounded-2xl border border-[var(--ork-rule)] bg-white p-4 text-sm">
          <b className="block text-base">{r.dryRun ? "Revisión del archivo (no se guardó nada)" : "Importación terminada"}</b>
          <p>{r.created} {r.dryRun ? "por crear" : "creadas"} · {r.updated} {r.dryRun ? "por actualizar" : "actualizadas"} · {r.skipped} omitidas</p>
          {r.areasCreated.length > 0 && <p className="text-slate-600">{r.dryRun ? "Áreas nuevas que se crearán" : "Áreas nuevas"}: {r.areasCreated.join(", ")}</p>}
          {issues.length > 0 && (
            <details open={issues.length <= 20}>
              <summary className="cursor-pointer font-medium text-amber-800">{issues.length} {issues.length === 1 ? "fila para revisar" : "filas para revisar"}</summary>
              <ul className="mt-2 max-h-80 divide-y divide-slate-100 overflow-y-auto">
                {issues.map((l) => <li key={l.row} className="py-1.5"><b>Fila {l.row}</b> · {l.name || "Sin nombre"} {l.doc && `(${l.doc})`}: <span className="text-amber-800">{l.issues.join(", ")}</span>{l.action === "omitir" && " · no se importa"}</li>)}
              </ul>
            </details>
          )}
          {!r.dryRun && <p className="text-slate-600">Completa la fecha de ingreso y el salario de las fichas nuevas en Talento Humano.</p>}
        </div>
      )}
    </div>
  );
}
