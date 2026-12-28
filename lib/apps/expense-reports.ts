/**
 * Finanzas: anticipos a colaboradores, legalización de gastos y caja menor.
 *
 * Anticipos (EmployeeAdvance): se piden (portal o Finanzas) → aprobación → se giran desde un banco o caja:
 *   Dr 1330/133015 anticipos a trabajadores (tercero: colaborador) · Cr banco/caja.          [employee_advance]
 *
 * Legalización (ExpenseReport): el colaborador agrupa sus gastos (con soporte si superan el tope) → aprobación.
 * Al aprobar, en una transacción:
 *   - cada gasto se vuelve un FinExpense (Finanzas y presupuesto lo ven, sin IVA), a crédito (paid=false) y con
 *     su propio asiento con llave fin_expense/<id>: Dr gasto · Dr IVA descontable · Cr 2335 (tercero: colaborador).
 *     Como el asiento ya existe, la sincronización de Contabilidad no lo vuelve a contabilizar; y si alguien lo
 *     corrige desde Finanzas, se recontabiliza igual (a crédito → 2335).                       [fin_expense]
 *   - si hay anticipo, se cruza: Dr 2335 · Cr 1330 por lo que cubra el anticipo.              [expense_report]
 *   - saldo > 0 (gastó más): la empresa le debe → se paga por banco (Dr 2335 · Cr banco) o se marca «con la nómina».
 *   - saldo < 0 (gastó menos): el colaborador devuelve → Dr banco · Cr 1330.                 [expense_report_payment / _refund]
 *
 * Caja menor (PettyCashFund, fondo fijo): se constituye con un traslado Dr caja menor · Cr banco [petty_cash_fund].
 * Los vales (PettyCashVoucher) bajan el disponible sin contabilizarse; el reembolso (aprobado) vuelve cada vale un
 * FinExpense pagado desde la caja menor (Dr gasto · Dr IVA · Cr caja menor) y repone el fondo desde el banco
 * (Dr caja menor · Cr banco) [petty_cash_replenishment]. El arqueo registra faltantes (Dr 5195 · Cr caja menor) o
 * sobrantes (Dr caja menor · Cr 4295) [petty_cash_count]; el siguiente reembolso los repone o los descuenta.
 */
import { parseDateKey } from "@/lib/core/parse";
import type { ExecContext, OrgContext } from "@/lib/core/context";
import { nextNumber, type TenantDb } from "@/lib/core/db";
import { prisma } from "@/lib/core/prisma";
import { emitEvent } from "@/lib/core/events";
import { addActivity, approversOf, notify } from "@/lib/core/notify";
import { createApprovalRow, announceApproval, decideApproval } from "@/lib/core/approvals";
import { assertFile, saveFile } from "@/lib/core/files";
import { ensureAccounting, loadSetup, postEntry, round2, type AccountingSetup, type EntryLineInput } from "./accounting";
import { CATEGORY_LABEL, dayDate, ivaIncluded, localDay, MANUAL_CATEGORIES, money } from "./finance";
import { ValidationError } from "./crm";

/* ─────────────────────────────── Constantes ─────────────────────────────── */

/** Rol que decide anticipos, legalizaciones y reembolsos (quien tiene «decide todas» también puede). */
export const APPROVER_ROLE = "FINANCE";
export const ATT_LINE = "att:expense_report_line";
export const ATT_VOUCHER = "att:petty_cash_voucher";
/** Alerta de caja menor: disponible por debajo de este porcentaje del fondo. */
export const LOW_FUND_PCT = 0.2;

export const ADVANCE_STATUS: Record<string, { label: string; tone: "slate" | "amber" | "emerald" | "rose" | "violet" | "sky" }> = {
  requested: { label: "Por aprobar", tone: "amber" },
  approved: { label: "Aprobado · por girar", tone: "sky" },
  rejected: { label: "Rechazado", tone: "rose" },
  paid: { label: "Girado · por legalizar", tone: "violet" },
  settled: { label: "Legalizado", tone: "emerald" },
  canceled: { label: "Anulado", tone: "slate" },
};
export const REPORT_STATUS: Record<string, { label: string; tone: "slate" | "amber" | "emerald" | "rose" | "violet" | "sky" }> = {
  draft: { label: "Borrador", tone: "slate" },
  submitted: { label: "Por aprobar", tone: "amber" },
  rejected: { label: "Rechazada", tone: "rose" },
  approved: { label: "Aprobada · saldo por cruzar", tone: "violet" },
  legalized: { label: "Legalizada", tone: "emerald" },
};
export const VOUCHER_STATUS: Record<string, { label: string; tone: "slate" | "amber" | "emerald" | "rose" | "violet" | "sky" }> = {
  pending: { label: "En caja", tone: "amber" },
  requested: { label: "En reembolso", tone: "sky" },
  reimbursed: { label: "Reembolsado", tone: "emerald" },
  void: { label: "Anulado", tone: "slate" },
};
export const REPL_STATUS: Record<string, { label: string; tone: "slate" | "amber" | "emerald" | "rose" | "violet" | "sky" }> = {
  submitted: { label: "Por aprobar", tone: "amber" },
  approved: { label: "Aprobado · fondo repuesto", tone: "emerald" },
  rejected: { label: "Rechazado", tone: "rose" },
};

/**
 * Categoría de gasto → cuenta, igual que la contabilización de gastos de Finanzas (EXPENSE_ACCOUNT de
 * lib/apps/accounting.ts, que no se exporta). Si cambia allá, cambia aquí.
 */
const EXPENSE_ACCOUNT: Record<string, string> = {
  payroll: "5105", contractors: "5135", training: "5105", purchases: "6205", fleet: "5145", rent: "5120",
  utilities: "5135", internet: "5135", software: "5195", equipment: "5195", maintenance: "5145", supplies: "5195",
  marketing: "523560", travel: "5155", professional: "5110", taxes: "5405", banking: "5305", insurance: "5130", other: "5195",
};
const SHORTAGE_ACCOUNT = "5195";
const SURPLUS_ACCOUNT = "4295";

const n = (v: unknown) => Number(v ?? 0);
const s = (v: unknown, max = 500) => String(v ?? "").trim().slice(0, max);
const blank = (v: unknown) => v == null || String(v).trim() === "";
const MANUAL_IDS = new Set<string>(MANUAL_CATEGORIES.map((c) => c.id));

function ymd(v: unknown, field: string) {
  const x = String(v ?? "");
  if (parseDateKey(x) !== x) throw new ValidationError({ [field]: "Fecha inválida" });
  return dayDate(x);
}
function positive(v: unknown, field = "amount") {
  const x = money(v, field);
  if (!(x > 0)) throw new ValidationError({ [field]: "El valor debe ser mayor que cero" });
  return x;
}
async function lock(t: { $queryRawUnsafe: (q: string, ...v: unknown[]) => Promise<unknown> }, key: string) {
  await t.$queryRawUnsafe(`SELECT pg_advisory_xact_lock(hashtext($1))::text`, key);
}
/** Ejecuta en una transacción con el cliente con alcance de empresa. */
function inTx<T>(ctx: ExecContext, fn: (tx: TenantDb) => Promise<T>) {
  return ctx.db.$transaction((t) => fn(t as unknown as TenantDb), { timeout: 30_000 });
}

/* ─────────────────────────────── Configuración ─────────────────────────────── */

