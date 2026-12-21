"use server";

import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { stableJson } from "@/lib/forms/read";
import { actionContext } from "@/lib/core/context";
import { safeAction } from "@/lib/ui/action";
import type { ActionResult } from "@/components/action-form";
import { formOf } from "@/lib/apps/sst/catalog";
import {
  addSignatures, createRecord, improvementPlan, readEvaluation, readFields, readSignatures, saveEvaluation, setRecordStatus, updateRecord, voidRecord,
  type Signature,
} from "@/lib/apps/sst/engine";
import type { OrgContext } from "@/lib/core/context";

const s = (f: FormData, k: string) => String(f.get(k) ?? "").trim();
const write = () => actionContext("sst.write", "sst");

/** Formatos con datos de salud o casos de convivencia: además de sst.write piden sst.confidential. */
function guard(ctx: OrgContext, formKey: string) {
  if (formOf(formKey)?.sensitive && !ctx.can("sst.confidential")) throw new Error("Este formato tiene información confidencial: requiere el permiso «Ver información confidencial del SG-SST»");
}
async function guarded(ctx: OrgContext, id: string) {
  const rec = await ctx.db.sstRecord.findUniqueOrThrow({ where: { id }, select: { formKey: true } });
  guard(ctx, rec.formKey);
}

/** Crea o edita un registro de un formato; al crear abre el registro para firmarlo o imprimirlo. */
export async function saveRecord(_: ActionResult, form: FormData): Promise<ActionResult> {
  let target = "";
  const r = await safeAction(async () => {
    const ctx = await write();
    const id = s(form, "id");
    if (id) {
      const rec = await ctx.db.sstRecord.findUniqueOrThrow({ where: { id } });
      guard(ctx, rec.formKey);
      const def = formOf(rec.formKey)!;
      // Si cambian los datos, las firmas anteriores ya no respaldan lo que dice el registro: se retiran
      const data = readFields(def, form);
      const keep = stableJson(data) === stableJson(rec.data) ? (rec.signatures as Signature[]) : [];
      await updateRecord(ctx, id, { data, signatures: readSignatures(def, form, keep, ctx.user.id) });
      target = `/sst/records/${id}`;
    } else {
      const def = formOf(s(form, "formKey"));
      if (!def) throw new Error("Formato desconocido");
      guard(ctx, def.key);
      const rec = await createRecord(ctx, def.key, { data: readFields(def, form), signatures: readSignatures(def, form, [], ctx.user.id) });
      target = `/sst/records/${rec.id}`;
    }
    revalidatePath("/sst", "layout");
  });
  if (r?.error) return r;
  redirect(target);
}

export async function signRecord(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await write();
    await guarded(ctx, s(form, "id"));
    await addSignatures(ctx, s(form, "id"), form);
    revalidatePath(`/sst/records/${s(form, "id")}`);
    return { ok: "Firma registrada" };
  });
}

export async function toggleRecord(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await write();
    await guarded(ctx, s(form, "id"));
    await setRecordStatus(ctx, s(form, "id"), s(form, "status") === "closed" ? "closed" : "open");
    revalidatePath("/sst", "layout");
  });
}

/** Anula un registro con su motivo (no se elimina: debe conservarse). */
export async function cancelRecord(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await write();
    await guarded(ctx, s(form, "id"));
    await voidRecord(ctx, s(form, "id"), s(form, "reason"));
    revalidatePath("/sst", "layout");
    return { ok: "Registro anulado" };
  });
}

export async function submitEvaluation(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await write();
    const { score } = await saveEvaluation(ctx, readEvaluation(form));
    revalidatePath("/sst", "layout");
    return { ok: `Autoevaluación guardada: ${score.score}% · ${score.label}${score.answered < score.total ? ` (faltan ${score.total - score.answered} ítems por calificar)` : ""}` };
  });
}

export async function createImprovementPlan(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await write();
    const n = await improvementPlan(ctx, s(form, "id"), s(form, "owner"), s(form, "dueDate"));
    revalidatePath("/sst", "layout");
    return { ok: n ? `Se crearon ${n} acciones de mejora` : "Todos los ítems pendientes ya tienen acción de mejora" };
  });
}
