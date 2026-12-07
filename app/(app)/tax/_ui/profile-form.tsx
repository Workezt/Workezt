import { ActionForm, SubmitButton } from "@/components/action-form";
import { btn, Field, input } from "@/components/ui";
import { ID_TYPES, RESPONSIBILITIES, VAT_REGIMES } from "@/lib/apps/tax/fiscal";
import { saveProfileAction } from "../actions";

type P = {
  personType: string; idType: string; idNumber: string; dv: string; legalName: string; tradeName: string; vatRegime: string; responsibilities: string[];
  incomeDeclarant: boolean; invoiceObligated: boolean; cityCode: string; cityName: string; department: string; address: string; postalCode: string;
  einvoiceEmail: string; phone: string; ciiu: string; icaRatePerMil: unknown; defaultConceptId: string | null; vatPeriod?: string; icaPeriod?: string;
};

/** Formulario de datos del RUT, compartido por la empresa, los clientes y los proveedores. */
export function ProfileForm({ partnerType, partnerId, p, concepts, canWrite }: { partnerType: "org" | "customer" | "supplier"; partnerId: string; p: P; concepts?: { id: string; name: string }[]; canWrite: boolean }) {
  const org = partnerType === "org";
  return (
    <ActionForm action={saveProfileAction} className="space-y-5">
      <input type="hidden" name="partnerType" value={partnerType} />
      <input type="hidden" name="partnerId" value={partnerId} />
      <fieldset disabled={!canWrite} className="space-y-5">
        <div className="grid gap-3 sm:grid-cols-4">
          <Field label="Tipo de persona"><select name="personType" defaultValue={p.personType} className={input}><option value="JURIDICA">Jurídica</option><option value="NATURAL">Natural</option></select></Field>
          <Field label="Tipo de documento"><select name="idType" defaultValue={p.idType} className={input}>{ID_TYPES.map((t) => <option key={t.code} value={t.code}>{t.label}</option>)}</select></Field>
          <Field label="Número"><input name="idNumber" defaultValue={p.idNumber} className={input} required /></Field>
          <Field label="DV" hint="Se calcula solo si lo dejas vacío"><input name="dv" defaultValue={p.dv} maxLength={1} className={input} /></Field>
        </div>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Razón social o nombre completo (como figura en el RUT)"><input name="legalName" defaultValue={p.legalName} className={input} required /></Field>
          <Field label="Nombre comercial"><input name="tradeName" defaultValue={p.tradeName} className={input} /></Field>
        </div>
        <div className="grid gap-3 sm:grid-cols-3">
          <Field label="Régimen de IVA"><select name="vatRegime" defaultValue={p.vatRegime} className={input}>{VAT_REGIMES.map((r) => <option key={r.code} value={r.code}>{r.label}</option>)}</select></Field>
          <div className="sm:col-span-2">
            <span className="mb-1 block text-xs font-medium text-slate-600">Responsabilidades fiscales (casilla 53 del RUT)</span>
            <div className="flex flex-wrap gap-x-4 gap-y-1 pt-1 text-sm">
              {RESPONSIBILITIES.map((r) => <label key={r.code} className="flex items-center gap-1.5"><input type="checkbox" name="responsibilities" value={r.code} defaultChecked={p.responsibilities.includes(r.code)} />{r.code} {r.label}</label>)}
            </div>
          </div>
        </div>
        <div className="flex flex-wrap gap-x-6 gap-y-2 text-sm">
          <label className="flex items-center gap-1.5"><input type="checkbox" name="incomeDeclarant" defaultChecked={p.incomeDeclarant} />Declarante de renta (personas naturales)</label>
          {!org && <label className="flex items-center gap-1.5"><input type="checkbox" name="invoiceObligated" defaultChecked={p.invoiceObligated} />Obligado a facturar {partnerType === "supplier" && <span className="text-slate-400">(si no lo está, sus compras llevan documento soporte)</span>}</label>}
          {org && <input type="hidden" name="invoiceObligated" value="on" />}
        </div>
        <div className="grid gap-3 sm:grid-cols-4">
          <Field label="Dirección" className="sm:col-span-2"><input name="address" defaultValue={p.address} className={input} /></Field>
          <Field label="Municipio"><input name="cityName" defaultValue={p.cityName} className={input} /></Field>
          <Field label="Código DANE del municipio" hint="5 dígitos, p. ej. 11001 Bogotá"><input name="cityCode" defaultValue={p.cityCode} inputMode="numeric" maxLength={5} className={input} /></Field>
          <Field label="Departamento"><input name="department" defaultValue={p.department} className={input} /></Field>
          <Field label="Código postal"><input name="postalCode" defaultValue={p.postalCode} className={input} /></Field>
          <Field label={org ? "Correo de facturación" : "Correo para factura electrónica"}><input name="einvoiceEmail" type="email" defaultValue={p.einvoiceEmail} className={input} /></Field>
          <Field label="Teléfono"><input name="phone" defaultValue={p.phone} className={input} /></Field>
        </div>
        {org && (
          <div className="grid gap-3 sm:grid-cols-4">
            <Field label="Actividad económica (CIIU)"><input name="ciiu" defaultValue={p.ciiu} className={input} /></Field>
            <Field label="Tarifa de ICA (por mil)" hint="La del municipio para tu actividad"><input name="icaRatePerMil" type="number" step="any" min="0" defaultValue={Number(p.icaRatePerMil) || ""} className={input} /></Field>
            <Field label="Periodicidad de IVA"><select name="vatPeriod" defaultValue={p.vatPeriod ?? "BIMESTRAL"} className={input}><option value="BIMESTRAL">Bimestral</option><option value="CUATRIMESTRAL">Cuatrimestral</option></select></Field>
            <Field label="Periodicidad de ICA"><select name="icaPeriod" defaultValue={p.icaPeriod ?? "ANUAL"} className={input}><option value="ANUAL">Anual</option><option value="BIMESTRAL">Bimestral</option></select></Field>
          </div>
        )}
        {partnerType === "supplier" && concepts && (
          <Field label="Concepto de retención en la fuente por defecto" hint="Si lo dejas vacío se usa compras o servicios según cada línea" className="max-w-md">
            <select name="defaultConceptId" defaultValue={p.defaultConceptId ?? ""} className={input}><option value="">Automático</option>{concepts.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select>
          </Field>
        )}
      </fieldset>
      {canWrite && <SubmitButton className={btn.primary}>Guardar datos tributarios</SubmitButton>}
    </ActionForm>
  );
}
