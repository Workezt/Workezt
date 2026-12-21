import type { ExecContext } from "@/lib/core/context";
import { emitEvent } from "@/lib/core/events";
import { ValidationError } from "./crm";
import { lockOpenSession, PAY_LABEL, sessionSummary } from "./pos";

/**
 * Punto de venta, complementos:
 *  - Entradas y salidas de efectivo del turno (base adicional, retiro para consignar, gasto menor).
 *  - Informe Z del turno (cierre de caja con detalle por medio de pago, IVA, productos, categorías y cajeros).
 *  - Reportes de ventas por periodo (día, hora, producto, categoría, cajero, caja y medio de pago).
 */

const n = (v: unknown) => Number(v ?? 0);
const r2 = (v: number) => Math.round(v * 100) / 100;
const TZ = "America/Bogota";

export const CASH_KIND: Record<string, string> = { IN: "Entrada de efectivo", OUT: "Retiro de efectivo", EXPENSE: "Gasto pagado con la caja" };
export const EXPENSE_ACCOUNTS = [
  { code: "5195", label: "Gastos diversos" }, { code: "5135", label: "Servicios (aseo, mensajería, servicios públicos)" },
  { code: "5145", label: "Mantenimiento y reparaciones" }, { code: "5155", label: "Gastos de viaje y transporte" }, { code: "519530", label: "Útiles, papelería y fotocopias" },
];

/** Registra una entrada o salida de efectivo en el turno abierto (no se puede sacar más de lo que hay). */
export async function addCashMove(ctx: ExecContext, sessionId: string, d: { kind: string; amount: number; reason: string; counterJournalId?: string; accountCode?: string; /** Soporte: factura, recibo o consignación */ reference?: string }, opts: { manager?: boolean } = {}) {
  const errors: Record<string, string> = {};
  if (!["IN", "OUT", "EXPENSE"].includes(d.kind)) errors.kind = "Tipo inválido";
  if (!Number.isFinite(d.amount) || d.amount <= 0) errors.amount = "Escribe el valor";
  if (d.reason.trim().length < 3) errors.reason = "Escribe el motivo (p. ej. «Consignación Bancolombia», «Compra de bolsas»)";
  if (Object.keys(errors).length) throw new ValidationError(errors);
  const sum = await sessionSummary(ctx, sessionId);
  if (sum.session.status !== "open") throw new ValidationError({ session: "El turno está cerrado" });
  if (!opts.manager && sum.session.openedById !== ctx.actorId) throw new ValidationError({ session: `El turno ${sum.session.number} lo abrió otra persona: solo ella o un supervisor mueven su efectivo` });
  // Aviso rápido (sin bloqueo); la revisión que cuenta se repite dentro del bloqueo exclusivo del turno
  if (d.kind !== "IN" && d.amount > sum.expectedCash + 0.005) throw new ValidationError({ amount: `En caja solo debería haber ${sum.expectedCash.toLocaleString("es-CO")}` });
  let counterJournalId: string | null = null, accountCode: string | null = null;
  if (d.kind === "EXPENSE") {
    accountCode = d.accountCode || "5195";
    if (!EXPENSE_ACCOUNTS.some((a) => a.code === accountCode)) throw new ValidationError({ accountCode: "Cuenta de gasto inválida" });
  } else {
    const j = d.counterJournalId ? await ctx.db.journal.findFirst({ where: { id: d.counterJournalId, active: true, type: { in: ["BANK", "CASH"] } } }) : await ctx.db.journal.findFirst({ where: { type: "BANK", active: true }, orderBy: { code: "asc" } });
    if (!j) throw new ValidationError({ counterJournalId: "Elige el banco o caja de contrapartida" });
    if (j.id === sum.session.register.cashJournalId) throw new ValidationError({ counterJournalId: "La contrapartida no puede ser la misma caja" });
    counterJournalId = j.id;
  }
  const m = await ctx.db.$transaction(async (tx) => {
    // Las salidas toman el turno en exclusiva: dos retiros a la vez no pueden sacar más de lo que hay
    await lockOpenSession(tx, ctx.orgId, sessionId, d.kind === "IN" ? "share" : "update");
    if (d.kind !== "IN") {
      const now = await sessionSummary({ ...ctx, db: tx as unknown as typeof ctx.db }, sessionId);
      if (d.amount > now.expectedCash + 0.005) throw new ValidationError({ amount: `En caja solo debería haber ${now.expectedCash.toLocaleString("es-CO")}` });
    }
    return tx.posCashMove.create({ data: { organizationId: ctx.orgId, sessionId, kind: d.kind, amount: r2(d.amount), reason: d.reason.trim().slice(0, 200), reference: (d.reference ?? "").trim().slice(0, 80) || null, counterJournalId, accountCode, createdById: ctx.actorId } });
  });
  await emitEvent(ctx, "PosCashMoved", "pos_session", sessionId, { kind: d.kind, amount: r2(d.amount), reason: m.reason });
  return m;
}

