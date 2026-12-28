/**
 * Finanzas: gestión financiera del mes (basado en el módulo de finanzas de OR-K WORK).
 *
 * No duplica datos: lee lo que ya registran otras apps y le suma lo que no tiene otro hogar.
 *  - Ingresos: facturas de cliente (Facturación, sin IVA) + ventas de caja (Punto de venta, sin IVA, menos devoluciones)
 *              + otros ingresos (FinIncome)
 *  - Cobros y cartera: pagos recibidos y saldos abiertos (Facturación)
 *  - Costos: facturas de proveedor (Compras), nómina (Talento humano), flota (Logística),
 *            gastos sueltos (FinExpense) y gastos fijos aún no pagados (FinRecurringCost)
 *  - Presupuesto por categoría (FinBudget)
 *  - Rentabilidad por cliente y por producto: ventas sin IVA − costo de lo vendido (cantidad × costo promedio
 *    ponderado actual del producto, el mismo que usan Ventas y Analítica) − gastos cargados al cliente.
 */
import { parseDateKey } from "@/lib/core/parse";
import type { ExecContext } from "@/lib/core/context";
import { emitEvent } from "@/lib/core/events";
import { registerPayment as pay } from "./invoicing";
import { parseAmount, reverseSourceEntry } from "./accounting";
import type { TenantDb } from "@/lib/core/db";
import { ValidationError } from "./crm";
import { unitCosts } from "./unit-cost";
import { monthCost, monthlyCost, payrollParams } from "./payroll";
import { payProfile } from "./payroll-run";
import { prisma } from "@/lib/core/prisma";

/** Compatibilidad: abono a factura de cliente con el diario de banco por defecto. */
export async function registerPayment(ctx: ExecContext, invoiceId: string, amount: number) {
  await pay(ctx, { invoiceId, amount });
}

/* ─────────────────────────────── Categorías ─────────────────────────────── */

/** `auto`: la llenan otras apps; no se registran a mano. */
export const FIN_CATEGORIES = [
  { id: "payroll", label: "Nómina", group: "Personas", auto: true },
  { id: "contractors", label: "Contratistas y servicios externos", group: "Personas" },
  { id: "training", label: "Capacitación y bienestar", group: "Personas" },
  { id: "purchases", label: "Compras a proveedores", group: "Operación", auto: true },
  { id: "fleet", label: "Flota y transporte", group: "Operación", auto: true },
  { id: "rent", label: "Arriendo y sede", group: "Operación" },
  { id: "utilities", label: "Servicios públicos", group: "Operación" },
  { id: "internet", label: "Internet y telefonía", group: "Operación" },
  { id: "software", label: "Software y suscripciones", group: "Operación" },
  { id: "equipment", label: "Equipos y tecnología", group: "Operación" },
  { id: "maintenance", label: "Mantenimiento y reparaciones", group: "Operación" },
  { id: "supplies", label: "Papelería, aseo y cafetería", group: "Operación" },
  { id: "marketing", label: "Marketing y publicidad", group: "Comercial" },
  { id: "travel", label: "Viáticos y desplazamientos", group: "Comercial" },
  { id: "professional", label: "Contabilidad, legal y asesorías", group: "Administración" },
  { id: "taxes", label: "Impuestos (ICA, renta, 4×1000…)", group: "Administración" },
  { id: "banking", label: "Bancos y comisiones", group: "Administración" },
  { id: "insurance", label: "Seguros", group: "Administración" },
  { id: "other", label: "Otros", group: "Administración" },
] as const;

export type FinCategory = (typeof FIN_CATEGORIES)[number]["id"];
const CATEGORY_IDS = new Set<string>(FIN_CATEGORIES.map((c) => c.id));
export const CATEGORY_LABEL = Object.fromEntries(FIN_CATEGORIES.map((c) => [c.id, c.label])) as Record<string, string>;
/** Categorías que se pueden registrar a mano (gastos y gastos fijos). */
export const MANUAL_CATEGORIES = FIN_CATEGORIES.filter((c) => !("auto" in c && c.auto));

export const FREQ_MONTHS = { monthly: 1, quarterly: 3, semiannual: 6, annual: 12 } as const;
export type Frequency = keyof typeof FREQ_MONTHS;
export const FREQ_LABEL: Record<Frequency, string> = { monthly: "Mensual", quarterly: "Trimestral", semiannual: "Semestral", annual: "Anual" };

/**
 * Tipos de otros ingresos. Aportes de socios y préstamos recibidos son plata que entra a caja pero NO son ingreso
 * (son patrimonio y deuda): no suman al resultado del mes ni a la rentabilidad.
 */
export const INCOME_KINDS = [
  { id: "other", label: "Otro ingreso", income: true },
  { id: "interest", label: "Rendimientos financieros", income: true },
  { id: "asset_sale", label: "Venta de activo", income: true },
  { id: "contribution", label: "Aporte de socios", income: false },
  { id: "loan", label: "Préstamo recibido", income: false },
] as const;
export type IncomeKind = (typeof INCOME_KINDS)[number]["id"];
export const INCOME_KIND_LABEL = Object.fromEntries(INCOME_KINDS.map((k) => [k.id, k.label])) as Record<string, string>;
/** ¿Cuenta como ingreso en el resultado? (aportes y préstamos no). */
export const isRealIncome = (kind: string) => !INCOME_KINDS.some((k) => k.id === kind && !k.income);

/** IVA descontable que va dentro del valor de un gasto (valor = base + IVA) con una tarifa dada. */
export const ivaIncluded = (amount: number, rate: number) => Math.round(((amount * rate) / (100 + rate)) * 100) / 100;
/** Lo que cuesta de verdad un gasto: su valor sin el IVA descontable (igual que las compras se cuentan sin IVA). */
export const netOf = (e: { amount: unknown; taxAmount?: unknown }) => Number(e.amount ?? 0) - Number(e.taxAmount ?? 0);

/* ─────────────────────────────── Fechas (YYYY-MM) ─────────────────────────────── */

/*
 * Dos clases de fecha:
 *  - Columnas @db.Date (gastos, ingresos, gastos fijos): un día sin hora, guardado a medianoche UTC → se leen en UTC.
 *  - Columnas con hora (facturas, pagos, flota, contratos): un instante → se leen en hora de Colombia (UTC−5, sin horario de verano),
 *    para que una factura del 31 a las 8 p. m. cuente en ese mes y "hoy" no salte al día siguiente después de las 7 p. m.
 */
