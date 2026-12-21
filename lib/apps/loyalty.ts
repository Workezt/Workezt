import { randomBytes } from "node:crypto";
import type { ExecContext } from "@/lib/core/context";
import type { TenantDb } from "@/lib/core/db";
import { emitEvent } from "@/lib/core/events";
import { ValidationError } from "./crm";

/**
 * Lealtad y promociones (como "Descuentos y programas de lealtad" de Odoo).
 *  - loyalty: el cliente gana puntos por compra (cotización→pedido y punto de venta) y los canjea como descuento.
 *  - coupons: códigos de un solo uso con descuento % o fijo.
 *  - promo_code: un código compartido (ej. BLACKFRIDAY) con descuento, compra mínima y vigencia.
 *  - gift_card: tarjeta con saldo en pesos que se descuenta del total.
 * Las recompensas viajan como líneas DISCOUNT (precio negativo) y se consumen al confirmar el pedido o la venta.
 */

export const PROGRAM_TYPES: Record<string, { label: string; hint: string }> = {
  loyalty: { label: "Programa de puntos", hint: "Los clientes acumulan puntos por cada compra y los canjean como descuento." },
  coupons: { label: "Cupones", hint: "Códigos de un solo uso para regalar o enviar a clientes." },
  promo_code: { label: "Código promocional", hint: "Un código que cualquiera puede usar (ej. BIENVENIDO10)." },
  gift_card: { label: "Tarjetas de regalo", hint: "Tarjetas con saldo en pesos que se descuenta al pagar." },
};

const n = (v: unknown) => Number(v ?? 0);
const r2 = (v: number) => Math.round(v * 100) / 100;
const today = () => new Date(`${new Date().toLocaleDateString("en-CA", { timeZone: "America/Bogota" })}T00:00:00.000Z`);
const isYmd = (v?: string | null) => !!v && /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(new Date(`${v}T00:00:00Z`).getTime());

/** Código legible sin caracteres confusos (sin 0/O, 1/I). */
export function newCode(prefix = "", len = 8) {
  const abc = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  const bytes = randomBytes(len);
  return prefix + Array.from(bytes, (b) => abc[b % abc.length]).join("");
}

export type RewardLine = {
  kind: "DISCOUNT"; productId: null; description: string; quantity: 1; unitPrice: number; discountPct: 0; taxRate: number;
  rewardCardId: string | null; rewardPoints: number | null;
};

type Program = Awaited<ReturnType<TenantDb["loyaltyProgram"]["findFirstOrThrow"]>>;

function programUsable(p: Program, subtotal: number) {
  const t = today();
  if (!p.active) throw new ValidationError({ code: `${p.name} está inactivo` });
  if (p.validFrom && t < p.validFrom) throw new ValidationError({ code: `${p.name} empieza el ${p.validFrom.toISOString().slice(0, 10)}` });
  if (p.validUntil && t > p.validUntil) throw new ValidationError({ code: `${p.name} venció el ${p.validUntil.toISOString().slice(0, 10)}` });
  if (subtotal < n(p.minAmount)) throw new ValidationError({ code: `${p.name} aplica desde ${n(p.minAmount).toLocaleString("es-CO")} de compra` });
}

/** Descuento de cupón / código promocional sobre el subtotal (sin IVA). */
function discountOf(p: Program, subtotal: number) {
  const v = p.discountPct !== null ? subtotal * n(p.discountPct) / 100 : n(p.discountFixed);
  return r2(Math.min(Math.max(0, v), subtotal));
}

const pctLabel = (p: Program) => (p.discountPct !== null ? `${n(p.discountPct)} %` : `$${n(p.discountFixed).toLocaleString("es-CO")}`);

/**
 * Resuelve un código escrito por el vendedor o cajero: cupón, tarjeta regalo, tarjeta de puntos o código promocional.
 * `taxRate` = IVA promedio del documento, para que el descuento también reduzca el IVA proporcionalmente.
 */
