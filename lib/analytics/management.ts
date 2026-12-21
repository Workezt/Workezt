import { AGING_BUCKETS, agingReport } from "@/lib/apps/aging";
import { invoiceScope } from "@/lib/apps/crm";
import { addMonths, dueInMonth, FIN_CATEGORIES, loadFinance, monthLabel, monthStart } from "@/lib/apps/finance";
import { addDaysKey, todayKey } from "@/lib/apps/ops-shared";
import type { OrgContext } from "@/lib/core/context";
import { prisma } from "@/lib/core/prisma";
import { money } from "@/lib/ui/format";
import { DAY, dayOf, inventoryValue, n, openReceivableWhere, SERIES, sum, type Board, type Grid, type Kpi, type Note, type Range } from "./shared";

/**
 * Finanzas de gerencia: flujo de caja proyectado, cumplimiento del presupuesto, cuentas por pagar por edades
 * y rotación del inventario. Todo es costo o caja: no se muestra a quien tiene «Ocultar costos».
 */

const pct = (v: number) => `${v.toLocaleString("es-CO", { maximumFractionDigits: 0 })} %`;
const dayLabel = (k: string) => new Date(`${k}T12:00:00.000Z`).toLocaleDateString("es-CO", { day: "numeric", month: "short", timeZone: "UTC" });

export type CashWeek = { from: string; label: string; inflow: number; bills: number; fixed: number; net: number; balance: number };

/**
 * Caja proyectada por semana: caja de hoy (saldo PUC 11) + lo que los clientes deben pagar − facturas de proveedor − gastos fijos.
 * Lo vencido (por cobrar y por pagar) se cuenta en la primera semana.
 */
export async function cashFlow(ctx: OrgContext, today = todayKey(), weeks = 12) {
  const end = addDaysKey(today, 7 * weeks);
  const endBound = new Date(Date.parse(`${end}T05:00:00.000Z`) + DAY);
  const withAcc = ctx.hasModule("accounting") && ctx.can("accounting.read");
  const withFin = ctx.hasModule("finance") && ctx.can("finance.read");
  const ymToday = today.slice(0, 7), ymEnd = end.slice(0, 7);
  const scope = await invoiceScope(ctx);
  const [invs, bills, cash, recurring, paid] = await Promise.all([
    ctx.db.invoice.findMany({ where: { AND: [openReceivableWhere, { dueDate: { lt: endBound } }, scope] }, select: { balance: true, dueDate: true } }),
    ctx.db.bill.findMany({ where: { status: "posted", balance: { gt: 0 }, dueDate: { lt: endBound } }, select: { balance: true, dueDate: true } }),
    withAcc ? ctx.db.journalEntryLine.aggregate({ where: { entry: { organizationId: ctx.orgId }, account: { code: { startsWith: "11" } } }, _sum: { debit: true, credit: true } }) : null,
    withFin ? ctx.db.finRecurringCost.findMany({ where: { active: true }, select: { id: true, amount: true, frequency: true, dueDay: true, startOn: true, endOn: true, active: true } }) : [],
    withFin ? ctx.db.finExpense.findMany({ where: { recurringId: { not: null }, spentOn: { gte: monthStart(ymToday), lt: monthStart(addMonths(ymEnd, 1)) } }, select: { recurringId: true, spentOn: true } }) : [],
  ]);
  const idx = (k: string) => (k < today ? 0 : Math.floor((Date.parse(k) - Date.parse(today)) / (7 * DAY)));
  const rows: CashWeek[] = Array.from({ length: weeks }, (_, i) => {
    const from = addDaysKey(today, 7 * i);
    return { from, label: i === 0 ? `Semana del ${dayLabel(from)} (con lo vencido)` : `Semana del ${dayLabel(from)}`, inflow: 0, bills: 0, fixed: 0, net: 0, balance: 0 };
  });
  const put = (k: string, field: "inflow" | "bills" | "fixed", v: number) => { const i = idx(k); if (k < end && i < weeks) rows[i][field] += v; };
  let overdueIn = 0, overdueOut = 0;
  for (const i of invs) { const k = dayOf(i.dueDate); if (k < today) overdueIn += n(i.balance); put(k, "inflow", n(i.balance)); }
  for (const b of bills) { const k = dayOf(b.dueDate); if (k < today) overdueOut += n(b.balance); put(k, "bills", n(b.balance)); }
  // Gastos fijos: solo las cuotas desde hoy que aún no se han pagado (igual que «Próximos pagos» de Finanzas)
  const paidKeys = new Set(paid.map((e) => `${e.recurringId}:${e.spentOn.toISOString().slice(0, 7)}`));
  for (let m = ymToday; m <= ymEnd; m = addMonths(m, 1)) {
    for (const r of recurring) {
      const due = dueInMonth({ ...r, amount: n(r.amount) }, m);
      if (due && due >= today && !paidKeys.has(`${r.id}:${m}`)) put(due, "fixed", n(r.amount));
    }
  }
  const start = cash ? n(cash._sum.debit) - n(cash._sum.credit) : 0;
  let balance = start;
  for (const w of rows) { w.net = w.inflow - w.bills - w.fixed; balance += w.net; w.balance = balance; }
  return { start, hasCash: !!cash, withFin, rows, overdueIn, overdueOut, firstNegative: rows.find((w) => w.balance < 0) ?? null };
}