export const TZ = "America/Bogota";
const TZ_OFFSET = "-05:00";
/** Mes de una columna @db.Date. */
export const ymOf = (d: Date) => d.toISOString().slice(0, 7);
/** Día local (YYYY-MM-DD) de un instante; sin argumento, hoy. */
export const localDay = (d: Date = new Date()) => d.toLocaleDateString("en-CA", { timeZone: TZ });
/** Mes local (YYYY-MM) de un instante. */
export const localYm = (d: Date) => localDay(d).slice(0, 7);
/**
 * Mes de una fecha que puede venir de un calendario (medianoche UTC exacta = día civil, p. ej. la fecha de un pago
 * elegida a mano) o ser un instante (hora real de registro → se lee en hora de Colombia).
 */
export const civilOrLocalDay = (d: Date) => (d.getTime() % 86_400_000 === 0 ? d.toISOString().slice(0, 10) : localDay(d));
export const civilOrLocalYm = (d: Date) => civilOrLocalDay(d).slice(0, 7);
/** Inicio del mes en hora local, para filtrar columnas con hora. */
const localMonthStart = (ym: string) => new Date(`${ym}-01T00:00:00${TZ_OFFSET}`);
const ymIndex = (ym: string) => Number(ym.slice(0, 4)) * 12 + Number(ym.slice(5, 7)) - 1;
const fromIndex = (i: number) => `${Math.floor(i / 12)}-${String((i % 12) + 1).padStart(2, "0")}`;
export const addMonths = (ym: string, n: number) => fromIndex(ymIndex(ym) + n);
/** Últimos N meses (el más antiguo primero), terminando en `ym`. */
export const lastMonths = (ym: string, n: number) => Array.from({ length: n }, (_, i) => addMonths(ym, i - n + 1));
export const monthStart = (ym: string) => new Date(`${ym}-01T00:00:00.000Z`);
export const monthLabel = (ym: string, opts: Intl.DateTimeFormatOptions = { month: "long", year: "numeric" }) =>
  new Date(`${ym}-15T12:00:00Z`).toLocaleDateString("es-CO", { ...opts, timeZone: "UTC" });
export const isYm = (v: unknown): v is string => typeof v === "string" && /^\d{4}-(0[1-9]|1[0-2])$/.test(v);
/** Fecha YYYY-MM-DD → Date a medianoche UTC (columnas @db.Date). */
export const dayDate = (ymd: string) => new Date(`${ymd}T00:00:00.000Z`);

/* ─────────────────────────────── Gastos fijos ─────────────────────────────── */

export type RecurringLike = { amount: number; frequency: string; dueDay: number; startOn: Date; endOn: Date | null; active: boolean };
const freqMonths = (f: string) => FREQ_MONTHS[f as Frequency] ?? 1;

/** Lo que pesa un gasto fijo por mes (anual / 12, etc.). */
export const monthlyEquivalent = (r: Pick<RecurringLike, "amount" | "frequency">) => r.amount / freqMonths(r.frequency);

/** Si el gasto fijo se cobra en `ym`, el día (YYYY-MM-DD); si no, null. */
export function dueInMonth(r: RecurringLike, ym: string): string | null {
  if (!r.active) return null;
  const m = ymIndex(ym);
  const start = ymIndex(ymOf(r.startOn));
  if (m < start) return null;
  if (r.endOn && m > ymIndex(ymOf(r.endOn))) return null;
  if ((m - start) % freqMonths(r.frequency) !== 0) return null;
  const [y, mo] = ym.split("-").map(Number);
  const last = new Date(Date.UTC(y, mo, 0)).getUTCDate();
  return `${ym}-${String(Math.min(r.dueDay, last)).padStart(2, "0")}`;
}

/* ─────────────────────────────── Lectura del mes ─────────────────────────────── */

const n = (v: unknown) => Number(v ?? 0);
const sumBy = <T>(xs: T[], f: (x: T) => number) => xs.reduce((a, x) => a + f(x), 0);


export type Upcoming = { date: string; label: string; detail: string; amount: number; kind: "fixed" | "bill" | "payroll"; href?: string };

/** Fila de rentabilidad por cliente (12 meses). `cogs` = costo de lo vendido; `margin` = ventas + otros − costo − gastos directos. */
export type CustomerProfit = { id: string; name: string; invoiced: number; pos: number; other: number; cogs: number; direct: number; invoices: number; revenue: number; grossMargin: number; margin: number };
/** Fila de rentabilidad por producto (12 meses). id "" = líneas sin producto (servicios a mano, notas crédito por valor). */
export type ProductProfit = { id: string; sku: string; name: string; qty: number; sales: number; cogs: number; margin: number };

const POS_SOLD = ["paid", "partial", "refunded"];

/**
 * Todo lo que necesita el tablero de Finanzas para `ym`, más 12 meses de tendencia.
 * Lee de las apps activas o no: si una app no tiene datos, simplemente suma cero.
 */
