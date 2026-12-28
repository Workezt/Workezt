import { z } from "zod";
import type { ExecContext } from "@/lib/core/context";
import { emitEvent } from "@/lib/core/events";
import { checkFieldReferences, getFieldDefs, validateCustomFields } from "@/lib/core/custom-fields";
import { ValidationError } from "./crm";
import { assertCanAdjustDefault, defaultWarehouse, moveInTx, operationType, quickMove, virtualLocation } from "./stock";
import type { TenantDb } from "@/lib/core/db";
import { addActivity } from "@/lib/core/notify";
import { recordPriceChange } from "./pricing";
import { convertUnits, findUnit, unitAllowsDecimals } from "./units";

const optText = (max: number) => z.string().trim().max(max, `Máximo ${max} caracteres`).nullable().optional().transform((v) => (v === undefined ? undefined : v || null));
const optMeasure = z.union([z.literal(""), z.null(), z.coerce.number().min(0, "No puede ser negativo")]).optional().transform((v) => (v === undefined ? undefined : v === "" || v === null ? null : v));
/** Tarifas del impuesto nacional al consumo (INC) */
export const INC_RATES = [0, 4, 8, 16] as const;

const ProductFields = z.object({
  sku: z.string().trim().min(1, "SKU obligatorio"),
  barcode: z.string().trim().max(100, "El código admite hasta 100 caracteres").optional().transform((value) => value === undefined ? undefined : value.toUpperCase() || null),
  name: z.string().trim().min(2, "Nombre obligatorio"),
  category: z.string().trim().optional().transform((v) => v || null),
  unit: z.string().trim().default("UND").transform((v) => v || "UND"),
  price: z.coerce.number().min(0).default(0),
  cost: z.coerce.number().min(0).default(0),
  stock: z.coerce.number().default(0),
  minStock: z.coerce.number().min(0).default(0),
  kind: z.enum(["GOODS", "SERVICE", "COMBO"]).default("GOODS"),
  invoicePolicy: z.enum(["ORDER", "DELIVERY"]).default("ORDER"),
  /** Trazabilidad por lote o número de serie (ausente = no se toca) */
  tracking: z.enum(["none", "lot", "serial"]).optional(),
  canBeSold: z.boolean().default(true),
  canBePurchased: z.boolean().default(true),
  taxRate: z.coerce.number().min(0).max(100).default(19),
  defaultSupplierId: z.string().optional().nullable().transform((v) => v || null),
  customFields: z.record(z.string(), z.unknown()).default({}),
  // Ficha ampliada: ausente = no se toca (la API y las importaciones antiguas no los envían)
  vatType: z.enum(["TAXED", "EXEMPT", "EXCLUDED"]).optional(),
  brand: optText(80),
  manufacturerRef: optText(80),
  salesDescription: optText(2000),
  internalNotes: optText(2000),
  weightKg: optMeasure,
  volumeL: optMeasure,
  lengthCm: optMeasure,
  widthCm: optMeasure,
  heightCm: optMeasure,
  /** Clasificación DIAN del artículo (UNSPSC) para la factura electrónica */
  unspscCode: optText(8).refine((v) => v == null || /^\d{8}$/.test(v), "El código UNSPSC tiene 8 dígitos (ej. 43211503)"),
  incRate: optMeasure.refine((v) => v == null || (INC_RATES as readonly number[]).includes(v), "El impuesto al consumo (INC) es 0, 4, 8 o 16 %"),
  invimaCode: optText(60),
  requiresLotExpiry: z.boolean().optional(),
  purchaseUnit: optText(40),
  purchaseFactor: optMeasure.refine((v) => v == null || v > 0, "Las unidades por empaque de compra deben ser más de cero"),
  /** Contenido de una unidad de inventario (un rollo trae 100 M) */
  contentQty: optMeasure.refine((v) => v == null || v > 0, "El contenido debe ser más de cero"),
  contentUnit: optText(20).refine((v) => v == null || !!findUnit(v), "Elige la medida del contenido de la lista").transform((v) => (v ? findUnit(v)!.code : v)),
  maxStock: optMeasure,
  leadTimeDays: optMeasure.refine((v) => v == null || (Number.isInteger(v) && v <= 365), "Los días de entrega son un número entero entre 0 y 365"),
});
// Exento y excluido no cobran IVA: la tarifa queda en 0 aunque llegue otra
const fixVat = <T extends { vatType?: string; taxRate: number }>(d: T) => (d.vatType && d.vatType !== "TAXED" ? { ...d, taxRate: 0 } : d);
export const ProductInput = ProductFields.transform(fixVat);

