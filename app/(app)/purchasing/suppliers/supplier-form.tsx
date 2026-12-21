import Link from "@/components/plink";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { CustomFieldInputs } from "@/components/custom-fields";
import { btn, Card, Field, input } from "@/components/ui";
import { PartnerContactFields, PartnerLegalFields, type LegalValues } from "@/components/partner-fields";
import type { FieldDef } from "@/lib/core/custom-fields";
import { saveSupplier } from "../../ops-actions";

type Supplier = {
  id: string; name: string; email: string | null; phone: string | null; city: string | null; paymentTermId: string | null; customFields: unknown;
  website: string | null; mobile: string | null; industry: string | null; legalRepName: string | null; legalRepId: string | null;
  contactName: string | null; contactPosition: string | null; contactEmail: string | null; contactPhone: string | null;
  bankName: string | null; bankAccountType: string | null; bankAccountNumber: string | null; bankAccountHolder: string | null; notes: string | null;
};

/** Ficha completa del proveedor: datos legales del RUT, contacto, a quién llamar, cómo pagarle y condiciones. */
export function SupplierForm({ supplier, legal, defs, terms }: { supplier?: Supplier; legal?: Partial<LegalValues>; defs: (FieldDef & { id: string })[]; terms: { id: string; name: string }[] }) {
  const s = supplier;
  return (
    <ActionForm action={saveSupplier} className="max-w-6xl space-y-5">
      {s && <input type="hidden" name="id" value={s.id} />}
      <div className="grid items-start gap-5 lg:grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)]">
        <div className="space-y-5">
          <PartnerLegalFields kind="supplier" p={legal} extra={s ?? {}} />
          <PartnerContactFields p={legal} extra={s ?? {}} />
          <Card title="Persona de contacto">
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label="Nombre"><input name="contactName" defaultValue={s?.contactName ?? ""} className={input} /></Field>
              <Field label="Cargo"><input name="contactPosition" defaultValue={s?.contactPosition ?? ""} placeholder="Asesor comercial, cartera…" className={input} /></Field>
              <Field label="Correo"><input name="contactEmail" type="email" defaultValue={s?.contactEmail ?? ""} className={input} /></Field>
              <Field label="Teléfono / celular"><input name="contactPhone" type="tel" defaultValue={s?.contactPhone ?? ""} className={input} /></Field>
            </div>
          </Card>
        </div>
        <div className="space-y-5">
          <Card title="Compras y pagos">
            <div className="grid gap-4">
              <Field label="Qué nos suministra" hint="P. ej. Materia prima, transporte, papelería"><input name="industry" defaultValue={s?.industry ?? ""} className={input} /></Field>
              {terms.length > 0 && (
                <Field label="Condición de pago">
                  <select name="paymentTermId" defaultValue={s?.paymentTermId ?? ""} className={input}>
                    <option value="">— Sin definir —</option>
                    {terms.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
                  </select>
                </Field>
              )}
            </div>
          </Card>
          <Card title="Cuenta bancaria para pagarle">
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label="Banco"><input name="bankName" defaultValue={s?.bankName ?? ""} placeholder="Bancolombia, Davivienda…" className={input} /></Field>
              <Field label="Tipo de cuenta">
                <select name="bankAccountType" defaultValue={s?.bankAccountType ?? ""} className={input}><option value="">—</option><option value="AHORROS">Ahorros</option><option value="CORRIENTE">Corriente</option></select>
              </Field>
              <Field label="Número de cuenta"><input name="bankAccountNumber" defaultValue={s?.bankAccountNumber ?? ""} inputMode="numeric" className={input} /></Field>
              <Field label="Titular" hint="Si es distinto a la razón social"><input name="bankAccountHolder" defaultValue={s?.bankAccountHolder ?? ""} className={input} /></Field>
            </div>
          </Card>
          <Card title="Notas internas">
            <textarea name="notes" rows={4} defaultValue={s?.notes ?? ""} placeholder="Horarios de entrega, pedido mínimo, acuerdos, garantías…" className={input} />
          </Card>
          {defs.length > 0 && <Card title="Clasificación"><CustomFieldInputs defs={defs} values={(s?.customFields ?? {}) as Record<string, unknown>} legend={null} /></Card>}
        </div>
      </div>
      <div className="flex flex-wrap items-center justify-between gap-3 border-t border-[var(--ork-rule)] pt-4">
        <p className="text-xs text-slate-600">* Campos obligatorios. Los datos legales son los mismos de Impuestos y la factura electrónica.</p>
        <div className="flex flex-wrap gap-3">
          <Link href={s ? `/purchasing/suppliers/${s.id}` : "/purchasing/suppliers"} className={btn.secondary}>Cancelar</Link>
          <SubmitButton className={btn.primary} pendingText="Guardando…">{s ? "Guardar cambios" : "Crear proveedor"}</SubmitButton>
        </div>
      </div>
    </ActionForm>
  );
}
