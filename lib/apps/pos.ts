import type { ExecContext } from "@/lib/core/context";
import { nextNumber } from "@/lib/core/db";
import { emitEvent } from "@/lib/core/events";
import { ValidationError } from "./crm";
import { assertWholeQuantities, createTransfer, defaultWarehouse, operationType, validateTransfer, virtualLocation } from "./stock";
import { consumeRewards, earnPoints, redeemCard, resolveCode, reverseMoves, type RewardLine } from "./loyalty";
import { findBom } from "./manufacturing";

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

// ───────────────────────────── Cajeros ─────────────────────────────

type Who = { can: (p: string) => boolean; actorId: string | null };
/** Cajero: vende pero no configura cajas. Solo ve y maneja los turnos que él mismo abrió. */
export const isCashier = (ctx: Who) => ctx.can("pos.write") && !ctx.can("pos.manage");
/** Filtro de turnos visibles (para el cajero, solo los suyos). */
export const visibleSessions = (ctx: Who) => (isCashier(ctx) ? { openedById: ctx.actorId } : {});
/** ¿Puede ver este turno? */
export const canSeeSession = (ctx: Who, s: { openedById: string | null }) => !isCashier(ctx) || s.openedById === ctx.actorId;

/** Solo quien abrió el turno (o quien administra cajas) vende, mueve efectivo y cierra en él. */
function assertOwnShift(ctx: ExecContext, s: { openedById: string | null; number: string }, manager: boolean) {
  if (!manager && s.openedById !== ctx.actorId) throw new ValidationError({ session: `El turno ${s.number} lo abrió otra persona. Abre tu propio turno o pide a un supervisor que lo cierre.` });
}

type Tx = Parameters<Parameters<ExecContext["db"]["$transaction"]>[0]>[0];
/**
 * Bloquea el turno dentro de la transacción y confirma que sigue abierto. Con FOR SHARE las ventas
 * no se bloquean entre sí, pero el cierre (FOR UPDATE) espera a que terminen y ninguna entra después.
 */
export async function lockOpenSession(tx: Tx, orgId: string, sessionId: string, mode: "share" | "update" = "share") {
  const rows = mode === "update"
    ? await tx.$queryRaw<{ status: string }[]>`SELECT "status" FROM "PosSession" WHERE "id" = ${sessionId} AND "organizationId" = ${orgId} FOR UPDATE`
    : await tx.$queryRaw<{ status: string }[]>`SELECT "status" FROM "PosSession" WHERE "id" = ${sessionId} AND "organizationId" = ${orgId} FOR SHARE`;
  if (!rows.length) throw new ValidationError({ session: "Turno no encontrado" });
  if (rows[0].status !== "open") throw new ValidationError({ session: "El turno está cerrado. Abre uno nuevo para vender." });
}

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

export type RegisterInput = { id?: string; name: string; warehouseId?: string; cashJournalId: string; cardJournalId?: string; transferJournalId?: string; receiptHeader?: string; receiptFooter?: string; autoPrint?: boolean; maxDiscountPct?: number; allowPriceChange?: boolean; quickCash?: number[] };

export async function saveRegister(ctx: ExecContext, d: RegisterInput) {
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
  const maxDiscountPct = d.maxDiscountPct ?? 100;
  if (!Number.isInteger(maxDiscountPct) || maxDiscountPct < 0 || maxDiscountPct > 100) throw new ValidationError({ maxDiscountPct: "El descuento máximo va de 0 a 100 %" });
  const quickCash = [...new Set((d.quickCash ?? [10000, 20000, 50000, 100000]).map((v) => Math.round(v)).filter((v) => v > 0))].sort((a, b) => a - b).slice(0, 8);
  const data = {
    name, warehouseId: d.warehouseId || null, cashJournalId: d.cashJournalId, cardJournalId: d.cardJournalId || null, transferJournalId: d.transferJournalId || null,
    receiptHeader: (d.receiptHeader ?? "").slice(0, 600), receiptFooter: (d.receiptFooter ?? "Gracias por su compra").slice(0, 600),
    autoPrint: d.autoPrint ?? false, maxDiscountPct, allowPriceChange: d.allowPriceChange ?? false, quickCash,
  };
  if (d.id) return ctx.db.posRegister.update({ where: { id: d.id }, data });
  return ctx.db.posRegister.create({ data: { organizationId: ctx.orgId, ...data } });
}

