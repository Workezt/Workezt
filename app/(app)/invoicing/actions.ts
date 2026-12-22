"use server";

import { revalidatePath } from "next/cache";
import { actionContext } from "@/lib/core/context";
import { applySupplierCredit, CREDIT_NOTE_CODES, creditNote, registerCustomerPayment, registerPayment, reversePayment, supplierCreditNote, voidBill } from "@/lib/apps/invoicing";
import { safeAction } from "@/lib/ui/action";
import { canSeeCustomer, crmOwnId, invoiceScope, paymentScope, ValidationError, visibleInvoice } from "@/lib/apps/crm";
import { money } from "@/lib/ui/format";
import type { ActionResult } from "@/components/action-form";

const s = (f: FormData, k: string) => String(f.get(k) ?? "").trim();

export async function payAction(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await actionContext("invoicing.write", "invoicing");
    // Vendedor limitado: solo cobra facturas de sus clientes; los pagos a proveedores no son suyos
    if (crmOwnId(ctx)) {
      if (s(form, "billId")) throw new ValidationError({ billId: "Factura de proveedor no encontrada" });
      await visibleInvoice(ctx, s(form, "invoiceId"));
    }
    // Un rol sin costos de compra no ve ni paga facturas de proveedor
    if (s(form, "billId") && ctx.restricted("deny:costs")) throw new ValidationError({ billId: "Factura de proveedor no encontrada" });
    const r = await registerPayment(ctx, {
      invoiceId: s(form, "invoiceId") || undefined, billId: s(form, "billId") || undefined, amount: Number(s(form, "amount")),
      journalId: s(form, "journalId") || undefined, date: s(form, "date") || undefined, reference: s(form, "reference") || undefined, strict: true,
    });
    revalidatePath("/invoicing", "layout");
    return { ok: `Pago ${r.payment.number} registrado. Saldo pendiente: ${money(r.balance)}` };
  });
}

/** Un cobro que cubre varias facturas del cliente (de la más antigua a la más nueva). */
export async function customerPaymentAction(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await actionContext("invoicing.write", "invoicing");
    let invoiceIds = form.getAll("invoiceIds").map(String).filter(Boolean);
    // Vendedor limitado: el cobro solo se aplica a las facturas de ese cliente que puede ver
    if (crmOwnId(ctx)) {
      const customer = await ctx.db.customer.findUnique({ where: { id: s(form, "customerId") }, select: { ownerId: true } });
      if (!customer || !canSeeCustomer(ctx, customer) || invoiceIds.length) {
        const visible = (await ctx.db.invoice.findMany({ where: { AND: [{ customerId: s(form, "customerId") }, await invoiceScope(ctx)] }, select: { id: true } })).map((i) => i.id);
        if (!visible.length || invoiceIds.some((id) => !visible.includes(id))) throw new ValidationError({ customerId: "Cliente no encontrado" });
        if (!invoiceIds.length) invoiceIds = visible;
      }
    }
    const r = await registerCustomerPayment(ctx, {
      customerId: s(form, "customerId"), amount: Number(s(form, "amount")), journalId: s(form, "journalId") || undefined,
      date: s(form, "date") || undefined, reference: s(form, "reference") || undefined, invoiceIds,
    });
    revalidatePath("/invoicing", "layout");
    return { ok: `Cobro aplicado a ${r.length} factura${r.length === 1 ? "" : "s"}: ${r.map((a) => `${a.number} ${money(a.amount)}`).join(", ")}` };
  });
}

export async function reversePaymentAction(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await actionContext("invoicing.write", "invoicing");
    if (crmOwnId(ctx) && !(await ctx.db.payment.findFirst({ where: { AND: [{ id: s(form, "paymentId") }, await paymentScope(ctx)] }, select: { id: true } }))) throw new ValidationError({ paymentId: "Pago no encontrado" });
    if (ctx.restricted("deny:costs") && (await ctx.db.payment.findUnique({ where: { id: s(form, "paymentId") }, select: { billId: true } }))?.billId) throw new ValidationError({ paymentId: "Pago no encontrado" });
    const r = await reversePayment(ctx, s(form, "paymentId"), s(form, "reason"));
    revalidatePath("/invoicing", "layout");
    return { ok: `Pago ${r.number} reversado: el saldo volvió a la factura` };
  });
}

export async function creditNoteAction(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await actionContext("invoicing.write", "invoicing");
    await visibleInvoice(ctx, s(form, "invoiceId"));
    const code = s(form, "correctionCode");
    if (!CREDIT_NOTE_CODES[code]) throw new ValidationError({ correctionCode: "Elige el concepto de la nota crédito (devolución, anulación, descuento…)" });
    if (s(form, "reason").length < 3) throw new ValidationError({ reason: "Escribe el motivo de la nota crédito" });
    // Devolución por cantidades: qty:<id de línea de la factura> = cantidad devuelta
    const lines = code === "1" ? [...form.entries()].filter(([k, v]) => k.startsWith("qty:") && String(v).trim() && Number(v) > 0).map(([k, v]) => ({ invoiceLineId: k.slice(4), quantity: Number(v) })) : [];
    const amount = !lines.length && s(form, "amount") ? Number(s(form, "amount")) : undefined;
    const nc = await creditNote(ctx, s(form, "invoiceId"), amount, s(form, "reason"), { correctionCode: code, lines });
    revalidatePath("/invoicing", "layout");
    revalidatePath("/sales", "layout");
    return { ok: `Nota crédito ${nc.number} emitida por ${money(nc.total)}` };
  });
}

