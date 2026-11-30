import { revalidatePath } from "next/cache";
import { ActionForm, SubmitButton, type ActionResult } from "@/components/action-form";
import { requirePermission, actionContext } from "@/lib/core/context";
import { orgUsers } from "@/lib/core/members";
import { Badge, btn, Card, input, PageHeader } from "@/components/ui";
import { dateToKey, isDateKey, keyToDate, localKey } from "@/lib/apps/commercial-calendar";
import { nowMs } from "@/lib/ui/clock";

export const metadata = { title: "Tareas" };

async function changeStatus(status: "OPEN" | "DONE", form: FormData) {
  "use server";
  const ctx = await actionContext("tasks.write");
  await ctx.db.task.updateMany({ where: { id: String(form.get("id") ?? ""), status: status === "DONE" ? "OPEN" : "DONE" }, data: { status } });
  revalidatePath("/tasks");
}

async function create(_: ActionResult, form: FormData): Promise<ActionResult> {
  "use server";
  const ctx = await actionContext("tasks.write");
  const title = String(form.get("title") ?? "").trim();
  if (!title) return { error: "Escribe un título para la tarea." };
  const assigneeId = String(form.get("assigneeId") || ctx.user.id);
  const dueDate = String(form.get("dueDate") ?? "");
  if (dueDate && (!isDateKey(dueDate) || dateToKey(keyToDate(dueDate)) !== dueDate)) {
    return { error: "Elige una fecha límite válida." };
  }
  if (assigneeId !== ctx.user.id && !await ctx.db.membership.findFirst({
    where: { userId: assigneeId, status: "ACTIVE" },
    select: { id: true },
  })) return { error: "Selecciona un responsable activo de tu empresa." };
  await ctx.db.task.create({ data: { organizationId: ctx.orgId, title, assigneeId, dueDate: dueDate ? keyToDate(dueDate) : null } });
  revalidatePath("/tasks");
  return { ok: "Tarea creada." };
}

export default async function Tasks({ searchParams }: PageProps<"/tasks">) {
  const ctx = await requirePermission("tasks.read");
  const canWrite = ctx.can("tasks.write");
  const { all, status } = await searchParams;
  const completed = status === "done";
  const showAll = all === "1";
  const taskUrl = (allTasks: boolean, done: boolean) => {
    const params = new URLSearchParams();
    if (allTasks) params.set("all", "1");
    if (done) params.set("status", "done");
    return params.size ? `/tasks?${params}` : "/tasks";
  };
  const [tasks, users, organization] = await Promise.all([
    ctx.db.task.findMany({ where: { status: completed ? "DONE" : "OPEN", ...(showAll ? {} : { assigneeId: ctx.user.id }) }, orderBy: [{ dueDate: "asc" }, { createdAt: "desc" }] }),
    orgUsers(ctx),
    ctx.db.organization.findUniqueOrThrow({ where: { id: ctx.orgId }, select: { timezone: true } }),
  ]);
  const userMap = new Map(users.map((u) => [u.id, u.name]));
  const today = localKey(nowMs(), organization.timezone);
  const dateFormat = new Intl.DateTimeFormat("es-CO", { timeZone: "UTC", day: "2-digit", month: "short", year: "numeric" });
  return (
    <>
      <PageHeader title="Tareas" subtitle={showAll ? "Tareas de la empresa" : "Asignadas a ti"} actions={<a href={taskUrl(!showAll, completed)} className={btn.secondary}>{showAll ? "Ver mías" : "Ver todas"}</a>} />
      {canWrite && !completed && <Card className="mb-6">
        <ActionForm action={create}>
          <div className="grid gap-2 sm:grid-cols-[minmax(0,2fr)_minmax(0,1fr)] lg:grid-cols-[minmax(0,2fr)_minmax(0,1fr)_auto_auto]">
            <input name="title" aria-label="Título de la tarea" placeholder="Nueva tarea…" required className={input} />
            <select name="assigneeId" aria-label="Responsable" defaultValue={ctx.user.id} className={input}>{users.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}</select>
            <input name="dueDate" type="date" className={input} aria-label="Fecha límite" />
            <SubmitButton className={btn.primary} pendingText="Creando…">Crear</SubmitButton>
          </div>
        </ActionForm>
      </Card>}
      <nav aria-label="Estado de las tareas" className="mb-3 flex gap-2">
        <a href={taskUrl(showAll, false)} aria-current={!completed ? "page" : undefined} className={completed ? btn.secondary : btn.primary}>Abiertas</a>
        <a href={taskUrl(showAll, true)} aria-current={completed ? "page" : undefined} className={completed ? btn.primary : btn.secondary}>Completadas</a>
      </nav>
      <Card padded={false}>
        <ul className="divide-y divide-slate-100">
          {tasks.map((t) => {
            const late = !completed && t.dueDate && dateToKey(t.dueDate) < today;
            return (
              <li key={t.id} className="flex items-center gap-3 px-5 py-3">
                {canWrite && <form action={changeStatus.bind(null, completed ? "OPEN" : "DONE")}>
                  <input type="hidden" name="id" value={t.id} />
                  <SubmitButton className={btn.secondary} pendingText="Guardando…">{completed ? "Reabrir" : "Completar"}</SubmitButton>
                </form>}
                <div className="min-w-0 flex-1">
                  <p className="text-sm">{t.title}</p>
                  <p className="text-xs text-slate-400">{t.assigneeId ? userMap.get(t.assigneeId) ?? "Responsable no disponible" : "Sin asignar"}{t.sourceType ? ` · origen: ${t.sourceType}` : ""}</p>
                </div>
                {t.dueDate && <Badge tone={late ? "rose" : "slate"}>{dateFormat.format(t.dueDate)}</Badge>}
              </li>
            );
          })}
          {tasks.length === 0 && <li className="px-5 py-8 text-center text-sm text-slate-400">{completed ? "Sin tareas completadas." : "Sin tareas abiertas."}</li>}
        </ul>
      </Card>
    </>
  );
}
