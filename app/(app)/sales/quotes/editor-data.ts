import type { OrgContext } from "@/lib/core/context";
import { availabilityFor } from "@/lib/apps/availability";
import { PAYMENT_METHODS, SALES_CHANNELS } from "@/lib/apps/sales-extras";
import { salesSettings } from "@/lib/apps/sales-controls";
import type { DeliveryOpt, EditorLine, StockHint, TemplateOpt } from "./quote-editor";

/** Opciones del editor de cotizaciones: equipos, métodos de pago, envíos y plantillas. */
export async function editorOptions(ctx: OrgContext) {
  const [teams, methods, templates, settings] = await Promise.all([
    ctx.db.salesTeam.findMany({ where: { active: true }, orderBy: { name: "asc" }, select: { id: true, name: true } }),
    ctx.db.deliveryMethod.findMany({ where: { active: true }, orderBy: { name: "asc" } }),
    ctx.db.quoteTemplate.findMany({ where: { active: true }, orderBy: { name: "asc" } }),
    salesSettings(ctx.orgId),
  ]);
  return {
    teams, maxDiscountPct: settings.maxDiscountPct, canSetCommission: ctx.can("sales.settings"),
    paymentMethods: PAYMENT_METHODS,
    channels: SALES_CHANNELS,
    deliveryMethods: methods.map((m): DeliveryOpt => ({ id: m.id, name: m.name, price: Number(m.price), taxRate: Number(m.taxRate), freeOver: m.freeOver === null ? null : Number(m.freeOver) })),
    templates: templates.map((t): TemplateOpt => ({ id: t.id, name: t.name, validityDays: t.validityDays, terms: t.terms, lines: (t.lines as EditorLine[]) ?? [] })),
  };
}

/** Disponible y por llegar de los productos almacenables, para avisar al cotizar si no alcanza (vacío sin módulo de inventario). */
export async function editorStock(ctx: OrgContext, products: { id: string; kind: string }[]): Promise<Record<string, StockHint>> {
  if (!ctx.hasModule("inventory")) return {};
  const goods = products.filter((p) => p.kind === "GOODS").map((p) => p.id);
  if (!goods.length) return {};
  const avail = await availabilityFor(ctx, { productIds: goods });
  return Object.fromEntries(goods.map((id) => {
    const a = avail.get(id);
    return [id, { available: a?.available ?? 0, incoming: a?.incoming ?? 0, nextArrival: a?.nextArrival ? a.nextArrival.toISOString() : null }];
  }));
}

/** IVA que tomará la línea: el de la ficha del producto (exento o excluido = 0 %). */
export const productTax = (p: { vatType: string; taxRate: unknown }) => (p.vatType !== "TAXED" ? 0 : Number(p.taxRate));
