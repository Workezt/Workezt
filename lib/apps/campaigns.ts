import type { ExecContext, OrgContext } from "@/lib/core/context";
import { prisma } from "@/lib/core/prisma";
import type { TenantDb } from "@/lib/core/db";
import { hasPermission, membershipPermissions } from "@/lib/core/permissions";
import { emitEvent } from "@/lib/core/events";
import { getUsdRatesInfo } from "./trm";
import { dateToKey, isDateKey, keyToDate, localKey, localNow } from "./commercial-calendar";
import { OBJECTIVES, type CampaignDailyInput } from "./campaign-calc";

/**
 * Campañas de pauta por vendedor. La inversión se registra en USD y la venta en la moneda de la
 * organización; la TRM de cada fecha las hace comparables. Alcance: con `scope:own:campaigns`
 * el usuario solo ve y gestiona sus campañas (y queda como vendedor en el calendario comercial).
 */
export type CampaignScope = { userId: string; own: boolean; manage: boolean; tz: string; currency: string };

export async function campaignScope(ctx: OrgContext): Promise<CampaignScope> {
  const org = await prisma.organization.findUnique({ where: { id: ctx.orgId }, select: { timezone: true, currency: true } });
  return {
    userId: ctx.user.id,
    own: ctx.restricted("scope:own:campaigns"),
    manage: ctx.can("campaigns.manage"),
    tz: org?.timezone || "America/Bogota",
    currency: org?.currency || ctx.org.currency || "COP",
  };
}

const sellerWhere = (s: CampaignScope) => (s.own ? { sellerId: s.userId } : {});
export const canManageCampaign = (s: CampaignScope, sellerId: string) => !s.own || sellerId === s.userId;

/** Personas que pueden figurar como vendedor de una campaña: miembros activos con permiso de edición. */
export async function campaignSellers(ctx: ExecContext, s: CampaignScope) {
  const ms = await ctx.db.membership.findMany({ where: { status: "ACTIVE" }, include: { user: { select: { id: true, name: true } }, role: { select: { permissions: true } } } });
  return ms
    .filter((m) => hasPermission(membershipPermissions(m), "campaigns.write") && (!s.own || m.userId === s.userId))
    .map((m) => ({ id: m.user.id, name: m.user.name }))
    .sort((a, b) => a.name.localeCompare(b.name, "es"));
}

async function userNames(ids: string[]) {
  const users = await prisma.user.findMany({ where: { id: { in: [...new Set(ids)] } }, select: { id: true, name: true } });
  return new Map(users.map((u) => [u.id, u.name]));
}

export type CampaignListItem = {
  id: string; name: string; platform: string; investment: number; sales: number; leads: number; targetMultiple: number;
  status: string; startDate: string; endDate: string | null; notes: string | null;
  /** TRM de la fecha de inicio: solo convierte la inversión manual (sin matriz diaria). */
  trm: number;
  /** Alguna TRM usada (inicio o días de la matriz) no es la oficial: se muestra "TRM estimada". */
  trmEstimated: boolean;
  objective: string | null; plannedBudget: number | null; plannedCurrency: string | null; utmCampaign: string | null;
  /** Presupuesto planeado convertido a USD (para compararlo con la inversión real). */
  plannedUsd: number | null;
  /** Inversión real total en USD (matriz diaria o manual), sin filtro de fechas. */
  spentUsd: number;
  /** Prospectos del formulario web cuyo utm_campaign coincide con la campaña. */
  webLeads: number;
  daily: { sales: number; investmentUsd: number; investmentLocal: number; mensajes: number; transacciones: number; days: number; firstDate: string | null; lastDate: string | null };
  dailyRows: { fecha: string; ventaDelDia: number; presupuestoPublicidad: number; mensajes: number; transacciones: number; trm: number }[];
  seller: { id: string; name: string };
  product: { id: string; name: string; sku: string } | null;
  canEdit: boolean;
};

/** Valor de utm_campaign que identifica la campaña: el configurado o, si no hay, su nombre (sin mayúsculas ni espacios extremos). */
export const campaignUtmKey = (c: { name: string; utmCampaign?: string | null }) => (c.utmCampaign?.trim() || c.name).trim().toLowerCase();