type Settings = { receiptMin: number };
/** Tope desde el cual un gasto exige soporte (0 = siempre). Vive en Organization.settings.expenseReports. */
export async function expenseSettings(ctx: ExecContext): Promise<Settings> {
  const org = await prisma.organization.findUnique({ where: { id: ctx.orgId }, select: { settings: true } });
  const cfg = ((org?.settings ?? {}) as Record<string, unknown>).expenseReports as Partial<Settings> | undefined;
  return { receiptMin: Math.max(0, n(cfg?.receiptMin)) };
}
export async function saveExpenseSettings(ctx: ExecContext, d: { receiptMin: unknown }) {
  const receiptMin = blank(d.receiptMin) ? 0 : money(d.receiptMin, "receiptMin");
  const org = await prisma.organization.findUniqueOrThrow({ where: { id: ctx.orgId }, select: { settings: true } });
  const settings = { ...((org.settings ?? {}) as object), expenseReports: { receiptMin } };
  await prisma.organization.update({ where: { id: ctx.orgId }, data: { settings } });
  return { receiptMin };
}
/** Con tope 0 todo gasto pide soporte. */
const needsReceipt = (amount: number, cfg: Settings) => amount > cfg.receiptMin;

/* ─────────────────────────────── Contabilidad ─────────────────────────────── */

/** Fecha contable: la del documento, o el primer día abierto si su periodo está cerrado. */
function postingDate(setup: AccountingSetup, d: Date) {
  if (setup.lockDate && d.getTime() <= setup.lockDate.getTime()) return new Date(setup.lockDate.getTime() + 86_400_000);
  return d;
}
/** Un movimiento de plata (giro, pago, devolución) en una fecha cerrada no se registra: ya está en la contabilidad cerrada. */
function assertOpen(setup: AccountingSetup, d: Date, field: string) {
  if (setup.lockDate && d.getTime() <= setup.lockDate.getTime()) {
    throw new ValidationError({ [field]: `El periodo contable está cerrado hasta el ${setup.lockDate.toISOString().slice(0, 10)}: usa una fecha posterior` });
  }
}

async function accountByCode(tx: TenantDb, code: string) {
  return (await tx.account.findFirst({ where: { code, active: true }, select: { id: true } }))?.id ?? null;
}
/** Cuenta de anticipos a trabajadores: 133015 si existe; si no, 1330 (sin subcuentas); si no, se crea la 133015. */
async function advanceAccount(tx: TenantDb, orgId: string) {
  const sub = await accountByCode(tx, "133015");
  if (sub) return sub;
  const parent = await accountByCode(tx, "1330");
  const children = await tx.account.count({ where: { code: { startsWith: "1330", not: "1330" } } });
  if (parent && children === 0) return parent;
  const existing = await tx.account.findFirst({ where: { code: "133015" }, select: { id: true, active: true } });
  if (existing) throw new ValidationError({ account: "La cuenta 133015 Anticipos a trabajadores está inactiva: actívala en Contabilidad" });
  return (await tx.account.create({ data: { organizationId: orgId, code: "133015", name: "Anticipos a trabajadores", type: "ASSET", reconcile: true }, select: { id: true } })).id;
}
/** Cuenta de gasto de una categoría (misma regla que los gastos de Finanzas). */
async function expenseAccount(tx: TenantDb, category: string) {
  const code = EXPENSE_ACCOUNT[category] ?? "5195";
  if (category === "taxes") {
    const own = await accountByCode(tx, code);
    if (own) return own;
    const g54 = await tx.account.findFirst({ where: { code: { startsWith: "54" }, active: true }, orderBy: { code: "asc" }, select: { id: true } });
    const id = g54?.id ?? (await accountByCode(tx, "5115")) ?? (await accountByCode(tx, "5195"));
    if (id) return id;
  } else {
    const id = (await accountByCode(tx, code)) ?? (await accountByCode(tx, "5195"));
    if (id) return id;
  }
  throw new ValidationError({ category: `Falta la cuenta de gasto ${code} en el plan de cuentas` });
}
/** Diario de banco o caja activo (vacío = el banco por defecto) y su cuenta contable. */
async function moneyJournal(tx: TenantDb, setup: AccountingSetup, id: unknown, field = "journalId") {
  const jid = s(id, 60);
  const j = jid
    ? await tx.journal.findFirst({ where: { id: jid, type: { in: ["BANK", "CASH"] }, active: true }, select: { id: true, type: true, name: true } })
    : await tx.journal.findFirst({ where: { type: "BANK", active: true }, orderBy: [{ code: "asc" }, { id: "asc" }], select: { id: true, type: true, name: true } });
  if (!j) throw new ValidationError({ [field]: jid ? "Elige un banco o caja activo" : "No hay un banco activo: créalo en Contabilidad → Diarios" });
  return { ...j, accountId: await journalAccount(tx, setup, j) };
}
async function journalAccount(tx: TenantDb, setup: AccountingSetup, j: { id: string; type: string }) {
  const code = setup.journalAccounts[j.id];
  const mapped = code ? await accountByCode(tx, code) : null;
  return mapped ?? (j.type === "CASH" ? setup.roles.cash.id : setup.roles.bank.id);
}

type Party = { partnerName: string; partnerNit: string };
const employeeParty = (e: { name: string; documentNumber: string | null }): Party => ({ partnerName: e.name, partnerNit: e.documentNumber ?? "" });

type ExpenseLike = { spentOn: Date; category: string; supplierId: string | null; vendor: string; vendorNit: string; description: string; amount: unknown; taxAmount: unknown };

/** Crea el FinExpense de un gasto ya aprobado y su asiento (llave fin_expense/<id>, así la sincronización no lo repite). */
async function bookExpense(ctx: ExecContext, tx: TenantDb, setup: AccountingSetup, x: ExpenseLike, o: {
  description: string; paid: boolean; journalId: string | null; creditAccount: string; creditParty: Party; reference: string;
}) {
  const amount = round2(n(x.amount)), tax = round2(n(x.taxAmount));
  const sup = x.supplierId ? await tx.supplier.findUnique({ where: { id: x.supplierId }, select: { id: true, name: true, taxId: true } }) : null;
  const e = await tx.finExpense.create({
    data: {
      organizationId: ctx.orgId, spentOn: x.spentOn, category: x.category, vendor: (sup?.name ?? x.vendor).slice(0, 200), description: o.description.slice(0, 500),
      amount, taxAmount: tax, paid: o.paid, journalId: o.journalId, supplierId: sup?.id ?? null, createdById: ctx.actorId,
    },
  });
  const vendor: Party = { partnerName: sup?.name ?? x.vendor, partnerNit: sup?.taxId ?? x.vendorNit };
  const lines: EntryLineInput[] = [
    { accountId: await expenseAccount(tx, x.category), debit: round2(amount - tax), ...vendor, description: x.description },
    { accountId: setup.roles.taxIn.id, debit: tax, ...vendor, description: x.description },
    { accountId: o.creditAccount, credit: amount, ...o.creditParty, description: x.description },
  ];
  await postEntry(ctx, {
    date: postingDate(setup, x.spentOn), journalId: o.journalId, reference: o.reference.slice(0, 200), memo: o.description.slice(0, 500),
    sourceType: "fin_expense", sourceId: e.id, lines,
  }, { db: tx, setup });
  return e;
}

/* ─────────────────────────────── Datos comunes ─────────────────────────────── */

async function employeeOf(db: TenantDb, id: unknown, field = "employeeId") {
  const e = await db.employee.findUnique({ where: { id: s(id, 60) }, select: { id: true, name: true, documentNumber: true, userId: true, status: true } });
  if (!e) throw new ValidationError({ [field]: "Colaborador no encontrado" });
  return e;
}

