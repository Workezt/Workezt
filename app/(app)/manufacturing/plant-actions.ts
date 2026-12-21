"use server";

import { revalidatePath } from "next/cache";
import { actionContext } from "@/lib/core/context";
import { createAssemblyRun, createMold, createProductionRun, createStandardOperation, createTimeEntry, mountMold, setMoldStatus, unmountMold } from "@/lib/apps/plant";
import { sendMoldToRepair } from "@/lib/apps/maintenance";
import { audit } from "@/lib/core/notify";
import { safeAction } from "@/lib/ui/action";
import type { ActionResult } from "@/components/action-form";

const s = (f: FormData, k: string) => String(f.get(k) ?? "").trim();
const getter = (f: FormData) => (k: string) => s(f, k);
const write = () => actionContext("manufacturing.write", "manufacturing");

export async function saveInjectionRun(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await write();
    const r = await createProductionRun(ctx, getter(form));
    revalidatePath("/manufacturing/runs");
    return { ok: `Corrida registrada · OP ${r.orderNumber} · ${r.produced} piezas` };
  });
}

export async function saveAssemblyRun(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await write();
    const r = await createAssemblyRun(ctx, getter(form));
    revalidatePath("/manufacturing/assembly");
    return { ok: `Corrida de ensamble registrada · ${r.assembled} unidades` };
  });
}

export async function saveTimeEntry(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await write();
    await createTimeEntry(ctx, getter(form));
    revalidatePath("/manufacturing/assembly");
    return { ok: "Tiempo registrado" };
  });
}

export async function deleteTimeEntry(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await write();
    const id = s(form, "id");
    const e = await ctx.db.productionTimeEntry.delete({ where: { id } });
    await audit(ctx, "production_time.delete", "production_time", id, { operario: e.operatorId, cantidad: e.quantity, dia: e.workDate.toISOString().slice(0, 10) });
    revalidatePath("/manufacturing/assembly");
  });
}

export async function saveStandardOperation(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await write();
    if (await ctx.db.standardOperation.findFirst({ where: { code: s(form, "code").toUpperCase() } })) return { error: `Ya existe una operación con el código ${s(form, "code").toUpperCase()}` };
    await createStandardOperation(ctx, { code: s(form, "code"), name: s(form, "name"), family: s(form, "family"), standardSeconds: Number(s(form, "standardSeconds")) });
    revalidatePath("/manufacturing/assembly");
    return { ok: "Operación estándar creada" };
  });
}

export async function toggleStandardOperation(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await write();
    await ctx.db.standardOperation.update({ where: { id: s(form, "id") }, data: { active: s(form, "active") === "1" } });
    revalidatePath("/manufacturing/assembly");
  });
}

export async function saveMold(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await write();
    if (await ctx.db.mold.findFirst({ where: { code: s(form, "code").toUpperCase() } })) return { error: `Ya existe un molde con el código ${s(form, "code").toUpperCase()}` };
    await createMold(ctx, { code: s(form, "code"), name: s(form, "name") });
    revalidatePath("/manufacturing/molds");
    return { ok: "Molde creado" };
  });
}

export async function mountMoldAction(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await write();
    await mountMold(ctx, { workCenterId: s(form, "workCenterId"), moldId: s(form, "moldId"), notes: s(form, "notes") });
    revalidatePath("/manufacturing/molds");
    return { ok: "Molde montado" };
  });
}

export async function moldStep(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await write();
    const op = s(form, "op");
    if (op === "unmount") await unmountMold(ctx, s(form, "changeId"));
    else if (op === "available") await setMoldStatus(ctx, s(form, "moldId"), "AVAILABLE");
    else if (op === "repair") {
      // Con Mantenimiento activo y permiso para usarlo, el molde abre su orden correctiva en el mismo paso (todo o nada)
      if (ctx.hasModule("maintenance") && ctx.can("maintenance.write")) {
        await sendMoldToRepair(ctx, s(form, "moldId"));
        revalidatePath("/manufacturing/molds");
        revalidatePath("/maintenance");
        return { ok: "Molde enviado a mantenimiento con su orden de reparación" };
      }
      await setMoldStatus(ctx, s(form, "moldId"), "MAINTENANCE");
      revalidatePath("/manufacturing/molds");
      return { ok: ctx.hasModule("maintenance") ? "Molde en mantenimiento. Pide a Mantenimiento que abra la orden de reparación." : "Molde en mantenimiento" };
    }
    revalidatePath("/manufacturing/molds");
  });
}

/** Elimina una corrida mal digitada (queda en auditoría). No mueve inventario: las corridas son registro de planta. */
export async function deleteRun(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await write();
    const id = s(form, "id");
    if (s(form, "kind") === "assembly") {
      const r = await ctx.db.assemblyRun.delete({ where: { id } });
      await audit(ctx, "assembly_run.delete", "assembly_run", id, { orden: r.orderNumber, unidades: r.assembled });
      revalidatePath("/manufacturing/assembly");
    } else {
      const r = await ctx.db.productionRun.delete({ where: { id } });
      await audit(ctx, "production_run.delete", "production_run", id, { orden: r.orderNumber, piezas: r.produced });
      revalidatePath("/manufacturing/runs");
    }
  });
}
