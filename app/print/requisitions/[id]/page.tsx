import { notFound } from "next/navigation";
import { requireModule } from "@/lib/core/context";
import { getWorkflow } from "@/lib/core/workflow";
import { orgPeople } from "@/lib/core/members";
import { requisitionEstimate } from "@/lib/apps/purchasing";
import { date, dateTime, money, num } from "@/lib/ui/format";
import { PrintButton } from "../../production-runs/print-button";

export const metadata = { title: "Requisición" };

/** Formato de requisición (RQ) para imprimir o guardar como PDF, equivalente al reporte "RQ" de Odoo Studio. */
export default async function PrintRequisition({ params }: PageProps<"/print/requisitions/[id]">) {
  const ctx = await requireModule("purchasing", "purchasing.requisitions.read");
  const { id } = await params;
  const r = await ctx.db.requisition.findUnique({ where: { id }, include: { lines: true } });
  if (!r) notFound();
  const [people, wf, wh, products, approvals, pos] = await Promise.all([
    orgPeople(ctx),
    getWorkflow(ctx.db, "requisition"),
    r.warehouseId ? ctx.db.warehouse.findUnique({ where: { id: r.warehouseId } }) : null,
    ctx.db.product.findMany({ where: { id: { in: r.lines.map((l) => l.productId ?? "") } }, select: { id: true, sku: true, unit: true } }),
    ctx.db.approval.findMany({ where: { entityType: "requisition", entityId: r.id, status: "APPROVED" }, orderBy: { decidedAt: "asc" } }),
    ctx.db.purchaseOrder.findMany({ where: { requisitionId: r.id }, select: { number: true } }),
  ]);
  const who = new Map(people.map((p) => [p.id, p.name]));
  const prod = new Map(products.map((p) => [p.id, p]));
  const status = wf?.states.find((s) => s.key === r.status)?.label ?? r.status;
  const hideCost = ctx.restricted("deny:costs");
  const estimate = hideCost ? 0 : requisitionEstimate(r.lines);
  const th = "border border-stone-400 px-2 py-1.5 text-left font-semibold";
  const tc = "border border-stone-300 px-2 py-1.5 align-top";
  const kv = (k: string, v: string) => <div><dt className="text-[10px] uppercase tracking-wider text-stone-500">{k}</dt><dd className="font-medium">{v || "—"}</dd></div>;
  return (
    <main className="mx-auto max-w-[900px] bg-white p-8 text-xs text-stone-900 print:p-0">
      <header className="mb-5 flex items-end justify-between border-b-2 border-[#32125e] pb-2">
        <div>
          <p className="text-xs uppercase tracking-widest text-stone-500">{ctx.org.name}</p>
          <h1 className="font-display text-3xl uppercase leading-none">Requisición {r.number}</h1>
          <p className="mt-1">Estado: <strong>{status}</strong> · creada {dateTime(r.createdAt)}</p>
        </div>
        <PrintButton />
      </header>
      <dl className="mb-6 grid grid-cols-3 gap-x-6 gap-y-3">
        {kv("Solicitante", who.get(r.requesterId) ?? "")}
        {kv("Área", r.area ?? "")}
        {kv("Fecha de entrega requerida", r.neededBy ? date(r.neededBy) : "")}
        {kv("Entregar en", wh ? `${wh.code} · ${wh.name}` : "")}
        {kv("Proveedor sugerido", r.suggestedSupplier ?? "")}
        {kv("Órdenes de compra", pos.map((p) => p.number).join(", "))}
      </dl>
      <table className="w-full border-collapse">
        <thead className="bg-stone-100">
          <tr>{["#", "Referencia", "Descripción", "Cantidad", "Costo est.", "Subtotal est."].map((h) => <th key={h} className={th}>{h}</th>)}</tr>
        </thead>
        <tbody>
          {r.lines.map((l, i) => {
            const p = l.productId ? prod.get(l.productId) : undefined;
            const cost = hideCost ? 0 : Number(l.estimatedCost);
            return (
              <tr key={l.id} className="break-inside-avoid">
                <td className={tc}>{i + 1}</td>
                <td className={`${tc} font-mono`}>{p?.sku ?? "—"}</td>
                <td className={tc}>{l.description}</td>
                <td className={`${tc} text-right tabular-nums`}>{num(l.quantity)}{p?.unit ? ` ${p.unit}` : ""}</td>
                <td className={`${tc} text-right tabular-nums`}>{cost ? money(cost) : "—"}</td>
                <td className={`${tc} text-right tabular-nums`}>{cost ? money(cost * Number(l.quantity)) : "—"}</td>
              </tr>
            );
          })}
        </tbody>
        {estimate > 0 && (
          <tfoot><tr className="font-semibold"><td className={tc} colSpan={5}>Total estimado</td><td className={`${tc} text-right tabular-nums`}>{money(estimate)}</td></tr></tfoot>
        )}
      </table>
      {r.notes && <section className="mt-5"><h2 className="text-[10px] uppercase tracking-wider text-stone-500">Observaciones</h2><p className="mt-1 whitespace-pre-line">{r.notes}</p></section>}
      <footer className="mt-16 grid grid-cols-2 gap-16">
        <div className="border-t border-stone-500 pt-1">Solicita: {who.get(r.requesterId)}</div>
        <div className="border-t border-stone-500 pt-1">
          Aprueba: {approvals.length ? approvals.map((a) => `${who.get(a.decidedById ?? "") ?? ""} (${date(a.decidedAt)})`).join(", ") : ""}
        </div>
      </footer>
    </main>
  );
}
