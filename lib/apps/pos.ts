import type { ExecContext } from "@/lib/core/context";
import { nextNumber } from "@/lib/core/db";
import { emitEvent } from "@/lib/core/events";
import { ValidationError } from "./crm";
import { createTransfer, defaultWarehouse, operationType, validateTransfer, virtualLocation } from "./stock";
import { consumeRewards, earnPoints, redeemCard, resolveCode, reverseMoves, type RewardLine } from "./loyalty";

/**
 * Punto de venta.
 *  - Cajas registradoras con diario por medio de pago (efectivo → caja; tarjeta y transferencia → banco).
 *  - Turnos: se abren con una base y se cierran con arqueo (contado vs. esperado).
 *  - Ventas: precios sin IVA + IVA por producto, descuento por línea, pago combinado, cambio en efectivo.
 *  - Cada venta descuenta inventario del almacén de la caja (permite negativos para no frenar la venta)
 *    y se contabiliza sola en Contabilidad (sourceType pos_order).
 *  - Devoluciones: venta espejo en negativo, reingreso de inventario y salida de dinero del turno abierto.
 */

const n = (v: unknown) => Number(v ?? 0);
const r2 = (v: number) => Math.round(v * 100) / 100;
const r3 = (v: number) => Math.round(v * 1000) / 1000;

export const PAY_METHODS = [
  { id: "cash", label: "Efectivo" },
  { id: "card", label: "Tarjeta" },
  { id: "transfer", label: "Transferencia" },
] as const;
export type PayMethod = (typeof PAY_METHODS)[number]["id"];
export const PAY_LABEL: Record<string, string> = Object.fromEntries(PAY_METHODS.map((m) => [m.id, m.label]));

async function journalOf(ctx: ExecContext, type: "CASH" | "BANK", code: string, name: string) {
  const j = await ctx.db.journal.findFirst({ where: { type, active: true }, orderBy: { code: "asc" } });
  if (j) return j;
  return ctx.db.journal.upsert({
    where: { organizationId_code: { organizationId: ctx.orgId, code } },
    create: { organizationId: ctx.orgId, code, name, type },
    update: { active: true },
  });
}

/** Crea la caja principal si la organización aún no tiene ninguna. */
export async function ensurePos(ctx: ExecContext) {
  if (await ctx.db.posRegister.count()) return;
  const cash = await journalOf(ctx, "CASH", "CAJ", "Caja");
  const bank = await journalOf(ctx, "BANK", "BNK", "Banco");
  await ctx.db.posRegister.create({ data: { organizationId: ctx.orgId, name: "Caja principal", cashJournalId: cash.id, cardJournalId: bank.id, transferJournalId: bank.id } });
}

export async function saveRegister(ctx: ExecContext, d: { id?: string; name: string; warehouseId?: string; cashJournalId: string; cardJournalId?: string; transferJournalId?: string }) {
  const name = d.name.trim();
  if (!name) throw new ValidationError({ name: "Escribe el nombre de la caja" });
  const ids = [d.cashJournalId, d.cardJournalId, d.transferJournalId].filter(Boolean) as string[];
  const journals = await ctx.db.journal.findMany({ where: { id: { in: ids }, active: true } });
  const cash = journals.find((j) => j.id === d.cashJournalId);
  if (!cash || cash.type !== "CASH") throw new ValidationError({ cashJournalId: "El diario de efectivo debe ser de tipo caja" });
  for (const id of [d.cardJournalId, d.transferJournalId]) {
    if (id && !journals.some((j) => j.id === id && ["BANK", "CASH"].includes(j.type))) throw new ValidationError({ journal: "Los diarios de tarjeta y transferencia deben ser de banco o caja" });
  }
  if (d.warehouseId && !(await ctx.db.warehouse.findFirst({ where: { id: d.warehouseId, active: true, kind: { not: "QUARANTINE" } } }))) throw new ValidationError({ warehouseId: "Almacén no encontrado" });
  const data = { name, warehouseId: d.warehouseId || null, cashJournalId: d.cashJournalId, cardJournalId: d.cardJournalId || null, transferJournalId: d.transferJournalId || null };
  if (d.id) return ctx.db.posRegister.update({ where: { id: d.id }, data });
  return ctx.db.posRegister.create({ data: { organizationId: ctx.orgId, ...data } });
}

