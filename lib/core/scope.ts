import type { OrgContext } from "./context";

/** Filtro por responsable cuando el rol solo puede ver sus propios registros del módulo. */
export function ownerScope(ctx: OrgContext, module: "sales" | "campaigns") {
  return ctx.restricted(`scope:own:${module}`) ? { ownerId: ctx.user.id } : {};
}

/** ¿Puede ver este registro según el alcance del rol? */
export function canSeeOwned(ctx: OrgContext, module: "sales" | "campaigns", ownerId: string | null | undefined) {
  return !ctx.restricted(`scope:own:${module}`) || ownerId === ctx.user.id;
}

/** Pantallas que usan el selector de clientes: solo quien trabaja en alguna de ellas puede buscar clientes. */
const CUSTOMER_LOOKUP_ACCESS: [module: string, permission: string][] = [
  ["crm", "crm.customers.read"], ["crm", "crm.opportunities.read"], ["sales", "sales.quotes.read"],
  ["pos", "pos.read"], ["helpdesk", "helpdesk.read"],
];

export function canLookupCustomers(ctx: Pick<OrgContext, "hasModule" | "can">) {
  return CUSTOMER_LOOKUP_ACCESS.some(([m, p]) => ctx.hasModule(m) && ctx.can(p));
}
