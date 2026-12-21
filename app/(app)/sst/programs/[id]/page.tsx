import { notFound } from "next/navigation";
import Link from "@/components/plink";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { requireModule } from "@/lib/core/context";
import { Badge, btn, Card, Field, input, PageHeader, Stat, Table, td } from "@/components/ui";
import { coDate as date, coDay, coMonth, coYear } from "@/lib/apps/sst/dates";
import { efficacyOk, monthStats, MONTHS, PROGRAM_KEY, quarterAnalysis, rangeStats, upTo, type ProgramData } from "@/lib/apps/sst/management";
import { cancelRecord, saveAnalysis, saveEfficacy, saveExecution } from "../../actions";
import { ProgramForm } from "../_form";

export const metadata = { title: "Programa de gestión SST" };

const pct = (v: number | null) => (v == null ? "—" : `${Math.round(v * 100)} %`);

export default async function ProgramPage({ params, searchParams }: PageProps<"/sst/programs/[id]">) {
  const ctx = await requireModule("sst", "sst.read");
  const { id } = await params;
  const sp = await searchParams;
  const rec = await ctx.db.sstRecord.findFirst({ where: { id, formKey: PROGRAM_KEY } });
  if (!rec) notFound();
  const p = rec.data as unknown as ProgramData;
  const voided = rec.status === "void";
  const canWrite = ctx.can("sst.write") && !voided;
  const now = new Date();
  const closedMonths = p.year < coYear(now) ? 12 : p.year > coYear(now) ? 0 : coMonth(now);
  const back = `/sst/programs?year=${p.year}`;

  if (sp.edit === "1" && canWrite) {
    return (
      <div className="mx-auto max-w-6xl">
        <PageHeader title={`Editar: ${p.name}`} crumbs={[{ label: "Programas", href: back }, { label: p.name, href: `/sst/programs/${id}` }, { label: "Editar" }]}
          actions={<Link href={`/sst/programs/${id}`} className={btn.secondary}>Cancelar</Link>} />
        <ProgramForm id={id} year={p.year} p={p} />
      </div>
    );
  }

  const ytd = rangeStats(p, upTo(closedMonths));
  const year = rangeStats(p, upTo(12));
  const extra = upTo(12).reduce((a, m) => a + monthStats(p, m).extra, 0);
  const effOk = efficacyOk(p, ytd.efficacy);
  const selAct = typeof sp.act === "string" ? p.activities.find((a) => a.id === sp.act) : undefined;
  const selMonth = Number(sp.m);
  const selExec = selAct && selMonth >= 1 && selMonth <= 12 ? p.exec[selAct.id]?.[String(selMonth)] : undefined;
  const workers = await ctx.db.employee.count({ where: { status: { not: "TERMINATED" } } });
  const today = coDay(now);

  return (
    <>
      <PageHeader title={p.name} crumbs={[{ label: "Programas", href: back }, { label: p.name }]}
        subtitle={<span className="text-xs">{[p.code || rec.code, `versión ${p.version}`, p.year, p.owner && `Responsable: ${p.owner}`, p.follow && `Seguimiento: ${p.follow}`].filter(Boolean).join(" · ")}</span>}
        actions={<>
          <Link href={back} className={btn.secondary}>Volver</Link>
          {canWrite && <Link href={`/sst/programs/${id}?edit=1`} className={btn.secondary}>Editar ficha y actividades</Link>}
        </>} />
      {voided && <p className="mb-4 rounded-lg bg-rose-50 px-4 py-3 text-sm text-rose-800">Programa anulado: no cuenta en alertas ni actas.</p>}

      <div className="mb-6 grid gap-3 sm:grid-cols-4">
        <Stat label="Cumplimiento a la fecha" value={pct(ytd.compliance)} hint={`${ytd.executed} de ${ytd.programmed} programadas · meta ${p.goalCompliance} %`} />
        <Stat label="Cubrimiento" value={pct(ytd.coverage)} hint={`${p.coverageNum} ÷ ${p.coverageDen} · meta ${p.goalCoverage} %`} />
        <Stat label="Eficacia" value={ytd.efficacy == null ? "—" : p.efficacyType === "conteo" ? String(ytd.efficacy) : pct(ytd.efficacy)}
          hint={`${effOk == null ? "Sin datos" : effOk ? "Cumple" : "No cumple"} · ${p.efficacyType === "conteo" ? `${p.efficacyNum} ${p.efficacyOp} ${p.efficacyLimit}` : `meta ${p.goalEfficacy} %`}`} />
        <Stat label="Ejecutadas sin programar" value={String(extra)} hint={`${year.programmed} programadas en el año`} />
      </div>

      {(p.objective || p.scope) && (
        <Card className="mb-6">
          {p.objective && <p className="text-sm text-slate-700"><b>Objetivo:</b> {p.objective}</p>}
          {p.scope && <p className="mt-1 text-sm text-slate-700"><b>Alcance:</b> {p.scope}</p>}
        </Card>
      )}

      {selAct && selMonth >= 1 && selMonth <= 12 && canWrite && (
        <Card title={`Ejecución · ${selAct.activity} · ${MONTHS[selMonth - 1]}`} className="mb-6 border-[var(--ork-violet)]">
          {!selAct.months.includes(selMonth) && <p className="mb-3 text-xs text-amber-700">No estaba programada en {MONTHS[selMonth - 1].toLowerCase()}: cuenta como ejecutada sin programar y no sube el cumplimiento.</p>}
          <ActionForm action={saveExecution} className="grid gap-3 sm:grid-cols-4">
            <input type="hidden" name="id" value={id} />
            <input type="hidden" name="activity" value={selAct.id} />
            <input type="hidden" name="month" value={selMonth} />
            <Field label="Fecha *"><input name="date" type="date" required max={today} defaultValue={selExec?.date ?? (p.year === coYear(now) && selMonth === coMonth(now) + 1 ? today : "")} className={input} /></Field>
            <Field label={p.coverageNum || "Participantes"}><input name="participants" type="number" min={0} defaultValue={selExec?.participants ?? ""} className={input} /></Field>
            <Field label={p.coverageDen || "Población"} hint={`Trabajadores activos: ${workers}`}><input name="population" type="number" min={0} defaultValue={selExec?.population ?? ""} className={input} /></Field>
            <Field label="Enlace a la evidencia"><input name="link" type="url" defaultValue={selExec?.link ?? ""} className={input} /></Field>
            <Field label="Evidencia o descripción" className="sm:col-span-4"><textarea name="evidence" rows={2} defaultValue={selExec?.evidence ?? ""} className={input} /></Field>
            <div className="flex gap-2 sm:col-span-4">
              <SubmitButton className={btn.primary}>{selExec ? "Actualizar ejecución" : "Marcar ejecutada"}</SubmitButton>
              <Link href={`/sst/programs/${id}`} className={btn.secondary}>Cerrar</Link>
            </div>
          </ActionForm>
          {selExec && (
            <ActionForm action={saveExecution} className="mt-3 border-t border-[var(--ork-rule)] pt-3">
              <input type="hidden" name="id" value={id} />
              <input type="hidden" name="activity" value={selAct.id} />
              <input type="hidden" name="month" value={selMonth} />
              <input type="hidden" name="mode" value="remove" />
              <SubmitButton className={btn.ghost} pendingText="Quitando…">Desmarcar ejecución</SubmitButton>
            </ActionForm>
          )}
        </Card>
      )}

      <Card title="Actividades" padded={false} className="mb-6">
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-[var(--ork-rule)] text-left text-[11px] uppercase tracking-wide text-slate-500">
                <th className="px-3 py-2">Actividad</th>
                {MONTHS.map((m) => <th key={m} className="px-1 py-2 text-center">{m.slice(0, 3)}</th>)}
              </tr>
            </thead>
            <tbody>
              {p.activities.map((a) => (
                <tr key={a.id} className="border-b border-[var(--ork-rule)] last:border-0">
                  <td className="px-3 py-2"><p className="font-medium">{a.activity}</p><p className="text-xs text-slate-400">{a.owner}</p></td>
                  {MONTHS.map((m, i) => {
                    const month = i + 1;
                    const planned = a.months.includes(month), ex = p.exec[a.id]?.[String(month)];
                    const [mark, tone, label] = ex ? (planned ? ["✓", "bg-emerald-500 text-white", "Ejecutada"] : ["+", "bg-cyan-500 text-white", "Ejecutada sin programar"])
                      : planned ? (month <= closedMonths ? ["✗", "bg-rose-500 text-white", "No ejecutada"] : ["•", "bg-amber-100 text-amber-800", "Programada"]) : ["", "", ""];
                    const cell = <span title={`${m}: ${label || "sin programar"}${ex ? ` · ${date(ex.date)}` : ""}`} className={`inline-grid h-6 w-6 place-items-center rounded text-xs font-bold ${tone || "text-slate-200 hover:bg-slate-100"}`}>{mark || "·"}</span>;
                    return (
                      <td key={m} className="px-1 py-2 text-center">
                        {canWrite ? <Link href={`/sst/programs/${id}?act=${a.id}&m=${month}`} aria-label={`${a.activity}, ${m}: ${label || "registrar ejecución"}`}>{cell}</Link> : cell}
                      </td>
                    );
                  })}
                </tr>
              ))}
              <tr className="bg-slate-50 text-xs">
                <td className="px-3 py-2 font-medium text-slate-600">Cumplimiento del mes</td>
                {MONTHS.map((m, i) => { const s = monthStats(p, i + 1); return <td key={m} className="px-1 py-2 text-center tabular-nums text-slate-600">{s.programmed ? pct(s.compliance) : "·"}</td>; })}
              </tr>
            </tbody>
          </table>
        </div>
        <p className="px-4 py-3 text-xs text-slate-500">✓ ejecutada · ✗ programada y no ejecutada · • programada · + ejecutada sin programar. {canWrite && "Toca una casilla para registrar o corregir la ejecución."}</p>
      </Card>

      <div className="grid gap-6 lg:grid-cols-2">
        <Card title={`Eficacia · ${p.efficacyType === "conteo" ? p.efficacyNum : `${p.efficacyNum} ÷ ${p.efficacyDen}`}`}>
          <ActionForm action={saveEfficacy} className="space-y-3">
            <input type="hidden" name="id" value={id} />
            <div className="grid grid-cols-3 gap-x-3 gap-y-2 sm:grid-cols-4">
              {MONTHS.map((m, i) => {
                const v = p.efficacy[String(i + 1)];
                return (
                  <fieldset key={m} className="text-xs">
                    <legend className="mb-1 text-slate-500">{m}</legend>
                    <div className="flex gap-1">
                      <input name={`n.${i + 1}`} type="number" min={0} step="any" defaultValue={v?.n ?? ""} aria-label={`${m}: ${p.efficacyNum}`} disabled={!canWrite} className={`${input} px-2 py-1`} />
                      {p.efficacyType === "razon" && <input name={`d.${i + 1}`} type="number" min={0} step="any" defaultValue={v?.d ?? ""} aria-label={`${m}: ${p.efficacyDen}`} disabled={!canWrite} className={`${input} px-2 py-1`} />}
                    </div>
                  </fieldset>
                );
              })}
            </div>
            {canWrite && <SubmitButton className={btn.secondary}>Guardar eficacia</SubmitButton>}
          </ActionForm>
        </Card>

        <Card title="Análisis trimestral" padded={false}>
          <Table head={["Trimestre", "Resultado", "Tendencia", "Causa y acción"]}>
            {[0, 1, 2, 3].map((q) => {
              const a = quarterAnalysis(p, q);
              return (
                <tr key={q}>
                  <td className={td}>T{q + 1}</td>
                  <td className={td}><Badge tone={a.meets == null ? "slate" : a.meets ? "emerald" : "rose"}>{pct(a.result)}</Badge></td>
                  <td className={td}>{a.trend}</td>
                  <td className={td}>
                    {canWrite ? (
                      <ActionForm action={saveAnalysis} className="space-y-1">
                        <input type="hidden" name="id" value={id} />
                        <input type="hidden" name="q" value={q} />
                        <textarea name="cause" rows={2} defaultValue={p.analysis[String(q)]?.cause ?? ""} placeholder={a.cause} aria-label={`Causa T${q + 1}`} className={`${input} text-xs`} />
                        <textarea name="action" rows={2} defaultValue={p.analysis[String(q)]?.action ?? ""} placeholder={a.action} aria-label={`Acción T${q + 1}`} className={`${input} text-xs`} />
                        <SubmitButton className={btn.small}>Guardar</SubmitButton>
                      </ActionForm>
                    ) : <p className="text-xs">{a.cause}<br />{a.action}</p>}
                  </td>
                </tr>
              );
            })}
          </Table>
          <p className="px-4 py-3 text-xs text-slate-500">Causa y acción se proponen solas según el resultado; puedes reescribirlas.</p>
        </Card>
      </div>

      {canWrite && (
        <Card title="Anular programa" className="mt-6">
          <ActionForm action={cancelRecord} className="flex flex-wrap items-end gap-2">
            <input type="hidden" name="id" value={id} />
            <Field label="Motivo" className="min-w-[18rem] flex-1"><input name="reason" required minLength={5} className={input} /></Field>
            <SubmitButton className={btn.ghost} pendingText="Anulando…">Anular</SubmitButton>
          </ActionForm>
          <p className="mt-2 text-xs text-slate-500">El programa queda guardado con el motivo (los registros del SG-SST se conservan 20 años).</p>
        </Card>
      )}
    </>
  );
}
