"use server";

import { revalidatePath } from "next/cache";
import { actionContext } from "@/lib/core/context";
import { safeAction } from "@/lib/ui/action";
import type { ActionResult } from "@/components/action-form";
import { markFiled } from "@/lib/apps/tax/forms/common";
import { saveAutoRetention, saveEmployeeWh, saveMap110, savePayrollWithholding } from "@/lib/apps/tax/forms/settings";
import { MAP_110_KEYS } from "@/lib/apps/tax/forms/f110";

const s = (f: FormData, k: string) => String(f.get(k) ?? "").trim();
const money = (f: FormData, k: string) => { const v = s(f, k).replace(/[$.\s]/g, "").replace(",", "."); return v === "" ? 0 : Number(v); };

/** Marca la declaración como presentada en el calendario, con el número del formulario del portal DIAN. */
export async function markFiledAction(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await actionContext("tax.write", "tax");
    const amount = s(form, "amount") === "" ? null : money(form, "amount");
    await markFiled(ctx, { obligation: s(form, "obligation"), period: s(form, "period"), filingNumber: s(form, "filingNumber"), filedOn: s(form, "filedOn"), amount });
    revalidatePath("/tax/forms"); revalidatePath("/tax/calendar");
    return { ok: "Marcada como presentada" };
  });
}

export async function unmarkFiledAction(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await actionContext("tax.write", "tax");
    await markFiled(ctx, { obligation: s(form, "obligation"), period: s(form, "period"), undo: true });
    revalidatePath("/tax/forms"); revalidatePath("/tax/calendar");
  });
}

/** Enciende o apaga la retención en la fuente por salarios en la liquidación de nómina (Talento humano). */
export async function payrollWithholdingAction(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await actionContext("hr.payroll.write", "tax");
    await savePayrollWithholding(ctx, s(form, "enabled") === "1");
    revalidatePath("/tax/forms/220");
    return { ok: s(form, "enabled") === "1" ? "La próxima liquidación de nómina calculará la retención en la fuente" : "La nómina ya no calcula la retención en la fuente" };
  });
}

export async function employeeWhAction(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await actionContext("hr.payroll.write", "tax");
    await saveEmployeeWh(ctx, s(form, "employeeId"), { dependent: form.get("dependent") === "on", housing: money(form, "housing"), prepaid: money(form, "prepaid"), voluntary: money(form, "voluntary") });
    revalidatePath("/tax/forms/220");
    return { ok: "Datos de depuración guardados" };
  });
}

export async function autoRetentionAction(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await actionContext("tax.write", "tax");
    const v = s(form, "rate"), pv = s(form, "prior");
    await saveAutoRetention(ctx, v ? Number(v) : null, pv ? Number(pv) : null);
    revalidatePath("/tax/forms");
    return { ok: "Tarifa de autorretención guardada" };
  });
}

export async function map110Action(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await actionContext("tax.write", "tax");
    const map: Record<string, string[]> = {};
    for (const k of MAP_110_KEYS) if (form.has(k)) map[k] = s(form, k).split(/[,\s]+/).filter(Boolean);
    await saveMap110(ctx, form.get("reset") === "1" ? {} : map);
    revalidatePath("/tax/forms/110");
    return { ok: "Mapeo de cuentas guardado" };
  });
}
