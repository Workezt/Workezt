import Link from "@/components/plink";
import { requireModule } from "@/lib/core/context";
import { ActionForm } from "@/components/action-form";
import { ConfirmSubmit } from "@/components/confirm-submit";
import { btn, Card, Empty, Field, input, PageHeader, Table, td } from "@/components/ui";
import { money } from "@/lib/ui/format";
import { periodLabel, previewRun, runStatus } from "@/lib/apps/fixed-assets";
import { day } from "../../shared";
import { revertRun, runMonth } from "../actions";

export const metadata = { title: "Depreciación mensual · Activos fijos" };

const isPeriod = (v: unknown): v is string => typeof v === "string" && /^\d{4}-(0[1-9]|1[0-2])$/.test(v);

export default async function Depreciation({ searchParams }: { searchParams: Promise<{ period?: string }> }) {
  const ctx = await requireModule("accounting", "accounting.read");
  const crumbs = [{ label: "Contabilidad", href: "/accounting" }, { label: "Activos fijos", href: "/accounting/assets" }, { label: "Depreciación mensual" }];
  if (ctx.restricted("deny:costs")) {
    return (
      <>
        <PageHeader title="Depreciación mensual" crumbs={crumbs} />
        <Empty title="Tu rol no ve costos">La depreciación muestra costos y valores en libros. Pide acceso a quien administra los roles de la empresa.</Empty>
      </>
    );
  }
  const canWrite = ctx.can("accounting.write");
  const st = await runStatus(ctx);
  const sp = await searchParams;
  const period = isPeriod(sp.period) ? sp.period : st.next;
  const [preview, runs, lock] = await Promise.all([
    previewRun(ctx, period),
    ctx.db.fixedAssetDepRun.findMany({ orderBy: { period: "desc" }, take: 36 }),
    ctx.db.accountingConfig.findFirst({ select: { lockDate: true } }),
  ]);
  const cur = ctx.org.currency;
  const lockDate = lock?.lockDate ?? null;
  const isOpen = (d: Date) => !lockDate || d.getTime() > lockDate.getTime();
  const canRun = canWrite && period <= st.current && (!st.last || period === st.next);

  return (
    <>
      <PageHeader
        title="Depreciación mensual"
        subtitle="Cada mes se registra un asiento con la depreciación de todos los activos en uso: débito al gasto (5160 o 5260) y crédito a la depreciación acumulada (1592). Los meses se corren en orden, uno a la vez."
        crumbs={crumbs}
      />
      <div className="grid gap-6 lg:grid-cols-3">
        <Card title={`Vista previa · ${periodLabel(period)}`} padded={false} className="lg:col-span-2">
          <form method="get" className="flex flex-wrap items-end gap-2 border-b border-slate-100 px-4 py-3">
            <label className="text-xs text-slate-500">Mes<input type="month" name="period" defaultValue={period} max={st.current} className={`${input} mt-1 max-w-44`} /></label>
            <button className={btn.secondary}>Ver</button>
            {period !== st.next && <Link href="/accounting/assets/depreciation" className={btn.small}>Ir al mes pendiente ({periodLabel(st.next)})</Link>}
          </form>
          <Table head={["Activo", "Depreciación"]} right={[1]} empty={preview.rows.length === 0 ? "Ningún activo por depreciar en este mes" : undefined}>
            {preview.rows.map((r) => (
              <tr key={r.id}>
                <td className={td}><Link href={`/accounting/assets/${r.id}`} className="hover:underline"><span className="font-mono text-xs text-slate-500">{r.code}</span> {r.name}</Link></td>
                <td className={`${td} text-right tabular-nums`}>{money(r.amount, cur)}</td>
              </tr>
            ))}
            {preview.rows.length > 0 && <tr className="bg-slate-50 font-semibold"><td className={td}>Total</td><td className={`${td} text-right tabular-nums`}>{money(preview.total, cur)}</td></tr>}
          </Table>
          <p className="px-4 py-2 text-xs text-slate-500">El primer mes de cada activo se cuenta por días desde que empieza a usarse. Si un activo se registró con fecha de uso en meses ya corridos, aquí se pone al día. Nunca se pasa del costo menos el valor residual.</p>
        </Card>
        <div className="space-y-6">
          <Card title="Registrar">
            {st.last && <p className="mb-2 text-sm text-slate-600">Última corrida: <b className="capitalize">{periodLabel(st.last.period)}</b>.</p>}
            <p className="mb-3 text-sm text-slate-600">Mes pendiente: <b className="capitalize">{periodLabel(st.next)}</b>{st.next > st.current ? " (aún no empieza)" : ""}.</p>
            {canRun ? (
              <ActionForm action={runMonth}>
                <input type="hidden" name="period" value={period} />
                <Field label="Mes a registrar"><p className="text-sm font-medium capitalize">{periodLabel(period)} · {money(preview.total, cur)}</p></Field>
                <ConfirmSubmit className={btn.primary} message={`¿Registrar la depreciación de ${periodLabel(period)}?`} pendingText="Registrando…">Registrar depreciación</ConfirmSubmit>
              </ActionForm>
            ) : canWrite ? (
              <p className="text-xs text-slate-500">{period > st.current ? "Ese mes aún no empieza." : st.last && period <= st.last.period ? "Ese mes ya está registrado." : `Primero registra ${periodLabel(st.next)}.`}</p>
            ) : null}
            {!st.last && canWrite && <p className="mt-3 text-xs text-slate-500">Primera corrida: puedes empezar en cualquier mes abierto; lo de meses anteriores se registra en ese primer asiento.</p>}
          </Card>
        </div>
      </div>
      <Card title="Corridas registradas" padded={false} className="mt-6">
        <Table head={["Mes", "Fecha del asiento", "Activos", "Total", "Asiento", ""]} right={[2, 3]} empty={runs.length === 0 ? "Aún no se ha registrado depreciación" : undefined}>
          {runs.map((r, i) => (
            <tr key={r.id}>
              <td className={`${td} capitalize`}>{periodLabel(r.period)}</td>
              <td className={`${td} text-xs`}>{day(r.date)}</td>
              <td className={`${td} text-right tabular-nums`}>{r.assetCount}</td>
              <td className={`${td} text-right tabular-nums`}>{money(r.total, cur)}</td>
              <td className={td}>{r.entryId ? <Link href={`/accounting/entries/${r.entryId}`} className="text-[var(--ork-violet)] hover:underline">Ver asiento</Link> : "—"}</td>
              <td className={`${td} text-right`}>
                {i === 0 && canWrite && isOpen(r.date) && (
                  <ActionForm action={revertRun}>
                    <input type="hidden" name="id" value={r.id} />
                    <ConfirmSubmit className={btn.small} message={`¿Revertir la depreciación de ${periodLabel(r.period)}? Se reversa el asiento y el mes queda pendiente.`} pendingText="…">Revertir</ConfirmSubmit>
                  </ActionForm>
                )}
              </td>
            </tr>
          ))}
        </Table>
      </Card>
    </>
  );
}
