import type { ExecContext } from "@/lib/core/context";
import type { Prisma } from "@/lib/generated/prisma/client";
import { prisma } from "@/lib/core/prisma";
import { nextNumber } from "@/lib/core/db";
import { addActivity, audit } from "@/lib/core/notify";
import { ValidationError } from "../crm";
import { createProduct } from "../inventory";
import { createPurchaseOrder } from "../purchasing";
import { applyPhysicalCount } from "../counts";
import { createWarehouse, moveNow, operationType, undoTransfer, virtualLocation } from "../stock";
import { payrollParams } from "../payroll";
import { todayKey } from "../ops-shared";
import {
  balance, checksOf, CUT_LABEL, CUT_VARIANT, cutFor, DEFAULT_CATALOG, digits, entitlement, GROUPS, key, needs, nextPeriod, norm, parseWorkbook,
  pendingOf, periodDeadline, periodFor, periodLabel, progressOf, receives, guessGarment, sameCompany, sizeOrder, splitKey,
  type Entitlement, type ParsedBook, type Person, type SheetRows,
} from "./rules";

/**
 * Dotación: catálogo, kit de cada persona, periodos, compras (Compras), bodega (Inventario) y entregas firmadas.
 * Cada prenda es un producto plantilla en Inventario y sus variantes son corte × talla; todo lo que entra y sale
 * de la bodega de Dotación pasa por el motor de inventario (Kardex, costo y auditoría como cualquier movimiento).
 */
const n = (v: unknown) => Number(v ?? 0);
const dayOf = (d: Date | null | undefined) => (d ? d.toISOString().slice(0, 10) : null);
const fail = (field: string, msg: string): never => { throw new ValidationError({ [field]: msg }); };

export type DotacionSettings = { warehouseId?: string; currentPeriodId?: string };

export async function readSettings(ctx: ExecContext): Promise<DotacionSettings> {
  const o = await prisma.organization.findUnique({ where: { id: ctx.orgId }, select: { settings: true } });
  return ((o?.settings ?? {}) as { dotacion?: DotacionSettings }).dotacion ?? {};
}
async function writeSettings(ctx: ExecContext, patch: Partial<DotacionSettings>) {
  const o = await prisma.organization.findUniqueOrThrow({ where: { id: ctx.orgId }, select: { settings: true } });
  const s = (o.settings ?? {}) as Record<string, unknown>;
  const dotacion = { ...((s.dotacion ?? {}) as DotacionSettings), ...patch };
  await prisma.organization.update({ where: { id: ctx.orgId }, data: { settings: { ...s, dotacion } as Prisma.InputJsonValue } });
}

// ───────── Preparación ─────────

/** Bodega de Dotación configurada (o null si ya no existe o está archivada). */
export async function dotacionWarehouse(ctx: ExecContext) {
  const s = await readSettings(ctx);
  if (!s.warehouseId) return null;
  const wh = await ctx.db.warehouse.findFirst({ where: { id: s.warehouseId, active: true } });
  return wh?.stockLocationId ? wh : null;
}

/**
 * Primera vez: catálogo de prendas comunes, la bodega «Dotación» (o la que ya exista con ese nombre) y el periodo
 * en el que cae hoy. Repetirlo no duplica nada.
 */
export async function setupDotacion(ctx: ExecContext) {
  if (!(await ctx.db.dotacionItem.count())) {
    await ctx.db.dotacionItem.createMany({
      data: DEFAULT_CATALOG.map((c, i) => ({ organizationId: ctx.orgId, name: c.name, group: c.group, sizes: c.sizes, hasCut: c.hasCut, importAliases: c.aliases, sortOrder: i * 10 })),
      skipDuplicates: true,
    });
  }
  if (!(await dotacionWarehouse(ctx))) {
    const found = await ctx.db.warehouse.findFirst({ where: { active: true, name: { equals: "Dotación", mode: "insensitive" } } });
    const wh = found ?? await createWarehouse(ctx, { name: "Dotación", kind: "STANDARD" });
    await writeSettings(ctx, { warehouseId: wh.id });
  }
  const s = await readSettings(ctx);
  if (!s.currentPeriodId || !(await ctx.db.dotacionPeriod.findFirst({ where: { id: s.currentPeriodId } }))) {
    const p = periodFor(todayKey());
    const period = await ensurePeriod(ctx, p.year, p.n);
    await writeSettings(ctx, { currentPeriodId: period.id });
  }
  await audit(ctx, "DotacionSetup", "dotacion", null, {});
}

async function ensurePeriod(ctx: ExecContext, year: number, nn: number) {
  return ctx.db.dotacionPeriod.upsert({
    where: { organizationId_year_n: { organizationId: ctx.orgId, year, n: nn } },
    create: { organizationId: ctx.orgId, year, n: nn, deadline: new Date(`${periodDeadline(year, nn)}T00:00:00Z`) },
    update: {},
  });
}

export async function setWarehouse(ctx: ExecContext, warehouseId: string) {
  const wh = await ctx.db.warehouse.findFirst({ where: { id: warehouseId, active: true } });
  if (!wh?.stockLocationId) fail("warehouseId", "Elige una bodega activa");
  await writeSettings(ctx, { warehouseId });
  await audit(ctx, "DotacionWarehouseSet", "dotacion", null, { warehouse: wh!.name });
}

export async function createDotacionWarehouse(ctx: ExecContext) {
  const wh = await createWarehouse(ctx, { name: "Dotación", kind: "STANDARD" });
  await writeSettings(ctx, { warehouseId: wh.id });
  await audit(ctx, "DotacionWarehouseSet", "dotacion", null, { warehouse: wh.name, created: true });
  return wh;
}

// ───────── Periodos ─────────

export async function listPeriods(ctx: ExecContext) {
  return ctx.db.dotacionPeriod.findMany({ orderBy: [{ year: "asc" }, { n: "asc" }] });
}

/** El periodo pedido o, si no, el actual de la configuración (o el último). */
export async function pickPeriod(ctx: ExecContext, wanted?: string | null) {
  const all = await listPeriods(ctx);
  const s = await readSettings(ctx);
  const period = all.find((p) => p.id === wanted) ?? all.find((p) => p.id === s.currentPeriodId) ?? all.at(-1) ?? null;
  return { period, all };
}

export async function openNextPeriod(ctx: ExecContext) {
  const last = (await listPeriods(ctx)).at(-1);
  const next = last ? nextPeriod(last) : periodFor(todayKey());
  const p = await ensurePeriod(ctx, next.year, next.n);
  await writeSettings(ctx, { currentPeriodId: p.id });
  await audit(ctx, "DotacionPeriodOpened", "dotacion_period", p.id, { period: periodLabel(p) });
  return p;
}

export async function setPeriodClosed(ctx: ExecContext, periodId: string, closed: boolean) {
  const p = await ctx.db.dotacionPeriod.findFirst({ where: { id: periodId } });
  if (!p) fail("periodId", "Periodo no encontrado");
  await ctx.db.dotacionPeriod.update({ where: { id: periodId }, data: closed ? { closedAt: new Date(), closedById: ctx.actorId } : { closedAt: null, closedById: null } });
  await audit(ctx, closed ? "DotacionPeriodClosed" : "DotacionPeriodReopened", "dotacion_period", periodId, { period: periodLabel(p!) });
}

