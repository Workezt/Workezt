"use server";

import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { actionContext } from "@/lib/core/context";
import { orgUsers } from "@/lib/core/members";
import { availableTransitions, executeTransition } from "@/lib/core/workflow";
import { plain } from "@/lib/core/entities";
import { setTaskDone } from "@/lib/apps/tasks";
import { checkOwnAssignment, crmOwnId, logActivity, visibleCustomer, visibleOpportunity } from "@/lib/apps/crm";
import { safeAction } from "@/lib/ui/action";
import type { ActionResult } from "@/components/action-form";
import { convertLead, createLead, markLost, markWon, reopen, saveCrmConfig, updateOpportunity } from "@/lib/apps/crm-pipeline";

const s = (f: FormData, k: string) => String(f.get(k) ?? "").trim();
const num = (f: FormData, k: string) => (s(f, k) === "" ? undefined : Number(s(f, k).replace(/\./g, "").replace(",", ".")));
const write = () => actionContext("crm.opportunities.write", "crm");
const refresh = (id?: string) => { revalidatePath("/crm", "layout"); if (id) revalidatePath(`/crm/opportunities/${id}`); };

/** Nuevo prospecto u oportunidad; abre la ficha. */
export async function createLeadAction(_: ActionResult, form: FormData): Promise<ActionResult> {
  let id = "";
  const r = await safeAction(async () => {
    const ctx = await write();
    // Vendedor limitado a lo suyo: lo que crea queda a su nombre
    checkOwnAssignment(ctx, s(form, "ownerId") || ctx.user.id);
    // El vendedor limitado solo liga sus clientes (o los que no tienen responsable)
    if (s(form, "customerId")) await visibleCustomer(ctx, s(form, "customerId"));
    const o = await createLead(ctx, {
      title: s(form, "title"), contactName: s(form, "contactName"), companyName: s(form, "companyName"), email: s(form, "email"), phone: s(form, "phone"),
      source: s(form, "source"), description: s(form, "description"), amount: num(form, "amount"), ownerId: s(form, "ownerId") || crmOwnId(ctx),
      customerId: s(form, "customerId") || null, priority: Number(s(form, "priority") || 0), tags: s(form, "tags").split(","),
    }, { asOpportunity: s(form, "kind") === "OPPORTUNITY" });
    id = o.id;
  });
  if (r?.error) return r;
  redirect(`/crm/opportunities/${id}`);
}

export async function convertLeadAction(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await write();
    const id = s(form, "id");
    const mode = s(form, "customerMode");
    if (mode === "existing" && !s(form, "customerId")) return { error: "Elige el cliente existente" };
    await visibleOpportunity(ctx, id);
    if (mode === "existing") await visibleCustomer(ctx, s(form, "customerId"));
    checkOwnAssignment(ctx, s(form, "ownerId") || undefined);
    await convertLead(ctx, id, { customerId: mode === "existing" ? s(form, "customerId") : null, createCustomer: mode === "create", amount: num(form, "amount"), expectedClose: s(form, "expectedClose") || null, ownerId: s(form, "ownerId") || null });
    refresh(id);
    return { ok: "Ahora es una oportunidad del pipeline" };
  });
}

export async function updateOpportunityAction(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await write();
    const id = s(form, "id");
    await visibleOpportunity(ctx, id);
    if (form.has("ownerId")) checkOwnAssignment(ctx, s(form, "ownerId") || null);
    if (s(form, "customerId")) await visibleCustomer(ctx, s(form, "customerId"));
    const users = new Map((await orgUsers(ctx)).map((u) => [u.id, u.name]));
    const has = (k: string) => form.has(k);
    await updateOpportunity(ctx, id, {
      ...(has("title") ? { title: s(form, "title") } : {}),
      ...(has("amount") ? { amount: num(form, "amount") ?? 0 } : {}),
      ...(has("probability") ? { probability: s(form, "probability") === "" ? null : Number(s(form, "probability")) } : {}),
      ...(has("expectedClose") ? { expectedClose: s(form, "expectedClose") || null } : {}),
      ...(has("ownerId") ? { ownerId: s(form, "ownerId") || null } : {}),
      ...(has("customerId") ? { customerId: s(form, "customerId") || null } : {}),
      ...(has("contactId") ? { contactId: s(form, "contactId") || null } : {}),
      ...(has("source") ? { source: s(form, "source") } : {}),
      ...(has("tags") ? { tags: s(form, "tags").split(",") } : {}),
      ...(has("description") ? { description: s(form, "description") } : {}),
      ...(has("contactName") ? { contactName: s(form, "contactName") } : {}),
      ...(has("companyName") ? { companyName: s(form, "companyName") } : {}),
      ...(has("email") ? { email: s(form, "email") } : {}),
      ...(has("phone") ? { phone: s(form, "phone") } : {}),
    }, { users });
    refresh(id);
    return { ok: "Cambios guardados" };
  });
}

