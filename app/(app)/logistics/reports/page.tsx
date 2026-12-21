import { redirect } from "next/navigation";
import { requireModule } from "@/lib/core/context";
import { OpsReportsPage } from "@/components/ops-reports/reports-page";
import { costEfficiency, driverScope } from "@/lib/apps/logistics";
import { rangeFrom } from "@/lib/apps/ops-shared";
import { Card, Table, td } from "@/components/ui";
import { money, num } from "@/lib/ui/format";

export const metadata = { title: "Informes" };

export default async function Reports({ searchParams }: PageProps<"/logistics/reports">) {
  const ctx = await requireModule("logistics", "logistics.read");
  // Los informes muestran costos de toda la empresa: no son para el conductor
  if (await driverScope(ctx)) redirect("/logistics");
  const sp = await searchParams;
  const eff = await costEfficiency(ctx, rangeFrom(sp).where);
  const cur = ctx.org.currency;
  const m = (v: number | null) => (v === null ? <span className="text-slate-400">—</span> : money(Math.round(v), cur));
  return (
    <>
      <OpsReportsPage ctx={ctx} module="logistics" sp={sp} />
      <Card title="Costo por kilómetro y por entrega" className="mt-6" padded={false}>
        <p className="px-5 pt-3 text-xs text-slate-500">
          El costo por kilómetro sale de los kilometrajes anotados en los costos del periodo (diferencia entre la primera y la última lectura de cada vehículo).
          El costo por entrega divide los costos entre las paradas entregadas.
        </p>
        <Table head={["Vehículo", "Costos", "Km recorridos", "Costo por km", "Entregas", "Costo por entrega"]} empty={eff.rows.length === 0}>
          {eff.rows.map((r) => (
            <tr key={r.id}>
              <td className={`${td} font-mono`}>{r.plate}</td>
              <td className={`${td} tabular-nums`}>{money(r.total, cur)}</td>
              <td className={`${td} tabular-nums`}>{r.km === null ? <span className="text-xs text-slate-400">Faltan lecturas de kilometraje</span> : num(r.km)}</td>
              <td className={`${td} tabular-nums`}>{m(r.perKm)}</td>
              <td className={`${td} tabular-nums`}>{num(r.delivered)}</td>
              <td className={`${td} tabular-nums`}>{m(r.perStop)}</td>
            </tr>
          ))}
          {eff.rows.length > 1 && (
            <tr className="border-t-2 border-slate-200 font-semibold">
              <td className={td}>Total</td>
              <td className={`${td} tabular-nums`}>{money(eff.total, cur)}</td>
              <td className={`${td} tabular-nums`}>{eff.km ? num(eff.km) : "—"}</td>
              <td className={`${td} tabular-nums`}>{m(eff.perKm)}</td>
              <td className={`${td} tabular-nums`}>{num(eff.delivered)}</td>
              <td className={`${td} tabular-nums`}>{m(eff.perStop)}</td>
            </tr>
          )}
        </Table>
      </Card>
    </>
  );
}
