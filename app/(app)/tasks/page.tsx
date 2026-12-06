import Link from "@/components/plink";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { Badge, btn, Card, Field, input, PageHeader } from "@/components/ui";
import { dateToKey, localKey } from "@/lib/apps/commercial-calendar";
import { seesAllTasks, taskScope } from "@/lib/apps/tasks";
import { requirePermission } from "@/lib/core/context";
import { getEntityOrNull } from "@/lib/core/entities";
import { orgPeople } from "@/lib/core/members";
import type { Prisma } from "@/lib/generated/prisma/client";
import { nowMs } from "@/lib/ui/clock";
import { deleteTask, saveTask, toggleTask } from "./actions";

export const metadata = { title: "Tareas" };

const PAGE = 200;
const day = new Intl.DateTimeFormat("es-CO", { timeZone: "UTC", day: "2-digit", month: "short", year: "numeric" });

export default async function Tasks({ searchParams }: PageProps<"/tasks">) {
  const ctx = await requirePermission("tasks.read");
  const sp = await searchParams;
  const canWrite = ctx.can("tasks.write");
  const view = sp.ver === "equipo" ? "equipo" : "mias";
  const done = sp.estado === "listas";
  const q = typeof sp.q === "string" ? sp.q.trim().slice(0, 100) : "";
  const openId = typeof sp.tarea === "string" ? sp.tarea : "";
  const scope = await taskScope(ctx);
  const where: Prisma.TaskWhereInput = {
    AND: [
      scope,
      { status: done ? "DONE" : "OPEN" },
      view === "mias" ? { assigneeId: ctx.user.id } : { OR: [{ assigneeId: null }, { assigneeId: { not: ctx.user.id } }] },
      q ? { title: { contains: q, mode: "insensitive" } } : {},
    ],
  };
  const [tasks, total, people, organization, selected] = await Promise.all([
    ctx.db.task.findMany({ where, orderBy: done ? [{ completedAt: { sort: "desc", nulls: "last" } }, { createdAt: "desc" }] : [{ dueDate: { sort: "asc", nulls: "last" } }, { createdAt: "desc" }], take: PAGE }),
    ctx.db.task.count({ where }),
    orgPeople(ctx),
    ctx.db.organization.findUniqueOrThrow({ where: { id: ctx.orgId }, select: { timezone: true } }),
    openId ? ctx.db.task.findFirst({ where: { AND: [{ id: openId, status: { not: "CANCELED" } }, scope] } }) : null,
  ]);
  const names = new Map(people.map((p) => [p.id, p.active ? p.name : `${p.name} (inactivo)`]));
  const today = localKey(nowMs(), organization.timezone);
  const href = (o: Record<string, string>) => {
    const all: Record<string, string> = { ver: view, estado: done ? "listas" : "", q, ...o };
    const params = new URLSearchParams(Object.entries(all).filter(([k, v]) => v && !(k === "ver" && v === "mias")));
    return params.size ? `/tasks?${params}` : "/tasks";
  };
  const assignees = people.filter((p) => p.active || p.id === selected?.assigneeId);
  const source = (t: { sourceType: string | null; sourceId: string | null }) => {
    const def = t.sourceType && t.sourceId ? getEntityOrNull(t.sourceType) : null;
    return def && (def.module === "core" || ctx.hasModule(def.module)) && ctx.can(def.readPermission) ? { label: def.label, href: def.path(t.sourceId!) } : null;
  };
  const selectedSource = selected && source(selected);

  return (
    <>
      <PageHeader title="Tareas" subtitle={view === "mias" ? "Asignadas a ti" : seesAllTasks(ctx) ? "Del resto de la empresa" : "Las que asignaste y las de tu equipo"} />
      {openId && !selected && <Card className="mb-6"><p className="text-sm text-slate-600">Esta tarea ya no existe o no tienes acceso a ella.</p></Card>}
      {selected ? (
        <Card title={canWrite ? "Editar tarea" : selected.title} className="mb-6" actions={<Link href={href({})} className={btn.small}>Cerrar</Link>}>
          {(selectedSource || selected.createdById) && (
            <p className="mb-3 text-sm text-slate-600">
              {selected.createdById && `Creada por ${names.get(selected.createdById) ?? "un miembro de la empresa"}`}
              {selectedSource && <>{selected.createdById && " · "}<Link href={selectedSource.href} className="underline">Ver {selectedSource.label.toLowerCase()}</Link></>}
            </p>
          )}
          {canWrite ? (
            <>
              <ActionForm key={selected.id} action={saveTask} className="space-y-3">
                <input type="hidden" name="id" value={selected.id} />
                <Field label="Título"><input name="title" required maxLength={200} defaultValue={selected.title} className={input} /></Field>
                <Field label="Detalle"><textarea name="description" rows={3} maxLength={4000} defaultValue={selected.description ?? ""} className={input} /></Field>
                <div className="grid gap-3 sm:grid-cols-2">
                  <Field label="Responsable">
                    <select name="assigneeId" defaultValue={selected.assigneeId ?? ctx.user.id} className={input}>{assignees.map((p) => <option key={p.id} value={p.id}>{names.get(p.id)}</option>)}</select>
                  </Field>
                  <Field label="Fecha límite"><input name="dueDate" type="date" defaultValue={selected.dueDate ? dateToKey(selected.dueDate) : ""} className={input} /></Field>
                </div>
                <SubmitButton className={btn.primary}>Guardar</SubmitButton>
              </ActionForm>
              <details className="mt-4 text-sm">
                <summary className="cursor-pointer text-[var(--ork-pink)]">Eliminar tarea</summary>
                <ActionForm action={deleteTask} className="mt-2"><input type="hidden" name="id" value={selected.id} /><SubmitButton className={btn.danger} pendingText="Eliminando…">Confirmar eliminación</SubmitButton></ActionForm>
              </details>
            </>
          ) : <p className="whitespace-pre-wrap text-sm">{selected.description || "Sin detalle."}</p>}
        </Card>
      ) : canWrite && !done && (
        <Card className="mb-6">
          <ActionForm action={saveTask}>
            <div className="grid gap-2 sm:grid-cols-[minmax(0,2fr)_minmax(0,1fr)] lg:grid-cols-[minmax(0,2fr)_minmax(0,1fr)_auto_auto]">
              <input name="title" aria-label="Título de la tarea" placeholder="Nueva tarea…" required maxLength={200} className={input} />
              <select name="assigneeId" aria-label="Responsable" defaultValue={ctx.user.id} className={input}>{people.filter((p) => p.active).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select>
              <input name="dueDate" type="date" className={input} aria-label="Fecha límite" />
              <SubmitButton className={btn.primary} pendingText="Creando…">Crear</SubmitButton>
            </div>
          </ActionForm>
        </Card>
      )}
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <nav aria-label="Qué tareas ver" className="flex gap-2">
          <Link href={href({ ver: "mias" })} aria-current={view === "mias" ? "page" : undefined} className={view === "mias" ? btn.primary : btn.secondary}>Mías</Link>
          <Link href={href({ ver: "equipo" })} aria-current={view === "equipo" ? "page" : undefined} className={view === "equipo" ? btn.primary : btn.secondary}>{seesAllTasks(ctx) ? "De los demás" : "Equipo"}</Link>
        </nav>
        <form className="flex w-full min-w-0 gap-2 sm:w-auto sm:flex-1 sm:justify-end">
          {view === "equipo" && <input type="hidden" name="ver" value="equipo" />}
          <select name="estado" defaultValue={done ? "listas" : ""} aria-label="Estado" className={`${input} max-w-36`}><option value="">Abiertas</option><option value="listas">Completadas</option></select>
          <input type="search" name="q" defaultValue={q} placeholder="Buscar tarea" aria-label="Buscar tarea" className={`${input} max-w-52`} />
          <button className={btn.secondary}>Ver</button>
        </form>
      </div>
      <Card padded={false}>
        <ul className="divide-y divide-slate-100">
          {tasks.map((t) => {
            const late = !done && t.dueDate && dateToKey(t.dueDate) < today;
            const from = source(t);
            return (
              <li key={t.id} className="flex flex-wrap items-center gap-x-3 gap-y-2 px-5 py-3">
                {canWrite && <ActionForm action={toggleTask}>
                  <input type="hidden" name="id" value={t.id} /><input type="hidden" name="done" value={done ? "0" : "1"} />
                  <SubmitButton className={btn.secondary} pendingText="Guardando…">{done ? "Reabrir" : "Completar"}</SubmitButton>
                </ActionForm>}
                <div className="min-w-0 flex-1 basis-40">
                  <Link href={href({ tarea: t.id })} className="block text-sm font-medium wrap-break-word hover:underline">{t.title}</Link>
                  <p className="text-xs text-slate-500">{t.assigneeId ? names.get(t.assigneeId) ?? "Responsable no disponible" : "Sin asignar"}{from ? ` · ${from.label}` : ""}</p>
                </div>
                {t.dueDate && <Badge tone={late ? "rose" : "slate"}>{late ? "Venció " : ""}{day.format(t.dueDate)}</Badge>}
              </li>
            );
          })}
          {tasks.length === 0 && <li className="px-5 py-8 text-center text-sm text-slate-500">{q ? "Ninguna tarea coincide con la búsqueda." : done ? "Sin tareas completadas." : "Sin tareas abiertas."}</li>}
        </ul>
        {total > PAGE && <p className="border-t border-slate-100 px-5 py-3 text-xs text-slate-500">Se muestran {PAGE} de {total}. Usa la búsqueda para encontrar otras.</p>}
      </Card>
    </>
  );
}
