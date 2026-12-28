import "dotenv/config";
import { readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { tmpdir } from "node:os";
import { prisma } from "@/lib/core/prisma";
import { signSession } from "@/lib/core/auth";
import { tenantDb } from "@/lib/core/db";
import { purgeNewOrganization } from "@/lib/core/purge-org";
import { ensureBaseRoles, enableModules } from "@/lib/templates/apply";
import { MODULES } from "@/lib/modules/registry";
import { CATEGORIES } from "@/lib/launcher-categories";
import { FORMS } from "@/lib/apps/sst/catalog";
import { FORMS as QUALITY_FORMS } from "@/lib/apps/quality/catalog";
import { legalDocuments } from "@/app/legal/documents";

/**
 * Rastreador completo: descubre todas las pantallas (page.tsx de la app, impresión, formularios públicos
 * y sitio) y las descargas (route.ts), y las recorre con varios perfiles:
 *  - una empresa nueva y vacía con todas las apps activas (estados vacíos),
 *  - la empresa con datos (`--org`, por defecto presservac): su OWNER y un usuario de cada rol,
 *  - un rol personalizado con deny:costs y scope:own:sales,
 *  - un usuario sin ninguna app,
 *  - sin sesión.
 * Para cada URL × perfil registra código HTTP, errores de la app, tiempo y redirecciones inesperadas, y
 * revisa el HTML: textos rotos (undefined, NaN, null…), textos en inglés, costos con deny:costs, datos de
 * otros vendedores con scope:own:sales y nombres de otra empresa.
 *
 * Crea y borra sus propios usuarios, rol y empresas (prefijo test-crawl-all). No toca otros datos.
 *
 * Uso: DB_POOL_MAX=1 npx tsx scripts/crawl-all.ts [--base=http://localhost:3123] [--org=presservac]
 *      [--only=<regex de ruta>] [--profiles=owner,SALES,…] [--concurrency=2] [--no-variants] [--out=reporte.json] [--keep]
 */

// ─────────── Argumentos ───────────
const arg = (k: string, d?: string) => {
  const hit = process.argv.find((a) => a === `--${k}` || a.startsWith(`--${k}=`));
  if (!hit) return d;
  return hit.includes("=") ? hit.slice(hit.indexOf("=") + 1) : "true";
};
const BASE = (arg("base") ?? process.argv.slice(2).find((a) => a.startsWith("http")) ?? "http://localhost:3123").replace(/\/$/, "");
const DATA_ORG = arg("org", "presservac")!;
const ONLY = arg("only") ? new RegExp(arg("only")!) : null;
const PROFILE_FILTER = arg("profiles")?.split(",");
const CONCURRENCY = Number(arg("concurrency", "2"));
const VARIANTS = arg("no-variants") !== "true";
const OUT = arg("out", join(tmpdir(), "crawl-all-report.json"))!;
const KEEP = arg("keep") === "true";
const TIMEOUT_MS = Number(arg("timeout", "90000"));

const PREFIX = "test-crawl-all";
const EMPTY_SLUG = `${PREFIX}-vacia`;
const OTHER_SLUG = `${PREFIX}-otra`;
const MAIL = (k: string) => `${PREFIX}-${k.toLowerCase()}@crawl.invalid`;
const CUSTOM_ROLE_KEY = "TEST_CRAWL_ALL_LIMITADO";
const NOAPPS_ROLE_KEY = "TEST_CRAWL_ALL_SIN_APPS";
const FOREIGN_MARK = `ZqxFugaCrawl${Date.now().toString(36)}`;
const OWN_MARK = `ZqxPropioCrawl${Date.now().toString(36)}`;
const BOGUS_ID = "noexiste-crawl-000";
/** Pantallas que responden 404 a propósito aunque la app esté activa (solo para el equipo de Workezt). */
const EXPECTED_404 = ["/settings/integrations"];

// ─────────── Descubrimiento de rutas ───────────
const ROOT = process.cwd();
const APP = join(ROOT, "app");

function walk(dir: string, file: string, out: string[] = []) {
  for (const e of readdirSync(dir)) {
    const p = join(dir, e);
    if (statSync(p).isDirectory()) {
      if (e.startsWith("_") || e.startsWith("@") || e === "node_modules") continue;
      walk(p, file, out);
    } else if (e === file) out.push(p);
  }
  return out;
}

/** app/(app)/crm/customers/[id]/page.tsx → /crm/customers/[id] */
const toPattern = (file: string) => {
  const segs = relative(APP, file).split("/").slice(0, -1).filter((s) => !/^\(.*\)$/.test(s));
  return "/" + segs.join("/");
};

type RouteDef = { pattern: string; file: string; area: "app" | "print" | "public" | "site" | "download"; usesSearch: boolean };

function discover(): RouteDef[] {
  const defs: RouteDef[] = [];
  const add = (dir: string, area: RouteDef["area"]) => {
    for (const f of walk(join(APP, dir), "page.tsx")) {
      const src = readFileSync(f, "utf8");
      defs.push({ pattern: toPattern(f), file: relative(ROOT, f), area, usesSearch: /searchParams/.test(src) });
    }
  };
  add("(app)", "app");
  add("print", "print");
  add("f", "public");
  add("(sitio)", "site");
  // Otras públicas: login y textos legales
  for (const d of ["login", "legal"]) add(d, "public");
  // Descargas (CSV / exportaciones) servidas por route.ts dentro de la app
  for (const f of walk(join(APP, "(app)"), "route.ts")) defs.push({ pattern: toPattern(f), file: relative(ROOT, f), area: "download", usesSearch: true });
  return defs.sort((a, b) => a.pattern.localeCompare(b.pattern));
}

// ─────────── Ids reales para rutas dinámicas ───────────
/** Modelo de Prisma que resuelve el [id] de cada patrón. */
const ID_MODEL: Record<string, string> = {
  "/accounting/entries/[id]": "journalEntry",
  "/appraisals/me/[id]": "appraisal",
  "/crm/customers/[id]": "customer",
  "/crm/customers/[id]/edit": "customer",
  "/crm/opportunities/[id]": "opportunity",
  "/empleado/documentos/certificado/[id]": "certificateRequest",
  "/empleado/nomina/[id]": "payslip",
  "/empleado/solicitudes/[id]": "hrTicket",
  "/helpdesk/tickets/[id]": "helpdeskTicket",
  "/hr/employees/[id]": "employee",
  "/hr/payroll/[id]": "payslip",
  "/hr/payroll/certificates/[id]": "certificateRequest",
  "/hr/tickets/[id]": "hrTicket",
  "/import/[id]": "importJob",
  "/inventory/lots/[id]": "stockLot",
  "/inventory/transfers/[id]": "transfer",
  "/invoicing/[id]": "invoice",
  "/invoicing/[id]/print": "invoice",
  "/invoicing/bills/[id]": "bill",
  "/knowledge/[id]": "knowledgeItem",
  "/logistics/routes/[id]": "deliveryRoute",
  "/logistics/vehicles/[id]": "vehicle",
  "/maintenance/orders/[id]": "maintenanceOrder",
  "/manufacturing/orders/[id]": "productionOrder",
  "/pos/orders/[id]": "posOrder",
  "/pos/session/[id]": "posSession",
  "/products/[id]": "product",
  "/purchasing/orders/[id]": "purchaseOrder",
  "/purchasing/orders/[id]/edit": "purchaseOrder",
  "/purchasing/requisitions/[id]": "requisition",
  "/purchasing/suppliers/[id]": "supplier",
  "/quality/[id]": "nonconformity",
  "/sales/loyalty/[id]": "loyaltyProgram",
  "/sales/orders/[id]": "salesOrder",
  "/sales/orders/[id]/print": "salesOrder",
  "/sales/quotes/[id]": "quote",
  "/sales/quotes/[id]/print": "quote",
  "/sonar/[id]": "sonarSession",
  "/sst/records/[id]": "sstRecord",
  "/sst/records/[id]/edit": "sstRecord",
  "/quality/records/[id]": "qualityRecord",
  "/quality/records/[id]/edit": "qualityRecord",
  "/studio/automations/[id]": "automation",
  "/studio/workflows/[id]": "workflow",
  "/surveys/[id]": "survey",
  "/tax/einvoicing/[id]": "eDocument",
  "/print/delivery-proof/[id]": "deliveryProof",
  "/print/pos/order/[id]": "posOrder",
  "/print/pos/session/[id]": "posSession",
  "/print/purchase-orders/[id]": "purchaseOrder",
  "/print/requisitions/[id]": "requisition",
  "/print/sst/[id]": "sstRecord",
  "/print/quality/[id]": "qualityRecord",
  "/print/sst/evaluation/[id]": "sstRecord",
  "/print/tax/edoc/[id]": "eDocument",
  "/print/transfers/[id]": "transfer",
};

type Delegate = { findMany: (a: unknown) => Promise<{ id: string }[]> };
const delegate = (model: string) => (prisma as unknown as Record<string, Delegate>)[model];

async function ids(model: string, orgId: string, take = 2, where: Record<string, unknown> = {}): Promise<string[]> {
  try {
    return (await delegate(model).findMany({ where: { organizationId: orgId, ...where }, select: { id: true }, take })).map((r) => r.id);
  } catch {
    return [];
  }
}

/** Valores para cada segmento dinámico: reales de la empresa del perfil, inexistente y de otra empresa. */
async function expand(def: RouteDef, orgId: string | null, slug: string | null, foreignOrgId: string | null): Promise<{ path: string; kind: string }[]> {
  const p = def.pattern;
  if (!p.includes("[")) return [{ path: p, kind: "base" }];
  const fill = (vals: Record<string, string>) => p.replace(/\[([^\]]+)\]/g, (_, k) => encodeURIComponent(vals[k] ?? BOGUS_ID));
  const out: { path: string; kind: string }[] = [];
  const model = ID_MODEL[p];
  if (model) {
    if (orgId) for (const id of await ids(model, orgId)) out.push({ path: fill({ id }), kind: "real" });
    out.push({ path: fill({ id: BOGUS_ID }), kind: "inexistente" });
    if (foreignOrgId) for (const id of await ids(model, foreignOrgId, 1)) out.push({ path: fill({ id }), kind: "otra-empresa" });
    return out;
  }
  switch (p) {
    case "/aplicaciones/[categoria]":
      return [...CATEGORIES.map((c) => ({ path: fill({ categoria: c.key }), kind: "real" })), { path: fill({ categoria: "noexiste" }), kind: "inexistente" }];
    case "/sst/forms/[form]": case "/sst/forms/[form]/new": case "/print/sst/form/[form]":
      return [...FORMS.slice(0, 4).map((f) => ({ path: fill({ form: f.key }), kind: "real" })), { path: fill({ form: "noexiste" }), kind: "inexistente" }];
    case "/quality/forms/[form]": case "/quality/forms/[form]/new": case "/print/quality/form/[form]":
      return [...QUALITY_FORMS.map((f) => ({ path: fill({ form: f.key }), kind: "real" })), { path: fill({ form: "noexiste" }), kind: "inexistente" }];
    case "/legal/[documento]":
      return [...legalDocuments.map((d) => ({ path: fill({ documento: d.slug }), kind: "real" })), { path: fill({ documento: "noexiste" }), kind: "inexistente" }];
    case "/login/[slug]": case "/f/[slug]": case "/f/[slug]/soporte":
      return [...(slug ? [{ path: fill({ slug }), kind: "real" }] : []), { path: fill({ slug: "noexiste-crawl" }), kind: "inexistente" }];
    case "/f/c/[token]": case "/f/q/[token]": case "/f/s/[token]": case "/f/t/[token]":
      // Solo tokens inválidos: abrir uno real marca la cotización como vista (efecto sobre datos ajenos)
      return [{ path: fill({ token: "token-invalido-crawl" }), kind: "inexistente" }];
    case "/tax/partners/[type]/[id]": {
      if (orgId) {
        for (const id of await ids("customer", orgId, 1)) out.push({ path: fill({ type: "customer", id }), kind: "real" });
        for (const id of await ids("supplier", orgId, 1)) out.push({ path: fill({ type: "supplier", id }), kind: "real" });
      }
      out.push({ path: fill({ type: "otro", id: BOGUS_ID }), kind: "inexistente" });
      if (foreignOrgId) for (const id of await ids("customer", foreignOrgId, 1)) out.push({ path: fill({ type: "customer", id }), kind: "otra-empresa" });
      return out;
    }
    case "/x/[entity]": case "/x/[entity]/new": case "/x/[entity]/[id]": case "/x/[entity]/[id]/edit": {
      const ents = orgId ? await prisma.customEntity.findMany({ where: { organizationId: orgId }, select: { key: true }, take: 2 }).catch(() => []) : [];
      for (const e of ents) {
        if (p.includes("[id]")) {
          for (const id of await ids("customRecord", orgId!, 1, { entityKey: e.key })) out.push({ path: fill({ entity: e.key, id }), kind: "real" });
        } else out.push({ path: fill({ entity: e.key }), kind: "real" });
      }
      out.push({ path: fill({ entity: "noexiste", id: BOGUS_ID }), kind: "inexistente" });
      return out;
    }
    case "/import/template/[entity]":
      return [...["customer", "product", "supplier", "contact", "employee"].map((entity) => ({ path: fill({ entity }), kind: "real" })), { path: fill({ entity: "noexiste" }), kind: "inexistente" }];
  }
  return [{ path: fill({}), kind: "sin-resolver" }];
}

