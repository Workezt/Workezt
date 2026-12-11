import type { OrgContext } from "./context";
import { prisma } from "./prisma";
import { EVENTS } from "./event-catalog";
import { ENTITIES } from "./entities";
import { canOpen } from "./route-permissions";
import { MODULE_LABEL } from "@/lib/launcher";

/**
 * Lectura humana de la auditoría: nombres de acciones en español, el documento afectado con su número
 * y enlace, y un detalle legible en vez del JSON técnico. Lo usan la pantalla y la descarga en CSV.
 */

const ACTIONS: Record<string, string> = {
  ...Object.fromEntries(EVENTS.map((e) => [e.type, e.label])),
  // Eventos de dominio sin entrada en el catálogo
  TransferDone: "Traslado validado", DeliveryDone: "Entrega completada", BillPosted: "Factura de proveedor contabilizada",
  CreditNoteIssued: "Nota crédito emitida", PaymentSent: "Pago a proveedor registrado", JournalEntryPosted: "Asiento contable publicado",
  FiscalYearClosed: "Año fiscal cerrado", ProductionCreated: "Orden de producción creada", ProductionUnbuilt: "Producción deshecha",
  PosOrderPaid: "Venta en punto de venta", PosOrderRefunded: "Devolución en punto de venta", PosSessionOpened: "Caja abierta",
  PosSessionClosed: "Caja cerrada", PosCashMoved: "Movimiento de efectivo en caja", LoyaltyCardsImported: "Tarjetas de fidelización importadas",
  QuoteSignedOnline: "Cotización firmada en línea", QuoteDeclinedOnline: "Cotización rechazada en línea", RequisitionCreated: "Requisición creada",
  RequisitionStatusChanged: "Requisición cambió de estado", NonconformityCreated: "No conformidad registrada", KnowledgePublished: "Documento publicado en Conocimiento", KnowledgeObsoleted: "Documento marcado como obsoleto", KnowledgeVersionRestored: "Versión de documento restaurada", NonconformityClosed: "No conformidad cerrada", NonconformityReopened: "No conformidad reabierta",
  EmployeeHired: "Empleado vinculado", TimeOffRequested: "Ausencia solicitada", TimeOffDecided: "Ausencia aprobada o rechazada",
  HrTicketCreated: "Solicitud a talento humano", AppraisalCreated: "Evaluación creada", AppraisalDone: "Evaluación completada",
  CampaignCreated: "Campaña creada", SellerDayClosed: "Cierre diario de vendedor", SurveyAnswered: "Encuesta respondida",
  TicketCreated: "Caso de soporte creado", SonarItemCreated: "Hallazgo de Sonar", SstRecordCreated: "Registro de SG-SST", QualityRecordCreated: "Registro del SGC",
  CustomRecordCreated: "Registro personalizado creado", CustomRecordUpdated: "Registro personalizado actualizado",
  // Auditoría directa
  ApiKeyCreated: "Llave de API creada", ApiKeyRevoked: "Llave de API revocada", WebhookCreated: "Webhook creado",
  AppearanceUpdated: "Apariencia actualizada", BrandVideoUpdated: "Video de marca actualizado", CompanyLogoUpdated: "Logo de la empresa actualizado",
  OrganizationUpdated: "Datos de la empresa actualizados", ModuleEnabled: "Aplicación activada", ModuleDisabled: "Aplicación desactivada",
  AutomationCreated: "Automatización creada", AutomationUpdated: "Automatización modificada", AutomationDeleted: "Automatización eliminada",
  AutomationEnabled: "Automatización activada", AutomationDisabled: "Automatización desactivada",
  CustomEntityCreated: "Objeto personalizado creado", CustomEntityUpdated: "Objeto personalizado modificado",
  CustomFieldCreated: "Campo personalizado creado", CustomFieldUpdated: "Campo personalizado modificado",
  DataImported: "Datos importados", DeliveryProofCreated: "Prueba de entrega registrada",
  EmployeeCreated: "Empleado creado", EmployeeUpdated: "Empleado actualizado", EmployeeDocumentDeleted: "Documento de empleado eliminado",
  IntelligenceQuery: "Consulta a la inteligencia artificial", RadarScanned: "Revisión automática de Radar",
  UserInvited: "Usuario invitado", MembershipUpdated: "Usuario modificado", MemberPasswordReset: "Contraseña de usuario restablecida",
  MemberPermissionsSaved: "Permisos de usuario cambiados", MemberPermissionsRestored: "Permisos de usuario restaurados al rol",
  PasswordChanged: "Contraseña cambiada", TwoFactorEnabled: "Verificación en dos pasos activada", TwoFactorDisabled: "Verificación en dos pasos desactivada",
  RoleSaved: "Rol guardado", RoleDeleted: "Rol eliminado", PaymentTermSaved: "Plazo de pago guardado", PaymentTermArchived: "Plazo de pago archivado",
  PayslipPaid: "Nómina marcada como pagada", PayslipUnpaid: "Nómina desmarcada como pagada", TaskDeleted: "Tarea eliminada",
  TimeOffRevoked: "Ausencia revocada", WorkflowChanged: "Flujo de estados modificado",
  "assembly_run.delete": "Ensamble eliminado", "production_time.delete": "Tiempo de ensamble eliminado", "production_run.delete": "Corrida de producción eliminada", "transport_cost.delete": "Costo de transporte eliminado",
};
/** Acciones genéricas ("create", "update"…) que se leen junto al tipo de registro */
const VERBS: Record<string, string> = {
  create: "Creación", update: "Actualización", adjust: "Ajuste", close: "Cierre", close_year: "Cierre de año", reverse: "Reversión",
  refund: "Devolución", cash_move: "Movimiento de efectivo", generate: "Generación", import: "Importación", start: "Inicio", finish: "Finalización",
};