/** Reglas entre campos de la ficha (proveedor de esta empresa, máximo ≥ mínimo, lote obligatorio ⇒ seguimiento por lotes). */
async function checkProductRules(ctx: ExecContext, d: { defaultSupplierId?: string | null; minStock: number; maxStock?: number | null; requiresLotExpiry?: boolean; tracking?: string; kind: string; unit: string; contentQty?: number | null; contentUnit?: string | null }, currentTracking = "none") {
  if (d.defaultSupplierId && !(await ctx.db.supplier.findFirst({ where: { id: d.defaultSupplierId }, select: { id: true } }))) {
    throw new ValidationError({ defaultSupplierId: "Elige un proveedor de la lista" });
  }
  if (d.maxStock != null && d.maxStock > 0 && d.maxStock < d.minStock) throw new ValidationError({ maxStock: "El stock máximo no puede ser menor que el mínimo" });
  // El contenido va completo (cantidad y medida) y en otra magnitud: metro a centímetro ya se convierte solo
  if (d.contentQty != null && !d.contentUnit) throw new ValidationError({ contentUnit: "Elige en qué medida viene el contenido" });
  if (d.contentUnit && d.contentQty == null) throw new ValidationError({ contentQty: "Escribe cuánto trae cada unidad" });
  if (d.contentUnit && convertUnits(1, d.unit, d.contentUnit) !== null) throw new ValidationError({ contentUnit: `De ${findUnit(d.unit)?.name.toLowerCase()} a ${findUnit(d.contentUnit)?.name.toLowerCase()} se convierte solo: deja el contenido vacío` });
  // Con lote y vencimiento obligatorios el producto se controla por lotes (o series)
  if (d.requiresLotExpiry && d.kind === "GOODS" && (d.tracking ?? currentTracking) === "none") d.tracking = "lot";
}
export async function createProduct(ctx: ExecContext, raw: unknown, opts: { family?: { familyId: string | null; specs: object } } = {}) {
  const parsed = ProductInput.safeParse(raw);
  if (!parsed.success) throw new ValidationError(Object.fromEntries(parsed.error.issues.map((i) => [i.path.join("."), i.message])));
  if (await ctx.db.product.findFirst({ where: { sku: parsed.data.sku } })) throw new ValidationError({ sku: "El SKU ya existe" });
  if (parsed.data.barcode && await ctx.db.product.findFirst({ where: { barcode: parsed.data.barcode }, select: { id: true } })) {
    throw new ValidationError({ barcode: "El código de barras ya está asignado a otro producto" });
  }
  const cfDefs = await getFieldDefs(ctx.db, "product");
  const cf = validateCustomFields(cfDefs, parsed.data.customFields);
  if (!cf.ok) throw new ValidationError(cf.errors);
  // Campos Usuario/Relación: solo personas y registros de esta empresa
  const cfRefs = await checkFieldReferences(ctx.db, cfDefs, cf.values);
  if (Object.keys(cfRefs).length) throw new ValidationError(cfRefs);
  const { stock: initialStock, ...data } = parsed.data;
  await checkProductRules(ctx, data);
  if (!unitAllowsDecimals(data.unit) && !Number.isInteger(initialStock)) throw new ValidationError({ stock: `En ${findUnit(data.unit)?.name.toLowerCase() ?? data.unit} la existencia va en cantidades enteras` });
  if (initialStock < 0) throw new ValidationError({ stock: "La existencia inicial no puede ser negativa" });
  const withStock = initialStock > 0 && data.kind === "GOODS";
  // Sin almacén no hay dónde dejar la existencia inicial: se avisa en vez de crear el producto sin ella
  const wh = withStock ? await defaultWarehouse(ctx).catch(() => null) : null;
  if (withStock && (!wh || !wh.stockLocationId)) throw new ValidationError({ stock: "No hay un almacén activo donde dejar la existencia inicial. Crea uno en Inventario → Almacenes o deja la existencia en 0." });
  if (withStock) await assertCanAdjustDefault(ctx);
  const adj = wh ? await virtualLocation(ctx, "ADJUSTMENT") : null;
  const op = wh ? await operationType(ctx, wh.id, "INTERNAL") : null;
  // Todo o nada: el producto, su familia y la existencia inicial (un reintento nunca lo duplica)
  const after: ((c: ExecContext) => Promise<void>)[] = [];
  const p = await ctx.db.$transaction(async (t) => {
    const tx = t as unknown as TenantDb;
    const created = await tx.product.create({ data: { ...data, ...(opts.family ?? {}), stock: 0, customFields: cf.values as object, organizationId: ctx.orgId } });
    if (withStock && wh && adj && op) {
      // La existencia inicial entra como ajuste en el almacén principal (trazable)
      const m = await moveInTx({ ...ctx, db: tx }, { operationTypeId: op.id, srcLocationId: adj.id, destLocationId: wh.stockLocationId!, lines: [{ productId: created.id, quantity: initialStock }], origin: "Existencia inicial", sourceType: "adjustment" });
      after.push(m.after);
    }
    return created;
  }, { timeout: 30_000 });
  await emitEvent(ctx, "ProductCreated", "product", p.id, { sku: p.sku });
  for (const f of after) await f(ctx);
  const fresh = await ctx.db.product.findUniqueOrThrow({ where: { id: p.id } });
  if (Number(fresh.minStock) > 0 && Number(fresh.stock) < Number(fresh.minStock) && initialStock <= 0) {
    await emitEvent(ctx, "InventoryBelowMinimum", "product", p.id, { stock: Number(fresh.stock), minStock: Number(fresh.minStock) });
  }
  return fresh;
}

