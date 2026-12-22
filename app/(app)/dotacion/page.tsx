import NextLink from "next/link";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { Badge, btn, Card } from "@/components/ui";
import { CHECKS, periodLabel, threeMonthsFrom } from "@/lib/apps/dotacion/rules";
import { newcomersAction, periodAction } from "./actions";
import { canWrite, DeadlineBanner, dotacionPage, FlowBar, Header, longDay, N, Note, PeriodChips, pl, SetupNeeded, type SP } from "./_ui";

export const metadata = { title: "Dotación" };

/** Resumen del periodo: de la compra a la entrega, avance por sede, decisiones pendientes y datos por completar. */
export default async function DotacionHome({ searchParams }: PageProps<"/dotacion">) {
  const sp: SP = await searchParams;
  const { ctx, period, all, board } = await dotacionPage(sp);
  if (!period || !board) return <><Header title="Dotación" subtitle="Tallas de cada persona, qué comprar, bodega y entregas con firma y acta, por cada periodo de ley." /><SetupNeeded ctx={ctx} /></>;
  const w = canWrite(ctx), closed = !!period.closedAt;
  const receiving = board.people.filter((p) => p.receives);
  const newcomers = board.people.filter((p) => p.right === "nuevo" && p.kit.length);
  const bySite = new Map<string, { people: number; total: number; done: number }>();
  for (const p of receiving) {
    const k = p.site || "Sin sede";
    const x = bySite.get(k) ?? { people: 0, total: 0, done: 0 };
    x.people++; x.total += p.progress.total; x.done += p.progress.done;
    bySite.set(k, x);
  }
  const checks = Object.entries(CHECKS).map(([k, label]) => ({ k, label, n: board.people.filter((p) => p.checks.has(k)).length })).filter((x) => x.n);
  const voluntary = board.people.filter((p) => p.right === "voluntaria" && p.kit.length && !p.receives).length;
  const anyKit = board.people.some((p) => p.kit.length);

  return (
    <>
      <Header title={periodLabel(period)} subtitle={`De la compra a la entrega, prenda por prenda. Fecha de ley: ${longDay(board.deadline)}.`}
        actions={<>
          <a href={`/dotacion/export?p=${period.id}`} className={btn.secondary}>Descargar todo en Excel</a>
          {w && <>
            <ActionForm action={periodAction}><input type="hidden" name="periodId" value={period.id} /><input type="hidden" name="do" value={closed ? "open" : "close"} /><SubmitButton className={btn.secondary} pendingText="…">{closed ? "Reabrir periodo" : "Cerrar periodo"}</SubmitButton></ActionForm>
            <ActionForm action={periodAction}><input type="hidden" name="do" value="next" /><SubmitButton className={btn.secondary} pendingText="…">Abrir otro periodo</SubmitButton></ActionForm>
          </>}
        </>} />
      <PeriodChips all={all} current={period.id} path="/dotacion" />
      <DeadlineBanner board={board} />
      {!anyKit && (
        <Note tone="info" title="Aún nadie tiene prendas asignadas">
          Carga el Excel de dotación o asigna las prendas y tallas en <NextLink href="/dotacion/personas" className="font-medium underline">Personas</NextLink>.
          {w && <> <NextLink href="/dotacion/personas/importar" className="font-medium underline">Importar Excel</NextLink></>}
        </Note>
      )}

      <Card className="mb-6">
        <h2 className="mb-4 text-xl font-semibold text-slate-900">{N(board.total)} prendas para {pl(receiving.length, "persona", "personas")}</h2>
        <FlowBar board={board} period={period.id} />
        {board.bal.noSize > 0 && <p className="mt-3 text-sm text-amber-700">{pl(board.bal.noSize, "prenda no tiene talla", "prendas no tienen talla")}: se cuentan por comprar hasta que se confirme.</p>}
      </Card>

      {newcomers.length > 0 && !closed && (
        <Card title={`${pl(newcomers.length, "persona tiene", "personas tienen")} menos de 3 meses`} className="mb-6">
          <p className="mb-3 text-sm text-slate-600">
            Ingresaron después del {longDay(addMonths(board.deadline, -3))}: en la fecha de ley no cumplen tres meses de servicio. Marca a quienes sí reciben en este periodo.
          </p>
          {w ? (
            <ActionForm action={newcomersAction} className="space-y-1">
              <input type="hidden" name="periodId" value={period.id} />
              {newcomers.map((p) => (
                <label key={p.id} className="flex min-h-11 items-center gap-3 text-sm">
                  <input type="hidden" name="ids" value={p.id} />
                  <input type="checkbox" name="yes" value={p.id} defaultChecked={p.receives} className="h-5 w-5 accent-[var(--ork-violet)]" />
                  <span><span className="font-medium text-slate-900">{p.name}</span> <span className="text-slate-500">· ingresó el {p.hireDate ? longDay(p.hireDate) : "—"} · cumple 3 meses el {p.hireDate ? longDay(threeMonthsFrom(p.hireDate)) : "—"}</span></span>
                </label>
              ))}
              <SubmitButton className={`${btn.primary} mt-2`}>Guardar decisión</SubmitButton>
            </ActionForm>
          ) : <ul className="text-sm">{newcomers.map((p) => <li key={p.id}>{p.name} · {p.receives ? "recibe" : "no recibe"}</li>)}</ul>}
        </Card>
      )}

      <div className="grid gap-6 lg:grid-cols-2">
        <Card title="Avance por sede">
          {bySite.size === 0 ? <p className="text-sm text-slate-400">Nadie recibe en este periodo.</p> : (
            <div className="space-y-3">
              {[...bySite].sort((a, b) => b[1].people - a[1].people).map(([site, x]) => {
                const pct = x.total ? Math.round((x.done / x.total) * 100) : 0;
                return (
                  <div key={site}>
                    <div className="flex justify-between text-sm"><span>{site} · {pl(x.people, "persona", "personas")}</span><b className="tabular-nums">{pct} %</b></div>
                    <div className="mt-1 h-2.5 overflow-hidden rounded-full bg-slate-100"><i className="block h-full rounded-full bg-[var(--ork-violet)]" style={{ width: `${pct}%` }} /></div>
                  </div>
                );
              })}
            </div>
          )}
          {voluntary > 0 && <p className="mt-4 text-xs text-slate-500">{pl(voluntary, "persona gana", "personas ganan")} más de dos salarios mínimos y no {voluntary === 1 ? "está incluida" : "están incluidas"}: puedes incluirlas en su ficha (entrega voluntaria).</p>}
        </Card>
        <Card title="Datos por completar" padded={false}>
          {checks.length === 0 ? <p className="px-5 py-6 text-sm text-slate-400">Todo está completo.</p> : (
            <ul className="divide-y divide-slate-100">
              {checks.map((c) => (
                <li key={c.k}><NextLink href={`/dotacion/personas?p=${period.id}&f=${c.k}`} className="flex items-center justify-between px-5 py-3 text-sm hover:bg-slate-50"><span className="font-medium text-slate-800">{c.label}</span><Badge tone="amber">{N(c.n)}</Badge></NextLink></li>
              ))}
            </ul>
          )}
        </Card>
      </div>
    </>
  );
}

function addMonths(day: string, m: number) {
  const d = new Date(`${day}T12:00:00Z`);
  d.setUTCMonth(d.getUTCMonth() + m);
  return d.toISOString().slice(0, 10);
}