/** Prospectos del sitio web por valor de utm_campaign (normalizado). Solo lectura y dentro de la organización. */
export async function webLeadsByUtmCampaign(ctx: ExecContext): Promise<Map<string, number>> {
  const leads = await ctx.db.webLead.findMany({ select: { utm: true }, take: 50_000 });
  const out = new Map<string, number>();
  for (const l of leads) {
    const v = (l.utm as Record<string, unknown> | null)?.utm_campaign;
    if (typeof v !== "string" || !v.trim()) continue;
    const k = v.trim().toLowerCase();
    out.set(k, (out.get(k) ?? 0) + 1);
  }
  return out;
}

/** Campañas con los totales y filas de su matriz diaria (para recalcular por rango en la UI). */
export async function listCampaigns(ctx: ExecContext, s: CampaignScope): Promise<CampaignListItem[]> {
  const campaigns = await ctx.db.campaign.findMany({ where: sellerWhere(s), orderBy: { createdAt: "desc" }, take: 2000 });
  const ids = campaigns.map((c) => c.id);
  const [rows, names, products, webLeads] = await Promise.all([
    ctx.db.campaignDaily.findMany({
      where: { campaignId: { in: ids } }, orderBy: { fecha: "asc" },
      select: { campaignId: true, fecha: true, ventaDelDia: true, presupuestoPublicidad: true, mensajes: true, transacciones: true },
    }),
    userNames(campaigns.map((c) => c.sellerId)),
    ctx.db.product.findMany({ where: { id: { in: campaigns.map((c) => c.productId).filter((x): x is string => !!x) } }, select: { id: true, name: true, sku: true } }),
    campaigns.length ? webLeadsByUtmCampaign(ctx) : Promise.resolve(new Map<string, number>()),
  ]);
  const productOf = new Map(products.map((p) => [p.id, p]));
  // Cada día de la matriz se convierte con su propia TRM; la inversión manual, con la de la fecha de inicio.
  const startKeys = campaigns.map((c) => localKey(c.startDate.getTime(), s.tz));
  const rowKeys = rows.map((r) => dateToKey(r.fecha));
  const { rates, estimated } = await getUsdRatesInfo(s.currency, [...new Set([...startKeys, ...rowKeys])]);
  // Presupuesto planeado en COP para una organización en otra moneda: se pasa a USD con la TRM COP del inicio.
  const copKeys = s.currency.toUpperCase() === "COP" ? [] : campaigns.filter((c) => c.plannedBudget && c.plannedCurrency === "COP").map((_, i) => startKeys[i]);
  const cop = copKeys.length ? await getUsdRatesInfo("COP", copKeys) : null;

  const byCampaign = new Map<string, CampaignListItem["dailyRows"]>();
  const estimatedCampaign = new Set<string>();
  rows.forEach((r, i) => {
    const list = byCampaign.get(r.campaignId) ?? [];
    list.push({ fecha: rowKeys[i], ventaDelDia: r.ventaDelDia, presupuestoPublicidad: r.presupuestoPublicidad, mensajes: r.mensajes, transacciones: r.transacciones, trm: rates[rowKeys[i]] });
    if (estimated.has(rowKeys[i]) && r.presupuestoPublicidad > 0) estimatedCampaign.add(r.campaignId);
    byCampaign.set(r.campaignId, list);
  });

  return campaigns.map((c, i) => {
    const dailyRows = byCampaign.get(c.id) ?? [];
    const daily = dailyRows.reduce(
      (a, r) => ({
        sales: a.sales + r.ventaDelDia, investmentUsd: a.investmentUsd + r.presupuestoPublicidad, investmentLocal: a.investmentLocal + r.presupuestoPublicidad * (r.trm || 0),
        mensajes: a.mensajes + r.mensajes, transacciones: a.transacciones + r.transacciones, days: a.days + 1,
        firstDate: a.firstDate ?? r.fecha, lastDate: r.fecha,
      }),
      { sales: 0, investmentUsd: 0, investmentLocal: 0, mensajes: 0, transacciones: 0, days: 0, firstDate: null as string | null, lastDate: null as string | null },
    );
    const p = c.productId ? productOf.get(c.productId) : undefined;
    const trm = rates[startKeys[i]];
    const spentUsd = daily.days > 0 ? daily.investmentUsd : c.investment;
    const usesStartTrm = daily.days === 0 && c.investment > 0;
    let plannedUsd: number | null = null;
    if (c.plannedBudget != null && c.plannedBudget > 0) {
      const pc = (c.plannedCurrency || "USD").toUpperCase();
      const rate = pc === "USD" ? 1 : pc === s.currency.toUpperCase() ? trm : cop?.rates[startKeys[i]] ?? 0;
      plannedUsd = rate > 0 ? c.plannedBudget / rate : null;
    }
    return {
      id: c.id, name: c.name, platform: c.platform, investment: c.investment, sales: c.sales, leads: c.leads,
      targetMultiple: c.targetMultiple, status: c.status, startDate: startKeys[i], endDate: c.endDate ? localKey(c.endDate.getTime(), s.tz) : null,
      notes: c.notes, trm, daily, dailyRows,
      trmEstimated: estimatedCampaign.has(c.id) || (usesStartTrm && estimated.has(startKeys[i])),
      objective: c.objective, plannedBudget: c.plannedBudget, plannedCurrency: c.plannedCurrency, utmCampaign: c.utmCampaign,
      plannedUsd, spentUsd, webLeads: webLeads.get(campaignUtmKey(c)) ?? 0,
      seller: { id: c.sellerId, name: names.get(c.sellerId) ?? "—" },
      product: p ? { id: p.id, name: p.name, sku: p.sku } : null,
      canEdit: canManageCampaign(s, c.sellerId),
    };
  });
}

