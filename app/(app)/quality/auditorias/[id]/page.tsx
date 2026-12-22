import Link from "@/components/plink";
import { notFound, redirect } from "next/navigation";
import { requireModule } from "@/lib/core/context";
import { orgPeople, orgUsers } from "@/lib/core/members";
import { fileUrl } from "@/lib/core/files";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { Badge, btn, Card, Field, input, PageHeader } from "@/components/ui";
import { SignatureInputs, SignaturesView } from "@/components/forms/fields";
import { coDate as date, coDateTime, coDay } from "@/lib/apps/sst/dates";
import type { Signature } from "@/lib/forms/types";
import {
  AUDIT_ENTITY, AUDIT_RESULTS, AUDIT_SIGN_DEF, AUDIT_STATUS_LABEL, AUDIT_STATUS_TONE, auditAccess, closeBlockers, MONTHS, NC_SEVERITY,
  RESULT_LABEL, RESULT_TONE, standardsOf,
} from "@/lib/apps/quality/audits";
import { clausesOf, STANDARD_SHORT } from "@/lib/apps/quality/audit-clauses";
import {
  cancelAuditAction, closeAuditAction, evaluateAuditorAction, findingAction, itemAction, recordResultAction, saveReportAction, savePlanAction, signAuditAction,
} from "../actions";

export const metadata = { title: "Auditoría interna" };

const ids = (v: unknown) => (Array.isArray(v) ? (v as string[]) : []);
/** Valor para <input type="datetime-local"> en hora de Colombia. */
const local = (d: Date | null) => (d ? `${coDay(d)}T${d.toLocaleTimeString("en-GB", { timeZone: "America/Bogota", hour: "2-digit", minute: "2-digit" })}` : "");
const day = (d: Date | null) => (d ? d.toISOString().slice(0, 10) : "");
const KIND_TONE: Record<string, string> = { NC: "rose", OBS: "amber", OM: "cyan" };