/** Movimiento rápido en el almacén principal (compatibilidad con la pantalla simple). */
export async function moveStock(ctx: ExecContext, productId: string, type: "IN" | "OUT" | "ADJUST", quantity: number, reference?: string) {
  if (!Number.isFinite(quantity) || quantity === 0) throw new ValidationError({ quantity: "Cantidad inválida" });
  await quickMove(ctx, productId, type, quantity, reference);
  const p = await ctx.db.product.findUniqueOrThrow({ where: { id: productId } });
  return Number(p.stock);
}

/**
 * Cambios de ficha que dejarían existencias imposibles de mover o descuadradas: pasar a servicio/kit con
 * existencias o documentos abiertos, quitar o cambiar el seguimiento con unidades en lotes, o pasar a una
 * unidad entera con existencias fraccionadas.
 */
async function assertSafeStockChange(ctx: ExecContext, before: { id: string; kind: string; tracking: string; unit: string }, next: { kind: string; tracking?: string; unit: string }) {
  const held = { productId: before.id, location: { kind: { in: ["INTERNAL", "TRANSIT"] } } };
  if (before.kind === "GOODS" && next.kind !== "GOODS") {
    const [stock, open] = await Promise.all([
      ctx.db.stockQuant.count({ where: { ...held, quantity: { not: 0 } } }),
      ctx.db.transfer.count({ where: { status: { in: ["draft", "waiting", "ready"] }, lines: { some: { productId: before.id } } } }),
    ]);
    if (stock) throw new ValidationError({ kind: "Tiene existencias: sácalas (venta, ajuste o traslado) antes de cambiarlo a servicio o kit" });
    if (open) throw new ValidationError({ kind: `Tiene ${open} ${open === 1 ? "transferencia abierta" : "transferencias abiertas"}: complétalas o cancélalas antes de cambiar el tipo` });
  }
  if (next.tracking !== undefined && next.tracking !== before.tracking && before.tracking !== "none") {
    const locs = await ctx.db.location.findMany({ where: { kind: { in: ["INTERNAL", "TRANSIT"] } }, select: { id: true } });
    const inLots = await ctx.db.lotQuant.count({ where: { productId: before.id, locationId: { in: locs.map((l) => l.id) }, quantity: { gt: 0 } } });
    if (inLots) throw new ValidationError({ tracking: "Hay existencias en lotes o series: despáchalas o ajústalas antes de cambiar el seguimiento" });
  }
  if (next.unit !== before.unit && !unitAllowsDecimals(next.unit)) {
    const quants = await ctx.db.stockQuant.findMany({ where: { ...held, quantity: { not: 0 } }, select: { quantity: true } });
    if (quants.some((q) => !Number.isInteger(Number(q.quantity)))) throw new ValidationError({ unit: `Hay existencias fraccionadas: ajústalas a cantidades enteras antes de pasar a ${findUnit(next.unit)?.name.toLowerCase() ?? next.unit}` });
  }
}