/** Variantes de parámetros comunes para listas y descargas. */
function variants(def: RouteDef, path: string): { path: string; kind: string }[] {
  if (def.area === "download") {
    if (def.pattern === "/accounting/reports/export")
      return ["trial", "pl", "bs", "ledger", "noexiste"].map((r) => ({ path: `${path}?r=${r}`, kind: "descarga" }))
        .concat([{ path: `${path}?r=trial&from=2025-12-31&to=2025-01-01`, kind: "fechas-invertidas" }, { path: `${path}?r=pl&from=no-fecha&to=2025-13-45`, kind: "fecha-invalida" }]);
    if (def.pattern === "/tax/reports/exogena")
      return [...["1001", "1007", "1008", "1009"].map((f) => ({ path: `${path}?format=${f}&year=${new Date().getFullYear()}`, kind: "descarga" })), { path: `${path}?format=9999&year=abc`, kind: "invalido" }];
    if (def.pattern === "/settings/audit/export")
      return [{ path, kind: "descarga" }, { path: `${path}?from=2020-01-01&to=2020-12-31&q=zzz`, kind: "filtro" }, { path: `${path}?from=no-fecha&page=999`, kind: "invalido" }];
    return [{ path, kind: "descarga" }];
  }
  if (!VARIANTS || !def.usesSearch || def.area !== "app") return [];
  const j = path.includes("?") ? "&" : "?";
  return [
    { path: `${path}${j}q=zzzz-crawl-sin-resultados`, kind: "q-vacio" },
    { path: `${path}${j}q=%3Cb%3E%22%27%25%5C`, kind: "q-raro" },
    { path: `${path}${j}from=2020-01-01&to=2020-12-31`, kind: "fechas" },
    { path: `${path}${j}from=no-es-fecha&to=2020-13-45&date=xx&month=13`, kind: "fechas-invalidas" },
    { path: `${path}${j}d=2020-13-45&day=2020-13-45&date=2020-13-45&start=2020-13-45&end=2020-13-45&month=2020-13&year=99999&week=abc`, kind: "fechas-imposibles" },
    { path: `${path}${j}page=999`, kind: "page-999" },
    { path: `${path}${j}page=-1&sort=bogus&dir=xx&status=bogus&period=-5&offset=abc&tab=noexiste&view=noexiste`, kind: "params-invalidos" },
  ];
}

