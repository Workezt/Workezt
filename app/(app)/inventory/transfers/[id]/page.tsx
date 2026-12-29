import { DispatchScanner } from "./dispatch-scanner";
import Link from "@/components/plink";
import { notFound } from "next/navigation";
import { requireModule } from "@/lib/core/context";
import { canSeeTransfer } from "@/lib/apps/crm";
import { canReceiveAt, isReversible, qtyAt, receiverNames } from "@/lib/apps/stock";
import { isTracked } from "@/lib/apps/lots";
import { ENTITIES } from "@/lib/core/entities";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { Badge, btn, Card, Field, input, PageHeader, Table, td } from "@/components/ui";
import { dateTime, num } from "@/lib/ui/format";
import { OP_KIND, TRANSFER_STATUS } from "@/lib/ui/stock-labels";
import { saveDeliveryProof, transferAction, validateTransferAction } from "../../actions";
import { SignatureField } from "@/components/signature-field";
import { HoldNotice } from "@/components/order-records";
import { deliveryHold } from "@/lib/apps/custom-chain";
import { TracePanel } from "@/components/trace/trace-panel";

const SOURCE: Record<string, string> = { purchase_order: "purchase_order", sales_order: "sales_order", production: "production" };
/** Qué se escanea según el tipo de operación (como la app Barcode de Odoo). */
const SCAN_NOUN: Record<string, string> = { DELIVERY: "despacho", RECEIPT: "recepción", INTERNAL: "transferencia" };

