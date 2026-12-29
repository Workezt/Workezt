"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { actionContext } from "@/lib/core/context";
import { getFieldDefs } from "@/lib/core/custom-fields";
import { createCustomEntity, createRecord, entityType, updateCustomEntity, updateRecord } from "@/lib/apps/custom-objects";
import { finishPhase, savePhaseSettings, startPhase } from "@/lib/apps/custom-phases";
import { saveChainSettings } from "@/lib/apps/custom-chain";
import { safeAction } from "@/lib/ui/action";
import type { ActionResult } from "@/components/action-form";

const s = (f: FormData, k: string) => String(f.get(k) ?? "").trim();

export async function saveCustomEntity(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await actionContext("studio.manage");
    const ent = await createCustomEntity(ctx, {
      key: s(form, "key"), label: s(form, "label"), labelPlural: s(form, "labelPlural"), icon: s(form, "icon"), prefix: s(form, "prefix"),
      hasLines: form.get("hasLines") === "on", states: s(form, "states").split(",").filter((x) => x.trim()),
    });
    redirect(`/studio/fields?entity=${encodeURIComponent(entityType(ent.key))}`);
  });
}

export async function editCustomEntity(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await actionContext("studio.manage");
    await updateCustomEntity(ctx, s(form, "id"), { label: s(form, "label"), labelPlural: s(form, "labelPlural"), icon: s(form, "icon"), titleField: s(form, "titleField"), active: form.get("active") === "on" });
    revalidatePath("/", "layout");
    return { ok: "Objeto guardado" };
  });
}

/** Conexión de un objeto con ventas y producción: qué campo guarda cada cosa y qué se retiene hasta liberar. */
export async function saveObjectChain(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await actionContext("studio.manage");
    const require = s(form, "requireRecord");
    await saveChainSettings(ctx, s(form, "id"), {
      orderField: s(form, "orderField"), productionField: s(form, "productionField"), customerField: s(form, "customerField"), productField: s(form, "productField"), quantityField: s(form, "quantityField"),
      released: form.getAll("released").map(String), blockProduction: form.get("blockProduction") === "on", blockDelivery: form.get("blockDelivery") === "on",
      requireRecord: require === "made" || require === "all" ? require : "no",
    });
    revalidatePath("/studio/objects");
    return { ok: "Conexión guardada" };
  });
}

/** Qué campos de línea guardan la fase, el inicio, el fin y la persona. */
export async function saveObjectPhases(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await actionContext("studio.manage");
    await savePhaseSettings(ctx, s(form, "id"), { phaseField: s(form, "phaseField"), startField: s(form, "startField"), endField: s(form, "endField"), userField: s(form, "userField") });
    revalidatePath("/studio/objects");
    return { ok: "Fases guardadas" };
  });
}

export async function startPhaseAction(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const key = s(form, "entityKey"), id = s(form, "id"), ctx = await actionContext(`custom.${key}.write`);
    try { return { ok: `${await startPhase(ctx, key, id, s(form, "phase"))}: iniciada` }; } finally { revalidatePath(`/x/${key}/${id}`); }
  });
}

export async function finishPhaseAction(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const key = s(form, "entityKey"), id = s(form, "id"), ctx = await actionContext(`custom.${key}.write`);
    let values: unknown;
    try { values = JSON.parse(s(form, "values") || "{}"); } catch { values = null; }
    if (!values || typeof values !== "object" || Array.isArray(values)) return { error: "No se pudieron leer los datos. Recarga la página e intenta de nuevo." };
    try { return { ok: `${await finishPhase(ctx, key, id, s(form, "lineId"), values as Record<string, unknown>)}: finalizada` }; } finally { revalidatePath(`/x/${key}/${id}`); }
  });
}

export async function saveRecord(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const key = s(form, "entityKey");
    const ctx = await actionContext(`custom.${key}.write`);
    const defs = await getFieldDefs(ctx.db, entityType(key));
    const values: Record<string, unknown> = {};
    for (const d of defs) values[d.key] = d.type === "multiselect" ? form.getAll(`cf_${d.key}`).map(String) : form.get(`cf_${d.key}`) ?? undefined;
    let lines: Record<string, unknown>[];
    try { lines = JSON.parse(s(form, "lines") || "[]"); } catch { return { error: "No se pudieron leer las líneas. Recarga la página e intenta de nuevo." }; }
    if (!Array.isArray(lines)) return { error: "No se pudieron leer las líneas. Recarga la página e intenta de nuevo." };
    const id = s(form, "id");
    if (id) {
      await updateRecord(ctx, key, id, values, lines, s(form, "seen") || undefined);
      revalidatePath(`/x/${key}/${id}`);
      redirect(`/x/${key}/${id}`);
    }
    const rec = await createRecord(ctx, key, values, lines);
    redirect(`/x/${key}/${rec.id}`);
  });
}
