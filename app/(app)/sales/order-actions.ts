"use server";

import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { actionContext } from "@/lib/core/context";
import { createDelivery, placeOrder } from "@/lib/apps/sales-orders";
import { invoiceFromSalesOrder } from "@/lib/apps/invoicing";
import { safeAction } from "@/lib/ui/action";
import { customFieldsFromForm, getFieldDefs } from "@/lib/core/custom-fields";
import { canSeeCustomer, ValidationError } from "@/lib/apps/crm";
import { json } from "@/lib/core/db";
import { saveSalesSettings } from "@/lib/apps/sales-controls";
import { audit } from "@/lib/core/notify";
import type { ActionResult } from "@/components/action-form";

const s = (f: FormData, k: string) => String(f.get(k) ?? "").trim();

export async function saveSalesOrder(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await actionContext("sales.quotes.write", "sales");
    const cf = customFieldsFromForm(await getFieldDefs(ctx.db, "sales_order"), form);
    if (!cf.ok) throw new ValidationError(cf.errors);
    // El vendedor debe tener acceso vigente a la empresa
    if (s(form, "ownerId") && !(await ctx.db.membership.findFirst({ where: { userId: s(form, "ownerId"), status: "ACTIVE" } }))) throw new ValidationError({ ownerId: "Vendedor no válido" });
    if (ctx.restricted("scope:own:sales") && s(form, "ownerId") && s(form, "ownerId") !== ctx.user.id) throw new ValidationError({ ownerId: "Solo puedes crear pedidos a tu nombre" });
    const customer = await ctx.db.customer.findUnique({ where: { id: s(form, "customerId") } });
    if (!customer || !canSeeCustomer(ctx, customer)) throw new ValidationError({ customerId: "Cliente no encontrado" });
    let raw: unknown;
    try { raw = JSON.parse(s(form, "lines") || "[]"); } catch { raw = null; }
    if (!Array.isArray(raw)) throw new ValidationError({ lines: "Líneas inválidas" });
    // Precio, IVA, descuentos y totales se calculan en el servidor (createSalesOrder); lo del navegador es solo la propuesta
    const lines = (raw as Record<string, unknown>[]).map((l) => ({
      kind: "PRODUCT", productId: typeof l.productId === "string" && l.productId ? l.productId : null, description: String(l.description ?? ""),
      quantity: Number(l.quantity), unitPrice: l.unitPrice === undefined || l.unitPrice === "" ? null : Number(l.unitPrice),
      discountPct: Number(l.discountPct ?? 0), taxRate: l.taxRate === undefined ? undefined : Number(l.taxRate),
    }));
    const r = await placeOrder(ctx, {
      customerId: customer.id, lines, warehouseId: s(form, "warehouseId") || undefined, pricelistId: s(form, "pricelistId") || null,
      paymentTermId: s(form, "paymentTermId") || null, commitmentAt: s(form, "commitmentAt") || null,
      taxExempt: s(form, "taxMode") === "exempt", customFields: cf.values, ownerId: s(form, "ownerId") || null,
      teamId: s(form, "teamId") || null, paymentMethod: s(form, "paymentMethod") || null, channel: s(form, "channel") || null,
      campaignId: s(form, "campaignId") || null, customerPoRef: s(form, "customerPoRef") || null, deliveryPlace: s(form, "deliveryPlace") || null,
      deliveryTime: s(form, "deliveryTime") || null, globalDiscountPct: s(form, "globalDiscountPct") ? Number(s(form, "globalDiscountPct")) : 0,
      commissionPct: ctx.can("sales.settings") && s(form, "commissionPct") ? Number(s(form, "commissionPct").replace(",", ".")) : null, clientKey: s(form, "clientKey") || null,
    });
    redirect(`/sales/orders/${r.so.id}`);
  });
}

