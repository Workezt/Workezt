import Link from "@/components/plink";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { RowAction } from "@/components/row-action";
import { Badge, btn, Card, input, Table, td } from "@/components/ui";
import { date, money } from "@/lib/ui/format";
import { DRAFT_NOTICE, type Draft } from "@/lib/apps/tax/forms/common";
import { markFiledAction, unmarkFiledAction } from "../actions";

/** Aviso fijo de todos los borradores. */
export function DraftBanner() {
  return <p className="mb-4 rounded-xl border border-amber-300 bg-amber-50 px-4 py-3 text-sm font-medium text-amber-900">{DRAFT_NOTICE}. Workezt no presenta declaraciones: los valores salen de lo registrado y el contador debe revisarlos.</p>;
}

type Deadline = { dueDate: Date | null; filedAt: Date | null; filingNumber: string; filedAmount: unknown } | null;

/** Renglones del borrador agrupados por sección, con su casilla (o «verificar») y enlace al detalle. */
export function DraftView({ d, deadline, canWrite, csvHref }: { d: Draft; deadline: Deadline; canWrite: boolean; csvHref: string }) {
  const sections = [...new Set(d.boxes.map((b) => b.section))];
  return (
    <>
      <DraftBanner />
      {d.warnings.length > 0 && <ul className="mb-4 list-disc space-y-1 rounded-xl border border-slate-200 bg-white px-8 py-3 text-sm text-slate-700">{d.warnings.map((w) => <li key={w}>{w}</li>)}</ul>}
      <div className="mb-4 flex flex-wrap items-center gap-3">
        <a href={csvHref} className={btn.secondary}>Descargar CSV</a>
        <Filing d={d} deadline={deadline} canWrite={canWrite} />
      </div>
      <div className="space-y-4">
        {sections.map((s) => (
          <Card key={s} title={s} padded={false}>
            <Table head={["Casilla", "Concepto", "Valor", ""]} right={[2]}>
              {d.boxes.filter((b) => b.section === s).map((b, i) => (
                <tr key={`${b.key ?? b.label}-${i}`} className={b.total ? "font-semibold" : ""}>
                  <td className={`${td} w-24 tabular-nums`}>{b.box || <span className="text-xs font-normal text-amber-700">verificar con el formulario oficial</span>}</td>
                  <td className={td}>{b.label}{b.hint && <p className="text-xs font-normal text-slate-400">{b.hint}</p>}{b.manual && <p className="text-xs font-normal text-amber-700">Llenar a mano</p>}</td>
                  <td className={`${td} text-right tabular-nums`}>{money(b.value)}</td>
                  <td className={`${td} w-24`}>{b.href && <Link href={b.href} className="text-xs text-sky-700 underline">Ver documentos</Link>}</td>
                </tr>
              ))}
            </Table>
          </Card>
        ))}
      </div>
      <details className="mt-4 text-xs text-slate-500"><summary>Fuentes</summary><ul className="mt-1 list-disc pl-5">{d.sources.map((s) => <li key={s}>{s}</li>)}</ul></details>
    </>
  );
}

export function Filing({ d, deadline, canWrite }: { d: Draft; deadline: Deadline; canWrite: boolean }) {
  const due = deadline?.dueDate ? <span className="text-sm text-slate-500">Vence {date(deadline.dueDate)} (<Link href="/tax/calendar" className="underline">calendario</Link>)</span> : <span className="text-sm text-slate-400">Sin fecha en el <Link href="/tax/calendar" className="underline">calendario</Link></span>;
  if (deadline?.filedAt) {
    return (
      <span className="flex flex-wrap items-center gap-2">
        <Badge tone="emerald">Presentada {date(deadline.filedAt)} · formulario {deadline.filingNumber || "—"}</Badge>
        {deadline.filedAmount != null && <span className="text-sm text-slate-500">Valor declarado {money(Number(deadline.filedAmount))}</span>}
        {canWrite && <RowAction action={unmarkFiledAction} fields={{ obligation: d.obligation, period: d.period }} label="Deshacer" />}
      </span>
    );
  }
  if (!canWrite) return due;
  return (
    <ActionForm action={markFiledAction} className="flex flex-wrap items-end gap-2">
      <input type="hidden" name="obligation" value={d.obligation} /><input type="hidden" name="period" value={d.period} />
      {due}
      <label className="text-xs text-slate-600">N.º del formulario presentado<input name="filingNumber" inputMode="numeric" className={`${input} w-44`} placeholder="3500612345678" /></label>
      <label className="text-xs text-slate-600">Fecha<input type="date" name="filedOn" className={input} /></label>
      <label className="text-xs text-slate-600">Valor pagado<input name="amount" inputMode="numeric" defaultValue={d.payable} className={`${input} w-32`} /></label>
      <SubmitButton className={btn.secondary} pendingText="Guardando…">Marcar como presentado</SubmitButton>
    </ActionForm>
  );
}

/** Tabla de documentos de un renglón. */
export function DetailTable({ rows, cols }: { rows: { date: Date | null; doc: string; party: string; base: number; amount: number; href: string }[]; cols: [string, string] }) {
  return (
    <Card padded={false}>
      <Table head={["Fecha", "Documento", "Tercero", cols[0], cols[1]]} right={[3, 4]} empty={rows.length === 0}>
        {rows.map((r, i) => <tr key={i}><td className={td}>{r.date ? date(r.date) : "—"}</td><td className={td}><Link href={r.href} className="text-sky-700 underline">{r.doc}</Link></td><td className={td}>{r.party}</td><td className={`${td} text-right tabular-nums`}>{money(r.base)}</td><td className={`${td} text-right tabular-nums`}>{money(r.amount)}</td></tr>)}
        {rows.length > 0 && <tr className="font-semibold"><td className={td} colSpan={3}>Total</td><td className={`${td} text-right tabular-nums`}>{money(rows.reduce((s, r) => s + r.base, 0))}</td><td className={`${td} text-right tabular-nums`}>{money(rows.reduce((s, r) => s + r.amount, 0))}</td></tr>}
      </Table>
    </Card>
  );
}
