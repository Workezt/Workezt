import { requirePermission } from "@/lib/core/context";
import { METRICS } from "@/lib/analytics/metrics";
import type { WidgetTemplate } from "@/lib/templates/industries";
import { btn, Card, PageHeader } from "@/components/ui";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { saveDashboard } from "../actions";

export const metadata = { title: "Dashboards" };

export default async function Dashboards() {
  const ctx = await requirePermission("studio.manage");
  const dash = await ctx.db.dashboard.findFirst({ where: { isDefault: true } });
  const current = (Array.isArray(dash?.widgets) ? (dash.widgets as unknown[]) : []).filter((w): w is WidgetTemplate => !!w && typeof w === "object");
  const options: WidgetTemplate[] = [
    ...METRICS.filter((m) => ctx.hasModule(m.module)).map((m) => ({ type: "kpi" as const, metric: m.key, title: m.label })),
    ...(ctx.hasModule("radar") ? [{ type: "insights" as const, title: "Radar" }] : []),
    { type: "approvals", title: "Aprobaciones pendientes" },
    { type: "tasks", title: "Mis tareas" },
  ];
  const on = (w: WidgetTemplate) => current.some((c) => c.type === w.type && c.metric === w.metric);
  return (
    <>
      <PageHeader title="Personalizar “Mi día”" crumbs={[{ label: "Builder", href: "/studio" }, { label: "Dashboards" }]} subtitle="Elige qué aparece en Tableros → Mi día. Cada persona solo ve lo que su rol permite." />
      <Card className="max-w-xl">
        <ActionForm action={saveDashboard} className="space-y-2">
          {options.map((w) => (
            <label key={`${w.type}:${w.metric ?? ""}`} className="flex items-center gap-3 rounded-lg border border-slate-200 px-3 py-2 text-sm">
              <input type="checkbox" name="widget" value={JSON.stringify(w)} defaultChecked={on(w)} />
              <span className="flex-1">{w.title}</span>
              <span className="text-xs text-slate-400">{w.type === "kpi" ? "Indicador" : "Panel"}</span>
            </label>
          ))}
          <SubmitButton className={`${btn.primary} mt-3`}>Guardar</SubmitButton>
        </ActionForm>
      </Card>
    </>
  );
}
