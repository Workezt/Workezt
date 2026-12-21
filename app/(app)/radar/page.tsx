import Link from "@/components/plink";
import { revalidatePath } from "next/cache";
import { requireModule, actionContext } from "@/lib/core/context";
import { closedStatus, CLOSED, DETECTORS, refreshRadarInBackground, runRadar } from "@/lib/radar/engine";
import { RowAction } from "@/components/row-action";
import { ActionForm, SubmitButton, type ActionResult } from "@/components/action-form";
import { safeAction } from "@/lib/ui/action";
import { visibleInsightWhere } from "@/lib/radar/visibility";
import { changeInsightStatus } from "@/lib/radar/status";
import { getEntityOrNull } from "@/lib/core/entities";
import { orgUsers } from "@/lib/core/members";
import { Badge, btn, Card, PageHeader, SEVERITY_LABEL, SEVERITY_TONE, Stat } from "@/components/ui";
import { ago } from "@/lib/ui/format";

export const metadata = { title: "Radar" };

const STATUS: Record<string, string> = { OPEN: "Abierta", ACKNOWLEDGED: "En gestión", RESOLVED: "Resuelta", DISMISSED: "Descartada" };
const KIND: Record<string, string> = { RISK: "Riesgo", OPPORTUNITY: "Oportunidad", EXCEPTION: "Excepción", DELAY: "Retraso", ANOMALY: "Anomalía", PENDING_ACTION: "Acción pendiente" };

async function scan(): Promise<ActionResult> {
  "use server";
  return safeAction(async () => {
    // Revisar todo es una acción de gestión: la puede pedir quien gestiona las alertas
    const ctx = await actionContext("radar.manage", "radar");
    await runRadar(ctx);
    revalidatePath("/radar");
    return { ok: "Revisión completa" };
  });
}

async function setStatus(_: ActionResult, form: FormData): Promise<ActionResult> {
  "use server";
  return safeAction(async () => {
    const ctx = await actionContext("radar.manage", "radar");
    const error = await changeInsightStatus(ctx, String(form.get("id")), String(form.get("op")));
    revalidatePath("/radar");
    if (error) return { error };
  });
}

export default async function Radar({ searchParams }: PageProps<"/radar">) {
  const ctx = await requireModule("radar", "radar.read");
  const { status = "OPEN" } = await searchParams;
  const st = typeof status === "string" && ["OPEN", "ACKNOWLEDGED", "CLOSED", "ALL"].includes(status) ? status : "OPEN";
  // Se muestra ya lo último que se encontró; si hoy no se ha revisado, la revisión corre después de responder
  const [{ last, refreshing }, visible] = await Promise.all([refreshRadarInBackground(ctx), visibleInsightWhere(ctx)]);
  const scanText = refreshing ? (last ? `Revisando ahora (la anterior fue ${ago(last)}): recarga en un momento para ver lo nuevo.` : "Haciendo la primera revisión: recarga en un momento.") : `Última revisión ${ago(last!)}.`;
  const [insights, counts, users] = await Promise.all([
    ctx.db.insight.findMany({ where: { ...visible, status: st === "ALL" ? undefined : st === "CLOSED" ? { in: CLOSED } : st }, orderBy: { detectedAt: "desc" }, take: 500 }),
    ctx.db.insight.groupBy({ by: ["severity"], where: { ...visible, status: { notIn: CLOSED } }, _count: true }),
    orgUsers(ctx),
  ]);
  const order: Record<string, number> = { CRITICAL: 0, HIGH: 1, MEDIUM: 2, LOW: 3 };
  insights.sort((a, b) => order[a.severity] - order[b.severity]);
  const c = (s: string) => counts.find((x) => x.severity === s)?._count ?? 0;
  const userMap = new Map(users.map((u) => [u.id, u.name]));
  const active = DETECTORS.filter((d) => ctx.hasModule(d.module));

  return (
    <>
      <PageHeader title="Workezt Radar" subtitle={`Workezt revisa todos los días: ${active.map((d) => d.label.toLowerCase()).join(", ")}. ${scanText}`}
        actions={ctx.can("radar.manage") ? <ActionForm action={scan}><SubmitButton className={btn.primary} pendingText="Revisando…">Revisar ahora</SubmitButton></ActionForm> : undefined} />
      <div className="mb-6 grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat label="Críticas" value={c("CRITICAL")} /><Stat label="Altas" value={c("HIGH")} /><Stat label="Medias" value={c("MEDIUM")} /><Stat label="Bajas" value={c("LOW")} />
      </div>
      <div className="mb-4 flex flex-wrap gap-1.5">
        {[["OPEN", "Abiertas"], ["ACKNOWLEDGED", "En gestión"], ["CLOSED", "Cerradas"], ["ALL", "Todas"]].map(([k, l]) => (
          <Link key={k} href={`/radar?status=${k}`} className={`${btn.small} ${st === k ? "!bg-[var(--ork-purple)] !text-white" : ""}`}>{l}</Link>
        ))}
      </div>
      <div className="space-y-3">
        {insights.slice(0, 100).map((i) => (
          <Card key={i.id}>
            <div className="flex flex-wrap items-start gap-3">
              <Badge tone={SEVERITY_TONE[i.severity]}>{SEVERITY_LABEL[i.severity]}</Badge>
              <Badge>{KIND[i.kind] ?? i.kind}</Badge>
              <div className="min-w-0 flex-1">
                <p className="font-medium text-slate-900">
                  {i.entityType && i.entityId && getEntityOrNull(i.entityType) ? <Link className="hover:underline" href={getEntityOrNull(i.entityType)!.path(i.entityId)}>{i.title}</Link> : i.title}
                </p>
                {i.detail && <p className="text-sm text-slate-500">{i.detail}</p>}
                <p className="mt-2 text-sm"><span className="font-medium text-[var(--brand)]">Acción recomendada:</span> {i.recommendedAction || "Revisar"}</p>
                <p className="mt-1 text-xs text-slate-400">Responsable: {i.responsibleUserId ? userMap.get(i.responsibleUserId) ?? "—" : "Sin asignar"} · {ago(i.detectedAt)}{st !== "OPEN" && ` · ${STATUS[i.status] ?? i.status}`}</p>
              </div>
              {ctx.can("radar.manage") && (
                <div className="flex gap-1">
                  {i.status === "OPEN" && <RowAction action={setStatus} fields={{ id: i.id, op: "manage" }} label="Gestionar" />}
                  {!CLOSED.includes(i.status) && <RowAction action={setStatus} fields={{ id: i.id, op: "close" }} label={closedStatus(i.detectorKey) === "DISMISSED" ? "Descartar" : "Resolver"} />}
                  {i.status === "DISMISSED" && <RowAction action={setStatus} fields={{ id: i.id, op: "reopen" }} label="Volver a avisar" />}
                </div>
              )}
            </div>
          </Card>
        ))}
        {insights.length === 0 && <p className="py-10 text-center text-sm text-slate-400">{st === "OPEN" ? "Todo en orden: no hay alertas abiertas." : "No hay alertas en este filtro."}</p>}
        {insights.length > 100 && <p className="text-center text-sm text-slate-500">Se muestran las 100 más graves.</p>}
      </div>
    </>
  );
}
