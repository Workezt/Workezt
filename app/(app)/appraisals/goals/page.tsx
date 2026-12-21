import { requireModule } from "@/lib/core/context";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { RowAction } from "@/components/row-action";
import { btn, Card, Field, input, PageHeader, Table, td } from "@/components/ui";
import { date } from "@/lib/ui/format";
import { GOAL_STATUS } from "@/lib/apps/appraisals";
import { goalProgress, newGoal } from "../actions";

export const metadata = { title: "Objetivos · Evaluaciones" };

export default async function Goals({ searchParams }: { searchParams: Promise<{ status?: string; employee?: string }> }) {
  const ctx = await requireModule("appraisals", "appraisals.read");
  const sp = await searchParams;
  const [goals, employees] = await Promise.all([
    ctx.db.appraisalGoal.findMany({ where: { status: sp.status || "active", ...(sp.employee ? { employeeId: sp.employee } : {}) }, orderBy: [{ deadline: "asc" }], take: 500 }),
    ctx.db.employee.findMany({ where: { status: { not: "TERMINATED" } }, orderBy: { name: "asc" }, select: { id: true, name: true } }),
  ]);
  const name = new Map(employees.map((e) => [e.id, e.name]));
  const canWrite = ctx.can("appraisals.write");
  // Los objetivos propios se reportan, no se cierran: eso lo hace el jefe o Talento humano
  const me = await ctx.db.employee.findFirst({ where: { userId: ctx.user.id }, select: { id: true } });
  const now = new Date();

  return (
    <>
      <PageHeader title="Objetivos" subtitle="Metas por colaborador con su avance." crumbs={[{ label: "Evaluaciones", href: "/appraisals" }, { label: "Objetivos" }]} />
      <form method="get" className="mb-4 flex gap-2">
        <select name="status" defaultValue={sp.status ?? "active"} className={`${input} max-w-40`}>{Object.entries(GOAL_STATUS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select>
        <select name="employee" defaultValue={sp.employee ?? ""} className={`${input} max-w-56`}><option value="">Todos</option>{employees.map((e) => <option key={e.id} value={e.id}>{e.name}</option>)}</select>
        <button className={btn.secondary}>Filtrar</button>
      </form>
      <div className="grid gap-6 lg:grid-cols-3">
        <Card title={`${goals.length} objetivo(s)`} padded={false} className="lg:col-span-2">
          <Table head={["Colaborador", "Objetivo", "Fecha", "Avance", ""]} empty={goals.length === 0}>
            {goals.map((g) => (
              <tr key={g.id}>
                <td className={td}>{name.get(g.employeeId) ?? "—"}</td>
                <td className={td}><span className="font-medium">{g.title}</span>{g.description && <p className="text-xs text-slate-500">{g.description}</p>}</td>
                <td className={`${td} whitespace-nowrap text-xs ${g.status === "active" && g.deadline && g.deadline < now ? "font-semibold text-rose-600" : ""}`}>{g.deadline ? date(g.deadline) : "—"}</td>
                <td className={td}>
                  {canWrite && g.status === "active" ? (
                    <ActionForm action={goalProgress} className="flex items-center gap-1">
                      <input type="hidden" name="id" value={g.id} />
                      <input type="number" name="progress" min={0} max={100} defaultValue={g.progress} className="w-16 rounded border border-slate-300 px-1 py-0.5 text-right text-xs" aria-label="Avance %" />
                      <SubmitButton className={btn.small} pendingText="…">%</SubmitButton>
                    </ActionForm>
                  ) : <span className="text-xs">{g.progress}%</span>}
                </td>
                <td className={`${td} whitespace-nowrap text-right`}>{canWrite && g.status === "active" && g.employeeId !== me?.id && <>
                  {g.progress === 100 && <RowAction action={goalProgress} fields={{ id: g.id, status: "done" }} label="Confirmar cumplido" />}
                  <RowAction action={goalProgress} fields={{ id: g.id, status: "cancelled" }} label="Cancelar" tone="danger" />
                </>}</td>
              </tr>
            ))}
          </Table>
        </Card>
        {canWrite && (
          <Card title="Nuevo objetivo">
            <ActionForm action={newGoal} className="space-y-3">
              <Field label="Colaborador *"><select name="employeeId" required defaultValue="" className={input}><option value="" disabled>Elige…</option>{employees.map((e) => <option key={e.id} value={e.id}>{e.name}</option>)}</select></Field>
              <Field label="Objetivo *"><input name="title" required className={input} /></Field>
              <Field label="Descripción / indicador"><textarea name="description" rows={2} className={input} /></Field>
              <Field label="Fecha"><input type="date" name="deadline" className={input} /></Field>
              <SubmitButton className={btn.primary}>Crear</SubmitButton>
            </ActionForm>
          </Card>
        )}
      </div>
    </>
  );
}
