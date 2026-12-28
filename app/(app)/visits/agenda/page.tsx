import Link from "@/components/plink";
import { btn, Card, input, PageHeader } from "@/components/ui";
import { parseDateKey } from "@/lib/core/parse";
import { coDay, parseCo } from "@/lib/apps/sst/dates";
import { scopeWhere, STATUS_LABEL } from "@/lib/apps/visits/engine";
import { visitsPage } from "../_access";
import { directory, VisitTable } from "../_ui";

export const metadata = { title: "Agenda de visitas" };

const shift = (day: string, n: number) => coDay(new Date(parseCo(`${day}T12:00`)!.getTime() + n * 86_400_000));

/** Agenda por día o por semana, con filtro de estado y búsqueda por nombre, documento o código. */
export default async function Agenda({ searchParams }: PageProps<"/visits/agenda">) {
  const { ctx, actor } = await visitsPage();
  const sp = await searchParams;
  const day = (typeof sp.d === "string" && parseDateKey(sp.d)) || coDay();
  const week = sp.view === "week";
  const status = typeof sp.status === "string" && sp.status in STATUS_LABEL ? sp.status : "";
  const q = typeof sp.q === "string" ? sp.q.trim().slice(0, 80) : "";
  const start = parseCo(`${day}T00:00`)!;
  const end = new Date(start.getTime() + (week ? 7 : 1) * 86_400_000);
  const visits = await ctx.db.visit.findMany({
    where: {
      AND: [await scopeWhere(ctx, actor),
        q ? { OR: [{ firstName: { contains: q, mode: "insensitive" } }, { lastName: { contains: q, mode: "insensitive" } }, { docNumber: q.replace(/[.\s-]/g, "") }, { code: q.toUpperCase() }, { company: { contains: q, mode: "insensitive" } }] }
          : { scheduledAt: { gte: start, lt: end } },
        status ? { status } : {}],
    },
    include: { site: { select: { name: true } } }, orderBy: { scheduledAt: q ? "desc" : "asc" }, take: 300,
  });
  const { userName, deptName } = await directory(ctx);
  const qs = (o: Record<string, string>) => `?${new URLSearchParams({ d: day, ...(week ? { view: "week" } : {}), ...(status ? { status } : {}), ...o })}`;
  return (
    <div className="space-y-6">
      <PageHeader title="Agenda de visitas" crumbs={[{ label: "Visitas", href: "/visits" }, { label: "Agenda" }]}
        actions={<Link href={`/visits/new?date=${day}`} className={btn.primary}>Agendar visita</Link>} />
      <div className="flex flex-wrap items-end gap-3">
        <div className="flex items-center gap-1">
          <Link href={qs({ d: shift(day, week ? -7 : -1) })} className={btn.small} aria-label="Anterior">←</Link>
          <Link href={qs({ d: coDay() })} className={btn.small}>Hoy</Link>
          <Link href={qs({ d: shift(day, week ? 7 : 1) })} className={btn.small} aria-label="Siguiente">→</Link>
        </div>
        <div className="flex rounded-full border border-slate-300 p-0.5 text-xs">
          <Link href={`?${new URLSearchParams({ d: day, ...(status ? { status } : {}) })}`} className={`rounded-full px-3 py-1 ${!week ? "bg-slate-900 text-white" : "text-slate-600"}`}>Día</Link>
          <Link href={`?${new URLSearchParams({ d: day, view: "week", ...(status ? { status } : {}) })}`} className={`rounded-full px-3 py-1 ${week ? "bg-slate-900 text-white" : "text-slate-600"}`}>Semana</Link>
        </div>
        <form className="flex flex-1 flex-wrap items-end gap-2">
          {week && <input type="hidden" name="view" value="week" />}
          <input type="date" name="d" defaultValue={day} className={`${input} w-40`} aria-label="Fecha" />
          <select name="status" defaultValue={status} className={`${input} w-52`} aria-label="Estado">
            <option value="">Todos los estados</option>
            {Object.entries(STATUS_LABEL).map(([k, l]) => <option key={k} value={k}>{l}</option>)}
          </select>
          <input name="q" defaultValue={q} placeholder="Buscar nombre, documento o código" className={`${input} min-w-48 flex-1`} />
          <button className={btn.secondary}>Filtrar</button>
        </form>
      </div>
      <Card padded={false} title={q ? `Resultados para «${q}»` : week ? `Semana desde ${day}` : day === coDay() ? "Hoy" : day}>
        <VisitTable visits={visits} userName={userName} deptName={deptName} showDate={week || !!q} empty={q ? "Sin resultados" : "No hay visitas en estas fechas"} />
      </Card>
    </div>
  );
}
