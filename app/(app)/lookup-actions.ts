"use server";

import { actionContext } from "@/lib/core/context";
import { createCustomer } from "@/lib/apps/crm";
import { canRelate } from "@/lib/apps/custom-chain";
import { canLookupCustomers, ownerScope } from "@/lib/core/scope";
import { date, num } from "@/lib/ui/format";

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

/** Pedidos, órdenes de producción, lotes, productos y clientes para los campos de relación del Builder. */
export async function lookupRelated(target: string, q: string, productId?: string): Promise<LookupItem[]> {
  const ctx = await actionContext();
  if (target === "customer" && canLookupCustomers(ctx)) return lookupCustomers(q);
  if (!canRelate(ctx, target)) return [];
  const t = String(q ?? "").trim().slice(0, 100);
  const like = { contains: t, mode: "insensitive" as const };
  // Quien llena registros del Builder elige clientes y productos aunque no entre a esas apps, igual que con la lista completa
  if ((target === "customer" || target === "product") && !ctx.permissions.some((p) => p === "*" || p.startsWith("custom.")) && !ctx.can("products.read")) return [];
  if (target === "customer") return ctx.db.customer.findMany({ where: t ? { name: like } : {}, orderBy: { name: "asc" }, take: 12, select: { id: true, name: true } });
  if (target === "product") {
    const rows = await ctx.db.product.findMany({ where: t ? { OR: [{ name: like }, { sku: like }] } : {}, orderBy: { name: "asc" }, take: 12, select: { id: true, name: true, sku: true } });
    return rows.map((p) => ({ id: p.id, name: `${p.sku} · ${p.name}` }));
  }
  if (target === "sales_order") {
    const rows = await ctx.db.salesOrder.findMany({
      where: { ...ownerScope(ctx, "sales"), status: { not: "canceled" }, ...(t ? { OR: [{ number: like }, { customer: { name: like } }, { customerPoRef: like }] } : {}) },
      orderBy: { createdAt: "desc" }, take: 12, select: { id: true, number: true, createdAt: true, customer: { select: { name: true } } },
    });
    return rows.map((o) => ({ id: o.id, name: `${o.number} · ${o.customer.name}`, hint: date(o.createdAt) }));
  }
  if (target === "production") {
    const found = t ? await ctx.db.product.findMany({ where: { OR: [{ name: like }, { sku: like }] }, select: { id: true }, take: 50 }) : [];
    const rows = await ctx.db.productionOrder.findMany({
      where: { status: { not: "canceled" }, ...(t ? { OR: [{ number: like }, { origin: like }, { productId: { in: found.map((p) => p.id) } }] } : {}) },
      orderBy: { createdAt: "desc" }, take: 12, select: { id: true, number: true, origin: true, productId: true },
    });
    const names = new Map((await ctx.db.product.findMany({ where: { id: { in: rows.map((r) => r.productId) } }, select: { id: true, name: true } })).map((p) => [p.id, p.name]));
    return rows.map((r) => ({ id: r.id, name: r.number, hint: [names.get(r.productId), r.origin].filter(Boolean).join(" · ") }));
  }
  if (target === "lot") {
    const rows = await ctx.db.stockLot.findMany({
      where: { ...(productId ? { productId: String(productId) } : {}), ...(t ? { OR: [{ name: like }, { product: { name: like } }] } : {}) },
      orderBy: { createdAt: "desc" }, take: 60, include: { product: { select: { name: true, unit: true } }, quants: { select: { quantity: true, locationId: true } } },
    });
    const own = new Set((await ctx.db.location.findMany({ where: { kind: "INTERNAL" }, select: { id: true } })).map((l) => l.id));
    const stock = (r: (typeof rows)[number]) => r.quants.filter((x) => own.has(x.locationId)).reduce((s, x) => s + Number(x.quantity), 0);
    // Primero lo que hay en inventario, y de eso lo que vence antes
    return rows.map((r) => ({ r, qty: stock(r) }))
      .sort((a, b) => Number(b.qty > 0) - Number(a.qty > 0) || (a.r.expiresAt?.getTime() ?? Infinity) - (b.r.expiresAt?.getTime() ?? Infinity)).slice(0, 12)
      .map(({ r, qty }) => ({ id: r.id, name: r.name, hint: [productId ? null : r.product.name, qty > 0 ? `Hay ${num(qty)} ${r.product.unit}` : "Sin existencia", r.expiresAt ? `vence ${date(r.expiresAt)}` : null].filter(Boolean).join(" · ") }));
  }
  return [];
}