/** Meses (YYYY-MM, de Colombia) que toca el periodo. */
export const monthsOf = (r: Range) => {
  const out: string[] = [];
  for (let m = dayOf(r.from).slice(0, 7); m <= dayOf(new Date(r.to.getTime() - 1)).slice(0, 7) && out.length < 24; m = addMonths(m, 1)) out.push(m);
  return out;
};

/**
 * Presupuesto vs. ejecutado: los mismos números de Finanzas → Presupuesto (gastos de las categorías con presupuesto).
 * null = la empresa no tiene presupuesto. Se calculan como máximo los 3 meses más recientes del periodo con presupuesto.
 */
export async function budgetCompliance(ctx: OrgContext, months: string[]) {
  if (!(await ctx.db.finBudget.count())) return null;
  const ym = (y: number, m: number) => `${y}-${String(m).padStart(2, "0")}`;
  const have = await ctx.db.finBudget.groupBy({ by: ["year", "month"], where: { OR: months.map((m) => ({ year: Number(m.slice(0, 4)), month: Number(m.slice(5, 7)) })) }, _sum: { amount: true } });
  const withBudget = months.filter((m) => have.some((h) => ym(h.year, h.month) === m && n(h._sum.amount) > 0)).slice(-3);
  const data = await Promise.all(withBudget.map((m) => loadFinance(ctx, m)));
  const perMonth = data.map((f) => {
    const budget = sum(Object.values(f.budget), (v) => v);
    const spent = sum(FIN_CATEGORIES.filter((c) => f.budget[c.id]), (c) => f.cost.actual[c.id] ?? 0);
    return { ym: f.ym, budget, spent, pct: budget ? (spent / budget) * 100 : 0 };
  });
  const last = data.at(-1);
  const categories = last ? FIN_CATEGORIES.filter((c) => last.budget[c.id]).map((c) => {
    const budget = last.budget[c.id], spent = last.cost.actual[c.id] ?? 0;
    return { id: c.id, label: c.label, budget, spent, pct: budget ? (spent / budget) * 100 : 0 };
  }) : [];
  return { perMonth, categories, ym: last?.ym ?? null };
}

/**
 * Rotación del inventario: costo de lo que salió (entregas y consumos × costo del movimiento) ÷ inventario promedio.
 * El inventario al inicio y al final del periodo se reconstruye desde el valor de hoy y los movimientos posteriores.
 */
