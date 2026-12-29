"use server";

import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { actionContext } from "@/lib/core/context";
import { archiveBom, buyShortages, closeProduction, createBom, createProduction, produce, unbuild, workOrderAction } from "@/lib/apps/manufacturing";
import { checkCenter } from "@/lib/apps/work-areas";
import { nonNegative } from "@/lib/apps/ops-shared";
import { ValidationError } from "@/lib/apps/crm";
import { safeAction } from "@/lib/ui/action";
import type { ActionResult } from "@/components/action-form";

const s = (f: FormData, k: string) => String(f.get(k) ?? "").trim();

export async function saveProduction(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await actionContext("manufacturing.write", "manufacturing");
    // Pedido de venta ligado (trazabilidad): debe existir en esta empresa
    const so = s(form, "salesOrderId") ? await ctx.db.salesOrder.findFirst({ where: { id: s(form, "salesOrderId") }, select: { id: true, number: true } }) : null;
    const mo = await createProduction(ctx, {
      productId: s(form, "productId"), quantity: Number(s(form, "quantity")), warehouseId: s(form, "warehouseId") || undefined,
      scheduledAt: s(form, "scheduledAt") || undefined, origin: s(form, "origin") || so?.number || undefined, salesOrderId: so?.id,
    });
    redirect(`/manufacturing/orders/${mo.id}`);
  });
}

export async function produceAction(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await actionContext("manufacturing.write", "manufacturing");
    const id = s(form, "id");
    // Lotes elegidos: «lot:<producto>:<lote>» = cantidad. El formulario exige elegirlos (sugerencia FEFO)
    const lots: Record<string, { lotId: string; qty: number }[]> = {};
    for (const [k, v] of form.entries()) {
      const m = /^lot:([^:]+):(.+)$/.exec(k);
      const qty = Number(String(v).replace(",", "."));
      if (m && qty > 0) (lots[m[1]] ??= []).push({ lotId: m[2], qty });
    }
    const exp = s(form, "producedLotExpiry");
    if (exp && !/^\d{4}-\d{2}-\d{2}$/.test(exp)) throw new ValidationError({ producedLotExpiry: "La fecha de vencimiento no es válida" });
    const r = await produce(ctx, id, s(form, "quantity") ? Number(s(form, "quantity")) : undefined, {
      requireLots: true, lots, producedLot: { name: s(form, "producedLot") || undefined, expiresAt: exp ? new Date(`${exp}T12:00:00Z`) : null },
    });
    revalidatePath(`/manufacturing/orders/${id}`);
    return { ok: `Producidas ${r.produced} unidades. Componentes consumidos y terminado ingresado al inventario.` };
  });
}

export async function unbuildAction(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await actionContext("manufacturing.write", "manufacturing");
    const id = s(form, "id");
    const r = await unbuild(ctx, id, Number(s(form, "quantity")));
    revalidatePath(`/manufacturing/orders/${id}`);
    return { ok: `Desarme ${r.number}: ${r.qty} unidades desarmadas y componentes devueltos al inventario.` };
  });
}

export async function closeProductionAction(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await actionContext("manufacturing.write", "manufacturing");
    const r = await closeProduction(ctx, s(form, "id"), s(form, "reason"));
    revalidatePath(`/manufacturing/orders/${s(form, "id")}`);
    return { ok: r.made > 0 ? "Orden terminada por lo producido" : "Orden cancelada" };
  });
}

export async function workOrderStep(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await actionContext("manufacturing.write", "manufacturing");
    await workOrderAction(ctx, s(form, "id"), s(form, "op") === "finish" ? "finish" : "start", { machineId: s(form, "machineId") || undefined, operatorId: s(form, "operatorId") || undefined });
    revalidatePath("/manufacturing/queue");
    revalidatePath(`/manufacturing/orders/${s(form, "productionId")}`);
  });
}

export async function archiveBomAction(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await actionContext("manufacturing.write", "manufacturing");
    await archiveBom(ctx, s(form, "id"));
    revalidatePath("/manufacturing/boms");
  });
}

