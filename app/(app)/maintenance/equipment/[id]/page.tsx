import { notFound } from "next/navigation";
import Link from "@/components/plink";
import { requireModule } from "@/lib/core/context";
import { OpsBadge } from "@/components/ops";
import { Badge, btn, Card, PageHeader, Stat, Table, td } from "@/components/ui";
import { date, dateTime, money, num } from "@/lib/ui/format";
import { CRITICALITY, maintenanceCostByEquipment, METER_UNITS } from "@/lib/apps/maintenance";
import { dayKey, todayKey } from "@/lib/apps/ops-shared";
import { EquipmentForm } from "../equipment-form";

export const metadata = { title: "Equipo" };

/** Hoja de vida del equipo: ficha técnica, compra y garantía, indicadores y su historial de órdenes. */
export default async function EquipmentDetail({ params, searchParams }: PageProps<"/maintenance/equipment/[id]">) {
  const ctx = await requireModule("maintenance", "maintenance.read");
  const { id } = await params;
  const editing = (await searchParams).editar === "1" && ctx.can("maintenance.write");
  const e = await ctx.db.equipment.findUnique({ where: { id } });
  if (!e) notFound();
  const [orders, center, mold, supplier] = await Promise.all([
    ctx.db.maintenanceOrder.findMany({ where: { equipmentId: e.id }, orderBy: { reportedAt: "desc" }, take: 200 }),
    e.workCenterId ? ctx.db.workCenter.findUnique({ where: { id: e.workCenterId }, select: { code: true, name: true } }) : null,
    e.moldId ? ctx.db.mold.findUnique({ where: { id: e.moldId }, select: { code: true, name: true } }) : null,
    e.supplierId ? ctx.db.supplier.findUnique({ where: { id: e.supplierId }, select: { id: true, name: true } }) : null,
  ]);

  if (editing) {
    const [centers, molds, suppliers] = await Promise.all([
      ctx.db.workCenter.findMany({ orderBy: { code: "asc" }, select: { id: true, code: true, name: true, active: true } }),
      ctx.db.mold.findMany({ orderBy: { code: "asc" }, select: { id: true, code: true, name: true } }),
      ctx.db.supplier.findMany({ orderBy: { name: "asc" }, select: { id: true, name: true, active: true } }),
    ]);
    return (
      <>
        <PageHeader title={`Editar ${e.code}`} crumbs={[{ label: "Equipos", href: "/maintenance/equipment" }, { label: e.code, href: `/maintenance/equipment/${e.id}` }, { label: "Editar" }]} />
        <EquipmentForm equipment={e} centers={centers} molds={molds} suppliers={suppliers} cancelHref={`/maintenance/equipment/${e.id}`} />
      </>
    );
  }

  const showCost = !ctx.restricted("deny:costs");
  const [cost] = showCost ? await maintenanceCostByEquipment(ctx, { gte: new Date(0), lte: new Date() }).then((list) => list.filter((c) => c.equipmentId === e.id)) : [];
  const failures = orders.filter((o) => o.type === "CORRECTIVE" && o.status !== "CANCELLED");
  const repaired = failures.filter((o) => o.status === "DONE" && o.downtimeMinutes != null);
  const downtime = orders.filter((o) => o.status === "DONE").reduce((s, o) => s + (o.downtimeMinutes ?? 0), 0);
  const mttr = repaired.length ? repaired.reduce((s, o) => s + o.downtimeMinutes!, 0) / repaired.length / 60 : 0;
  const crit = CRITICALITY[e.criticality as keyof typeof CRITICALITY];
  const warrantyActive = e.warrantyEnd && dayKey(e.warrantyEnd) >= todayKey();
  const row = (label: string, value: React.ReactNode) => <div><dt className="text-xs text-slate-500">{label}</dt><dd className="text-sm">{value || "—"}</dd></div>;

  return (
    <>
      <PageHeader title={e.name} crumbs={[{ label: "Equipos", href: "/maintenance/equipment" }, { label: e.code }]}
        subtitle={<span className="flex flex-wrap items-center gap-2"><span className="font-mono text-xs">{e.code}</span><OpsBadge kind="equipmentType" value={e.type} /><OpsBadge kind="equipmentStatus" value={e.status} />{crit && <Badge tone={crit[1]}>Criticidad {crit[0].toLowerCase()}</Badge>}</span>}
        actions={ctx.can("maintenance.write") && <>
          <Link href={`/maintenance/orders/new?equipo=${e.id}`} className={btn.primary}>Nueva orden</Link>
          <Link href={`/maintenance/equipment/${e.id}?editar=1`} className={btn.secondary}>Editar ficha</Link>
        </>} />
      <div className="mb-6 grid grid-cols-2 gap-3 md:grid-cols-4">
        <Stat label="Órdenes" value={orders.length} hint={`${orders.filter((o) => o.status === "PENDING" || o.status === "IN_PROGRESS").length} abiertas`} />
        <Stat label="Fallas" value={failures.length} hint="correctivas reportadas" />
        <Stat label="Tiempo promedio de reparación" value={mttr > 0 ? `${num(Math.round(mttr * 10) / 10)} h` : "—"} hint={`${num(downtime)} min detenido en total`} />
        {showCost && <Stat label="Costo de mantenimiento" value={money(cost?.total ?? 0, ctx.org.currency)} hint={`repuestos ${money(cost?.parts ?? 0, ctx.org.currency)} · cotizaciones ${money(cost?.quotes ?? 0, ctx.org.currency)}`} />}
      </div>
      <div className="mb-6 grid gap-5 lg:grid-cols-3">
        <Card title="Datos técnicos">
          <dl className="grid grid-cols-2 gap-3">
            {row("Marca", e.brand)}{row("Modelo", e.model)}{row("Número de serie", e.serial)}{row("Ubicación", e.location)}
            {row("Máquina / centro", center && `${center.code} · ${center.name}`)}{row("Molde", mold && `${mold.code} · ${mold.name}`)}
          </dl>
        </Card>
        <Card title="Compra y garantía">
          <dl className="grid grid-cols-2 gap-3">
            {row("Proveedor", supplier && (ctx.can("purchasing.read") ? <Link href={`/purchasing/suppliers/${supplier.id}`} className="text-[var(--ork-violet)] underline">{supplier.name}</Link> : supplier.name))}
            {row("Fecha de compra", e.purchaseDate && date(e.purchaseDate))}
            {showCost && row("Costo de compra", e.purchaseCost != null && money(e.purchaseCost, ctx.org.currency))}
            {row("Garantía hasta", e.warrantyEnd && <>{date(e.warrantyEnd)} <span className={warrantyActive ? "text-emerald-700" : "text-rose-700"}>({warrantyActive ? "vigente" : "vencida"})</span></>)}
          </dl>
        </Card>
        <Card title="Uso y notas">
          <dl className="space-y-3">
            {row("Medidor", e.meterUnit ? `${e.meterReading != null ? num(e.meterReading) : "—"} ${METER_UNITS[e.meterUnit as keyof typeof METER_UNITS]?.toLowerCase() ?? e.meterUnit}` : null)}
            {row("Notas y ficha técnica", e.notes && <span className="whitespace-pre-line">{e.notes}</span>)}
          </dl>
        </Card>
      </div>
      <Card title="Historial de órdenes" padded={false}>
        <Table head={["Orden", "Tipo", "Estado", "Programada", "Reportada", "Cerrada", "Tiempo muerto"]} empty={orders.length === 0}>
          {orders.map((o) => (
            <tr key={o.id}>
              <td className={`${td} max-w-80`}><Link href={`/maintenance/orders/${o.id}`} className="font-mono text-xs font-semibold text-[var(--ork-violet)] underline">{o.number}</Link><p className="mt-1 line-clamp-2 text-sm">{o.description}</p></td>
              <td className={td}><OpsBadge kind="maintenanceType" value={o.type} /></td>
              <td className={td}><OpsBadge kind="maintenanceStatus" value={o.status} /></td>
              <td className={td}>{o.scheduledAt ? date(o.scheduledAt) : "—"}</td>
              <td className={td}>{dateTime(o.reportedAt)}</td>
              <td className={td}>{o.completedAt ? dateTime(o.completedAt) : "—"}</td>
              <td className={`${td} tabular-nums`}>{o.downtimeMinutes != null ? `${num(o.downtimeMinutes)} min` : "—"}</td>
            </tr>
          ))}
        </Table>
      </Card>
    </>
  );
}
