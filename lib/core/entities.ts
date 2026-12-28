import type { TenantDb } from "./db";
import { formOf as sstFormOf } from "@/lib/apps/sst/catalog";

/**
 * Registro de entidades de negocio. Es el contrato que usan los motores genéricos
 * (Custom Fields, Workflows, Rules, Automations, Import, Search, Radar, Intelligence)
 * para trabajar con cualquier entidad sin conocerla de antemano.
 */
export type FieldMeta = {
  key: string;
  label: string;
  type: "text" | "number" | "currency" | "date" | "email" | "phone" | "boolean";
  required?: boolean;
  importable?: boolean;
};

export type EntityDef = {
  type: string;
  label: string;
  labelPlural: string;
  module: string;
  readPermission: string;
  writePermission: string;
  /** Admite campos personalizados (columna JSON `customFields`). */
  customizable: boolean;
  /** Tiene ciclo de vida gobernado por el Workflow Engine (columna `status`). */
  hasWorkflow: boolean;
  fields: FieldMeta[];
  path: (id: string) => string;
  /** Eventos de dominio emitidos al llegar a cierto estado. */
  statusEvents?: Record<string, string>;
  load: (db: TenantDb, id: string) => Promise<Record<string, unknown> | null>;
  /** `from`: el estado que leyó quien cambia; si la entidad lo usa, solo cambia si sigue en él. */
  setStatus?: (db: TenantDb, id: string, status: string, from?: string) => Promise<void>;
  title: (row: Record<string, unknown>) => string;
  search?: (db: TenantDb, q: string) => Promise<{ id: string; title: string; subtitle?: string }[]>;
};

/** Alguien cambió el estado entre que se leyó y se guardó: no se hizo nada. */
export class StatusChangedError extends Error {
  constructor() { super("El registro cambió de estado mientras tanto. Revisa el estado actual."); }
}

/** Convierte Decimals y fechas a valores planos para condiciones y JSON. */
export function plain<T>(row: T): Record<string, unknown> {
  return JSON.parse(JSON.stringify(row, (_k, v) => (v && typeof v === "object" && "toNumber" in v ? v.toNumber() : v)));
}

const contains = (q: string) => ({ contains: q, mode: "insensitive" as const });

