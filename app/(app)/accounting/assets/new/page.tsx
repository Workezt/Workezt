import { requireModule } from "@/lib/core/context";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { btn, Card, Empty, Field, input, PageHeader } from "@/components/ui";
import { money } from "@/lib/ui/format";
import { ensureAccounting, loadSetup } from "@/lib/apps/accounting";
import { ACQUISITION_MODES, AREAS, listCategories, lowValueThreshold } from "@/lib/apps/fixed-assets";
import { todayKey } from "@/lib/apps/ops-shared";
import { addAsset } from "../actions";

export const metadata = { title: "Registrar activo fijo · Contabilidad" };

const years = (months: number) => (months % 12 === 0 ? `${months / 12} años` : `${months} meses`);

export default async function NewAsset() {
  const ctx = await requireModule("accounting", "accounting.write");
  const crumbs = [{ label: "Contabilidad", href: "/accounting" }, { label: "Activos fijos", href: "/accounting/assets" }, { label: "Registrar" }];
  if (ctx.restricted("deny:costs")) {
    return (
      <>
        <PageHeader title="Registrar activo fijo" crumbs={crumbs} />
        <Empty title="Tu rol no ve costos">Registrar un activo fijo exige su costo. Pide acceso a quien administra los roles de la empresa.</Empty>
      </>
    );
  }
  await ensureAccounting(ctx);
  const today = todayKey();
  const year = Number(today.slice(0, 4));
  const [cats, setup, employees, suppliers, bills, journals, top] = await Promise.all([
    listCategories(ctx), loadSetup(ctx),
    ctx.db.employee.findMany({ where: { status: "ACTIVE" }, select: { id: true, name: true }, orderBy: { name: "asc" }, take: 500 }),
    ctx.db.supplier.findMany({ select: { id: true, name: true }, orderBy: { name: "asc" }, take: 500 }),
    ctx.db.bill.findMany({ where: { status: { not: "void" } }, select: { id: true, number: true, supplierRef: true, total: true, supplier: { select: { name: true } } }, orderBy: { issuedAt: "desc" }, take: 200 }),
    ctx.db.journal.findMany({ where: { type: { in: ["BANK", "CASH"] }, active: true }, select: { id: true, code: true, name: true }, orderBy: { code: "asc" } }),
    lowValueThreshold(ctx, year),
  ]);
  const cur = ctx.org.currency;

  return (
    <>
      <PageHeader title="Registrar activo fijo" subtitle="Lo que la empresa compra para usar más de un año (equipos, muebles, vehículos, maquinaria, construcciones). Se deprecia cada mes en línea recta." crumbs={crumbs} />
      <ActionForm action={addAsset} className="grid gap-6 lg:grid-cols-3">
        <Card title="Activo" className="lg:col-span-2">
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Nombre *" className="sm:col-span-2"><input name="name" required maxLength={200} className={input} placeholder="Ej. Portátil Lenovo ThinkPad E14" /></Field>
            <Field label="Categoría *" hint={cats.map((c) => `${c.name}: ${years(c.usefulLifeMonths)}`).join(" · ")}>
              <select name="categoryKey" required className={input} defaultValue="computers">
                {cats.map((c) => <option key={c.key} value={c.key}>{c.name} ({c.assetCode})</option>)}
              </select>
            </Field>
            <Field label="Vida útil" hint="Vacío = la de la categoría (referencia fiscal art. 137 E.T.)">
              <div className="flex gap-2">
                <input name="usefulLife" inputMode="numeric" pattern="[0-9]*" className={input} placeholder="Ej. 5" />
                <select name="lifeUnit" defaultValue="years" className={`${input} max-w-28`}><option value="years">años</option><option value="months">meses</option></select>
              </div>
            </Field>
            <Field label="Fecha de compra *"><input type="date" name="acquisitionDate" required max={today} defaultValue={today} className={input} /></Field>
            <Field label="Empieza a usarse" hint="Desde este día se deprecia (por días el primer mes). Vacío = la fecha de compra."><input type="date" name="inServiceDate" className={input} /></Field>
            <Field label="Costo *" hint="Precio más lo necesario para ponerlo a funcionar (transporte, instalación). Sin el IVA descontable."><input name="cost" required inputMode="decimal" className={input} placeholder="Ej. 3.500.000" /></Field>
            <Field label="Valor residual" hint="Lo que esperas recuperar al final de su vida útil. Normalmente 0."><input name="salvageValue" inputMode="decimal" className={input} placeholder="0" /></Field>
            <Field label="Área que lo usa" hint="Define la cuenta de gasto de depreciación">
              <select name="area" defaultValue="admin" className={input}>{Object.entries(AREAS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select>
            </Field>
            <Field label="Menor cuantía">
              <label className="flex items-start gap-2 text-sm"><input type="checkbox" name="oneMonth" className="mt-1" /> <span>Depreciar todo en el mismo mes. Solo si cuesta hasta 50 UVT ({money(top, cur)} en {year}).</span></label>
            </Field>
          </div>
        </Card>
        <div className="space-y-6">
          <Card title="Ubicación y responsable">
            <div className="space-y-3">
              <Field label="Ubicación"><input name="location" maxLength={200} className={input} placeholder="Ej. Sede norte, piso 2" /></Field>
              <Field label="Responsable">
                <select name="employeeId" defaultValue="" className={input}><option value="">Sin responsable</option>{employees.map((e) => <option key={e.id} value={e.id}>{e.name}</option>)}</select>
              </Field>
              <Field label="Serial / placa"><input name="serial" maxLength={100} className={input} /></Field>
              <Field label="Centro de costo"><input name="costCenter" maxLength={100} className={input} placeholder="Ej. Ventas Bogotá" /></Field>
              <Field label="Notas"><textarea name="notes" rows={2} maxLength={2000} className={input} /></Field>
            </div>
          </Card>
        </div>
        <Card title="Compra y contabilización" className="lg:col-span-2">
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Proveedor"><select name="supplierId" defaultValue="" className={input}><option value="">—</option>{suppliers.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</select></Field>
            <Field label="Factura de proveedor"><select name="billId" defaultValue="" className={input}><option value="">—</option>{bills.map((b) => <option key={b.id} value={b.id}>{b.number}{b.supplierRef ? ` (${b.supplierRef})` : ""} · {b.supplier.name} · {money(b.total, cur)}</option>)}</select></Field>
            <Field label="¿Cómo se registra la compra?" className="sm:col-span-2">
              <div className="space-y-1.5">
                {Object.entries(ACQUISITION_MODES).map(([k, v]) => (
                  <label key={k} className="flex items-start gap-2 text-sm"><input type="radio" name="acquisition" value={k} defaultChecked={k === "none"} className="mt-1" /> <span>{v}</span></label>
                ))}
              </div>
            </Field>
            <Field label="Banco o caja (si fue de contado)">
              <select name="journalId" defaultValue="" className={input}><option value="">—</option>{journals.map((j) => <option key={j.id} value={j.id}>{j.code} · {j.name}</option>)}</select>
            </Field>
            <Field label="Cuenta a reclasificar (si está en una factura)" hint="Donde quedó la compra en la factura de proveedor">
              <select name="reclassCode" defaultValue="" className={input}>
                <option value="">{setup.roles.purchases.code} · {setup.roles.purchases.name} (compras)</option>
                <option value="5195">5195 · Gastos diversos</option>
              </select>
            </Field>
          </div>
          <p className="mt-3 text-xs text-slate-500">El asiento debita la cuenta del activo de la categoría por el costo y acredita el banco, proveedores (2205) o la cuenta de compras/gasto. Con «No contabilizar ahora» solo se crea el registro para depreciarlo.</p>
        </Card>
        <div className="lg:col-span-3"><SubmitButton className={btn.primary}>Registrar activo</SubmitButton></div>
      </ActionForm>
    </>
  );
}
