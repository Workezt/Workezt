"use server";

import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { actionContext } from "@/lib/core/context";
import { createDelivery, createSalesOrder, priceFor } from "@/lib/apps/sales-orders";
import { invoiceFromSalesOrder } from "@/lib/apps/invoicing";
import { safeAction } from "@/lib/ui/action";
import { customFieldsFromForm, getFieldDefs } from "@/lib/core/custom-fields";
import { ValidationError } from "@/lib/apps/crm";
import { json } from "@/lib/core/db";
import type { ActionResult } from "@/components/action-form";

const s = (f: FormData, k: string) => String(f.get(k) ?? "").trim();

export async function saveSalesOrder(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await actionContext("sales.quotes.write", "sales");
    const cf = customFieldsFromForm(await getFieldDefs(ctx.db, "sales_order"), form);
    if (!cf.ok) throw new ValidationError(cf.errors);
    if (s(form, "ownerId") && !(await ctx.db.membership.findFirst({ where: { userId: s(form, "ownerId") } }))) throw new ValidationError({ ownerId: "Vendedor no válido" });
    if (ctx.restricted("scope:own:sales") && s(form, "ownerId") && s(form, "ownerId") !== ctx.user.id) throw new ValidationError({ ownerId: "Solo puedes crear pedidos a tu nombre" });
    const customer = await ctx.db.customer.findUnique({ where: { id: s(form, "customerId") } });
    const pricelistId = s(form, "pricelistId") || customer?.pricelistId || null;
    const raw = JSON.parse(s(form, "lines") || "[]") as { productId: string; description: string; quantity: number; unitPrice: number; taxRate: number }[];
    // Si la línea usa el precio de lista del producto, se aplica la lista de precios del cliente
    const lines = await Promise.all(raw.map(async (l) => {
      if (!l.productId) return l;
      const p = await ctx.db.product.findUnique({ where: { id: l.productId } });
      const listPrice = p && Number(l.unitPrice) === Number(p.price) ? await priceFor(ctx, pricelistId, l.productId, l.quantity) : l.unitPrice;
      return { ...l, unitPrice: listPrice };
    }));
    const so = await createSalesOrder(ctx, {
      customerId: s(form, "customerId"), lines, warehouseId: s(form, "warehouseId") || undefined, pricelistId,
      paymentTermId: s(form, "paymentTermId") || null, commitmentAt: s(form, "commitmentAt") || null,
      taxExempt: s(form, "taxMode") === "exempt", customFields: cf.values, ownerId: s(form, "ownerId") || null,
      teamId: s(form, "teamId") || null, paymentMethod: s(form, "paymentMethod") || null, channel: s(form, "channel") || null,
      campaignId: s(form, "campaignId") || null,
    });
    redirect(`/sales/orders/${so.id}`);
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

export async function savePricelist(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await actionContext("sales.quotes.write", "sales");
    if (s(form, "op") === "item") {
      const pl = await ctx.db.pricelist.findUniqueOrThrow({ where: { id: s(form, "pricelistId") } });
      const fixed = s(form, "fixedPrice"), disc = s(form, "discountPct");
      if (!fixed && !disc) return { error: "Indica precio fijo o descuento" };
      await ctx.db.pricelist.update({ where: { id: pl.id }, data: { items: { create: {
        productId: s(form, "productId") || null, category: s(form, "category") || null, minQty: Number(s(form, "minQty") || 0),
        fixedPrice: fixed ? Number(fixed) : null, discountPct: disc ? Number(disc) : null,
      } } } });
    } else {
      if (!s(form, "name")) return { error: "Nombre obligatorio" };
      await ctx.db.pricelist.create({ data: { organizationId: ctx.orgId, name: s(form, "name"), currency: s(form, "currency") || ctx.org.currency } });
    }
    revalidatePath("/sales/pricelists");
    return { ok: "Guardado" };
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
    if (ownerId && !(await ctx.db.membership.findFirst({ where: { userId: ownerId } }))) throw new ValidationError({ ownerId: "Vendedor no válido" });
    const teamId = s(form, "teamId");
    if (teamId && !(await ctx.db.salesTeam.findUnique({ where: { id: teamId }, select: { id: true } }))) throw new ValidationError({ teamId: "Equipo no encontrado" });
    const campaignId = s(form, "campaignId");
    if (campaignId && !(await ctx.db.campaign.findUnique({ where: { id: campaignId }, select: { id: true } }))) throw new ValidationError({ campaignId: "Campaña no encontrada" });
    await ctx.db.salesOrder.update({ where: { id }, data: {
      customFields: json({ ...(so.customFields as object), ...cf.values }), ...(form.has("ownerId") ? { ownerId: ownerId || null } : {}),
      ...(form.has("teamId") ? { teamId: teamId || null } : {}), ...(form.has("paymentMethod") ? { paymentMethod: s(form, "paymentMethod").slice(0, 60) || null } : {}),
      ...(form.has("channel") ? { channel: s(form, "channel").slice(0, 60) || null } : {}),
      ...(form.has("campaignId") ? { campaignId: campaignId || null } : {}),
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
    const { produceForOrder } = await import("@/lib/apps/order-production");
    const r = await produceForOrder(ctx, id);
    revalidatePath(`/sales/orders/${id}`);
    const parts = [r.created.length ? `Creadas: ${r.created.join(", ")}.` : "", r.skipped.length ? `Sin lista de materiales (compra o crea la LdM): ${r.skipped.join(", ")}.` : ""];
    return r.created.length ? { ok: parts.join(" ").trim() } : { error: parts.join(" ").trim() };
  });
}