export async function inventoryTurnover(ctx: OrgContext, r: Range) {
  const stock = await inventoryValue(ctx);
  // SQL directo: se filtra por empresa a mano (el SQL crudo no pasa por el filtro automático)
  const [row] = await prisma.$queryRaw<{ cogs: unknown; net_from: unknown; net_to: unknown }[]>`
    SELECT
      COALESCE(SUM(CASE WHEN m.type IN ('OUT', 'CONSUME') AND m."createdAt" < ${r.to} THEN m.quantity * COALESCE(m."unitCost", p.cost) ELSE 0 END), 0) AS cogs,
      COALESCE(SUM(s.sign * m.quantity * COALESCE(m."unitCost", p.cost)), 0) AS net_from,
      COALESCE(SUM(CASE WHEN m."createdAt" >= ${r.to} THEN s.sign * m.quantity * COALESCE(m."unitCost", p.cost) ELSE 0 END), 0) AS net_to
    FROM "StockMovement" m
    JOIN "Product" p ON p.id = m."productId"
    LEFT JOIN "Location" lf ON lf.id = m."fromLocationId"
    LEFT JOIN "Location" lt ON lt.id = m."toLocationId"
    CROSS JOIN LATERAL (SELECT CASE
      WHEN lt.kind = 'INTERNAL' AND COALESCE(lf.kind, '') <> 'INTERNAL' THEN 1
      WHEN lf.kind = 'INTERNAL' AND COALESCE(lt.kind, '') <> 'INTERNAL' THEN -1
      ELSE 0 END AS sign) s
    WHERE m."organizationId" = ${ctx.orgId} AND p."organizationId" = ${ctx.orgId} AND m."createdAt" >= ${r.from}`;
  const cogs = n(row?.cogs);
  const atStart = Math.max(0, stock.value - n(row?.net_from)), atEnd = Math.max(0, stock.value - n(row?.net_to));
  const average = (atStart + atEnd) / 2;
  const days = Math.round((r.to.getTime() - r.from.getTime()) / DAY);
  const turnover = average > 0 ? cogs / average : 0;
  return { cogs, atStart, atEnd, average, days, turnover, daysOfInventory: cogs > 0 ? (average / cogs) * days : null };
}