const TYPES: Record<string, string> = {
  ...Object.fromEntries(Object.values(ENTITIES).map((e) => [e.type, e.label])),
  organization: "Empresa", membership: "Usuario", user: "Usuario", role: "Rol", module: "Aplicación", api_key: "Llave de API", webhook: "Webhook",
  automation: "Automatización", custom_entity: "Objeto personalizado", custom_field: "Campo personalizado", workflow: "Flujo de estados",
  payment_term: "Plazo de pago", payslip: "Nómina", time_off: "Ausencia", task: "Tarea", intelligence: "Inteligencia artificial", radar: "Radar",
  journal_entry: "Asiento contable", accounting_config: "Configuración contable", accounting_lock: "Cierre contable", pos_order: "Venta POS",
  pos_session: "Caja", loyalty_card: "Tarjeta de fidelización", loyalty_program: "Programa de fidelización", production_run: "Corrida de producción",
  assembly_run: "Ensamble", production_time: "Tiempo de ensamble", transport_cost: "Costo de transporte", approval: "Aprobación", edocument: "Documento electrónico",
  fin_expense: "Gasto", web_lead: "Solicitud web", sales_order: "Pedido", purchase_order: "Orden de compra",
};

/** Áreas para filtrar: cada una agrupa tipos de registro */
export const AUDIT_AREAS: { key: string; label: string; types: string[] }[] = [
  { key: "inventario", label: "Inventario y productos", types: ["product", "transfer"] },
  { key: "ventas", label: "Ventas y CRM", types: ["customer", "contact", "opportunity", "quote", "sales_order", "web_lead", "pos_order", "pos_session", "loyalty_card", "loyalty_program"] },
  { key: "compras", label: "Compras", types: ["supplier", "requisition", "purchase_order", "bill"] },
  { key: "facturacion", label: "Facturación, contabilidad e impuestos", types: ["invoice", "edocument", "journal_entry", "accounting_config", "accounting_lock", "fin_expense", "payment_term"] },
  { key: "produccion", label: "Producción y operaciones", types: ["production", "production_run", "assembly_run", "production_time", "transport_cost", "nonconformity"] },
  { key: "personas", label: "Talento humano", types: ["employee", "payslip", "time_off"] },
  { key: "seguridad", label: "Usuarios, roles y seguridad", types: ["user", "membership", "role"] },
  { key: "configuracion", label: "Configuración de la empresa", types: ["organization", "module", "api_key", "webhook", "automation", "custom_entity", "custom_field", "workflow"] },
];

export const actionLabel = (action: string, entityType: string) =>
  ACTIONS[action] ?? (VERBS[action] ? `${VERBS[action]} · ${typeLabel(entityType)}` : action.replace(/([a-z])([A-Z])/g, "$1 $2").replace(/[._]/g, " "));
export const typeLabel = (t: string) => TYPES[t] ?? (t.startsWith("x:") ? "Registro personalizado" : t.replace(/_/g, " "));

/** Tipos de acción cuyo nombre en español contiene el texto buscado */
export function actionsMatching(q: string): string[] {
  const s = q.toLocaleLowerCase("es");
  return [...Object.entries(ACTIONS).filter(([k, v]) => v.toLocaleLowerCase("es").includes(s) || k.toLowerCase().includes(s)).map(([k]) => k)];
}
export function typesMatching(q: string): string[] {
  const s = q.toLocaleLowerCase("es");
  return Object.entries(TYPES).filter(([k, v]) => v.toLocaleLowerCase("es").includes(s) || k.includes(s)).map(([k]) => k);
}