// ─── Crear / editar / eliminar ───

export type CampaignInput = {
  name: string; sellerId?: string; productId?: string | null; investment?: number; sales?: number; leads?: number;
  targetMultiple?: number; platform?: string; notes?: string | null; status?: string; startDate?: string; endDate?: string | null;
  /** Ausente = no se toca; vacío = sin dato. */
  objective?: string | null; plannedBudget?: number | null; plannedCurrency?: string | null; utmCampaign?: string | null;
};

const nonNeg = (v: unknown, fallback = 0) => {
  const n = typeof v === "number" ? v : parseFloat(String(v ?? ""));
  return Number.isFinite(n) && n >= 0 ? n : fallback;
};

async function loadOwned(ctx: ExecContext, s: CampaignScope, id: string) {
  const c = await ctx.db.campaign.findFirst({ where: { id } });
  if (!c) throw new Error("Campaña no encontrada");
  if (!canManageCampaign(s, c.sellerId)) throw new Error("Solo puedes gestionar tus campañas");
  return c;
}

/** Objetivo, presupuesto planeado y utm_campaign: solo se cambian los campos enviados. */
function campaignExtras(input: CampaignInput) {
  const out: { objective?: string | null; plannedBudget?: number | null; plannedCurrency?: string | null; utmCampaign?: string | null } = {};
  if (input.objective !== undefined) {
    const v = String(input.objective ?? "").trim();
    if (v.length > 60) throw new Error("El objetivo es muy largo");
    // Se aceptan las opciones de la lista y, por compatibilidad, un texto libre ya guardado.
    out.objective = v ? OBJECTIVES.find((o) => o.toLowerCase() === v.toLowerCase()) ?? v : null;
  }
  if (input.plannedBudget !== undefined) {
    const raw = input.plannedBudget;
    if (raw === null || String(raw).trim() === "") out.plannedBudget = null;
    else {
      const n = typeof raw === "number" ? raw : parseFloat(String(raw));
      if (!Number.isFinite(n) || n < 0) throw new Error("El presupuesto planeado debe ser un número positivo");
      if (n > 999_999_999_999) throw new Error("El presupuesto planeado es demasiado alto");
      out.plannedBudget = n;
    }
  }
  const cur = String(input.plannedCurrency ?? "").trim().toUpperCase();
  if (cur && cur !== "COP" && cur !== "USD") throw new Error("La moneda del presupuesto debe ser COP o USD");
  if (out.plannedBudget === null) out.plannedCurrency = null;
  else if (out.plannedBudget !== undefined) out.plannedCurrency = cur || "USD";
  else if (input.plannedCurrency !== undefined) out.plannedCurrency = cur || null;
  if (input.utmCampaign !== undefined) {
    const v = String(input.utmCampaign ?? "").trim();
    if (v.length > 120) throw new Error("El valor de utm_campaign es muy largo");
    out.utmCampaign = v || null;
  }
  return out;
}

