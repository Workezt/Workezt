import Link from "@/components/plink";
import { requireModule } from "@/lib/core/context";
import { PageHeader } from "@/components/ui";
import { Kpi } from "@/components/partner-ui";
import { AGING_BUCKETS, agingReport, type AgingRow } from "@/lib/apps/aging";
import { compactCop, money, num } from "@/lib/ui/format";
import { crmOwnId } from "@/lib/apps/crm";

export const metadata = { title: "Cartera por antigüedad" };

/** Cartera por antigüedad: quién debe (o a quién debes), cuánto y hace cuánto venció. */
export default async function Aging({ searchParams }: PageProps<"/invoicing/aging">) {
  const ctx = await requireModule("invoicing", "invoicing.read");
  const sp = await searchParams;
  // Lo que se le debe a cada proveedor es costo de compra: un rol sin costos solo ve la cartera de clientes
  // …y un vendedor limitado a sus clientes tampoco ve lo que se les debe a los proveedores
  const hideCosts = ctx.restricted("deny:costs") || !!crmOwnId(ctx);
  const side = sp.side === "suppliers" && !hideCosts ? "suppliers" : "customers";
  const sort = sp.sort === "name" ? "name" : sp.sort === "total" ? "total" : "overdue";
  const onlyOverdue = sp.only === "overdue";
  const cur = ctx.org.currency;
  const { rows, totals } = await agingReport(ctx, side);
  const shown = rows.filter((r) => !onlyOverdue || r.overdue > 0)
    .sort((a, b) => (sort === "name" ? a.name.localeCompare(b.name) : sort === "total" ? b.total - a.total : b.overdue - a.overdue || b.total - a.total));
  const isC = side === "customers";
  const partnerHref = (r: AgingRow) => (isC ? `/crm/customers/${r.id}` : `/purchasing/suppliers/${r.id}`);
  const docsHref = isC ? "/invoicing?filter=open" : "/invoicing/bills";
  const href = (o: Record<string, string>) => {
    const u = new URLSearchParams({ ...(side === "suppliers" ? { side } : {}), ...(sort !== "overdue" ? { sort } : {}), ...(onlyOverdue ? { only: "overdue" } : {}), ...o });
    for (const [k, v] of [...u]) if (!v) u.delete(k);
    const s = u.toString();
    return `/invoicing/aging${s ? `?${s}` : ""}`;
  };
  const tab = (on: boolean) => `rounded-full px-4 py-1.5 text-sm ${on ? "bg-[var(--brand)] font-medium text-white" : "border border-stone-300 bg-white text-stone-700 hover:border-[var(--ork-violet)]"}`;
  const cell = (v: number, tone = "") => <td className={`px-3 py-2.5 text-right tabular-nums ${v ? tone : "text-stone-300"}`}>{v ? money(v, cur) : "—"}</td>;
  const pct = totals.total ? Math.round((totals.overdue / totals.total) * 100) : 0;
  const th = "px-3 py-3 text-right text-[13px] font-semibold";

  return (
    <>
      <PageHeader title="Cartera por antigüedad" subtitle={isC ? "Cuánto te debe cada cliente y hace cuánto venció." : "Cuánto le debes a cada proveedor y hace cuánto venció."}
        crumbs={[{ label: "Facturación", href: "/invoicing" }, { label: "Cartera por antigüedad" }]} />
      <div className="mb-4 flex flex-wrap gap-2">
        <Link href={href({ side: "" })} className={tab(isC)}>Clientes · me deben</Link>
        {!hideCosts && <Link href={href({ side: "suppliers" })} className={tab(!isC)}>Proveedores · les debo</Link>}
      </div>
      <div className="mb-5 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <Kpi label={isC ? "Por cobrar" : "Por pagar"} value={compactCop(totals.total)} hint={`${num(totals.docs)} factura${totals.docs === 1 ? "" : "s"} de ${num(rows.length)} ${isC ? "cliente" : "proveedor"}${rows.length === 1 ? "" : "es"}`} href={docsHref} />
        <Kpi label="Vencido" value={compactCop(totals.overdue)} tone={totals.overdue ? "bad" : "good"} hint={totals.total ? `${pct}% del total` : "Nada pendiente"} href={href({ only: "overdue" })} />
        <Kpi label="Vence esta semana" value={compactCop(totals.dueThisWeek)} tone={totals.dueThisWeek ? "warn" : ""} hint="Próximos 7 días" />
        <Kpi label="Más de 90 días" value={compactCop(totals.older)} tone={totals.older ? "bad" : ""} hint={totals.older ? (isC ? "Riesgo alto de no pago" : "Proveedor en riesgo de suspender") : "Sin deudas tan viejas"} />
      </div>
      <div className="mb-3 flex flex-wrap items-center gap-2 text-sm">
        <Link href={href({ only: "" })} className={tab(!onlyOverdue)}>Todos</Link>
        <Link href={href({ only: "overdue" })} className={tab(onlyOverdue)}>Solo con vencido</Link>
        <span className="ml-2 text-stone-500">Ordenar por:</span>
        {[["overdue", "Más vencido"], ["total", "Mayor saldo"], ["name", "Nombre"]].map(([k, l]) => <Link key={k} href={href({ sort: k === "overdue" ? "" : k })} className={sort === k ? "font-semibold text-[var(--ork-violet)]" : "text-stone-600 hover:underline"}>{l}</Link>)}
      </div>
      {shown.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-stone-300 bg-white px-6 py-14 text-center">
          <p className="font-medium">{onlyOverdue ? "Nadie tiene saldo vencido." : isC ? "Ningún cliente te debe." : "No le debes a ningún proveedor."}</p>
        </div>
      ) : (
        <div className="overflow-x-auto rounded-2xl border border-[var(--ork-rule)] bg-white">
          <table className="w-full min-w-[900px] text-sm">
            <thead><tr className="border-b border-stone-200">
              <th className="px-4 py-3 text-left text-[13px] font-semibold">{isC ? "Cliente" : "Proveedor"}</th>
              {AGING_BUCKETS.map((b) => <th key={b.key} className={th}>{b.label}</th>)}
              <th className={th}>Total</th>
            </tr></thead>
            <tbody>
              {shown.map((r) => (
                <tr key={r.id} className="border-b border-stone-100 hover:bg-stone-50">
                  <td className="px-4 py-2.5"><Link href={partnerHref(r)} className="font-medium hover:underline">{r.name}</Link>
                    <p className="text-xs text-stone-500">{num(r.docs)} factura{r.docs === 1 ? "" : "s"}{r.oldestDays > 0 && <span className="text-rose-700"> · la más vieja venció hace {num(r.oldestDays)} días</span>}</p></td>
                  {cell(r.current)}{cell(r.d30, "text-amber-700")}{cell(r.d60, "text-orange-700")}{cell(r.d90, "text-rose-700")}{cell(r.older, "font-semibold text-rose-800")}
                  <td className="px-3 py-2.5 text-right font-semibold tabular-nums">{money(r.total, cur)}</td>
                </tr>
              ))}
            </tbody>
            <tfoot><tr className="border-t-2 border-stone-300 bg-stone-50 font-semibold">
              <td className="px-4 py-3">Total{onlyOverdue && <span className="font-normal text-stone-500"> (todos)</span>}</td>
              {AGING_BUCKETS.map((b) => <td key={b.key} className="px-3 py-3 text-right tabular-nums">{money(totals[b.key], cur)}</td>)}
              <td className="px-3 py-3 text-right tabular-nums">{money(totals.total, cur)}</td>
            </tr></tfoot>
          </table>
        </div>
      )}
    </>
  );
}
