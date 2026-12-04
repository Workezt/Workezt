"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { actionContext } from "@/lib/core/context";
import { getFieldDefs, customFieldsFromForm } from "@/lib/core/custom-fields";
import { createProduct, moveStock } from "@/lib/apps/inventory";
import { registerPayment } from "@/lib/apps/finance";
import { createNonconformity } from "@/lib/apps/quality";
import { ValidationError } from "@/lib/apps/crm";
import { safeAction } from "@/lib/ui/action";
import { addActivity } from "@/lib/core/notify";
import type { ActionResult } from "@/components/action-form";

export async function saveProduct(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await actionContext("products.write", "products");
    const cf = customFieldsFromForm(await getFieldDefs(ctx.db, "product"), form);
    if (!cf.ok) throw new ValidationError(cf.errors);
    const f = Object.fromEntries(["sku", "name", "category", "unit", "price", "cost", "stock", "minStock", "kind", "invoicePolicy", "taxRate", "defaultSupplierId"].map((k) => [k, form.get(k) || undefined]));
    await createProduct(ctx, { ...f, customFields: cf.values });
    revalidatePath("/products");
    return { ok: "Producto creado" };
  });
}

export async function stockMovement(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await actionContext("inventory.write", "inventory");
    const after = await moveStock(ctx, String(form.get("productId")), String(form.get("type")) as "IN" | "OUT" | "ADJUST", Number(form.get("quantity")), String(form.get("reference") ?? "") || undefined);
    revalidatePath("/inventory");
    return { ok: `Movimiento registrado. Existencia: ${after}` };
  });
}

export async function savePayment(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await actionContext("invoicing.write", "invoicing");
    await registerPayment(ctx, String(form.get("invoiceId")), Number(form.get("amount")));
    revalidatePath("/invoicing");
    return { ok: "Pago registrado" };
  });
}

export async function saveNonconformity(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await actionContext("quality.write", "quality");
    await createNonconformity(ctx, {
      title: String(form.get("title") ?? ""), description: String(form.get("description") ?? "") || undefined,
      supplierId: String(form.get("supplierId") ?? "") || null, productId: String(form.get("productId") ?? "") || null,
      severity: String(form.get("severity") ?? "MEDIUM"),
    });
    revalidatePath("/quality");
    return { ok: "No conformidad registrada" };
  });
}

/** Crea o edita un proveedor. El NIT no se puede repetir; al crear se abre su ficha. */
export async function saveSupplier(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await actionContext("purchasing.write", "purchasing");
    const v = (k: string) => String(form.get(k) ?? "").trim();
    const name = v("name");
    if (name.length < 2) throw new ValidationError({ name: "Escribe el nombre del proveedor" });
    const email = v("email");
    if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new ValidationError({ email: "El correo no es válido" });
    const taxId = v("taxId").replace(/\s+/g, "");
    const id = v("id");
    if (taxId) {
      // Mismo NIT aunque se escriba con o sin puntos, guiones o dígito de verificación separado
      const key = (x: string) => x.replace(/[^0-9a-z]/gi, "").toLowerCase();
      const others = await ctx.db.supplier.findMany({ where: { taxId: { not: null }, ...(id ? { id: { not: id } } : {}) }, select: { name: true, taxId: true } });
      const dup = others.find((o) => key(o.taxId!) === key(taxId));
      if (dup) throw new ValidationError({ taxId: `Ya existe un proveedor con ese NIT: ${dup.name}` });
    }
    const cf = customFieldsFromForm(await getFieldDefs(ctx.db, "supplier"), form);
    if (!cf.ok) throw new ValidationError(cf.errors);
    const paymentTermId = form.has("paymentTermId") ? v("paymentTermId") || null : undefined;
    const data = { name, taxId: taxId || null, email: email || null, phone: form.has("phone") ? v("phone") || null : undefined, paymentTermId, customFields: cf.values as object };
    if (id) {
      await ctx.db.supplier.update({ where: { id }, data });
      await addActivity(ctx, "supplier", id, "Datos del proveedor actualizados", "TRACKING");
      revalidatePath(`/purchasing/suppliers/${id}`);
      return { ok: "Proveedor guardado" };
    }
    const sup = await ctx.db.supplier.create({ data: { organizationId: ctx.orgId, ...data } });
    revalidatePath("/purchasing/suppliers");
    redirect(`/purchasing/suppliers/${sup.id}`);
  });
}