// ───────────────────────────── Turnos ─────────────────────────────

export async function openSession(ctx: ExecContext, registerId: string, openingCash: number) {
  if (!Number.isFinite(openingCash) || openingCash < 0) throw new ValidationError({ openingCash: "La base debe ser cero o más" });
  const reg = await ctx.db.posRegister.findUniqueOrThrow({ where: { id: registerId } });
  if (!reg.active) throw new ValidationError({ registerId: "La caja está inactiva" });
  const open = await ctx.db.posSession.findFirst({ where: { registerId, status: "open" } });
  if (open) throw new ValidationError({ registerId: `La caja ya tiene el turno ${open.number} abierto` });
  const s = await ctx.db.posSession.create({
    data: { organizationId: ctx.orgId, number: await nextNumber(ctx.db, ctx.orgId, "TUR"), registerId, openedById: ctx.actorId, openingCash: r2(openingCash) },
  });
  await emitEvent(ctx, "PosSessionOpened", "pos_session", s.id, { number: s.number, register: reg.name });
  return s;
}

/** Totales de un turno: ventas, devoluciones, por medio de pago y efectivo esperado en caja. */
export async function sessionSummary(ctx: ExecContext, sessionId: string) {
  const s = await ctx.db.posSession.findUniqueOrThrow({ where: { id: sessionId }, include: { register: true } });
  const orders = await ctx.db.posOrder.findMany({ where: { sessionId }, include: { payments: true } });
  const byMethod: Record<string, number> = { cash: 0, card: 0, transfer: 0 };
  let sales = 0, refunds = 0, tax = 0;
  for (const o of orders) {
    const t = n(o.total);
    if (t >= 0) sales += t; else refunds += -t;
    tax += n(o.tax);
    for (const p of o.payments) byMethod[p.method] = r2((byMethod[p.method] ?? 0) + n(p.amount));
  }
  const expectedCash = r2(n(s.openingCash) + (byMethod.cash ?? 0));
  return { session: s, orders: orders.length, sales: r2(sales), refunds: r2(refunds), net: r2(sales - refunds), tax: r2(tax), byMethod, expectedCash };
}

export async function closeSession(ctx: ExecContext, sessionId: string, closingCash: number, note = "") {
  if (!Number.isFinite(closingCash) || closingCash < 0) throw new ValidationError({ closingCash: "Escribe el efectivo contado" });
  const sum = await sessionSummary(ctx, sessionId);
  if (sum.session.status !== "open") throw new ValidationError({ status: "El turno ya está cerrado" });
  const claimed = await ctx.db.posSession.updateMany({
    where: { id: sessionId, status: "open" },
    data: { status: "closed", closedAt: new Date(), closedById: ctx.actorId, closingCash: r2(closingCash), expectedCash: sum.expectedCash, note: note.slice(0, 500) },
  });
  if (claimed.count !== 1) throw new ValidationError({ status: "Otra persona cerró el turno" });
  const difference = r2(closingCash - sum.expectedCash);
  await emitEvent(ctx, "PosSessionClosed", "pos_session", sessionId, { number: sum.session.number, sales: sum.net, difference });
  return { ...sum, difference };
}

// ───────────────────────────── Ventas ─────────────────────────────

export type CartLine = { productId: string; quantity: number; discountPct?: number };
export type CartPayment = { method: string; amount: number };

/** Calcula totales de una venta (precios del catálogo sin IVA). */
export function priceCart(lines: { quantity: number; unitPrice: number; discountPct: number; taxRate: number }[]) {
  const rows = lines.map((l) => {
    const subtotal = r2(l.quantity * l.unitPrice * (1 - l.discountPct / 100));
    const total = r2(subtotal * (1 + l.taxRate / 100));
    return { ...l, subtotal, total };
  });
  const subtotal = r2(rows.reduce((s, l) => s + l.subtotal, 0));
  const total = r2(rows.reduce((s, l) => s + l.total, 0));
  return { rows, subtotal, tax: r2(total - subtotal), total };
}