export async function resolveCode(ctx: ExecContext, raw: string, doc: { customerId?: string | null; subtotal: number; total: number; taxRate: number; pos?: boolean }): Promise<RewardLine> {
  const code = raw.trim().toUpperCase();
  if (!code) throw new ValidationError({ code: "Escribe el código" });
  const card = await ctx.db.loyaltyCard.findFirst({ where: { code }, include: { program: true } });
  if (card) {
    const p = card.program;
    if (doc.pos && !p.pos) throw new ValidationError({ code: `${p.name} no aplica en el punto de venta` });
    if (card.expiresAt && today() > card.expiresAt) throw new ValidationError({ code: "La tarjeta o cupón está vencido" });
    if (p.type === "coupons") {
      programUsable(p, doc.subtotal);
      if (n(card.points) < 1) throw new ValidationError({ code: "Este cupón ya fue usado" });
      // Un cupón con dueño solo lo usa ese cliente (tampoco en una venta sin cliente)
      if (card.customerId && card.customerId !== doc.customerId) throw new ValidationError({ code: doc.customerId ? "El cupón pertenece a otro cliente" : "Este cupón es de un cliente: elige primero al cliente" });
      const d = discountOf(p, doc.subtotal);
      return { kind: "DISCOUNT", productId: null, description: `Cupón ${code} · ${p.name} (${pctLabel(p)})`, quantity: 1, unitPrice: -d, discountPct: 0, taxRate: doc.taxRate, rewardCardId: card.id, rewardPoints: 1 };
    }
    if (p.type === "gift_card") {
      if (!p.active) throw new ValidationError({ code: `${p.name} está inactivo` });
      const bal = n(card.points);
      if (bal <= 0) throw new ValidationError({ code: "La tarjeta regalo no tiene saldo" });
      const d = r2(Math.min(bal, doc.total));
      return { kind: "DISCOUNT", productId: null, description: `Tarjeta regalo ${code} (saldo ${bal.toLocaleString("es-CO")})`, quantity: 1, unitPrice: -d, discountPct: 0, taxRate: 0, rewardCardId: card.id, rewardPoints: d };
    }
    if (p.type === "loyalty") return redeemCard(ctx, card.id, doc);
    throw new ValidationError({ code: "Código no válido" });
  }
  const promo = await ctx.db.loyaltyProgram.findFirst({ where: { type: "promo_code", code: { equals: code, mode: "insensitive" } } });
  if (!promo) throw new ValidationError({ code: `El código ${code} no existe` });
  if (doc.pos && !promo.pos) throw new ValidationError({ code: `${promo.name} no aplica en el punto de venta` });
  programUsable(promo, doc.subtotal);
  const d = discountOf(promo, doc.subtotal);
  return { kind: "DISCOUNT", productId: null, description: `Código ${code} · ${promo.name} (${pctLabel(promo)})`, quantity: 1, unitPrice: -d, discountPct: 0, taxRate: doc.taxRate, rewardCardId: null, rewardPoints: null };
}

/** Canje de puntos de una tarjeta: tanto como alcance el saldo, sin pasar del total. */
export async function redeemCard(ctx: ExecContext, cardId: string, doc: { customerId?: string | null; total: number; pos?: boolean }): Promise<RewardLine> {
  const card = await ctx.db.loyaltyCard.findUniqueOrThrow({ where: { id: cardId }, include: { program: true } });
  const p = card.program;
  if (p.type !== "loyalty") throw new ValidationError({ code: "No es una tarjeta de puntos" });
  if (!p.active) throw new ValidationError({ code: `${p.name} está inactivo` });
  if (doc.pos && !p.pos) throw new ValidationError({ code: `${p.name} no aplica en el punto de venta` });
  // Los puntos son del cliente: no se canjean en la venta de otro ni en una venta sin cliente
  if (card.customerId && card.customerId !== doc.customerId) throw new ValidationError({ code: doc.customerId ? "La tarjeta pertenece a otro cliente" : "Estos puntos son de un cliente: elige primero al cliente" });
  const pts = n(card.points);
  if (pts <= 0 || pts < n(p.minRedeem)) throw new ValidationError({ code: `Se necesitan al menos ${Math.max(1, n(p.minRedeem))} puntos para canjear (tiene ${pts})` });
  const value = n(p.pointValue);
  if (!(value > 0)) throw new ValidationError({ code: "El programa no tiene valor por punto" });
  const discount = r2(Math.min(pts * value, doc.total));
  const used = Math.ceil((discount / value) * 100) / 100;
  return { kind: "DISCOUNT", productId: null, description: `Canje de ${used.toLocaleString("es-CO")} puntos · ${p.name}`, quantity: 1, unitPrice: -discount, discountPct: 0, taxRate: 0, rewardCardId: card.id, rewardPoints: used };
}