export default async function AuditDetail({ params }: { params: Promise<{ id: string }> }) {
  const ctx = await requireModule("quality");
  const { id } = await params;
  const a = await ctx.db.qualityAudit.findFirst({ where: { id } });
  if (!a) notFound();
  const acc = await auditAccess(ctx, a);
  if (!acc.read) redirect("/forbidden?p=quality.read");
  const [program, proc, auditors, items, findings, evals, users, people, history] = await Promise.all([
    ctx.db.qualityAuditProgram.findFirst({ where: { id: a.programId }, select: { year: true } }),
    a.processId ? ctx.db.qualityProcess.findFirst({ where: { id: a.processId }, select: { code: true, name: true, owner: true } }) : null,
    ctx.db.qualityAuditor.findMany({ orderBy: { name: "asc" } }),
    ctx.db.qualityAuditItem.findMany({ where: { auditId: a.id }, orderBy: { position: "asc" } }),
    ctx.db.qualityAuditFinding.findMany({ where: { auditId: a.id }, orderBy: { createdAt: "asc" } }),
    ctx.db.qualityAuditEvaluation.findMany({ where: { auditId: a.id } }),
    orgUsers(ctx), orgPeople(ctx),
    ctx.db.activity.findMany({ where: { entityType: AUDIT_ENTITY, entityId: a.id }, orderBy: { createdAt: "desc" }, take: 30 }),
  ]);
  const ncs = await ctx.db.nonconformity.findMany({ where: { id: { in: findings.map((f) => f.nonconformityId).filter((x): x is string => !!x && !x.startsWith("claim:")) } }, select: { id: true, code: true, status: true } });
  const files = await ctx.db.fileObject.findMany({ where: { id: { in: items.flatMap((i) => ids(i.fileIds)) } }, select: { id: true, name: true } });
  const fileName = new Map(files.map((f) => [f.id, f.name]));
  const ncOf = new Map(ncs.map((n) => [n.id, n]));
  const name = new Map(people.map((p) => [p.id, p.name]));
  const auditorName = new Map(auditors.map((x) => [x.id, x.name]));
  const std = standardsOf(a.standards);
  const open = a.status !== "closed" && a.status !== "canceled";
  const team = [a.leadAuditorId, ...ids(a.teamIds)].filter((x): x is string => !!x);
  const sigs = (Array.isArray(a.signatures) ? a.signatures : []) as Signature[];
  const blockers = open ? await closeBlockers(ctx.db, a) : [];
  const counts = Object.fromEntries(AUDIT_RESULTS.map((r) => [r.value, items.filter((i) => i.result === r.value).length]));
  const pending = items.filter((i) => !i.result).length;
  const groups = [...new Set(items.map((i) => i.clause ?? "Otras preguntas"))];
  const year = program?.year ?? new Date().getFullYear();
  const canExec = acc.execute && open;

  return (
    <>
      <PageHeader title={`${a.code} · ${a.title}`} crumbs={[{ label: "Auditorías", href: `/quality/auditorias?anio=${year}` }, { label: a.code }]}
        subtitle={<span className="flex flex-wrap items-center gap-2">
          <Badge tone={AUDIT_STATUS_TONE[a.status]}>{AUDIT_STATUS_LABEL[a.status]}</Badge>
          {std.map((x) => <Badge key={x} tone="violet">{STANDARD_SHORT[x]}</Badge>)}
          <span>{proc ? `Proceso ${proc.code} · ${proc.name}` : a.area}{a.startDate ? ` · ${date(a.startDate)}${a.endDate && day(a.endDate) !== day(a.startDate) ? ` a ${date(a.endDate)}` : ""}` : ` · planeada para ${MONTHS[a.plannedMonth - 1].toLowerCase()} de ${year}`}</span>
          {acc.assigned && <Badge tone="blue">{acc.lead ? "Eres el auditor líder" : "Estás en el equipo auditor"}</Badge>}
        </span>}
        actions={<Link href={`/print/quality/audit/${a.id}`} className={btn.secondary}>Imprimir informe</Link>} />
      {a.status === "canceled" && <p className="mb-6 rounded-lg bg-rose-50 px-4 py-3 text-sm text-rose-800"><b>Cancelada:</b> {a.cancelReason}</p>}

      <div className="grid gap-6 lg:grid-cols-3">
        <div className="space-y-6 lg:col-span-2">
          {/* ───────── Plan ───────── */}
          <Card title="1. Plan de la auditoría">
            {acc.plan && open ? (
              <ActionForm action={savePlanAction} className="space-y-4">
                <input type="hidden" name="id" value={a.id} />
                <div className="grid gap-3 sm:grid-cols-3">
                  <Field label="Desde"><input type="date" name="startDate" defaultValue={day(a.startDate)} className={input} /></Field>
                  <Field label="Hasta"><input type="date" name="endDate" defaultValue={day(a.endDate)} className={input} /></Field>
                  <Field label="Mes del programa">
                    <select name="plannedMonth" defaultValue={a.plannedMonth} className={input}>{MONTHS.map((m, i) => <option key={m} value={i + 1}>{m}</option>)}</select>
                  </Field>
                </div>
                <Field label="Objetivo"><textarea name="objective" rows={2} maxLength={2000} defaultValue={a.objective ?? ""} className={input} placeholder="Qué se quiere comprobar con esta auditoría" /></Field>
                <div className="grid gap-3 sm:grid-cols-2">
                  <Field label="Alcance"><textarea name="scope" rows={2} maxLength={2000} defaultValue={a.scope ?? ""} className={input} placeholder="Actividades, sedes y periodo que se revisan" /></Field>
                  <Field label="Criterios"><textarea name="criteria" rows={2} maxLength={2000} defaultValue={a.criteria ?? ""} className={input} placeholder="Normas, procedimientos y requisitos" /></Field>
                </div>
                <div className="grid gap-3 sm:grid-cols-2">
                  <Field label="Auditor líder" hint="Sin el líder no se puede ejecutar la auditoría">
                    <select name="leadAuditorId" defaultValue={a.leadAuditorId ?? ""} className={input}>
                      <option value="">— Elige —</option>
                      {auditors.filter((x) => x.active || x.id === a.leadAuditorId).map((x) => <option key={x.id} value={x.id}>{x.name} ({standardsOf(x.standards).map((s) => STANDARD_SHORT[s]).join(", ")})</option>)}
                    </select>
                  </Field>
                  <fieldset>
                    <legend className="mb-1 text-xs font-medium text-slate-600">Equipo auditor</legend>
                    <div className="max-h-32 space-y-1 overflow-y-auto text-sm">
                      {auditors.filter((x) => x.active || ids(a.teamIds).includes(x.id)).map((x) => <label key={x.id} className="flex items-center gap-2"><input type="checkbox" name="teamId" value={x.id} defaultChecked={ids(a.teamIds).includes(x.id)} className="accent-[var(--ork-violet)]" />{x.name}</label>)}
                      {auditors.length === 0 && <p className="text-xs text-slate-400">Registra primero a los <Link href="/quality/auditorias/auditores" className="text-[var(--ork-violet)] hover:underline">auditores</Link>.</p>}
                    </div>
                  </fieldset>
                </div>
                <Field label="Auditados" hint={proc?.owner ? `Responsable del proceso: ${proc.owner}` : "Nombres y cargos de las personas que se entrevistan"}><textarea name="auditees" rows={2} maxLength={1000} defaultValue={a.auditees ?? ""} className={input} /></Field>
                <div className="grid gap-3 sm:grid-cols-2">
                  <Field label="Reunión de apertura"><input type="datetime-local" name="openingAt" defaultValue={local(a.openingAt)} className={input} /></Field>
                  <Field label="Reunión de cierre"><input type="datetime-local" name="closingAt" defaultValue={local(a.closingAt)} className={input} /></Field>
                </div>
                <fieldset>
                  <legend className="mb-1 text-xs font-medium text-slate-600">Numerales que se auditan (cada uno trae sus preguntas guía a la lista)</legend>
                  <div className="space-y-3">
                    {std.map((s) => (
                      <details key={s} open={s === std[0]} className="rounded-lg border border-slate-100 px-3 py-2">
                        <summary className="cursor-pointer text-sm font-medium">{STANDARD_SHORT[s]} · {clausesOf([s]).filter((c) => ids(a.clauses).includes(c.key)).length} elegidos</summary>
                        <div className="mt-2 grid gap-1 text-sm sm:grid-cols-2">
                          {clausesOf([s]).map((c) => <label key={c.key} className="flex items-start gap-2"><input type="checkbox" name="clause" value={c.key} defaultChecked={ids(a.clauses).includes(c.key)} className="mt-1 accent-[var(--ork-violet)]" /><span><b className="font-medium">{c.num}</b> {c.title}</span></label>)}
                        </div>
                      </details>
                    ))}
                  </div>
                </fieldset>
                <SubmitButton className={btn.primary}>Guardar plan</SubmitButton>
              </ActionForm>
            ) : (
              <dl className="grid gap-3 text-sm sm:grid-cols-2">
                <div><dt className="text-xs text-slate-500">Fechas</dt><dd>{a.startDate ? `${date(a.startDate)}${a.endDate ? ` a ${date(a.endDate)}` : ""}` : MONTHS[a.plannedMonth - 1]}</dd></div>
                <div><dt className="text-xs text-slate-500">Equipo auditor</dt><dd>{a.leadAuditorId ? `${auditorName.get(a.leadAuditorId)} (líder)` : "—"}{ids(a.teamIds).map((t) => `, ${auditorName.get(t) ?? ""}`).join("")}</dd></div>
                <div className="sm:col-span-2"><dt className="text-xs text-slate-500">Objetivo</dt><dd className="whitespace-pre-wrap">{a.objective ?? "—"}</dd></div>
                <div><dt className="text-xs text-slate-500">Alcance</dt><dd className="whitespace-pre-wrap">{a.scope ?? "—"}</dd></div>
                <div><dt className="text-xs text-slate-500">Criterios</dt><dd className="whitespace-pre-wrap">{a.criteria ?? "—"}</dd></div>
                <div><dt className="text-xs text-slate-500">Auditados</dt><dd className="whitespace-pre-wrap">{a.auditees ?? "—"}</dd></div>
                <div><dt className="text-xs text-slate-500">Reuniones</dt><dd>Apertura: {a.openingAt ? coDateTime(a.openingAt) : "—"} · Cierre: {a.closingAt ? coDateTime(a.closingAt) : "—"}</dd></div>
              </dl>
            )}
          </Card>

          {/* ───────── Lista de verificación ───────── */}
          <Card title={`2. Lista de verificación${items.length ? ` · ${items.length - pending}/${items.length} calificadas` : ""}`} padded={false}>
            {items.length === 0 && <p className="px-5 py-4 text-sm text-slate-400">{acc.plan ? "Elige los numerales en el plan y guárdalo: las preguntas guía se agregan solas." : "El plan aún no tiene preguntas."}</p>}
            {groups.map((g) => (
              <div key={g} className="border-b border-slate-100 last:border-0">
                <p className="bg-slate-50 px-5 py-2 text-xs font-semibold uppercase tracking-wide text-slate-500">{g}</p>
                <ul className="divide-y divide-slate-100">
                  {items.filter((i) => (i.clause ?? "Otras preguntas") === g).map((i) => {
                    const f = findings.find((x) => x.itemId === i.id);
                    return (
                      <li key={i.id} className="px-5 py-3 text-sm">
                        <div className="flex items-start justify-between gap-3">
                          <p className="font-medium">{i.question}</p>
                          {i.result ? <Badge tone={RESULT_TONE[i.result]}>{RESULT_LABEL[i.result]}{f?.severity ? ` ${f.severity === "major" ? "mayor" : "menor"}` : ""}</Badge> : <Badge tone="slate">Pendiente</Badge>}
                        </div>
                        {i.evidence && <p className="mt-1 whitespace-pre-wrap text-slate-600"><span className="text-xs text-slate-400">Evidencia: </span>{i.evidence}</p>}
                        {ids(i.fileIds).length > 0 && (
                          <p className="mt-1 flex flex-wrap gap-2 text-xs">{ids(i.fileIds).map((fid) => <a key={fid} href={fileUrl(fid)} target="_blank" rel="noreferrer" className="text-[var(--ork-violet)] hover:underline">📎 {fileName.get(fid) ?? "Adjunto"}</a>)}</p>
                        )}
                        {i.checkedAt && <p className="mt-1 text-xs text-slate-400">{i.checkedById ? name.get(i.checkedById) ?? "" : ""} · {coDateTime(i.checkedAt)}</p>}
                        {canExec && !f?.nonconformityId && (
                          <details className="mt-2">
                            <summary className="cursor-pointer text-xs text-[var(--ork-violet)]">{i.result ? "Cambiar resultado" : "Calificar"}</summary>
                            <ActionForm action={recordResultAction} className="mt-2 grid gap-3 rounded-lg border border-slate-100 p-3 sm:grid-cols-2">
                              <input type="hidden" name="auditId" value={a.id} /><input type="hidden" name="itemId" value={i.id} />
                              <fieldset className="sm:col-span-2">
                                <legend className="mb-1 text-xs font-medium text-slate-600">Resultado *</legend>
                                <div className="flex flex-wrap gap-3">
                                  {AUDIT_RESULTS.map((r) => <label key={r.value} className="flex items-center gap-1.5"><input type="radio" name="result" value={r.value} defaultChecked={i.result === r.value} required className="accent-[var(--ork-violet)]" />{r.label}</label>)}
                                </div>
                              </fieldset>
                              <Field label="Evidencia" hint="Qué se vio, dónde y a quién. Obligatoria si es un hallazgo" className="sm:col-span-2"><textarea name="evidence" rows={2} maxLength={4000} defaultValue={i.evidence ?? ""} className={input} /></Field>
                              <Field label="Si es no conforme: ¿mayor o menor?">
                                <select name="severity" defaultValue={f?.severity ?? ""} className={input}><option value="">—</option>{NC_SEVERITY.map((x) => <option key={x.value} value={x.value} title={x.hint}>{x.label}</option>)}</select>
                              </Field>
                              <Field label="Adjuntar evidencia (fotos, PDF)"><input type="file" name="files" multiple accept="image/*,application/pdf,.doc,.docx,.xls,.xlsx" className="text-xs" /></Field>
                              <div className="sm:col-span-2"><SubmitButton className={btn.small}>Guardar resultado</SubmitButton></div>
                            </ActionForm>
                            {!i.result && (
                              <div className="mt-2 flex flex-wrap items-end gap-2">
                                <ActionForm action={itemAction} className="flex flex-1 items-end gap-2">
                                  <input type="hidden" name="auditId" value={a.id} /><input type="hidden" name="itemId" value={i.id} /><input type="hidden" name="op" value="edit" />
                                  <input name="question" defaultValue={i.question} maxLength={1000} className={`${input} text-xs`} aria-label="Pregunta" />
                                  <SubmitButton className={btn.small} pendingText="…">Cambiar pregunta</SubmitButton>
                                </ActionForm>
                                <ActionForm action={itemAction}>
                                  <input type="hidden" name="auditId" value={a.id} /><input type="hidden" name="itemId" value={i.id} /><input type="hidden" name="op" value="remove" />
                                  <SubmitButton className="text-xs text-rose-600 hover:underline" pendingText="…">Quitar</SubmitButton>
                                </ActionForm>
                              </div>
                            )}
                          </details>
                        )}
                      </li>
                    );
                  })}
                </ul>
              </div>
            ))}
            {canExec && (
              <ActionForm action={itemAction} className="grid gap-3 border-t border-slate-100 p-5 sm:grid-cols-4">
                <input type="hidden" name="auditId" value={a.id} /><input type="hidden" name="op" value="add" />
                <Field label="Pregunta nueva" className="sm:col-span-2"><input name="question" required maxLength={1000} className={input} placeholder="Escribe la pregunta o lo que se va a verificar" /></Field>
                <Field label="Numeral">
                  <select name="clauseKey" className={input} defaultValue=""><option value="">— Ninguno —</option>{clausesOf(std).map((c) => <option key={c.key} value={c.key}>{STANDARD_SHORT[c.standard]} {c.num} {c.title}</option>)}</select>
                </Field>
                <div className="flex items-end"><SubmitButton className={btn.secondary}>Agregar</SubmitButton></div>
              </ActionForm>
            )}
          </Card>

          {/* ───────── Hallazgos ───────── */}
          <Card title={`3. Hallazgos · ${findings.filter((f) => f.kind === "NC").length} NC · ${findings.filter((f) => f.kind === "OBS").length} observaciones · ${findings.filter((f) => f.kind === "OM").length} oportunidades de mejora`} padded={false}>
            <ul className="divide-y divide-slate-100 text-sm">
              {findings.map((f) => {
                const nc = f.nonconformityId ? ncOf.get(f.nonconformityId) : null;
                return (
                  <li key={f.id} className="px-5 py-3">
                    <div className="flex flex-wrap items-center gap-2">
                      <Badge tone={KIND_TONE[f.kind]}>{RESULT_LABEL[f.kind]}{f.severity ? ` ${f.severity === "major" ? "mayor" : "menor"}` : ""}</Badge>
                      {f.clause && <span className="text-xs text-slate-500">{f.clause}</span>}
                    </div>
                    <p className="mt-1 font-medium">{f.description}</p>
                    {f.evidence && <p className="mt-1 whitespace-pre-wrap text-slate-600"><span className="text-xs text-slate-400">Evidencia: </span>{f.evidence}</p>}
                    <div className="mt-2 flex flex-wrap items-center gap-2 text-xs">
                      {nc ? <Link href={`/quality/${nc.id}`} className="font-medium text-[var(--ork-violet)] hover:underline">Problema {nc.code} · {nc.status === "closed" ? "cerrado" : "abierto"}</Link>
                        : f.kind === "NC" ? (
                          acc.close && a.status !== "canceled" ? (
                            <ActionForm action={findingAction}>
                              <input type="hidden" name="auditId" value={a.id} /><input type="hidden" name="findingId" value={f.id} /><input type="hidden" name="op" value="nc" />
                              <SubmitButton className={btn.small} pendingText="Abriendo…">Abrir el problema ahora</SubmitButton>
                            </ActionForm>
                          ) : <span className="text-slate-400">El problema se abre al cerrar la auditoría</span>
                        ) : f.taskId ? <Link href={`/tasks?tarea=${f.taskId}`} className="text-[var(--ork-violet)] hover:underline">Ver tarea</Link>
                        : acc.close && (
                          <details>
                            <summary className="cursor-pointer text-[var(--ork-violet)]">Crear tarea (opcional)</summary>
                            <ActionForm action={findingAction} className="mt-2 grid gap-2 sm:grid-cols-3">
                              <input type="hidden" name="auditId" value={a.id} /><input type="hidden" name="findingId" value={f.id} /><input type="hidden" name="op" value="task" />
                              <Field label="Tarea"><input name="title" maxLength={200} defaultValue={f.description.slice(0, 200)} className={input} /></Field>
                              <Field label="Responsable"><select name="assigneeId" defaultValue={ctx.user.id} className={input}>{users.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}</select></Field>
                              <Field label="Para cuándo"><input type="date" name="dueDate" className={input} /></Field>
                              <div><SubmitButton className={btn.small}>Crear tarea</SubmitButton></div>
                            </ActionForm>
                          </details>
                        )}
                      {canExec && !f.itemId && !f.nonconformityId && (
                        <ActionForm action={findingAction}>
                          <input type="hidden" name="auditId" value={a.id} /><input type="hidden" name="findingId" value={f.id} /><input type="hidden" name="op" value="remove" />
                          <SubmitButton className="text-rose-600 hover:underline" pendingText="…">Quitar</SubmitButton>
                        </ActionForm>
                      )}
                    </div>
                  </li>
                );
              })}
              {findings.length === 0 && <li className="px-5 py-3 text-slate-400">Sin hallazgos todavía. Salen solos de las preguntas calificadas como no conforme, observación u oportunidad de mejora.</li>}
            </ul>
            {canExec && (
              <details className="border-t border-slate-100 px-5 py-3">
                <summary className="cursor-pointer text-sm text-[var(--ork-violet)]">Registrar un hallazgo que no está en la lista</summary>
                <ActionForm action={findingAction} className="mt-3 grid gap-3 sm:grid-cols-3">
                  <input type="hidden" name="auditId" value={a.id} /><input type="hidden" name="op" value="add" />
                  <Field label="Tipo *"><select name="kind" required className={input}>{AUDIT_RESULTS.filter((r) => ["NC", "OBS", "OM"].includes(r.value)).map((r) => <option key={r.value} value={r.value}>{r.label}</option>)}</select></Field>
                  <Field label="Si es NC: ¿mayor o menor?"><select name="severity" className={input} defaultValue=""><option value="">—</option>{NC_SEVERITY.map((x) => <option key={x.value} value={x.value}>{x.label}</option>)}</select></Field>
                  <Field label="Numeral"><select name="clauseKey" className={input} defaultValue=""><option value="">—</option>{clausesOf(std).map((c) => <option key={c.key} value={c.key}>{STANDARD_SHORT[c.standard]} {c.num} {c.title}</option>)}</select></Field>
                  <Field label="Qué se encontró *" className="sm:col-span-3"><textarea name="description" required rows={2} maxLength={2000} className={input} /></Field>
                  <Field label="Evidencia *" className="sm:col-span-3"><textarea name="evidence" required rows={2} maxLength={4000} className={input} /></Field>
                  <div><SubmitButton className={btn.secondary}>Registrar hallazgo</SubmitButton></div>
                </ActionForm>
              </details>
            )}
          </Card>

          {/* ───────── Informe ───────── */}
          <Card title="4. Reuniones e informe">
            {canExec ? (
              <ActionForm action={saveReportAction} className="space-y-3">
                <input type="hidden" name="id" value={a.id} />
                <div className="grid gap-3 sm:grid-cols-2">
                  <Field label="Reunión de apertura (fecha y hora)"><input type="datetime-local" name="openingAt" defaultValue={local(a.openingAt)} className={input} /></Field>
                  <Field label="Reunión de cierre (fecha y hora)"><input type="datetime-local" name="closingAt" defaultValue={local(a.closingAt)} className={input} /></Field>
                  <Field label="Qué se acordó en la apertura"><textarea name="openingNotes" rows={2} maxLength={4000} defaultValue={a.openingNotes ?? ""} className={input} placeholder="Asistentes, objetivo, horario, confidencialidad" /></Field>
                  <Field label="Qué se habló en el cierre"><textarea name="closingNotes" rows={2} maxLength={4000} defaultValue={a.closingNotes ?? ""} className={input} placeholder="Hallazgos presentados, dudas del auditado, compromisos" /></Field>
                </div>
                <Field label="Resumen *" hint="Qué se auditó y cómo se hizo"><textarea name="summary" rows={3} maxLength={4000} defaultValue={a.summary ?? ""} className={input} /></Field>
                <Field label="Fortalezas"><textarea name="strengths" rows={2} maxLength={4000} defaultValue={a.strengths ?? ""} className={input} /></Field>
                <Field label="Conclusiones *" hint="¿El proceso cumple lo planeado y la norma? ¿Es eficaz?"><textarea name="conclusions" rows={3} maxLength={4000} defaultValue={a.conclusions ?? ""} className={input} /></Field>
                <SubmitButton className={btn.secondary}>Guardar informe</SubmitButton>
              </ActionForm>
            ) : (
              <dl className="space-y-3 text-sm">
                <div><dt className="text-xs text-slate-500">Apertura</dt><dd className="whitespace-pre-wrap">{a.openingAt ? `${coDateTime(a.openingAt)} · ` : ""}{a.openingNotes ?? "—"}</dd></div>
                <div><dt className="text-xs text-slate-500">Cierre</dt><dd className="whitespace-pre-wrap">{a.closingAt ? `${coDateTime(a.closingAt)} · ` : ""}{a.closingNotes ?? "—"}</dd></div>
                <div><dt className="text-xs text-slate-500">Resumen</dt><dd className="whitespace-pre-wrap">{a.summary ?? "—"}</dd></div>
                <div><dt className="text-xs text-slate-500">Fortalezas</dt><dd className="whitespace-pre-wrap">{a.strengths ?? "—"}</dd></div>
                <div><dt className="text-xs text-slate-500">Conclusiones</dt><dd className="whitespace-pre-wrap">{a.conclusions ?? "—"}</dd></div>
              </dl>
            )}
          </Card>
        </div>

        <div className="space-y-6">
          <Card title="Resultados">
            <ul className="space-y-1.5 text-sm">
              {AUDIT_RESULTS.map((r) => <li key={r.value} className="flex items-center justify-between"><span>{r.label}</span><Badge tone={counts[r.value] ? r.tone : "slate"}>{counts[r.value]}</Badge></li>)}
              <li className="flex items-center justify-between text-slate-500"><span>Pendientes</span><span>{pending}</span></li>
            </ul>
          </Card>

          <Card title="Firmas del informe">
            <SignaturesView def={AUDIT_SIGN_DEF} signatures={sigs} />
            {canExec && sigs.length < 2 && (
              <ActionForm action={signAuditAction} className="mt-5 space-y-3 border-t border-slate-100 pt-4">
                <input type="hidden" name="id" value={a.id} />
                <SignatureInputs def={AUDIT_SIGN_DEF} signed={sigs} />
                <SubmitButton className={btn.secondary}>Guardar firma</SubmitButton>
              </ActionForm>
            )}
          </Card>

          {acc.close && open && (
            <Card title="5. Cerrar la auditoría">
              {blockers.length ? (
                <>
                  <p className="mb-2 text-sm text-slate-600">Falta:</p>
                  <ul className="list-disc space-y-1 pl-5 text-sm text-amber-700">{blockers.map((b) => <li key={b}>{b}</li>)}</ul>
                </>
              ) : (
                <ActionForm action={closeAuditAction} className="space-y-3">
                  <input type="hidden" name="id" value={a.id} />
                  <p className="text-sm text-slate-600">Al cerrar, cada no conformidad queda como problema en Calidad (origen «Auditoría interna») para buscar su causa y resolverla. El informe ya no se podrá cambiar.</p>
                  <SubmitButton className={btn.primary} pendingText="Cerrando…">Cerrar auditoría</SubmitButton>
                </ActionForm>
              )}
            </Card>
          )}

          {a.status === "closed" && team.length > 0 && (
            <Card title="Evaluación de los auditores">
              <ul className="space-y-4 text-sm">
                {team.map((tid) => {
                  const e = evals.find((x) => x.auditorId === tid);
                  return (
                    <li key={tid}>
                      <p className="font-medium">{auditorName.get(tid) ?? "—"}{tid === a.leadAuditorId ? " (líder)" : ""}</p>
                      {e && <p className="text-xs text-slate-500">{e.rating} / 5{e.comments ? ` · ${e.comments}` : ""}</p>}
                      {acc.evaluate && (
                        <ActionForm action={evaluateAuditorAction} className="mt-2 grid grid-cols-3 gap-2">
                          <input type="hidden" name="auditId" value={a.id} /><input type="hidden" name="auditorId" value={tid} />
                          <select name="rating" defaultValue={e?.rating ?? 4} className={input} aria-label="Calificación">
                            {[5, 4, 3, 2, 1].map((n) => <option key={n} value={n}>{n} · {["Deficiente", "Malo", "Regular", "Bueno", "Excelente"][n - 1]}</option>)}
                          </select>
                          <input name="comments" maxLength={2000} defaultValue={e?.comments ?? ""} placeholder="Comentarios" className={`${input} col-span-2`} />
                          <div className="col-span-3"><SubmitButton className={btn.small}>{e ? "Actualizar" : "Evaluar"}</SubmitButton></div>
                        </ActionForm>
                      )}
                    </li>
                  );
                })}
              </ul>
            </Card>
          )}

          {acc.plan && open && pending === items.length && (
            <Card title="Cancelar">
              <ActionForm action={cancelAuditAction} className="space-y-3">
                <input type="hidden" name="id" value={a.id} />
                <Field label="Motivo *"><textarea name="reason" required minLength={5} rows={2} maxLength={1000} className={input} /></Field>
                <SubmitButton className={btn.danger}>Cancelar auditoría</SubmitButton>
              </ActionForm>
            </Card>
          )}

          <Card title="Historial" padded={false}>
            <ul className="divide-y divide-slate-100 text-sm">
              {history.map((h) => (
                <li key={h.id} className="px-5 py-2.5">
                  <p className="whitespace-pre-wrap">{h.content}</p>
                  <p className="text-xs text-slate-400">{h.userId ? name.get(h.userId) ?? "" : ""} · {coDateTime(h.createdAt)}</p>
                </li>
              ))}
              {history.length === 0 && <li className="px-5 py-3 text-slate-400">Sin movimientos.</li>}
            </ul>
          </Card>
        </div>
      </div>
    </>
  );
}
