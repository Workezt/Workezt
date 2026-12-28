"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { actionContext } from "@/lib/core/context";
import { audit } from "@/lib/core/notify";
import { deleteFile, formFile, saveFile } from "@/lib/core/files";
import { safeAction } from "@/lib/ui/action";
import type { ActionResult } from "@/components/action-form";
import {
  announceIfDue,
  cancelOwnRequest, commentTicket, createEmployee, createPayslip, createTicket, decideBenefit, decideCertificate, decideOvertime, decideTimeOff,
  fieldsFromText, myEmployee, parseDay, requestBenefit, requestCertificate, requestOvertime, requestTimeOff, revokeTimeOff, today, updateEmployee, updateTicket,
  PAY_KEYS, publishPayslips, discardDraftPayslips, type EmployeeInput,
} from "@/lib/apps/hr";
import { ValidationError } from "@/lib/apps/crm";
import { parseAmount } from "@/lib/core/parse";
import { ASSET_TYPE, DOCUMENT_CATEGORY, EDUCATION_LEVEL, MARITAL_STATUS, NOTE_TYPE } from "@/lib/ui/hr-labels";
import { prisma } from "@/lib/core/prisma";
import type { Prisma } from "@/lib/generated/prisma/client";
import { legalPayroll } from "@/lib/apps/payroll";
import { runPayroll } from "@/lib/apps/payroll-run";

const s = (f: FormData, k: string) => String(f.get(k) ?? "").trim();
const opt = (f: FormData, k: string) => s(f, k) || null;
const numOpt = (f: FormData, k: string) => {
  const n = parseAmount(s(f, k));
  if (Number.isNaN(n)) throw new ValidationError({ [k]: `"${s(f, k)}" no es un valor válido` });
  return n;
};
const dayOpt = (f: FormData, k: string) => (s(f, k) ? parseDay(s(f, k), k) : null);
const decision = (f: FormData) => {
  const st = s(f, "status");
  if (st !== "APPROVED" && st !== "REJECTED") throw new ValidationError({ status: "Decisión inválida" });
  return st;
};
const refresh = (...paths: string[]) => { for (const p of ["/hr", "/empleado", ...paths]) revalidatePath(p, "layout"); };

/** Sube el adjunto del campo `field` (si lo hay) y devuelve su id. */
async function upload(ctx: Awaited<ReturnType<typeof actionContext>>, form: FormData, field: string, entityType: string, entityId?: string) {
  const file = formFile(form, field);
  return file ? saveFile(ctx, file, { entityType, entityId }) : null;
}

/** Si la solicitud no pasa la validación, el adjunto recién subido no queda suelto. */
async function orDiscard<T>(ctx: Awaited<ReturnType<typeof actionContext>>, fileIds: (string | null)[], save: () => Promise<T>): Promise<T> {
  try {
    return await save();
  } catch (e) {
    for (const id of fileIds) if (id) await deleteFile(ctx, id).catch(() => undefined);
    throw e;
  }
}

async function meOrFail(ctx: Awaited<ReturnType<typeof actionContext>>) {
  const me = await myEmployee(ctx);
  if (!me) throw new ValidationError({ employee: "Tu usuario no tiene ficha de colaborador. Pide a talento humano que te vincule." });
  return me;
}

// ───────────── Colaboradores ─────────────

function employeeFromForm(form: FormData): EmployeeInput {
  return {
    name: s(form, "name"), email: opt(form, "email"), documentNumber: opt(form, "documentNumber"), phone: opt(form, "phone"),
    position: opt(form, "position"), departmentId: opt(form, "departmentId"), managerId: opt(form, "managerId"),
    contractType: s(form, "contractType") || undefined, status: s(form, "status") || undefined, site: opt(form, "site"),
    hireDate: dayOpt(form, "hireDate"), terminationDate: dayOpt(form, "terminationDate"), salaryAmount: form.has("salaryAmount") ? numOpt(form, "salaryAmount") : undefined,
    salaryPeriod: s(form, "salaryPeriod") || undefined, eps: opt(form, "eps"), afp: opt(form, "afp"), arl: opt(form, "arl"),
    userId: form.has("userId") ? opt(form, "userId") : undefined,
    ...ficha(form),
  };
}

