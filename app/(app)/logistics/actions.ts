"use server";

import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { actionContext } from "@/lib/core/context";
import {
  addStop, checklistFor, createCost, createIncident, createRoute, deleteRoute, raiseStop, removeStop, saveChecklist, saveVehicle,
  setRouteStatus, setStopStatus, VEHICLE_DOCS,
} from "@/lib/apps/logistics";
import { ValidationError } from "@/lib/apps/crm";
import { audit } from "@/lib/core/notify";
import { safeAction } from "@/lib/ui/action";
import type { ActionResult } from "@/components/action-form";

const s = (f: FormData, k: string) => String(f.get(k) ?? "").trim();
const write = () => actionContext("logistics.write", "logistics");

export async function saveRoute(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await write();
    const r = await createRoute(ctx, { date: s(form, "date"), vehicleId: s(form, "vehicleId"), driverId: s(form, "driverId"), notes: s(form, "notes"), salesOrderIds: form.getAll("salesOrderIds").map(String) });
    redirect(`/logistics/routes/${r.id}`);
  });
}

export async function routeStatus(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await write();
    await setRouteStatus(ctx, s(form, "id"), s(form, "status"));
    revalidatePath(`/logistics/routes/${s(form, "id")}`);
  });
}

export async function removeRoute(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await write();
    await deleteRoute(ctx, s(form, "id"));
    redirect("/logistics");
  });
}

export async function saveStop(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await write();
    const target = s(form, "target");
    const [kind, id] = target.split(":");
    if (!id) return { error: "Selecciona un pedido o un cliente" };
    await addStop(ctx, s(form, "routeId"), { salesOrderId: kind === "so" ? id : undefined, customerId: kind === "c" ? id : undefined, address: s(form, "address"), city: s(form, "city"), notes: s(form, "notes") });
    revalidatePath(`/logistics/routes/${s(form, "routeId")}`);
    return { ok: "Parada agregada" };
  });
}

export async function stopAction(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await write();
    const routeId = s(form, "routeId"), stopId = s(form, "stopId"), op = s(form, "op");
    const r = op === "remove" ? await removeStop(ctx, routeId, stopId) : op === "up" ? await raiseStop(ctx, routeId, stopId) : await setStopStatus(ctx, routeId, stopId, s(form, "status"), s(form, "reason"));
    revalidatePath(`/logistics/routes/${routeId}`);
    if (r?.warning) return { error: r.warning };
  });
}

export async function saveDriver(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await write();
    if (!s(form, "fullName")) return { error: "Nombre obligatorio" };
    const id = s(form, "id"), userId = s(form, "userId") || null;
    const data = { fullName: s(form, "fullName"), phone: s(form, "phone") || null, ...(form.has("userId") ? { userId } : {}) };
    if (await ctx.db.driver.findFirst({ where: { fullName: { equals: data.fullName, mode: "insensitive" }, ...(id ? { id: { not: id } } : {}) } })) return { error: "Ya existe un conductor con ese nombre" };
    if (userId) {
      // Solo una persona de esta empresa, y una sola ficha de conductor por usuario
      if (!(await ctx.db.membership.findFirst({ where: { userId, status: "ACTIVE" } }))) return { error: "Ese usuario no está activo en la empresa" };
      const other = await ctx.db.driver.findFirst({ where: { userId, ...(id ? { id: { not: id } } : {}) }, select: { fullName: true } });
      if (other) return { error: `Ese usuario ya es el conductor ${other.fullName}` };
    }
    if (id) await ctx.db.driver.update({ where: { id }, data });
    else await ctx.db.driver.create({ data: { organizationId: ctx.orgId, ...data } });
    revalidatePath("/logistics/drivers");
    return { ok: id ? "Cambios guardados" : "Conductor creado" };
  });
}

export async function toggleDriver(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await write();
    await ctx.db.driver.update({ where: { id: s(form, "id") }, data: { active: s(form, "active") === "1" } });
    revalidatePath("/logistics/drivers");
  });
}

export async function saveVehicleAction(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await write();
    const v = await saveVehicle(ctx, { id: s(form, "id") || undefined, plate: s(form, "plate"), type: s(form, "type"), docs: Object.fromEntries(VEHICLE_DOCS.map((d) => [d.key, s(form, d.key)])) });
    revalidatePath("/logistics/vehicles");
    revalidatePath(`/logistics/vehicles/${v.id}`);
    return { ok: "Vehículo guardado" };
  });
}

export async function toggleVehicle(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await write();
    await ctx.db.vehicle.update({ where: { id: s(form, "id") }, data: { active: s(form, "active") === "1" } });
    revalidatePath("/logistics/vehicles");
  });
}

export async function saveChecklistAction(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await write();
    const v = await ctx.db.vehicle.findUniqueOrThrow({ where: { id: s(form, "vehicleId") } });
    if (!s(form, "driverId")) throw new ValidationError({ driverId: "Selecciona el conductor" });
    const items = Object.fromEntries(checklistFor(v.type).map((i) => [i.key, s(form, `item:${i.key}`)]));
    await saveChecklist(ctx, { vehicleId: v.id, driverId: s(form, "driverId"), date: s(form, "date"), items, initials: s(form, "initials"), notes: s(form, "notes") });
    revalidatePath(`/logistics/vehicles/${v.id}`);
    return { ok: "Revisión guardada" };
  });
}

export async function saveCost(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await write();
    await createCost(ctx, { vehicleId: s(form, "vehicleId"), date: s(form, "date"), category: s(form, "category"), amount: Number(s(form, "amount")), notes: s(form, "notes") });
    revalidatePath("/logistics/costs");
    return { ok: "Costo registrado" };
  });
}

export async function deleteCost(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await write();
    const c = await ctx.db.transportCost.delete({ where: { id: s(form, "id") } });
    await audit(ctx, "transport_cost.delete", "transport_cost", c.id, { categoria: c.category, monto: Number(c.amount) });
    revalidatePath("/logistics/costs");
  });
}

export async function saveIncident(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await write();
    await createIncident(ctx, { vehicleId: s(form, "vehicleId"), driverId: s(form, "driverId"), date: s(form, "date"), type: s(form, "type"), description: s(form, "description"), correctiveAction: s(form, "correctiveAction") });
    revalidatePath("/logistics/incidents");
    return { ok: "Novedad registrada" };
  });
}

export async function resolveIncident(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await write();
    const correctiveAction = s(form, "correctiveAction");
    if (!correctiveAction) return { error: "Escribe la acción tomada" };
    await ctx.db.transportIncident.update({ where: { id: s(form, "id") }, data: { status: "RESOLVED", correctiveAction } });
    revalidatePath("/logistics/incidents");
  });
}
