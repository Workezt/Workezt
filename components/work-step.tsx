"use client";

import { useActionState } from "react";
import { useFormStatus } from "react-dom";
import type { ActionResult } from "./action-form";
import { btn, input } from "./ui-base";

type Choice = { id: string; name: string };

function Button({ op, big }: { op: "start" | "finish"; big?: boolean }) {
  const { pending } = useFormStatus();
  return <button type="submit" disabled={pending} className={`${big ? `${op === "start" ? btn.secondary : btn.primary} min-h-12 px-6 text-base` : btn.small} disabled:opacity-50`}>{pending ? "…" : op === "start" ? "Iniciar" : "Terminar"}</button>;
}

/** Inicia o termina una operación. Al iniciar pregunta máquina y persona solo si el área las tiene. La hora la pone el servidor. */
export function WorkStep({ action, id, productionId, op, me, machines, operators, big }: {
  action: (prev: ActionResult, form: FormData) => Promise<ActionResult>; id: string; productionId: string; op: "start" | "finish"; me: string; machines: Choice[]; operators: Choice[]; big?: boolean;
}) {
  const [state, run] = useActionState(action, undefined), size = `${input} ${big ? "min-h-12 text-base" : ""}`, box = big ? "w-44" : "w-32";
  return (
    <form action={run} className="flex flex-wrap items-center justify-end gap-2">
      <input type="hidden" name="id" value={id} /><input type="hidden" name="productionId" value={productionId} /><input type="hidden" name="op" value={op} />
      {op === "start" && machines.length > 0 && <span className={box}><select name="machineId" aria-label="Máquina" defaultValue={machines.length === 1 ? machines[0].id : ""} className={size}><option value="">Sin máquina</option>{machines.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}</select></span>}
      {op === "start" && operators.length > 0 && <span className={box}><select name="operatorId" aria-label="Quién lo hace" defaultValue={operators.some((o) => o.id === me) ? me : operators[0].id} className={size}>{operators.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}</select></span>}
      <Button op={op} big={big} />
      {state?.error && <span role="alert" className="basis-full text-right text-xs text-rose-600">{state.error}</span>}
    </form>
  );
}