/** Campos de la ficha completa: solo los que trae el formulario (los demás no se tocan). */
function ficha(form: FormData): Partial<EmployeeInput> {
  const has = (k: string) => form.has(k);
  const d: Partial<EmployeeInput> = {};
  for (const k of ["documentType", "workSchedule", "paymentFrequency", "bankAccountType"] as const) if (has(k)) d[k] = s(form, k) || undefined;
  for (const k of ["city", "privateEmail", "privatePhone", "privateAddress", "emergencyContact", "emergencyRelation", "emergencyPhone", "workDescription",
    "severanceFund", "compensationFund", "hrNotes", "taxId", "bankName", "bankAccountNumber"] as const) if (has(k)) d[k] = opt(form, k);
  for (const k of ["contractNumber", "costCenter", "nationality", "birthPlace", "documentIssuePlace", "profession", "sex", "maritalStatus", "bloodType", "educationLevel", "terminationReason"] as const) if (has(k)) d[k] = opt(form, k);
  for (const k of ["contractEndDate", "trialEndDate", "documentIssueDate"] as const) if (has(k)) d[k] = dayOpt(form, k);
  // Salario integral: la casilla viaja con la sección de salario (solo quien tiene permiso de nómina)
  if (has("salaryAmount")) d.integralSalary = form.get("integralSalary") === "on";
  if (has("dependentsPresent")) {
    const col = (k: string) => form.getAll(k).map((v) => String(v).trim());
    const names = col("depName"), rel = col("depRelation"), doc = col("depDocument"), birth = col("depBirthDate");
    d.dependents = names.map((name, i) => ({ name, relation: rel[i] || "OTRO", ...(doc[i] ? { documentNumber: doc[i] } : {}), ...(birth[i] ? { birthDate: birth[i] } : {}) })).filter((x) => x.name);
  }
  if (has("birthDate")) d.birthDate = dayOpt(form, "birthDate");
  if (has("arlRiskLevel")) d.arlRiskLevel = Number(s(form, "arlRiskLevel")) || 1;
  if (has("bonusAmount")) d.bonusAmount = numOpt(form, "bonusAmount");
  if (has("contractValue")) d.contractValue = numOpt(form, "contractValue");
  if (has("transportAllowance")) { const t = s(form, "transportAllowance"); d.transportAllowance = t === "yes" ? true : t === "no" ? false : null; }
  // La casilla solo viaja marcada: se lee cuando el formulario trae los datos del contratista
  if (has("taxId")) d.paysOwnSocialSecurity = form.get("paysOwnSocialSecurity") === "on";
  if (has("paymentFrequency")) {
    const n = d.paymentFrequency === "BIWEEKLY" ? 2 : d.paymentFrequency === "PER_DELIVERY" ? 0 : 1;
    d.payWindows = Array.from({ length: n }, (_, i) => ({ from: Number(s(form, `payFrom${i}`)) || 0, to: Number(s(form, `payTo${i}`)) || 0 })).filter((w) => w.from || w.to);
  }
  return d;
}

export async function saveEmployee(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await actionContext("hr.employees.write", "hr");
    const id = s(form, "id");
    const d = employeeFromForm(form);
    // Sin permiso de nómina no se toca el salario ni los datos de pago y banco
    if (!ctx.can("hr.payroll.write") || ctx.restricted("deny:costs")) for (const k of PAY_KEYS) delete d[k];
    if (id) {
      const { notes } = await updateEmployee(ctx, id, d);
      refresh(`/hr/employees/${id}`, "/settings/users");
      return { ok: ["Colaborador actualizado.", ...notes].join(" ") };
    }
    const { employee, tempPassword } = await createEmployee(ctx, { ...d, createAccount: form.get("createAccount") === "on" });
    // Viene de Selección: el candidato queda como contratado
    const candidateId = s(form, "candidateId");
    if (candidateId && ctx.can("hr.recruiting.write")) await ctx.db.candidate.updateMany({ where: { id: candidateId }, data: { stage: "CONTRATADO" } });
    refresh("/hr/employees", "/hr/recruiting");
    redirect(`/hr/employees/${employee.id}${tempPassword ? "?created=account" : ""}`);
  });
}

export async function saveDepartment(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await actionContext("hr.employees.write", "hr");
    const name = s(form, "name");
    if (!name) throw new ValidationError({ name: "Nombre obligatorio" });
    const data = { name, code: opt(form, "code"), description: opt(form, "description"), active: form.get("active") !== "off" };
    const id = s(form, "id");
    if (await ctx.db.orgUnit.findFirst({ where: { kind: "DEPARTMENT", name: { equals: name, mode: "insensitive" }, ...(id ? { id: { not: id } } : {}) } })) throw new ValidationError({ name: "Ya existe un departamento con ese nombre" });
    if (id) await ctx.db.orgUnit.update({ where: { id }, data });
    else await ctx.db.orgUnit.create({ data: { organizationId: ctx.orgId, kind: "DEPARTMENT", ...data } });
    refresh("/hr/employees/departments");
    return { ok: id ? "Departamento actualizado" : "Departamento creado" };
  });
}

export async function addEmployeeNote(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await actionContext("hr.employees.write", "hr");
    const note = s(form, "note");
    if (!note) throw new ValidationError({ note: "Escribe la nota" });
    const employeeId = s(form, "employeeId");
    const type = s(form, "type") || "SEGUIMIENTO";
    if (!NOTE_TYPE[type]) throw new ValidationError({ type: "Tipo de nota inválido" });
    await ctx.db.employee.findFirstOrThrow({ where: { id: employeeId } });
    await ctx.db.employeeNote.create({ data: { organizationId: ctx.orgId, employeeId, authorId: ctx.actorId!, type, note } });
    refresh(`/hr/employees/${employeeId}`);
    return { ok: "Nota registrada" };
  });
}

