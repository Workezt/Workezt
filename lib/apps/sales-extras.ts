import { randomBytes } from "node:crypto";
import { isQuoteExpired } from "@/lib/ui/quote-validity";
import { unitCosts } from "./unit-cost";
import type { ExecContext } from "@/lib/core/context";
import { prisma } from "@/lib/core/prisma";
import { json, tenantDb } from "@/lib/core/db";
import { emitEvent } from "@/lib/core/events";
import { addActivity, notify } from "@/lib/core/notify";
import { ValidationError } from "./crm";
import { isOrgBlocked } from "@/lib/core/org-status";

/**
 * Ventas 2: equipos y metas, método de pago, plantillas de cotización, métodos de envío, cotización en línea
 * (ver, firmar o rechazar con un enlace), portal del cliente, análisis de ventas y variantes de producto.
 */

const n = (v: unknown) => Number(v ?? 0);
const r2 = (v: number) => Math.round(v * 100) / 100;
const token = () => randomBytes(18).toString("base64url");

/** Canales de venta (de dónde llegó el pedido). Las ventas del punto de venta cuentan como "Punto de venta". */
export const SALES_CHANNELS = ["Tienda / mostrador", "WhatsApp", "Vendedor en campo", "Sitio web", "Meta Ads", "Google Ads", "MercadoLibre", "Falabella", "Homecenter", "Distribuidor", "Otro"] as const;

export const PAYMENT_METHODS = ["Contra entrega", "Transferencia", "Tarjeta", "Efectivo", "Crédito", "Link de pago", "Nequi / Daviplata"] as const;

// ───────────────────────────── Equipos de ventas ─────────────────────────────

export async function saveTeam(ctx: ExecContext, d: { id?: string; name: string; leaderId?: string; memberIds: string[]; monthlyTarget: number; active?: boolean }) {
  if (!d.name.trim()) throw new ValidationError({ name: "Escribe el nombre del equipo" });
  if (!Number.isFinite(d.monthlyTarget) || d.monthlyTarget < 0) throw new ValidationError({ monthlyTarget: "Meta inválida" });
  const ids = [...new Set([...d.memberIds, ...(d.leaderId ? [d.leaderId] : [])].filter(Boolean))];
  const valid = new Set((await ctx.db.membership.findMany({ where: { userId: { in: ids } }, select: { userId: true } })).map((m) => m.userId));
  if (ids.some((i) => !valid.has(i))) throw new ValidationError({ memberIds: "Hay miembros que no pertenecen a la organización" });
  const data = { name: d.name.trim().slice(0, 80), leaderId: d.leaderId || null, memberIds: ids, monthlyTarget: d.monthlyTarget, active: d.active ?? true };
  if (d.id) return ctx.db.salesTeam.update({ where: { id: d.id }, data });
  return ctx.db.salesTeam.create({ data: { organizationId: ctx.orgId, ...data } });
}

/** Equipo de un vendedor (líder o miembro de un equipo activo). */
export async function teamFor(ctx: ExecContext, userId: string | null | undefined) {
  if (!userId) return null;
  const t = await ctx.db.salesTeam.findFirst({ where: { active: true, OR: [{ leaderId: userId }, { memberIds: { has: userId } }] }, orderBy: { createdAt: "asc" } });
  return t?.id ?? null;
}

/** Ventas del mes por equipo (pedidos confirmados, sin IVA) frente a la meta. */
export async function teamProgress(ctx: ExecContext, ym: string) {
  const [y, m] = ym.split("-").map(Number);
  const from = new Date(Date.UTC(y, m - 1, 1, 5)), to = new Date(Date.UTC(y, m, 1, 5));
  const [teams, orders] = await Promise.all([
    ctx.db.salesTeam.findMany({ orderBy: { name: "asc" } }),
    ctx.db.salesOrder.groupBy({ by: ["teamId"], where: { createdAt: { gte: from, lt: to }, status: { not: "canceled" } }, _sum: { subtotal: true }, _count: true }),
  ]);
  const by = new Map(orders.map((o) => [o.teamId, { sales: n(o._sum.subtotal), orders: o._count }]));
  return teams.map((t) => ({ ...t, ...(by.get(t.id) ?? { sales: 0, orders: 0 }), pct: n(t.monthlyTarget) > 0 ? (by.get(t.id)?.sales ?? 0) / n(t.monthlyTarget) : null }));
}

