"use server";

import { actionContext } from "@/lib/core/context";
import { safeAction } from "@/lib/ui/action";
import { syncFlipper, FlipperConflictError, type FlipperSyncPayload, type FlipperSyncResult } from "@/lib/apps/flipper/server";

export type SaveFlipperResult = { ok?: string; error?: string; conflict?: boolean; result?: FlipperSyncResult };

/** Guarda en la base de datos los cambios de Flipper (cada bloque valida su propio permiso). */
export async function saveFlipper(payload: FlipperSyncPayload): Promise<SaveFlipperResult> {
  let result: FlipperSyncResult | undefined;
  let conflict = false;
  const r = await safeAction(async () => {
    const ctx = await actionContext("flipper.read", "flipper");
    try {
      result = await syncFlipper(ctx, payload);
    } catch (e) {
      if (e instanceof FlipperConflictError) conflict = true;
      throw e;
    }
    return { ok: "Guardado" };
  });
  return { ...(r ?? {}), conflict, result };
}