/** Agrega o actualiza una habilidad del colaborador (misma categoría + nombre = se actualiza el nivel). */
export async function saveEmployeeSkill(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await actionContext("hr.employees.write", "hr");
    const employeeId = s(form, "employeeId");
    await ctx.db.employee.findFirstOrThrow({ where: { id: employeeId } });
    const category = s(form, "category").replace(/\s+/g, " ").slice(0, 60);
    const name = s(form, "name").replace(/\s+/g, " ").slice(0, 80);
    if (!category || !name) throw new ValidationError({ name: "Indica el tipo y la habilidad" });
    const level = Math.min(5, Math.max(1, Math.trunc(Number(s(form, "level")) || 3)));
    const expiresAt = dayOpt(form, "expiresAt");
    await ctx.db.employeeSkill.upsert({
      where: { employeeId_category_name: { employeeId, category, name } },
      create: { organizationId: ctx.orgId, employeeId, category, name, level, expiresAt },
      update: { level, expiresAt },
    });
    refresh(`/hr/employees/${employeeId}`, "/hr/employees/skills");
    return { ok: "Habilidad guardada" };
  });
}

export async function deleteEmployeeSkill(form: FormData) {
  const ctx = await actionContext("hr.employees.write", "hr");
  const skill = await ctx.db.employeeSkill.findFirst({ where: { id: s(form, "id") } });
  if (!skill) return;
  await ctx.db.employeeSkill.delete({ where: { id: skill.id } });
  refresh(`/hr/employees/${skill.employeeId}`, "/hr/employees/skills");
}

export async function saveAsset(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await actionContext("hr.employees.write", "hr");
    const employeeId = s(form, "employeeId");
    if (!employeeId || !s(form, "name")) throw new ValidationError({ name: "Colaborador y elemento son obligatorios" });
    if (s(form, "type") && !ASSET_TYPE[s(form, "type")]) throw new ValidationError({ type: "Tipo de elemento inválido" });
    const deliveredAt = dayOpt(form, "deliveredAt");
    if (deliveredAt && deliveredAt > today()) throw new ValidationError({ deliveredAt: "La fecha de entrega no puede ser futura" });
    const emp = await ctx.db.employee.findFirst({ where: { id: employeeId } });
    if (!emp) throw new ValidationError({ employeeId: "Colaborador no encontrado" });
    if (emp.status === "TERMINATED") throw new ValidationError({ employeeId: "El colaborador está retirado" });
    await ctx.db.employeeAsset.create({
      data: {
        organizationId: ctx.orgId, employeeId, type: s(form, "type") || "OTRO", name: s(form, "name"), serial: opt(form, "serial"),
        deliveredAt: deliveredAt ?? new Date(), notes: opt(form, "notes"), createdById: ctx.actorId,
      },
    });
    refresh("/hr/employees/assets", `/hr/employees/${employeeId}`);
    return { ok: "Entrega registrada" };
  });
}

export async function closeAsset(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await actionContext("hr.employees.write", "hr");
    const status = s(form, "status");
    if (!["DEVUELTO", "DANADO", "PERDIDO"].includes(status)) throw new ValidationError({ status: "Estado inválido" });
    const closed = await ctx.db.employeeAsset.updateMany({ where: { id: s(form, "id"), status: "ENTREGADO" }, data: { status, returnedAt: new Date(), notes: opt(form, "notes") ?? undefined } });
    if (!closed.count) throw new ValidationError({ status: "Esa entrega ya estaba cerrada" });
    refresh("/hr/employees/assets");
    return { ok: "Asignación cerrada" };
  });
}

export async function uploadEmployeeDocument(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await actionContext(undefined, "hr");
    const selfService = form.get("self") === "1";
    let employeeId = s(form, "employeeId");
    if (selfService) {
      if (!ctx.can("hr.portal")) throw new Error("Permiso requerido: hr.portal");
      employeeId = (await meOrFail(ctx)).id;
    } else if (!ctx.can("hr.employees.write")) throw new Error("Permiso requerido: hr.employees.write");
    await ctx.db.employee.findFirstOrThrow({ where: { id: employeeId } });
    const category = selfService ? "OTRO" : s(form, "category") || "OTRO";
    if (!DOCUMENT_CATEGORY[category]) throw new ValidationError({ category: "Categoría inválida" });
    const file = formFile(form, "file");
    if (!file) throw new ValidationError({ file: "Adjunta el archivo" });
    const expiresAt = dayOpt(form, "expiresAt");
    const fileId = await saveFile(ctx, file, { entityType: "hr_document" });
    const doc = await ctx.db.employeeDocument.create({
      data: {
        organizationId: ctx.orgId, employeeId, category, name: s(form, "name") || file.name,
        fileId, expiresAt, uploadedBySelf: selfService,
      },
    });
    await ctx.db.fileObject.update({ where: { id: fileId }, data: { entityId: doc.id } });
    refresh("/hr/employees/documents", `/hr/employees/${employeeId}`, "/empleado/documentos");
    return { ok: "Documento cargado" };
  });
}

