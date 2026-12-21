import { requireModule } from "@/lib/core/context";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { RowAction } from "@/components/row-action";
import { Badge, btn, Card, Field, input, PageHeader } from "@/components/ui";
import { ensurePos } from "@/lib/apps/pos";
import { toggleRegister, upsertRegister } from "../actions";

export const metadata = { title: "Configuración · Punto de venta" };

type Reg = { id: string; name: string; warehouseId: string | null; cashJournalId: string; cardJournalId: string | null; transferJournalId: string | null; receiptHeader: string; receiptFooter: string; autoPrint: boolean; maxDiscountPct: number; allowPriceChange: boolean; quickCash: number[]; cashTolerance: unknown };

export default async function PosConfig() {
  const ctx = await requireModule("pos", "pos.manage");
  await ensurePos(ctx);
  const [registers, journals, warehouses] = await Promise.all([
    ctx.db.posRegister.findMany({ orderBy: { name: "asc" } }),
    ctx.db.journal.findMany({ where: { active: true, type: { in: ["BANK", "CASH"] } }, orderBy: { code: "asc" } }),
    ctx.db.warehouse.findMany({ where: { active: true, kind: { not: "QUARANTINE" } }, orderBy: { position: "asc" } }),
  ]);
  const cash = journals.filter((j) => j.type === "CASH");

  const form = (r?: Reg) => (
    <ActionForm action={upsertRegister} className="space-y-3">
      {r && <input type="hidden" name="id" value={r.id} />}
      <Field label="Nombre *"><input name="name" required defaultValue={r?.name ?? ""} className={input} placeholder="Ej. Caja tienda centro" /></Field>
      <Field label="Almacén" hint="De dónde sale la mercancía; vacío = almacén principal">
        <select name="warehouseId" defaultValue={r?.warehouseId ?? ""} className={input}><option value="">Principal</option>{warehouses.map((w) => <option key={w.id} value={w.id}>{w.code} · {w.name}</option>)}</select>
      </Field>
      <Field label="Diario de efectivo *"><select name="cashJournalId" required defaultValue={r?.cashJournalId ?? cash[0]?.id} className={input}>{cash.map((j) => <option key={j.id} value={j.id}>{j.name}</option>)}</select></Field>
      <Field label="Diario de tarjeta"><select name="cardJournalId" defaultValue={r?.cardJournalId ?? ""} className={input}><option value="">Banco por defecto</option>{journals.map((j) => <option key={j.id} value={j.id}>{j.name}</option>)}</select></Field>
      <Field label="Diario de transferencias, Nequi y Daviplata"><select name="transferJournalId" defaultValue={r?.transferJournalId ?? ""} className={input}><option value="">Banco por defecto</option>{journals.map((j) => <option key={j.id} value={j.id}>{j.name}</option>)}</select></Field>
      <fieldset className="space-y-3 rounded-xl border border-[var(--ork-rule)] p-3">
        <legend className="px-1 text-xs font-semibold text-stone-600">Tiquete</legend>
        <Field label="Encabezado" hint="NIT, dirección, teléfono, régimen…"><textarea name="receiptHeader" rows={3} defaultValue={r?.receiptHeader ?? ""} className={input} placeholder={"NIT 900.123.456-8\nCra 10 # 20-30, Bogotá\nTel. 601 555 0000"} /></Field>
        <Field label="Pie" hint="Políticas de cambio, redes, mensaje"><textarea name="receiptFooter" rows={2} defaultValue={r?.receiptFooter ?? "Gracias por su compra"} className={input} /></Field>
        <label className="flex items-center gap-2 text-sm"><input type="checkbox" name="autoPrint" defaultChecked={r?.autoPrint ?? false} /> Abrir el tiquete para imprimir al cobrar</label>
      </fieldset>
      <fieldset className="space-y-3 rounded-xl border border-[var(--ork-rule)] p-3">
        <legend className="px-1 text-xs font-semibold text-stone-600">Controles del cajero</legend>
        <Field label="Descuento máximo por línea (%)" hint="Quien configura cajas no tiene tope"><input name="maxDiscountPct" type="number" min={0} max={100} defaultValue={r?.maxDiscountPct ?? 100} className={input} /></Field>
        <label className="flex items-center gap-2 text-sm"><input type="checkbox" name="allowPriceChange" defaultChecked={r?.allowPriceChange ?? false} /> Permitir cambiar el precio en caja</label>
        <Field label="Diferencia aceptada en el arqueo" hint="Si el faltante o sobrante al cerrar es mayor, se explica y lo aprueba un supervisor"><input name="cashTolerance" inputMode="decimal" defaultValue={r ? Number(r.cashTolerance) : 5000} className={input} /></Field>
        <Field label="Billetes rápidos" hint="Separados por coma"><input name="quickCash" defaultValue={(r?.quickCash ?? [10000, 20000, 50000, 100000]).join(", ")} className={input} /></Field>
      </fieldset>
      <SubmitButton className={btn.primary}>{r ? "Guardar" : "Crear caja"}</SubmitButton>
    </ActionForm>
  );

  return (
    <>
      <PageHeader title="Cajas registradoras" subtitle="Cada caja tiene su almacén y la cuenta de banco o caja donde entra cada medio de pago." crumbs={[{ label: "Punto de venta", href: "/pos" }, { label: "Configuración" }]} />
      <div className="grid gap-6 lg:grid-cols-3">
        {registers.map((r) => (
          <Card key={r.id} title={r.name} actions={<div className="flex items-center gap-2">{!r.active && <Badge>Inactiva</Badge>}<RowAction action={toggleRegister} fields={{ id: r.id }} label={r.active ? "Desactivar" : "Activar"} /></div>}>
            {form(r)}
          </Card>
        ))}
        <Card title="Nueva caja">{form()}</Card>
      </div>
    </>
  );
}
