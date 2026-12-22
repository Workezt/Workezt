import Link from "@/components/plink";
import { redirect } from "next/navigation";
import { requireModule } from "@/lib/core/context";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { Badge, btn, Card, Field, input, PageHeader, Stat, Table, td } from "@/components/ui";
import { coDate as date, coYear } from "@/lib/apps/sst/dates";
import { STANDARDS } from "@/lib/apps/quality/systems";
import {
  AUDIT_STATUS_LABEL, AUDIT_STATUS_TONE, MONTHS, myAudits, overdueAudits, programCompletion, riskHints, standardsOf,
} from "@/lib/apps/quality/audits";
import { STANDARD_SHORT } from "@/lib/apps/quality/audit-clauses";
import { qualityStandards } from "../_ui/data";
import { addAuditAction, saveProgramAction } from "./actions";

export const metadata = { title: "Auditorías internas" };

const LEVEL_TONE: Record<string, string> = { high: "rose", medium: "amber", low: "emerald" };
const LEVEL_LABEL: Record<string, string> = { high: "Riesgo alto", medium: "Riesgo medio", low: "Riesgo bajo" };

/** Programa anual de auditorías internas (ISO 9001 9.2 · ISO 19011 5): objetivos, normas y auditorías por proceso y mes. */
export default async function AuditProgramPage({ searchParams }: { searchParams: Promise<{ anio?: string }> }) {
  const ctx = await requireModule("quality");
  // Quien no es de Calidad solo ve las auditorías que le asignaron
  if (!ctx.can("quality.read")) {
    const mine = await myAudits(ctx);
    if (!mine.length) redirect("/forbidden?p=quality.read");
    return (
      <>
        <PageHeader title="Mis auditorías" subtitle="Auditorías internas en las que estás en el equipo auditor." />
        <Card padded={false}>
          <Table head={["Código", "Auditoría", "Fecha", "Estado"]}>
            {mine.map((a) => (
              <tr key={a.id}>
                <td className={`${td} font-mono text-xs`}>{a.code}</td>
                <td className={td}><Link href={`/quality/auditorias/${a.id}`} className="font-medium hover:text-[var(--ork-violet)]">{a.title}</Link></td>
                <td className={td}>{a.startDate ? date(a.startDate) : "—"}</td>
                <td className={td}><Badge tone={AUDIT_STATUS_TONE[a.status]}>{AUDIT_STATUS_LABEL[a.status]}</Badge></td>
              </tr>
            ))}
          </Table>
        </Card>
      </>
    );
  }

  const { anio } = await searchParams;
  const year = /^\d{4}$/.test(anio ?? "") ? Number(anio) : coYear();
  const enabled = qualityStandards(ctx);
  const canWrite = ctx.can("quality.write");
  const [program, processes, auditors, years, overdue, completion] = await Promise.all([
    ctx.db.qualityAuditProgram.findFirst({ where: { year } }),
    ctx.db.qualityProcess.findMany({ where: { active: true }, orderBy: [{ position: "asc" }, { code: "asc" }], select: { id: true, code: true, name: true } }),
    ctx.db.qualityAuditor.findMany({ select: { id: true, name: true, active: true } }),
    ctx.db.qualityAuditProgram.findMany({ select: { year: true }, orderBy: { year: "desc" } }),
    overdueAudits(ctx.db),
    programCompletion(ctx.db, year),
  ]);
  const audits = program ? await ctx.db.qualityAudit.findMany({ where: { programId: program.id }, orderBy: [{ plannedMonth: "asc" }, { code: "asc" }] }) : [];
  const [hints, findings] = await Promise.all([
    riskHints(ctx.db, processes.map((p) => p.id)),
    audits.length ? ctx.db.qualityAuditFinding.groupBy({ by: ["auditId", "kind"], where: { auditId: { in: audits.map((a) => a.id) } }, _count: { _all: true } }) : [],
  ]);
  const auditorName = new Map(auditors.map((a) => [a.id, a.name]));
  const late = new Map(overdue.map((o) => [o.id, o]));
  const count = (id: string, kind: string) => findings.find((f) => f.auditId === id && f.kind === kind)?._count._all ?? 0;
  const progStd = program ? standardsOf(program.standards) : enabled;
  const notCovered = processes.filter((p) => !audits.some((a) => a.processId === p.id && a.status !== "canceled"));
  const yearList = [...new Set([year, coYear(), coYear() + 1, ...years.map((y) => y.year)])].sort((a, b) => b - a);

  return (
    <>
      <PageHeader title={`Auditorías internas ${year}`}
        subtitle="Planea las auditorías del año, ejecútalas con la lista de verificación y convierte lo que no se cumple en problemas para resolver. Cumple ISO 9001 9.2 y la guía ISO 19011."
        actions={<>
          <Link href="/quality/auditorias/auditores" className={btn.secondary}>Auditores</Link>
          <span className="flex items-center gap-1 text-sm">
            {yearList.map((y) => <Link key={y} href={`/quality/auditorias?anio=${y}`} className={`rounded-full px-2.5 py-1 ${y === year ? "bg-[var(--ork-violet)] text-white" : "text-slate-600 hover:bg-slate-100"}`}>{y}</Link>)}
          </span>
        </>} />

      <div className="mb-6 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <Stat label="Auditorías planeadas" value={completion?.planned ?? 0} hint="Sin contar las canceladas" />
        <Stat label="Cerradas" value={completion ? `${completion.done} de ${completion.planned}` : "—"} hint={completion?.pct != null ? `${completion.pct.toLocaleString("es-CO")} % del programa` : "Aún no hay programa"} />
        <Stat label="Atrasadas" value={audits.filter((a) => late.has(a.id)).length} hint="Pasó la fecha sin empezar o sin cerrar" />
        <Stat label="Procesos sin auditoría este año" value={program ? notCovered.length : "—"} hint={!program ? "Aún no hay programa" : notCovered.slice(0, 3).map((p) => p.code).join(", ") || "Todos tienen auditoría"} />
      </div>

      <div className="grid gap-6 lg:grid-cols-3">
        <div className="space-y-6 lg:col-span-2">
          <Card title="Auditorías del año" padded={false}>
            <Table head={["Código", "Qué se audita", "Mes", "Auditor líder", "Hallazgos", "Estado"]} empty={audits.length === 0 ? (program ? "Agrega la primera auditoría del programa." : "Primero guarda el programa del año.") : undefined}>
              {audits.map((a) => {
                const o = late.get(a.id);
                return (
                  <tr key={a.id}>
                    <td className={`${td} font-mono text-xs`}>{a.code}</td>
                    <td className={td}>
                      <Link href={`/quality/auditorias/${a.id}`} className="font-medium hover:text-[var(--ork-violet)]">{a.title}</Link>
                      <p className="text-xs text-slate-500">{standardsOf(a.standards).map((x) => STANDARD_SHORT[x]).join(" · ")}{a.area && a.processId ? ` · ${a.area}` : ""}</p>
                      {a.processId && hints.get(a.processId) && <p className="mt-0.5"><Badge tone={LEVEL_TONE[hints.get(a.processId)!.level]}>{LEVEL_LABEL[hints.get(a.processId)!.level]}</Badge></p>}
                    </td>
                    <td className={td}>{a.startDate ? date(a.startDate) : MONTHS[a.plannedMonth - 1]}</td>
                    <td className={td}>{a.leadAuditorId ? auditorName.get(a.leadAuditorId) ?? "—" : <span className="text-slate-400">Sin asignar</span>}</td>
                    <td className={`${td} text-xs`}>{a.status === "planned" ? "—" : <>{count(a.id, "NC")} NC · {count(a.id, "OBS")} obs. · {count(a.id, "OM")} mejora</>}</td>
                    <td className={td}>
                      <Badge tone={AUDIT_STATUS_TONE[a.status]}>{AUDIT_STATUS_LABEL[a.status]}</Badge>
                      {o && <p className="mt-1 text-xs font-medium text-rose-600">Atrasada ({o.reason})</p>}
                    </td>
                  </tr>
                );
              })}
            </Table>
            {canWrite && program && (
              <ActionForm action={addAuditAction} className="grid gap-3 border-t border-slate-100 p-5 sm:grid-cols-4">
                <input type="hidden" name="programId" value={program.id} />
                <Field label="Proceso" className="sm:col-span-2">
                  <select name="processId" className={input} defaultValue="">
                    <option value="">— Por área, no por proceso —</option>
                    {processes.map((p) => <option key={p.id} value={p.id}>{p.code} · {p.name}{hints.get(p.id) ? ` (${LEVEL_LABEL[hints.get(p.id)!.level].toLowerCase()})` : ""}</option>)}
                  </select>
                </Field>
                <Field label="Área o sede (opcional)"><input name="area" maxLength={200} className={input} placeholder="Ej.: Bodega Funza" /></Field>
                <Field label="Mes planeado *">
                  <select name="plannedMonth" required className={input} defaultValue="">
                    <option value="" disabled>Elige</option>
                    {MONTHS.map((m, i) => <option key={m} value={i + 1}>{m}</option>)}
                  </select>
                </Field>
                <fieldset className="sm:col-span-3">
                  <legend className="mb-1 text-xs font-medium text-slate-600">Normas que se auditan</legend>
                  <div className="flex flex-wrap gap-3 text-sm">
                    {progStd.map((k) => <label key={k} className="flex items-center gap-1.5"><input type="checkbox" name="standard" value={k} defaultChecked={k === "iso9001"} className="accent-[var(--ork-violet)]" />{STANDARD_SHORT[k]}</label>)}
                  </div>
                </fieldset>
                <div className="flex items-end"><SubmitButton className={btn.secondary}>Agregar auditoría</SubmitButton></div>
              </ActionForm>
            )}
          </Card>

          {processes.length > 0 && (
            <Card title="¿Cada cuánto auditar cada proceso?">
              <p className="mb-3 text-sm text-slate-500">Sugerencia según el riesgo: problemas del proceso en el último año, los graves que siguen abiertos y las no conformidades de auditorías anteriores.</p>
              <ul className="grid gap-2 text-sm sm:grid-cols-2">
                {processes.map((p) => {
                  const h = hints.get(p.id);
                  const planned = audits.filter((a) => a.processId === p.id && a.status !== "canceled").length;
                  return (
                    <li key={p.id} className="rounded-lg border border-slate-100 px-3 py-2">
                      <p className="flex items-center justify-between gap-2"><span className="font-medium">{p.code} · {p.name}</span>{h && <Badge tone={LEVEL_TONE[h.level]}>{LEVEL_LABEL[h.level]}</Badge>}</p>
                      <p className="text-xs text-slate-500">{h?.hint} · {planned === 0 ? "sin auditoría en el programa" : `${planned} en el programa`}</p>
                    </li>
                  );
                })}
              </ul>
            </Card>
          )}
        </div>

        <div className="space-y-6">
          <Card title={`Programa ${year}`}>
            {canWrite ? (
              <ActionForm action={saveProgramAction} className="space-y-3">
                <input type="hidden" name="year" value={year} />
                <Field label="Objetivos del programa"><textarea name="objectives" rows={3} maxLength={2000} defaultValue={program?.objectives ?? ""} className={input} placeholder="Ej.: verificar que los procesos cumplen lo planeado y encontrar oportunidades de mejora" /></Field>
                <Field label="Alcance"><textarea name="scope" rows={2} maxLength={2000} defaultValue={program?.scope ?? ""} className={input} placeholder="Procesos, sedes y turnos que cubre" /></Field>
                <Field label="Criterios"><textarea name="criteria" rows={2} maxLength={2000} defaultValue={program?.criteria ?? ""} className={input} placeholder="Normas, procedimientos, requisitos legales y del cliente" /></Field>
                <Field label="Riesgos del programa y cómo se tratan"><textarea name="risks" rows={2} maxLength={2000} defaultValue={program?.risks ?? ""} className={input} placeholder="Ej.: pocos auditores formados → formar dos más en el primer trimestre" /></Field>
                <fieldset>
                  <legend className="mb-1 text-xs font-medium text-slate-600">Normas que cubre</legend>
                  <div className="space-y-1 text-sm">
                    {STANDARDS.filter((x) => enabled.includes(x.key)).map((x) => (
                      <label key={x.key} className="flex items-center gap-2">
                        <input type="checkbox" name="standard" value={x.key} defaultChecked={x.always || (program ? progStd.includes(x.key) : true)} disabled={x.always} className="accent-[var(--ork-violet)]" />{x.short}
                      </label>
                    ))}
                  </div>
                </fieldset>
                <SubmitButton className={btn.primary}>{program ? "Guardar programa" : "Crear programa"}</SubmitButton>
              </ActionForm>
            ) : program ? (
              <dl className="space-y-2 text-sm">
                <div><dt className="text-xs text-slate-500">Objetivos</dt><dd className="whitespace-pre-wrap">{program.objectives ?? "—"}</dd></div>
                <div><dt className="text-xs text-slate-500">Alcance</dt><dd className="whitespace-pre-wrap">{program.scope ?? "—"}</dd></div>
                <div><dt className="text-xs text-slate-500">Criterios</dt><dd className="whitespace-pre-wrap">{program.criteria ?? "—"}</dd></div>
                <div><dt className="text-xs text-slate-500">Normas</dt><dd>{progStd.map((x) => STANDARD_SHORT[x]).join(" · ")}</dd></div>
              </dl>
            ) : <p className="text-sm text-slate-500">No hay programa para {year}.</p>}
          </Card>
          <Card title="Cómo funciona">
            <ol className="list-decimal space-y-1.5 pl-5 text-sm text-slate-600">
              <li>Registra a los <Link href="/quality/auditorias/auditores" className="text-[var(--ork-violet)] hover:underline">auditores</Link> y las normas que conocen.</li>
              <li>Agrega al programa una auditoría por proceso, con su mes.</li>
              <li>En cada auditoría arma el plan: fechas, equipo y numerales. La lista de preguntas se crea sola.</li>
              <li>El equipo auditor califica cada pregunta con su evidencia.</li>
              <li>Al cerrar, cada no conformidad queda como problema en Calidad para buscar la causa y resolverla.</li>
            </ol>
            <p className="mt-3 text-xs text-slate-400">Los formatos de auditoría (programa, plan, lista, informe y evaluación) siguen disponibles en Formatos para quien ya los usa.</p>
          </Card>
        </div>
      </div>
    </>
  );
}