export const ENTITIES: Record<string, EntityDef> = {
  customer: {
    type: "customer", label: "Cliente", labelPlural: "Clientes", module: "crm",
    readPermission: "crm.customers.read", writePermission: "crm.customers.write",
    customizable: true, hasWorkflow: false,
    fields: [
      { key: "name", label: "Nombre / Razón social", type: "text", required: true, importable: true },
      { key: "taxId", label: "NIT / Documento", type: "text", importable: true },
      { key: "email", label: "Email", type: "email", importable: true },
      { key: "phone", label: "Teléfono", type: "phone", importable: true },
      { key: "city", label: "Ciudad", type: "text", importable: true },
      { key: "address", label: "Dirección", type: "text", importable: true },
      { key: "mobile", label: "Celular", type: "phone", importable: true },
      { key: "website", label: "Sitio web", type: "text", importable: true },
      { key: "industry", label: "Sector / actividad", type: "text", importable: true },
      { key: "legalRepName", label: "Representante legal", type: "text", importable: true },
      { key: "legalRepId", label: "Documento del representante legal", type: "text", importable: true },
      { key: "source", label: "Origen (cómo llegó)", type: "text", importable: true },
      { key: "notes", label: "Notas", type: "text", importable: true },
    ],
    path: (id) => `/crm/customers/${id}`,
    load: async (db, id) => { const r = await db.customer.findUnique({ where: { id } }); return r && plain(r); },
    title: (r) => String(r.name),
    search: async (db, q) =>
      (await db.customer.findMany({ where: { OR: [{ name: contains(q) }, { taxId: contains(q) }, { email: contains(q) }] }, take: 8 }))
        .map((c) => ({ id: c.id, title: c.name, subtitle: [c.taxId, c.city].filter(Boolean).join(" · ") })),
  },
  contact: {
    type: "contact", label: "Contacto", labelPlural: "Contactos", module: "crm",
    readPermission: "crm.customers.read", writePermission: "crm.customers.write",
    customizable: true, hasWorkflow: false,
    fields: [
      { key: "name", label: "Nombre", type: "text", required: true, importable: true },
      { key: "email", label: "Email", type: "email", importable: true },
      { key: "phone", label: "Teléfono", type: "phone", importable: true },
      { key: "position", label: "Cargo", type: "text", importable: true },
    ],
    path: () => `/crm/customers`,
    load: async (db, id) => { const r = await db.contact.findUnique({ where: { id } }); return r && plain(r); },
    title: (r) => String(r.name),
  },
  opportunity: {
    type: "opportunity", label: "Oportunidad", labelPlural: "Oportunidades", module: "crm",
    readPermission: "crm.opportunities.read", writePermission: "crm.opportunities.write",
    customizable: true, hasWorkflow: true,
    statusEvents: { won: "OpportunityWon", lost: "OpportunityLost" },
    fields: [
      { key: "title", label: "Título", type: "text", required: true },
      { key: "amount", label: "Valor", type: "currency" },
    ],
    path: (id) => (id ? `/crm/opportunities/${id}` : `/crm/opportunities`),
    load: async (db, id) => { const r = await db.opportunity.findUnique({ where: { id }, include: { customer: true } }); return r && plain(r); },
    // Ganada/perdida guardan cuándo (para tasa de cierre, ciclo de venta y análisis); otra etapa las limpia.
    // La probabilidad escrita a mano era para la etapa anterior: al cambiar de etapa vuelve a la de la etapa.
    setStatus: async (db, id, status) => { await db.opportunity.update({ where: { id }, data: { status, probability: null, lastActivityAt: new Date(), wonAt: status === "won" ? new Date() : null, lostAt: status === "lost" ? new Date() : null } }); },
    title: (r) => String(r.title),
    search: async (db, q) =>
      (await db.opportunity.findMany({ where: { title: contains(q) }, take: 8 })).map((o) => ({ id: o.id, title: o.title })),
  },
  quote: {
    type: "quote", label: "Cotización", labelPlural: "Cotizaciones", module: "sales",
    readPermission: "sales.quotes.read", writePermission: "sales.quotes.write",
    customizable: true, hasWorkflow: true,
    statusEvents: { sent: "QuoteSent", approved: "QuoteApproved", rejected: "QuoteRejected", converted: "SalesOrderConfirmed" },
    fields: [
      { key: "number", label: "Número", type: "text" },
      { key: "total", label: "Total", type: "currency" },
      { key: "subtotal", label: "Subtotal", type: "currency" },
    ],
    path: (id) => `/sales/quotes/${id}`,
    load: async (db, id) => { const r = await db.quote.findUnique({ where: { id }, include: { customer: true, lines: true } }); return r && plain(r); },
    setStatus: async (db, id, status) => { await db.quote.update({ where: { id }, data: { status } }); },
    title: (r) => `Cotización ${r.number}`,
    search: async (db, q) =>
      (await db.quote.findMany({ where: { OR: [{ number: contains(q) }, { customer: { name: contains(q) } }] }, include: { customer: true }, take: 8 }))
        .map((x) => ({ id: x.id, title: `Cotización ${x.number}`, subtitle: x.customer.name })),
  },
  product: {
    type: "product", label: "Producto", labelPlural: "Productos", module: "products",
    readPermission: "products.read", writePermission: "products.write",
    customizable: true, hasWorkflow: false,
    fields: [
      { key: "sku", label: "SKU", type: "text", required: true, importable: true },
      { key: "barcode", label: "Código de barras", type: "text", importable: true },
      { key: "name", label: "Nombre", type: "text", required: true, importable: true },
      { key: "category", label: "Categoría", type: "text", importable: true },
      { key: "unit", label: "Unidad", type: "text", importable: true },
      { key: "price", label: "Precio", type: "currency", importable: true },
      { key: "cost", label: "Costo", type: "currency", importable: true },
      { key: "taxRate", label: "IVA %", type: "number", importable: true },
      { key: "stock", label: "Existencia", type: "number", importable: true },
      { key: "minStock", label: "Stock mínimo", type: "number", importable: true },
    ],
    path: (id) => `/products/${id}`,
    load: async (db, id) => { const r = await db.product.findUnique({ where: { id } }); return r && plain(r); },
    title: (r) => `${r.sku} · ${r.name}`,
    search: async (db, q) =>
      (await db.product.findMany({ where: { OR: [{ name: contains(q) }, { sku: contains(q) }] }, take: 8 }))
        .map((p) => ({ id: p.id, title: p.name, subtitle: p.sku })),
  },
  supplier: {
    type: "supplier", label: "Proveedor", labelPlural: "Proveedores", module: "purchasing",
    readPermission: "purchasing.read", writePermission: "purchasing.write",
    customizable: true, hasWorkflow: false,
    fields: [
      { key: "name", label: "Nombre", type: "text", required: true, importable: true },
      { key: "taxId", label: "NIT", type: "text", importable: true },
      { key: "email", label: "Email", type: "email", importable: true },
      { key: "phone", label: "Teléfono", type: "phone", importable: true },
      { key: "city", label: "Ciudad", type: "text", importable: true },
      { key: "address", label: "Dirección", type: "text", importable: true },
      { key: "mobile", label: "Celular", type: "phone", importable: true },
      { key: "website", label: "Sitio web", type: "text", importable: true },
      { key: "industry", label: "Sector / actividad", type: "text", importable: true },
      { key: "legalRepName", label: "Representante legal", type: "text", importable: true },
      { key: "legalRepId", label: "Documento del representante legal", type: "text", importable: true },
      { key: "contactName", label: "Nombre del contacto", type: "text", importable: true },
      { key: "contactPosition", label: "Cargo del contacto", type: "text", importable: true },
      { key: "contactEmail", label: "Correo del contacto", type: "email", importable: true },
      { key: "contactPhone", label: "Teléfono del contacto", type: "phone", importable: true },
      { key: "bankName", label: "Banco", type: "text", importable: true },
      { key: "bankAccountType", label: "Tipo de cuenta (AHORROS o CORRIENTE)", type: "text", importable: true },
      { key: "bankAccountNumber", label: "Número de cuenta", type: "text", importable: true },
      { key: "bankAccountHolder", label: "Titular de la cuenta", type: "text", importable: true },
      { key: "notes", label: "Notas", type: "text", importable: true },
    ],
    path: (id) => `/purchasing/suppliers/${id}`,
    load: async (db, id) => { const r = await db.supplier.findUnique({ where: { id } }); return r && plain(r); },
    title: (r) => String(r.name),
    search: async (db, q) =>
      (await db.supplier.findMany({ where: { name: contains(q) }, take: 8 })).map((s) => ({ id: s.id, title: s.name, subtitle: s.taxId ?? undefined })),
  },
  invoice: {
    type: "invoice", label: "Factura", labelPlural: "Facturas", module: "invoicing",
    readPermission: "invoicing.read", writePermission: "invoicing.write",
    customizable: false, hasWorkflow: false,
    fields: [{ key: "number", label: "Número", type: "text" }, { key: "total", label: "Total", type: "currency" }],
    path: (id) => (id ? `/invoicing/${id}` : `/invoicing`),
    load: async (db, id) => { const r = await db.invoice.findUnique({ where: { id }, include: { customer: true } }); return r && plain(r); },
    title: (r) => `Factura ${r.number}`,
  },
  nonconformity: {
    type: "nonconformity", label: "No conformidad", labelPlural: "No conformidades", module: "quality",
    readPermission: "quality.read", writePermission: "quality.write",
    customizable: true, hasWorkflow: false,
    fields: [{ key: "title", label: "Título", type: "text", required: true }],
    path: (id) => (id ? `/quality/${id}` : "/quality/nc"),
    load: async (db, id) => { const r = await db.nonconformity.findUnique({ where: { id }, include: { supplier: true } }); return r && plain(r); },
    title: (r) => `${r.code} · ${r.title}`,
  },
  // Auditoría interna de Calidad: sus evidencias se adjuntan como «att:quality_audit» (lib/apps/quality/audits.ts)
  quality_audit: {
    type: "quality_audit", label: "Auditoría interna", labelPlural: "Auditorías internas", module: "quality",
    readPermission: "quality.read", writePermission: "quality.write",
    customizable: false, hasWorkflow: false,
    fields: [{ key: "title", label: "Título", type: "text", required: true }],
    path: (id) => (id ? `/quality/auditorias/${id}` : "/quality/auditorias"),
    load: async (db, id) => { const r = await db.qualityAudit.findUnique({ where: { id } }); return r && plain(r); },
    title: (r) => `${r.code} · ${r.title}`,
  },
  employee: {
    type: "employee", label: "Colaborador", labelPlural: "Colaboradores", module: "hr",
    readPermission: "hr.employees.read", writePermission: "hr.employees.write",
    customizable: true, hasWorkflow: false,
    fields: [
      { key: "name", label: "Nombre", type: "text", required: true, importable: true },
      { key: "email", label: "Email", type: "email", importable: true },
      { key: "position", label: "Cargo", type: "text", required: true, importable: true },
      { key: "documentNumber", label: "Documento", type: "text", importable: true },
      { key: "phone", label: "Teléfono", type: "phone", importable: true },
      { key: "site", label: "Sede", type: "text", importable: true },
      { key: "hireDate", label: "Fecha de ingreso", type: "date", required: true, importable: true },
      { key: "salaryAmount", label: "Salario base", type: "currency", importable: true },
    ],
    path: (id) => `/hr/employees/${id}`,
    load: async (db, id) => { const r = await db.employee.findUnique({ where: { id } }); return r && plain(r); },
    title: (r) => String(r.name),
  },
  knowledge: {
    type: "knowledge", label: "Conocimiento", labelPlural: "Conocimiento", module: "knowledge",
    readPermission: "knowledge.read", writePermission: "knowledge.write",
    customizable: false, hasWorkflow: false,
    fields: [{ key: "title", label: "Título", type: "text", required: true }],
    path: (id) => `/knowledge/${id}`,
    load: async (db, id) => { const r = await db.knowledgeItem.findUnique({ where: { id } }); return r && plain(r); },
    title: (r) => String(r.title),
    search: async (db, q) =>
      (await db.knowledgeItem.findMany({ where: { OR: [{ title: contains(q) }, { body: contains(q) }] }, take: 8 }))
        .map((k) => ({ id: k.id, title: k.title, subtitle: k.type })),
  },
  requisition: {
    type: "requisition", label: "Requisición", labelPlural: "Requisiciones", module: "purchasing",
    readPermission: "purchasing.requisitions.read", writePermission: "purchasing.requisitions.write",
    customizable: true, hasWorkflow: true,
    statusEvents: { submitted: "RequisitionSubmitted", approved: "RequisitionApproved", rejected: "RequisitionRejected" },
    fields: [{ key: "number", label: "Número", type: "text" }, { key: "area", label: "Área", type: "text" }],
    path: (id) => `/purchasing/requisitions/${id}`,
    load: async (db, id) => { const r = await db.requisition.findUnique({ where: { id }, include: { lines: true } }); return r && plain(r); },
    setStatus: async (db, id, status) => { await db.requisition.update({ where: { id }, data: { status } }); },
    title: (r) => `Requisición ${r.number}`,
    search: async (db, q) => (await db.requisition.findMany({ where: { OR: [{ number: contains(q) }, { area: contains(q) }] }, take: 8 }))
      .map((r) => ({ id: r.id, title: `Requisición ${r.number}`, subtitle: r.area ?? undefined })),
  },
  purchase_order: {
    type: "purchase_order", label: "Orden de compra", labelPlural: "Órdenes de compra", module: "purchasing",
    readPermission: "purchasing.read", writePermission: "purchasing.write",
    customizable: true, hasWorkflow: true,
    statusEvents: { purchase: "PurchaseOrderConfirmed", received: "PurchaseOrderReceived", canceled: "PurchaseOrderCanceled" },
    fields: [{ key: "number", label: "Número", type: "text" }, { key: "total", label: "Total", type: "currency" }, { key: "subtotal", label: "Subtotal", type: "currency" }],
    path: (id) => `/purchasing/orders/${id}`,
    load: async (db, id) => { const r = await db.purchaseOrder.findUnique({ where: { id }, include: { supplier: true, lines: true } }); return r && plain(r); },
    setStatus: async (db, id, status) => {
      await db.purchaseOrder.update({ where: { id }, data: { status, ...(status === "purchase" ? { confirmedAt: new Date() } : {}) } });
      // Al confirmar, el precio pactado queda en la lista de precios del proveedor
      if (status === "purchase") await (await import("@/lib/apps/supplier-prices")).learnSupplierPrices(db, id);
    },
    title: (r) => `Orden de compra ${r.number}`,
    search: async (db, q) => (await db.purchaseOrder.findMany({ where: { OR: [{ number: contains(q) }, { supplier: { name: contains(q) } }] }, include: { supplier: true }, take: 8 }))
      .map((r) => ({ id: r.id, title: `OC ${r.number}`, subtitle: r.supplier.name })),
  },
  transfer: {
    type: "transfer", label: "Transferencia", labelPlural: "Transferencias", module: "inventory",
    readPermission: "inventory.read", writePermission: "inventory.write",
    customizable: false, hasWorkflow: false,
    fields: [{ key: "number", label: "Número", type: "text" }],
    path: (id) => `/inventory/transfers/${id}`,
    load: async (db, id) => { const r = await db.transfer.findUnique({ where: { id }, include: { lines: true, operationType: true } }); return r && plain(r); },
    title: (r) => String(r.number),
    search: async (db, q) => (await db.transfer.findMany({ where: { OR: [{ number: contains(q) }, { origin: contains(q) }, { partnerName: contains(q) }] }, take: 8 }))
      .map((r) => ({ id: r.id, title: r.number, subtitle: [r.origin, r.partnerName].filter(Boolean).join(" · ") })),
  },
  production: {
    type: "production", label: "Orden de producción", labelPlural: "Órdenes de producción", module: "manufacturing",
    readPermission: "manufacturing.read", writePermission: "manufacturing.write",
    customizable: true, hasWorkflow: true,
    statusEvents: { confirmed: "ProductionConfirmed", in_progress: "ProductionStarted", done: "ProductionCompleted" },
    fields: [{ key: "number", label: "Número", type: "text" }, { key: "quantity", label: "Cantidad", type: "number" }],
    path: (id) => `/manufacturing/orders/${id}`,
    load: async (db, id) => { const r = await db.productionOrder.findUnique({ where: { id }, include: { components: true } }); return r && plain(r); },
    setStatus: async (db, id, status, from) => {
      // Solo cambia si sigue en el estado leído: cerrar, cancelar y producir a la vez no se pisan.
      // Una orden con unidades producidas no se cancela (se cierra por lo hecho).
      const changed = await db.productionOrder.updateMany({
        where: { id, ...(from !== undefined ? { status: from } : {}), ...(status === "canceled" ? { producedQty: 0 } : {}) },
        data: { status, ...(status === "in_progress" ? { startedAt: new Date() } : {}), ...(status === "done" ? { doneAt: new Date() } : {}) },
      });
      if (changed.count !== 1) {
        const { ValidationError } = await import("@/lib/apps/crm");
        const mo = await db.productionOrder.findUnique({ where: { id }, select: { status: true, producedQty: true } });
        if (status === "canceled" && mo && mo.status === from && Number(mo.producedQty) > 0) throw new ValidationError({ status: `Esta orden ya tiene ${Number(mo.producedQty)} unidades producidas: no se cancela, ciérrala por lo hecho` });
        throw new ValidationError({ status: "La orden cambió mientras tanto, recarga la página" });
      }
    },
    title: (r) => `Producción ${r.number}`,
    search: async (db, q) => (await db.productionOrder.findMany({ where: { OR: [{ number: contains(q) }, { origin: contains(q) }] }, take: 8 }))
      .map((r) => ({ id: r.id, title: `Producción ${r.number}`, subtitle: r.origin ?? undefined })),
  },
  sales_order: {
    type: "sales_order", label: "Pedido de venta", labelPlural: "Pedidos de venta", module: "sales",
    readPermission: "sales.quotes.read", writePermission: "sales.quotes.write",
    customizable: true, hasWorkflow: true,
    statusEvents: { done: "SalesOrderDone", canceled: "SalesOrderCanceled" },
    fields: [{ key: "number", label: "Número", type: "text" }, { key: "total", label: "Total", type: "currency" }],
    path: (id) => `/sales/orders/${id}`,
    load: async (db, id) => { const r = await db.salesOrder.findUnique({ where: { id }, include: { customer: true, lines: true } }); return r && plain(r); },
    setStatus: async (db, id, status) => { await db.salesOrder.update({ where: { id }, data: { status } }); },
    title: (r) => `Pedido ${r.number}`,
    search: async (db, q) => (await db.salesOrder.findMany({ where: { OR: [{ number: contains(q) }, { customer: { name: contains(q) } }] }, include: { customer: true }, take: 8 }))
      .map((r) => ({ id: r.id, title: `Pedido ${r.number}`, subtitle: r.customer.name })),
  },
  bill: {
    type: "bill", label: "Factura de proveedor", labelPlural: "Facturas de proveedor", module: "invoicing",
    readPermission: "invoicing.read", writePermission: "invoicing.write",
    customizable: false, hasWorkflow: false,
    fields: [{ key: "number", label: "Número", type: "text" }, { key: "total", label: "Total", type: "currency" }],
    path: () => `/invoicing/bills`,
    load: async (db, id) => { const r = await db.bill.findUnique({ where: { id }, include: { supplier: true } }); return r && plain(r); },
    title: (r) => `Factura proveedor ${r.number}`,
  },
  helpdesk_ticket: {
    type: "helpdesk_ticket", label: "Ticket", labelPlural: "Tickets", module: "helpdesk",
    readPermission: "helpdesk.read", writePermission: "helpdesk.write",
    customizable: false, hasWorkflow: false,
    fields: [{ key: "number", label: "Número", type: "text" }, { key: "subject", label: "Asunto", type: "text" }],
    path: (id) => (id ? `/helpdesk/tickets/${id}` : "/helpdesk/tickets"),
    // Trae los agentes del equipo para que canTouchRecord aplique «solo asignados o de mis equipos»
    load: async (db, id) => { const r = await db.helpdeskTicket.findUnique({ where: { id }, include: { team: { select: { memberIds: true } } } }); return r && plain(r); },
    title: (r) => `${r.number} · ${r.subject}`,
  },
  /** Gasto de Finanzas: solo para adjuntar el soporte (factura, recibo, cuenta de cobro). */
  fin_expense: {
    type: "fin_expense", label: "Gasto", labelPlural: "Gastos", module: "finance",
    readPermission: "finance.read", writePermission: "finance.write",
    customizable: false, hasWorkflow: false,
    fields: [{ key: "description", label: "Descripción", type: "text" }, { key: "vendor", label: "Proveedor", type: "text" }, { key: "amount", label: "Valor", type: "currency" }],
    path: (id) => (id ? `/finance/expenses/${id}` : "/finance/expenses"),
    load: async (db, id) => { const r = await db.finExpense.findUnique({ where: { id } }); return r && plain(r); },
    title: (r) => `Gasto ${r.description || r.vendor || ""}`.trim(),
  },
  /** Anticipo a un colaborador: se aprueba en Aprobaciones (setStatus solo acepta la decisión registrada). */
  employee_advance: {
    type: "employee_advance", label: "Anticipo", labelPlural: "Anticipos", module: "finance",
    readPermission: "finance.read", writePermission: "finance.write",
    customizable: false, hasWorkflow: false,
    fields: [{ key: "number", label: "Número", type: "text" }, { key: "purpose", label: "Para qué", type: "text" }, { key: "amount", label: "Valor", type: "currency" }],
    path: (id) => (id ? `/finance/reports/advances/${id}` : "/finance/reports/advances"),
    load: async (db, id) => {
      const r = await db.employeeAdvance.findUnique({ where: { id } });
      if (!r) return null;
      const e = await db.employee.findUnique({ where: { id: r.employeeId }, select: { name: true } });
      return plain({ ...r, total: r.amount, employeeName: e?.name ?? "", notes: r.purpose });
    },
    setStatus: async (db, id, status) => (await import("@/lib/apps/expense-reports")).onApprovalStatus(db, "employee_advance", id, status),
    title: (r) => `Anticipo ${r.number}${r.employeeName ? ` · ${r.employeeName}` : ""}`,
  },
  /** Legalización de gastos: al aprobarse crea los gastos de Finanzas con su asiento y cruza el anticipo. */
  expense_report: {
    type: "expense_report", label: "Legalización de gastos", labelPlural: "Legalizaciones de gastos", module: "finance",
    readPermission: "finance.read", writePermission: "finance.write",
    customizable: false, hasWorkflow: false,
    fields: [{ key: "number", label: "Número", type: "text" }, { key: "title", label: "Nombre", type: "text" }, { key: "total", label: "Total", type: "currency" }],
    path: (id) => (id ? `/finance/reports/${id}` : "/finance/reports"),
    load: async (db, id) => {
      const r = await db.expenseReport.findUnique({ where: { id }, include: { lines: { orderBy: { spentOn: "asc" } } } });
      if (!r) return null;
      const e = await db.employee.findUnique({ where: { id: r.employeeId }, select: { name: true } });
      return plain({ ...r, employeeName: e?.name ?? "", notes: r.title, lines: r.lines.map((l) => ({ description: `${l.vendor}${l.description ? ` · ${l.description}` : ""}`, quantity: 1, total: l.amount })) });
    },
    setStatus: async (db, id, status) => (await import("@/lib/apps/expense-reports")).onApprovalStatus(db, "expense_report", id, status),
    title: (r) => `Legalización ${r.number}${r.employeeName ? ` · ${r.employeeName}` : ""}`,
  },
  /** Gasto de una legalización: solo para el soporte (factura o recibo). */
  expense_report_line: {
    type: "expense_report_line", label: "Gasto de legalización", labelPlural: "Gastos de legalización", module: "finance",
    readPermission: "finance.read", writePermission: "finance.write",
    customizable: false, hasWorkflow: false,
    fields: [{ key: "description", label: "Descripción", type: "text" }, { key: "amount", label: "Valor", type: "currency" }],
    path: () => "/finance/reports",
    load: async (db, id) => { const r = await db.expenseReportLine.findUnique({ where: { id } }); return r && plain(r); },
    title: (r) => `Gasto ${r.vendor || r.description || ""}`.trim(),
  },
  /** Vale de caja menor: solo para el soporte. */
  petty_cash_voucher: {
    type: "petty_cash_voucher", label: "Vale de caja menor", labelPlural: "Vales de caja menor", module: "finance",
    readPermission: "finance.read", writePermission: "finance.write",
    customizable: false, hasWorkflow: false,
    fields: [{ key: "number", label: "Número", type: "text" }, { key: "amount", label: "Valor", type: "currency" }],
    path: () => "/finance/petty-cash",
    load: async (db, id) => { const r = await db.pettyCashVoucher.findUnique({ where: { id } }); return r && plain(r); },
    title: (r) => `Vale ${r.number}`,
  },
  /** Reembolso de caja menor: al aprobarse, los vales se vuelven gastos y el banco repone el fondo. */
  petty_cash_replenishment: {
    type: "petty_cash_replenishment", label: "Reembolso de caja menor", labelPlural: "Reembolsos de caja menor", module: "finance",
    readPermission: "finance.read", writePermission: "finance.write",
    customizable: false, hasWorkflow: false,
    fields: [{ key: "number", label: "Número", type: "text" }, { key: "total", label: "Total", type: "currency" }],
    path: () => "/finance/petty-cash",
    load: async (db, id) => {
      const r = await db.pettyCashReplenishment.findUnique({ where: { id } });
      if (!r) return null;
      const [f, vs] = await Promise.all([
        db.pettyCashFund.findUnique({ where: { id: r.fundId }, select: { name: true } }),
        db.pettyCashVoucher.findMany({ where: { replenishmentId: r.id }, orderBy: { spentOn: "asc" }, take: 100 }),
      ]);
      return plain({ ...r, fundName: f?.name ?? "", lines: vs.map((v) => ({ description: `${v.number} · ${v.vendor}${v.description ? ` · ${v.description}` : ""}`, quantity: 1, total: v.amount })) });
    },
    setStatus: async (db, id, status) => (await import("@/lib/apps/expense-reports")).onApprovalStatus(db, "petty_cash_replenishment", id, status),
    title: (r) => `Reembolso ${r.number}${r.fundName ? ` · ${r.fundName}` : ""}`,
  },
  /**
   * Registro del SG-SST: para adjuntar soportes (FURAT, radicado de la ARL, actas firmadas) y para el historial.
   * `load` lee solo dentro de la empresa (tenantDb) y no devuelve las respuestas del formato: solo código, formato,
   * estado y si es confidencial. canTouchRecord (lib/apps/crm.ts) pide sst.confidential para los formatos confidenciales.
   */
  sst_record: {
    type: "sst_record", label: "Registro de SG-SST", labelPlural: "Registros de SG-SST", module: "sst",
    readPermission: "sst.read", writePermission: "sst.write",
    customizable: false, hasWorkflow: false,
    fields: [{ key: "code", label: "Código", type: "text" }],
    path: (id) => (id ? `/sst/records/${id}` : "/sst"),
    load: async (db, id) => {
      const r = await db.sstRecord.findUnique({ where: { id }, select: { id: true, code: true, formKey: true, status: true, date: true } });
      if (!r) return null;
      return plain({ ...r, sensitive: !!sstFormOf(r.formKey)?.sensitive });
    },
    title: (r) => `Registro SG-SST ${r.code}`,
  },
};