/** Tarjetas de puntos del cliente con saldo (para ofrecer el canje). */
export async function customerRewards(ctx: ExecContext, customerId: string) {
  return ctx.db.loyaltyCard.findMany({ where: { customerId, points: { gt: 0 }, program: { active: true, type: { in: ["loyalty", "gift_card"] } } }, include: { program: true } });
}

async function move(db: TenantDb, ctx: ExecContext, cardId: string, delta: number, reason: string, sourceType: string, sourceId: string | null) {
  await db.loyaltyMove.create({ data: { organizationId: ctx.orgId, cardId, delta, reason, sourceType, sourceId, createdById: ctx.actorId } });
}

/** Consume las recompensas de un documento confirmado (descuenta puntos, saldo o marca el cupón como usado). */
export async function consumeRewards(ctx: ExecContext, lines: { rewardCardId?: string | null; rewardPoints?: unknown; description: string }[], source: { type: string; id: string; number: string }, db: TenantDb = ctx.db) {
  for (const l of lines) {
    if (!l.rewardCardId) continue;
    const pts = n(l.rewardPoints);
    if (!(pts > 0)) continue;
    const claimed = await db.loyaltyCard.updateMany({ where: { id: l.rewardCardId, points: { gte: pts } }, data: { points: { decrement: pts } } });
    if (claimed.count !== 1) throw new ValidationError({ rewards: `La recompensa "${l.description}" ya no tiene saldo o puntos suficientes. Quítala y vuelve a aplicarla.` });
    await move(db, ctx, l.rewardCardId, -pts, `Canje en ${source.number}`, source.type, source.id);
  }
}

/** Acumula puntos al cliente en todos los programas de puntos activos (crea su tarjeta si no la tiene). */
export async function earnPoints(ctx: ExecContext, customerId: string | null | undefined, amount: number, source: { type: string; id: string; number: string; pos?: boolean }) {
  if (!customerId || !(amount > 0)) return 0;
  const programs = await ctx.db.loyaltyProgram.findMany({ where: { type: "loyalty", active: true, ...(source.pos ? { pos: true } : {}) } });
  let total = 0;
  for (const p of programs) {
    const t = today();
    if ((p.validFrom && t < p.validFrom) || (p.validUntil && t > p.validUntil)) continue;
    const pts = Math.floor(amount / n(p.earnPerAmount)) * n(p.earnPoints);
    if (!(pts > 0)) continue;
    let card = await ctx.db.loyaltyCard.findFirst({ where: { programId: p.id, customerId } });
    if (!card) card = await ctx.db.loyaltyCard.create({ data: { organizationId: ctx.orgId, programId: p.id, customerId, code: newCode("PT") } });
    await ctx.db.loyaltyCard.update({ where: { id: card.id }, data: { points: { increment: pts } } });
    await move(ctx.db, ctx, card.id, pts, `Compra ${source.number}`, source.type, source.id);
    total += pts;
  }
  return total;
}

/**
 * Deshace los movimientos de un documento (devolución o anulación). Es idempotente: revierte solo el saldo
 * neto que el documento aún tiene por tarjeta, así que llamarla dos veces no devuelve los puntos dos veces.
 * Si el cliente ya gastó los puntos que ganó, se quitan solo los que le quedan (la tarjeta nunca queda en negativo).
 */
