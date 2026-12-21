"use client";

import { useActionState } from "react";
import { useFormStatus } from "react-dom";
import type { ActionResult } from "@/components/action-form";
import { btn } from "@/components/ui-base";

function Button() {
  const { pending } = useFormStatus();
  return <button type="submit" disabled={pending} className={`${btn.small} disabled:opacity-50`}>{pending ? "…" : "Entregado"}</button>;
}

/**
 * «Entregado» de una parada. Si la entrega quedó registrada pero el inventario no se pudo descontar,
 * el servidor lo cuenta como mensaje (no como error) y aquí se muestra como aviso.
 */
export function DeliverButton({ action, routeId, stopId }: { action: (prev: ActionResult, form: FormData) => Promise<ActionResult>; routeId: string; stopId: string }) {
  const [state, formAction] = useActionState(action, undefined);
  return (
    <form action={formAction} className="inline-flex flex-col items-end">
      <input type="hidden" name="routeId" value={routeId} />
      <input type="hidden" name="stopId" value={stopId} />
      <input type="hidden" name="status" value="DELIVERED" />
      <Button />
      {state?.error && <span role="alert" className="mt-0.5 max-w-[14rem] text-right text-[11px] leading-tight text-rose-600">{state.error}</span>}
      {state?.ok && <span role="status" className="mt-0.5 max-w-[16rem] text-right text-[11px] leading-tight text-amber-800">{state.ok}</span>}
    </form>
  );
}
