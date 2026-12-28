"use server";

import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { headers } from "next/headers";
import { actionContext } from "@/lib/core/context";
import {
  acknowledgeRead, addDistribution, addGraphRelation, approveKnowledgeRevision, createKnowledge, discardKnowledgeRevision, markObsolete, publishKnowledge,
  reactivateDocument, removeDistribution, removeGraphRelation, restoreKnowledgeVersion, reviewDocument, saveDocumentMeta, saveFlowSettings, submitForReview,
  updateKnowledge, withdrawReview, type DocMeta,
} from "@/lib/apps/knowledge";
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
  revalidatePath("/empleado");
};

export async function saveKnowledge(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await actionContext("knowledge.write", "knowledge");
    const id = s(form, "id");
    if (id) {
      // El contenido no se recorta: los espacios y saltos de línea del texto son parte de él
      const draftAt = form.get("draftAt");
      const r = await updateKnowledge(ctx, id, {
        title: s(form, "title"), body: String(form.get("body") ?? ""), expectedVersion: Number(s(form, "version")) || undefined, changeNote: s(form, "changeNote"),
        expectedDraftAt: draftAt === null ? undefined : Number(draftAt) || 0,
      });
      refresh(id);
      if (!r.changed) return { ok: "No hubo cambios: no se creó una versión nueva" };
      return { ok: "pending" in r ? "Revisión guardada: el documento vigente no cambia hasta que otra persona la apruebe" : `Versión v${r.version} guardada (queda en borrador hasta aprobarse)` };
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
    refresh(s(form, "id"));
    if (!r.changed) return { ok: "Esa versión ya es el contenido actual" };
    return { ok: "pending" in r ? "Restaurada como revisión pendiente: otra persona debe aprobarla" : `Restaurada como versión v${r.version} (queda en borrador hasta aprobarse)` };
  });
}

export async function approveKnowledge(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await actionContext("knowledge.approve", "knowledge");
    if (s(form, "revision")) {
      const v = await approveKnowledgeRevision(ctx, s(form, "id"), Number(s(form, "draftAt")) || undefined);
      refresh(s(form, "id"));
      return v ? { ok: `Revisión aprobada: v${v} es la versión vigente` } : { error: "La revisión ya fue aprobada o descartada. Recarga la página." };
    }
    const ok = await publishKnowledge(ctx, s(form, "id"), Number(s(form, "version")) || undefined);
    refresh(s(form, "id"));
    return ok ? { ok: "Publicado" } : { error: "Ya estaba publicado o cambió. Recarga la página." };
  });
}

/** Descarta la revisión pendiente de un documento vigente (lo aprobado sigue igual). */
export async function discardRevision(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await actionContext("knowledge.write", "knowledge");
    const ok = await discardKnowledgeRevision(ctx, s(form, "id"));
    refresh(s(form, "id"));
    return ok ? { ok: "Revisión descartada: sigue vigente la versión aprobada" } : { error: "No había una revisión pendiente" };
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
    if (!(await markObsolete(ctx, s(form, "id"), s(form, "reason")))) return { error: "El documento no existe o ya estaba obsoleto" };
    refresh(s(form, "id"));
    return { ok: "Documento marcado como obsoleto" };
  });
}

export async function reactivateDoc(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await actionContext("knowledge.approve", "knowledge");
    if (!(await reactivateDocument(ctx, s(form, "id")))) return { error: "El documento no existe o no estaba obsoleto" };
    refresh(s(form, "id"));
    return { ok: "Reactivado como borrador: apruébalo para que quede vigente" };
  });
}

/** Revisores del documento y días para recordar la lectura. */
export async function saveFlow(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await actionContext("knowledge.write", "knowledge");
    const days = s(form, "readReminderDays");
    await saveFlowSettings(ctx, s(form, "id"), { reviewerIds: form.getAll("reviewerIds").map(String), readReminderDays: days === "" ? undefined : Number(days) });
    refresh(s(form, "id"));
    return { ok: "Flujo del documento guardado" };
  });
}

export async function sendToReview(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await actionContext("knowledge.write", "knowledge");
    await submitForReview(ctx, s(form, "id"));
    refresh(s(form, "id"));
    return { ok: "Enviado a revisión: avisamos a los revisores" };
  });
}

export async function reviewDoc(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await actionContext("knowledge.review", "knowledge");
    const back = s(form, "decision") === "return";
    await reviewDocument(ctx, s(form, "id"), back ? "return" : "approve", s(form, "note"));
    refresh(s(form, "id"));
    return { ok: back ? "Devuelto al autor con tus comentarios" : "Revisado: pasa a aprobación" };
  });
}

export async function withdrawFromReview(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await actionContext("knowledge.write", "knowledge");
    const ok = await withdrawReview(ctx, s(form, "id"));
    refresh(s(form, "id"));
    return ok ? { ok: "Retirado de revisión: ya puedes editarlo" } : { error: "El documento no estaba en revisión" };
  });
}

export async function addDist(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await actionContext("knowledge.write", "knowledge");
    const [kind, refId] = s(form, "target").split(":");
    const ok = await addDistribution(ctx, s(form, "id"), kind ?? "", refId ?? "");
    refresh(s(form, "id"));
    return ok ? { ok: "Agregado a la distribución" } : { ok: "Ya estaba en la distribución" };
  });
}

export async function removeDist(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await actionContext("knowledge.write", "knowledge");
    await removeDistribution(ctx, s(form, "id"), s(form, "distId"));
    refresh(s(form, "id"));
    return { ok: "Quitado de la distribución" };
  });
}

/** «Leí y entendí»: basta la app activa y estar en la distribución del documento (no exige knowledge.read). */
export async function confirmRead(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await actionContext(undefined, "knowledge");
    const h = await headers();
    const ip = h.get("x-forwarded-for")?.split(",")[0]?.trim() || h.get("x-real-ip");
    const ok = await acknowledgeRead(ctx, s(form, "id"), { version: Number(s(form, "version")) || undefined, ip, userAgent: h.get("user-agent") });
    refresh(s(form, "id"));
    revalidatePath(`/knowledge/leer/${s(form, "id")}`);
    revalidatePath("/empleado/por-leer");
    return { ok: ok ? "Lectura confirmada. ¡Gracias!" : "Ya habías confirmado la lectura de esta versión" };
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

export async function removeRelation(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await actionContext("knowledge.write", "knowledge");
    await removeGraphRelation(ctx, s(form, "edgeId"));
    revalidatePath(`/knowledge/${s(form, "id")}`);
    revalidatePath("/knowledge/graph");
    return { ok: "Relación eliminada" };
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
    const item = await structureSonarItem(ctx, s(form, "itemId"));
    revalidatePath(`/sonar/${s(form, "sessionId")}`);
    return item.linkedId ? { ok: "Convertido en capacidad estructurada" } : { error: "No se pudo convertir el registro. Intenta de nuevo." };
  });
}
