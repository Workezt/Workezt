import { overdueWhere } from "@/lib/apps/aging";
import type { OrgContext } from "@/lib/core/context";
import { availableBoards, BOARDS, invoiced, makeRange } from "@/lib/analytics/boards";
import { invoiceScope, opportunityScope } from "@/lib/apps/crm";

/**
 * ORKEST Intelligence — herramientas de consulta seguras.
 *
 * Principio: el asistente (hoy un planificador por intención; mañana un LLM) NUNCA
 * escribe SQL ni accede a la BD directamente. Solo puede invocar herramientas de este
 * catálogo, y solo las que el usuario puede usar (app activa + permiso). Cada herramienta
 * consulta con `ctx.db`, que está restringido a la organización activa.
 */
export type ToolResult = {
  answer: string;
  table?: { columns: string[]; rows: (string | number)[][] };
  links?: { label: string; href: string }[];
};

export type Tool = {
  key: string;
  description: string;
  module: string;
  permission: string;
  /** Palabras clave para el planificador por intención (fallback sin LLM). */
  keywords: string[][];
  run: (ctx: OrgContext) => Promise<ToolResult>;
};

const money = (v: number, currency = "COP") =>
  v.toLocaleString("es-CO", { style: "currency", currency, maximumFractionDigits: 0 });
const num = (v: unknown) => Number(v ?? 0);
/** Primer instante del mes en curso en hora de Colombia (UTC−5, sin horario de verano). */
export const bogotaMonthStart = (now = new Date()) => new Date(`${now.toLocaleDateString("en-CA", { timeZone: "America/Bogota" }).slice(0, 7)}-01T00:00:00-05:00`);

/** Tableros que muestran valores de compra o el resultado contable: quien no ve costos no los consulta desde Ask. */
const COST_BOARDS = ["purchasing", "accounting"];
/** Tableros que cuentan todos los tickets: quien solo ve sus tickets (scope:own:helpdesk) no los consulta desde Ask. */
const ALL_TICKETS_BOARDS = ["helpdesk"];
export function askBoards(ctx: OrgContext) {
  const hideCost = ctx.restricted("deny:costs");
  const ownTickets = ctx.restricted("scope:own:helpdesk");
  return availableBoards(ctx).filter((b) => !(hideCost && COST_BOARDS.includes(b.key)) && !(ownTickets && ALL_TICKETS_BOARDS.includes(b.key)));
}

