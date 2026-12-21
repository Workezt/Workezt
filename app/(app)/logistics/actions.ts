"use server";

import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { actionContext } from "@/lib/core/context";
import {
  addStop, checklistFor, createCost, createIncident, createRoute, deleteRoute, deleteTransportCost, raiseStop, removeStop, resolveTransportIncident,
  saveChecklist, saveDriver, saveVehicle, setDriverActive, setRouteStatus, setStopStatus, setVehicleActive, VEHICLE_DOCS,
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
    // La entrega sí quedó: el aviso de inventario sale como mensaje, no como error
    if (r?.warning) return { ok: r.warning };
  });
}

const DRIVER_FIELDS = ["fullName", "phone", "employeeId", "documentNumber", "licenseNumber", "licenseCategory", "licenseDue", "eps", "arl", "bloodType", "emergencyContact", "emergencyPhone"] as const;

export async function saveDriverAction(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await write();
    const id = s(form, "id") || undefined;
    const fields = Object.fromEntries(DRIVER_FIELDS.map((k) => [k, s(form, k)])) as Record<(typeof DRIVER_FIELDS)[number], string>;
    await saveDriver(ctx, { id, ...fields, ...(form.has("userId") ? { userId: s(form, "userId") || null } : {}) });
    revalidatePath("/logistics/drivers");
    return { ok: id ? "Cambios guardados" : "Conductor creado" };
  });
}

export async function toggleDriver(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await write();
    await setDriverActive(ctx, s(form, "id"), s(form, "active") === "1");
    revalidatePath("/logistics/drivers");
  });
}

const VEHICLE_FIELDS = ["brand", "line", "modelYear", "color", "engineNumber", "vin", "capacityKg", "capacityM3", "fuelType", "ownership", "ownerName", "ownerDocument", "propertyCardNumber", "insurer", "policyNumber", "odometerKm", "gpsProvider", "gpsId"] as const;

export async function saveVehicleAction(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await write();
    const details = Object.fromEntries(VEHICLE_FIELDS.map((k) => [k, s(form, k)]));
    const v = await saveVehicle(ctx, { id: s(form, "id") || undefined, plate: s(form, "plate"), type: s(form, "type"), docs: Object.fromEntries(VEHICLE_DOCS.map((d) => [d.key, s(form, d.key)])), details });
    revalidatePath("/logistics/vehicles");
    revalidatePath(`/logistics/vehicles/${v.id}`);
    if (!s(form, "id")) redirect(`/logistics/vehicles/${v.id}`);
    return { ok: "Vehículo guardado" };
  });
}

export async function toggleVehicle(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await write();
    await setVehicleActive(ctx, s(form, "id"), s(form, "active") === "1");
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
    await createCost(ctx, {
      vehicleId: s(form, "vehicleId"), date: s(form, "date"), category: s(form, "category"), amount: Number(s(form, "amount")), notes: s(form, "notes"),
      routeId: s(form, "routeId"), odometerKm: s(form, "odometerKm"), quantity: s(form, "quantity"), quantityUnit: s(form, "quantityUnit"), supplierName: s(form, "supplierName"), invoiceNumber: s(form, "invoiceNumber"),
    });
    revalidatePath("/logistics/costs");
    return { ok: "Costo registrado" };
  });
}

export async function deleteCost(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await write();
    const c = await deleteTransportCost(ctx, s(form, "id"));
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
    await resolveTransportIncident(ctx, s(form, "id"), s(form, "correctiveAction"));
    revalidatePath("/logistics/incidents");
  });
}
