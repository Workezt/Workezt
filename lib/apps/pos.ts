import { randomUUID } from "node:crypto";
import type { ExecContext } from "@/lib/core/context";
import { nextNumber } from "@/lib/core/db";
import { emitEvent } from "@/lib/core/events";
import { ValidationError } from "./crm";
import { assertWholeQuantities, createTransfer, defaultWarehouse, moveInTx, operationType, validateTransfer, virtualLocation } from "./stock";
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
 *  - Inventario y puntos van en la misma transacción de la venta. Si el movimiento de inventario falla
 *    (p. ej. un lote que no alcanza), la venta igual queda y el inventario queda pendiente para reintentar.
 *
 * TODO(DIAN): documento equivalente electrónico (tiquete POS electrónico). Hoy el tiquete es un comprobante
 * interno; cuando esté el proveedor tecnológico, cada venta debe generar su documento equivalente con CUDE.
 */

const n = (v: unknown) => Number(v ?? 0);
const r2 = (v: number) => Math.round(v * 100) / 100;
const r3 = (v: number) => Math.round(v * 1000) / 1000;

export const PAY_METHODS = [
  { id: "cash", label: "Efectivo" },
  { id: "card", label: "Tarjeta" },
  { id: "transfer", label: "Transferencia" },
  { id: "nequi", label: "Nequi" },
  { id: "daviplata", label: "Daviplata" },
] as const;
export type PayMethod = (typeof PAY_METHODS)[number]["id"];
export const PAY_LABEL: Record<string, string> = Object.fromEntries(PAY_METHODS.map((m) => [m.id, m.label]));
export const CARD_TYPES: Record<string, string> = { debit: "Débito", credit: "Crédito" };
/** Comprador sin identificar (DIAN): consumidor final. */
export const CONSUMIDOR_FINAL = { docType: "CC", doc: "222222222222", name: "Consumidor final" } as const;
export const DOC_TYPES: Record<string, string> = { CC: "Cédula de ciudadanía", NIT: "NIT", CE: "Cédula de extranjería", PAS: "Pasaporte", TI: "Tarjeta de identidad", PPT: "Permiso por protección temporal" };
/** Billetes y monedas colombianos para el conteo del arqueo. */
export const DENOMINATIONS = [100000, 50000, 20000, 10000, 5000, 2000, 1000, 500, 200, 100, 50] as const;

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

export type RegisterInput = { id?: string; name: string; warehouseId?: string; cashJournalId: string; cardJournalId?: string; transferJournalId?: string; receiptHeader?: string; receiptFooter?: string; autoPrint?: boolean; maxDiscountPct?: number; allowPriceChange?: boolean; quickCash?: number[]; /** Diferencia de arqueo aceptada sin aprobación */ cashTolerance?: number };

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
  const cashTolerance = d.cashTolerance ?? 5000;
  if (!Number.isFinite(cashTolerance) || cashTolerance < 0) throw new ValidationError({ cashTolerance: "La tolerancia del arqueo debe ser cero o más" });
  const quickCash = [...new Set((d.quickCash ?? [10000, 20000, 50000, 100000]).map((v) => Math.round(v)).filter((v) => v > 0))].sort((a, b) => a - b).slice(0, 8);
  const data = {
    name, warehouseId: d.warehouseId || null, cashJournalId: d.cashJournalId, cardJournalId: d.cardJournalId || null, transferJournalId: d.transferJournalId || null,
    receiptHeader: (d.receiptHeader ?? "").slice(0, 600), receiptFooter: (d.receiptFooter ?? "Gracias por su compra").slice(0, 600),
    autoPrint: d.autoPrint ?? false, maxDiscountPct, allowPriceChange: d.allowPriceChange ?? false, quickCash, cashTolerance: r2(cashTolerance),
  };
  if (d.id) return ctx.db.posRegister.update({ where: { id: d.id }, data });
  return ctx.db.posRegister.create({ data: { organizationId: ctx.orgId, ...data } });
}