// ─────────── Perfiles ───────────
type Profile = {
  name: string;
  token: string | null;
  orgId: string | null;
  slug: string | null;
  /** Tiene todos los permisos: un /forbidden es inesperado */
  full: boolean;
  /** Todas las apps activas: un 404 en una ruta estática es inesperado */
  allApps: boolean;
  variants: boolean;
  checks: { costs?: boolean; scope?: boolean };
};

type Setup = {
  profiles: Profile[];
  dataOrgId: string;
  emptyOrgId: string;
  otherOrgId: string;
  costMarks: string[];
  rawCostMarks: string[];
  otherSellerMarks: string[];
  dataOrgMarks: string[];
};

const createdUserEmails: string[] = [];

async function newUser(key: string, name: string) {
  const email = MAIL(key);
  createdUserEmails.push(email);
  return prisma.user.create({ data: { email, name, passwordHash: "x-crawl-sin-login" } });
}

async function cleanup() {
  for (const slug of [EMPTY_SLUG, OTHER_SLUG]) {
    const o = await prisma.organization.findUnique({ where: { slug }, select: { id: true } });
    if (o && !(await purgeNewOrganization(o.id))) console.error(`No se pudo borrar la empresa ${slug}`);
  }
  const users = await prisma.user.findMany({ where: { email: { startsWith: `${PREFIX}-`, endsWith: "@crawl.invalid" } }, select: { id: true, email: true } });
  const userIds = users.map((u) => u.id);
  const dataOrg = await prisma.organization.findUnique({ where: { slug: DATA_ORG }, select: { id: true } });
  if (dataOrg) {
    await prisma.customer.deleteMany({ where: { organizationId: dataOrg.id, name: { startsWith: "ZqxPropioCrawl" } } });
  }
  if (userIds.length) {
    await prisma.membership.deleteMany({ where: { userId: { in: userIds } } });
    // Rastros que deja la visita (notificaciones, sesiones…) sin tocar datos de nadie más
    for (const m of ["notification", "userSession", "auditLog", "activity"]) {
      await (prisma as unknown as Record<string, { deleteMany: (a: unknown) => Promise<unknown> }>)[m]?.deleteMany({ where: { userId: { in: userIds } } }).catch(() => {});
    }
    for (const u of users) await prisma.user.delete({ where: { id: u.id } }).catch((e) => console.error(`No se pudo borrar el usuario ${u.email}: ${(e as Error).message.split("\n").pop()}`));
  }
  if (dataOrg) await prisma.role.deleteMany({ where: { organizationId: dataOrg.id, key: { in: [CUSTOM_ROLE_KEY, NOAPPS_ROLE_KEY] } } });
}

