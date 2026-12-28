"use server";

import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { stableJson } from "@/lib/forms/read";
import { actionContext } from "@/lib/core/context";
import { safeAction } from "@/lib/ui/action";
import type { ActionResult } from "@/components/action-form";
import { formOf, mergeHidden, visibleDef } from "@/lib/apps/sst/catalog";
import { setSstSetting } from "@/lib/apps/sst/settings";
import {
  addSignatures, createRecord, defaultEvalYear, improvementPlan, readEvaluation, readFields, readSignatures, saveEvaluation, setRecordStatus, updateRecord, voidRecord,
  type Signature,
} from "@/lib/apps/sst/engine";
import type { OrgContext } from "@/lib/core/context";
import {
  createIndicator, createProgram, loadTemplate, readIndicator, readProgram, removeBudgetItem, saveBudgetItem, setAnalysis,
  setBudgetGoal, setEfficacy, setExecution, updateIndicator, updateProgram,
} from "@/lib/apps/sst/management";

const s = (f: FormData, k: string) => String(f.get(k) ?? "").trim();
const write = () => actionContext("sst.write", "sst");

/**
 * Monto escrito en formato colombiano o simple: «1.500.000», «1.500,50», «1500.5» o «1500,5».
 * El punto es separador de miles solo cuando va seguido de exactamente tres dígitos; si no, es decimal.
 */
function amount(raw: string) {
  let v = raw.replace(/[$\s]/g, "");
  if (/^-?\d{1,3}(,\d{3}){2,}$/.test(v)) v = v.replace(/,/g, "");
  else if (v.includes(",")) v = v.replace(/\./g, "").replace(",", ".");
  else if (/^-?\d{1,3}(\.\d{3})+$/.test(v)) v = v.replace(/\./g, "");
  return v;
}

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
      // Sin sst.confidential el formulario no trae los campos de salud: se leen los visibles y los ocultos conservan su valor
      const conf = ctx.can("sst.confidential");
      const data = mergeHidden(def, rec.data as Record<string, unknown>, readFields(visibleDef(def, conf), form), conf);
      // Si cambian los datos, las firmas anteriores ya no respaldan lo que dice el registro: se retiran
      const keep = stableJson(data) === stableJson(rec.data) ? (rec.signatures as Signature[]) : [];
      await updateRecord(ctx, id, { data, signatures: readSignatures(def, form, keep, ctx.user.id) });
      target = `/sst/records/${id}`;
    } else {
      const def = formOf(s(form, "formKey"));
      if (!def) throw new Error("Formato desconocido");
      guard(ctx, def.key);
      const rec = await createRecord(ctx, def.key, { data: readFields(visibleDef(def, ctx.can("sst.confidential")), form), signatures: readSignatures(def, form, [], ctx.user.id) });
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
    await setRecordStatus(ctx, s(form, "id"), s(form, "status") === "closed" ? "closed" : "open", s(form, "reason"));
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
    const { score } = await saveEvaluation(ctx, readEvaluation(form), Number(s(form, "year")) || defaultEvalYear());
    revalidatePath("/sst", "layout");
    return { ok: `Autoevaluación guardada: ${score.score}% · ${score.label}${score.answered < score.total ? ` (faltan ${score.total - score.answered} ítems por calificar)` : ""}` };
  });
}

export async function createImprovementPlan(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await write();
    const n = await improvementPlan(ctx, s(form, "id"), s(form, "owner"), s(form, "dueDate"));
    revalidatePath("/sst", "layout");
    return { ok: n ? `Se crearon ${n} acciones de mejora` : "Todos los ítems que no cumplen ya tienen acción de mejora" };
  });
}

/** Jornada de la empresa para el indicador de ausentismo: lunes a viernes o lunes a sábado (queda guardada). */
export async function saveWorkWeek(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await write();
    await setSstSetting(ctx, "sixDays", s(form, "days") === "6");
    revalidatePath("/sst", "layout");
  });
}

// ───────────── Gestión: plantilla, programas, presupuesto e indicadores ─────────────

const yearOf = (form: FormData) => Number(s(form, "year"));
const numOrNull = (v: FormDataEntryValue | null) => { const t = String(v ?? "").trim(); return t === "" ? null : Number(t); };

