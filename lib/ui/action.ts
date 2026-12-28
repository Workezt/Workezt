import { unstable_rethrow } from "next/navigation";
import type { ActionResult } from "@/components/action-form";

/** Botón sin mensajes sobre algo que otra persona pudo borrar mientras tanto: no revienta la página, solo se recarga. */
export async function ifExists(fn: () => Promise<unknown>) {
  try { await fn(); } catch (e) { if ((e as { code?: string }).code !== "P2025" && !(e as { gone?: boolean }).gone) throw e; }
}

/** Convierte excepciones (validación, permisos) en un resultado mostrable por ActionForm. */
export async function safeAction(fn: () => Promise<ActionResult | void>): Promise<ActionResult> {
  try {
    return (await fn()) ?? undefined;
  } catch (e) {
    unstable_rethrow(e);
    const err = e as Error & { errors?: Record<string, string>; code?: string; name?: string };
    // Errores de base de datos: nunca se muestran crudos al usuario
    if (err.name?.startsWith("PrismaClient")) {
      if (err.code === "P2025") return { error: "Registro no encontrado o no pertenece a tu organización" };
      if (err.code === "P2002") return { error: "Ya existe un registro con esos datos (valor duplicado)" };
      if (err.code === "P2020" || /out of range|numeric field overflow/i.test(err.message)) return { error: "Un valor o una cantidad es demasiado grande: revisa los ceros" };
      console.error("[ORKEST] Error de base de datos en acción:", err);
      return { error: "No se pudo completar la operación. Intenta de nuevo; si persiste, contacta al administrador." };
    }
    if (err.errors) {
      const values = Object.values(err.errors);
      return { error: values.length === 1 ? values[0] : "Revisa los datos ingresados", errors: values.length > 1 ? err.errors : undefined };
    }
    return { error: err.message };
  }
}