export type LineInput = {
  spentOn: string; category: string; amount: unknown; taxAmount?: unknown; taxRate?: unknown;
  supplierId?: string; vendor?: string; vendorNit?: string; description?: string;
};
async function lineData(db: TenantDb, d: LineInput) {
  const amount = positive(d.amount);
  let taxAmount = 0;
  if (!blank(d.taxRate)) {
    const rate = Number(d.taxRate);
    if (![0, 5, 19].includes(rate)) throw new ValidationError({ taxRate: "Tarifa de IVA inválida (19 %, 5 % o 0 %)" });
    taxAmount = ivaIncluded(amount, rate);
  } else if (!blank(d.taxAmount)) taxAmount = money(d.taxAmount, "taxAmount");
  if (taxAmount > 0 && taxAmount >= amount) throw new ValidationError({ taxAmount: "El IVA debe ser menor que el valor total (el valor incluye el IVA)" });
  const category = s(d.category, 40);
  if (!MANUAL_IDS.has(category)) throw new ValidationError({ category: "Categoría inválida" });
  let vendor = s(d.vendor, 200), vendorNit = s(d.vendorNit, 30), supplierId: string | null = null;
  if (!blank(d.supplierId)) {
    const sup = await db.supplier.findUnique({ where: { id: s(d.supplierId, 60) }, select: { id: true, name: true, taxId: true } });
    if (!sup) throw new ValidationError({ supplierId: "Proveedor no encontrado" });
    supplierId = sup.id; vendor = sup.name.slice(0, 200); vendorNit = sup.taxId ?? "";
  }
  if (!vendor) throw new ValidationError({ vendor: "Escribe a quién le pagaste (o elige un proveedor registrado)" });
  const spentOn = ymd(d.spentOn, "spentOn");
  if (spentOn.getTime() > dayDate(localDay()).getTime()) throw new ValidationError({ spentOn: "La fecha del gasto no puede ser futura" });
  return { spentOn, category, amount, taxAmount, supplierId, vendor, vendorNit, description: s(d.description) };
}

/** Quién pide la aprobación: el colaborador si tiene usuario y él la envió; si no, quien la envía. */
async function askApproval(ctx: ExecContext, a: { entityType: string; entityId: string; reason: string }) {
  const approval = await createApprovalRow(ctx, { ...a, requiredRoleKey: APPROVER_ROLE, onApproveState: "approved", onRejectState: "rejected" });
  await announceApproval(ctx, approval.id);
  return approval;
}
async function cancelPendingApprovals(db: TenantDb, entityType: string, entityId: string, why: string) {
  await db.approval.updateMany({ where: { entityType, entityId, status: "PENDING" }, data: { status: "CANCELED", decidedAt: new Date(), comment: why } });
}

/* ─────────────────────────────── Anticipos ─────────────────────────────── */

export async function requestAdvance(ctx: ExecContext, d: { employeeId: string; amount: unknown; purpose: string; requestedOn?: string }) {
  const emp = await employeeOf(ctx.db, d.employeeId);
  const purpose = s(d.purpose);
  if (!purpose) throw new ValidationError({ purpose: "Escribe para qué es el anticipo" });
  const amount = positive(d.amount);
  const requestedOn = d.requestedOn ? ymd(d.requestedOn, "requestedOn") : dayDate(localDay());
  const a = await inTx(ctx, async (tx) => {
    const number = await nextNumber(tx, ctx.orgId, "ANT");
    return tx.employeeAdvance.create({ data: { organizationId: ctx.orgId, number, employeeId: emp.id, purpose, amount, requestedOn, createdById: ctx.actorId } });
  });
  await askApproval(ctx, { entityType: "employee_advance", entityId: a.id, reason: `Anticipo ${a.number} para ${emp.name} por $${amount.toLocaleString("es-CO")}: ${purpose}`.slice(0, 500) });
  await emitEvent(ctx, "EmployeeAdvanceRequested", "employee_advance", a.id, { amount, employeeId: emp.id });
  return a;
}

/** Giro del anticipo aprobado: Dr anticipos a trabajadores · Cr banco/caja. */
export async function payAdvance(ctx: ExecContext, id: string, d: { journalId?: string; paidOn?: string }) {
  await ensureAccounting(ctx);
  const paid = await inTx(ctx, async (tx) => {
    await lock(tx, `employee-advance:${id}`);
    const a = await tx.employeeAdvance.findUnique({ where: { id } });
    if (!a) throw new ValidationError({ id: "El anticipo ya no existe" });
    if (a.status !== "approved") throw new ValidationError({ id: a.status === "requested" ? "El anticipo aún no está aprobado" : "Este anticipo ya no está por girar" });
    const setup = await loadSetup(ctx, tx);
    const paidOn = d.paidOn ? ymd(d.paidOn, "paidOn") : dayDate(localDay());
    assertOpen(setup, paidOn, "paidOn");
    const j = await moneyJournal(tx, setup, d.journalId);
    const emp = await employeeOf(tx, a.employeeId);
    const p = employeeParty(emp);
    await postEntry(ctx, {
      date: paidOn, journalId: j.id, reference: a.number, memo: `Anticipo ${a.number} a ${emp.name}: ${a.purpose}`.slice(0, 500),
      sourceType: "employee_advance", sourceId: a.id,
      lines: [{ accountId: await advanceAccount(tx, ctx.orgId), debit: n(a.amount), ...p }, { accountId: j.accountId, credit: n(a.amount), ...p }],
    }, { db: tx, setup });
    return tx.employeeAdvance.update({ where: { id }, data: { status: "paid", journalId: j.id, paidOn } });
  });
  await addActivity(ctx, "employee_advance", id, `Anticipo girado por $${n(paid.amount).toLocaleString("es-CO")}`);
  await emitEvent(ctx, "EmployeeAdvancePaid", "employee_advance", id, { amount: n(paid.amount) });
  return paid;
}

/** Anula un anticipo que aún no se ha girado (`employeeId`: solo si es de esa persona, desde el portal). */
export async function cancelAdvance(ctx: ExecContext, id: string, opts: { employeeId?: string } = {}) {
  await inTx(ctx, async (tx) => {
    await lock(tx, `employee-advance:${id}`);
    const r = await tx.employeeAdvance.updateMany({ where: { id, status: { in: ["requested", "approved"] }, ...(opts.employeeId ? { employeeId: opts.employeeId } : {}) }, data: { status: "canceled" } });
    if (r.count !== 1) throw new ValidationError({ id: "Solo se anula un anticipo que aún no se ha girado" });
    await cancelPendingApprovals(tx, "employee_advance", id, "Anulada: el anticipo se anuló");
  });
  await addActivity(ctx, "employee_advance", id, "Anticipo anulado");
}

/**
 * Saldo abierto de cada anticipo: lo girado − lo que cubrieron las legalizaciones aprobadas − lo que el colaborador
 * devolvió por banco. Lo pendiente de «descontar con la nómina» sigue abierto (sigue en la 1330).
 */
export async function advanceBalances(db: TenantDb, advanceIds: string[]) {
  const out = new Map<string, number>();
  if (!advanceIds.length) return out;
  const [advances, reports] = await Promise.all([
    db.employeeAdvance.findMany({ where: { id: { in: advanceIds } }, select: { id: true, amount: true, status: true } }),
    db.expenseReport.findMany({ where: { advanceId: { in: advanceIds }, status: { in: ["approved", "legalized"] } }, select: { advanceId: true, advanceApplied: true, balance: true, settlement: true } }),
  ]);
  for (const a of advances) {
    if (a.status !== "paid" && a.status !== "settled") { out.set(a.id, 0); continue; }
    const mine = reports.filter((r) => r.advanceId === a.id);
    const applied = mine.reduce((t, r) => t + n(r.advanceApplied), 0);
    const refunded = mine.filter((r) => n(r.balance) < 0 && r.settlement === "bank").reduce((t, r) => t - n(r.balance), 0);
    out.set(a.id, round2(n(a.amount) - applied - refunded));
  }
  return out;
}

