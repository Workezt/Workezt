import type { ExecContext } from "@/lib/core/context";
import { emitEvent } from "@/lib/core/events";
import { notify } from "@/lib/core/notify";
import { ValidationError } from "./crm";
import { createSurvey, submitResponse } from "./surveys";

/**
 * Evaluaciones de desempeño.
 *  - Una evaluación por colaborador y periodo: autoevaluación + evaluación del jefe con la misma plantilla.
 *  - Calificación final 1–5 y comentarios; queda en el historial del colaborador.
 *  - Campañas: crean evaluaciones para todo un departamento (o toda la empresa) de una vez.
 *  - Objetivos por colaborador con avance %, ligados o no a una evaluación.
 */

export const APPRAISAL_STATUS: Record<string, { label: string; tone: string }> = {
  pending: { label: "Pendiente", tone: "amber" },
  in_progress: { label: "En curso", tone: "blue" },
  done: { label: "Finalizada", tone: "emerald" },
  cancelled: { label: "Cancelada", tone: "slate" },
};
export const RATINGS = ["", "Insuficiente", "Por mejorar", "Cumple", "Supera", "Sobresaliente"];
export const GOAL_STATUS: Record<string, string> = { active: "En curso", done: "Cumplido", cancelled: "Cancelado" };

const isYmd = (v: string) => /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(new Date(`${v}T00:00:00Z`).getTime());
const dayDate = (v: string) => new Date(`${v}T00:00:00.000Z`);

/** Plantilla por defecto (se crea la primera vez). */
export async function defaultTemplate(ctx: ExecContext) {
  const t = await ctx.db.survey.findFirst({ where: { kind: "appraisal" }, orderBy: { createdAt: "asc" } });
  return t ?? createSurvey(ctx, { title: "", template: "appraisal" });
}

/** Usuario del jefe del colaborador (si tiene jefe con usuario). */
async function managerUserOf(ctx: ExecContext, employee: { managerId: string | null }) {
  if (!employee.managerId) return null;
  const m = await ctx.db.employee.findUnique({ where: { id: employee.managerId }, select: { userId: true } });
  // Un jefe sin acceso no puede evaluar: queda sin asignar y se elige otro evaluador
  return m?.userId && (await ctx.db.membership.findFirst({ where: { userId: m.userId, status: "ACTIVE" }, select: { id: true } })) ? m.userId : null;
}

export async function createAppraisal(ctx: ExecContext, d: { employeeId: string; managerUserId?: string; surveyId?: string; deadline: string; periodLabel?: string }) {
  const e = await ctx.db.employee.findUnique({ where: { id: d.employeeId } });
  if (!e) throw new ValidationError({ employeeId: "Colaborador no encontrado" });
  if (e.status === "TERMINATED") throw new ValidationError({ employeeId: `${e.name} ya no está activo` });
  if (!isYmd(d.deadline)) throw new ValidationError({ deadline: "Fecha límite inválida" });
  const survey = d.surveyId ? await ctx.db.survey.findUnique({ where: { id: d.surveyId } }) : await defaultTemplate(ctx);
  if (!survey || survey.kind !== "appraisal") throw new ValidationError({ surveyId: "Plantilla de evaluación no encontrada" });
  const managerUserId = d.managerUserId || (await managerUserOf(ctx, e));
  if (managerUserId && managerUserId === e.userId) throw new ValidationError({ managerUserId: "Nadie se evalúa a sí mismo como jefe: elige otro evaluador" });
  if (managerUserId && !(await ctx.db.membership.findFirst({ where: { userId: managerUserId, status: "ACTIVE" } }))) throw new ValidationError({ managerUserId: "El evaluador no pertenece a la organización" });
  const periodLabel = (d.periodLabel ?? "").trim().slice(0, 60);
  const dup = await ctx.db.appraisal.findFirst({ where: { employeeId: e.id, periodLabel, status: { in: ["pending", "in_progress"] } } });
  if (dup) throw new ValidationError({ employeeId: `${e.name} ya tiene una evaluación abierta${periodLabel ? ` para ${periodLabel}` : ""}` });
  const a = await ctx.db.appraisal.create({
    data: { organizationId: ctx.orgId, employeeId: e.id, managerUserId, surveyId: survey.id, deadline: dayDate(d.deadline), periodLabel, createdById: ctx.actorId },
  });
  const link = `/appraisals/me/${a.id}`;
  const to = [e.userId, managerUserId].filter((x): x is string => !!x && x !== ctx.actorId);
  if (to.length) await notify(ctx, [...new Set(to)], { title: `Evaluación de desempeño: ${e.name}`, body: `Fecha límite ${d.deadline}`, link });
  await emitEvent(ctx, "AppraisalCreated", "appraisal", a.id, { employee: e.name, period: periodLabel });
  return a;
}