export async function loadSstTemplate(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await write();
    const r = await loadTemplate(ctx, yearOf(form));
    revalidatePath("/sst", "layout");
    const part = (n: number | "existing", what: string) => (n === "existing" ? `${what}: ya existía` : `${n} ${what}`);
    return { ok: `Plantilla cargada: ${[part(r.plan, "actividades del plan"), part(r.indicators, "indicadores"), part(r.budget, "ítems de presupuesto"), part(r.programs, "programas")].join(" · ")}` };
  });
}

export async function saveProgram(_: ActionResult, form: FormData): Promise<ActionResult> {
  let target = "";
  const r = await safeAction(async () => {
    const ctx = await write();
    const id = s(form, "id");
    if (id) { await updateProgram(ctx, id, form); target = `/sst/programs/${id}`; }
    else target = `/sst/programs/${(await createProgram(ctx, yearOf(form), readProgram(form))).id}`;
    revalidatePath("/sst", "layout");
  });
  if (r?.error) return r;
  redirect(target);
}

export async function saveExecution(_: ActionResult, form: FormData): Promise<ActionResult> {
  let target = "";
  const r = await safeAction(async () => {
    const ctx = await write();
    const id = s(form, "id"), remove = s(form, "mode") === "remove";
    await setExecution(ctx, id, s(form, "activity"), Number(s(form, "month")), remove ? null : {
      date: s(form, "date"), evidence: s(form, "evidence"), link: s(form, "link"),
      participants: numOrNull(form.get("participants")), population: numOrNull(form.get("population")),
    });
    revalidatePath("/sst", "layout");
    target = `/sst/programs/${id}`;
  });
  if (r?.error) return r;
  redirect(target);
}

export async function saveEfficacy(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await write();
    const values: Record<number, { n: number | null; d: number | null }> = {};
    for (let m = 1; m <= 12; m++) values[m] = { n: numOrNull(form.get(`n.${m}`)), d: numOrNull(form.get(`d.${m}`)) };
    await setEfficacy(ctx, s(form, "id"), values);
    revalidatePath(`/sst/programs/${s(form, "id")}`);
    return { ok: "Eficacia guardada" };
  });
}

export async function saveAnalysis(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await write();
    await setAnalysis(ctx, s(form, "id"), Number(s(form, "q")), s(form, "cause"), s(form, "action"));
    revalidatePath(`/sst/programs/${s(form, "id")}`);
    return { ok: "Análisis guardado" };
  });
}

export async function saveBudget(_: ActionResult, form: FormData): Promise<ActionResult> {
  let target = "";
  const r = await safeAction(async () => {
    const ctx = await write();
    const year = yearOf(form);
    const months = (k: string) => Array.from({ length: 12 }, (_, i) => amount(String(form.get(`${k}.${i + 1}`) ?? "")));
    await saveBudgetItem(ctx, year, { id: s(form, "itemId") || undefined, category: s(form, "category"), item: s(form, "item"), planned: months("p"), spent: months("e") });
    revalidatePath("/sst", "layout");
    target = `/sst/budget?year=${year}`;
  });
  if (r?.error) return r;
  redirect(target);
}

export async function deleteBudgetItem(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await write();
    await removeBudgetItem(ctx, yearOf(form), s(form, "itemId"));
    revalidatePath("/sst", "layout");
  });
}

export async function saveBudgetGoal(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await write();
    await setBudgetGoal(ctx, yearOf(form), Number(s(form, "goal")));
    revalidatePath("/sst", "layout");
    return { ok: "Meta guardada" };
  });
}

export async function saveIndicator(_: ActionResult, form: FormData): Promise<ActionResult> {
  let target = "";
  const r = await safeAction(async () => {
    const ctx = await write();
    const id = s(form, "id");
    if (id) await updateIndicator(ctx, id, form);
    else await createIndicator(ctx, yearOf(form), readIndicator(form));
    revalidatePath("/sst", "layout");
    target = `/sst/indicators?year=${yearOf(form)}`;
  });
  if (r?.error) return r;
  redirect(target);
}
