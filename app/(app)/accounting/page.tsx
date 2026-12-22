import Link from "@/components/plink";
import { requireModule } from "@/lib/core/context";
import { btn, Card, PageHeader, Stat, Table, td } from "@/components/ui";
import { money } from "@/lib/ui/format";
import { dashboard, ensureAccounting, localDay, pendingPostings, vatPeriodicity, vatPeriods, vatReport } from "@/lib/apps/accounting";
import { amt, day, PendingBanner } from "./shared";

export const metadata = { title: "Contabilidad" };

export default async function AccountingHome() {
  const ctx = await requireModule("accounting", "accounting.read");
  await ensureAccounting(ctx);
  const today = localDay();
  const periodicity = await vatPeriodicity(ctx);
  const period = vatPeriods(Number(today.slice(0, 4)), periodicity).find((p) => p.to.toISOString().slice(0, 10) >= today)!;
  const [d, pending, vat, recent] = await Promise.all([
    dashboard(ctx),
    pendingPostings(ctx),
    vatReport(ctx, period.from, period.to),
    ctx.db.journalEntry.findMany({ orderBy: [{ date: "desc" }, { number: "desc" }], take: 8 }),
  ]);
  const cur = ctx.org.currency;
  const canWrite = ctx.can("accounting.write");

  return (
    <>
      <PageHeader
        title="Contabilidad"
        subtitle="Partida doble sobre lo que ya registran Facturación, Finanzas y Punto de venta. Cada documento genera su asiento; aquí concilias bancos y sacas los estados financieros."
        actions={canWrite ? <Link href="/accounting/entries/new" className={btn.primary}>Nuevo asiento</Link> : undefined}
      />
      <PendingBanner pending={pending} canWrite={canWrite} />

      <div className="mb-6 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <Stat label="Por cobrar" value={money(d.receivable.total, cur)} hint={`${d.receivable.count} factura(s)`} href="/invoicing" />
        <Stat label="Cartera vencida" value={money(d.receivable.overdue, cur)} hint={`${d.receivable.overdueCount} factura(s) atrasada(s)`} href="/invoicing" />
        <Stat label="Por pagar" value={money(d.payable.total, cur)} hint={`${d.payable.count} factura(s) de proveedor`} href="/invoicing/bills" />
        <Stat label={`IVA ${period.label}`} value={money(vat.payable, cur)} hint={`Generado ${money(vat.generated, cur)} · descontable ${money(vat.deductible, cur)}`} href="/accounting/taxes" />
      </div>

      <div className="grid gap-6 lg:grid-cols-3">
        <Card title="Bancos y caja" padded={false} className="lg:col-span-2">
          <Table head={["Diario", "En libros", "Extracto", "Por conciliar"]} right={[1, 2, 3]} empty={d.banks.length === 0}>
            {d.banks.map((b) => (
              <tr key={b.id}>
                <td className={td}>
                  <Link href={`/accounting/reconcile?journal=${b.id}`} className="font-medium text-[var(--ork-violet)] hover:underline">{b.name}</Link>
                  <p className="text-xs text-slate-400">{b.type === "CASH" ? "Caja" : "Banco"} · cuenta {b.account}</p>
                </td>
                <td className={`${td} whitespace-nowrap text-right tabular-nums`}>{money(b.book, cur)}</td>
                <td className={`${td} whitespace-nowrap text-right tabular-nums`}>{money(b.statement, cur)}</td>
                <td className={`${td} text-right`}>
                  <Link href={`/accounting/reconcile?journal=${b.id}`} className={b.toReconcile ? "font-semibold text-amber-700 hover:underline" : "text-slate-400 hover:underline"}>{b.toReconcile ? `${b.toReconcile} · conciliar` : "Conciliar"}</Link>
                </td>
              </tr>
            ))}
          </Table>
          <p className="px-4 py-3 text-xs text-slate-400">El saldo en libros es el de la cuenta contable del diario (si varios diarios comparten la cuenta, cada uno con los movimientos de sus asientos); el del extracto es la suma de los movimientos importados. Lo más claro es asignarle a cada banco su propia subcuenta en Cierre y configuración.</p>
        </Card>

        <Card title="Accesos">
          <ul className="space-y-2 text-sm">
            {[
              ["/accounting/reports?r=pl", "Estado de resultados"],
              ["/accounting/reports?r=bs", "Balance general"],
              ["/accounting/reports?r=trial", "Balance de prueba"],
              ["/accounting/reports?r=ledger", "Libro mayor"],
              ["/accounting/taxes", periodicity === "CUATRIMESTRAL" ? "IVA por cuatrimestre" : "IVA por bimestre"],
              ["/accounting/accounts", "Plan de cuentas"],
              ["/accounting/settings", "Cierre del año y bloqueo de periodo"],
            ].map(([href, label]) => (
              <li key={href}><Link href={href} className="flex justify-between rounded-lg px-2 py-1.5 hover:bg-slate-50"><span>{label}</span><span className="text-slate-400">›</span></Link></li>
            ))}
          </ul>
          <p className="mt-4 text-xs text-slate-500">{d.entries.toLocaleString("es-CO")} asiento(s) registrados{d.lockDate ? ` · periodo cerrado hasta ${day(d.lockDate)}` : ""}.</p>
        </Card>
      </div>

      <Card title="Últimos asientos" padded={false} className="mt-6" actions={<Link href="/accounting/entries" className={btn.small}>Ver todos</Link>}>
        <Table head={["Número", "Fecha", "Concepto", "Valor"]} right={[3]} empty={recent.length === 0}>
          {recent.map((e) => (
            <tr key={e.id}>
              <td className={td}><Link href={`/accounting/entries/${e.id}`} className="font-medium text-[var(--ork-violet)] hover:underline">{e.number}</Link></td>
              <td className={`${td} whitespace-nowrap`}>{day(e.date)}</td>
              <td className={td}>{e.memo || e.reference}{e.status === "reversed" && <span className="ml-2 text-xs text-rose-600">reversado</span>}</td>
              <td className={`${td} text-right tabular-nums`}>{amt(Number(e.total))}</td>
            </tr>
          ))}
        </Table>
      </Card>
    </>
  );
}
