import Link from "@/components/plink";
import { requireModule } from "@/lib/core/context";
import { orgUsers } from "@/lib/core/members";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { Badge, btn, Card, Field, input, PageHeader, Table, td } from "@/components/ui";
import { STANDARDS } from "@/lib/apps/quality/systems";
import { standardsOf } from "@/lib/apps/quality/audits";
import { STANDARD_SHORT } from "@/lib/apps/quality/audit-clauses";
import { qualityPeople, qualityStandards } from "../../_ui/data";
import { saveAuditorAction, toggleAuditorAction } from "../actions";

export const metadata = { title: "Auditores internos" };

type AuditorRow = Awaited<ReturnType<typeof loadAuditors>>[number];
const loadAuditors = (db: Awaited<ReturnType<typeof requireModule>>["db"]) => db.qualityAuditor.findMany({ orderBy: [{ active: "desc" }, { name: "asc" }] });
const ids = (v: unknown) => (Array.isArray(v) ? (v as string[]) : []);

/** Auditores internos y externos con su competencia (ISO 19011 7) y los procesos que no pueden auditar (independencia). */
export default async function AuditorsPage() {
  const ctx = await requireModule("quality", "quality.read");
  const canWrite = ctx.can("quality.write");
  const enabled = qualityStandards(ctx);
  const [auditors, processes, users, { active: employees }, evals, audits] = await Promise.all([
    loadAuditors(ctx.db),
    ctx.db.qualityProcess.findMany({ where: { active: true }, orderBy: [{ position: "asc" }, { code: "asc" }], select: { id: true, code: true, name: true } }),
    orgUsers(ctx), qualityPeople(ctx),
    ctx.db.qualityAuditEvaluation.groupBy({ by: ["auditorId"], _avg: { rating: true }, _count: { _all: true } }),
    ctx.db.qualityAudit.findMany({ where: { status: { not: "canceled" } }, select: { leadAuditorId: true, teamIds: true } }),
  ]);
  const proc = new Map(processes.map((p) => [p.id, p.code]));
  const evalOf = new Map(evals.map((e) => [e.auditorId, e]));
  const auditsOf = (id: string) => audits.filter((a) => a.leadAuditorId === id || ids(a.teamIds).includes(id)).length;

  const form = (a?: AuditorRow) => (
    <ActionForm action={saveAuditorAction} className="grid gap-3 sm:grid-cols-2">
      {a && <input type="hidden" name="id" value={a.id} />}
      <Field label="Nombre *"><input name="name" required maxLength={120} defaultValue={a?.name ?? ""} className={input} /></Field>
      <Field label="Tipo">
        <select name="kind" defaultValue={a?.kind ?? "internal"} className={input}><option value="internal">Interno (de la empresa)</option><option value="external">Externo (contratado)</option></select>
      </Field>
      <Field label="Usuario de la app" hint="Con usuario, puede ejecutar las auditorías que le asignen aunque no tenga permisos de Calidad">
        <select name="userId" defaultValue={a?.userId ?? ""} className={input}><option value="">— Sin usuario —</option>{users.map((u) => <option key={u.id} value={u.id}>{u.name} · {u.email}</option>)}</select>
      </Field>
      <Field label="Trabajador">
        <select name="employeeId" defaultValue={a?.employeeId ?? ""} className={input}><option value="">—</option>{employees.map((e) => <option key={e.id} value={e.id}>{e.name}{e.position ? ` · ${e.position}` : ""}</option>)}</select>
      </Field>
      <Field label="Correo"><input name="email" type="email" maxLength={200} defaultValue={a?.email ?? ""} className={input} /></Field>
      <Field label="Empresa (si es externo)"><input name="company" maxLength={200} defaultValue={a?.company ?? ""} className={input} /></Field>
      <Field label="Formación y experiencia" hint="Cursos de auditor, certificaciones, años de experiencia, auditorías hechas" className="sm:col-span-2">
        <textarea name="competence" rows={2} maxLength={4000} defaultValue={a?.competence ?? ""} className={input} />
      </Field>
      <fieldset>
        <legend className="mb-1 text-xs font-medium text-slate-600">Normas que puede auditar *</legend>
        <div className="space-y-1 text-sm">
          {STANDARDS.filter((s) => enabled.includes(s.key) || (a && standardsOf(a.standards).includes(s.key))).map((s) => (
            <label key={s.key} className="flex items-center gap-2"><input type="checkbox" name="standard" value={s.key} defaultChecked={a ? standardsOf(a.standards).includes(s.key) : s.key === "iso9001"} className="accent-[var(--ork-violet)]" />{s.short}</label>
          ))}
        </div>
      </fieldset>
      <fieldset>
        <legend className="mb-1 text-xs font-medium text-slate-600">Procesos donde trabaja (no puede auditarlos)</legend>
        <div className="max-h-40 space-y-1 overflow-y-auto text-sm">
          {processes.map((p) => <label key={p.id} className="flex items-center gap-2"><input type="checkbox" name="ownProcessId" value={p.id} defaultChecked={a ? ids(a.ownProcessIds).includes(p.id) : false} className="accent-[var(--ork-violet)]" />{p.code} · {p.name}</label>)}
          {processes.length === 0 && <p className="text-xs text-slate-400">Aún no hay procesos.</p>}
        </div>
      </fieldset>
      <div className="sm:col-span-2"><SubmitButton className={btn.primary}>{a ? "Guardar cambios" : "Registrar auditor"}</SubmitButton></div>
    </ActionForm>
  );

  return (
    <>
      <PageHeader title="Auditores" crumbs={[{ label: "Auditorías", href: "/quality/auditorias" }, { label: "Auditores" }]}
        subtitle="Quiénes pueden auditar, qué normas conocen y qué procesos no pueden auditar porque trabajan en ellos (la auditoría debe ser imparcial)." />
      <div className="grid gap-6 lg:grid-cols-3">
        <div className="space-y-6 lg:col-span-2">
          <Card padded={false}>
            <Table head={["Auditor", "Normas", "No puede auditar", "Auditorías", "Evaluación", ""]} empty={auditors.length === 0 ? "Registra el primer auditor." : undefined}>
              {auditors.map((a) => {
                const e = evalOf.get(a.id);
                return (
                  <tr key={a.id} className={a.active ? "" : "opacity-60"}>
                    <td className={td}>
                      <p className="font-medium">{a.name}</p>
                      <p className="text-xs text-slate-500">{a.kind === "external" ? `Externo${a.company ? ` · ${a.company}` : ""}` : "Interno"}{a.userId ? " · con usuario" : ""}{a.active ? "" : " · desactivado"}</p>
                      {a.competence && <p className="mt-1 line-clamp-2 text-xs text-slate-500">{a.competence}</p>}
                    </td>
                    <td className={`${td} text-xs`}>{standardsOf(a.standards).map((s) => STANDARD_SHORT[s]).join(" · ")}</td>
                    <td className={`${td} text-xs`}>{ids(a.ownProcessIds).map((p) => proc.get(p)).filter(Boolean).join(", ") || "—"}</td>
                    <td className={td}>{auditsOf(a.id)}</td>
                    <td className={td}>{e?._avg.rating != null ? <Badge tone={e._avg.rating >= 4 ? "emerald" : e._avg.rating >= 3 ? "amber" : "rose"}>{e._avg.rating.toLocaleString("es-CO", { maximumFractionDigits: 1 })} / 5 · {e._count._all}</Badge> : <span className="text-xs text-slate-400">Sin evaluar</span>}</td>
                    <td className={`${td} text-right`}>
                      {canWrite && (
                        <div className="flex flex-col items-end gap-1">
                          <details className="text-left">
                            <summary className={`${btn.small} cursor-pointer`}>Editar</summary>
                            <div className="mt-3 w-[min(36rem,80vw)] rounded-lg border border-slate-200 bg-white p-4 shadow-lg">{form(a)}</div>
                          </details>
                          <ActionForm action={toggleAuditorAction}>
                            <input type="hidden" name="id" value={a.id} /><input type="hidden" name="active" value={a.active ? "0" : "1"} />
                            <SubmitButton className="text-xs text-slate-500 hover:underline" pendingText="…">{a.active ? "Desactivar" : "Activar"}</SubmitButton>
                          </ActionForm>
                        </div>
                      )}
                    </td>
                  </tr>
                );
              })}
            </Table>
          </Card>
        </div>
        <div className="space-y-6">
          {canWrite && <Card title="Nuevo auditor">{form()}</Card>}
          <Card title="Reglas">
            <ul className="list-disc space-y-1.5 pl-5 text-sm text-slate-600">
              <li>Nadie audita un proceso en el que trabaja o del que es responsable (se revisa también el responsable escrito en el <Link href="/quality/processes" className="text-[var(--ork-violet)] hover:underline">proceso</Link>).</li>
              <li>Entre el líder y su equipo deben conocer todas las normas de la auditoría.</li>
              <li>Después de cada auditoría, Calidad califica a cada auditor de 1 a 5.</li>
            </ul>
          </Card>
        </div>
      </div>
    </>
  );
}