export type CampaignSkip = { name: string; reason: string };

/**
 * Campaña: evaluación para cada colaborador activo del departamento (o de toda la empresa).
 * Lo que aplica a todos (periodo, fecha, plantilla) se valida antes de crear nada; quien no se puede
 * evaluar (sin usuario, sin evaluador, ya evaluado) se omite y se informa, sin dejar la campaña a medias.
 */
export async function launchCampaign(ctx: ExecContext, d: { departmentId?: string; surveyId?: string; deadline: string; periodLabel: string }) {
  const periodLabel = d.periodLabel.trim().slice(0, 60);
  if (!periodLabel) throw new ValidationError({ periodLabel: "Escribe el periodo (ej. 2026-S2)" });
  if (!isYmd(d.deadline)) throw new ValidationError({ deadline: "Fecha límite inválida" });
  if (d.surveyId && (await ctx.db.survey.findUnique({ where: { id: d.surveyId }, select: { kind: true } }))?.kind !== "appraisal") throw new ValidationError({ surveyId: "Plantilla de evaluación no encontrada" });
  const employees = await ctx.db.employee.findMany({ where: { status: { not: "TERMINATED" }, ...(d.departmentId ? { departmentId: d.departmentId } : {}) }, orderBy: { name: "asc" } });
  if (!employees.length) throw new ValidationError({ departmentId: "No hay colaboradores activos en esa selección" });
  const surveyId = d.surveyId || (await defaultTemplate(ctx)).id;
  const active = new Set((await ctx.db.membership.findMany({ where: { status: "ACTIVE", userId: { in: employees.flatMap((e) => e.userId ?? []) } }, select: { userId: true } })).map((m) => m.userId));
  // Quien ya fue evaluado en el periodo tampoco se repite
  const evaluated = new Set((await ctx.db.appraisal.findMany({ where: { periodLabel, status: "done" }, select: { employeeId: true } })).map((a) => a.employeeId));
  let created = 0;
  const skipped: CampaignSkip[] = [];
  for (const e of employees) {
    const skip = (reason: string) => skipped.push({ name: e.name, reason });
    if (evaluated.has(e.id)) { skip("ya fue evaluado en este periodo"); continue; }
    if (!e.userId || !active.has(e.userId)) { skip("no tiene usuario activo para hacer su autoevaluación"); continue; }
    if (!(await managerUserOf(ctx, e))) { skip("no tiene jefe con usuario que lo evalúe"); continue; }
    try {
      await createAppraisal(ctx, { employeeId: e.id, surveyId, deadline: d.deadline, periodLabel });
      created++;
    } catch (err) {
      // Un caso particular (ya tiene una abierta, etc.) no detiene a los demás
      if (err instanceof ValidationError) skip(Object.values(err.errors)[0] ?? "no se pudo crear");
      else throw err;
    }
  }
  return { created, skipped };
}

/**
 * Quién puede hacer qué. El evaluado nunca actúa como jefe en su propia evaluación, aunque gestione evaluaciones.
 *  - isManager: ve la parte del jefe y puede finalizar (evaluador asignado o quien gestiona evaluaciones).
 *  - managerBlock: por qué no puede llenar la parte del jefe (null = sí puede). Quien gestiona evaluaciones
 *    solo la llena si no hay un evaluador activo asignado: así queda claro quién evaluó.
 */
export async function rolesFor(ctx: ExecContext & { can?: (p: string) => boolean }, appraisalId: string) {
  const a = await ctx.db.appraisal.findUniqueOrThrow({ where: { id: appraisalId } });
  const e = await ctx.db.employee.findUniqueOrThrow({ where: { id: a.employeeId } });
  const isSelf = !!ctx.actorId && e.userId === ctx.actorId;
  const isEvaluator = !!ctx.actorId && a.managerUserId === ctx.actorId;
  const isHr = !!ctx.can?.("appraisals.write");
  const isManager = !isSelf && (isEvaluator || isHr);
  const assignedActive = !!a.managerUserId && !!(await ctx.db.membership.findFirst({ where: { userId: a.managerUserId, status: "ACTIVE" }, select: { id: true } }));
  const managerBlock = isSelf ? "No puedes llenar la parte del jefe en tu propia evaluación"
    : isEvaluator ? null
    : !isHr ? "Solo el evaluador asignado (o quien gestiona evaluaciones) llena esta parte"
    : assignedActive ? "Esta parte la llena el evaluador asignado. Si no puede hacerlo, asígnate como evaluador primero"
    : null;
  return { a, e, isSelf, isManager, managerBlock };
}

/** Quien es evaluado no gestiona su propia evaluación (cancelarla, cambiar su evaluador). */
async function notOwn(ctx: ExecContext, employeeId: string, what: string) {
  const e = await ctx.db.employee.findUnique({ where: { id: employeeId }, select: { userId: true } });
  if (ctx.actorId && e?.userId === ctx.actorId) throw new ValidationError({ status: `No puedes ${what} tu propia evaluación` });
}