/** Activa o desactiva una caja. No se desactiva con un turno abierto: primero hay que cerrarlo. */
export async function setRegisterActive(ctx: ExecContext, registerId: string, active: boolean) {
  return ctx.db.$transaction(async (tx) => {
    // Mismo bloqueo que abrir turno: nadie abre uno mientras se desactiva
    await tx.$queryRaw`SELECT "id" FROM "PosRegister" WHERE "id" = ${registerId} AND "organizationId" = ${ctx.orgId} FOR UPDATE`;
    const reg = await tx.posRegister.findUnique({ where: { id: registerId } });
    if (!reg) throw new ValidationError({ id: "Caja no encontrada" });
    if (!active) {
      const open = await tx.posSession.findFirst({ where: { registerId, status: "open" }, select: { number: true } });
      if (open) throw new ValidationError({ id: `La caja tiene el turno ${open.number} abierto. Ciérralo antes de desactivarla.` });
    }
    return tx.posRegister.update({ where: { id: registerId }, data: { active } });
  });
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
  // Nequi y Daviplata aparecen solo si se usaron (la mayoría de cajas no los reciben)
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

export type CloseOptions = {
  manager?: boolean;
  /** Lo contado en los demás medios (vouchers del datáfono, transferencias, Nequi…): se compara con lo esperado */
  counted?: Record<string, number>;
  /** Conteo de billetes y monedas { "50000": 3 }: si llega, debe sumar el efectivo contado */
  denominations?: Record<string, number>;
};

/** Suma de un conteo de billetes y monedas (solo denominaciones colombianas, cantidades enteras). */
export function denominationTotal(d: Record<string, number>) {
  let total = 0;
  for (const [k, v] of Object.entries(d)) {
    const value = Number(k), count = Number(v);
    if (!count) continue;
    if (!DENOMINATIONS.includes(value as (typeof DENOMINATIONS)[number])) throw new ValidationError({ denominations: `Denominación inválida: ${k}` });
    if (!Number.isInteger(count) || count < 0) throw new ValidationError({ denominations: "Las cantidades de billetes y monedas deben ser enteras" });
    total += value * count;
  }
  return r2(total);
}

/** Diferencia que exige aprobación: supera la tolerancia de la caja. */
export const exceedsTolerance = (difference: number, tolerance: unknown) => Math.abs(difference) > n(tolerance) + 0.005;

export async function closeSession(ctx: ExecContext, sessionId: string, closingCash: number, note = "", opts: CloseOptions = {}) {
  if (!Number.isFinite(closingCash) || closingCash < 0) throw new ValidationError({ closingCash: "Escribe el efectivo contado" });
  const current = await ctx.db.posSession.findUniqueOrThrow({ where: { id: sessionId }, include: { register: true } });
  if (current.status !== "open") throw new ValidationError({ status: "El turno ya está cerrado" });
  assertOwnShift(ctx, current, opts.manager ?? false);
  const denoms = opts.denominations && Object.values(opts.denominations).some((v) => Number(v) > 0) ? opts.denominations : null;
  if (denoms) {
    const sum = denominationTotal(denoms);
    if (Math.abs(sum - closingCash) > 0.005) throw new ValidationError({ closingCash: `El conteo de billetes y monedas suma ${sum.toLocaleString("es-CO")}, pero escribiste ${closingCash.toLocaleString("es-CO")}` });
  }
  const counted: Record<string, number> = { cash: r2(closingCash) };
  for (const [m, v] of Object.entries(opts.counted ?? {})) {
    if (m === "cash" || v === undefined || v === null || Number.isNaN(Number(v))) continue;
    if (!PAY_METHODS.some((p) => p.id === m)) throw new ValidationError({ counted: "Medio de pago inválido" });
    if (!Number.isFinite(Number(v)) || Number(v) < 0) throw new ValidationError({ counted: `Valor contado inválido en ${PAY_LABEL[m]}` });
    counted[m] = r2(Number(v));
  }
  const text = note.trim().slice(0, 500);
  // El esperado se calcula con el turno bloqueado: una venta que se esté registrando entra completa o no entra
  const sum = await ctx.db.$transaction(async (tx) => {
    try { await lockOpenSession(tx, ctx.orgId, sessionId, "update"); } catch { throw new ValidationError({ status: "Otra persona cerró el turno" }); }
    const s = await sessionSummary({ ...ctx, db: tx as unknown as typeof ctx.db }, sessionId);
    const difference = r2(closingCash - s.expectedCash);
    const needsApproval = exceedsTolerance(difference, current.register.cashTolerance);
    if (needsApproval && text.length < 5) {
      throw new ValidationError({ note: `La diferencia de ${Math.abs(difference).toLocaleString("es-CO")} supera la tolerancia de la caja (${n(current.register.cashTolerance).toLocaleString("es-CO")}): explica en observaciones qué pasó` });
    }
    // Quien administra cajas aprueba al cerrar; si cierra el cajero, queda pendiente de un supervisor
    const approved = needsApproval && opts.manager;
    await tx.posSession.update({
      where: { id: sessionId },
      data: {
        status: "closed", closedAt: new Date(), closedById: ctx.actorId, closingCash: r2(closingCash), expectedCash: s.expectedCash, note: text,
        countedByMethod: counted, denominations: denoms ?? undefined, needsApproval,
        ...(approved ? { approvedById: ctx.actorId, approvedAt: new Date(), approvalNote: text } : {}),
      },
    });
    return { ...s, difference, needsApproval, approved: !!approved };
  });
  await emitEvent(ctx, "PosSessionClosed", "pos_session", sessionId, { number: sum.session.number, sales: sum.net, difference: sum.difference, needsApproval: sum.needsApproval && !sum.approved });
  return sum;
}

/** Comparación esperado vs. contado por medio de pago de un turno cerrado. */
export function methodCounts(s: { countedByMethod: unknown; closingCash: unknown; expectedCash: unknown }, byMethod: Record<string, number>) {
  const counted = (s.countedByMethod ?? {}) as Record<string, number>;
  const methods = PAY_METHODS.map((m) => m.id).filter((m) => m === "cash" || (byMethod[m] ?? 0) !== 0 || counted[m] !== undefined);
  return methods.map((m) => {
    const expected = m === "cash" ? n(s.expectedCash) : r2(byMethod[m] ?? 0);
    const got = m === "cash" ? (s.closingCash === null || s.closingCash === undefined ? null : n(s.closingCash)) : counted[m] === undefined ? null : n(counted[m]);
    return { method: m, label: PAY_LABEL[m], expected, counted: got, difference: got === null ? null : r2(got - expected) };
  });
}

/** El supervisor aprueba la diferencia de un turno que el cajero cerró por fuera de la tolerancia. */
export async function approveSessionDifference(ctx: ExecContext, sessionId: string, note: string) {
  const text = note.trim().slice(0, 500);
  if (text.length < 3) throw new ValidationError({ approvalNote: "Escribe la nota de aprobación" });
  const s = await ctx.db.posSession.findUniqueOrThrow({ where: { id: sessionId } });
  if (s.status !== "closed" || !s.needsApproval) throw new ValidationError({ status: "Este turno no tiene diferencias por aprobar" });
  const c = await ctx.db.posSession.updateMany({ where: { id: sessionId, approvedAt: null }, data: { approvedById: ctx.actorId, approvedAt: new Date(), approvalNote: text } });
  if (c.count !== 1) throw new ValidationError({ status: "La diferencia ya fue aprobada" });
  await emitEvent(ctx, "PosSessionApproved", "pos_session", sessionId, { number: s.number });
}

// ───────────────────────────── Ventas ─────────────────────────────

export type CartLine = { productId: string; quantity: number; discountPct?: number; /** Precio sin IVA cambiado en caja (si la caja lo permite) */ unitPrice?: number };
export type CartPayment = { method: string; amount: number; /** Comprobante o autorización (tarjeta) o referencia (billeteras) */ reference?: string; /** Tarjeta: debit | credit */ cardType?: string };
/** Comprador identificado a pedido del cliente (sin crearlo en CRM). */
export type Buyer = { docType?: string; doc?: string; name?: string; email?: string };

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
  if (!PAY_METHODS.some((m) => m.id === method)) throw new ValidationError({ payments: "Medio de pago inválido" });
  // Nequi y Daviplata llegan a la cuenta de transferencias (o al banco principal)
  const id = method === "card" ? reg.cardJournalId : reg.transferJournalId;
  if (id) return id;
  return (await journalOf(ctx, "BANK", "BNK", "Banco")).id;
}

