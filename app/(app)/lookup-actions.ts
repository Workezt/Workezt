"use server";

import { actionContext } from "@/lib/core/context";
import { createCustomer } from "@/lib/apps/crm";
import { canLookupCustomers } from "@/lib/core/scope";

/** Búsqueda de registros para los selectores con autocompletar (máx. 12 resultados). */
export type LookupItem = { id: string; name: string; hint?: string };

export async function lookupCustomers(q: string): Promise<LookupItem[]> {
  const ctx = await actionContext();
  if (!canLookupCustomers(ctx)) throw new Error("Permiso requerido: crm.customers.read");
  const t = String(q ?? "").trim().slice(0, 100);
  const rows = await ctx.db.customer.findMany({
    where: {
      status: { not: "ARCHIVED" },
      // Vendedor limitado a lo suyo: sus clientes y los que no tienen responsable
      ...(ctx.restricted("scope:own:sales") ? { AND: [{ OR: [{ ownerId: ctx.user.id }, { ownerId: null }] }] } : {}),
      ...(t ? { OR: [{ name: { contains: t, mode: "insensitive" as const } }, { taxId: { contains: t } }, { phone: { contains: t } }, { email: { contains: t, mode: "insensitive" as const } }] } : {}),
    },
    orderBy: t ? { name: "asc" } : { updatedAt: "desc" }, take: 12, select: { id: true, name: true, city: true, taxId: true, phone: true },
  });
  return rows.map((r) => ({ id: r.id, name: r.name, hint: [r.taxId && `NIT ${r.taxId}`, r.city, r.phone].filter(Boolean).join(" · ") || undefined }));
}

/** "Crear «nombre»" directamente desde el selector. */
export async function quickCreateCustomer(name: string): Promise<LookupItem> {
  const ctx = await actionContext("crm.customers.write", "crm");
  const c = await createCustomer(ctx, { name });
  return { id: c.id, name: c.name };
}