// ───────── Detalle legible ─────────
const KEY_LABELS: Record<string, string> = {
  number: "Número", sku: "Referencia", name: "Nombre", email: "Correo", role: "Rol", origin: "Origen", reason: "Motivo", year: "Año",
  question: "Pregunta", detected: "Alertas detectadas", total: "Total", amount: "Valor", status: "Estado", from: "De", to: "A",
  quantity: "Cantidad", qty: "Cantidad", url: "Dirección", label: "Nombre", period: "Periodo", rows: "Filas", created: "Creados", updated: "Actualizados",
};
const STOCK_TYPES: Record<string, string> = { ADJUST: "Ajuste de existencias", IN: "Entrada", OUT: "Salida", TRANSFER: "Traslado", RECEIPT: "Recepción", DELIVERY: "Entrega", INTERNAL: "Interno" };
const TRANSFER_KINDS: Record<string, string> = { INTERNAL: "Traslado interno", RECEIPT: "Recepción", DELIVERY: "Entrega", ADJUSTMENT: "Ajuste" };
const HIDDEN = new Set(["_depth", "backorderId", "id", "orderId", "cardId", "programId", "sessionId", "transitionId", "tool", "organizationId"]);
const ID_LIKE = /^c[a-z0-9]{20,}$/;

const fmt = (v: unknown): string | null => {
  if (v === null || v === undefined || v === "") return null;
  if (typeof v === "boolean") return v ? "Sí" : "No";
  if (typeof v === "number") return v.toLocaleString("es-CO", { maximumFractionDigits: 4 });
  if (typeof v === "string") return ID_LIKE.test(v) ? null : v.length > 120 ? `${v.slice(0, 117)}…` : v;
  if (Array.isArray(v)) return v.length ? `${v.length} elemento${v.length === 1 ? "" : "s"}` : null;
  return null;
};

/** Convierte los datos guardados del registro en frases cortas en español. */
export function describeChanges(action: string, raw: unknown): string[] {
  const c = (raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {}) as Record<string, unknown>;
  const out: string[] = [];
  const used = new Set<string>();
  const take = (...k: string[]) => k.forEach((x) => used.add(x));

  if (action === "StockMoved") {
    const kind = STOCK_TYPES[String(c.type)] ?? (c.type ? String(c.type) : "Movimiento");
    if (typeof c.before === "number" && typeof c.after === "number") {
      const diff = c.after - c.before;
      out.push(`${kind}: de ${fmt(c.before)} a ${fmt(c.after)} unidades (${diff >= 0 ? "+" : ""}${fmt(diff)})`);
    } else out.push(kind);
    if (c.transfer) out.push(`Documento ${c.transfer}`);
    take("type", "before", "after", "transfer");
  } else if (action === "TransferDone") {
    out.push(TRANSFER_KINDS[String(c.kind)] ?? "Traslado");
    if (c.number) out.push(`Número ${c.number}`);
    if (c.origin) out.push(`Origen: ${c.origin}`);
    take("kind", "number", "origin");
  } else if (Array.isArray(c.before) && Array.isArray(c.after)) {
    const before = new Set(c.before.map(String)), after = new Set(c.after.map(String));
    const added = [...after].filter((x) => !before.has(x)).length, removed = [...before].filter((x) => !after.has(x)).length;
    out.push(added || removed ? `${added} permiso${added === 1 ? "" : "s"} agregado${added === 1 ? "" : "s"}, ${removed} quitado${removed === 1 ? "" : "s"}` : "Sin cambios en permisos");
    take("before", "after");
  } else if (c.before && c.after && typeof c.before === "object" && typeof c.after === "object") {
    const b = c.before as Record<string, unknown>, a = c.after as Record<string, unknown>;
    for (const k of Object.keys(a)) {
      if (HIDDEN.has(k) || JSON.stringify(a[k]) === JSON.stringify(b[k])) continue;
      const from = fmt(b[k]), to = fmt(a[k]);
      if (to !== null || from !== null) out.push(`${KEY_LABELS[k] ?? k}: ${from ?? "vacío"} → ${to ?? "vacío"}`);
    }
    take("before", "after");
  }
  for (const [k, v] of Object.entries(c)) {
    if (used.has(k) || HIDDEN.has(k)) continue;
    const s = k === "detected" && typeof v === "number" ? String(v) : fmt(v);
    if (s !== null) out.push(`${KEY_LABELS[k] ?? k.replace(/([a-z])([A-Z])/g, "$1 $2").toLowerCase()}: ${s}`);
  }
  return out.slice(0, 6);
}