export async function deleteEmployeeDocument(form: FormData) {
  const ctx = await actionContext("hr.employees.write", "hr");
  const doc = await ctx.db.employeeDocument.findFirst({ where: { id: s(form, "id") } });
  if (!doc) return refresh("/hr/employees/documents");
  await ctx.db.employeeDocument.delete({ where: { id: doc.id } });
  await ctx.db.fileObject.deleteMany({ where: { id: doc.fileId } });
  await audit(ctx, "EmployeeDocumentDeleted", "employee", doc.employeeId, { name: doc.name });
  refresh("/hr/employees/documents", `/hr/employees/${doc.employeeId}`);
}

// ───────────── Ausencias, horas extras, asistencia ─────────────

function timeOffFromForm(form: FormData) {
  return {
    type: s(form, "type"), subType: opt(form, "subType"), startDate: parseDay(s(form, "startDate"), "inicio"),
    endDate: parseDay(s(form, "endDate") || s(form, "startDate"), "fin"), reason: opt(form, "reason"), startTime: opt(form, "startTime"),
    endTime: opt(form, "endTime"), incapacityType: opt(form, "incapacityType"), epsName: opt(form, "epsName"), treatingDoctor: opt(form, "treatingDoctor"),
    diagnosis: opt(form, "diagnosis"), diagnosisCode: opt(form, "diagnosisCode"), issueDate: dayOpt(form, "issueDate"),
  };
}

/** Solicitud desde el portal (el colaborador para sí mismo) o registro de talento humano a nombre de alguien. */
export async function submitTimeOff(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await actionContext(undefined, "hr");
    const byHr = form.has("employeeId");
    if (byHr && !ctx.can("hr.timeoff.write")) throw new Error("Permiso requerido: hr.timeoff.write");
    if (!byHr && !ctx.can("hr.portal")) throw new Error("Permiso requerido: hr.portal");
    const employeeId = byHr ? s(form, "employeeId") : (await meOrFail(ctx)).id;
    const d = timeOffFromForm(form);
    const fileId = await upload(ctx, form, "file", "hr_time_off");
    await orDiscard(ctx, [fileId], () => requestTimeOff(ctx, employeeId, { ...d, fileId }, { byHr }));
    refresh("/hr/time-off", "/hr/inbox", "/empleado/ausencias");
    return { ok: byHr ? "Ausencia registrada" : "Solicitud enviada. Te avisaremos cuando la revisen." };
  });
}

export async function decideTimeOffAction(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await actionContext(undefined, "hr");
    const paid = s(form, "isPaid");
    await decideTimeOff(ctx, s(form, "id"), decision(form), opt(form, "reviewNote"), paid === "" ? null : paid === "yes");
    refresh("/hr/time-off", "/hr/inbox", "/empleado/equipo");
    return { ok: "Decisión registrada" };
  });
}

export async function revokeTimeOffAction(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await actionContext(undefined, "hr");
    await revokeTimeOff(ctx, s(form, "id"), s(form, "reviewNote"));
    refresh("/hr/time-off", "/empleado/equipo", "/empleado/ausencias");
    return { ok: "Ausencia anulada" };
  });
}

export async function submitOvertime(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await actionContext(undefined, "hr");
    const byHr = form.has("employeeId");
    if (byHr && !ctx.can("hr.timeoff.write")) throw new Error("Permiso requerido: hr.timeoff.write");
    if (!byHr && !ctx.can("hr.portal")) throw new Error("Permiso requerido: hr.portal");
    const employeeId = byHr ? s(form, "employeeId") : (await meOrFail(ctx)).id;
    await requestOvertime(ctx, employeeId, { date: parseDay(s(form, "date")), startTime: s(form, "startTime"), endTime: s(form, "endTime"), overtimeType: s(form, "overtimeType"), reason: opt(form, "reason") });
    refresh("/hr/time-off/overtime", "/hr/inbox", "/empleado/horas-extras");
    return { ok: "Horas extras reportadas" };
  });
}

export async function decideOvertimeAction(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await actionContext(undefined, "hr");
    await decideOvertime(ctx, s(form, "id"), decision(form), opt(form, "reviewNote"));
    refresh("/hr/time-off/overtime", "/hr/inbox", "/empleado/equipo");
    return { ok: "Decisión registrada" };
  });
}

