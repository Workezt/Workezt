import Link from "@/components/plink";
import { requireModule } from "@/lib/core/context";
import { btn, Card, PageHeader, Table, td } from "@/components/ui";
import { money } from "@/lib/ui/format";
import { ensureAccounting, localDay, pendingPostings, vatPeriodicity, vatPeriods, vatReport } from "@/lib/apps/accounting";
import { PendingBanner } from "../shared";

export const metadata = { title: "IVA · Contabilidad" };

export default async function Taxes({ searchParams }: { searchParams: Promise<{ year?: string }> }) {
  const ctx = await requireModule("accounting", "accounting.read");
  await ensureAccounting(ctx);
  const thisYear = Number(localDay().slice(0, 4));
  const y = Number((await searchParams).year);
  const year = Number.isInteger(y) && y > 2000 && y <= thisYear + 1 ? y : thisYear;
  // Misma periodicidad que Impuestos → Reportes (la del RUT de la empresa: bimestral o cuatrimestral)
  const periodicity = await vatPeriodicity(ctx);
  const periods = vatPeriods(year, periodicity);
  const word = periodicity === "CUATRIMESTRAL" ? "cuatrimestre" : "bimestre";
  const [rows, pending] = await Promise.all([Promise.all(periods.map((p) => vatReport(ctx, p.from, p.to))), pendingPostings(ctx)]);
  const cur = ctx.org.currency;
  const total = rows.reduce((a, r) => ({ generated: a.generated + r.generated, deductible: a.deductible + r.deductible, payable: a.payable + r.payable }), { generated: 0, deductible: 0, payable: 0 });
  const today = localDay();

  return (
    <>
      <PageHeader
        title={`IVA por ${word}`}
        subtitle={`IVA generado en ventas menos IVA descontable en compras, por periodo ${periodicity === "CUATRIMESTRAL" ? "cuatrimestral" : "bimestral"} (la periodicidad se cambia en el RUT de la empresa, en Impuestos). Es el insumo del formulario 300 de la DIAN; revísalo con tu contador antes de declarar.`}
        crumbs={[{ label: "Contabilidad", href: "/accounting" }, { label: "IVA" }]}
        actions={<div className="flex gap-2"><Link href={`/accounting/taxes?year=${year - 1}`} className={btn.small}>‹ {year - 1}</Link>{year < thisYear && <Link href={`/accounting/taxes?year=${year + 1}`} className={btn.small}>{year + 1} ›</Link>}</div>}
      />
      <PendingBanner pending={pending} canWrite={ctx.can("accounting.write")} />
      <Card title={`Año ${year}`} padded={false}>
        <Table head={["Periodo", "IVA generado", "IVA descontable", "Saldo a pagar (a favor)", ""]} right={[1, 2, 3]}>
          {periods.map((p, i) => {
            const r = rows[i];
            const future = p.from.toISOString().slice(0, 10) > today;
            return (
              <tr key={p.label} className={future ? "text-slate-300" : ""}>
                <td className={`${td} font-medium`}>{p.label}</td>
                <td className={`${td} text-right tabular-nums`}>{money(r.generated, cur)}</td>
                <td className={`${td} text-right tabular-nums`}>{money(r.deductible, cur)}</td>
                <td className={`${td} text-right font-semibold tabular-nums ${r.payable < 0 ? "text-emerald-700" : ""}`}>{money(r.payable, cur)}</td>
                <td className={`${td} text-right`}>{!future && <Link href={`/accounting/reports?r=trial&from=${p.from.toISOString().slice(0, 10)}&to=${p.to.toISOString().slice(0, 10)}`} className={btn.small}>Detalle</Link>}</td>
              </tr>
            );
          })}
          <tr className="border-t-2 border-slate-300 font-bold">
            <td className={td}>Total año</td>
            <td className={`${td} text-right tabular-nums`}>{money(total.generated, cur)}</td>
            <td className={`${td} text-right tabular-nums`}>{money(total.deductible, cur)}</td>
            <td className={`${td} text-right tabular-nums`}>{money(total.payable, cur)}</td>
            <td className={td} />
          </tr>
        </Table>
      </Card>
      <p className="mt-3 text-xs text-slate-500">Un saldo negativo es IVA a favor. Las cuentas usadas (IVA generado e IVA descontable) se cambian en Cierre y configuración.</p>
    </>
  );
}
