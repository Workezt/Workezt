"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { actionContext } from "@/lib/core/context";
import { safeAction } from "@/lib/ui/action";
import type { ActionResult } from "@/components/action-form";
import { answersFromForm } from "@/components/survey-fields";
import { addEmployeeNote, canReportGoal, cancelAppraisal, createAppraisal, createGoal, finalizeAppraisal, launchCampaign, reassignAppraisal, submitAppraisalForm, updateGoal } from "@/lib/apps/appraisals";

const manage = () => actionContext("appraisals.write", "appraisals");
const s = (form: FormData, k: string) => String(form.get(k) ?? "").trim();
const done = (ok: string): ActionResult => {
  revalidatePath("/appraisals", "layout");
  return { ok };
};

export async function newAppraisal(_: ActionResult, form: FormData): Promise<ActionResult> {
  let id = "";
  const res = await safeAction(async () => {
    const ctx = await manage();
    id = (await createAppraisal(ctx, { employeeId: s(form, "employeeId"), managerUserId: s(form, "managerUserId") || undefined, surveyId: s(form, "surveyId") || undefined, deadline: s(form, "deadline"), periodLabel: s(form, "periodLabel") })).id;
  });
  if (res?.error) return res;
  revalidatePath("/appraisals", "layout");
  redirect(`/appraisals/me/${id}`);
}

export async function campaign(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await manage();
    const r = await launchCampaign(ctx, { departmentId: s(form, "departmentId") || undefined, surveyId: s(form, "surveyId") || undefined, deadline: s(form, "deadline"), periodLabel: s(form, "periodLabel") });
    // Se dice quién quedó por fuera y por qué, para corregirlo en Talento humano y lanzar de nuevo
    const list = r.skipped.slice(0, 8).map((x) => `${x.name} (${x.reason})`).join("; ");
    const more = r.skipped.length > 8 ? ` y ${r.skipped.length - 8} más` : "";
    return done(`${r.created} evaluación(es) creada(s)${r.skipped.length ? ` · Sin evaluación: ${list}${more}` : ""}`);
  });
}

/** Autoevaluación o evaluación del jefe (valida quién la llena en la lógica). */
export async function submitForm(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await actionContext(undefined, "appraisals");
    await submitAppraisalForm(ctx, s(form, "id"), s(form, "role") === "manager" ? "manager" : "self", answersFromForm(form), ctx.user.name);
    return done("Evaluación enviada");
  });
}

export async function finalize(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await actionContext(undefined, "appraisals");
    const a = await ctx.db.appraisal.findUniqueOrThrow({ where: { id: s(form, "id") } });
    if (!(ctx.can("appraisals.write") || a.managerUserId === ctx.user.id)) throw new Error("Solo el evaluador o quien gestiona evaluaciones puede finalizarla");
    await finalizeAppraisal(ctx, a.id, { finalRating: Number(s(form, "finalRating")), managerNote: s(form, "managerNote") });
    return done("Evaluación finalizada");
  });
}

export async function employeeNote(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await actionContext(undefined, "appraisals");
    await addEmployeeNote(ctx, s(form, "id"), s(form, "note"));
    return done("Comentario guardado");
  });
}

export async function cancel(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await manage();
    await cancelAppraisal(ctx, s(form, "id"));
    return done("Evaluación cancelada");
  });
}

export async function reassign(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    await reassignAppraisal(await manage(), s(form, "id"), s(form, "managerUserId"));
    return done("Evaluador actualizado");
  });
}

export async function newGoal(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await manage();
    await createGoal(ctx, { employeeId: s(form, "employeeId"), title: s(form, "title"), description: s(form, "description"), deadline: s(form, "deadline") || undefined, appraisalId: s(form, "appraisalId") || undefined });
    return done("Objetivo creado");
  });
}

export async function goalProgress(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await actionContext(undefined, "appraisals");
    if (!ctx.can("appraisals.write")) {
      const goal = await ctx.db.appraisalGoal.findUniqueOrThrow({ where: { id: s(form, "id") } });
      // El jefe directo puede confirmarlo como cumplido; el dueño solo reporta avance (lo valida updateGoal)
      const status = form.has("status") ? s(form, "status") : null;
      if ((status && status !== "done") || goal.status !== "active" || !(await canReportGoal(ctx, goal.employeeId))) return { error: "Solo puedes actualizar el avance de tus objetivos activos" };
    }
    if (form.has("progress") && s(form, "progress") === "") return { error: "Escribe el avance, de 0 a 100" };
    await updateGoal(ctx, s(form, "id"), { ...(form.has("progress") ? { progress: Number(s(form, "progress")) } : {}), ...(form.has("status") ? { status: s(form, "status") } : {}) });
    return done("Objetivo actualizado");
  });
}
