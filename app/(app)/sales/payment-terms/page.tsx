import Link from "@/components/plink";
import { requireModule } from "@/lib/core/context";
import { ownerScope } from "@/lib/core/scope";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { Badge, Card, PageHeader } from "@/components/ui";
import { PaymentTermBuilder } from "@/components/payment-term-builder";
import { PaymentPlanBar } from "@/components/payment-plan";
import { archivePaymentTermAction } from "../payment-term-actions";
import { PAYMENT_METHODS } from "@/lib/apps/sales-extras";
import { describeLines, readLines } from "@/lib/ui/payment-plan";

export const metadata = { title: "Condiciones de pago · Ventas" };

/** Escenarios de pago: generales para toda la empresa y propios de cada cliente. */
export default async function PaymentTermsPage() {
  const ctx = await requireModule("sales", "sales.quotes.read");
  const canWrite = ctx.can("sales.quotes.write");
  const terms = await ctx.db.paymentTerm.findMany({ where: { active: true }, orderBy: [{ isDefault: "desc" }, { name: "asc" }] });
  const ids = terms.map((t) => t.id);
  const [customersUsing, quotesUsing, owners] = await Promise.all([
    ctx.db.customer.groupBy({ by: ["paymentTermId"], where: { paymentTermId: { in: ids } }, _count: true }),
    ctx.db.quote.groupBy({ by: ["paymentTermId"], where: { paymentTermId: { in: ids } }, _count: true }),
    ctx.db.customer.findMany({ where: { id: { in: terms.map((t) => t.customerId).filter((x): x is string => !!x) }, ...ownerScope(ctx, "sales") }, select: { id: true, name: true } }),
  ]);
  const custCount = new Map(customersUsing.map((g) => [g.paymentTermId, g._count]));
  const quoteCount = new Map(quotesUsing.map((g) => [g.paymentTermId, g._count]));
  const ownerName = new Map(owners.map((c) => [c.id, c.name]));
  const general = terms.filter((t) => !t.customerId);
  // Rol que solo ve sus ventas: los escenarios de clientes de otros vendedores no se muestran
  const byCustomer = terms.filter((t) => t.customerId && (!ctx.restricted("scope:own:sales") || ownerName.has(t.customerId)));

  const TermCard = ({ t }: { t: (typeof terms)[number] }) => {
    const lines = readLines(t.lines);
    return (
      <li className="rounded-2xl border border-[var(--ork-rule)] bg-white p-4 [html[data-mode=dark]_&]:bg-[var(--ork-paper)]">
        <div className="flex flex-wrap items-center gap-2">
          <h3 className="font-semibold text-[var(--ork-ink)]">{t.name}</h3>
          {t.isDefault && <Badge tone="violet">Por defecto</Badge>}
          {t.customerId && <Link href={`/crm/customers/${t.customerId}`} className="text-xs font-medium text-[var(--ork-violet)] hover:underline">{ownerName.get(t.customerId) ?? "Cliente"}</Link>}
        </div>
        <div className="mt-2"><PaymentPlanBar lines={lines} /></div>
        <p className="mt-2 text-sm text-slate-600">{describeLines(lines)}</p>
        {t.description && <p className="mt-1 text-xs text-slate-500">{t.description}</p>}
        <p className="mt-2 text-xs text-slate-400">{custCount.get(t.id) ?? 0} cliente(s) lo usan siempre · {quoteCount.get(t.id) ?? 0} cotización(es)</p>
        {canWrite && (
          <div className="mt-3 flex flex-wrap items-start gap-2">
            <details className="group w-full">
              <summary className="inline-flex cursor-pointer list-none rounded-lg border border-slate-300 px-3 py-1 text-xs font-medium hover:border-[var(--ork-violet)]">Editar</summary>
              <div className="mt-3 rounded-xl border border-dashed border-[var(--ork-rule)] p-3">
                <PaymentTermBuilder initial={{ id: t.id, name: t.name, lines, description: t.description, isDefault: t.isDefault }} customerId={t.customerId ?? undefined} customerName={t.customerId ? ownerName.get(t.customerId) : undefined} methods={PAYMENT_METHODS} />
                <ActionForm action={archivePaymentTermAction} className="mt-3 border-t border-slate-100 pt-3">
                  <input type="hidden" name="id" value={t.id} />
                  <SubmitButton className="text-xs font-medium text-rose-600 hover:underline" pendingText="Archivando…">Archivar escenario</SubmitButton>
                  <span className="ml-2 text-[11px] text-slate-400">Los documentos que ya lo usan conservan su plan.</span>
                </ActionForm>
              </div>
            </details>
          </div>
        )}
      </li>
    );
  };

  return (
    <>
      <PageHeader title="Condiciones de pago" subtitle="Cómo te pagan: anticipo al aprobar, contra entrega, a crédito o una mezcla. Crea escenarios para toda la empresa o para cada cliente."
        crumbs={[{ label: "Ventas", href: "/sales/quotes" }, { label: "Configuración", href: "/sales/settings" }, { label: "Condiciones de pago" }]} />
      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.1fr)]">
        <div className="space-y-6">
          <section aria-labelledby="h-general">
            <h2 id="h-general" className="mb-3 font-display text-lg font-bold">Escenarios de la empresa</h2>
            {general.length ? <ul className="space-y-3">{general.map((t) => <TermCard key={t.id} t={t} />)}</ul> : <p className="text-sm text-slate-500">Aún no hay escenarios.</p>}
          </section>
          <section aria-labelledby="h-clientes">
            <h2 id="h-clientes" className="mb-1 font-display text-lg font-bold">Escenarios por cliente</h2>
            <p className="mb-3 text-sm text-slate-500">Acuerdos especiales: solo aparecen al cotizarle a ese cliente. Se crean aquí o desde la ficha del cliente.</p>
            {byCustomer.length ? <ul className="space-y-3">{byCustomer.map((t) => <TermCard key={t.id} t={t} />)}</ul> : <p className="rounded-xl border border-dashed border-[var(--ork-rule)] p-4 text-sm text-slate-500">Ningún cliente tiene un escenario propio todavía.</p>}
          </section>
        </div>
        {canWrite && (
          <div>
            <Card title="Nuevo escenario de la empresa">
              <PaymentTermBuilder methods={PAYMENT_METHODS} />
            </Card>
          </div>
        )}
      </div>
    </>
  );
}