async function openPeriod(ctx: ExecContext, periodId: string) {
  const p = await ctx.db.dotacionPeriod.findFirst({ where: { id: periodId } });
  if (!p) fail("periodId", "Periodo no encontrado");
  if (p!.closedAt) fail("periodId", `${periodLabel(p!)} está cerrado. Reábrelo en Resumen para hacer cambios.`);
  return p!;
}

/** Decisión de Talento Humano: recibe o no en el periodo (vacío = vuelve a la regla). */
export async function decide(ctx: ExecContext, periodId: string, employeeId: string, value: boolean | null, reason = "") {
  await openPeriod(ctx, periodId);
  const e = await ctx.db.employee.findFirst({ where: { id: employeeId }, select: { name: true } });
  if (!e) fail("employeeId", "Persona no encontrada");
  if (value === null) await ctx.db.dotacionPeriodDecision.deleteMany({ where: { periodId, employeeId } });
  else {
    if (!value && !reason.trim()) fail("reason", "Escribe por qué no recibe en este periodo");
    await ctx.db.dotacionPeriodDecision.upsert({
      where: { organizationId_periodId_employeeId: { organizationId: ctx.orgId, periodId, employeeId } },
      create: { organizationId: ctx.orgId, periodId, employeeId, receives: value, reason: reason.trim().slice(0, 300), decidedById: ctx.actorId },
      update: { receives: value, reason: reason.trim().slice(0, 300), decidedById: ctx.actorId, decidedAt: new Date() },
    });
  }
  await audit(ctx, "DotacionDecision", "dotacion_period", periodId, { employee: e!.name, receives: value, reason });
}

// ───────── Catálogo ─────────

export type ItemInput = { name: string; group: string; sizes: string[]; hasCut: boolean; price: number; aliases: string[]; active?: boolean };

export async function saveItem(ctx: ExecContext, id: string | null, d: ItemInput) {
  const name = d.name.trim();
  if (name.length < 2) fail("name", "Escribe el nombre de la prenda");
  if (!(GROUPS as readonly string[]).includes(d.group)) fail("group", "Elige el tipo de prenda");
  const sizes = [...new Set(d.sizes.map((s) => s.trim().toUpperCase().replace(/[~/]/g, "")).filter(Boolean))];
  if (!sizes.length) fail("sizes", "Escribe las tallas");
  if (!Number.isFinite(d.price) || d.price < 0) fail("price", "El precio no puede ser negativo");
  const dup = await ctx.db.dotacionItem.findFirst({ where: { name: { equals: name, mode: "insensitive" }, ...(id ? { id: { not: id } } : {}) } });
  if (dup) fail("name", `Ya existe la prenda ${dup.name}`);
  const aliases = [...new Set([norm(name), ...d.aliases.map(norm)].filter(Boolean))];
  if (!id) {
    const last = await ctx.db.dotacionItem.aggregate({ _max: { sortOrder: true } });
    const it = await ctx.db.dotacionItem.create({ data: { organizationId: ctx.orgId, name, group: d.group, sizes, hasCut: d.hasCut, price: d.price, importAliases: aliases, sortOrder: (last._max.sortOrder ?? 0) + 10 } });
    await audit(ctx, "DotacionItemCreated", "dotacion_item", it.id, { name });
    return it;
  }
  const before = await ctx.db.dotacionItem.findFirst({ where: { id } });
  if (!before) fail("id", "Prenda no encontrada");
  // Una talla que alguien tiene asignada no se quita
  const inUse = await ctx.db.employeeKitItem.findFirst({ where: { itemId: id, size: { notIn: [...sizes, ""] } } });
  if (inUse) {
    const who = await ctx.db.employee.findFirst({ where: { id: inUse.employeeId }, select: { name: true } });
    fail("sizes", `La talla ${inUse.size} la tiene asignada ${who?.name ?? "una persona"}: no se puede quitar`);
  }
  // El corte no cambia si ya hay variantes en Inventario (cambiarían las existencias de cada talla)
  const hasVariants = before!.productId ? await ctx.db.product.count({ where: { parentId: before!.productId } }) : 0;
  const hasCut = hasVariants ? before!.hasCut : d.hasCut;
  const it = await ctx.db.dotacionItem.update({ where: { id }, data: { name, group: d.group, sizes, hasCut, price: d.price, importAliases: aliases, active: d.active ?? before!.active } });
  if (before!.productId && before!.name !== name) await ctx.db.product.update({ where: { id: before!.productId }, data: { name } });
  await audit(ctx, "DotacionItemUpdated", "dotacion_item", id, { from: { name: before!.name, sizes: before!.sizes, price: n(before!.price) }, to: { name, sizes, price: d.price, active: it.active } });
  return it;
}

/** Producto plantilla de la prenda en Inventario (se crea la primera vez que se necesita). */
async function templateProduct(ctx: ExecContext, itemId: string) {
  const it = await ctx.db.dotacionItem.findFirstOrThrow({ where: { id: itemId } });
  if (it.productId && (await ctx.db.product.findFirst({ where: { id: it.productId }, select: { id: true } }))) return { item: it, parentId: it.productId };
  const sku = await freeSku(ctx, `DOT-${it.id.slice(-6).toUpperCase()}`);
  const p = await createProduct(ctx, { sku, name: it.name, category: "Dotación", unit: "UND", cost: n(it.price), price: 0, canBeSold: false, canBePurchased: true });
  const claimed = await ctx.db.dotacionItem.updateMany({ where: { id: it.id, productId: it.productId }, data: { productId: p.id } });
  if (!claimed.count) {
    // Dos personas a la vez: se queda la primera plantilla
    await ctx.db.product.delete({ where: { id: p.id } }).catch(() => ctx.db.product.update({ where: { id: p.id }, data: { active: false } }));
    const again = await ctx.db.dotacionItem.findFirstOrThrow({ where: { id: it.id } });
    return { item: again, parentId: again.productId! };
  }
  return { item: { ...it, productId: p.id }, parentId: p.id };
}

async function freeSku(ctx: ExecContext, base: string) {
  let sku = base;
  for (let i = 2; await ctx.db.product.findFirst({ where: { sku }, select: { id: true } }); i++) sku = `${base}-${i}`;
  return sku;
}

const variantKey = (v: unknown) => {
  const x = (v ?? {}) as Record<string, string>;
  const cut = x.Corte === "Dama" ? "DAMA" : x.Corte === "Caballero" ? "CABALLERO" : "";
  return { cut, size: String(x.Talla ?? "") };
};

