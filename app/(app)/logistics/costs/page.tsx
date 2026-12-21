import { redirect } from "next/navigation";
import { requireModule } from "@/lib/core/context";
import { driverScope } from "@/lib/apps/logistics";
import { addDaysKey, dayStart, rangeFrom, todayKey } from "@/lib/apps/ops-shared";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { OpsBadge, opsOptions, RangeFilter } from "@/components/ops";
import { btn, Card, Field, input, PageHeader, Table, td } from "@/components/ui";
import { date, money, num } from "@/lib/ui/format";
import { RowAction } from "@/components/row-action";
import { deleteCost, saveCost } from "../actions";

export const metadata = { title: "Costos de transporte" };

export default async function Costs({ searchParams }: PageProps<"/logistics/costs">) {
  const ctx = await requireModule("logistics", "logistics.read");
  // Los costos de transporte son de la empresa: el conductor maneja solo sus rutas
  if (await driverScope(ctx)) redirect("/logistics");
  const { from, to, where } = rangeFrom(await searchParams);
  const [costs, vehicles, recentRoutes] = await Promise.all([
    ctx.db.transportCost.findMany({ where: { date: where }, orderBy: { date: "desc" } }),
    ctx.db.vehicle.findMany({ orderBy: { plate: "asc" } }),
    ctx.db.deliveryRoute.findMany({ where: { date: { gte: dayStart(addDaysKey(todayKey(), -60)) } }, select: { id: true, number: true, vehicleId: true, date: true }, orderBy: { date: "desc" }, take: 200 }),
  ]);
  const routeNumber = new Map(recentRoutes.map((r) => [r.id, r.number]));
  const missingRoutes = costs.filter((c) => c.routeId && !routeNumber.has(c.routeId)).map((c) => c.routeId!);
  if (missingRoutes.length) for (const r of await ctx.db.deliveryRoute.findMany({ where: { id: { in: missingRoutes } }, select: { id: true, number: true } })) routeNumber.set(r.id, r.number);
  const plate = new Map(vehicles.map((v) => [v.id, v.plate]));
  const total = costs.reduce((s, c) => s + Number(c.amount), 0);
  const byVehicle = vehicles.map((v) => ({ plate: v.plate, amount: costs.filter((c) => c.vehicleId === v.id).reduce((s, c) => s + Number(c.amount), 0) })).filter((x) => x.amount > 0).sort((a, b) => b.amount - a.amount);
  const canWrite = ctx.can("logistics.write");
  return (
    <>
      <PageHeader title="Costos de transporte" subtitle={`Total del periodo ${money(total, ctx.org.currency)}`} />
      <RangeFilter from={from} to={to} />
      <div className="grid gap-6 lg:grid-cols-3">
        <Card padded={false} className="lg:col-span-2">
          <Table head={["Fecha", "Vehículo", "Categoría", "Monto", "Detalle", ""]} empty={costs.length === 0}>
            {costs.map((c) => (
              <tr key={c.id}>
                <td className={td}>{date(c.date)}</td>
                <td className={`${td} font-mono`}>{plate.get(c.vehicleId)}{c.routeId && <p className="text-xs text-slate-400">Ruta {routeNumber.get(c.routeId) ?? "—"}</p>}</td>
                <td className={td}><OpsBadge kind="costCategory" value={c.category} /></td>
                <td className={`${td} tabular-nums`}>{money(c.amount, ctx.org.currency)}</td>
                <td className={td}>
                  {[c.supplierName, c.invoiceNumber ? `Factura ${c.invoiceNumber}` : ""].filter(Boolean).join(" · ")}
                  {(c.odometerKm !== null || c.quantity !== null) && <p className="text-xs text-slate-500">{[c.odometerKm !== null ? `${num(c.odometerKm)} km` : "", c.quantity !== null ? `${num(Number(c.quantity))} ${c.quantityUnit === "L" ? "litros" : "galones"}` : ""].filter(Boolean).join(" · ")}</p>}
                  {c.notes && <p className="text-xs text-slate-400">{c.notes}</p>}
                </td>
                <td className={td}>{canWrite && <RowAction action={deleteCost} fields={{ id: c.id }} label="Eliminar" tone="danger" />}</td>
              </tr>
            ))}
          </Table>
        </Card>
        <div className="space-y-6">
          {byVehicle.length > 0 && (
            <Card title="Por vehículo">
              {byVehicle.map((x) => (
                <div key={x.plate} className="mb-2 text-sm">
                  <div className="flex justify-between"><span className="font-mono">{x.plate}</span><span className="tabular-nums">{money(x.amount, ctx.org.currency)}</span></div>
                  <div className="mt-1 h-1.5 rounded-full bg-slate-100"><div className="h-1.5 rounded-full bg-[var(--ork-violet)]" style={{ width: `${(x.amount / byVehicle[0].amount) * 100}%` }} /></div>
                </div>
              ))}
            </Card>
          )}
          {canWrite && vehicles.length > 0 && (
            <Card title="Registrar costo">
              <ActionForm action={saveCost} className="space-y-3">
                <Field label="Vehículo"><select name="vehicleId" className={input}>{vehicles.filter((v) => v.active).map((v) => <option key={v.id} value={v.id}>{v.plate}</option>)}</select></Field>
                <Field label="Fecha"><input type="date" name="date" defaultValue={todayKey()} required className={input} /></Field>
                <Field label="Categoría"><select name="category" className={input}>{opsOptions("costCategory")}</select></Field>
                <Field label="Monto *"><input name="amount" type="number" min="1" required className={input} /></Field>
                {recentRoutes.length > 0 && (
                  <Field label="Ruta" hint="Opcional: de los últimos 60 días, del mismo vehículo">
                    <select name="routeId" className={input}>
                      <option value="">Sin ruta</option>
                      {recentRoutes.map((r) => <option key={r.id} value={r.id}>{r.number} · {plate.get(r.vehicleId)} · {date(r.date)}</option>)}
                    </select>
                  </Field>
                )}
                <Field label="Kilometraje del vehículo" hint="Anótalo al tanquear: con dos lecturas se calcula el costo por km"><input name="odometerKm" type="number" min="0" step="1" className={input} /></Field>
                <div className="grid grid-cols-2 gap-2">
                  <Field label="Cantidad tanqueada"><input name="quantity" type="number" min="0" step="0.01" className={input} /></Field>
                  <Field label="Unidad"><select name="quantityUnit" className={input}><option value="GAL">Galones</option><option value="L">Litros</option></select></Field>
                </div>
                <Field label="Proveedor" hint="Estación, taller, concesión del peaje…"><input name="supplierName" className={input} /></Field>
                <Field label="Número de factura"><input name="invoiceNumber" className={input} /></Field>
                <Field label="Notas"><input name="notes" className={input} /></Field>
                <SubmitButton className={btn.primary}>Registrar</SubmitButton>
              </ActionForm>
            </Card>
          )}
        </div>
      </div>
    </>
  );
}