/** Actualiza la ficha del producto y registra los cambios relevantes en el historial. */
export async function updateProduct(ctx: ExecContext, id: string, raw: unknown) {
  const parsed = ProductFields.omit({ stock: true }).transform(fixVat).safeParse(raw);
  if (!parsed.success) throw new ValidationError(Object.fromEntries(parsed.error.issues.map((i) => [i.path.join("."), i.message])));
  const before = await ctx.db.product.findUniqueOrThrow({ where: { id } });
  // Sin tipo de IVA en la petición se conserva el guardado: un exento o excluido no vuelve a cobrar la tarifa por defecto
  if (parsed.data.vatType === undefined && before.vatType !== "TAXED") parsed.data.taxRate = 0;
  if (parsed.data.sku !== before.sku && (await ctx.db.product.findFirst({ where: { sku: parsed.data.sku } }))) throw new ValidationError({ sku: "El SKU ya existe" });
  await checkProductRules(ctx, parsed.data, before.tracking);
  await assertSafeStockChange(ctx, before, parsed.data);
  if (parsed.data.barcode && parsed.data.barcode !== before.barcode && await ctx.db.product.findFirst({
    where: { barcode: parsed.data.barcode, id: { not: id } }, select: { id: true },
  })) throw new ValidationError({ barcode: "El código de barras ya está asignado a otro producto" });
  const cfDefs = await getFieldDefs(ctx.db, "product");
  const cf = validateCustomFields(cfDefs, parsed.data.customFields);
  if (!cf.ok) throw new ValidationError(cf.errors);
  // Campos Usuario/Relación: solo personas y registros de esta empresa
  const cfRefs = await checkFieldReferences(ctx.db, cfDefs, cf.values);
  if (Object.keys(cfRefs).length) throw new ValidationError(cfRefs);
  const after = await ctx.db.product.update({ where: { id }, data: { ...parsed.data, customFields: cf.values as object } });
  const money = (v: unknown) => Number(v).toLocaleString("es-CO", { style: "currency", currency: "COP", maximumFractionDigits: 0 });
  const track: [string, unknown, unknown, (v: unknown) => string][] = [
    ["Precio de venta", before.price, after.price, money], ["Costo", before.cost, after.cost, money],
    ["Stock mínimo", before.minStock, after.minStock, (v) => Number(v).toLocaleString("es-CO")], ["Nombre", before.name, after.name, String],
  ];
  for (const [label, a, b, f] of track) if (String(a) !== String(b)) await addActivity(ctx, "product", id, `${label}: ${f(a)} → ${f(b)}`, "TRACKING");
  await recordPriceChange(ctx, id, before.price, after.price);
  return after;
}

export async function setProductActive(ctx: ExecContext, id: string, active: boolean) {
  if (!active) {
    // Archivado no se puede mover: primero se deja sin existencias, sin documentos abiertos y sin reglas
    const own = (await ctx.db.location.findMany({ where: { kind: { in: ["INTERNAL", "TRANSIT"] } }, select: { id: true } })).map((l) => l.id);
    const [held, open, rules, p] = await Promise.all([
      ctx.db.stockQuant.aggregate({ where: { productId: id, locationId: { in: own } }, _sum: { quantity: true } }),
      ctx.db.transfer.count({ where: { status: { in: ["draft", "waiting", "ready"] }, lines: { some: { productId: id } } } }),
      ctx.db.reorderRule.count({ where: { productId: id } }),
      ctx.db.product.findUniqueOrThrow({ where: { id }, select: { unit: true } }),
    ]);
    const qty = Number(held._sum.quantity ?? 0);
    if (qty > 0) throw new ValidationError({ active: `Tiene ${qty.toLocaleString("es-CO")} ${p.unit} en existencia: ajusta la existencia a 0 (o véndela o trasládala) antes de archivarlo` });
    if (open) throw new ValidationError({ active: `Tiene ${open} ${open === 1 ? "transferencia abierta" : "transferencias abiertas"}: complétalas o cancélalas antes de archivarlo` });
    if (rules) throw new ValidationError({ active: `Tiene ${rules} ${rules === 1 ? "regla" : "reglas"} de reabastecimiento: bórralas en Inventario → Reabastecimiento antes de archivarlo, o se seguirían generando compras` });
  }
  await ctx.db.product.update({ where: { id }, data: { active } });
  await addActivity(ctx, "product", id, active ? "Producto restaurado" : "Producto archivado", "SYSTEM");
}
