import { randomUUID } from "node:crypto";
import { requireModule } from "@/lib/core/context";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { btn, Card, Field, input, PageHeader } from "@/components/ui";
import Link from "@/components/plink";
import { ensureAccounting, localDay, MANUAL_LINES_MAX } from "@/lib/apps/accounting";
import { addEntry } from "../../actions";

export const metadata = { title: "Nuevo asiento · Contabilidad" };
const ROWS = 8;

export default async function NewEntry({ searchParams }: { searchParams: Promise<{ rows?: string }> }) {
  const ctx = await requireModule("accounting", "accounting.write");
  await ensureAccounting(ctx);
  // Filas visibles (?rows=): 8 por defecto, hasta el máximo de líneas por asiento
  const asked = Math.trunc(Number((await searchParams).rows));
  const rows = Number.isFinite(asked) && asked > ROWS ? Math.min(asked, MANUAL_LINES_MAX) : ROWS;
  const [accounts, journals] = await Promise.all([
    ctx.db.account.findMany({ where: { active: true }, orderBy: { code: "asc" }, select: { id: true, code: true, name: true } }),
    ctx.db.journal.findMany({ where: { active: true }, orderBy: { code: "asc" } }),
  ]);
  const cell = "w-full rounded-md border border-slate-200 bg-white px-2 py-1.5 text-sm outline-none focus:border-[var(--brand)]";

  return (
    <>
      <PageHeader title="Nuevo asiento" subtitle="Ajustes, depreciaciones, provisiones, aportes, saldos iniciales… Los débitos deben sumar lo mismo que los créditos." crumbs={[{ label: "Contabilidad", href: "/accounting" }, { label: "Asientos", href: "/accounting/entries" }, { label: "Nuevo" }]} />
      <ActionForm action={addEntry} className="space-y-6">
        {/* Uno por formulario: si el envío se repite (doble clic, reintento) no se registra dos veces */}
        <input type="hidden" name="token" value={randomUUID()} />
        <Card>
          <div className="grid gap-4 sm:grid-cols-4">
            <Field label="Fecha *"><input type="date" name="date" required defaultValue={localDay()} className={input} /></Field>
            <Field label="Diario">
              <select name="journalId" className={input} defaultValue={journals.find((j) => j.type === "GENERAL")?.id ?? ""}>
                {journals.map((j) => <option key={j.id} value={j.id}>{j.code} · {j.name}</option>)}
              </select>
            </Field>
            <Field label="Referencia"><input name="reference" className={input} placeholder="Soporte, documento…" /></Field>
            <Field label="Concepto *"><input name="memo" required className={input} placeholder="Ej. Depreciación noviembre" /></Field>
          </div>
        </Card>
        <Card title="Movimientos" padded={false}>
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead><tr className="border-b border-slate-200 text-left text-xs uppercase tracking-wide text-slate-500">
                <th className="px-3 py-2 font-medium">Cuenta</th><th className="px-3 py-2 font-medium">Tercero</th><th className="w-36 px-3 py-2 font-medium">NIT / documento</th><th className="px-3 py-2 font-medium">Detalle</th>
                <th className="w-36 px-3 py-2 text-right font-medium">Débito</th><th className="w-36 px-3 py-2 text-right font-medium">Crédito</th>
              </tr></thead>
              <tbody className="divide-y divide-slate-100">
                {Array.from({ length: rows }, (_, i) => (
                  <tr key={i}>
                    <td className="px-3 py-1.5">
                      <select name={`account_${i}`} defaultValue="" className={cell} aria-label={`Cuenta fila ${i + 1}`}>
                        <option value="">—</option>
                        {accounts.map((a) => <option key={a.id} value={a.id}>{a.code} · {a.name}</option>)}
                      </select>
                    </td>
                    <td className="px-3 py-1.5"><input name={`partner_${i}`} className={cell} aria-label={`Tercero fila ${i + 1}`} /></td>
                    <td className="px-3 py-1.5"><input name={`nit_${i}`} inputMode="numeric" className={cell} aria-label={`NIT fila ${i + 1}`} /></td>
                    <td className="px-3 py-1.5"><input name={`desc_${i}`} className={cell} aria-label={`Detalle fila ${i + 1}`} /></td>
                    <td className="px-3 py-1.5"><input name={`debit_${i}`} inputMode="decimal" className={`${cell} text-right font-mono`} aria-label={`Débito fila ${i + 1}`} /></td>
                    <td className="px-3 py-1.5"><input name={`credit_${i}`} inputMode="decimal" className={`${cell} text-right font-mono`} aria-label={`Crédito fila ${i + 1}`} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="px-4 py-3 text-xs text-slate-500">
            Deja vacías las filas que no uses. Puedes escribir valores como 1.250.000 o 1250000. Si escribes el nombre de un cliente o proveedor registrado sin NIT, se toma el de su ficha.
            {rows < MANUAL_LINES_MAX && <> <Link href={`/accounting/entries/new?rows=${Math.min(rows + 12, MANUAL_LINES_MAX)}`} className="text-[var(--ork-violet)] hover:underline">Más filas</Link> (máximo {MANUAL_LINES_MAX}; se pierde lo escrito).</>}
          </p>
        </Card>
        <SubmitButton className={btn.primary}>Registrar asiento</SubmitButton>
      </ActionForm>
    </>
  );
}
