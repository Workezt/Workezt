"use server";

import { revalidatePath } from "next/cache";
import { requireModule } from "@/lib/core/context";
import { myEmployee } from "@/lib/apps/hr";
import { safeAction } from "@/lib/ui/action";
import type { ActionResult } from "@/components/action-form";
import { portalAccess, recordConsent, saveResponse } from "@/lib/apps/sst/psychosocial/campaign";
import { readConsentForm, readResponseForm } from "@/lib/apps/sst/psychosocial/form";
import type { InstrumentKey } from "@/lib/apps/sst/psychosocial/instruments";

async function mine(participantId: string) {
  const ctx = await requireModule("employee_portal", "hr.portal");
  const me = await myEmployee(ctx);
  if (!me) throw new Error("Tu usuario no tiene ficha de colaborador");
  return portalAccess(ctx, me.id, participantId);
}

export async function myConsentAction(participantId: string, _: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    await recordConsent(await mine(participantId), readConsentForm(form));
    revalidatePath(`/empleado/psicosocial/${participantId}`);
  });
}

export async function mySaveAction(participantId: string, inst: InstrumentKey, _: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const { data, submit, allowMissing } = readResponseForm(form);
    await saveResponse(await mine(participantId), inst, data, { submit, allowMissing });
    revalidatePath(`/empleado/psicosocial/${participantId}`);
    return { ok: submit ? "Cuestionario enviado. ¡Gracias!" : "Avance guardado: puede continuar después" };
  });
}
