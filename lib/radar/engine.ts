import { after } from "next/server";
import { overdueDays, overdueWhere } from "@/lib/apps/aging";
import { prisma } from "@/lib/core/prisma";
import { tenantDb } from "@/lib/core/db";
import type { ExecContext } from "@/lib/core/context";
import { approversOf, usersWithRole } from "@/lib/core/notify";

/**
 * ORKEST Radar — capa inteligente transversal.
 * Cada detector analiza datos/eventos de una organización y produce Insights:
 *   kind · severity · entity · recommendedAction · responsibleUser
 * Los insights se deduplican por `fingerprint`; si la condición desaparece se resuelven solos.
 * Un detector solo corre si su app está activa en la organización.
 */
export type Severity = "LOW" | "MEDIUM" | "HIGH" | "CRITICAL";
export type InsightKind = "RISK" | "OPPORTUNITY" | "EXCEPTION" | "DELAY" | "ANOMALY" | "PENDING_ACTION";

export type DetectedInsight = {
  fingerprint: string;
  kind: InsightKind;
  severity: Severity;
  title: string;
  detail?: string;
  entityType?: string;
  entityId?: string;
  recommendedAction: string;
  responsibleUserId?: string | null;
};

export type Detector = {
  key: string;
  label: string;
  module: string;
  /** Eventos que disparan una re-evaluación inmediata. */
  triggers: string[];
  detect: (ctx: ExecContext, settings: RadarSettings) => Promise<DetectedInsight[]>;
};

export type RadarSettings = {
  staleOpportunityDays: number;
  approvalPendingDays: number;
  repeatedNcThreshold: number;
  repeatedNcWindowDays: number;
};

export const DEFAULT_RADAR_SETTINGS: RadarSettings = {
  staleOpportunityDays: 14,
  approvalPendingDays: 2,
  repeatedNcThreshold: 3,
  repeatedNcWindowDays: 90,
};

const DAY = 86400000;
const n = (v: unknown) => Number(v ?? 0);
/** Las fechas prometidas se guardan como medianoche UTC: lo que es para hoy todavía no está atrasado. */
const today = () => new Date(`${new Date().toLocaleDateString("en-CA", { timeZone: "America/Bogota" })}T00:00:00.000Z`);
/** Fecha para mostrar: medianoche UTC es una fecha de calendario; lo demás es un momento y se lee en hora de Colombia. */
const showDate = (d: Date) => d.toLocaleDateString("es-CO", { timeZone: d.getTime() % DAY === 0 ? "UTC" : "America/Bogota" });
const LEVEL: Record<string, number> = { LOW: 0, MEDIUM: 1, HIGH: 2, CRITICAL: 3 };

async function firstUserOfRole(ctx: ExecContext, ...roles: string[]) {
  for (const r of roles) {
    const [u] = await usersWithRole(ctx, r);
    if (u) return u;
  }
  return null;
}