export async function saveCampaign(ctx: ExecContext, s: CampaignScope, input: CampaignInput, id?: string) {
  const name = String(input.name ?? "").trim();
  if (!name) throw new Error("Nombre requerido");
  if (name.length > 160) throw new Error("El nombre es muy largo");
  if (input.startDate && !isDateKey(input.startDate)) throw new Error("Fecha de inicio inválida");
  if (input.endDate && !isDateKey(input.endDate)) throw new Error("Fecha final inválida");
  if (input.startDate && input.endDate && input.endDate < input.startDate) throw new Error("La fecha final no puede ser anterior a la inicial");
  const status = input.status === "PAUSED" ? "PAUSED" : "ACTIVE";
  const extra = campaignExtras(input);

  const existing = id ? await loadOwned(ctx, s, id) : null;
  // Con alcance propio no se puede asignar a otro vendedor.
  let sellerId = s.own ? s.userId : input.sellerId || existing?.sellerId || s.userId;
  if (sellerId !== existing?.sellerId && sellerId !== s.userId) {
    const ok = await ctx.db.membership.findFirst({ where: { userId: sellerId, status: "ACTIVE" } });
    if (!ok) throw new Error("El vendedor no pertenece a la organización");
  }
  if (existing && !sellerId) sellerId = existing.sellerId;
  if (input.productId) {
    const p = await ctx.db.product.findFirst({ where: { id: input.productId }, select: { id: true } });
    if (!p) throw new Error("Producto no encontrado");
  }
  // Las fechas de inicio/fin se guardan al mediodía UTC del día elegido: estable en cualquier zona.
  const data = {
    name, sellerId,
    productId: input.productId || null,
    investment: nonNeg(input.investment), sales: nonNeg(input.sales), leads: Math.round(nonNeg(input.leads)),
    targetMultiple: nonNeg(input.targetMultiple, 10) || 10,
    platform: String(input.platform || "Meta Ads").slice(0, 60),
    notes: input.notes ? String(input.notes).slice(0, 2000) : null,
    status,
    ...(input.startDate ? { startDate: new Date(`${input.startDate}T12:00:00Z`) } : {}),
    endDate: input.endDate ? new Date(`${input.endDate}T12:00:00Z`) : null,
    ...extra,
  };
  if (existing) return ctx.db.campaign.update({ where: { id: existing.id }, data });
  const created = await ctx.db.campaign.create({ data: { ...data, organizationId: ctx.orgId } });
  await emitEvent(ctx, "CampaignCreated", "campaign", created.id, { name, platform: data.platform, sellerId });
  return created;
}

export async function deleteCampaign(ctx: ExecContext, s: CampaignScope, id: string) {
  const c = await loadOwned(ctx, s, id);
  await ctx.db.campaignDaily.deleteMany({ where: { campaignId: c.id } });
  await ctx.db.campaign.delete({ where: { id: c.id } });
}

// ─── Matriz diaria ───

const MAX_NUM = 999_999_999;
const clampNum = (v: unknown) => Math.min(MAX_NUM, nonNeg(v));

export async function getCampaignDays(ctx: ExecContext, s: CampaignScope, campaignId: string): Promise<CampaignDailyInput[]> {
  const c = await ctx.db.campaign.findFirst({ where: { id: campaignId, ...sellerWhere(s) }, select: { id: true } });
  if (!c) throw new Error("Campaña no encontrada");
  const rows = await ctx.db.campaignDaily.findMany({ where: { campaignId }, orderBy: { fecha: "asc" } });
  const keys = rows.map((r) => dateToKey(r.fecha));
  const { rates, estimated } = await getUsdRatesInfo(s.currency, keys);
  return rows.map((r, i) => ({
    id: r.id, fecha: keys[i], mensajes: r.mensajes, transacciones: r.transacciones,
    presupuestoPublicidad: r.presupuestoPublicidad, ventaDelDia: r.ventaDelDia, trm: rates[keys[i]], trmEstimated: estimated.has(keys[i]),
  }));
}

// Log append-only del calendario comercial: cuándo se registró cada venta y quién lo hizo.
async function logSalesEvent(ctx: ExecContext, sellerId: string, campaignId: string, fecha: Date, value: number) {
  if (!ctx.actorId) return;
  await ctx.db.sellerReportEvent.create({ data: { organizationId: ctx.orgId, sellerId, date: fecha, campaignId, kind: "SALES", value, actorId: ctx.actorId } });
}

export type DayInput = { fecha?: string; mensajes?: number; transacciones?: number; presupuestoPublicidad?: number; ventaDelDia?: number };