async function registerJournal(ctx: ExecContext, reg: { cashJournalId: string; cardJournalId: string | null; transferJournalId: string | null }, method: string) {
  if (method === "cash") return reg.cashJournalId;
  const id = method === "card" ? reg.cardJournalId : method === "transfer" ? reg.transferJournalId : null;
  if (id) return id;
  if (!["card", "transfer"].includes(method)) throw new ValidationError({ payments: "Medio de pago inválido" });
  return (await journalOf(ctx, "BANK", "BNK", "Banco")).id;
}

/** Mueve inventario de la venta (o lo reingresa en una devolución). No bloquea la venta por falta de existencias. */
async function moveStock(ctx: ExecContext, warehouseId: string | null, items: { productId: string; quantity: number }[], ref: string, partner: string, inbound: boolean) {
  const goods = new Set((await ctx.db.product.findMany({ where: { id: { in: items.map((i) => i.productId) }, kind: "GOODS" }, select: { id: true } })).map((p) => p.id));
  const lines = items.filter((i) => goods.has(i.productId) && i.quantity > 0);
  if (!lines.length) return null;
  const wh = warehouseId ? await ctx.db.warehouse.findUniqueOrThrow({ where: { id: warehouseId } }) : await defaultWarehouse(ctx);
  const customer = await virtualLocation(ctx, "CUSTOMER");
  const op = await operationType(ctx, wh.id, inbound ? "RECEIPT" : "DELIVERY");
  const t = await createTransfer(ctx, {
    operationTypeId: op.id, srcLocationId: inbound ? customer.id : wh.stockLocationId!, destLocationId: inbound ? wh.stockLocationId! : customer.id,
    lines, origin: ref, sourceType: "pos_order", partnerName: partner,
  });
  await validateTransfer(ctx, t.id, undefined, { allowNegative: true });
  return t;
}

type OrderInput = { customerId?: string; lines: CartLine[]; payments: CartPayment[]; rewardCodes?: string[]; redeemCardId?: string };

/** Arma las líneas de la venta (productos + recompensas resueltas en el servidor) y sus totales. */
export async function buildOrder(ctx: ExecContext, d: Omit<OrderInput, "payments">) {
  const items = d.lines.map((l) => ({ ...l, quantity: r3(Number(l.quantity)), discountPct: Number(l.discountPct ?? 0) })).filter((l) => l.quantity !== 0);
  if (!items.length) throw new ValidationError({ lines: "Agrega al menos un producto" });
  for (const l of items) {
    if (!Number.isFinite(l.quantity) || l.quantity <= 0) throw new ValidationError({ lines: "Cantidad inválida" });
    if (!Number.isFinite(l.discountPct) || l.discountPct < 0 || l.discountPct > 100) throw new ValidationError({ lines: "El descuento va de 0 a 100 %" });
  }
  const products = new Map((await ctx.db.product.findMany({ where: { id: { in: items.map((l) => l.productId) }, active: true, canBeSold: true } })).map((p) => [p.id, p]));
  if (products.size !== new Set(items.map((l) => l.productId)).size) throw new ValidationError({ lines: "Hay productos que no existen o no se pueden vender" });
  const base = priceCart(items.map((l) => {
    const p = products.get(l.productId)!;
    return { quantity: l.quantity, unitPrice: n(p.price), discountPct: l.discountPct, taxRate: n(p.taxRate) };
  }));
  // Recompensas: se resuelven en el servidor (el cajero solo envía códigos), así el descuento no se puede inflar
  const rewards: RewardLine[] = [];
  const doc = () => {
    const extra = rewards.reduce((s, r) => s + r.unitPrice, 0);
    const extraTax = rewards.reduce((s, r) => s + (r.unitPrice * r.taxRate) / 100, 0);
    return { customerId: d.customerId || null, subtotal: r2(base.subtotal + extra), total: r2(base.total + extra + extraTax), taxRate: base.subtotal ? r2((base.tax / base.subtotal) * 100) : 0, pos: true };
  };
  const codes = [...new Set((d.rewardCodes ?? []).map((c) => c.trim().toUpperCase()).filter(Boolean))].slice(0, 5);
  for (const code of codes) rewards.push(await resolveCode(ctx, code, doc()));
  if (d.redeemCardId) rewards.push(await redeemCard(ctx, d.redeemCardId, doc()));
  if (new Set(rewards.map((r) => r.rewardCardId).filter(Boolean)).size !== rewards.filter((r) => r.rewardCardId).length) throw new ValidationError({ rewards: "La misma tarjeta se aplicó dos veces" });
  const all = [
    ...items.map((l) => {
      const p = products.get(l.productId)!;
      return { productId: l.productId as string | null, description: p.name, quantity: l.quantity, unitPrice: n(p.price), discountPct: l.discountPct, taxRate: n(p.taxRate), rewardCardId: null as string | null, rewardPoints: null as number | null };
    }),
    ...rewards.map((r) => ({ productId: null, description: r.description, quantity: 1, unitPrice: r.unitPrice, discountPct: 0, taxRate: r.taxRate, rewardCardId: r.rewardCardId, rewardPoints: r.rewardPoints })),
  ];
  const priced = priceCart(all);
  if (!(priced.total > 0)) throw new ValidationError({ lines: "El total debe ser mayor que cero" });
  return { items, all, priced, rewards };
}