/** Informe Z (cierre del turno): todo lo que pasó en la caja. */
export async function zReport(ctx: ExecContext, sessionId: string) {
  const sum = await sessionSummary(ctx, sessionId);
  const orders = await ctx.db.posOrder.findMany({ where: { sessionId }, include: { lines: true }, orderBy: { createdAt: "asc" } });
  const productIds = [...new Set(orders.flatMap((o) => o.lines.map((l) => l.productId)).filter(Boolean) as string[])];
  const products = new Map((await ctx.db.product.findMany({ where: { id: { in: productIds } }, select: { id: true, category: true, sku: true, vatType: true } })).map((p) => [p.id, p]));
  const userIds = [...new Set([sum.session.openedById, sum.session.closedById, ...orders.map((o) => o.createdById)].filter(Boolean) as string[])];
  const users = new Map((await ctx.db.membership.findMany({ where: { userId: { in: userIds } }, select: { userId: true, user: { select: { name: true } } } })).map((m) => [m.userId, m.user.name]));
  // Por tarifa; el 0 % se separa en exento y excluido (la DIAN los trata distinto)
  const byTax = new Map<string, { rate: number; label: string; base: number; tax: number }>();
  const byProduct = new Map<string, { name: string; qty: number; total: number }>();
  const byCategory = new Map<string, number>();
  const byCashier = new Map<string, { count: number; total: number }>();
  let discounts = 0, rewardDiscounts = 0;
  for (const o of orders) {
    const c = byCashier.get(o.createdById ?? "") ?? { count: 0, total: 0 };
    byCashier.set(o.createdById ?? "", { count: c.count + (n(o.total) > 0 ? 1 : 0), total: c.total + n(o.total) });
    for (const l of o.lines) {
      const rate = n(l.taxRate);
      const excluded = rate === 0 && l.productId && products.get(l.productId)?.vatType === "EXCLUDED";
      const key = rate > 0 ? `${rate}` : excluded ? "excluded" : "exempt";
      const label = rate > 0 ? `${rate}%` : excluded ? "Excluido" : "Exento 0%";
      const t = byTax.get(key) ?? { rate, label, base: 0, tax: 0 };
      byTax.set(key, { ...t, base: t.base + n(l.subtotal), tax: t.tax + (n(l.total) - n(l.subtotal)) });
      if (!l.productId) { rewardDiscounts += -n(l.total); continue; }
      discounts += n(l.quantity) * n(l.unitPrice) * (n(l.discountPct) / 100) * (1 + rate / 100);
      const p = byProduct.get(l.productId) ?? { name: l.description, qty: 0, total: 0 };
      byProduct.set(l.productId, { name: l.description, qty: p.qty + n(l.quantity), total: p.total + n(l.total) });
      const cat = products.get(l.productId)?.category || "Sin categoría";
      byCategory.set(cat, (byCategory.get(cat) ?? 0) + n(l.total));
    }
  }
  const sales = orders.filter((o) => n(o.total) > 0);
  return {
    ...sum,
    first: orders[0]?.number ?? null, last: orders.at(-1)?.number ?? null, tickets: sales.length, refundsCount: orders.length - sales.length,
    avgTicket: sales.length ? r2(sum.sales / sales.length) : 0,
    byTax: [...byTax.entries()].map(([key, v]) => ({ key, rate: v.rate, label: v.label, base: r2(v.base), tax: r2(v.tax) })).sort((a, b) => a.rate - b.rate || a.label.localeCompare(b.label)),
    byProduct: [...byProduct.values()].map((v) => ({ ...v, qty: Math.round(v.qty * 1000) / 1000, total: r2(v.total) })).filter((v) => v.qty !== 0 || v.total !== 0).sort((a, b) => b.total - a.total),
    byCategory: [...byCategory.entries()].map(([category, total]) => ({ category, total: r2(total) })).sort((a, b) => b.total - a.total),
    byCashier: [...byCashier.entries()].map(([id, v]) => ({ name: users.get(id) ?? "—", count: v.count, total: r2(v.total) })),
    discounts: r2(discounts), rewardDiscounts: r2(rewardDiscounts),
    openedBy: users.get(sum.session.openedById ?? "") ?? "—", closedBy: users.get(sum.session.closedById ?? "") ?? "—",
    difference: sum.session.status === "closed" ? r2(n(sum.session.closingCash) - n(sum.session.expectedCash)) : null,
    payLabel: PAY_LABEL,
  };
}

const localDay = (d: Date) => d.toLocaleDateString("en-CA", { timeZone: TZ });
const localHour = (d: Date) => Number(d.toLocaleString("en-US", { timeZone: TZ, hour: "numeric", hour12: false })) % 24;

