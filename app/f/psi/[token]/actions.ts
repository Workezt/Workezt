"use server";

import { revalidatePath } from "next/cache";
import { safeAction } from "@/lib/ui/action";
import type { ActionResult } from "@/components/action-form";
import { recordConsent, saveResponse, tokenAccess } from "@/lib/apps/sst/psychosocial/campaign";
import { readConsentForm, readResponseForm } from "@/lib/apps/sst/psychosocial/form";
import type { InstrumentKey } from "@/lib/apps/sst/psychosocial/instruments";

async function byToken(token: string) {
  const a = await tokenAccess(token);
  if (!a) throw new Error("Este enlace ya no es válido. Pida uno nuevo a la psicóloga responsable.");
  return a;
}

export async function linkConsentAction(token: string, _: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    await recordConsent(await byToken(token), readConsentForm(form));
    revalidatePath(`/f/psi/${token}`);
  });
}

export async function linkSaveAction(token: string, inst: InstrumentKey, _: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const { data, submit, allowMissing } = readResponseForm(form);
    await saveResponse(await byToken(token), inst, data, { submit, allowMissing });
    revalidatePath(`/f/psi/${token}`);
    return { ok: submit ? "Cuestionario enviado. ¡Gracias!" : "Avance guardado: puede volver con este mismo enlace" };
  });
}
