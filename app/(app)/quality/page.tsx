import Link from "@/components/plink";
import { requireModule } from "@/lib/core/context";
import { Badge, btn, Card, PageHeader, Stat, Table, td } from "@/components/ui";
import { num } from "@/lib/ui/format";
import { coDate as date, coMonthStart, coYear } from "@/lib/apps/sst/dates";
import { qualityIndicators } from "@/lib/apps/quality";
import { FORM_BY_KEY, PROCESS_KINDS } from "@/lib/apps/quality/catalog";
import { NC_CARD, titleOf, USE_GROUPS } from "@/lib/apps/quality/guide";
import { dutyStatus, overdueRecords } from "@/lib/apps/quality/records";
import { computeIndicators } from "@/lib/apps/quality/indicators";
import { LIVE } from "./_ui/data";

export const metadata = { title: "Calidad" };

/** Resumen de Calidad en lenguaje sencillo: lo que toca hacer en el año, lo atrasado, las metas y lo último que se llenó. */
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
      <PageHeader title="Calidad" subtitle="Lo que tu equipo llena, lo que falta por hacer y cómo van las metas. Sigue la norma ISO 9001 sin que tengas que conocerla."
        actions={<>
          <Link href="/quality/forms" className={btn.secondary}>Formatos</Link>
          {canWrite && <Link href="/quality/new" className={btn.primary}>Reportar un problema</Link>}
        </>} />

      {processes.length === 0 && (
        <div className="mb-6 rounded-xl border border-violet-200 bg-violet-50 px-5 py-4 text-sm text-violet-900">
          <p className="font-semibold">Primer paso: arma tus procesos</p>
          <p className="mt-1">Los procesos son las grandes áreas de trabajo de la empresa (comercial, producción, administración…). Carga los sugeridos con un clic y ajústalos a tu empresa.</p>
          <Link href="/quality/processes" className={`${btn.small} mt-3 inline-flex`}>Ir a Procesos</Link>
        </div>
      )}

      <div className="mb-6 grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
        <Stat label="Procesos" value={processes.length} hint={PROCESS_KINDS.map((k) => `${processes.filter((p) => p.kind === k.key).length} ${k.label.toLowerCase()}`).join(" · ")} href="/quality/processes" />
        <Stat label="Tareas del año al día" value={`${okDuties} de ${duties.length}`} hint="Lo que hay que hacer al menos una vez al año" />
        <Stat label="Formatos llenados este año" value={num(yearCount)} hint="Ver todos los formatos" href="/quality/forms" />
        <Stat label="Problemas abiertos" value={nc.open} hint={`${nc.overdueActions} ${nc.overdueActions === 1 ? "acción atrasada" : "acciones atrasadas"}`} href="/quality/nc?estado=abiertas" />
        <Stat label="Pendientes atrasados" value={overdue.length} hint="Formatos abiertos con la fecha pasada" />
      </div>

      <div className="grid gap-6 lg:grid-cols-3">
        <div className="space-y-6 lg:col-span-2">
          <Card title="Lo que toca hacer cada año" padded={false}>
            <Table head={["Qué", "Última vez", "Toca antes del", "Estado", ""]}>
              {duties.map((d) => (
                <tr key={d.form}>
                  <td className={td}>
                    <Link href={`/quality/forms/${d.form}`} title={d.norm} className="font-medium hover:text-[var(--ork-violet)]">{d.label}</Link>
                  </td>
                  <td className={td}>{d.last ? date(d.last) : "—"}</td>
                  <td className={td}>{d.due ? date(d.due) : "—"}</td>
                  <td className={td}><Badge tone={d.overdue ? (d.last ? "rose" : "amber") : "emerald"}>{d.overdue ? (d.last ? "Atrasado" : "Nunca hecho") : "Al día"}</Badge></td>
                  <td className={`${td} text-right`}>{canWrite && <Link href={`/quality/forms/${d.form}/new`} className={btn.small}>Llenar</Link>}</td>
                </tr>
              ))}
            </Table>
          </Card>

          <section>
            <h2 className="mb-3 font-display text-lg font-bold text-[var(--ork-ink)]">Formatos</h2>
            <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
              {USE_GROUPS.map((g) => {
                const keys = g.forms.filter((k) => k !== NC_CARD);
                const n = keys.reduce((a, k) => a + (count.get(k) ?? 0), 0);
                return (
                  <Link key={g.key} href={`/quality/forms#${g.key}`} className="rounded-xl border border-slate-200 bg-white p-4 transition hover:border-[var(--ork-violet)]">
                    <p className="font-semibold text-[var(--ork-ink)]">{g.label}</p>
                    <p className="mt-1 text-xs text-slate-500">{g.hint}</p>
                    <p className="mt-2 text-xs text-slate-600">{num(n)} {n === 1 ? "llenado" : "llenados"}</p>
                  </Link>
                );
              })}
            </div>
          </section>
        </div>

        <div className="space-y-6">
          <Card title="Metas" actions={<Link href="/quality/indicadores" className="text-xs text-[var(--ork-violet)] hover:underline">Ver todas</Link>}>
            {offGoal.length === 0 ? (
              <p className="text-sm text-slate-500">{indicators.some((i) => i.status === "ok") ? `Las ${indicators.filter((i) => i.status === "ok").length} metas que ya tienen datos se están cumpliendo.` : "Las metas se calculan solas a medida que tu equipo llena los formatos."}</p>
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
            <Card title="Documentos que toca revisar" actions={<Link href="/quality/documentos" className="text-xs text-[var(--ork-violet)] hover:underline">Ver documentos</Link>}>
              <ul className="space-y-2 text-sm">
                {docsLate.map((d) => (
                  <li key={d.id}>
                    <Link href={`/knowledge/${d.id}`} className="font-medium hover:text-[var(--ork-violet)]">{d.docCode ? `${d.docCode} · ` : ""}{d.title}</Link>
                    <p className="text-xs text-rose-600">Tocaba revisarlo el {date(d.reviewDue)}</p>
                  </li>
                ))}
              </ul>
            </Card>
          )}
          <Card title="Atrasados">
            {overdue.length === 0 ? <p className="text-sm text-slate-500">Nada atrasado.</p> : (
              <ul className="space-y-2 text-sm">
                {overdue.slice(0, 10).map((r) => (
                  <li key={r.id}>
                    <Link href={`/quality/records/${r.id}`} className="font-medium hover:text-[var(--ork-violet)]">{r.code} · {r.title}</Link>
                    <p className="text-xs text-slate-500">{titleOf(r.formKey, FORM_BY_KEY.get(r.formKey)?.name ?? "")} · era para el {date(r.dueDate)}</p>
                  </li>
                ))}
              </ul>
            )}
          </Card>
          <Card title="Lo último que se llenó">
            {recent.length === 0 ? <p className="text-sm text-slate-500">Todavía no hay nada. Empieza en Formatos por «Planear el año».</p> : (
              <ul className="space-y-2 text-sm">
                {recent.map((r) => (
                  <li key={r.id}>
                    <Link href={`/quality/records/${r.id}`} className="font-medium hover:text-[var(--ork-violet)]">{r.code} · {r.title}</Link>
                    <p className="text-xs text-slate-500">{titleOf(r.formKey, FORM_BY_KEY.get(r.formKey)?.name ?? "")} · {date(r.date)}{r.status === "void" ? " · anulado" : ""}</p>
                  </li>
                ))}
              </ul>
            )}
          </Card>
          <Card title="También te puede servir">
            <ul className="space-y-1.5 text-sm">
              <li><Link href="/sst" className="hover:text-[var(--ork-violet)]">SG-SST</Link> <span className="text-xs text-slate-400">· seguridad y salud del equipo</span></li>
              <li><Link href="/knowledge" className="hover:text-[var(--ork-violet)]">Conocimiento</Link> <span className="text-xs text-slate-400">· donde se escriben los documentos</span></li>
              <li><Link href="/surveys" className="hover:text-[var(--ork-violet)]">Encuestas</Link> <span className="text-xs text-slate-400">· encuestas por enlace</span></li>
              <li><Link href="/helpdesk" className="hover:text-[var(--ork-violet)]">Soporte</Link> <span className="text-xs text-slate-400">· casos de clientes</span></li>
            </ul>
          </Card>
        </div>
      </div>
    </>
  );
}