export default async function TransferDetail({ params, searchParams }: PageProps<"/inventory/transfers/[id]">) {
  const ctx = await requireModule("inventory", "inventory.read");
  const { id } = await params;
  const t = await ctx.db.transfer.findUnique({ where: { id }, include: { lines: true, operationType: { include: { warehouse: true } } } });
  if (!t || !(await canSeeTransfer(ctx, t.id))) notFound();
  const [src, dest, products, backorders] = await Promise.all([
    ctx.db.location.findUniqueOrThrow({ where: { id: t.srcLocationId }, include: { warehouse: true } }),
    ctx.db.location.findUniqueOrThrow({ where: { id: t.destLocationId }, include: { warehouse: true } }),
    ctx.db.product.findMany({ where: { id: { in: t.lines.map((l) => l.productId) } } }),
    t.sourceId ? ctx.db.transfer.findMany({ where: { id: { not: t.id }, OR: [{ sourceType: t.sourceType, sourceId: t.sourceId }, ...(["transit", "reversal"].includes(t.sourceType ?? "") ? [{ id: t.sourceId }] : []), { sourceType: { in: ["transit", "reversal"] }, sourceId: t.id }] }, orderBy: { createdAt: "asc" } }) : ctx.db.transfer.findMany({ where: { sourceType: { in: ["transit", "reversal"] }, sourceId: t.id }, orderBy: { createdAt: "asc" } }),
  ]);
  const place = (l: typeof src) => (l.warehouse ? `${l.warehouse.code} · ${l.warehouse.name}` : l.name.replace("Virtual / ", ""));
  const pmap = new Map(products.map((p) => [p.id, p]));
  const open = !["done", "canceled"].includes(t.status);
  // Lotes disponibles en el origen para las líneas con seguimiento (orden FEFO)
  const trackedIds = products.filter((p) => isTracked(p.tracking)).map((p) => p.id);
  const srcLots = open && trackedIds.length && src.kind === "INTERNAL"
    ? await ctx.db.lotQuant.findMany({ where: { productId: { in: trackedIds }, locationId: src.id, quantity: { gt: 0 } }, include: { lot: true } })
    : [];
  srcLots.sort((a, b) => (a.lot.expiresAt?.getTime() ?? Infinity) - (b.lot.expiresAt?.getTime() ?? Infinity) || a.lot.createdAt.getTime() - b.lot.createdAt.getTime());
  const lotHint = (productId: string) => srcLots.filter((q) => q.productId === productId).slice(0, 6).map((q) => `${q.lot.name}: ${num(q.quantity)}${q.lot.expiresAt ? ` (vence ${dateTime(q.lot.expiresAt).split(",")[0]})` : ""}`).join(" · ");
  const doneLots = (l: { lots: unknown }) => (Array.isArray(l.lots) ? (l.lots as { lotId: string; name: string; qty: number }[]) : []);
  // En camino se propone todo lo despachado; desde una bodega, lo que hay
  const avail = new Map(await Promise.all(t.lines.map(async (l) => [l.id, src.kind === "INTERNAL" ? await qtyAt(ctx, l.productId, src.id) : null] as const)));
  const canWrite = ctx.can("inventory.write");
  const arriving = open && t.sourceType === "transit";
  const betweenWarehouses = src.kind === "INTERNAL" && dest.kind === "INTERNAL";
  // Bodega con responsables: solo ellos confirman lo que llega; los demás solo pueden despacharlo en camino
  const receiver = dest.kind === "INTERNAL" && (arriving || betweenWarehouses) && !canReceiveAt(ctx, dest.warehouse) ? await receiverNames(ctx, dest.warehouse!.receiverIds) : "";
  // Y solo ellos despachan lo que sale de su bodega (salvo lo que ya va en camino o lo consume producción)
  const dispatcher = open && !arriving && src.kind === "INTERNAL" && dest.kind !== "PRODUCTION" && t.sourceType !== "pos_order" && !canReceiveAt(ctx, src.warehouse) ? await receiverNames(ctx, src.warehouse!.receiverIds) : "";
  const canReverse = canWrite && isReversible(t, src.kind, dest.kind) && !backorders.some((b) => b.sourceType === "reversal" && b.sourceId === t.id && b.status === "done");
  const scanNoun = SCAN_NOUN[t.operationType.kind];
  const canScan = open && canWrite && !dispatcher && !!scanNoun && t.lines.length > 0;
  const scanning = canScan && (await searchParams).modo === "escaneo";
  const sourceEntity = t.sourceType && SOURCE[t.sourceType] ? ENTITIES[SOURCE[t.sourceType]] : null;
  const isDelivery = t.operationType.kind === "DELIVERY";
  const proof = isDelivery ? await ctx.db.deliveryProof.findUnique({ where: { transferId: t.id } }) : null;

  return (
    <>
      <PageHeader title={t.number} crumbs={[{ label: "Transferencias", href: "/inventory/transfers" }, { label: t.number }]}
        subtitle={<span className="flex flex-wrap items-center gap-2">{OP_KIND[t.operationType.kind]} · {t.operationType.warehouse.name} <Badge tone={arriving ? "amber" : TRANSFER_STATUS[t.status].tone}>{arriving ? "En camino" : TRANSFER_STATUS[t.status].label}</Badge></span>}
        actions={<>
          <a href={`/print/transfers/${t.id}`} target="_blank" className={btn.secondary}>Imprimir remisión</a>
          {canReverse && <ActionForm action={transferAction}><input type="hidden" name="id" value={t.id} /><input type="hidden" name="op" value="reverse" /><SubmitButton className={btn.secondary} pendingText="Deshaciendo…">Deshacer</SubmitButton></ActionForm>}
          {open && canWrite && <>
            {canScan && <Link href={scanning ? `/inventory/transfers/${t.id}` : `/inventory/transfers/${t.id}?modo=escaneo`} className={scanning ? btn.secondary : btn.primary}>
              {scanning ? "Modo manual" : `Escanear ${scanNoun}`}
            </Link>}
            {src.kind === "INTERNAL" && <ActionForm action={transferAction}><input type="hidden" name="id" value={t.id} /><input type="hidden" name="op" value="check" /><SubmitButton className={btn.secondary} pendingText="Revisando…">Comprobar disponibilidad</SubmitButton></ActionForm>}
            {!arriving && <ActionForm action={transferAction}><input type="hidden" name="id" value={t.id} /><input type="hidden" name="op" value="cancel" /><SubmitButton className={btn.danger} pendingText="Cancelando…">Cancelar</SubmitButton></ActionForm>}
          </>}
        </>} />
      <HoldNotice text={open && isDelivery && t.sourceType === "sales_order" && t.sourceId ? await deliveryHold(ctx, t.sourceId, t.lines) : null} />
      {arriving && <p className="mb-4 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">La mercancía ya salió y va en camino a <b>{dest.warehouse?.name ?? dest.name}</b>. {receiver ? <>Solo <b>{receiver}</b> puede confirmar la llegada.</> : "Cuando llegue, escribe lo que recibiste y confirma."}</p>}
      <div className="mb-6 grid gap-3 sm:grid-cols-4">
        {[["Desde", place(src)], ["Hacia", place(dest)], ["Origen", t.origin ?? "—"], [t.doneAt ? "Validada" : "Programada", dateTime(t.doneAt ?? t.scheduledAt)]].map(([k, v]) => (
          <div key={k} className="rounded-2xl border border-[var(--ork-rule)] bg-white/90 p-4"><p className="text-[11px] uppercase tracking-[0.12em] text-slate-500">{k}</p><p className="mt-1 text-sm font-medium">{v}</p></div>
        ))}
      </div>
      {sourceEntity && t.sourceId && <p className="mb-4 text-sm">Documento: <Link className="font-medium text-[var(--ork-violet)] underline" href={sourceEntity.path(t.sourceId)}>{sourceEntity.label} {t.origin}</Link>{t.partnerName ? ` · ${t.partnerName}` : ""}</p>}
      {scanning ? (
        <Card title={`Escaneo de ${scanNoun}`}>
          <DispatchScanner id={t.id} noun={scanNoun} strict={t.operationType.kind === "DELIVERY"} lines={t.lines.map((line) => {
            const product = pmap.get(line.productId);
            return {
              id: line.id, productId: line.productId, name: product?.name ?? "Producto",
              sku: product?.sku ?? "", barcode: product?.barcode ?? null, unit: product?.unit ?? "",
              pending: Math.max(0, Number(line.quantity) - Number(line.doneQty)),
            };
          })} />
        </Card>
      ) : <Card title="Productos" padded={false}>
        <ActionForm action={validateTransferAction}>
          <input type="hidden" name="id" value={t.id} />
          <Table head={["Producto", arriving ? "Enviado" : "Pedido", ...(src.kind === "INTERNAL" && open ? ["Disponible en origen"] : []), arriving ? "¿Cuánto llegó?" : open ? "Cantidad a mover" : "Hecho"]}>
            {t.lines.map((l) => {
              const p = pmap.get(l.productId);
              const a = avail.get(l.id);
              const pending = Number(l.quantity) - Number(l.doneQty);
              return (
                <tr key={l.id}>
                  <td className={td}><p className="font-medium">{p?.name}</p><p className="text-xs text-slate-400">{p?.sku}{l.description && l.description !== p?.name ? ` · ${l.description}` : ""}</p>
                    {isTracked(p?.tracking) && open && canWrite && (
                      <div className="mt-2 space-y-1">
                        <input name={`lots_${l.id}`} aria-label={`${p?.tracking === "serial" ? "Números de serie" : "Lotes"} de ${p?.name}`}
                          placeholder={arriving ? "Automático (los que se enviaron)" : src.kind === "INTERNAL" ? "Automático (vence primero)" : p?.tracking === "serial" ? `Automático: ${t.number}-0001…` : `Automático: lote ${t.number}`}
                          className="w-full rounded-md border border-slate-300 px-2 py-1 font-mono text-xs" />
                        <p className="text-[11px] text-slate-500">{p?.tracking === "serial" ? "Series separadas por coma." : "Ej. L001:5, L002:3."}{src.kind === "INTERNAL" && lotHint(l.productId) ? ` Disponibles: ${lotHint(l.productId)}` : ""}</p>
                        {src.kind !== "INTERNAL" && !arriving && p?.tracking === "lot" && <label className="flex items-center gap-2 text-[11px] text-slate-500">Vence <input type="date" name={`lotexp_${l.id}`} className="rounded border border-slate-300 px-1 py-0.5 text-xs" /></label>}
                      </div>
                    )}
                    {doneLots(l).length > 0 && <p className="mt-1 flex flex-wrap gap-1">{doneLots(l).map((x, i) => <Link key={`${x.lotId}-${i}`} href={`/inventory/lots/${x.lotId}`} className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[11px] text-slate-700 hover:underline">{x.name}{p?.tracking !== "serial" ? ` · ${num(x.qty)}` : ""}</Link>)}</p>}
                  </td>
                  <td className={td}>{num(l.quantity)} {p?.unit}</td>
                  {src.kind === "INTERNAL" && open && <td className={`${td} ${a !== null && a! < pending ? "font-semibold text-[var(--ork-pink)]" : ""}`}>{num(a)}</td>}
                  <td className={td}>{open ? (() => {
                    // Propone lo que realmente se puede mover: mín(pendiente, disponible en origen)
                    const proposal = a === null || a === undefined ? pending : Math.max(0, Math.min(pending, a));
                    return (
                      <span className="flex items-center gap-2">
                        <input name={`done_${l.id}`} type="number" step="any" min="0" max={pending} defaultValue={proposal} className="w-28 rounded-md border border-slate-300 px-2 py-1 text-sm" aria-label="Cantidad a mover" />
                        {proposal < pending && <span className="text-xs text-amber-800">{proposal === 0 ? "sin existencia" : `faltan ${num(pending - proposal)}`}</span>}
                      </span>
                    );
                  })() : num(l.doneQty)}</td>
                </tr>
              );
            })}
          </Table>
          {dispatcher && <p className="border-t border-slate-100 p-4 text-sm text-stone-600">Esta bodega la maneja <b>{dispatcher}</b>: solo esa persona despacha lo que sale de aquí. Ya le avisamos.</p>}
          {open && canWrite && !(arriving && receiver) && !dispatcher && (
            <div className="flex items-center justify-between gap-4 border-t border-slate-100 p-4">
              <p className="text-xs text-slate-500">{receiver ? <>Esta bodega la recibe <b>{receiver}</b>: despáchalo en camino y esa persona confirma la llegada.</> : arriving ? "Si llegó menos, lo que falta sigue en camino hasta que lo recibas, lo devuelvas o lo reportes perdido." : "Si mueves menos de lo pedido, lo que falta queda en otra transferencia pendiente."}</p>
              <div className="flex flex-wrap justify-end gap-2">
                {receiver
                  ? <button name="op" value="dispatch" className={btn.primary}>Despachar en camino</button>
                  : <>
                    <SubmitButton className={btn.primary} pendingText="Guardando…">{arriving ? "Confirmar llegada" : betweenWarehouses ? "Ya llegó: validar" : "Validar"}</SubmitButton>
                    {betweenWarehouses && <button name="op" value="dispatch" className={btn.secondary}>Despachar en camino</button>}
                  </>}
              </div>
            </div>
          )}
        </ActionForm>
      </Card>}
      {arriving && canWrite && !receiver && (
        <Card title="¿No llegó todo?" className="mt-6">
          <p className="mb-3 text-sm text-stone-600">Primero confirma lo que sí llegó. Después cierra aquí lo que falta: se aplica a todo lo que sigue en camino en este documento.</p>
          <div className="flex flex-wrap gap-3">
            <ActionForm action={transferAction}><input type="hidden" name="id" value={t.id} /><input type="hidden" name="op" value="return" /><SubmitButton className={btn.secondary}>Volvió al origen</SubmitButton></ActionForm>
            <ActionForm action={transferAction} className="flex flex-wrap gap-2"><input type="hidden" name="id" value={t.id} /><input type="hidden" name="op" value="lost" /><input name="note" required maxLength={120} aria-label="Qué pasó con la mercancía" placeholder="¿Qué pasó? Robo, caja rota…" className="rounded-lg border border-stone-300 px-3 py-1.5 text-sm" /><SubmitButton className={btn.danger}>Dar por perdido</SubmitButton></ActionForm>
          </div>
        </Card>
      )}
      {isDelivery && (
        <section id="comprobante" className="mt-6 scroll-mt-24">
          <Card title="Comprobante de entrega" actions={proof && <a href={`/print/delivery-proof/${proof.id}`} target="_blank" className={btn.small}>Imprimir comprobante</a>}>
            {proof ? (
              <div className="grid gap-5 sm:grid-cols-[1fr_auto]">
                <dl className="grid gap-3 text-sm sm:grid-cols-2">
                  <div><dt className="text-xs text-slate-500">Comprobante</dt><dd className="font-mono font-semibold">{proof.number}</dd></div>
                  <div><dt className="text-xs text-slate-500">Recibido</dt><dd>{dateTime(proof.deliveredAt)}</dd></div>
                  <div><dt className="text-xs text-slate-500">Recibió</dt><dd className="font-semibold">{proof.receivedByName}</dd></div>
                  <div><dt className="text-xs text-slate-500">Documento</dt><dd>{proof.receivedByDocument ?? "—"}</dd></div>
                  {proof.notes && <div className="sm:col-span-2"><dt className="text-xs text-slate-500">Observaciones</dt><dd>{proof.notes}</dd></div>}
                </dl>
                <figure className="rounded-xl border border-[var(--ork-rule)] bg-white p-2">
                  {/* eslint-disable-next-line @next/next/no-img-element -- firma guardada como data URL */}
                  <img src={proof.signatureData} alt={`Firma de ${proof.receivedByName}`} className="h-24 w-56 object-contain rounded" style={{ backgroundColor: "#ffffff" }} />
                  <figcaption className="mt-1 text-center text-[11px] text-slate-500">Firma de quien recibe</figcaption>
                </figure>
              </div>
            ) : t.status !== "done" ? (
              <p className="text-sm text-slate-500">Cuando valides la entrega podrás registrar aquí quién recibió la mercancía, con su firma en pantalla (tableta o celular del conductor).</p>
            ) : canWrite ? (
              <ActionForm action={saveDeliveryProof} className="grid gap-4 sm:grid-cols-2">
                <input type="hidden" name="transferId" value={t.id} />
                <Field label="Nombre de quien recibe"><input name="receivedByName" required minLength={3} maxLength={120} autoComplete="off" className={input} /></Field>
                <Field label="Documento (opcional)"><input name="receivedByDocument" maxLength={40} autoComplete="off" className={input} /></Field>
                <div className="sm:col-span-2"><SignatureField name="signature" label="Firma de quien recibe" /></div>
                <Field label="Observaciones (opcional)" className="sm:col-span-2"><textarea name="notes" rows={2} maxLength={1000} placeholder="Estado de la mercancía, novedades…" className={input} /></Field>
                <div className="sm:col-span-2"><SubmitButton className={btn.primary} pendingText="Guardando…">Registrar comprobante</SubmitButton></div>
              </ActionForm>
            ) : (
              <p className="text-sm text-slate-500">Aún no se ha registrado quién recibió esta entrega.</p>
            )}
          </Card>
        </section>
      )}
      {t.sourceType === "sales_order" && <TracePanel ctx={ctx} kind="delivery" id={t.id} className="mt-6" />}
      {backorders.length > 0 && (
        <Card title="Transferencias relacionadas" className="mt-6" padded={false}>
          <ul className="divide-y divide-slate-100 text-sm">
            {backorders.map((b) => <li key={b.id} className="flex justify-between px-5 py-2"><Link href={`/inventory/transfers/${b.id}`} className="font-mono text-xs hover:underline">{b.number}</Link><Badge tone={TRANSFER_STATUS[b.status].tone}>{TRANSFER_STATUS[b.status].label}</Badge></li>)}
          </ul>
        </Card>
      )}
    </>
  );
}
