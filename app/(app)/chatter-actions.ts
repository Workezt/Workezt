"use server";

import { revalidatePath } from "next/cache";
import { actionContext } from "@/lib/core/context";
import { getEntity } from "@/lib/core/entities";
import { addActivity } from "@/lib/core/notify";
import { safeAction } from "@/lib/ui/action";
import type { ActionResult } from "@/components/action-form";
import { createTask, dueIn } from "@/lib/apps/tasks";
import { canTouchRecord } from "@/lib/apps/crm";
import type { OrgContext } from "@/lib/core/context";

const s = (f: FormData, k: string) => String(f.get(k) ?? "").trim();

async function requireActivityRecord(ctx: OrgContext, def: ReturnType<typeof getEntity>, id: string) {
  const row = await def.load(ctx.db, id);
  // Vendedor limitado: solo en sus registros de ventas/CRM y en sus clientes (o los sin responsable)
  if (!row || !canTouchRecord(ctx, def.type, row)) {
    throw new Error("Registro no encontrado o sin acceso");
  }
}

/** Programa una actividad (tarea con vencimiento y responsable) ligada al registro. */
export async function scheduleActivity(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const def = getEntity(s(form, "entityType"));
    const ctx = await actionContext(def.readPermission, def.module);
    if (!ctx.can("tasks.write")) return { error: "No tienes permiso para editar tareas" };
    if (!s(form, "title")) return { error: "Escribe el resumen de la actividad" };
    const id = s(form, "entityId");
    await requireActivityRecord(ctx, def, id);
    await createTask(ctx, {
      title: s(form, "title"), description: s(form, "kind"), assigneeId: s(form, "assigneeId"),
      dueDate: s(form, "dueDate") || await dueIn(ctx, 1), sourceType: def.type, sourceId: id,
    });
    await addActivity(ctx, def.type, id, `Actividad programada: ${s(form, "title")}`, "SYSTEM");
    revalidatePath(def.path(id));
    return { ok: "Actividad programada" };
  });
}

export async function completeActivity(form: FormData) {
  const def = getEntity(s(form, "entityType"));
  const ctx = await actionContext(def.readPermission, def.module);
  if (!ctx.can("tasks.write")) throw new Error("No tienes permiso para editar tareas");
  const id = s(form, "entityId");
  await requireActivityRecord(ctx, def, id);
  // Doble clic u otra persona ya la completó: no se repite en el historial
  const where = { id: s(form, "taskId"), sourceType: def.type, sourceId: id };
  const done = await ctx.db.task.updateMany({ where: { ...where, status: "OPEN" }, data: { status: "DONE", completedAt: new Date() } });
  const t = done.count ? await ctx.db.task.findFirst({ where, select: { title: true } }) : null;
  if (t) await addActivity(ctx, def.type, id, `Actividad completada: ${t.title}`, "SYSTEM");
  if (t && def.type === "opportunity") await ctx.db.opportunity.update({ where: { id }, data: { lastActivityAt: new Date() } });
  revalidatePath(def.path(s(form, "entityId")));
}
