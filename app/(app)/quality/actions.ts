"use server";

import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { actionContext } from "@/lib/core/context";
import { addCorrectiveAction, closeNonconformity, createNonconformity, reopenNonconformity, setActionDone } from "@/lib/apps/quality";
import { safeAction } from "@/lib/ui/action";
import type { ActionResult } from "@/components/action-form";

const s = (f: FormData, k: string) => String(f.get(k) ?? "").trim();

export async function createNc(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await actionContext("quality.write", "quality");
    const nc = await createNonconformity(ctx, {
      title: s(form, "title"), description: s(form, "description") || undefined,
      supplierId: s(form, "supplierId") || null, productId: s(form, "productId") || null, severity: s(form, "severity") || "MEDIUM",
    });
    revalidatePath("/quality");
    redirect(`/quality/${nc.id}`);
  });
}

export async function addNcAction(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await actionContext("quality.write", "quality");
    await addCorrectiveAction(ctx, s(form, "ncId"), { title: s(form, "title"), assigneeId: s(form, "assigneeId") || undefined, dueDate: s(form, "dueDate") });
    revalidatePath(`/quality/${s(form, "ncId")}`);
    return { ok: "Acción registrada; se avisó al responsable" };
  });
}

export async function toggleNcAction(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await actionContext("quality.write", "quality");
    // Se envía el estado deseado: un doble clic no deshace el cambio
    await setActionDone(ctx, s(form, "ncId"), s(form, "taskId"), s(form, "done") === "1");
    revalidatePath(`/quality/${s(form, "ncId")}`);
    return { ok: "Acción actualizada" };
  });
}

export async function closeNc(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await actionContext("quality.write", "quality");
    await closeNonconformity(ctx, s(form, "ncId"), s(form, "verification"));
    revalidatePath(`/quality/${s(form, "ncId")}`);
    revalidatePath("/quality");
    return { ok: "No conformidad cerrada" };
  });
}

export async function reopenNc(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await actionContext("quality.write", "quality");
    await reopenNonconformity(ctx, s(form, "ncId"), s(form, "reason"));
    revalidatePath(`/quality/${s(form, "ncId")}`);
    revalidatePath("/quality");
    return { ok: "No conformidad reabierta" };
  });
}
