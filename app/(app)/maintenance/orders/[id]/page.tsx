import { notFound } from "next/navigation";
import { requireModule } from "@/lib/core/context";
import { orgPeople, orgUsers } from "@/lib/core/members";
import { ActivityTimeline } from "@/components/activity";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { RowAction } from "@/components/row-action";
import { OpsBadge, opsOptions } from "@/components/ops";
import { btn, Card, Field, input, PageHeader, Table, td } from "@/components/ui";
import { date, dateTime, money, num } from "@/lib/ui/format";
import { PART_CATEGORIES } from "@/lib/apps/maintenance";
import { dayKey } from "@/lib/apps/ops-shared";
import { completeOrder, orderStep, planOrder, saveQuote, usePartAction } from "../../actions";
import { SignatureField } from "@/components/signature-field";

export const metadata = { title: "Orden de mantenimiento" };

export default async function MaintenanceOrderDetail({ params }: PageProps<"/maintenance/orders/[id]">) {
  const ctx = await requireModule("maintenance", "maintenance.read");
  const { id } = await params;
  const o = await ctx.db.maintenanceOrder.findUnique({ where: { id }, include: { equipment: true, quotes: { orderBy: { createdAt: "desc" } } } });
  if (!o) notFound();
  const working = o.status === "IN_PROGRESS";
  const open = working || o.status === "PENDING";
  const [people, users, used, parts, warehouses] = await Promise.all([
    orgPeople(ctx), orgUsers(ctx),
    ctx.db.transfer.findMany({ where: { sourceType: "maintenance_order", sourceId: o.id, status: "done" }, include: { lines: true }, orderBy: { createdAt: "asc" } }),
    ctx.db.product.findMany({ where: { active: true, kind: "GOODS" }, select: { id: true, sku: true, name: true, unit: true, category: true, stock: true, cost: true }, orderBy: { name: "asc" } }),
    ctx.db.warehouse.findMany({ where: { active: true, kind: { not: "QUARANTINE" } }, orderBy: { position: "asc" } }),
  ]);
  const part = new Map(parts.map((p) => [p.id, p]));
  const spare = parts.filter((p) => (p.category ?? "") in PART_CATEGORIES);
  const options = spare.length ? spare : parts;
  const undone = new Set((await ctx.db.transfer.findMany({ where: { sourceType: "reversal", sourceId: { in: used.map((t) => t.id) }, status: "done" }, select: { sourceId: true } })).map((t) => t.sourceId));
  const who = new Map(people.map((p) => [p.id, p.name]));
  const canWrite = ctx.can("maintenance.write");
  // Costo de la orden: repuestos usados (al costo del producto, sin los devueltos) + cotizaciones aprobadas o compradas
  const showCost = !ctx.restricted("deny:costs");
  const lineCost = (productId: string, qty: unknown) => Number(qty) * Number(part.get(productId)?.cost ?? 0);
  const partsCost = used.filter((t) => !undone.has(t.id)).flatMap((t) => t.lines).reduce((sum, l) => sum + lineCost(l.productId, l.doneQty), 0);
  const quotesCost = o.quotes.filter((q) => q.status === "APPROVED" || q.status === "PURCHASED").reduce((sum, q) => sum + Number(q.amount), 0);

  return (
    <>
      <PageHeader title={`Mantenimiento ${o.number}`} crumbs={[{ label: "Órdenes", href: "/maintenance" }, { label: o.number }]}
        subtitle={<>{o.equipment.code} · {o.equipment.name} · reportada {dateTime(o.reportedAt)} por {who.get(o.reportedById) ?? "—"}</>}
        actions={canWrite && <>
          {o.status === "PENDING" && <ActionForm action={orderStep}><input type="hidden" name="id" value={o.id} /><input type="hidden" name="op" value="start" /><SubmitButton className={btn.primary} pendingText="Iniciando…">Iniciar trabajo</SubmitButton></ActionForm>}
          {open && <RowAction action={orderStep} fields={{ id: o.id, op: "cancel" }} label={o.repeatDays ? "Cancelar y detener repetición" : "Cancelar orden"} tone="danger" />}
        </>} />
      <div className="mb-6 flex flex-wrap gap-2">
        <OpsBadge kind="maintenanceStatus" value={o.status} /><OpsBadge kind="maintenanceType" value={o.type} /><OpsBadge kind="priority" value={o.priority} />
        <span className="text-sm text-slate-500">Equipo: <OpsBadge kind="equipmentStatus" value={o.equipment.status} /></span>
      </div>
      <div className="grid gap-6 lg:grid-cols-3">
        <div className="space-y-6 lg:col-span-2">
          <Card title="Detalle">
            <dl className="grid gap-3 text-sm sm:grid-cols-2">
              <div className="sm:col-span-2"><dt className="text-xs text-slate-500">Descripción</dt><dd className="whitespace-pre-line">{o.description}</dd></div>
              <div><dt className="text-xs text-slate-500">Asignada a</dt><dd>{o.assignedToId ? who.get(o.assignedToId) : "—"}</dd></div>
              <div><dt className="text-xs text-slate-500">Programada</dt><dd>{o.scheduledAt ? date(o.scheduledAt) : "—"}{o.repeatDays ? ` · se repite cada ${o.repeatDays} días` : ""}</dd></div>
              <div><dt className="text-xs text-slate-500">Inicio</dt><dd>{dateTime(o.startedAt)}</dd></div>
              <div><dt className="text-xs text-slate-500">Completada</dt><dd>{dateTime(o.completedAt)}</dd></div>
              <div><dt className="text-xs text-slate-500">Tiempo muerto</dt><dd>{o.downtimeMinutes != null ? `${o.downtimeMinutes} min` : "—"}</dd></div>
              {showCost && <div><dt className="text-xs text-slate-500">Costo</dt><dd>{money(partsCost + quotesCost, ctx.org.currency)}<p className="text-xs text-slate-500">Repuestos {money(partsCost, ctx.org.currency)} · cotizaciones aprobadas {money(quotesCost, ctx.org.currency)}</p></dd></div>}
              {o.resolution && <div className="sm:col-span-2"><dt className="text-xs text-slate-500">Trabajo realizado</dt><dd className="whitespace-pre-line">{o.resolution}</dd></div>}
            </dl>
            {o.status === "DONE" && (
              <div className="mt-5 grid gap-4 sm:grid-cols-2">
                {[["Ejecutó", o.executorSignatureData, o.executorName], ["Recibió a satisfacción", o.signatureData, o.signedByName]].map(([l, sig, name]) => (
                  <figure key={l} className="rounded-xl border border-slate-200 p-3">
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    {sig && <img src={sig} alt={`Firma de ${name}`} className="h-24 w-full object-contain rounded" style={{ backgroundColor: "#ffffff" }} />}
                    <figcaption className="mt-1 border-t border-slate-200 pt-1 text-xs text-slate-600">{l}: <strong>{name}</strong> · {dateTime(o.signedAt)}</figcaption>
                  </figure>
                ))}
              </div>
            )}
          </Card>
          {open && canWrite && (
            <Card title="Responsable y programación">
              <ActionForm action={planOrder} className="grid items-end gap-3 sm:grid-cols-4">
                <input type="hidden" name="id" value={o.id} />
                <Field label="Asignada a"><select name="assignedToId" defaultValue={o.assignedToId ?? ""} className={input}><option value="">Sin asignar</option>{users.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}</select></Field>
                <Field label="Prioridad"><select name="priority" defaultValue={o.priority} className={input}>{opsOptions("priority")}</select></Field>
                <Field label="Programada para"><input name="scheduledAt" type="date" defaultValue={o.scheduledAt ? dayKey(o.scheduledAt) : ""} className={input} /></Field>
                <SubmitButton className={btn.secondary}>Guardar</SubmitButton>
              </ActionForm>
            </Card>
          )}
          {(used.length > 0 || (working && canWrite)) && (
            <Card title="Repuestos usados" padded={false}>
              {used.length > 0 && (
                <Table head={["Repuesto", "Cantidad", ...(showCost ? ["Costo"] : []), "Movimiento"]}>
                  {used.flatMap((t) => t.lines.map((l) => <tr key={l.id} className={undone.has(t.id) ? "opacity-50" : ""}><td className={td}>{part.get(l.productId)?.name ?? "Producto archivado"}</td><td className={td}>{num(l.doneQty)} {part.get(l.productId)?.unit}</td>{showCost && <td className={`${td} tabular-nums`}>{money(lineCost(l.productId, l.doneQty), ctx.org.currency)}</td>}<td className={`${td} font-mono text-xs`}>{t.number}{undone.has(t.id) && " (devuelto)"}</td></tr>))}
                </Table>
              )}
              {working && canWrite && (options.length === 0 ? <p className="p-4 text-sm text-slate-600">Crea primero los repuestos en Repuestos y herramientas.</p> : (
                <ActionForm action={usePartAction} className="grid items-end gap-3 border-t border-slate-100 p-4 sm:grid-cols-4">
                  <input type="hidden" name="id" value={o.id} />
                  <Field label="Repuesto" className="sm:col-span-2"><select name="productId" required defaultValue="" className={input}><option value="">Selecciona…</option>{options.map((p) => <option key={p.id} value={p.id}>{p.sku} · {p.name} (hay {num(p.stock)})</option>)}</select></Field>
                  <Field label="Cantidad"><input name="quantity" type="number" min="0.001" step="any" defaultValue={1} required className={input} /></Field>
                  <Field label="Sale de"><select name="warehouseId" className={input}>{warehouses.map((w) => <option key={w.id} value={w.id}>{w.name}</option>)}</select></Field>
                  <SubmitButton className={btn.secondary} pendingText="Descontando…">Registrar repuesto</SubmitButton>
                </ActionForm>
              ))}
            </Card>
          )}
          {o.status === "IN_PROGRESS" && canWrite && (
            <Card title="Cerrar con firmas">
              <ActionForm action={completeOrder} className="space-y-4">
                <input type="hidden" name="id" value={o.id} />
                <Field label="Trabajo realizado *"><textarea name="resolution" rows={3} required className={input} /></Field>
                <Field label="Tiempo muerto (min)" hint="Vacío = tiempo desde el inicio del trabajo"><input name="downtimeMinutes" type="number" min="0" className={input} /></Field>
                <div className="grid gap-4 sm:grid-cols-2">
                  <div className="space-y-2"><SignatureField name="executorSignatureData" label="Firma de quien ejecutó *" /><input name="executorName" placeholder="Nombre del técnico" required className={input} /></div>
                  <div className="space-y-2"><SignatureField name="signatureData" label="Firma de quien recibe *" /><input name="signedByName" placeholder="Nombre de quien recibe" required className={input} /></div>
                </div>
                <SubmitButton className={btn.primary} pendingText="Cerrando…">Completar orden</SubmitButton>
              </ActionForm>
            </Card>
          )}
          <Card title="Cotizaciones" padded={false}>
            <Table head={["Proveedor", "Descripción", "Monto", "Estado"]} empty={o.quotes.length === 0}>
              {o.quotes.map((q) => <tr key={q.id}><td className={td}>{q.supplier}</td><td className={td}>{q.description}</td><td className={td}>{money(q.amount, ctx.org.currency)}</td><td className={td}><OpsBadge kind="quoteStatus" value={q.status} /></td></tr>)}
            </Table>
            {canWrite && ["PENDING", "IN_PROGRESS"].includes(o.status) && (
              <ActionForm action={saveQuote} className="grid gap-2 border-t border-slate-100 p-4 sm:grid-cols-4">
                <input type="hidden" name="maintenanceOrderId" value={o.id} />
                <input name="supplier" placeholder="Proveedor" required className={input} />
                <input name="description" placeholder="Descripción" required className={`${input} sm:col-span-2`} />
                <input name="amount" type="number" min="0" placeholder="Monto" required className={input} />
                <SubmitButton className={btn.small}>Agregar cotización</SubmitButton>
              </ActionForm>
            )}
          </Card>
        </div>
        <ActivityTimeline ctx={ctx} entityType="maintenance_order" entityId={o.id} canWrite={false} />
      </div>
    </>
  );
}
