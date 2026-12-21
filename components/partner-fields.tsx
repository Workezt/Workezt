import { Card, Field, input } from "@/components/ui";
import { ID_TYPES, RESPONSIBILITIES, VAT_REGIMES } from "@/lib/apps/tax/fiscal";

/**
 * Bloques de la ficha de clientes y proveedores: datos legales del RUT (se guardan en FiscalProfile, los mismos
 * de Impuestos y factura electrónica), ubicación y contacto. Los nombres de los campos coinciden con profileFromForm.
 */
export type LegalValues = {
  personType: string; idType: string; idNumber: string; dv: string; legalName: string; tradeName: string; vatRegime: string;
  responsibilities: string[]; incomeDeclarant: boolean; invoiceObligated: boolean; cityCode: string; cityName: string; department: string;
  address: string; postalCode: string; einvoiceEmail: string; phone: string;
};
type Extra = { email?: string | null; mobile?: string | null; website?: string | null; legalRepName?: string | null; legalRepId?: string | null };

export function PartnerLegalFields({ p, extra = {}, kind }: { p?: Partial<LegalValues>; extra?: Extra; kind: "customer" | "supplier" }) {
  return (
    <Card title="Datos legales (como aparecen en el RUT)">
      <div className="grid gap-4 sm:grid-cols-4">
        <Field label="Tipo de persona"><select name="personType" defaultValue={p?.personType ?? "JURIDICA"} className={input}><option value="JURIDICA">Jurídica (empresa)</option><option value="NATURAL">Natural (persona)</option></select></Field>
        <Field label="Tipo de documento"><select name="idType" defaultValue={p?.idType ?? "31"} className={input}>{ID_TYPES.map((t) => <option key={t.code} value={t.code}>{t.label}</option>)}</select></Field>
        <Field label="Número de documento" hint="Sin DV; o escríbelo con guion"><input name="idNumber" defaultValue={p?.idNumber ?? ""} placeholder="900123456" className={input} /></Field>
        <Field label="DV" hint="Se calcula solo"><input name="dv" defaultValue={p?.dv ?? ""} maxLength={1} inputMode="numeric" className={input} /></Field>
        <Field label="Razón social o nombre completo *" className="sm:col-span-2"><input name="legalName" required minLength={2} defaultValue={p?.legalName ?? ""} className={input} /></Field>
        <Field label="Nombre comercial" hint="Con el que lo buscas en la app; si lo dejas vacío se usa la razón social" className="sm:col-span-2"><input name="tradeName" defaultValue={p?.tradeName ?? ""} className={input} /></Field>
        <Field label="Régimen de IVA" className="sm:col-span-2"><select name="vatRegime" defaultValue={p?.vatRegime ?? "RESPONSABLE_IVA"} className={input}>{VAT_REGIMES.map((r) => <option key={r.code} value={r.code}>{r.label}</option>)}</select></Field>
        <Field label="Representante legal"><input name="legalRepName" defaultValue={extra.legalRepName ?? ""} className={input} /></Field>
        <Field label="Cédula del representante"><input name="legalRepId" defaultValue={extra.legalRepId ?? ""} inputMode="numeric" className={input} /></Field>
        <div className="sm:col-span-4">
          <span className="mb-1 block text-xs font-medium text-slate-600">Responsabilidades fiscales (casilla 53 del RUT)</span>
          <div className="flex flex-wrap gap-x-5 gap-y-1.5 pt-1 text-sm">
            {RESPONSIBILITIES.map((r) => <label key={r.code} className="flex items-center gap-1.5"><input type="checkbox" name="responsibilities" value={r.code} defaultChecked={(p?.responsibilities ?? ["R-99-PN"]).includes(r.code)} />{r.label} <span className="text-xs text-slate-400">{r.code}</span></label>)}
          </div>
        </div>
        <div className="flex flex-wrap gap-x-6 gap-y-1.5 text-sm sm:col-span-4">
          <label className="flex items-center gap-1.5"><input type="checkbox" name="invoiceObligated" defaultChecked={p?.invoiceObligated ?? true} />Obligado a facturar{kind === "supplier" && <span className="text-slate-400">(si no lo está, sus compras llevan documento soporte)</span>}</label>
          <label className="flex items-center gap-1.5"><input type="checkbox" name="incomeDeclarant" defaultChecked={p?.incomeDeclarant ?? true} />Declarante de renta <span className="text-slate-400">(personas naturales)</span></label>
        </div>
      </div>
    </Card>
  );
}

export function PartnerContactFields({ p, extra = {} }: { p?: Partial<LegalValues>; extra?: Extra }) {
  return (
    <Card title="Ubicación y contacto">
      <div className="grid gap-4 sm:grid-cols-4">
        <Field label="Dirección" className="sm:col-span-2"><input name="address" defaultValue={p?.address ?? ""} autoComplete="street-address" className={input} /></Field>
        <Field label="Ciudad o municipio"><input name="cityName" defaultValue={p?.cityName ?? ""} className={input} /></Field>
        <Field label="Departamento"><input name="department" defaultValue={p?.department ?? ""} className={input} /></Field>
        <Field label="Código DANE del municipio" hint="5 dígitos, p. ej. 11001 Bogotá"><input name="cityCode" defaultValue={p?.cityCode ?? ""} inputMode="numeric" maxLength={5} className={input} /></Field>
        <Field label="Código postal"><input name="postalCode" defaultValue={p?.postalCode ?? ""} className={input} /></Field>
        <Field label="Teléfono fijo"><input name="phone" type="tel" defaultValue={p?.phone ?? ""} className={input} /></Field>
        <Field label="Celular / WhatsApp"><input name="mobile" type="tel" defaultValue={extra.mobile ?? ""} className={input} /></Field>
        <Field label="Correo general" className="sm:col-span-2"><input name="email" type="email" autoComplete="email" defaultValue={extra.email ?? ""} className={input} /></Field>
        <Field label="Correo para factura electrónica" hint="Si lo dejas vacío se usa el correo general" className="sm:col-span-2"><input name="einvoiceEmail" type="email" defaultValue={p?.einvoiceEmail ?? ""} className={input} /></Field>
        <Field label="Sitio web" className="sm:col-span-2"><input name="website" defaultValue={extra.website ?? ""} placeholder="www.empresa.com" className={input} /></Field>
      </div>
    </Card>
  );
}

/** Datos legales guardados o, si aún no hay, los básicos que ya tiene la ficha. */
export function legalDefaults(profile: Partial<LegalValues> & { saved?: boolean } | null, name: string): Partial<LegalValues> {
  if (!profile) return { legalName: name };
  // Si la ficha usa un nombre distinto a la razón social, ese es su nombre comercial
  return { ...profile, tradeName: profile.tradeName || (name !== profile.legalName ? name : "") };
}

/** Lista para mostrar en la ficha: solo lo que tiene valor. */
export function InfoList({ items }: { items: [string, React.ReactNode][] }) {
  const shown = items.filter(([, v]) => v !== null && v !== undefined && v !== "");
  if (!shown.length) return <p className="text-sm text-slate-500">Sin datos.</p>;
  return (
    <dl className="grid gap-x-6 gap-y-3 sm:grid-cols-2">
      {shown.map(([k, v]) => <div key={k} className="min-w-0"><dt className="text-xs text-slate-500">{k}</dt><dd className="break-words text-sm text-slate-800">{v}</dd></div>)}
    </dl>
  );
}
