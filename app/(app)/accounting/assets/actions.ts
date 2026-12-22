"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { actionContext } from "@/lib/core/context";
import { audit } from "@/lib/core/notify";
import { safeAction } from "@/lib/ui/action";
import type { ActionResult } from "@/components/action-form";
import { ValidationError } from "@/lib/apps/crm";
import { parseAmount } from "@/lib/apps/accounting";
import { createAsset, deleteAsset, disposeAsset, periodLabel, revertLastRun, runDepreciation, updateAsset, updateCategory } from "@/lib/apps/fixed-assets";

/** Activos fijos: leer = accounting.read; registrar, depreciar y dar de baja = accounting.write. */
const write = async () => {
  const ctx = await actionContext("accounting.write", "accounting");
  // «Ocultar costos»: los activos fijos son costos y valores en libros
  if (ctx.restricted("deny:costs")) throw new Error("Tu rol no permite ver costos (Ocultar costos): no puede registrar ni depreciar activos fijos.");
  return ctx;
};
const s = (form: FormData, k: string) => String(form.get(k) ?? "").trim();
const money = (form: FormData, k: string) => (s(form, k) ? parseAmount(s(form, k)) : 0);
const int = (form: FormData, k: string) => {
  const v = s(form, k);
  if (!v) return null;
  const x = Number(v);
  if (!Number.isInteger(x)) throw new ValidationError({ [k]: "Escribe un número entero de meses" });
  return x;
};
/** Vida útil: meses o años (campo «unit»). */
const lifeMonths = (form: FormData) => {
  const v = int(form, "usefulLife");
  if (v == null) return null;
  return s(form, "lifeUnit") === "years" ? v * 12 : v;
};
const done = (ok: string): ActionResult => {
  revalidatePath("/accounting", "layout");
  return { ok };
};

export async function addAsset(_: ActionResult, form: FormData): Promise<ActionResult> {
  let id = "";
  const res = await safeAction(async () => {
    const ctx = await write();
    const a = await createAsset(ctx, {
      name: s(form, "name"), categoryKey: s(form, "categoryKey"), acquisitionDate: s(form, "acquisitionDate"), inServiceDate: s(form, "inServiceDate") || s(form, "acquisitionDate"),
      cost: money(form, "cost"), salvageValue: money(form, "salvageValue"), usefulLifeMonths: lifeMonths(form), oneMonth: form.get("oneMonth") === "on",
      area: s(form, "area"), location: s(form, "location"), employeeId: s(form, "employeeId"), supplierId: s(form, "supplierId"), billId: s(form, "billId"),
      serial: s(form, "serial"), costCenter: s(form, "costCenter"), notes: s(form, "notes"),
      acquisition: s(form, "acquisition"), journalId: s(form, "journalId"), reclassCode: s(form, "reclassCode"),
    });
    await audit(ctx, "create", "fixed_asset", a.id, { code: a.code, cost: Number(a.cost) });
    id = a.id;
  });
  if (res?.error) return res;
  revalidatePath("/accounting", "layout");
  redirect(`/accounting/assets/${id}`);
}

export async function saveAsset(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await write();
    const id = s(form, "id");
    await updateAsset(ctx, id, {
      name: s(form, "name"), location: s(form, "location"), employeeId: s(form, "employeeId"), serial: s(form, "serial"), costCenter: s(form, "costCenter"), notes: s(form, "notes"),
      usefulLifeMonths: lifeMonths(form), salvageValue: s(form, "salvageValue") ? parseAmount(s(form, "salvageValue")) : null,
      area: s(form, "area") || undefined, oneMonth: form.has("oneMonthField") ? form.get("oneMonth") === "on" : undefined,
    });
    await audit(ctx, "update", "fixed_asset", id);
    return done("Activo actualizado");
  });
}

export async function removeAsset(_: ActionResult, form: FormData): Promise<ActionResult> {
  const res = await safeAction(async () => {
    const ctx = await write();
    const a = await deleteAsset(ctx, s(form, "id"));
    await audit(ctx, "delete", "fixed_asset", a.id, { code: a.code });
  });
  if (res?.error) return res;
  revalidatePath("/accounting", "layout");
  redirect("/accounting/assets");
}

export async function dispose(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await write();
    const id = s(form, "id");
    const r = await disposeAsset(ctx, id, {
      date: s(form, "date"), reason: s(form, "reason"), proceeds: money(form, "proceeds"), proceedsTo: s(form, "proceedsTo"), journalId: s(form, "journalId"),
    });
    await audit(ctx, "dispose", "fixed_asset", id, { ...r });
    const res = r.result > 0 ? `utilidad de $${r.result.toLocaleString("es-CO")}` : r.result < 0 ? `pérdida de $${(-r.result).toLocaleString("es-CO")}` : "sin utilidad ni pérdida";
    return done(`Activo dado de baja: ${res}`);
  });
}

export async function runMonth(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await write();
    const run = await runDepreciation(ctx, s(form, "period"));
    await audit(ctx, "run", "fixed_asset_run", run.id, { period: run.period, total: Number(run.total) });
    return done(run.assetCount
      ? `Depreciación de ${periodLabel(run.period)} registrada: ${run.assetCount} activo(s), $${Number(run.total).toLocaleString("es-CO")}`
      : `${periodLabel(run.period)} registrado sin depreciación (ningún activo por depreciar en ese mes)`);
  });
}

export async function revertRun(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await write();
    const run = await revertLastRun(ctx, s(form, "id"));
    return done(`Depreciación de ${periodLabel(run.period)} revertida`);
  });
}

export async function saveCategory(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await write();
    const key = s(form, "key");
    const years = Number(s(form, "years").replace(",", "."));
    if (!Number.isFinite(years) || years <= 0) throw new ValidationError({ years: "Escribe la vida útil en años (puede tener decimales, p. ej. 2,5)" });
    await updateCategory(ctx, key, {
      name: s(form, "name"), usefulLifeMonths: Math.round(years * 12),
      assetCode: s(form, "assetCode"), accumCode: s(form, "accumCode"), expenseCode: s(form, "expenseCode"), expenseSalesCode: s(form, "expenseSalesCode"),
    });
    await audit(ctx, "update", "fixed_asset_category", key);
    return done("Categoría guardada");
  });
}
