"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { actionContext } from "@/lib/core/context";
import { formFile, FileError } from "@/lib/core/files";
import { safeAction } from "@/lib/ui/action";
import type { ActionResult } from "@/components/action-form";
import {
  addReportLine, addVoucher, attachLineReceipt, cancelAdvance, countCash, createFund, createReport, decideDocument, deleteReport,
  payAdvance, removeReportLine, requestAdvance, requestReplenishment, saveExpenseSettings, settleReport, submitReport, voidVoucher, type LineInput,
} from "@/lib/apps/expense-reports";

const write = () => actionContext("finance.write", "finance");
const s = (form: FormData, k: string) => String(form.get(k) ?? "").trim();
const done = (ok: string): ActionResult => {
  revalidatePath("/finance", "layout");
  revalidatePath("/empleado/gastos", "layout");
  return { ok };
};
const lineInput = (form: FormData): LineInput => ({
  spentOn: s(form, "spentOn"), category: s(form, "category"), amount: s(form, "amount"), taxAmount: s(form, "taxAmount"), taxRate: s(form, "taxRate"),
  supplierId: s(form, "supplierId"), vendor: s(form, "vendor"), vendorNit: s(form, "vendorNit"), description: s(form, "description"),
});
/** Los errores de archivo (tipo o tamaño) se muestran tal cual. */
const fileSafe = async (fn: () => Promise<ActionResult>) => {
  try { return await fn(); } catch (e) { if (e instanceof FileError) return { error: e.message }; throw e; }
};

/* ── Configuración ── */
export async function saveSettingsAction(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    await saveExpenseSettings(await write(), { receiptMin: s(form, "receiptMin") });
    return done("Tope de soportes guardado");
  });
}

/* ── Anticipos ── */
export async function requestAdvanceAction(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await write();
    const a = await requestAdvance(ctx, { employeeId: s(form, "employeeId"), amount: s(form, "amount"), purpose: s(form, "purpose"), requestedOn: s(form, "requestedOn") || undefined });
    revalidatePath("/finance", "layout");
    redirect(`/finance/reports/advances/${a.id}`);
  });
}
export async function payAdvanceAction(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    await payAdvance(await write(), s(form, "id"), { journalId: s(form, "journalId"), paidOn: s(form, "paidOn") || undefined });
    return done("Anticipo girado y contabilizado");
  });
}
export async function cancelAdvanceAction(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    await cancelAdvance(await write(), s(form, "id"));
    return done("Anticipo anulado");
  });
}

/** Aprobar o rechazar desde la pantalla del documento (mismas reglas que Aprobaciones). */
export async function decideAction(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await actionContext("approvals.write", "finance");
    const type = s(form, "entityType");
    if (type !== "expense_report" && type !== "employee_advance" && type !== "petty_cash_replenishment") return { error: "Documento inválido" };
    const approve = s(form, "decision") === "approve";
    const r = await decideDocument(ctx, type, s(form, "id"), approve, s(form, "comment") || undefined);
    if (r.followUpError) return { error: `Quedó ${approve ? "aprobado" : "rechazado"}, pero falló: ${r.followUpError}` };
    return done(approve ? "Aprobado" : "Rechazado");
  });
}

/* ── Legalizaciones ── */
export async function createReportAction(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await write();
    const r = await createReport(ctx, { employeeId: s(form, "employeeId"), title: s(form, "title"), advanceId: s(form, "advanceId") });
    revalidatePath("/finance", "layout");
    redirect(`/finance/reports/${r.id}`);
  });
}
export async function addLineAction(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(() => fileSafe(async () => {
    await addReportLine(await write(), s(form, "reportId"), lineInput(form), formFile(form, "receipt"));
    return done("Gasto agregado");
  }));
}
export async function removeLineAction(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    await removeReportLine(await write(), s(form, "id"));
    return done("Gasto quitado");
  });
}
export async function attachReceiptAction(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(() => fileSafe(async () => {
    const f = formFile(form, "receipt");
    if (!f) return { error: "Elige el archivo del soporte" };
    await attachLineReceipt(await write(), s(form, "id"), f);
    return done("Soporte adjunto");
  }));
}
export async function submitReportAction(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    await submitReport(await write(), s(form, "id"));
    return done("Enviada a aprobación");
  });
}
export async function deleteReportAction(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    await deleteReport(await write(), s(form, "id"));
    revalidatePath("/finance", "layout");
    redirect("/finance/reports");
  });
}
export async function settleReportAction(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    await settleReport(await write(), s(form, "id"), { method: s(form, "method"), journalId: s(form, "journalId"), date: s(form, "date") || undefined });
    return done("Saldo cruzado: legalización cerrada");
  });
}

/* ── Caja menor ── */
export async function createFundAction(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await write();
    const f = await createFund(ctx, { name: s(form, "name"), custodianId: s(form, "custodianId"), amount: s(form, "amount"), bankJournalId: s(form, "bankJournalId"), date: s(form, "date") || undefined, maxVoucher: s(form, "maxVoucher") });
    revalidatePath("/finance", "layout");
    redirect(`/finance/petty-cash/${f.id}`);
  });
}
export async function addVoucherAction(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(() => fileSafe(async () => {
    await addVoucher(await write(), s(form, "fundId"), lineInput(form), formFile(form, "receipt"));
    return done("Vale registrado");
  }));
}
export async function voidVoucherAction(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    await voidVoucher(await write(), s(form, "id"));
    return done("Vale anulado");
  });
}
export async function countCashAction(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const c = await countCash(await write(), s(form, "fundId"), { counted: s(form, "counted"), date: s(form, "date") || undefined, notes: s(form, "notes") });
    const d = Number(c.difference);
    return done(d === 0 ? "Arqueo sin diferencias" : `Arqueo registrado: ${d < 0 ? "faltante" : "sobrante"} de $${Math.abs(d).toLocaleString("es-CO")} contabilizado`);
  });
}
export async function requestReplenishmentAction(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    await requestReplenishment(await write(), s(form, "fundId"), { voucherIds: form.getAll("voucherIds").map(String), bankJournalId: s(form, "bankJournalId") });
    return done("Reembolso enviado a aprobación");
  });
}