export async function submitAppraisalForm(ctx: ExecContext & { can?: (p: string) => boolean }, appraisalId: string, role: "self" | "manager", answers: Record<string, unknown>, name: string) {
  const { a, e, isSelf, managerBlock } = await rolesFor(ctx, appraisalId);
  if (!["pending", "in_progress"].includes(a.status)) throw new ValidationError({ status: "La evaluación ya está cerrada" });
  if (role === "self" && !isSelf) throw new ValidationError({ role: "Solo el colaborador llena su autoevaluación" });
  if (role === "manager" && managerBlock) throw new ValidationError({ role: managerBlock });
  if ((role === "self" && a.selfDoneAt) || (role === "manager" && a.managerDoneAt)) throw new ValidationError({ role: "Esta parte ya fue enviada" });
  if (!a.surveyId) throw new ValidationError({ surveyId: "La evaluación no tiene plantilla" });
  const mark = role === "self" ? "selfDoneAt" : "managerDoneAt";
  // Se aparta antes de guardar: un doble envío no deja dos respuestas
  const claimed = await ctx.db.appraisal.updateMany({
    where: { id: a.id, ...(role === "self" ? { selfDoneAt: null } : { managerDoneAt: null }) },
    data: { status: "in_progress", ...(role === "self" ? { selfDoneAt: new Date() } : { managerDoneAt: new Date() }) },
  });
  if (claimed.count !== 1) throw new ValidationError({ role: "Esta parte ya fue enviada" });
  try {
    await submitResponse(ctx, a.surveyId, answers, { name, appraisalId: a.id, role });
  } catch (error) {
    await ctx.db.appraisal.update({ where: { id: a.id }, data: { [mark]: null, status: a.status } });
    throw error;
  }
  if (role === "self" && a.managerUserId) await notify(ctx, [a.managerUserId], { title: `${e.name} completó su autoevaluación`, link: `/appraisals/me/${a.id}` });
}

/** Cambia quién evalúa (el jefe salió, cambió de área o no tenía usuario). */
export async function reassignAppraisal(ctx: ExecContext, appraisalId: string, managerUserId: string) {
  const { a, e, isSelf } = await rolesFor(ctx, appraisalId);
  if (isSelf) throw new ValidationError({ status: "No puedes cambiar el evaluador de tu propia evaluación" });
  if (!["pending", "in_progress"].includes(a.status)) throw new ValidationError({ status: "La evaluación ya está cerrada" });
  if (a.managerDoneAt) throw new ValidationError({ status: "El evaluador ya envió su parte" });
  if (e.userId === managerUserId) throw new ValidationError({ managerUserId: "Nadie se evalúa a sí mismo como jefe" });
  if (!(await ctx.db.membership.findFirst({ where: { userId: managerUserId, status: "ACTIVE" }, select: { id: true } }))) throw new ValidationError({ managerUserId: "Elige un usuario activo de la empresa" });
  await ctx.db.appraisal.update({ where: { id: a.id }, data: { managerUserId } });
  if (managerUserId !== ctx.actorId) await notify(ctx, [managerUserId], { title: `Debes evaluar a ${e.name}`, body: a.periodLabel || undefined, link: `/appraisals/me/${a.id}` });
}

export async function finalizeAppraisal(ctx: ExecContext, appraisalId: string, d: { finalRating: number; managerNote: string }) {
  const a = await ctx.db.appraisal.findUniqueOrThrow({ where: { id: appraisalId } });
  if (!["pending", "in_progress"].includes(a.status)) throw new ValidationError({ status: "La evaluación ya está cerrada" });
  if (!Number.isInteger(d.finalRating) || d.finalRating < 1 || d.finalRating > 5) throw new ValidationError({ finalRating: "Elige la calificación final (1 a 5)" });
  if (!a.managerDoneAt) throw new ValidationError({ status: "Primero llena la evaluación del jefe" });
  const e = await ctx.db.employee.findUnique({ where: { id: a.employeeId }, select: { userId: true, name: true } });
  if (ctx.actorId && e?.userId === ctx.actorId) throw new ValidationError({ status: "No puedes finalizar tu propia evaluación" });
  // Se cierra solo si sigue abierta: un doble envío no notifica ni emite el evento dos veces
  const closed = await ctx.db.appraisal.updateMany({ where: { id: a.id, status: { in: ["pending", "in_progress"] } }, data: { status: "done", finalRating: d.finalRating, managerNote: d.managerNote.trim().slice(0, 4000) } });
  if (closed.count !== 1) throw new ValidationError({ status: "La evaluación ya está cerrada" });
  if (e?.userId) await notify(ctx, [e.userId], { title: "Tu evaluación de desempeño fue finalizada", body: `Resultado: ${RATINGS[d.finalRating]}`, link: `/appraisals/me/${a.id}` });
  await emitEvent(ctx, "AppraisalDone", "appraisal", a.id, { employee: e?.name, rating: d.finalRating });
}

