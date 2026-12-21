import { isPastDue } from "@/lib/apps/aging";
import Link from "@/components/plink";
import { notFound } from "next/navigation";
import { requireModule } from "@/lib/core/context";
import { getFieldDefs } from "@/lib/core/custom-fields";
import { CustomFieldValues } from "@/components/custom-fields";
import { InfoList } from "@/components/partner-fields";
import { getProfile, ID_TYPE_LABEL, VAT_REGIMES } from "@/lib/apps/tax/fiscal";
import { ActivityTimeline } from "@/components/activity";
import { Badge, btn, Card, PageHeader, Table, td } from "@/components/ui";
import { Kpi, since } from "@/components/partner-ui";
import { emptySupplierStats, onTimePct, suppliedProducts, supplierStats } from "@/lib/apps/partners";
import { date, money, num } from "@/lib/ui/format";
import { RowAction } from "@/components/row-action";
import { setSupplierActive } from "../../../ops-actions";

const PO: Record<string, [string, string]> = {
  draft: ["Solicitud", "slate"], sent: ["Enviada", "blue"], to_approve: ["Por aprobar", "amber"],
  purchase: ["Confirmada", "violet"], received: ["Recibida", "emerald"], canceled: ["Cancelada", "slate"],
};
const RECEIPT: Record<string, string> = { none: "Sin recibir", partial: "Recibida en parte", full: "Recibida" };

