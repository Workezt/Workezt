"use server";

import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { actionContext } from "@/lib/core/context";
import { addCorrectiveAction, cancelCorrectiveAction, closeNonconformity, createNonconformity, NC_CAUSE_CATEGORIES, reopenNonconformity, saveNcAnalysis, setActionDone } from "@/lib/apps/quality";
import { safeAction } from "@/lib/ui/action";
import type { ActionResult } from "@/components/action-form";
import { readFields, readSignatures } from "@/lib/forms/read";
import { formOf } from "@/lib/apps/quality/catalog";
import { INDICATORS, validateGoals } from "@/lib/apps/quality/indicators";
import { validateStandards } from "@/lib/apps/quality/systems";
import type { OrgContext } from "@/lib/core/context";
import { prisma } from "@/lib/core/prisma";
import type { Prisma } from "@/lib/generated/prisma/client";
import {
  createQualityRecord, loadSuggestedProcesses, reevaluateQualityRecord, saveProcess, setProcessActive, setQualityRecordStatus, signQualityRecord, updateQualityRecord, voidQualityRecord,
} from "@/lib/apps/quality/records";

const s = (f: FormData, k: string) => String(f.get(k) ?? "").trim();

export async function createNc(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await actionContext("quality.write", "quality");
    const nc = await createNonconformity(ctx, {
      title: s(form, "title"), description: s(form, "description") || undefined,
      supplierId: s(form, "supplierId") || null, productId: s(form, "productId") || null, severity: s(form, "severity") || "MEDIUM",
      kind: s(form, "kind") || "CORRECTIVE", origin: s(form, "origin") || null, processId: s(form, "processId") || null,
      sourceRef: s(form, "sourceRef") || null, detectedAt: s(form, "detectedAt") || null, correction: s(form, "correction") || null,
    });
    revalidatePath("/quality", "layout");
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

export async function cancelNcAction(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await actionContext("quality.write", "quality");
    await cancelCorrectiveAction(ctx, s(form, "ncId"), s(form, "taskId"), s(form, "reason"));
    revalidatePath(`/quality/${s(form, "ncId")}`);
    return { ok: "Tarea cancelada" };
  });
}

export async function saveNcAnalysisAction(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await actionContext("quality.write", "quality");
    await saveNcAnalysis(ctx, s(form, "ncId"), {
      correction: s(form, "correction"), whys: form.getAll("why").map(String), rootCause: s(form, "rootCause"),
      causes: Object.fromEntries(NC_CAUSE_CATEGORIES.map((c) => [c.key, s(form, `cause.${c.key}`)])),
      similar: s(form, "similar"), sgcChanges: s(form, "sgcChanges"),
    });
    revalidatePath(`/quality/${s(form, "ncId")}`);
    return { ok: "Análisis guardado" };
  });
}

export async function closeNc(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await actionContext("quality.write", "quality");
    await closeNonconformity(ctx, s(form, "ncId"), s(form, "verification"));
    revalidatePath(`/quality/${s(form, "ncId")}`);
    revalidatePath("/quality", "layout");
    return { ok: "No conformidad cerrada" };
  });
}

export async function reopenNc(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await actionContext("quality.write", "quality");
    await reopenNonconformity(ctx, s(form, "ncId"), s(form, "reason"));
    revalidatePath(`/quality/${s(form, "ncId")}`);
    revalidatePath("/quality", "layout");
    return { ok: "No conformidad reabierta" };
  });
}

// ───────────── Formatos del SGC ─────────────

const write = () => actionContext("quality.write", "quality");
/** Formatos reservados (señales de alerta, reportes a la UIAF, conflictos de interés): además piden quality.confidential. */
function guard(ctx: OrgContext, formKey: string) {
  if (formOf(formKey)?.sensitive && !ctx.can("quality.confidential")) throw new Error("Este formato es reservado: requiere el permiso «Ver información reservada de Calidad»");
}
const guardRecord = async (ctx: OrgContext, id: string) => guard(ctx, (await ctx.db.qualityRecord.findUniqueOrThrow({ where: { id }, select: { formKey: true } })).formKey);

/** Crea, edita o reevalúa un registro de un formato; al guardar abre el registro para firmarlo o imprimirlo. */
export async function saveQualityRecord(_: ActionResult, form: FormData): Promise<ActionResult> {
  let target = "";
  const r = await safeAction(async () => {
    const ctx = await write();
    const id = s(form, "id");
    if (id) {
      const rec = await ctx.db.qualityRecord.findUniqueOrThrow({ where: { id } });
      const def = formOf(rec.formKey);
      if (!def) throw new Error("Formato desconocido");
      guard(ctx, def.key);
      // Firmas, retiro de firmas si cambian los datos y control de ediciones simultáneas: dentro de updateQualityRecord
      await updateQualityRecord(ctx, id, { data: readFields(def, form), form, loadedAt: s(form, "loadedAt") || null });
      target = `/quality/records/${id}`;
    } else {
      const def = formOf(s(form, "formKey"));
      if (!def) throw new Error("Formato desconocido");
      guard(ctx, def.key);
      const input = { data: readFields(def, form), signatures: readSignatures(def, form, [], ctx.user.id) };
      const prev = s(form, "supersedes");
      if (prev) {
        const old = await ctx.db.qualityRecord.findUniqueOrThrow({ where: { id: prev }, select: { formKey: true } });
        if (old.formKey !== def.key) throw new Error("La reevaluación debe ser del mismo formato");
      }
      const rec = prev ? await reevaluateQualityRecord(ctx, prev, input) : await createQualityRecord(ctx, def.key, input);
      target = `/quality/records/${rec.id}`;
    }
    revalidatePath("/quality", "layout");
  });
  if (r?.error) return r;
  redirect(target);
}

