import Link from "@/components/plink";
import { requireModule } from "@/lib/core/context";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { Badge, btn, Card, PageHeader, Table, td } from "@/components/ui";
import { date } from "@/lib/ui/format";
import { APPRAISAL_STATUS, GOAL_STATUS, RATINGS } from "@/lib/apps/appraisals";
import { goalProgress } from "../actions";

export const metadata = { title: "Mis evaluaciones" };

/** Portal: mis evaluaciones, las que debo hacer como evaluador y mis objetivos. */
export default async function MyAppraisals() {
  const ctx = await requireModule("appraisals");
  const me = await ctx.db.employee.findFirst({ where: { userId: ctx.user.id }, select: { id: true } });
  const [mine, toReview, goals] = await Promise.all([
    me ? ctx.db.appraisal.findMany({ where: { employeeId: me.id, status: { not: "cancelled" } }, orderBy: { deadline: "desc" } }) : [],
    ctx.db.appraisal.findMany({ where: { managerUserId: ctx.user.id, status: { in: ["pending", "in_progress"] } }, orderBy: { deadline: "asc" } }),
    me ? ctx.db.appraisalGoal.findMany({ where: { employeeId: me.id, status: { not: "cancelled" } }, orderBy: { createdAt: "desc" } }) : [],
  ]);
  const names = new Map((await ctx.db.employee.findMany({ where: { id: { in: toReview.map((a) => a.employeeId) } }, select: { id: true, name: true } })).map((e) => [e.id, e.name]));

  return (
    <>
      <PageHeader title="Mis evaluaciones" subtitle="Tu autoevaluación, los resultados y tus objetivos. Si evalúas a otras personas, aparecen abajo." />
      <div className="grid gap-6 lg:grid-cols-2">
        <Card title="Mis evaluaciones" padded={false}>
          <Table head={["Periodo", "Fecha límite", "Mi parte", "Resultado", "Estado"]} empty={mine.length === 0}>
            {mine.map((a) => (
              <tr key={a.id}>
                <td className={td}><Link href={`/appraisals/me/${a.id}`} className="font-medium text-[var(--ork-violet)] hover:underline">{a.periodLabel || "Evaluación"}</Link></td>
                <td className={`${td} text-xs`}>{date(a.deadline)}</td>
                <td className={td}>{a.selfDoneAt ? "✓ Enviada" : a.status === "done" ? "—" : <span className="text-amber-700">Pendiente</span>}</td>
                <td className={`${td} text-xs`}>{a.finalRating ? RATINGS[a.finalRating] : "—"}</td>
                <td className={td}><Badge tone={APPRAISAL_STATUS[a.status].tone}>{APPRAISAL_STATUS[a.status].label}</Badge></td>
              </tr>
            ))}
          </Table>
          {!me && <p className="px-4 py-3 text-xs text-slate-400">Tu usuario no está vinculado a un colaborador en Talento humano.</p>}
        </Card>
        <Card title="Por evaluar" padded={false}>
          <Table head={["Colaborador", "Periodo", "Fecha límite", "Autoevaluación"]} empty={toReview.length === 0}>
            {toReview.map((a) => (
              <tr key={a.id}>
                <td className={td}><Link href={`/appraisals/me/${a.id}`} className="font-medium text-[var(--ork-violet)] hover:underline">{names.get(a.employeeId) ?? "—"}</Link></td>
                <td className={`${td} text-xs`}>{a.periodLabel || "—"}</td>
                <td className={`${td} text-xs`}>{date(a.deadline)}</td>
                <td className={td}>{a.selfDoneAt ? "✓" : "Pendiente"}</td>
              </tr>
            ))}
          </Table>
        </Card>
        <Card title="Mis objetivos" padded={false} className="lg:col-span-2">
          <Table head={["Objetivo", "Fecha", "Avance", "Estado"]} empty={goals.length === 0}>
            {goals.map((g) => (
              <tr key={g.id}>
                <td className={td}><span className="font-medium">{g.title}</span>{g.description && <p className="text-xs text-slate-500">{g.description}</p>}</td>
                <td className={`${td} text-xs`}>{g.deadline ? date(g.deadline) : "—"}</td>
                <td className={td}>
                  <div className="flex items-center gap-2"><div className="h-1.5 w-24 overflow-hidden rounded-full bg-slate-100"><div className="h-full bg-[var(--ork-violet)]" style={{ width: `${g.progress}%` }} /></div><span className="text-xs">{g.progress}%</span></div>
                  {g.status === "active" && (
                    <ActionForm action={goalProgress} className="mt-1 flex items-center gap-1">
                      <input type="hidden" name="id" value={g.id} />
                      <input type="number" name="progress" min={0} max={100} defaultValue={g.progress} aria-label={`Avance de ${g.title} en %`} className="w-16 rounded border border-slate-300 px-1 py-0.5 text-right text-xs" />
                      <SubmitButton className={btn.small} pendingText="…">Actualizar</SubmitButton>
                    </ActionForm>
                  )}
                </td>
                <td className={`${td} text-xs`}>{g.status === "active" && g.progress === 100 ? "Al 100 %: tu jefe lo confirma" : GOAL_STATUS[g.status]}</td>
              </tr>
            ))}
          </Table>
        </Card>
      </div>
    </>
  );
}
