import Link from "@/components/plink";
import { notFound } from "next/navigation";
import { requireModule } from "@/lib/core/context";
import { plain } from "@/lib/core/entities";
import { componentAvailability, productionCost, productionLotPlan, unbuiltQty } from "@/lib/apps/manufacturing";
import { ProduceForm } from "./produce-form";
import { WorkflowBar } from "@/components/workflow-bar";
import { ActivityTimeline } from "@/components/activity";
import { HoldNotice } from "@/components/order-records";
import { productionHold } from "@/lib/apps/custom-chain";
import { TracePanel } from "@/components/trace/trace-panel";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { WorkStep } from "@/components/work-step";
import { orgPeople } from "@/lib/core/members";
import { centerLabel, stepChoices } from "@/lib/apps/work-areas";
import { Badge, btn, Card, Field, input, PageHeader, Table, td } from "@/components/ui";
import { date, money, num } from "@/lib/ui/format";
import { TRANSFER_STATUS } from "@/lib/ui/stock-labels";
import { closeProductionAction, produceAction, unbuildAction, workOrderStep } from "../../actions";

const WO: Record<string, { label: string; tone: string }> = { pending: { label: "Pendiente", tone: "slate" }, in_progress: { label: "En curso", tone: "amber" }, done: { label: "Hecha", tone: "emerald" } };