export async function loadFinance(ctx: ExecContext, ym: string) {
  const months = lastMonths(ym, 12);
  const from = monthStart(months[0]);
  const to = monthStart(addMonths(ym, 1));
  // Mismos límites en hora local para columnas con hora
  // Desde la medianoche UTC del 1 (la más temprana): facturas y compras traídas con fecha de calendario (p. ej. de Odoo) también entran
  const fromL = new Date(Math.min(localMonthStart(months[0]).getTime(), from.getTime()));
  const toL = localMonthStart(addMonths(ym, 1));
  const today = localDay();
  const thisYm = today.slice(0, 7);
  const [year, month] = ym.split("-").map(Number);
  const line = { select: { productId: true, quantity: true, subtotal: true } } as const;

  const [recurring, expenses, otherIncome, budgets, invoices, posOrders, bills, payments, fleet, payslips, employees, openInvoices, openBills, unpaidPayslips] = await Promise.all([
    ctx.db.finRecurringCost.findMany({ orderBy: [{ active: "desc" }, { name: "asc" }] }),
    ctx.db.finExpense.findMany({ where: { spentOn: { gte: from, lt: to } }, orderBy: { spentOn: "desc" } }),
    ctx.db.finIncome.findMany({ where: { receivedOn: { gte: from, lt: monthStart(addMonths(ym, 13)) } }, orderBy: { receivedOn: "desc" } }),
    ctx.db.finBudget.findMany({ where: { year, month } }),
    // Las líneas se leen a través de la factura (filtrada por empresa), nunca sueltas
    ctx.db.invoice.findMany({
      where: { issuedAt: { gte: fromL, lt: toL }, status: { in: ["issued", "paid"] } },
      select: { id: true, number: true, type: true, subtotal: true, issuedAt: true, customerId: true, customer: { select: { name: true } }, lines: line },
    }),
    ctx.db.posOrder.findMany({
      where: { createdAt: { gte: fromL, lt: toL }, status: { in: POS_SOLD } },
      select: { id: true, subtotal: true, createdAt: true, customerId: true, customerName: true, refundOfId: true, lines: line },
    }),
    ctx.db.bill.findMany({ where: { issuedAt: { gte: fromL, lt: toL }, status: { not: "void" } }, select: { subtotal: true, issuedAt: true } }),
    // Desde la medianoche UTC del 1: un pago con fecha de calendario del día 1 también entra (ver civilOrLocalYm)
    ctx.db.payment.findMany({ where: { date: { gte: monthStart(ym), lt: toL }, direction: "INBOUND" }, select: { amount: true, date: true } }),
    ctx.db.transportCost.findMany({ where: { date: { gte: fromL, lt: toL } }, select: { amount: true, date: true } }),
    ctx.db.payslip.findMany({ where: { period: { gte: months[0], lt: `${addMonths(ym, 1)}` } }, select: { period: true, grossAmount: true, employeeId: true } }),
    // También quienes se retiraron en el periodo: su nómina de esos meses cuenta
    ctx.db.employee.findMany({
      where: { salaryAmount: { not: null }, OR: [{ status: { in: ["ACTIVE", "ON_LEAVE"] } }, { terminationDate: { gte: from } }] },
      select: { id: true, status: true, contractType: true, salaryAmount: true, salaryPeriod: true, arlRiskLevel: true, transportAllowance: true, paysOwnSocialSecurity: true,
        bonusAmount: true, paymentFrequency: true, payWindows: true, hireDate: true, terminationDate: true },
    }),
    ctx.db.invoice.findMany({ where: { type: { in: ["OUT_INVOICE", "OUT_DEBIT"] }, status: "issued" }, select: { balance: true } }),
    ctx.db.bill.findMany({ where: { status: "posted" }, select: { id: true, number: true, balance: true, dueDate: true, supplier: { select: { name: true } } } }),
    ctx.db.payslip.findMany({ where: { isPaid: false, paymentDueDate: { not: null } }, select: { netAmount: true, paymentDueDate: true, period: true } }),
  ]);
  // Parámetros de nómina de la empresa (salario mínimo, auxilio, exoneración)
  const settings = (await prisma.organization.findUnique({ where: { id: ctx.orgId }, select: { settings: true } }))?.settings;

  const rec = recurring.map((r) => ({ ...r, amount: n(r.amount) }));
  const inMonth = (d: Date, m: string) => ymOf(d) === m; // columnas @db.Date
  const inMonthL = (d: Date, m: string) => civilOrLocalYm(d) === m; // columnas con hora (o fecha de calendario a medianoche UTC)

  /**
   * Nómina de un mes = lo que le cuesta a la empresa (salario, auxilio, seguridad social, parafiscales y provisión de
   * prestaciones).
   *  - Meses pasados: lo que de verdad se liquidó. El devengado sale de los desprendibles del mes (con horas extra,
   *    incapacidades y días reales); como el desprendible no guarda los aportes del empleador, se le suma la carga
   *    prestacional en la misma proporción que tiene la ficha de esa persona (costo empresa ÷ devengado de la ficha).
   *    Así un aumento de salario de hoy no cambia la nómina de meses ya pagados.
   *  - Mes actual y futuros: todos los vinculados, desde su ficha y proporcional a los días; queda "estimada"
   *    mientras no haya desprendibles.
   * Un desprendible de alguien sin salario en la ficha suma solo su devengado.
   */
  const payrollOf = (m: string) => {
    const slips = payslips.filter((p) => p.period.startsWith(m));
    const params = payrollParams(settings, Number(m.slice(0, 4)));
    const grossBy = new Map<string, number>();
    for (const p of slips) grossBy.set(p.employeeId, (grossBy.get(p.employeeId) ?? 0) + n(p.grossAmount));
    const byId = new Map(employees.map((e) => [e.id, e]));
    let amount = 0;
    if (m < thisYm) {
      for (const [id, gross] of grossBy) {
        const e = byId.get(id);
        const c = e ? monthlyCost(payProfile(e), params) : null;
        // Devengado mensual de la ficha: neto + descuentos de ley (empleados) o el pago completo (contratistas, aprendices)
        const fileGross = c ? c.employeeNet + (c.kind === "employee" ? (c.reference[0]?.amount ?? 0) : 0) : 0;
        amount += c && fileGross > 0 ? Math.round(gross * (c.company / fileGross)) : gross;
      }
    } else {
      const counted = employees.filter((e) => e.status !== "TERMINATED" || grossBy.has(e.id));
      amount += sumBy(counted, (e) => monthCost(payProfile(e), params, m)?.cost ?? 0);
      const known = new Set(counted.map((e) => e.id));
      amount += sumBy(slips.filter((p) => !known.has(p.employeeId)), (p) => n(p.grossAmount));
    }
    return { amount, estimated: m >= thisYm && amount > 0 && !slips.length };
  };

  /**
   * Costos de un mes por categoría.
   *  - `actual`: lo ejecutado (gastos registrados, compras, flota y nómina).
   *  - `by`: lo ejecutado + gastos fijos que vencen en el mes y aún no se pagan (desde el mes actual).
   */
  const costsOf = (m: string) => {
    const actual: Record<string, number> = {};
    const add = (to: Record<string, number>, cat: string, v: number) => { if (v) to[cat] = (to[cat] ?? 0) + v; };
    const ex = expenses.filter((e) => inMonth(e.spentOn, m));
    // Sin el IVA descontable, igual que las facturas de proveedor (se cuentan por su subtotal)
    for (const e of ex) add(actual, e.category, netOf(e));
    add(actual, "purchases", sumBy(bills.filter((b) => inMonthL(b.issuedAt, m)), (b) => n(b.subtotal)));
    add(actual, "fleet", sumBy(fleet.filter((f) => inMonthL(f.date, m)), (f) => n(f.amount)));
    const payroll = payrollOf(m);
    add(actual, "payroll", payroll.amount);
    const by = { ...actual };
    const paid = new Set(ex.map((e) => e.recurringId).filter(Boolean));
    const pending = m >= thisYm ? rec.filter((r) => dueInMonth(r, m) && !paid.has(r.id)) : [];
    for (const r of pending) add(by, r.category, r.amount);
    const total = Object.values(by).reduce((a, b) => a + b, 0);
    const actualTotal = Object.values(actual).reduce((a, b) => a + b, 0);
    return { by, actual, total, actualTotal, pendingTotal: total - actualTotal, pending, payrollEstimated: payroll.estimated };
  };

  /**
   * Ingresos de un mes: facturas (sin IVA, menos notas crédito) + ventas de caja (sin IVA, menos devoluciones) + otros ingresos recibidos.
   * Aportes de socios y préstamos recibidos van aparte (`cashIn`): entran a caja pero no son ingreso.
   */
  const incomeOf = (m: string) => {
    const inv = invoices.filter((i) => inMonthL(i.issuedAt, m));
    const invoiced = sumBy(inv, (i) => (i.type === "OUT_REFUND" ? -1 : 1) * n(i.subtotal));
    // Las devoluciones de caja son órdenes con valores negativos: la suma ya es neta
    const pos = sumBy(posOrders.filter((o) => inMonthL(o.createdAt, m)), (o) => n(o.subtotal));
    const of = (status: string, real: boolean) => sumBy(otherIncome.filter((i) => i.status === status && inMonth(i.receivedOn, m) && isRealIncome(i.kind) === real), (i) => n(i.amount));
    const other = of("received", true);
    const scheduled = of("scheduled", true);
    return { invoiced, pos, other, scheduled, cashIn: of("received", false), cashInScheduled: of("scheduled", false), total: invoiced + pos + other };
  };

  const cost = costsOf(ym);
  const income = incomeOf(ym);
  const trend = months.map((m) => ({ m, income: incomeOf(m).total, cost: costsOf(m).total }));

  /* Próximos pagos (30 días) */
  const horizon = localDay(new Date(Date.now() + 30 * 86_400_000));
  const nextYms = [thisYm, addMonths(thisYm, 1)];
  const paidNow = new Set(
    (await ctx.db.finExpense.findMany({ where: { spentOn: { gte: monthStart(thisYm), lt: monthStart(addMonths(thisYm, 2)) }, recurringId: { not: null } }, select: { recurringId: true, spentOn: true } }))
      .map((e) => `${e.recurringId}:${ymOf(e.spentOn)}`),
  );
  const upcoming: Upcoming[] = [
    ...rec.flatMap((r) =>
      nextYms
        .map((m) => ({ m, due: dueInMonth(r, m) }))
        .filter((x): x is { m: string; due: string } => !!x.due && x.due >= today && x.due <= horizon && !paidNow.has(`${r.id}:${x.m}`))
        .map((x) => ({ date: x.due, label: r.name, detail: CATEGORY_LABEL[r.category] ?? r.category, amount: r.amount, kind: "fixed" as const, href: "/finance/fixed" })),
    ),
    ...openBills
      .filter((b) => n(b.balance) > 0 && civilOrLocalDay(b.dueDate) <= horizon)
      .map((b) => ({ date: civilOrLocalDay(b.dueDate), label: b.supplier.name, detail: `Factura ${b.number}`, amount: n(b.balance), kind: "bill" as const, href: "/invoicing/bills" })),
    ...unpaidPayslips
      .filter((p) => civilOrLocalDay(p.paymentDueDate!) <= horizon)
      .reduce<Upcoming[]>((acc, p) => {
        const d = civilOrLocalDay(p.paymentDueDate!);
        const row = acc.find((x) => x.date === d);
        if (row) row.amount += n(p.netAmount);
        else acc.push({ date: d, label: "Nómina", detail: `Periodo ${p.period}`, amount: n(p.netAmount), kind: "payroll", href: "/hr/payroll" });
        return acc;
      }, []),
  ].sort((a, b) => a.date.localeCompare(b.date));

  /*
   * Rentabilidad (12 meses). Costo de lo vendido = cantidad × costo promedio ponderado actual del producto
   * (se actualiza con cada compra recibida); las notas crédito y devoluciones de caja con producto lo restan.
   */
  const productIds = [...new Set([...invoices.flatMap((i) => i.lines), ...posOrders.flatMap((o) => o.lines)].map((l) => l.productId).filter((x): x is string => !!x))];
  const [yearExpenses, products] = await Promise.all([
    ctx.db.finExpense.findMany({ where: { spentOn: { gte: from, lt: to }, customerId: { not: null } }, select: { customerId: true, amount: true, taxAmount: true } }),
    productIds.length ? ctx.db.product.findMany({ where: { id: { in: productIds } }, select: { id: true, sku: true, name: true, cost: true, kind: true } }) : [],
  ]);
  const productById = new Map(products.map((p) => [p.id, p]));
  // Combo que se arma al vender: cuesta lo que sus componentes (misma regla que Ventas y Analytics)
  const costs = await unitCosts(ctx.db, products);
  const unitCost = (id: string | null) => (id ? costs.get(id) ?? n(productById.get(id)?.cost) : 0);

  const byProduct = new Map<string, ProductProfit>();
  /** Suma una línea vendida (sign −1 en notas crédito: sus líneas vienen en positivo). Devuelve su costo. */
  const sold = (l: { productId: string | null; quantity: unknown; subtotal: unknown }, sign: number) => {
    const qty = sign * n(l.quantity), sales = sign * n(l.subtotal), cogs = qty * unitCost(l.productId);
    const id = l.productId && productById.has(l.productId) ? l.productId : "";
    let r = byProduct.get(id);
    if (!r) {
      const p = productById.get(id);
      byProduct.set(id, (r = { id, sku: p?.sku ?? "", name: p?.name ?? "Sin producto (servicios y notas crédito por valor)", qty: 0, sales: 0, cogs: 0, margin: 0 }));
    }
    r.qty += qty; r.sales += sales; r.cogs += cogs; r.margin = r.sales - r.cogs;
    return cogs;
  };

  const byCustomer = new Map<string, CustomerProfit>();
  const row = (id: string, name = "") => {
    let r = byCustomer.get(id);
    if (!r) byCustomer.set(id, (r = { id, name, invoiced: 0, pos: 0, other: 0, cogs: 0, direct: 0, invoices: 0, revenue: 0, grossMargin: 0, margin: 0 }));
    if (name && !r.name) r.name = name;
    return r;
  };
  for (const i of invoices) {
    const sign = i.type === "OUT_REFUND" ? -1 : 1;
    const r = row(i.customerId, i.customer.name);
    r.invoiced += sign * n(i.subtotal);
    if (i.type === "OUT_INVOICE") r.invoices++;
    for (const l of i.lines) r.cogs += sold(l, sign);
  }
  /** Ventas de caja sin cliente registrado (consumidor final) se agrupan aparte. */
  const WALK_IN = "";
  for (const o of posOrders) {
    const r = row(o.customerId ?? WALK_IN, o.customerId ? o.customerName : "Ventas de caja sin cliente");
    r.pos += n(o.subtotal);
    for (const l of o.lines) r.cogs += sold(l, 1); // las devoluciones ya traen cantidades y valores negativos
  }
  for (const i of otherIncome) if (i.customerId && i.status === "received" && i.receivedOn < to && isRealIncome(i.kind)) row(i.customerId).other += n(i.amount);
  for (const e of yearExpenses) row(e.customerId!).direct += netOf(e);
  const missing = [...byCustomer.values()].filter((r) => !r.name && r.id).map((r) => r.id);
  if (missing.length) {
    for (const c of await ctx.db.customer.findMany({ where: { id: { in: missing } }, select: { id: true, name: true } })) row(c.id).name = c.name;
  }
  const r2 = (v: number) => Math.round(v * 100) / 100;
  const profitability = [...byCustomer.values()]
    .map((r) => {
      const revenue = r.invoiced + r.pos + r.other;
      return { ...r, cogs: r2(r.cogs), revenue, grossMargin: r2(revenue - r.cogs), margin: r2(revenue - r.cogs - r.direct) };
    })
    .sort((a, b) => b.revenue - a.revenue);
  const productProfitability = [...byProduct.values()]
    .map((r) => ({ ...r, cogs: r2(r.cogs), margin: r2(r.sales - r.cogs) }))
    .sort((a, b) => b.sales - a.sales);

  return {
    ym, months, today,
    recurring: rec,
    expenses: expenses.filter((e) => inMonth(e.spentOn, ym)).map((e) => ({ ...e, amount: n(e.amount), taxAmount: n(e.taxAmount), net: netOf(e) })),
    otherIncome: otherIncome.map((i) => ({ ...i, amount: n(i.amount) })),
    invoices: invoices.filter((i) => inMonthL(i.issuedAt, ym)).map((i) => ({ id: i.id, number: i.number, type: i.type, issuedAt: i.issuedAt, customerId: i.customerId, customer: i.customer, subtotal: n(i.subtotal) })),
    budget: Object.fromEntries(budgets.map((b) => [b.category, n(b.amount)])) as Record<string, number>,
    cost, income, trend, upcoming, profitability, productProfitability,
    collected: sumBy(payments.filter((p) => civilOrLocalYm(p.date) === ym), (p) => n(p.amount)),
    receivable: sumBy(openInvoices, (i) => n(i.balance)),
    payable: sumBy(openBills, (b) => n(b.balance)),
    // Solo los vigentes en el mes: ni los que empiezan después ni los ya terminados
    fixedMonthly: sumBy(rec.filter((r) => r.active && ymOf(r.startOn) <= ym && (!r.endOn || ymOf(r.endOn) >= ym)), monthlyEquivalent),
  };
}

