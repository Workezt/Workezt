import Link from "@/components/plink";
import { requireModule } from "@/lib/core/context";
import { orgPeople } from "@/lib/core/members";
import { areaQueue, centerLoads, stepChoices } from "@/lib/apps/work-areas";
import { WorkStep } from "@/components/work-step";
import { Badge, btn, Card, PageHeader } from "@/components/ui";
import { date, dateTime, num } from "@/lib/ui/format";
import { workOrderStep } from "../actions";

export const metadata = { title: "Cola de trabajo" };

/** 45 min, 2 h, 2,5 h */
const time = (m: number) => (m < 90 ? `${m} min` : `${num(Math.round(m / 6) / 10)} h`);

export default async function Queue({ searchParams }: PageProps<"/manufacturing/queue">) {
  const ctx = await requireModule("manufacturing", "manufacturing.read");
  const { area } = await searchParams;
  const [centers, people] = await Promise.all([ctx.db.workCenter.findMany({ orderBy: { code: "asc" } }), orgPeople(ctx)]);
  const loads = await centerLoads(ctx, centers), ids = new Set(centers.map((c) => c.id));
  const tabs = centers.filter((c) => (!c.parentId || !ids.has(c.parentId)) && (c.active || loads.get(c.id)!.minutes > 0));
  // Sin elegir: el área de la persona; si no, la primera con trabajo
  const current = tabs.find((c) => c.id === area) ?? tabs.find((c) => c.memberIds.includes(ctx.user.id)) ?? tabs.find((c) => loads.get(c.id)!.minutes > 0) ?? tabs[0];
  if (!current) return (
    <>
      <PageHeader title="Cola de trabajo" subtitle="Qué sigue en cada área, listo para iniciar y terminar." />
      <Card><p className="text-sm text-slate-600">Todavía no hay áreas ni centros de trabajo. <Link href="/manufacturing/workcenters" className="font-medium underline">Crea el primero</Link> y asígnalo a las operaciones en Listas de materiales.</p></Card>
    </>
  );
  const [q, choices] = await Promise.all([areaQueue(ctx, current.id), stepChoices(ctx, centers, people)]);
  const names = new Map(people.map((p) => [p.id, p.name])), center = new Map(centers.map((c) => [c.id, c.name])), load = loads.get(current.id)!;
  const canWrite = ctx.can("manufacturing.write");
  const place = (w: { workCenterId: string; machineId: string | null }) => center.get(w.machineId ?? (w.workCenterId !== current.id ? w.workCenterId : ""));
  const item = (w: (typeof q.running)[number], op?: "start" | "finish") => (
    <li key={w.id} className="flex flex-wrap items-center gap-x-6 gap-y-3 px-5 py-4">
      <div className="min-w-0 flex-1 basis-64">
        <p className="text-base font-semibold">{w.name}</p>
        <p className="text-sm"><Link href={`/manufacturing/orders/${w.order.id}`} className="font-mono font-semibold text-[var(--ork-violet)] underline">{w.order.number}</Link> · {num(w.order.quantity)} {w.product?.unit} {w.product?.name}{w.order.origin ? ` · ${w.order.origin}` : ""}</p>
        <p className="mt-0.5 text-xs text-slate-500">{[op === "start" ? `Programada ${date(w.order.scheduledAt)}` : op === "finish" ? `Desde ${dateTime(w.startedAt)}` : `Terminada ${dateTime(w.doneAt)}`, op ? `Previsto ${time(w.expectedMinutes)}` : time(w.realMinutes), place(w), w.operatorId && names.get(w.operatorId)].filter(Boolean).join(" · ")}</p>
        {op === "start" && w.waiting.length > 0 && <p className="mt-0.5 text-xs text-amber-700">Antes falta: {w.waiting.join(", ")}</p>}
      </div>
      {op && canWrite && <WorkStep action={workOrderStep} id={w.id} productionId={w.order.id} op={op} me={ctx.user.id} {...choices(w.workCenterId)} big />}
    </li>
  );
  return (
    <>
      <PageHeader title="Cola de trabajo" subtitle="Qué sigue en cada área, listo para iniciar y terminar." />
      <nav aria-label="Áreas" className="mb-5 flex flex-wrap gap-2">
        {tabs.map((c) => <Link key={c.id} href={`/manufacturing/queue?area=${c.id}`} aria-current={c.id === current.id ? "page" : undefined} className={`${c.id === current.id ? btn.primary : btn.secondary} min-h-11`}>{c.name}{loads.get(c.id)!.saturated ? " · saturado" : ""}</Link>)}
      </nav>
      <p className="mb-5 flex flex-wrap items-center gap-2 text-sm text-slate-600">Pendiente: {num(Math.round(load.minutes / 6) / 10)} h, unos {num(load.days)} días con {current.capacity} {current.capacity === 1 ? "trabajo" : "trabajos"} a la vez y {num(Number(current.hoursPerDay))} h al día.{load.saturated && <Badge tone="rose">Pasa del límite de {current.alertDays} días</Badge>}</p>
      <div className="space-y-6">
        <Card title={`En curso (${q.running.length})`} padded={false}><ul className="divide-y divide-slate-100">{q.running.map((w) => item(w, "finish"))}{!q.running.length && <li className="px-5 py-4 text-sm text-slate-500">Nada en curso.</li>}</ul></Card>
        <Card title={q.total > q.pending.length ? `Siguen (${q.pending.length} de ${q.total})` : `Siguen (${q.total})`} padded={false}><ul className="divide-y divide-slate-100">{q.pending.map((w) => item(w, "start"))}{!q.total && <li className="px-5 py-4 text-sm text-slate-500">No hay operaciones por iniciar en órdenes confirmadas.</li>}</ul></Card>
        {q.done.length > 0 && <Card title="Terminadas hoy" padded={false}><ul className="divide-y divide-slate-100">{q.done.map((w) => item(w))}</ul></Card>}
      </div>
    </>
  );
}
