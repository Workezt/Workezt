import Link from "@/components/plink";
import { requireModule } from "@/lib/core/context";
import { orgPeople } from "@/lib/core/members";
import { todayKey } from "@/lib/apps/ops-shared";
import { areaCounts, areaQueue, areaRoutes, centerLoads, stepChoices } from "@/lib/apps/work-areas";
import { Badge, Card, PageHeader } from "@/components/ui";
import { num } from "@/lib/ui/format";
import { workOrderStep } from "../actions";
import { AreaStrip, QueueBoard, type Job } from "./board";

export const metadata = { title: "Cola de trabajo" };

const SUB = "Qué sigue en cada área. Arrastra una tarjeta o usa sus botones para iniciar y terminar.";
/** Día programado: una fecha elegida en calendario es medianoche UTC; lo demás, la hora de Colombia */
const dayOf = (d: Date) => new Date(d.getTime() - (d.getTime() % 86_400_000 ? 5 * 3_600_000 : 0)).toISOString().slice(0, 10);
const short = (key: string) => new Date(`${key}T12:00:00Z`).toLocaleDateString("es-CO", { day: "numeric", month: "short", timeZone: "UTC" });
const clock = (d: Date) => d.toLocaleTimeString("es-CO", { hour: "numeric", minute: "2-digit", timeZone: "America/Bogota" });

export default async function Queue({ searchParams }: PageProps<"/manufacturing/queue">) {
  const ctx = await requireModule("manufacturing", "manufacturing.read");
  const { area } = await searchParams;
  const [centers, people] = await Promise.all([ctx.db.workCenter.findMany({ orderBy: { code: "asc" } }), orgPeople(ctx)]);
  const [loads, { rank }] = await Promise.all([centerLoads(ctx, centers), areaRoutes(ctx, centers)]), ids = new Set(centers.map((c) => c.id));
  const tabs = centers.filter((c) => (!c.parentId || !ids.has(c.parentId)) && (c.active || loads.get(c.id)!.minutes > 0))
    .sort((a, b) => (rank.get(a.id) ?? 2) - (rank.get(b.id) ?? 2)); // en el orden de fabricación; las que no están en una ruta, al final
  // Sin elegir: el área de la persona; si no, la primera con trabajo
  const current = tabs.find((c) => c.id === area) ?? tabs.find((c) => c.memberIds.includes(ctx.user.id)) ?? tabs.find((c) => loads.get(c.id)!.minutes > 0) ?? tabs[0];
  if (!current) return (
    <>
      <PageHeader title="Cola de trabajo" subtitle={SUB} />
      <Card><p className="text-sm text-slate-600">Todavía no hay áreas ni centros de trabajo. <Link href="/manufacturing/workcenters" className="font-medium underline">Crea el primero</Link> y asígnalo a las operaciones en Listas de materiales.</p></Card>
    </>
  );
  const [q, choices, counts] = await Promise.all([areaQueue(ctx, current.id), stepChoices(ctx, centers, people), areaCounts(ctx, centers)]);
  const names = new Map(people.map((p) => [p.id, p.name])), center = new Map(centers.map((c) => [c.id, c.name])), load = loads.get(current.id)!, today = todayKey();
  // Quien abre la pantalla sale elegido solo si es del área: si no, el trabajo quedaría a nombre de quien no lo hizo
  const members = people.filter((p) => p.active && current.memberIds.includes(p.id)), suggest = members.some((p) => p.id === ctx.user.id) ? ctx.user.id : members.length === 1 ? members[0].id : "";
  const job = (w: (typeof q.running)[number]): Job => {
    const day = dayOf(w.order.scheduledAt), c = choices(w.workCenterId);
    return {
      id: w.id, name: w.name, orderId: w.order.id, order: w.order.number, what: `${num(w.order.quantity)} ${w.product?.unit ?? ""} ${w.product?.name ?? ""}`.replace(/\s+/g, " ").trim(), client: w.order.origin,
      expected: w.expectedMinutes, real: w.realMinutes, who: (w.operatorId && names.get(w.operatorId)) || null, place: center.get(w.machineId ?? (w.workCenterId !== current.id ? w.workCenterId : "")) ?? null,
      due: day === today ? "Hoy" : short(day), late: day < today, waiting: w.waiting, startedAt: w.startedAt?.getTime() ?? null, ended: w.doneAt ? clock(w.doneAt) : null, machines: c.machines, team: c.operators, suggest,
    };
  };
  // eslint-disable-next-line react-hooks/purity -- componente de servidor: se calcula una vez por visita
  const now = Date.now();
  return (
    <>
      <PageHeader title="Cola de trabajo" subtitle={SUB} />
      <AreaStrip current={current.id} areas={tabs.map((c) => ({ id: c.id, name: c.name, minutes: loads.get(c.id)!.minutes, capacity: c.capacity, hoursPerDay: Number(c.hoursPerDay) || 8, alertDays: c.alertDays, ...counts(c.id) }))} />
      <p className="mb-4 flex flex-wrap items-center gap-2 text-sm text-slate-600"><b className="text-slate-900">{current.name}</b> Pendiente: {num(Math.round(load.minutes / 6) / 10)} h, unos {num(load.days)} {load.days === 1 ? "día" : "días"} con {current.capacity} {current.capacity === 1 ? "trabajo" : "trabajos"} a la vez y {num(Number(current.hoursPerDay))} h al día.{load.saturated && <Badge tone="rose">Pasa del límite de {current.alertDays} {current.alertDays === 1 ? "día" : "días"}</Badge>}</p>
      <QueueBoard key={current.id} next={q.pending.map(job)} run={q.running.map(job)} done={q.done.map(job)} total={q.total} canWrite={ctx.can("manufacturing.write")} now={now} action={workOrderStep} />
    </>
  );
}