export type FinanceData = Awaited<ReturnType<typeof loadFinance>>;

/* ─────────────────────────────── Escritura ─────────────────────────────── */

/** Valor en pesos: acepta números o texto con formato colombiano ("1.500.000", "$ 2.350,50"). */
export const money = (v: unknown, field = "amount") => {
  let x: number;
  if (typeof v === "number") x = v;
  else {
    try {
      x = parseAmount(String(v ?? ""));
    } catch {
      throw new ValidationError({ [field]: "Escribe un valor válido, por ejemplo 1.500.000" });
    }
  }
  if (!Number.isFinite(x) || x < 0) throw new ValidationError({ [field]: "El valor debe ser un número mayor o igual a cero" });
  return Math.round(x * 100) / 100;
};
const ymd = (v: unknown, field: string) => {
  const s = String(v ?? "");
  if (parseDateKey(s) !== s) throw new ValidationError({ [field]: "Fecha inválida" });
  return dayDate(s);
};
const category = (v: unknown, allowAuto = false) => {
  const c = String(v ?? "");
  const def = FIN_CATEGORIES.find((x) => x.id === c);
  if (!CATEGORY_IDS.has(c) || (!allowAuto && def && "auto" in def && def.auto)) throw new ValidationError({ category: "Categoría inválida" });
  return c;
};
async function customerOrNull(ctx: ExecContext, id: unknown, db: ExecContext["db"] = ctx.db) {
  const s = String(id ?? "");
  if (!s) return null;
  // ctx.db filtra por organización: un id de otra empresa no se encuentra
  const c = await db.customer.findUnique({ where: { id: s }, select: { id: true } });
  if (!c) throw new ValidationError({ customerId: "Cliente no encontrado" });
  return c.id;
}