export async function reverseMoves(ctx: ExecContext, sourceType: string, sourceId: string, number: string, target?: { type: string; id: string }) {
  const own = await ctx.db.loyaltyMove.findMany({ where: { sourceType, sourceId } });
  // Reversiones ya registradas en otro documento (p. ej. la devolución del POS)
  const done = target && (target.type !== sourceType || target.id !== sourceId)
    ? await ctx.db.loyaltyMove.findMany({ where: { sourceType: target.type, sourceId: target.id, reason: { startsWith: "Reversión de" } } })
    : [];
  const net = new Map<string, number>();
  for (const m of [...own, ...done]) net.set(m.cardId, r2((net.get(m.cardId) ?? 0) + n(m.delta)));
  let count = 0;
  for (const [cardId, delta] of net) {
    if (!delta) continue;
    let d = -delta;
    if (d < 0) {
      // Quitar puntos ganados: solo hasta el saldo disponible
      const card = await ctx.db.loyaltyCard.findUnique({ where: { id: cardId }, select: { points: true } });
      d = -Math.min(-d, Math.max(0, n(card?.points)));
      if (!d) continue;
      const claimed = await ctx.db.loyaltyCard.updateMany({ where: { id: cardId, points: { gte: -d } }, data: { points: { increment: d } } });
      if (claimed.count !== 1) continue;
    } else {
      await ctx.db.loyaltyCard.update({ where: { id: cardId }, data: { points: { increment: d } } });
    }
    await move(ctx.db, ctx, cardId, d, `Reversión de ${number}`, target?.type ?? sourceType, target?.id ?? sourceId);
    count++;
  }
  return count;
}

/**
 * Revisa las líneas de recompensa que llegan del navegador: la tarjeta es de esta empresa y del cliente,
 * y los puntos o el saldo que se descuentan cubren el valor del descuento (no se puede canjear 1 punto por $1.000.000).
 */
export async function checkRewardLines(ctx: ExecContext, customerId: string, lines: { kind?: string; rewardCardId?: string | null; rewardPoints?: unknown; unitPrice: unknown; description: string }[], db: TenantDb = ctx.db) {
  const rewards = lines.filter((l) => l.rewardCardId);
  if (!rewards.length) return;
  const ids = [...new Set(rewards.map((l) => l.rewardCardId!))];
  const cards = new Map((await db.loyaltyCard.findMany({ where: { id: { in: ids } }, include: { program: true } })).map((c) => [c.id, c]));
  for (const l of rewards) {
    const card = cards.get(l.rewardCardId!);
    if (!card || (l.kind ?? "DISCOUNT") !== "DISCOUNT") throw new ValidationError({ lines: "Recompensa no encontrada" });
    if (card.customerId && card.customerId !== customerId) throw new ValidationError({ lines: `"${l.description}" pertenece a otro cliente` });
    const value = Math.abs(n(l.unitPrice)), pts = n(l.rewardPoints);
    if (!(pts > 0)) throw new ValidationError({ lines: `"${l.description}" no indica los puntos o el saldo a usar` });
    const covered = card.program.type === "loyalty" ? pts * n(card.program.pointValue) : card.program.type === "gift_card" ? pts : card.program.type === "coupons" ? (pts !== 1 ? 0 : card.program.discountFixed !== null ? n(card.program.discountFixed) : Infinity) : 0;
    if (value > covered + 0.01) throw new ValidationError({ lines: `El descuento "${l.description}" supera lo que cubre la recompensa. Quítala y vuelve a aplicarla.` });
  }
}

// ───────────────────────────── Administración ─────────────────────────────

export type ProgramInput = {
  id?: string; name: string; type: string; active: boolean; earnPoints?: number; earnPerAmount?: number; pointValue?: number; minRedeem?: number;
  discountPct?: number | null; discountFixed?: number | null; minAmount?: number; code?: string; validFrom?: string; validUntil?: string; pos: boolean;
};

