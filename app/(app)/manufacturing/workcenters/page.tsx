import Link from "@/components/plink";
import { requireModule } from "@/lib/core/context";
import { orgPeople } from "@/lib/core/members";
import { CENTER_KIND, centerLoads } from "@/lib/apps/work-areas";
import { Badge, btn, Card, PageHeader, Table, td } from "@/components/ui";
import { money, num } from "@/lib/ui/format";
import { CenterForm } from "./center-form";

export const metadata = { title: "Centros de trabajo" };

const KIND: Record<string, string> = { GENERAL: "General", AREA: "Área", MACHINE: "Máquina de inyección", ASSEMBLY: "Estación de ensamble" };

export default async function WorkCenters({ searchParams }: PageProps<"/manufacturing/workcenters">) {
  const ctx = await requireModule("manufacturing", "manufacturing.read");
  const { editar } = await searchParams;
  const canWrite = ctx.can("manufacturing.write");
  const [centers, people, mounts] = await Promise.all([
    ctx.db.workCenter.findMany({ orderBy: { code: "asc" } }),
    orgPeople(ctx),
    ctx.db.moldChange.findMany({ where: { finishedAt: null }, include: { mold: true } }),
  ]);
  const loads = await centerLoads(ctx, centers), names = new Map(people.map((p) => [p.id, p.name]));
  // Cada área seguida de lo que tiene dentro
  const areas = centers.filter((c) => c.kind === "AREA"), known = new Set(areas.map((a) => a.id));
  const rows = centers.filter((c) => !c.parentId || !known.has(c.parentId)).flatMap((c) => [c, ...centers.filter((x) => x.parentId === c.id)]);
  const edit = centers.find((c) => c.id === editar);
  const mounted = new Map(mounts.map((m) => [m.workCenterId, m.mold]));
  return (
    <>
      <PageHeader title="Centros de trabajo" subtitle="Áreas, máquinas y puestos donde se ejecutan las operaciones. Un área agrupa personas y máquinas; también puedes dejar centros sueltos." />
      <div className="grid gap-6 lg:grid-cols-3">
        <Card padded={false} className="lg:col-span-2">
          <Table head={["Código", "Nombre", "Tipo", "Marca / ubicación", "Costo / hora", "Capacidad", "Carga pendiente", ""]} empty={centers.length === 0}>
            {rows.map((c) => {
              const load = loads.get(c.id)!, child = !!c.parentId && known.has(c.parentId);
              const mold = mounted.get(c.id);
              return (
                <tr key={c.id} className={c.active ? "" : "opacity-50"}>
                  <td className={`${td} font-mono text-xs`}>{c.code}</td>
                  <td className={`${td} ${child ? "pl-8" : ""}`}>{child && <span aria-hidden="true" className="mr-1 text-slate-400">└</span>}{c.name}{!c.active && " (inactivo)"}{mold && <p className="text-xs text-[var(--ork-violet)]">Molde {mold.code} montado</p>}{c.memberIds.length > 0 && <p className="text-xs text-slate-500">{c.memberIds.map((m) => names.get(m)).filter(Boolean).join(", ")}</p>}</td>
                  <td className={td}><Badge tone={c.kind === "MACHINE" ? "violet" : c.kind === "ASSEMBLY" ? "blue" : c.kind === "AREA" ? "emerald" : "slate"}>{KIND[c.kind] ?? c.kind}</Badge></td>
                  <td className={td}>{[c.brand, c.model].filter(Boolean).join(" ") || "—"}{c.location && <p className="text-xs text-slate-400">{c.location}</p>}</td>
                  <td className={td}>{money(c.costPerHour, ctx.org.currency)}</td><td className={td}>{c.capacity}</td><td className={td}>{Math.round(load.minutes / 60 * 10) / 10} h{load.minutes > 0 && <p className="text-xs text-slate-500">≈ {num(load.days)} {load.days === 1 ? "día" : "días"}</p>}{load.saturated && <Badge tone="rose">Saturado</Badge>}</td>
                  <td className={td}>{!child && <Link href={`/manufacturing/queue?area=${c.id}`} className={`${btn.small} mr-1`}>Cola</Link>}{canWrite && <Link href={`/manufacturing/workcenters?editar=${c.id}`} className={btn.small}>Editar</Link>}</td>
                </tr>
              );
            })}
          </Table>
        </Card>
        {canWrite && (
          <Card title={edit ? `Editar ${edit.code}` : "Nuevo centro de trabajo"}>
            <CenterForm key={edit?.id ?? "new"} kinds={CENTER_KIND} areas={areas.filter((a) => a.id !== edit?.id && (a.active || a.id === edit?.parentId)).map(({ id, name }) => ({ id, name }))}
              people={people.filter((p) => p.active || edit?.memberIds.includes(p.id)).map(({ id, name }) => ({ id, name }))}
              value={edit && { id: edit.id, code: edit.code, name: edit.name, kind: edit.kind, brand: edit.brand, model: edit.model, location: edit.location, costPerHour: Number(edit.costPerHour), capacity: edit.capacity, active: edit.active, parentId: edit.parentId, memberIds: edit.memberIds, hoursPerDay: Number(edit.hoursPerDay), alertDays: edit.alertDays }} />
          </Card>
        )}
      </div>
    </>
  );
}