export type ExpenseInput = {
  spentOn: string; category: string; amount: unknown; vendor?: string; description?: string; customerId?: string; recurringId?: string;
  /** IVA descontable incluido en `amount`. Si viene `taxRate` (19, 5, 0) se calcula con la tarifa y manda. */
  taxAmount?: unknown; taxRate?: unknown;
  /** Proveedor registrado (con NIT); si viene, `vendor` toma su nombre. */
  supplierId?: string;
  /** Diario de banco o caja del que salió la plata (vacío = banco por defecto). */
  journalId?: string;
  /** false = quedó debiéndose (a crédito). Por defecto pagado. */
  paid?: unknown;
};

const yes = (v: unknown) => v === true || v === "1" || v === "true" || v === "on" || v === "paid";
const blank = (v: unknown) => v == null || String(v).trim() === "";

/** Fecha de cierre contable (Contabilidad → bloqueo de periodo); null si no hay. */
async function lockDateOf(ctx: ExecContext, db: TenantDb = ctx.db) {
  return (await db.accountingConfig.findUnique({ where: { organizationId: ctx.orgId }, select: { lockDate: true } }))?.lockDate ?? null;
}
/** Un gasto o ingreso con fecha en periodo cerrado ya está en la contabilidad cerrada: no se cambia ni se borra. */
async function assertOpenPeriod(ctx: ExecContext, d: Date, field: string, db: TenantDb = ctx.db) {
  const lock = await lockDateOf(ctx, db);
  if (lock && d.getTime() <= lock.getTime()) {
    throw new ValidationError({ [field]: `El periodo contable está cerrado hasta el ${lock.toISOString().slice(0, 10)}: este registro ya no se puede cambiar ni eliminar. Si hay un error, corrígelo con un asiento en Contabilidad.` });
  }
}