export async function saveAttendance(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await actionContext("hr.timeoff.write", "hr");
    const employeeId = s(form, "employeeId");
    const date = parseDay(s(form, "date"));
    const status = s(form, "status") || "PRESENT";
    if (!["PRESENT", "LATE", "ABSENT"].includes(status)) throw new ValidationError({ status: "Estado inválido" });
    if (date > today()) throw new ValidationError({ date: "No se registra asistencia de días que no han llegado" });
    await ctx.db.employee.findFirstOrThrow({ where: { id: employeeId } });
    const hhmm = /^([01]\d|2[0-3]):[0-5]\d$/;
    const checkIn = status === "ABSENT" ? null : opt(form, "checkIn");
    const checkOut = status === "ABSENT" ? null : opt(form, "checkOut");
    if (checkIn && !hhmm.test(checkIn)) throw new ValidationError({ checkIn: "Hora de entrada inválida" });
    if (checkOut && !hhmm.test(checkOut)) throw new ValidationError({ checkOut: "Hora de salida inválida" });
    if (checkIn && checkOut && checkOut <= checkIn) throw new ValidationError({ checkOut: "La salida debe ser posterior a la entrada" });
    const data = { status, checkIn, checkOut, note: opt(form, "note") };
    const existing = await ctx.db.attendanceRecord.findFirst({ where: { employeeId, date } });
    // upsert: dos clics seguidos no chocan con la regla de un registro por persona y día
    await ctx.db.attendanceRecord.upsert({ where: { employeeId_date: { employeeId, date } }, create: { organizationId: ctx.orgId, employeeId, date, ...data }, update: data });
    refresh("/hr/time-off/attendance");
    return { ok: existing ? "Registro actualizado" : "Asistencia registrada" };
  });
}

// ───────────── Nómina y certificados ─────────────

export async function savePayslip(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await actionContext("hr.payroll.write", "hr");
    const d = {
      employeeId: s(form, "employeeId"), period: s(form, "period"), grossAmount: numOpt(form, "grossAmount") ?? 0, deductions: numOpt(form, "deductions") ?? 0,
      paymentDueDate: dayOpt(form, "paymentDueDate"), epsAmount: numOpt(form, "epsAmount"), arlAmount: numOpt(form, "arlAmount"), pensionAmount: numOpt(form, "pensionAmount"),
    };
    const fileId = await upload(ctx, form, "file", "hr_payslip");
    await orDiscard(ctx, [fileId], () => createPayslip(ctx, { ...d, fileId }));
    refresh("/hr/payroll");
    return { ok: "Desprendible publicado" };
  });
}

/** Parámetros de nómina de la empresa: exoneración y, solo si la ley cambió y aún no está aquí, otro salario mínimo y auxilio. */
export async function savePayrollParams(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await actionContext("hr.payroll.write", "hr");
    const year = Number(s(form, "year")) || new Date().getFullYear();
    const manual = form.get("manual") === "on";
    const legal = legalPayroll(year);
    const minimumWage = manual ? numOpt(form, "minimumWage") : legal.minimumWage;
    const transportAllowance = manual ? numOpt(form, "transportAllowance") : legal.transportAllowance;
    if (manual && !(minimumWage && minimumWage >= 500_000 && minimumWage <= 20_000_000)) throw new ValidationError({ minimumWage: "Revisa el salario mínimo" });
    if (manual && !(transportAllowance != null && transportAllowance >= 0 && transportAllowance <= 2_000_000)) throw new ValidationError({ transportAllowance: "Revisa el auxilio de transporte" });
    const payroll = { year, minimumWage, transportAllowance, exempt: form.get("exempt") === "on", manual };
    await prisma.$transaction(async (tx) => {
      const org = await tx.organization.findUniqueOrThrow({ where: { id: ctx.orgId }, select: { settings: true } });
      const settings = { ...((org.settings ?? {}) as Record<string, unknown>), payroll };
      await tx.organization.update({ where: { id: ctx.orgId }, data: { settings: settings as Prisma.InputJsonValue } });
    });
    await audit(ctx, "PayrollParamsUpdated", "organization", ctx.orgId, payroll);
    refresh("/hr/payroll", "/finance");
    return { ok: "Parámetros de nómina guardados" };
  });
}

/** Liquida la nómina de un mes: un desprendible por pago de cada persona, calculado desde su ficha. */
export async function runPayrollAction(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await actionContext("hr.payroll.write", "hr");
    const ym = s(form, "month");
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(ym)) throw new ValidationError({ month: "Elige el mes" });
    const r = await runPayroll(ctx, ym, ctx.org.settings);
    await audit(ctx, "PayrollRun", "organization", ctx.orgId, { month: ym, created: r.created.length });
    refresh("/hr/payroll", "/hr/payroll/payments", "/hr/payroll/contributions", "/finance");
    const skipped = r.skipped.length ? ` Sin generar: ${r.skipped.map((x) => `${x.name} (${x.reason})`).join("; ")}.` : "";
    const warn = r.warnings.length ? ` Atención: ${r.warnings.join(" ")}` : "";
    return { ok: r.created.length ? `Se generaron ${r.created.length} desprendibles de ${ym} en borrador: revísalos y publícalos para que cada persona los vea.${skipped}${warn}` : `No había desprendibles por generar.${skipped}${warn}` };
  });
}