/** Lo que el colaborador todavía tiene de un anticipo, sin contar lo que ya se le va a descontar por nómina. */
async function advanceOpen(db: TenantDb, advanceId: string) {
  const byPayroll = await db.expenseReport.aggregate({ where: { advanceId, status: "legalized", settlement: "payroll", balance: { lt: 0 } }, _sum: { balance: true } });
  return Math.max(0, round2(((await advanceBalances(db, [advanceId])).get(advanceId) ?? 0) + n(byPayroll._sum.balance)));
}

/* ─────────────────────────────── Legalizaciones ─────────────────────────────── */

type Owner = { employeeId?: string };
const editable = (status: string) => status === "draft" || status === "rejected";

async function advanceFor(db: TenantDb, advanceId: unknown, employeeId: string) {
  if (blank(advanceId)) return null;
  const a = await db.employeeAdvance.findUnique({ where: { id: s(advanceId, 60) }, select: { id: true, employeeId: true, status: true } });
  if (!a || a.employeeId !== employeeId) throw new ValidationError({ advanceId: "Anticipo no encontrado para este colaborador" });
  if (a.status !== "paid") throw new ValidationError({ advanceId: "Solo se legaliza contra un anticipo girado y abierto" });
  return a.id;
}

export async function createReport(ctx: ExecContext, d: { employeeId: string; title: string; advanceId?: string }) {
  const emp = await employeeOf(ctx.db, d.employeeId);
  const title = s(d.title, 200);
  if (!title) throw new ValidationError({ title: "Ponle un nombre a la legalización (ej. Viaje a Medellín)" });
  const advanceId = await advanceFor(ctx.db, d.advanceId, emp.id);
  return inTx(ctx, async (tx) => {
    const number = await nextNumber(tx, ctx.orgId, "LEG");
    return tx.expenseReport.create({ data: { organizationId: ctx.orgId, number, employeeId: emp.id, title, advanceId, createdById: ctx.actorId } });
  });
}

async function editableReport(tx: TenantDb, id: string, owner: Owner) {
  await lock(tx, `expense-report:${id}`);
  const r = await tx.expenseReport.findUnique({ where: { id } });
  if (!r || (owner.employeeId && r.employeeId !== owner.employeeId)) throw new ValidationError({ id: "Legalización no encontrada" });
  if (!editable(r.status)) throw new ValidationError({ id: "Esta legalización ya se envió: solo se cambia en borrador o si la rechazaron" });
  return r;
}
async function recomputeReport(tx: TenantDb, id: string) {
  const lines = await tx.expenseReportLine.findMany({ where: { reportId: id }, select: { amount: true, taxAmount: true } });
  await tx.expenseReport.update({ where: { id }, data: {
    total: round2(lines.reduce((t, l) => t + n(l.amount), 0)), taxTotal: round2(lines.reduce((t, l) => t + n(l.taxAmount), 0)),
  } });
}

export async function updateReport(ctx: ExecContext, id: string, d: { title: string; advanceId?: string }, owner: Owner = {}) {
  const title = s(d.title, 200);
  if (!title) throw new ValidationError({ title: "Ponle un nombre a la legalización" });
  return inTx(ctx, async (tx) => {
    const r = await editableReport(tx, id, owner);
    return tx.expenseReport.update({ where: { id }, data: { title, advanceId: await advanceFor(tx, d.advanceId, r.employeeId), status: "draft" } });
  });
}

/** Agrega un gasto (y su soporte, si viene). Una legalización rechazada vuelve a borrador al corregirla. */
export async function addReportLine(ctx: ExecContext, reportId: string, d: LineInput, file?: File | null, owner: Owner = {}) {
  const data = await lineData(ctx.db, d);
  if (file) assertFile(file);
  const line = await inTx(ctx, async (tx) => {
    const r = await editableReport(tx, reportId, owner);
    if ((await tx.expenseReportLine.count({ where: { reportId } })) >= 200) throw new ValidationError({ id: "Máximo 200 gastos por legalización" });
    const l = await tx.expenseReportLine.create({ data: { organizationId: ctx.orgId, reportId, ...data } });
    await recomputeReport(tx, reportId);
    if (r.status === "rejected") await tx.expenseReport.update({ where: { id: reportId }, data: { status: "draft" } });
    return l;
  });
  if (file) await saveFile(ctx, file, { entityType: ATT_LINE, entityId: line.id });
  return line;
}

export async function removeReportLine(ctx: ExecContext, lineId: string, owner: Owner = {}) {
  const l = await ctx.db.expenseReportLine.findUnique({ where: { id: lineId }, select: { reportId: true } });
  if (!l) throw new ValidationError({ id: "El gasto ya no existe" });
  await inTx(ctx, async (tx) => {
    await editableReport(tx, l.reportId, owner);
    await tx.expenseReportLine.delete({ where: { id: lineId } });
    await tx.fileObject.deleteMany({ where: { entityType: ATT_LINE, entityId: lineId } });
    await recomputeReport(tx, l.reportId);
  });
}

export async function attachLineReceipt(ctx: ExecContext, lineId: string, file: File, owner: Owner = {}) {
  const l = await ctx.db.expenseReportLine.findUnique({ where: { id: lineId }, select: { reportId: true, report: { select: { employeeId: true, status: true } } } });
  if (!l || (owner.employeeId && l.report.employeeId !== owner.employeeId)) throw new ValidationError({ id: "Gasto no encontrado" });
  if (!editable(l.report.status) && l.report.status !== "submitted") throw new ValidationError({ id: "La legalización ya está aprobada: los soportes se adjuntan desde el gasto en Finanzas" });
  return saveFile(ctx, file, { entityType: ATT_LINE, entityId: lineId });
}

export async function deleteReport(ctx: ExecContext, id: string, owner: Owner = {}) {
  await inTx(ctx, async (tx) => {
    await editableReport(tx, id, owner);
    const lines = await tx.expenseReportLine.findMany({ where: { reportId: id }, select: { id: true } });
    await tx.fileObject.deleteMany({ where: { entityType: ATT_LINE, entityId: { in: lines.map((l) => l.id) } } });
    await tx.expenseReport.delete({ where: { id } });
  });
}

/** Envía a aprobación: necesita gastos y el soporte de los que superan el tope. */
export async function submitReport(ctx: ExecContext, id: string, owner: Owner = {}) {
  const cfg = await expenseSettings(ctx);
  const r = await inTx(ctx, async (tx) => {
    const r = await editableReport(tx, id, owner);
    const lines = await tx.expenseReportLine.findMany({ where: { reportId: id }, orderBy: { spentOn: "asc" } });
    if (!lines.length) throw new ValidationError({ id: "Agrega al menos un gasto antes de enviar" });
    const withFile = new Set((await tx.fileObject.findMany({ where: { entityType: ATT_LINE, entityId: { in: lines.map((l) => l.id) } }, select: { entityId: true } })).map((f) => f.entityId));
    const missing = lines.filter((l) => needsReceipt(n(l.amount), cfg) && !withFile.has(l.id));
    if (missing.length) {
      throw new ValidationError({ receipt: `Falta el soporte (foto o PDF de la factura o recibo) de ${missing.length === 1 ? "un gasto" : `${missing.length} gastos`}: ${missing.slice(0, 3).map((l) => l.description || l.vendor).join(", ")}${cfg.receiptMin > 0 ? `. Se pide desde $${cfg.receiptMin.toLocaleString("es-CO")}` : ""}` });
    }
    if (r.advanceId) await advanceFor(tx, r.advanceId, r.employeeId);
    await recomputeReport(tx, id);
    return tx.expenseReport.update({ where: { id }, data: { status: "submitted", rejectReason: "", submittedAt: new Date(), submittedById: ctx.actorId } });
  });
  const emp = await employeeOf(ctx.db, r.employeeId);
  await askApproval(ctx, { entityType: "expense_report", entityId: id, reason: `Legalización ${r.number} de ${emp.name} por $${n(r.total).toLocaleString("es-CO")}: ${r.title}`.slice(0, 500) });
  await emitEvent(ctx, "ExpenseReportSubmitted", "expense_report", id, { total: n(r.total), employeeId: r.employeeId });
  return r;
}