export async function createOrder(ctx: ExecContext, sessionId: string, d: OrderInput) {
  const session = await ctx.db.posSession.findUniqueOrThrow({ where: { id: sessionId }, include: { register: true } });
  if (session.status !== "open") throw new ValidationError({ session: "El turno está cerrado. Abre uno nuevo para vender." });
  const { items, all, priced } = await buildOrder(ctx, d);

  // Pagos: se acepta pagar de más solo en efectivo (se entrega cambio); se guardan netos
  const pays = d.payments.map((p) => ({ method: p.method, amount: r2(Number(p.amount)) })).filter((p) => p.amount !== 0);
  for (const p of pays) {
    if (!Number.isFinite(p.amount) || p.amount < 0) throw new ValidationError({ payments: "Valor de pago inválido" });
    if (!PAY_METHODS.some((m) => m.id === p.method)) throw new ValidationError({ payments: "Medio de pago inválido" });
  }
  const paid = r2(pays.reduce((s, p) => s + p.amount, 0));
  if (paid + 0.005 < priced.total) throw new ValidationError({ payments: `Falta por pagar ${(priced.total - paid).toLocaleString("es-CO")}` });
  let change = r2(paid - priced.total);
  const cashPaid = pays.filter((p) => p.method === "cash").reduce((s, p) => s + p.amount, 0);
  if (change > 0 && change > cashPaid + 0.005) throw new ValidationError({ payments: "Solo se puede dar cambio de un pago en efectivo; ajusta el valor de tarjeta o transferencia" });
  const net = pays.map((p) => {
    if (p.method !== "cash" || change <= 0) return p;
    const take = Math.min(change, p.amount);
    change = r2(change - take);
    return { ...p, amount: r2(p.amount - take) };
  }).filter((p) => p.amount > 0);

  let customerName = "Consumidor final";
  if (d.customerId) {
    const c = await ctx.db.customer.findUnique({ where: { id: d.customerId }, select: { name: true } });
    if (!c) throw new ValidationError({ customerId: "Cliente no encontrado" });
    customerName = c.name;
  }
  const journals = await Promise.all(net.map((p) => registerJournal(ctx, session.register, p.method)));

  const order = await ctx.db.$transaction(async (tx) => {
    const db = tx as unknown as typeof ctx.db;
    const o = await db.posOrder.create({
      data: {
        organizationId: ctx.orgId, number: await nextNumber(db, ctx.orgId, "POS", 6), sessionId, customerId: d.customerId || null, customerName,
        subtotal: priced.subtotal, tax: priced.tax, total: priced.total, createdById: ctx.actorId,
        lines: { create: priced.rows.map((r, i) => ({ productId: all[i].productId, description: all[i].description, quantity: r.quantity, unitPrice: r.unitPrice, discountPct: r.discountPct, taxRate: r.taxRate, subtotal: r.subtotal, total: r.total })) },
        payments: { create: net.map((p, i) => ({ method: p.method, journalId: journals[i], amount: p.amount })) },
      },
    });
    await consumeRewards(ctx, all, { type: "pos_order", id: o.id, number: o.number }, db);
    return o;
  });
  const points = await earnPoints(ctx, d.customerId, priced.total, { type: "pos_order", id: order.id, number: order.number, pos: true });
  let stockWarning: string | null = null;
  try {
    await moveStock(ctx, session.register.warehouseId, items, order.number, customerName, false);
  } catch (e) {
    stockWarning = (e as Error).message;
    console.error("[ORKEST] POS: no se pudo descontar inventario", order.number, e);
  }
  await emitEvent(ctx, "PosOrderPaid", "pos_order", order.id, { number: order.number, total: priced.total });
  return { order, change: r2(paid - priced.total), stockWarning, points };
}