/** Variante de inventario de una prenda en un corte y una talla (la crea si no existe). */
export async function ensureVariant(ctx: ExecContext, itemId: string, cut: string, size: string) {
  if (cut === "?") fail("cut", "Falta el sexo de la persona para saber el corte de la prenda");
  const { item, parentId } = await templateProduct(ctx, itemId);
  if (!item.sizes.includes(size)) fail("size", `${item.name} no tiene la talla ${size}`);
  if (item.hasCut && !cut) fail("cut", `${item.name} tiene corte de dama y caballero: falta el corte`);
  const kids = await ctx.db.product.findMany({ where: { parentId }, select: { id: true, variantValues: true } });
  const found = kids.find((k) => { const v = variantKey(k.variantValues); return v.size === size && v.cut === (item.hasCut ? cut : ""); });
  if (found) return found.id;
  const values: Record<string, string> = item.hasCut ? { Corte: CUT_VARIANT[cut], Talla: size } : { Talla: size };
  const label = [item.name, item.hasCut ? CUT_VARIANT[cut] : null, size].filter(Boolean).join(" · ");
  const sku = await freeSku(ctx, `DOT-${item.id.slice(-6).toUpperCase()}-${item.hasCut ? cut[0] : ""}${size}`);
  const p = await createProduct(ctx, { sku, name: label, category: "Dotación", unit: "UND", cost: n(item.price), price: 0, canBeSold: false, canBePurchased: true });
  await ctx.db.product.update({ where: { id: p.id }, data: { parentId, variantValues: values as Prisma.InputJsonValue } });
  for (const [name, value] of Object.entries(values)) {
    const attr = await ctx.db.productAttribute.findFirst({ where: { name: { equals: name, mode: "insensitive" } } });
    if (!attr) await ctx.db.productAttribute.create({ data: { organizationId: ctx.orgId, name, values: [value] } });
    else if (!attr.values.includes(value)) await ctx.db.productAttribute.update({ where: { id: attr.id }, data: { values: [...attr.values, value].slice(0, 500) } });
  }
  return p.id;
}

// ───────── Kit y ficha ─────────

export type KitInput = { itemId: string; size: string; qty: number }[];

export async function saveKit(ctx: ExecContext, employeeId: string, kit: KitInput, extra: { sex?: string | null; site?: string | null } = {}) {
  const e = await ctx.db.employee.findFirst({ where: { id: employeeId } });
  if (!e) fail("employeeId", "Persona no encontrada");
  const items = new Map((await ctx.db.dotacionItem.findMany()).map((i) => [i.id, i]));
  if (new Set(kit.map((k) => k.itemId)).size !== kit.length) fail("kit", "Una prenda aparece dos veces");
  for (const k of kit) {
    const it = items.get(k.itemId);
    if (!it) fail("kit", "Una prenda ya no existe en el catálogo");
    if (k.size && !it!.sizes.includes(k.size)) fail("kit", `${it!.name} no tiene la talla ${k.size}`);
    if (!Number.isInteger(k.qty) || k.qty < 1 || k.qty > 20) fail("kit", `La cantidad de ${it!.name} va de 1 a 20`);
  }
  const data: Prisma.EmployeeUpdateInput = {};
  if (extra.sex !== undefined) {
    if (extra.sex && !["M", "F", "X"].includes(extra.sex)) fail("sex", "Sexo inválido");
    data.sex = extra.sex || null;
  }
  if (extra.site !== undefined) data.site = extra.site?.trim().slice(0, 120) || null;
  const sex = extra.sex !== undefined ? extra.sex || null : e!.sex;
  await ctx.db.$transaction(async (tx) => {
    if (Object.keys(data).length) await tx.employee.update({ where: { id: employeeId }, data });
    await tx.employeeKitItem.deleteMany({ where: { employeeId, itemId: { notIn: kit.map((k) => k.itemId) } } });
    for (const k of kit) {
      const c = cutFor(items.get(k.itemId)!.hasCut, sex);
      const cut = c === "?" ? "" : c;
      await tx.employeeKitItem.upsert({
        where: { organizationId_employeeId_itemId: { organizationId: ctx.orgId, employeeId, itemId: k.itemId } },
        create: { organizationId: ctx.orgId, employeeId, itemId: k.itemId, size: k.size, cut, qty: k.qty },
        update: { size: k.size, cut, qty: k.qty },
      });
    }
  });
  await audit(ctx, "DotacionKitSaved", "employee", employeeId, { employee: e!.name, kit: kit.map((k) => `${items.get(k.itemId)!.name} ${k.size || "sin talla"} × ${k.qty}`), ...data });
}

async function setKitSize(ctx: ExecContext, employeeId: string, itemId: string, size: string, cut: string) {
  await ctx.db.employeeKitItem.updateMany({ where: { employeeId, itemId }, data: { size, cut: cut === "?" ? "" : cut } });
}

// ───────── Tablero ─────────

export type BoardPerson = Person & {
  document: string | null; position: string | null; department: string | null; site: string | null; hireDate: string | null; salary: number | null;
  userId: string | null; right: Entitlement; decision: { receives: boolean; reason: string } | null; checks: Set<string>; notes: string[];
  progress: ReturnType<typeof progressOf>; pending: ReturnType<typeof pendingOf>;
};