/**
 * Al aprobar: crea los gastos de Finanzas con su asiento (Cr 2335 al colaborador), cruza el anticipo (Dr 2335 ·
 * Cr 1330) y deja el saldo: 0 → legalizada; si no, aprobada con saldo por pagar o por devolver.
 */
async function bookReport(ctx: ExecContext, id: string) {
  await ensureAccounting(ctx);
  return inTx(ctx, async (tx) => {
    await lock(tx, `expense-report:${id}`);
    const r = await tx.expenseReport.findUnique({ where: { id }, include: { lines: { orderBy: { spentOn: "asc" } } } });
    if (!r) throw new ValidationError({ id: "La legalización ya no existe" });
    if (r.status !== "submitted") throw new ValidationError({ id: "La legalización no está por aprobar" });
    if (!r.lines.length) throw new ValidationError({ id: "La legalización no tiene gastos" });
    const setup = await loadSetup(ctx, tx);
    const emp = await employeeOf(tx, r.employeeId);
    const p = employeeParty(emp);
    const payable = setup.roles.expensesPayable.id;
    for (const l of r.lines) {
      const e = await bookExpense(ctx, tx, setup, l, {
        description: `${l.description || CATEGORY_LABEL[l.category] || "Gasto"} · ${r.number} ${emp.name}`, paid: false, journalId: null,
        creditAccount: payable, creditParty: p, reference: l.vendor || emp.name,
      });
      await tx.expenseReportLine.update({ where: { id: l.id }, data: { finExpenseId: e.id } });
    }
    const total = round2(r.lines.reduce((t, l) => t + n(l.amount), 0));
    let applied = 0, balance = total;
    if (r.advanceId) {
      await lock(tx, `employee-advance:${r.advanceId}`);
      const open = await advanceOpen(tx, r.advanceId);
      applied = round2(Math.min(open, total));
      balance = round2(total - open);
      if (applied > 0) {
        await postEntry(ctx, {
          date: postingDate(setup, dayDate(localDay())), reference: r.number, memo: `Cruce de anticipo con legalización ${r.number} (${emp.name})`,
          sourceType: "expense_report", sourceId: r.id,
          lines: [{ accountId: payable, debit: applied, ...p }, { accountId: await advanceAccount(tx, ctx.orgId), credit: applied, ...p }],
        }, { db: tx, setup });
      }
      // Otra legalización del mismo anticipo esperaba una devolución: lo que falte por devolver queda solo en esta
      const waiting = await tx.expenseReport.findMany({ where: { advanceId: r.advanceId, id: { not: id }, status: "approved", balance: { lt: 0 } }, select: { id: true } });
      for (const w of waiting) {
        await tx.expenseReport.update({ where: { id: w.id }, data: { status: "legalized", balance: 0, settledOn: dayDate(localDay()) } });
        await addActivity({ ...ctx, db: tx }, "expense_report", w.id, `Sin devolución pendiente: el resto del anticipo se cruzó con la legalización ${r.number}`);
      }
      // Gastó lo mismo o más que el anticipo: el anticipo quedó cubierto del todo
      if (balance >= 0) await tx.employeeAdvance.update({ where: { id: r.advanceId }, data: { status: "settled" } });
    }
    const decided = await lastDecision(tx, "expense_report", id, "APPROVED");
    return tx.expenseReport.update({ where: { id }, data: {
      status: balance === 0 ? "legalized" : "approved", total, advanceApplied: applied, balance,
      approvedAt: new Date(), approvedById: decided?.decidedById ?? ctx.actorId, settledOn: balance === 0 ? dayDate(localDay()) : null,
    } });
  });
}

/**
 * Cruza el saldo de una legalización aprobada. `bank`: la empresa paga (saldo > 0: Dr 2335 · Cr banco) o recibe
 * la devolución del colaborador (saldo < 0: Dr banco · Cr 1330). `payroll`: queda marcado para la nómina, sin asiento.
 */
export async function settleReport(ctx: ExecContext, id: string, d: { method: string; journalId?: string; date?: string }) {
  if (d.method !== "bank" && d.method !== "payroll") throw new ValidationError({ method: "Elige cómo se cruza el saldo" });
  await ensureAccounting(ctx);
  const r = await inTx(ctx, async (tx) => {
    await lock(tx, `expense-report:${id}`);
    const r = await tx.expenseReport.findUnique({ where: { id } });
    if (!r) throw new ValidationError({ id: "La legalización ya no existe" });
    if (r.status !== "approved" || n(r.balance) === 0) throw new ValidationError({ id: "Esta legalización no tiene saldo por cruzar" });
    const day = d.date ? ymd(d.date, "date") : dayDate(localDay());
    // La devolución nunca pasa de lo que sigue abierto del anticipo (pudo cruzarse con otra legalización)
    let bal = n(r.balance);
    if (bal < 0 && r.advanceId) {
      await lock(tx, `employee-advance:${r.advanceId}`);
      bal = -Math.min(-bal, await advanceOpen(tx, r.advanceId)) || 0;
      if (bal === 0) return tx.expenseReport.update({ where: { id }, data: { status: "legalized", balance: 0, settledOn: day } });
    }
    let journalId: string | null = null;
    if (d.method === "bank") {
      const setup = await loadSetup(ctx, tx);
      assertOpen(setup, day, "date");
      const j = await moneyJournal(tx, setup, d.journalId);
      journalId = j.id;
      const emp = await employeeOf(tx, r.employeeId);
      const p = employeeParty(emp);
      if (bal > 0) {
        await postEntry(ctx, {
          date: day, journalId: j.id, reference: r.number, memo: `Pago a ${emp.name} del saldo de la legalización ${r.number}`,
          sourceType: "expense_report_payment", sourceId: r.id,
          lines: [{ accountId: setup.roles.expensesPayable.id, debit: bal, ...p }, { accountId: j.accountId, credit: bal, ...p }],
        }, { db: tx, setup });
      } else {
        await postEntry(ctx, {
          date: day, journalId: j.id, reference: r.number, memo: `Devolución de ${emp.name}: anticipo no gastado (legalización ${r.number})`,
          sourceType: "expense_report_refund", sourceId: r.id,
          lines: [{ accountId: j.accountId, debit: -bal, ...p }, { accountId: await advanceAccount(tx, ctx.orgId), credit: -bal, ...p }],
        }, { db: tx, setup });
        if (r.advanceId) await tx.employeeAdvance.update({ where: { id: r.advanceId }, data: { status: "settled" } });
      }
    }
    return tx.expenseReport.update({ where: { id }, data: { status: "legalized", balance: bal, settlement: d.method, settleJournalId: journalId, settledOn: day } });
  });
  const bal = n(r.balance);
  await addActivity(ctx, "expense_report", id, bal === 0 ? "Sin saldo por devolver: el anticipo ya se cruzó con otra legalización" : d.method === "payroll"
    ? `Saldo de $${Math.abs(bal).toLocaleString("es-CO")} ${bal > 0 ? "se pagará" : "se descontará"} con la nómina`
    : bal > 0 ? `Saldo de $${bal.toLocaleString("es-CO")} pagado al colaborador` : `Devolución de $${(-bal).toLocaleString("es-CO")} recibida`);
  await emitEvent(ctx, "ExpenseReportSettled", "expense_report", id, { balance: bal, method: d.method });
  return r;
}