export async function saveBom(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await actionContext("manufacturing.write", "manufacturing");
    let raw: { productId: string; quantity: number }[];
    try { raw = JSON.parse(s(form, "lines") || "[]"); } catch { throw new ValidationError({ lines: "No se pudieron leer los componentes: recarga la página e intenta de nuevo" }); }
    const lines = (Array.isArray(raw) ? raw : []).filter((l) => l?.productId).map((l) => ({ componentId: l.productId, quantity: l.quantity, scrapPct: Number(s(form, `scrap_${l.productId}`) || 0) }));
    const operations = Array.from({ length: 20 }, (_, i) => i).map((i) => ({ workCenterId: s(form, `op_wc_${i}`), name: s(form, `op_name_${i}`), durationMinutes: Number(s(form, `op_min_${i}`) || 0) })).filter((o) => o.workCenterId || o.name || o.durationMinutes);
    if (operations.some((o) => !o.workCenterId || !o.name || !(o.durationMinutes > 0))) throw new ValidationError({ operations: "Completa nombre, centro de trabajo y minutos de cada operación" });
    await createBom(ctx, { productId: s(form, "productId"), code: s(form, "code"), type: s(form, "type") || "NORMAL", quantity: Number(s(form, "quantity") || 1), lines, operations });
    redirect("/manufacturing/boms");
  });
}

export async function saveWorkCenter(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await actionContext("manufacturing.write", "manufacturing");
    if (!s(form, "code") || !s(form, "name")) return { error: "Código y nombre son obligatorios" };
    const id = s(form, "id"), code = s(form, "code").toUpperCase();
    if (await ctx.db.workCenter.findFirst({ where: { code, ...(id ? { id: { not: id } } : {}) } })) return { error: `Ya existe un centro de trabajo con el código ${code}` };
    const active = !id || form.get("active") === "on";
    const kind = ["MACHINE", "ASSEMBLY", "AREA"].includes(s(form, "kind")) ? s(form, "kind") : "GENERAL";
    if (id && (!active || kind !== "MACHINE") && (await ctx.db.moldChange.findFirst({ where: { workCenterId: id, finishedAt: null } }))) return { error: `Tiene un molde montado: desmóntalo antes de ${active ? "cambiarle el tipo" : "desactivarla"}` };
    // Lo que el formulario no envía se conserva
    const parentId = kind === "AREA" ? null : form.has("parentId") ? s(form, "parentId") || null : undefined;
    const memberIds = kind !== "AREA" ? [] : form.has("members") ? [...new Set(form.getAll("memberIds").map(String))] : undefined;
    const hours = form.has("hoursPerDay") ? nonNegative(s(form, "hoursPerDay"), "horas al día") ?? 8 : undefined;
    if (hours !== undefined && (hours <= 0 || hours > 24)) return { error: "Las horas al día deben estar entre 1 y 24" };
    const alertDays = form.has("alertDays") ? nonNegative(s(form, "alertDays"), "días para avisar", { integer: true }) || null : undefined;
    await checkCenter(ctx, { id: id || undefined, kind, parentId, memberIds });
    const data = { parentId, memberIds, hoursPerDay: hours, alertDays, active, code, name: s(form, "name"), costPerHour: nonNegative(s(form, "costPerHour"), "costo por hora") ?? 0, capacity: Math.max(1, nonNegative(s(form, "capacity"), "capacidad", { integer: true }) ?? 1), kind, brand: s(form, "brand") || null, model: s(form, "model") || null, location: s(form, "location") || null };
    if (id) await ctx.db.workCenter.update({ where: { id }, data });
    else await ctx.db.workCenter.create({ data: { organizationId: ctx.orgId, ...data } });
    revalidatePath("/manufacturing/workcenters");
    return { ok: id ? "Cambios guardados" : "Centro de trabajo creado" };
  });
}

export async function buyShortagesAction(_: ActionResult): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await actionContext("purchasing.write", "purchasing");
    // Solo crea órdenes de producción si la empresa tiene Manufactura activa y la persona puede usarla
    const out = await buyShortages(ctx, { canProduce: ctx.hasModule("manufacturing") && ctx.can("manufacturing.write") });
    revalidatePath("/manufacturing/planning");
    return { ok: out.length ? out.join(" · ") : "No hay faltantes" };
  });
}