export async function signQuality(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await write();
    await guardRecord(ctx, s(form, "id"));
    await signQualityRecord(ctx, s(form, "id"), form);
    revalidatePath(`/quality/records/${s(form, "id")}`);
    return { ok: "Firma registrada" };
  });
}

/** Cierra (con todas las firmas) o reabre (con motivo) un registro. */
export async function toggleQualityRecord(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await write();
    await guardRecord(ctx, s(form, "id"));
    const closing = s(form, "status") === "closed";
    await setQualityRecordStatus(ctx, s(form, "id"), closing ? "closed" : "open", s(form, "reason"));
    revalidatePath("/quality", "layout");
    return { ok: closing ? "Registro cerrado" : "Registro reabierto" };
  });
}

/** Anula un registro con su motivo (la información documentada del SGC se conserva). */
export async function voidQuality(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await write();
    await guardRecord(ctx, s(form, "id"));
    await voidQualityRecord(ctx, s(form, "id"), s(form, "reason"));
    revalidatePath("/quality", "layout");
    return { ok: "Registro anulado" };
  });
}

// ───────────── Mapa de procesos ─────────────

export async function saveQualityProcess(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await write();
    const id = s(form, "id") || null;
    await saveProcess(ctx, id, {
      code: s(form, "code"), name: s(form, "name"), kind: s(form, "kind"), owner: s(form, "owner"),
      objective: s(form, "objective"), scope: s(form, "scope"), position: Number(s(form, "position") || 0),
    });
    revalidatePath("/quality", "layout");
    return { ok: id ? "Proceso actualizado" : "Proceso creado" };
  });
}

export async function toggleQualityProcess(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await write();
    await setProcessActive(ctx, s(form, "id"), s(form, "active") === "1");
    revalidatePath("/quality", "layout");
  });
}

export async function loadSuggestedMap(_: ActionResult): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await write();
    const n = await loadSuggestedProcesses(ctx);
    revalidatePath("/quality", "layout");
    return { ok: n ? `Se crearon ${n} procesos; ajústalos a tu empresa` : "Los procesos sugeridos ya existen" };
  });
}

// ───────────── Metas de los indicadores ─────────────

/** Guarda las metas de los indicadores en la configuración de la empresa (sin pisar otros ajustes). */
export async function saveQualityGoals(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await write();
    const goals = validateGoals(Object.fromEntries(INDICATORS.map((i) => [i.key, s(form, `goal.${i.key}`)])));
    await prisma.$transaction(async (tx) => {
      const org = await tx.organization.findUniqueOrThrow({ where: { id: ctx.orgId }, select: { settings: true } });
      const prev = ((org.settings ?? {}) as Record<string, unknown>).qualityGoals as Record<string, number> | undefined;
      // Las metas de normas que no están activas (no vienen en el formulario) se conservan
      const kept = Object.fromEntries(Object.entries(prev ?? {}).filter(([k]) => !form.has(`goal.${k}`)));
      const settings = { ...((org.settings ?? {}) as Record<string, unknown>), qualityGoals: { ...kept, ...goals } };
      await tx.organization.update({ where: { id: ctx.orgId }, data: { settings: settings as Prisma.InputJsonValue } });
    });
    revalidatePath("/quality", "layout");
    return { ok: "Metas guardadas" };
  });
}

// ───────────── Normas del sistema integrado ─────────────

/** Guarda las normas que maneja la empresa (la ISO 9001 siempre va). */
export async function saveQualityStandards(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await write();
    const list = validateStandards(form.getAll("standard").map(String));
    await prisma.$transaction(async (tx) => {
      const org = await tx.organization.findUniqueOrThrow({ where: { id: ctx.orgId }, select: { settings: true } });
      const settings = { ...((org.settings ?? {}) as Record<string, unknown>), qualityStandards: list };
      await tx.organization.update({ where: { id: ctx.orgId }, data: { settings: settings as Prisma.InputJsonValue } });
    });
    revalidatePath("/quality", "layout");
    return { ok: list.length ? "Normas guardadas: ya ves sus formatos, tareas y metas" : "Quedó solo la ISO 9001" };
  });
}
