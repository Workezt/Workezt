import Link from "@/components/plink";
import { requireModule } from "@/lib/core/context";
import { Badge, btn, Card, Empty, input, PageHeader, Stat, Table, td } from "@/components/ui";
import { money } from "@/lib/ui/format";
import { ASSET_STATUS, listAssets, listCategories, periodLabel, runStatus, totalsByCategory } from "@/lib/apps/fixed-assets";
import { day } from "../shared";

export const metadata = { title: "Activos fijos · Contabilidad" };

export default async function Assets({ searchParams }: { searchParams: Promise<{ q?: string; category?: string; status?: string }> }) {
  const ctx = await requireModule("accounting", "accounting.read");
  const { q = "", category = "", status = "" } = await searchParams;
  const [cats, rows, st] = await Promise.all([listCategories(ctx), listAssets(ctx, { q, category, status }), runStatus(ctx)]);
  const catName = new Map(cats.map((c) => [c.key, c.name]));
  // «Ocultar costos»: el registro se ve, pero sin costos, depreciación ni valor en libros
  const hideCost = ctx.restricted("deny:costs");
  const canWrite = ctx.can("accounting.write") && !hideCost;
  const totals = totalsByCategory(rows);
  const all = [...totals.values()].reduce((a, t) => ({ cost: a.cost + t.cost, accumulated: a.accumulated + t.accumulated, book: a.book + t.book }), { cost: 0, accumulated: 0, book: 0 });
  const cur = ctx.org.currency;
  const qs = new URLSearchParams({ ...(q ? { q } : {}), ...(category ? { category } : {}), ...(status ? { status } : {}) }).toString();

  return (
    <>
      <PageHeader
        title="Activos fijos"
        subtitle="Propiedad, planta y equipo: registro, depreciación mensual en línea recta y bajas o ventas, con sus asientos."
        crumbs={[{ label: "Contabilidad", href: "/accounting" }, { label: "Activos fijos" }]}
        actions={
          <div className="flex flex-wrap gap-2">
            {!ctx.restricted("deny:export") && <a href={`/accounting/assets/export${qs ? `?${qs}` : ""}`} className={btn.secondary}>Descargar CSV</a>}
            <Link href="/accounting/assets/depreciation" className={btn.secondary}>Depreciación mensual</Link>
            <Link href="/accounting/assets/categories" className={btn.secondary}>Categorías</Link>
            {canWrite && <Link href="/accounting/assets/new" className={btn.primary}>Registrar activo</Link>}
          </div>
        }
      />
      {hideCost && <p className="mb-4 rounded-2xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">Tu rol no ve costos (Ocultar costos): ves el registro de activos sin valores.</p>}
      {!hideCost && (
        <div className="mb-6 grid gap-4 sm:grid-cols-4">
          <Stat label="Costo" value={money(all.cost, cur)} />
          <Stat label="Depreciación acumulada" value={money(all.accumulated, cur)} />
          <Stat label="Valor en libros" value={money(all.book, cur)} />
          <Stat label="Depreciación" value={st.last ? `Hasta ${periodLabel(st.last.period)}` : "Sin corridas"} hint={`Siguiente: ${periodLabel(st.next)}`} href="/accounting/assets/depreciation" />
        </div>
      )}
      {!hideCost && totals.size > 0 && (
        <Card title="Por categoría" padded={false} className="mb-6">
          <Table head={["Categoría", "Activos", "Costo", "Depreciación acumulada", "Valor en libros"]} right={[1, 2, 3, 4]}>
            {cats.filter((c) => totals.has(c.key)).map((c) => {
              const t = totals.get(c.key)!;
              return (
                <tr key={c.key}>
                  <td className={td}><Link href={`/accounting/assets?category=${c.key}`} className="hover:underline">{c.name}</Link></td>
                  <td className={`${td} text-right tabular-nums`}>{t.count}</td>
                  <td className={`${td} text-right tabular-nums`}>{money(t.cost, cur)}</td>
                  <td className={`${td} text-right tabular-nums`}>{money(t.accumulated, cur)}</td>
                  <td className={`${td} text-right tabular-nums font-medium`}>{money(t.book, cur)}</td>
                </tr>
              );
            })}
          </Table>
          <p className="px-4 py-2 text-xs text-slate-400">No incluye los activos dados de baja.</p>
        </Card>
      )}
      <Card title={`${rows.length} activo(s)`} padded={false}>
        <form method="get" className="flex flex-wrap gap-2 border-b border-slate-100 px-4 py-3">
          <input name="q" defaultValue={q} placeholder="Código, nombre, serial o ubicación" className={`${input} max-w-64`} />
          <select name="category" defaultValue={category} className={`${input} max-w-56`}>
            <option value="">Todas las categorías</option>
            {cats.map((c) => <option key={c.key} value={c.key}>{c.name}</option>)}
          </select>
          <select name="status" defaultValue={status} className={`${input} max-w-48`}>
            <option value="">Todos los estados</option>
            {Object.entries(ASSET_STATUS).map(([k, v]) => <option key={k} value={k}>{v.label}</option>)}
          </select>
          <button className={btn.secondary}>Filtrar</button>
        </form>
        {rows.length === 0 ? (
          <div className="p-4"><Empty title="Sin activos fijos">{canWrite ? "Registra los equipos, muebles, vehículos y construcciones de la empresa para depreciarlos cada mes." : "Aún no hay activos registrados."}</Empty></div>
        ) : (
          <Table head={hideCost ? ["Código", "Activo", "Categoría", "En uso desde", "Ubicación", "Estado"] : ["Código", "Activo", "Categoría", "En uso desde", "Costo", "Dep. acumulada", "Valor en libros", "Estado"]} right={hideCost ? [] : [4, 5, 6]}>
            {rows.map((a) => (
              <tr key={a.id}>
                <td className={`${td} font-mono text-xs`}><Link href={`/accounting/assets/${a.id}`} className="hover:underline">{a.code}</Link></td>
                <td className={td}><Link href={`/accounting/assets/${a.id}`} className="hover:underline">{a.name}</Link>{a.serial && <span className="block text-xs text-slate-400">Serial {a.serial}</span>}</td>
                <td className={`${td} text-xs`}>{catName.get(a.categoryKey) ?? a.categoryKey}</td>
                <td className={`${td} text-xs`}>{day(a.inServiceDate)}</td>
                {hideCost ? <td className={`${td} text-xs`}>{a.location || "—"}</td> : (
                  <>
                    <td className={`${td} text-right tabular-nums`}>{money(a.cost, cur)}</td>
                    <td className={`${td} text-right tabular-nums`}>{money(a.accumulated, cur)}</td>
                    <td className={`${td} text-right tabular-nums`}>{a.status === "disposed" ? "—" : money(Number(a.cost) - Number(a.accumulated), cur)}</td>
                  </>
                )}
                <td className={td}><Badge tone={ASSET_STATUS[a.status]?.tone}>{ASSET_STATUS[a.status]?.label ?? a.status}</Badge></td>
              </tr>
            ))}
          </Table>
        )}
      </Card>
    </>
  );
}