type DayCampaign = { sellerId: string; startDate: Date; endDate: Date | null };

const fmtKey = (k: string) => `${k.slice(8, 10)}/${k.slice(5, 7)}/${k.slice(0, 4)}`;

/** Un día nuevo (o una fecha cambiada) debe caer dentro de la campaña y no ser futuro. Aplica a todos. */
function assertDayInCampaign(c: DayCampaign, key: string, s: CampaignScope) {
  const start = localKey(c.startDate.getTime(), s.tz);
  const end = c.endDate ? localKey(c.endDate.getTime(), s.tz) : null;
  if (key < start) throw new Error(`La campaña empieza el ${fmtKey(start)}: no se pueden registrar días antes de esa fecha`);
  if (end && key > end) throw new Error(`La campaña terminó el ${fmtKey(end)}: no se pueden registrar días después de esa fecha`);
  if (key > localNow(s.tz).key) throw new Error("No se pueden registrar días futuros");
}

/**
 * Un día que el vendedor ya cerró solo lo corrige quien administra las campañas (campaigns.manage).
 * Devuelve true si el día está cerrado (para recalcular el cierre después del cambio).
 */
async function assertDayOpen(ctx: ExecContext, s: CampaignScope, sellerId: string, fecha: Date): Promise<boolean> {
  const close = await ctx.db.sellerDailyClose.findFirst({ where: { sellerId, date: fecha }, select: { id: true } });
  if (!close) return false;
  if (!s.manage) throw new Error(`El día ${fmtKey(dateToKey(fecha))} ya fue cerrado. Pide a quien administra las campañas que haga la corrección`);
  return true;
}

/** Recalcula lo vendido del cierre del día con la misma regla del cierre: suma de la venta del día de sus campañas. */
async function refreshDayClose(ctx: ExecContext, sellerId: string, fecha: Date) {
  const close = await ctx.db.sellerDailyClose.findFirst({ where: { sellerId, date: fecha } });
  if (!close) return;
  const dayRows = await ctx.db.campaignDaily.findMany({ where: { fecha, campaign: { sellerId } }, select: { ventaDelDia: true } });
  const totalSold = dayRows.reduce((t, r) => t + r.ventaDelDia, 0);
  if (totalSold === close.totalSold && (!close.noSales || totalSold === 0)) return;
  await ctx.db.sellerDailyClose.update({ where: { id: close.id }, data: { totalSold, noSales: close.noSales && totalSold === 0 } });
}

export async function addCampaignDay(ctx: ExecContext, s: CampaignScope, campaignId: string, input: DayInput): Promise<CampaignDailyInput> {
  const c = await loadOwned(ctx, s, campaignId);
  if (!input.fecha || !isDateKey(input.fecha)) throw new Error("Fecha inválida");
  assertDayInCampaign(c, input.fecha, s);
  const fecha = keyToDate(input.fecha);
  if (await ctx.db.campaignDaily.findFirst({ where: { campaignId, fecha } })) throw new Error("Ya existe un registro para esa fecha");
  const closed = await assertDayOpen(ctx, s, c.sellerId, fecha);
  const row = await ctx.db.campaignDaily.create({
    data: {
      organizationId: ctx.orgId, campaignId, fecha,
      mensajes: Math.round(clampNum(input.mensajes)), transacciones: Math.round(clampNum(input.transacciones)),
      presupuestoPublicidad: clampNum(input.presupuestoPublicidad), ventaDelDia: clampNum(input.ventaDelDia),
    },
  });
  if (row.ventaDelDia > 0) await logSalesEvent(ctx, c.sellerId, c.id, fecha, row.ventaDelDia);
  if (closed) await refreshDayClose(ctx, c.sellerId, fecha);
  const { rates, estimated } = await getUsdRatesInfo(s.currency, [input.fecha]);
  return {
    id: row.id, fecha: input.fecha, mensajes: row.mensajes, transacciones: row.transacciones, presupuestoPublicidad: row.presupuestoPublicidad,
    ventaDelDia: row.ventaDelDia, trm: rates[input.fecha], trmEstimated: estimated.has(input.fecha),
  };
}