export async function addEmployeeNote(ctx: ExecContext, appraisalId: string, note: string) {
  const { a, isSelf } = await rolesFor(ctx, appraisalId);
  if (!isSelf) throw new ValidationError({ role: "Solo el colaborador deja su comentario" });
  await ctx.db.appraisal.update({ where: { id: a.id }, data: { employeeNote: note.trim().slice(0, 4000) } });
}

export async function cancelAppraisal(ctx: ExecContext, appraisalId: string) {
  const a = await ctx.db.appraisal.findUniqueOrThrow({ where: { id: appraisalId } });
  if (a.status === "done") throw new ValidationError({ status: "Una evaluación finalizada no se cancela" });
  await notOwn(ctx, a.employeeId, "cancelar");
  await ctx.db.appraisal.update({ where: { id: a.id }, data: { status: "cancelled" } });
}

// ───────────────────────────── Objetivos ─────────────────────────────

export async function createGoal(ctx: ExecContext, d: { employeeId: string; title: string; description?: string; deadline?: string; appraisalId?: string }) {
  const e = await ctx.db.employee.findUnique({ where: { id: d.employeeId }, select: { id: true } });
  if (!e) throw new ValidationError({ employeeId: "Colaborador no encontrado" });
  if (!d.title.trim()) throw new ValidationError({ title: "Escribe el objetivo" });
  if (d.deadline && !isYmd(d.deadline)) throw new ValidationError({ deadline: "Fecha inválida" });
  if (d.appraisalId && !(await ctx.db.appraisal.findFirst({ where: { id: d.appraisalId, employeeId: e.id } }))) throw new ValidationError({ appraisalId: "Evaluación no encontrada" });
  return ctx.db.appraisalGoal.create({
    data: { organizationId: ctx.orgId, employeeId: e.id, title: d.title.trim().slice(0, 200), description: (d.description ?? "").slice(0, 2000), deadline: d.deadline ? dayDate(d.deadline) : null, appraisalId: d.appraisalId || null, createdById: ctx.actorId },
  });
}

/** El colaborador reporta el avance de sus propios objetivos; su jefe, el de su equipo. */
export async function canReportGoal(ctx: ExecContext, employeeId: string) {
  const e = await ctx.db.employee.findUnique({ where: { id: employeeId }, select: { userId: true, manager: { select: { userId: true } } } });
  return Boolean(ctx.actorId && (e?.userId === ctx.actorId || e?.manager?.userId === ctx.actorId));
}

/**
 * El dueño del objetivo reporta avance, pero no se lo da por cumplido: al 100 % queda en curso y se le avisa
 * a su jefe para que lo confirme. El jefe o Talento humano sí lo cierran (y su 100 % lo marca cumplido).
 */
export async function updateGoal(ctx: ExecContext, id: string, d: { progress?: number; status?: string }) {
  const g = await ctx.db.appraisalGoal.findUniqueOrThrow({ where: { id } });
  const owner = await ctx.db.employee.findUnique({ where: { id: g.employeeId }, select: { userId: true, name: true, manager: { select: { userId: true } } } });
  const isOwner = !!ctx.actorId && owner?.userId === ctx.actorId;
  const data: { progress?: number; status?: string } = {};
  if (d.progress !== undefined) {
    if (!Number.isFinite(d.progress) || d.progress < 0 || d.progress > 100) throw new ValidationError({ progress: "El avance va de 0 a 100" });
    data.progress = Math.round(d.progress);
    if (data.progress === 100 && g.status === "active" && !isOwner) data.status = "done";
  }
  if (d.status !== undefined) {
    if (!(d.status in GOAL_STATUS)) throw new ValidationError({ status: "Estado inválido" });
    if (isOwner) throw new ValidationError({ status: "Tu jefe o Talento humano cambia el estado de tus objetivos; tú reportas el avance" });
    data.status = d.status;
    if (d.status === "done") data.progress = 100;
  }
  const saved = await ctx.db.appraisalGoal.update({ where: { id }, data });
  const boss = owner?.manager?.userId;
  if (isOwner && data.progress === 100 && g.progress < 100 && saved.status === "active" && boss && boss !== ctx.actorId) {
    await notify(ctx, [boss], { title: `${owner.name} reportó un objetivo al 100 %`, body: `${g.title}: confírmalo como cumplido`, link: g.appraisalId ? `/appraisals/me/${g.appraisalId}` : `/appraisals/goals?employee=${g.employeeId}` });
  }
  return saved;
}