/** Todo lo de un periodo: personas, derecho, avance, bodega, en camino y lo que falta comprar. */
export async function loadBoard(ctx: ExecContext, periodId: string | null) {
  const [items, period, wh, org] = await Promise.all([
    ctx.db.dotacionItem.findMany({ orderBy: [{ sortOrder: "asc" }, { name: "asc" }] }),
    periodId ? ctx.db.dotacionPeriod.findFirst({ where: { id: periodId } }) : null,
    dotacionWarehouse(ctx),
    prisma.organization.findUniqueOrThrow({ where: { id: ctx.orgId }, select: { settings: true, name: true, legalName: true } }),
  ]);
  const itemMap = new Map(items.map((i) => [i.id, i]));
  const deadline = period ? dayOf(period.deadline)! : todayKey();
  const smmlv = payrollParams(org.settings, Number(deadline.slice(0, 4))).minimumWage;
  const [employees, kit, decisions, deliveries] = await Promise.all([
    ctx.db.employee.findMany({ where: { status: { not: "TERMINATED" } }, include: { department: { select: { name: true } } }, orderBy: { name: "asc" } }),
    ctx.db.employeeKitItem.findMany(),
    period ? ctx.db.dotacionPeriodDecision.findMany({ where: { periodId: period.id } }) : [],
    period ? ctx.db.dotacionDelivery.findMany({ where: { periodId: period.id }, orderBy: { deliveredAt: "asc" } }) : [],
  ]);
  const lines = deliveries.length ? await ctx.db.dotacionDeliveryLine.findMany({ where: { deliveryId: { in: deliveries.map((d) => d.id) } } }) : [];
  const live = new Set(deliveries.filter((d) => !d.canceledAt && d.type === "DELIVERY").map((d) => d.id));
  const delivByEmp = new Map(deliveries.map((d) => [d.id, d.employeeId]));
  const delivered = new Map<string, Map<string, number>>();
  for (const l of lines) {
    if (!live.has(l.deliveryId)) continue;
    const e = delivByEmp.get(l.deliveryId)!;
    const m = delivered.get(e) ?? new Map<string, number>();
    m.set(l.itemId, (m.get(l.itemId) ?? 0) + l.qty);
    delivered.set(e, m);
  }
  const kitBy = new Map<string, typeof kit>();
  for (const k of kit) { if (!itemMap.has(k.itemId)) continue; kitBy.set(k.employeeId, [...(kitBy.get(k.employeeId) ?? []), k]); }
  const decBy = new Map(decisions.map((d) => [d.employeeId, d]));

  const people: BoardPerson[] = employees.map((e) => {
    const k = (kitBy.get(e.id) ?? []).sort((a, b) => (itemMap.get(a.itemId)!.sortOrder - itemMap.get(b.itemId)!.sortOrder));
    const salary = e.salaryAmount == null ? null : n(e.salaryAmount);
    const hireDate = dayOf(e.hireDate);
    const right = entitlement({ salary, hireDate }, deadline, smmlv);
    const dec = decBy.get(e.id);
    const kitLines = k.map((x) => ({ itemId: x.itemId, size: x.size, qty: x.qty }));
    const base: Person = { id: e.id, name: e.name, sex: e.sex, receives: receives(right, dec?.receives, kitLines.length), kit: kitLines, delivered: delivered.get(e.id) ?? new Map() };
    const c = checksOf({
      sex: e.sex, hireDate, position: e.position, department: e.department?.name ?? null, salary, document: e.documentNumber,
      kit: k.map((x) => ({ itemId: x.itemId, size: x.size, group: itemMap.get(x.itemId)!.group, name: itemMap.get(x.itemId)!.name })),
    });
    return {
      ...base, document: e.documentNumber, position: e.position, department: e.department?.name ?? null, site: e.site, hireDate, salary, userId: e.userId,
      right, decision: dec ? { receives: dec.receives, reason: dec.reason } : null, checks: c.keys, notes: c.notes, progress: progressOf(base), pending: pendingOf(base),
    };
  });

  // Bodega y en camino por prenda × corte × talla (variantes de las plantillas)
  const parents = items.map((i) => i.productId).filter((x): x is string => !!x);
  const variants = parents.length ? await ctx.db.product.findMany({ where: { parentId: { in: parents } }, select: { id: true, parentId: true, variantValues: true } }) : [];
  const itemOfParent = new Map(items.filter((i) => i.productId).map((i) => [i.productId!, i.id]));
  const keyOf = new Map<string, string>(), productOf = new Map<string, string>();
  for (const v of variants) {
    const it = itemOfParent.get(v.parentId!);
    if (!it) continue;
    const vk = variantKey(v.variantValues);
    const k = key(it, vk.cut, vk.size);
    keyOf.set(v.id, k); productOf.set(k, v.id);
  }
  const stock = new Map<string, number>(), transit = new Map<string, number>();
  if (wh && variants.length) {
    for (const q of await ctx.db.stockQuant.findMany({ where: { locationId: wh.stockLocationId!, productId: { in: variants.map((v) => v.id) } } })) {
      const k = keyOf.get(q.productId);
      if (k && n(q.quantity) !== 0) stock.set(k, (stock.get(k) ?? 0) + n(q.quantity));
    }
    const pol = await ctx.db.purchaseOrderLine.findMany({ where: { productId: { in: variants.map((v) => v.id) }, order: { warehouseId: wh.id, status: { notIn: ["canceled"] } } }, select: { productId: true, quantity: true, receivedQty: true } });
    for (const l of pol) {
      const k = keyOf.get(l.productId!), left = n(l.quantity) - n(l.receivedQty);
      if (k && left > 0) transit.set(k, (transit.get(k) ?? 0) + left);
    }
  }
  const need = needs(people, (id) => !!itemMap.get(id)?.hasCut);
  const bal = balance(need.byKey, need.noSize, stock, transit);
  const delivered_ = people.reduce((s, p) => s + p.progress.done, 0);
  const total = people.reduce((s, p) => s + p.progress.total, 0);
  return { items, itemMap, period, deadline, smmlv, wh, people, stock, transit, need, bal, productOf, delivered: delivered_, total, deliveries, lines, org };
}
export type Board = Awaited<ReturnType<typeof loadBoard>>;

/** «Camisa polo dama» */
export function keyLabel(b: Pick<Board, "itemMap">, itemId: string, cut: string) {
  const it = b.itemMap.get(itemId);
  return `${it?.name ?? "Prenda"}${cut ? ` ${CUT_LABEL[cut] ?? ""}` : ""}`.trim();
}
/** Agrupa un mapa llave → cantidad por prenda × corte, con las tallas en orden. */
export function groupByGarment(b: Pick<Board, "itemMap">, m: Map<string, number>) {
  const g = new Map<string, { itemId: string; cut: string; label: string; sizes: { size: string; qty: number }[]; total: number }>();
  for (const [k, q] of m) {
    const { itemId, cut, size } = splitKey(k);
    const gk = `${itemId}~${cut}`;
    const x = g.get(gk) ?? { itemId, cut, label: keyLabel(b, itemId, cut), sizes: [], total: 0 };
    x.sizes.push({ size, qty: q }); x.total += q;
    g.set(gk, x);
  }
  const order = (id: string) => { const it = b.itemMap.get(id); return (GROUPS as readonly string[]).indexOf(it?.group ?? "Otro") * 10000 + (it?.sortOrder ?? 0); };
  return [...g.values()].map((x) => ({ ...x, sizes: x.sizes.sort((a, c) => sizeOrder(a.size) - sizeOrder(c.size)) })).sort((a, c) => order(a.itemId) - order(c.itemId) || a.cut.localeCompare(c.cut));
}

// ───────── Compras ─────────

/** Proveedor por nombre: el que ya existe (sin importar mayúsculas) o uno nuevo. */
export async function supplierByName(ctx: ExecContext, name: string) {
  const nm = name.trim().replace(/\s+/g, " ");
  if (nm.length < 2) fail("supplier", "Escribe el proveedor");
  const found = await ctx.db.supplier.findFirst({ where: { name: { equals: nm, mode: "insensitive" } } });
  if (found) {
    if (!found.active) fail("supplier", `${found.name} está archivado: restáuralo en Compras → Proveedores para comprarle`);
    return found;
  }
  const s = await ctx.db.supplier.create({ data: { organizationId: ctx.orgId, name: nm.slice(0, 200) } });
  await addActivity(ctx, "supplier", s.id, "Proveedor creado desde Dotación", "TRACKING");
  return s;
}

/**
 * Orden de compra de lo que falta comprar (prendas elegidas por prenda × corte), con una línea por variante.
 * Queda como solicitud en Compras: allí se confirma y se recibe como cualquier compra.
 */
export async function createDotacionPurchase(ctx: ExecContext, periodId: string, d: { supplier: string; groups: string[]; prices?: Record<string, number>; note?: string }) {
  const period = await openPeriod(ctx, periodId);
  const wh = await dotacionWarehouse(ctx);
  if (!wh) fail("warehouseId", "Configura la bodega de Dotación antes de comprar");
  if (!d.groups.length) fail("groups", "Marca al menos una prenda");
  if (d.groups.some((g) => g.endsWith("~?"))) fail("groups", "Hay prendas con corte de personas sin sexo definido. Complétalo en sus fichas o desmárcalas.");
  const b = await loadBoard(ctx, periodId);
  const lines: { productId: string; description: string; quantity: number; unitPrice: number; taxRate: number }[] = [];
  for (const [k, q] of b.bal.toBuy) {
    const { itemId, cut, size } = splitKey(k);
    if (!d.groups.includes(`${itemId}~${cut}`)) continue;
    const it = b.itemMap.get(itemId)!;
    const productId = await ensureVariant(ctx, itemId, cut, size);
    const price = d.prices?.[`${itemId}~${cut}`] ?? n(it.price);
    lines.push({ productId, description: [it.name, cut ? CUT_VARIANT[cut] : null, `talla ${size}`].filter(Boolean).join(" · "), quantity: q, unitPrice: price, taxRate: 19 });
  }
  if (!lines.length) fail("groups", "Las prendas marcadas ya no tienen nada por comprar");
  const s = await supplierByName(ctx, d.supplier);
  const po = await createPurchaseOrder(ctx, { supplierId: s.id, warehouseId: wh!.id, origin: `Dotación · ${periodLabel(period)}`, notes: d.note?.trim() || undefined, lines });
  await ctx.db.dotacionPurchase.create({ data: { organizationId: ctx.orgId, periodId, purchaseOrderId: po.id } });
  // El precio escrito queda como referencia de la prenda
  for (const [g, price] of Object.entries(d.prices ?? {})) {
    const itemId = g.split("~")[0];
    if (price > 0 && b.itemMap.has(itemId)) await ctx.db.dotacionItem.update({ where: { id: itemId }, data: { price } });
  }
  await addActivity(ctx, "purchase_order", po.id, `Creada desde Dotación (${periodLabel(period)})`);
  await audit(ctx, "DotacionPurchaseCreated", "purchase_order", po.id, { number: po.number, supplier: s.name, units: lines.reduce((x, l) => x + l.quantity, 0) });
  return po;
}

