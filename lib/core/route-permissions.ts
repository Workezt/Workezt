import type { OrgContext } from "./context";

/**
 * Qué se necesita para abrir cada ruta: app activa + permiso.
 * Se evalúa en orden: la regla más específica primero.
 */
const RULES: { prefix: string; module?: string; permission?: string }[] = [
  { prefix: "/dashboard", permission: "dashboard.read" },
  { prefix: "/tasks", permission: "tasks.read" },
  { prefix: "/approvals", permission: "approvals.read" },
  { prefix: "/sales/quotes/new", module: "sales", permission: "sales.quotes.write" },
  { prefix: "/sales/orders/new", module: "sales", permission: "sales.quotes.write" },
  { prefix: "/sales/pricelists", module: "sales", permission: "sales.quotes.write" },
  { prefix: "/sales", module: "sales", permission: "sales.quotes.read" },
  { prefix: "/campaigns", module: "campaigns", permission: "campaigns.read" },
  { prefix: "/crm/customers/new", module: "crm", permission: "crm.customers.write" },
  { prefix: "/crm/opportunities", module: "crm", permission: "crm.opportunities.read" },
  { prefix: "/crm/leads", module: "crm", permission: "crm.opportunities.read" },
  { prefix: "/crm/activities", module: "crm", permission: "crm.opportunities.read" },
  { prefix: "/crm/analysis", module: "crm", permission: "crm.opportunities.read" },
  { prefix: "/crm/settings", module: "crm", permission: "crm.opportunities.write" },
  { prefix: "/crm", module: "crm", permission: "crm.customers.read" },
  { prefix: "/products/new", module: "products", permission: "products.write" },
  { prefix: "/products", module: "products", permission: "products.read" },
  { prefix: "/inventory/transfers/new", module: "inventory", permission: "inventory.write" },
  { prefix: "/inventory/counts", module: "inventory", permission: "inventory.write" },
  { prefix: "/inventory", module: "inventory", permission: "inventory.read" },
  { prefix: "/purchasing/requisitions/new", module: "purchasing", permission: "purchasing.requisitions.write" },
  { prefix: "/purchasing/requisitions", module: "purchasing", permission: "purchasing.requisitions.read" },
  { prefix: "/purchasing/orders/new", module: "purchasing", permission: "purchasing.write" },
  { prefix: "/purchasing", module: "purchasing", permission: "purchasing.read" },
  { prefix: "/manufacturing/orders/new", module: "manufacturing", permission: "manufacturing.write" },
  { prefix: "/manufacturing/boms/new", module: "manufacturing", permission: "manufacturing.write" },
  { prefix: "/manufacturing", module: "manufacturing", permission: "manufacturing.read" },
  { prefix: "/print/production-runs", module: "manufacturing", permission: "manufacturing.read" },
  { prefix: "/maintenance", module: "maintenance", permission: "maintenance.read" },
  { prefix: "/logistics", module: "logistics", permission: "logistics.read" },
  { prefix: "/finance", module: "finance", permission: "finance.read" },
  { prefix: "/website", module: "website", permission: "website.read" },
  { prefix: "/flipper/profit", module: "flipper", permission: "flipper.internal" },
  { prefix: "/flipper/team", module: "flipper", permission: "flipper.internal" },
  { prefix: "/flipper/settings", module: "flipper", permission: "flipper.internal" },
  { prefix: "/flipper", module: "flipper", permission: "flipper.read" },
  { prefix: "/accounting/settings", module: "accounting", permission: "accounting.close" },
  { prefix: "/accounting", module: "accounting", permission: "accounting.read" },
  { prefix: "/pos/config", module: "pos", permission: "pos.manage" },
  { prefix: "/pos/reports", module: "pos", permission: "pos.read" },
  { prefix: "/pos", module: "pos", permission: "pos.read" },
  { prefix: "/helpdesk/teams", module: "helpdesk", permission: "helpdesk.manage" },
  { prefix: "/helpdesk/settings", module: "helpdesk", permission: "helpdesk.manage" },
  { prefix: "/helpdesk", module: "helpdesk", permission: "helpdesk.read" },
  { prefix: "/surveys", module: "surveys", permission: "surveys.read" },
  { prefix: "/appraisals/me", module: "appraisals" },
  { prefix: "/appraisals", module: "appraisals", permission: "appraisals.read" },
  { prefix: "/invoicing/config", module: "invoicing", permission: "invoicing.write" },
  { prefix: "/invoicing", module: "invoicing", permission: "invoicing.read" },
  { prefix: "/quality", module: "quality", permission: "quality.read" },
  { prefix: "/sst", module: "sst", permission: "sst.read" },
  { prefix: "/tax", module: "tax", permission: "tax.read" },
  { prefix: "/print/tax", module: "tax", permission: "tax.read" },
  { prefix: "/print/pos", module: "pos", permission: "pos.read" },
  { prefix: "/print/sst", module: "sst", permission: "sst.read" },
  { prefix: "/print/quality", module: "quality", permission: "quality.read" },
  { prefix: "/hr/inbox", module: "hr", permission: "hr.approve" },
  { prefix: "/hr/time-off", module: "hr", permission: "hr.timeoff.read" },
  { prefix: "/hr/payroll", module: "hr", permission: "hr.payroll.read" },
  { prefix: "/hr/tickets", module: "hr", permission: "hr.tickets.read" },
  { prefix: "/hr/recruiting", module: "hr", permission: "hr.recruiting.read" },
  { prefix: "/hr/news", module: "hr", permission: "hr.comms.read" },
  { prefix: "/hr", module: "hr", permission: "hr.employees.read" },
  { prefix: "/empleado", module: "employee_portal", permission: "hr.portal" },
  { prefix: "/knowledge/new", module: "knowledge", permission: "knowledge.write" },
  { prefix: "/knowledge", module: "knowledge", permission: "knowledge.read" },
  { prefix: "/sonar", module: "sonar", permission: "sonar.read" },
  { prefix: "/radar", module: "radar", permission: "radar.read" },
  { prefix: "/analytics", module: "analytics", permission: "analytics.read" },
  { prefix: "/studio/automations", module: "automations", permission: "automations.manage" },
  { prefix: "/studio", permission: "studio.manage" },
  { prefix: "/import", permission: "import.run" },
  { prefix: "/settings/users", permission: "org.users.manage" },
  { prefix: "/settings/roles", permission: "org.roles.manage" },
  { prefix: "/settings/modules", permission: "org.modules.manage" },
  { prefix: "/settings/integrations", permission: "integrations.manage" },
  { prefix: "/settings/audit", permission: "audit.read" },
  { prefix: "/settings", permission: "org.settings.manage" },
];

export function canOpen(ctx: OrgContext, href: string): boolean {
  if (!href.startsWith("/")) return true;
  const path = href.split(/[?#]/)[0];
  if (path.startsWith("/x/")) return ctx.can(`custom.${path.split("/")[2]}.read`);
  if (path.startsWith("/platform")) return ctx.user.isPlatformAdmin;
  if (path.startsWith("/settings/integrations") && !ctx.user.isPlatformAdmin) return false;
  const rule = RULES.find((r) => path === r.prefix || path.startsWith(`${r.prefix}/`) || (r.prefix.endsWith("/new") ? false : path.startsWith(r.prefix)));
  if (!rule) return true;
  return (!rule.module || ctx.hasModule(rule.module)) && (!rule.permission || ctx.can(rule.permission));
}