// ───────────────────────────── Plantillas y envíos ─────────────────────────────

export type TemplateLine = { kind: string; productId: string | null; description: string; quantity: number; unitPrice: number; discountPct: number; taxRate: number };

export async function saveTemplate(ctx: ExecContext, d: { id?: string; name: string; validityDays: number; terms: string; lines: TemplateLine[] }) {
  if (!d.name.trim()) throw new ValidationError({ name: "Escribe el nombre de la plantilla" });
  if (!Number.isInteger(d.validityDays) || d.validityDays < 1 || d.validityDays > 365) throw new ValidationError({ validityDays: "La vigencia va de 1 a 365 días" });
  const lines = d.lines.filter((l) => ["PRODUCT", "SECTION", "NOTE"].includes(l.kind)).slice(0, 200);
  if (!lines.length) throw new ValidationError({ lines: "La plantilla necesita al menos una línea" });
  const data = { name: d.name.trim().slice(0, 120), validityDays: d.validityDays, terms: d.terms.slice(0, 4000), lines: json(lines) };
  if (d.id) return ctx.db.quoteTemplate.update({ where: { id: d.id }, data });
  return ctx.db.quoteTemplate.create({ data: { organizationId: ctx.orgId, ...data } });
}

/** Guarda las líneas y condiciones de una cotización como plantilla. */
export async function templateFromQuote(ctx: ExecContext, quoteId: string, name: string) {
  const q = await ctx.db.quote.findUniqueOrThrow({ where: { id: quoteId }, include: { lines: { orderBy: { position: "asc" } } } });
  const days = q.validUntil ? Math.max(1, Math.round((q.validUntil.getTime() - q.createdAt.getTime()) / 86_400_000)) : 30;
  return saveTemplate(ctx, {
    name: name || `Plantilla de ${q.number}`, validityDays: Math.min(365, days), terms: q.terms ?? "",
    lines: q.lines.filter((l) => l.kind !== "DISCOUNT").map((l) => ({ kind: l.kind, productId: l.productId, description: l.description, quantity: n(l.quantity), unitPrice: n(l.unitPrice), discountPct: n(l.discountPct), taxRate: n(l.taxRate) })),
  });
}

export async function saveDeliveryMethod(ctx: ExecContext, d: { id?: string; name: string; price: number; taxRate: number; freeOver: number | null; active?: boolean }) {
  if (!d.name.trim()) throw new ValidationError({ name: "Escribe el nombre" });
  if (!Number.isFinite(d.price) || d.price < 0) throw new ValidationError({ price: "Precio inválido" });
  if (!Number.isFinite(d.taxRate) || d.taxRate < 0 || d.taxRate > 100) throw new ValidationError({ taxRate: "IVA inválido" });
  if (d.freeOver !== null && (!Number.isFinite(d.freeOver) || d.freeOver <= 0)) throw new ValidationError({ freeOver: "Monto inválido" });
  const data = { name: d.name.trim().slice(0, 80), price: d.price, taxRate: d.taxRate, freeOver: d.freeOver, active: d.active ?? true };
  if (d.id) return ctx.db.deliveryMethod.update({ where: { id: d.id }, data });
  return ctx.db.deliveryMethod.create({ data: { organizationId: ctx.orgId, ...data } });
}

/** Precio del envío según el subtotal (gratis desde `freeOver`). */
export const shippingPrice = (m: { price: unknown; freeOver: unknown }, subtotal: number) => (m.freeOver !== null && m.freeOver !== undefined && subtotal >= n(m.freeOver) ? 0 : n(m.price));

// ───────────────────────────── Cotización en línea y portal ─────────────────────────────

