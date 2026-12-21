import { notFound } from "next/navigation";
import Link from "@/components/plink";
import { requireModule } from "@/lib/core/context";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { RowAction } from "@/components/row-action";
import { SurveyAnswers, SurveyFields } from "@/components/survey-fields";
import { Badge, btn, Card, Field, input, PageHeader } from "@/components/ui";
import { date, dateTime } from "@/lib/ui/format";
import { APPRAISAL_STATUS, canReportGoal, GOAL_STATUS, RATINGS, rolesFor } from "@/lib/apps/appraisals";
import { SCALE_LABELS } from "@/lib/apps/surveys";
import { orgUsers } from "@/lib/core/members";
import { cancel, employeeNote, finalize, goalProgress, newGoal, reassign, submitForm } from "../../actions";

/** Detalle de una evaluación. Lo ven el colaborador, su evaluador y quien gestiona evaluaciones. */
export default async function AppraisalDetail({ params }: { params: Promise<{ id: string }> }) {
  const ctx = await requireModule("appraisals");
  const { id } = await params;
  if (!(await ctx.db.appraisal.findUnique({ where: { id }, select: { id: true } }))) notFound();
  const { a, e, isSelf, isManager, managerBlock } = await rolesFor(ctx, id);
  // Quien gestiona evaluaciones no gestiona la suya: sin cancelar, reasignar ni ver al jefe antes de tiempo
  const canManage = ctx.can("appraisals.write") && !isSelf;
  const canConfirmGoals = !isSelf && (canManage || (await canReportGoal(ctx, e.id)));
  if (!(isSelf || isManager || ctx.can("appraisals.read"))) notFound();

  const [survey, responses, goals, manager] = await Promise.all([
    a.surveyId ? ctx.db.survey.findUnique({ where: { id: a.surveyId }, include: { questions: { orderBy: { position: "asc" } } } }) : null,
    ctx.db.surveyResponse.findMany({ where: { appraisalId: a.id } }),
    ctx.db.appraisalGoal.findMany({ where: { employeeId: e.id, status: { not: "cancelled" } }, orderBy: { createdAt: "desc" } }),
    a.managerUserId ? ctx.db.membership.findFirst({ where: { userId: a.managerUserId }, include: { user: { select: { name: true } } } }) : null,
  ]);
  const evaluators = canManage && ["pending", "in_progress"].includes(a.status) && !a.managerDoneAt ? (await orgUsers(ctx)).filter((u) => u.id !== e.userId) : [];
  const selfR = responses.find((r) => r.role === "self");
  const mgrR = responses.find((r) => r.role === "manager");
  const open = ["pending", "in_progress"].includes(a.status);
  // El colaborador ve la evaluación del jefe solo cuando se finaliza
  const showManager = !!mgrR && (isManager || a.status === "done");
  const scaleAvg = (r?: { answers: unknown }) => {
    if (!r || !survey) return null;
    const ans = r.answers as Record<string, unknown>;
    const nums = survey.questions.filter((q) => q.kind === "scale").map((q) => Number(ans[q.id])).filter((n) => n >= 1);
    return nums.length ? nums.reduce((x, y) => x + y, 0) / nums.length : null;
  };
  const selfAvg = scaleAvg(selfR), mgrAvg = scaleAvg(mgrR);

  return (
    <>
      <PageHeader
        title={`Evaluación · ${e.name}`}
        subtitle={`${a.periodLabel ? `${a.periodLabel} · ` : ""}Fecha límite ${date(a.deadline)} · Evaluador: ${manager?.user.name ?? "sin asignar"}`}
        crumbs={[{ label: "Evaluaciones", href: canManage || ctx.can("appraisals.read") ? "/appraisals" : "/appraisals/me" }, { label: e.name }]}
        actions={<Badge tone={APPRAISAL_STATUS[a.status].tone}>{APPRAISAL_STATUS[a.status].label}</Badge>}
      />
      {a.status === "done" && (
        <div className="mb-6 rounded-2xl border border-emerald-200 bg-emerald-50 p-4">
          <p className="text-sm text-emerald-800">Resultado final</p>
          <p className="text-2xl font-bold text-emerald-900">{a.finalRating} · {RATINGS[a.finalRating ?? 0]}</p>
          {a.managerNote && <p className="mt-2 whitespace-pre-wrap text-sm text-emerald-900">{a.managerNote}</p>}
        </div>
      )}
      {evaluators.length > 0 && (
        <ActionForm action={reassign} className="mb-6 flex flex-wrap items-center gap-2 text-sm">
          <input type="hidden" name="id" value={a.id} />
          <label htmlFor="evaluador">{a.managerUserId ? "Evaluador" : "Falta elegir quién evalúa"}</label>
          <select id="evaluador" name="managerUserId" required defaultValue={a.managerUserId ?? ""} className={`${input} max-w-60`}><option value="" disabled>Elige…</option>{evaluators.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}</select>
          <SubmitButton className={btn.small}>Asignar</SubmitButton>
        </ActionForm>
      )}
      <div className="grid gap-6 lg:grid-cols-2">
        <Card title={`Autoevaluación${selfAvg ? ` · promedio ${selfAvg.toFixed(1)}` : ""}`}>
          {selfR && survey ? (<><p className="mb-3 text-xs text-slate-500">Enviada {dateTime(a.selfDoneAt)}</p><SurveyAnswers questions={survey.questions} answers={selfR.answers as Record<string, unknown>} /></>)
            : isSelf && open && survey ? (
              <ActionForm action={submitForm} className="space-y-6">
                <input type="hidden" name="id" value={a.id} /><input type="hidden" name="role" value="self" />
                <SurveyFields questions={survey.questions} inputClass={input} />
                <SubmitButton className={btn.primary}>Enviar autoevaluación</SubmitButton>
              </ActionForm>
            ) : <p className="text-sm text-slate-400">{open ? "Pendiente del colaborador." : "No se hizo."}</p>}
        </Card>
        <Card title={`Evaluación del jefe${showManager && mgrAvg ? ` · promedio ${mgrAvg.toFixed(1)}` : ""}`}>
          {mgrR && survey ? (showManager ? <><p className="mb-3 text-xs text-slate-500">Enviada {dateTime(a.managerDoneAt)}</p><SurveyAnswers questions={survey.questions} answers={mgrR.answers as Record<string, unknown>} /></> : <p className="text-sm text-slate-500">Tu jefe ya te evaluó. Verás el detalle cuando se finalice.</p>)
            : !managerBlock && open && survey ? (
              <ActionForm action={submitForm} className="space-y-6">
                <input type="hidden" name="id" value={a.id} /><input type="hidden" name="role" value="manager" />
                <SurveyFields questions={survey.questions} inputClass={input} />
                <SubmitButton className={btn.primary}>Enviar evaluación</SubmitButton>
              </ActionForm>
            ) : <p className="text-sm text-slate-400">{open ? `Pendiente del evaluador.${isManager && managerBlock ? ` ${managerBlock}.` : ""}` : "No se hizo."}</p>}
        </Card>

        {open && (isManager || canManage) && !isSelf && a.managerDoneAt && (
          <Card title="Finalizar evaluación">
            <ActionForm action={finalize} className="space-y-3">
              <input type="hidden" name="id" value={a.id} />
              <Field label="Calificación final *" hint={mgrAvg ? `Promedio del jefe: ${mgrAvg.toFixed(1)} (${SCALE_LABELS[Math.round(mgrAvg)]})` : undefined}>
                <select name="finalRating" required defaultValue={mgrAvg ? Math.round(mgrAvg) : ""} className={input}><option value="" disabled>Elige…</option>{[1, 2, 3, 4, 5].map((n) => <option key={n} value={n}>{n} · {RATINGS[n]}</option>)}</select>
              </Field>
              <Field label="Conclusiones para el colaborador"><textarea name="managerNote" rows={4} className={input} /></Field>
              <SubmitButton className={btn.primary}>Finalizar</SubmitButton>
            </ActionForm>
          </Card>
        )}

        {isSelf && a.status === "done" && (
          <Card title="Tu comentario">
            <ActionForm action={employeeNote} className="space-y-3">
              <input type="hidden" name="id" value={a.id} />
              <textarea name="note" rows={3} defaultValue={a.employeeNote} className={input} aria-label="Comentario" />
              <SubmitButton className={btn.secondary}>Guardar</SubmitButton>
            </ActionForm>
          </Card>
        )}
        {!isSelf && a.employeeNote && <Card title="Comentario del colaborador"><p className="whitespace-pre-wrap text-sm">{a.employeeNote}</p></Card>}

        <Card title="Objetivos" className="lg:col-span-2">
          {goals.length === 0 ? <p className="text-sm text-slate-400">Sin objetivos.</p> : (
            <ul className="divide-y divide-slate-100">
              {goals.map((g) => (
                <li key={g.id} className="flex flex-wrap items-center justify-between gap-3 py-2">
                  <div><p className="font-medium">{g.title}</p><p className="text-xs text-slate-500">{GOAL_STATUS[g.status]}{g.deadline ? ` · ${date(g.deadline)}` : ""}</p></div>
                  <div className="flex items-center gap-2">
                    <div className="h-1.5 w-32 overflow-hidden rounded-full bg-slate-100"><div className="h-full bg-[var(--ork-violet)]" style={{ width: `${g.progress}%` }} /></div>
                    <span className="w-10 text-xs">{g.progress}%</span>
                    {canManage && g.status === "active" && [25, 50, 75, 100].filter((p) => p > g.progress).slice(0, 2).map((p) => <RowAction key={p} action={goalProgress} fields={{ id: g.id, progress: String(p) }} label={`${p}%`} />)}
                    {canConfirmGoals && g.status === "active" && g.progress === 100 && <RowAction action={goalProgress} fields={{ id: g.id, status: "done" }} label="Confirmar cumplido" />}
                  </div>
                </li>
              ))}
            </ul>
          )}
          {canManage && (
            <ActionForm action={newGoal} className="mt-4 grid gap-2 sm:grid-cols-[1fr_160px_auto]">
              <input type="hidden" name="employeeId" value={e.id} /><input type="hidden" name="appraisalId" value={a.id} />
              <input name="title" required placeholder="Nuevo objetivo para el siguiente periodo" className={input} aria-label="Objetivo" />
              <input type="date" name="deadline" className={input} aria-label="Fecha" />
              <SubmitButton className={btn.secondary}>Agregar</SubmitButton>
            </ActionForm>
          )}
        </Card>
      </div>
      {canManage && open && <div className="mt-6 flex justify-end"><RowAction action={cancel} fields={{ id: a.id }} label="Cancelar evaluación" tone="danger" /></div>}
      {(canManage || ctx.can("appraisals.read")) && <p className="mt-4 text-xs text-slate-400"><Link href={`/hr/employees/${e.id}`} className="hover:underline">Ver ficha de {e.name} en Talento humano</Link></p>}
    </>
  );
}