export async function soAction(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const id = s(form, "id");
    const scoped = await actionContext("sales.quotes.read", "sales");
    const own = await scoped.db.salesOrder.findUnique({ where: { id }, select: { ownerId: true } });
    if (!own || (scoped.restricted("scope:own:sales") && own.ownerId !== scoped.user.id)) return { error: "Pedido no encontrado" };
    if (s(form, "op") === "invoice") {
      const ctx = await actionContext("invoicing.write", "invoicing");
      const inv = await invoiceFromSalesOrder(ctx, id);
      revalidatePath(`/sales/orders/${id}`);
      return { ok: `Factura ${inv.number} emitida` };
    }
    const ctx = await actionContext("sales.quotes.write", "sales");
    const t = await createDelivery(ctx, id);
    revalidatePath(`/sales/orders/${id}`);
    return { ok: t ? `Entrega ${t.number} lista` : "No hay nada pendiente por entregar" };
  });
}

const dayOrNull = (v: string) => {
  if (!v) return null;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(v)) throw new ValidationError({ valid: "Fecha inválida" });
  return v;
};

export async function savePricelist(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await actionContext("sales.settings", "sales");
    const op = s(form, "op");
    if (op === "item") {
      const pl = await ctx.db.pricelist.findUnique({ where: { id: s(form, "pricelistId") } });
      if (!pl) return { error: "Lista de precios no encontrada" };
      const fixed = s(form, "fixedPrice"), disc = s(form, "discountPct"), minQty = Number(s(form, "minQty") || 0);
      if (!fixed && !disc) return { error: "Indica precio fijo o descuento" };
      if (fixed && disc) return { error: "Usa precio fijo o descuento, no los dos" };
      if (fixed && !(Number(fixed) >= 0)) return { error: "El precio fijo no puede ser negativo" };
      if (disc && !(Number(disc) >= 0 && Number(disc) <= 100)) return { error: "El descuento va de 0 a 100 %" };
      if (!(minQty >= 0)) return { error: "La cantidad mínima no puede ser negativa" };
      if (s(form, "productId") && !(await ctx.db.product.findUnique({ where: { id: s(form, "productId") }, select: { id: true } }))) return { error: "Producto no encontrado" };
      await ctx.db.pricelist.update({ where: { id: pl.id }, data: { items: { create: {
        productId: s(form, "productId") || null, category: s(form, "productId") ? null : s(form, "category") || null, minQty,
        fixedPrice: fixed ? Number(fixed) : null, discountPct: disc ? Number(disc) : null,
      } } } });
    } else if (op === "delete-item") {
      // La regla se borra solo si es de una lista de esta empresa
      const pl = await ctx.db.pricelist.findUnique({ where: { id: s(form, "pricelistId") }, select: { id: true } });
      if (!pl) return { error: "Lista de precios no encontrada" };
      await ctx.db.pricelist.update({ where: { id: pl.id }, data: { items: { deleteMany: { id: s(form, "itemId") } } } });
    } else if (op === "list") {
      const pl = await ctx.db.pricelist.findUnique({ where: { id: s(form, "pricelistId") } });
      if (!pl) return { error: "Lista de precios no encontrada" };
      const from = dayOrNull(s(form, "validFrom")), to = dayOrNull(s(form, "validTo"));
      if (from && to && from > to) return { error: "La vigencia termina antes de empezar" };
      const isDefault = form.get("isDefault") === "on";
      await ctx.db.pricelist.update({ where: { id: pl.id }, data: {
        // Vigencia por días de Bogotá: desde el inicio del primer día hasta el final del último
        validFrom: from ? new Date(`${from}T00:00:00.000-05:00`) : null, validTo: to ? new Date(`${to}T23:59:59.999-05:00`) : null, isDefault,
      } });
      // Una sola lista por defecto
      if (isDefault) await ctx.db.pricelist.updateMany({ where: { id: { not: pl.id }, isDefault: true }, data: { isDefault: false } });
    } else {
      if (!s(form, "name")) return { error: "Nombre obligatorio" };
      await ctx.db.pricelist.create({ data: { organizationId: ctx.orgId, name: s(form, "name"), currency: s(form, "currency") || ctx.org.currency } });
    }
    revalidatePath("/sales/pricelists");
    return { ok: "Guardado" };
  });
}

/** Descuento máximo que un vendedor puede dar sin aprobación. */
export async function saveSalesControls(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await actionContext("sales.settings", "sales");
    const r = await saveSalesSettings(ctx, { maxDiscountPct: Number(s(form, "maxDiscountPct").replace(",", ".")) });
    await audit(ctx, "SalesSettingsSaved", "organization", ctx.orgId, r);
    revalidatePath("/sales/settings");
    return { ok: `Descuento máximo sin aprobación: ${r.maxDiscountPct} %` };
  });
}

