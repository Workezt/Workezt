"use server";

import { revalidatePath } from "next/cache";
import { actionContext } from "@/lib/core/context";
import { archivePaymentTerm, savePaymentTerm } from "@/lib/apps/payment-terms";
import { audit } from "@/lib/core/notify";
import { canSeeCustomer } from "@/lib/apps/crm";
import { safeAction } from "@/lib/ui/action";
import type { ActionResult } from "@/components/action-form";
import type { PayLine } from "@/lib/ui/payment-plan";

const s = (f: FormData, k: string) => String(f.get(k) ?? "").trim();

function parseLines(raw: string): PayLine[] {
  try {
    const v = JSON.parse(raw);
    return Array.isArray(v) ? v : [];
  } catch {
    return [];
  }
}

/** Crea o edita un escenario de pago (general o de un cliente). */
export async function savePaymentTermAction(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    // Condiciones de pago (crédito, anticipos): las define quien administra Ventas
    const ctx = await actionContext("sales.settings", "sales");
    const customerId = s(form, "customerId") || null;
    const t = await savePaymentTerm(ctx, {
      id: s(form, "id") || undefined, name: s(form, "name"), lines: parseLines(s(form, "lines")), customerId,
      description: s(form, "description"), isDefault: form.get("isDefault") === "on", makeCustomerDefault: form.get("makeCustomerDefault") === "on",
    });
    await audit(ctx, "PaymentTermSaved", "payment_term", t.id, { name: t.name, customerId });
    revalidatePath("/sales/payment-terms");
    if (customerId) revalidatePath(`/crm/customers/${customerId}`);
    return { ok: `Escenario «${t.name}» guardado.` };
  });
}

export async function archivePaymentTermAction(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await actionContext("sales.settings", "sales");
    const t = await archivePaymentTerm(ctx, s(form, "id"));
    await audit(ctx, "PaymentTermArchived", "payment_term", t.id, { name: t.name });
    revalidatePath("/sales/payment-terms");
    if (t.customerId) revalidatePath(`/crm/customers/${t.customerId}`);
    return { ok: `Escenario «${t.name}» archivado.` };
  });
}

/** Deja un escenario como el de siempre para un cliente. */
export async function setCustomerTermAction(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await actionContext("sales.quotes.write", "sales");
    const customerId = s(form, "customerId");
    const termId = s(form, "termId") || null;
    // El vendedor limitado a lo suyo solo cambia la condición de sus clientes
    const customer = await ctx.db.customer.findUnique({ where: { id: customerId }, select: { id: true, ownerId: true } });
    if (!customer || !canSeeCustomer(ctx, customer)) return { error: "Cliente no encontrado" };
    if (termId && !(await ctx.db.paymentTerm.findFirst({ where: { id: termId, active: true, OR: [{ customerId: null }, { customerId }] }, select: { id: true } }))) return { error: "Escenario no disponible para este cliente" };
    await ctx.db.customer.update({ where: { id: customerId }, data: { paymentTermId: termId } });
    revalidatePath(`/crm/customers/${customerId}`);
    return { ok: "Condición de pago del cliente actualizada." };
  });
}

/** Para el editor de cotizaciones: el escenario habitual del cliente elegido. */
export async function customerDefaultTerm(customerId: string): Promise<string | null> {
  const ctx = await actionContext("sales.quotes.read", "sales");
  if (!customerId) return null;
  return (await ctx.db.customer.findUnique({ where: { id: customerId }, select: { paymentTermId: true } }))?.paymentTermId ?? null;
}