export const TOOLS: Tool[] = [
  {
    key: "sales_this_month",
    description: "Ventas facturadas en el mes en curso",
    module: "invoicing", permission: "invoicing.read",
    keywords: [["vend"], ["venta"], ["factur", "mes"]],
    async run(ctx) {
      const start = bogotaMonthStart();
      const rows = await ctx.db.invoice.findMany({ where: { AND: [{ issuedAt: { gte: start }, status: { not: "void" } }, await invoiceScope(ctx)] }, select: { type: true, total: true, customer: { select: { name: true } } } });
      const names = [...new Set(rows.map((r) => r.customer.name))];
      const byCustomer = names.map((name) => ({ name, total: invoiced(rows.filter((r) => r.customer.name === name)) })).sort((a, b) => b.total - a.total).slice(0, 5);
      const refunds = rows.filter((r) => r.type === "OUT_REFUND").length;
      return {
        answer: `Este mes se han facturado ${money(invoiced(rows), ctx.org.currency)} (con IVA) en ${rows.length - refunds} factura(s)${refunds ? `, ya restadas ${refunds} nota(s) crédito` : ""}.`,
        table: {
          columns: ["Cliente", "Facturado"],
          rows: byCustomer.map((b) => [b.name, money(b.total, ctx.org.currency)]),
        },
        links: [{ label: "Ver facturación", href: "/invoicing" }],
      };
    },
  },
  {
    key: "stock_risk",
    description: "Productos con riesgo de agotarse (existencia bajo el mínimo)",
    module: "inventory", permission: "inventory.read",
    keywords: [["agot"], ["stock"], ["inventario", "riesgo"], ["existencia"]],
    async run(ctx) {
      const products = await ctx.db.product.findMany({ where: { active: true, minStock: { gt: 0 } } });
      const risky = products.filter((p) => num(p.stock) < num(p.minStock)).sort((a, b) => num(a.stock) / num(a.minStock) - num(b.stock) / num(b.minStock));
      return {
        answer: risky.length ? `${risky.length} producto(s) están por debajo del stock mínimo.` : "Ningún producto está por debajo del mínimo.",
        table: { columns: ["SKU", "Producto", "Existencia", "Mínimo"], rows: risky.slice(0, 20).map((p) => [p.sku, p.name, num(p.stock), num(p.minStock)]) },
        links: [{ label: "Ver inventario", href: "/inventory" }],
      };
    },
  },
  {
    key: "opportunities_followup",
    description: "Oportunidades abiertas que necesitan seguimiento",
    module: "crm", permission: "crm.opportunities.read",
    keywords: [["oportunidad"], ["seguimiento"], ["pipeline"]],
    async run(ctx) {
      const limit = new Date(Date.now() - 7 * 86400000);
      const where = { ...opportunityScope(ctx), status: { notIn: ["won", "lost"] }, lastActivityAt: { lt: limit } };
      const [total, opps] = await Promise.all([
        ctx.db.opportunity.count({ where }),
        ctx.db.opportunity.findMany({ where, include: { customer: true }, orderBy: { amount: "desc" }, take: 20 }),
      ]);
      return {
        answer: total ? `${total} oportunidad(es) llevan más de 7 días sin actividad.` : "Todas las oportunidades tienen actividad reciente.",
        table: {
          columns: ["Oportunidad", "Cliente", "Valor", "Días sin actividad"],
          rows: opps.map((o) => [o.title, o.customer?.name ?? "—", money(num(o.amount), ctx.org.currency), Math.floor((Date.now() - o.lastActivityAt.getTime()) / 86400000)]),
        },
        links: [{ label: "Ver oportunidades", href: "/crm/opportunities" }],
      };
    },
  },
  {
    key: "supplier_nonconformities",
    description: "Proveedores con más no conformidades",
    module: "quality", permission: "quality.read",
    keywords: [["proveedor"], ["no conformidad"], ["calidad"]],
    async run(ctx) {
      const groups = await ctx.db.nonconformity.groupBy({
        by: ["supplierId"], where: { supplierId: { not: null } }, _count: { _all: true },
        orderBy: { _count: { supplierId: "desc" } }, take: 5,
      });
      const sups = await ctx.db.supplier.findMany({ where: { id: { in: groups.map((g) => g.supplierId!) } } });
      const top = groups[0];
      return {
        answer: top
          ? `El proveedor con más no conformidades es ${sups.find((s) => s.id === top.supplierId)?.name} con ${top._count._all}.`
          : "No hay no conformidades asociadas a proveedores.",
        table: { columns: ["Proveedor", "No conformidades"], rows: groups.map((g) => [sups.find((s) => s.id === g.supplierId)?.name ?? "—", g._count._all]) },
        links: [{ label: "Ver no conformidades", href: "/quality/nc" }],
      };
    },
  },
  {
    key: "overdue_receivables",
    description: "Cartera vencida",
    module: "invoicing", permission: "invoicing.read",
    keywords: [["cartera"], ["vencid"], ["cobrar"], ["deuda"]],
    async run(ctx) {
      const inv = await ctx.db.invoice.findMany({
        where: { AND: [{ status: "issued", dueDate: overdueWhere(), balance: { gt: 0 } }, await invoiceScope(ctx)] }, include: { customer: true }, orderBy: { dueDate: "asc" },
      });
      const total = inv.reduce((s, i) => s + num(i.balance), 0);
      return {
        answer: `La cartera vencida es de ${money(total, ctx.org.currency)} en ${inv.length} factura(s).`,
        table: {
          columns: ["Factura", "Cliente", "Saldo", "Días vencida"],
          rows: inv.slice(0, 20).map((i) => [i.number, i.customer.name, money(num(i.balance), ctx.org.currency), Math.floor((Date.now() - i.dueDate.getTime()) / 86400000)]),
        },
        links: [{ label: "Ver cartera", href: "/invoicing" }],
      };
    },
  },
  {
    key: "radar_summary",
    description: "Resumen de riesgos y alertas abiertas en Radar",
    module: "radar", permission: "radar.read",
    keywords: [["riesgo"], ["alerta"], ["radar"], ["pendiente"]],
    async run(ctx) {
      const { visibleInsightWhere } = await import("@/lib/radar/visibility");
      const items = await ctx.db.insight.findMany({ where: { ...(await visibleInsightWhere(ctx)), status: { in: ["OPEN", "ACKNOWLEDGED"] } }, orderBy: { detectedAt: "desc" } });
      const level = ["CRITICAL", "HIGH", "MEDIUM", "LOW"], label: Record<string, string> = { CRITICAL: "Crítica", HIGH: "Alta", MEDIUM: "Media", LOW: "Baja" };
      items.sort((a, b) => level.indexOf(a.severity) - level.indexOf(b.severity));
      return {
        answer: `Radar tiene ${items.length} alerta(s) abiertas.`,
        table: { columns: ["Severidad", "Alerta", "Acción recomendada"], rows: items.slice(0, 15).map((i) => [label[i.severity] ?? i.severity, i.title, i.recommendedAction ?? ""]) },
        links: [{ label: "Abrir Radar", href: "/radar" }],
      };
    },
  },
];

