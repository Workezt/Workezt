"use server";

import { revalidatePath } from "next/cache";
import { actionContext } from "@/lib/core/context";
import { safeAction } from "@/lib/ui/action";
import type { ActionResult } from "@/components/action-form";
import {
  addAuditItem, addFinding, addFindingTask, addPlannedAudit, assertAuditAccess, cancelAudit, closeAudit, editAuditItem, evaluateAuditor,
  raiseFindingNc, recordItemResult, removeAuditItem, removeFinding, saveAuditor, saveAuditPlan, saveAuditProgram, saveAuditReport,
  setAuditorActive, signAudit, updateFinding,
} from "@/lib/apps/quality/audits";

const s = (f: FormData, k: string) => String(f.get(k) ?? "").trim();
const all = (f: FormData, k: string) => f.getAll(k).map(String).filter(Boolean);
/** Las auditorías se trabajan con el módulo activo; el permiso fino lo decide assertAuditAccess. */
const ctxOf = () => actionContext(undefined, "quality");
const write = () => actionContext("quality.write", "quality");
const refresh = (id?: string) => {
  revalidatePath("/quality/auditorias", "layout");
  if (id) revalidatePath(`/quality/auditorias/${id}`);
};

// ───────────── Programa y auditores (Calidad) ─────────────

export async function saveProgramAction(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await write();
    await saveAuditProgram(ctx, Number(s(form, "year")), {
      objectives: s(form, "objectives"), scope: s(form, "scope"), criteria: s(form, "criteria"), risks: s(form, "risks"), standards: all(form, "standard"),
    });
    refresh();
    return { ok: "Programa guardado" };
  });
}

export async function addAuditAction(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await write();
    const a = await addPlannedAudit(ctx, s(form, "programId"), {
      processId: s(form, "processId") || null, area: s(form, "area") || null, title: s(form, "title") || null,
      standards: all(form, "standard"), plannedMonth: Number(s(form, "plannedMonth")),
    });
    refresh();
    return { ok: `Auditoría ${a.code} agregada al programa` };
  });
}

export async function saveAuditorAction(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await write();
    const id = s(form, "id") || null;
    await saveAuditor(ctx, id, {
      name: s(form, "name"), kind: s(form, "kind"), userId: s(form, "userId") || null, employeeId: s(form, "employeeId") || null,
      email: s(form, "email"), company: s(form, "company"), competence: s(form, "competence"), standards: all(form, "standard"), ownProcessIds: all(form, "ownProcessId"),
    });
    refresh();
    return { ok: id ? "Auditor actualizado" : "Auditor registrado" };
  });
}

export async function toggleAuditorAction(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await write();
    await setAuditorActive(ctx, s(form, "id"), s(form, "active") === "1");
    refresh();
  });
}

// ───────────── Una auditoría ─────────────

export async function savePlanAction(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await ctxOf();
    const id = s(form, "id");
    await assertAuditAccess(ctx, id, "plan");
    await saveAuditPlan(ctx, id, {
      objective: s(form, "objective"), scope: s(form, "scope"), criteria: s(form, "criteria"), startDate: s(form, "startDate"), endDate: s(form, "endDate"),
      plannedMonth: Number(s(form, "plannedMonth")) || undefined, leadAuditorId: s(form, "leadAuditorId") || null, teamIds: all(form, "teamId"),
      auditees: s(form, "auditees"), openingAt: s(form, "openingAt"), closingAt: s(form, "closingAt"), clauses: all(form, "clause"),
    });
    refresh(id);
    return { ok: "Plan guardado" };
  });
}

export async function cancelAuditAction(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await ctxOf();
    await assertAuditAccess(ctx, s(form, "id"), "plan");
    await cancelAudit(ctx, s(form, "id"), s(form, "reason"));
    refresh(s(form, "id"));
    return { ok: "Auditoría cancelada" };
  });
}

