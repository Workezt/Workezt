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
import type { ExecContext } from "@/lib/core/context";
import { emitEvent } from "@/lib/core/events";
import { registerPayment as pay } from "./invoicing";
import { parseAmount, reverseEntry } from "./accounting";
import { ValidationError } from "./crm";
import { unitCosts } from "./unit-cost";
import { monthCost, payrollParams } from "./payroll";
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
   * prestaciones), calculado desde la ficha de cada persona y proporcional a los días vinculada (ver payroll.ts).
   *  - Meses pasados: solo quienes tienen desprendible en ese mes (lo que de verdad se pagó).
   *  - Mes actual y futuros: todos los vinculados; queda "estimada" mientras no haya desprendibles.
   * Un desprendible de alguien sin salario en la ficha suma su devengado.
   */
  const payrollOf = (m: string) => {
    const slips = payslips.filter((p) => p.period.startsWith(m));
    const params = payrollParams(settings, Number(m.slice(0, 4)));
    const withSlip = new Set(slips.map((p) => p.employeeId));
    const counted = employees.filter((e) => (m < thisYm ? withSlip.has(e.id) : e.status !== "TERMINATED" || withSlip.has(e.id)));
    const fromFile = sumBy(counted, (e) => monthCost(payProfile(e), params, m)?.cost ?? 0);
    const known = new Set(counted.map((e) => e.id));
    const loose = sumBy(slips.filter((p) => !known.has(p.employeeId)), (p) => n(p.grossAmount));
    const amount = fromFile + loose;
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
    for (const e of ex) add(actual, e.category, n(e.amount));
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

  /** Ingresos de un mes: facturas (sin IVA, menos notas crédito) + ventas de caja (sin IVA, menos devoluciones) + otros ingresos recibidos. */
  const incomeOf = (m: string) => {
    const inv = invoices.filter((i) => inMonthL(i.issuedAt, m));
    const invoiced = sumBy(inv, (i) => (i.type === "OUT_REFUND" ? -1 : 1) * n(i.subtotal));
    // Las devoluciones de caja son órdenes con valores negativos: la suma ya es neta
    const pos = sumBy(posOrders.filter((o) => inMonthL(o.createdAt, m)), (o) => n(o.subtotal));
    const other = sumBy(otherIncome.filter((i) => i.status === "received" && inMonth(i.receivedOn, m)), (i) => n(i.amount));
    const scheduled = sumBy(otherIncome.filter((i) => i.status === "scheduled" && inMonth(i.receivedOn, m)), (i) => n(i.amount));
    return { invoiced, pos, other, scheduled, total: invoiced + pos + other };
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
    ctx.db.finExpense.findMany({ where: { spentOn: { gte: from, lt: to }, customerId: { not: null } }, select: { customerId: true, amount: true } }),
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
  for (const i of otherIncome) if (i.customerId && i.status === "received" && i.receivedOn < to) row(i.customerId).other += n(i.amount);
  for (const e of yearExpenses) row(e.customerId!).direct += n(e.amount);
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
    expenses: expenses.filter((e) => inMonth(e.spentOn, ym)).map((e) => ({ ...e, amount: n(e.amount) })),
    otherIncome: otherIncome.map((i) => ({ ...i, amount: n(i.amount) })),
    invoices: invoices.filter((i) => inMonthL(i.issuedAt, ym)).map((i) => ({ id: i.id, number: i.number, type: i.type, issuedAt: i.issuedAt, customerId: i.customerId, customer: i.customer, subtotal: n(i.subtotal) })),
    budget: Object.fromEntries(budgets.map((b) => [b.category, n(b.amount)])) as Record<string, number>,
    cost, income, trend, upcoming, profitability, productProfitability,
    collected: sumBy(payments.filter((p) => civilOrLocalYm(p.date) === ym), (p) => n(p.amount)),
    receivable: sumBy(openInvoices, (i) => n(i.balance)),
    payable: sumBy(openBills, (b) => n(b.balance)),
    fixedMonthly: sumBy(rec.filter((r) => r.active && (!r.endOn || ymOf(r.endOn) >= ym)), monthlyEquivalent),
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
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) throw new ValidationError({ [field]: "Fecha inválida" });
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

type ExpenseInput = { spentOn: string; category: string; amount: unknown; vendor?: string; description?: string; customerId?: string; recurringId?: string };

async function insertExpense(ctx: ExecContext, db: ExecContext["db"], d: ExpenseInput, recurringId: string | null) {
  return db.finExpense.create({
    data: {
      organizationId: ctx.orgId, spentOn: ymd(d.spentOn, "spentOn"), category: category(d.category), amount: money(d.amount),
      vendor: d.vendor?.trim().slice(0, 200) ?? "", description: d.description?.trim().slice(0, 500) ?? "", customerId: await customerOrNull(ctx, d.customerId, db),
      recurringId, createdById: ctx.actorId,
    },
  });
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
  const e = await ctx.db.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtext(${`fin-recurring:${recurringId}:${ym}`}))::text`;
    const db = tx as unknown as ExecContext["db"];
    const already = await db.finExpense.findFirst({ where: { recurringId, spentOn: { gte: monthStart(ym), lt: monthStart(addMonths(ym, 1)) } }, select: { id: true } });
    if (already) throw new ValidationError({ month: "Esta cuota ya está registrada como pagada" });
    return insertExpense(ctx, db, { spentOn: due, category: r.category, amount: Number(r.amount), vendor: r.vendor, description: r.name }, recurringId);
  });
  await emitEvent(ctx, "FinExpenseCreated", "fin_expense", e.id, { category: e.category, amount: Number(e.amount) });
  return e;
}

/** Elimina un gasto. Si ya estaba contabilizado, reversa su asiento (queda el rastro en Contabilidad). */
export async function deleteExpense(ctx: ExecContext, id: string) {
  const e = await ctx.db.finExpense.findUnique({ where: { id }, select: { id: true } });
  if (!e) throw new ValidationError({ id: "El gasto ya no existe" });
  const entry = await ctx.db.journalEntry.findFirst({ where: { sourceType: "fin_expense", sourceId: id, status: "posted" }, select: { id: true } });
  if (entry) await reverseEntry(ctx, entry.id);
  await ctx.db.finExpense.deleteMany({ where: { id } });
}

export async function saveRecurring(ctx: ExecContext, d: { id?: string; name: string; category: string; amount: unknown; frequency: string; dueDay: unknown; startOn: string; endOn?: string; vendor?: string; notes?: string }) {
  if (!d.name?.trim()) throw new ValidationError({ name: "Nombre obligatorio" });
  if (!(d.frequency in FREQ_MONTHS)) throw new ValidationError({ frequency: "Frecuencia inválida" });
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

export async function createIncome(ctx: ExecContext, d: { receivedOn: string; description: string; amount: unknown; status: string; customerId?: string }) {
  if (!d.description?.trim()) throw new ValidationError({ description: "Describe el ingreso" });
  if (d.status !== "received" && d.status !== "scheduled") throw new ValidationError({ status: "Estado inválido" });
  return ctx.db.finIncome.create({
    data: {
      organizationId: ctx.orgId, receivedOn: ymd(d.receivedOn, "receivedOn"), description: d.description.trim(), amount: money(d.amount),
      status: d.status, customerId: await customerOrNull(ctx, d.customerId), createdById: ctx.actorId,
    },
  });
}

/** Guarda el presupuesto de un mes: una fila por categoría con valor > 0; las vacías se borran. */
export async function saveBudget(ctx: ExecContext, ym: string, values: Record<string, unknown>) {
  if (!isYm(ym)) throw new ValidationError({ month: "Mes inválido" });
  const [year, month] = ym.split("-").map(Number);
  for (const c of FIN_CATEGORIES) {
    const raw = values[c.id];
    const amount = raw === "" || raw == null ? 0 : money(raw, c.id);
    if (amount > 0) {
      await ctx.db.finBudget.upsert({
        where: { organizationId_year_month_category: { organizationId: ctx.orgId, year, month, category: c.id } },
        create: { organizationId: ctx.orgId, year, month, category: c.id, amount },
        update: { amount },
      });
    } else {
      await ctx.db.finBudget.deleteMany({ where: { year, month, category: c.id } });
    }
  }
}

/** Copia el presupuesto del mes anterior al mes indicado (solo categorías vacías). */
export async function copyBudgetFromPrevious(ctx: ExecContext, ym: string) {
  const prev = addMonths(ym, -1);
  const [py, pm] = prev.split("-").map(Number);
  const [year, month] = ym.split("-").map(Number);
  const [src, existing] = await Promise.all([
    ctx.db.finBudget.findMany({ where: { year: py, month: pm } }),
    ctx.db.finBudget.findMany({ where: { year, month }, select: { category: true } }),
  ]);
  const has = new Set(existing.map((b) => b.category));
  const rows = src.filter((b) => !has.has(b.category));
  if (!src.length) throw new Error(`No hay presupuesto en ${monthLabel(prev)} para copiar`);
  if (rows.length) await ctx.db.finBudget.createMany({ data: rows.map((b) => ({ organizationId: ctx.orgId, year, month, category: b.category, amount: b.amount })) });
  return rows.length;
}