// ───────── Documento afectado: nombre/número y enlace ─────────
type Ref = { title: string; href?: string };
type Row = { entityType: string; entityId: string | null };

/** Resuelve en lote el nombre de cada registro afectado (una consulta por tipo). */
export async function resolveEntities(ctx: OrgContext, rows: Row[]): Promise<Map<string, Ref>> {
  const ids = new Map<string, Set<string>>();
  for (const r of rows) if (r.entityId) (ids.get(r.entityType) ?? ids.set(r.entityType, new Set()).get(r.entityType)!).add(r.entityId);
  const out = new Map<string, Ref>();
  const db = ctx.db;
  const list = (t: string) => ({ in: [...(ids.get(t) ?? [])] });
  const put = (t: string, id: string, title: string | null | undefined, href?: string) => {
    if (!title) return;
    out.set(`${t}:${id}`, { title, href: href && canOpen(ctx, href) ? href : undefined });
  };
  const path = (t: string, id: string) => ENTITIES[t]?.path(id);

  const jobs: Promise<void>[] = [];
  const when = (t: string, fn: () => Promise<void>) => { if (ids.get(t)?.size) jobs.push(fn()); };
  const byNumber = (t: string, find: (w: { id: { in: string[] } }) => Promise<{ id: string; number: string | null }[]>, prefix = "") =>
    when(t, async () => { for (const r of await find({ id: list(t) })) put(t, r.id, r.number ? `${prefix}${r.number}` : null, path(t, r.id)); });

  when("product", async () => { for (const p of await db.product.findMany({ where: { id: list("product") }, select: { id: true, name: true, sku: true } })) put("product", p.id, `${p.name}${p.sku ? ` (${p.sku})` : ""}`, path("product", p.id)); });
  byNumber("transfer", (w) => db.transfer.findMany({ where: w, select: { id: true, number: true } }));
  byNumber("quote", (w) => db.quote.findMany({ where: w, select: { id: true, number: true } }));
  byNumber("invoice", (w) => db.invoice.findMany({ where: w, select: { id: true, number: true } }));
  byNumber("sales_order", (w) => db.salesOrder.findMany({ where: w, select: { id: true, number: true } }));
  byNumber("purchase_order", (w) => db.purchaseOrder.findMany({ where: w, select: { id: true, number: true } }));
  byNumber("bill", (w) => db.bill.findMany({ where: w, select: { id: true, number: true } }));
  byNumber("requisition", (w) => db.requisition.findMany({ where: w, select: { id: true, number: true } }));
  byNumber("production", (w) => db.productionOrder.findMany({ where: w, select: { id: true, number: true } }));
  byNumber("edocument", (w) => db.eDocument.findMany({ where: w, select: { id: true, number: true } }));
  byNumber("journal_entry", (w) => db.journalEntry.findMany({ where: w, select: { id: true, number: true } }));
  byNumber("pos_order", (w) => db.posOrder.findMany({ where: w, select: { id: true, number: true } }));
  byNumber("pos_session", (w) => db.posSession.findMany({ where: w, select: { id: true, number: true } }));
  const byName = (t: string, find: (w: { id: { in: string[] } }) => Promise<{ id: string; name: string }[]>, href?: string) =>
    when(t, async () => { for (const r of await find({ id: list(t) })) put(t, r.id, r.name, href ?? path(t, r.id)); });
  byName("customer", (w) => db.customer.findMany({ where: w, select: { id: true, name: true } }));
  byName("contact", (w) => db.contact.findMany({ where: w, select: { id: true, name: true } }));
  byName("supplier", (w) => db.supplier.findMany({ where: w, select: { id: true, name: true } }));
  byName("employee", (w) => db.employee.findMany({ where: w, select: { id: true, name: true } }));
  byName("role", (w) => db.role.findMany({ where: w, select: { id: true, name: true } }), "/settings/roles");
  byName("automation", (w) => db.automation.findMany({ where: w, select: { id: true, name: true } }), "/studio/automations");
  byName("payment_term", (w) => db.paymentTerm.findMany({ where: w, select: { id: true, name: true } }));
  const byTitle = (t: string, find: (w: { id: { in: string[] } }) => Promise<{ id: string; title: string }[]>) =>
    when(t, async () => { for (const r of await find({ id: list(t) })) put(t, r.id, r.title, path(t, r.id)); });
  byTitle("opportunity", (w) => db.opportunity.findMany({ where: w, select: { id: true, title: true } }));
  byTitle("knowledge", (w) => db.knowledgeItem.findMany({ where: w, select: { id: true, title: true } }));
  byTitle("task", (w) => db.task.findMany({ where: w, select: { id: true, title: true } }));
  byTitle("nonconformity", (w) => db.nonconformity.findMany({ where: w, select: { id: true, title: true } }));
  when("membership", async () => {
    for (const m of await db.membership.findMany({ where: { id: list("membership") }, select: { id: true, user: { select: { name: true } } } })) put("membership", m.id, m.user.name, "/settings/users");
  });
  when("user", async () => {
    // Usuario es global: solo se consultan los que ya aparecen en la auditoría de esta empresa
    for (const u of await prisma.user.findMany({ where: { id: list("user") }, select: { id: true, name: true } })) put("user", u.id, u.name, "/settings/users");
  });
  for (const id of ids.get("module") ?? []) put("module", id, MODULE_LABEL[id] ?? id, "/settings/modules");
  for (const id of ids.get("organization") ?? []) if (id === ctx.orgId) put("organization", id, ctx.org.name, "/settings");

  await Promise.all(jobs);
  return out;
}