/** Reporte de ventas del periodo [from, to) con filtros por caja. */
export async function posReport(ctx: ExecContext, d: { from: Date; to: Date; registerId?: string; /** Solo turnos abiertos por esta persona (cajero) */ openedById?: string | null }) {
  const session = { ...(d.registerId ? { registerId: d.registerId } : {}), ...(d.openedById !== undefined ? { openedById: d.openedById } : {}) };
  const where = { createdAt: { gte: d.from, lt: d.to }, ...(Object.keys(session).length ? { session } : {}) };
  const orders = await ctx.db.posOrder.findMany({ where, include: { lines: true, payments: true, session: { select: { registerId: true } } }, orderBy: { createdAt: "asc" }, take: 50_000 });
  const [registers, members] = await Promise.all([
    ctx.db.posRegister.findMany({ select: { id: true, name: true } }),
    ctx.db.membership.findMany({ select: { userId: true, user: { select: { name: true } } } }),
  ]);
  const regName = new Map(registers.map((r) => [r.id, r.name]));
  const userName = new Map(members.map((m) => [m.userId, m.user.name]));
  const productIds = [...new Set(orders.flatMap((o) => o.lines.map((l) => l.productId)).filter(Boolean) as string[])];
  const products = new Map((await ctx.db.product.findMany({ where: { id: { in: productIds } }, select: { id: true, category: true, sku: true, cost: true } })).map((p) => [p.id, p]));

  const add = <K>(m: Map<K, { count: number; total: number }>, k: K, total: number, count = 1) => { const v = m.get(k) ?? { count: 0, total: 0 }; m.set(k, { count: v.count + count, total: v.total + total }); };
  const byDay = new Map<string, { count: number; total: number }>();
  const byHour = new Map<number, { count: number; total: number }>();
  const byMethod = new Map<string, { count: number; total: number }>();
  const byRegister = new Map<string, { count: number; total: number }>();
  const byCashier = new Map<string, { count: number; total: number }>();
  const byCategory = new Map<string, { count: number; total: number }>();
  const byProduct = new Map<string, { name: string; sku: string; qty: number; total: number; sub: number; cost: number }>();
  let sales = 0, refunds = 0, tax = 0, tickets = 0, units = 0, cost = 0, customers = 0;
  for (const o of orders) {
    const t = n(o.total);
    const isSale = t > 0;
    if (isSale) { sales += t; tickets++; if (o.customerId) customers++; } else refunds += -t;
    tax += n(o.tax);
    add(byDay, localDay(o.createdAt), t, isSale ? 1 : 0);
    add(byHour, localHour(o.createdAt), t, isSale ? 1 : 0);
    add(byRegister, o.session.registerId, t, isSale ? 1 : 0);
    add(byCashier, o.createdById ?? "", t, isSale ? 1 : 0);
    for (const p of o.payments) add(byMethod, p.method, n(p.amount));
    for (const l of o.lines) {
      if (!l.productId) continue;
      const prod = products.get(l.productId);
      const lineCost = n(l.quantity) * n(prod?.cost);
      units += n(l.quantity); cost += lineCost;
      add(byCategory, prod?.category || "Sin categoría", n(l.total), 0);
      const v = byProduct.get(l.productId) ?? { name: l.description, sku: prod?.sku ?? "", qty: 0, total: 0, sub: 0, cost: 0 };
      byProduct.set(l.productId, { ...v, qty: v.qty + n(l.quantity), total: v.total + n(l.total), sub: v.sub + n(l.subtotal), cost: v.cost + lineCost });
    }
  }
  const net = r2(sales - refunds);
  const netBase = r2(net - tax);
  const list = <K>(m: Map<K, { count: number; total: number }>, label: (k: K) => string) => [...m.entries()].map(([k, v]) => ({ key: String(k), label: label(k), count: v.count, total: r2(v.total) }));
  return {
    sales: r2(sales), refunds: r2(refunds), net, tax: r2(tax), tickets, units: Math.round(units * 1000) / 1000,
    avgTicket: tickets ? r2(sales / tickets) : 0, withCustomer: tickets ? Math.round((customers / tickets) * 100) : 0,
    margin: netBase ? Math.round(((netBase - cost) / netBase) * 100) : null, cost: r2(cost),
    byDay: list(byDay, (k) => k).sort((a, b) => a.key.localeCompare(b.key)),
    byHour: Array.from({ length: 24 }, (_, h) => ({ key: String(h), label: `${h}:00`, count: byHour.get(h)?.count ?? 0, total: r2(byHour.get(h)?.total ?? 0) })),
    byMethod: list(byMethod, (k) => PAY_LABEL[k] ?? k).sort((a, b) => b.total - a.total),
    byRegister: list(byRegister, (k) => regName.get(k) ?? "—").sort((a, b) => b.total - a.total),
    byCashier: list(byCashier, (k) => userName.get(k) ?? "—").sort((a, b) => b.total - a.total),
    byCategory: list(byCategory, (k) => k).sort((a, b) => b.total - a.total),
    byProduct: [...byProduct.entries()].map(([id, v]) => ({ id, ...v, qty: Math.round(v.qty * 1000) / 1000, total: r2(v.total), margin: v.sub > 0 ? Math.round(((v.sub - v.cost) / v.sub) * 100) : null })).sort((a, b) => b.total - a.total),
  };
}