export const DETECTORS: Detector[] = [
  {
    key: "inventory.below_minimum", label: "Stock bajo el mínimo", module: "inventory",
    triggers: ["StockMoved", "InventoryBelowMinimum", "ProductCreated", "SalesOrderConfirmed"],
    async detect(ctx) {
      const products = await ctx.db.product.findMany({ where: { active: true, minStock: { gt: 0 } } });
      const responsible = await firstUserOfRole(ctx, "INVENTORY", "ADMIN", "OWNER");
      return products
        .filter((p) => n(p.stock) < n(p.minStock))
        .map((p) => ({
          fingerprint: `stock:${p.id}`,
          kind: "RISK" as const,
          severity: n(p.stock) <= 0 ? "CRITICAL" as const : n(p.stock) < n(p.minStock) / 2 ? "HIGH" as const : "MEDIUM" as const,
          title: `Stock bajo: ${p.name}`,
          detail: `Existencia ${n(p.stock)} ${p.unit} · mínimo ${n(p.minStock)}`,
          entityType: "product", entityId: p.id,
          recommendedAction: `Generar orden de compra por al menos ${Math.ceil(n(p.minStock) * 2 - n(p.stock))} ${p.unit}`,
          responsibleUserId: responsible,
        }));
    },
  },
  {
    key: "invoicing.overdue", label: "Facturas vencidas", module: "invoicing",
    triggers: ["InvoiceIssued", "PaymentReceived"],
    async detect(ctx) {
      const now = new Date();
      // Mismo criterio que la cartera por edades: facturas de venta con saldo, días de calendario en Colombia
      const invoices = await ctx.db.invoice.findMany({
        where: { type: { in: ["OUT_INVOICE", "OUT_DEBIT"] }, status: "issued", dueDate: overdueWhere(now), balance: { gt: 0 } },
        select: { id: true, number: true, balance: true, dueDate: true, customer: { select: { name: true } } },
      });
      const responsible = await firstUserOfRole(ctx, "FINANCE", "ADMIN", "OWNER");
      return invoices.map((inv) => {
        const days = Math.max(1, overdueDays(inv.dueDate, now));
        return {
          fingerprint: `overdue:${inv.id}`,
          kind: "RISK" as const,
          severity: days > 60 ? "CRITICAL" as const : days > 30 ? "HIGH" as const : "MEDIUM" as const,
          title: `Factura ${inv.number} vencida hace ${days} ${days === 1 ? "día" : "días"}`,
          detail: `${inv.customer.name} · saldo ${n(inv.balance).toLocaleString("es-CO")}`,
          entityType: "invoice", entityId: inv.id,
          recommendedAction: days > 30 ? "Escalar a gestión de cartera y suspender crédito" : "Contactar al cliente y acordar fecha de pago",
          responsibleUserId: responsible,
        };
      });
    },
  },
  {
    key: "crm.opportunity_stale", label: "Oportunidades sin actividad", module: "crm",
    triggers: ["OpportunityStatusChanged", "LeadCreated"],
    async detect(ctx, s) {
      const limit = new Date(Date.now() - s.staleOpportunityDays * DAY);
      const opps = await ctx.db.opportunity.findMany({
        where: { status: { notIn: ["won", "lost"] }, lastActivityAt: { lt: limit } },
        include: { customer: true },
      });
      return opps.map((o) => ({
        fingerprint: `stale-opp:${o.id}`,
        kind: "PENDING_ACTION" as const,
        severity: n(o.amount) > 100_000_000 ? "HIGH" as const : "MEDIUM" as const,
        title: `Oportunidad sin actividad: ${o.title}`,
        detail: `${o.customer?.name ?? "Sin cliente"} · ${Math.floor((Date.now() - o.lastActivityAt.getTime()) / DAY)} días sin seguimiento`,
        entityType: "opportunity", entityId: o.id,
        recommendedAction: "Programar llamada o reunión de seguimiento",
        responsibleUserId: o.ownerId,
      }));
    },
  },
  {
    key: "sales.approval_delay", label: "Aprobaciones retrasadas", module: "radar",
    triggers: ["ApprovalRequested", "ApprovalDecided"],
    async detect(ctx, s) {
      const limit = new Date(Date.now() - s.approvalPendingDays * DAY);
      const pending = await ctx.db.approval.findMany({ where: { status: "PENDING", createdAt: { lt: limit } } });
      const roles = new Map((await ctx.db.role.findMany({ select: { key: true, name: true } })).map((r) => [r.key, r.name]));
      const out: DetectedInsight[] = [];
      // Quién decide: una consulta por rol, no una por aprobación
      const byRole = new Map(await Promise.all([...new Set(pending.map((a) => a.requiredRoleKey))].map(async (k) => [k, await approversOf(ctx, k)] as const)));
      for (const a of pending) {
        const approvers = byRole.get(a.requiredRoleKey) ?? [];
        out.push({
          fingerprint: `approval-delay:${a.id}`,
          kind: "DELAY", severity: "HIGH",
          title: `Aprobación pendiente hace más de ${s.approvalPendingDays} días`,
          detail: a.reason,
          entityType: a.entityType, entityId: a.entityId,
          recommendedAction: `Decidir la aprobación (${roles.get(a.requiredRoleKey) ?? a.requiredRoleKey})`,
          responsibleUserId: (approvers.find((x) => x.direct) ?? approvers[0])?.userId ?? null,
        });
      }
      return out;
    },
  },
  {
    key: "quality.repeated_issue", label: "Problemas de calidad repetidos", module: "quality",
    triggers: ["NonconformityCreated"],
    async detect(ctx, s) {
      const since = new Date(Date.now() - s.repeatedNcWindowDays * DAY);
      const groups = await ctx.db.nonconformity.groupBy({
        by: ["supplierId"], where: { createdAt: { gte: since }, supplierId: { not: null } }, _count: { _all: true },
      });
      const flagged = groups.filter((g) => g._count._all >= s.repeatedNcThreshold);
      if (flagged.length === 0) return [];
      const suppliers = await ctx.db.supplier.findMany({ where: { id: { in: flagged.map((g) => g.supplierId!) } } });
      const responsible = await firstUserOfRole(ctx, "QUALITY", "ADMIN", "OWNER");
      return flagged.map((g) => {
        const sup = suppliers.find((x) => x.id === g.supplierId);
        return {
          fingerprint: `supplier-nc:${g.supplierId}`,
          kind: "ANOMALY" as const,
          severity: g._count._all >= s.repeatedNcThreshold * 2 ? "CRITICAL" as const : "HIGH" as const,
          title: `Deterioro del proveedor ${sup?.name ?? ""}`,
          detail: `${g._count._all} no conformidades en ${s.repeatedNcWindowDays} días`,
          entityType: "supplier", entityId: g.supplierId!,
          recommendedAction: "Abrir plan de acción con el proveedor y evaluar proveedores alternos",
          responsibleUserId: responsible,
        };
      });
    },
  },
  {
    key: "quality.nc_overdue", label: "Problemas de calidad sin atender", module: "quality",
    triggers: ["NonconformityCreated"],
    async detect(ctx) {
      // Tareas vencidas por día de Colombia (lo que vence hoy todavía no está atrasado) o NC abiertas hace más de 30 días sin plan
      const open = await ctx.db.nonconformity.findMany({ where: { status: { not: "closed" } }, select: { id: true, code: true, title: true, severity: true, createdAt: true } });
      if (!open.length) return [];
      const tasks = await ctx.db.task.findMany({ where: { sourceType: "nonconformity", sourceId: { in: open.map((x) => x.id) }, status: { not: "CANCELED" } }, select: { sourceId: true, status: true, dueDate: true, assigneeId: true, title: true }, orderBy: { dueDate: "asc" } });
      const t0 = today();
      const responsible = await firstUserOfRole(ctx, "QUALITY", "ADMIN", "OWNER");
      const out: DetectedInsight[] = [];
      for (const nc of open) {
        const mine = tasks.filter((t) => t.sourceId === nc.id);
        const late = mine.filter((t) => t.status === "OPEN" && t.dueDate && t.dueDate < t0);
        if (late.length) {
          const days = Math.max(1, Math.round((t0.getTime() - late[0].dueDate!.getTime()) / DAY));
          out.push({
            fingerprint: `nc-overdue:${nc.id}`, kind: "DELAY",
            severity: nc.severity === "CRITICAL" || days > 30 ? "CRITICAL" : nc.severity === "HIGH" || days > 7 ? "HIGH" : "MEDIUM",
            title: `${nc.code}: ${late.length === 1 ? "una tarea vencida" : `${late.length} tareas vencidas`}`,
            detail: `${nc.title} · «${late[0].title}» venció el ${showDate(late[0].dueDate!)} (hace ${days} ${days === 1 ? "día" : "días"})`,
            entityType: "nonconformity", entityId: nc.id,
            recommendedAction: "Hacer la tarea o acordar una nueva fecha en el problema (queda registrada la fecha comprometida)",
            responsibleUserId: late[0].assigneeId ?? responsible,
          });
        } else if (!mine.length && Date.now() - nc.createdAt.getTime() > 30 * DAY) {
          const days = Math.floor((Date.now() - nc.createdAt.getTime()) / DAY);
          out.push({
            fingerprint: `nc-noplan:${nc.id}`, kind: "PENDING_ACTION",
            severity: nc.severity === "CRITICAL" || nc.severity === "HIGH" ? "HIGH" : "MEDIUM",
            title: `${nc.code} lleva ${days} días sin plan de acción`,
            detail: nc.title, entityType: "nonconformity", entityId: nc.id,
            recommendedAction: "Analizar la causa y registrar las tareas con responsable y fecha", responsibleUserId: responsible,
          });
        }
      }
      return out;
    },
  },
  {
    key: "sst.legal_deadline", label: "Plazos legales del SG-SST", module: "sst",
    triggers: ["SstRecordCreated"],
    async detect(ctx) {
      // Mismas alertas que el tablero del SG-SST. Sin usuario (Radar) no salen las de datos de salud (confidenciales)
      const { legalAlerts } = await import("@/lib/apps/sst/engine");
      const alerts = await legalAlerts(ctx, { confidential: false });
      const responsible = await firstUserOfRole(ctx, "QUALITY", "ADMIN", "OWNER");
      const t0 = today();
      return alerts.map((a) => {
        const overdue = a.due < t0;
        return {
          fingerprint: `sst-legal:${a.key}`, kind: overdue ? "DELAY" as const : "PENDING_ACTION" as const,
          severity: a.severity === "HIGH" ? (a.kind === "arl" || a.kind === "mintrabajo" ? "CRITICAL" as const : "HIGH" as const) : a.severity === "MEDIUM" ? "MEDIUM" as const : "LOW" as const,
          title: a.title, detail: `${a.detail} · ${a.norm} · ${overdue ? "venció" : "vence"} el ${showDate(a.due)}`,
          ...(a.recordId ? { entityType: "sst_record", entityId: a.recordId } : {}),
          recommendedAction: "Cumplir el plazo legal desde el SG-SST y registrar la evidencia", responsibleUserId: responsible,
        };
      });
    },
  },
  {
    key: "knowledge.dependency", label: "Dependencia de conocimiento", module: "knowledge",
    triggers: ["KnowledgePublished", "SonarItemCreated"],
    async detect(ctx) {
      // Proceso crítico → DEPENDS_ON → conocimiento → cuyo dueño es una sola persona sin respaldo (BACKUP_FOR)
      const processes = await ctx.db.knowledgeItem.findMany({ where: { type: "PROCESS", criticality: { in: ["HIGH", "CRITICAL"] } } });
      if (processes.length === 0) return [];
      const deps = await ctx.db.graphEdge.findMany({
        where: { fromType: "KNOWLEDGE", fromId: { in: processes.map((p) => p.id) }, relation: "DEPENDS_ON", toType: "KNOWLEDGE" },
      });
      const knowledge = await ctx.db.knowledgeItem.findMany({ where: { id: { in: deps.map((d) => d.toId) } } });
      const backups = await ctx.db.graphEdge.findMany({
        where: { relation: "BACKUP_FOR", toType: "KNOWLEDGE", toId: { in: knowledge.map((k) => k.id) } },
      });
      const users = await prisma.user.findMany({ where: { id: { in: knowledge.map((k) => k.ownerId ?? "").filter(Boolean) } } });
      const out: DetectedInsight[] = [];
      for (const d of deps) {
        const proc = processes.find((p) => p.id === d.fromId)!;
        const k = knowledge.find((x) => x.id === d.toId);
        if (!k) continue;
        const hasBackup = backups.some((b) => b.toId === k.id);
        if (k.ownerId && !hasBackup) {
          const owner = users.find((u) => u.id === k.ownerId);
          out.push({
            fingerprint: `kdep:${proc.id}:${k.id}`,
            kind: "RISK", severity: proc.criticality === "CRITICAL" ? "CRITICAL" : "HIGH",
            title: `"${proc.title}" depende del conocimiento de una sola persona`,
            detail: `Depende de "${k.title}", cuyo único dueño es ${owner?.name ?? "un usuario"} (sin respaldo)`,
            entityType: "knowledge", entityId: proc.id,
            recommendedAction: "Documentar el conocimiento en una sesión Sonar y asignar una persona de respaldo",
            responsibleUserId: k.ownerId,
          });
        }
        if (!k.ownerId) {
          out.push({
            fingerprint: `kdep-noowner:${k.id}`,
            kind: "RISK", severity: "MEDIUM",
            title: `Conocimiento crítico sin dueño: ${k.title}`,
            entityType: "knowledge", entityId: k.id,
            recommendedAction: "Asignar un dueño responsable del conocimiento",
          });
        }
      }
      return out;
    },
  },
  {
    key: "purchasing.late_receipt", label: "Compras atrasadas", module: "purchasing",
    triggers: ["PurchaseOrderConfirmed", "TransferDone"],
    async detect(ctx) {
      const pos = await ctx.db.purchaseOrder.findMany({ where: { status: "purchase", receiptStatus: { not: "full" }, expectedAt: { lt: today() } }, include: { supplier: true } });
      const responsible = await firstUserOfRole(ctx, "INVENTORY", "ADMIN", "OWNER");
      return pos.map((po) => {
        // Días de calendario en Colombia: lo prometido para ayer lleva 1 día de atraso todo el día de hoy
        const days = Math.max(1, Math.floor((today().getTime() - po.expectedAt!.getTime()) / DAY));
        return {
          fingerprint: `late-po:${po.id}`, kind: "DELAY" as const, severity: days > 10 ? "HIGH" as const : "MEDIUM" as const,
          title: `OC ${po.number} atrasada ${days} días`, detail: `${po.supplier.name} · recepción ${po.receiptStatus === "partial" ? "parcial" : "pendiente"}`,
          entityType: "purchase_order", entityId: po.id, recommendedAction: "Contactar al proveedor y reprogramar la recepción", responsibleUserId: responsible,
        };
      });
    },
  },
  {
    key: "manufacturing.delay", label: "Producción retrasada", module: "manufacturing",
    triggers: ["ProductionStarted", "ProductionCompleted", "ProductionConfirmed"],
    async detect(ctx) {
      const mos = await ctx.db.productionOrder.findMany({ where: { status: { in: ["confirmed", "in_progress"] }, scheduledAt: { lt: new Date(Date.now() - DAY) } } });
      const responsible = await firstUserOfRole(ctx, "PRODUCTION", "ADMIN", "OWNER");
      return mos.map((mo) => ({
        fingerprint: `mo-delay:${mo.id}`, kind: "DELAY" as const, severity: "HIGH" as const,
        title: `Producción ${mo.number} retrasada`, detail: `Programada para ${showDate(mo.scheduledAt)} · producido ${n(mo.producedQty)}/${n(mo.quantity)}`,
        entityType: "production", entityId: mo.id, recommendedAction: "Revisar disponibilidad de componentes y capacidad del centro de trabajo", responsibleUserId: mo.ownerId ?? responsible,
      }));
    },
  },
  {
    key: "sales.late_delivery", label: "Entregas atrasadas", module: "sales",
    triggers: ["SalesOrderConfirmed", "DeliveryDone"],
    async detect(ctx) {
      const sos = await ctx.db.salesOrder.findMany({ where: { status: "confirmed", deliveryStatus: { not: "full" }, commitmentAt: { lt: today() } }, include: { customer: true } });
      return sos.map((so) => ({
        fingerprint: `late-so:${so.id}`, kind: "DELAY" as const, severity: "HIGH" as const,
        title: `Pedido ${so.number} con entrega atrasada`, detail: so.customer.name,
        entityType: "sales_order", entityId: so.id, recommendedAction: "Priorizar el despacho o informar nueva fecha al cliente", responsibleUserId: so.ownerId,
      }));
    },
  },
  {
    key: "inventory.manual_replenishment", label: "Reabastecimiento manual pendiente", module: "inventory",
    triggers: ["StockMoved"],
    async detect(ctx) {
      const { forecastAt } = await import("@/lib/apps/replenishment");
      const rules = await ctx.db.reorderRule.findMany({ where: { active: true, trigger: "MANUAL" } });
      const responsible = await firstUserOfRole(ctx, "INVENTORY", "ADMIN", "OWNER");
      const out: DetectedInsight[] = [];
      // Productos en una sola consulta; pronósticos de a 10 en paralelo
      const names = new Map((rules.length ? await ctx.db.product.findMany({ where: { id: { in: [...new Set(rules.map((r) => r.productId))] } }, select: { id: true, name: true } }) : []).map((p) => [p.id, p.name]));
      const forecasts: number[] = [];
      for (let i = 0; i < rules.length; i += 10) forecasts.push(...(await Promise.all(rules.slice(i, i + 10).map((r) => forecastAt(ctx, r.productId, r.locationId).then((f) => f.forecast)))));
      for (const [i, r] of rules.entries()) {
        const forecast = forecasts[i];
        if (forecast >= n(r.minQty)) continue;
        out.push({
          fingerprint: `manual-rr:${r.id}`, kind: "PENDING_ACTION", severity: "MEDIUM",
          title: `Reabastecer ${names.get(r.productId) ?? ""}`, detail: `Pronóstico ${forecast} < mínimo ${n(r.minQty)}`,
          entityType: "product", entityId: r.productId, recommendedAction: "Ejecutar la regla desde Inventario → Reabastecimiento", responsibleUserId: responsible,
        });
      }
      return out;
    },
  },
  {
    key: "quality.audit_overdue", label: "Auditorías internas atrasadas", module: "quality",
    triggers: [],
    async detect(ctx) {
      // Planeadas sin empezar pasada su fecha (o el mes planeado) y en ejecución sin cerrar 15 días después del fin
      const { overdueAudits } = await import("@/lib/apps/quality/audits");
      const late = await overdueAudits(ctx.db);
      if (!late.length) return [];
      const responsible = await firstUserOfRole(ctx, "QUALITY", "ADMIN", "OWNER");
      const leads = await ctx.db.qualityAuditor.findMany({ where: { id: { in: late.map((a) => a.leadAuditorId).filter((x): x is string => !!x) } }, select: { id: true, userId: true } });
      const leadUser = new Map(leads.map((l) => [l.id, l.userId]));
      return late.map((a) => ({
        fingerprint: `audit-overdue:${a.id}`, kind: "DELAY" as const, severity: a.days > 60 ? "HIGH" as const : "MEDIUM" as const,
        title: `Auditoría ${a.code} atrasada (${a.reason})`,
        detail: `${a.title} · era para el ${showDate(a.deadline)} (hace ${a.days} ${a.days === 1 ? "día" : "días"})`,
        entityType: "quality_audit", entityId: a.id,
        recommendedAction: a.reason === "sin cerrar" ? "Terminar la lista de verificación, firmar el informe y cerrar la auditoría" : "Programar la auditoría con fecha y equipo auditor, o reprogramarla en el programa del año",
        responsibleUserId: (a.leadAuditorId ? leadUser.get(a.leadAuditorId) : null) ?? responsible,
      }));
    },
  },
];

