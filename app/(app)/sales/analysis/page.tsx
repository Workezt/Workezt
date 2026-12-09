import Link from "@/components/plink";
import { requireModule } from "@/lib/core/context";
import { btn, Card, input, PageHeader, Stat } from "@/components/ui";
import { money } from "@/lib/ui/format";
import { ANALYSIS_DIMS, ANALYSIS_MEASURES, salesAnalysis } from "@/lib/apps/sales-extras";
import { csvSafe } from "@/lib/ui/csv";

export const metadata = { title: "Análisis de ventas" };

// Una fecha con el formato correcto pero imposible (2025-13-45) también se descarta: rompería la consulta
const isYmd = (v: unknown): v is string => typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(new Date(`${v}T00:00:00Z`).getTime());
const today = () => new Date().toLocaleDateString("en-CA", { timeZone: "America/Bogota" });

export default async function SalesAnalysis({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const ctx = await requireModule("sales", "sales.quotes.read");
  const sp = await searchParams;
  const t = today();
  const yearAgo = `${Number(t.slice(0, 4)) - 1}${t.slice(4, 8)}01`;
  const from = isYmd(sp.from) ? sp.from : yearAgo;
  const to = isYmd(sp.to) ? sp.to : t;
  const dim = sp.dim && sp.dim in ANALYSIS_DIMS ? sp.dim : "month";
  const dim2 = sp.dim2 && sp.dim2 in ANALYSIS_DIMS && sp.dim2 !== dim ? sp.dim2 : "";
  const hideCost = ctx.restricted("deny:costs");
  const measure = sp.measure && sp.measure in ANALYSIS_MEASURES && !(hideCost && sp.measure === "margin") ? sp.measure : "amount";
  const own = ctx.restricted("scope:own:sales") ? ctx.user.id : undefined;
  // El rango es en hora de Colombia (UTC−5)
  const r = await salesAnalysis(ctx, { from: new Date(`${from}T05:00:00Z`), to: new Date(new Date(`${to}T05:00:00Z`).getTime() + 86_400_000), dim, dim2: dim2 || undefined, ownerOnly: own });
  const val = (x: { amount: number; qty: number; orders: number; margin: number }) => x[measure as keyof typeof x] as number;
  const fmt = (v: number) => (measure === "amount" || measure === "margin" ? money(v) : v.toLocaleString("es-CO"));
  const max = Math.max(1, ...r.rows.map((x) => Math.abs(val(x))));
  const qs = (patch: Record<string, string>) => `/sales/analysis?${new URLSearchParams({ from, to, dim, ...(dim2 ? { dim2 } : {}), measure, ...patch }).toString()}`;

  // CSV para Excel (separador ; y BOM para tildes)
  const head = [ANALYSIS_DIMS[dim], ...(dim2 ? r.columns : []), ...Object.entries(ANALYSIS_MEASURES).filter(([k]) => !(hideCost && k === "margin")).map(([, v]) => v)];
  const csvRows = r.rows.map((x) => [x.key, ...(dim2 ? r.columns.map((c) => String(val(x.sub.find((s) => s.key === c) ?? { amount: 0, qty: 0, orders: 0, margin: 0 }))) : []), String(x.amount), String(x.qty), String(x.orders), ...(hideCost ? [] : [String(x.margin)])]);
  const csv = "﻿" + [head, ...csvRows].map((row) => row.map((c) => `"${csvSafe(c).replace(/"/g, '""')}"`).join(";")).join("\n");

  return (
    <>
      <PageHeader title="Análisis de ventas" subtitle="Pedidos confirmados (sin IVA), agrupados como quieras. Equivale a Ventas → Reportes en Odoo." crumbs={[{ label: "Ventas", href: "/sales/quotes" }, { label: "Análisis" }]}
        actions={<a href={`data:text/csv;charset=utf-8,${encodeURIComponent(csv)}`} download={`ventas_${from}_${to}.csv`} className={btn.secondary}>Exportar a Excel (CSV)</a>} />
      <form method="get" className="mb-6 flex flex-wrap items-end gap-2">
        <label className="text-xs text-slate-500">Desde<input type="date" name="from" defaultValue={from} className={`${input} mt-1 max-w-40`} /></label>
        <label className="text-xs text-slate-500">Hasta<input type="date" name="to" defaultValue={to} className={`${input} mt-1 max-w-40`} /></label>
        <label className="text-xs text-slate-500">Agrupar por<select name="dim" defaultValue={dim} className={`${input} mt-1 max-w-44`}>{Object.entries(ANALYSIS_DIMS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></label>
        <label className="text-xs text-slate-500">Columnas<select name="dim2" defaultValue={dim2} className={`${input} mt-1 max-w-44`}><option value="">—</option>{Object.entries(ANALYSIS_DIMS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></label>
        <label className="text-xs text-slate-500">Medida<select name="measure" defaultValue={measure} className={`${input} mt-1 max-w-44`}>{Object.entries(ANALYSIS_MEASURES).filter(([k]) => !(hideCost && k === "margin")).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></label>
        <button className={btn.primary}>Ver</button>
      </form>
      <div className="mb-6 grid gap-3 sm:grid-cols-4">
        <Stat label="Ventas sin IVA" value={money(r.totals.amount)} />
        <Stat label="Pedidos" value={r.totals.orders.toLocaleString("es-CO")} hint={r.totals.orders ? `Ticket promedio ${money(r.totals.amount / r.totals.orders)}` : undefined} />
        <Stat label="Unidades" value={r.totals.qty.toLocaleString("es-CO")} />
        {!hideCost && <Stat label="Margen" value={money(r.totals.margin)} hint={r.totals.amount ? `${Math.round((r.totals.margin / r.totals.amount) * 100)} %` : undefined} />}
      </div>

      <Card title={`${ANALYSIS_MEASURES[measure]} por ${ANALYSIS_DIMS[dim].toLowerCase()}${dim2 ? ` y ${ANALYSIS_DIMS[dim2].toLowerCase()}` : ""}`} padded={false}>
        {r.rows.length === 0 ? <p className="px-4 py-10 text-center text-sm text-slate-400">No hay pedidos en ese rango.</p> : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead><tr className="border-b border-slate-200 text-left text-xs uppercase tracking-wide text-slate-500">
                <th className="px-4 py-2.5 font-medium">{ANALYSIS_DIMS[dim]}</th>
                {dim2 ? r.columns.map((c) => <th key={c} className="whitespace-nowrap px-3 py-2.5 text-right font-medium">{c}</th>) : <th className="w-1/3 px-4 py-2.5" />}
                <th className="px-4 py-2.5 text-right font-medium">Total</th>
                {!dim2 && <th className="px-4 py-2.5 text-right font-medium">% del total</th>}
              </tr></thead>
              <tbody className="divide-y divide-slate-100">
                {r.rows.map((x) => (
                  <tr key={x.key}>
                    <td className="max-w-xs truncate px-4 py-2" title={x.key}>
                      {dim !== "month" ? x.key : <Link href={qs({ from: `${x.key}-01`, to: new Date(Date.UTC(Number(x.key.slice(0, 4)), Number(x.key.slice(5, 7)), 0)).toISOString().slice(0, 10), dim: "product" })} className="hover:underline">{new Date(`${x.key}-15`).toLocaleDateString("es-CO", { month: "short", year: "numeric" })}</Link>}
                    </td>
                    {dim2 ? r.columns.map((c) => { const s = x.sub.find((y) => y.key === c); return <td key={c} className="px-3 py-2 text-right tabular-nums text-slate-600">{s ? fmt(val(s)) : "—"}</td>; })
                      : <td className="px-4 py-2"><div className="h-2.5 overflow-hidden rounded-full bg-slate-100"><div className={`h-full rounded-full ${val(x) < 0 ? "bg-rose-400" : "bg-[var(--ork-violet)]"}`} style={{ width: `${(Math.abs(val(x)) / max) * 100}%` }} /></div></td>}
                    <td className="px-4 py-2 text-right font-medium tabular-nums">{fmt(val(x))}</td>
                    {!dim2 && <td className="px-4 py-2 text-right text-xs text-slate-500">{val(r.totals) ? `${((val(x) / val(r.totals)) * 100).toLocaleString("es-CO", { maximumFractionDigits: 1 })} %` : "—"}</td>}
                  </tr>
                ))}
                <tr className="border-t-2 border-slate-300 font-semibold">
                  <td className="px-4 py-2">Total</td>
                  {dim2 ? r.columns.map((c) => <td key={c} className="px-3 py-2 text-right tabular-nums">{fmt(r.rows.reduce((s, x) => s + val(x.sub.find((y) => y.key === c) ?? { amount: 0, qty: 0, orders: 0, margin: 0 }), 0))}</td>) : <td />}
                  <td className="px-4 py-2 text-right tabular-nums">{fmt(val(r.totals))}</td>
                  {!dim2 && <td />}
                </tr>
              </tbody>
            </table>
          </div>
        )}
      </Card>
      {measure === "orders" && dim2 && <p className="mt-2 text-xs text-slate-400">Un pedido con productos de varias columnas cuenta en cada una.</p>}
    </>
  );
}
