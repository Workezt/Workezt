"use server";

import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { actionContext } from "@/lib/core/context";
import { getFieldDefs, customFieldsFromForm } from "@/lib/core/custom-fields";
import { checkOwnAssignment, contactInput, createCustomer, updateCustomer, createOpportunity, canSeeCustomer, setCustomerArchived, ValidationError, visibleCustomer } from "@/lib/apps/crm";
import { safeAction } from "@/lib/ui/action";
import { CUSTOMER_EXTRAS, legalFromForm, partnerExtras } from "@/lib/apps/partner-legal";
import { storeProfile } from "@/lib/apps/tax/fiscal";
import type { TenantDb } from "@/lib/core/db";
import type { ActionResult } from "@/components/action-form";

function customerPayload(form: FormData, cf: Record<string, unknown>) {
  return {
    name: form.get("name"), taxId: form.get("taxId"), email: form.get("email"), phone: form.get("phone"),
    city: form.get("city"), ownerId: form.get("ownerId"), customFields: cf,
    pricelistId: form.get("pricelistId") ?? undefined, paymentTermId: form.get("paymentTermId") ?? undefined,
    creditLimit: form.get("creditLimit") ?? undefined,
    tags: form.has("tags") ? String(form.get("tags") ?? "") : undefined,
    // Autorización de datos: solo si el formulario la mostró (una casilla desmarcada no se envía)
    ...(form.has("dataConsentField") ? { dataConsent: form.get("dataConsent") === "on", dataConsentChannel: String(form.get("dataConsentChannel") ?? "") } : {}),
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
    // Datos legales (RUT): nombre, NIT y contacto de la ficha salen de ahí; se validan antes de guardar nada
    const legal = await legalFromForm(ctx, form);
    const before = id ? await visibleCustomer(ctx, id) : null;
    const payload = {
      ...customerPayload(form, cf.values), name: legal.name, taxId: legal.taxId ?? "", email: legal.email ?? "", phone: legal.phone ?? "", city: legal.city ?? "",
      ...partnerExtras(form, CUSTOMER_EXTRAS),
      // La dirección de entrega es la fiscal mientras no tenga una propia
      ...(!before?.address || before.address === legal.address ? { address: legal.address ?? "" } : {}),
    };
    // Vendedor limitado a lo suyo: solo edita sus clientes (o los sin responsable) y los deja a su nombre o sin asignar
    checkOwnAssignment(ctx, String(payload.ownerId ?? "") || null, true);
    // El cliente y sus datos del RUT se guardan juntos: si uno falla no queda nada a medias
    const profile = legal.profile;
    const withProfile = profile ? (tx: TenantDb, customerId: string) => storeProfile(ctx, "customer", customerId, profile, tx) : undefined;
    const c = id
      ? await updateCustomer(ctx, id, payload, withProfile)
      : await createCustomer(ctx, payload, Object.values(contact).some(Boolean) ? contactInput(contact) : undefined, withProfile);
    redirect(`/crm/customers/${c.id}`);
  });
}

export async function saveOpportunity(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await actionContext("crm.opportunities.write", "crm");
    checkOwnAssignment(ctx, String(form.get("ownerId") ?? "") || ctx.user.id);
    if (form.get("customerId")) await visibleCustomer(ctx, String(form.get("customerId")));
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
    const customer = await ctx.db.customer.findUnique({ where: { id: customerId }, select: { id: true, ownerId: true } });
    if (!customer || !canSeeCustomer(ctx, customer)) return { error: "El cliente no está disponible." };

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

/** Archivar o restaurar el cliente (no se archiva con documentos abiertos). */
export async function archiveCustomerAction(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await actionContext("crm.customers.write", "crm");
    const id = String(form.get("id") ?? "");
    await visibleCustomer(ctx, id);
    const archive = form.get("archive") === "1";
    await setCustomerArchived(ctx, id, archive);
    revalidatePath(`/crm/customers/${id}`);
    revalidatePath("/crm/customers");
    return { ok: archive ? "Cliente archivado" : "Cliente restaurado" };
  });
}