/** Diario de banco o caja activo de la empresa (vacío = null, el banco por defecto). */
async function cashJournalOrNull(db: TenantDb, id: unknown) {
  const s = String(id ?? "");
  if (!s) return null;
  const j = await db.journal.findFirst({ where: { id: s, type: { in: ["BANK", "CASH"] }, active: true }, select: { id: true } });
  if (!j) throw new ValidationError({ journalId: "Elige un banco o caja activo" });
  return j.id;
}

/** Valida y arma los datos de un gasto (sin recurringId ni autor). */
async function expenseData(ctx: ExecContext, db: TenantDb, d: ExpenseInput) {
  const amount = money(d.amount);
  if (!amount) throw new ValidationError({ amount: "El valor del gasto debe ser mayor que cero" });
  let taxAmount = 0;
  // La tarifa elegida manda (calcula el IVA incluido); si no, el valor de IVA escrito
  if (!blank(d.taxRate)) {
    const rate = Number(d.taxRate);
    if (![0, 5, 19].includes(rate)) throw new ValidationError({ taxRate: "Tarifa de IVA inválida (19 %, 5 % o 0 %)" });
    taxAmount = ivaIncluded(amount, rate);
  } else if (!blank(d.taxAmount)) taxAmount = money(d.taxAmount, "taxAmount");
  if (taxAmount > 0 && taxAmount >= amount) throw new ValidationError({ taxAmount: "El IVA debe ser menor que el valor total del gasto (el valor incluye el IVA)" });
  let vendor = d.vendor?.trim().slice(0, 200) ?? "";
  let supplierId: string | null = null;
  if (!blank(d.supplierId)) {
    const s = await db.supplier.findUnique({ where: { id: String(d.supplierId) }, select: { id: true, name: true } });
    if (!s) throw new ValidationError({ supplierId: "Proveedor no encontrado" });
    supplierId = s.id;
    vendor = s.name.slice(0, 200);
  }
  const paid = d.paid === undefined ? true : yes(d.paid);
  return {
    spentOn: ymd(d.spentOn, "spentOn"), category: category(d.category), amount, taxAmount, vendor, supplierId, paid,
    // A crédito no salió plata de ningún banco: queda como cuenta por pagar
    journalId: paid ? await cashJournalOrNull(db, d.journalId) : null,
    description: d.description?.trim().slice(0, 500) ?? "", customerId: await customerOrNull(ctx, d.customerId, db),
  };
}

async function insertExpense(ctx: ExecContext, db: TenantDb, d: ExpenseInput, recurringId: string | null) {
  return db.finExpense.create({ data: { organizationId: ctx.orgId, ...(await expenseData(ctx, db, d)), recurringId, createdById: ctx.actorId } });
}

export async function createExpense(ctx: ExecContext, d: ExpenseInput) {
  // Un gasto de un gasto fijo solo nace por payRecurring (que valida el mes y evita duplicados)
  if (d.recurringId) return payRecurring(ctx, d.recurringId, String(d.spentOn ?? "").slice(0, 7));
  const e = await insertExpense(ctx, ctx.db, d, null);
  await emitEvent(ctx, "FinExpenseCreated", "fin_expense", e.id, { category: e.category, amount: Number(e.amount) });
  return e;
}

/**
 * Registra el pago de la cuota de un gasto fijo en un mes (crea el gasto enlazado).
 * Una sola vez por gasto fijo y mes, aunque se haga doble clic o dos personas lo marquen a la vez;
 * un gasto fijo pausado, terminado o sin cuota ese mes no genera pagos.
 */
export async function payRecurring(ctx: ExecContext, recurringId: string, ym: string) {
  if (!isYm(ym)) throw new ValidationError({ month: "Mes inválido" });
  const r = await ctx.db.finRecurringCost.findUnique({ where: { id: recurringId } });
  if (!r) throw new ValidationError({ recurringId: "Gasto fijo no encontrado" });
  if (!r.active) throw new ValidationError({ recurringId: "Este gasto fijo está pausado: reactívalo para registrar pagos" });
  const due = dueInMonth({ ...r, amount: Number(r.amount) }, ym);
  if (!due) throw new ValidationError({ month: `${r.name} no tiene cuota en ${monthLabel(ym)}` });
  const e = await ctx.db.$transaction(async (t) => {
    await t.$queryRaw`SELECT pg_advisory_xact_lock(hashtext(${`fin-recurring:${recurringId}:${ym}`}))::text`;
    const db = t as unknown as TenantDb;
    const already = await db.finExpense.findFirst({ where: { recurringId, spentOn: { gte: monthStart(ym), lt: monthStart(addMonths(ym, 1)) } }, select: { id: true } });
    if (already) throw new ValidationError({ month: "Esta cuota ya está registrada como pagada" });
    return insertExpense(ctx, db, { spentOn: due, category: r.category, amount: Number(r.amount), vendor: r.vendor, description: r.name }, recurringId);
  });
  await emitEvent(ctx, "FinExpenseCreated", "fin_expense", e.id, { category: e.category, amount: Number(e.amount) });
  return e;
}

const ATT_EXPENSE = "att:fin_expense";

/**
 * Corrige un gasto (todos sus campos), salvo que su fecha (la de antes o la nueva) caiga en un periodo contable cerrado.
 *
 * Si ya estaba contabilizado, en una sola transacción se reversa su asiento (queda el rastro) y el gasto se vuelve a
 * crear con los datos corregidos y un id nuevo: la reversión conserva la llave de origen del asiento viejo, así que
 * el id nuevo es lo que permite que la próxima sincronización lo contabilice de nuevo con los datos buenos.
 * El gasto nuevo conserva el gasto fijo, el autor y la fecha de registro; sus soportes y su actividad pasan con él.
 * Si aún no estaba contabilizado, se actualiza en su lugar. Devuelve el gasto (con su id, nuevo o no).
 */