/** Pedidos de Dotación con lo pedido y lo recibido. */
export async function dotacionPurchases(ctx: ExecContext, periodId?: string) {
  const links = await ctx.db.dotacionPurchase.findMany({ where: periodId ? { periodId } : {}, orderBy: { createdAt: "desc" }, take: 100 });
  if (!links.length) return [];
  const pos = await ctx.db.purchaseOrder.findMany({ where: { id: { in: links.map((l) => l.purchaseOrderId) } }, include: { lines: true, supplier: { select: { name: true } } } });
  const by = new Map(pos.map((p) => [p.id, p]));
  return links.map((l) => by.get(l.purchaseOrderId)).filter((p): p is NonNullable<typeof p> => !!p).map((p) => ({
    id: p.id, number: p.number, status: p.status, supplier: p.supplier.name, createdAt: p.createdAt, notes: p.notes ?? "",
    ordered: p.lines.reduce((s, l) => s + n(l.quantity), 0), received: p.lines.reduce((s, l) => s + Math.min(n(l.quantity), n(l.receivedQty)), 0),
    lines: p.lines.map((l) => ({ description: l.description, quantity: n(l.quantity), received: n(l.receivedQty) })),
  }));
}

/** Texto para pegar en WhatsApp o en un correo. */
export function purchaseText(org: string, p: { number: string; notes: string; lines: { description: string; quantity: number }[] }) {
  const groups = new Map<string, string[]>();
  for (const l of p.lines) {
    const [garment, size] = l.description.split(/ · talla /);
    groups.set(garment, [...(groups.get(garment) ?? []), `Talla ${size ?? "—"}: ${l.quantity}`]);
  }
  return `Pedido ${p.number} · ${org}\n` + [...groups].map(([g, s]) => `\n${g} (${p.lines.filter((l) => l.description.startsWith(g + " · ")).reduce((a, l) => a + l.quantity, 0)})\n${s.join("\n")}`).join("\n") + (p.notes ? `\n\n${p.notes}` : "");
}

// ───────── Bodega ─────────

/** Conteo físico de una prenda (un corte): se ajusta solo la diferencia, como cualquier conteo de Inventario. */
export async function countGarment(ctx: ExecContext, itemId: string, cut: string, counted: Record<string, number>, expected: Record<string, number>, note = "") {
  const wh = await dotacionWarehouse(ctx);
  if (!wh) fail("warehouseId", "Configura la bodega de Dotación");
  const lines: { productId: string; counted: number; expected: number }[] = [];
  for (const [size, q] of Object.entries(counted)) {
    if (!Number.isFinite(q) || q < 0 || !Number.isInteger(q)) fail("counted", `La cantidad de la talla ${size} debe ser un número entero de cero o más`);
    const exp = expected[size] ?? 0;
    if (q === exp) continue;
    lines.push({ productId: await ensureVariant(ctx, itemId, cut, size), counted: q, expected: exp });
  }
  if (!lines.length) fail("counted", "No cambiaste ninguna cantidad");
  const it = await ctx.db.dotacionItem.findFirstOrThrow({ where: { id: itemId } });
  const r = await applyPhysicalCount(ctx, wh!.id, lines, `Dotación · ${it.name}${cut ? ` ${CUT_LABEL[cut]}` : ""}${note ? ` · ${note}` : ""}`);
  await audit(ctx, "DotacionCount", "dotacion_item", itemId, { cut, counted, expected, note });
  return r;
}

// ───────── Entregas ─────────

const SOURCE = "dotacion";

async function consumption(ctx: ExecContext, whId: string) {
  const [op, dest] = await Promise.all([operationType(ctx, whId, "INTERNAL"), virtualLocation(ctx, "PRODUCTION")]);
  return { op, dest };
}

async function signatureFile(ctx: ExecContext, dataUrl: string, deliveryId: string) {
  if (!/^data:image\/png;base64,[A-Za-z0-9+/=]+$/.test(dataUrl)) fail("signature", "Firma inválida");
  if (dataUrl.length > 400_000) fail("signature", "La firma es demasiado grande. Bórrala y firma de nuevo.");
  const buf = Buffer.from(dataUrl.split(",")[1], "base64");
  const f = await ctx.db.fileObject.create({ data: { organizationId: ctx.orgId, name: "firma-dotacion.png", mimeType: "image/png", size: buf.length, storageKey: "db:pending", entityType: "dotacion_signature", entityId: deliveryId, uploadedById: ctx.actorId, data: buf }, select: { id: true } });
  await ctx.db.fileObject.update({ where: { id: f.id }, data: { storageKey: `db:${f.id}` } });
  return f.id;
}

export type DeliverInput = { periodId: string; employeeId: string; lines: { itemId: string; size: string; qty: number }[]; signature?: string | null; signedOnPaper?: boolean; note?: string };

/**
 * Entrega firmada: salen de la bodega de Dotación las variantes entregadas (hacia consumo), quedan como elementos
 * entregados en la ficha del colaborador y, si se entregó otra talla, se actualiza su kit.
 */
