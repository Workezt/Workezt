import Link from "@/components/plink";
import { ContactFields } from "./contact-fields";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { CustomFieldInputs } from "@/components/custom-fields";
import { btn, Card, Field, input } from "@/components/ui";
import { PartnerContactFields, PartnerLegalFields, type LegalValues } from "@/components/partner-fields";
import { saveCustomer } from "../actions";
import type { FieldDef } from "@/lib/core/custom-fields";
import { CONSENT_CHANNELS } from "@/lib/apps/crm";

type Customer = {
  id: string; name: string; taxId: string | null; email: string | null; phone: string | null; city: string | null; ownerId: string | null; pricelistId: string | null; paymentTermId: string | null; creditLimit?: unknown; tags?: string[]; customFields: unknown;
  website?: string | null; mobile?: string | null; industry?: string | null; legalRepName?: string | null; legalRepId?: string | null; source?: string | null; notes?: string | null;
  dataConsent?: boolean; dataConsentAt?: Date | null; dataConsentChannel?: string | null;
};
type Opt = { id: string; name: string };
const SOURCES = ["Referido", "Página web", "Redes sociales", "Feria o evento", "Llamada o visita", "Publicidad", "Otro"];

/** `owners`: a quién se puede dejar como responsable (por defecto, todas las personas). */
export function CustomerForm({ customer, legal, defs, users, owners = users, pricelists = [], terms = [], allTags = [] }: { customer?: Customer; legal?: Partial<LegalValues>; defs: (FieldDef & { id: string })[]; users: Opt[]; owners?: Opt[]; pricelists?: Opt[]; terms?: Opt[]; allTags?: string[] }) {
  return (
    <ActionForm action={saveCustomer} className="max-w-6xl space-y-5">
        {customer && <input type="hidden" name="id" value={customer.id} />}
        <div className="grid items-start gap-5 lg:grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)]">
          <div className="space-y-5">
            <PartnerLegalFields kind="customer" p={legal ?? { cityName: customer?.city ?? "", phone: customer?.phone ?? "" }} extra={customer ?? {}} />
            <PartnerContactFields p={legal ?? { cityName: customer?.city ?? "", phone: customer?.phone ?? "" }} extra={customer ?? {}} />
            {!customer && <Card title="Primer contacto">
              <p className="mb-4 text-sm text-slate-600">Opcional. Si registras un contacto, incluye su nombre.</p>
              <ContactFields />
            </Card>}
          </div>
          <div className="space-y-5">
                <Card title="Seguimiento comercial">
                  <div className="grid gap-4">
                    <Field label="Responsable">
                      <select name="ownerId" defaultValue={customer?.ownerId ?? ""} className={input}>
                        <option value="">Sin asignar</option>
                        {owners.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
                      </select>
                    </Field>
                    <Field label="Sector o actividad" hint="P. ej. Construcción, Retail, Salud"><input name="industry" defaultValue={customer?.industry ?? ""} className={input} /></Field>
                    <Field label="¿Cómo nos conoció?">
                      <select name="source" defaultValue={customer?.source ?? ""} className={input}>
                        <option value="">—</option>
                        {(customer?.source && !SOURCES.includes(customer.source) ? [customer.source, ...SOURCES] : SOURCES).map((x) => <option key={x}>{x}</option>)}
                      </select>
                    </Field>
                    <Field label="Etiquetas" hint={allTags.length ? `En uso: ${allTags.slice(0, 8).join(", ")}${allTags.length > 8 ? "…" : ""}` : "Separadas por coma, p. ej. Mayorista, VIP"}>
                      <input name="tags" defaultValue={customer?.tags?.join(", ") ?? ""} placeholder="Mayorista, Distribuidor…" className={input} />
                    </Field>
                    <Field label="Notas internas"><textarea name="notes" rows={3} defaultValue={customer?.notes ?? ""} placeholder="Horarios de recibo, cómo le gusta que lo atiendan, acuerdos…" className={input} /></Field>
                  </div>
                </Card>
                <Card title="Autorización de datos personales">
                  <div className="grid gap-3 text-sm">
                    <input type="hidden" name="dataConsentField" value="1" />
                    <label className="flex items-start gap-2"><input type="checkbox" name="dataConsent" defaultChecked={customer?.dataConsent ?? false} className="mt-0.5 h-4 w-4" />
                      <span>Autorizó el tratamiento de sus datos (Ley 1581 de 2012)<span className="block text-xs text-slate-500">Necesaria para enviarle cotizaciones, correos o mensajes comerciales.</span></span></label>
                    <Field label="¿Cómo autorizó?">
                      <select name="dataConsentChannel" defaultValue={customer?.dataConsentChannel ?? ""} className={input}>
                        <option value="">—</option>
                        {Object.entries(CONSENT_CHANNELS).map(([k, l]) => <option key={k} value={k}>{l}</option>)}
                      </select>
                    </Field>
                  </div>
                </Card>
                <Card title="Precios y condiciones de pago">
                  <div className="grid gap-4">
                    <Field label="Cupo de crédito"><input name="creditLimit" type="number" min="0" step="any" inputMode="decimal" placeholder="Sin cupo" defaultValue={customer?.creditLimit == null ? "" : String(customer.creditLimit)} className={input} />
                      <span className="mt-1 block text-xs font-normal text-slate-500">Al vender se avisa si lo que debe más la nueva venta lo supera. Vacío = sin límite.</span></Field>
                    {pricelists.length > 0 && <Field label="Lista de precios"><select name="pricelistId" defaultValue={customer?.pricelistId ?? ""} className={input}><option value="">Precio base</option>{pricelists.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select></Field>}
                    {terms.length > 0 && <Field label="Plazo de pago"><select name="paymentTermId" defaultValue={customer?.paymentTermId ?? ""} className={input}><option value="">—</option>{terms.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}</select></Field>}
                  </div>
                </Card>
              {defs.length > 0 && <Card title="Clasificación del cliente">
                <CustomFieldInputs defs={defs} values={(customer?.customFields ?? {}) as Record<string, unknown>} users={users} legend={null} />
              </Card>}
          </div>
        </div>
        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-[var(--ork-rule)] pt-4">
          <p className="text-xs text-slate-600">* Campos obligatorios</p>
          <div className="flex flex-wrap gap-3">
          <Link href={customer ? `/crm/customers/${customer.id}` : "/crm/customers"} className={btn.secondary}>Cancelar</Link>
          <SubmitButton className={btn.primary}>{customer ? "Guardar cambios" : "Crear cliente"}</SubmitButton>
          </div>
        </div>
    </ActionForm>
  );
}