export async function radarSettings(orgId: string): Promise<RadarSettings> {
  const org = await prisma.organization.findUnique({ where: { id: orgId }, select: { settings: true } });
  const s = ((org?.settings ?? {}) as { radar?: Partial<RadarSettings> }).radar ?? {};
  return { ...DEFAULT_RADAR_SETTINGS, ...s };
}

async function enabledModules(orgId: string) {
  const mods = await prisma.organizationModule.findMany({ where: { organizationId: orgId, enabled: true } });
  return new Set(mods.map((m) => m.moduleKey));
}

/** Ejecuta detectores y sincroniza insights (crea, actualiza, auto-resuelve). */
export async function runRadar(ctx: ExecContext, onlyKeys?: string[]) {
  const modules = await enabledModules(ctx.orgId);
  if (!modules.has("radar")) return { detected: 0 };
  const settings = await radarSettings(ctx.orgId);
  const detectors = DETECTORS.filter((d) => modules.has(d.module) && (!onlyKeys || onlyKeys.includes(d.key)));
  let detected = 0;

  for (const d of detectors) {
    let found: DetectedInsight[];
    try {
      found = await d.detect(ctx, settings);
    } catch (e) {
      console.error(`[radar] ${d.key}`, e); // Un detector con problemas no detiene a los demás
      continue;
    }
    detected += found.length;
    const known = new Map((await ctx.db.insight.findMany({ where: { detectorKey: d.key } })).map((x) => [x.fingerprint, x]));
    for (const i of found) {
      const old = known.get(i.fingerprint);
      // Vuelve a avisar si reapareció tras resolverse, o si se descartó y ahora es más grave
      const reopen = old && (old.status === "RESOLVED" || (old.status === "DISMISSED" && LEVEL[i.severity] > LEVEL[old.severity]));
      const data = {
        severity: i.severity, title: i.title, detail: i.detail ?? null, recommendedAction: i.recommendedAction,
        // Quien tomó la alerta sigue a cargo
        responsibleUserId: (old?.status === "ACKNOWLEDGED" ? old.responsibleUserId : null) ?? i.responsibleUserId ?? null,
        ...(reopen ? { status: "OPEN", resolvedAt: null, detectedAt: new Date() } : {}),
      };
      if (old && Object.entries(data).every(([k, v]) => old[k as keyof typeof old] === v)) continue;
      try {
        await ctx.db.insight.upsert({
          where: { organizationId_fingerprint: { organizationId: ctx.orgId, fingerprint: i.fingerprint } },
          create: { organizationId: ctx.orgId, detectorKey: d.key, ...i },
          update: data,
        });
      } catch (e) {
        // Dos revisiones a la vez (abrir Radar y el cron): la otra ya la creó; no se duplica ni se cae la página
        if ((e as { code?: string }).code !== "P2002") throw e;
      }
    }
    // Auto-resuelve los que ya no se detectan
    const gone = [...known.values()].filter((x) => x.status !== "RESOLVED" && !found.some((f) => f.fingerprint === x.fingerprint)).map((x) => x.id);
    if (gone.length) await ctx.db.insight.updateMany({ where: { id: { in: gone } }, data: { status: "RESOLVED", resolvedAt: new Date() } });
  }
  if (!onlyKeys) await ctx.db.auditLog.create({ data: { organizationId: ctx.orgId, actorId: ctx.actorId, action: SCAN, entityType: "radar", changes: { detected } } });
  return { detected };
}

