import Link from "@/components/plink";
import { requireModule } from "@/lib/core/context";
import { docState, driverScope, VEHICLE_DOCS } from "@/lib/apps/logistics";
import { OpsBadge } from "@/components/ops";
import { Badge, btn, Card, PageHeader, Table, td } from "@/components/ui";
import { date } from "@/lib/ui/format";
import { RowAction } from "@/components/row-action";
import { toggleVehicle } from "../actions";

export const metadata = { title: "Vehículos" };

export default async function Vehicles() {
  const ctx = await requireModule("logistics", "logistics.read");
  const vehicles = await ctx.db.vehicle.findMany({ orderBy: [{ active: "desc" }, { plate: "asc" }] });
  // Un conductor consulta los vehículos (para su revisión diaria), pero no los crea ni los desactiva
  const canWrite = ctx.can("logistics.write") && !(await driverScope(ctx));
  const alerts = vehicles.filter((v) => v.active && VEHICLE_DOCS.some((d) => ["rose", "amber"].includes(docState(v[d.key])?.tone ?? ""))).length;
  return (
    <>
      <PageHeader title="Vehículos" subtitle={`${vehicles.filter((v) => v.active).length} activos · ${alerts} con documentos vencidos o por vencer`}
        actions={canWrite && <Link href="/logistics/vehicles/new" className={btn.primary}>Nuevo vehículo</Link>} />
      <Card padded={false}>
          <Table head={["Placa", "Tipo", "Marca / línea", ...VEHICLE_DOCS.map((d) => d.label), ""]} empty={vehicles.length === 0}>
            {vehicles.map((v) => (
              <tr key={v.id} className={v.active ? "" : "opacity-50"}>
                <td className={`${td} font-mono font-semibold`}><Link href={`/logistics/vehicles/${v.id}`} className="text-[var(--ork-violet)] underline">{v.plate}</Link></td>
                <td className={td}><OpsBadge kind="vehicleType" value={v.type} /></td>
                <td className={td}>{[v.brand, v.line, v.modelYear].filter(Boolean).join(" ") || <span className="text-slate-400">—</span>}{v.ownership === "TERCERO" && <p className="text-xs text-slate-400">De tercero{v.ownerName ? `: ${v.ownerName}` : ""}</p>}</td>
                {VEHICLE_DOCS.map((d) => {
                  const st = docState(v[d.key]);
                  return <td key={d.key} className={td}>{st ? <><Badge tone={st.tone}>{st.label}</Badge><p className="text-xs text-slate-400">{date(v[d.key])}</p></> : <span className="text-slate-400">—</span>}</td>;
                })}
                <td className={td}>{canWrite && <RowAction action={toggleVehicle} fields={{ id: v.id, active: v.active ? "0" : "1" }} label={v.active ? "Desactivar" : "Activar"} />}</td>
              </tr>
            ))}
          </Table>
      </Card>
    </>
  );
}
