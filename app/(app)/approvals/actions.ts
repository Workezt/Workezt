"use server";

import { revalidatePath } from "next/cache";
import { actionContext } from "@/lib/core/context";
import { retryApprovalFollowUps } from "@/lib/core/approvals";
import { safeAction } from "@/lib/ui/action";
import type { ActionResult } from "@/components/action-form";

/** «Reintentar»: vuelve a correr solo lo que falló después de aprobar o rechazar. */
export async function retryFollowUpAction(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await actionContext("approvals.write");
    const r = await retryApprovalFollowUps(ctx, String(form.get("approvalId")));
    revalidatePath("/approvals");
    return r.ok ? { ok: "Listo: las acciones pendientes se completaron" } : { error: `Sigue fallando: ${r.error}` };
  });
}