async function setup(): Promise<Setup> {
  const dataOrg = await prisma.organization.findUniqueOrThrow({ where: { slug: DATA_ORG } });
  const tok = (sub: string, org: string) => signSession({ sub, org });

  // Empresa vacía con todas las apps
  const empty = await prisma.organization.create({ data: { slug: EMPTY_SLUG, name: "Crawl Vacía", status: "ACTIVE" } });
  const ectx = { orgId: empty.id, db: tenantDb(empty.id), actorId: null };
  await ensureBaseRoles(ectx);
  await enableModules(ectx, MODULES.filter((m) => m.status === "available").map((m) => m.key));
  const eOwnerRole = await prisma.role.findUniqueOrThrow({ where: { organizationId_key: { organizationId: empty.id, key: "OWNER" } } });
  const eOwner = await newUser("vacia-owner", "Dueño Vacía");
  await prisma.membership.create({ data: { organizationId: empty.id, userId: eOwner.id, roleId: eOwnerRole.id } });

  // Otra empresa con un cliente de nombre único: no debe aparecer en ninguna página de las demás
  const other = await prisma.organization.create({ data: { slug: OTHER_SLUG, name: "Crawl Otra", status: "ACTIVE" } });
  await prisma.customer.create({ data: { organizationId: other.id, name: FOREIGN_MARK, email: `${FOREIGN_MARK.toLowerCase()}@crawl.invalid` } });
  await prisma.organizationModule.create({ data: { organizationId: other.id, moduleKey: "crm", enabled: true } });

  const profiles: Profile[] = [];
  profiles.push({ name: "vacia:OWNER", token: await tok(eOwner.id, empty.id), orgId: empty.id, slug: EMPTY_SLUG, full: true, allApps: true, variants: true, checks: {} });

  // Empresa con datos: OWNER existente y un usuario propio por cada rol
  const ownerMember = await prisma.membership.findFirstOrThrow({
    where: { organizationId: dataOrg.id, status: "ACTIVE", role: { key: "OWNER" }, user: { isPlatformAdmin: false } },
    orderBy: { createdAt: "asc" },
  });
  profiles.push({ name: `${DATA_ORG}:OWNER`, token: await tok(ownerMember.userId, dataOrg.id), orgId: dataOrg.id, slug: DATA_ORG, full: true, allApps: false, variants: true, checks: {} });
  const roles = await prisma.role.findMany({ where: { organizationId: dataOrg.id, key: { notIn: ["OWNER", CUSTOM_ROLE_KEY, NOAPPS_ROLE_KEY] } }, orderBy: { key: "asc" } });
  for (const r of roles) {
    const u = await newUser(r.key, `Crawl ${r.name}`);
    await prisma.membership.create({ data: { organizationId: dataOrg.id, userId: u.id, roleId: r.id } });
    profiles.push({ name: `${DATA_ORG}:${r.key}`, token: await tok(u.id, dataOrg.id), orgId: dataOrg.id, slug: DATA_ORG, full: r.permissions.includes("*"), allApps: false, variants: false, checks: {} });
  }

  // Rol personalizado: sin costos y solo lo propio en ventas
  const custom = await prisma.role.create({
    data: {
      organizationId: dataOrg.id, key: CUSTOM_ROLE_KEY, name: "Crawl vendedor limitado",
      permissions: ["crm.*", "sales.*", "products.read", "inventory.read", "purchasing.read", "manufacturing.read", "invoicing.read", "radar.read", "analytics.read",
        "intelligence.ask", "flipper.read", "campaigns.read", "website.read", "knowledge.read", "deny:costs", "scope:own:sales"],
    },
  });
  const cu = await newUser("zq-limitado", "Crawl Limitado");
  await prisma.membership.create({ data: { organizationId: dataOrg.id, userId: cu.id, roleId: custom.id } });
  await prisma.customer.create({ data: { organizationId: dataOrg.id, name: OWN_MARK, ownerId: cu.id } });
  profiles.push({ name: `${DATA_ORG}:deny-costs+scope-own`, token: await tok(cu.id, dataOrg.id), orgId: dataOrg.id, slug: DATA_ORG, full: false, allApps: false, variants: false, checks: { costs: true, scope: true } });

  // Usuario sin ninguna app
  const noapps = await prisma.role.create({ data: { organizationId: dataOrg.id, key: NOAPPS_ROLE_KEY, name: "Crawl sin apps", permissions: [] } });
  const nu = await newUser("zq-sin-apps", "Crawl Sin Apps");
  await prisma.membership.create({ data: { organizationId: dataOrg.id, userId: nu.id, roleId: noapps.id } });
  profiles.push({ name: `${DATA_ORG}:sin-apps`, token: await tok(nu.id, dataOrg.id), orgId: dataOrg.id, slug: DATA_ORG, full: false, allApps: false, variants: false, checks: {} });

  profiles.push({ name: "anonimo", token: null, orgId: null, slug: DATA_ORG, full: false, allApps: false, variants: false, checks: {} });

  // Marcas: costos de productos conocidos que no coinciden con ningún precio
  const prices = new Set((await prisma.product.findMany({ where: { organizationId: dataOrg.id }, select: { price: true } })).map((p) => Number(p.price)));
  const costly = (await prisma.product.findMany({ where: { organizationId: dataOrg.id, cost: { gt: 100000 } }, orderBy: { cost: "desc" }, take: 10, select: { cost: true } }))
    .map((p) => Number(p.cost)).filter((c) => !prices.has(c)).slice(0, 3);
  const costMarks = costly.map((c) => c.toLocaleString("es-CO", { maximumFractionDigits: 0 }));
  const rawCostMarks = costly.map((c) => `"cost":${c}`).concat(costly.map((c) => `"cost":"${c}"`));

  // Datos de otros vendedores: clientes con dueño distinto y números de cotización ajenos
  const otherCustomers = await prisma.customer.findMany({ where: { organizationId: dataOrg.id, ownerId: { not: null, notIn: [cu.id] } }, select: { name: true }, take: 15 });
  const otherQuotes = await prisma.quote.findMany({ where: { organizationId: dataOrg.id, ownerId: { not: cu.id } }, select: { number: true }, take: 15, orderBy: { createdAt: "desc" } });
  const otherSellerMarks = [...otherCustomers.map((c) => c.name), ...otherQuotes.map((q) => q.number)].filter((s) => s && s.length >= 5);

  // Nombres propios de la empresa con datos: no deben verse en la empresa vacía
  const dataOrgMarks = [
    ...(await prisma.customer.findMany({ where: { organizationId: dataOrg.id }, select: { name: true }, take: 3 })).map((c) => c.name),
    ...(await prisma.product.findMany({ where: { organizationId: dataOrg.id }, select: { name: true }, take: 3, orderBy: { cost: "desc" } })).map((p) => p.name),
  ].filter((s) => s.length >= 8);

  return { profiles, dataOrgId: dataOrg.id, emptyOrgId: empty.id, otherOrgId: other.id, costMarks, rawCostMarks, otherSellerMarks, dataOrgMarks };
}

