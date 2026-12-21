import Link from "@/components/plink";
import { requireModule } from "@/lib/core/context";
import { rangeFrom } from "@/lib/apps/ops-shared";
import { driverScope, NO_ROUTES } from "@/lib/apps/logistics";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { OpsBadge, RangeFilter } from "@/components/ops";
import { btn, Card, PageHeader, Table, td } from "@/components/ui";
import { date } from "@/lib/ui/format";
import { resolveIncident } from "../actions";

export const metadata = { title: "Novedades de transporte" };

export default async function Incidents({ searchParams }: PageProps<"/logistics/incidents">) {
  const ctx = await requireModule("logistics", "logistics.read");
  const sp = await searchParams;
  const { from, to, where } = rangeFrom(sp);
  const status = sp.estado === "OPEN" || sp.estado === "RESOLVED" ? sp.estado : "";
  const filters = [["", "Abiertas y del periodo"], ["OPEN", "Abiertas"], ["RESOLVED", "Resueltas en el periodo"]];
  // Un conductor ve solo las novedades suyas o las que él reportó
  const mine = await driverScope(ctx);
  const own = mine ? { OR: [{ driverId: mine }, { createdById: ctx.user.id }] } : {};
  const [incidents, vehicles, drivers] = await Promise.all([
    ctx.db.transportIncident.findMany({ where: { AND: [own, status === "OPEN" ? { status } : status === "RESOLVED" ? { status, date: where } : { OR: [{ status: "OPEN" }, { date: where }] }] }, orderBy: [{ status: "asc" }, { date: "desc" }] }),
    ctx.db.vehicle.findMany({ orderBy: { plate: "asc" } }),
    ctx.db.driver.findMany({ orderBy: { fullName: "asc" } }),
  ]);
  const plate = new Map(vehicles.map((v) => [v.id, v.plate]));
  const driver = new Map(drivers.map((d) => [d.id, d.fullName]));
  const canWrite = ctx.can("logistics.write") && mine !== NO_ROUTES;
  const canResolve = canWrite && !mine;
  return (
    <>
      <PageHeader title="Novedades" subtitle={`${incidents.length} novedades en esta vista`}
        actions={canWrite && <Link href="/logistics/incidents/new" className={btn.primary}>Registrar novedad</Link>} />
      <nav aria-label="Estado de las novedades" className="mb-3 flex flex-wrap gap-2">
        {filters.map(([key, title]) => (
          <Link key={key} href={`/logistics/incidents?${new URLSearchParams({ from, to, ...(key && { estado: key }) })}`}
            aria-current={status === key ? "page" : undefined} className={status === key ? btn.primary : btn.secondary}>{title}</Link>
        ))}
      </nav>
      <RangeFilter from={from} to={to} keep={status ? { estado: status } : {}} />
      <Card padded={false}>
        <Table head={["Fecha", "Tipo", "Vehículo / conductor", "Descripción", "Acción correctiva", "Estado"]} empty={incidents.length === 0}>
          {incidents.map((i) => (
            <tr key={i.id}>
              <td className={td}>{date(i.date)}</td>
              <td className={td}>{i.type}</td>
              <td className={td}>{i.vehicleId ? <span className="font-mono">{plate.get(i.vehicleId)}</span> : "—"}<p className="text-xs text-slate-400">{i.driverId ? driver.get(i.driverId) : ""}</p></td>
              <td className={td}>{i.description}</td>
              <td className={td}>
                {i.status === "OPEN" && canResolve ? (
                  <ActionForm action={resolveIncident} className="flex flex-wrap gap-1">
                    <input type="hidden" name="id" value={i.id} />
                    <input name="correctiveAction" defaultValue={i.correctiveAction ?? ""} placeholder="Acción tomada" required aria-label="Acción tomada" className="w-40 rounded-full border border-slate-300 px-2 py-1 text-xs" />
                    <SubmitButton className={btn.small} pendingText="…">Resolver</SubmitButton>
                  </ActionForm>
                ) : i.correctiveAction ?? "—"}
              </td>
              <td className={td}><OpsBadge kind="incidentStatus" value={i.status} /></td>
            </tr>
          ))}
        </Table>
      </Card>
    </>
  );
}