/** Número para WhatsApp: celulares colombianos de 10 dígitos llevan el 57. */
export function waNumber(phone?: string | null) {
  const d = (phone ?? "").replace(/\D/g, "");
  if (!d) return "";
  return d.length === 10 && d.startsWith("3") ? `57${d}` : d;
}

export async function ensureQuoteToken(ctx: ExecContext, quoteId: string) {
  const q = await ctx.db.quote.findUniqueOrThrow({ where: { id: quoteId }, select: { publicToken: true } });
  if (q.publicToken) return q.publicToken;
  const t = token();
  await ctx.db.quote.update({ where: { id: quoteId }, data: { publicToken: t } });
  return t;
}

export async function ensurePortalToken(ctx: ExecContext, customerId: string) {
  const c = await ctx.db.customer.findUniqueOrThrow({ where: { id: customerId }, select: { portalToken: true } });
  if (c.portalToken) return c.portalToken;
  const t = token();
  await ctx.db.customer.update({ where: { id: customerId }, data: { portalToken: t } });
  return t;
}

/** Enlaces para enviar la cotización por WhatsApp o correo. Pasa la cotización de borrador a enviada. */
export async function shareQuote(ctx: ExecContext, quoteId: string, origin: string, channel: "whatsapp" | "email" | "link") {
  const q = await ctx.db.quote.findUniqueOrThrow({ where: { id: quoteId }, include: { customer: true } });
  if (["rejected", "converted"].includes(q.status)) throw new ValidationError({ status: "La cotización ya está cerrada" });
  const t = await ensureQuoteToken(ctx, quoteId);
  const url = `${origin}/f/q/${t}`;
  const org = await prisma.organization.findUnique({ where: { id: ctx.orgId }, select: { name: true } });
  const total = n(q.total).toLocaleString("es-CO", { style: "currency", currency: "COP", maximumFractionDigits: 0 });
  const text = `Hola ${q.customer.name}, te compartimos la cotización ${q.number} de ${org?.name ?? ""} por ${total}. Puedes verla, aceptarla y firmarla aquí: ${url}`;
  const phone = waNumber(q.customer.phone);
  const wa = `https://wa.me/${phone}?text=${encodeURIComponent(text)}`;
  const mail = `mailto:${encodeURIComponent(q.customer.email ?? "")}?subject=${encodeURIComponent(`Cotización ${q.number} · ${org?.name ?? ""}`)}&body=${encodeURIComponent(text)}`;
  if (q.status === "draft") {
    if (!(n(q.total) > 0)) throw new ValidationError({ total: "La cotización debe tener un total mayor que cero" });
    const { applyStatus } = await import("@/lib/core/workflow");
    await applyStatus(ctx, "quote", q.id, "sent", channel === "whatsapp" ? "Enviada por WhatsApp" : channel === "email" ? "Enviada por correo" : "Enlace compartido");
  } else {
    await addActivity(ctx, "quote", q.id, channel === "whatsapp" ? "Enviada por WhatsApp" : channel === "email" ? "Enviada por correo" : "Enlace copiado");
  }
  return { url, wa, mail, hasPhone: !!phone, hasEmail: !!q.customer.email };
}

export async function quoteByToken(t: string) {
  if (!t || t.length < 16) return null;
  const q = await prisma.quote.findUnique({ where: { publicToken: t }, include: { customer: true, lines: { orderBy: { position: "asc" } } } });
  if (!q) return null;
  const org = await prisma.organization.findUnique({ where: { id: q.organizationId }, select: { name: true, legalName: true, taxId: true, status: true, branding: true } });
  if (!org || isOrgBlocked(org.status)) return null;
  // Con la app de Ventas desactivada, los enlaces públicos dejan de funcionar
  if (!(await prisma.organizationModule.findFirst({ where: { organizationId: q.organizationId, moduleKey: "sales", enabled: true }, select: { id: true } }))) return null;
  const term = q.paymentTermId ? await prisma.paymentTerm.findUnique({ where: { id: q.paymentTermId }, select: { name: true, lines: true } }) : null;
  return { q, org, term };
}