/** Acciones sobre la lista de verificación: agregar, editar o quitar preguntas (ejecutan los auditores asignados o Calidad). */
export async function itemAction(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await ctxOf();
    const id = s(form, "auditId");
    await assertAuditAccess(ctx, id, "execute");
    const op = s(form, "op");
    const item = s(form, "itemId");
    if (item && !(await ctx.db.qualityAuditItem.findFirst({ where: { id: item, auditId: id }, select: { id: true } }))) throw new Error("Pregunta no encontrada");
    if (op === "add") await addAuditItem(ctx, id, { question: s(form, "question"), clauseKey: s(form, "clauseKey") || null });
    else if (op === "edit") await editAuditItem(ctx, item, s(form, "question"));
    else if (op === "remove") await removeAuditItem(ctx, item);
    else throw new Error("Acción no válida");
    refresh(id);
    return { ok: op === "add" ? "Pregunta agregada" : op === "edit" ? "Pregunta actualizada" : "Pregunta quitada" };
  });
}

export async function recordResultAction(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await ctxOf();
    const id = s(form, "auditId"), item = s(form, "itemId");
    await assertAuditAccess(ctx, id, "execute");
    if (!(await ctx.db.qualityAuditItem.findFirst({ where: { id: item, auditId: id }, select: { id: true } }))) throw new Error("Pregunta no encontrada");
    const files = form.getAll("files").filter((f): f is File => f instanceof File && f.size > 0);
    await recordItemResult(ctx, item, { result: s(form, "result"), evidence: s(form, "evidence"), severity: s(form, "severity") || null, files });
    refresh(id);
    return { ok: "Resultado guardado" };
  });
}

export async function findingAction(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await ctxOf();
    const id = s(form, "auditId"), op = s(form, "op"), fid = s(form, "findingId");
    await assertAuditAccess(ctx, id, op === "nc" || op === "task" ? "close" : "execute");
    if (fid && !(await ctx.db.qualityAuditFinding.findFirst({ where: { id: fid, auditId: id }, select: { id: true } }))) throw new Error("Hallazgo no encontrado");
    let ok = "Hallazgo guardado";
    if (op === "add") await addFinding(ctx, id, { kind: s(form, "kind"), severity: s(form, "severity") || null, clauseKey: s(form, "clauseKey") || null, description: s(form, "description"), evidence: s(form, "evidence") });
    else if (op === "edit") await updateFinding(ctx, fid, { description: s(form, "description"), severity: s(form, "severity") || null });
    else if (op === "remove") { await removeFinding(ctx, fid); ok = "Hallazgo quitado"; }
    else if (op === "nc") { await raiseFindingNc(ctx, fid); ok = "Problema abierto en Calidad"; }
    else if (op === "task") { await addFindingTask(ctx, fid, { title: s(form, "title"), assigneeId: s(form, "assigneeId") || undefined, dueDate: s(form, "dueDate") || undefined }); ok = "Tarea creada"; }
    else throw new Error("Acción no válida");
    refresh(id);
    revalidatePath("/quality/nc");
    return { ok };
  });
}

export async function saveReportAction(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await ctxOf();
    const id = s(form, "id");
    await assertAuditAccess(ctx, id, "execute");
    await saveAuditReport(ctx, id, {
      openingAt: s(form, "openingAt"), openingNotes: s(form, "openingNotes"), closingAt: s(form, "closingAt"), closingNotes: s(form, "closingNotes"),
      summary: s(form, "summary"), conclusions: s(form, "conclusions"), strengths: s(form, "strengths"),
    });
    refresh(id);
    return { ok: "Informe guardado" };
  });
}

export async function signAuditAction(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await ctxOf();
    const id = s(form, "id");
    await assertAuditAccess(ctx, id, "execute");
    await signAudit(ctx, id, form);
    refresh(id);
    return { ok: "Firma registrada" };
  });
}

export async function closeAuditAction(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await ctxOf();
    const id = s(form, "id");
    await assertAuditAccess(ctx, id, "close");
    const ncs = await closeAudit(ctx, id);
    refresh(id);
    revalidatePath("/quality", "layout");
    return { ok: ncs.length ? `Auditoría cerrada: se abrieron ${ncs.length} ${ncs.length === 1 ? "problema" : "problemas"} en Calidad` : "Auditoría cerrada" };
  });
}

export async function evaluateAuditorAction(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await ctxOf();
    const id = s(form, "auditId");
    await assertAuditAccess(ctx, id, "evaluate");
    await evaluateAuditor(ctx, id, { auditorId: s(form, "auditorId"), rating: Number(s(form, "rating")), comments: s(form, "comments") });
    refresh(id);
    return { ok: "Evaluación guardada" };
  });
}