const SCAN = "RadarScanned";

/** Última revisión completa. */
export async function lastScan(ctx: ExecContext) {
  return (await ctx.db.auditLog.findFirst({ where: { action: SCAN }, orderBy: { createdAt: "desc" }, select: { createdAt: true } }))?.createdAt ?? null;
}

/** ¿La última revisión completa fue antes de hoy (medianoche de Colombia)? */
export const isStale = (last: Date | null) => !last || last < new Date(today().getTime() + 5 * 3600_000);

/** Lo que vence con el paso del tiempo no genera eventos: si hoy no se ha revisado, se revisa (esperando el resultado). */
export async function refreshRadar(ctx: ExecContext) {
  const last = await lastScan(ctx);
  if (!isStale(last)) return last!;
  await runRadar({ orgId: ctx.orgId, db: ctx.db, actorId: null });
  return new Date();
}

/** Empresas con una revisión en curso en este servidor (abrir Radar y «Mi día» a la vez no la repite). */
const running = new Set<string>();

/**
 * Para pantallas: no hace esperar. Devuelve la última revisión y, si hoy no se ha revisado, la programa para
 * después de responder (`after`): la pantalla muestra «Revisando…» con los resultados anteriores.
 */
export async function refreshRadarInBackground(ctx: ExecContext) {
  const last = await lastScan(ctx);
  if (!isStale(last)) return { last, refreshing: false };
  if (!running.has(ctx.orgId)) {
    running.add(ctx.orgId);
    after(async () => {
      try { await runRadar({ orgId: ctx.orgId, db: ctx.db, actorId: null }); }
      catch (e) { console.error(`[radar] revisión en segundo plano ${ctx.orgId}`, e); }
      finally { running.delete(ctx.orgId); }
    });
  }
  return { last, refreshing: true };
}

