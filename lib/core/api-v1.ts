import type { TenantDb } from "./db";
import { ENTITIES, plain } from "./entities";
import { hasPermission, isRestricted, type Restriction } from "./permissions";
import { apiError, type ApiContext } from "./api-auth";
import { opportunityScope, createCustomer, customerScope, invoiceScope } from "@/lib/apps/crm";
import { createProduct } from "@/lib/apps/inventory";

/**
 * Recursos de la API REST v1. Cada recurso reutiliza la entidad registrada (app, permisos, carga)
 * y declara cómo listarse. Toda consulta pasa por tenantDb: nunca sale información de otra organización.
 */
type Resource = {
  entity: string;
  /** Delegado de Prisma en tenantDb */
  model: keyof TenantDb;
  /** Campos de búsqueda para ?q= */
  search?: string[];
  /** Alta por API (opcional) */
  create?: (ctx: ApiContext, body: unknown) => Promise<{ id: string }>;
  /** Campos que se ocultan cuando el rol/llave tiene "Ocultar costos" */
  costFields?: string[];
  /** Campos que solo ve quien tiene este permiso (además de no tener "Ocultar costos") */
  guardedFields?: { permission: string; fields: string[] };
  /** Campos que la API nunca entrega (datos personales que en la app solo ve el titular) */
  hiddenFields?: string[];
};

/** Enlaces secretos de clientes (portal, cotización en línea, ticket): son credenciales, nunca salen por la API. */
const SECRET_FIELDS = ["portalToken", "publicToken", "accessToken"];

export const RESOURCES: Record<string, Resource> = {
  customers: { entity: "customer", model: "customer", search: ["name", "taxId", "email"], create: (ctx, b) => createCustomer(ctx, b) },
  contacts: { entity: "contact", model: "contact", search: ["name", "email"] },
  opportunities: { entity: "opportunity", model: "opportunity", search: ["title"] },
  quotes: { entity: "quote", model: "quote", search: ["number"] },
  "sales-orders": { entity: "sales_order", model: "salesOrder", search: ["number"] },
  invoices: { entity: "invoice", model: "invoice", search: ["number"] },
  products: { entity: "product", model: "product", search: ["sku", "name"], create: (ctx, b) => createProduct(ctx, b), costFields: ["cost"] },
  suppliers: { entity: "supplier", model: "supplier", search: ["name", "taxId"] },
  "purchase-orders": { entity: "purchase_order", model: "purchaseOrder", search: ["number"] },
  employees: {
    entity: "employee", model: "employee", search: ["name", "email"],
    // Pago y datos bancarios solo con permiso de nómina (como en la ficha)
    guardedFields: { permission: "hr.payroll.read", fields: ["salaryAmount", "salaryPeriod", "bonusAmount", "contractValue", "bankName", "bankAccountNumber", "bankAccountType", "taxId", "payWindows", "transportAllowance", "paymentFrequency", "paysOwnSocialSecurity"] },
    hiddenFields: ["privateEmail", "privatePhone", "privateAddress", "birthDate", "emergencyContact", "emergencyPhone", "emergencyRelation", "hrNotes"],
  },
  bills: { entity: "bill", model: "bill", search: ["number"] },
};

export function resourceFor(ctx: ApiContext, name: string, mode: "read" | "write") {
  const res = RESOURCES[name];
  const def = res && ENTITIES[res.entity];
  if (!res || !def) return { error: apiError(404, `Recurso desconocido: ${name}`) };
  if (!ctx.modules.has(def.module)) return { error: apiError(404, "Recurso no disponible para esta organización") };
  const perm = mode === "read" ? def.readPermission : def.writePermission;
  if (!hasPermission(ctx.permissions, perm)) return { error: apiError(403, `Permiso requerido: ${perm}`) };
  // Las facturas de proveedor son costos: una llave sin costos no las ve (como en la app)
  if (name === "bills" && isRestricted(ctx.permissions, "deny:costs")) return { error: apiError(403, "Esta llave no tiene acceso a costos") };
  return { res, def };
}