/** Edita los campos personalizados (Studio) de un pedido ya creado. */
export async function saveSalesOrderFields(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await actionContext("sales.quotes.write", "sales");
    const id = s(form, "id");
    const so = await ctx.db.salesOrder.findUnique({ where: { id } });
    if (!so || (ctx.restricted("scope:own:sales") && so.ownerId !== ctx.user.id)) throw new ValidationError({ id: "Pedido no encontrado" });
    if (ctx.restricted("scope:own:sales") && s(form, "ownerId") && s(form, "ownerId") !== ctx.user.id) throw new ValidationError({ ownerId: "No puedes reasignar el pedido" });
    const cf = customFieldsFromForm(await getFieldDefs(ctx.db, "sales_order"), form);
    if (!cf.ok) throw new ValidationError(cf.errors);
    const ownerId = s(form, "ownerId");
    if (ownerId && !(await ctx.db.membership.findFirst({ where: { userId: ownerId, status: "ACTIVE" } }))) throw new ValidationError({ ownerId: "Vendedor no válido" });
    const teamId = s(form, "teamId");
    if (teamId && !(await ctx.db.salesTeam.findUnique({ where: { id: teamId }, select: { id: true } }))) throw new ValidationError({ teamId: "Equipo no encontrado" });
    const campaignId = s(form, "campaignId");
    // La comisión la fija quien administra Ventas (no el propio vendedor)
    const commissionPct = s(form, "commissionPct") === "" ? null : Number(s(form, "commissionPct").replace(",", "."));
    if (commissionPct !== null && !(commissionPct >= 0 && commissionPct <= 100)) throw new ValidationError({ commissionPct: "La comisión va de 0 a 100 %" });
    if (campaignId && !(await ctx.db.campaign.findUnique({ where: { id: campaignId }, select: { id: true } }))) throw new ValidationError({ campaignId: "Campaña no encontrada" });
    await ctx.db.salesOrder.update({ where: { id }, data: {
      customFields: json({ ...(so.customFields as object), ...cf.values }), ...(form.has("ownerId") ? { ownerId: ownerId || null } : {}),
      ...(form.has("teamId") ? { teamId: teamId || null } : {}), ...(form.has("paymentMethod") ? { paymentMethod: s(form, "paymentMethod").slice(0, 60) || null } : {}),
      ...(form.has("channel") ? { channel: s(form, "channel").slice(0, 60) || null } : {}),
      ...(form.has("campaignId") ? { campaignId: campaignId || null } : {}),
      ...(form.has("customerPoRef") ? { customerPoRef: s(form, "customerPoRef").slice(0, 60) || null } : {}),
      ...(form.has("deliveryPlace") ? { deliveryPlace: s(form, "deliveryPlace").slice(0, 200) || null } : {}),
      ...(form.has("deliveryTime") ? { deliveryTime: s(form, "deliveryTime").slice(0, 120) || null } : {}),
      ...(form.has("commissionPct") && ctx.can("sales.settings") ? { commissionPct } : {}),
    } });
    revalidatePath(`/sales/orders/${id}`);
    return { ok: "Datos guardados" };
  });
}

/** Pedido → producción: crea órdenes de producción ligadas al pedido para lo que falta y la planta fabrica. */
export async function produceShortagesAction(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await actionContext("manufacturing.write", "manufacturing");
    const id = String(form.get("id") ?? "");
    const so = await ctx.db.salesOrder.findUnique({ where: { id }, select: { ownerId: true } });
    if (!so || (ctx.restricted("scope:own:sales") && so.ownerId !== ctx.user.id)) return { error: "Pedido no encontrado" };
    const { produceForOrder } = await import("@/lib/apps/order-production");
    const r = await produceForOrder(ctx, id);
    revalidatePath(`/sales/orders/${id}`);
    const parts = [r.created.length ? `Creadas: ${r.created.join(", ")}.` : "", r.skipped.length ? `Sin lista de materiales (compra o crea la LdM): ${r.skipped.join(", ")}.` : ""];
    return r.created.length ? { ok: parts.join(" ").trim() } : { error: parts.join(" ").trim() };
  });
}