export async function deliver(ctx: ExecContext, d: DeliverInput) {
  const period = await openPeriod(ctx, d.periodId);
  const wh = await dotacionWarehouse(ctx);
  if (!wh) fail("warehouseId", "Configura la bodega de Dotación antes de entregar");
  const e = await ctx.db.employee.findFirst({ where: { id: d.employeeId } });
  if (!e || e.status === "TERMINATED") fail("employeeId", "La persona no existe o está retirada");
  if (!d.lines.length) fail("lines", "Marca al menos una prenda");
  if (d.lines.some((l) => !l.size)) fail("lines", "Elige la talla de cada prenda marcada");
  if (!d.signedOnPaper && !d.signature) fail("signature", "Falta la firma. Si firmó en papel, marca esa opción.");
  const b = await loadBoard(ctx, d.periodId);
  const person = b.people.find((p) => p.id === d.employeeId)!;
  if (!person.receives) fail("employeeId", `${e!.name} no recibe dotación en ${periodLabel(period)}`);
  const pend = new Map(person.pending.map((x) => [x.itemId, x.qty]));
  const rows: { itemId: string; size: string; cut: string; qty: number; productId: string; name: string }[] = [];
  for (const l of d.lines) {
    const it = b.itemMap.get(l.itemId);
    if (!it) fail("lines", "Una prenda ya no existe");
    const left = pend.get(l.itemId) ?? 0;
    if (!Number.isInteger(l.qty) || l.qty < 1 || l.qty > left) fail("lines", `De ${it!.name} quedan ${left} por entregar`);
    const cut = cutFor(it!.hasCut, e!.sex);
    if (cut === "?") fail("lines", `${it!.name} tiene corte de dama y caballero: falta el sexo de ${e!.name} en su ficha`);
    rows.push({ itemId: l.itemId, size: l.size, cut, qty: l.qty, productId: await ensureVariant(ctx, l.itemId, cut, l.size), name: it!.name });
  }
  const number = await nextNumber(ctx.db, ctx.orgId, "DOT");
  const delivery = await ctx.db.dotacionDelivery.create({
    data: {
      organizationId: ctx.orgId, number, periodId: d.periodId, employeeId: d.employeeId, type: "DELIVERY", note: (d.note ?? "").trim().slice(0, 500),
      signedOnPaper: !!d.signedOnPaper, deliveredById: ctx.actorId, warehouseId: wh!.id,
    },
  });
  try {
    const { op, dest } = await consumption(ctx, wh!.id);
    await moveNow(ctx, {
      operationTypeId: op.id, srcLocationId: wh!.stockLocationId!, destLocationId: dest.id, origin: `Entrega de dotación ${number} · ${e!.name}`,
      sourceType: SOURCE, sourceId: delivery.id, partnerName: e!.name, lines: rows.map((r) => ({ productId: r.productId, quantity: r.qty })),
    }, { allowNegative: true });
  } catch (err) {
    await ctx.db.dotacionDelivery.delete({ where: { id: delivery.id } });
    throw err;
  }
  const signatureFileId = !d.signedOnPaper && d.signature ? await signatureFile(ctx, d.signature, delivery.id) : null;
  await ctx.db.$transaction([
    ctx.db.dotacionDelivery.update({ where: { id: delivery.id }, data: { signatureFileId } }),
    ctx.db.dotacionDeliveryLine.createMany({ data: rows.map((r) => ({ organizationId: ctx.orgId, deliveryId: delivery.id, itemId: r.itemId, size: r.size, cut: r.cut, qty: r.qty, productId: r.productId })) }),
    // La ficha del colaborador (pestaña Dotación y retiro) ve cada prenda entregada
    ctx.db.employeeAsset.createMany({
      data: rows.map((r) => ({
        organizationId: ctx.orgId, employeeId: d.employeeId, type: "UNIFORME", name: `${r.name}${r.cut ? ` ${CUT_LABEL[r.cut]}` : ""} · talla ${r.size}${r.qty > 1 ? ` × ${r.qty}` : ""}`,
        serial: number, deliveredAt: delivery.deliveredAt, notes: `${periodLabel(period)}${d.signedOnPaper ? " · acta en papel" : ""}`, createdById: ctx.actorId,
      })),
    }),
  ]);
  // Si entregó otra talla, el kit queda con la nueva
  const kit = new Map(person.kit.map((k) => [k.itemId, k.size]));
  for (const r of rows) if (kit.get(r.itemId) !== r.size) await setKitSize(ctx, d.employeeId, r.itemId, r.size, r.cut);
  await audit(ctx, "DotacionDelivered", "dotacion_delivery", delivery.id, { number, employee: e!.name, period: periodLabel(period), lines: rows.map((r) => `${r.name} ${r.size} × ${r.qty}`), paper: !!d.signedOnPaper });
  return { ...delivery, signatureFileId };
}

/**
 * Talla vigente de cada prenda (la última entregada o cambiada) y cuántas unidades tiene de ESA talla. Si recibió
 * tallas distintas en varias entregas, el cambio solo mueve las de la talla vigente: a bodega vuelve lo que salió.
 */
export async function currentSizes(ctx: ExecContext, periodId: string, employeeId: string) {
  const ds = await ctx.db.dotacionDelivery.findMany({ where: { periodId, employeeId, canceledAt: null }, orderBy: [{ deliveredAt: "asc" }, { createdAt: "asc" }] });
  const ls = ds.length ? await ctx.db.dotacionDeliveryLine.findMany({ where: { deliveryId: { in: ds.map((x) => x.id) } } }) : [];
  const out = new Map<string, { size: string; cut: string; qty: number; numbers: string[] }>();
  const held = new Map<string, { qty: number; numbers: string[] }>();
  for (const x of ds) for (const l of ls.filter((y) => y.deliveryId === x.id)) {
    const key = (size: string) => `${l.itemId}|${l.cut}|${size}`;
    if (l.returnedSize) held.delete(key(l.returnedSize));
    const h = held.get(key(l.size)) ?? { qty: 0, numbers: [] };
    held.set(key(l.size), { qty: h.qty + l.qty, numbers: [...h.numbers, x.number] });
    out.set(l.itemId, { size: l.size, cut: l.cut, ...held.get(key(l.size))! });
  }
  return out;
}

/** Cambio de talla de una prenda ya entregada: vuelve a la bodega la talla anterior y sale la nueva. */
export async function exchangeSize(ctx: ExecContext, d: { periodId: string; employeeId: string; itemId: string; size: string; note?: string }) {
  const period = await openPeriod(ctx, d.periodId);
  const wh = await dotacionWarehouse(ctx);
  if (!wh) fail("warehouseId", "Configura la bodega de Dotación");
  const e = await ctx.db.employee.findFirstOrThrow({ where: { id: d.employeeId } });
  const it = await ctx.db.dotacionItem.findFirst({ where: { id: d.itemId } });
  if (!it) fail("itemId", "Prenda no encontrada");
  const size = d.size.trim().toUpperCase();
  if (!it!.sizes.includes(size)) fail("size", `${it!.name} no tiene la talla ${size}. Tallas: ${it!.sizes.join(", ")}`);
  const cur = (await currentSizes(ctx, d.periodId, d.employeeId)).get(d.itemId);
  if (!cur) fail("itemId", `A ${e.name} no se le ha entregado ${it!.name.toLowerCase()} en este periodo`);
  if (cur!.size === size) fail("size", "Es la misma talla que ya tiene");
  const cut = cur!.cut;
  const [oldId, newId] = [await ensureVariant(ctx, d.itemId, cut, cur!.size), await ensureVariant(ctx, d.itemId, cut, size)];
  const number = await nextNumber(ctx.db, ctx.orgId, "DOT");
  const x = await ctx.db.dotacionDelivery.create({
    data: { organizationId: ctx.orgId, number, periodId: d.periodId, employeeId: d.employeeId, type: "EXCHANGE", note: (d.note ?? "").trim().slice(0, 500), deliveredById: ctx.actorId, warehouseId: wh!.id },
  });
  const { op, dest } = await consumption(ctx, wh!.id);
  const moved: string[] = [];
  try {
    const back = await moveNow(ctx, { operationTypeId: op.id, srcLocationId: dest.id, destLocationId: wh!.stockLocationId!, origin: `Cambio de talla ${number}: devuelve ${cur!.size}`, sourceType: SOURCE, sourceId: x.id, partnerName: e.name, lines: [{ productId: oldId, quantity: cur!.qty }] });
    moved.push(back.id);
    await moveNow(ctx, { operationTypeId: op.id, srcLocationId: wh!.stockLocationId!, destLocationId: dest.id, origin: `Cambio de talla ${number}: entrega ${size}`, sourceType: SOURCE, sourceId: x.id, partnerName: e.name, lines: [{ productId: newId, quantity: cur!.qty }] }, { allowNegative: true });
  } catch (err) {
    for (const t of moved) await undoTransfer(ctx, t).catch(() => {});
    await ctx.db.dotacionDelivery.delete({ where: { id: x.id } });
    throw err;
  }
  await ctx.db.dotacionDeliveryLine.create({ data: { organizationId: ctx.orgId, deliveryId: x.id, itemId: d.itemId, size, cut, qty: cur!.qty, returnedSize: cur!.size, productId: newId } });
  const label = (s: string) => `${it!.name}${cut ? ` ${CUT_LABEL[cut]}` : ""} · talla ${s}`;
  await ctx.db.employeeAsset.updateMany({ where: { employeeId: d.employeeId, status: "ENTREGADO", serial: { in: cur!.numbers }, OR: [{ name: label(cur!.size) }, { name: { startsWith: `${label(cur!.size)} ×` } }] }, data: { status: "DEVUELTO", returnedAt: new Date(), notes: `Cambio de talla ${number}` } });
  await ctx.db.employeeAsset.create({ data: { organizationId: ctx.orgId, employeeId: d.employeeId, type: "UNIFORME", name: `${label(size)}${cur!.qty > 1 ? ` × ${cur!.qty}` : ""}`, serial: number, deliveredAt: x.deliveredAt, notes: `${periodLabel(period)} · cambio de la talla ${cur!.size}`, createdById: ctx.actorId } });
  await setKitSize(ctx, d.employeeId, d.itemId, size, cut);
  await audit(ctx, "DotacionExchanged", "dotacion_delivery", x.id, { number, employee: e.name, item: it!.name, from: cur!.size, to: size });
  return x;
}