/** Quita columnas internas y, si aplica, los costos. */
export function shape(ctx: ApiContext, res: Resource, row: unknown) {
  const r = plain(row) as Record<string, unknown>;
  delete r.organizationId;
  if (res.costFields && isRestricted(ctx.permissions, "deny:costs")) for (const f of res.costFields) delete r[f];
  const g = res.guardedFields;
  if (g && (!hasPermission(ctx.permissions, g.permission) || isRestricted(ctx.permissions, "deny:costs"))) for (const f of g.fields) delete r[f];
  for (const f of res.hiddenFields ?? []) delete r[f];
  stripSecrets(r);
  return r;
}

/** Quita los enlaces secretos del registro y de los relacionados que trae (cliente, líneas…). */
function stripSecrets(v: unknown, depth = 0) {
  if (!v || typeof v !== "object" || depth > 3) return;
  if (Array.isArray(v)) { for (const x of v) stripSecrets(x, depth + 1); return; }
  const o = v as Record<string, unknown>;
  for (const f of SECRET_FIELDS) delete o[f];
  delete o.organizationId;
  for (const x of Object.values(o)) stripSecrets(x, depth + 1);
}

/** Tablas sin fecha de creación: su propio orden. */
const ORDER_BY: Record<string, Record<string, "asc" | "desc">> = { invoice: { issuedAt: "desc" }, bill: { issuedAt: "desc" }, contact: { name: "asc" } };

type Delegate = { findMany: (a: object) => Promise<unknown[]>; count: (a: object) => Promise<number> };

/**
 * Vendedor limitado (scope:own:sales): cotizaciones y pedidos suyos; clientes a su nombre o sin responsable;
 * facturas de esos clientes o de sus pedidos (misma regla que en la app).
 */
export async function resourceScope(ctx: ApiContext, res: Resource): Promise<Record<string, unknown>> {
  if (!isRestricted(ctx.permissions, "scope:own:sales")) return {};
  const me = ctx.actorId ?? "__no_actor__";
  if (["quote", "sales_order"].includes(res.entity)) return { ownerId: me };
  const scoped = { ...ctx, restricted: (k: Restriction) => isRestricted(ctx.permissions, k), user: { id: me, name: "", email: "", isPlatformAdmin: false } };
  if (res.entity === "customer") return customerScope(scoped);
  if (res.entity === "invoice") return invoiceScope(scoped);
  if (res.entity === "opportunity") return opportunityScope(scoped);
  if (res.entity === "contact") return { customer: customerScope(scoped) };
  return {};
}

export async function canReadResourceRow(ctx: ApiContext, res: Resource, row: Record<string, unknown>) {
  const scope = await resourceScope(ctx, res);
  if (!Object.keys(scope).length) return true;
  if ("ownerId" in scope && Object.keys(scope).length === 1) return row.ownerId === scope.ownerId;
  const delegate = ctx.db[res.model] as unknown as { findFirst: (a: object) => Promise<unknown> };
  return !!(await delegate.findFirst({ where: { AND: [{ id: row.id }, scope] }, select: { id: true } }));
}

export function positiveInteger(value: string | null, fallback: number, maximum: number) {
  const n = Number(value);
  return Number.isSafeInteger(n) && n > 0 ? Math.min(n, maximum) : fallback;
}

export async function listResource(ctx: ApiContext, res: Resource, url: URL) {
  const limit = positiveInteger(url.searchParams.get("limit"), 25, 100);
  const page = positiveInteger(url.searchParams.get("page"), 1, 1_000_000);
  const q = url.searchParams.get("q")?.trim();
  // Alcance y búsqueda se combinan con AND: los dos pueden ser un OR y uno no debe pisar al otro
  const scope = await resourceScope(ctx, res);
  const search = q && res.search?.length ? { OR: res.search.map((f) => ({ [f]: { contains: q, mode: "insensitive" } })) } : null;
  const where = search ? { AND: [scope, search] } : scope;
  const delegate = ctx.db[res.model] as unknown as Delegate;
  const [rows, total] = await Promise.all([
    delegate.findMany({ where, orderBy: [ORDER_BY[res.entity] ?? { createdAt: "desc" }, { id: "desc" }], take: limit, skip: (page - 1) * limit }),
    delegate.count({ where }),
  ]);
  return { data: rows.map((r) => shape(ctx, res, r)), page, limit, total, hasMore: page * limit < total };
}
