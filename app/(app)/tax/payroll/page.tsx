import Link from "@/components/plink";
import { requireModule } from "@/lib/core/context";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { Badge, btn, Card, PageHeader, Stat, Table, td } from "@/components/ui";
import { money, num } from "@/lib/ui/format";
import { STATUS_LABEL, STATUS_TONE } from "@/lib/apps/tax/einvoice";
import { emitPayrollAction } from "../actions";

export const metadata = { title: "Nómina electrónica" };

/** Documento soporte de pago de nómina electrónica: uno por empleado y mes, transmitido dentro de los 10 primeros días del mes siguiente. */
export default async function Payroll({ searchParams }: PageProps<"/tax/payroll">) {
  const ctx = await requireModule("tax", "tax.read");
  const sp = await searchParams;
  const now = new Date();
  const def = new Date(now.getFullYear(), now.getMonth() - 1, 1);
  const month = /^\d{4}-\d{2}$/.test(String(sp.month)) ? String(sp.month) : `${def.getFullYear()}-${String(def.getMonth() + 1).padStart(2, "0")}`;
  const [y, m] = month.split("-").map(Number);
  const [slips, docs] = await Promise.all([
    ctx.db.payslip.findMany({ where: { period: { startsWith: month } }, include: { employee: { select: { id: true, name: true, documentNumber: true } } } }),
    ctx.db.eDocument.findMany({ where: { docType: "PAYROLL", sourceId: { endsWith: `:${month}` } } }),
  ]);
  const byEmp = new Map<string, { id: string; name: string; doc: string | null; gross: number; deductions: number; net: number; slips: number }>();
  for (const s of slips) {
    const e = byEmp.get(s.employeeId) ?? { id: s.employee.id, name: s.employee.name, doc: s.employee.documentNumber, gross: 0, deductions: 0, net: 0, slips: 0 };
    e.gross += Number(s.grossAmount); e.deductions += Number(s.deductions); e.net += Number(s.netAmount); e.slips++;
    byEmp.set(s.employeeId, e);
  }
  const rows = [...byEmp.values()].sort((a, b) => a.name.localeCompare(b.name));
  const docOf = new Map(docs.map((d) => [d.sourceId.split(":")[0], d]));
  const pending = rows.filter((r) => docOf.get(r.id)?.status !== "accepted");
  const prev = new Date(y, m - 2, 1), next = new Date(y, m, 1);
  const fmt = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
  const canWrite = ctx.can("tax.write");
  return (
    <>
      <PageHeader title={`Nómina electrónica · ${month}`} subtitle="Se arma con los desprendibles de nómina del mes de cada colaborador (Recursos Humanos). Plazo: primeros 10 días del mes siguiente."
        crumbs={[{ label: "Impuestos", href: "/tax" }, { label: "Nómina electrónica" }]}
        actions={<><Link href={`/tax/payroll?month=${fmt(prev)}`} className={btn.secondary}>← {fmt(prev)}</Link><Link href={`/tax/payroll?month=${fmt(next)}`} className={btn.secondary}>{fmt(next)} →</Link></>} />
      <div className="mb-6 grid gap-3 sm:grid-cols-3">
        <Stat label="Colaboradores con nómina" value={num(rows.length)} />
        <Stat label="Transmitidas" value={num(rows.length - pending.length)} />
        <Stat label="Total devengado" value={money(rows.reduce((s, r) => s + r.gross, 0))} />
      </div>
      <ActionForm action={emitPayrollAction}>
        <input type="hidden" name="month" value={month} />
        <Card padded={false} actions={canWrite && pending.length > 0 ? <SubmitButton className={btn.primary} pendingText="Transmitiendo…">Transmitir seleccionadas</SubmitButton> : undefined}>
          <Table head={["", "Colaborador", "Documento", "Desprendibles", "Devengado", "Deducciones", "Neto", "Nómina electrónica"]} empty={rows.length === 0}>
            {rows.map((r) => {
              const d = docOf.get(r.id);
              return (
                <tr key={r.id}>
                  <td className={td}>{canWrite && d?.status !== "accepted" && <input type="checkbox" name="employeeId" value={r.id} defaultChecked={!!r.doc} aria-label={`Transmitir ${r.name}`} />}</td>
                  <td className={td}>{r.name}</td>
                  <td className={td}>{r.doc ?? <Badge tone="rose">Falta</Badge>}</td>
                  <td className={`${td} tabular-nums`}>{num(r.slips)}</td>
                  <td className={`${td} tabular-nums`}>{money(r.gross)}</td>
                  <td className={`${td} tabular-nums`}>{money(r.deductions)}</td>
                  <td className={`${td} tabular-nums`}>{money(r.net)}</td>
                  <td className={td}>{d ? <Link href={`/tax/einvoicing/${d.id}`}><Badge tone={STATUS_TONE[d.status]}>{d.number} · {STATUS_LABEL[d.status]}</Badge></Link> : "—"}</td>
                </tr>
              );
            })}
          </Table>
        </Card>
      </ActionForm>
      {rows.length === 0 && <p className="mt-3 text-sm text-slate-500">No hay desprendibles cargados para {month}. Cárgalos en <Link href="/hr" className="underline">Recursos Humanos</Link>.</p>}
    </>
  );
}
