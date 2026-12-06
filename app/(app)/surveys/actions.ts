"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { actionContext } from "@/lib/core/context";
import { safeAction } from "@/lib/ui/action";
import type { ActionResult } from "@/components/action-form";
import { answersFromForm } from "@/components/survey-fields";
import { addQuestion, createSurvey, deleteQuestion, duplicateSurvey, moveQuestion, submitResponse, updateSurvey } from "@/lib/apps/surveys";

const write = () => actionContext("surveys.write", "surveys");
const s = (form: FormData, k: string) => String(form.get(k) ?? "").trim();
const done = (ok: string): ActionResult => {
  revalidatePath("/surveys", "layout");
  return { ok };
};

export async function newSurvey(_: ActionResult, form: FormData): Promise<ActionResult> {
  let id = "";
  const res = await safeAction(async () => {
    const ctx = await write();
    id = (await createSurvey(ctx, { title: s(form, "title"), template: s(form, "template") || undefined, kind: s(form, "kind") || undefined })).id;
  });
  if (res?.error) return res;
  revalidatePath("/surveys", "layout");
  redirect(`/surveys/${id}`);
}

export async function copySurvey(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const copy = await duplicateSurvey(await write(), s(form, "id"));
    revalidatePath("/surveys", "layout");
    redirect(`/surveys/${copy.id}`);
  });
}

export async function saveSurvey(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await write();
    await updateSurvey(ctx, s(form, "id"), { title: s(form, "title"), description: s(form, "description"), anonymous: form.get("anonymous") === "on", publicLink: form.get("publicLink") === "on", status: s(form, "status") });
    return done("Encuesta guardada");
  });
}

export async function newQuestion(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await write();
    await addQuestion(ctx, s(form, "surveyId"), { kind: s(form, "kind"), label: s(form, "label"), options: String(form.get("options") ?? ""), required: form.get("required") === "on" });
    return done("Pregunta agregada");
  });
}

export async function removeQuestion(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await write();
    await deleteQuestion(ctx, s(form, "id"));
    return done("Pregunta eliminada");
  });
}

export async function reorderQuestion(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await write();
    await moveQuestion(ctx, s(form, "id"), s(form, "dir") === "up" ? -1 : 1);
    return done("Orden actualizado");
  });
}

export async function answer(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await actionContext(undefined, "surveys");
    await submitResponse(ctx, s(form, "surveyId"), answersFromForm(form), { name: ctx.user.name });
    return done("¡Gracias! Tu respuesta quedó registrada");
  });
}