type StockMove = Parameters<typeof createTransfer>[1];

/**
 * Arma el movimiento de inventario de una venta (o su reingreso en una devolución): solo productos físicos,
 * los combos y kits salen por sus componentes. Solo lee (se llama antes de abrir la transacción).
 */
async function planStock(ctx: ExecContext, warehouseId: string | null, items: { productId: string; quantity: number }[], ref: string, partner: string, inbound: boolean, sourceId: string): Promise<StockMove | null> {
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
  return {
    operationTypeId: op.id, srcLocationId: inbound ? customer.id : wh.stockLocationId!, destLocationId: inbound ? wh.stockLocationId! : customer.id,
    lines, origin: ref, sourceType: "pos_order", sourceId, partnerName: partner,
  };
}

type Planned = { plan: StockMove | null; error: string | null };
/** planStock sin frenar la venta: si no se puede armar (p. ej. el almacén no tiene tipo de despacho), queda pendiente. */
const tryPlan = (p: Promise<StockMove | null>): Promise<Planned> =>
  p.then((plan) => ({ plan, error: null }), (e: Error) => ({ plan: null, error: (e.message || "No se pudo preparar el inventario").slice(0, 300) }));

/**
 * Mueve el inventario dentro de la transacción de la venta, en un punto de guardado: si falla, se deshace
 * solo el movimiento (la venta sigue) y se devuelve el error para dejarlo pendiente.
 */
