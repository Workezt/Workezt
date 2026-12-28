import { prisma } from "@/lib/core/prisma";
import type { ExecContext, OrgContext } from "@/lib/core/context";
import { nextNumber, tenantDb } from "@/lib/core/db";
import { emitEvent } from "@/lib/core/events";
import { audit, notify } from "@/lib/core/notify";
import { canGrantPermissions, hasPermission, membershipPermissions } from "@/lib/core/permissions";
import { parseDateKey } from "@/lib/core/parse";
import type { Prisma } from "@/lib/generated/prisma/client";
import { countWorkdays, workCalendar } from "@/lib/core/workdays";
import { hashPassword } from "@/lib/core/auth";
import { withSeat } from "@/lib/core/seats";
import { ValidationError } from "./crm";
import { BLOOD_TYPES, CONTRACT_TYPE, DEPENDENT_RELATION, EDUCATION_LEVEL, EMPLOYEE_STATUS, MARITAL_STATUS, OVERTIME_TYPE, PERMIT_SUBTYPE, SALARY_PERIOD, SEX, TERMINATION_REASON, TIME_OFF_TYPE, INCAPACITY_TYPE } from "@/lib/ui/hr-labels";
import { INTEGRAL_MIN_SMMLV, legalMonthlyHours, legalPayroll, monthlyBase } from "./payroll";
import { money } from "@/lib/ui/format";

/**
 * Talento humano: colaboradores, ausencias, horas extras, nómina, certificados, beneficios y
 * centro de solicitudes. Reglas tomadas del proceso de RRHH (Colombia) y aplicadas igual a toda
 * organización que active la app.
 */

const MS_DAY = 86_400_000;
const fail = (field: string, msg: string): never => { throw new ValidationError({ [field]: msg }); };

// ───────────── Fechas "de calendario" (guardadas como medianoche UTC) ─────────────

export function parseDay(v: unknown, field = "fecha"): Date {
  const s = String(v ?? "").trim();
  const key = parseDateKey(s);
  if (!key) fail(field, "Elige una fecha válida");
  return new Date(`${key}T00:00:00.000Z`);
}
/** Hoy en Colombia como fecha de calendario. */
export const today = () => new Date(`${new Date(Date.now() - 5 * 3600_000).toISOString().slice(0, 10)}T00:00:00.000Z`);
export const dayKey = (d: Date) => d.toISOString().slice(0, 10);

// ───────────── Vacaciones ─────────────

/** Colombia: 15 días hábiles de vacaciones por cada 365 días trabajados. */
export const VACATION_DAYS_PER_YEAR = 15;
const r2 = (n: number) => Math.round(n * 100) / 100;

export type VacationBalance = { diasTrabajados: number; diasCausados: number; diasTomados: number; diasPendientes: number; diasDisponibles: number };

export function calcVacationBalance(hireDate: Date | null, requests: { type: string; status: string; durationDays: number }[], asOf = new Date(), terminationDate?: Date | null): VacationBalance {
  // Se causa hasta el retiro, y la licencia no remunerada suspende el contrato: esos días no causan (CST arts. 51 y 53)
  const until = terminationDate && terminationDate < asOf ? terminationDate : asOf;
  const suspended = requests.filter((r) => r.type === "UNPAID" && r.status === "APPROVED").reduce((s, r) => s + r.durationDays, 0);
  const diasTrabajados = hireDate ? Math.max(0, Math.floor((until.getTime() - hireDate.getTime()) / MS_DAY) - suspended) : 0;
  const diasCausados = r2((diasTrabajados * VACATION_DAYS_PER_YEAR) / 365);
  const vac = requests.filter((r) => r.type === "VACATION");
  const diasTomados = r2(vac.filter((r) => r.status === "APPROVED").reduce((s, r) => s + r.durationDays, 0));
  const diasPendientes = r2(vac.filter((r) => r.status === "PENDING").reduce((s, r) => s + r.durationDays, 0));
  return { diasTrabajados, diasCausados, diasTomados, diasPendientes, diasDisponibles: r2(Math.max(0, diasCausados - diasTomados - diasPendientes)) };
}

// ───────────── Quién es quién ─────────────

/** Ficha de colaborador del usuario actual (null si no tiene). */
export async function myEmployee(ctx: ExecContext) {
  if (!ctx.actorId) return null;
  return ctx.db.employee.findFirst({ where: { userId: ctx.actorId }, include: { department: true, manager: true } });
}

/** ¿El usuario actual es jefe inmediato del colaborador? */
export async function isManagerOf(ctx: ExecContext, employeeId: string) {
  if (!ctx.actorId) return false;
  const e = await ctx.db.employee.findFirst({ where: { id: employeeId }, select: { manager: { select: { userId: true } } } });
  return Boolean(e?.manager?.userId && e.manager.userId === ctx.actorId);
}

/** Usuarios activos cuyo rol concede el permiso (para notificar a quien aprueba). */
export async function usersWithPermission(ctx: ExecContext, permission: string) {
  const ms = await ctx.db.membership.findMany({ where: { status: "ACTIVE" }, select: { userId: true, permissionsOverride: true, role: { select: { permissions: true } } } });
  return ms.filter((m) => hasPermission(membershipPermissions(m), permission)).map((m) => m.userId);
}

async function approversFor(ctx: ExecContext, employeeId: string) {
  const e = await ctx.db.employee.findFirst({ where: { id: employeeId }, select: { manager: { select: { userId: true } } } });
  const hr = await usersWithPermission(ctx, "hr.approve");
  // Un jefe que ya no tiene acceso activo no cuenta como "otra persona que puede aprobar" (si no, nadie decide nunca)
  const boss = e?.manager?.userId && (await ctx.db.membership.findFirst({ where: { userId: e.manager.userId, status: "ACTIVE" }, select: { id: true } })) ? [e.manager.userId] : [];
  return [...hr, ...boss].filter((u) => u !== ctx.actorId);
}

/** Avisa a quien aprueba: talento humano entra por su bandeja; el jefe sin permiso de RR. HH., por su equipo en el portal. */
async function notifyApprovers(ctx: ExecContext, employeeId: string, msg: { title: string; body?: string }) {
  const e = await ctx.db.employee.findFirst({ where: { id: employeeId }, select: { manager: { select: { userId: true } } } });
  const hr = (await usersWithPermission(ctx, "hr.approve")).filter((u) => u !== ctx.actorId);
  const boss = e?.manager?.userId;
  await notify(ctx, hr, { ...msg, link: "/hr/inbox" });
  if (boss && boss !== ctx.actorId && !hr.includes(boss)) await notify(ctx, [boss], { ...msg, link: "/empleado/equipo" });
}

/**
 * Dos envíos casi simultáneos pueden pasar la misma validación. Tras crear se vuelve a mirar: entre los
 * registros que chocan gana el más antiguo y los demás se retiran solos.
 */
/** La base rechaza el duplicado (índice único): se traduce a un mensaje en español */
async function uniqueOr<T>(run: Promise<T>, field: string, message: string): Promise<T> {
  try { return await run; } catch (e) {
    if ((e as { code?: string }).code === "P2002") fail(field, message);
    throw e;
  }
}

const firstWins = <T extends { id: string; createdAt: Date }>(rows: T[], mine: T) =>
  !rows.some((r) => r.id !== mine.id && (r.createdAt < mine.createdAt || (r.createdAt.getTime() === mine.createdAt.getTime() && r.id < mine.id)));
const earlier = <T extends { id: string; createdAt: Date }>(rows: T[], mine: T) =>
  rows.filter((r) => r.id !== mine.id && (r.createdAt < mine.createdAt || (r.createdAt.getTime() === mine.createdAt.getTime() && r.id < mine.id)));

async function canDecide(ctx: OrgContext, employeeId: string) {
  if (ctx.can("hr.approve")) return true;
  return isManagerOf(ctx, employeeId);
}

/** Nadie aprueba lo suyo mientras haya otra persona que pueda hacerlo. */
async function notOwn(ctx: OrgContext, employeeId: string, others: () => Promise<string[]>) {
  const e = await ctx.db.employee.findFirst({ where: { id: employeeId }, select: { userId: true } });
  if (!e?.userId || e.userId !== ctx.actorId) return;
  if ((await others()).some((u) => u !== ctx.actorId)) fail("id", "No puedes decidir tu propia solicitud: debe hacerlo otra persona autorizada");
}

/** Toma la decisión solo si sigue pendiente: dos personas decidiendo a la vez no se pisan. */
function claimed(r: { count: number }) {
  if (r.count !== 1) fail("id", "Otra persona ya decidió esta solicitud. Recarga la pantalla.");
}

async function employeeUserId(ctx: ExecContext, employeeId: string) {
  const e = await ctx.db.employee.findFirst({ where: { id: employeeId }, select: { userId: true, name: true, status: true } });
  if (!e) fail("employeeId", "Colaborador no encontrado");
  return e!;
}

// ───────────── Colaboradores ─────────────

