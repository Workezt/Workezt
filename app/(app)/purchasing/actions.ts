"use server";

import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { actionContext } from "@/lib/core/context";
import { getFieldDefs, customFieldsFromForm } from "@/lib/core/custom-fields";
import { cancelPurchaseOrder, closePurchaseOrder, createPurchaseOrder, createReceipt, createRequisition, returnToSupplier, rfqFromRequisition, updatePurchaseOrder, updateRequisition } from "@/lib/apps/purchasing";
import { billFromPurchaseOrder } from "@/lib/apps/invoicing";
import { ValidationError } from "@/lib/apps/crm";
import { safeAction } from "@/lib/ui/action";
import type { ActionResult } from "@/components/action-form";

const s = (f: FormData, k: string) => String(f.get(k) ?? "").trim();
const lines = (f: FormData) => JSON.parse(s(f, "lines") || "[]") as Record<string, unknown>[];

export async function saveRequisition(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await actionContext("purchasing.requisitions.write", "purchasing");
    const cf = customFieldsFromForm(await getFieldDefs(ctx.db, "requisition"), form);
    if (!cf.ok) throw new ValidationError(cf.errors);
    const id = s(form, "id");
    const data = {
      area: s(form, "area"), neededBy: s(form, "neededBy") || undefined, suggestedSupplier: s(form, "suggestedSupplier"),
      warehouseId: s(form, "warehouseId") || undefined, notes: s(form, "notes"), lines: lines(form), customFields: cf.values,
    };
    if (id) await updateRequisition(ctx, id, data);
    redirect(`/purchasing/requisitions/${id || (await createRequisition(ctx, data)).id}`);
  });
}

export async function requisitionToRfq(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await actionContext("purchasing.write", "purchasing");
    const po = await rfqFromRequisition(ctx, s(form, "id"), s(form, "supplierId"));
    redirect(`/purchasing/orders/${po.id}`);
  });
}

export async function savePurchaseOrder(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await actionContext("purchasing.write", "purchasing");
    const cf = customFieldsFromForm(await getFieldDefs(ctx.db, "purchase_order"), form);
    if (!cf.ok) throw new ValidationError(cf.errors);
    const id = s(form, "id");
    const data = {
      supplierId: s(form, "supplierId"), warehouseId: s(form, "warehouseId"), expectedAt: s(form, "expectedAt") || null,
      paymentTermId: s(form, "paymentTermId") || null, currency: s(form, "currency") || "COP", exchangeRate: s(form, "exchangeRate").replace(",", ".") || null,
      deliveryAddress: s(form, "deliveryAddress"), terms: s(form, "terms"),
      notes: s(form, "notes"), lines: lines(form), customFields: cf.values,
    };
    if (id) await updatePurchaseOrder(ctx, id, data);
    redirect(`/purchasing/orders/${id || (await createPurchaseOrder(ctx, data)).id}`);
  });
}

export async function poAction(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const id = s(form, "id");
    if (s(form, "op") === "bill") {
      const ctx = await actionContext("invoicing.write", "invoicing");
      // Un rol sin costos no registra facturas de proveedor (no ve precios), igual que en Impuestos
      if (ctx.restricted("deny:costs")) throw new ValidationError({ supplierRef: "Tu rol no ve costos de compra: pide a otra persona que registre la factura" });
      const num = (k: string) => { const v = s(form, k).replace(",", "."); return v === "" ? undefined : Number(v); };
      const billLines = form.getAll("lineId").map(String).filter(Boolean).map((lineId) => ({ lineId, quantity: num(`qty:${lineId}`) ?? 0, unitPrice: num(`price:${lineId}`) }));
      const b = await billFromPurchaseOrder(ctx, id, s(form, "supplierRef") || undefined, { supplierInvoiceDate: s(form, "supplierInvoiceDate") || null, lines: billLines.length ? billLines : undefined });
      revalidatePath(`/purchasing/orders/${id}`);
      // Se abre la factura: ahí se ven las retenciones y, si el proveedor no factura, el aviso del documento soporte
      redirect(`/invoicing/bills/${b.id}`);
    }
    const ctx = await actionContext("purchasing.write", "purchasing");
    if (s(form, "op") === "cancel") {
      await cancelPurchaseOrder(ctx, id, s(form, "reason"));
      revalidatePath(`/purchasing/orders/${id}`);
      return { ok: "Orden cancelada" };
    }
    if (s(form, "op") === "close") {
      const r = await closePurchaseOrder(ctx, id, s(form, "reason"));
      revalidatePath(`/purchasing/orders/${id}`);
      return { ok: r === "canceled" ? "Orden cancelada" : "Orden cerrada por lo recibido" };
    }
    if (s(form, "op") === "return") {
      const qty = Object.fromEntries([...form.keys()].filter((k) => k.startsWith("qty:")).map((k) => [k.slice(4), Number(s(form, k) || 0)]));
      const r = await returnToSupplier(ctx, id, qty, s(form, "reason"));
      revalidatePath(`/purchasing/orders/${id}`);
      return { ok: `Devolución ${r.number} registrada.${r.overbilled ? " Ya estaba facturada: pide la nota crédito al proveedor." : " La orden queda pendiente por esa cantidad."}` };
    }
    const t = await createReceipt(ctx, id);
    revalidatePath(`/purchasing/orders/${id}`);
    return { ok: t ? `Recepción ${t.number} lista` : "No hay cantidades pendientes por recibir" };
  });
}