/** Aprobar o rechazar desde la pantalla de la legalización o del anticipo: usa la aprobación pendiente (mismas reglas). */
export async function decideDocument(ctx: OrgContext, entityType: "expense_report" | "employee_advance" | "petty_cash_replenishment", id: string, approve: boolean, comment?: string) {
  const a = await ctx.db.approval.findFirst({ where: { entityType, entityId: id, status: "PENDING" }, orderBy: { createdAt: "desc" } });
  if (!a) throw new ValidationError({ id: "No hay una aprobación pendiente. Recarga la pantalla." });
  return decideApproval(ctx, a.id, approve, comment);
}

/* ─────────────────────────────── Caja menor ─────────────────────────────── */

/** Crea la caja menor con su diario de caja y la constituye con un traslado desde el banco. */
export async function createFund(ctx: ExecContext, d: { name: string; custodianId: string; amount: unknown; bankJournalId?: string; date?: string; maxVoucher?: unknown }) {
  const name = s(d.name, 120);
  if (!name) throw new ValidationError({ name: "Ponle un nombre a la caja menor (ej. Caja menor sede norte)" });
  const amount = positive(d.amount);
  const maxVoucher = blank(d.maxVoucher) ? 0 : money(d.maxVoucher, "maxVoucher");
  if (maxVoucher > amount) throw new ValidationError({ maxVoucher: "El tope por vale no puede ser mayor que el fondo" });
  const emp = await employeeOf(ctx.db, d.custodianId, "custodianId");
  await ensureAccounting(ctx);
  const day = d.date ? ymd(d.date, "date") : dayDate(localDay());
  const fund = await inTx(ctx, async (tx) => {
    await lock(tx, `petty-cash-new:${ctx.orgId}`);
    const setup = await loadSetup(ctx, tx);
    assertOpen(setup, day, "date");
    const bank = await moneyJournal(tx, setup, d.bankJournalId, "bankJournalId");
    let i = (await tx.journal.count({ where: { code: { startsWith: "CM" } } })) + 1;
    while (await tx.journal.findFirst({ where: { code: `CM${String(i).padStart(2, "0")}` }, select: { id: true } })) i++;
    const journal = await tx.journal.create({ data: { organizationId: ctx.orgId, code: `CM${String(i).padStart(2, "0")}`, name: `Caja menor · ${name}`.slice(0, 120), type: "CASH" } });
    const f = await tx.pettyCashFund.create({ data: { organizationId: ctx.orgId, name, custodianId: emp.id, amount, journalId: journal.id, bankJournalId: bank.id, maxVoucher, createdById: ctx.actorId } });
    const p = employeeParty(emp);
    await postEntry(ctx, {
      date: day, journalId: journal.id, reference: name, memo: `Constitución de ${name} (custodio: ${emp.name})`,
      sourceType: "petty_cash_fund", sourceId: f.id,
      lines: [{ accountId: await journalAccount(tx, setup, journal), debit: amount, ...p }, { accountId: bank.accountId, credit: amount, ...p }],
    }, { db: tx, setup });
    return f;
  });
  await emitEvent(ctx, "PettyCashFundCreated", "petty_cash_fund", fund.id, { amount });
  return fund;
}

/** Disponible de una caja: fondo − vales sin reembolsar + diferencias de arqueo aún no repuestas. */
export async function fundStatus(db: TenantDb, fundIds: string[]) {
  const [funds, vouchers, counts] = await Promise.all([
    db.pettyCashFund.findMany({ where: { id: { in: fundIds } }, select: { id: true, amount: true } }),
    db.pettyCashVoucher.groupBy({ by: ["fundId"], where: { fundId: { in: fundIds }, status: { in: ["pending", "requested"] } }, _sum: { amount: true }, _count: true }),
    db.pettyCashCount.findMany({ where: { fundId: { in: fundIds } }, select: { fundId: true, difference: true, replenishmentId: true } }),
  ]);
  const approvedRepl = new Set((await db.pettyCashReplenishment.findMany({
    where: { id: { in: counts.map((c) => c.replenishmentId).filter((x): x is string => !!x) }, status: "approved" }, select: { id: true },
  })).map((r) => r.id));
  const out = new Map<string, { amount: number; spent: number; vouchers: number; diff: number; available: number; low: boolean }>();
  for (const f of funds) {
    const v = vouchers.find((x) => x.fundId === f.id);
    const diff = round2(counts.filter((c) => c.fundId === f.id && !(c.replenishmentId && approvedRepl.has(c.replenishmentId))).reduce((t, c) => t + n(c.difference), 0));
    const spent = round2(n(v?._sum.amount));
    const available = round2(n(f.amount) - spent + diff);
    out.set(f.id, { amount: n(f.amount), spent, vouchers: v?._count ?? 0, diff, available, low: available < n(f.amount) * LOW_FUND_PCT });
  }
  return out;
}

export async function addVoucher(ctx: ExecContext, fundId: string, d: LineInput, file?: File | null) {
  const data = await lineData(ctx.db, d);
  const cfg = await expenseSettings(ctx);
  if (needsReceipt(data.amount, cfg) && !file) {
    throw new ValidationError({ receipt: cfg.receiptMin > 0 ? `Adjunta el soporte: se pide desde $${cfg.receiptMin.toLocaleString("es-CO")}` : "Adjunta el soporte del gasto (foto o PDF)" });
  }
  if (file) assertFile(file);
  const v = await inTx(ctx, async (tx) => {
    await lock(tx, `petty-cash:${fundId}`);
    const f = await tx.pettyCashFund.findUnique({ where: { id: fundId } });
    if (!f || !f.active) throw new ValidationError({ fundId: "Caja menor no encontrada o inactiva" });
    if (n(f.maxVoucher) > 0 && data.amount > n(f.maxVoucher)) throw new ValidationError({ amount: `El tope por vale de esta caja es $${n(f.maxVoucher).toLocaleString("es-CO")}` });
    const st = (await fundStatus(tx, [fundId])).get(fundId)!;
    if (data.amount > st.available) throw new ValidationError({ amount: `La caja solo tiene $${st.available.toLocaleString("es-CO")} disponibles: pide un reembolso` });
    const number = await nextNumber(tx, ctx.orgId, "VCM");
    return tx.pettyCashVoucher.create({ data: { organizationId: ctx.orgId, fundId, number, ...data, createdById: ctx.actorId } });
  });
  if (file) await saveFile(ctx, file, { entityType: ATT_VOUCHER, entityId: v.id });
  const st = (await fundStatus(ctx.db, [fundId])).get(fundId)!;
  if (st.low) {
    const fund = await ctx.db.pettyCashFund.findUniqueOrThrow({ where: { id: fundId }, select: { name: true } });
    const ms = await ctx.db.membership.findMany({ where: { status: "ACTIVE" }, select: { userId: true, permissionsOverride: true, role: { select: { permissions: true } } } });
    const { hasPermission, membershipPermissions } = await import("@/lib/core/permissions");
    const to = ms.filter((m) => hasPermission(membershipPermissions(m), "finance.write")).map((m) => m.userId);
    await notify(ctx, to, { title: `${fund.name}: queda menos del ${LOW_FUND_PCT * 100} %`, body: `Disponible $${st.available.toLocaleString("es-CO")} de $${st.amount.toLocaleString("es-CO")}. Pide el reembolso.`, link: `/finance/petty-cash/${fundId}` });
  }
  return v;
}

