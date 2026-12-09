import { requireModule } from "@/lib/core/context";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { OpsBadge, opsOptions } from "@/components/ops";
import { btn, Card, Field, input, PageHeader, Table, td } from "@/components/ui";
import { date } from "@/lib/ui/format";
import Link from "@/components/plink";
import { equipmentStatus, saveEquipment } from "../actions";

export const metadata = { title: "Equipos" };

export default async function Equipment({ searchParams }: PageProps<"/maintenance/equipment">) {
  const { editar } = await searchParams;
  const ctx = await requireModule("maintenance", "maintenance.read");
  const [equipment, centers, molds, orders] = await Promise.all([
    ctx.db.equipment.findMany({ orderBy: [{ status: "asc" }, { name: "asc" }] }),
    ctx.db.workCenter.findMany({ orderBy: { code: "asc" } }),
    ctx.db.mold.findMany({ orderBy: { code: "asc" } }),
    ctx.db.maintenanceOrder.findMany({ select: { equipmentId: true, status: true, completedAt: true } }),
  ]);
  const ordersByEquipment = new Map<string, { total: number; open: number; last: Date | null }>();
  for (const order of orders) {
    const summary = ordersByEquipment.get(order.equipmentId) ?? { total: 0, open: 0, last: null };
    summary.total++;
    if (order.status === "PENDING" || order.status === "IN_PROGRESS") summary.open++;
    if (order.completedAt && (!summary.last || order.completedAt > summary.last)) summary.last = order.completedAt;
    ordersByEquipment.set(order.equipmentId, summary);
  }
  const wc = new Map(centers.map((c) => [c.id, c]));
  const mold = new Map(molds.map((m) => [m.id, m]));
  const canWrite = ctx.can("maintenance.write");
  const edit = canWrite ? equipment.find((e) => e.id === editar) : undefined;
  return (
    <>
      <PageHeader title="Equipos" subtitle="Máquinas, moldes, herramientas e infraestructura con su historial de mantenimiento." />
      <div className="grid gap-6 lg:grid-cols-3">
        <Card padded={false} className="lg:col-span-2">
          <Table head={["Código", "Equipo", "Tipo", "Vinculado a", "Órdenes", "Último cierre", "Estado"]} empty={equipment.length === 0}>
            {equipment.map((e) => {
              const summary = ordersByEquipment.get(e.id);
              const history = `/maintenance?equipment=${encodeURIComponent(e.id)}`;
              return (
                <tr key={e.id}>
                  <td className={`${td} font-mono text-xs`}>{e.code}</td>
                  <td className={td}>{e.name}{e.location && <p className="text-xs text-slate-400">{e.location}</p>}{canWrite && <Link href={`/maintenance/equipment?editar=${e.id}`} className="text-xs text-[var(--ork-violet)] underline">Editar</Link>}</td>
                  <td className={td}><OpsBadge kind="equipmentType" value={e.type} /></td>
                  <td className={td}>{e.workCenterId ? wc.get(e.workCenterId)?.name : e.moldId ? `Molde ${mold.get(e.moldId)?.code ?? ""}` : "—"}</td>
                  <td className={`${td} whitespace-nowrap`}>
                    <Link href={`${history}&status=history`} className="text-[var(--ork-violet)] underline">{summary?.total ?? 0} en historial</Link>
                    {!!summary?.open && <Link href={`${history}&status=open`} className="block text-xs text-[var(--ork-violet)] underline">{summary.open} abiertas</Link>}
                  </td>
                  <td className={td}>{date(summary?.last)}</td>
                  <td className={td}>
                    {canWrite ? (
                      <ActionForm action={equipmentStatus} className="flex flex-wrap gap-1">
                        <input type="hidden" name="id" value={e.id} />
                        <select name="status" defaultValue={e.status} className="rounded-full border border-slate-300 bg-white px-2 py-1 text-xs">{opsOptions("equipmentStatus")}</select>
                        <SubmitButton className={btn.small} pendingText="…">OK</SubmitButton>
                      </ActionForm>
                    ) : <OpsBadge kind="equipmentStatus" value={e.status} />}
                  </td>
                </tr>
              );
            })}
          </Table>
        </Card>
        {canWrite && (
          <Card title={edit ? `Editar ${edit.code}` : "Nuevo equipo"}>
            <ActionForm key={edit?.id ?? "new"} action={saveEquipment} className="space-y-3">
              {edit && <input type="hidden" name="id" value={edit.id} />}
              <Field label="Código *"><input name="code" defaultValue={edit?.code} required className={input} /></Field>
              <Field label="Nombre *"><input name="name" defaultValue={edit?.name} required className={input} /></Field>
              <Field label="Tipo"><select name="type" defaultValue={edit?.type ?? "MACHINE"} className={input}>{opsOptions("equipmentType")}</select></Field>
              <Field label="Máquina / centro de trabajo"><select name="workCenterId" defaultValue={edit?.workCenterId ?? ""} className={input}><option value="">—</option>{centers.filter((c) => c.active || c.id === edit?.workCenterId).map((c) => <option key={c.id} value={c.id}>{c.code} · {c.name}</option>)}</select></Field>
              <Field label="Molde"><select name="moldId" defaultValue={edit?.moldId ?? ""} className={input}><option value="">—</option>{molds.map((m) => <option key={m.id} value={m.id}>{m.code} · {m.name}</option>)}</select></Field>
              <Field label="Ubicación"><input name="location" defaultValue={edit?.location ?? ""} className={input} /></Field>
              <div className="flex gap-2"><SubmitButton className={btn.primary}>{edit ? "Guardar" : "Crear"}</SubmitButton>{edit && <Link href="/maintenance/equipment" className={btn.secondary}>Cerrar</Link>}</div>
            </ActionForm>
          </Card>
        )}
      </div>
    </>
  );
}