async function stockInTx(ctx: ExecContext, tx: Tx, planned: Planned, origin: string) {
  if (planned.error) return { after: null as null | ((c: ExecContext) => Promise<unknown>), error: planned.error as string | null };
  if (!planned.plan) return { after: null as null | ((c: ExecContext) => Promise<unknown>), error: null as string | null };
  const plan = { ...planned.plan, origin };
  await tx.$executeRawUnsafe("SAVEPOINT pos_stock");
  try {
    const m = await moveInTx({ ...ctx, db: tx as unknown as typeof ctx.db }, plan, { allowNegative: true });
    await tx.$executeRawUnsafe("RELEASE SAVEPOINT pos_stock");
    return { after: m.after, error: null };
  } catch (e) {
    await tx.$executeRawUnsafe("ROLLBACK TO SAVEPOINT pos_stock");
    console.error("[ORKEST] POS: inventario pendiente", plan.origin, e);
    return { after: null, error: ((e as Error).message || "No se pudo mover el inventario").slice(0, 300) };
  }
}

/** Reintenta el inventario pendiente de una venta o devolución (desde el turno). Idempotente. */
export async function retryPosStock(ctx: ExecContext, orderId: string) {
  const o = await ctx.db.posOrder.findUniqueOrThrow({ where: { id: orderId }, include: { lines: true, session: { include: { register: true } } } });
  if (!o.stockPending) return { done: true, already: true };
  const existing = await ctx.db.transfer.findFirst({ where: { sourceType: "pos_order", sourceId: o.id, status: { not: "canceled" } }, select: { id: true, status: true } });
  try {
    if (existing && existing.status !== "done") await validateTransfer(ctx, existing.id, undefined, { allowNegative: true });
    if (!existing) {
      const inbound = n(o.total) < 0;
      const plan = await planStock(ctx, o.session.register.warehouseId, o.lines.filter((l) => l.productId).map((l) => ({ productId: l.productId!, quantity: Math.abs(n(l.quantity)) })), o.number, o.customerName, inbound, o.id);
      if (plan) {
        const t = await createTransfer(ctx, plan);
        await validateTransfer(ctx, t.id, undefined, { allowNegative: true });
      }
    }
  } catch (e) {
    await ctx.db.posOrder.update({ where: { id: o.id }, data: { stockError: ((e as Error).message || "Error").slice(0, 300) } });
    throw new ValidationError({ stock: `No se pudo mover el inventario de ${o.number}: ${(e as Error).message}` });
  }
  await ctx.db.posOrder.update({ where: { id: o.id }, data: { stockPending: false, stockError: null } });
  return { done: true, already: false };
}

