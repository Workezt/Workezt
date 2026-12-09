import Link from "@/components/plink";
import { requireModule } from "@/lib/core/context";
import { btn, Card, PageHeader, Stat, Table, td } from "@/components/ui";
import { money } from "@/lib/ui/format";
import { loadFinance, monthLabel } from "@/lib/apps/finance";
import { csvHref, csvNum, MonthNav, monthParam, tone } from "../shared";

export const metadata = { title: "Rentabilidad · Finanzas" };

const pct = (part: number, whole: number) => (whole ? `${Math.round((part / whole) * 100)} %` : "—");

export default async function Profitability({ searchParams }: { searchParams: Promise<{ month?: string; by?: string }> }) {
  const ctx = await requireModule("finance", "finance.read");
  const ym = await monthParam(searchParams);
  const by = (await searchParams).by === "product" ? "product" : "customer";
  const f = await loadFinance(ctx, ym);
  const cur = ctx.org.currency;
  // «Ocultar costos, márgenes y utilidad»: solo ve ventas, nunca costo, gastos directos ni margen
  const showCost = !ctx.restricted("deny:costs");
  const rows = f.profitability;
  const prods = f.productProfitability;
  const revenue = rows.reduce((a, r) => a + r.revenue, 0);
  const cogs = rows.reduce((a, r) => a + r.cogs, 0);
  const direct = rows.reduce((a, r) => a + r.direct, 0);
  const top = rows[0];
  const range = `${monthLabel(f.months[0], { month: "short", year: "numeric" })} – ${monthLabel(ym, { month: "short", year: "numeric" })}`;
  const tab = (k: "customer" | "product", label: string) => (
    <Link href={`/finance/profitability?month=${ym}${k === "product" ? "&by=product" : ""}`}
      className={`rounded-full px-3 py-1.5 text-sm ${by === k ? "bg-[var(--ork-violet)] text-white" : "border border-slate-300 bg-white text-slate-600 hover:border-[var(--ork-violet)]"}`}>{label}</Link>
  );

  const csv = by === "customer"
    ? csvHref([
      ["Cliente", "Facturas", "Facturado sin IVA", "Ventas de caja", "Otros ingresos", "Ingresos", ...(showCost ? ["Costo de lo vendido", "Gastos directos", "Margen"] : [])],
      ...rows.map((r) => [r.name || "Cliente", r.invoices, csvNum(r.invoiced), csvNum(r.pos), csvNum(r.other), csvNum(r.revenue), ...(showCost ? [csvNum(r.cogs), csvNum(r.direct), csvNum(r.margin)] : [])]),
    ])
    : csvHref([
      ["Referencia", "Producto", "Cantidad", "Ventas sin IVA", ...(showCost ? ["Costo de lo vendido", "Margen bruto"] : [])],
      ...prods.map((p) => [p.sku, p.name, csvNum(p.qty), csvNum(p.sales), ...(showCost ? [csvNum(p.cogs), csvNum(p.margin)] : [])]),
    ]);

  return (
    <>
      <PageHeader
        title="Rentabilidad"
        subtitle={showCost
          ? `Últimos 12 meses (${range}). Ventas sin IVA (facturas y caja, menos notas crédito y devoluciones), menos el costo de lo vendido al costo promedio actual de cada producto y los gastos cargados a cada cliente.`
          : `Últimos 12 meses (${range}). Ventas sin IVA (facturas y caja, menos notas crédito y devoluciones).`}
        actions={<div className="flex flex-wrap items-center gap-2"><MonthNav ym={ym} path={`/finance/profitability${by === "product" ? "?by=product" : ""}`} /><a href={csv} download={`rentabilidad_${by === "product" ? "productos" : "clientes"}_${ym}.csv`} className={btn.secondary}>Exportar (CSV)</a></div>}
      />
      <div className="mb-4 flex gap-2">{tab("customer", "Por cliente")}{tab("product", "Por producto")}</div>
      <div className="mb-6 grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat label="Ingresos" value={money(revenue, cur)} hint={`${rows.length} clientes`} />
        {showCost && <Stat label="Costo de lo vendido" value={money(cogs, cur)} hint="Cantidad × costo promedio actual" />}
        {showCost && <Stat label="Gastos directos" value={money(direct, cur)} hint="Cargados a un cliente en Gastos" />}
        {showCost && <Stat label="Margen" value={<span className={tone(revenue - cogs - direct)}>{money(revenue - cogs - direct, cur)}</span>} hint={pct(revenue - cogs - direct, revenue)} />}
        {!showCost && <Stat label="Cliente principal" value={top ? <span className="text-base">{top.name}</span> : "—"} hint={top && revenue ? `${pct(top.revenue, revenue)} de los ingresos` : undefined} />}
      </div>
      {by === "customer" ? (
        <Card padded={false}>
          <Table head={["Cliente", "Facturas", "Facturado", "Caja", "Otros ingresos", ...(showCost ? ["Costo", "Gastos directos", "Margen"] : []), "% del total"]} empty={rows.length === 0}>
            {rows.map((r) => (
              <tr key={r.id || "walk-in"}>
                <td className={td}>{r.id ? <Link href={`/crm/customers/${r.id}`} className="font-medium hover:underline">{r.name || "Cliente"}</Link> : <span className="font-medium">{r.name}</span>}</td>
                <td className={`${td} text-right tabular-nums`}>{r.invoices}</td>
                <td className={`${td} text-right font-mono tabular-nums`}>{money(r.invoiced, cur)}</td>
                <td className={`${td} text-right font-mono tabular-nums`}>{money(r.pos, cur)}</td>
                <td className={`${td} text-right font-mono tabular-nums text-slate-500`}>{money(r.other, cur)}</td>
                {showCost && <td className={`${td} text-right font-mono tabular-nums text-slate-500`}>{money(r.cogs, cur)}</td>}
                {showCost && <td className={`${td} text-right font-mono tabular-nums text-slate-500`}>{money(r.direct, cur)}</td>}
                {showCost && (
                  <td className={`${td} text-right font-mono tabular-nums ${tone(r.margin)}`}>
                    {money(r.margin, cur)}
                    {r.revenue > 0 && <p className="text-xs">{pct(r.margin, r.revenue)}</p>}
                  </td>
                )}
                <td className={`${td} w-40`}>
                  <div className="flex items-center gap-2">
                    <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-slate-100"><div className="h-full rounded-full bg-[var(--ork-violet)]" style={{ width: `${revenue ? Math.min(100, Math.max(0, (r.revenue / revenue) * 100)) : 0}%` }} /></div>
                    <span className="w-9 text-right text-xs tabular-nums text-slate-500">{revenue ? Math.round((r.revenue / revenue) * 100) : 0}%</span>
                  </div>
                </td>
              </tr>
            ))}
          </Table>
        </Card>
      ) : (
        <Card padded={false}>
          <Table head={["Producto", "Cantidad", "Ventas sin IVA", ...(showCost ? ["Costo", "Margen bruto"] : [])]} empty={prods.length === 0}>
            {prods.map((p) => (
              <tr key={p.id || "none"}>
                <td className={td}>
                  {p.id ? <Link href={`/products/${p.id}`} className="font-medium hover:underline">{p.name}</Link> : <span className="text-slate-500">{p.name}</span>}
                  {p.sku && <p className="text-xs text-slate-400">{p.sku}</p>}
                </td>
                <td className={`${td} text-right tabular-nums`}>{p.id ? p.qty.toLocaleString("es-CO") : "—"}</td>
                <td className={`${td} text-right font-mono tabular-nums`}>{money(p.sales, cur)}</td>
                {showCost && <td className={`${td} text-right font-mono tabular-nums text-slate-500`}>{money(p.cogs, cur)}</td>}
                {showCost && (
                  <td className={`${td} text-right font-mono tabular-nums ${tone(p.margin)}`}>
                    {money(p.margin, cur)}
                    {p.sales > 0 && <p className="text-xs">{pct(p.margin, p.sales)}</p>}
                  </td>
                )}
              </tr>
            ))}
          </Table>
        </Card>
      )}
    </>
  );
}
