import Link from "@/components/plink";
import { requireModule } from "@/lib/core/context";
import { Badge, btn, Card, PageHeader, Stat, Table, td } from "@/components/ui";
import { num } from "@/lib/ui/format";
import { coDate as date, coMonthStart, coYear } from "@/lib/apps/sst/dates";
import { qualityIndicators } from "@/lib/apps/quality";
import { CHAPTERS, FORM_BY_KEY, FORMS, PROCESS_KINDS } from "@/lib/apps/quality/catalog";
import { dutyStatus, overdueRecords } from "@/lib/apps/quality/records";
import { computeIndicators } from "@/lib/apps/quality/indicators";
import { LIVE } from "./_ui/data";

export const metadata = { title: "Calidad" };

/** Resumen del SGC: procesos, obligaciones periódicas de la norma, vencimientos y actividad por capítulo. */
export default async function QualityHome() {
  const ctx = await requireModule("quality", "quality.read");
  const yearStart = coMonthStart(coYear(), 0);
  const [processes, duties, overdue, nc, byForm, recent, yearCount, indicators, docsLate] = await Promise.all([
    ctx.db.qualityProcess.findMany({ where: { active: true }, orderBy: [{ position: "asc" }, { code: "asc" }] }),
    dutyStatus(ctx),
    overdueRecords(ctx),
    qualityIndicators(ctx),
    ctx.db.qualityRecord.groupBy({ by: ["formKey"], where: LIVE, _count: { _all: true } }),
    ctx.db.qualityRecord.findMany({ orderBy: { createdAt: "desc" }, take: 8 }),
    ctx.db.qualityRecord.count({ where: { ...LIVE, date: { gte: yearStart } } }),
    computeIndicators(ctx),
    ctx.db.knowledgeItem.findMany({ where: { status: { not: "archived" }, reviewDue: { lt: new Date() } }, select: { id: true, docCode: true, title: true, reviewDue: true }, orderBy: { reviewDue: "asc" }, take: 8 }),
  ]);
  const offGoal = indicators.filter((i) => i.status === "bad" || i.status === "warn");
  const count = new Map(byForm.map((g) => [g.formKey, g._count._all]));
  const okDuties = duties.filter((d) => !d.overdue).length;
  const canWrite = ctx.can("quality.write");

  return (
    <>
      <PageHeader title="Sistema de Gestión de la Calidad" subtitle="NTC-ISO 9001:2015 · procesos, formatos con firma, auditorías, revisión por la dirección y mejora continua"
        actions={<>
          <Link href="/quality/forms" className={btn.secondary}>Formatos</Link>
          {canWrite && <Link href="/quality/new" className={btn.primary}>Registrar no conformidad</Link>}
        </>} />

      {processes.length === 0 && (
        <div className="mb-6 rounded-xl border border-violet-200 bg-violet-50 px-5 py-4 text-sm text-violet-900">
          <p className="font-semibold">Empieza por el mapa de procesos</p>
          <p className="mt-1">Los formatos se clasifican por proceso (riesgos, caracterizaciones, auditorías…). Crea tus procesos o carga el mapa sugerido y ajústalo.</p>
          <Link href="/quality/processes" className={`${btn.small} mt-3 inline-flex`}>Ir a Procesos</Link>
        </div>
      )}

      <div className="mb-6 grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
        <Stat label="Procesos" value={processes.length} hint={PROCESS_KINDS.map((k) => `${processes.filter((p) => p.kind === k.key).length} ${k.label.toLowerCase()}`).join(" · ")} href="/quality/processes" />
        <Stat label="Obligaciones al día" value={`${okDuties} de ${duties.length}`} hint="Revisiones y evaluaciones periódicas de la norma" />
        <Stat label="Registros del año" value={num(yearCount)} hint={`${FORMS.length} formatos disponibles`} href="/quality/forms" />
        <Stat label="No conformidades abiertas" value={nc.open} hint={`${nc.overdueActions} acciones vencidas`} href="/quality/nc?estado=abiertas" />
        <Stat label="Registros vencidos" value={overdue.length} hint="Abiertos con fecha límite pasada" />
      </div>

      <div className="grid gap-6 lg:grid-cols-3">
        <div className="space-y-6 lg:col-span-2">
          <Card title="Obligaciones periódicas de la norma" padded={false}>
            <Table head={["Obligación", "Último registro", "Vence", "Estado", ""]}>
              {duties.map((d) => (
                <tr key={d.form}>
                  <td className={td}>
                    <Link href={`/quality/forms/${d.form}`} className="font-medium hover:text-[var(--ork-violet)]">{d.label}</Link>
                    <p className="text-xs text-slate-400">{d.norm}</p>
                  </td>
                  <td className={td}>{d.last ? date(d.last) : "—"}</td>
                  <td className={td}>{d.due ? date(d.due) : "—"}</td>
                  <td className={td}><Badge tone={d.overdue ? (d.last ? "rose" : "amber") : "emerald"}>{d.overdue ? (d.last ? "Vencida" : "Sin registro") : "Al día"}</Badge></td>
                  <td className={`${td} text-right`}>{canWrite && <Link href={`/quality/forms/${d.form}/new`} className={btn.small}>Diligenciar</Link>}</td>
                </tr>
              ))}
            </Table>
          </Card>

          <section>
            <h2 className="mb-3 font-display text-lg font-bold text-[var(--ork-ink)]">Formatos por capítulo de la norma</h2>
            <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
              {CHAPTERS.map((c) => {
                const forms = FORMS.filter((f) => f.phase === c.key);
                const n = forms.reduce((a, f) => a + (count.get(f.key) ?? 0), 0);
                return (
                  <Link key={c.key} href={`/quality/forms#${c.key}`} className="rounded-xl border border-slate-200 bg-white p-4 transition hover:border-[var(--ork-violet)]">
                    <p className="text-xs font-medium uppercase tracking-wide text-slate-400">{c.phva} · Numeral {c.clause}</p>
                    <p className="mt-1 font-semibold text-[var(--ork-ink)]">{c.label}</p>
                    <p className="mt-1 text-xs text-slate-500">{c.hint}</p>
                    <p className="mt-2 text-xs text-slate-600">{forms.length} formato{forms.length === 1 ? "" : "s"} · {num(n)} registro{n === 1 ? "" : "s"}</p>
                  </Link>
                );
              })}
            </div>
          </section>
        </div>

        <div className="space-y-6">
          <Card title="Indicadores" actions={<Link href="/quality/indicadores" className="text-xs text-[var(--ork-violet)] hover:underline">Ver todos</Link>}>
            {offGoal.length === 0 ? (
              <p className="text-sm text-slate-500">{indicators.some((i) => i.status === "ok") ? `Los ${indicators.filter((i) => i.status === "ok").length} indicadores con datos cumplen su meta.` : "Aún no hay datos suficientes para los indicadores."}</p>
            ) : (
              <ul className="space-y-2 text-sm">
                {offGoal.map((i) => (
                  <li key={i.key} className="flex items-center justify-between gap-2">
                    <span>{i.label}</span>
                    <Badge tone={i.status === "bad" ? "rose" : "amber"}>{i.value?.toLocaleString("es-CO", { maximumFractionDigits: 1 })}{i.unit === "%" ? " %" : ""} · meta {i.goal}{i.unit === "%" ? " %" : ""}</Badge>
                  </li>
                ))}
              </ul>
            )}
          </Card>
          {docsLate.length > 0 && (
            <Card title="Documentos por revisar" actions={<Link href="/quality/documentos" className="text-xs text-[var(--ork-violet)] hover:underline">Listado maestro</Link>}>
              <ul className="space-y-2 text-sm">
                {docsLate.map((d) => (
                  <li key={d.id}>
                    <Link href={`/knowledge/${d.id}`} className="font-medium hover:text-[var(--ork-violet)]">{d.docCode ? `${d.docCode} · ` : ""}{d.title}</Link>
                    <p className="text-xs text-rose-600">Revisión vencida el {date(d.reviewDue)}</p>
                  </li>
                ))}
              </ul>
            </Card>
          )}
          <Card title="Vencidos">
            {overdue.length === 0 ? <p className="text-sm text-slate-500">No hay registros abiertos con la fecha límite vencida.</p> : (
              <ul className="space-y-2 text-sm">
                {overdue.slice(0, 10).map((r) => (
                  <li key={r.id}>
                    <Link href={`/quality/records/${r.id}`} className="font-medium hover:text-[var(--ork-violet)]">{r.code} · {r.title}</Link>
                    <p className="text-xs text-slate-500">{FORM_BY_KEY.get(r.formKey)?.name} · venció {date(r.dueDate)}</p>
                  </li>
                ))}
              </ul>
            )}
          </Card>
          <Card title="Actividad reciente">
            {recent.length === 0 ? <p className="text-sm text-slate-500">Aún no hay registros. Empieza por los formatos de contexto y la política de calidad.</p> : (
              <ul className="space-y-2 text-sm">
                {recent.map((r) => (
                  <li key={r.id}>
                    <Link href={`/quality/records/${r.id}`} className="font-medium hover:text-[var(--ork-violet)]">{r.code} · {r.title}</Link>
                    <p className="text-xs text-slate-500">{FORM_BY_KEY.get(r.formKey)?.name} · {date(r.date)}{r.status === "void" ? " · anulado" : ""}</p>
                  </li>
                ))}
              </ul>
            )}
          </Card>
          <Card title="Sistemas relacionados">
            <ul className="space-y-1.5 text-sm">
              <li><Link href="/sst" className="hover:text-[var(--ork-violet)]">SG-SST</Link> <span className="text-xs text-slate-400">· seguridad y salud en el trabajo</span></li>
              <li><Link href="/knowledge" className="hover:text-[var(--ork-violet)]">Conocimiento</Link> <span className="text-xs text-slate-400">· redacción y versiones de los documentos</span></li>
              <li><Link href="/surveys" className="hover:text-[var(--ork-violet)]">Encuestas</Link> <span className="text-xs text-slate-400">· clima y satisfacción en línea</span></li>
              <li><Link href="/helpdesk" className="hover:text-[var(--ork-violet)]">Soporte</Link> <span className="text-xs text-slate-400">· casos de clientes</span></li>
            </ul>
          </Card>
        </div>
      </div>
    </>
  );
}
