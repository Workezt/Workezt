"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import type { ActionResult } from "@/components/action-form";
import { isDateKey, keyToDate, dateToKey } from "@/lib/apps/commercial-calendar";
import { requireContext } from "@/lib/core/context";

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
  const ctx = await requireContext();
  const field = (name: string) => String(form.get(name) ?? "").trim();
  const id = field("id");
  const title = field("title");
  const description = field("description");
  const location = field("location");
  const day = field("day");
  const startMinute = time(field("start"));
  const endMinute = time(field("end"));
  const attendeeIds = [...new Set(form.getAll("attendeeIds").map(String))].filter((person) => person !== ctx.user.id);
  if (!title || title.length > 160 || description.length > 2000 || location.length > 200) return { error: "Revisa el título, el lugar y la descripción." };
  if (!isDateKey(day) || dateToKey(keyToDate(day)) !== day || startMinute < 0 || endMinute <= startMinute) {
    return { error: "Elige una fecha válida y una hora de fin posterior a la de inicio." };
  }
  if (attendeeIds.length) {
    const valid = await ctx.db.membership.count({ where: { status: "ACTIVE", userId: { in: attendeeIds } } });
    if (valid !== attendeeIds.length) return { error: "Selecciona asistentes activos de tu empresa." };
  }
  const data = { title, description: description || null, location: location || null, day: keyToDate(day), startMinute, endMinute, attendeeIds };
  if (id) {
    const updated = await ctx.db.calendarEvent.updateMany({ where: { id, organizerId: ctx.user.id, canceledAt: null }, data });
    if (!updated.count) return { error: "Esta reunión ya no se puede editar." };
  } else {
    await ctx.db.calendarEvent.create({ data: { ...data, organizationId: ctx.orgId, organizerId: ctx.user.id } });
  }
  revalidatePath("/calendario");
  redirect(calendarUrl(form, day));
}

export async function cancelCalendarEvent(form: FormData) {
  const ctx = await requireContext();
  const id = String(form.get("id") ?? "");
  await ctx.db.calendarEvent.updateMany({
    where: { id, organizerId: ctx.user.id, canceledAt: null },
    data: { canceledAt: new Date() },
  });
  revalidatePath("/calendario");
  redirect(calendarUrl(form, String(form.get("fecha") ?? "")));
}