/** Publica los borradores del mes: desde ahí cada persona los ve en su portal y recibe el aviso. */
export async function publishPayslipsAction(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await actionContext("hr.payroll.write", "hr");
    const ym = s(form, "month"), id = s(form, "id");
    if (!id && !/^\d{4}-(0[1-9]|1[0-2])$/.test(ym)) throw new ValidationError({ month: "Elige el mes" });
    const n = await publishPayslips(ctx, id ? { ids: [id] } : { period: ym });
    refresh("/hr/payroll", "/empleado/nomina");
    if (id) refresh(`/hr/payroll/${id}`);
    return { ok: n ? `Se publicaron ${n} desprendible${n === 1 ? "" : "s"}.` : "No había borradores por publicar." };
  });
}

/** Borra los borradores del mes para volver a liquidar (después de corregir fichas o novedades). */
export async function discardDraftsAction(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await actionContext("hr.payroll.write", "hr");
    const ym = s(form, "month");
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(ym)) throw new ValidationError({ month: "Elige el mes" });
    const n = await discardDraftPayslips(ctx, ym);
    refresh("/hr/payroll", "/hr/payroll/payments");
    return { ok: n ? `Se descartaron ${n} borradores de ${ym}. Ya puedes volver a liquidar.` : "No había borradores de ese mes." };
  });
}

export async function togglePayslipPaid(form: FormData) {
  const ctx = await actionContext("hr.payroll.write", "hr");
  // Se envía el estado deseado: un doble clic no deshace el pago
  const paid = s(form, "paid") === "1";
  const id = s(form, "id");
  const r = await ctx.db.payslip.updateMany({ where: { id, isPaid: !paid, ...(paid ? { status: "PUBLISHED" } : {}) }, data: { isPaid: paid, paidAt: paid ? new Date() : null } });
  if (r.count) await audit(ctx, paid ? "PayslipPaid" : "PayslipUnpaid", "payslip", id, {});
  refresh("/hr/payroll/payments");
}

export async function decideCertificateAction(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await actionContext(undefined, "hr");
    await decideCertificate(ctx, s(form, "id"), decision(form), opt(form, "reviewNote"));
    refresh("/hr/payroll/certificates", "/hr/inbox");
    return { ok: "Decisión registrada" };
  });
}

export async function submitCertificate(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await actionContext("hr.portal", "employee_portal");
    await requestCertificate(ctx, (await meOrFail(ctx)).id, form.get("includeSalary") === "on", opt(form, "addressee"));
    refresh("/empleado/documentos");
    return { ok: "Certificado solicitado. Te avisaremos cuando esté listo." };
  });
}

// ───────────── Beneficios y noticias ─────────────

export async function saveBenefit(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await actionContext("hr.comms.write", "hr");
    if (!s(form, "title") || !s(form, "description")) throw new ValidationError({ title: "Título y descripción son obligatorios" });
    const data = {
      title: s(form, "title"), description: s(form, "description"), detail: opt(form, "detail"), category: s(form, "category") || "OTRO",
      frequency: opt(form, "frequency"), isFeatured: form.get("isFeatured") === "on", expiresAt: dayOpt(form, "expiresAt"), order: Number(s(form, "order") || 0),
    };
    if (!Number.isInteger(data.order)) throw new ValidationError({ order: "El orden debe ser un número entero" });
    const id = s(form, "id");
    if (id) await ctx.db.benefit.update({ where: { id }, data });
    else await ctx.db.benefit.create({ data: { organizationId: ctx.orgId, ...data } });
    refresh("/hr/news/benefits", "/empleado/beneficios");
    return { ok: id ? "Beneficio actualizado" : "Beneficio publicado" };
  });
}

export async function toggleBenefit(form: FormData) {
  const ctx = await actionContext("hr.comms.write", "hr");
  const b = await ctx.db.benefit.findFirst({ where: { id: s(form, "id") } });
  if (b) await ctx.db.benefit.update({ where: { id: b.id }, data: { isActive: !b.isActive } });
  refresh("/hr/news/benefits", "/empleado/beneficios");
}

export async function submitBenefitRequest(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await actionContext("hr.portal", "employee_portal");
    await requestBenefit(ctx, (await meOrFail(ctx)).id, s(form, "benefitId"), opt(form, "note"));
    refresh("/empleado/beneficios", "/hr/inbox");
    return { ok: "Solicitud enviada" };
  });
}

export async function decideBenefitAction(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await actionContext(undefined, "hr");
    await decideBenefit(ctx, s(form, "id"), decision(form), opt(form, "reviewNote"));
    refresh("/hr/inbox", "/hr/news/benefits");
    return { ok: "Decisión registrada" };
  });
}

