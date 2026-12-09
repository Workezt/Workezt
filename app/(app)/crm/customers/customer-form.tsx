import Link from "@/components/plink";
import { ContactFields } from "./contact-fields";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { CustomFieldInputs } from "@/components/custom-fields";
import { btn, Card, Field, input } from "@/components/ui";
import { saveCustomer } from "../actions";
import type { FieldDef } from "@/lib/core/custom-fields";

type Customer = { id: string; name: string; taxId: string | null; email: string | null; phone: string | null; city: string | null; ownerId: string | null; pricelistId: string | null; paymentTermId: string | null; creditLimit?: unknown; tags?: string[]; customFields: unknown };
type Opt = { id: string; name: string };

/** `owners`: a quién se puede dejar como responsable (por defecto, todas las personas). */
export function CustomerForm({ customer, defs, users, owners = users, pricelists = [], terms = [], allTags = [] }: { customer?: Customer; defs: (FieldDef & { id: string })[]; users: Opt[]; owners?: Opt[]; pricelists?: Opt[]; terms?: Opt[]; allTags?: string[] }) {
  return (
    <ActionForm action={saveCustomer} className="max-w-6xl space-y-5">
        {customer && <input type="hidden" name="id" value={customer.id} />}
        <div className="grid items-start gap-5 lg:grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)]">
          <div className="space-y-5">
            <Card title="Datos del cliente">
              <div className="grid gap-4 sm:grid-cols-2">
              <Field label="Nombre / Razón social *"><input name="name" required defaultValue={customer?.name} className={input} /></Field>
              <Field label="NIT / Documento"><input name="taxId" defaultValue={customer?.taxId ?? ""} className={input} /></Field>
              <Field label="Correo electrónico"><input name="email" type="email" autoComplete="email" defaultValue={customer?.email ?? ""} className={input} /></Field>
              <Field label="Teléfono"><input name="phone" type="tel" autoComplete="tel" defaultValue={customer?.phone ?? ""} className={input} /></Field>
              <Field label="Ciudad"><input name="city" defaultValue={customer?.city ?? ""} className={input} /></Field>
              <Field label="Responsable">
                <select name="ownerId" defaultValue={customer?.ownerId ?? ""} className={input}>
                  <option value="">Sin asignar</option>
                  {owners.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
                </select>
              </Field>
              <Field label="Etiquetas" className="sm:col-span-2" hint={allTags.length ? `En uso: ${allTags.slice(0, 8).join(", ")}${allTags.length > 8 ? "…" : ""}` : "Separadas por coma, p. ej. Mayorista, VIP"}>
                <input name="tags" defaultValue={customer?.tags?.join(", ") ?? ""} placeholder="Mayorista, Distribuidor…" className={input} />
              </Field>
              </div>
            </Card>
            {!customer && <Card title="Primer contacto">
              <p className="mb-4 text-sm text-slate-600">Opcional. Si registras un contacto, incluye su nombre.</p>
              <ContactFields />
            </Card>}
          </div>
          <div className="space-y-5">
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
