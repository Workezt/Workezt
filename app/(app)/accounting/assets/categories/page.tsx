import { requireModule } from "@/lib/core/context";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { btn, Card, Field, input, PageHeader } from "@/components/ui";
import { DEFAULT_CATEGORIES, listCategories } from "@/lib/apps/fixed-assets";
import { saveCategory } from "../actions";

export const metadata = { title: "Categorías · Activos fijos" };

export default async function Categories() {
  const ctx = await requireModule("accounting", "accounting.read");
  const cats = await listCategories(ctx);
  const canWrite = ctx.can("accounting.write") && !ctx.restricted("deny:costs");
  const def = new Map(DEFAULT_CATEGORIES.map((c) => [c.key, c]));

  return (
    <>
      <PageHeader
        title="Categorías de activos fijos"
        subtitle="Vida útil por defecto y cuentas PUC de cada categoría. Las vidas útiles vienen de la referencia fiscal (art. 137 E.T. y Decreto 1625 de 2016): construcciones 45 años, maquinaria y muebles 10, cómputo 5, vehículos 10. Si tu política contable (NIIF) usa otra vida útil, cámbiala aquí o en cada activo."
        crumbs={[{ label: "Contabilidad", href: "/accounting" }, { label: "Activos fijos", href: "/accounting/assets" }, { label: "Categorías" }]}
      />
      <p className="mb-4 text-sm text-slate-500">Si la empresa no tiene la subcuenta de 6 dígitos (p. ej. 159220), se usa la cuenta de 4 dígitos (1592); si tampoco existe, se crea. Los cambios valen para los activos que registres después: los ya registrados conservan sus cuentas.</p>
      <div className="grid gap-4 lg:grid-cols-2">
        {cats.map((c) => (
          <Card key={c.key} title={c.name}>
            <ActionForm action={saveCategory} className="grid gap-3 sm:grid-cols-2">
              <input type="hidden" name="key" value={c.key} />
              <Field label="Nombre"><input name="name" defaultValue={c.name} disabled={!canWrite} className={input} /></Field>
              <Field label="Vida útil (años)" hint={def.get(c.key) ? `Referencia: ${def.get(c.key)!.years} años` : undefined}><input name="years" inputMode="decimal" defaultValue={String(Math.round((c.usefulLifeMonths / 12) * 100) / 100).replace(".", ",")} disabled={!canWrite} className={input} /></Field>
              <Field label="Cuenta del activo"><input name="assetCode" defaultValue={c.assetCode} disabled={!canWrite} className={input} /></Field>
              <Field label="Depreciación acumulada"><input name="accumCode" defaultValue={c.accumCode} disabled={!canWrite} className={input} /></Field>
              <Field label="Gasto (administración)"><input name="expenseCode" defaultValue={c.expenseCode} disabled={!canWrite} className={input} /></Field>
              <Field label="Gasto (ventas)"><input name="expenseSalesCode" defaultValue={c.expenseSalesCode} disabled={!canWrite} className={input} /></Field>
              {canWrite && <div className="sm:col-span-2"><SubmitButton className={btn.secondary}>Guardar</SubmitButton></div>}
            </ActionForm>
          </Card>
        ))}
      </div>
    </>
  );
}