/** Anular una factura de proveedor (sin pagos, con su motivo): reversa el asiento y libera lo facturado en la orden. */
export async function voidBillAction(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await actionContext("invoicing.write", "invoicing");
    if (crmOwnId(ctx) || ctx.restricted("deny:costs")) throw new ValidationError({ billId: "Factura de proveedor no encontrada" });
    const r = await voidBill(ctx, s(form, "billId"), s(form, "reason"));
    revalidatePath("/invoicing", "layout");
    revalidatePath("/purchasing", "layout");
    return { ok: `Factura ${r.number} anulada${r.reversed ? " y su asiento reversado" : ""}. La orden de compra quedó otra vez por facturar.` };
  });
}

/**
 * Nota crédito del proveedor sin devolución de mercancía (descuento, rebaja, error de precio) o por el total.
 * Para lo que vuelve físicamente al proveedor se usa «Registrar devolución» (mueve el inventario).
 */
export async function supplierCreditAction(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await actionContext("invoicing.write", "invoicing");
    if (crmOwnId(ctx) || ctx.restricted("deny:costs")) throw new ValidationError({ billId: "Factura de proveedor no encontrada" });
    const all = s(form, "mode") === "total";
    const amount = all ? undefined : Number(s(form, "amount").replace(",", "."));
    if (!all && !(amount! > 0)) throw new ValidationError({ amount: "Escribe el valor de la nota crédito (con IVA)" });
    const nc = await supplierCreditNote(ctx, s(form, "billId"), { supplierRef: s(form, "supplierRef"), date: s(form, "date") || null, reason: s(form, "reason"), amount });
    revalidatePath("/invoicing", "layout");
    revalidatePath("/purchasing", "layout");
    return { ok: `Nota crédito ${nc.number} por ${money(Math.abs(Number(nc.total)))} registrada${nc.inFavor > 0 ? ` · saldo a favor del proveedor ${money(nc.inFavor)}` : ""}` };
  });
}

/** Aplica el saldo a favor de una nota crédito de proveedor a otra factura suya por pagar. */
export async function applySupplierCreditAction(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await actionContext("invoicing.write", "invoicing");
    if (crmOwnId(ctx) || ctx.restricted("deny:costs")) throw new ValidationError({ billId: "Factura de proveedor no encontrada" });
    const raw = s(form, "amount").replace(",", ".");
    const r = await applySupplierCredit(ctx, s(form, "creditBillId"), s(form, "billId"), raw ? Number(raw) : undefined);
    revalidatePath("/invoicing", "layout");
    return { ok: `Saldo a favor aplicado: ${money(r.amount)}. La factura queda debiendo ${money(r.balance)}${r.available > 0 ? `; quedan ${money(r.available)} a favor` : ""}.` };
  });
}

const JOURNAL_TYPES = ["BANK", "CASH", "GENERAL"];

export async function saveConfig(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await actionContext("invoicing.write", "invoicing");
    const kind = s(form, "kind");
    const name = s(form, "name").slice(0, 80);
    if (name.length < 2) return { error: "Escribe un nombre" };
    if (kind === "tax") {
      const rate = Number(s(form, "rate"));
      const scope = s(form, "scope");
      if (!Number.isFinite(rate) || rate < 0 || rate > 100) return { error: "La tasa debe estar entre 0 y 100" };
      if (!["SALE", "PURCHASE"].includes(scope)) return { error: "Elige si el impuesto es de venta o de compra" };
      if (await ctx.db.tax.findFirst({ where: { name: { equals: name, mode: "insensitive" }, scope } })) return { error: `Ya existe el impuesto ${name}` };
      await ctx.db.tax.create({ data: { organizationId: ctx.orgId, name, rate, scope } });
    } else if (kind === "term") {
      const lines = s(form, "lines").split(",").map((p) => p.trim()).filter(Boolean).map((p) => { const [percent, days] = p.split("@").map(Number); return { percent, days }; });
      if (!lines.length || lines.some((l) => !Number.isFinite(l.percent) || !Number.isFinite(l.days) || l.percent <= 0 || l.days < 0)) return { error: "Formato de cuotas: 30@0, 70@60" };
      if (Math.round(lines.reduce((x, l) => x + l.percent, 0)) !== 100) return { error: "Los porcentajes deben sumar 100" };
      await ctx.db.paymentTerm.create({ data: { organizationId: ctx.orgId, name, lines: lines.map((l) => ({ percent: l.percent, trigger: "invoice", days: Math.round(l.days) })) } });
    } else if (kind === "journal") {
      const code = s(form, "code").toUpperCase().slice(0, 5);
      const type = s(form, "type");
      if (!code) return { error: "Escribe el código del diario" };
      if (!JOURNAL_TYPES.includes(type)) return { error: "Tipo de diario inválido" };
      if (await ctx.db.journal.findFirst({ where: { code } })) return { error: `Ya existe un diario con el código ${code}` };
      await ctx.db.journal.create({ data: { organizationId: ctx.orgId, code, name, type } });
    } else {
      return { error: "Nada que guardar" };
    }
    revalidatePath("/invoicing/config");
    return { ok: "Guardado" };
  });
}
