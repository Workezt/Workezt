import Link from "@/components/plink";
import { requireModule } from "@/lib/core/context";
import { orgPeople } from "@/lib/core/members";
import { maintenanceCostByEquipment, maintenanceKpis } from "@/lib/apps/maintenance";
import { dayKey, LABELS, rangeFrom, todayKey } from "@/lib/apps/ops-shared";
import { OpsBadge, opsOptions } from "@/components/ops";
import { btn, Card, Field, input, PageHeader, Stat, Table, td } from "@/components/ui";
import { date, dateTime, money, num } from "@/lib/ui/format";

export const metadata = { title: "Mantenimiento" };

export default async function MaintenanceOrders({ searchParams }: PageProps<"/maintenance">) {
  const ctx = await requireModule("maintenance", "maintenance.read");
  const sp = await searchParams;
  const param = (key: string) => typeof sp[key] === "string" ? sp[key].trim() : "";
  // Momentos reales (reporte, cierre): días de Bogotá, no UTC
  const { from, to, instants: where } = rangeFrom(sp);
  const status = param("status");
  const priority = Object.hasOwn(LABELS.priority, param("priority")) ? param("priority") : "";
  const type = Object.hasOwn(LABELS.maintenanceType, param("type")) ? param("type") : "";
  const q = param("q").slice(0, 120);
  const assignee = param("assignee");
  const equipmentId = param("equipment");
  const open = { in: ["PENDING", "IN_PROGRESS"] };
  const statusFilter = status === "open" ? { status: open }
    : status === "history" ? {}
    : Object.hasOwn(LABELS.maintenanceStatus, status) ? { status }
    : { OR: [{ status: open }, { reportedAt: where }] };
  const match = { contains: q, mode: "insensitive" as const };
  const filters = {
    ...statusFilter,
    ...(priority && { priority }),
    ...(type && { type }),
    ...(equipmentId && { equipmentId }),
    ...(assignee && { assignedToId: assignee === "unassigned" ? null : assignee }),
    ...(q && { AND: [{ OR: [
      { number: match }, { description: match },
      { equipment: { OR: [{ name: match }, { code: match }] } },
    ] }] }),
  };
  const showCost = !ctx.restricted("deny:costs");
  const [orders, total, people, equipment, kpis, costs] = await Promise.all([
    ctx.db.maintenanceOrder.findMany({
      where: filters, include: { equipment: true },
      orderBy: [{ reportedAt: "desc" }, { id: "asc" }], take: 300,
    }),
    ctx.db.maintenanceOrder.count({ where: filters }),
    orgPeople(ctx),
    ctx.db.equipment.findMany({ select: { id: true, name: true, code: true }, orderBy: { name: "asc" } }),
    maintenanceKpis(ctx, where),
    showCost ? maintenanceCostByEquipment(ctx, where) : Promise.resolve([]),
  ]);
  const hours = (h: number) => h > 0 ? `${num(h)} h` : "—";
  const href = (changes: Record<string, string>) => {
    const params = new URLSearchParams({ from, to, status, q, priority, type, assignee, equipment: equipmentId, ...changes });
    for (const [key, value] of Array.from(params)) if (!value) params.delete(key);
    return `/maintenance?${params}`;
  };
  const who = new Map(people.map((p) => [p.id, p.name]));
  const rank: Record<string, number> = { IN_PROGRESS: 0, PENDING: 1, DONE: 2, CANCELLED: 3 };
  const prio: Record<string, number> = { URGENT: 0, HIGH: 1, MEDIUM: 2, LOW: 3 };
  orders.sort((a, b) => rank[a.status] - rank[b.status] || prio[a.priority] - prio[b.priority] || (a.scheduledAt?.getTime() ?? 0) - (b.scheduledAt?.getTime() ?? 0) || b.reportedAt.getTime() - a.reportedAt.getTime());

  return (
    <>
      <PageHeader title="Órdenes de mantenimiento" subtitle="Prioriza intervenciones y consulta el historial de tus equipos."
        actions={ctx.can("maintenance.write") && <Link href="/maintenance/orders/new" className={btn.primary}>Nueva orden</Link>} />
      <div className="mb-6 grid grid-cols-2 gap-3 md:grid-cols-4 xl:grid-cols-7">
        <Stat label="Abiertas" value={kpis.ordenesAbiertas} href={href({ status: "open", q: "", priority: "", type: "", assignee: "", equipment: "" })} />
        <Stat label="Preventivas" value={kpis.preventivas} hint="en el periodo" />
        <Stat label="Correctivas" value={kpis.correctivas} hint="en el periodo" />
        <Stat label="Completadas" value={kpis.completadas} hint="cerradas en el periodo" />
        <Stat label="Tiempo muerto" value={`${num(kpis.tiempoMuertoMin)} min`} hint="en órdenes cerradas" />
        <Stat label="Equipos detenidos" value={kpis.equiposFueraServicio} href="/maintenance/equipment" />
        <Stat label="Repuestos bajo mínimo" value={kpis.itemsBajoMinimo} href="/maintenance/parts" />
      </div>
      <div className="mb-6 grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-5">
        <Stat label="Disponibilidad" value={`${num(kpis.disponibilidadPct)} %`} hint="tiempo que los equipos estuvieron operando" />
        <Stat label="Tiempo promedio de reparación" value={hours(kpis.mttrHoras)} hint="desde que se reporta la falla hasta cerrarla" />
        <Stat label="Tiempo promedio entre fallas" value={hours(kpis.mtbfHoras)} hint="por equipo, fallas del periodo" />
        <Stat label="Preventivos a tiempo" value={kpis.preventivosProgramados ? `${num(kpis.cumplimientoPreventivoPct)} %` : "—"} hint={kpis.preventivosProgramados ? `de ${kpis.preventivosProgramados} programados que ya vencían` : "no hubo programados"} />
        {showCost && <Stat label="Costo de mantenimiento" value={money(kpis.costoMantenimiento, ctx.org.currency)} hint={costs.length ? `promedio ${money(kpis.costoPorEquipo, ctx.org.currency)} por equipo` : "repuestos y cotizaciones aprobadas"} />}
      </div>
      {showCost && costs.length > 0 && (
        <div className="mb-6">
          <Card title="Costo por equipo en el periodo" padded={false}>
            <Table head={["Equipo", "Repuestos", "Cotizaciones aprobadas", "Total"]}>
              {costs.slice(0, 10).map((c) => (
                <tr key={c.equipmentId}>
                  <td className={td}><Link href={`/maintenance/equipment/${c.equipmentId}`} className="text-[var(--ork-violet)] underline">{c.name}</Link><p className="font-mono text-xs text-slate-400">{c.code}</p></td>
                  <td className={`${td} tabular-nums`}>{money(c.parts, ctx.org.currency)}</td>
                  <td className={`${td} tabular-nums`}>{money(c.quotes, ctx.org.currency)}</td>
                  <td className={`${td} font-medium tabular-nums`}>{money(c.total, ctx.org.currency)}</td>
                </tr>
              ))}
            </Table>
          </Card>
        </div>
      )}
      <div className="mb-5">
        <Card title="Filtros de órdenes">
          <nav aria-label="Estado de las órdenes" className="mb-4 flex flex-wrap gap-2">
            {[["", "Abiertas + periodo"], ["open", "Abiertas"], ["PENDING", "Pendientes"], ["IN_PROGRESS", "En ejecución"], ["DONE", "Completadas"], ["CANCELLED", "Canceladas"], ["history", "Historial completo"]].map(([key, label]) => (
              <Link key={key} href={href({ status: key })} aria-current={status === key ? "page" : undefined}
                className={status === key ? btn.primary : btn.small}>{label}</Link>
            ))}
          </nav>
          <form key={href({})} className="grid items-end gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <input type="hidden" name="status" value={status} />
            <Field label="Buscar orden"><input name="q" type="search" maxLength={120} defaultValue={q} placeholder="Número, descripción o equipo" className={input} /></Field>
            <Field label="Equipo"><select name="equipment" defaultValue={equipmentId} className={input}>
              <option value="">Todos</option>
              {equipment.map((item) => <option key={item.id} value={item.id}>{item.code} · {item.name}</option>)}
            </select></Field>
            <Field label="Responsable"><select name="assignee" defaultValue={assignee} className={input}>
              <option value="">Todos</option><option value="unassigned">Sin asignar</option>
              {people.map((person) => <option key={person.id} value={person.id}>{person.name}</option>)}
            </select></Field>
            <Field label="Prioridad"><select name="priority" defaultValue={priority} className={input}>
              <option value="">Todas</option>{opsOptions("priority")}
            </select></Field>
            <Field label="Tipo"><select name="type" defaultValue={type} className={input}>
              <option value="">Todos</option>{opsOptions("maintenanceType")}
            </select></Field>
            <Field label="Desde"><input type="date" name="from" defaultValue={from} className={input} /></Field>
            <Field label="Hasta"><input type="date" name="to" defaultValue={to} className={input} /></Field>
            <div className="flex flex-wrap items-center gap-2">
              <button className={btn.primary}>Aplicar filtros</button>
              <Link href="/maintenance" className={btn.small}>Limpiar</Link>
            </div>
          </form>
          <p className="mt-3 text-xs text-slate-500">El periodo afecta los indicadores y las órdenes cerradas de la vista «Abiertas + periodo».</p>
        </Card>
      </div>
      <Card title="Órdenes de trabajo" actions={
        <p className="text-xs text-slate-600">{total > orders.length ? `${orders.length} de ${total} (las más recientes)` : `${total} resultados`}</p>
      } padded={false}>
        <Table head={["Orden", "Equipo", "Tipo", "Prioridad", "Estado", "Programada", "Reportada", "Asignada a"]}>
          {orders.map((o) => (
            <tr key={o.id} className="hover:bg-[var(--ork-lavender)]/10">
              <td className={`${td} min-w-52 max-w-80`}><Link href={`/maintenance/orders/${o.id}`} className="font-mono text-xs font-semibold text-[var(--ork-violet)] underline">{o.number}</Link><p className="mt-1 line-clamp-2 break-words text-sm">{o.description}</p></td>
              <td className={td}>{o.equipment.name}<p className="font-mono text-xs text-slate-400">{o.equipment.code}</p></td>
              <td className={td}><OpsBadge kind="maintenanceType" value={o.type} /></td>
              <td className={td}><OpsBadge kind="priority" value={o.priority} /></td>
              <td className={td}><OpsBadge kind="maintenanceStatus" value={o.status} /></td>
              <td className={`${td} whitespace-nowrap`}>{o.scheduledAt ? <>{date(o.scheduledAt)}{o.status === "PENDING" && dayKey(o.scheduledAt) < todayKey() && <p className="text-xs font-semibold text-rose-700">Vencida</p>}</> : "—"}</td>
              <td className={td}>{dateTime(o.reportedAt)}<p className="text-xs text-slate-400">{who.get(o.reportedById) ?? ""}</p></td>
              <td className={td}>{o.assignedToId ? who.get(o.assignedToId) ?? "Responsable no disponible" : "Sin asignar"}</td>
            </tr>
          ))}
        </Table>
        {orders.length === 0 && <p className="px-4 py-10 text-center text-sm text-slate-600">No hay órdenes que coincidan con los filtros.</p>}
      </Card>
    </>
  );
}