/** Herramientas que ESTE usuario puede usar en ESTA organización. */
export function availableTools(ctx: OrgContext) {
  return TOOLS.filter((t) => ctx.hasModule(t.module) && ctx.can(t.permission));
}

const normalize = (s: string) => s.toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "");

/** Planificador por intención. Interfaz pensada para reemplazarse por un LLM con tool-calling. */
export function planTool(question: string): Tool | null {
  const q = normalize(question);
  let best: { tool: Tool; score: number } | null = null;
  for (const tool of TOOLS) {
    const score = tool.keywords.filter((group) => group.every((k) => q.includes(normalize(k)))).length;
    if (score > 0 && (!best || score > best.score)) best = { tool, score };
  }
  return best?.tool ?? null;
}

/** Preguntas que responde un tablero completo (sin IA). Se revisan en orden: primero lo más específico. */
const BOARD_WORDS: [RegExp, string][] = [
  [/producto.*(vend|ingreso|margen)|(vend|margen).*producto/, "products"], [/\bcompr(a|o|e|am|ad)/, "purchasing"], [/canal|pauta|roas/, "channels"],
  [/punto de venta|\bcajas?\b|\bpos\b/, "pos"], [/utilidad|ganancia|ganamos|perdida|gasto|resultado/, "accounting"], [/produccion|produci|fabric/, "manufacturing"],
  [/ticket|soporte/, "helpdesk"], [/cotizacion|pedido/, "sales"], [/cobr(ado|amos)|recaud/, "invoicing"], [/valor.*inventario|inventario.*(valor|vale)/, "inventory"],
  [/tasa de cierre|ganadas/, "crm"], [/entrega|despach|recepcion/, "operations"],
];

/** Resume un tablero en texto: lo usan el modo básico y la herramienta "tablero" de la IA. */
export async function boardSummary(ctx: OrgContext, key: string, period = "30"): Promise<ToolResult | null> {
  const board = askBoards(ctx).find((b) => b.key === key);
  if (!board) return null;
  const range = makeRange(period), d = await board.compute(ctx, range);
  const show = (v: number, f: string) => (f === "money" ? money(v, ctx.org.currency) : `${v.toLocaleString("es-CO", { maximumFractionDigits: 1 })}${f === "percent" ? " %" : ""}`);
  const t = d.tables.find((x) => x.rows.length);
  return {
    answer: `**${board.label}** · ${board.snapshot ? "hoy" : range.label.toLowerCase()}\n${d.kpis.map((k) => `- ${k.label}: **${show(k.value, k.format)}**${k.prev !== undefined ? ` (periodo anterior: ${show(k.prev, k.format)})` : ""}`).join("\n")}${t ? `\n\n**${t.title}**` : ""}`,
    table: t ? { columns: t.columns.filter(Boolean), rows: t.rows.slice(0, 10).map((r) => [...r.cells.filter((_, i) => t.columns[i]), show(r.value, t.format)]) } : undefined,
    links: [{ label: "Abrir tablero", href: `/dashboard?board=${key}&period=${period}` }],
  };
}

export async function ask(ctx: OrgContext, question: string): Promise<ToolResult & { tool?: string }> {
  const q = normalize(question);
  const key = BOARD_WORDS.find(([re]) => re.test(q))?.[1];
  const tool = key ? null : planTool(question);
  if (key) {
    const period = /\bano\b|12 meses/.test(q) ? "365" : /semestre|6 meses/.test(q) ? "180" : /trimestre|3 meses|90 dias/.test(q) ? "90" : "30";
    const r = await boardSummary(ctx, key, period);
    if (!r) return { answer: `No puedes consultar ${BOARDS.find((b) => b.key === key)?.label ?? "esa información"}: tu rol no tiene permiso o la app no está activa.` };
    await ctx.db.auditLog.create({ data: { organizationId: ctx.orgId, actorId: ctx.user.id, action: "IntelligenceQuery", entityType: "intelligence", changes: { question, tool: `tablero:${key}` } } });
    return { ...r, tool: "tablero" };
  }
  if (!tool) {
    return {
      answer: "Todavía no sé responder esa pregunta. Prueba con ventas, productos más vendidos, compras, cartera vencida, utilidad, producción, productos por agotarse, oportunidades sin seguimiento o alertas de Radar.",
    };
  }
  if (!ctx.hasModule(tool.module)) return { answer: `La app necesaria para responder (${tool.module}) no está activa en ${ctx.org.name}.` };
  if (!ctx.can(tool.permission)) return { answer: "No tienes permiso para consultar esa información." };
  const result = await tool.run(ctx);
  await ctx.db.auditLog.create({
    data: { organizationId: ctx.orgId, actorId: ctx.user.id, action: "IntelligenceQuery", entityType: "intelligence", changes: { question, tool: tool.key } },
  });
  return { ...result, tool: tool.key };
}