/** Nombre de quien hizo cada acción; las personas que no son de la empresa son del equipo de Workezt. */
export async function actorNames(ctx: OrgContext, actorIds: (string | null)[], members: Map<string, string>): Promise<Map<string, string>> {
  const missing = [...new Set(actorIds.filter((a): a is string => !!a && !members.has(a)))];
  const names = new Map(members);
  if (missing.length) {
    for (const u of await prisma.user.findMany({ where: { id: { in: missing } }, select: { id: true, name: true, isPlatformAdmin: true } })) {
      names.set(u.id, u.isPlatformAdmin ? `${u.name} (equipo Workezt)` : u.name);
    }
  }
  return names;
}

// ───────── Filtros (pantalla y descarga) ─────────
export type AuditFilters = { q: string; person: string; area: string; from: string; to: string };
const DAY = /^\d{4}-\d{2}-\d{2}$/;
// Fecha real del calendario (2026-02-31 no existe y rompería la consulta)
const isDay = (s: string) => DAY.test(s) && new Date(`${s}T00:00:00Z`).toISOString().startsWith(s);

export function readFilters(get: (k: string) => string | null | undefined): AuditFilters {
  const v = (k: string) => (get(k) ?? "").trim();
  return { q: v("q").slice(0, 80), person: v("usuario"), area: v("area"), from: isDay(v("desde")) ? v("desde") : "", to: isDay(v("hasta")) ? v("hasta") : "" };
}

/** Condición de Prisma para los filtros; las fechas se leen en hora de Colombia. */
export function auditWhere(f: AuditFilters) {
  const and: object[] = [];
  if (f.person === "sistema") and.push({ actorId: null });
  else if (f.person) and.push({ actorId: f.person });
  const area = AUDIT_AREAS.find((a) => a.key === f.area);
  if (area) and.push({ entityType: { in: area.types } });
  if (f.from || f.to) and.push({ createdAt: { ...(f.from ? { gte: new Date(`${f.from}T00:00:00-05:00`) } : {}), ...(f.to ? { lt: new Date(new Date(`${f.to}T00:00:00-05:00`).getTime() + 86_400_000) } : {}) } });
  if (f.q) {
    const acts = actionsMatching(f.q), types = typesMatching(f.q);
    and.push({ OR: [
      { action: { contains: f.q, mode: "insensitive" as const } },
      ...(acts.length ? [{ action: { in: acts } }] : []),
      ...(types.length ? [{ entityType: { in: types } }] : []),
      { entityId: f.q },
    ] });
  }
  return and.length ? { AND: and } : {};
}

export const filterParams = (f: AuditFilters) =>
  Object.fromEntries(Object.entries({ q: f.q, usuario: f.person, area: f.area, desde: f.from, hasta: f.to }).filter(([, v]) => v)) as Record<string, string>;

/** Nombre guardado en el propio registro (número, referencia o nombre), útil cuando el documento ya se borró. */
export function savedTitle(raw: unknown): string | null {
  const c = (raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {}) as Record<string, unknown>;
  for (const k of ["number", "sku", "name", "title", "email"]) if (typeof c[k] === "string" && c[k]) return c[k] as string;
  return null;
}
