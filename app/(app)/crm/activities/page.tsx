import Link from "@/components/plink";
import { requireModule } from "@/lib/core/context";
import { orgUsers } from "@/lib/core/members";
import { RowAction } from "@/components/row-action";
import { btn, Card, Empty, Field, input, PageHeader, Stat, Table, td } from "@/components/ui";
import { date } from "@/lib/ui/format";
import { activityDoneAction } from "../pipeline-actions";
import { crmOwnId } from "@/lib/apps/crm";
import { orgDay } from "../_ui/data";

export const metadata = { title: "Actividades del CRM" };
const DAY = 86_400_000;

/** Seguimientos programados (llamadas, reuniones, correos) de prospectos y oportunidades. */
export default async function CrmActivities({ searchParams }: PageProps<"/crm/activities">) {
  const ctx = await requireModule("crm", "crm.opportunities.read");
  const params = await searchParams;
  const str = (k: string) => (typeof params[k] === "string" ? (params[k] as string) : "");
  const who = str("quien") || "mine", when = str("cuando");
  // Hoy/mañana según el calendario de la empresa (las fechas límite son medianoche UTC del día)
  const { start: t0, end: t1 } = await orgDay(ctx);
  const users = await orgUsers(ctx);
  const assignee = who === "all" ? {} : who === "mine" ? { assigneeId: ctx.user.id } : { assigneeId: who };
  // Vendedor limitado a lo suyo: solo actividades de sus oportunidades o asignadas a él
  const me = crmOwnId(ctx);
  const mine = me ? (await ctx.db.opportunity.findMany({ where: { ownerId: me }, select: { id: true } })).map((o) => o.id) : [];
  const base = { sourceType: "opportunity", ...assignee, ...(me ? { OR: [{ assigneeId: me }, { sourceId: { in: mine } }] } : {}) };
  const dueFilter = when === "vencidas" ? { status: "OPEN", dueDate: { lt: t0 } } : when === "hoy" ? { status: "OPEN", dueDate: { gte: t0, lt: t1 } } : when === "proximas" ? { status: "OPEN", dueDate: { gte: t1 } } : when === "hechas" ? { status: "DONE", completedAt: { gte: new Date(t0.getTime() - 30 * DAY) } } : { status: "OPEN" };
  const [tasks, late, today, upcoming] = await Promise.all([
    ctx.db.task.findMany({ where: { ...base, ...dueFilter }, orderBy: when === "hechas" ? { completedAt: "desc" } : [{ dueDate: "asc" }, { createdAt: "asc" }], take: 300 }),
    ctx.db.task.count({ where: { ...base, status: "OPEN", dueDate: { lt: t0 } } }),
    ctx.db.task.count({ where: { ...base, status: "OPEN", dueDate: { gte: t0, lt: t1 } } }),
    ctx.db.task.count({ where: { ...base, status: "OPEN", dueDate: { gte: t1 } } }),
  ]);
  const opps = new Map((await ctx.db.opportunity.findMany({ where: { id: { in: tasks.map((t) => t.sourceId ?? "") } }, select: { id: true, title: true, kind: true, customer: { select: { name: true } }, companyName: true } })).map((o) => [o.id, o]));
  const um = new Map(users.map((u) => [u.id, u.name]));
  const canDo = ctx.can("tasks.write");
  const link = (patch: Record<string, string>) => `/crm/activities?${new URLSearchParams({ quien: who, cuando: when, ...patch })}`;

  return (
    <>
      <PageHeader title="Actividades" subtitle="Llamadas, reuniones y seguimientos programados en prospectos y oportunidades. Se agendan desde la ficha de cada uno." />
      <div className="mb-5 grid gap-3 sm:grid-cols-3">
        <Stat label="Vencidas" value={<span className={late ? "text-rose-600" : ""}>{late}</span>} href={link({ cuando: "vencidas" })} />
        <Stat label="Para hoy" value={today} href={link({ cuando: "hoy" })} />
        <Stat label="Próximas" value={upcoming} href={link({ cuando: "proximas" })} />
      </div>
      <form className="mb-4 flex flex-wrap items-end gap-3">
        <Field label="De"><select name="quien" defaultValue={who} className={input}><option value="mine">Mías</option><option value="all">Todo el equipo</option>{(me ? users.filter((u) => u.id === me) : users).map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}</select></Field>
        <Field label="Cuándo"><select name="cuando" defaultValue={when} className={input}><option value="">Todas las pendientes</option><option value="vencidas">Vencidas</option><option value="hoy">Hoy</option><option value="proximas">Próximas</option><option value="hechas">Hechas (30 días)</option></select></Field>
        <button className={btn.primary}>Ver</button>
      </form>
      {tasks.length === 0 ? (
        <Empty title={when === "hechas" ? "Nada completado en los últimos 30 días" : "No hay actividades pendientes"}>Abre un <Link href="/crm/opportunities" className="underline">prospecto u oportunidad</Link> y usa «Programar seguimiento» para agendar la próxima llamada o reunión.</Empty>
      ) : (
        <Card padded={false}>
          <Table head={["Vence", "Actividad", "Prospecto / oportunidad", "Responsable", ""]}>
            {tasks.map((t) => {
              const o = opps.get(t.sourceId ?? "");
              const isLate = t.status === "OPEN" && t.dueDate && t.dueDate < t0;
              return (
                <tr key={t.id} className="border-t border-stone-100">
                  <td className={`${td} whitespace-nowrap ${isLate ? "font-medium text-rose-600" : ""}`}>{t.dueDate ? date(t.dueDate) : "Sin fecha"}</td>
                  <td className={td}>{t.description && <span className="mr-1.5 rounded-full bg-[var(--ork-violet)]/10 px-2 py-0.5 text-[11px] font-semibold text-[var(--ork-purple)]">{t.description}</span>}<span className={t.status === "DONE" ? "text-stone-400 line-through" : ""}>{t.title}</span></td>
                  <td className={td}>{o ? <><Link href={`/crm/opportunities/${o.id}`} className="hover:underline">{o.title}</Link><p className="text-xs text-stone-500">{o.kind === "LEAD" ? "Prospecto · " : ""}{o.customer?.name ?? o.companyName}</p></> : "—"}</td>
                  <td className={td}>{t.assigneeId ? um.get(t.assigneeId) ?? "—" : "—"}</td>
                  <td className={`${td} text-right`}>{canDo && <RowAction action={activityDoneAction} fields={{ taskId: t.id, done: t.status === "DONE" ? "0" : "1" }} label={t.status === "DONE" ? "Reabrir" : "Hecha ✓"} />}</td>
                </tr>
              );
            })}
          </Table>
        </Card>
      )}
    </>
  );
}
