import Link from "@/components/plink";
import { requireModule } from "@/lib/core/context";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { Badge, btn, Card, Field, input, PageHeader, Stat, Table, td } from "@/components/ui";
import { date } from "@/lib/ui/format";
import { APPRAISAL_STATUS, RATINGS } from "@/lib/apps/appraisals";
import { agents } from "@/lib/apps/helpdesk";
import { campaign, newAppraisal } from "./actions";

export const metadata = { title: "Evaluaciones de desempeño" };

export default async function Appraisals({ searchParams }: { searchParams: Promise<{ status?: string; period?: string; dept?: string }> }) {
  const ctx = await requireModule("appraisals", "appraisals.read");
  const sp = await searchParams;
  const canWrite = ctx.can("appraisals.write");
  // La plantilla estándar se crea en la acción que la necesita (crear evaluación o campaña), no al abrir la página
  const [list, employees, departments, templates, users, periods] = await Promise.all([
    ctx.db.appraisal.findMany({ where: { ...(sp.status ? { status: sp.status } : { status: { not: "cancelled" } }), ...(sp.period ? { periodLabel: sp.period } : {}) }, orderBy: [{ deadline: "asc" }], take: 500 }),
    ctx.db.employee.findMany({ orderBy: { name: "asc" }, select: { id: true, name: true, position: true, departmentId: true, status: true } }),
    ctx.db.orgUnit.findMany({ where: { kind: "DEPARTMENT", active: true }, orderBy: { name: "asc" } }),
    ctx.db.survey.findMany({ where: { kind: "appraisal" }, orderBy: { createdAt: "asc" }, select: { id: true, title: true } }),
    agents(ctx),
    ctx.db.appraisal.findMany({ distinct: ["periodLabel"], select: { periodLabel: true }, orderBy: { periodLabel: "desc" } }),
  ]);
  const emp = new Map(employees.map((e) => [e.id, e]));
  const rows = sp.dept ? list.filter((a) => emp.get(a.employeeId)?.departmentId === sp.dept) : list;
  const deptName = new Map(departments.map((d) => [d.id, d.name]));
  const now = new Date();
  const doneRated = rows.filter((a) => a.finalRating);
  const avg = doneRated.length ? doneRated.reduce((s, a) => s + a.finalRating!, 0) / doneRated.length : null;
  const nextDeadline = new Date(now.getTime() + 30 * 86400000).toISOString().slice(0, 10);

  return (
    <>
      <PageHeader title="Evaluaciones de desempeño" subtitle="Autoevaluación + evaluación del jefe con plantilla, calificación final y objetivos." actions={<Link href="/appraisals/me" className={btn.secondary}>Mis evaluaciones</Link>} />
      <div className="mb-6 grid gap-3 sm:grid-cols-4">
        <Stat label="Pendientes" value={rows.filter((a) => a.status === "pending").length} />
        <Stat label="En curso" value={rows.filter((a) => a.status === "in_progress").length} />
        <Stat label="Vencidas" value={<span className="text-rose-600">{rows.filter((a) => ["pending", "in_progress"].includes(a.status) && a.deadline < now).length}</span>} />
        <Stat label="Calificación promedio" value={avg ? avg.toFixed(1) : "—"} hint={`${doneRated.length} finalizada(s)`} />
      </div>
      <form method="get" className="mb-4 flex flex-wrap gap-2">
        <select name="status" defaultValue={sp.status ?? ""} className={`${input} max-w-40`}><option value="">Activas y finalizadas</option>{Object.entries(APPRAISAL_STATUS).map(([k, v]) => <option key={k} value={k}>{v.label}</option>)}</select>
        <select name="period" defaultValue={sp.period ?? ""} className={`${input} max-w-40`}><option value="">Todo periodo</option>{periods.filter((p) => p.periodLabel).map((p) => <option key={p.periodLabel}>{p.periodLabel}</option>)}</select>
        <select name="dept" defaultValue={sp.dept ?? ""} className={`${input} max-w-48`}><option value="">Todos los departamentos</option>{departments.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}</select>
        <button className={btn.secondary}>Filtrar</button>
      </form>
      <div className="grid gap-6 lg:grid-cols-3">
        <Card title={`${rows.length} evaluación(es)`} padded={false} className="lg:col-span-2">
          <Table head={["Colaborador", "Periodo", "Fecha límite", "Auto", "Jefe", "Resultado", "Estado"]} empty={rows.length === 0}>
            {rows.map((a) => {
              const e = emp.get(a.employeeId);
              const late = ["pending", "in_progress"].includes(a.status) && a.deadline < now;
              return (
                <tr key={a.id}>
                  <td className={td}><Link href={`/appraisals/me/${a.id}`} className="font-medium text-[var(--ork-violet)] hover:underline">{e?.name ?? "—"}</Link><p className="text-xs text-slate-400">{[e?.position, e?.departmentId ? deptName.get(e.departmentId) : null].filter(Boolean).join(" · ")}</p></td>
                  <td className={`${td} text-xs`}>{a.periodLabel || "—"}</td>
                  <td className={`${td} whitespace-nowrap text-xs ${late ? "font-semibold text-rose-600" : ""}`}>{date(a.deadline)}</td>
                  <td className={td}>{a.selfDoneAt ? "✓" : "—"}</td>
                  <td className={td}>{a.managerDoneAt ? "✓" : "—"}</td>
                  <td className={`${td} text-xs`}>{a.finalRating ? `${a.finalRating} · ${RATINGS[a.finalRating]}` : "—"}</td>
                  <td className={td}><Badge tone={APPRAISAL_STATUS[a.status].tone}>{APPRAISAL_STATUS[a.status].label}</Badge></td>
                </tr>
              );
            })}
          </Table>
        </Card>
        {canWrite && (
          <div className="space-y-6">
            <Card title="Campaña de evaluación">
              <ActionForm action={campaign} className="space-y-3">
                <Field label="Periodo *" hint="Ej. 2026-S2"><input name="periodLabel" required className={input} defaultValue={`${now.getFullYear()}-S${now.getMonth() < 6 ? 1 : 2}`} /></Field>
                <Field label="Departamento"><select name="departmentId" className={input}><option value="">Toda la empresa</option>{departments.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}</select></Field>
                <Field label="Plantilla"><select name="surveyId" className={input}>{templates.length ? templates.map((t) => <option key={t.id} value={t.id}>{t.title}</option>) : <option value="">Plantilla estándar</option>}</select></Field>
                <Field label="Fecha límite *"><input type="date" name="deadline" required defaultValue={nextDeadline} className={input} /></Field>
                <SubmitButton className={btn.primary} pendingText="Creando…">Lanzar campaña</SubmitButton>
                <p className="text-xs text-slate-400">El evaluador de cada persona es su jefe en Talento humano (si tiene usuario).</p>
              </ActionForm>
            </Card>
            <Card title="Evaluación individual">
              <ActionForm action={newAppraisal} className="space-y-3">
                <Field label="Colaborador *"><select name="employeeId" required className={input} defaultValue=""><option value="" disabled>Elige…</option>{employees.filter((e) => e.status !== "TERMINATED").map((e) => <option key={e.id} value={e.id}>{e.name}</option>)}</select></Field>
                <Field label="Evaluador" hint="Vacío: su jefe"><select name="managerUserId" className={input}><option value="">Su jefe</option>{users.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}</select></Field>
                <Field label="Plantilla"><select name="surveyId" className={input}>{templates.length ? templates.map((t) => <option key={t.id} value={t.id}>{t.title}</option>) : <option value="">Plantilla estándar</option>}</select></Field>
                <Field label="Periodo"><input name="periodLabel" className={input} /></Field>
                <Field label="Fecha límite *"><input type="date" name="deadline" required defaultValue={nextDeadline} className={input} /></Field>
                <SubmitButton className={btn.secondary}>Crear</SubmitButton>
              </ActionForm>
            </Card>
          </div>
        )}
      </div>
    </>
  );
}
