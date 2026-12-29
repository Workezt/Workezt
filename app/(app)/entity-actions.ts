"use server";

import { revalidatePath } from "next/cache";
import { actionContext } from "@/lib/core/context";
import { getEntity } from "@/lib/core/entities";
import { executeTransition } from "@/lib/core/workflow";
import { decideApproval } from "@/lib/core/approvals";
import { canTouchRecord, logActivity } from "@/lib/apps/crm";
import { FileError, saveFile } from "@/lib/core/files";
import { addActivity } from "@/lib/core/notify";
import { safeAction } from "@/lib/ui/action";
import type { ActionResult } from "@/components/action-form";

/** Lo que pide la transición pulsada: ask_<transición>_<campo> (las listas de varias opciones repiten el nombre). */
function answersOf(form: FormData) {
  const prefix = `ask_${String(form.get("transitionId"))}_`, out: Record<string, unknown> = {};
  for (const name of new Set(form.keys())) if (name.startsWith(prefix)) { const all = form.getAll(name).map(String); out[name.slice(prefix.length)] = all.length > 1 ? all : all[0]; }
  return out;
}

/** Acciones genéricas válidas para cualquier entidad registrada (workflow, actividad, aprobación). */
export async function transitionAction(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const entityType = String(form.get("entityType"));
    const def = getEntity(entityType);
    // Basta con leer el registro: el permiso de la transición (p. ej. aprobar) o el de escritura lo exige executeTransition
    const ctx = await actionContext(def.readPermission, def.module);
    const id = String(form.get("entityId"));
    const seen = form.get("fromStatus");
    let r;
    // También con error: la pantalla debe mostrar el estado real del documento
    try { r = await executeTransition(ctx, entityType, id, String(form.get("transitionId")), seen === null ? undefined : String(seen), answersOf(form)); }
    finally { revalidatePath(def.path(id)); }
    return { ok: r.pendingApproval ? `Se solicitó aprobación. El registro quedó en espera.${r.warning ? ` ${r.warning}` : ""}` : "Estado actualizado" };
  });
}

export async function addNoteAction(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const entityType = String(form.get("entityType"));
    const def = getEntity(entityType);
    const ctx = await actionContext(def.writePermission, def.module);
    const content = String(form.get("content") ?? "").trim();
    if (!content) return { error: "Escribe una nota" };
    const id = String(form.get("entityId"));
    // El registro debe existir y ser visible para esta persona (un vendedor limitado no escribe en lo de otro)
    const row = await def.load(ctx.db, id);
    if (!row || !canTouchRecord(ctx, entityType, row)) return { error: `${def.label} no encontrado` };
    await logActivity(ctx, entityType, id, String(form.get("type") ?? "NOTE"), content);
    revalidatePath(def.path(id));
    return { ok: "Actividad registrada" };
  });
}

export async function decideApprovalAction(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await actionContext("approvals.write");
    await decideApproval(ctx, String(form.get("approvalId")), form.get("decision") === "approve", String(form.get("comment") ?? "") || undefined);
    revalidatePath("/approvals");
    return { ok: "Decisión registrada" };
  });
}

/** Adjunta archivos a cualquier entidad registrada (como el chatter de Odoo). Se guardan como FileObject "att:<tipo>". */
export async function addAttachmentAction(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const entityType = String(form.get("entityType"));
    const def = getEntity(entityType);
    const ctx = await actionContext(def.writePermission, def.module);
    const id = String(form.get("entityId"));
    const row = await def.load(ctx.db, id);
    if (!row || !canTouchRecord(ctx, entityType, row)) return { error: `${def.label} no encontrado` };
    const files = form.getAll("files").filter((f): f is File => f instanceof File && f.size > 0);
    if (files.length === 0) return { error: "Selecciona al menos un archivo" };
    if (files.length > 10) return { error: "Máximo 10 archivos a la vez" };
    try {
      for (const f of files) await saveFile(ctx, f, { entityType: `att:${entityType}`, entityId: id });
    } catch (e) {
      if (e instanceof FileError) return { error: e.message };
      throw e;
    }
    await addActivity(ctx, entityType, id, `Adjuntó ${files.map((f) => f.name).join(", ")}`);
    revalidatePath(def.path(id));
    return { ok: files.length === 1 ? "Archivo adjunto" : `${files.length} archivos adjuntos` };
  });
}