export async function markViewed(t: string) {
  const r = await quoteByToken(t);
  if (!r || r.q.viewedAt) return;
  const ctx: ExecContext = { orgId: r.q.organizationId, db: tenantDb(r.q.organizationId), actorId: null };
  await ctx.db.quote.update({ where: { id: r.q.id }, data: { viewedAt: new Date() } });
  await addActivity(ctx, "quote", r.q.id, "El cliente abrió la cotización en línea");
}

const SIGNATURE_MAX = 250_000;
function openForCustomer(q: { status: string; signedAt: Date | null; declinedAt: Date | null; validUntil: Date | null }) {
  if (["rejected", "converted"].includes(q.status)) throw new ValidationError({ quote: "Esta cotización ya está cerrada" });
  if (q.signedAt) throw new ValidationError({ quote: "La cotización ya fue aceptada" });
  if (q.declinedAt) throw new ValidationError({ quote: "La cotización fue rechazada" });
  // Vence al terminar su último día en Bogotá
  if (isQuoteExpired(q.validUntil)) throw new ValidationError({ quote: "La cotización venció; pide una nueva a tu asesor" });
}

/** El cliente acepta y firma. El vendedor registra la aceptación en Workezt (respeta las aprobaciones internas). */
export async function acceptQuote(t: string, d: { name: string; signature: string; accept: boolean }) {
  const r = await quoteByToken(t);
  if (!r) throw new ValidationError({ quote: "Cotización no encontrada" });
  openForCustomer(r.q);
  const name = d.name.trim();
  if (name.length < 3) throw new ValidationError({ name: "Escribe tu nombre completo" });
  if (!d.accept) throw new ValidationError({ accept: "Debes aceptar la cotización y sus condiciones" });
  if (!/^data:image\/png;base64,[A-Za-z0-9+/=]+$/.test(d.signature) || d.signature.length < 200) throw new ValidationError({ signature: "Dibuja tu firma" });
  if (d.signature.length > SIGNATURE_MAX) throw new ValidationError({ signature: "La firma es demasiado grande; intenta de nuevo" });
  const ctx: ExecContext = { orgId: r.q.organizationId, db: tenantDb(r.q.organizationId), actorId: null };
  const claimed = await ctx.db.quote.updateMany({ where: { id: r.q.id, signedAt: null, declinedAt: null }, data: { signedName: name.slice(0, 120), signedAt: new Date(), signatureData: d.signature } });
  if (claimed.count !== 1) throw new ValidationError({ quote: "La cotización ya fue respondida" });
  await addActivity(ctx, "quote", r.q.id, `✍️ ${name} aceptó y firmó la cotización en línea`);
  if (r.q.ownerId) await notify(ctx, [r.q.ownerId], { title: `${r.q.customer.name} aceptó la cotización ${r.q.number}`, body: "Registra la aceptación para convertirla en pedido.", link: `/sales/quotes/${r.q.id}` });
  await emitEvent(ctx, "QuoteSignedOnline", "quote", r.q.id, { number: r.q.number, signedBy: name });
}

export async function declineQuote(t: string, reason: string) {
  const r = await quoteByToken(t);
  if (!r) throw new ValidationError({ quote: "Cotización no encontrada" });
  openForCustomer(r.q);
  const ctx: ExecContext = { orgId: r.q.organizationId, db: tenantDb(r.q.organizationId), actorId: null };
  const claimed = await ctx.db.quote.updateMany({ where: { id: r.q.id, signedAt: null, declinedAt: null }, data: { declinedAt: new Date(), declineReason: reason.trim().slice(0, 1000) } });
  if (claimed.count !== 1) throw new ValidationError({ quote: "La cotización ya fue respondida" });
  await addActivity(ctx, "quote", r.q.id, `El cliente rechazó la cotización en línea${reason.trim() ? `: ${reason.trim()}` : ""}`);
  if (r.q.ownerId) await notify(ctx, [r.q.ownerId], { title: `${r.q.customer.name} rechazó la cotización ${r.q.number}`, body: reason.slice(0, 140), link: `/sales/quotes/${r.q.id}` });
  await emitEvent(ctx, "QuoteDeclinedOnline", "quote", r.q.id, { number: r.q.number });
}

