"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { actionContext } from "@/lib/core/context";
import { formFile, FileError } from "@/lib/core/files";
import { safeAction } from "@/lib/ui/action";
import { myEmployee } from "@/lib/apps/hr";
import type { ActionResult } from "@/components/action-form";
import {
  addReportLine, attachLineReceipt, cancelAdvance, createReport, deleteReport, removeReportLine, requestAdvance, submitReport,
} from "@/lib/apps/expense-reports";

/** Portal: solo sobre lo propio (la ficha del colaborador del usuario), con la app de Finanzas activa. */
async function me() {
  const ctx = await actionContext("hr.portal", "employee_portal");
  if (!ctx.hasModule("finance")) throw new Error("Los gastos no están activos en tu empresa");
  const emp = await myEmployee(ctx);
  if (!emp) throw new Error("Tu usuario aún no tiene ficha de colaborador");
  return { ctx, emp, owner: { employeeId: emp.id } };
}
const s = (form: FormData, k: string) => String(form.get(k) ?? "").trim();
const done = (ok: string): ActionResult => {
  revalidatePath("/empleado/gastos", "layout");
  return { ok };
};
const fileSafe = async (fn: () => Promise<ActionResult>) => {
  try { return await fn(); } catch (e) { if (e instanceof FileError) return { error: e.message }; throw e; }
};

export async function myAdvanceAction(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const { ctx, emp } = await me();
    await requestAdvance(ctx, { employeeId: emp.id, amount: s(form, "amount"), purpose: s(form, "purpose") });
    return done("Anticipo pedido: Finanzas lo revisará");
  });
}
export async function myCancelAdvanceAction(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const { ctx, owner } = await me();
    await cancelAdvance(ctx, s(form, "id"), owner);
    return done("Anticipo anulado");
  });
}
export async function myReportAction(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const { ctx, emp } = await me();
    const r = await createReport(ctx, { employeeId: emp.id, title: s(form, "title"), advanceId: s(form, "advanceId") });
    redirect(`/empleado/gastos/${r.id}`);
  });
}
export async function myLineAction(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(() => fileSafe(async () => {
    const { ctx, owner } = await me();
    await addReportLine(ctx, s(form, "reportId"), {
      spentOn: s(form, "spentOn"), category: s(form, "category"), amount: s(form, "amount"), taxAmount: s(form, "taxAmount"), taxRate: s(form, "taxRate"),
      vendor: s(form, "vendor"), vendorNit: s(form, "vendorNit"), description: s(form, "description"),
    }, formFile(form, "receipt"), owner);
    return done("Gasto agregado");
  }));
}
export async function myRemoveLineAction(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const { ctx, owner } = await me();
    await removeReportLine(ctx, s(form, "id"), owner);
    return done("Gasto quitado");
  });
}
export async function myReceiptAction(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(() => fileSafe(async () => {
    const { ctx, owner } = await me();
    const f = formFile(form, "receipt");
    if (!f) return { error: "Elige el archivo del soporte" };
    await attachLineReceipt(ctx, s(form, "id"), f, owner);
    return done("Soporte adjunto");
  }));
}
export async function mySubmitAction(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const { ctx, owner } = await me();
    await submitReport(ctx, s(form, "id"), owner);
    return done("Enviada a Finanzas para aprobación");
  });
}
export async function myDeleteAction(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const { ctx, owner } = await me();
    await deleteReport(ctx, s(form, "id"), owner);
    redirect("/empleado/gastos");
  });
}
