import { redirect } from "next/navigation";
import { requireModule } from "@/lib/core/context";
import { actorOf } from "@/lib/apps/visits/engine";

/** Abre una página de Visitas: con cualquier permiso del módulo (o el pedido, si se indica). */
export async function visitsPage(need?: "reception" | "manage") {
  const ctx = await requireModule("visits");
  const actor = await actorOf(ctx);
  const any = actor.read || actor.schedule || actor.reception || actor.manage;
  if (!any || (need === "reception" && !actor.reception && !actor.manage) || (need === "manage" && !actor.manage)) {
    redirect(`/forbidden?p=${encodeURIComponent(need ? `visits.${need}` : "visits.read")}`);
  }
  return { ctx, actor };
}
