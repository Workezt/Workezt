"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { actionContext } from "@/lib/core/context";
import { getFieldDefs, customFieldsFromForm } from "@/lib/core/custom-fields";
import { createProduct, moveStock } from "@/lib/apps/inventory";
import { registerPayment } from "@/lib/apps/finance";
import { createNonconformity } from "@/lib/apps/quality";
import { checkSupplierTaxId } from "@/lib/apps/partners";
import { ValidationError, visibleInvoice } from "@/lib/apps/crm";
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
    await visibleInvoice(ctx, String(form.get("invoiceId") ?? ""));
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
    revalidatePath("/quality", "layout");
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
    const id = v("id");
    // Dígito de verificación (DIAN) y mismo NIT aunque se escriba con o sin puntos, guion o DV
    const taxId = await checkSupplierTaxId(ctx, v("taxId"), id || undefined);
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

/** Archiva o restaura un proveedor. No se archiva con compras abiertas (por confirmar o por recibir). */
export async function setSupplierActive(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await actionContext("purchasing.write", "purchasing");
    const id = String(form.get("id") ?? ""), active = form.get("active") === "1";
    const s = await ctx.db.supplier.findUniqueOrThrow({ where: { id }, select: { name: true } });
    if (!active) {
      const open = await ctx.db.purchaseOrder.count({ where: { supplierId: id, status: { notIn: ["received", "done", "canceled"] } } });
      if (open) return { error: `${s.name} tiene ${open === 1 ? "1 compra abierta" : `${open} compras abiertas`}: ciérralas o cancélalas antes de archivarlo` };
    }
    await ctx.db.supplier.update({ where: { id }, data: { active } });
    await addActivity(ctx, "supplier", id, active ? "Proveedor restaurado" : "Proveedor archivado", "TRACKING");
    revalidatePath(`/purchasing/suppliers/${id}`);
    revalidatePath("/purchasing/suppliers");
    return { ok: active ? "Proveedor restaurado" : "Proveedor archivado" };
  });
}