// ─────────── Revisión del HTML ───────────
const decode = (s: string) => s.replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#x27;|&#39;/g, "'").replace(/&nbsp;/g, " ");
const visibleHtml = (html: string) => html.replace(/<script[\s\S]*?<\/script>/gi, "").replace(/<style[\s\S]*?<\/style>/gi, "").replace(/<!--[\s\S]*?-->/g, "")
  // «Datos técnicos» (JSON plegado en <pre>) muestra null a propósito
  .replace(/<pre[\s\S]*?<\/pre>/gi, "");
const textNodes = (vis: string) => [...vis.matchAll(/>([^<>]+)</g)].map((m) => decode(m[1]).trim()).filter(Boolean);

const BROKEN = [/\bundefined\b/, /\bNaN\b/, /\bnull\b/, /\[object Object\]/, /Invalid Date/, /\bInfinity\b/];
const ENGLISH_EXACT = /^(Loading\.*|Loading…|Error|Submit|Save|Cancel|Delete|Edit|Search\.*|Next|Previous|Close|Back|Sign in|Log in|Logout|Untitled|No results|Not found|Required|Upload|Download|Confirm|Remove|Update|Create|Open|View|Details|Actions|Select\.*|Yes)$/;
const ENGLISH_ANY = /(Something went wrong|This page could not be found|Application error|Internal Server Error|Unhandled Runtime Error|Loading\.\.\.|Choose an option|Please wait)/;
const ATTR = /\s(placeholder|title|aria-label|alt)="([^"]*)"/g;
const APP_ERROR = /(No pudimos cargar esta pantalla|Application error|Internal Server Error|PrismaClient|Invalid `prisma)/;

type Finding = { type: string; detail: string };
const control = { costs: 0, scope: 0 };

function inspect(html: string, profile: Profile, s: Setup): Finding[] {
  const f: Finding[] = [];
  const vis = visibleHtml(html);
  const nodes = textNodes(vis);
  for (const t of nodes) {
    for (const re of BROKEN) if (re.test(t)) f.push({ type: "texto-roto", detail: `${re.source}: «${t.slice(0, 120)}»` });
    if (ENGLISH_EXACT.test(t)) f.push({ type: "ingles", detail: `«${t}»` });
    else if (ENGLISH_ANY.test(t)) f.push({ type: "ingles", detail: `«${t.slice(0, 120)}»` });
  }
  for (const m of vis.matchAll(ATTR)) {
    const v = decode(m[2]).trim();
    if (!v) continue;
    for (const re of BROKEN) if (re.test(v)) f.push({ type: "texto-roto", detail: `${m[1]}=${re.source}: «${v.slice(0, 120)}»` });
    if (ENGLISH_EXACT.test(v) || ENGLISH_ANY.test(v)) f.push({ type: "ingles", detail: `${m[1]}=«${v}»` });
  }
  for (const m of vis.matchAll(/\shref="([^"]*)"/g)) {
    if (/\/(undefined|null|NaN)(\/|\?|$)|=(undefined|null|NaN)(&|$)/.test(m[1])) f.push({ type: "enlace-roto", detail: m[1] });
  }
  // Fuga entre empresas: se busca en todo el HTML, incluido lo que viaja al navegador en scripts
  if (html.includes(FOREIGN_MARK)) f.push({ type: "fuga-otra-empresa", detail: `aparece el cliente de otra empresa ${FOREIGN_MARK}` });
  if (profile.orgId === s.emptyOrgId) {
    for (const mk of s.dataOrgMarks) if (html.includes(mk)) f.push({ type: "fuga-otra-empresa", detail: `en la empresa vacía aparece «${mk}» de ${DATA_ORG}` });
  }
  // Controles positivos: el OWNER sí debe ver costos y clientes de otros vendedores en alguna página
  if (profile.full && profile.orgId === s.dataOrgId) {
    const text = nodes.join(" \u2063 ");
    if (s.costMarks.some((mk) => text.includes(mk))) control.costs++;
    if (s.otherSellerMarks.some((mk) => text.includes(mk))) control.scope++;
  }
  if (profile.checks.costs) {
    const text = nodes.join(" ⁣ ");
    for (const mk of s.costMarks) if (text.includes(mk)) f.push({ type: "fuga-costos", detail: `se ve el costo ${mk}` });
    for (const mk of s.rawCostMarks) if (html.includes(mk)) f.push({ type: "fuga-costos-datos", detail: `el navegador recibe ${mk}` });
  }
  if (profile.checks.scope) {
    const text = nodes.join(" ⁣ ");
    for (const mk of s.otherSellerMarks) if (new RegExp(`(^|[^\\w-])${mk.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}($|[^\\w-])`).test(text)) f.push({ type: "fuga-otro-vendedor", detail: `se ve «${mk}»` });
  }
  return f;
}

// ─────────── Peticiones ───────────
type Result = {
  profile: string; pattern: string; path: string; kind: string; area: RouteDef["area"];
  status: number; ms: number; location?: string; error?: string; appError: boolean;
  attempts: number; transient: boolean; flags: string[]; findings: Finding[];
};

async function hit(path: string, token: string | null) {
  const t0 = performance.now();
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), TIMEOUT_MS);
  try {
    const res = await fetch(BASE + path, { headers: token ? { cookie: `orkest_session=${token}` } : {}, redirect: "manual", signal: ctl.signal });
    const ct = res.headers.get("content-type") ?? "";
    const body = await res.text();
    return { status: res.status, ms: Math.round(performance.now() - t0), location: res.headers.get("location") ?? undefined, body, ct };
  } catch (e) {
    return { status: 0, ms: Math.round(performance.now() - t0), error: (e as Error).name === "AbortError" ? `sin respuesta en ${TIMEOUT_MS} ms` : (e as Error).message, body: "", ct: "" };
  } finally {
    clearTimeout(timer);
  }
}

/** Error de la app en una respuesta 200 (el error ocurrió después de empezar a enviar la página). */
const hasAppError = (r: { status: number; body: string; ct: string }) =>
  r.status === 200 && r.ct.includes("html") && (r.body.includes("__next_error__") || APP_ERROR.test(visibleHtml(r.body)));
const isBad = (r: { status: number; body: string; ct: string }) => r.status === 0 || r.status >= 500 || hasAppError(r);

async function probe(profile: Profile, def: RouteDef, path: string, kind: string, s: Setup): Promise<Result> {
  let r = await hit(path, profile.token);
  let attempts = 1, transient = false;
  // La base local mezcla respuestas con varios procesos: solo cuenta lo que se repite
  while (isBad(r) && attempts < 3) {
    await new Promise((ok) => setTimeout(ok, 400 * attempts));
    const again = await hit(path, profile.token);
    attempts++;
    if (!isBad(again)) { transient = true; r = again; break; }
    r = again;
  }
  const flags: string[] = [];
  const appError = hasAppError(r);
  const loc = r.location ? new URL(r.location, BASE).pathname : undefined;
  if (r.status === 0) flags.push("sin-respuesta");
  if (r.status >= 500) flags.push(`http-${r.status}`);
  if (appError) flags.push("error-de-app");
  if (r.status >= 300 && r.status < 400 && loc) {
    const isPublic = def.area === "public" || def.area === "site";
    if (loc.startsWith("/onboarding")) flags.push("redirige-onboarding");
    else if (loc.startsWith("/platform")) flags.push("redirige-platform");
    else if (loc.startsWith("/login") && profile.token && !(def.pattern.startsWith("/login"))) flags.push("redirige-login-con-sesion");
    else if (loc.startsWith("/forbidden") && profile.full) flags.push("forbidden-con-todos-los-permisos");
    else if (loc.startsWith("/login") && !profile.token && isPublic && !def.pattern.startsWith("/login")) flags.push("publica-pide-login");
  }
  if (!profile.token && r.status === 200 && (def.area === "app" || def.area === "print" || def.area === "download")) flags.push("anonimo-ve-pagina-privada");
  if (r.status === 404 && profile.allApps && kind === "base" && !def.pattern.includes("[") && def.area !== "download" && !EXPECTED_404.includes(def.pattern)) flags.push("404-con-todas-las-apps");
  if (kind === "real" && r.status === 404 && profile.full && profile.allApps && (def.area === "app" || def.area === "print")) flags.push("404-con-id-real");
  if (kind === "otra-empresa" && r.status === 200) flags.push("abre-registro-de-otra-empresa");
  const findings = r.ct.includes("html") && r.status === 200 ? inspect(r.body, profile, s) : r.ct.includes("csv") || r.ct.includes("text/plain") ? inspectRaw(r.body) : [];
  return { profile: profile.name, pattern: def.pattern, path, kind, area: def.area, status: r.status, ms: r.ms, location: r.location, error: r.error, appError, attempts, transient, flags, findings };
}

/** Descargas CSV: cliente de otra empresa y valores rotos. */
function inspectRaw(body: string): Finding[] {
  const f: Finding[] = [];
  if (body.includes(FOREIGN_MARK)) f.push({ type: "fuga-otra-empresa", detail: FOREIGN_MARK });
  for (const re of [/(^|[,;])(undefined|NaN|null|\[object Object\]|Invalid Date)([,;]|$)/m]) if (re.test(body)) f.push({ type: "texto-roto", detail: `CSV contiene ${body.match(re)![2]}` });
  return f;
}

async function pool<T>(items: T[], n: number, fn: (t: T) => Promise<void>) {
  let i = 0;
  await Promise.all(Array.from({ length: Math.max(1, n) }, async () => { while (i < items.length) await fn(items[i++]); }));
}

// ─────────── Principal ───────────
async function main() {
  const ping = await hit("/login", null);
  if (ping.status === 0) throw new Error(`La app no responde en ${BASE}`);
  console.log(`Base: ${BASE} · empresa con datos: ${DATA_ORG}`);
  await cleanup();
  const results: Result[] = [];
  try {
    const s = await setup();
    const defs = discover().filter((d) => !ONLY || ONLY.test(d.pattern));
    console.log(`Rutas descubiertas: ${defs.length} (${defs.filter((d) => d.pattern.includes("[")).length} dinámicas) · perfiles: ${s.profiles.map((p) => p.name).join(", ")}`);
    console.log(`Marcas → costo: ${s.costMarks.join(", ")} · otros vendedores: ${s.otherSellerMarks.length} · otra empresa: ${FOREIGN_MARK}`);
    const profiles = s.profiles.filter((p) => !PROFILE_FILTER || PROFILE_FILTER.some((f) => p.name.includes(f)));
    const foreignFor = (p: Profile) => (p.orgId === s.dataOrgId ? s.otherOrgId : p.orgId === s.emptyOrgId ? s.dataOrgId : null);

    for (const profile of profiles) {
      const jobs: { def: RouteDef; path: string; kind: string }[] = [];
      for (const def of defs) {
        const isPublic = def.area === "public" || def.area === "site";
        // Sin sesión se prueban todas (las privadas deben pedir login); con sesión se omiten /login
        if (profile.token && def.pattern.startsWith("/login")) continue;
        const paths = await expand(def, profile.orgId, profile.slug, profile.token ? foreignFor(profile) : null);
        for (const { path, kind } of paths) {
          if (def.area === "download") { for (const v of variants(def, path)) jobs.push({ def, path: v.path, kind: v.kind === "descarga" ? kind : v.kind }); continue; }
          jobs.push({ def, path, kind });
          if (profile.variants && kind === "base" && !isPublic) for (const v of variants(def, path)) jobs.push({ def, path: v.path, kind: v.kind });
        }
      }
      const t0 = Date.now();
      let done = 0;
      await pool(jobs, CONCURRENCY, async (j) => {
        const r = await probe(profile, j.def, j.path, j.kind, s);
        results.push(r);
        if (++done % 100 === 0) process.stdout.write(`  ${profile.name}: ${done}/${jobs.length}\r`);
        if (r.flags.length || r.findings.length) console.log(`  ! ${profile.name} ${r.status} ${r.path} ${r.flags.join(",")} ${r.findings.map((x) => `${x.type}:${x.detail}`).slice(0, 3).join(" | ")}`);
      });
      const bad = results.filter((r) => r.profile === profile.name && r.flags.length).length;
      console.log(`■ ${profile.name}: ${jobs.length} URLs en ${Math.round((Date.now() - t0) / 1000)} s · con fallas: ${bad}`);
    }

    // ─────────── Confirmación ───────────
    // Otros procesos recargan archivos o comparten la base: se repite cada falla al final y solo queda la que se repite
    const flagged = results.filter((r) => r.flags.length);
    if (flagged.length) {
      console.log(`\nConfirmando ${flagged.length} fallas…`);
      await pool(flagged, CONCURRENCY, async (r) => {
        const profile = profiles.find((p) => p.name === r.profile)!;
        const def = defs.find((d) => d.pattern === r.pattern)!;
        const again = await probe(profile, def, r.path, r.kind, s);
        if (!again.flags.length) { r.flags = []; r.transient = true; r.status = again.status; r.findings = again.findings; }
      });
    }

    // ─────────── Resumen ───────────
    const failures = results.filter((r) => r.flags.length);
    const transient = results.filter((r) => r.transient);
    const findings = results.flatMap((r) => r.findings.map((f) => ({ ...f, profile: r.profile, path: r.path })));
    const byRoute = new Map<string, number[]>();
    for (const r of results) if (r.status === 200 && r.profile !== "anonimo") byRoute.set(r.path, [...(byRoute.get(r.path) ?? []), r.ms]);
    const median = (a: number[]) => [...a].sort((x, y) => x - y)[Math.floor(a.length / 2)];
    const slowest = [...byRoute].map(([path, ms]) => ({ path, median: median(ms), max: Math.max(...ms), n: ms.length })).sort((a, b) => b.median - a.median).slice(0, 15);
    const summary = {
      base: BASE, total: results.length, profiles: profiles.map((p) => p.name), failures: failures.length, transient: transient.length,
      statusCount: results.reduce<Record<string, number>>((acc, r) => ((acc[r.status] = (acc[r.status] ?? 0) + 1), acc), {}),
      slowest,
      control,
      findingTypes: findings.reduce<Record<string, number>>((acc, f) => ((acc[f.type] = (acc[f.type] ?? 0) + 1), acc), {}),
    };
    writeFileSync(OUT, JSON.stringify({ summary, failures, transient, findings, results }, null, 1));
    console.log("\n═══ Resumen ═══");
    console.log(JSON.stringify(summary, null, 1));
    console.log(`\nFallas (${failures.length}):`);
    for (const r of failures) console.log(`  ${r.profile.padEnd(30)} ${String(r.status).padEnd(4)} ${r.path} → ${r.flags.join(",")}${r.location ? ` (${r.location})` : ""}${r.error ? ` ${r.error}` : ""}`);
    const uniq = new Map<string, { n: number; ex: string }>();
    for (const f of findings) { const k = `${f.type} ${f.detail}`; const u = uniq.get(k); if (u) u.n++; else uniq.set(k, { n: 1, ex: `${f.profile} ${f.path}` }); }
    console.log(`\nHallazgos en el HTML (${findings.length}, ${uniq.size} distintos):`);
    for (const [k, v] of uniq) console.log(`  [${v.n}] ${k} — ej. ${v.ex}`);
    console.log(`\nReporte completo: ${OUT}`);
    if (failures.length) process.exitCode = 1;
  } finally {
    if (!KEEP) await cleanup();
    await prisma.$disconnect();
  }
}

main().catch((e) => { console.error(e); process.exitCode = 1; });
