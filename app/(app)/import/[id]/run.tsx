"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { btn } from "@/components/ui-base";
import { runImport, type ImportProgress } from "../actions";

/** Importa por tandas mostrando el avance; si se corta, "Continuar" sigue donde iba. */
export function RunImport({ id, resume, valid, invalid }: { id: string; resume: boolean; valid: number; invalid: number }) {
  const router = useRouter();
  const [accept, setAccept] = useState(false);
  const [running, setRunning] = useState(false);
  const [state, setState] = useState<ImportProgress>({});

  async function run() {
    setRunning(true);
    try {
      let r: ImportProgress;
      do {
        r = await runImport(id, accept);
        setState(r);
      } while (r.more);
    } catch {
      setState({ error: "Se perdió la conexión. Pulsa Continuar: lo ya importado no se repite." });
    }
    setRunning(false);
    router.refresh();
  }

  const started = resume || state.done !== undefined;
  return (
    <div className="mt-4 space-y-3 border-t border-slate-100 pt-4">
      {state.error && <p role="alert" className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-sm text-rose-700">{state.error}</p>}
      {invalid > 0 && !started && <label className="flex items-start gap-2 text-sm"><input type="checkbox" className="mt-1" checked={accept} onChange={(e) => setAccept(e.target.checked)} /> Importar solo las {valid} filas válidas y omitir {invalid}</label>}
      {state.more && state.total && <div role="status" className="text-sm text-slate-600">Importando {state.done} de {state.total}. No cierres esta ventana.<progress value={state.done} max={state.total} className="mt-1 block h-2 w-full" /></div>}
      <button type="button" onClick={run} disabled={running || (invalid > 0 && !started && !accept)} className={btn.primary}>{running ? "Importando…" : started ? "Continuar importación" : "3 · Importar"}</button>
    </div>
  );
}