type OrderInput = {
  customerId?: string; lines: CartLine[]; payments: CartPayment[]; rewardCodes?: string[]; redeemCardId?: string; note?: string;
  /** Datos del comprador cuando pide factura a su nombre y no está en clientes */
  buyer?: Buyer;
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
  // Una tarjeta regalo, los puntos o un cupón pueden cubrir toda la compra
  if (rewards.length ? priced.total < 0 : !(priced.total > 0)) throw new ValidationError({ lines: "El total debe ser mayor que cero" });
  return { items, all, priced, rewards };
}

/** Identificación del comprador: cliente de CRM, comprador escrito en caja o consumidor final. */
async function resolveBuyer(ctx: ExecContext, customerId: string | undefined, b: Buyer | undefined) {
  if (customerId) {
    const c = await ctx.db.customer.findUnique({ where: { id: customerId }, select: { name: true, taxId: true, email: true } });
    if (!c) throw new ValidationError({ customerId: "Cliente no encontrado" });
    return { customerName: c.name, customerDocType: null as string | null, customerDoc: c.taxId || null, customerEmail: c.email || null };
  }
  const doc = (b?.doc ?? "").replace(/[^0-9A-Za-z-]/g, "").slice(0, 20);
  const name = (b?.name ?? "").trim().slice(0, 120);
  const email = (b?.email ?? "").trim().toLowerCase().slice(0, 120);
  if (!doc && !name && !email) return { customerName: CONSUMIDOR_FINAL.name, customerDocType: CONSUMIDOR_FINAL.docType, customerDoc: CONSUMIDOR_FINAL.doc, customerEmail: null };
  const docType = b?.docType && b.docType in DOC_TYPES ? b.docType : "CC";
  if (!doc) throw new ValidationError({ buyer: "Escribe el número de documento del comprador" });
  if (!name) throw new ValidationError({ buyer: "Escribe el nombre del comprador" });
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new ValidationError({ buyer: "Correo del comprador inválido" });
  return { customerName: name, customerDocType: docType, customerDoc: doc, customerEmail: email || null };
}

