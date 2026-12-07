import Link from "@/components/plink";
import { requireModule } from "@/lib/core/context";
import { btn, Card, input, PageHeader, Stat, Table, td } from "@/components/ui";
import { date, money, num } from "@/lib/ui/format";
import { auxiliaryByPartner, EXO_COLUMNS, exogena, icaSummary } from "@/lib/apps/tax/reports";

export const metadata = { title: "Reportes tributarios" };

const TABS = [["aux", "Auxiliar por tercero"], ["exo", "Información exógena"], ["ica", "ICA"]] as const;
const dayOk = (v: unknown) => typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v);

export default async function TaxReports({ searchParams }: PageProps<"/tax/reports">) {
  const ctx = await requireModule("tax", "tax.read");
  const sp = await searchParams;
  const tab = TABS.some(([k]) => k === sp.tab) ? String(sp.tab) : "aux";
  const now = new Date();
  const year = Number(sp.year) > 2000 && Number(sp.year) < 2100 ? Number(sp.year) : tab === "exo" ? now.getFullYear() - 1 : now.getFullYear();
  const from = dayOk(sp.from) ? String(sp.from) : `${year}-01-01`;
  const to = dayOk(sp.to) ? String(sp.to) : now.toISOString().slice(0, 10);
  const range = { from: new Date(`${from}T00:00:00.000Z`), to: new Date(new Date(`${to}T00:00:00.000Z`).getTime() + 86_400_000) };
  return (
    <>
      <PageHeader title="Reportes tributarios" crumbs={[{ label: "Impuestos", href: "/tax" }, { label: "Reportes" }]}
        actions={<span className="flex gap-1">{TABS.map(([k, l]) => <Link key={k} href={`/tax/reports?tab=${k}`} className={tab === k ? btn.primary : btn.secondary}>{l}</Link>)}</span>} />
      {tab === "aux" && <Aux ctx={ctx} prefix={/^\d{1,10}$/.test(String(sp.account)) ? String(sp.account) : "1305"} from={from} to={to} range={range} />}
      {tab === "exo" && <Exo ctx={ctx} year={year} />}
      {tab === "ica" && <Ica ctx={ctx} from={from} to={to} range={range} boards={sp.boards === "1"} />}
    </>
  );
}

type Ctx = Awaited<ReturnType<typeof requireModule>>;

async function Aux({ ctx, prefix, from, to, range }: { ctx: Ctx; prefix: string; from: string; to: string; range: { from: Date; to: Date } }) {
  const r = await auxiliaryByPartner(ctx, prefix, range.from, range.to);
  return (
    <>
      <form className="mb-4 flex flex-wrap items-end gap-2">
        <input type="hidden" name="tab" value="aux" />
        <label className="text-xs text-slate-600">Cuenta (o grupo)<input name="account" defaultValue={prefix} className={`${input} w-32`} /></label>
        <label className="text-xs text-slate-600">Desde<input name="from" type="date" defaultValue={from} className={input} /></label>
        <label className="text-xs text-slate-600">Hasta<input name="to" type="date" defaultValue={to} className={input} /></label>
        <button className={btn.secondary}>Ver</button>
      </form>
      <p className="mb-3 text-sm text-slate-500">{r.accounts.map((a) => `${a.code} ${a.name}`).join(" · ") || "Sin cuentas con ese código"}</p>
      <div className="space-y-4">
        {r.rows.map((p) => (
          <Card key={p.name} title={p.name || "Sin tercero"} actions={<span className="text-sm tabular-nums">Saldo inicial {money(p.opening)} · final <b>{money(p.closing)}</b></span>} padded={false}>
            <Table head={["Fecha", "Asiento", "Cuenta", "Detalle", "Débito", "Crédito"]} empty={p.lines.length === 0}>
              {p.lines.map((l) => <tr key={l.id}><td className={td}>{date(l.entry.date)}</td><td className={td}>{l.entry.number}</td><td className={td}>{l.account.code}</td><td className={td}>{l.entry.memo || l.entry.reference}</td><td className={`${td} tabular-nums`}>{Number(l.debit) ? money(l.debit) : ""}</td><td className={`${td} tabular-nums`}>{Number(l.credit) ? money(l.credit) : ""}</td></tr>)}
            </Table>
          </Card>
        ))}
        {r.rows.length === 0 && <p className="text-sm text-slate-400">Sin movimientos en el periodo.</p>}
      </div>
    </>
  );
}

