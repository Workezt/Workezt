import { requireModule } from "@/lib/core/context";
import Link from "@/components/plink";
import { availableBoards } from "@/lib/analytics/boards";
import { metricValues } from "@/lib/analytics/metrics";
import { EVENTS } from "@/lib/core/event-catalog";
import { ownerScope } from "@/lib/core/scope";
import { getWorkflow } from "@/lib/core/workflow";
import { btn, Card, PageHeader, Stat } from "@/components/ui";
import { money, num } from "@/lib/ui/format";
import { nowMs } from "@/lib/ui/clock";

export const metadata = { title: "Analytics" };

export default async function Analytics() {
  const ctx = await requireModule("analytics", "analytics.read");
  const metrics = await metricValues(ctx);

  const since = new Date(nowMs() - 30 * 86_400_000);
  const byStatus = ctx.hasModule("sales") && ctx.can("sales.quotes.read")
    ? await ctx.db.quote.groupBy({ by: ["status"], where: ownerScope(ctx, "sales"), _sum: { total: true }, _count: true }) : [];
  const max = Math.max(1, ...byStatus.map((s) => Number(s._sum.total ?? 0)));
  const states = (await getWorkflow(ctx.db, "quote"))?.states ?? [];
  byStatus.sort((a, b) => states.findIndex((s) => s.key === a.status) - states.findIndex((s) => s.key === b.status));
  // Solo hechos con nombre propio y de apps que este rol puede abrir
  const known = new Map(EVENTS.filter((e) => !e.module || ctx.hasModule(e.module)).map((e) => [e.type, e.label]));
  const events = (await ctx.db.domainEvent.groupBy({ by: ["type"], where: { createdAt: { gte: since }, type: { in: [...known.keys()] } }, _count: true, orderBy: { _count: { type: "desc" } }, take: 10 }));
  const boards = availableBoards(ctx);

  return (
    <>
      <PageHeader title="Analytics" subtitle="Los números clave de hoy. Toca uno para ver el detalle." />
      <div className="mb-6 grid grid-cols-2 gap-3 lg:grid-cols-3">
        {metrics.map((m) => <Stat key={m.key} label={m.label} value={m.format === "money" ? money(m.value, ctx.org.currency) : num(m.value)} href={m.href} />)}
      </div>
      <div className="grid gap-6 lg:grid-cols-2">
        {byStatus.length > 0 && (
          <Card title="Cotizaciones por estado">
            <ul className="space-y-3">
              {byStatus.map((s) => (
                <li key={s.status}>
                  <div className="mb-1 flex justify-between text-sm"><span>{states.find((x) => x.key === s.status)?.label ?? s.status} · {s._count}</span><span className="font-medium">{money(s._sum.total, ctx.org.currency)}</span></div>
                  <div className="h-2 rounded-full bg-slate-100"><div className="h-2 rounded-full bg-[var(--brand)]" style={{ width: `${(Number(s._sum.total ?? 0) / max) * 100}%` }} /></div>
                </li>
              ))}
            </ul>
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
