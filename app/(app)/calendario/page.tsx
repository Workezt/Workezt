import Link from "@/components/plink";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { btn, Card, Field, input, PageHeader } from "@/components/ui";
import { addDays, dateToKey, hhmm, isDateKey, keyToDate, localNow, weekday } from "@/lib/apps/commercial-calendar";
import { requireContext } from "@/lib/core/context";
import { orgPeople } from "@/lib/core/members";
import { cancelCalendarEvent, leaveCalendarEvent, saveCalendarEvent } from "./actions";

export const metadata = { title: "Calendario" };

const dayName = new Intl.DateTimeFormat("es-CO", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" });
const monthName = new Intl.DateTimeFormat("es-CO", { month: "long", year: "numeric", timeZone: "UTC" });
const fullDate = new Intl.DateTimeFormat("es-CO", { dateStyle: "long", timeZone: "UTC" });
const dateGrid = (start: string, length: number) => Array.from({ length }, (_, index) => addDays(start, index));
const weekStart = (date: string) => addDays(date, -((weekday(date) + 6) % 7));
function shiftMonth(month: string, offset: number) {
  const date = keyToDate(`${month}-01`);
  date.setUTCMonth(date.getUTCMonth() + offset);
  return dateToKey(date);
}

export default async function Calendar({ searchParams }: PageProps<"/calendario">) {
  const [ctx, sp] = await Promise.all([requireContext(), searchParams]);
  const organization = await ctx.db.organization.findUniqueOrThrow({ where: { id: ctx.orgId }, select: { timezone: true } });
  const today = localNow(organization.timezone).key;
  const focus = typeof sp.fecha === "string" && isDateKey(sp.fecha) && dateToKey(keyToDate(sp.fecha)) === sp.fecha ? sp.fecha : today;
  const view = sp.vista === "mes" || sp.vista === "agenda" ? sp.vista : "semana";
  const month = focus.slice(0, 7);
  const days = view === "mes" ? dateGrid(weekStart(`${month}-01`), 42) : dateGrid(weekStart(focus), 7);
  const start = keyToDate(days[0]);
  const end = keyToDate(days[days.length - 1]);
  const q = typeof sp.q === "string" ? sp.q.trim().slice(0, 100) : "";
  const eventAccess = { canceledAt: null, OR: [{ organizerId: ctx.user.id }, { attendeeIds: { has: ctx.user.id } }] };
  const eventId = typeof sp.reunion === "string" ? sp.reunion : "";
  // Quien administra usuarios puede abrir y gestionar cualquier reunión (p. ej. la de alguien que ya se fue)
  const admin = ctx.can("org.users.manage");
  const [events, tasks, people, selected] = await Promise.all([
    ctx.db.calendarEvent.findMany({
      where: { ...eventAccess, day: { gte: start, lte: end }, ...(q && { title: { contains: q, mode: "insensitive" } }) },
      orderBy: [{ day: "asc" }, { startMinute: "asc" }, { title: "asc" }],
    }),
    ctx.can("tasks.read") ? ctx.db.task.findMany({
      where: { assigneeId: ctx.user.id, status: "OPEN", dueDate: { gte: start, lt: keyToDate(addDays(days[days.length - 1], 1)) }, ...(q && { title: { contains: q, mode: "insensitive" } }) },
      select: { id: true, title: true, dueDate: true },
    }) : [],
    orgPeople(ctx),
    eventId ? ctx.db.calendarEvent.findFirst({ where: { id: eventId, ...(admin ? { canceledAt: null } : eventAccess) } }) : null,
  ]);
  const peopleById = new Map(people.map((person) => [person.id, person.name]));
  // Quiénes de la reunión abierta tienen otra a la misma hora (sin revelar cuál)
  const clashes = selected ? await (async () => {
    const ids = [selected.organizerId, ...selected.attendeeIds];
    const others = await ctx.db.calendarEvent.findMany({
      where: { id: { not: selected.id }, canceledAt: null, day: selected.day, startMinute: { lt: selected.endMinute }, endMinute: { gt: selected.startMinute }, OR: [{ organizerId: { in: ids } }, { attendeeIds: { hasSome: ids } }] },
      select: { organizerId: true, attendeeIds: true },
    });
    const busy = new Set(others.flatMap((event) => [event.organizerId, ...event.attendeeIds]));
    return ids.filter((person) => busy.has(person)).map((person) => peopleById.get(person) ?? "un asistente");
  })() : [];
  const creating = sp.nueva === "1";
  const manages = Boolean(selected && (selected.organizerId === ctx.user.id || admin));
  const attends = Boolean(selected?.attendeeIds.includes(ctx.user.id));
  const editing = !creating && selected !== null && manages && sp.editar === "1";
  const organizerId = editing ? selected.organizerId : ctx.user.id;
  const href = (values: Record<string, string> = {}) => {
    const params = new URLSearchParams({ fecha: focus, vista: view, ...(q && { q }), ...values });
    return `/calendario?${params}`;
  };
  const newHref = (day: string) => href({ fecha: day, nueva: "1" }) + "#reunion";
  const selectedHref = (id: string) => href({ reunion: id }) + "#reunion";
  const eventRows = events.map((event) => ({ ...event, date: dateToKey(event.day) }));
  const taskRows = tasks.flatMap((task) => task.dueDate ? [{ ...task, date: dateToKey(task.dueDate) }] : []);
  const eventLink = (event: typeof eventRows[number]) => (
    <Link key={event.id} href={selectedHref(event.id)} className="block rounded-lg border-l-2 border-[var(--brand)] bg-[var(--brand)]/10 px-2 py-1.5 text-xs hover:underline">
      <span className="block text-[var(--ork-purple)]">{hhmm(event.startMinute)}–{hhmm(event.endMinute)}</span>
      <strong className="block wrap-break-word">{event.title}</strong>
    </Link>
  );
  const taskLink = (task: typeof taskRows[number]) => (
    <Link key={task.id} href={`/tasks?tarea=${task.id}`} className="block rounded-md bg-slate-100 px-2 py-1 text-xs text-slate-700 hover:underline">Tarea · {task.title}</Link>
  );
  const firstHour = Math.min(8, ...eventRows.map((event) => Math.floor(event.startMinute / 60)));
  const lastHour = Math.max(17, ...eventRows.map((event) => Math.floor(event.startMinute / 60)));
  const hours = Array.from({ length: lastHour - firstHour + 1 }, (_, index) => firstHour + index);

  return (
    <>
      <PageHeader title="Calendario" subtitle={`${ctx.org.name} · ${organization.timezone}`}
        actions={<Link href={newHref(focus)} className={btn.primary}>+ Nueva reunión</Link>} />
      {(creating || selected) && (
        <section id="reunion" className="mb-5 scroll-mt-24">
          <Card title={creating ? "Nueva reunión" : editing ? "Editar reunión" : selected?.title}
            actions={<Link href={href()} className={btn.small}>Cerrar ficha</Link>}>
            {creating || editing ? (
              <ActionForm key={selected?.id ?? focus} action={saveCalendarEvent} className="space-y-4">
                {editing && <input type="hidden" name="id" value={selected.id} />}
                <input type="hidden" name="vista" value={view} />
                <input type="hidden" name="q" value={q} />
                <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
                  <Field label="Título"><input className={input} name="title" defaultValue={editing ? selected.title : undefined} maxLength={160} required /></Field>
                  <Field label="Fecha"><input className={input} name="day" type="date" defaultValue={editing ? dateToKey(selected.day) : focus} required /></Field>
                  <Field label="Hora de inicio"><input className={input} name="start" type="time" defaultValue={editing ? hhmm(selected.startMinute) : "09:00"} required /></Field>
                  <Field label="Hora de fin"><input className={input} name="end" type="time" defaultValue={editing ? hhmm(selected.endMinute) : "10:00"} required /></Field>
                </div>
                <Field label="Lugar o enlace"><input className={input} name="location" maxLength={200} defaultValue={editing ? selected.location ?? "" : undefined} /></Field>
                <Field label="Notas"><textarea className={input} name="description" rows={2} maxLength={2000} defaultValue={editing ? selected.description ?? "" : undefined} /></Field>
                <fieldset>
                  <legend className="text-sm font-medium">Asistentes internos</legend>
                  <div className="mt-2 grid max-h-40 gap-2 overflow-auto rounded-lg border border-[var(--ork-rule)] p-3 sm:grid-cols-2 lg:grid-cols-3">
                    {people.filter((person) => (person.active || (editing && selected.attendeeIds.includes(person.id))) && person.id !== organizerId).map((person) => (
                      <label key={person.id} className="flex items-center gap-2 text-sm">
                        <input type="checkbox" name="attendeeIds" value={person.id} defaultChecked={editing && selected.attendeeIds.includes(person.id)} />{person.name}
                      </label>
                    ))}
                  </div>
                  <p className="mt-2 text-xs text-slate-600">La reunión aparecerá en el calendario de los asistentes seleccionados.</p>
                </fieldset>
                <SubmitButton className={btn.primary}>Guardar reunión</SubmitButton>
              </ActionForm>
            ) : selected && (
              <div className="space-y-3 text-sm">
                <p>{fullDate.format(selected.day)} · {hhmm(selected.startMinute)}–{hhmm(selected.endMinute)}</p>
                <p>Organiza {peopleById.get(selected.organizerId) ?? "un miembro de la empresa"}</p>
                {selected.location && <p className="wrap-break-word">{/^https?:\/\/\S+$/i.test(selected.location) ? <a href={selected.location} target="_blank" rel="noreferrer" className="text-[var(--ork-purple)] underline">{selected.location}</a> : selected.location}</p>}
                {selected.description && <p className="whitespace-pre-wrap">{selected.description}</p>}
                {selected.attendeeIds.length > 0 && <p>Asistentes · {selected.attendeeIds.map((id) => peopleById.get(id) ?? "Miembro no disponible").join(", ")}</p>}
                {clashes.length > 0 && <p className="rounded-lg bg-amber-50 px-3 py-2 text-amber-900">Se cruza con otra reunión de {clashes.join(", ")}.</p>}
                {(manages || attends) && (
                  <div className="flex flex-wrap items-start gap-3">
                    {manages && <>
                    <Link href={href({ reunion: selected.id, editar: "1" }) + "#reunion"} className={btn.secondary}>Editar reunión</Link>
                    <details className="pt-2">
                      <summary className="cursor-pointer text-[var(--ork-pink)]">Cancelar reunión</summary>
                      <form action={cancelCalendarEvent} className="mt-2">
                        <input type="hidden" name="id" value={selected.id} />
                        <input type="hidden" name="fecha" value={focus} />
                        <input type="hidden" name="vista" value={view} />
                        <input type="hidden" name="q" value={q} />
                        <button className={btn.danger}>Confirmar cancelación</button>
                      </form>
                    </details>
                    </>}
                    {attends && (
                      <form action={leaveCalendarEvent}>
                        <input type="hidden" name="id" value={selected.id} />
                        <input type="hidden" name="fecha" value={focus} />
                        <input type="hidden" name="vista" value={view} />
                        <input type="hidden" name="q" value={q} />
                        <button className={btn.secondary}>Salir de la reunión</button>
                      </form>
                    )}
                  </div>
                )}
              </div>
            )}
          </Card>
        </section>
      )}

      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <Link className={btn.secondary} aria-label="Periodo anterior" href={href({ fecha: view === "mes" ? shiftMonth(month, -1) : addDays(focus, -7) })}>‹</Link>
          <Link className={btn.secondary} aria-label="Periodo siguiente" href={href({ fecha: view === "mes" ? shiftMonth(month, 1) : addDays(focus, 7) })}>›</Link>
          <Link className={btn.secondary} href={href({ fecha: today })}>Hoy</Link>
          <h2 className="ml-1 font-display text-lg font-semibold capitalize">{view === "mes" ? monthName.format(keyToDate(focus)) : `${dayName.format(start)} – ${dayName.format(end)}`}</h2>
        </div>
        <nav aria-label="Vista del calendario" className="flex gap-1.5">
          {[["semana", "Semana"], ["mes", "Mes"], ["agenda", "Agenda"]].map(([key, label]) => (
            <Link key={key} href={href({ vista: key })} aria-current={view === key ? "page" : undefined} className={view === key ? btn.primary : btn.secondary}>{label}</Link>
          ))}
        </nav>
        <form className="flex items-center gap-2">
          <input type="date" name="fecha" defaultValue={focus} className={input} aria-label="Ir a una fecha" />
          <input type="hidden" name="vista" value={view} />
          <input type="search" name="q" defaultValue={q} maxLength={100} className={input} aria-label="Buscar en el calendario" placeholder="Buscar en el calendario" />
          <button className={btn.secondary}>Aplicar</button>
        </form>
      </div>
      {view === "semana" ? (
        <Card padded={false}>
          <div className="overflow-x-auto">
            <table className="w-full min-w-[780px] table-fixed border-collapse text-left text-xs">
              <thead><tr><th scope="col" className="w-16 p-2">Hora</th>{days.map((day) => (
                <th scope="col" key={day} className={`border-l border-[var(--ork-rule)] p-2 capitalize ${day === today ? "bg-[var(--brand)]/10" : ""}`}>
                  <Link href={newHref(day)} className="hover:underline">{dayName.format(keyToDate(day))}<span className="sr-only"> · agendar reunión</span></Link>
                </th>
              ))}</tr></thead>
              <tbody>
                {taskRows.length > 0 && <tr><th scope="row" className="p-2">Tareas</th>{days.map((day) => <td className="space-y-1 border border-[var(--ork-rule)] p-1 align-top" key={day}>{taskRows.filter((task) => task.date === day).map(taskLink)}</td>)}</tr>}
                {hours.map((hour) => (
                  <tr key={hour}>
                    <th scope="row" className="border-t border-[var(--ork-rule)] p-2 font-normal tabular-nums">{hhmm(hour * 60)}</th>
                    {days.map((day) => <td key={day} className={`h-12 space-y-1 border border-[var(--ork-rule)] p-1 align-top ${day === today ? "bg-[var(--brand)]/5" : ""}`}>
                      {eventRows.filter((event) => event.date === day && Math.floor(event.startMinute / 60) === hour).map(eventLink)}
                    </td>)}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
      ) : view === "mes" ? (
        <Card padded={false}>
          <div className="overflow-x-auto">
            <div className="grid min-w-[620px] grid-cols-7">
              {["Lun", "Mar", "Mié", "Jue", "Vie", "Sáb", "Dom"].map((label) => <div key={label} className="p-2 text-xs font-semibold">{label}</div>)}
              {days.map((day) => (
                <div key={day} className={`min-h-24 space-y-1 border border-[var(--ork-rule)] p-1.5 ${day === today ? "bg-[var(--brand)]/10" : ""}`}>
                  <Link href={newHref(day)} aria-label={`Agendar el ${fullDate.format(keyToDate(day))}`} className={`text-xs font-semibold hover:underline ${day.startsWith(month) ? "" : "text-slate-500"}`}>{Number(day.slice(8))}</Link>
                  {taskRows.filter((task) => task.date === day).map(taskLink)}
                  {eventRows.filter((event) => event.date === day).map(eventLink)}
                </div>
              ))}
            </div>
          </div>
        </Card>
      ) : (
        <div className="grid gap-3">
          {days.filter((day) => eventRows.some((event) => event.date === day) || taskRows.some((task) => task.date === day)).map((day) => (
            <Card key={day} title={fullDate.format(keyToDate(day))}>
              <div className="space-y-1">{taskRows.filter((task) => task.date === day).map(taskLink)}{eventRows.filter((event) => event.date === day).map(eventLink)}</div>
            </Card>
          ))}
          {!events.length && !tasks.length && <Card><p className="text-sm text-slate-600">No hay reuniones ni tareas para esta semana.</p></Card>}
        </div>
      )}
    </>
  );
}