/** Anula una entrega o un cambio: las prendas vuelven a la bodega y salen de la ficha del colaborador. */
export async function cancelDelivery(ctx: ExecContext, deliveryId: string, reason: string) {
  const x = await ctx.db.dotacionDelivery.findFirst({ where: { id: deliveryId } });
  if (!x) fail("id", "Entrega no encontrada");
  if (x!.canceledAt) fail("id", "Esta entrega ya estaba anulada");
  await openPeriod(ctx, x!.periodId);
  if (!reason.trim()) fail("reason", "Escribe por qué se anula");
  const lines = await ctx.db.dotacionDeliveryLine.findMany({ where: { deliveryId: x!.id } });
  {
    // Un cambio de talla hecho después sobre estas prendas se anula primero (también si lo que se anula es otro cambio)
    const later = await ctx.db.dotacionDelivery.findMany({ where: { id: { not: x!.id }, periodId: x!.periodId, employeeId: x!.employeeId, type: "EXCHANGE", canceledAt: null, deliveredAt: { gte: x!.deliveredAt } }, select: { id: true } });
    if (later.length && await ctx.db.dotacionDeliveryLine.count({ where: { deliveryId: { in: later.map((l) => l.id) }, itemId: { in: lines.map((l) => l.itemId) } } })) {
      fail("id", "Anula primero el cambio de talla que se hizo después sobre estas prendas");
    }
  }
  const claimed = await ctx.db.dotacionDelivery.updateMany({ where: { id: x!.id, canceledAt: null }, data: { canceledAt: new Date(), canceledById: ctx.actorId, cancelReason: reason.trim().slice(0, 300) } });
  if (!claimed.count) fail("id", "Esta entrega ya estaba anulada");
  try {
    const ts = await ctx.db.transfer.findMany({ where: { sourceType: SOURCE, sourceId: x!.id, status: "done" }, orderBy: { createdAt: "asc" } });
    // En un cambio, primero se deshace la devolución (la que puede no tener existencias): si falla, no se movió nada
    for (const t of ts) await undoTransfer(ctx, t.id);
  } catch (err) {
    await ctx.db.dotacionDelivery.update({ where: { id: x!.id }, data: { canceledAt: null, canceledById: null, cancelReason: "" } });
    throw err;
  }
  await ctx.db.employeeAsset.deleteMany({ where: { employeeId: x!.employeeId, serial: x!.number } });
  if (x!.type === "EXCHANGE") {
    // Vuelve la talla anterior: en la ficha y en el kit
    const l = lines[0];
    if (l?.returnedSize) {
      const it = await ctx.db.dotacionItem.findFirst({ where: { id: l.itemId } });
      if (it) await ctx.db.employeeAsset.updateMany({ where: { employeeId: x!.employeeId, status: "DEVUELTO", notes: `Cambio de talla ${x!.number}` }, data: { status: "ENTREGADO", returnedAt: null, notes: null } });
      await setKitSize(ctx, x!.employeeId, l.itemId, l.returnedSize, l.cut);
    }
  }
  await audit(ctx, "DotacionDeliveryCanceled", "dotacion_delivery", x!.id, { number: x!.number, reason });
}

// ───────── Importación ─────────

export type ImportOptions = { createPeople: boolean; createItems: boolean; dryRun: boolean };
export type ImportReport = {
  created: number; updated: number; kits: number; newItems: string[]; invalidSizes: string[]; otherCompany: number; skippedSheets: string[];
  duplicates: string[]; notFound: string[]; salaryFlags: number; badDates: string[]; companies: string[];
};

/** Lee las hojas de un .xlsx (todas). */
export async function readWorkbook(buf: Buffer): Promise<SheetRows[]> {
  const { default: readXlsxFile } = await import("read-excel-file/node");
  const sheets = await readXlsxFile(buf);
  return sheets.map((s) => ({ name: s.sheet, rows: s.data as unknown[][] }));
}

/**
 * Importa la base de dotación: cruza a cada persona por cédula y luego por nombre, completa los datos que falten en
 * su ficha (nunca reemplaza los que Talento Humano ya tiene), arma su kit con las tallas y avisa lo que no cuadra.
 */
