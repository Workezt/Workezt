import { redirect } from "next/navigation";
import { requireModule } from "@/lib/core/context";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { OpsBadge, opsOptions } from "@/components/ops";
import { Badge, btn, Card, PageHeader, Table, td } from "@/components/ui";
import { CRITICALITY } from "@/lib/apps/maintenance";
import { date } from "@/lib/ui/format";
import Link from "@/components/plink";
import { equipmentStatus } from "../actions";

export const metadata = { title: "Equipos" };

export default async function Equipment({ searchParams }: PageProps<"/maintenance/equipment">) {
  const { editar } = await searchParams;
  // Enlaces viejos de edición: la ficha completa vive en la hoja de vida del equipo
  if (typeof editar === "string" && editar) redirect(`/maintenance/equipment/${encodeURIComponent(editar)}?editar=1`);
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
  return (
    <>
      <PageHeader title="Equipos" subtitle="Máquinas, moldes, herramientas e infraestructura con su hoja de vida e historial de mantenimiento."
        actions={canWrite && <Link href="/maintenance/equipment/new" className={btn.primary}>Nuevo equipo</Link>} />
      <div>
        <Card padded={false}>
          <Table head={["Código", "Equipo", "Tipo", "Criticidad", "Vinculado a", "Órdenes", "Último cierre", "Estado"]} empty={equipment.length === 0}>
            {equipment.map((e) => {
              const summary = ordersByEquipment.get(e.id);
              const history = `/maintenance?equipment=${encodeURIComponent(e.id)}`;
              return (
                <tr key={e.id}>
                  <td className={`${td} font-mono text-xs`}>{e.code}</td>
                  <td className={td}><Link href={`/maintenance/equipment/${e.id}`} className="font-medium text-[var(--ork-violet)] underline">{e.name}</Link>{(e.brand || e.model) && <p className="text-xs text-slate-500">{[e.brand, e.model].filter(Boolean).join(" ")}</p>}{e.location && <p className="text-xs text-slate-400">{e.location}</p>}</td>
                  <td className={td}><OpsBadge kind="equipmentType" value={e.type} /></td>
                  <td className={td}>{(() => { const c = CRITICALITY[e.criticality as keyof typeof CRITICALITY]; return c ? <Badge tone={c[1]}>{c[0]}</Badge> : "—"; })()}</td>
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
      </div>
    </>
  );
}
