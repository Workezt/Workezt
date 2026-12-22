import NextLink from "next/link";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { Badge, btn, Card, input, PageHeader, Stat } from "@/components/ui";
import { loadWorld, people } from "@/lib/apps/attendance/engine";
import * as R from "@/lib/apps/attendance/rules";
import { closePeriodAction, reopenPeriodAction } from "../actions";
import { PersonPanel } from "../_person";
import { attendancePage, Chips, hrefWith, Note, one, PeriodNav, periodParam, PersonRow } from "../_ui";

export const metadata = { title: "Novedades de nómina" };

/** Novedades de la quincena para liquidar la nómina, cierre y Excel. */
export default async function AttendancePayroll({ searchParams }: PageProps<"/asistencia/nomina">) {
  const { ctx, actor } = await attendancePage("decide");
  const sp = await searchParams;
  const now = new Date(), today = R.coKey(now), p = periodParam(sp, now), site = one(sp, "s");
  const all = await people(ctx, actor, { since: p.a });
  const sites = [...new Set(all.map((x) => x.site).filter(Boolean))].sort();
  const list = site ? all.filter((x) => x.site === site) : all;
  const w = await loadWorld(ctx, list.map((x) => x.id), p.a, p.b);
  const N = R.summarize(w, list, p.a, p.b, now);
  const rows = N.filter(R.hasNews).sort((a, b) => b.unjustified - a.unjustified || b.pending - a.pending || a.p.name.localeCompare(b.p.name));
  const sum = (k: keyof R.Summary) => N.reduce((t, r) => t + (r[k] as number), 0);
  const close = await ctx.db.attendanceClose.findFirst({ where: { period: p.id } });
  const pending = sum("pending");
  const H = (c: Record<string, string | null>) => hrefWith("/asistencia/nomina", sp, c);
  return (
    <div className="space-y-5">
      <PageHeader title="Nómina" subtitle="Novedades de la quincena para liquidar. Faltas injustificadas y justificadas sin pago se descuentan (no se paga el día); llegadas tarde y salidas antes solo se informan."
        crumbs={[{ label: "Administración" }, { label: "Asistencia" }]} />
      <PeriodNav p={p} hrefFor={(id) => H({ q: id, p: null })} />
      {sites.length > 1 && <Chips active={site} items={[{ key: "", label: "Todas las sedes", href: H({ s: null }) }, ...sites.map((x) => ({ key: x, label: x, href: H({ s: x }) }))]} />}
      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        <Stat label="Días injustificados" value={sum("unjustified")} hint="se descuentan" />
        <Stat label="No remunerados" value={sum("justUnpaid") + sum("unpaidLeave")} hint="justificadas sin pago y permisos sin goce" />
        <Stat label="Días de vacaciones" value={sum("vacation")} />
        <Stat label="Casos sin decidir" value={pending} href={pending ? "/asistencia/justificar?tab=decidir" : undefined} hint={pending ? "decídelos antes de cerrar" : undefined} />
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <a href={`/asistencia/nomina/excel?q=${p.id}`} className={btn.primary}>Descargar Excel para nómina</a>
        {close?.closed ? <Badge tone="emerald">Quincena cerrada</Badge> : <Badge tone="amber">Quincena abierta</Badge>}
      </div>
      {close?.closed ? (
        <details className="rounded-2xl border border-[var(--ork-rule)] bg-white p-4">
          <summary className="cursor-pointer font-medium">Reabrir la quincena</summary>
          <ActionForm action={reopenPeriodAction} className="mt-3 space-y-3">
            <input type="hidden" name="period" value={p.id} />
            <p className="text-sm text-slate-600">Al reabrirla se pueden volver a cambiar motivos, decisiones y marcaciones de esos días.</p>
            <label className="block"><span className="mb-1 block text-xs font-medium text-slate-600">¿Por qué se reabre?</span><input name="reason" required className={input} /></label>
            <SubmitButton className={btn.secondary}>Reabrir</SubmitButton>
          </ActionForm>
        </details>
      ) : (
        <Card title="Cerrar quincena">
          {pending ? <p className="text-sm">Hay <b>{pending} {pending === 1 ? "caso sin decidir" : "casos sin decidir"}</b>. Resuélvelos en <NextLink href="/asistencia/justificar?tab=decidir" className="text-[var(--ork-violet)] underline">Justificar</NextLink> antes de cerrar para que nómina reciba la información completa.</p>
            : p.b >= today ? <p className="text-sm text-slate-600">La quincena todavía no termina. Se puede cerrar desde el {R.longDay(R.addDays(p.b, 1)).toLowerCase()}.</p>
              : <ActionForm action={closePeriodAction} className="space-y-3"><input type="hidden" name="period" value={p.id} /><p className="text-sm text-slate-600">Después de cerrar no se podrán cambiar motivos, decisiones ni marcaciones de estos días, salvo que la reabras.</p><SubmitButton className={btn.primary}>Cerrar quincena</SubmitButton></ActionForm>}
        </Card>
      )}
      {close && !close.closed && close.reopenReason && <Note tone="info" title="Se reabrió">{close.reopenReason}</Note>}
      <Card title={`Personas con novedades · ${rows.length}`}>
        <ul className="divide-y divide-slate-100">
          {rows.map((r) => <PersonRow key={r.p.id} href={H({ p: r.p.id, view: "hist" })} name={r.p.name} sub={R.summaryText(r).join(" · ")} right={r.pending ? <Badge tone="amber">Sin decidir</Badge> : undefined} />)}
        </ul>
        {!rows.length && <p className="py-6 text-center text-sm text-slate-500">Sin novedades en esta quincena.</p>}
      </Card>
      {one(sp, "p") && <PersonPanel ctx={ctx} actor={actor} employeeId={one(sp, "p")} f={R.isKey(one(sp, "pd")) ? one(sp, "pd") : (p.b < today ? p.b : today)} view={one(sp, "view")}
        closeHref={H({ p: null, pd: null, view: null })} hrefFor={(c) => H(c)} />}
    </div>
  );
}