export async function voidVoucher(ctx: ExecContext, id: string) {
  const r = await ctx.db.pettyCashVoucher.updateMany({ where: { id, status: "pending" }, data: { status: "void" } });
  if (r.count !== 1) throw new ValidationError({ id: "Solo se anula un vale que sigue en caja (sin reembolso)" });
}

/** Arqueo: cuenta el efectivo; la diferencia contra lo esperado se contabiliza (faltante a gasto, sobrante a ingreso). */
export async function countCash(ctx: ExecContext, fundId: string, d: { counted: unknown; date?: string; notes?: string }) {
  const counted = money(d.counted, "counted");
  await ensureAccounting(ctx);
  const day = d.date ? ymd(d.date, "date") : dayDate(localDay());
  return inTx(ctx, async (tx) => {
    await lock(tx, `petty-cash:${fundId}`);
    const f = await tx.pettyCashFund.findUnique({ where: { id: fundId } });
    if (!f) throw new ValidationError({ fundId: "Caja menor no encontrada" });
    const expected = (await fundStatus(tx, [fundId])).get(fundId)!.available;
    const difference = round2(counted - expected);
    const c = await tx.pettyCashCount.create({ data: { organizationId: ctx.orgId, fundId, countedOn: day, expected, counted, difference, notes: s(d.notes), createdById: ctx.actorId } });
    if (difference !== 0) {
      const setup = await loadSetup(ctx, tx);
      assertOpen(setup, day, "date");
      const journal = await tx.journal.findUniqueOrThrow({ where: { id: f.journalId }, select: { id: true, type: true } });
      const cashAcc = await journalAccount(tx, setup, journal);
      const other = await accountByCode(tx, difference < 0 ? SHORTAGE_ACCOUNT : SURPLUS_ACCOUNT);
      if (!other) throw new ValidationError({ counted: `Falta la cuenta ${difference < 0 ? SHORTAGE_ACCOUNT : SURPLUS_ACCOUNT} en el plan de cuentas` });
      const p = employeeParty(await employeeOf(tx, f.custodianId));
      const v = Math.abs(difference);
      await postEntry(ctx, {
        date: day, journalId: f.journalId, reference: f.name, memo: `Arqueo de ${f.name}: ${difference < 0 ? "faltante" : "sobrante"} de $${v.toLocaleString("es-CO")}`,
        sourceType: "petty_cash_count", sourceId: c.id,
        lines: difference < 0 ? [{ accountId: other, debit: v, ...p }, { accountId: cashAcc, credit: v, ...p }] : [{ accountId: cashAcc, debit: v, ...p }, { accountId: other, credit: v, ...p }],
      }, { db: tx, setup });
    }
    return c;
  });
}

/** Pide el reembolso de los vales elegidos (incluye las diferencias de arqueo pendientes). */
export async function requestReplenishment(ctx: ExecContext, fundId: string, d: { voucherIds: string[]; bankJournalId?: string }) {
  const ids = [...new Set(d.voucherIds.filter(Boolean))];
  if (!ids.length) throw new ValidationError({ voucherIds: "Elige los vales a reembolsar" });
  const r = await inTx(ctx, async (tx) => {
    await lock(tx, `petty-cash:${fundId}`);
    const f = await tx.pettyCashFund.findUnique({ where: { id: fundId } });
    if (!f) throw new ValidationError({ fundId: "Caja menor no encontrada" });
    const vs = await tx.pettyCashVoucher.findMany({ where: { id: { in: ids }, fundId, status: "pending" } });
    if (vs.length !== ids.length) throw new ValidationError({ voucherIds: "Algún vale ya está en otro reembolso o se anuló. Recarga." });
    const counts = await tx.pettyCashCount.findMany({ where: { fundId, replenishmentId: null }, select: { id: true, difference: true } });
    const vouchersTotal = round2(vs.reduce((t, v) => t + n(v.amount), 0));
    const countDiff = round2(counts.reduce((t, c) => t + n(c.difference), 0));
    const total = round2(vouchersTotal - countDiff);
    if (!(total > 0)) throw new ValidationError({ voucherIds: "Con el sobrante del arqueo no hay nada que reponer todavía" });
    const bankJournalId = d.bankJournalId || f.bankJournalId;
    if (bankJournalId && !(await tx.journal.findFirst({ where: { id: bankJournalId, type: { in: ["BANK", "CASH"] }, active: true, NOT: { id: f.journalId } }, select: { id: true } }))) {
      throw new ValidationError({ bankJournalId: "Elige un banco activo (no la misma caja menor)" });
    }
    const number = await nextNumber(tx, ctx.orgId, "RCM");
    const rep = await tx.pettyCashReplenishment.create({ data: { organizationId: ctx.orgId, fundId, number, vouchersTotal, countDiff, total, bankJournalId: bankJournalId ?? null, createdById: ctx.actorId } });
    await tx.pettyCashVoucher.updateMany({ where: { id: { in: ids } }, data: { status: "requested", replenishmentId: rep.id } });
    if (counts.length) await tx.pettyCashCount.updateMany({ where: { id: { in: counts.map((c) => c.id) } }, data: { replenishmentId: rep.id } });
    return { rep, fund: f, n: vs.length };
  });
  await askApproval(ctx, { entityType: "petty_cash_replenishment", entityId: r.rep.id, reason: `Reembolso ${r.rep.number} de ${r.fund.name}: ${r.n} vales por $${n(r.rep.total).toLocaleString("es-CO")}` });
  await emitEvent(ctx, "PettyCashReplenishmentRequested", "petty_cash_replenishment", r.rep.id, { total: n(r.rep.total) });
  return r.rep;
}

/** Al aprobar el reembolso: cada vale es un gasto pagado desde la caja menor y el banco repone el fondo. */
async function bookReplenishment(ctx: ExecContext, id: string) {
  await ensureAccounting(ctx);
  return inTx(ctx, async (tx) => {
    const rep0 = await tx.pettyCashReplenishment.findUnique({ where: { id }, select: { fundId: true } });
    if (!rep0) throw new ValidationError({ id: "El reembolso ya no existe" });
    await lock(tx, `petty-cash:${rep0.fundId}`);
    const rep = await tx.pettyCashReplenishment.findUniqueOrThrow({ where: { id } });
    if (rep.status !== "submitted") throw new ValidationError({ id: "El reembolso no está por aprobar" });
    const f = await tx.pettyCashFund.findUniqueOrThrow({ where: { id: rep.fundId } });
    const setup = await loadSetup(ctx, tx);
    const journal = await tx.journal.findUniqueOrThrow({ where: { id: f.journalId }, select: { id: true, type: true } });
    const cashAcc = await journalAccount(tx, setup, journal);
    const custodian = employeeParty(await employeeOf(tx, f.custodianId));
    const vs = await tx.pettyCashVoucher.findMany({ where: { replenishmentId: id, status: "requested" }, orderBy: { spentOn: "asc" } });
    for (const v of vs) {
      const e = await bookExpense(ctx, tx, setup, v, {
        description: `${v.description || CATEGORY_LABEL[v.category] || "Gasto"} · ${f.name} ${v.number}`, paid: true, journalId: f.journalId,
        creditAccount: cashAcc, creditParty: { partnerName: v.vendor, partnerNit: v.vendorNit }, reference: v.vendor || f.name,
      });
      await tx.pettyCashVoucher.update({ where: { id: v.id }, data: { status: "reimbursed", finExpenseId: e.id } });
    }
    const bank = await moneyJournal(tx, setup, rep.bankJournalId, "bankJournalId");
    await postEntry(ctx, {
      date: postingDate(setup, dayDate(localDay())), journalId: f.journalId, reference: rep.number, memo: `Reembolso ${rep.number} de ${f.name}`,
      sourceType: "petty_cash_replenishment", sourceId: rep.id,
      lines: [{ accountId: cashAcc, debit: n(rep.total), ...custodian }, { accountId: bank.accountId, credit: n(rep.total), ...custodian }],
    }, { db: tx, setup });
    const decided = await lastDecision(tx, "petty_cash_replenishment", id, "APPROVED");
    return tx.pettyCashReplenishment.update({ where: { id }, data: { status: "approved", bankJournalId: bank.id, approvedAt: new Date(), approvedById: decided?.decidedById ?? ctx.actorId } });
  });
}