export async function saveAnnouncement(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await actionContext("hr.comms.write", "hr");
    if (!s(form, "title") || !s(form, "body")) throw new ValidationError({ title: "Título y contenido son obligatorios" });
    const data = {
      title: s(form, "title"), body: s(form, "body"), category: s(form, "category") || "GENERAL", isImportant: form.get("isImportant") === "on",
      scheduledAt: dayOpt(form, "scheduledAt"), authorName: opt(form, "authorName") ?? ctx.user.name,
    };
    const id = s(form, "id");
    // Avisa al publicarla; si es programada, el aviso sale el día de su fecha (tarea diaria)
    const saved = id ? await ctx.db.hrAnnouncement.update({ where: { id }, data }) : await ctx.db.hrAnnouncement.create({ data: { organizationId: ctx.orgId, ...data } });
    await announceIfDue(ctx, saved.id);
    refresh("/hr/news", "/empleado/noticias");
    return { ok: id ? "Noticia actualizada" : "Noticia publicada" };
  });
}

export async function toggleAnnouncement(form: FormData) {
  const ctx = await actionContext("hr.comms.write", "hr");
  const a = await ctx.db.hrAnnouncement.findFirst({ where: { id: s(form, "id") } });
  if (a) await ctx.db.hrAnnouncement.update({ where: { id: a.id }, data: { isActive: !a.isActive } });
  refresh("/hr/news", "/empleado/noticias");
}

export async function markAnnouncementRead(form: FormData) {
  const ctx = await actionContext("hr.portal", "employee_portal");
  const announcementId = s(form, "id");
  const known = await ctx.db.hrAnnouncement.findFirst({ where: { id: announcementId }, select: { id: true } });
  const exists = !known || await ctx.db.hrAnnouncementRead.findFirst({ where: { announcementId, userId: ctx.user.id } });
  if (!exists) await ctx.db.hrAnnouncementRead.create({ data: { organizationId: ctx.orgId, announcementId, userId: ctx.user.id } });
  refresh("/empleado/noticias");
}

// ───────────── Selección ─────────────

export async function saveCandidate(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await actionContext("hr.recruiting.write", "hr");
    if (!s(form, "fullName") || !s(form, "position")) throw new ValidationError({ fullName: "Nombre y cargo son obligatorios" });
    const fileId = await upload(ctx, form, "file", "hr_candidate");
    const data = { fullName: s(form, "fullName"), email: opt(form, "email"), phone: opt(form, "phone"), position: s(form, "position"), source: opt(form, "source"), notes: opt(form, "notes"), ...(fileId ? { fileId } : {}) };
    const id = s(form, "id");
    const c = id ? await ctx.db.candidate.update({ where: { id }, data }) : await ctx.db.candidate.create({ data: { organizationId: ctx.orgId, ...data, createdById: ctx.actorId } });
    if (fileId) await ctx.db.fileObject.update({ where: { id: fileId }, data: { entityId: c.id } });
    refresh("/hr/recruiting");
    return { ok: id ? "Candidato actualizado" : "Candidato registrado" };
  });
}

export async function moveCandidate(form: FormData) {
  const ctx = await actionContext("hr.recruiting.write", "hr");
  const stage = s(form, "stage");
  if (!["POSTULADO", "ENTREVISTA", "PRUEBA", "OFERTA", "CONTRATADO", "DESCARTADO"].includes(stage)) return;
  await ctx.db.candidate.updateMany({ where: { id: s(form, "id") }, data: { stage } });
  refresh("/hr/recruiting");
}

// ───────────── Centro de solicitudes ─────────────

export async function saveCategory(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await actionContext("hr.tickets.write", "hr");
    if (!s(form, "name")) throw new ValidationError({ name: "Nombre obligatorio" });
    const data = {
      name: s(form, "name"), icon: opt(form, "icon"), fieldsSchema: fieldsFromText(s(form, "fields")), defaultResponsibleId: opt(form, "defaultResponsibleId"),
      allowedDepartmentIds: form.getAll("allowedDepartmentIds").map(String).filter(Boolean),
    };
    if (data.defaultResponsibleId && !(await ctx.db.membership.findFirst({ where: { userId: data.defaultResponsibleId, status: "ACTIVE" } }))) throw new ValidationError({ defaultResponsibleId: "El responsable debe ser un usuario activo de la empresa" });
    if (data.allowedDepartmentIds.length && (await ctx.db.orgUnit.count({ where: { id: { in: data.allowedDepartmentIds } } })) !== data.allowedDepartmentIds.length) throw new ValidationError({ allowedDepartmentIds: "Uno de los departamentos ya no existe" });
    const id = s(form, "id");
    if (id) await ctx.db.hrRequestCategory.update({ where: { id }, data });
    else await ctx.db.hrRequestCategory.create({ data: { organizationId: ctx.orgId, ...data } });
    refresh("/hr/tickets/categories");
    return { ok: id ? "Categoría actualizada" : "Categoría creada" };
  });
}