/** Portal del cliente: cotizaciones enviadas, pedidos, facturas con saldo y puntos. */
export async function portalData(t: string) {
  if (!t || t.length < 16) return null;
  const c = await prisma.customer.findUnique({ where: { portalToken: t } });
  if (!c) return null;
  const org = await prisma.organization.findUnique({ where: { id: c.organizationId }, select: { name: true, status: true, branding: true } });
  if (!org || isOrgBlocked(org.status)) return null;
  // Con la app de Ventas desactivada, los enlaces públicos dejan de funcionar
  if (!(await prisma.organizationModule.findFirst({ where: { organizationId: c.organizationId, moduleKey: "sales", enabled: true }, select: { id: true } }))) return null;
  const db = tenantDb(c.organizationId);
  const [quotes, orders, invoices, cards] = await Promise.all([
    db.quote.findMany({ where: { customerId: c.id, status: { not: "draft" } }, orderBy: { createdAt: "desc" }, take: 50 }),
    db.salesOrder.findMany({ where: { customerId: c.id }, orderBy: { createdAt: "desc" }, take: 50 }),
    db.invoice.findMany({ where: { customerId: c.id, status: { in: ["issued", "paid"] } }, orderBy: { issuedAt: "desc" }, take: 50 }),
    db.loyaltyCard.findMany({ where: { customerId: c.id, points: { gt: 0 } }, include: { program: { select: { name: true, type: true, active: true } } } }),
  ]);
  // Toda cotización enviada necesita su enlace para verla desde el portal
  for (const q of quotes.filter((x) => !x.publicToken)) {
    q.publicToken = token();
    await db.quote.update({ where: { id: q.id }, data: { publicToken: q.publicToken } });
  }
  return { customer: c, org, quotes, orders, invoices, cards: cards.filter((x) => x.program.active) };
}

// ───────────────────────────── Análisis de ventas ─────────────────────────────

export const ANALYSIS_DIMS: Record<string, string> = {
  month: "Mes", owner: "Vendedor", team: "Equipo", channel: "Canal", customer: "Cliente", product: "Producto", category: "Categoría", paymentMethod: "Método de pago", city: "Ciudad",
};
export const ANALYSIS_MEASURES: Record<string, string> = { amount: "Ventas sin IVA", qty: "Unidades", orders: "Pedidos", margin: "Margen" };