export async function createOrder(ctx: ExecContext, sessionId: string, d: OrderInput, opts: { manager?: boolean } = {}) {
  if (d.clientKey !== undefined && !SALE_KEY.test(d.clientKey)) throw new ValidationError({ clientKey: "Clave de cobro inválida" });
  const key = d.clientKey;
  // Reintento de un cobro ya registrado: se devuelve la misma venta sin cobrar ni descontar de nuevo
  const replay = async () => {
    const prev = key ? await ctx.db.posOrder.findUnique({ where: { id: key } }) : null;
    if (!prev) return null;
    if (prev.sessionId !== sessionId || prev.createdById !== ctx.actorId) throw new ValidationError({ clientKey: "Clave de cobro repetida" });
    return { order: prev, change: r2(n(prev.tendered) - n(prev.total)), stockWarning: prev.stockPending ? prev.stockError : null, points: 0, replayed: true };
  };
  const again = await replay();
  if (again) return again;
  const session = await ctx.db.posSession.findUniqueOrThrow({ where: { id: sessionId }, include: { register: true } });
  if (session.status !== "open") throw new ValidationError({ session: "El turno está cerrado. Abre uno nuevo para vender." });
  if (!session.register.active) throw new ValidationError({ session: `La caja ${session.register.name} está desactivada: no se puede vender en ella` });
  assertOwnShift(ctx, session, opts.manager ?? false);
  const { items, all, priced } = await buildOrder(ctx, d, { maxDiscountPct: session.register.maxDiscountPct, allowPriceChange: session.register.allowPriceChange, manager: opts.manager ?? false });

  // Pagos: se acepta pagar de más solo en efectivo (se entrega cambio); se guardan netos
  const pays = d.payments.map((p) => ({
    method: p.method, amount: r2(Number(p.amount)),
    reference: (p.reference ?? "").trim().slice(0, 60) || null,
    cardType: p.method === "card" && p.cardType ? p.cardType : null,
  })).filter((p) => p.amount !== 0);
  for (const p of pays) {
    if (!Number.isFinite(p.amount) || p.amount < 0) throw new ValidationError({ payments: "Valor de pago inválido" });
    if (!PAY_METHODS.some((m) => m.id === p.method)) throw new ValidationError({ payments: "Medio de pago inválido" });
    if (p.cardType && !(p.cardType in CARD_TYPES)) throw new ValidationError({ payments: "Tipo de tarjeta inválido (débito o crédito)" });
  }
  const paid = r2(pays.reduce((s, p) => s + p.amount, 0));
  if (paid + 0.005 < priced.total) throw new ValidationError({ payments: `Falta por pagar ${(priced.total - paid).toLocaleString("es-CO")}` });
  let change = r2(paid - priced.total);
  const cashPaid = pays.filter((p) => p.method === "cash").reduce((s, p) => s + p.amount, 0);
  if (change > 0 && change > cashPaid + 0.005) throw new ValidationError({ payments: "Solo se puede dar cambio de un pago en efectivo; ajusta el valor de los otros medios" });
  const net = pays.map((p) => {
    if (p.method !== "cash" || change <= 0) return p;
    const take = Math.min(change, p.amount);
    change = r2(change - take);
    return { ...p, amount: r2(p.amount - take) };
  }).filter((p) => p.amount > 0);

  const buyer = await resolveBuyer(ctx, d.customerId, d.buyer);
  const journals = await Promise.all(net.map((p) => registerJournal(ctx, session.register, p.method)));
  // El id de la venta se conoce antes para enlazar el movimiento de inventario
  const orderId = key ?? randomUUID();
  const planned = await tryPlan(planStock(ctx, session.register.warehouseId, items, "", buyer.customerName, false, orderId));

  let result;
  try {
    result = await ctx.db.$transaction(async (tx) => {
      const db = tx as unknown as typeof ctx.db;
      await lockOpenSession(tx, ctx.orgId, sessionId);
      const o = await db.posOrder.create({
        data: {
          id: orderId, organizationId: ctx.orgId, number: await nextNumber(db, ctx.orgId, "POS", 6), sessionId, customerId: d.customerId || null, ...buyer,
          subtotal: priced.subtotal, tax: priced.tax, total: priced.total, createdById: ctx.actorId, note: (d.note ?? "").trim().slice(0, 300), tendered: paid,
          lines: { create: priced.rows.map((r, i) => ({ productId: all[i].productId, description: all[i].description, quantity: r.quantity, unitPrice: r.unitPrice, discountPct: r.discountPct, taxRate: r.taxRate, subtotal: r.subtotal, total: r.total })) },
          payments: { create: net.map((p, i) => ({ method: p.method, journalId: journals[i], amount: p.amount, reference: p.reference, cardType: p.cardType })) },
        },
      });
      await consumeRewards(ctx, all, { type: "pos_order", id: o.id, number: o.number }, db);
      // Inventario y puntos en la misma transacción: la venta queda completa o no queda
      const stock = await stockInTx(ctx, tx, planned, o.number);
      const points = await earnPoints({ ...ctx, db }, d.customerId, priced.total, { type: "pos_order", id: o.id, number: o.number, pos: true });
      const order = stock.error ? await db.posOrder.update({ where: { id: o.id }, data: { stockPending: true, stockError: stock.error } }) : o;
      return { order, stock, points };
    }, { timeout: 30_000 });
  } catch (e) {
    // Dos clics a la vez con la misma clave: la segunda choca con la primera y devuelve esa venta
    if (key && (e as { code?: string }).code === "P2002") { const prev = await replay(); if (prev) return prev; }
    throw e;
  }
  const { order, stock, points } = result;
  if (stock.after) await stock.after(ctx).catch((e) => console.error("[ORKEST] POS: tras mover inventario", order.number, e));
  await emitEvent(ctx, "PosOrderPaid", "pos_order", order.id, { number: order.number, total: priced.total });
  return { order, change: r2(paid - priced.total), stockWarning: stock.error, points, replayed: false };
}

