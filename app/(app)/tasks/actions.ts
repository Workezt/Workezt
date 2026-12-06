"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import type { ActionResult } from "@/components/action-form";
import { createTask, removeTask, setTaskDone, updateTask } from "@/lib/apps/tasks";
import { actionContext } from "@/lib/core/context";
import { safeAction } from "@/lib/ui/action";

const s = (form: FormData, k: string) => String(form.get(k) ?? "").trim();
const fields = (form: FormData) => ({ title: s(form, "title"), description: s(form, "description"), assigneeId: s(form, "assigneeId"), dueDate: s(form, "dueDate") });
const refresh = () => { for (const p of ["/tasks", "/calendario", "/"]) revalidatePath(p); };

export async function saveTask(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await actionContext("tasks.write");
    const id = s(form, "id");
    if (id) await updateTask(ctx, id, fields(form));
    else await createTask(ctx, fields(form));
    refresh();
    return { ok: id ? "Tarea guardada" : "Tarea creada" };
  });
}

export async function toggleTask(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    await setTaskDone(await actionContext("tasks.write"), s(form, "id"), s(form, "done") === "1");
    refresh();
  });
}

export async function deleteTask(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    await removeTask(await actionContext("tasks.write"), s(form, "id"));
    refresh();
    redirect("/tasks");
  });
}
