import { z } from "zod";
import type { ExecContext } from "@/lib/core/context";
import { emitEvent } from "@/lib/core/events";
import { checkFieldReferences, getFieldDefs, validateCustomFields } from "@/lib/core/custom-fields";
import { ValidationError } from "./crm";
import { assertCanAdjustDefault, quickMove } from "./stock";
import { addActivity } from "@/lib/core/notify";
import { recordPriceChange } from "./pricing";
import { findUnit, unitAllowsDecimals } from "./units";

const optText = (max: number) => z.string().trim().max(max, `Máximo ${max} caracteres`).nullable().optional().transform((v) => (v === undefined ? undefined : v || null));
const optMeasure = z.union([z.literal(""), z.null(), z.coerce.number().min(0, "No puede ser negativo")]).optional().transform((v) => (v === undefined ? undefined : v === "" || v === null ? null : v));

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
});
// Exento y excluido no cobran IVA: la tarifa queda en 0 aunque llegue otra
const fixVat = <T extends { vatType?: string; taxRate: number }>(d: T) => (d.vatType && d.vatType !== "TAXED" ? { ...d, taxRate: 0 } : d);
export const ProductInput = ProductFields.transform(fixVat);

export async function createProduct(ctx: ExecContext, raw: unknown) {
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
  if (!unitAllowsDecimals(data.unit) && !Number.isInteger(initialStock)) throw new ValidationError({ stock: `En ${findUnit(data.unit)?.name.toLowerCase() ?? data.unit} la existencia va en cantidades enteras` });
  if (initialStock > 0 && data.kind === "GOODS") await assertCanAdjustDefault(ctx);
  const p = await ctx.db.product.create({ data: { ...data, stock: 0, customFields: cf.values as object, organizationId: ctx.orgId } });
  await emitEvent(ctx, "ProductCreated", "product", p.id, { sku: p.sku });
  // La existencia inicial entra como ajuste en el almacén principal (trazable)
  if (initialStock > 0 && p.kind === "GOODS" && (await ctx.db.warehouse.count()) > 0) {
    await quickMove(ctx, p.id, "ADJUST", initialStock, "Existencia inicial");
  }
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

/** Actualiza la ficha del producto y registra los cambios relevantes en el historial. */
export async function updateProduct(ctx: ExecContext, id: string, raw: unknown) {
  const parsed = ProductFields.omit({ stock: true }).transform(fixVat).safeParse(raw);
  if (!parsed.success) throw new ValidationError(Object.fromEntries(parsed.error.issues.map((i) => [i.path.join("."), i.message])));
  const before = await ctx.db.product.findUniqueOrThrow({ where: { id } });
  // Sin tipo de IVA en la petición se conserva el guardado: un exento o excluido no vuelve a cobrar la tarifa por defecto
  if (parsed.data.vatType === undefined && before.vatType !== "TAXED") parsed.data.taxRate = 0;
  if (parsed.data.sku !== before.sku && (await ctx.db.product.findFirst({ where: { sku: parsed.data.sku } }))) throw new ValidationError({ sku: "El SKU ya existe" });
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
  await ctx.db.product.update({ where: { id }, data: { active } });
  await addActivity(ctx, "product", id, active ? "Producto restaurado" : "Producto archivado", "SYSTEM");
}