export async function setPriorityAction(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await write();
    const id = s(form, "id");
    await visibleOpportunity(ctx, id);
    await updateOpportunity(ctx, id, { priority: Number(s(form, "priority")) });
    refresh(id);
  });
}

/** Mover en el tablero: ganar/perder siempre se permite; las demás etapas siguen las transiciones del workflow. */
export async function moveStageAction(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await write();
    const id = s(form, "id"), to = s(form, "to");
    await visibleOpportunity(ctx, id);
    if (to === "won") await markWon(ctx, id);
    else if (to === "lost") await markLost(ctx, id, s(form, "reason"), s(form, "note"));
    else {
      const o = await ctx.db.opportunity.findUniqueOrThrow({ where: { id }, include: { customer: true } });
      if (o.status === to) return;
      if (["won", "lost"].includes(o.status)) {
        await reopen(ctx, id);
        if (to !== (await ctx.db.opportunity.findUniqueOrThrow({ where: { id } })).status) {
          const again = await availableTransitions(ctx, "opportunity", plain(await ctx.db.opportunity.findUniqueOrThrow({ where: { id }, include: { customer: true } })));
          const t2 = again.transitions.find((t) => t.toKey === to);
          if (t2) await executeTransition(ctx, "opportunity", id, t2.id);
        }
      } else {
        const { transitions } = await availableTransitions(ctx, "opportunity", plain(o));
        const t = transitions.find((x) => x.toKey === to);
        if (!t) return { error: "Ese paso no está permitido desde la etapa actual (revisa el flujo en Builder → Flujos)" };
        const r = await executeTransition(ctx, "opportunity", id, t.id);
        if (r.pendingApproval) { refresh(id); return { ok: "Se pidió aprobación para el cambio de etapa" }; }
      }
    }
    refresh(id);
  });
}

export async function markWonAction(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await write();
    await visibleOpportunity(ctx, s(form, "id"));
    await markWon(ctx, s(form, "id"));
    refresh(s(form, "id"));
    return { ok: "¡Ganada!" };
  });
}

export async function markLostAction(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await write();
    await visibleOpportunity(ctx, s(form, "id"));
    await markLost(ctx, s(form, "id"), s(form, "reason"), s(form, "note"));
    refresh(s(form, "id"));
    return { ok: "Marcada como perdida" };
  });
}

export async function reopenAction(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await write();
    await visibleOpportunity(ctx, s(form, "id"));
    await reopen(ctx, s(form, "id"));
    refresh(s(form, "id"));
    return { ok: "Reactivada" };
  });
}

export async function saveCrmSettingsAction(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await write();
    if (crmOwnId(ctx)) return { error: "Solo quien ve todo el equipo comercial puede cambiar la configuración del CRM" };
    const stageProbability: Record<string, number> = {};
    for (const [k, v] of form.entries()) if (k.startsWith("p_") && String(v).trim() !== "") stageProbability[k.slice(2)] = Number(v);
    await saveCrmConfig(ctx, {
      stageProbability, lostReasons: s(form, "lostReasons").split("\n"), sources: s(form, "sources").split("\n"),
      useLeads: form.get("useLeads") === "on", autoAssign: form.get("autoAssign") === "on", assignUserIds: form.getAll("assignUserIds").map(String),
      staleDays: Number(s(form, "staleDays")), winOnOrder: form.get("winOnOrder") === "on",
    });
    refresh();
    return { ok: "Configuración guardada" };
  });
}

/** Marcar hecha (o reabrir) una actividad desde la lista de actividades del CRM. */
export async function activityDoneAction(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await actionContext("tasks.write", "crm");
    const done = s(form, "done") !== "0";
    await setTaskDone(ctx, s(form, "taskId"), done);
    const t = await ctx.db.task.findUnique({ where: { id: s(form, "taskId") }, select: { title: true, sourceType: true, sourceId: true } });
    if (done && t?.sourceType === "opportunity" && t.sourceId) await logActivity(ctx, "opportunity", t.sourceId, "SYSTEM", `Actividad completada: ${t.title}`);
    refresh(t?.sourceId ?? undefined);
  });
}
