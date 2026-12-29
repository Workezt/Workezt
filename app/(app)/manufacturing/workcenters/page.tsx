import Link from "@/components/plink";
import { requireModule } from "@/lib/core/context";
import { orgPeople } from "@/lib/core/members";
import { CENTER_KIND, centerLoads, plantMap } from "@/lib/apps/work-areas";
import { Badge, btn, Card, PageHeader, Table, td } from "@/components/ui";
import { dateTime, money, num } from "@/lib/ui/format";
import { CenterForm } from "./center-form";
import { PlantMap, type MapArea, type MapJob } from "./plant-map-view";

export const metadata = { title: "Centros de trabajo" };

const KIND: Record<string, string> = { GENERAL: "General", AREA: "Área", MACHINE: "Máquina de inyección", ASSEMBLY: "Estación de ensamble" };

export default async function WorkCenters({ searchParams }: PageProps<"/manufacturing/workcenters">) {
  const ctx = await requireModule("manufacturing", "manufacturing.read");
  const { editar, vista, nuevo } = await searchParams;
  const canWrite = ctx.can("manufacturing.write"), table = vista === "tabla";
  const [centers, people, mounts] = await Promise.all([
    ctx.db.workCenter.findMany({ orderBy: { code: "asc" } }),
    orgPeople(ctx),
    ctx.db.moldChange.findMany({ where: { finishedAt: null }, include: { mold: true } }),
  ]);
  const [loads, plant] = await Promise.all([centerLoads(ctx, centers), table ? null : plantMap(ctx, centers)]), names = new Map(people.map((p) => [p.id, p.name]));
  // Cada área seguida de lo que tiene dentro
  const areas = centers.filter((c) => c.kind === "AREA"), known = new Set(centers.map((c) => c.id));
  const tops = centers.filter((c) => !c.parentId || !known.has(c.parentId)), within = (id: string) => centers.filter((x) => x.parentId === id);
  const rows = tops.flatMap((c) => [c, ...within(c.id)]);
  const edit = centers.find((c) => c.id === editar), form = canWrite && (!!edit || nuevo !== undefined || centers.length === 0);
  const mounted = new Map(mounts.map((m) => [m.workCenterId, m.mold])), members = (ids: string[]) => ids.map((m) => names.get(m)).filter((x): x is string => !!x);
  const base = `/manufacturing/workcenters${table ? "?vista=tabla" : ""}`, to = (q: string) => `${base}${table ? "&" : "?"}${q}`, cost = (v: unknown) => money(v, ctx.org.currency);

  const shown = tops.filter((c) => c.active || loads.get(c.id)!.minutes > 0), hidden = tops.length - shown.length, center = new Map(centers.map((c) => [c.id, c.name]));
  // eslint-disable-next-line react-hooks/purity -- componente de servidor: se calcula una vez por visita
  const now = Date.now();
  const map: MapArea[] = plant ? shown.map((c) => {
    const w = plant.areas.get(c.id)!;
    const job = (j: (typeof w.running)[number]): MapJob => ({ id: j.id, name: j.name, orderId: j.orderId, order: j.order, detail: j.detail, who: names.get(j.operatorId ?? ""), machine: center.get(j.machineId ?? ""), ...(j.startedAt && { since: dateTime(j.startedAt), progress: Math.max(0, Math.round((now - j.startedAt.getTime()) / 600 / Math.max(1, j.expectedMinutes))) }) });
    return {
      id: c.id, code: c.code, name: `${c.name}${c.active ? "" : " (inactivo)"}`, kind: KIND[c.kind] ?? c.kind, minutes: loads.get(c.id)!.minutes, capacity: c.capacity, hoursPerDay: Number(c.hoursPerDay) || 8, alertDays: c.alertDays, cost: cost(c.costPerHour),
      people: members(c.memberIds), running: w.running.map(job), next: w.next.map(job), waiting: w.waiting,
      machines: within(c.id).filter((m) => m.active).map((m) => ({ id: m.id, name: m.name, cost: cost(Number(m.costPerHour) || c.costPerHour), busy: w.running.find((j) => j.machineId === m.id)?.order ?? null, note: mounted.has(m.id) ? `Molde ${mounted.get(m.id)!.code} montado` : undefined })),
    };
  }) : [];

  return (
    <>
      <PageHeader title="Centros de trabajo" subtitle="Tu planta en el orden en que se fabrica. Toca un área para ver qué hace, quién está y cuánto trabajo tiene." actions={
        <>
          <nav aria-label="Vista" className="flex rounded-full border border-slate-300 p-0.5">{[["Mapa", "/manufacturing/workcenters", !table], ["Tabla", "/manufacturing/workcenters?vista=tabla", table]].map(([l, h, on]) => <Link key={String(l)} href={String(h)} aria-current={on ? "page" : undefined} className={`rounded-full px-4 py-1.5 text-sm font-medium ${on ? "bg-[var(--brand)] text-white" : "text-slate-600"}`}>{l}</Link>)}</nav>
          {canWrite && <Link href={to("nuevo=1")} className={btn.primary}>Nuevo centro</Link>}
        </>
      } />
      <div className={form ? "grid items-start gap-6 xl:grid-cols-[minmax(0,1fr)_22rem]" : ""}>
        {form && (
          <Card title={edit ? `Editar ${edit.code}` : "Nuevo centro de trabajo"} className="xl:order-last">
            <CenterForm key={edit?.id ?? "new"} back={base} kinds={CENTER_KIND} areas={areas.filter((a) => a.id !== edit?.id && (a.active || a.id === edit?.parentId)).map(({ id, name }) => ({ id, name }))}
              people={people.filter((p) => p.active || edit?.memberIds.includes(p.id)).map(({ id, name }) => ({ id, name }))}
              value={edit && { id: edit.id, code: edit.code, name: edit.name, kind: edit.kind, brand: edit.brand, model: edit.model, location: edit.location, costPerHour: Number(edit.costPerHour), capacity: edit.capacity, active: edit.active, parentId: edit.parentId, memberIds: edit.memberIds, hoursPerDay: Number(edit.hoursPerDay), alertDays: edit.alertDays }} />
          </Card>
        )}
        {plant ? (
          <div>
            {map.length > 0 ? <PlantMap key={edit?.id ?? "map"} areas={map} links={plant.links} rank={[...plant.rank]} canWrite={canWrite} selected={map.find((a) => a.id === edit?.id || a.id === edit?.parentId)?.id} /> : <Card><p className="text-sm text-slate-600">Todavía no hay centros de trabajo activos.</p></Card>}
            {hidden > 0 && <p className="mt-3 text-xs text-slate-500">{hidden} {hidden === 1 ? "centro inactivo no se muestra" : "centros inactivos no se muestran"} aquí: {hidden === 1 ? "está" : "están"} en la tabla.</p>}
          </div>
        ) : (
          <Card padded={false}>
            <Table head={["Código", "Nombre", "Tipo", "Marca / ubicación", "Costo / hora", "Capacidad", "Carga pendiente", ""]} empty={centers.length === 0}>
              {rows.map((c) => {
                const load = loads.get(c.id)!, child = !!c.parentId && known.has(c.parentId);
                const mold = mounted.get(c.id);
                return (
                  <tr key={c.id} className={c.active ? "" : "opacity-50"}>
                    <td className={`${td} font-mono text-xs`}>{c.code}</td>
                    <td className={`${td} ${child ? "pl-8" : ""}`}>{child && <span aria-hidden="true" className="mr-1 text-slate-400">└</span>}{c.name}{!c.active && " (inactivo)"}{mold && <p className="text-xs text-[var(--ork-violet)]">Molde {mold.code} montado</p>}{c.memberIds.length > 0 && <p className="text-xs text-slate-500">{members(c.memberIds).join(", ")}</p>}</td>
                    <td className={td}><Badge tone={c.kind === "MACHINE" ? "violet" : c.kind === "ASSEMBLY" ? "blue" : c.kind === "AREA" ? "emerald" : "slate"}>{KIND[c.kind] ?? c.kind}</Badge></td>
                    <td className={td}>{[c.brand, c.model].filter(Boolean).join(" ") || "—"}{c.location && <p className="text-xs text-slate-400">{c.location}</p>}</td>
                    <td className={td}>{cost(c.costPerHour)}</td><td className={td}>{c.capacity}</td><td className={td}>{num(Math.round(load.minutes / 6) / 10)} h{load.minutes > 0 && <p className="text-xs text-slate-500">≈ {num(load.days)} {load.days === 1 ? "día" : "días"}</p>}{load.saturated && <Badge tone="rose">Saturado</Badge>}</td>
                    <td className={td}>{!child && <Link href={`/manufacturing/queue?area=${c.id}`} className={`${btn.small} mr-1`}>Cola</Link>}{canWrite && <Link href={to(`editar=${c.id}`)} className={btn.small}>Editar</Link>}</td>
                  </tr>
                );
              })}
            </Table>
          </Card>
        )}
      </div>
    </>
  );
}
