import { notFound } from "next/navigation";
import Link from "@/components/plink";
import { requireModule } from "@/lib/core/context";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { addAttachmentAction } from "@/app/(app)/entity-actions";
import { fileUrl } from "@/lib/core/files";
import { Badge, btn, Card, PageHeader } from "@/components/ui";
import { money } from "@/lib/ui/format";
import { CATEGORY_LABEL, expenseOrigin, financeFormOptions, inClosedPeriod, ymOf } from "@/lib/apps/finance";
import { deleteExpense, editExpense } from "../../actions";
import { day, ExpenseFields, RowAction } from "../../shared";

export const metadata = { title: "Gasto · Finanzas" };

export default async function ExpenseDetail({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ saved?: string }> }) {
  const ctx = await requireModule("finance", "finance.read");
  const { id } = await params;
  const { saved } = await searchParams;
  const e = await ctx.db.finExpense.findUnique({ where: { id } });
  if (!e) notFound();
  const [opts, files, entry, locked, origin] = await Promise.all([
    financeFormOptions(ctx),
    ctx.db.fileObject.findMany({ where: { entityType: "att:fin_expense", entityId: e.id }, orderBy: { createdAt: "desc" }, select: { id: true, name: true, size: true } }),
    ctx.db.journalEntry.findFirst({ where: { sourceType: "fin_expense", sourceId: e.id, status: "posted" }, select: { id: true, number: true } }),
    inClosedPeriod(ctx, e.spentOn),
    expenseOrigin(ctx, e.id),
  ]);
  const cur = ctx.org.currency;
  const canWrite = ctx.can("finance.write");
  // «Ocultar costos, márgenes y utilidad»: no ve valores; solo el concepto y los soportes
  const hideCost = ctx.restricted("deny:costs");
  const amount = Number(e.amount), tax = Number(e.taxAmount);
  const journal = opts.journals.find((j) => j.id === e.journalId);
  const back = `/finance/expenses?month=${ymOf(e.spentOn)}`;

  return (
    <>
      <PageHeader title={e.description || e.vendor || "Gasto"} subtitle={`${CATEGORY_LABEL[e.category] ?? e.category} · ${day(e.spentOn)}`}
        crumbs={[{ label: "Finanzas", href: "/finance" }, { label: "Gastos", href: back }]}
        actions={canWrite && !locked && !origin && <RowAction action={deleteExpense} fields={{ id: e.id, back }} label="Eliminar gasto" tone="danger" />} />

      {saved && <p className="mb-4 rounded-lg bg-emerald-50 px-4 py-2 text-sm text-emerald-700">Gasto actualizado. Su asiento anterior se reversó y se contabilizará de nuevo con los datos corregidos.</p>}
      {origin && (
        <p className="mb-4 rounded-lg bg-sky-50 px-4 py-2 text-sm text-sky-800">
          Este gasto viene de <Link href={origin.href} className="font-medium underline">{origin.label}</Link>: no se corrige ni se elimina desde aquí.
        </p>
      )}
      {locked && (
        <p className="mb-4 rounded-lg bg-amber-50 px-4 py-2 text-sm text-amber-800">
          El periodo contable está cerrado hasta el {locked.toISOString().slice(0, 10)}: este gasto ya no se puede corregir ni eliminar. Si hay un error, corrígelo con un asiento en Contabilidad.
        </p>
      )}

      <div className="grid gap-6 lg:grid-cols-3">
        <div className="space-y-6 lg:col-span-2">
          <Card title="Detalle">
            <dl className="grid grid-cols-2 gap-x-6 gap-y-3 text-sm sm:grid-cols-3">
              {!hideCost && <div><dt className="text-xs text-slate-500">Valor total</dt><dd className="font-mono tabular-nums">{money(amount, cur)}</dd></div>}
              {!hideCost && <div><dt className="text-xs text-slate-500">IVA descontable</dt><dd className="font-mono tabular-nums">{money(tax, cur)}</dd></div>}
              {!hideCost && <div><dt className="text-xs text-slate-500">Costo (sin IVA)</dt><dd className="font-mono tabular-nums">{money(amount - tax, cur)}</dd></div>}
              <div><dt className="text-xs text-slate-500">Proveedor</dt><dd>{e.vendor || "—"}{e.supplierId && <span className="ml-1 text-xs text-slate-400">(registrado)</span>}</dd></div>
              <div><dt className="text-xs text-slate-500">Estado</dt><dd>{e.paid ? <Badge tone="emerald">Pagado</Badge> : <Badge tone="amber">A crédito · por pagar</Badge>}</dd></div>
              <div><dt className="text-xs text-slate-500">Pagado desde</dt><dd>{e.paid ? journal?.name ?? "Banco principal" : "—"}</dd></div>
              <div><dt className="text-xs text-slate-500">Contabilidad</dt><dd>{entry ? <Link href={`/accounting/entries/${entry.id}`} className="text-[var(--ork-violet)] hover:underline">Asiento {entry.number}</Link> : <span className="text-slate-400">Pendiente de contabilizar</span>}</dd></div>
              {e.recurringId && <div><dt className="text-xs text-slate-500">Origen</dt><dd><Link href="/finance/fixed" className="text-[var(--ork-violet)] hover:underline">Gasto fijo</Link></dd></div>}
            </dl>
          </Card>

          {canWrite && !locked && !origin && !hideCost && (
            <Card title="Corregir gasto">
              <ActionForm action={editExpense} className="max-w-xl space-y-3">
                <input type="hidden" name="id" value={e.id} />
                <ExpenseFields opts={opts} cur={cur} d={{
                  spentOn: e.spentOn.toISOString().slice(0, 10), category: e.category, amount, taxAmount: tax, description: e.description,
                  vendor: e.vendor, supplierId: e.supplierId, journalId: e.journalId, paid: e.paid, customerId: e.customerId,
                }} />
                <p className="text-xs text-slate-400">Si el gasto ya está contabilizado, al guardar se reversa su asiento y se contabiliza de nuevo con los datos corregidos.</p>
                <SubmitButton className={btn.primary}>Guardar cambios</SubmitButton>
              </ActionForm>
            </Card>
          )}
        </div>

        <Card title={`Soportes${files.length ? ` (${files.length})` : ""}`}>
          {files.length > 0 ? (
            <ul className="mb-3 space-y-1 text-sm">
              {files.map((f) => (
                <li key={f.id} className="flex justify-between gap-2">
                  <a href={fileUrl(f.id)} target="_blank" rel="noopener" className="truncate text-[var(--ork-violet)] hover:underline">📎 {f.name}</a>
                  <span className="shrink-0 text-xs text-slate-400">{f.size < 1048576 ? `${Math.ceil(f.size / 1024)} KB` : `${(f.size / 1048576).toFixed(1)} MB`}</span>
                </li>
              ))}
            </ul>
          ) : <p className="mb-3 text-sm text-slate-400">Sin soportes. Adjunta la factura, el recibo o la cuenta de cobro (foto o PDF).</p>}
          {canWrite && (
            <ActionForm action={addAttachmentAction} className="flex flex-wrap items-center gap-2">
              <input type="hidden" name="entityType" value="fin_expense" />
              <input type="hidden" name="entityId" value={e.id} />
              <input type="file" name="files" multiple accept="image/*,application/pdf" aria-label="Soportes a adjuntar" className="min-w-0 flex-1 text-xs file:mr-2 file:rounded-full file:border-0 file:bg-slate-100 file:px-3 file:py-1 file:text-xs" />
              <SubmitButton className={btn.small}>Adjuntar</SubmitButton>
            </ActionForm>
          )}
        </Card>
      </div>
    </>
  );
}
