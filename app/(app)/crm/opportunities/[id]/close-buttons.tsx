"use client";

import { useState } from "react";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { markLostAction, markWonAction, reopenAction } from "../../pipeline-actions";

const pill = "rounded-full px-4 py-1.5 text-sm font-medium";

/** Ganar / Perder (con motivo) / Reactivar desde la ficha. */
export function CloseButtons({ id, status, lostReasons, isLead }: { id: string; status: string; lostReasons: string[]; isLead: boolean }) {
  const [lost, setLost] = useState(false);
  if (status === "won" || status === "lost") {
    return (
      <ActionForm action={reopenAction}><input type="hidden" name="id" value={id} />
        <SubmitButton className={`${pill} border border-[var(--ork-rule)] text-stone-700`}>Reactivar</SubmitButton>
      </ActionForm>
    );
  }
  return (
    <div className="relative flex flex-wrap justify-end gap-2">
      {!isLead && (
        <ActionForm action={markWonAction}><input type="hidden" name="id" value={id} />
          <SubmitButton pendingText="…" className={`${pill} bg-emerald-600 text-white hover:bg-emerald-700`}>Ganada</SubmitButton>
        </ActionForm>
      )}
      <button type="button" onClick={() => setLost(!lost)} aria-expanded={lost} className={`${pill} border border-rose-200 text-rose-700 hover:bg-rose-50`}>{isLead ? "Descartar" : "Perdida"}</button>
      {lost && (
        <ActionForm action={markLostAction} className="absolute right-0 top-full z-20 mt-2 w-80 space-y-2 rounded-xl border border-rose-200 bg-white p-3 shadow-lg">
          <input type="hidden" name="id" value={id} />
          <label className="block text-xs font-medium text-stone-700">Motivo
            <select name="reason" className="mt-1 w-full rounded-lg border border-stone-300 bg-white px-3 py-2 text-sm">{lostReasons.map((r) => <option key={r}>{r}</option>)}</select>
          </label>
          <textarea name="note" rows={2} placeholder="Comentario (opcional)" className="w-full rounded-lg border border-stone-300 bg-white px-3 py-2 text-sm" />
          <SubmitButton className={`${pill} bg-rose-600 text-white`}>{isLead ? "Descartar prospecto" : "Marcar perdida"}</SubmitButton>
        </ActionForm>
      )}
    </div>
  );
}
