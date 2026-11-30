"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { actionContext } from "@/lib/core/context";
import { safeAction } from "@/lib/ui/action";
import type { ActionResult } from "@/components/action-form";
import { addMessage, createTicket, saveTeam, updateTicket } from "@/lib/apps/helpdesk";

const write = () => actionContext("helpdesk.write", "helpdesk");
const s = (form: FormData, k: string) => String(form.get(k) ?? "").trim();

export async function newTicket(_: ActionResult, form: FormData): Promise<ActionResult> {
  let id = "";
  const res = await safeAction(async () => {
    const ctx = await write();
    const t = await createTicket(ctx, {
      teamId: s(form, "teamId"), subject: s(form, "subject"), description: s(form, "description"), customerId: s(form, "customerId") || undefined,
      contactName: s(form, "contactName"), contactEmail: s(form, "contactEmail"), contactPhone: s(form, "contactPhone"),
      priority: Number(s(form, "priority") || 1), channel: s(form, "channel"), assigneeId: s(form, "assigneeId") || undefined,
    });
    id = t.id;
  });
  if (res?.error) return res;
  revalidatePath("/helpdesk", "layout");
  redirect(`/helpdesk/tickets/${id}`);
}

export async function changeTicket(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await write();
    const d: Parameters<typeof updateTicket>[2] = {};
    if (form.has("stage")) d.stage = s(form, "stage");
    if (form.has("priority")) d.priority = Number(s(form, "priority"));
    if (form.has("assigneeId")) d.assigneeId = s(form, "assigneeId") || null;
    if (form.has("teamId")) d.teamId = s(form, "teamId");
    await updateTicket(ctx, s(form, "id"), d);
    revalidatePath("/helpdesk", "layout");
    return { ok: "Ticket actualizado" };
  });
}

export async function reply(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await write();
    const internal = s(form, "kind") === "internal";
    await addMessage(ctx, s(form, "id"), s(form, "body"), internal, ctx.user.name);
    if (!internal && s(form, "then")) await updateTicket(ctx, s(form, "id"), { stage: s(form, "then") });
    revalidatePath("/helpdesk", "layout");
    return { ok: internal ? "Nota interna agregada" : "Respuesta enviada al cliente" };
  });
}

export async function upsertTeam(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await actionContext("helpdesk.manage", "helpdesk");
    await saveTeam(ctx, {
      id: s(form, "id") || undefined, name: s(form, "name"), description: s(form, "description"),
      sla: { 0: s(form, "sla0"), 1: s(form, "sla1"), 2: s(form, "sla2"), 3: s(form, "sla3") }, publicForm: form.get("publicForm") === "on",
    });
    revalidatePath("/helpdesk", "layout");
    return { ok: "Equipo guardado" };
  });
}