/** Devolución total: venta en negativo en el turno abierto de la misma caja, reingreso de inventario. */
export async function refundOrder(ctx: ExecContext, orderId: string, method: PayMethod = "cash") {
  const o = await ctx.db.posOrder.findUniqueOrThrow({ where: { id: orderId }, include: { lines: true, session: { include: { register: true } } } });
  if (o.status !== "paid" || n(o.total) <= 0) throw new ValidationError({ status: "Esta venta ya fue devuelta o es una devolución" });
  const session = await ctx.db.posSession.findFirst({ where: { registerId: o.session.registerId, status: "open" } });
  if (!session) throw new ValidationError({ session: `Abre un turno en ${o.session.register.name} para registrar la devolución` });
  const journalId = await registerJournal(ctx, o.session.register, method);
  const refund = await ctx.db.$transaction(async (tx) => {
    const claimed = await tx.posOrder.updateMany({ where: { id: o.id, status: "paid" }, data: { status: "refunded" } });
    if (claimed.count !== 1) throw new ValidationError({ status: "Otra persona ya devolvió esta venta" });
    return tx.posOrder.create({
      data: {
        organizationId: ctx.orgId, number: await nextNumber(tx as unknown as typeof ctx.db, ctx.orgId, "POS", 6), sessionId: session.id, refundOfId: o.id,
        customerId: o.customerId, customerName: o.customerName, subtotal: -n(o.subtotal), tax: -n(o.tax), total: -n(o.total), createdById: ctx.actorId,
        lines: { create: o.lines.map((l) => ({ productId: l.productId, description: l.description, quantity: -n(l.quantity), unitPrice: n(l.unitPrice), discountPct: n(l.discountPct), taxRate: n(l.taxRate), subtotal: -n(l.subtotal), total: -n(l.total) })) },
        payments: { create: [{ method, journalId, amount: -n(o.total) }] },
      },
    });
  });
  try {
    await moveStock(ctx, o.session.register.warehouseId, o.lines.filter((l) => l.productId).map((l) => ({ productId: l.productId!, quantity: n(l.quantity) })), refund.number, o.customerName, true);
  } catch (e) {
    console.error("[ORKEST] POS: no se pudo reingresar inventario", refund.number, e);
  }
  // Puntos ganados y recompensas usadas en la venta original se devuelven
  await reverseMoves(ctx, "pos_order", o.id, refund.number, { type: "pos_order", id: refund.id });
  await emitEvent(ctx, "PosOrderRefunded", "pos_order", refund.id, { number: refund.number, original: o.number, total: n(o.total) });
  return refund;
}
