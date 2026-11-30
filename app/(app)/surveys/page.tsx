import Link from "@/components/plink";
import { requireModule } from "@/lib/core/context";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { Badge, btn, Card, Field, input, PageHeader, Table, td } from "@/components/ui";
import { date } from "@/lib/ui/format";
import { SURVEY_KINDS, SURVEY_STATUS, TEMPLATES } from "@/lib/apps/surveys";
import { newSurvey } from "./actions";

export const metadata = { title: "Encuestas" };
const TONE: Record<string, string> = { draft: "slate", open: "emerald", closed: "amber" };

export default async function Surveys() {
  const ctx = await requireModule("surveys", "surveys.read");
  const [surveys, mine] = await Promise.all([
    ctx.db.survey.findMany({ include: { _count: { select: { questions: true, responses: true } } }, orderBy: { createdAt: "desc" } }),
    ctx.db.surveyResponse.findMany({ where: { respondentUserId: ctx.user.id, appraisalId: null }, select: { surveyId: true } }),
  ]);
  const answered = new Set(mine.map((r) => r.surveyId));
  const pending = surveys.filter((x) => x.status === "open" && x.kind !== "appraisal" && x.kind !== "customer" && !answered.has(x.id));

  return (
    <>
      <PageHeader title="Encuestas" subtitle="Clima laboral, retroalimentación 360, satisfacción de clientes y plantillas de evaluación." />
      {pending.length > 0 && (
        <Card title="Pendientes por responder" className="mb-6">
          <ul className="space-y-2">{pending.map((x) => <li key={x.id}><Link href={`/surveys/${x.id}?tab=answer`} className="flex justify-between rounded-lg px-2 py-1.5 hover:bg-slate-50"><span>{x.title}</span><span className={btn.small}>Responder</span></Link></li>)}</ul>
        </Card>
      )}
      <div className="grid gap-6 lg:grid-cols-3">
        <Card title={`${surveys.length} encuesta(s)`} padded={false} className="lg:col-span-2">
          <Table head={["Encuesta", "Tipo", "Preguntas", "Respuestas", "Estado", "Creada"]} right={[2, 3]} empty={surveys.length === 0}>
            {surveys.map((x) => (
              <tr key={x.id}>
                <td className={td}><Link href={`/surveys/${x.id}`} className="font-medium text-[var(--ork-violet)] hover:underline">{x.title}</Link>{x.anonymous && <span className="ml-2 text-xs text-slate-400">anónima</span>}</td>
                <td className={`${td} text-xs`}>{SURVEY_KINDS[x.kind] ?? x.kind}</td>
                <td className={`${td} text-right`}>{x._count.questions}</td>
                <td className={`${td} text-right`}><Link href={`/surveys/${x.id}?tab=results`} className="hover:underline">{x._count.responses}</Link></td>
                <td className={td}>{x.kind === "appraisal" ? <Badge tone="violet">Plantilla</Badge> : <Badge tone={TONE[x.status]}>{SURVEY_STATUS[x.status]}</Badge>}</td>
                <td className={`${td} whitespace-nowrap text-xs`}>{date(x.createdAt)}</td>
              </tr>
            ))}
          </Table>
        </Card>
        {ctx.can("surveys.write") && (
          <Card title="Nueva encuesta">
            <ActionForm action={newSurvey} className="space-y-3">
              <Field label="Partir de">
                <select name="template" className={input} defaultValue="">
                  <option value="">En blanco</option>
                  {Object.entries(TEMPLATES).map(([k, t]) => <option key={k} value={k}>{t.title}</option>)}
                </select>
              </Field>
              <Field label="Título" hint="Vacío: el de la plantilla"><input name="title" className={input} /></Field>
              <Field label="Tipo (en blanco)"><select name="kind" className={input} defaultValue="general">{Object.entries(SURVEY_KINDS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></Field>
              <SubmitButton className={btn.primary}>Crear</SubmitButton>
            </ActionForm>
          </Card>
        )}
      </div>
    </>
  );
}
