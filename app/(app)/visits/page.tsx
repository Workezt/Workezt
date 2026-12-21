import Link from "@/components/plink";
import { btn, Card, PageHeader, Stat } from "@/components/ui";
import { coDay, parseCo } from "@/lib/apps/sst/dates";
import { AWAITING, canDecide, canHost, fullName, INSIDE, scopeWhere, type Approval } from "@/lib/apps/visits/engine";
import { visitsPage } from "./_access";
import { coTime, directory, NoSites, VisitTable } from "./_ui";

export const metadata = { title: "Visitas de hoy" };

/** Tablero del día: lo que requiere respuesta, quién va en camino, quién está dentro y la agenda de hoy. */
export default async function VisitsToday() {
  const { ctx, actor } = await visitsPage();
  const start = parseCo(`${coDay()}T00:00`)!;
  const end = new Date(start.getTime() + 86_400_000);
  const scope = await scopeWhere(ctx, actor);
  const [sites, today, inside, pending] = await Promise.all([
    ctx.db.visitSite.findMany({ where: { active: true } }),
    ctx.db.visit.findMany({ where: { AND: [scope, { scheduledAt: { gte: start, lt: end } }] }, include: { site: { select: { name: true } } }, orderBy: { scheduledAt: "asc" } }),
    ctx.db.visit.findMany({ where: { AND: [scope, { status: { in: INSIDE } }] }, include: { site: { select: { name: true } } }, orderBy: { arrivedAt: "asc" } }),
    ctx.db.visit.findMany({ where: { AND: [scope, { status: { in: AWAITING } }] }, include: { site: true } }),
  ]);
  const { userName, deptName } = await directory(ctx);
  const toDecide = pending.filter((v) => canDecide(actor, v, v.site));
  const coming = inside.filter((v) => v.status === "ON_THE_WAY" && canHost(actor, v));
  const stats = {
    agenda: today.filter((v) => !["CANCELLED"].includes(v.status)).length,
    inside: inside.length,
    waiting: pending.length,
    left: today.filter((v) => v.status === "LEFT").length,
  };
  const canSchedule = actor.schedule || actor.reception || actor.manage || actor.read;

  return (
    <div className="space-y-6">
      <PageHeader title="Visitas de hoy" subtitle="Quién viene, quién está dentro y lo que espera tu respuesta."
        actions={<>
          {(actor.reception || actor.manage) && sites.length > 0 && <Link href="/visits/checkin" className={btn.primary}>Registrar ingreso</Link>}
          {canSchedule && sites.length > 0 && <Link href="/visits/new" className={btn.secondary}>Agendar visita</Link>}
        </>} />
      {sites.length === 0 ? <NoSites manage={actor.manage} /> : <>
        <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
          <Stat label="Agendadas hoy" value={stats.agenda} href="/visits/agenda" />
          <Stat label="Dentro ahora" value={stats.inside} />
          <Stat label="Esperando autorización" value={stats.waiting} />
          <Stat label="Ya salieron" value={stats.left} />
        </div>

        {toDecide.length > 0 && (
          <Card title={`Esperan tu respuesta (${toDecide.length})`}>
            <ul className="divide-y divide-slate-100">
              {toDecide.map((v) => {
                const ap = v.approvals as Partial<Record<string, Approval>>;
                const what = ap.entry?.s === "PENDING" ? "ingresar a las instalaciones" : "pasar hacia el anfitrión";
                return (
                  <li key={v.id} className="flex flex-wrap items-center justify-between gap-3 py-3">
                    <div>
                      <p className="font-medium text-slate-900">{fullName(v)} <span className="font-normal text-slate-500">quiere {what}</span></p>
                      <p className="text-xs text-slate-500">{v.site.name} · llegó {coTime(v.arrivedAt)} · {v.reason}{v.origin === "WALK_IN" ? " · Sin cita" : ""}</p>
                    </div>
                    <Link href={`/visits/${v.id}`} className={btn.primary}>Responder</Link>
                  </li>
                );
              })}
            </ul>
          </Card>
        )}

        {coming.length > 0 && (
          <Card title="Van en camino hacia ti">
            <ul className="divide-y divide-slate-100">
              {coming.map((v) => (
                <li key={v.id} className="flex flex-wrap items-center justify-between gap-3 py-3">
                  <div>
                    <p className="font-medium text-slate-900">{fullName(v)}</p>
                    <p className="text-xs text-slate-500">Ingresó {coTime(v.arrivedAt)} por {v.arrivalPoint ?? v.site.name}{v.escort ? " · Requiere acompañamiento" : ""}</p>
                  </div>
                  <Link href={`/visits/${v.id}`} className={btn.primary}>Confirmar que llegó</Link>
                </li>
              ))}
            </ul>
          </Card>
        )}

        {inside.length > 0 && (
          <Card title={`Dentro de las instalaciones (${inside.length})`} padded={false}>
            <VisitTable visits={inside} userName={userName} deptName={deptName} showDate empty="Nadie dentro" />
          </Card>
        )}

        <Card title="Agenda de hoy" padded={false} actions={<Link href="/visits/agenda" className="text-sm font-medium text-[var(--ork-violet)]">Ver agenda completa</Link>}>
          <VisitTable visits={today} userName={userName} deptName={deptName} empty="No hay visitas agendadas para hoy" />
        </Card>
      </>}
    </div>
  );
}
