import { ActionForm } from "@/components/action-form";
import { Badge, btn, Field, input } from "@/components/ui";
import { localDay } from "@/lib/apps/finance";
import { CategorySelect, MoneyInput } from "../shared";
import type { ActionResult } from "@/components/action-form";

type Tone = { label: string; tone: string };
export function StatusBadge({ map, status }: { map: Record<string, Tone>; status: string }) {
  const s = map[status] ?? { label: status, tone: "slate" };
  return <Badge tone={s.tone}>{s.label}</Badge>;
}

/** Campos de un gasto (legalización o vale de caja menor), con su soporte. */
export function LineFields({ suppliers, receiptMin, receiptRequired }: { suppliers: { id: string; name: string; taxId: string | null }[]; receiptMin: number; receiptRequired?: boolean }) {
  return (
    <>
      <div className="grid grid-cols-2 gap-2">
        <Field label="Fecha *"><input type="date" name="spentOn" required defaultValue={localDay()} max={localDay()} className={input} /></Field>
        <Field label="Valor total *" hint="Con IVA incluido"><MoneyInput name="amount" required /></Field>
      </div>
      <Field label="Categoría *"><CategorySelect /></Field>
      <div className="grid grid-cols-2 gap-2">
        <Field label="IVA incluido">
          <select name="taxRate" defaultValue="" className={input}>
            <option value="">Sin IVA / lo escribo</option>
            <option value="19">Incluye IVA 19 %</option>
            <option value="5">Incluye IVA 5 %</option>
          </select>
        </Field>
        <Field label="Valor del IVA"><MoneyInput name="taxAmount" /></Field>
      </div>
      {suppliers.length > 0 && (
        <Field label="Proveedor registrado">
          <select name="supplierId" defaultValue="" className={input}>
            <option value="">— No está registrado —</option>
            {suppliers.map((s) => <option key={s.id} value={s.id}>{s.name}{s.taxId ? ` · NIT ${s.taxId}` : ""}</option>)}
          </select>
        </Field>
      )}
      <div className="grid grid-cols-2 gap-2">
        <Field label={suppliers.length ? "…o a quién le pagaste" : "A quién le pagaste *"}><input name="vendor" className={input} placeholder="Ej. Restaurante El Cielo" /></Field>
        <Field label="NIT o cédula"><input name="vendorNit" className={input} inputMode="numeric" /></Field>
      </div>
      <Field label="Descripción"><input name="description" className={input} placeholder="Ej. Almuerzo con cliente" /></Field>
      <Field label={`Soporte${receiptRequired ? " *" : ""}`} hint={receiptMin > 0 ? `Obligatorio desde $${receiptMin.toLocaleString("es-CO")}. Foto o PDF de la factura o recibo.` : "Obligatorio: foto o PDF de la factura o recibo."}>
        <input type="file" name="receipt" accept="image/*,application/pdf" className="text-xs file:mr-2 file:rounded-full file:border-0 file:bg-slate-100 file:px-3 file:py-1 file:text-xs" />
      </Field>
    </>
  );
}

/** Aprobar o rechazar (con motivo) desde el documento. */
export function DecisionForm({ action, entityType, id }: { action: (p: ActionResult, f: FormData) => Promise<ActionResult>; entityType: string; id: string }) {
  return (
    <ActionForm action={action} className="space-y-2">
      <input type="hidden" name="entityType" value={entityType} />
      <input type="hidden" name="id" value={id} />
      <Field label="Comentario" hint="Obligatorio si rechazas: quien lo pidió sabrá qué corregir"><input name="comment" className={input} /></Field>
      <div className="flex gap-2">
        <button name="decision" value="approve" className={btn.primary}>Aprobar</button>
        <button name="decision" value="reject" className={btn.secondary}>Rechazar</button>
      </div>
    </ActionForm>
  );
}
