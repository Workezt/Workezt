import Link from "@/components/plink";
import { btn, Field, input } from "@/components/ui";
import { addMonths, isYm, localDay, MANUAL_CATEGORIES, monthLabel, type FinanceFormOptions } from "@/lib/apps/finance";
import { uvtFor } from "@/lib/apps/tax/withholding";
import { money } from "@/lib/ui/format";
import { csvSafe } from "@/lib/ui/csv";

/** Mes de la URL (?month=YYYY-MM) o el actual. */
export async function monthParam(searchParams: Promise<{ month?: string | string[] }>) {
  const { month } = await searchParams;
  return isYm(month) ? month : localDay().slice(0, 7);
}

/** Selector de mes: ‹ noviembre de 2026 › · Hoy */
export function MonthNav({ ym, path }: { ym: string; path: string }) {
  const thisYm = localDay().slice(0, 7);
  const link = (m: string) => `${path}${path.includes("?") ? "&" : "?"}month=${m}`;
  const arrow = "grid h-8 w-8 place-items-center rounded-full border border-slate-300 bg-white text-slate-600 hover:border-[var(--ork-violet)] hover:text-[var(--ork-violet)]";
  return (
    <div className="flex items-center gap-2">
      <Link href={link(addMonths(ym, -1))} className={arrow} aria-label="Mes anterior">‹</Link>
      <span className="min-w-[150px] text-center text-sm font-semibold text-[var(--ork-ink)]">{monthLabel(ym).replace(/^./, (c) => c.toUpperCase())}</span>
      <Link href={link(addMonths(ym, 1))} className={arrow} aria-label="Mes siguiente">›</Link>
      {ym !== thisYm && <Link href={path} className={btn.small}>Hoy</Link>}
    </div>
  );
}

/** Categorías que se registran a mano, agrupadas. */
export function CategorySelect({ name = "category", defaultValue }: { name?: string; defaultValue?: string }) {
  const groups = [...new Set(MANUAL_CATEGORIES.map((c) => c.group))];
  return (
    <select name={name} required defaultValue={defaultValue ?? ""} className={input}>
      <option value="" disabled>Elige una categoría</option>
      {groups.map((g) => (
        <optgroup key={g} label={g}>
          {MANUAL_CATEGORIES.filter((c) => c.group === g).map((c) => <option key={c.id} value={c.id}>{c.label}</option>)}
        </optgroup>
      ))}
    </select>
  );
}

export { RowAction } from "@/components/row-action";

/** Barra horizontal de avance (gastado vs. presupuesto). */
export function Bar({ value, max, over }: { value: number; max: number; over?: boolean }) {
  const pct = max > 0 ? Math.min(100, (value / max) * 100) : 0;
  return (
    <div className="h-1.5 w-full overflow-hidden rounded-full bg-slate-100">
      <div className={`h-full rounded-full ${over ? "bg-rose-500" : "bg-[var(--ork-violet)]"}`} style={{ width: `${pct}%` }} />
    </div>
  );
}

export const tone = (v: number) => (v < 0 ? "text-rose-600" : "text-emerald-700");

/** Fecha de una columna @db.Date (día sin hora, guardado a medianoche UTC). */
export const day = (d: Date) => d.toLocaleDateString("es-CO", { day: "2-digit", month: "short", year: "numeric", timeZone: "UTC" });

/** Día por defecto de un formulario: hoy si se está viendo el mes actual; si no, el 1 del mes. */
export const defaultDayFor = (ym: string) => (localDay().startsWith(ym) ? localDay() : `${ym}-01`);

/** Enlace de descarga CSV para Excel (separador ; y BOM para que abra bien con tildes). */
export function csvHref(rows: (string | number)[][]) {
  const cell = (c: string | number) => `"${csvSafe(c).replace(/"/g, '""')}"`;
  return `data:text/csv;charset=utf-8,${encodeURIComponent("\uFEFF" + rows.map((r) => r.map(cell).join(";")).join("\n"))}`;
}

/** Valor para CSV: número con coma decimal, como lo lee Excel en español. */
export const csvNum = (v: number) => String(Math.round(v * 100) / 100).replace(".", ",");

/** Campo de valor en pesos: acepta "1.500.000" o "1500000" (el servidor entiende ambos). */
export function MoneyInput({ name, defaultValue, required, className, ariaLabel }: { name: string; defaultValue?: number; required?: boolean; className?: string; ariaLabel?: string }) {
  return (
    <input type="text" inputMode="decimal" name={name} required={required} autoComplete="off" aria-label={ariaLabel}
      defaultValue={defaultValue ? defaultValue.toLocaleString("es-CO") : ""} placeholder="Ej. 1.500.000" pattern="[0-9.,$ ]*"
      title="Solo números; puedes usar puntos de miles y coma decimal" className={className ?? input} />
  );
}