export async function saveProgram(ctx: ExecContext, d: ProgramInput) {
  if (!d.name.trim()) throw new ValidationError({ name: "Escribe el nombre" });
  if (!(d.type in PROGRAM_TYPES)) throw new ValidationError({ type: "Tipo inválido" });
  const num = (v: unknown, k: string, min = 0) => {
    const x = Number(v ?? 0);
    if (!Number.isFinite(x) || x < min) throw new ValidationError({ [k]: "Valor inválido" });
    return x;
  };
  const data: Record<string, unknown> = { name: d.name.trim(), type: d.type, active: d.active, pos: d.pos, minAmount: num(d.minAmount, "minAmount") };
  if (d.type === "loyalty") {
    data.earnPoints = num(d.earnPoints, "earnPoints");
    data.earnPerAmount = num(d.earnPerAmount, "earnPerAmount", 1);
    data.pointValue = num(d.pointValue, "pointValue");
    data.minRedeem = num(d.minRedeem, "minRedeem");
  }
  if (d.type === "coupons" || d.type === "promo_code") {
    const pct = d.discountPct ?? null, fixed = d.discountFixed ?? null;
    if ((pct === null) === (fixed === null)) throw new ValidationError({ discount: "Indica el descuento: porcentaje o valor fijo" });
    if (pct !== null && (pct <= 0 || pct > 100)) throw new ValidationError({ discountPct: "El porcentaje va de 1 a 100" });
    if (fixed !== null && fixed <= 0) throw new ValidationError({ discountFixed: "El valor debe ser mayor que cero" });
    data.discountPct = pct; data.discountFixed = fixed;
  }
  if (d.type === "promo_code") {
    const code = (d.code ?? "").trim().toUpperCase();
    if (!/^[A-Z0-9_-]{3,30}$/.test(code)) throw new ValidationError({ code: "El código debe tener de 3 a 30 letras o números" });
    const clash = await ctx.db.loyaltyProgram.findFirst({ where: { type: "promo_code", code, ...(d.id ? { id: { not: d.id } } : {}) } });
    if (clash || (await ctx.db.loyaltyCard.findFirst({ where: { code } }))) throw new ValidationError({ code: `El código ${code} ya existe` });
    data.code = code;
  }
  for (const k of ["validFrom", "validUntil"] as const) {
    const v = d[k];
    if (v && !isYmd(v)) throw new ValidationError({ [k]: "Fecha inválida" });
    data[k] = v ? new Date(`${v}T00:00:00.000Z`) : null;
  }
  if (d.id) return ctx.db.loyaltyProgram.update({ where: { id: d.id }, data });
  return ctx.db.loyaltyProgram.create({ data: { organizationId: ctx.orgId, ...(data as { name: string; type: string }) } });
}

/** Genera cupones (o tarjetas regalo con saldo). */
export async function generateCards(ctx: ExecContext, programId: string, count: number, opts: { amount?: number; customerId?: string; expiresAt?: string } = {}) {
  const p = await ctx.db.loyaltyProgram.findUniqueOrThrow({ where: { id: programId } });
  if (!["coupons", "gift_card"].includes(p.type)) throw new ValidationError({ programId: "Solo se generan cupones o tarjetas regalo" });
  if (!Number.isInteger(count) || count < 1 || count > 500) throw new ValidationError({ count: "Genera entre 1 y 500" });
  const points = p.type === "coupons" ? 1 : Number(opts.amount);
  if (!(points > 0)) throw new ValidationError({ amount: "Indica el saldo de la tarjeta" });
  if (opts.expiresAt && !isYmd(opts.expiresAt)) throw new ValidationError({ expiresAt: "Fecha inválida" });
  if (opts.customerId && !(await ctx.db.customer.findUnique({ where: { id: opts.customerId }, select: { id: true } }))) throw new ValidationError({ customerId: "Cliente no encontrado" });
  const codes: string[] = [];
  for (let i = 0; i < count; i++) {
    const code = newCode(p.type === "coupons" ? "CP" : "GC", 10);
    const c = await ctx.db.loyaltyCard.create({ data: { organizationId: ctx.orgId, programId, code, points, customerId: opts.customerId || null, expiresAt: opts.expiresAt ? new Date(`${opts.expiresAt}T00:00:00.000Z`) : null } });
    await move(ctx.db, ctx, c.id, points, p.type === "coupons" ? "Cupón generado" : "Carga inicial", "manual", null);
    codes.push(code);
  }
  return codes;
}

