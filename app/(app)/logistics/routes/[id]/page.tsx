import { notFound } from "next/navigation";
import Link from "@/components/plink";
import { requireModule } from "@/lib/core/context";
import { orgPeople } from "@/lib/core/members";
import { assignableOrders, checklistFor, driverScope, mapsUrl } from "@/lib/apps/logistics";
import { ActivityTimeline } from "@/components/activity";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { RowAction } from "@/components/row-action";
import { OpsBadge } from "@/components/ops";
import { btn, Card, Field, input, PageHeader, Table, td } from "@/components/ui";
import { date } from "@/lib/ui/format";
import { removeRoute, routeStatus, saveStop, stopAction } from "../../actions";
import { DeliverButton } from "./deliver-button";

export const metadata = { title: "Ruta de entrega" };

export default async function RouteDetail({ params }: PageProps<"/logistics/routes/[id]">) {
  const ctx = await requireModule("logistics", "logistics.read");
  const { id } = await params;
  const r = await ctx.db.deliveryRoute.findUnique({ where: { id }, include: { stops: { orderBy: [{ position: "asc" }, { id: "asc" }] } } });
  if (!r) notFound();
  // Un conductor ligado a su usuario solo abre sus rutas y solo marca entregas (no las arma)
  const mine = await driverScope(ctx);
  if (mine && r.driverId !== mine) notFound();
  const canWrite = ctx.can("logistics.write");
  const canPlan = canWrite && !mine;
  const [vehicle, driver, people, pending, customers] = await Promise.all([
    ctx.db.vehicle.findUnique({ where: { id: r.vehicleId } }),
    ctx.db.driver.findUnique({ where: { id: r.driverId } }),
    orgPeople(ctx),
    canPlan && r.status !== "DONE" ? assignableOrders(ctx) : Promise.resolve([]),
    canPlan && r.status !== "DONE" ? ctx.db.customer.findMany({ where: { status: "ACTIVE" }, orderBy: { name: "asc" }, take: 500, select: { id: true, name: true, city: true } }) : Promise.resolve([]),
  ]);
  const check = r.status === "DONE" ? null : await ctx.db.vehicleChecklistEntry.findFirst({ where: { vehicleId: r.vehicleId, date: r.date } });
  const bad = vehicle && check ? checklistFor(vehicle.type).filter((x) => (check.items as Record<string, string>)[x.key] === "M").map((x) => x.label) : [];
  const next = { PLANNED: { to: "IN_PROGRESS", label: "Iniciar ruta" }, IN_PROGRESS: { to: "DONE", label: "Finalizar ruta" }, DONE: { to: "IN_PROGRESS", label: "Reabrir ruta" } }[r.status];
  const undelivered = new Map((await ctx.db.transfer.findMany({ where: { sourceType: "sales_order", sourceId: { in: r.stops.filter((s) => s.status === "DELIVERED" && s.salesOrderId).map((s) => s.salesOrderId!) }, status: { notIn: ["done", "canceled"] } }, select: { id: true, number: true, sourceId: true } })).map((t) => [t.sourceId, t]));
  const canStock = ctx.hasModule("inventory") && ctx.can("inventory.read");
  // Comprobantes firmados de los despachos ya hechos de cada pedido entregado (se firman en Inventario)
  const deliveredOrders = r.stops.filter((s) => s.status === "DELIVERED" && s.salesOrderId).map((s) => s.salesOrderId!);
  const shipped = canStock && deliveredOrders.length ? await ctx.db.transfer.findMany({ where: { sourceType: "sales_order", sourceId: { in: deliveredOrders }, status: "done", operationType: { kind: "DELIVERY" } }, select: { id: true, number: true, sourceId: true } }) : [];
  const proofs = new Map((shipped.length ? await ctx.db.deliveryProof.findMany({ where: { transferId: { in: shipped.map((t) => t.id) } }, select: { id: true, number: true, transferId: true } }) : []).map((p) => [p.transferId, p]));
  const url = mapsUrl(r.stops.filter((s) => s.status !== "FAILED"));
  const who = people.find((p) => p.id === r.createdById)?.name;

  return (
    <>
      <PageHeader title={`Ruta ${r.number}`} crumbs={[{ label: "Rutas", href: "/logistics" }, { label: r.number }]}
        subtitle={`${date(r.date)} · ${vehicle?.plate ?? "—"} · ${driver?.fullName ?? "—"}${who ? ` · creada por ${who}` : ""}`}
        actions={<>
          {url && <a href={url} target="_blank" rel="noreferrer" className={btn.secondary}>Ver ruta en el mapa</a>}
          {canWrite && next && <ActionForm action={routeStatus}><input type="hidden" name="id" value={r.id} /><input type="hidden" name="status" value={next.to} /><SubmitButton className={next.to === "IN_PROGRESS" && r.status === "DONE" ? btn.secondary : btn.primary} pendingText="Guardando…">{next.label}</SubmitButton></ActionForm>}
          {canPlan && r.status === "PLANNED" && <RowAction action={removeRoute} fields={{ id: r.id }} label="Eliminar" tone="danger" />}
        </>} />
      <div className="mb-4"><OpsBadge kind="routeStatus" value={r.status} />{r.notes && <span className="ml-3 text-sm text-slate-600">{r.notes}</span>}</div>
      {vehicle && r.status !== "DONE" && (!check || bad.length > 0) && (
        <p role="status" className="mb-4 rounded-2xl border border-amber-300 bg-amber-50 px-5 py-3 text-sm text-amber-950">
          {check ? <>La revisión del vehículo tiene puntos en mal estado: {bad.join(", ")}. </> : <>Falta la revisión pre-operacional de {vehicle.plate} para este día. </>}
          <Link href={`/logistics/vehicles/${vehicle.id}`} className="font-semibold underline">{check ? "Ver revisión" : "Registrar revisión"}</Link>
        </p>
      )}
      <div className="grid gap-6 lg:grid-cols-3">
        <div className="space-y-6 lg:col-span-2">
          <Card title={`Paradas (${r.stops.length})`} padded={false}>
            <Table head={["#", "Destino", "Dirección", "Teléfono", "Estado", ""]} empty={r.stops.length === 0}>
              {r.stops.map((s, i) => (
                <tr key={s.id}>
                  <td className={`${td} tabular-nums text-slate-400`}>{i + 1}</td>
                  <td className={td}>{s.salesOrderId ? (ctx.hasModule("sales") && ctx.can("sales.quotes.read") ? <Link href={`/sales/orders/${s.salesOrderId}`} className="underline">{s.name}</Link> : s.name) : s.name}{s.notes && <p className="text-xs text-slate-400">{s.notes}</p>}</td>
                  <td className={td}>{s.address || <span className="text-[var(--ork-pink)]">sin dirección</span>}<p className="text-xs text-slate-400">{s.city}</p></td>
                  <td className={td}>{s.phone ?? "—"}</td>
                  <td className={td}><OpsBadge kind="stopStatus" value={s.status} />{(() => {
                    const t = undelivered.get(s.salesOrderId);
                    return t && <p className="mt-1 max-w-48 text-xs text-amber-800">Falta descontar del inventario el despacho {canStock ? <Link href={`/inventory/transfers/${t.id}`} className="font-semibold underline">{t.number}</Link> : t.number}</p>;
                  })()}{s.status === "DELIVERED" && shipped.filter((t) => t.sourceId === s.salesOrderId).map((t) => {
                    const proof = proofs.get(t.id);
                    return <p key={t.id} className="mt-1 text-xs">{proof
                      ? <a href={`/print/delivery-proof/${proof.id}`} target="_blank" rel="noreferrer" className="text-[var(--ork-violet)] underline">Comprobante {proof.number}</a>
                      : <Link href={`/inventory/transfers/${t.id}`} className="text-slate-500 underline">Firmar comprobante de {t.number}</Link>}</p>;
                  })}</td>
                  <td className={td}>
                    {canWrite && r.status !== "DONE" && s.status !== "DELIVERED" && (
                      <div className="flex flex-wrap items-start gap-1">
                        <DeliverButton action={stopAction} routeId={r.id} stopId={s.id} />
                        {s.status === "PENDING" && (
                          <details>
                            <summary className={`${btn.small} cursor-pointer list-none`}>No entregado</summary>
                            <ActionForm action={stopAction} className="mt-2 flex gap-1">
                              <input type="hidden" name="routeId" value={r.id} /><input type="hidden" name="stopId" value={s.id} /><input type="hidden" name="status" value="FAILED" />
                              <input name="reason" required placeholder="Motivo" aria-label="Motivo" className={`${input} !w-40`} />
                              <SubmitButton className={btn.small} pendingText="…">Guardar</SubmitButton>
                            </ActionForm>
                          </details>
                        )}
                        {canPlan && i > 0 && <RowAction action={stopAction} fields={{ routeId: r.id, stopId: s.id, op: "up" }} label="Subir" />}
                        {canPlan && <RowAction action={stopAction} fields={{ routeId: r.id, stopId: s.id, op: "remove" }} label="Quitar" tone="danger" />}
                      </div>
                    )}
                  </td>
                </tr>
              ))}
            </Table>
          </Card>
          {canPlan && r.status !== "DONE" && (
            <Card title="Agregar parada">
              <ActionForm action={saveStop} className="grid gap-3 sm:grid-cols-2">
                <input type="hidden" name="routeId" value={r.id} />
                <Field label="Pedido o cliente" className="sm:col-span-2">
                  <select name="target" required className={input}>
                    <option value="">—</option>
                    {pending.length > 0 && <optgroup label="Pedidos por entregar">{pending.map((o) => <option key={o.id} value={`so:${o.id}`}>{o.number} · {o.customer.name}</option>)}</optgroup>}
                    <optgroup label="Entrega manual a cliente">{customers.map((c) => <option key={c.id} value={`c:${c.id}`}>{c.name}{c.city ? ` · ${c.city}` : ""}</option>)}</optgroup>
                  </select>
                </Field>
                <Field label="Dirección" hint="Vacío = la del cliente"><input name="address" className={input} /></Field>
                <Field label="Ciudad"><input name="city" className={input} /></Field>
                <Field label="Notas" className="sm:col-span-2"><input name="notes" className={input} /></Field>
                <SubmitButton className={btn.primary}>Agregar</SubmitButton>
              </ActionForm>
            </Card>
          )}
        </div>
        <ActivityTimeline ctx={ctx} entityType="delivery_route" entityId={r.id} canWrite={false} />
      </div>
    </>
  );
}
