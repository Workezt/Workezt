"use server";

import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { actionContext } from "@/lib/core/context";
import { addGraphRelation, createKnowledge, markObsolete, publishKnowledge, reactivateDocument, restoreKnowledgeVersion, saveDocumentMeta, updateKnowledge, type DocMeta } from "@/lib/apps/knowledge";
import { addSonarItem, createSonarSession, setSonarSessionStatus, structureSonarItem } from "@/lib/apps/sonar";
import { safeAction } from "@/lib/ui/action";
import type { ActionResult } from "@/components/action-form";

const s = (f: FormData, k: string) => String(f.get(k) ?? "").trim();
const meta = (f: FormData): DocMeta => ({
  docCode: s(f, "docCode") || null, processId: s(f, "processId") || null, origin: s(f, "origin") || "INTERNAL",
  issuer: s(f, "issuer") || null, externalRef: s(f, "externalRef") || null, reviewDue: s(f, "reviewDue") || null,
});
const refresh = (id?: string) => {
  if (id) revalidatePath(`/knowledge/${id}`);
  revalidatePath("/knowledge");
  revalidatePath("/quality/documentos");
};

export async function saveKnowledge(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await actionContext("knowledge.write", "knowledge");
    const id = s(form, "id");
    if (id) {
      // El contenido no se recorta: los espacios y saltos de línea del texto son parte de él
      const r = await updateKnowledge(ctx, id, { title: s(form, "title"), body: String(form.get("body") ?? ""), expectedVersion: Number(s(form, "version")) || undefined, changeNote: s(form, "changeNote") });
      refresh(id);
      return { ok: r.changed ? `Versión v${r.version} guardada (queda en borrador hasta aprobarse)` : "No hubo cambios: no se creó una versión nueva" };
    }
    const k = await createKnowledge(ctx, {
      type: s(form, "type"), title: s(form, "title"), body: String(form.get("body") ?? ""), ownerId: s(form, "ownerId") || null,
      criticality: s(form, "criticality") || "MEDIUM", departmentId: s(form, "departmentId") || null, ...meta(form),
    });
    refresh();
    redirect(`/knowledge/${k.id}`);
  });
}

export async function restoreVersion(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await actionContext("knowledge.write", "knowledge");
    const r = await restoreKnowledgeVersion(ctx, s(form, "id"), s(form, "versionId"));
    revalidatePath(`/knowledge/${s(form, "id")}`);
    return { ok: r.changed ? `Restaurada como versión v${r.version} (queda en borrador hasta aprobarse)` : "Esa versión ya es el contenido actual" };
  });
}

export async function approveKnowledge(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await actionContext("knowledge.approve", "knowledge");
    await publishKnowledge(ctx, s(form, "id"), Number(s(form, "version")) || undefined);
    refresh(s(form, "id"));
    return { ok: "Publicado" };
  });
}

/** Datos de control del documento (código, proceso, origen, revisión): no crean versión. */
export async function saveDocMeta(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await actionContext("knowledge.write", "knowledge");
    await saveDocumentMeta(ctx, s(form, "id"), meta(form));
    refresh(s(form, "id"));
    return { ok: "Datos del documento guardados" };
  });
}

export async function obsoleteDoc(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await actionContext("knowledge.approve", "knowledge");
    await markObsolete(ctx, s(form, "id"), s(form, "reason"));
    refresh(s(form, "id"));
    return { ok: "Documento marcado como obsoleto" };
  });
}

export async function reactivateDoc(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await actionContext("knowledge.approve", "knowledge");
    await reactivateDocument(ctx, s(form, "id"));
    refresh(s(form, "id"));
    return { ok: "Reactivado como borrador: apruébalo para que quede vigente" };
  });
}

export async function addRelation(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await actionContext("knowledge.write", "knowledge");
    await addGraphRelation(ctx, s(form, "source"), s(form, "relation"), s(form, "target"));
    revalidatePath(`/knowledge/${s(form, "id")}`);
    return { ok: "Relación agregada al grafo" };
  });
}

export async function saveSonarSession(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await actionContext("sonar.write", "sonar");
    const session = await createSonarSession(ctx, {
      title: s(form, "title"), area: s(form, "area"), summary: s(form, "summary"), participants: form.getAll("participants").map(String),
    });
    revalidatePath("/sonar");
    redirect(`/sonar/${session.id}`);
  });
}

export async function setSessionStatus(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await actionContext("sonar.write", "sonar");
    const closed = s(form, "status") === "closed";
    await setSonarSessionStatus(ctx, s(form, "sessionId"), closed ? "closed" : "open");
    revalidatePath(`/sonar/${s(form, "sessionId")}`);
    revalidatePath("/sonar");
    return { ok: closed ? "Sesión cerrada" : "Sesión reabierta" };
  });
}

export async function saveSonarItem(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await actionContext("sonar.write", "sonar");
    await addSonarItem(ctx, s(form, "sessionId"), { kind: s(form, "kind"), title: s(form, "title"), description: s(form, "description") || undefined, ownerId: s(form, "ownerId") || null });
    revalidatePath(`/sonar/${s(form, "sessionId")}`);
    return { ok: "Registrado" };
  });
}

export async function structureItem(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await actionContext("sonar.write", "sonar");
    await structureSonarItem(ctx, s(form, "itemId"));
    revalidatePath(`/sonar/${s(form, "sessionId")}`);
    return { ok: "Convertido en capacidad estructurada" };
  });
}