async function Exo({ ctx, year }: { ctx: Ctx; year: number }) {
  const e = await exogena(ctx, year);
  const sets = { "1001": e.f1001, "1007": e.f1007, "1008": e.f1008, "1009": e.f1009 };
  return (
    <>
      <div className="mb-4 flex items-center gap-2">
        <Link href={`/tax/reports?tab=exo&year=${year - 1}`} className={btn.small}>← {year - 1}</Link>
        <span className="font-medium">Año gravable {year}</span>
        <Link href={`/tax/reports?tab=exo&year=${year + 1}`} className={btn.small}>{year + 1} →</Link>
      </div>
      <p className="mb-4 text-sm text-slate-500">Borrador de los formatos de medios magnéticos con lo registrado en Workezt (facturas, compras y retenciones). Antes de presentarlo, verifica los conceptos y cuantías contra la resolución de exógena del año y súmale lo que no pasó por el sistema (nómina, gastos sin factura, etc.). Los terceros por debajo de $100.000 se agrupan con el NIT 222222222.</p>
      {e.missingId.length > 0 && <p className="mb-4 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800">Terceros sin número de documento: {e.missingId.slice(0, 8).join(", ")}{e.missingId.length > 8 ? "…" : ""}</p>}
      <div className="space-y-6">
        {(Object.keys(sets) as (keyof typeof sets)[]).map((f) => (
          <Card key={f} title={`Formato ${f} · ${EXO_COLUMNS[f].title}`} actions={<a href={`/tax/reports/exogena?format=${f}&year=${year}`} className={btn.small}>Descargar CSV</a>} padded={false}>
            <Table head={["Concepto", "Tercero", "Documento", ...EXO_COLUMNS[f].cols.map((c) => c[1])]} empty={sets[f].length === 0}>
              {sets[f].slice(0, 50).map((r, i) => <tr key={i}><td className={td}>{r.concept}</td><td className={td}>{r.name}</td><td className={td}>{r.id}{r.dv ? `-${r.dv}` : ""}</td>{EXO_COLUMNS[f].cols.map(([k]) => <td key={k} className={`${td} tabular-nums`}>{money(r.values[k])}</td>)}</tr>)}
            </Table>
            {sets[f].length > 50 && <p className="px-5 py-3 text-xs text-slate-400">Se muestran 50 de {num(sets[f].length)} renglones; el CSV trae todos.</p>}
          </Card>
        ))}
      </div>
    </>
  );
}

async function Ica({ ctx, from, to, range, boards }: { ctx: Ctx; from: string; to: string; range: { from: Date; to: Date }; boards: boolean }) {
  const r = await icaSummary(ctx, range.from, range.to, { boards });
  return (
    <>
      <form className="mb-4 flex flex-wrap items-end gap-2">
        <input type="hidden" name="tab" value="ica" />
        <label className="text-xs text-slate-600">Desde<input name="from" type="date" defaultValue={from} className={input} /></label>
        <label className="text-xs text-slate-600">Hasta<input name="to" type="date" defaultValue={to} className={input} /></label>
        <label className="flex items-center gap-1.5 text-sm"><input type="checkbox" name="boards" value="1" defaultChecked={boards} />Avisos y tableros (15 %)</label>
        <button className={btn.secondary}>Calcular</button>
      </form>
      {!r.configured && <p className="mb-4 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800">Configura la tarifa de ICA por mil de tu actividad en <Link href="/tax/company" className="underline">Empresa (RUT)</Link>.</p>}
      <div className="grid gap-3 sm:grid-cols-4">
        <Stat label="Ingresos brutos" value={money(r.gross)} />
        <Stat label="Devoluciones" value={money(r.returns)} />
        <Stat label="Base gravable" value={money(r.base)} hint={`${r.city || "Municipio sin definir"} · ${num(r.rate)} por mil`} />
        <Stat label="Impuesto de industria y comercio" value={money(r.tax)} />
        <Stat label="Avisos y tableros" value={money(r.boards)} />
        <Stat label="Retenciones de ICA que nos practicaron" value={money(r.withheld)} />
        <Stat label="Saldo a pagar (estimado)" value={money(r.payable)} />
        <Stat label="ReteICA practicada a proveedores" value={money(r.practiced)} hint="Se declara y paga aparte al municipio" />
      </div>
      <p className="mt-4 text-xs text-slate-400">Estimado con lo facturado en Workezt. No incluye sobretasa bomberil, ingresos no operacionales ni deducciones por actividades exentas: complétalos en el formulario del municipio.</p>
    </>
  );
}
