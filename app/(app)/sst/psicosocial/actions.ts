"use server";

import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { actionContext } from "@/lib/core/context";
import { safeAction } from "@/lib/ui/action";
import type { ActionResult } from "@/components/action-form";
import {
  addParticipants, closeCampaign, createCampaign, createPlanActions, psychologistAccess, purgeIndividual, recordConsent, removeParticipant,
  rotateLink, saveNotes, saveResponse, setCampaignStatus, setForma, setInterventionStart, setVirtual, updateCampaign, type CampaignInput,
} from "@/lib/apps/sst/psychosocial/campaign";
import { readConsentForm, readResponseForm } from "@/lib/apps/sst/psychosocial/form";
import type { InstrumentKey } from "@/lib/apps/sst/psychosocial/instruments";

const s = (f: FormData, k: string) => String(f.get(k) ?? "").trim();
const read = () => actionContext("sst.read", "sst");
const write = () => actionContext("sst.write", "sst");
const base = "/sst/psicosocial";

function campaignInput(f: FormData): CampaignInput {
  return {
    name: s(f, "name"), periodStart: s(f, "periodStart"), periodEnd: s(f, "periodEnd"), instruments: f.getAll("instruments").map(String),
    psychologistUserId: s(f, "psychologistUserId"), psychologistName: s(f, "psychologistName"), psychologistDoc: s(f, "psychologistDoc"),
    psychologistProfession: s(f, "psychologistProfession"), psychologistPostgrad: s(f, "psychologistPostgrad"), psychologistCard: s(f, "psychologistCard"),
    psychologistLicense: s(f, "psychologistLicense"), psychologistLicenseDate: s(f, "psychologistLicenseDate") || undefined,
    minGroupSize: Number(s(f, "minGroupSize") || 5), consentText: s(f, "consentText"),
  };
}

export async function saveCampaignAction(_: ActionResult, form: FormData): Promise<ActionResult> {
  let target = "";
  const r = await safeAction(async () => {
    const ctx = await write();
    const id = s(form, "id");
    const c = id ? await updateCampaign(ctx, id, campaignInput(form)) : await createCampaign(ctx, campaignInput(form));
    target = `${base}/${c.id}`;
    revalidatePath(base, "layout");
  });
  if (r?.error) return r;
  redirect(target);
}

export async function campaignStatusAction(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await write();
    const id = s(form, "id"), to = s(form, "to");
    if (to === "closed") await closeCampaign(ctx, id, s(form, "interventionStart") || undefined);
    else await setCampaignStatus(ctx, id, to === "open" ? "open" : "draft");
    revalidatePath(`${base}/${id}`, "layout");
    return { ok: to === "closed" ? "Aplicación cerrada: quedaron guardados los resultados agregados y la fecha de la próxima aplicación" : to === "open" ? "Aplicación abierta" : "La aplicación volvió a preparación" };
  });
}

export async function virtualAction(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await write();
    const id = s(form, "id"), on = s(form, "enabled") === "1";
    await setVirtual({ ...ctx, userName: ctx.user.name }, id, on, form.get("ack") === "on");
    revalidatePath(`${base}/${id}`);
    return { ok: on ? "Aplicación en línea activada" : "Aplicación en línea desactivada" };
  });
}

export async function addParticipantsAction(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await write();
    const id = s(form, "id");
    const n = await addParticipants(ctx, id, form.getAll("employeeIds").map(String));
    revalidatePath(`${base}/${id}`);
    return { ok: n ? `Se incluyeron ${n} trabajadores` : "Esos trabajadores ya estaban incluidos" };
  });
}

export async function participantAction(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await write();
    const pid = s(form, "participantId"), op = s(form, "op");
    if (op === "forma") await setForma(ctx, pid, s(form, "forma"));
    else if (op === "remove") await removeParticipant(ctx, pid);
    else if (op === "link") await rotateLink(ctx, pid);
    revalidatePath(`${base}/${s(form, "id")}`);
    return { ok: op === "forma" ? "Forma actualizada" : op === "remove" ? "Trabajador retirado de la aplicación" : "Enlace nuevo generado: el anterior ya no funciona" };
  });
}

export async function interventionAction(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await write();
    await setInterventionStart(ctx, s(form, "id"), s(form, "date"));
    revalidatePath(`${base}/${s(form, "id")}`);
    return { ok: "Fecha de inicio de la intervención guardada: se recalculó la próxima aplicación" };
  });
}

export async function planActionsAction(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await write();
    const g = s(form, "groupBy");
    const n = await createPlanActions(ctx, s(form, "id"), s(form, "owner"), s(form, "dueDate"), form.getAll("keys").map(String), g === "area" || g === "position" ? g : "forma");
    revalidatePath("/sst", "layout");
    return { ok: n ? `Se crearon ${n} acciones de mejora en el plan del SG-SST` : "Esas acciones ya estaban en el plan" };
  });
}

// ───────────── Solo la psicóloga designada ─────────────

export async function purgeAction(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await read();
    if (s(form, "confirm") !== "BORRAR") throw new Error("Escriba BORRAR para confirmar");
    const n = await purgeIndividual(ctx, s(form, "id"));
    revalidatePath(`${base}/${s(form, "id")}`, "layout");
    return { ok: `Se borraron ${n} cuestionarios individuales; los resultados agregados se conservan` };
  });
}

export async function notesAction(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await read();
    await saveNotes(ctx, s(form, "participantId"), s(form, "observations"), s(form, "recommendations"));
    return { ok: "Observaciones guardadas" };
  });
}

/** Transcripción del consentimiento firmado en papel. */
export async function transcribeConsentAction(participantId: string, _: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await read();
    const a = await psychologistAccess(ctx, participantId);
    await recordConsent(a, readConsentForm(form));
    revalidatePath(`${base}/${a.campaign.id}`, "layout");
  });
}

/** Transcripción de un cuestionario en papel (heteroaplicación o autoaplicación impresa). */
export async function transcribeAction(participantId: string, inst: InstrumentKey, _: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await read();
    const a = await psychologistAccess(ctx, participantId);
    const { data, submit, allowMissing } = readResponseForm(form);
    await saveResponse(a, inst, data, { submit, allowMissing });
    revalidatePath(`${base}/${a.campaign.id}`, "layout");
    return { ok: submit ? "Cuestionario enviado" : "Avance guardado" };
  });
}