export type EmployeeInput = {
  name: string; email?: string | null; documentNumber?: string | null; phone?: string | null; position?: string | null;
  departmentId?: string | null; managerId?: string | null; contractType?: string; status?: string; site?: string | null;
  hireDate?: Date | null; terminationDate?: Date | null; salaryAmount?: number | null; salaryPeriod?: string;
  eps?: string | null; afp?: string | null; arl?: string | null; userId?: string | null;
  // Ficha completa (undefined = no se toca)
  documentType?: string; city?: string | null; birthDate?: Date | null; privateEmail?: string | null; privatePhone?: string | null; privateAddress?: string | null;
  emergencyContact?: string | null; emergencyRelation?: string | null; emergencyPhone?: string | null; workDescription?: string | null; workSchedule?: string;
  arlRiskLevel?: number; severanceFund?: string | null; compensationFund?: string | null; hrNotes?: string | null;
  contractNumber?: string | null; contractEndDate?: Date | null; trialEndDate?: Date | null; terminationReason?: string | null; costCenter?: string | null;
  sex?: string | null; maritalStatus?: string | null; bloodType?: string | null; nationality?: string | null; birthPlace?: string | null;
  documentIssueDate?: Date | null; documentIssuePlace?: string | null; educationLevel?: string | null; profession?: string | null;
  dependents?: Dependent[];
} & Partial<PayInput>;

export type Dependent = { name: string; relation: string; documentNumber?: string; birthDate?: string };

/** Datos de pago: solo los cambia quien tiene permiso de nómina. */
export type PayInput = {
  integralSalary: boolean; transportAllowance: boolean | null; bonusAmount: number | null; paymentFrequency: string; payWindows: { from: number; to: number }[];
  contractValue: number | null; taxId: string | null; paysOwnSocialSecurity: boolean;
  bankName: string | null; bankAccountType: string; bankAccountNumber: string | null;
};
export const PAY_KEYS = ["integralSalary", "salaryAmount", "salaryPeriod", "transportAllowance", "bonusAmount", "paymentFrequency", "payWindows", "contractValue", "taxId",
  "paysOwnSocialSecurity", "bankName", "bankAccountType", "bankAccountNumber"] as const;
export const DOCUMENT_TYPES = ["CC", "CE", "TI", "PPT", "PASAPORTE", "NIT"];

/** Documento sin puntos, espacios ni guiones: «1.023.456» y «1023456» son el mismo. */
export const normalizeDocument = (v: string | null | undefined) => (v ?? "").replace(/[\s.,-]/g, "").toUpperCase();

async function assertFreeDocument(db: Pick<ExecContext["db"], "employee">, doc: string, type: string, id?: string) {
  const others = await db.employee.findMany({ where: { documentNumber: { not: null }, ...(id ? { id: { not: id } } : {}) }, select: { name: true, documentNumber: true, documentType: true } });
  const dup = others.find((o) => normalizeDocument(o.documentNumber) === doc && (o.documentType ?? "CC") === type);
  if (dup) fail("documentNumber", `Ya existe un colaborador con este documento: ${dup.name}`);
}