/**
 * Devolución total o parcial: venta en negativo en el turno abierto de la misma caja y reingreso de inventario.
 * Parcial: se elige cantidad por línea; el valor se prorratea si la venta tuvo descuentos de recompensas.
 */
export async function refundOrder(ctx: ExecContext, orderId: string, method: PayMethod = "cash", only?: { lineId: string; quantity: number }[]) {
  const o = await ctx.db.posOrder.findUniqueOrThrow({ where: { id: orderId }, include: { lines: true, session: { include: { register: true } } } });
  if (!["paid", "partial"].includes(o.status) || o.refundOfId || n(o.total) < 0) throw new ValidationError({ status: "Esta venta ya fue devuelta o es una devolución" });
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
  const refundId = randomUUID();
  const planned = await tryPlan(planStock(ctx, o.session.register.warehouseId, rows.map((r) => ({ productId: r.line.productId!, quantity: r.qty })), "", o.customerName, true, refundId));
  const { refund, stock } = await ctx.db.$transaction(async (tx) => {
    const db = tx as unknown as typeof ctx.db;
    // En efectivo se bloquea el turno en exclusiva: dos salidas de dinero a la vez no pueden sacar más de lo que hay
    await lockOpenSession(tx, ctx.orgId, session.id, method === "cash" ? "update" : "share");
    if (method === "cash") {
      const { expectedCash } = await sessionSummary({ ...ctx, db }, session.id);
      if (total > expectedCash + 0.005) throw new ValidationError({ method: `En la caja solo debería haber ${expectedCash.toLocaleString("es-CO")} en efectivo: devuelve por otro medio` });
    }
    for (const r of rows) {
      const c = await tx.posOrderLine.updateMany({ where: { id: r.line.id, refundedQty: r.line.refundedQty }, data: { refundedQty: { increment: r.qty } } });
      if (c.count !== 1) throw new ValidationError({ status: "Otra persona registró una devolución de esta venta al mismo tiempo; vuelve a intentarlo" });
    }
    await tx.posOrder.update({ where: { id: o.id }, data: { status: full ? "refunded" : "partial" } });
    const created = await tx.posOrder.create({
      data: {
        id: refundId, organizationId: ctx.orgId, number: await nextNumber(db, ctx.orgId, "POS", 6), sessionId: session.id, refundOfId: o.id,
        customerId: o.customerId, customerName: o.customerName, customerDocType: o.customerDocType, customerDoc: o.customerDoc, customerEmail: o.customerEmail,
        subtotal: -subtotal, tax: -r2(total - subtotal), total: total ? -total : 0, createdById: ctx.actorId, status: "paid",
        lines: { create: rows.map((r) => ({ productId: r.line.productId, description: r.line.description, quantity: -r.qty, unitPrice: n(r.line.unitPrice), discountPct: n(r.line.discountPct), taxRate: n(r.line.taxRate), subtotal: -r.subtotal, total: -r.total, refundOfLineId: r.line.id })) },
        payments: { create: total ? [{ method, journalId, amount: -total }] : [] },
      },
    });
    const stock = await stockInTx(ctx, tx, planned, created.number);
    // Puntos ganados y recompensas usadas se devuelven al completar la devolución
    if (full) await reverseMoves({ ...ctx, db }, "pos_order", o.id, created.number, { type: "pos_order", id: created.id });
    const refund = stock.error ? await db.posOrder.update({ where: { id: created.id }, data: { stockPending: true, stockError: stock.error } }) : created;
    return { refund, stock };
  }, { timeout: 30_000 });
  if (stock.after) await stock.after(ctx).catch((e) => console.error("[ORKEST] POS: tras reingresar inventario", refund.number, e));
  await emitEvent(ctx, "PosOrderRefunded", "pos_order", refund.id, { number: refund.number, original: o.number, total, partial: !full });
  return refund;
}
