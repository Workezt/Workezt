import Link from "@/components/plink";
import type { OrgContext } from "@/lib/core/context";
import type { WidgetTemplate } from "@/lib/templates/industries";
import { metricValues } from "@/lib/analytics/metrics";
import { getEntityOrNull } from "@/lib/core/entities";
import { visiblePendingApprovals } from "@/lib/analytics/approvals";
import { visibleReason } from "@/lib/core/approvals";
import { refreshRadarInBackground } from "@/lib/radar/engine";
import { visibleInsightWhere } from "@/lib/radar/visibility";
import { Badge, Card, SEVERITY_LABEL, SEVERITY_TONE, Stat } from "@/components/ui";
import { ago, date, money, num } from "@/lib/ui/format";

const ORDER = ["CRITICAL", "HIGH", "MEDIUM", "LOW"];

/** Tablero "Mi día": los indicadores y paneles elegidos en Builder → Dashboards, según el rol de cada quien. */
export async function Overview({ ctx }: { ctx: OrgContext }) {
  // El tablero del rol (roleKeys) manda; si no hay, el predeterminado general
  const dash = (await ctx.db.dashboard.findFirst({ where: { roleKeys: { has: ctx.role.key } }, orderBy: { isDefault: "desc" } }))
    ?? (await ctx.db.dashboard.findFirst({ where: { isDefault: true, roleKeys: { isEmpty: true } } }))
    ?? (await ctx.db.dashboard.findFirst({ where: { isDefault: true } }));
  // Un widget guardado a mano o de una versión vieja (sin tipo, nulo, texto) se ignora en vez de tumbar la página
  const widgets = Array.isArray(dash?.widgets) ? (dash.widgets as unknown[]).filter((w): w is WidgetTemplate => !!w && typeof w === "object" && typeof (w as { type?: unknown }).type === "string") : null;
  const has = (type: WidgetTemplate["type"]) => !widgets || widgets.some((w) => w.type === type);
  const showInsights = has("insights") && ctx.hasModule("radar") && ctx.can("radar.read");
  const showApprovals = has("approvals") && ctx.can("approvals.read");
  const showTasks = has("tasks") && ctx.can("tasks.read");
  const kpiKeys = (widgets ?? []).flatMap((w) => (w.type === "kpi" && typeof w.metric === "string" ? [w.metric] : []));
  // Sin tablero guardado, o si ninguno de sus indicadores es para esta persona: los que puede leer (ventas para ventas, operación para operación)
  const loadMetrics = async () => {
    const chosen = widgets ? await metricValues(ctx, kpiKeys) : [];
    return chosen.length || (widgets && !kpiKeys.length) ? chosen : (await metricValues(ctx)).slice(0, 6);
  };
  const [metrics, radar, bySeverity, approvalList, tasks, roles] = await Promise.all([
    loadMetrics(),
    // No hace esperar: muestra lo último y revisa después de responder
    showInsights ? refreshRadarInBackground(ctx) : null,
    showInsights ? visibleInsightWhere(ctx).then((visible) => Promise.all(ORDER.map((severity) => ctx.db.insight.findMany({ where: { ...visible, status: "OPEN", severity }, orderBy: { detectedAt: "desc" }, take: 8 })))) : [],
    // Igual que la bandeja y el chip de Inicio: solo documentos que la persona puede abrir (en ventas con «solo lo suyo», los suyos)
    showApprovals ? visiblePendingApprovals(ctx) : [],
    showTasks ? ctx.db.task.findMany({ where: { assigneeId: ctx.user.id, status: "OPEN" }, orderBy: { dueDate: "asc" }, take: 8 }) : [],
    showApprovals ? ctx.db.role.findMany({ select: { key: true, name: true } }) : [],
  ]);
  const insights = bySeverity.flat().slice(0, 8);
  const approvals = approvalList.slice(0, 6);
  const today = new Date(`${new Date().toLocaleDateString("en-CA", { timeZone: "America/Bogota" })}T00:00:00.000Z`);
  return (
    <div className="space-y-6">
      {metrics.length > 0 && (
        <div className="grid grid-cols-2 gap-3 xl:grid-cols-3">
          {metrics.map((m) => <Stat key={m.key} label={m.label} value={m.format === "money" ? money(m.value, ctx.org.currency) : num(m.value)} hint={m.hint} href={m.href} />)}
        </div>
      )}
      <div className="grid gap-6 xl:grid-cols-3">
        {showInsights && (
          <Card title="Radar · lo que requiere atención" className={showApprovals || showTasks ? "xl:col-span-2" : "xl:col-span-3"} padded={false} actions={<span className="flex items-center gap-3">{radar?.refreshing && <span className="text-xs text-slate-500">Revisando…</span>}<Link href="/radar" className="text-xs text-slate-500 hover:text-slate-900">Ver todo</Link></span>}>
            {insights.length === 0 ? <p className="p-5 text-sm text-slate-500">Todo en orden: no hay alertas abiertas.</p> : (
              <ul className="divide-y divide-slate-100">
                {insights.map((i) => {
                  const e = i.entityType && i.entityId ? getEntityOrNull(i.entityType) : null;
                  return (
                    <li key={i.id} className="flex flex-wrap gap-x-3 gap-y-1 px-5 py-3 sm:flex-nowrap">
                      <span><Badge tone={SEVERITY_TONE[i.severity]}>{SEVERITY_LABEL[i.severity]}</Badge></span>
                      <div className="min-w-0 flex-1 basis-48">
                        <p className="text-sm font-medium text-slate-800">{e ? <Link href={e.path(i.entityId!)} className="hover:underline">{i.title}</Link> : i.title}</p>
                        {i.recommendedAction && <p className="text-xs text-slate-500">→ {i.recommendedAction}</p>}
                      </div>
                      <span className="whitespace-nowrap text-xs text-slate-500">{ago(i.detectedAt)}</span>
                    </li>
                  );
                })}
              </ul>
            )}
          </Card>
        )}
        {(showApprovals || showTasks) && (
          <div className="space-y-6">
            {showApprovals && (
              <Card title="Aprobaciones pendientes" padded={false} actions={<Link href="/approvals" className="text-xs text-slate-500 hover:text-slate-900">Abrir</Link>}>
                {approvals.length === 0 ? <p className="p-5 text-sm text-slate-500">Nada pendiente.</p> : (
                  <ul className="divide-y divide-slate-100">{approvals.map((a) => <li key={a.id} className="px-5 py-3 text-sm"><Link href="/approvals" className="hover:underline">{visibleReason(ctx, a, a.reason)}</Link><p className="text-xs text-slate-500">{roles.find((r) => r.key === a.requiredRoleKey)?.name ?? a.requiredRoleKey} · {ago(a.createdAt)}</p></li>)}</ul>
                )}
              </Card>
            )}
            {showTasks && (
              <Card title="Mis tareas" padded={false} actions={<Link href="/tasks" className="text-xs text-slate-500 hover:text-slate-900">Todas</Link>}>
                {tasks.length === 0 ? <p className="p-5 text-sm text-slate-500">Sin tareas abiertas.</p> : (
                  <ul className="divide-y divide-slate-100">{tasks.map((t) => <li key={t.id} className="px-5 py-3 text-sm"><p>{t.title}</p><p className={`text-xs ${t.dueDate && t.dueDate < today ? "font-medium text-rose-700" : "text-slate-500"}`}>{t.dueDate ? `${t.dueDate < today ? "Venció" : "Vence"} ${date(t.dueDate)}` : "Sin fecha"}</p></li>)}</ul>
                )}
              </Card>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