export async function adjustCard(ctx: ExecContext, cardId: string, delta: number, reason: string) {
  if (!Number.isFinite(delta) || delta === 0) throw new ValidationError({ delta: "Indica cuánto sumar o restar" });
  if (!reason.trim()) throw new ValidationError({ reason: "Escribe el motivo" });
  const card = await ctx.db.loyaltyCard.findUniqueOrThrow({ where: { id: cardId } });
  if (n(card.points) + delta < 0) throw new ValidationError({ delta: `No puede quedar en negativo (saldo ${n(card.points)})` });
  // Atómico: si otro canje gastó el saldo mientras tanto, no se resta de más
  const claimed = await ctx.db.loyaltyCard.updateMany({ where: { id: cardId, ...(delta < 0 ? { points: { gte: -delta } } : {}) }, data: { points: { increment: delta } } });
  if (claimed.count !== 1) throw new ValidationError({ delta: "El saldo cambió mientras ajustabas. Recarga e intenta de nuevo." });
  await move(ctx.db, ctx, cardId, delta, reason.trim().slice(0, 200), "manual", null);
}

/**
 * Importa tarjetas (p. ej. exportadas de Odoo): una por línea "código; cliente (NIT, correo o nombre); puntos".
 * Si el código ya existe, ajusta los puntos al valor importado.
 */
export async function importCards(ctx: ExecContext, programId: string, text: string) {
  const p = await ctx.db.loyaltyProgram.findUniqueOrThrow({ where: { id: programId } });
  const rows = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  if (rows.length > 5000) throw new ValidationError({ text: "Máximo 5.000 tarjetas por importación" });
  const customers = await ctx.db.customer.findMany({ select: { id: true, name: true, taxId: true, email: true } });
  const norm = (v: string) => v.toLowerCase().replace(/[^a-z0-9@.]/g, "");
  const byKey = new Map<string, string>();
  for (const c of customers) for (const k of [c.taxId, c.email, c.name]) if (k) byKey.set(norm(k), c.id);
  let created = 0, updated = 0;
  const errors: string[] = [];
  for (const [i, row] of rows.entries()) {
    const cols = row.split(row.includes("\t") ? "\t" : row.includes(";") ? ";" : ",").map((c) => c.trim().replace(/^"|"$/g, ""));
    const [rawCode, who = "", rawPts = "0"] = cols;
    const pts = Number(rawPts.replace(/\./g, "").replace(",", "."));
    if (!rawCode || !Number.isFinite(pts)) { if (i > 0) errors.push(`Línea ${i + 1}: datos incompletos`); continue; }
    if (pts < 0) { errors.push(`Línea ${i + 1}: los puntos no pueden ser negativos`); continue; }
    const code = rawCode.toUpperCase().slice(0, 40);
    const customerId = who ? byKey.get(norm(who)) ?? null : null;
    if (who && !customerId) errors.push(`Línea ${i + 1}: cliente "${who}" no encontrado (se importa sin cliente)`);
    const prev = await ctx.db.loyaltyCard.findFirst({ where: { code } });
    if (prev) {
      if (prev.programId !== p.id) { errors.push(`Línea ${i + 1}: el código ${code} es de otro programa`); continue; }
      const delta = r2(pts - n(prev.points));
      await ctx.db.loyaltyCard.update({ where: { id: prev.id }, data: { points: pts, customerId: customerId ?? prev.customerId } });
      if (delta) await move(ctx.db, ctx, prev.id, delta, "Importación", "import", null);
      updated++;
    } else {
      const c = await ctx.db.loyaltyCard.create({ data: { organizationId: ctx.orgId, programId: p.id, code, customerId, points: pts } });
      if (pts) await move(ctx.db, ctx, c.id, pts, "Importación", "import", null);
      created++;
    }
  }
  await emitEvent(ctx, "LoyaltyCardsImported", "loyalty_program", p.id, { created, updated });
  return { created, updated, errors };
}
