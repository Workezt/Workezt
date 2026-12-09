import Link from "@/components/plink";
import { requireModule } from "@/lib/core/context";
import { btn, Card, Empty, Field, input, PageHeader, Stat, Table, td } from "@/components/ui";
import { money } from "@/lib/ui/format";
import { posReport } from "@/lib/apps/pos-extras";
import { isCashier } from "@/lib/apps/pos";
import { Bars } from "@/components/bars";

export const metadata = { title: "Reportes · Punto de venta" };
const TZ = "America/Bogota";
const today = () => new Date().toLocaleDateString("en-CA", { timeZone: TZ });
const startOf = (ymd: string) => new Date(`${ymd}T05:00:00Z`); // medianoche en Colombia (UTC−5)
const addDays = (ymd: string, d: number) => new Date(startOf(ymd).getTime() + d * 86_400_000).toLocaleDateString("en-CA", { timeZone: TZ });

/** Ventas del punto de venta por periodo: día, hora, producto, categoría, cajero, caja y medio de pago. */
export default async function PosReports({ searchParams }: PageProps<"/pos/reports">) {
  const ctx = await requireModule("pos", "pos.read");
  const sp = await searchParams;
  const str = (k: string) => (typeof sp[k] === "string" ? (sp[k] as string) : "");
  const t = today();
  const preset = str("periodo") || (str("desde") ? "custom" : "7");
  const presets: Record<string, [string, string, string]> = {
    hoy: ["Hoy", t, t], ayer: ["Ayer", addDays(t, -1), addDays(t, -1)], "7": ["Últimos 7 días", addDays(t, -6), t], "30": ["Últimos 30 días", addDays(t, -29), t],
    mes: ["Este mes", `${t.slice(0, 8)}01`, t],
  };
  const [, from, to] = preset === "custom" ? ["", str("desde") || t, str("hasta") || t] : presets[preset] ?? presets["7"];
  const registerId = str("caja");
  const [registers, r] = await Promise.all([
    ctx.db.posRegister.findMany({ orderBy: { name: "asc" }, select: { id: true, name: true } }),
    posReport(ctx, { from: startOf(from), to: startOf(addDays(to, 1)), registerId: registerId || undefined, openedById: isCashier(ctx) ? ctx.actorId : undefined }),
  ]);
  const cur = (v: number) => money(v, ctx.org.currency);
  const costs = !ctx.restricted("deny:costs");
  const hours = r.byHour.filter((h) => h.count > 0 || (Number(h.key) >= 7 && Number(h.key) <= 20));

  return (
    <>
      <PageHeader title="Reportes del punto de venta" subtitle={`${isCashier(ctx) ? "Tus turnos · " : ""}Del ${from} al ${to}${registerId ? ` · ${registers.find((x) => x.id === registerId)?.name}` : " · todas las cajas"}`} crumbs={[{ label: "Punto de venta", href: "/pos" }, { label: "Reportes" }]} />
      <div className="mb-3 flex flex-wrap gap-1">
        {Object.entries(presets).map(([k, [l]]) => <Link key={k} href={`/pos/reports?periodo=${k}${registerId ? `&caja=${registerId}` : ""}`} className={`rounded-full border px-3 py-1 text-sm ${preset === k ? "border-[var(--ork-purple)] bg-[var(--ork-purple)] text-white" : "border-[var(--ork-rule)]"}`}>{l}</Link>)}
      </div>
      <form className="mb-6 flex flex-wrap items-end gap-3">
        <Field label="Desde"><input type="date" name="desde" defaultValue={from} className={input} /></Field>
        <Field label="Hasta"><input type="date" name="hasta" defaultValue={to} className={input} /></Field>
        <Field label="Caja"><select name="caja" defaultValue={registerId} className={input}><option value="">Todas</option>{registers.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</select></Field>
        <button className={btn.primary}>Ver</button>
      </form>
      {r.tickets === 0 && r.refunds === 0 ? <Empty title="No hubo ventas en este periodo">Cambia las fechas o la caja. Las ventas aparecen aquí apenas se cobran en la terminal.</Empty> : (
        <>
          <div className="mb-6 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <Stat label="Venta neta" value={cur(r.net)} hint={`${cur(r.sales)} ventas − ${cur(r.refunds)} devoluciones`} />
            <Stat label="Tiquetes" value={r.tickets.toLocaleString("es-CO")} hint={`ticket promedio ${cur(r.avgTicket)}`} />
            <Stat label="Unidades vendidas" value={r.units.toLocaleString("es-CO")} hint={`${r.withCustomer} % con cliente identificado`} />
            {costs ? <Stat label="Margen bruto" value={r.margin == null ? "—" : `${r.margin} %`} hint={`costo ${cur(r.cost)} · IVA ${cur(r.tax)}`} /> : <Stat label="IVA cobrado" value={cur(r.tax)} />}
          </div>
          <div className="grid gap-6 lg:grid-cols-2">
            <Card title="Ventas por día">{r.byDay.length ? <Bars rows={r.byDay.map((d) => ({ label: d.label, value: d.total, hint: `${d.count} tiq.` }))} format={cur} /> : <p className="text-sm text-stone-500">—</p>}</Card>
            <Card title="Ventas por hora (para planear turnos)"><Bars rows={hours.map((h) => ({ label: h.label, value: Math.max(0, h.total), hint: h.count ? `${h.count} tiq.` : "" }))} format={cur} /></Card>
            <Card title="Medios de pago"><Bars rows={r.byMethod.map((m) => ({ label: m.label, value: Math.max(0, m.total), tone: "emerald" as const }))} format={cur} /></Card>
            <Card title="Por categoría"><Bars rows={r.byCategory.map((c) => ({ label: c.label, value: Math.max(0, c.total) }))} format={cur} /></Card>
            <Card title="Por cajero" padded={false}>
              <Table head={["Cajero", "Tiquetes", "Neto", "Promedio"]} right={[1, 2, 3]}>
                {r.byCashier.map((c) => <tr key={c.key} className="border-t border-stone-100"><td className={td}>{c.label}</td><td className={`${td} text-right`}>{c.count}</td><td className={`${td} text-right tabular-nums`}>{cur(c.total)}</td><td className={`${td} text-right tabular-nums`}>{c.count ? cur(c.total / c.count) : "—"}</td></tr>)}
              </Table>
            </Card>
            <Card title="Por caja" padded={false}>
              <Table head={["Caja", "Tiquetes", "Neto"]} right={[1, 2]}>
                {r.byRegister.map((c) => <tr key={c.key} className="border-t border-stone-100"><td className={td}>{c.label}</td><td className={`${td} text-right`}>{c.count}</td><td className={`${td} text-right tabular-nums`}>{cur(c.total)}</td></tr>)}
              </Table>
            </Card>
            <Card title="Productos" padded={false} className="lg:col-span-2">
              <Table head={["Producto", "SKU", "Cantidad", "Venta (con IVA)", ...(costs ? ["Margen"] : [])]} right={[2, 3, 4]}>
                {r.byProduct.slice(0, 100).map((p) => (
                  <tr key={p.id} className="border-t border-stone-100">
                    <td className={td}><Link href={`/products/${p.id}`} className="hover:underline">{p.name}</Link></td><td className={`${td} text-stone-500`}>{p.sku}</td>
                    <td className={`${td} text-right`}>{p.qty.toLocaleString("es-CO")}</td><td className={`${td} text-right tabular-nums`}>{cur(p.total)}</td>
                    {costs && <td className={`${td} text-right ${p.margin != null && p.margin < 0 ? "text-rose-600" : ""}`}>{p.margin == null ? "—" : `${p.margin} %`}</td>}
                  </tr>
                ))}
              </Table>
            </Card>
          </div>
        </>
      )}
    </>
  );
}
