"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { actionContext } from "@/lib/core/context";
import { safeAction } from "@/lib/ui/action";
import type { ActionResult } from "@/components/action-form";
import { addMessage, assertTicketVisible, confirmSuggestedCustomer, createTicket, linkTicketDocs, saveCanned, saveHelpdeskSettings, saveTeam, updateTicket } from "@/lib/apps/helpdesk";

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
      category: s(form, "category"), tags: s(form, "tags").split(","),
      salesOrderId: s(form, "salesOrder") || undefined, invoiceId: s(form, "invoice") || undefined,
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
    if (form.has("category")) d.category = s(form, "category");
    if (form.has("tags")) d.tags = s(form, "tags").split(",");
    await assertTicketVisible(ctx, s(form, "id"));
    await updateTicket(ctx, s(form, "id"), d);
    revalidatePath("/helpdesk", "layout");
    return { ok: "Ticket actualizado" };
  });
}

export async function reply(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await write();
    const internal = s(form, "kind") === "internal";
    await assertTicketVisible(ctx, s(form, "id"));
    await addMessage(ctx, s(form, "id"), s(form, "body"), internal, ctx.user.name);
    if (s(form, "cannedId")) await ctx.db.helpdeskCanned.updateMany({ where: { id: s(form, "cannedId") }, data: { uses: { increment: 1 } } });
    if (!internal && s(form, "then")) await updateTicket(ctx, s(form, "id"), { stage: s(form, "then") });
    revalidatePath("/helpdesk", "layout");
    // Aún no hay envío de correos: la respuesta queda en el enlace de seguimiento del cliente
    return { ok: internal ? "Nota interna agregada" : "Respuesta guardada (el cliente la ve en su enlace)" };
  });
}

export async function upsertTeam(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await actionContext("helpdesk.manage", "helpdesk");
    await saveTeam(ctx, {
      id: s(form, "id") || undefined, name: s(form, "name"), description: s(form, "description"),
      sla: { 0: s(form, "sla0"), 1: s(form, "sla1"), 2: s(form, "sla2"), 3: s(form, "sla3") }, publicForm: form.get("publicForm") === "on",
      firstResponse: { 0: s(form, "fr0"), 1: s(form, "fr1"), 2: s(form, "fr2"), 3: s(form, "fr3") }, assignMode: s(form, "assignMode"), memberIds: form.getAll("memberIds").map(String),
    });
    revalidatePath("/helpdesk", "layout");
    return { ok: "Equipo guardado" };
  });
}

/** Mover en el tablero de tickets (cambio de etapa). */
export async function moveTicketAction(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await write();
    await assertTicketVisible(ctx, s(form, "id"));
    await updateTicket(ctx, s(form, "id"), { stage: s(form, "to") });
    revalidatePath("/helpdesk", "layout");
  });
}

export async function upsertCanned(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await actionContext("helpdesk.manage", "helpdesk");
    await saveCanned(ctx, { id: s(form, "id") || undefined, name: s(form, "name"), body: s(form, "body"), teamId: s(form, "teamId") || undefined });
    revalidatePath("/helpdesk", "layout");
    return { ok: "Respuesta guardada" };
  });
}

export async function deleteCanned(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await actionContext("helpdesk.manage", "helpdesk");
    await ctx.db.helpdeskCanned.deleteMany({ where: { id: s(form, "id") } });
    revalidatePath("/helpdesk", "layout");
    return { ok: "Respuesta eliminada" };
  });
}

export async function saveSupportSettings(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await actionContext("helpdesk.manage", "helpdesk");
    await saveHelpdeskSettings(ctx, { categories: s(form, "categories").split("\n"), askRating: form.get("askRating") === "on" });
    revalidatePath("/helpdesk", "layout");
    return { ok: "Configuración guardada" };
  });
}

/** «¿Es de <cliente>? Vincular»: confirma (o descarta) el cliente sugerido por el correo del formulario web. */
export async function confirmCustomerAction(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await write();
    await assertTicketVisible(ctx, s(form, "id"));
    const c = await confirmSuggestedCustomer(ctx, s(form, "id"), s(form, "accept") === "1");
    revalidatePath("/helpdesk", "layout");
    return { ok: c ? `Ticket vinculado a ${c.name}` : "Sugerencia descartada" };
  });
}

/** Pedido de venta y factura relacionados con el ticket. */
export async function linkDocsAction(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await write();
    await assertTicketVisible(ctx, s(form, "id"));
    await linkTicketDocs(ctx, s(form, "id"), { salesOrder: s(form, "salesOrder"), invoice: s(form, "invoice") });
    revalidatePath("/helpdesk", "layout");
    return { ok: "Documentos relacionados guardados" };
  });
}