export async function toggleCategory(form: FormData) {
  const ctx = await actionContext("hr.tickets.write", "hr");
  const c = await ctx.db.hrRequestCategory.findFirst({ where: { id: s(form, "id") } });
  if (c) await ctx.db.hrRequestCategory.update({ where: { id: c.id }, data: { active: !c.active } });
  refresh("/hr/tickets/categories");
}

export async function submitTicket(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await actionContext(undefined, "hr");
    if (!ctx.can("hr.portal") && !ctx.can("hr.tickets.write")) throw new Error("Permiso requerido: hr.portal");
    const extra: Record<string, string> = {};
    for (const [k, v] of form.entries()) if (k.startsWith("x_") && typeof v === "string") extra[k.slice(2)] = v;
    const fileIds: string[] = [];
    for (const f of form.getAll("files")) if (f instanceof File && f.size > 0) fileIds.push(await saveFile(ctx, f, { entityType: "hr_ticket" }));
    const t = await orDiscard(ctx, fileIds, () => createTicket(ctx, {
      categoryId: s(form, "categoryId"), priority: s(form, "priority"), subject: s(form, "subject"), description: s(form, "description"),
      location: opt(form, "location"), extraFields: extra, responsibleId: opt(form, "responsibleId"), fileIds,
    }));
    refresh("/hr/tickets", "/empleado/solicitudes");
    redirect(`/empleado/solicitudes/${t.id}`);
  });
}

export async function updateTicketAction(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await actionContext(undefined, "hr");
    const id = s(form, "id");
    const d: Parameters<typeof updateTicket>[2] = {};
    if (form.has("status")) d.status = s(form, "status");
    if (form.has("priority")) d.priority = s(form, "priority");
    if (form.has("responsibleId")) d.responsibleId = opt(form, "responsibleId");
    if (form.has("subject")) d.subject = s(form, "subject");
    if (form.has("description")) d.description = s(form, "description");
    await updateTicket(ctx, id, d);
    refresh(`/hr/tickets/${id}`, `/empleado/solicitudes/${id}`, "/hr/tickets", "/empleado/solicitudes");
    return { ok: "Solicitud actualizada" };
  });
}

export async function commentTicketAction(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await actionContext(undefined, "hr");
    const id = s(form, "id");
    const fileIds: string[] = [];
    for (const f of form.getAll("files")) if (f instanceof File && f.size > 0) fileIds.push(await saveFile(ctx, f, { entityType: "hr_ticket" }));
    await orDiscard(ctx, fileIds, () => commentTicket(ctx, id, s(form, "message"), fileIds));
    refresh(`/hr/tickets/${id}`, `/empleado/solicitudes/${id}`);
    return { ok: "Comentario agregado" };
  });
}

// ───────────── Portal: cancelar y perfil ─────────────

export async function cancelMyRequest(form: FormData) {
  const ctx = await actionContext("hr.portal", "employee_portal");
  const kind = s(form, "kind") as "timeOff" | "overtime" | "benefit" | "certificate";
  if (!["timeOff", "overtime", "benefit", "certificate"].includes(kind)) return;
  try {
    await cancelOwnRequest(ctx, kind, s(form, "id"));
  } catch (e) {
    // Ya la decidieron mientras tanto: se recarga y se ve el estado real
    if (!(e instanceof ValidationError)) throw e;
  }
  refresh("/empleado/ausencias", "/empleado/horas-extras", "/empleado/beneficios", "/empleado/documentos", "/hr/inbox");
}

export async function updateMyProfile(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await actionContext("hr.portal", "employee_portal");
    const me = await meOrFail(ctx);
    // El colaborador actualiza su contacto, dirección, contacto de emergencia y estudios; lo contractual (sede, cargo, salario) es de talento humano
    const email = opt(form, "privateEmail");
    if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new ValidationError({ privateEmail: "El correo personal no es válido" });
    const pick = (k: string, max = 200) => (form.has(k) ? (opt(form, k)?.slice(0, max) ?? null) : undefined);
    const education = pick("educationLevel"), marital = pick("maritalStatus");
    if (education && !EDUCATION_LEVEL[education]) throw new ValidationError({ educationLevel: "Nivel de estudios inválido" });
    if (marital && !MARITAL_STATUS[marital]) throw new ValidationError({ maritalStatus: "Estado civil inválido" });
    await ctx.db.employee.update({ where: { id: me.id }, data: {
      phone: pick("phone"), privatePhone: pick("privatePhone"), privateEmail: email === undefined ? undefined : email, privateAddress: pick("privateAddress"), city: pick("city"),
      emergencyContact: pick("emergencyContact"), emergencyRelation: pick("emergencyRelation"), emergencyPhone: pick("emergencyPhone"),
      educationLevel: education, profession: pick("profession"), maritalStatus: marital,
    } });
    await audit(ctx, "EmployeeSelfUpdated", "employee", me.id, {});
    refresh("/empleado/perfil", `/hr/employees/${me.id}`);
    return { ok: "Datos actualizados" };
  });
}
