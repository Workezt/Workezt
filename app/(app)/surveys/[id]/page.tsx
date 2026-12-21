import { notFound } from "next/navigation";
import Link from "@/components/plink";
import { requireModule } from "@/lib/core/context";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { RowAction } from "@/components/row-action";
import { SurveyFields } from "@/components/survey-fields";
import { Badge, btn, Card, Field, input, PageHeader } from "@/components/ui";
import { dateTime } from "@/lib/ui/format";
import { allowsPublicLink, QUESTION_KINDS, QUESTION_KIND_LABEL, SCALE_LABELS, SURVEY_KINDS, SURVEY_STATUS, MIN_ANONYMOUS_RESPONSES, surveyResults } from "@/lib/apps/surveys";
import { answer, copySurvey, newQuestion, removeQuestion, reorderQuestion, saveSurvey } from "../actions";

export default async function SurveyDetail({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ tab?: string }> }) {
  const ctx = await requireModule("surveys");
  const { id } = await params;
  const { tab: rawTab } = await searchParams;
  const exists = await ctx.db.survey.findUnique({ where: { id }, select: { id: true } });
  if (!exists) notFound();
  const canRead = ctx.can("surveys.read");
  const canWrite = ctx.can("surveys.write");
  const r = await surveyResults(ctx, id);
  const s = r.survey;
  const tab = !canRead ? "answer" : rawTab === "results" || rawTab === "answer" ? rawTab : canWrite ? "edit" : "answer";
  const already = await ctx.db.surveyParticipation.findFirst({ where: { surveyId: id, userId: ctx.user.id }, select: { id: true } });
  const locked = (await ctx.db.surveyResponse.count({ where: { surveyId: id } })) > 0;
  const tabs = [...(canWrite ? [["edit", "Diseño"]] : []), ...(canRead ? [["results", `Resultados (${r.total})`]] : []), ["answer", "Responder"]] as [string, string][];

  return (
    <>
      <PageHeader
        title={s.title}
        subtitle={s.description}
        crumbs={[{ label: "Encuestas", href: "/surveys" }, { label: s.title }]}
        actions={<><Badge tone={s.status === "open" ? "emerald" : "slate"}>{SURVEY_STATUS[s.status]}</Badge><Badge>{SURVEY_KINDS[s.kind] ?? s.kind}</Badge>{s.anonymous && <Badge tone="violet">Anónima</Badge>}</>}
      />
      <div className="mb-4 flex gap-2">{tabs.map(([k, label]) => <Link key={k} href={`/surveys/${id}?tab=${k}`} className={k === tab ? btn.primary : btn.secondary}>{label}</Link>)}</div>

      {tab === "edit" && (
        <div className="grid gap-6 lg:grid-cols-3">
          <div className="space-y-6 lg:col-span-2">
            <Card title={`Preguntas (${s.questions.length})`} padded={false}>
              {s.questions.length === 0 ? <p className="px-4 py-10 text-center text-sm text-slate-400">Agrega la primera pregunta.</p> : (
                <ol className="divide-y divide-slate-100">
                  {s.questions.map((q, i) => (
                    <li key={q.id} className="flex items-start justify-between gap-3 px-4 py-3">
                      <div>
                        <p className="font-medium">{i + 1}. {q.label}{q.required && <span className="text-rose-500"> *</span>}</p>
                        <p className="text-xs text-slate-500">{QUESTION_KIND_LABEL[q.kind]}{Array.isArray(q.options) && (q.options as string[]).length ? ` · ${(q.options as string[]).join(" / ")}` : ""}</p>
                      </div>
                      {!locked && <div className="flex shrink-0 gap-1">
                        {i > 0 && <RowAction action={reorderQuestion} fields={{ id: q.id, dir: "up" }} label="↑" />}
                        {i < s.questions.length - 1 && <RowAction action={reorderQuestion} fields={{ id: q.id, dir: "down" }} label="↓" />}
                        <RowAction action={removeQuestion} fields={{ id: q.id }} label="Eliminar" tone="danger" />
                      </div>}
                    </li>
                  ))}
                </ol>
              )}
            </Card>
            {locked ? (
              <Card title="Preguntas cerradas">
                <p className="mb-3 text-sm text-slate-600">Ya hay respuestas, por eso las preguntas no se cambian. Para repetirla o corregirla, crea una copia.</p>
                <ActionForm action={copySurvey}><input type="hidden" name="id" value={s.id} /><SubmitButton className={btn.secondary} pendingText="Copiando…">Crear una copia</SubmitButton></ActionForm>
              </Card>
            ) : <Card title="Agregar pregunta">
              <ActionForm action={newQuestion} className="space-y-3">
                <input type="hidden" name="surveyId" value={s.id} />
                <Field label="Pregunta *"><input name="label" required className={input} /></Field>
                <div className="grid gap-3 sm:grid-cols-2">
                  <Field label="Tipo"><select name="kind" className={input}>{QUESTION_KINDS.map((k) => <option key={k.id} value={k.id}>{k.label}</option>)}</select></Field>
                  <label className="flex items-end gap-2 pb-2 text-sm"><input type="checkbox" name="required" defaultChecked /> Obligatoria</label>
                </div>
                <Field label="Opciones (una por línea)" hint="Solo para opción única o múltiple"><textarea name="options" rows={3} className={input} /></Field>
                <SubmitButton className={btn.secondary}>Agregar</SubmitButton>
              </ActionForm>
            </Card>}
          </div>
          <div className="space-y-6">
            <Card title="Configuración">
              <ActionForm action={saveSurvey} className="space-y-3">
                <input type="hidden" name="id" value={s.id} />
                <Field label="Título"><input name="title" required defaultValue={s.title} className={input} /></Field>
                <Field label="Descripción"><textarea name="description" rows={3} defaultValue={s.description} className={input} /></Field>
                <Field label="Estado"><select name="status" defaultValue={s.status} className={input}>{Object.entries(SURVEY_STATUS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></Field>
                {s.kind !== "appraisal" && <label className="flex items-center gap-2 text-sm"><input type="checkbox" name="anonymous" defaultChecked={s.anonymous} /> Anónima (no guarda quién responde)</label>}
                {allowsPublicLink(s.kind) && <label className="flex items-center gap-2 text-sm"><input type="checkbox" name="publicLink" defaultChecked={s.publicLink} /> Se puede responder con enlace público</label>}
                <SubmitButton className={btn.primary}>Guardar</SubmitButton>
              </ActionForm>
              {s.kind === "appraisal" && <p className="mt-3 text-xs text-slate-500">Es una plantilla de evaluación: se usa desde Evaluaciones, no necesita estar abierta.</p>}
            </Card>
            {s.publicLink && allowsPublicLink(s.kind) && (
              <Card title="Enlace público">
                <Link href={`/f/s/${s.publicToken}`} target="_blank" className="break-all text-sm text-[var(--ork-violet)] hover:underline">/f/s/{s.publicToken}</Link>
                <p className="mt-2 text-xs text-slate-500">Compártelo por correo o WhatsApp. Solo recibe respuestas mientras la encuesta esté abierta.</p>
              </Card>
            )}
          </div>
        </div>
      )}

      {tab === "results" && (
        <div className="space-y-4">
          {r.total === 0 && <p className="rounded-2xl border border-dashed border-slate-300 bg-white px-6 py-10 text-center text-sm text-slate-500">Aún no hay respuestas.</p>}
          {r.hidden && <p className="rounded-2xl border border-dashed border-slate-300 bg-white px-6 py-10 text-center text-sm text-slate-500">Encuesta anónima: los resultados se muestran desde {MIN_ANONYMOUS_RESPONSES} respuestas, para que no se pueda saber quién respondió qué.</p>}
          {r.total > 0 && r.questions.map((q, i) => (
            <Card key={q.id} title={`${i + 1}. ${q.label}`}>
              {q.kind === "scale" && q.dist && (
                <div>
                  <p className="mb-3 text-2xl font-semibold">{q.avg?.toFixed(2) ?? "—"} <span className="text-sm font-normal text-slate-500">/ 5 · {q.count} respuesta(s)</span></p>
                  {q.dist.map((n, k) => (
                    <div key={k} className="mb-1 flex items-center gap-2 text-xs">
                      <span className="w-24 text-slate-500">{k + 1} · {SCALE_LABELS[k + 1]}</span>
                      <div className="h-2 flex-1 overflow-hidden rounded-full bg-slate-100"><div className="h-full rounded-full bg-[var(--ork-violet)]" style={{ width: `${q.count ? (n / q.count) * 100 : 0}%` }} /></div>
                      <span className="w-8 text-right">{n}</span>
                    </div>
                  ))}
                </div>
              )}
              {q.counts && q.counts.map((c) => (
                <div key={c.option} className="mb-1 flex items-center gap-2 text-sm">
                  <span className="w-48 truncate">{c.option}</span>
                  <div className="h-2 flex-1 overflow-hidden rounded-full bg-slate-100"><div className="h-full rounded-full bg-[var(--ork-violet)]" style={{ width: `${q.count ? (c.n / q.count) * 100 : 0}%` }} /></div>
                  <span className="w-8 text-right text-xs">{c.n}</span>
                </div>
              ))}
              {q.texts && (q.texts.length ? <ul className="max-h-72 space-y-2 overflow-y-auto text-sm">{q.texts.map((t, k) => <li key={k} className="rounded-lg bg-slate-50 px-3 py-2">{t}</li>)}</ul> : <p className="text-sm text-slate-400">Sin respuestas</p>)}
            </Card>
          ))}
          {r.total > 0 && !s.anonymous && (
            <Card title="Quién respondió">
              <ul className="text-sm text-slate-600">{r.responses.slice(0, 200).map((x) => <li key={x.id}>{x.respondentName || "Sin nombre"} · {dateTime(x.submittedAt)}</li>)}</ul>
            </Card>
          )}
        </div>
      )}

      {tab === "answer" && (
        <Card className="max-w-3xl">
          {s.kind === "appraisal" ? <p className="text-sm text-slate-500">Las plantillas de evaluación se responden desde cada evaluación.</p>
            : s.status !== "open" ? <p className="text-sm text-slate-500">La encuesta no está abierta.</p>
              : already ? <p className="text-sm text-emerald-700">Ya respondiste esta encuesta. ¡Gracias!</p>
                : (
                  <ActionForm action={answer} className="space-y-6">
                    <input type="hidden" name="surveyId" value={s.id} />
                    {s.anonymous && <p className="rounded-lg bg-violet-50 px-3 py-2 text-sm text-violet-800">Esta encuesta es anónima: no se guarda quién responde.</p>}
                    <SurveyFields questions={s.questions} inputClass={input} />
                    <SubmitButton className={btn.primary}>Enviar respuestas</SubmitButton>
                  </ActionForm>
                )}
        </Card>
      )}
    </>
  );
}