/** Tope para capitalizar un equipo como activo fijo: 50 UVT del año. */
export const capitalizationThreshold = (year: number) => 50 * uvtFor(year).value;

type ExpenseDefaults = {
  spentOn: string; category?: string; amount?: number; taxAmount?: number; description?: string; vendor?: string;
  supplierId?: string | null; journalId?: string | null; paid?: boolean; customerId?: string | null;
};

/** Campos del formulario de gasto (registrar y corregir). */
export function ExpenseFields({ opts, d, cur }: { opts: FinanceFormOptions; d: ExpenseDefaults; cur: string }) {
  const year = Number(d.spentOn.slice(0, 4));
  const bank = opts.journals.find((j) => j.type === "BANK") ?? opts.journals[0];
  const knownSupplier = !!d.supplierId && opts.suppliers.some((s) => s.id === d.supplierId);
  return (
    <>
      <Field label="Fecha *"><input type="date" name="spentOn" required defaultValue={d.spentOn} className={input} /></Field>
      <Field label="Categoría *" hint={`Equipos: si uno cuesta más de 50 UVT (${money(capitalizationThreshold(year), cur)} en ${year}), regístralo como activo en Contabilidad para depreciarlo, no como gasto.`}>
        <CategorySelect defaultValue={d.category} />
        <Link href="/accounting/assets/new" className="mt-1 inline-block text-xs text-[var(--ork-violet)] hover:underline">Registrar un equipo como activo fijo →</Link>
      </Field>
      <Field label="Valor total *" hint="Lo que se pagó, con IVA incluido"><MoneyInput name="amount" required defaultValue={d.amount} /></Field>
      <div className="grid grid-cols-2 gap-2">
        <Field label="IVA incluido" hint="Elige la tarifa y se calcula…">
          <select name="taxRate" defaultValue="" className={input}>
            <option value="">Sin IVA / lo escribo</option>
            <option value="19">Incluye IVA 19 %</option>
            <option value="5">Incluye IVA 5 %</option>
          </select>
        </Field>
        <Field label="Valor del IVA" hint="…o deja «lo escribo» y pon el de la factura"><MoneyInput name="taxAmount" defaultValue={d.taxAmount} /></Field>
      </div>
      <p className="-mt-1 text-xs text-slate-400">El IVA descontable no es costo: Finanzas cuenta el gasto sin IVA y Contabilidad lleva el IVA a su cuenta.</p>
      <Field label="Descripción"><input name="description" defaultValue={d.description} className={input} placeholder="Ej. Tóner impresora" /></Field>
      <Field label="Proveedor" hint="Elige uno registrado (con NIT) para que quede bien en Contabilidad">
        <select name="supplierId" defaultValue={knownSupplier ? d.supplierId! : ""} className={input}>
          <option value="">— No está registrado —</option>
          {opts.suppliers.map((s) => <option key={s.id} value={s.id}>{s.name}{s.taxId ? ` · NIT ${s.taxId}` : ""}</option>)}
        </select>
      </Field>
      <Field label="…o nombre del proveedor" hint="Si no está registrado"><input name="vendor" defaultValue={knownSupplier ? "" : d.vendor} className={input} /></Field>
      <div className="grid grid-cols-2 gap-2">
        <Field label="Estado">
          <select name="paid" defaultValue={d.paid === false ? "0" : "1"} className={input}>
            <option value="1">Pagado</option>
            <option value="0">A crédito (por pagar)</option>
          </select>
        </Field>
        <Field label="Pagado desde" hint="Si es a crédito, no aplica">
          <select name="journalId" defaultValue={d.journalId ?? bank?.id ?? ""} className={input}>
            {opts.journals.length === 0 && <option value="">Banco principal</option>}
            {opts.journals.map((j) => <option key={j.id} value={j.id}>{j.name}{j.type === "CASH" ? " (caja)" : ""}</option>)}
          </select>
        </Field>
      </div>
      <Field label="Cargar a cliente" hint="Para medir la rentabilidad por cliente">
        <select name="customerId" defaultValue={d.customerId ?? ""} className={input}><option value="">—</option>{opts.customers.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select>
      </Field>
    </>
  );
}
