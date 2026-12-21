import Link from "@/components/plink";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { Card, input } from "@/components/ui";
import { PaymentTermBuilder } from "@/components/payment-term-builder";
import { PaymentPlanBar } from "@/components/payment-plan";
import { archivePaymentTermAction, setCustomerTermAction } from "@/app/(app)/sales/payment-term-actions";
import { termsFor } from "@/lib/apps/payment-terms";
import { PAYMENT_METHODS } from "@/lib/apps/sales-extras";
import { describeLines } from "@/lib/ui/payment-plan";
import type { OrgContext } from "@/lib/core/context";

/** Ficha del cliente: su condición de pago habitual y los escenarios acordados solo con él. */
export async function CustomerPaymentTerms({ ctx, customer }: { ctx: OrgContext; customer: { id: string; name: string; paymentTermId: string | null } }) {
  if (!ctx.hasModule("sales") || !ctx.can("sales.quotes.read")) return null;
  const canWrite = ctx.can("sales.quotes.write");
  // Crear o archivar escenarios es configuración de Ventas; elegir uno existente lo hace el vendedor
  const canManage = ctx.can("sales.settings");
  const terms = await termsFor(ctx, customer.id);
  const own = terms.filter((t) => t.customerId === customer.id);
  const general = terms.filter((t) => !t.customerId);
  const current = terms.find((t) => t.id === customer.paymentTermId) ?? null;
  const fallback = general.find((t) => t.isDefault) ?? null;
  const shown = current ?? fallback;

  return (
    <section id="pagos" className="scroll-mt-24">
      <Card title="Condiciones de pago" actions={<Link href="/sales/payment-terms" className="text-xs font-semibold text-[var(--ork-violet)] hover:underline">Todos los escenarios</Link>}>
        <div className="space-y-5">
          <div>
            <p className="text-xs font-semibold uppercase tracking-wider text-slate-500">Cómo paga normalmente</p>
            {shown ? (
              <div className="mt-2 rounded-xl border border-[var(--ork-rule)] p-3">
                <p className="font-semibold text-[var(--ork-ink)]">{shown.name}{!current && <span className="ml-2 text-xs font-normal text-slate-400">(el de la empresa por defecto)</span>}</p>
                <div className="mt-2"><PaymentPlanBar lines={shown.lines} /></div>
                <p className="mt-1.5 text-sm text-slate-600">{describeLines(shown.lines)}</p>
              </div>
            ) : <p className="mt-1 text-sm text-slate-500">Sin condición definida.</p>}
            {canWrite && (
              <ActionForm action={setCustomerTermAction} className="mt-3 flex flex-wrap items-end gap-2">
                <input type="hidden" name="customerId" value={customer.id} />
                <label className="min-w-64 flex-1 text-sm"><span className="mb-1 block text-xs font-medium text-slate-600">Cambiar la condición habitual</span>
                  <select key={customer.paymentTermId ?? "none"} name="termId" defaultValue={customer.paymentTermId ?? ""} className={input}>
                    <option value="">La de la empresa por defecto{fallback ? ` (${fallback.name})` : ""}</option>
                    {own.length > 0 && <optgroup label="Acordadas con este cliente">{own.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}</optgroup>}
                    <optgroup label="De la empresa">{general.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}</optgroup>
                  </select>
                </label>
                <SubmitButton className="rounded-lg border border-slate-300 px-3 py-2 text-sm font-medium hover:border-[var(--ork-violet)]">Guardar</SubmitButton>
              </ActionForm>
            )}
          </div>

          <div>
            <p className="text-xs font-semibold uppercase tracking-wider text-slate-500">Escenarios acordados con {customer.name}</p>
            {own.length ? (
              <ul className="mt-2 space-y-2">
                {own.map((t) => (
                  <li key={t.id} className="rounded-xl border border-[var(--ork-rule)] p-3">
                    <div className="flex items-center gap-2">
                      <p className="font-medium">{t.name}</p>
                      {t.id === customer.paymentTermId && <span className="rounded-full bg-[var(--ork-violet)]/10 px-2 py-0.5 text-[10px] font-bold uppercase text-[var(--ork-violet)]">Habitual</span>}
                      {canManage && (
                        <ActionForm action={archivePaymentTermAction} className="ml-auto">
                          <input type="hidden" name="id" value={t.id} />
                          <SubmitButton className="text-xs text-slate-400 hover:text-rose-600" pendingText="…">Archivar</SubmitButton>
                        </ActionForm>
                      )}
                    </div>
                    <div className="mt-2"><PaymentPlanBar lines={t.lines} /></div>
                    <p className="mt-1 text-xs text-slate-600">{describeLines(t.lines)}</p>
                  </li>
                ))}
              </ul>
            ) : <p className="mt-1 text-sm text-slate-500">Ninguno todavía. Úsalos para acuerdos especiales (p. ej. 60% anticipo y saldo contra entrega solo para este cliente).</p>}
            {canManage && (
              <details className="mt-3">
                <summary className="inline-flex cursor-pointer list-none rounded-lg bg-[var(--ork-violet)] px-3 py-1.5 text-sm font-semibold text-white hover:bg-[var(--ork-purple)]">+ Nuevo escenario para este cliente</summary>
                <div className="mt-3 rounded-xl border border-dashed border-[var(--ork-rule)] p-3">
                  <PaymentTermBuilder customerId={customer.id} customerName={customer.name} methods={PAYMENT_METHODS} />
                </div>
              </details>
            )}
          </div>
        </div>
      </Card>
    </section>
  );
}
