import { requireModule } from "@/lib/core/context";
import Link from "@/components/plink";
import { availableBoards } from "@/lib/analytics/boards";
import { metricValues } from "@/lib/analytics/metrics";
import { EVENTS, type EventDef } from "@/lib/core/event-catalog";
import { getEntityOrNull } from "@/lib/core/entities";
import { getModule } from "@/lib/modules/registry";
import type { OrgContext } from "@/lib/core/context";
import { ownerScope } from "@/lib/core/scope";
import { getWorkflow } from "@/lib/core/workflow";
import { btn, Card, PageHeader, Stat } from "@/components/ui";
import { money, num } from "@/lib/ui/format";
import { nowMs } from "@/lib/ui/clock";

export const metadata = { title: "Analytics" };

/** Permiso de lectura de lo que cuenta un evento (Talento humano tiene uno por área). */
const READ_BY_ENTITY: Record<string, string> = { time_off: "hr.timeoff.read", hr_ticket: "hr.tickets.read", approval: "approvals.read", custom: "custom.read" };

/** Un hecho se muestra solo si su app está activa y la persona puede leer ese tipo de registro. */
function canSeeEvent(ctx: OrgContext, e: EventDef) {
  if (e.module && !ctx.hasModule(e.module)) return false;
  const def = getEntityOrNull(e.entityType);
  const perm = READ_BY_ENTITY[e.entityType]
    ?? (def && def.module === e.module ? def.readPermission : e.module ? getModule(e.module)?.permissions.find((p) => p.key.endsWith(".read"))?.key : undefined);
  return perm ? ctx.can(perm) : false;
}

export default async function Analytics() {
  const ctx = await requireModule("analytics", "analytics.read");
  const metrics = await metricValues(ctx);

  const since = new Date(nowMs() - 30 * 86_400_000);
  // Cotizaciones de los últimos 30 días, en pesos: las de otra moneda no tienen TRM guardada y se cuentan aparte
  const quoteGroups = ctx.hasModule("sales") && ctx.can("sales.quotes.read")
    ? await ctx.db.quote.groupBy({ by: ["status", "currency"], where: { ...ownerScope(ctx, "sales"), createdAt: { gte: since } }, _sum: { total: true }, _count: true }) : [];
  const byStatus = [...new Set(quoteGroups.map((g) => g.status))].map((status) => {
    const gs = quoteGroups.filter((g) => g.status === status);
    const cop = gs.filter((g) => g.currency === "COP");
    return { status, _count: gs.reduce((s, g) => s + g._count, 0), _sum: { total: cop.reduce((s, g) => s + Number(g._sum.total ?? 0), 0) } };
  });
  const foreignQuotes = quoteGroups.filter((g) => g.currency !== "COP").reduce((s, g) => s + g._count, 0);
  const max = Math.max(1, ...byStatus.map((s) => Number(s._sum.total ?? 0)));
  const states = (await getWorkflow(ctx.db, "quote"))?.states ?? [];
  byStatus.sort((a, b) => states.findIndex((s) => s.key === a.status) - states.findIndex((s) => s.key === b.status));
  // Solo hechos con nombre propio y de apps que este rol puede abrir
  const known = new Map(EVENTS.filter((e) => canSeeEvent(ctx, e)).map((e) => [e.type, e.label]));
  const events = (await ctx.db.domainEvent.groupBy({ by: ["type"], where: { createdAt: { gte: since }, type: { in: [...known.keys()] } }, _count: true, orderBy: { _count: { type: "desc" } }, take: 10 }));
  const boards = availableBoards(ctx);

  return (
    <>
      <PageHeader title="Analytics" subtitle="Los números clave de hoy. Toca uno para ver el detalle." />
      <div className="mb-6 grid grid-cols-2 gap-3 lg:grid-cols-3">
        {metrics.map((m) => <Stat key={m.key} label={m.label} value={m.format === "money" ? money(m.value, ctx.org.currency) : num(m.value)} hint={m.hint} href={m.href} />)}
      </div>
      <div className="grid gap-6 lg:grid-cols-2">
        {byStatus.length > 0 && (
          <Card title="Cotizaciones por estado · últimos 30 días">
            <ul className="space-y-3">
              {byStatus.map((s) => (
                <li key={s.status}>
                  <div className="mb-1 flex justify-between text-sm"><span>{states.find((x) => x.key === s.status)?.label ?? s.status} · {s._count}</span><span className="font-medium">{money(s._sum.total, ctx.org.currency)}</span></div>
                  <div className="h-2 rounded-full bg-slate-100"><div className="h-2 rounded-full bg-[var(--brand)]" style={{ width: `${(Number(s._sum.total ?? 0) / max) * 100}%` }} /></div>
                </li>
              ))}
            </ul>
            {foreignQuotes > 0 && <p className="mt-3 text-xs text-slate-500">{foreignQuotes} {foreignQuotes === 1 ? "cotización" : "cotizaciones"} en otra moneda sin TRM: se cuentan pero no se suman.</p>}
          </Card>
        )}
        <Card title="Actividad de los últimos 30 días">
          <ul className="space-y-1.5 text-sm">
            {events.map((e) => <li key={e.type} className="flex justify-between"><span>{known.get(e.type)}</span><span className="tabular-nums">{num(e._count)}</span></li>)}
            {events.length === 0 && <li className="text-slate-500">Todavía no hay movimientos.</li>}
          </ul>
        </Card>
        {ctx.can("dashboard.read") && boards.length > 0 && (
          <Card title="Ver a fondo por área" className="lg:col-span-2">
            <div className="flex flex-wrap gap-2">{boards.map((b) => <Link key={b.key} href={`/dashboard?board=${b.key}`} className={btn.small}>{b.label}</Link>)}</div>
          </Card>
        )}
      </div>
    </>
  );
}