export async function importWorkbook(ctx: ExecContext, sheets: SheetRows[], opts: ImportOptions) {
  const employees = await ctx.db.employee.findMany({ where: {}, select: { id: true, name: true, documentNumber: true, status: true, sex: true, hireDate: true, position: true, site: true, salaryAmount: true, departmentId: true } });
  const knownSites = [...new Set(employees.map((e) => e.site).filter((s): s is string => !!s))];
  const book: ParsedBook = parseWorkbook(sheets, knownSites);
  if (!book.people.length) fail("file", book.skippedSheets.length ? `No encontré la fila de títulos con «Nombres» y «Fecha de ingreso» en: ${book.skippedSheets.join(", ")}` : "El archivo no trae personas");
  const org = await prisma.organization.findUniqueOrThrow({ where: { id: ctx.orgId }, select: { name: true, legalName: true } });
  const companies = [...new Set(book.people.map((p) => p.company).filter(Boolean))];
  // Cada empresa del grupo es su propia organización: si el archivo trae varias, solo entran las filas de esta
  const many = companies.length > 1;
  const mine = (c: string) => !c || !many || sameCompany(c, [org.name, org.legalName ?? ""]);
  if (many && !companies.some((c) => sameCompany(c, [org.name, org.legalName ?? ""]))) {
    fail("file", `El archivo trae varias empresas (${companies.slice(0, 6).join(", ")}) y ninguna coincide con ${org.legalName || org.name}. Deja solo las filas de esta empresa.`);
  }
  const rows = book.people.filter((p) => mine(p.company));
  const items = await ctx.db.dotacionItem.findMany();
  const byAlias = new Map<string, string>();
  for (const it of items) { byAlias.set(norm(it.name), it.id); for (const a of it.importAliases) byAlias.set(norm(a), it.id); }
  const report: ImportReport = {
    created: 0, updated: 0, kits: 0, newItems: [], invalidSizes: [], otherCompany: book.people.length - rows.length, skippedSheets: book.skippedSheets,
    duplicates: book.duplicates, notFound: [], salaryFlags: 0, badDates: [], companies,
  };
  // Prendas que no están en el catálogo
  const unknown = book.garmentHeaders.filter((h) => !byAlias.has(norm(h)));
  for (const h of unknown) {
    if (!opts.createItems) continue;
    const values = rows.flatMap((p) => p.sizes.filter((s) => s.header === h).map((s) => s.value));
    const g = guessGarment(h, values);
    const name = h.charAt(0).toUpperCase() + h.slice(1).toLowerCase();
    report.newItems.push(name);
    if (!opts.dryRun) {
      const it = await saveItem(ctx, null, { name, group: g.group, sizes: g.sizes, hasCut: false, price: 0, aliases: [h] });
      byAlias.set(norm(h), it.id); items.push(it);
    }
  }
  if (!opts.createItems) report.newItems = unknown.map((h) => `${h} (no se importó)`);
  const itemById = new Map(items.map((i) => [i.id, i]));
  const depts = await ctx.db.orgUnit.findMany({ select: { id: true, name: true } });
  const deptBy = new Map(depts.map((d) => [norm(d.name), d.id]));
  const byDoc = new Map(employees.filter((e) => e.documentNumber).map((e) => [digits(e.documentNumber), e]));
  const byName = new Map<string, (typeof employees)[number]>();
  for (const e of employees) if (!byName.has(norm(e.name)) || e.status !== "TERMINATED") byName.set(norm(e.name), e);

  for (const p of rows) {
    if (p.rawHire && !p.hireDate) report.badDates.push(`${p.name}: «${p.rawHire}»`);
    if (p.salaryFlag) report.salaryFlags++;
    let e = (p.document && byDoc.get(p.document)) || byName.get(norm(p.name)) || null;
    const kit: { itemId: string; size: string; qty: number }[] = [];
    for (const s of p.sizes) {
      const id = byAlias.get(norm(s.header));
      const it = id ? itemById.get(id) : null;
      if (!it || kit.some((k) => k.itemId === it.id)) continue;
      const ok = it.sizes.includes(s.value);
      if (!ok && s.value !== "SIN TALLA") report.invalidSizes.push(`${p.name}: «${s.value}» en ${it.name.toLowerCase()}`);
      kit.push({ itemId: it.id, size: ok ? s.value : "", qty: 1 });
    }
    const fill = {
      sex: p.sex || null, hireDate: p.hireDate ? new Date(`${p.hireDate}T00:00:00Z`) : null, position: p.position || null, site: p.site || null,
      salaryAmount: p.salary, documentNumber: p.document || null, departmentId: p.area ? deptBy.get(norm(p.area)) ?? null : null,
    };
    if (!e) {
      if (!opts.createPeople) { report.notFound.push(p.name); continue; }
      report.created++;
      if (opts.dryRun) { if (kit.length) report.kits++; continue; }
      e = await ctx.db.employee.create({
        data: { organizationId: ctx.orgId, name: p.name, ...Object.fromEntries(Object.entries(fill).filter(([, v]) => v != null)) },
        select: { id: true, name: true, documentNumber: true, status: true, sex: true, hireDate: true, position: true, site: true, salaryAmount: true, departmentId: true },
      });
    } else {
      report.updated++;
      if (opts.dryRun) { if (kit.length) report.kits++; continue; }
      // Solo se completa lo vacío: lo que ya tiene la ficha de Talento Humano manda
      const data = Object.fromEntries(Object.entries(fill).filter(([k, v]) => v != null && (e as unknown as Record<string, unknown>)[k] == null));
      if (Object.keys(data).length) await ctx.db.employee.update({ where: { id: e.id }, data });
    }
    if (opts.dryRun) { if (kit.length) report.kits++; continue; }
    if (kit.length) {
      // Se conserva la cantidad que ya tenía cada prenda
      const prev = new Map((await ctx.db.employeeKitItem.findMany({ where: { employeeId: e.id } })).map((k) => [k.itemId, k]));
      const sex = e.sex ?? fill.sex;
      for (const k of kit) {
        const it = itemById.get(k.itemId)!;
        const c = cutFor(it.hasCut, sex);
        const size = k.size || prev.get(k.itemId)?.size || "";
        await ctx.db.employeeKitItem.upsert({
          where: { organizationId_employeeId_itemId: { organizationId: ctx.orgId, employeeId: e.id, itemId: k.itemId } },
          create: { organizationId: ctx.orgId, employeeId: e.id, itemId: k.itemId, size, cut: c === "?" ? "" : c, qty: 1 },
          update: { size, cut: c === "?" ? "" : c },
        });
      }
      report.kits++;
    }
  }
  if (!opts.dryRun) await audit(ctx, "DotacionImported", "dotacion", null, { created: report.created, updated: report.updated, kits: report.kits, newItems: report.newItems });
  return report;
}

/** Texto del resumen de una importación (o de su revisión). */
export function importSummary(r: ImportReport, dry: boolean) {
  const parts = [
    `${dry ? "Revisión (no se guardó nada)" : "Importación lista"}: ${r.created} ${r.created === 1 ? "persona nueva" : "personas nuevas"}, ${r.updated} ${dry ? "por actualizar" : "actualizadas"}, ${r.kits} con prendas y tallas.`,
    r.newItems.length ? `Prendas nuevas para el catálogo: ${r.newItems.join(", ")}.` : "",
    r.invalidSizes.length ? `Tallas que no existen (quedan por confirmar): ${r.invalidSizes.slice(0, 12).join("; ")}${r.invalidSizes.length > 12 ? ` y ${r.invalidSizes.length - 12} más` : ""}.` : "",
    r.notFound.length ? `No están en Talento Humano (no se importaron): ${r.notFound.slice(0, 12).join(", ")}${r.notFound.length > 12 ? ` y ${r.notFound.length - 12} más` : ""}.` : "",
    r.duplicates.length ? `Repetidas en el archivo, se tomó la primera: ${r.duplicates.slice(0, 10).join(", ")}.` : "",
    r.otherCompany ? `${r.otherCompany} filas de otras empresas no se tomaron.` : "",
    r.badDates.length ? `Fechas de ingreso que no se entendieron: ${r.badDates.slice(0, 8).join("; ")}.` : "",
    r.salaryFlags ? `${r.salaryFlags} filas traen «Sí/No» en salario: el derecho se calcula con el salario de la ficha de Talento Humano.` : "",
    r.skippedSheets.length ? `Hojas sin la fila de títulos: ${r.skippedSheets.join(", ")}.` : "",
  ];
  return parts.filter(Boolean).join(" ");
}

export const STATUS_PO: Record<string, { label: string; tone: string }> = {
  draft: { label: "Solicitud", tone: "slate" }, sent: { label: "Enviada", tone: "blue" }, to_approve: { label: "Por aprobar", tone: "amber" },
  purchase: { label: "Por recibir", tone: "violet" }, received: { label: "Recibida", tone: "emerald" }, done: { label: "Cerrada", tone: "emerald" }, canceled: { label: "Cancelada", tone: "rose" },
};