/** Dos clics a la vez pasan juntos la validación: con el candado se vuelve a mirar el documento justo antes de crear. */
async function lockDocument(ctx: ExecContext, tx: Prisma.TransactionClient, d: EmployeeInput) {
  if (!d.documentNumber) return;
  await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtext(${`employee-doc:${ctx.orgId}:${d.documentNumber}`}))::text`;
  const same = await tx.employee.findFirst({ where: { organizationId: ctx.orgId, documentNumber: d.documentNumber, documentType: d.documentType ?? "CC" }, select: { name: true } });
  if (same) fail("documentNumber", `Ya existe un colaborador con este documento: ${same.name}`);
}

async function checkEmployee(ctx: ExecContext, d: EmployeeInput, id?: string, before?: { contractType: string; status: string; salaryAmount: unknown; salaryPeriod: string; workSchedule: string; integralSalary: boolean; documentType: string; contractEndDate: Date | null }) {
  if (!d.name?.trim()) fail("name", "Nombre obligatorio");
  if (!d.position?.trim()) fail("position", "Cargo obligatorio");
  if (!d.hireDate) fail("hireDate", "Fecha de ingreso obligatoria");
  if (d.documentNumber) {
    d.documentNumber = normalizeDocument(d.documentNumber);
    if (d.documentNumber.length < 3) fail("documentNumber", "Número de documento inválido");
    await assertFreeDocument(ctx.db, d.documentNumber, d.documentType ?? before?.documentType ?? "CC", id);
  }
  if (d.birthDate && d.hireDate) {
    const at14 = new Date(d.birthDate); at14.setUTCFullYear(at14.getUTCFullYear() + 14);
    if (at14 > d.hireDate) fail("birthDate", "Revisa la fecha de nacimiento: al ingresar tendría menos de 14 años");
  }
  if (d.terminationDate && d.hireDate && d.terminationDate < d.hireDate) fail("terminationDate", "La fecha de retiro no puede ser anterior al ingreso");
  // Contrato: el fin pactado es obligatorio en término fijo y no es la fecha de retiro
  const contract = d.contractType ?? before?.contractType ?? "INDEFINITE";
  const endDate = d.contractEndDate !== undefined ? d.contractEndDate : before?.contractEndDate ?? null;
  if (contract === "FIXED_TERM" && !endDate) fail("contractEndDate", "Un contrato a término fijo necesita la fecha de terminación pactada");
  if (d.contractEndDate && d.hireDate && d.contractEndDate < d.hireDate) fail("contractEndDate", "El fin del contrato no puede ser anterior al ingreso");
  if (d.trialEndDate && d.hireDate) {
    if (d.trialEndDate < d.hireDate) fail("trialEndDate", "El periodo de prueba no puede terminar antes del ingreso");
    // Art. 78 C.S.T.: máximo 2 meses; en término fijo menor a un año, la quinta parte del término
    const max = new Date(d.hireDate); max.setUTCMonth(max.getUTCMonth() + 2);
    if (d.trialEndDate > max) fail("trialEndDate", "El periodo de prueba no puede pasar de 2 meses (art. 78 C.S.T.)");
    if (contract === "FIXED_TERM" && d.contractEndDate) {
      const term = d.contractEndDate.getTime() - d.hireDate.getTime();
      if (term < 365 * 864e5 && d.trialEndDate.getTime() - d.hireDate.getTime() > term / 5 + 864e5) fail("trialEndDate", "En un término fijo menor a un año, el periodo de prueba es máximo la quinta parte del contrato");
    }
  }
  const status = d.status ?? before?.status;
  if (status === "TERMINATED" && before?.status !== "TERMINATED" && d.terminationReason === null) fail("terminationReason", "Indica el motivo del retiro");
  if (d.terminationReason && !TERMINATION_REASON[d.terminationReason]) fail("terminationReason", "Motivo de retiro inválido");
  if (d.sex && !SEX[d.sex]) fail("sex", "Sexo inválido");
  if (d.maritalStatus && !MARITAL_STATUS[d.maritalStatus]) fail("maritalStatus", "Estado civil inválido");
  if (d.educationLevel && !EDUCATION_LEVEL[d.educationLevel]) fail("educationLevel", "Nivel de estudios inválido");
  if (d.bloodType && !BLOOD_TYPES.includes(d.bloodType)) fail("bloodType", "Tipo de sangre inválido");
  if (d.documentIssueDate && d.birthDate && d.documentIssueDate < d.birthDate) fail("documentIssueDate", "La expedición del documento no puede ser anterior al nacimiento");
  if (d.dependents) {
    if (d.dependents.length > 20) fail("dependents", "Máximo 20 beneficiarios");
    for (const x of d.dependents) {
      if (!x.name?.trim()) fail("dependents", "Cada beneficiario necesita su nombre");
      if (!DEPENDENT_RELATION[x.relation]) fail("dependents", `Parentesco inválido para ${x.name}`);
      if (x.birthDate && !/^\d{4}-\d{2}-\d{2}$/.test(x.birthDate)) fail("dependents", `Fecha de nacimiento inválida para ${x.name}`);
    }
  }
  // Salario mínimo legal (art. 145 C.S.T.): tiempo completo, mensual o quincenal; por horas, la hora mínima
  const amount = d.salaryAmount !== undefined ? d.salaryAmount : before?.salaryAmount == null ? null : Number(before.salaryAmount);
  const period = d.salaryPeriod ?? before?.salaryPeriod ?? "MONTHLY";
  const schedule = d.workSchedule ?? before?.workSchedule ?? "FULL_TIME";
  const integral = d.integralSalary ?? before?.integralSalary ?? false;
  const salaryTouched = d.salaryAmount !== undefined || d.salaryPeriod !== undefined || d.integralSalary !== undefined || d.contractType !== undefined || d.workSchedule !== undefined;
  if (salaryTouched && amount != null && amount > 0 && isEmploymentContract(contract) && contract !== "APPRENTICESHIP") {
    const day = (d.hireDate && d.hireDate.toISOString().slice(0, 10) > today().toISOString().slice(0, 10) ? d.hireDate : today()).toISOString().slice(0, 10);
    const smmlv = legalPayroll(Number(day.slice(0, 4))).minimumWage;
    const monthly = monthlyBase(amount, period, day);
    if (integral && monthly < INTEGRAL_MIN_SMMLV * smmlv) fail("salaryAmount", `El salario integral debe ser de al menos ${INTEGRAL_MIN_SMMLV} salarios mínimos (${money(INTEGRAL_MIN_SMMLV * smmlv)})`);
    if (schedule === "FULL_TIME" && period !== "HOURLY" && monthly < smmlv) fail("salaryAmount", `Está por debajo del salario mínimo (${money(smmlv)}). Si la jornada es parcial, cámbiala a medio tiempo o por horas.`);
    if (period === "HOURLY" && amount < smmlv / legalMonthlyHours(day)) fail("salaryAmount", `La hora está por debajo de la hora mínima legal (${money(Math.ceil(smmlv / legalMonthlyHours(day)))})`);
  }
  if (integral && (contract === "APPRENTICESHIP" || !isEmploymentContract(contract))) fail("integralSalary", "El salario integral solo aplica a contratos laborales");
  if (d.userId) {
    if (!(await ctx.db.membership.findFirst({ where: { userId: d.userId }, select: { id: true } }))) fail("userId", "Ese usuario no pertenece a la empresa");
    const dup = await ctx.db.employee.findFirst({ where: { userId: d.userId, ...(id ? { id: { not: id } } : {}) } });
    if (dup) fail("userId", "Ese usuario ya tiene ficha de colaborador");
  }
  if (d.managerId) {
    if (d.managerId === id) fail("managerId", "Un colaborador no puede ser su propio jefe");
    const m = await ctx.db.employee.findFirst({ where: { id: d.managerId } });
    if (!m) fail("managerId", "Jefe inmediato no encontrado");
    // Evita ciclos en el organigrama
    let cur = m?.managerId;
    for (let i = 0; cur && i < 50; i++) {
      if (cur === id) fail("managerId", "Ese jefe depende de este colaborador (ciclo en el organigrama)");
      cur = (await ctx.db.employee.findFirst({ where: { id: cur }, select: { managerId: true } }))?.managerId;
    }
  }
  if (d.departmentId && !(await ctx.db.orgUnit.findFirst({ where: { id: d.departmentId } }))) fail("departmentId", "Departamento no encontrado");
  if (d.salaryAmount != null && (!Number.isFinite(d.salaryAmount) || d.salaryAmount < 0)) fail("salaryAmount", "Salario inválido");
  if (d.status && !EMPLOYEE_STATUS[d.status]) fail("status", "Estado inválido");
  if (d.contractType && !CONTRACT_TYPE[d.contractType]) fail("contractType", "Tipo de contrato inválido");
  if (d.salaryPeriod && !SALARY_PERIOD[d.salaryPeriod]) fail("salaryPeriod", "Periodicidad de salario inválida");
  if (d.documentType && !DOCUMENT_TYPES.includes(d.documentType)) fail("documentType", "Tipo de documento inválido");
  if (d.workSchedule && !["FULL_TIME", "PART_TIME", "HOURLY"].includes(d.workSchedule)) fail("workSchedule", "Jornada inválida");
  if (d.arlRiskLevel != null && !(d.arlRiskLevel >= 1 && d.arlRiskLevel <= 5)) fail("arlRiskLevel", "El nivel de riesgo ARL va de 1 a 5");
  if (d.paymentFrequency && !["MONTHLY", "BIWEEKLY", "PER_DELIVERY"].includes(d.paymentFrequency)) fail("paymentFrequency", "Frecuencia de pago inválida");
  if (d.paymentFrequency === "PER_DELIVERY" && d.contractType && isEmploymentContract(d.contractType)) fail("paymentFrequency", "Un contrato laboral se paga mensual o quincenal");
  if (d.bankAccountType && !["SAVINGS", "CHECKING"].includes(d.bankAccountType)) fail("bankAccountType", "Tipo de cuenta inválido");
  for (const k of ["bonusAmount", "contractValue"] as const) if (d[k] != null && (!Number.isFinite(d[k]) || d[k]! < 0)) fail(k, "Valor inválido");
  if (d.payWindows?.some((w) => !(w.from >= 1 && w.to >= w.from && w.to <= 31))) fail("payWindows", "Los días de pago van del 1 al 31 y el primero antes del segundo");
}

const isEmploymentContract = (t: string) => t !== "CIVIL";

function employeeData(d: EmployeeInput) {
  return {
    name: d.name.trim(), email: d.email?.trim().toLowerCase() || null, documentNumber: d.documentNumber?.trim() || null, phone: d.phone || null,
    position: d.position?.trim() || null, departmentId: d.departmentId || null, managerId: d.managerId || null,
    contractType: d.contractType || "INDEFINITE", status: d.status || "ACTIVE", site: d.site || null,
    hireDate: d.hireDate ?? null, terminationDate: d.status === "TERMINATED" ? d.terminationDate ?? null : null,
    ...(d.salaryAmount !== undefined ? { salaryAmount: d.salaryAmount } : {}), ...(d.salaryPeriod ? { salaryPeriod: d.salaryPeriod } : {}),
    eps: d.eps || null, afp: d.afp || null, arl: d.arl || null,
    // Lo que no vino en el formulario se deja como está
    ...Object.fromEntries(Object.entries({
      documentType: d.documentType, city: d.city, birthDate: d.birthDate, privateEmail: d.privateEmail, privatePhone: d.privatePhone, privateAddress: d.privateAddress,
      emergencyContact: d.emergencyContact, emergencyRelation: d.emergencyRelation, emergencyPhone: d.emergencyPhone, workDescription: d.workDescription,
      workSchedule: d.workSchedule, arlRiskLevel: d.arlRiskLevel, severanceFund: d.severanceFund, compensationFund: d.compensationFund, hrNotes: d.hrNotes,
      contractNumber: d.contractNumber, contractEndDate: d.contractEndDate, trialEndDate: d.trialEndDate, terminationReason: d.terminationReason, costCenter: d.costCenter,
      sex: d.sex, maritalStatus: d.maritalStatus, bloodType: d.bloodType, nationality: d.nationality, birthPlace: d.birthPlace,
      documentIssueDate: d.documentIssueDate, documentIssuePlace: d.documentIssuePlace, educationLevel: d.educationLevel, profession: d.profession,
      dependents: d.dependents, integralSalary: d.integralSalary,
      transportAllowance: d.transportAllowance, bonusAmount: d.bonusAmount, paymentFrequency: d.paymentFrequency, payWindows: d.payWindows,
      contractValue: d.contractValue, taxId: d.taxId, paysOwnSocialSecurity: d.paysOwnSocialSecurity,
      bankName: d.bankName, bankAccountType: d.bankAccountType, bankAccountNumber: d.bankAccountNumber,
    }).filter(([, v]) => v !== undefined)),
  };
}

/**
 * Vincula un colaborador. Con `createAccount` le crea usuario (rol Colaborador) para el portal;
 * la contraseña inicial es su documento, como en el proceso original de RRHH.
 */
export async function createEmployee(ctx: ExecContext, d: EmployeeInput & { createAccount?: boolean }) {
  await checkEmployee(ctx, d);
  let userId = d.userId || null;
  let tempPassword: string | null = null;
  if (d.createAccount && !userId) {
    const email = d.email?.trim().toLowerCase();
    if (!email) fail("email", "El correo es obligatorio para crear acceso al portal");
    if (!d.documentNumber) fail("documentNumber", "El documento es obligatorio para crear acceso al portal");
    const role = await ctx.db.role.findFirst({ where: { key: "EMPLOYEE" } });
    if (!role) fail("createAccount", "La organización no tiene el rol Colaborador");
    const known = await prisma.user.findUnique({ where: { email: email! } });
    if (known && (await ctx.db.employee.findFirst({ where: { userId: known.id } }))) fail("email", "Ese usuario ya tiene ficha de colaborador");
    if (known && (await ctx.db.membership.findFirst({ where: { userId: known.id } }))) userId = known.id;
    else {
      if (!known) tempPassword = d.documentNumber!.trim();
      const passwordHash = tempPassword && (await hashPassword(tempPassword));
      // Usuario, acceso (ocupa cupo) y ficha en una sola transacción: si la ficha falla no queda un usuario suelto ocupando cupo
      const e = await uniqueOr(withSeat(ctx.orgId, async (tx) => {
        await lockDocument(ctx, tx, d);
        const u = known ?? await tx.user.create({ data: { email: email!, name: d.name.trim(), passwordHash: passwordHash!, mustChangePassword: true } });
        await tx.membership.create({ data: { organizationId: ctx.orgId, userId: u.id, roleId: role!.id, title: d.position || null } });
        return tx.employee.create({ data: { organizationId: ctx.orgId, ...employeeData(d), userId: u.id } });
      }, known?.id), "userId", "Ese usuario ya tiene una ficha de colaborador");
      return hired(ctx, e, tempPassword);
    }
  }
  const e = await uniqueOr(prisma.$transaction(async (tx) => {
    await lockDocument(ctx, tx, d);
    return tx.employee.create({ data: { organizationId: ctx.orgId, ...employeeData(d), userId } });
  }), "userId", "Ese usuario ya tiene una ficha de colaborador");
  return hired(ctx, e, tempPassword);
}

async function hired<E extends { id: string; name: string; position: string | null }>(ctx: ExecContext, e: E, tempPassword: string | null) {
  await audit(ctx, "EmployeeCreated", "employee", e.id, { name: e.name });
  await emitEvent(ctx, "EmployeeHired", "employee", e.id, { name: e.name, position: e.position });
  return { employee: e, tempPassword };
}

export async function updateEmployee(ctx: ExecContext & { can?: (p: string) => boolean; permissions?: string[] }, id: string, d: EmployeeInput) {
  const before = await ctx.db.employee.findFirstOrThrow({ where: { id } });
  await checkEmployee(ctx, d, id, before);
  // Vincular otro usuario le abre el portal con los desprendibles y certificados de la ficha: sin permiso de nómina, no
  if (d.userId && d.userId !== before.userId && ctx.can && !ctx.can("hr.payroll.read")
    && ((await ctx.db.payslip.count({ where: { employeeId: id } })) || (await ctx.db.certificateRequest.count({ where: { employeeId: id } })))) {
    fail("userId", "Esta ficha ya tiene nómina o certificados: cambiar su usuario requiere permiso de nómina");
  }
  const leaving = d.status === "TERMINATED" && before.status !== "TERMINATED";
  // La fecha de retiro es la real (no el fin pactado del contrato, que va en contractEndDate): si no la escriben, hoy
  if (d.status === "TERMINATED") d.terminationDate ??= before.status === "TERMINATED" ? before.terminationDate ?? today() : today();
  // Si vuelve a trabajar, la fecha y el motivo de retiro anteriores dejan de aplicar
  else if (before.status === "TERMINATED") { d.terminationDate = null; d.terminationReason = null; }
  else d.terminationDate = null;
  // Al retirar se conserva el vínculo con su usuario aunque el formulario lo borre: hay que poder quitarle el acceso
  const userId = leaving ? before.userId : d.userId !== undefined ? d.userId || null : undefined;
  const e = await uniqueOr(ctx.db.employee.update({ where: { id }, data: { ...employeeData(d), ...(userId !== undefined ? { userId } : {}) } }), "userId", "Ese usuario ya tiene una ficha de colaborador");
  await audit(ctx, "EmployeeUpdated", "employee", id, { name: e.name });
  return { employee: e, notes: leaving ? await offboard(ctx, e) : [] };
}

/** Retiro: quita el acceso, cierra lo pendiente y devuelve lo que queda por resolver. */
async function offboard(ctx: ExecContext & { can?: (p: string) => boolean; permissions?: string[] }, e: { id: string; name: string; userId: string | null; terminationDate?: Date | null }) {
  const notes: string[] = [];
  const where = { employeeId: e.id, status: "PENDING" };
  const data = { status: "CANCELLED", reviewNote: "Cancelada por retiro del colaborador" };
  await ctx.db.timeOffRequest.updateMany({ where, data });
  await ctx.db.benefitRequest.updateMany({ where, data });
  await ctx.db.overtimeRequest.updateMany({ where, data });
  // Ausencias aprobadas que empiezan después del retiro ya no se van a tomar: no cuentan como días disfrutados
  if (e.terminationDate) {
    const later = await ctx.db.timeOffRequest.updateMany({ where: { employeeId: e.id, status: "APPROVED", startDate: { gt: e.terminationDate } }, data });
    if (later.count) notes.push(`Se cancelaron ${later.count} ausencia(s) aprobada(s) con fecha posterior al retiro`);
  }
  const tickets = await ctx.db.hrTicket.count({ where: { employeeId: e.id, status: { notIn: ["FINALIZADO", "CANCELADO"] } } });
  if (tickets) notes.push(`Tiene ${tickets} solicitud(es) de talento humano abiertas: resuélvelas o ciérralas`);
  await ctx.db.appraisal.updateMany({ where: { employeeId: e.id, status: { in: ["pending", "in_progress"] } }, data: { status: "cancelled" } });
  const m = e.userId ? await ctx.db.membership.findFirst({ where: { userId: e.userId, status: "ACTIVE" }, include: { role: true } }) : null;
  if (m) {
    // Talento humano retira accesos de Colaborador; los demás, solo quien administra usuarios y con igual o más acceso
    const allowed = m.userId !== ctx.actorId && m.role.key !== "OWNER"
      && (m.role.key === "EMPLOYEE" && m.permissionsOverride === null
        || Boolean(ctx.can?.("org.users.manage") && ctx.permissions && canGrantPermissions(ctx.permissions, m.role.permissions) && canGrantPermissions(ctx.permissions, membershipPermissions(m))));
    if (allowed) {
      await ctx.db.membership.update({ where: { id: m.id }, data: { status: "DISABLED" } });
      await audit(ctx, "MembershipUpdated", "membership", m.id, { status: "DISABLED", reason: "Retiro del colaborador" });
      notes.push("Se desactivó su acceso y se liberó el cupo.");
    } else {
      await notify(ctx, (await usersWithPermission(ctx, "org.users.manage")).filter((u) => u !== m.userId), { title: `${e.name} se retiró: desactiva su acceso`, body: "Su usuario sigue activo", link: "/settings/users" });
      notes.push("Su usuario sigue activo: se avisó a quien administra los accesos.");
    }
  }
  const [assets, reports] = await Promise.all([
    ctx.db.employeeAsset.count({ where: { employeeId: e.id, status: "ENTREGADO" } }),
    ctx.db.employee.count({ where: { managerId: e.id, status: { not: "TERMINATED" } } }),
  ]);
  if (assets) notes.push(`Tiene ${assets} elemento(s) de dotación por devolver.`);
  if (reports) notes.push(`${reports} persona(s) a su cargo necesitan un nuevo jefe.`);
  return notes;
}

// ───────────── Ausencias (vacaciones, permisos, licencias, incapacidades) ─────────────

export type TimeOffInput = {
  type: string; subType?: string | null; startDate: Date; endDate: Date; reason?: string | null; startTime?: string | null; endTime?: string | null;
  hours?: number | null; fileId?: string | null; incapacityType?: string | null; epsName?: string | null; treatingDoctor?: string | null;
  diagnosis?: string | null; diagnosisCode?: string | null; issueDate?: Date | null;
};

/** Días calendario entre dos fechas, inclusive. */
export const spanDays = (a: Date, b: Date) => Math.max(1, Math.round((b.getTime() - a.getTime()) / MS_DAY) + 1);

export async function requestTimeOff(ctx: ExecContext, employeeId: string, d: TimeOffInput, opts: { byHr?: boolean } = {}) {
  if (!TIME_OFF_TYPE[d.type]) fail("type", "Tipo de ausencia inválido");
  if (d.type !== "PERMIT") d.subType = null;
  if (d.subType && !PERMIT_SUBTYPE[d.subType]) fail("subType", "Tipo de permiso inválido");
  if (d.incapacityType && !INCAPACITY_TYPE[d.incapacityType]) fail("incapacityType", "Tipo de incapacidad inválido");
  if (d.endDate < d.startDate) fail("endDate", "La fecha final debe ser igual o posterior a la inicial");
  // Las incapacidades se reportan después de ocurrir; lo demás no puede pedirse hacia atrás (salvo que lo registre RRHH)
  if (d.type !== "INCAPACITY" && !opts.byHr && d.startDate < today()) fail("startDate", "No puedes solicitar fechas pasadas");
  if (d.type === "INCAPACITY" && !d.fileId && !opts.byHr) fail("fileId", "Adjunta el soporte de la incapacidad");
  if (d.subType === "HORAS") {
    if (!d.startTime || !d.endTime) fail("startTime", "Indica la hora de salida y de regreso");
    const h = hoursBetween(d.startTime!, d.endTime!);
    if (h <= 0) fail("endTime", "La hora de regreso debe ser posterior a la de salida");
    if (d.endDate.getTime() !== d.startDate.getTime()) fail("endDate", "Un permiso por horas es de un solo día");
    d.hours = h;
  }
  if (spanDays(d.startDate, d.endDate) > 366) fail("endDate", "Una ausencia no puede durar más de un año");
  // Vacaciones en días hábiles (así se causan); lo demás en días calendario
  const durationDays = d.subType === "HORAS" ? 0 : d.type === "VACATION"
    ? countWorkdays(d.startDate, d.endDate, workCalendar(await ctx.db.organization.findUniqueOrThrow({ where: { id: ctx.orgId }, select: { settings: true, timezone: true } })))
    : spanDays(d.startDate, d.endDate);
  if (d.type === "VACATION" && durationDays === 0) fail("startDate", "Esas fechas no tienen días hábiles");

  const emp = await ctx.db.employee.findFirst({ where: { id: employeeId }, include: { timeOffRequests: true } });
  if (!emp) fail("employeeId", "Colaborador no encontrado");
  if (emp!.status === "TERMINATED") fail("employeeId", "El colaborador está retirado");

  type Req = NonNullable<typeof emp>["timeOffRequests"][number];
  const clash = (rows: Req[]) => rows.some((r) => ["APPROVED", "PENDING"].includes(r.status) && r.type !== "INCAPACITY" && d.type !== "INCAPACITY"
    && d.subType !== "HORAS" && r.subType !== "HORAS" && d.startDate <= r.endDate && d.endDate >= r.startDate);
  const short = (rows: Req[]) => (d.type === "VACATION" ? calcVacationBalance(emp!.hireDate, rows).diasDisponibles : Infinity);
  if (clash(emp!.timeOffRequests)) fail("startDate", "Ya hay una ausencia pendiente o aprobada en ese rango de fechas");
  if (durationDays > short(emp!.timeOffRequests)) fail("endDate", `No hay suficientes días disponibles (disponibles: ${short(emp!.timeOffRequests)})`);

  const incapacityNumber = d.type === "INCAPACITY" ? await nextNumber(ctx.db, ctx.orgId, `INC-${d.startDate.getUTCFullYear()}`, 4) : null;
  const t = await ctx.db.timeOffRequest.create({
    data: {
      organizationId: ctx.orgId, employeeId, type: d.type, subType: d.type === "PERMIT" ? d.subType || "OTRO" : null,
      startDate: d.startDate, endDate: d.endDate, durationDays, hours: d.hours ?? null, startTime: d.startTime || null, endTime: d.endTime || null,
      reason: d.reason?.trim() || null, fileId: d.fileId || null, incapacityNumber, incapacityType: d.incapacityType || null,
      epsName: d.epsName || null, treatingDoctor: d.treatingDoctor || null, diagnosis: d.diagnosis || null, diagnosisCode: d.diagnosisCode || null,
      issueDate: d.issueDate ?? null,
    },
  });
  // Doble envío simultáneo: se revisa contra lo que llegó antes y, si choca, esta se retira
  const before = earlier(await ctx.db.timeOffRequest.findMany({ where: { employeeId, status: { in: ["APPROVED", "PENDING"] } } }), t);
  if (clash(before) || durationDays > short(before)) {
    await ctx.db.timeOffRequest.deleteMany({ where: { id: t.id } });
    fail("startDate", "Ya enviaste una solicitud igual hace un momento. Recarga la pantalla.");
  }
  if (d.fileId) await ctx.db.fileObject.update({ where: { id: d.fileId }, data: { entityType: "hr_time_off", entityId: t.id } });
  await notifyApprovers(ctx, employeeId, {
    title: `${TIME_OFF_TYPE[d.type]} solicitada por ${emp!.name}`,
    body: `${dayKey(d.startDate)} → ${dayKey(d.endDate)}${durationDays ? ` · ${durationDays} día(s)` : ""}`,
  });
  await emitEvent(ctx, "TimeOffRequested", "time_off", t.id, { type: t.type, employee: emp!.name, days: durationDays });
  return t;
}

export async function decideTimeOff(ctx: OrgContext, id: string, status: "APPROVED" | "REJECTED", reviewNote?: string | null, isPaid?: boolean | null) {
  const t = await ctx.db.timeOffRequest.findFirst({ where: { id } });
  if (!t) fail("id", "Solicitud no encontrada");
  if (!(await canDecide(ctx, t!.employeeId))) fail("id", "Solo talento humano o el jefe inmediato pueden decidir esta solicitud");
  if (t!.status !== "PENDING") fail("id", "La solicitud ya fue decidida");
  await notOwn(ctx, t!.employeeId, () => approversFor(ctx, t!.employeeId));
  if (status === "REJECTED" && !reviewNote?.trim()) fail("reviewNote", "El motivo de rechazo es obligatorio");
  if (status === "APPROVED" && t!.type === "PERMIT" && typeof isPaid !== "boolean") fail("isPaid", "Indica si el permiso es remunerado o no");
  if (status === "APPROVED" && t!.type === "VACATION") {
    const emp = await ctx.db.employee.findFirst({ where: { id: t!.employeeId }, include: { timeOffRequests: true } });
    const bal = calcVacationBalance(emp!.hireDate, emp!.timeOffRequests.filter((r) => r.id !== id));
    if (t!.durationDays > bal.diasDisponibles) fail("id", `El colaborador ya no tiene días suficientes (disponibles: ${bal.diasDisponibles})`);
  }
  claimed(await ctx.db.timeOffRequest.updateMany({
    where: { id, status: "PENDING" },
    data: { status, reviewNote: status === "REJECTED" ? reviewNote!.trim() : reviewNote?.trim() || null, reviewedById: ctx.actorId, isPaid: t!.type === "PERMIT" && status === "APPROVED" ? isPaid : t!.isPaid },
  }));
  const who = await employeeUserId(ctx, t!.employeeId);
  if (who.userId) await notify(ctx, [who.userId], { title: `Tu solicitud de ${TIME_OFF_TYPE[t!.type].toLowerCase()} fue ${status === "APPROVED" ? "aprobada" : "rechazada"}`, body: reviewNote || undefined, link: "/empleado/ausencias" });
  await emitEvent(ctx, "TimeOffDecided", "time_off", id, { status, type: t!.type, employee: who.name });
}

/** Anula una ausencia ya aprobada (cambio de planes, regreso anticipado): los días vuelven al saldo. */
export async function revokeTimeOff(ctx: OrgContext, id: string, note: string) {
  const t = await ctx.db.timeOffRequest.findFirst({ where: { id } });
  if (!t) fail("id", "Ausencia no encontrada");
  if (!(await canDecide(ctx, t!.employeeId))) fail("id", "Solo talento humano o el jefe inmediato pueden anular esta ausencia");
  await notOwn(ctx, t!.employeeId, () => approversFor(ctx, t!.employeeId));
  if (!note.trim()) fail("reviewNote", "Escribe el motivo de la anulación");
  const r = await ctx.db.timeOffRequest.updateMany({ where: { id, status: "APPROVED" }, data: { status: "CANCELLED", reviewNote: note.trim(), reviewedById: ctx.actorId } });
  if (r.count !== 1) fail("id", "Solo se anulan ausencias aprobadas");
  await audit(ctx, "TimeOffRevoked", "time_off", id, { note: note.trim() });
  const who = await employeeUserId(ctx, t!.employeeId);
  if (who.userId) await notify(ctx, [who.userId], { title: `Se anuló tu ausencia del ${dayKey(t!.startDate)}`, body: note.trim(), link: "/empleado/ausencias" });
}

/** El colaborador cancela su propia solicitud mientras siga pendiente. */
export async function cancelOwnRequest(ctx: ExecContext, kind: "timeOff" | "overtime" | "benefit" | "certificate", id: string) {
  const me = await myEmployee(ctx);
  if (!me) fail("id", "No tienes ficha de colaborador");
  const where = { id, employeeId: me!.id, status: "PENDING" };
  const data = { status: "CANCELLED" };
  const r = kind === "timeOff" ? await ctx.db.timeOffRequest.updateMany({ where, data })
    : kind === "overtime" ? await ctx.db.overtimeRequest.updateMany({ where, data })
    : kind === "benefit" ? await ctx.db.benefitRequest.updateMany({ where, data })
    : await ctx.db.certificateRequest.updateMany({ where, data });
  if (r.count === 0) fail("id", "Solo puedes cancelar solicitudes pendientes propias");
}

// ───────────── Horas extras ─────────────

export function hoursBetween(start: string, end: string) {
  const [sh, sm] = start.split(":").map(Number);
  const [eh, em] = end.split(":").map(Number);
  if ([sh, sm, eh, em].some((n) => !Number.isFinite(n))) return 0;
  return r2(Math.max(0, (eh * 60 + em - (sh * 60 + sm)) / 60));
}

/** Inicio y fin en minutos; si termina "antes" de empezar, el turno pasó de medianoche. */
function shiftMinutes(start: string, end: string): [number, number] {
  const min = (t: string) => (/^([01]\d|2[0-3]):[0-5]\d$/.test(t) ? Number(t.slice(0, 2)) * 60 + Number(t.slice(3)) : NaN);
  const a = min(start), b = min(end);
  return [a, b < a ? b + 1440 : b];
}

export async function requestOvertime(ctx: ExecContext, employeeId: string, d: { date: Date; startTime: string; endTime: string; overtimeType: string; reason?: string | null }) {
  if (!OVERTIME_TYPE[d.overtimeType]) fail("overtimeType", "Tipo de hora extra inválido");
  const [from, to] = shiftMinutes(d.startTime, d.endTime);
  const hours = r2((to - from) / 60);
  if (!(hours > 0)) fail("endTime", "Revisa la hora de inicio y de fin");
  if (hours > 12) fail("endTime", "Un reporte no puede pasar de 12 horas. Revisa el horario.");
  if (d.date > today()) fail("date", "Las horas extras se reportan después de trabajarlas");
  const emp = await employeeUserId(ctx, employeeId);
  if (emp.status === "TERMINATED") fail("employeeId", "El colaborador está retirado");
  // Compara también con el día anterior y el siguiente por los turnos que pasan de medianoche
  const near = () => ctx.db.overtimeRequest.findMany({ where: { employeeId, status: { in: ["PENDING", "APPROVED"] }, date: { gte: new Date(d.date.getTime() - MS_DAY), lte: new Date(d.date.getTime() + MS_DAY) } } });
  const clash = (rows: Awaited<ReturnType<typeof near>>) => rows.some((o) => {
    const shift = Math.round((o.date.getTime() - d.date.getTime()) / MS_DAY) * 1440;
    const [a, b] = shiftMinutes(o.startTime, o.endTime);
    return from < b + shift && to > a + shift;
  });
  if (clash(await near())) fail("startTime", "Ya hay horas extras reportadas en ese horario");
  const o = await ctx.db.overtimeRequest.create({
    data: { organizationId: ctx.orgId, employeeId, date: d.date, startTime: d.startTime, endTime: d.endTime, hours, overtimeType: d.overtimeType, reason: d.reason?.trim() || null },
  });
  if (clash(earlier(await near(), o))) {
    await ctx.db.overtimeRequest.deleteMany({ where: { id: o.id } });
    fail("startTime", "Ya hay horas extras reportadas en ese horario");
  }
  await notifyApprovers(ctx, employeeId, { title: `Horas extras reportadas por ${emp.name}`, body: `${hours} h · ${OVERTIME_TYPE[d.overtimeType]}` });
  return o;
}

export async function decideOvertime(ctx: OrgContext, id: string, status: "APPROVED" | "REJECTED", reviewNote?: string | null) {
  const o = await ctx.db.overtimeRequest.findFirst({ where: { id } });
  if (!o) fail("id", "Registro no encontrado");
  if (!(await canDecide(ctx, o!.employeeId))) fail("id", "Solo talento humano o el jefe inmediato pueden decidir");
  if (o!.status !== "PENDING") fail("id", "Ya fue decidida");
  await notOwn(ctx, o!.employeeId, () => approversFor(ctx, o!.employeeId));
  if (status === "REJECTED" && !reviewNote?.trim()) fail("reviewNote", "El motivo de rechazo es obligatorio");
  claimed(await ctx.db.overtimeRequest.updateMany({ where: { id, status: "PENDING" }, data: { status, reviewNote: reviewNote?.trim() || null, reviewedById: ctx.actorId } }));
  const who = await employeeUserId(ctx, o!.employeeId);
  if (who.userId) await notify(ctx, [who.userId], { title: `Tus horas extras del ${dayKey(o!.date)} fueron ${status === "APPROVED" ? "aprobadas" : "rechazadas"}`, body: reviewNote || undefined, link: "/empleado/horas-extras" });
}

// ───────────── Beneficios y certificados ─────────────

export async function requestBenefit(ctx: ExecContext, employeeId: string, benefitId: string, note?: string | null) {
  const b = await ctx.db.benefit.findFirst({ where: { id: benefitId, isActive: true } });
  if (!b) fail("benefitId", "Beneficio no disponible");
  if (b!.expiresAt && b!.expiresAt < today()) fail("benefitId", "El beneficio ya venció");
  const open = await ctx.db.benefitRequest.findFirst({ where: { benefitId, employeeId, status: "PENDING" } });
  if (open) fail("benefitId", "Ya tienes una solicitud pendiente para este beneficio");
  const r = await ctx.db.benefitRequest.create({ data: { organizationId: ctx.orgId, benefitId, employeeId, note: note?.trim() || null } });
  if (!firstWins(await ctx.db.benefitRequest.findMany({ where: { benefitId, employeeId, status: "PENDING" } }), r)) {
    await ctx.db.benefitRequest.deleteMany({ where: { id: r.id } });
    fail("benefitId", "Ya tienes una solicitud pendiente para este beneficio");
  }
  const emp = await employeeUserId(ctx, employeeId);
  await notify(ctx, await usersWithPermission(ctx, "hr.approve"), { title: `${emp.name} solicitó el beneficio "${b!.title}"`, link: "/hr/inbox" });
  return r;
}

export async function decideBenefit(ctx: OrgContext, id: string, status: "APPROVED" | "REJECTED", reviewNote?: string | null) {
  if (!ctx.can("hr.approve")) fail("id", "Permiso requerido: hr.approve");
  const r = await ctx.db.benefitRequest.findFirst({ where: { id }, include: { benefit: true, employee: true } });
  if (!r || r.status !== "PENDING") fail("id", "Solicitud no encontrada o ya decidida");
  if (status === "REJECTED" && !reviewNote?.trim()) fail("reviewNote", "El motivo de rechazo es obligatorio");
  await notOwn(ctx, r!.employeeId, () => usersWithPermission(ctx, "hr.approve"));
  claimed(await ctx.db.benefitRequest.updateMany({ where: { id, status: "PENDING" }, data: { status, reviewNote: reviewNote?.trim() || null, reviewedById: ctx.actorId } }));
  if (r!.employee.userId) await notify(ctx, [r!.employee.userId], { title: `Tu solicitud del beneficio "${r!.benefit.title}" fue ${status === "APPROVED" ? "aprobada" : "rechazada"}`, body: reviewNote || undefined, link: "/empleado/beneficios" });
}

export async function requestCertificate(ctx: ExecContext, employeeId: string, includeSalary: boolean, addressee?: string | null) {
  const open = await ctx.db.certificateRequest.findFirst({ where: { employeeId, status: "PENDING" } });
  if (open) fail("includeSalary", "Ya tienes un certificado pendiente de aprobación");
  const c = await ctx.db.certificateRequest.create({ data: { organizationId: ctx.orgId, employeeId, includeSalary, addressee: addressee?.trim() || null } });
  if (!firstWins(await ctx.db.certificateRequest.findMany({ where: { employeeId, status: "PENDING" } }), c)) {
    await ctx.db.certificateRequest.deleteMany({ where: { id: c.id } });
    fail("includeSalary", "Ya tienes un certificado pendiente de aprobación");
  }
  const emp = await employeeUserId(ctx, employeeId);
  await notify(ctx, await usersWithPermission(ctx, "hr.payroll.write"), { title: `${emp.name} solicitó un certificado laboral`, body: includeSalary ? "Con salario" : "Sin salario", link: "/hr/payroll/certificates" });
  return c;
}

export async function decideCertificate(ctx: OrgContext, id: string, status: "APPROVED" | "REJECTED", reviewNote?: string | null) {
  if (!ctx.can("hr.payroll.write")) fail("id", "Permiso requerido: hr.payroll.write");
  const c = await ctx.db.certificateRequest.findFirst({ where: { id }, include: { employee: true } });
  if (!c || c.status !== "PENDING") fail("id", "Solicitud no encontrada o ya decidida");
  if (status === "REJECTED" && !reviewNote?.trim()) fail("reviewNote", "El motivo de rechazo es obligatorio");
  await notOwn(ctx, c!.employeeId, () => usersWithPermission(ctx, "hr.payroll.write"));
  claimed(await ctx.db.certificateRequest.updateMany({ where: { id, status: "PENDING" }, data: { status, reviewNote: reviewNote?.trim() || null, reviewedById: ctx.actorId } }));
  if (c!.employee.userId) await notify(ctx, [c!.employee.userId], { title: status === "APPROVED" ? "Tu certificado laboral está listo para descargar" : "Tu solicitud de certificado fue rechazada", body: reviewNote || undefined, link: "/empleado/documentos" });
}

// ───────────── Nómina ─────────────

export async function createPayslip(ctx: ExecContext, d: {
  employeeId: string; period: string; grossAmount: number; deductions: number; paymentDueDate?: Date | null; fileId?: string | null;
  epsAmount?: number | null; arlAmount?: number | null; pensionAmount?: number | null;
  /** Borrador: no lo ve la persona ni se le avisa hasta publicarlo (la liquidación automática los deja así) */
  draft?: boolean; lines?: { label: string; amount: number; kind: "earning" | "deduction"; qty?: string }[];
}) {
  if (!d.period?.trim()) fail("period", "Periodo obligatorio");
  for (const v of [d.epsAmount, d.arlAmount, d.pensionAmount]) if (v != null && !(v >= 0)) fail("epsAmount", "Revisa los valores de los aportes");
  if (!Number.isFinite(d.grossAmount) || d.grossAmount <= 0) fail("grossAmount", "Devengado inválido");
  if (!Number.isFinite(d.deductions) || d.deductions < 0 || d.deductions > d.grossAmount) fail("deductions", "Deducciones inválidas");
  const emp = await employeeUserId(ctx, d.employeeId);
  const dup = await ctx.db.payslip.findFirst({ where: { employeeId: d.employeeId, period: d.period.trim() } });
  if (dup) fail("period", `${emp.name} ya tiene desprendible para ${d.period.trim()}`);
  // Un desprendible por colaborador y periodo: la base lo garantiza aunque lleguen dos envíos a la vez
  const p = await uniqueOr(ctx.db.payslip.create({
    data: {
      organizationId: ctx.orgId, employeeId: d.employeeId, period: d.period.trim(), grossAmount: d.grossAmount, deductions: d.deductions,
      netAmount: d.grossAmount - d.deductions, paymentDueDate: d.paymentDueDate ?? null, fileId: d.fileId || null,
      epsAmount: d.epsAmount ?? null, arlAmount: d.arlAmount ?? null, pensionAmount: d.pensionAmount ?? null,
      status: d.draft ? "DRAFT" : "PUBLISHED", publishedAt: d.draft ? null : new Date(), lines: d.lines ?? [],
    },
  }), "period", `${emp.name} ya tiene desprendible para ${d.period.trim()}`);
  if (d.fileId) await ctx.db.fileObject.update({ where: { id: d.fileId }, data: { entityType: "hr_payslip", entityId: p.id } });
  if (emp.userId && !d.draft) await notify(ctx, [emp.userId], { title: `Tu desprendible de nómina ${p.period} está disponible`, link: `/empleado/nomina/${p.id}` });
  return p;
}

/** Publica los borradores (de un periodo o los indicados): desde ahí los ve la persona y se le avisa. */
export async function publishPayslips(ctx: ExecContext, where: { period?: string; ids?: string[] }) {
  const drafts = await ctx.db.payslip.findMany({
    where: { status: "DRAFT", ...(where.ids ? { id: { in: where.ids } } : {}), ...(where.period ? { period: { startsWith: where.period } } : {}) },
    select: { id: true, period: true, employee: { select: { userId: true } } },
  });
  if (!drafts.length) return 0;
  const r = await ctx.db.payslip.updateMany({ where: { id: { in: drafts.map((p) => p.id) }, status: "DRAFT" }, data: { status: "PUBLISHED", publishedAt: new Date() } });
  for (const p of drafts) if (p.employee.userId) await notify(ctx, [p.employee.userId], { title: `Tu desprendible de nómina ${p.period} está disponible`, link: `/empleado/nomina/${p.id}` });
  await audit(ctx, "PayslipsPublished", "payslip", null, { count: r.count, period: where.period ?? null });
  return r.count;
}

/** Descarta borradores para volver a liquidar (los publicados no se borran). */
export async function discardDraftPayslips(ctx: ExecContext, period: string) {
  const r = await ctx.db.payslip.deleteMany({ where: { status: "DRAFT", isPaid: false, period: { startsWith: period } } });
  await audit(ctx, "PayslipDraftsDiscarded", "payslip", null, { count: r.count, period });
  return r.count;
}

// ───────────── Centro de solicitudes (tickets) ─────────────

export const TICKET_SLA_HOURS: Record<string, number> = { URGENTE: 12, ALTA: 24, MEDIA: 72, BAJA: 120 };
export const TICKET_SLA_LABELS: Record<string, string> = { URGENTE: "Medio día", ALTA: "1 día", MEDIA: "3 días", BAJA: "5 días" };
export const TICKET_LOCATIONS = ["Oficina", "Bodega", "Producción", "Planta", "Comercial", "Otro"];
export const dueDateFor = (priority: string, from = new Date()) => new Date(from.getTime() + (TICKET_SLA_HOURS[priority] ?? 72) * 3600_000);
export const isTicketOverdue = (t: { dueDate: Date | null; status: string }, now = new Date()) =>
  Boolean(t.dueDate && !["FINALIZADO", "CANCELADO"].includes(t.status) && t.dueDate.getTime() < now.getTime());

export type TicketFieldDef = { key: string; label: string; type: "text" | "select" | "boolean"; options?: string[]; required?: boolean };

export function parseFields(schema: unknown): TicketFieldDef[] {
  if (!Array.isArray(schema)) return [];
  return schema.filter((f): f is TicketFieldDef => Boolean(f) && typeof (f as TicketFieldDef).key === "string");
}

/** Normaliza campos dinámicos escritos como líneas "Etiqueta | tipo | opción1, opción2 | obligatorio". */
export function fieldsFromText(text: string): TicketFieldDef[] {
  return text.split("\n").map((l) => l.trim()).filter(Boolean).map((line) => {
    const [label, type = "text", options = "", req = ""] = line.split("|").map((s) => s.trim());
    const t = (["text", "select", "boolean"].includes(type) ? type : "text") as TicketFieldDef["type"];
    const key = label.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "");
    return { key, label, type: t, options: t === "select" ? options.split(",").map((o) => o.trim()).filter(Boolean) : undefined, required: /^(s[ií]|obligatorio|required|true)$/i.test(req) };
  }).filter((f) => f.key && f.label);
}
export const fieldsToText = (fields: TicketFieldDef[]) => fields.map((f) => [f.label, f.type, (f.options ?? []).join(", "), f.required ? "obligatorio" : ""].join(" | ").replace(/( \| )+$/, "")).join("\n");

/** El responsable debe pertenecer a alguno de los departamentos habilitados (o a cualquiera si no hay restricción). */
async function assigneeAllowed(ctx: ExecContext, allowedDepartmentIds: string[], userId: string) {
  const e = await ctx.db.employee.findFirst({ where: { userId, status: { not: "TERMINATED" } }, select: { departmentId: true } });
  if (allowedDepartmentIds.length === 0) return Boolean(e?.departmentId) || (await ctx.db.membership.count({ where: { userId, status: "ACTIVE" } })) > 0;
  return Boolean(e?.departmentId && allowedDepartmentIds.includes(e.departmentId));
}

/**
 * RRHH, el responsable o el solicitante. Los departamentos de la categoría son quienes pueden *usarla*:
 * pertenecer a uno no da acceso a las solicitudes de los compañeros.
 */
export async function canManageTicket(ctx: OrgContext, t: { employeeId: string; responsibleId: string | null; categoryId: string }) {
  if (ctx.can("hr.tickets.write")) return true;
  if (t.responsibleId && t.responsibleId === ctx.actorId) return true;
  const me = await myEmployee(ctx);
  return Boolean(me && t.employeeId === me.id);
}

/** Avisa sobre una solicitud a cada quien por la pantalla que sí puede abrir. */
async function notifyTicket(ctx: ExecContext, userIds: (string | null | undefined)[], id: string, msg: { title: string; body?: string }) {
  const to = [...new Set(userIds.filter((u): u is string => Boolean(u) && u !== ctx.actorId))];
  if (!to.length) return;
  const hr = new Set(await usersWithPermission(ctx, "hr.tickets.read"));
  const inHr = to.filter((u) => hr.has(u));
  if (inHr.length) await notify(ctx, inHr, { ...msg, link: `/hr/tickets/${id}` });
  const others = to.filter((u) => !hr.has(u));
  if (others.length) await notify(ctx, others, { ...msg, link: `/empleado/solicitudes/${id}` });
}

export async function createTicket(ctx: OrgContext, d: {
  categoryId: string; priority?: string; subject: string; description: string; location?: string | null;
  extraFields?: Record<string, string>; responsibleId?: string | null; fileIds?: string[];
}) {
  const me = await myEmployee(ctx);
  if (!me) fail("categoryId", "Necesitas una ficha de colaborador para crear solicitudes");
  if (!d.subject?.trim()) fail("subject", "Asunto obligatorio");
  if (!d.description?.trim()) fail("description", "Descripción obligatoria");
  const cat = await ctx.db.hrRequestCategory.findFirst({ where: { id: d.categoryId, active: true } });
  if (!cat) fail("categoryId", "Categoría no disponible");
  if (!ctx.can("hr.tickets.write") && cat!.allowedDepartmentIds.length > 0 && !(me!.departmentId && cat!.allowedDepartmentIds.includes(me!.departmentId))) {
    fail("categoryId", "Tu departamento no tiene acceso a esta categoría");
  }
  const fields = parseFields(cat!.fieldsSchema);
  const extra: Record<string, string> = {};
  for (const f of fields) {
    const v = d.extraFields?.[f.key]?.trim() ?? "";
    if (f.required && !v) fail(f.key, `El campo "${f.label}" es obligatorio`);
    if (f.type === "select" && v && f.options && !f.options.includes(v)) fail(f.key, `Valor inválido para "${f.label}"`);
    if (v) extra[f.key] = v;
  }
  const priority = TICKET_SLA_HOURS[d.priority ?? ""] ? d.priority! : "MEDIA";
  let responsibleId = cat!.defaultResponsibleId;
  if (d.responsibleId) {
    if (!(await assigneeAllowed(ctx, cat!.allowedDepartmentIds, d.responsibleId))) fail("responsibleId", "El responsable no pertenece a los departamentos de esta categoría");
    responsibleId = d.responsibleId;
  }
  const code = await nextNumber(ctx.db, ctx.orgId, "TK", 6);
  const t = await ctx.db.hrTicket.create({
    data: {
      organizationId: ctx.orgId, code, employeeId: me!.id, categoryId: cat!.id, priority, subject: d.subject.trim(), description: d.description.trim(),
      location: d.location?.trim() || null, extraFields: extra, responsibleId, dueDate: dueDateFor(priority),
    },
  });
  for (const fid of d.fileIds ?? []) await ctx.db.fileObject.update({ where: { id: fid }, data: { entityType: "hr_ticket", entityId: t.id } });
  await ctx.db.hrTicketEvent.create({ data: { organizationId: ctx.orgId, ticketId: t.id, actorId: ctx.actorId, type: "CREATED", toValue: code } });
  await notifyTicket(ctx, [...(await usersWithPermission(ctx, "hr.tickets.write")), responsibleId], t.id, { title: `Solicitud ${code}: ${t.subject}`, body: `${cat!.name} · ${me!.name}` });
  await emitEvent(ctx, "HrTicketCreated", "hr_ticket", t.id, { code, category: cat!.name, priority });
  return t;
}

export async function updateTicket(ctx: OrgContext, id: string, d: { status?: string; priority?: string; responsibleId?: string | null; subject?: string; description?: string }) {
  const t = await ctx.db.hrTicket.findFirst({ where: { id }, include: { employee: true, category: true } });
  if (!t) fail("id", "Solicitud no encontrada");
  const privileged = ctx.can("hr.tickets.write");
  const manage = await canManageTicket(ctx, t!);
  const isOwner = t!.employee.userId === ctx.actorId;
  if (!manage) fail("id", "No autorizado");
  if (!privileged && (d.priority !== undefined || d.responsibleId !== undefined)) fail("priority", "Solo talento humano puede cambiar prioridad o responsable");
  if (!privileged && isOwner && t!.responsibleId !== ctx.actorId) {
    // El solicitante solo puede cancelar o editar mientras esté pendiente
    if (d.status && d.status !== "CANCELADO") fail("status", "Solo puedes cancelar tu solicitud");
    if (t!.status !== "PENDIENTE") fail("status", "Solo puedes modificar una solicitud pendiente");
  }
  if (d.subject !== undefined && !d.subject.trim()) fail("subject", "El asunto no puede quedar vacío");
  if (d.description !== undefined && !d.description.trim()) fail("description", "La descripción no puede quedar vacía");
  if (d.status && !["PENDIENTE", "EN_PROCESO", "ESPERANDO_RESPUESTA", "FINALIZADO", "CANCELADO"].includes(d.status)) fail("status", "Estado inválido");
  if (d.priority && !TICKET_SLA_HOURS[d.priority]) fail("priority", "Prioridad inválida");
  if (d.responsibleId && d.responsibleId !== t!.responsibleId && !(await assigneeAllowed(ctx, t!.category.allowedDepartmentIds, d.responsibleId))) fail("responsibleId", "El responsable no pertenece a los departamentos de esta categoría");

  const u = await ctx.db.hrTicket.update({
    where: { id },
    data: {
      status: d.status, priority: d.priority,
      dueDate: d.priority && d.priority !== t!.priority ? dueDateFor(d.priority, t!.createdAt) : undefined,
      responsibleId: d.responsibleId !== undefined ? d.responsibleId || null : undefined,
      subject: d.subject?.trim(), description: d.description?.trim(),
      resolvedAt: d.status === "FINALIZADO" ? new Date() : d.status ? null : undefined,
    },
  });
  const ev = (type: string, field: string, fromValue: string | null, toValue: string | null) =>
    ctx.db.hrTicketEvent.create({ data: { organizationId: ctx.orgId, ticketId: id, actorId: ctx.actorId, type, field, fromValue, toValue } });
  if (d.status && d.status !== t!.status) await ev("STATUS", "status", t!.status, d.status);
  if (d.priority && d.priority !== t!.priority) await ev("PRIORITY", "priority", t!.priority, d.priority);
  if (d.responsibleId !== undefined && (d.responsibleId || null) !== t!.responsibleId) {
    const names = await prisma.user.findMany({ where: { id: { in: [t!.responsibleId, d.responsibleId].filter(Boolean) as string[] } }, select: { id: true, name: true } });
    const n = (uid: string | null) => names.find((x) => x.id === uid)?.name ?? "Sin asignar";
    await ev("RESPONSIBLE", "responsible", n(t!.responsibleId), n(d.responsibleId || null));
    if (d.responsibleId) await notifyTicket(ctx, [d.responsibleId], id, { title: `Te asignaron la solicitud ${t!.code}`, body: t!.subject });
  }
  if (d.subject !== undefined && d.subject.trim() !== t!.subject) await ev("EDITED", "subject", t!.subject, d.subject.trim());
  if (d.description !== undefined && d.description.trim() !== t!.description) await ev("EDITED", "description", null, null);
  if (d.status && d.status !== t!.status && t!.employee.userId && t!.employee.userId !== ctx.actorId) {
    await notify(ctx, [t!.employee.userId], { title: `Tu solicitud ${t!.code} cambió de estado`, body: d.status.replace(/_/g, " ").toLowerCase(), link: `/empleado/solicitudes/${id}` });
  }
  return u;
}

export async function commentTicket(ctx: OrgContext, id: string, message: string, fileIds: string[] = []) {
  const t = await ctx.db.hrTicket.findFirst({ where: { id }, include: { employee: true } });
  if (!t || !(await canManageTicket(ctx, t))) fail("id", "No autorizado");
  if (!message.trim() && fileIds.length === 0) fail("message", "Escribe un comentario o adjunta un archivo");
  if (message.trim()) {
    await ctx.db.hrTicketComment.create({ data: { organizationId: ctx.orgId, ticketId: id, userId: ctx.actorId!, message: message.trim() } });
    await ctx.db.hrTicketEvent.create({ data: { organizationId: ctx.orgId, ticketId: id, actorId: ctx.actorId, type: "COMMENT" } });
  }
  for (const fid of fileIds) {
    const f = await ctx.db.fileObject.update({ where: { id: fid }, data: { entityType: "hr_ticket", entityId: id } });
    await ctx.db.hrTicketEvent.create({ data: { organizationId: ctx.orgId, ticketId: id, actorId: ctx.actorId, type: "ATTACHMENT", toValue: f.name } });
  }
  await notifyTicket(ctx, [t!.employee.userId, t!.responsibleId], id, { title: `Nuevo comentario en ${t!.code}`, body: message.slice(0, 140) || "Archivo adjunto" });
}

// ───────────── Archivos de RRHH: quién puede abrirlos ─────────────

/** Regla de acceso a adjuntos de RRHH (soportes, documentos, desprendibles, tickets, hojas de vida). */
export async function canReadHrFile(ctx: OrgContext, f: { entityType: string | null; entityId: string | null; uploadedById: string | null }) {
  if (f.uploadedById && f.uploadedById === ctx.actorId) return true;
  if (!f.entityId) return false;
  const me = await myEmployee(ctx);
  const mine = (employeeId: string) => Boolean(me && me.id === employeeId);
  switch (f.entityType) {
    case "hr_time_off": {
      const t = await ctx.db.timeOffRequest.findFirst({ where: { id: f.entityId } });
      return Boolean(t && (ctx.can("hr.timeoff.read") || mine(t.employeeId) || (await isManagerOf(ctx, t.employeeId))));
    }
    case "hr_payslip": {
      const p = await ctx.db.payslip.findFirst({ where: { id: f.entityId } });
      // El borrador lo ve solo Talento humano
      return Boolean(p && (ctx.can("hr.payroll.read") || (p.status === "PUBLISHED" && mine(p.employeeId))));
    }
    case "hr_document": {
      const d = await ctx.db.employeeDocument.findFirst({ where: { id: f.entityId } });
      return Boolean(d && (ctx.can("hr.employees.read") || mine(d.employeeId)));
    }
    case "hr_ticket": {
      const t = await ctx.db.hrTicket.findFirst({ where: { id: f.entityId } });
      return Boolean(t && (ctx.can("hr.tickets.read") || (await canManageTicket(ctx, t))));
    }
    case "hr_candidate": return ctx.can("hr.recruiting.read");
    // Soporte de una falta (Asistencia): Talento Humano, la persona y su jefe
    case "hr_attendance": {
      const c = await ctx.db.attendanceCase.findFirst({ where: { id: f.entityId } });
      return Boolean(c && (ctx.can("attendance.decide") || mine(c.employeeId) || (await isManagerOf(ctx, c.employeeId))));
    }
    default: return false;
  }
}

// ───────────── Noticias de la empresa ─────────────

/**
 * Avisa a los colaboradores de una noticia una sola vez (reclama `notifiedAt` para que dos procesos no avisen doble).
 * Las programadas a futuro no avisan todavía: lo hace `publishScheduledAnnouncements` el día de su fecha.
 */
export async function announceIfDue(ctx: ExecContext, announcementId: string) {
  const a = await ctx.db.hrAnnouncement.findFirst({ where: { id: announcementId } });
  if (!a || !a.isActive || a.notifiedAt || (a.scheduledAt && a.scheduledAt > today())) return false;
  const claimed = await ctx.db.hrAnnouncement.updateMany({ where: { id: a.id, notifiedAt: null }, data: { notifiedAt: new Date() } });
  if (!claimed.count) return false;
  const people = await ctx.db.employee.findMany({ where: { status: { not: "TERMINATED" }, userId: { not: null } }, select: { userId: true } });
  await notify(ctx, people.map((p) => p.userId!).filter((u) => u !== ctx.actorId), { title: a.title, body: a.isImportant ? "Noticia importante" : "Nueva noticia de la empresa", link: "/empleado/noticias" });
  return true;
}

/** Tarea diaria: publica (avisa) las noticias programadas cuya fecha ya llegó, en todas las empresas. */
export async function publishScheduledAnnouncements() {
  const due = await prisma.hrAnnouncement.findMany({ where: { isActive: true, notifiedAt: null, scheduledAt: { lte: today() } }, select: { id: true, organizationId: true }, take: 500 });
  let sent = 0;
  for (const a of due) {
    const ctx: ExecContext = { orgId: a.organizationId, db: tenantDb(a.organizationId), actorId: null };
    if (await announceIfDue(ctx, a.id)) sent++;
  }
  return sent;
}