export default async function ProductionDetail({ params }: PageProps<"/manufacturing/orders/[id]">) {
  const ctx = await requireModule("manufacturing", "manufacturing.read");
  const { id } = await params;
  const mo = await ctx.db.productionOrder.findUnique({ where: { id }, include: { workOrders: { orderBy: { position: "asc" } } } });
  if (!mo) notFound();
  const [product, wh, comps, transfers, centers] = await Promise.all([
    ctx.db.product.findUniqueOrThrow({ where: { id: mo.productId } }),
    ctx.db.warehouse.findUniqueOrThrow({ where: { id: mo.warehouseId } }),
    componentAvailability(ctx, mo.id),
    ctx.db.transfer.findMany({ where: { sourceType: { in: ["production", "unbuild"] }, sourceId: mo.id }, orderBy: { createdAt: "asc" } }),
    ctx.db.workCenter.findMany(),
  ]);
  const areas = new Map(centers.map((c) => [c.id, c])), wc = new Map(centers.map((c) => [c.id, centerLabel(c, areas)]));
  const people = mo.workOrders.length ? await orgPeople(ctx) : [], choices = await stepChoices(ctx, centers, people);
  const cost = ctx.restricted("deny:costs") ? null : await productionCost(ctx, mo.id);
  const salesOrder = mo.salesOrderId && ctx.hasModule("sales") && ctx.can("sales.quotes.read")
    ? await ctx.db.salesOrder.findUnique({ where: { id: mo.salesOrderId }, select: { id: true, number: true, customer: { select: { name: true } } } })
    : null;
  const canReadTransfers = ctx.hasModule("inventory") && ctx.can("inventory.read");
  const canWrite = ctx.can("manufacturing.write");
  const canProduce = ["confirmed", "in_progress"].includes(mo.status) && canWrite;
  const remaining = Math.round((Number(mo.quantity) - Number(mo.producedQty)) * 1000) / 1000;
  const missing = comps.filter((c) => c.missing > 0);
  const canUnbuild = canWrite && Number(mo.producedQty) > 0 && ["in_progress", "done"].includes(mo.status);
  const unbuildable = canUnbuild ? Math.round((Number(mo.producedQty) - (await unbuiltQty(ctx, mo.id, mo.productId))) * 1000) / 1000 : 0;
  const lotPlan = canProduce && remaining > 0 ? await productionLotPlan(ctx, mo.id) : null;
  // Genealogía de esta orden: qué lotes se consumieron y qué lotes salieron (sin costos)
  const links = canReadTransfers ? await ctx.db.lotLink.findMany({ where: { productionOrderId: mo.id }, orderBy: { createdAt: "asc" } }) : [];
  const linkLots = new Map((links.length ? await ctx.db.stockLot.findMany({ where: { id: { in: [...new Set(links.flatMap((l) => [l.consumedLotId, l.producedLotId]).filter((x): x is string => !!x))] } }, select: { id: true, name: true, productId: true } }) : []).map((l) => [l.id, l]));
  const linkProducts = new Map((links.length ? await ctx.db.product.findMany({ where: { id: { in: [...new Set(links.map((l) => l.consumedProductId))] } }, select: { id: true, name: true } }) : []).map((p) => [p.id, p.name]));
  const consumedLots = [...links.filter((l) => l.consumedLotId).reduce((m, l) => m.set(l.consumedLotId!, Math.round(((m.get(l.consumedLotId!) ?? 0) + Number(l.qty)) * 1000) / 1000), new Map<string, number>())];
  const producedLots = [...new Map(links.filter((l) => l.producedLotId).map((l) => [`${l.produceTransferId}|${l.producedLotId}`, l])).values()]
    .reduce((m, l) => m.set(l.producedLotId!, Math.round(((m.get(l.producedLotId!) ?? 0) + Number(l.producedQty)) * 1000) / 1000), new Map<string, number>());

  return (
    <>
      <PageHeader title={`Producción ${mo.number}`} crumbs={[{ label: "Órdenes de producción", href: "/manufacturing/orders" }, { label: mo.number }]}
        subtitle={`${product.name} · ${num(mo.producedQty)}/${num(mo.quantity)} ${product.unit} · planta ${wh.name} · programada ${date(mo.scheduledAt)}${mo.origin ? ` · ${mo.origin}` : ""}`} />
      <HoldNotice text={["done", "canceled"].includes(mo.status) ? null : await productionHold(ctx, mo)} />
      <div className="mb-6"><WorkflowBar ctx={ctx} entityType="production" entity={plain(mo)} /></div>
      <div className="grid gap-6 lg:grid-cols-3">
        <div className="space-y-6 lg:col-span-2">
          <Card title="Componentes" padded={false}>
            <Table head={["Componente", "Requerido", "Consumido", "Disponible en planta", "Abastecimiento previsto", "Estado"]}>
              {comps.map((c) => (
                <tr key={c.id}>
                  <td className={td}>{c.name}</td><td className={td}>{num(c.required)} {c.unit}</td><td className={td}>{num(c.consumed)}</td>
                  <td className={td}>{num(c.available)}{c.pending > 0 && c.reserved > 0 && <p className="text-xs text-slate-400">{num(c.reserved)} apartado por órdenes anteriores</p>}</td>
                  <td className={td}>
                    {c.pending > 0 && c.incoming.map((transfer) => (
                      <p key={transfer.id}>
                        {canReadTransfers ? <Link href={`/inventory/transfers/${transfer.id}`} className="underline">{transfer.number}</Link> : "Transferencia"}
                        {" · "}{num(transfer.quantity)}{" · "}{date(transfer.scheduledAt)}
                      </p>
                    ))}
                    {c.pending > 0 && c.quoted > 0 && <p>{num(c.quoted)} en cotización</p>}
                    {(c.pending <= 0 || (!c.incoming.length && !c.quoted)) && "—"}
                  </td>
                  <td className={td}>{c.pending <= 0 ? <Badge tone="emerald">Consumido</Badge> : c.missing > 0 ? <Badge tone="rose">Faltan hoy {num(c.missing)}</Badge> : <Badge tone="blue">Disponible</Badge>}</td>
                </tr>
              ))}
            </Table>
          </Card>
          {canProduce && remaining > 0 && (
            <Card title="Registrar producción">
              {missing.length > 0 && <p className="mb-3 text-sm text-[var(--ork-pink)]">Faltan componentes para producir todo. Puedes producir parcialmente o abastecer desde <Link href="/manufacturing/planning" className="underline">Planificación</Link>.</p>}
              {lotPlan && (
                <ProduceForm action={produceAction} id={mo.id} quantity={lotPlan.quantity} producedQty={lotPlan.producedQty} remaining={lotPlan.remaining}
                  components={lotPlan.components.map((c) => ({ productId: c.productId, name: c.name, unit: c.unit, tracking: c.tracking, required: c.required, unavailable: c.unavailable, lots: c.lots.map((l) => ({ ...l, expiresAt: l.expiresAt ? l.expiresAt.toISOString() : null })) }))}
                  finished={{ ...lotPlan.finished, suggestedExpiry: lotPlan.finished.suggestedExpiry ? lotPlan.finished.suggestedExpiry.toISOString() : null }} />
              )}
              <details className="mt-4 border-t border-slate-100 pt-3">
                <summary className="cursor-pointer text-sm font-medium">{Number(mo.producedQty) > 0 ? "Terminar con lo producido" : "Cancelar la orden"}</summary>
                <ActionForm action={closeProductionAction} className="mt-3 space-y-3">
                  <input type="hidden" name="id" value={mo.id} />
                  <p className="text-sm text-slate-600">{Number(mo.producedQty) > 0 ? `La orden queda terminada con ${num(mo.producedQty)} de ${num(mo.quantity)} y deja de pedir los materiales que faltaban.` : "No se ha producido nada: la orden se cancela y libera sus materiales."}</p>
                  <Field label="Motivo *"><input name="reason" required placeholder="El cliente redujo el pedido, se acabó el material…" className={input} /></Field>
                  <SubmitButton className={btn.danger} pendingText="Cerrando…">{Number(mo.producedQty) > 0 ? "Terminar orden" : "Cancelar orden"}</SubmitButton>
                </ActionForm>
              </details>
            </Card>
          )}
          {unbuildable > 0 && (
            <Card title="Desarmar">
              <p className="mb-3 text-sm text-slate-600">Saca terminado de la planta y devuelve sus componentes al inventario (devoluciones, reprocesos o producción mal registrada). Disponible: {num(unbuildable)} {product.unit}.</p>
              <ActionForm action={unbuildAction} className="flex flex-wrap items-center gap-3">
                <input type="hidden" name="id" value={mo.id} />
                <input name="quantity" type="number" step="any" min="0.001" max={unbuildable} defaultValue={1} required className="w-32 rounded-full border border-slate-300 px-3 py-2 text-sm" aria-label="Cantidad a desarmar" />
                <SubmitButton className={btn.secondary} pendingText="Desarmando…">Desarmar</SubmitButton>
              </ActionForm>
            </Card>
          )}
          {mo.workOrders.length > 0 && (
            <Card title="Órdenes de trabajo" padded={false}>
              <Table head={["Operación", "Centro de trabajo", "Esperado", "Real", "Estado", ""]}>
                {mo.workOrders.map((w) => (
                  <tr key={w.id}>
                    <td className={td}>{w.name}</td><td className={td}>{wc.get(w.workCenterId)}{w.machineId && <p className="text-xs text-slate-500">{areas.get(w.machineId)?.name}</p>}</td><td className={td}>{w.expectedMinutes} min</td><td className={td}>{w.realMinutes ? `${w.realMinutes} min` : "—"}</td>
                    <td className={td}><Badge tone={WO[w.status].tone}>{WO[w.status].label}</Badge>{w.operatorId && <p className="mt-0.5 text-xs text-slate-500">{people.find((p) => p.id === w.operatorId)?.name}</p>}</td>
                    <td className={td}>{canWrite && ["confirmed", "in_progress"].includes(mo.status) && w.status !== "done" && (
                      <WorkStep action={workOrderStep} id={w.id} productionId={mo.id} op={w.status === "pending" ? "start" : "finish"} me={ctx.user.id} {...choices(w.workCenterId)} />
                    )}</td>
                  </tr>
                ))}
              </Table>
            </Card>
          )}
          {(consumedLots.length > 0 || producedLots.size > 0) && (
            <Card title="Lotes de esta orden">
              <div className="grid gap-4 text-sm sm:grid-cols-2">
                <div>
                  <p className="mb-1 text-xs font-semibold uppercase tracking-[0.12em] text-slate-500">Consumidos</p>
                  {consumedLots.length ? consumedLots.map(([id, q]) => <p key={id}><Link href={`/inventory/lots/${id}`} className="font-mono text-xs text-[var(--ork-violet)] hover:underline">{linkLots.get(id)?.name}</Link> · {linkProducts.get(linkLots.get(id)?.productId ?? "") ?? ""} · {num(q)}</p>) : <p className="text-slate-500">Sin lotes</p>}
                </div>
                <div>
                  <p className="mb-1 text-xs font-semibold uppercase tracking-[0.12em] text-slate-500">Producidos</p>
                  {producedLots.size ? [...producedLots].map(([id, q]) => <p key={id}><Link href={`/inventory/lots/${id}`} className="font-mono text-xs text-[var(--ork-violet)] hover:underline">{linkLots.get(id)?.name}</Link> · {num(q)} {product.unit}</p>) : <p className="text-slate-500">Sin lote</p>}
                </div>
              </div>
            </Card>
          )}
          {transfers.length > 0 && (
            <Card title="Movimientos de inventario">
              {transfers.map((t) => <p key={t.id} className="text-sm">{canReadTransfers ? <Link href={`/inventory/transfers/${t.id}`} className="font-mono text-xs font-semibold text-[var(--ork-violet)] underline">{t.number}</Link> : <span className="font-mono text-xs font-semibold">{t.number}</span>} <Badge tone={TRANSFER_STATUS[t.status].tone}>{TRANSFER_STATUS[t.status].label}</Badge></p>)}
            </Card>
          )}
        </div>
        <div className="space-y-6">
          {cost && (
            <Card title="Costo de producción">
              <dl className="space-y-1 text-sm">
                <div className="flex justify-between"><dt className="text-slate-500">Materiales previstos</dt><dd className="tabular-nums">{money(cost.materialsPlanned, ctx.org.currency)}</dd></div>
                {Number(mo.producedQty) > 0 && <div className="flex justify-between"><dt className="text-slate-500">Materiales consumidos</dt><dd className="tabular-nums">{money(cost.materialsUsed, ctx.org.currency)}</dd></div>}
                {mo.workOrders.length > 0 && <div className="flex justify-between"><dt className="text-slate-500">Mano de obra y máquina</dt><dd className="tabular-nums">{money(cost.laborReal, ctx.org.currency)}</dd></div>}
                <div className="flex justify-between border-t border-slate-100 pt-1"><dt className="text-slate-500">Costo previsto por {product.unit}</dt><dd className="tabular-nums">{money(cost.unitPlanned, ctx.org.currency)}</dd></div>
                {cost.unitReal !== null && <div className="flex justify-between font-medium"><dt>Costo real por {product.unit} (materiales + mano de obra)</dt><dd className="tabular-nums">{money(cost.unitReal, ctx.org.currency)}</dd></div>}
                {cost.unitInventory !== null && mo.workOrders.length > 0 && <div className="flex justify-between"><dt className="text-slate-500">Costo que entra al inventario por {product.unit} (solo materiales)</dt><dd className="tabular-nums">{money(cost.unitInventory, ctx.org.currency)}</dd></div>}
              </dl>
              <p className="mt-2 text-xs text-slate-400">Materiales al costo de cada componente; mano de obra con los minutos trabajados en cada operación y el costo por hora de su centro de trabajo. Al inventario solo entran los materiales: la mano de obra ya se paga en la nómina.</p>
            </Card>
          )}
          {salesOrder && <p className="text-sm text-slate-500">Para el pedido <Link href={`/sales/orders/${salesOrder.id}`} className="font-mono font-semibold text-[var(--ork-violet)] underline">{salesOrder.number}</Link> · {salesOrder.customer.name}</p>}
          <TracePanel ctx={ctx} kind="production" id={mo.id} />
          <ActivityTimeline ctx={ctx} entityType="production" entityId={mo.id} canWrite={canWrite} />
        </div>
      </div>
    </>
  );
}