/** Agrega las líneas de pedidos confirmados por la dimensión elegida. */
export async function salesAnalysis(ctx: ExecContext & { restricted?: (k: never) => boolean }, d: { from: Date; to: Date; dim: string; dim2?: string; ownerOnly?: string }) {
  const lines = await ctx.db.salesOrderLine.findMany({
    where: { kind: { in: ["PRODUCT", "DISCOUNT"] }, order: { organizationId: ctx.orgId, status: { not: "canceled" }, createdAt: { gte: d.from, lt: d.to }, ...(d.ownerOnly ? { ownerId: d.ownerOnly } : {}) } },
    include: { order: { select: { id: true, createdAt: true, ownerId: true, teamId: true, customerId: true, paymentMethod: true, channel: true } } },
    take: 100_000,
  });
  const pids = [...new Set(lines.map((l) => l.productId).filter(Boolean) as string[])];
  const cids = [...new Set(lines.map((l) => l.order.customerId))];
  const [products, customers, teams, members] = await Promise.all([
    ctx.db.product.findMany({ where: { id: { in: pids } }, select: { id: true, name: true, sku: true, category: true, cost: true, kind: true } }),
    ctx.db.customer.findMany({ where: { id: { in: cids } }, select: { id: true, name: true, city: true } }),
    ctx.db.salesTeam.findMany({ select: { id: true, name: true } }),
    ctx.db.membership.findMany({ include: { user: { select: { id: true, name: true } } } }),
  ]);
  const costs = await unitCosts(ctx.db, products); // combos: costo de sus componentes
  const pm = new Map(products.map((p) => [p.id, p])), cm = new Map(customers.map((c) => [c.id, c])), tm = new Map(teams.map((t) => [t.id, t.name])), um = new Map(members.map((m) => [m.user.id, m.user.name]));
  const keyOf = (dim: string, l: (typeof lines)[number]) => {
    const p = l.productId ? pm.get(l.productId) : undefined;
    switch (dim) {
      case "month": return l.order.createdAt.toLocaleDateString("en-CA", { timeZone: "America/Bogota" }).slice(0, 7);
      case "owner": return um.get(l.order.ownerId ?? "") ?? "Sin vendedor";
      case "team": return tm.get(l.order.teamId ?? "") ?? "Sin equipo";
      case "customer": return cm.get(l.order.customerId)?.name ?? "—";
      case "product": return l.kind === "DISCOUNT" ? "Descuentos y recompensas" : p ? `[${p.sku}] ${p.name}` : l.description;
      case "category": return l.kind === "DISCOUNT" ? "Descuentos y recompensas" : p?.category || "Sin categoría";
      case "paymentMethod": return l.order.paymentMethod || "Sin definir";
      case "channel": return l.order.channel || "Sin canal";
      case "city": return cm.get(l.order.customerId)?.city || "Sin ciudad";
      default: return "—";
    }
  };
  type Agg = { amount: number; qty: number; orders: Set<string>; cost: number };
  const rows = new Map<string, Agg & { sub: Map<string, Agg> }>();
  const totals: Agg = { amount: 0, qty: 0, orders: new Set(), cost: 0 };
  const add = (a: Agg, l: (typeof lines)[number], cost: number) => {
    a.amount += n(l.total); a.qty += l.kind === "PRODUCT" ? n(l.quantity) : 0; a.orders.add(l.order.id); a.cost += cost;
  };
  for (const l of lines) {
    const cost = l.productId ? n(l.quantity) * (costs.get(l.productId) ?? 0) : 0;
    const k = keyOf(d.dim, l);
    const row = rows.get(k) ?? { amount: 0, qty: 0, orders: new Set<string>(), cost: 0, sub: new Map() };
    add(row, l, cost);
    if (d.dim2) {
      const k2 = keyOf(d.dim2, l);
      const s = row.sub.get(k2) ?? { amount: 0, qty: 0, orders: new Set<string>(), cost: 0 };
      add(s, l, cost);
      row.sub.set(k2, s);
    }
    rows.set(k, row);
    add(totals, l, cost);
  }
  const out = (a: Agg) => ({ amount: r2(a.amount), qty: r2(a.qty), orders: a.orders.size, margin: r2(a.amount - a.cost) });
  const list = [...rows.entries()].map(([key, a]) => ({ key, ...out(a), sub: [...a.sub.entries()].map(([k2, s]) => ({ key: k2, ...out(s) })).sort((x, y) => y.amount - x.amount) }));
  list.sort((a, b) => (d.dim === "month" ? a.key.localeCompare(b.key) : b.amount - a.amount));
  const columns = d.dim2 ? [...new Set(list.flatMap((r) => r.sub.map((s) => s.key)))].sort((a, b) => (d.dim2 === "month" ? a.localeCompare(b) : 0)) : [];
  return { rows: list, totals: out(totals), columns, lineCount: lines.length };
}

// ───────────────────────────── Variantes de producto ─────────────────────────────

export async function saveAttribute(ctx: ExecContext, d: { id?: string; name: string; values: string[] }) {
  const name = d.name.trim();
  if (!name) throw new ValidationError({ name: "Escribe el nombre del atributo (ej. Color)" });
  const values = [...new Set(d.values.map((v) => v.trim()).filter(Boolean))].slice(0, 100);
  if (!values.length) throw new ValidationError({ values: "Escribe al menos un valor" });
  const clash = await ctx.db.productAttribute.findFirst({ where: { name: { equals: name, mode: "insensitive" }, ...(d.id ? { id: { not: d.id } } : {}) } });
  if (clash) throw new ValidationError({ name: `Ya existe el atributo ${clash.name}` });
  if (d.id) return ctx.db.productAttribute.update({ where: { id: d.id }, data: { name, values } });
  return ctx.db.productAttribute.create({ data: { organizationId: ctx.orgId, name, values } });
}