export async function updateExpense(ctx: ExecContext, id: string, d: ExpenseInput) {
  const old = await ctx.db.finExpense.findUnique({ where: { id } });
  if (!old) throw new ValidationError({ id: "El gasto ya no existe" });
  await assertOwnExpense(ctx, id);
  await assertOpenPeriod(ctx, old.spentOn, "spentOn");
  const e = await ctx.db.$transaction(async (t) => {
    const tx = t as unknown as TenantDb;
    await t.$queryRaw`SELECT pg_advisory_xact_lock(hashtext(${`fin-expense:${id}`}))::text`;
    const data = await expenseData(ctx, tx, d);
    await assertOpenPeriod(ctx, data.spentOn, "spentOn", tx);
    if (old.recurringId && ymOf(data.spentOn) !== ymOf(old.spentOn)) {
      throw new ValidationError({ spentOn: "Es la cuota de un gasto fijo: la fecha debe quedar en el mismo mes" });
    }
    // Primero se cambia el gasto (toma su fila): una sincronización en curso espera y lee los datos nuevos
    const updated = await tx.finExpense.update({ where: { id }, data });
    const rev = await reverseSourceEntry(ctx, tx, "fin_expense", id, { memo: "Gasto corregido en Finanzas" });
    if (!rev) return updated;
    const fresh = await tx.finExpense.create({
      data: { organizationId: ctx.orgId, ...data, recurringId: old.recurringId, createdById: old.createdById, createdAt: old.createdAt },
    });
    await tx.fileObject.updateMany({ where: { entityType: ATT_EXPENSE, entityId: id }, data: { entityId: fresh.id } });
    await tx.activity.updateMany({ where: { entityType: "fin_expense", entityId: id }, data: { entityId: fresh.id } });
    await tx.finExpense.delete({ where: { id } });
    return fresh;
  });
  await emitEvent(ctx, "FinExpenseUpdated", "fin_expense", e.id, { previousId: id === e.id ? undefined : id, category: e.category, amount: Number(e.amount) });
  return e;
}

/** Documento que creó el gasto (legalización o vale de caja menor): se corrige allá para que sus saldos sigan cuadrando. */
export async function expenseOrigin(ctx: ExecContext, id: string): Promise<{ label: string; href: string } | null> {
  const [l, v] = await Promise.all([
    ctx.db.expenseReportLine.findFirst({ where: { finExpenseId: id }, select: { report: { select: { id: true, number: true } } } }),
    ctx.db.pettyCashVoucher.findFirst({ where: { finExpenseId: id }, select: { number: true, fundId: true } }),
  ]);
  if (l) return { label: `la legalización ${l.report.number}`, href: `/finance/expense-reports/${l.report.id}` };
  return v ? { label: `el vale de caja menor ${v.number}`, href: `/finance/petty-cash/${v.fundId}` } : null;
}
async function assertOwnExpense(ctx: ExecContext, id: string) {
  const o = await expenseOrigin(ctx, id);
  if (o) throw new ValidationError({ id: `Este gasto viene de ${o.label}: no se corrige ni se elimina desde Finanzas porque descuadraría lo que se le debe a la persona o a la caja` });
}

/** Elimina un gasto. Si ya estaba contabilizado, reversa su asiento (queda el rastro en Contabilidad). */
export async function deleteExpense(ctx: ExecContext, id: string) {
  const e = await ctx.db.finExpense.findUnique({ where: { id }, select: { id: true, spentOn: true } });
  if (!e) throw new ValidationError({ id: "El gasto ya no existe" });
  await assertOwnExpense(ctx, id);
  await assertOpenPeriod(ctx, e.spentOn, "id");
  await ctx.db.$transaction(async (t) => {
    const tx = t as unknown as TenantDb;
    await t.$queryRaw`SELECT pg_advisory_xact_lock(hashtext(${`fin-expense:${id}`}))::text`;
    // Primero se borra (la sincronización ya no lo encuentra) y luego se reversa su asiento, todo o nada
    await tx.finExpense.deleteMany({ where: { id } });
    await tx.fileObject.deleteMany({ where: { entityType: ATT_EXPENSE, entityId: id } });
    await reverseSourceEntry(ctx, tx, "fin_expense", id, { memo: "Gasto eliminado en Finanzas" });
  });
}

export async function saveRecurring(ctx: ExecContext, d: { id?: string; name: string; category: string; amount: unknown; frequency: string; dueDay: unknown; startOn: string; endOn?: string; vendor?: string; notes?: string }) {
  if (!d.name?.trim()) throw new ValidationError({ name: "Nombre obligatorio" });
  if (!(d.frequency in FREQ_MONTHS)) throw new ValidationError({ frequency: "Frecuencia inválida" });
  if (!money(d.amount)) throw new ValidationError({ amount: "El valor debe ser mayor que cero" });
  const dueDay = Math.trunc(Number(d.dueDay));
  if (!(dueDay >= 1 && dueDay <= 31)) throw new ValidationError({ dueDay: "El día de pago va de 1 a 31" });
  const startOn = ymd(`${String(d.startOn).slice(0, 7)}-01`, "startOn");
  const endOn = d.endOn ? ymd(`${String(d.endOn).slice(0, 7)}-01`, "endOn") : null;
  if (endOn && endOn < startOn) throw new ValidationError({ endOn: "La fecha final es anterior al inicio" });
  const data = {
    name: d.name.trim(), category: category(d.category), amount: money(d.amount), frequency: d.frequency, dueDay,
    startOn, endOn, vendor: d.vendor?.trim() ?? "", notes: d.notes?.trim() ?? "",
  };
  return d.id
    ? ctx.db.finRecurringCost.update({ where: { id: d.id }, data })
    : ctx.db.finRecurringCost.create({ data: { ...data, organizationId: ctx.orgId, createdById: ctx.actorId } });
}

type IncomeInput = { receivedOn: string; description: string; amount: unknown; status: string; customerId?: string; kind?: string; journalId?: string };

export async function createIncome(ctx: ExecContext, d: IncomeInput) {
  if (!d.description?.trim()) throw new ValidationError({ description: "Describe el ingreso" });
  if (d.status !== "received" && d.status !== "scheduled") throw new ValidationError({ status: "Estado inválido" });
  if (!money(d.amount)) throw new ValidationError({ amount: "El valor debe ser mayor que cero" });
  const kind = d.kind || "other";
  if (!INCOME_KINDS.some((k) => k.id === kind)) throw new ValidationError({ kind: "Tipo de ingreso inválido" });
  return ctx.db.finIncome.create({
    data: {
      organizationId: ctx.orgId, receivedOn: ymd(d.receivedOn, "receivedOn"), description: d.description.trim(), amount: money(d.amount),
      status: d.status, kind, journalId: await cashJournalOrNull(ctx.db, d.journalId), customerId: await customerOrNull(ctx, d.customerId), createdById: ctx.actorId,
    },
  });
}