export const managementBoard: Board = {
  key: "management", group: "Finanzas", label: "Finanzas de gerencia", module: "invoicing", permission: "invoicing.read",
  // Caja, pagos, presupuesto e inventario a costo: todo es costo
  visible: (ctx) => !ctx.restricted("deny:costs"),
  async compute(ctx, r) {
    const withFin = ctx.hasModule("finance") && ctx.can("finance.read");
    const withInv = ctx.hasModule("inventory") && ctx.can("inventory.read");
    const [cf, aging, budget, turn] = await Promise.all([
      cashFlow(ctx), agingReport(ctx, "suppliers"),
      withFin ? budgetCompliance(ctx, monthsOf(r)) : undefined,
      withInv ? inventoryTurnover(ctx, r) : null,
    ]);
    const notes: Note[] = [];
    if (cf.firstNegative) notes.push({ tone: "bad", text: `Ojo: con lo que hay por cobrar y por pagar, la caja queda en negativo la ${cf.firstNegative.label.replace(" (con lo vencido)", "").toLowerCase()} (${money(cf.firstNegative.balance)}). Revisa cobros o aplaza pagos.` });
    if (!cf.hasCash) notes.push({ tone: "info", text: "La caja de hoy se toma en 0: para partir del saldo real de caja y bancos necesitas Contabilidad." });
    if (budget === null) notes.push({ tone: "info", text: "Aún no tienes presupuesto: créalo en Finanzas → Presupuesto", href: "/finance/budget", link: "Crear presupuesto" });
    else if (budget && !budget.perMonth.length) notes.push({ tone: "info", text: "No hay presupuesto para los meses de este periodo.", href: "/finance/budget", link: "Ir a Presupuesto" });

    const w = (i: number) => cf.rows[Math.min(i, cf.rows.length) - 1];
    const proj = (weeks: number): Kpi => ({ label: `Caja en ${weeks} semanas`, value: w(weeks).balance, format: "money", invert: false, tag: "Proyección", hint: `Entra ${money(sum(cf.rows.slice(0, weeks), (x) => x.inflow))} · sale ${money(sum(cf.rows.slice(0, weeks), (x) => x.bills + x.fixed))}` });
    const lastBudget = budget?.perMonth.at(-1);
    const kpis: Kpi[] = [
      { label: "Caja hoy", value: cf.start, format: "money", hint: cf.hasCash ? "Saldo contable de caja y bancos (cuentas 11)" : "Sin Contabilidad: se parte de 0" },
      proj(4), proj(8), proj(12),
      { label: "Por pagar vencido", value: aging.totals.overdue, format: "money", invert: true, hint: `de ${money(aging.totals.total)} por pagar a proveedores` },
      ...(lastBudget ? [{ label: "Presupuesto ejecutado", value: lastBudget.pct, format: "percent" as const, tag: monthLabel(lastBudget.ym, { month: "short", year: "numeric" }), hint: `${money(lastBudget.spent)} de ${money(lastBudget.budget)}` }] : []),
      ...(turn ? [
        { period: true, label: "Rotación del inventario", value: Math.round(turn.turnover * 100) / 100, format: "number" as const, hint: `Veces en el periodo · costo de lo vendido ${money(turn.cogs)} ÷ inventario promedio ${money(turn.average)}` },
        { period: true, label: "Días de inventario", value: turn.daysOfInventory === null ? 0 : Math.round(turn.daysOfInventory), format: "number" as const, invert: true, hint: turn.daysOfInventory === null ? "Sin salidas en el periodo" : `Para cuántos días alcanza el inventario al ritmo de ${turn.days} días` },
      ] : []),
    ];

    const grids: Grid[] = [
      {
        title: "Flujo de caja proyectado (12 semanas)", columns: ["Semana", "Entra (clientes)", "Sale (proveedores)", "Gastos fijos", "Saldo"],
        rows: [
          { cells: ["Caja hoy", "", "", "", money(cf.start)], strong: true },
          ...cf.rows.map((x) => ({ cells: [x.label, money(x.inflow), money(x.bills), cf.withFin ? money(x.fixed) : "—", money(x.balance)], bad: x.balance < 0 })),
        ],
      },
      {
        title: "Cuentas por pagar por edades", columns: ["Proveedor", ...AGING_BUCKETS.map((b) => b.label), "Total"], empty: "No hay facturas de proveedor por pagar.",
        rows: aging.rows.length ? [
          ...[...aging.rows].sort((a, b) => b.total - a.total).slice(0, 10).map((x) => ({ cells: [x.name, ...AGING_BUCKETS.map((b) => money(x[b.key])), money(x.total)], bad: x.older > 0, href: "/invoicing/bills" })),
          { cells: ["Total", ...AGING_BUCKETS.map((b) => money(aging.totals[b.key])), money(aging.totals.total)], strong: true },
        ] : [],
      },
      ...(budget && budget.perMonth.length ? [
        { title: "Presupuesto vs. ejecutado por mes", columns: ["Mes", "Presupuesto", "Ejecutado", "% ejecutado"],
          rows: budget.perMonth.map((m) => ({ cells: [monthLabel(m.ym), money(m.budget), money(m.spent), pct(m.pct)], bad: m.pct > 100, href: `/finance/budget?month=${m.ym}` })) },
        { title: `Presupuesto por categoría · ${monthLabel(budget.ym!)}`, columns: ["Categoría", "Presupuesto", "Ejecutado", "% ejecutado"],
          rows: budget.categories.map((c) => ({ cells: [c.label, money(c.budget), money(c.spent), pct(c.pct)], bad: c.pct > 100 })) },
      ] : []),
    ];

    return {
      kpis, notes, grids, tables: [],
      chart: {
        title: "Entradas y salidas proyectadas por semana", kind: "bar", labels: cf.rows.map((x) => dayLabel(x.from)), format: "money",
        series: [{ name: "Entra (clientes)", color: SERIES.primary, values: cf.rows.map((x) => x.inflow) }, { name: "Sale (proveedores y gastos fijos)", color: SERIES.secondary, values: cf.rows.map((x) => x.bills + x.fixed) }],
      },
    };
  },
};