const abbr = (v: string) => v.normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/[^A-Za-z0-9]/g, "").toUpperCase().slice(0, 4) || "X";

/** Crea las combinaciones de variantes de un producto (las que ya existen se omiten). */
export async function generateVariants(ctx: ExecContext, productId: string, selection: Record<string, string[]>) {
  const base = await ctx.db.product.findUniqueOrThrow({ where: { id: productId } });
  if (base.parentId) throw new ValidationError({ productId: "Elige el producto principal, no una variante" });
  const attrs = await ctx.db.productAttribute.findMany({ where: { name: { in: Object.keys(selection) } } });
  const dims = attrs.map((a) => ({ name: a.name, values: (selection[a.name] ?? []).filter((v) => a.values.includes(v)) })).filter((x) => x.values.length);
  if (!dims.length) throw new ValidationError({ selection: "Marca al menos un valor" });
  let combos: Record<string, string>[] = [{}];
  for (const dm of dims) combos = combos.flatMap((c) => dm.values.map((v) => ({ ...c, [dm.name]: v })));
  if (combos.length > 200) throw new ValidationError({ selection: `Son ${combos.length} combinaciones; el máximo es 200 por vez` });
  // La base devuelve las claves en otro orden: se comparan ordenadas. El candado evita que dos clics creen lo mismo
  const canon = (v: Record<string, string>) => JSON.stringify(Object.entries(v ?? {}).sort(([a], [b]) => (a < b ? -1 : 1)));
  let created = 0;
  await ctx.db.$transaction(async (tx) => {
    const db = tx as unknown as typeof ctx.db;
    await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtext(${`variants:${base.id}`}))::text`;
    const existing = await db.product.findMany({ where: { parentId: base.id }, select: { variantValues: true, sku: true } });
    const seen = new Set(existing.map((e) => canon(e.variantValues as Record<string, string>)));
    const skus = new Set((await db.product.findMany({ where: { sku: { startsWith: base.sku } }, select: { sku: true } })).map((p) => p.sku));
    for (const c of combos) {
      const sorted = Object.fromEntries(Object.entries(c).sort(([a], [b]) => a.localeCompare(b)));
      if (seen.has(canon(sorted))) continue;
      let sku = `${base.sku}-${Object.values(sorted).map(abbr).join("-")}`;
      for (let i = 2; skus.has(sku); i++) sku = `${base.sku}-${Object.values(sorted).map(abbr).join("-")}-${i}`;
      skus.add(sku);
      await db.product.create({
        data: {
          organizationId: ctx.orgId, sku, name: `${base.name} (${Object.values(sorted).join(", ")})`, category: base.category, unit: base.unit,
          price: base.price, cost: base.cost, kind: base.kind === "COMBO" ? "GOODS" : base.kind, invoicePolicy: base.invoicePolicy, taxRate: base.taxRate, vatType: base.vatType, tracking: base.tracking,
          canBeSold: base.canBeSold, canBePurchased: base.canBePurchased, defaultSupplierId: base.defaultSupplierId,
          contentQty: base.contentQty, contentUnit: base.contentUnit, purchaseUnit: base.purchaseUnit, purchaseFactor: base.purchaseFactor,
          // Lo fiscal, sanitario y de clasificación es del artículo, no de la talla o el color (código de barras, referencia y foto sí son propios)
          unspscCode: base.unspscCode, incRate: base.incRate, invimaCode: base.invimaCode, requiresLotExpiry: base.requiresLotExpiry, brand: base.brand, familyId: base.familyId, specs: json(base.specs),
          salesDescription: base.salesDescription, weightKg: base.weightKg, volumeL: base.volumeL, lengthCm: base.lengthCm, widthCm: base.widthCm, heightCm: base.heightCm, leadTimeDays: base.leadTimeDays, parentId: base.id, variantValues: json(sorted),
        },
      });
      created++;
    }
  }, { timeout: 60_000 });
  await addActivity(ctx, "product", base.id, `${created} variante(s) creada(s)`);
  return { created, skipped: combos.length - created };
}