/** Ficha del proveedor: lo que le compro, lo pendiente, lo que le debo y los productos que me suministra. */
export default async function SupplierDetail({ params }: PageProps<"/purchasing/suppliers/[id]">) {
  const ctx = await requireModule("purchasing", "purchasing.read");
  const { id } = await params;
  const s = await ctx.db.supplier.findUnique({ where: { id } });
  if (!s) notFound();
  const canWrite = ctx.can("purchasing.write");
  const invoicing = ctx.hasModule("invoicing") && ctx.can("invoicing.read");
  const quality = ctx.hasModule("quality") && ctx.can("quality.read");
  const hideCost = ctx.restricted("deny:costs");
  const cur = ctx.org.currency;

  // La cuenta bancaria solo la ven quienes pagan o compran
  const hideBank = !canWrite && !(ctx.hasModule("invoicing") && ctx.can("invoicing.write"));
  const [stats, orders, bills, products, ncs, defs, terms, rut] = await Promise.all([
    supplierStats(ctx, [id], { invoicing }),
    ctx.db.purchaseOrder.findMany({ where: { supplierId: id }, orderBy: { createdAt: "desc" }, take: 10, select: { id: true, number: true, status: true, receiptStatus: true, total: true, createdAt: true, expectedAt: true } }),
    invoicing ? ctx.db.bill.findMany({ where: { supplierId: id, status: { not: "void" } }, orderBy: { issuedAt: "desc" }, take: 8 }) : [],
    ctx.hasModule("products") ? suppliedProducts(ctx, id) : [],
    quality ? ctx.db.nonconformity.findMany({ where: { supplierId: id }, orderBy: { createdAt: "desc" }, take: 5, select: { id: true, code: true, title: true, status: true, createdAt: true } }) : [],
    getFieldDefs(ctx.db, "supplier"),
    ctx.db.paymentTerm.findMany({ where: { active: true, customerId: null }, orderBy: { name: "asc" }, select: { id: true, name: true } }),
    getProfile(ctx, "supplier", id),
  ]);
  const st = stats.get(id) ?? emptySupplierStats();
  const term = terms.find((t) => t.id === s.paymentTermId);
  const now = new Date();
  const pct = onTimePct(st);
  const late = orders.filter((o) => o.status === "purchase" && o.receiptStatus !== "full" && o.expectedAt && o.expectedAt < now).length;

  return (
    <>
      <PageHeader title={s.name} subtitle={[s.taxId && `NIT ${s.taxId}`, s.email, s.phone, term && `Pago: ${term.name}`].filter(Boolean).join(" · ") || "Proveedor"}
        crumbs={[{ label: "Proveedores", href: "/purchasing/suppliers" }, { label: s.name }]}
        actions={<>
          {ctx.hasModule("tax") && ctx.can("tax.read") && <Link href={`/tax/partners/supplier/${s.id}`} className={btn.secondary}>Datos tributarios</Link>}
          {canWrite && <RowAction action={setSupplierActive} fields={{ id: s.id, active: s.active ? "0" : "1" }} label={s.active ? "Archivar" : "Restaurar"} tone={s.active ? "danger" : "small"} />}
          {canWrite && s.active && <Link href={`/purchasing/orders/new?supplierId=${s.id}`} className={btn.primary}>Nueva orden de compra</Link>}
        </>} />
      {!s.active && <p className="mb-4 rounded-xl border border-amber-200 bg-amber-50 px-4 py-2 text-sm text-amber-800">Proveedor archivado: no aparece para compras nuevas. Su historial se conserva.</p>}

      <div className="mb-6 grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
        <Kpi label={hideCost ? "Órdenes 12 meses" : "Compras 12 meses"} value={hideCost ? num(st.orders12m) : money(st.purchased12m, cur)} hint={st.orders12m ? `${num(st.orders12m)} orden${st.orders12m === 1 ? "" : "es"} confirmada${st.orders12m === 1 ? "" : "s"}` : "Sin compras este año"} />
        <Kpi label="Última compra" value={since(st.lastPurchase)} hint={st.lastPurchase ? date(st.lastPurchase) : "Nunca"} />
        <Kpi label="Por recibir" value={st.toReceive ? `${st.toReceive} orden${st.toReceive === 1 ? "" : "es"}` : "Nada"} tone={late ? "bad" : st.toReceive ? "warn" : "good"} hint={late ? `${late} atrasada${late === 1 ? "" : "s"}` : st.toReceive ? "A tiempo" : "Todo recibido"} />
        <Kpi label="Entregas a tiempo" value={pct === null ? "—" : `${pct}%`} tone={pct === null ? "" : pct >= 90 ? "good" : pct >= 70 ? "warn" : "bad"}
          hint={pct === null ? "Sin órdenes con fecha prevista" : `${num(st.onTime)} de ${num(st.measured)} en 12 meses${st.avgDelay ? ` · tardías llegan ${num(st.avgDelay)} días tarde` : ""}`} />
        {invoicing
          ? <Kpi label="Le debes" value={money(st.payable, cur)} tone={st.overdue > 0 ? "bad" : ""} hint={st.overdue > 0 ? `${money(st.overdue, cur)} vencido` : st.payable ? "Al día" : "Sin saldo"} />
          : <Kpi label="Órdenes abiertas" value={num(st.openOrders)} />}
      </div>

      <div className="grid gap-6 lg:grid-cols-3">
        <div className="space-y-6 lg:col-span-2">
          <Card title="Órdenes de compra" padded={false} actions={orders.length ? <Link href={`/purchasing/orders?q=${encodeURIComponent(s.name)}`} className="text-sm font-medium text-[var(--ork-violet)] hover:underline">Ver todas</Link> : undefined}>
            <Table head={["Número", "Estado", "Recepción", ...(hideCost ? [] : ["Total"]), "Fecha"]} empty={orders.length === 0}>
              {orders.map((o) => {
                const overdue = o.status === "purchase" && o.receiptStatus !== "full" && o.expectedAt && o.expectedAt < now;
                return (
                  <tr key={o.id}>
                    <td className={td}><Link href={`/purchasing/orders/${o.id}`} className="font-medium hover:underline">{o.number}</Link></td>
                    <td className={td}><Badge tone={PO[o.status]?.[1]}>{PO[o.status]?.[0] ?? o.status}</Badge></td>
                    <td className={td}>{["purchase", "received"].includes(o.status) ? <span className={overdue ? "font-medium text-rose-700" : ""}>{RECEIPT[o.receiptStatus] ?? o.receiptStatus}{overdue && o.expectedAt ? ` · atrasada desde ${date(o.expectedAt)}` : o.receiptStatus !== "full" && o.expectedAt ? ` · llega ${date(o.expectedAt)}` : ""}</span> : "—"}</td>
                    {!hideCost && <td className={td}>{money(o.total, cur)}</td>}
                    <td className={td}>{date(o.createdAt)}</td>
                  </tr>
                );
              })}
            </Table>
          </Card>

          {ctx.hasModule("products") && (
            <Card title={`Productos que suministra · ${products.length}`} padded={false}>
              <Table head={["Producto", "Existencia", ...(hideCost ? [] : ["Último precio"]), "Comprado"]} empty={products.length === 0}>
                {products.map((p) => (
                  <tr key={p.id}>
                    <td className={td}><Link href={`/products/${p.id}`} className="font-medium hover:underline">{p.name}</Link> <span className="font-mono text-xs text-stone-500">{p.sku}</span>{p.isDefault && <span className="ml-2 rounded-full bg-[var(--ork-violet)]/10 px-2 py-0.5 text-[11px] text-[var(--ork-violet)]">Proveedor por defecto</span>}</td>
                    <td className={td}>{num(p.stock)} {p.unit}</td>
                    {!hideCost && <td className={td}>{p.last ? <>{money(p.last.price, cur)}<span className="block text-xs text-stone-500">{date(p.last.at)}</span></> : "—"}</td>}
                    <td className={td}>{p.last ? `${num(p.last.qty)} ${p.unit}` : "—"}</td>
                  </tr>
                ))}
              </Table>
              {products.length === 0 && <p className="px-5 pb-4 text-xs text-stone-500">Aparecen los productos que tienen a este proveedor por defecto y los que se le han comprado.</p>}
            </Card>
          )}

          {invoicing && (
            <Card title="Facturas del proveedor" padded={false}>
              <Table head={["Número", "Total", "Saldo", "Vence"]} empty={bills.length === 0}>
                {bills.map((b) => {
                  const due = b.status === "posted" && Number(b.balance) > 0 && isPastDue(b.dueDate, now);
                  return (
                    <tr key={b.id}>
                      <td className={td}>{b.number}{b.supplierRef && <span className="block text-xs text-stone-500">Ref. {b.supplierRef}</span>}</td>
                      <td className={td}>{money(b.total, cur)}</td>
                      <td className={td}>{b.status === "paid" ? <Badge tone="emerald">Pagada</Badge> : money(b.balance, cur)}</td>
                      <td className={`${td} ${due ? "font-medium text-rose-700" : ""}`}>{date(b.dueDate)}{due && " · vencida"}</td>
                    </tr>
                  );
                })}
              </Table>
            </Card>
          )}

          {quality && ncs.length > 0 && (
            <Card title="No conformidades" padded={false}>
              <Table head={["Código", "Título", "Estado", "Fecha"]}>
                {ncs.map((n) => <tr key={n.id}><td className={td}>{n.code}</td><td className={td}>{n.title}</td><td className={td}><Badge tone={n.status === "closed" ? "emerald" : "amber"}>{n.status === "closed" ? "Cerrada" : "Abierta"}</Badge></td><td className={td}>{date(n.createdAt)}</td></tr>)}
              </Table>
            </Card>
          )}
        </div>

        <div className="space-y-6">
          <Card title="Datos del proveedor" actions={canWrite ? <Link href={`/purchasing/suppliers/${s.id}/edit`} className={btn.small}>Editar</Link> : undefined}>
            <InfoList items={[
              ["Razón social", rut?.legalName],
              ["Documento", rut ? `${ID_TYPE_LABEL[rut.idType] ?? "Documento"} ${rut.idNumber}${rut.dv ? `-${rut.dv}` : ""}` : s.taxId],
              ["Régimen de IVA", rut && VAT_REGIMES.find((r) => r.code === rut.vatRegime)?.label],
              ["Facturación", rut && (rut.invoiceObligated ? "Obligado a facturar" : "No factura: compras con documento soporte")],
              ["Representante legal", [s.legalRepName, s.legalRepId && `C.C. ${s.legalRepId}`].filter(Boolean).join(" · ")],
              ["Qué suministra", s.industry],
              ["Correo", s.email && <a href={`mailto:${s.email}`} className="underline">{s.email}</a>],
              ["Teléfono", s.phone],
              ["Celular / WhatsApp", s.mobile],
              ["Dirección", [s.address, s.city, rut?.department].filter(Boolean).join(", ")],
              ["Sitio web", s.website && <a href={/^https?:\/\//.test(s.website) ? s.website : `https://${s.website}`} target="_blank" rel="noreferrer" className="underline">{s.website}</a>],
              ["Contacto", [s.contactName, s.contactPosition, s.contactPhone, s.contactEmail].filter(Boolean).join(" · ")],
              ["Condición de pago", term?.name],
              ["Cuenta bancaria", hideBank ? null : [s.bankName, s.bankAccountType && (s.bankAccountType === "AHORROS" ? "Ahorros" : "Corriente"), s.bankAccountNumber, s.bankAccountHolder && `a nombre de ${s.bankAccountHolder}`].filter(Boolean).join(" · ")],
            ]} />
            {s.notes && <p className="mt-4 whitespace-pre-line rounded-lg bg-slate-50 px-3 py-2 text-sm text-slate-700">{s.notes}</p>}
            {defs.length > 0 && <div className="mt-4"><CustomFieldValues defs={defs} values={s.customFields as Record<string, unknown>} /></div>}
          </Card>
          <ActivityTimeline ctx={ctx} entityType="supplier" entityId={s.id} canWrite={canWrite} />
        </div>
      </div>
    </>
  );
}