/* ─────────────────────────────── Aprobaciones ─────────────────────────────── */

async function lastDecision(db: TenantDb, entityType: string, entityId: string, status: "APPROVED" | "REJECTED") {
  return db.approval.findFirst({ where: { entityType, entityId, status }, orderBy: { decidedAt: "desc" }, select: { decidedById: true, decidedAt: true, comment: true, requestedById: true } });
}

/**
 * Nadie aprueba su propio gasto o anticipo: si quien decide es el colaborador (aunque otra persona lo haya enviado
 * por él), se exige que lo apruebe alguien más, salvo que no haya nadie más que pueda decidir o que sea el propietario.
 */
async function assertNotOwnExpense(ctx: ExecContext, employeeUserId: string | null, deciderId: string | null | undefined) {
  if (!employeeUserId || !deciderId || employeeUserId !== deciderId) return;
  const m = await ctx.db.membership.findFirst({ where: { userId: deciderId, status: "ACTIVE" }, select: { role: { select: { key: true } } } });
  if (m?.role.key === "OWNER") return;
  const others = (await approversOf(ctx, APPROVER_ROLE)).filter((x) => x.userId !== deciderId);
  if (others.length) throw new ValidationError({ id: "Este gasto es tuyo: debe aprobarlo otra persona" });
}

/**
 * Cambio de estado que llega desde Aprobaciones (EntityDef.setStatus). Solo acepta «approved» y «rejected», y
 * solo si hay una decisión registrada: ningún otro flujo (reglas, transiciones) aprueba un gasto sin aprobación.
 * Si algo falla (periodo cerrado, cuentas faltantes), la aprobación vuelve a quedar pendiente.
 */
export async function onApprovalStatus(db: TenantDb, entityType: string, id: string, status: string) {
  if (status !== "approved" && status !== "rejected") throw new Error("Este documento solo cambia de estado al aprobarlo o rechazarlo");
  const dec = await lastDecision(db, entityType, id, status === "approved" ? "APPROVED" : "REJECTED");
  if (!dec) throw new Error("No hay una decisión registrada para este documento");
  const row = entityType === "employee_advance" ? await db.employeeAdvance.findUnique({ where: { id }, select: { organizationId: true, employeeId: true } })
    : entityType === "expense_report" ? await db.expenseReport.findUnique({ where: { id }, select: { organizationId: true, employeeId: true } })
    : await db.pettyCashReplenishment.findUnique({ where: { id }, select: { organizationId: true, fundId: true } }).then((r) => r && { organizationId: r.organizationId, employeeId: null as string | null });
  if (!row) throw new Error("Documento no encontrado");
  const ctx: ExecContext = { orgId: row.organizationId, db, actorId: dec.decidedById };
  const reason = dec.comment ?? "";
  if (status === "approved" && row.employeeId) {
    const emp = await db.employee.findUnique({ where: { id: row.employeeId }, select: { userId: true } });
    await assertNotOwnExpense(ctx, emp?.userId ?? null, dec.decidedById);
  }
  if (entityType === "employee_advance") {
    const r = await db.employeeAdvance.updateMany({ where: { id, status: "requested" }, data: status === "approved" ? { status: "approved", rejectReason: "" } : { status: "rejected", rejectReason: reason } });
    if (r.count !== 1) throw new Error("El anticipo ya no está por aprobar");
  } else if (entityType === "expense_report") {
    if (status === "approved") await bookReport(ctx, id);
    else {
      const r = await db.expenseReport.updateMany({ where: { id, status: "submitted" }, data: { status: "rejected", rejectReason: reason } });
      if (r.count !== 1) throw new Error("La legalización ya no está por aprobar");
    }
    await emitEvent(ctx, status === "approved" ? "ExpenseReportApproved" : "ExpenseReportRejected", "expense_report", id, {});
  } else if (entityType === "petty_cash_replenishment") {
    if (status === "approved") await bookReplenishment(ctx, id);
    else {
      await db.$transaction(async (t) => {
        const tx = t as unknown as TenantDb;
        const r = await tx.pettyCashReplenishment.updateMany({ where: { id, status: "submitted" }, data: { status: "rejected", rejectReason: reason } });
        if (r.count !== 1) throw new Error("El reembolso ya no está por aprobar");
        await tx.pettyCashVoucher.updateMany({ where: { replenishmentId: id, status: "requested" }, data: { status: "pending", replenishmentId: null } });
        await tx.pettyCashCount.updateMany({ where: { replenishmentId: id }, data: { replenishmentId: null } });
      });
    }
  }
}

/* ─────────────────────────────── Lecturas ─────────────────────────────── */

/** Saldos por colaborador: anticipos abiertos (le debe a la empresa) y saldos de legalizaciones por pagarle. */
export async function employeeBalances(db: TenantDb, employeeId?: string) {
  const where = employeeId ? { employeeId } : {};
  const [advances, reports] = await Promise.all([
    db.employeeAdvance.findMany({ where: { ...where, status: "paid" }, select: { id: true, employeeId: true } }),
    db.expenseReport.findMany({ where: { ...where, status: "approved" }, select: { employeeId: true, balance: true } }),
  ]);
  const open = await advanceBalances(db, advances.map((a) => a.id));
  const out = new Map<string, { advances: number; owedToEmployee: number }>();
  const get = (id: string) => out.get(id) ?? out.set(id, { advances: 0, owedToEmployee: 0 }).get(id)!;
  for (const a of advances) get(a.employeeId).advances = round2(get(a.employeeId).advances + (open.get(a.id) ?? 0));
  for (const r of reports) if (n(r.balance) > 0) get(r.employeeId).owedToEmployee = round2(get(r.employeeId).owedToEmployee + n(r.balance));
  return out;
}

/** Opciones de formularios: colaboradores activos, proveedores y bancos/cajas (sin las cajas menores). */
export async function expenseFormOptions(ctx: ExecContext) {
  const [employees, suppliers, journals, petty] = await Promise.all([
    ctx.db.employee.findMany({ where: { status: { not: "TERMINATED" } }, select: { id: true, name: true }, orderBy: { name: "asc" } }),
    ctx.db.supplier.findMany({ where: { active: true }, select: { id: true, name: true, taxId: true }, orderBy: { name: "asc" } }),
    ctx.db.journal.findMany({ where: { type: { in: ["BANK", "CASH"] }, active: true }, select: { id: true, name: true, type: true, code: true }, orderBy: [{ type: "asc" }, { code: "asc" }] }),
    ctx.db.pettyCashFund.findMany({ select: { journalId: true } }),
  ]);
  const pettyIds = new Set(petty.map((p) => p.journalId));
  return { employees, suppliers, journals: journals.filter((j) => !pettyIds.has(j.id)) };
}
export type ExpenseFormOptions = Awaited<ReturnType<typeof expenseFormOptions>>;