/**
 * Objetos personalizados de Studio (entityType "x:<clave>"): una definición genérica
 * sirve para todos; la etiqueta real vive en CustomEntity.
 */
function customEntityDef(type: string): EntityDef {
  const key = type.slice(2);
  return {
    type, label: "Registro", labelPlural: "Registros", module: "core",
    readPermission: `custom.${key}.read`, writePermission: `custom.${key}.write`,
    customizable: true, hasWorkflow: true,
    statusEvents: {},
    fields: [{ key: "number", label: "Número", type: "text" }],
    path: (id) => `/x/${key}/${id}`,
    load: async (db, id) => {
      // Solo registros de este objeto: el permiso de un objeto no abre registros de otro
      const r = await db.customRecord.findFirst({ where: { id, entityKey: key }, include: { lines: true } });
      // Los campos personalizados viven en `data`; se exponen también como customFields para reglas
      // Lo propio del registro manda: un campo llamado «status» o «number» no puede tapar el estado ni el número
      return r && { ...(r.data as object), ...plain(r), customFields: r.data };
    },
    // Solo cambia si sigue en el estado leído: dos envíos a la vez no repiten historial, eventos ni acciones
    setStatus: async (db, id, status, from) => {
      const changed = await db.customRecord.updateMany({ where: { id, entityKey: key, ...(from !== undefined ? { status: from } : {}) }, data: { status } });
      if (changed.count !== 1) throw new StatusChangedError();
    },
    title: (r) => String(r.number),
  };
}

export function getEntityOrNull(type: string): EntityDef | null {
  if (type.startsWith("x:")) return customEntityDef(type);
  return ENTITIES[type] ?? null;
}

export function getEntity(type: string): EntityDef {
  const e = getEntityOrNull(type);
  if (!e) throw new Error(`Entidad desconocida: ${type}`);
  return e;
}

export const CUSTOMIZABLE_ENTITIES = Object.values(ENTITIES).filter((e) => e.customizable);
export const WORKFLOW_ENTITIES = Object.values(ENTITIES).filter((e) => e.hasWorkflow);
