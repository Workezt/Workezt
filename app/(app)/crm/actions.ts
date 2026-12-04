"use server";

import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { actionContext } from "@/lib/core/context";
import { getFieldDefs, customFieldsFromForm } from "@/lib/core/custom-fields";
import { contactInput, createCustomer, updateCustomer, createOpportunity, ValidationError } from "@/lib/apps/crm";
import { safeAction } from "@/lib/ui/action";
import type { ActionResult } from "@/components/action-form";

function customerPayload(form: FormData, cf: Record<string, unknown>) {
  return {
    name: form.get("name"), taxId: form.get("taxId"), email: form.get("email"), phone: form.get("phone"),
    city: form.get("city"), ownerId: form.get("ownerId"), customFields: cf,
    pricelistId: form.get("pricelistId") ?? undefined, paymentTermId: form.get("paymentTermId") ?? undefined,
    creditLimit: form.get("creditLimit") ?? undefined,
    tags: form.has("tags") ? String(form.get("tags") ?? "") : undefined,
  };
}

function contactPayload(form: FormData) {
  return {
    name: String(form.get("contactName") ?? "").trim(),
    position: String(form.get("contactPosition") ?? "").trim(),
    email: String(form.get("contactEmail") ?? "").trim(),
    phone: String(form.get("contactPhone") ?? "").trim(),
  };
}

export async function saveCustomer(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await actionContext("crm.customers.write", "crm");
    const cf = customFieldsFromForm(await getFieldDefs(ctx.db, "customer"), form);
    if (!cf.ok) throw new ValidationError(cf.errors);
    const id = String(form.get("id") ?? "");
    const contact = contactPayload(form);
    const payload = customerPayload(form, cf.values);
    const c = id
      ? await updateCustomer(ctx, id, payload)
      : await createCustomer(ctx, payload, Object.values(contact).some(Boolean) ? contactInput(contact) : undefined);
    redirect(`/crm/customers/${c.id}`);
  });
}

export async function saveOpportunity(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await actionContext("crm.opportunities.write", "crm");
    await createOpportunity(ctx, { title: form.get("title"), customerId: form.get("customerId"), amount: form.get("amount"), ownerId: form.get("ownerId") });
    revalidatePath("/crm/opportunities");
    return { ok: "Oportunidad creada" };
  });
}


export async function saveCustomerContact(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await actionContext("crm.customers.write", "crm");
    const customerId = String(form.get("customerId") ?? "");
    const id = String(form.get("contactId") ?? "");
    const data = contactInput(contactPayload(form));
    const customer = await ctx.db.customer.findUnique({ where: { id: customerId }, select: { id: true } });
    if (!customer) return { error: "El cliente no está disponible." };

    if (id) {
      const result = await ctx.db.contact.updateMany({ where: { id, customerId }, data });
      if (!result.count) return { error: "El contacto no está disponible para este cliente." };
    } else {
      await ctx.db.contact.create({ data: { ...data, customerId, organizationId: ctx.orgId } });
    }
    revalidatePath(`/crm/customers/${customerId}`);
    return { ok: id ? "Contacto actualizado." : "Contacto agregado." };
  });
}