// ───────────────────────────── Turnos ─────────────────────────────

export async function openSession(ctx: ExecContext, registerId: string, openingCash: number) {
  if (!Number.isFinite(openingCash) || openingCash < 0) throw new ValidationError({ openingCash: "La base debe ser cero o más" });
  const reg = await ctx.db.posRegister.findUniqueOrThrow({ where: { id: registerId } });
  if (!reg.active) throw new ValidationError({ registerId: "La caja está inactiva" });
  // Un solo turno abierto por caja, aun si dos personas lo abren al mismo tiempo: se bloquea la caja
  const s = await ctx.db.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT "id" FROM "PosRegister" WHERE "id" = ${registerId} AND "organizationId" = ${ctx.orgId} FOR UPDATE`;
    const open = await tx.posSession.findFirst({ where: { registerId, status: "open" } });
    if (open) throw new ValidationError({ registerId: `La caja ya tiene el turno ${open.number} abierto` });
    return tx.posSession.create({
      data: { organizationId: ctx.orgId, number: await nextNumber(tx as unknown as typeof ctx.db, ctx.orgId, "TUR"), registerId, openedById: ctx.actorId, openingCash: r2(openingCash) },
    });
  });
  await emitEvent(ctx, "PosSessionOpened", "pos_session", s.id, { number: s.number, register: reg.name });
  return s;
}

/** Totales de un turno: ventas, devoluciones, por medio de pago y efectivo esperado en caja. */
export async function sessionSummary(ctx: ExecContext, sessionId: string) {
  const s = await ctx.db.posSession.findUniqueOrThrow({ where: { id: sessionId }, include: { register: true } });
  const [orders, moves] = await Promise.all([
    ctx.db.posOrder.findMany({ where: { sessionId }, include: { payments: true } }),
    ctx.db.posCashMove.findMany({ where: { sessionId }, orderBy: { createdAt: "asc" } }),
  ]);
  const byMethod: Record<string, number> = { cash: 0, card: 0, transfer: 0 };
  let sales = 0, refunds = 0, tax = 0;
  for (const o of orders) {
    const t = n(o.total);
    if (t >= 0) sales += t; else refunds += -t;
    tax += n(o.tax);
    for (const p of o.payments) byMethod[p.method] = r2((byMethod[p.method] ?? 0) + n(p.amount));
  }
  const cashIn = r2(moves.filter((m) => m.kind === "IN").reduce((a, m) => a + n(m.amount), 0));
  const cashOut = r2(moves.filter((m) => m.kind !== "IN").reduce((a, m) => a + n(m.amount), 0));
  const expectedCash = r2(n(s.openingCash) + (byMethod.cash ?? 0) + cashIn - cashOut);
  return { session: s, orders: orders.length, sales: r2(sales), refunds: r2(refunds), net: r2(sales - refunds), tax: r2(tax), byMethod, expectedCash, cashIn, cashOut, moves };
}

export async function closeSession(ctx: ExecContext, sessionId: string, closingCash: number, note = "", opts: { manager?: boolean } = {}) {
  if (!Number.isFinite(closingCash) || closingCash < 0) throw new ValidationError({ closingCash: "Escribe el efectivo contado" });
  const current = await ctx.db.posSession.findUniqueOrThrow({ where: { id: sessionId } });
  if (current.status !== "open") throw new ValidationError({ status: "El turno ya está cerrado" });
  assertOwnShift(ctx, current, opts.manager ?? false);
  // El esperado se calcula con el turno bloqueado: una venta que se esté registrando entra completa o no entra
  const sum = await ctx.db.$transaction(async (tx) => {
    try { await lockOpenSession(tx, ctx.orgId, sessionId, "update"); } catch { throw new ValidationError({ status: "Otra persona cerró el turno" }); }
    const s = await sessionSummary({ ...ctx, db: tx as unknown as typeof ctx.db }, sessionId);
    await tx.posSession.update({
      where: { id: sessionId },
      data: { status: "closed", closedAt: new Date(), closedById: ctx.actorId, closingCash: r2(closingCash), expectedCash: s.expectedCash, note: note.slice(0, 500) },
    });
    return s;
  });
  const difference = r2(closingCash - sum.expectedCash);
  await emitEvent(ctx, "PosSessionClosed", "pos_session", sessionId, { number: sum.session.number, sales: sum.net, difference });
  return { ...sum, difference };
}

// ───────────────────────────── Ventas ─────────────────────────────

export type CartLine = { productId: string; quantity: number; discountPct?: number; /** Precio sin IVA cambiado en caja (si la caja lo permite) */ unitPrice?: number };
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
async function moveStock(ctx: ExecContext, warehouseId: string | null, items: { productId: string; quantity: number }[], ref: string, partner: string, inbound: boolean, sourceId: string) {
  // Una venta (o devolución) mueve inventario una sola vez
  if (await ctx.db.transfer.findFirst({ where: { sourceType: "pos_order", sourceId, status: { not: "canceled" } }, select: { id: true } })) return null;
  const products = await ctx.db.product.findMany({ where: { id: { in: items.map((i) => i.productId) } }, select: { id: true, kind: true } });
  const kind = new Map(products.map((p) => [p.id, p.kind]));
  const lines: { productId: string; quantity: number }[] = [];
  for (const i of items) {
    if (!(i.quantity > 0)) continue;
    const k = kind.get(i.productId);
    if (k !== "GOODS" && k !== "COMBO") continue;
    // Combo, o producto con lista de materiales tipo kit (como en los pedidos): salen (o vuelven) sus componentes
    const kit = await findBom(ctx, i.productId, "KIT");
    if (k === "GOODS" && kit?.type !== "KIT") { lines.push(i); continue; }
    for (const c of kit?.lines ?? []) lines.push({ productId: c.componentId, quantity: r3((i.quantity * n(c.quantity)) / (n(kit!.quantity) || 1)) });
  }
  if (!lines.length) return null;
  const wh = warehouseId ? await ctx.db.warehouse.findUniqueOrThrow({ where: { id: warehouseId } }) : await defaultWarehouse(ctx);
  const customer = await virtualLocation(ctx, "CUSTOMER");
  const op = await operationType(ctx, wh.id, inbound ? "RECEIPT" : "DELIVERY");
  const t = await createTransfer(ctx, {
    operationTypeId: op.id, srcLocationId: inbound ? customer.id : wh.stockLocationId!, destLocationId: inbound ? wh.stockLocationId! : customer.id,
    lines, origin: ref, sourceType: "pos_order", sourceId, partnerName: partner,
  });
  await validateTransfer(ctx, t.id, undefined, { allowNegative: true });
  return t;
}

type OrderInput = {
  customerId?: string; lines: CartLine[]; payments: CartPayment[]; rewardCodes?: string[]; redeemCardId?: string; note?: string;
  /** Clave única del cobro generada por la terminal: si llega dos veces (doble clic, reintento sin conexión) la venta se registra una sola vez */
  clientKey?: string;
};
const SALE_KEY = /^[A-Za-z0-9_-]{16,64}$/;
/** Reglas de la caja para la venta: tope de descuento y cambio de precio (quien configura cajas no tiene tope). */
export type SellRules = { maxDiscountPct: number; allowPriceChange: boolean; manager: boolean };

/** Arma las líneas de la venta (productos + recompensas resueltas en el servidor) y sus totales. */
export async function buildOrder(ctx: ExecContext, d: Omit<OrderInput, "payments">, rules: SellRules = { maxDiscountPct: 100, allowPriceChange: false, manager: true }) {
  const items = d.lines.map((l) => ({ ...l, quantity: r3(Number(l.quantity)), discountPct: Number(l.discountPct ?? 0) })).filter((l) => l.quantity !== 0);
  for (const l of items) {
    if (!rules.manager && l.discountPct > rules.maxDiscountPct) throw new ValidationError({ lines: `El descuento máximo permitido en esta caja es ${rules.maxDiscountPct} %` });
    if (l.unitPrice !== undefined && l.unitPrice !== null) {
      if (!rules.allowPriceChange && !rules.manager) throw new ValidationError({ lines: "Esta caja no permite cambiar precios" });
      if (!Number.isFinite(Number(l.unitPrice)) || Number(l.unitPrice) < 0) throw new ValidationError({ lines: "Precio inválido" });
    }
  }
  if (!items.length) throw new ValidationError({ lines: "Agrega al menos un producto" });
  await assertWholeQuantities(ctx, items);
  for (const l of items) {
    if (!Number.isFinite(l.quantity) || l.quantity <= 0) throw new ValidationError({ lines: "Cantidad inválida" });
    if (!Number.isFinite(l.discountPct) || l.discountPct < 0 || l.discountPct > 100) throw new ValidationError({ lines: "El descuento va de 0 a 100 %" });
  }
  const products = new Map((await ctx.db.product.findMany({ where: { id: { in: items.map((l) => l.productId) }, active: true, canBeSold: true } })).map((p) => [p.id, p]));
  if (products.size !== new Set(items.map((l) => l.productId)).size) throw new ValidationError({ lines: "Hay productos que no existen o no se pueden vender" });
  const priceOf = (l: (typeof items)[number]) => (l.unitPrice !== undefined && l.unitPrice !== null ? r2(Number(l.unitPrice)) : n(products.get(l.productId)!.price));
  const base = priceCart(items.map((l) => {
    const p = products.get(l.productId)!;
    return { quantity: l.quantity, unitPrice: priceOf(l), discountPct: l.discountPct, taxRate: n(p.taxRate) };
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
      return { productId: l.productId as string | null, description: p.name, quantity: l.quantity, unitPrice: priceOf(l), discountPct: l.discountPct, taxRate: n(p.taxRate), rewardCardId: null as string | null, rewardPoints: null as number | null };
    }),
    ...rewards.map((r) => ({ productId: null, description: r.description, quantity: 1, unitPrice: r.unitPrice, discountPct: 0, taxRate: r.taxRate, rewardCardId: r.rewardCardId, rewardPoints: r.rewardPoints })),
  ];
  const priced = priceCart(all);
  if (!(priced.total > 0)) throw new ValidationError({ lines: "El total debe ser mayor que cero" });
  return { items, all, priced, rewards };
}

export async function createOrder(ctx: ExecContext, sessionId: string, d: OrderInput, opts: { manager?: boolean } = {}) {
  if (d.clientKey !== undefined && !SALE_KEY.test(d.clientKey)) throw new ValidationError({ clientKey: "Clave de cobro inválida" });
  const key = d.clientKey;
  // Reintento de un cobro ya registrado: se devuelve la misma venta sin cobrar ni descontar de nuevo
  const replay = async () => {
    const prev = key ? await ctx.db.posOrder.findUnique({ where: { id: key } }) : null;
    if (!prev) return null;
    if (prev.sessionId !== sessionId || prev.createdById !== ctx.actorId) throw new ValidationError({ clientKey: "Clave de cobro repetida" });
    return { order: prev, change: r2(n(prev.tendered) - n(prev.total)), stockWarning: null as string | null, points: 0, replayed: true };
  };
  const again = await replay();
  if (again) return again;
  const session = await ctx.db.posSession.findUniqueOrThrow({ where: { id: sessionId }, include: { register: true } });
  if (session.status !== "open") throw new ValidationError({ session: "El turno está cerrado. Abre uno nuevo para vender." });
  assertOwnShift(ctx, session, opts.manager ?? false);
  const { items, all, priced } = await buildOrder(ctx, d, { maxDiscountPct: session.register.maxDiscountPct, allowPriceChange: session.register.allowPriceChange, manager: opts.manager ?? false });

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

  let order;
  try {
    order = await ctx.db.$transaction(async (tx) => {
      const db = tx as unknown as typeof ctx.db;
      await lockOpenSession(tx, ctx.orgId, sessionId);
      const o = await db.posOrder.create({
        data: {
          ...(key ? { id: key } : {}), organizationId: ctx.orgId, number: await nextNumber(db, ctx.orgId, "POS", 6), sessionId, customerId: d.customerId || null, customerName,
          subtotal: priced.subtotal, tax: priced.tax, total: priced.total, createdById: ctx.actorId, note: (d.note ?? "").trim().slice(0, 300), tendered: paid,
          lines: { create: priced.rows.map((r, i) => ({ productId: all[i].productId, description: all[i].description, quantity: r.quantity, unitPrice: r.unitPrice, discountPct: r.discountPct, taxRate: r.taxRate, subtotal: r.subtotal, total: r.total })) },
          payments: { create: net.map((p, i) => ({ method: p.method, journalId: journals[i], amount: p.amount })) },
        },
      });
      await consumeRewards(ctx, all, { type: "pos_order", id: o.id, number: o.number }, db);
      return o;
    });
  } catch (e) {
    // Dos clics a la vez con la misma clave: la segunda choca con la primera y devuelve esa venta
    if (key && (e as { code?: string }).code === "P2002") { const prev = await replay(); if (prev) return prev; }
    throw e;
  }
  // Primero el inventario (la venta ya quedó cobrada): si los puntos fallan, no se pierde el descuento de existencias
  let stockWarning: string | null = null;
  try {
    await moveStock(ctx, session.register.warehouseId, items, order.number, customerName, false, order.id);
  } catch (e) {
    stockWarning = (e as Error).message;
    console.error("[ORKEST] POS: no se pudo descontar inventario", order.number, e);
  }
  const points = await earnPoints(ctx, d.customerId, priced.total, { type: "pos_order", id: order.id, number: order.number, pos: true }).catch((e) => {
    console.error("[ORKEST] POS: no se pudieron sumar los puntos", order.number, e);
    return 0;
  });
  await emitEvent(ctx, "PosOrderPaid", "pos_order", order.id, { number: order.number, total: priced.total });
  return { order, change: r2(paid - priced.total), stockWarning, points, replayed: false };
}

/**
 * Devolución total o parcial: venta en negativo en el turno abierto de la misma caja y reingreso de inventario.
 * Parcial: se elige cantidad por línea; el valor se prorratea si la venta tuvo descuentos de recompensas.
 */
export async function refundOrder(ctx: ExecContext, orderId: string, method: PayMethod = "cash", only?: { lineId: string; quantity: number }[]) {
  const o = await ctx.db.posOrder.findUniqueOrThrow({ where: { id: orderId }, include: { lines: true, session: { include: { register: true } } } });
  if (!["paid", "partial"].includes(o.status) || n(o.total) <= 0) throw new ValidationError({ status: "Esta venta ya fue devuelta o es una devolución" });
  const session = await ctx.db.posSession.findFirst({ where: { registerId: o.session.registerId, status: "open" } });
  if (!session) throw new ValidationError({ session: `Abre un turno en ${o.session.register.name} para registrar la devolución` });
  if (!PAY_METHODS.some((m) => m.id === method)) throw new ValidationError({ method: "Medio de pago inválido" });
  const productLines = o.lines.filter((l) => l.productId);
  const pick = only?.length
    ? only.filter((x) => Number(x.quantity) > 0).map((x) => {
      const l = productLines.find((p) => p.id === x.lineId);
      if (!l) throw new ValidationError({ lines: "Línea no encontrada en la venta" });
      const left = r3(n(l.quantity) - n(l.refundedQty));
      if (r3(Number(x.quantity)) > left + 0.0005) throw new ValidationError({ lines: `De «${l.description}» solo quedan ${left} por devolver` });
      return { line: l, qty: r3(Number(x.quantity)) };
    })
    : productLines.map((l) => ({ line: l, qty: r3(n(l.quantity) - n(l.refundedQty)) })).filter((x) => x.qty > 0);
  if (!pick.length) throw new ValidationError({ lines: "Elige qué productos se devuelven" });
  await assertWholeQuantities(ctx, pick.map((p) => ({ productId: p.line.productId, quantity: p.qty })));
  // Factor de prorrateo por descuentos de recompensas (líneas sin producto, negativas)
  const productTotal = productLines.reduce((a, l) => a + n(l.total), 0);
  const productSub = productLines.reduce((a, l) => a + n(l.subtotal), 0);
  const fTotal = productTotal ? n(o.total) / productTotal : 1;
  const fSub = productSub ? n(o.subtotal) / productSub : 1;
  const rows = pick.map(({ line, qty }) => {
    const share = qty / n(line.quantity);
    return { line, qty, subtotal: r2(n(line.subtotal) * share * fSub), total: r2(n(line.total) * share * fTotal) };
  });
  const remainingAfter = productLines.reduce((a, l) => a + (n(l.quantity) - n(l.refundedQty)), 0) - rows.reduce((a, r) => a + r.qty, 0);
  const full = remainingAfter <= 0.0005;
  // En la devolución total se devuelve exactamente lo cobrado menos lo ya devuelto (evita centavos por redondeo)
  const already = await ctx.db.posOrder.aggregate({ where: { refundOfId: o.id }, _sum: { total: true, subtotal: true } });
  const total = full ? r2(n(o.total) + n(already._sum.total)) : r2(rows.reduce((a, r) => a + r.total, 0));
  const subtotal = full ? r2(n(o.subtotal) + n(already._sum.subtotal)) : r2(rows.reduce((a, r) => a + r.subtotal, 0));
  const journalId = await registerJournal(ctx, o.session.register, method);
  if (method === "cash") {
    const { expectedCash } = await sessionSummary(ctx, session.id);
    if (total > expectedCash + 0.005) throw new ValidationError({ method: `En la caja solo debería haber ${expectedCash.toLocaleString("es-CO")} en efectivo: devuelve por tarjeta o transferencia` });
  }
  const refund = await ctx.db.$transaction(async (tx) => {
    await lockOpenSession(tx, ctx.orgId, session.id);
    for (const r of rows) {
      const c = await tx.posOrderLine.updateMany({ where: { id: r.line.id, refundedQty: r.line.refundedQty }, data: { refundedQty: { increment: r.qty } } });
      if (c.count !== 1) throw new ValidationError({ status: "Otra persona registró una devolución de esta venta al mismo tiempo; vuelve a intentarlo" });
    }
    await tx.posOrder.update({ where: { id: o.id }, data: { status: full ? "refunded" : "partial" } });
    return tx.posOrder.create({
      data: {
        organizationId: ctx.orgId, number: await nextNumber(tx as unknown as typeof ctx.db, ctx.orgId, "POS", 6), sessionId: session.id, refundOfId: o.id,
        customerId: o.customerId, customerName: o.customerName, subtotal: -subtotal, tax: -r2(total - subtotal), total: -total, createdById: ctx.actorId, status: "paid",
        lines: { create: rows.map((r) => ({ productId: r.line.productId, description: r.line.description, quantity: -r.qty, unitPrice: n(r.line.unitPrice), discountPct: n(r.line.discountPct), taxRate: n(r.line.taxRate), subtotal: -r.subtotal, total: -r.total, refundOfLineId: r.line.id })) },
        payments: { create: [{ method, journalId, amount: -total }] },
      },
    });
  });
  try {
    await moveStock(ctx, o.session.register.warehouseId, rows.map((r) => ({ productId: r.line.productId!, quantity: r.qty })), refund.number, o.customerName, true, refund.id);
  } catch (e) {
    console.error("[ORKEST] POS: no se pudo reingresar inventario", refund.number, e);
  }
  // Puntos ganados y recompensas usadas se devuelven al completar la devolución
  if (full) await reverseMoves(ctx, "pos_order", o.id, refund.number, { type: "pos_order", id: refund.id });
  await emitEvent(ctx, "PosOrderRefunded", "pos_order", refund.id, { number: refund.number, original: o.number, total, partial: !full });
  return refund;
}