/** Marca como recibido un ingreso proyectado, con la fecha en que de verdad llegó (por defecto hoy). */
export async function markIncomeReceived(ctx: ExecContext, id: string, receivedOn?: string) {
  const i = await ctx.db.finIncome.findUnique({ where: { id }, select: { status: true } });
  if (!i) throw new ValidationError({ id: "El ingreso ya no existe" });
  if (i.status === "received") throw new ValidationError({ id: "Este ingreso ya está marcado como recibido" });
  const day = ymd(receivedOn || localDay(), "receivedOn");
  await assertOpenPeriod(ctx, day, "receivedOn");
  const r = await ctx.db.finIncome.updateMany({ where: { id, status: "scheduled" }, data: { status: "received", receivedOn: day } });
  if (r.count !== 1) throw new ValidationError({ id: "Otra persona cambió este ingreso. Recarga." });
}

/**
 * Devuelve un ingreso recibido a proyectado (llegó por error). Reversa su asiento; como la reversión conserva la
 * llave de origen, el ingreso se vuelve a crear con id nuevo para que, cuando sí llegue, se contabilice de nuevo.
 */
export async function markIncomeScheduled(ctx: ExecContext, id: string) {
  const old = await ctx.db.finIncome.findUnique({ where: { id } });
  if (!old) throw new ValidationError({ id: "El ingreso ya no existe" });
  if (old.status !== "received") throw new ValidationError({ id: "Este ingreso ya está proyectado" });
  await assertOpenPeriod(ctx, old.receivedOn, "receivedOn");
  return ctx.db.$transaction(async (t) => {
    const tx = t as unknown as TenantDb;
    await t.$queryRaw`SELECT pg_advisory_xact_lock(hashtext(${`fin-income:${id}`}))::text`;
    const updated = await tx.finIncome.update({ where: { id }, data: { status: "scheduled" } });
    const rev = await reverseSourceEntry(ctx, tx, "fin_income", id, { memo: "Ingreso devuelto a proyectado en Finanzas" });
    if (!rev) return updated;
    const fresh = await tx.finIncome.create({
      data: {
        organizationId: ctx.orgId, receivedOn: old.receivedOn, description: old.description, amount: old.amount, status: "scheduled",
        kind: old.kind, journalId: old.journalId, customerId: old.customerId, createdById: old.createdById, createdAt: old.createdAt,
      },
    });
    await tx.finIncome.delete({ where: { id } });
    return fresh;
  });
}

/** Elimina otro ingreso. Si estaba contabilizado, reversa su asiento en la misma transacción. */
export async function deleteIncome(ctx: ExecContext, id: string) {
  const i = await ctx.db.finIncome.findUnique({ where: { id }, select: { receivedOn: true, status: true } });
  if (!i) throw new ValidationError({ id: "El ingreso ya no existe" });
  if (i.status === "received") await assertOpenPeriod(ctx, i.receivedOn, "id");
  await ctx.db.$transaction(async (t) => {
    const tx = t as unknown as TenantDb;
    await t.$queryRaw`SELECT pg_advisory_xact_lock(hashtext(${`fin-income:${id}`}))::text`;
    await tx.finIncome.deleteMany({ where: { id } });
    await reverseSourceEntry(ctx, tx, "fin_income", id, { memo: "Ingreso eliminado en Finanzas" });
  });
}

/** Guarda el presupuesto de un mes: una fila por categoría con valor > 0; las vacías se borran. Todo o nada. */
export async function saveBudget(ctx: ExecContext, ym: string, values: Record<string, unknown>) {
  if (!isYm(ym)) throw new ValidationError({ month: "Mes inválido" });
  const [year, month] = ym.split("-").map(Number);
  // Primero se validan todos los valores: un valor mal escrito no deja el presupuesto a medias
  const rows = FIN_CATEGORIES.map((c) => {
    const raw = values[c.id];
    return { category: c.id, amount: raw === "" || raw == null ? 0 : money(raw, c.id) };
  });
  await ctx.db.$transaction(async (t) => {
    const tx = t as unknown as TenantDb;
    for (const { category: cat, amount } of rows) {
      if (amount > 0) {
        await tx.finBudget.upsert({
          where: { organizationId_year_month_category: { organizationId: ctx.orgId, year, month, category: cat } },
          create: { organizationId: ctx.orgId, year, month, category: cat, amount },
          update: { amount },
        });
      } else {
        await tx.finBudget.deleteMany({ where: { year, month, category: cat } });
      }
    }
  });
}

/** Copia el presupuesto del mes anterior al mes indicado (solo categorías vacías). */
export async function copyBudgetFromPrevious(ctx: ExecContext, ym: string) {
  if (!isYm(ym)) throw new ValidationError({ month: "Mes inválido" });
  const prev = addMonths(ym, -1);
  const [py, pm] = prev.split("-").map(Number);
  const [year, month] = ym.split("-").map(Number);
  const [src, existing] = await Promise.all([
    ctx.db.finBudget.findMany({ where: { year: py, month: pm } }),
    ctx.db.finBudget.findMany({ where: { year, month }, select: { category: true } }),
  ]);
  const has = new Set(existing.map((b) => b.category));
  const rows = src.filter((b) => !has.has(b.category));
  if (!src.length) throw new ValidationError({ month: `No hay presupuesto en ${monthLabel(prev)} para copiar` });
  if (rows.length) await ctx.db.finBudget.createMany({ data: rows.map((b) => ({ organizationId: ctx.orgId, year, month, category: b.category, amount: b.amount })), skipDuplicates: true });
  return rows.length;
}

/** Opciones de los formularios de gastos e ingresos: clientes, proveedores registrados y bancos o cajas activos (el banco primero). */
export async function financeFormOptions(ctx: ExecContext) {
  const [customers, suppliers, journals] = await Promise.all([
    ctx.db.customer.findMany({ select: { id: true, name: true }, orderBy: { name: "asc" } }),
    ctx.db.supplier.findMany({ where: { active: true }, select: { id: true, name: true, taxId: true }, orderBy: { name: "asc" } }),
    ctx.db.journal.findMany({ where: { type: { in: ["BANK", "CASH"] }, active: true }, select: { id: true, name: true, type: true, code: true }, orderBy: [{ type: "asc" }, { code: "asc" }] }),
  ]);
  return { customers, suppliers, journals };
}
export type FinanceFormOptions = Awaited<ReturnType<typeof financeFormOptions>>;

/** ¿La fecha cae en un periodo contable cerrado? (para mostrar el gasto como solo lectura). */
export async function inClosedPeriod(ctx: ExecContext, d: Date) {
  const lock = await lockDateOf(ctx);
  return lock && d.getTime() <= lock.getTime() ? lock : null;
}