async function loadDay(ctx: ExecContext, s: CampaignScope, id: string) {
  const day = await ctx.db.campaignDaily.findFirst({ where: { id }, include: { campaign: { select: { id: true, sellerId: true, startDate: true, endDate: true } } } });
  if (!day) throw new Error("Registro no encontrado");
  if (!canManageCampaign(s, day.campaign.sellerId)) throw new Error("Solo puedes gestionar tus campañas");
  return day;
}

export async function updateCampaignDay(ctx: ExecContext, s: CampaignScope, id: string, input: DayInput) {
  const day = await loadDay(ctx, s, id);
  const sellerId = day.campaign.sellerId;
  let fecha = day.fecha;
  if (input.fecha !== undefined) {
    if (!isDateKey(input.fecha)) throw new Error("Fecha inválida");
    fecha = keyToDate(input.fecha);
    if (fecha.getTime() !== day.fecha.getTime()) {
      assertDayInCampaign(day.campaign, input.fecha, s);
      if (await ctx.db.campaignDaily.findFirst({ where: { campaignId: day.campaignId, fecha } })) throw new Error("Ya existe un registro para esa fecha");
    }
  }
  const moved = fecha.getTime() !== day.fecha.getTime();
  const closedBefore = await assertDayOpen(ctx, s, sellerId, day.fecha);
  const closedAfter = moved ? await assertDayOpen(ctx, s, sellerId, fecha) : closedBefore;
  const row = await ctx.db.campaignDaily.update({
    where: { id },
    data: {
      fecha,
      mensajes: input.mensajes !== undefined ? Math.round(clampNum(input.mensajes)) : day.mensajes,
      transacciones: input.transacciones !== undefined ? Math.round(clampNum(input.transacciones)) : day.transacciones,
      presupuestoPublicidad: input.presupuestoPublicidad !== undefined ? clampNum(input.presupuestoPublicidad) : day.presupuestoPublicidad,
      ventaDelDia: input.ventaDelDia !== undefined ? clampNum(input.ventaDelDia) : day.ventaDelDia,
    },
  });
  if (row.ventaDelDia !== day.ventaDelDia || moved) {
    await logSalesEvent(ctx, sellerId, day.campaignId, row.fecha, row.ventaDelDia);
  }
  // Corrección de un administrador sobre un día cerrado: el cierre queda con el total nuevo.
  if (closedBefore) await refreshDayClose(ctx, sellerId, day.fecha);
  if (moved && closedAfter) await refreshDayClose(ctx, sellerId, fecha);
  return row;
}

export async function deleteCampaignDay(ctx: ExecContext, s: CampaignScope, id: string) {
  const day = await loadDay(ctx, s, id);
  const closed = await assertDayOpen(ctx, s, day.campaign.sellerId, day.fecha);
  await ctx.db.campaignDaily.delete({ where: { id: day.id } });
  if (closed) await refreshDayClose(ctx, day.campaign.sellerId, day.fecha);
}

/** Aplica de una vez los cambios de la matriz: borra, edita (y valida fechas repetidas). */
export async function saveCampaignDays(ctx: ExecContext, s: CampaignScope, campaignId: string, changes: { deleted: string[]; updated: Record<string, DayInput> }) {
  await loadOwned(ctx, s, campaignId);
  const own = new Set((await ctx.db.campaignDaily.findMany({ where: { campaignId }, select: { id: true } })).map((r) => r.id));
  // Todo o nada: si un día no se puede guardar (cerrado, fuera de fechas…), no queda nada a medias.
  await ctx.db.$transaction(async (t) => {
    const tctx: ExecContext = { ...ctx, db: t as unknown as TenantDb };
    for (const id of changes.deleted) if (own.has(id)) await deleteCampaignDay(tctx, s, id);
    for (const [id, fields] of Object.entries(changes.updated)) {
      if (!own.has(id) || changes.deleted.includes(id) || Object.keys(fields).length === 0) continue;
      await updateCampaignDay(tctx, s, id, fields);
    }
  });
}

export async function searchProducts(ctx: ExecContext, q: string) {
  const term = q.trim();
  const rows = await ctx.db.product.findMany({
    where: { active: true, canBeSold: true, ...(term ? { OR: [{ name: { contains: term, mode: "insensitive" } }, { sku: { contains: term, mode: "insensitive" } }] } : {}) },
    select: { id: true, name: true, sku: true }, orderBy: { name: "asc" }, take: 20,
  });
  return rows.map((p) => ({ id: p.id, name: p.name, hint: p.sku }));
}
