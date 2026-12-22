"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { actionContext, type OrgContext } from "@/lib/core/context";
import { safeAction } from "@/lib/ui/action";
import { crmOwnId, ValidationError } from "@/lib/apps/crm";
import { parseLotText } from "@/lib/apps/lots";
import { creditCustomerReturn, creditPurchaseReturn, orderVisible, registerCustomerReturn, registerPurchaseReturn } from "@/lib/apps/returns";
import { money } from "@/lib/ui/format";
import type { ActionResult } from "@/components/action-form";

const s = (f: FormData, k: string) => String(f.get(k) ?? "").trim();
const qty = (v: string) => Number(v.replace(",", "."));

async function assertOrderVisible(ctx: OrgContext, soId: string) {
  if (!(await orderVisible(ctx, soId))) throw new ValidationError({ salesOrderId: "Pedido no encontrado" });
}

/** Cantidades y lotes del formulario: qty:<línea> y lots:<línea> ("L1:2, L2:1"; series una por línea). */
async function readLines(ctx: OrgContext, form: FormData, productOf: Map<string, string | null>) {
  const ids = [...form.keys()].filter((k) => k.startsWith("qty:")).map((k) => k.slice(4));
  const products = new Map((await ctx.db.product.findMany({ where: { id: { in: [...productOf.values()].filter((x): x is string => !!x) } }, select: { id: true, tracking: true } })).map((p) => [p.id, p.tracking]));
  return ids.flatMap((lineId) => {
    const raw = s(form, `qty:${lineId}`);
    if (!raw || qty(raw) === 0) return [];
    const quantity = qty(raw);
    const tracking = products.get(productOf.get(lineId) ?? "") ?? "none";
    const text = s(form, `lots:${lineId}`);
    return [{ lineId, quantity, lots: text && tracking !== "none" ? parseLotText(text, tracking, quantity) : undefined }];
  });
}

export async function customerReturnAction(_: ActionResult, form: FormData): Promise<ActionResult> {
  let id = "";
  const r = await safeAction(async () => {
    const ctx = await actionContext("inventory.write", "inventory");
    const soId = s(form, "salesOrderId");
    await assertOrderVisible(ctx, soId);
    const lines = await ctx.db.salesOrderLine.findMany({ where: { salesOrderId: soId }, select: { id: true, productId: true } });
    // La nota crédito la emite quien puede facturar; si no, queda pendiente para Facturación
    const canCredit = ctx.hasModule("invoicing") && ctx.can("invoicing.write");
    const ret = await registerCustomerReturn(ctx, {
      salesOrderId: soId, invoiceId: s(form, "invoiceId") || null, lines: await readLines(ctx, form, new Map(lines.map((l) => [l.id, l.productId]))),
      warehouseId: s(form, "warehouseId") || null, condition: s(form, "condition") === "damaged" ? "damaged" : "good", reason: s(form, "reason"),
      creditNote: canCredit && form.get("creditNote") === "on", nonconformity: ctx.hasModule("quality") && form.get("nonconformity") === "on", token: s(form, "token") || null,
    });
    id = ret.id;
    revalidatePath("/inventory", "layout");
    revalidatePath("/sales", "layout");
    revalidatePath("/invoicing", "layout");
  });
  if (r?.error || !id) return r;
  redirect(`/inventory/returns/${id}`);
}

export async function purchaseReturnAction(_: ActionResult, form: FormData): Promise<ActionResult> {
  let id = "";
  const r = await safeAction(async () => {
    const ctx = await actionContext("purchasing.write", "purchasing");
    if (!ctx.hasModule("inventory")) throw new ValidationError({ module: "La app de inventario no está activa" });
    const poId = s(form, "purchaseOrderId");
    const lines = await ctx.db.purchaseOrderLine.findMany({ where: { purchaseOrderId: poId, order: { organizationId: ctx.orgId } }, select: { id: true, productId: true } });
    const resolution = s(form, "resolution") === "replacement" ? "replacement" : "credit";
    // La nota del proveedor es un documento de compra con valores: no la registra quien no ve costos
    const canCredit = ctx.hasModule("invoicing") && ctx.can("invoicing.write") && !ctx.restricted("deny:costs") && !crmOwnId(ctx);
    const ref = s(form, "supplierRef");
    const ret = await registerPurchaseReturn(ctx, {
      purchaseOrderId: poId, billId: s(form, "billId") || null, lines: await readLines(ctx, form, new Map(lines.map((l) => [l.id, l.productId]))),
      warehouseId: s(form, "warehouseId") || null, reason: s(form, "reason"), resolution,
      credit: canCredit && resolution === "credit" && ref ? { supplierRef: ref, date: s(form, "creditDate") || null } : null, token: s(form, "token") || null,
    });
    id = ret.id;
    revalidatePath("/inventory", "layout");
    revalidatePath("/purchasing", "layout");
    revalidatePath("/invoicing", "layout");
  });
  if (r?.error || !id) return r;
  redirect(`/inventory/returns/${id}`);
}

/** Reintenta (o registra después) la nota crédito de una devolución. */
export async function returnCreditAction(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await actionContext("invoicing.write", "invoicing");
    const ret = await ctx.db.stockReturn.findUnique({ where: { id: s(form, "returnId") } });
    if (!ret) throw new ValidationError({ returnId: "Devolución no encontrada" });
    if (ret.kind === "CUSTOMER") {
      await assertOrderVisible(ctx, ret.salesOrderId ?? "");
      const r = await creditCustomerReturn(ctx, ret.id);
      revalidatePath("/inventory", "layout"); revalidatePath("/invoicing", "layout"); revalidatePath("/sales", "layout");
      if (r.error) return { error: `No se emitió la nota crédito: ${r.error}` };
      return { ok: r.notes.length ? `Nota${r.notes.length > 1 ? "s" : ""} crédito ${r.notes.map((n) => `${n.number} por ${money(n.total)}`).join(", ")}` : "Lo devuelto no estaba facturado: no lleva nota crédito" };
    }
    if (ctx.restricted("deny:costs") || crmOwnId(ctx)) throw new ValidationError({ returnId: "Devolución no encontrada" });
    const r = await creditPurchaseReturn(ctx, ret.id, { supplierRef: s(form, "supplierRef"), date: s(form, "creditDate") || null, billId: s(form, "billId") || null });
    revalidatePath("/inventory", "layout"); revalidatePath("/invoicing", "layout"); revalidatePath("/purchasing", "layout");
    if (r.error) return { error: `No se registró la nota crédito: ${r.error}` };
    return { ok: `Nota crédito ${r.note!.number} por ${money(r.note!.total)}${r.note!.inFavor > 0 ? ` · saldo a favor ${money(r.note!.inFavor)}` : ""}` };
  });
}