/**
 * Cierra una alerta a mano. Las de los detectores quedan "descartadas": no vuelven a avisar mientras la
 * situación siga igual, y se reabren si empeora. Las demás (Sonar, automatizaciones) quedan resueltas.
 */
export const closedStatus = (detectorKey: string) => (DETECTORS.some((d) => d.key === detectorKey) ? "DISMISSED" : "RESOLVED");
export const CLOSED = ["RESOLVED", "DISMISSED"];

export async function runRadarForEvent(ctx: ExecContext, eventType: string) {
  const keys = DETECTORS.filter((d) => d.triggers.includes(eventType)).map((d) => d.key);
  if (keys.length) await runRadar(ctx, keys);
}

/**
 * Barrido de las empresas activas con Radar (cron), con tiempo límite: primero las que llevan más tiempo sin revisar
 * (o nunca revisadas), saltando las ya revisadas hoy. Una empresa con problemas no detiene a las demás; lo que no
 * alcance queda primero en la fila de la siguiente pasada (o se revisa al abrir Radar).
 */
export async function runRadarAllOrgs(opts: { budgetMs?: number; now?: () => number } = {}) {
  const budget = opts.budgetMs ?? 120_000, clock = opts.now ?? Date.now;
  const started = clock();
  const mods = await prisma.organizationModule.findMany({ where: { moduleKey: "radar", enabled: true, organization: { status: "ACTIVE" } }, select: { organizationId: true } });
  const ids = [...new Set(mods.map((m) => m.organizationId))];
  const scans = ids.length ? await prisma.auditLog.groupBy({ by: ["organizationId"], where: { action: SCAN, organizationId: { in: ids } }, _max: { createdAt: true } }) : [];
  const last = new Map(scans.map((s) => [s.organizationId, s._max.createdAt ?? null]));
  const queue = ids.filter((id) => isStale(last.get(id) ?? null)).sort((a, b) => (last.get(a)?.getTime() ?? 0) - (last.get(b)?.getTime() ?? 0));
  let scanned = 0, failed = 0;
  for (const id of queue) {
    if (clock() - started > budget) break;
    try { await runRadar({ orgId: id, db: tenantDb(id), actorId: null }); scanned++; }
    catch (e) { failed++; console.error(`[radar] empresa ${id}`, e); }
  }
  return { scanned, failed, pending: queue.length - scanned - failed, total: ids.length };
}
