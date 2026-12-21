"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import type { ActionResult } from "@/components/action-form";
import { dateToKey, hhmm, isDateKey, keyToDate } from "@/lib/apps/commercial-calendar";
import { requireContext } from "@/lib/core/context";
import type { ExecContext } from "@/lib/core/context";
import { notify } from "@/lib/core/notify";
import { safeAction } from "@/lib/ui/action";

/** Quien administra usuarios puede editar o cancelar cualquier reunión: así no queda huérfana si quien la organizó se va. */
const CALENDAR_ADMIN = "org.users.manage";
const manageable = (ctx: Awaited<ReturnType<typeof requireContext>>) =>
  ctx.can(CALENDAR_ADMIN) ? {} : { organizerId: ctx.user.id };

function time(value: string) {
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(value)) return -1;
  const [hours, minutes] = value.split(":").map(Number);
  return hours * 60 + minutes;
}

function calendarUrl(form: FormData, day: string) {
  const params = new URLSearchParams();
  if (isDateKey(day) && dateToKey(keyToDate(day)) === day) params.set("fecha", day);
  const view = form.get("vista");
  if (view === "mes" || view === "agenda" || view === "semana") params.set("vista", view);
  const query = String(form.get("q") ?? "").trim().slice(0, 160);
  if (query) params.set("q", query);
  return params.size ? `/calendario?${params}` : "/calendario";
}

export async function saveCalendarEvent(_previous: ActionResult, form: FormData): Promise<ActionResult> {
  // safeAction: si un aviso falla después de guardar, se ve un mensaje y no una página de error
  return safeAction(() => saveEvent(form));
}

async function saveEvent(form: FormData): Promise<ActionResult> {
  const ctx = await requireContext();
  const field = (name: string) => String(form.get(name) ?? "").trim();
  const id = field("id");
  const title = field("title");
  const description = field("description");
  const location = field("location");
  const day = field("day");
  const startMinute = time(field("start"));
  const endMinute = time(field("end"));
  const people = [...new Set(form.getAll("attendeeIds").map(String))];
  if (!title || title.length > 160 || description.length > 2000 || location.length > 200) return { error: "Revisa el título, el lugar y la descripción." };
  if (!isDateKey(day) || dateToKey(keyToDate(day)) !== day || startMinute < 0 || endMinute <= startMinute) {
    return { error: "Elige una fecha válida y una hora de fin posterior a la de inicio." };
  }
  const before = id ? await ctx.db.calendarEvent.findFirst({ where: { id, ...manageable(ctx), canceledAt: null } }) : null;
  if (id && !before) return { error: "Esta reunión ya no se puede editar." };
  const organizerId = before?.organizerId ?? ctx.user.id;
  const attendeeIds = people.filter((person) => person !== organizerId);
  // Quien ya estaba invitado puede seguir en la reunión aunque hoy esté inactivo
  const added = attendeeIds.filter((person) => !before?.attendeeIds.includes(person));
  if (added.length) {
    const valid = await ctx.db.membership.count({ where: { status: "ACTIVE", userId: { in: added } } });
    if (valid !== added.length) return { error: "Selecciona asistentes activos de tu empresa." };
  }
  const data = { title, description: description || null, location: location || null, day: keyToDate(day), startMinute, endMinute, attendeeIds };
  const when = `${day} · ${hhmm(startMinute)}–${hhmm(endMinute)}`;
  let eventId = id;
  if (id) {
    const updated = await ctx.db.calendarEvent.updateMany({ where: { id, ...manageable(ctx), canceledAt: null }, data });
    if (!updated.count) return { error: "Esta reunión ya no se puede editar." };
  } else {
    eventId = (await ctx.db.calendarEvent.create({ data: { ...data, organizationId: ctx.orgId, organizerId: ctx.user.id } })).id;
  }
  const link = `/calendario?fecha=${day}&reunion=${eventId}`;
  await notify(ctx, added, { title: `${ctx.user.name} te invitó: ${title}`, body: when, link });
  if (before) {
    const moved = dateToKey(before.day) !== day || before.startMinute !== startMinute || before.endMinute !== endMinute || (before.location ?? "") !== location;
    if (moved) await notify(ctx, attendeeIds.filter((person) => before.attendeeIds.includes(person)), { title: `Cambió la reunión: ${title}`, body: [when, location].filter(Boolean).join(" · "), link });
    await notify(ctx, before.attendeeIds.filter((person) => !attendeeIds.includes(person)), { title: `Ya no estás en la reunión: ${title}`, body: when });
    if (organizerId !== ctx.user.id) await notify(ctx, [organizerId], { title: `${ctx.user.name} editó tu reunión: ${title}`, body: when, link });
  }
  revalidatePath("/calendario");
  redirect(calendarUrl(form, day));
}

export async function cancelCalendarEvent(form: FormData) {
  const ctx = await requireContext();
  const id = String(form.get("id") ?? "");
  const where = { id, ...manageable(ctx), canceledAt: null };
  const event = await ctx.db.calendarEvent.findFirst({ where });
  const canceled = await ctx.db.calendarEvent.updateMany({ where, data: { canceledAt: new Date() } });
  if (event && canceled.count) {
    const body = `${dateToKey(event.day)} · ${hhmm(event.startMinute)}–${hhmm(event.endMinute)}`;
    await notifySafely(ctx, [...event.attendeeIds, event.organizerId].filter((person) => person !== ctx.user.id), { title: `Se canceló la reunión: ${event.title}`, body });
  }
  revalidatePath("/calendario");
  redirect(calendarUrl(form, String(form.get("fecha") ?? "")));
}

/** Un asistente se quita de la reunión; quien la organiza se entera. */
export async function leaveCalendarEvent(form: FormData) {
  const ctx = await requireContext();
  const id = String(form.get("id") ?? "");
  const event = await ctx.db.calendarEvent.findFirst({ where: { id, canceledAt: null, attendeeIds: { has: ctx.user.id } } });
  if (event) {
    await ctx.db.calendarEvent.updateMany({ where: { id, canceledAt: null }, data: { attendeeIds: event.attendeeIds.filter((person) => person !== ctx.user.id) } });
    await notifySafely(ctx, [event.organizerId], { title: `${ctx.user.name} salió de la reunión: ${event.title}`, body: `${dateToKey(event.day)} · ${hhmm(event.startMinute)}–${hhmm(event.endMinute)}`, link: `/calendario?fecha=${dateToKey(event.day)}&reunion=${event.id}` });
  }
  revalidatePath("/calendario");
  redirect(calendarUrl(form, String(form.get("fecha") ?? "")));
}

/** El aviso es secundario: si falla, la salida ya quedó guardada. */
async function notifySafely(ctx: ExecContext, users: string[], n: Parameters<typeof notify>[2]) {
  await notify(ctx, users, n).catch((e) => console.error("[ORKEST] No se pudo avisar en el calendario:", e));
}
