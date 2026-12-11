import Link from "@/components/plink";
import { notFound } from "next/navigation";
import { requireModule } from "@/lib/core/context";
import { orgPeople, orgUsers } from "@/lib/core/members";
import { isOverdue, NC_CAUSE_CATEGORIES, NC_KINDS, NC_PHASE_LABEL, NC_PHASE_TONE, NC_SOURCE, ncActions, ncAnalysisOf, ncPhase } from "@/lib/apps/quality";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { Badge, btn, Card, Field, input, PageHeader, SEVERITY_LABEL, SEVERITY_TONE } from "@/components/ui";
import { date, dateTime } from "@/lib/ui/format";
import { addNcAction, closeNc, reopenNc, saveNcAnalysisAction, toggleNcAction } from "../actions";

export const metadata = { title: "No conformidad" };

export default async function NonconformityDetail({ params }: PageProps<"/quality/[id]">) {
  const ctx = await requireModule("quality", "quality.read");
  const { id } = await params;
  const nc = await ctx.db.nonconformity.findFirst({ where: { id }, include: { supplier: { select: { id: true, name: true } } } });
  if (!nc) notFound();
  const [actions, product, users, people, history, proc, source] = await Promise.all([
    ncActions(ctx, nc.id),
    nc.productId ? ctx.db.product.findFirst({ where: { id: nc.productId }, select: { name: true, sku: true } }) : null,
    orgUsers(ctx), orgPeople(ctx),
    ctx.db.activity.findMany({ where: { entityType: NC_SOURCE, entityId: nc.id }, orderBy: { createdAt: "desc" }, take: 50 }),
    nc.processId ? ctx.db.qualityProcess.findFirst({ where: { id: nc.processId }, select: { code: true, name: true } }) : null,
    nc.sourceRef ? ctx.db.qualityRecord.findFirst({ where: { code: nc.sourceRef }, select: { id: true } }) : null,
  ]);
  const an = ncAnalysisOf(nc.analysis);
  const corrective = nc.kind === "CORRECTIVE";
  const name = new Map(people.map((p) => [p.id, p.name]));
  const phase = ncPhase(nc.status, actions);
  const canWrite = ctx.can("quality.write");
  const open = nc.status !== "closed";

  return (
    <>
      <PageHeader title={`${nc.code} · ${nc.title}`} crumbs={[{ label: "No conformidades", href: "/quality/nc" }, { label: nc.code }]}
        subtitle={<span className="flex flex-wrap items-center gap-2">
          <Badge tone={SEVERITY_TONE[nc.severity]}>Severidad {SEVERITY_LABEL[nc.severity] ?? nc.severity}</Badge>
          <Badge tone={NC_PHASE_TONE[phase]}>{NC_PHASE_LABEL[phase]}</Badge>
          <Badge tone={corrective ? "violet" : "cyan"}>{NC_KINDS.find((k) => k.value === nc.kind)?.label ?? nc.kind}</Badge>
          <span>Registrada el {date(nc.createdAt)}</span>
        </span>} />
      <div className="grid gap-6 lg:grid-cols-3">
        <div className="space-y-6 lg:col-span-2">
          <Card title="Detalle">
            <dl className="grid gap-3 text-sm sm:grid-cols-2">
              <div><dt className="text-xs text-slate-500">Proveedor</dt><dd>{nc.supplier ? <Link href={`/purchasing/suppliers/${nc.supplier.id}`} className="hover:underline">{nc.supplier.name}</Link> : "—"}</dd></div>
              <div><dt className="text-xs text-slate-500">Producto</dt><dd>{product ? `${product.name}${product.sku ? ` (${product.sku})` : ""}` : "—"}</dd></div>
              <div><dt className="text-xs text-slate-500">Origen</dt><dd>{nc.origin ?? "—"}{nc.sourceRef && <> · {source ? <Link href={`/quality/records/${source.id}`} className="font-mono text-xs hover:underline">{nc.sourceRef}</Link> : <span className="font-mono text-xs">{nc.sourceRef}</span>}</>}</dd></div>
              <div><dt className="text-xs text-slate-500">Proceso</dt><dd>{proc ? `${proc.code} · ${proc.name}` : "—"}</dd></div>
              <div><dt className="text-xs text-slate-500">Detectada</dt><dd>{nc.detectedAt ? date(nc.detectedAt) : "—"}</dd></div>
              {nc.closedAt && <div><dt className="text-xs text-slate-500">Cerrada</dt><dd>{date(nc.closedAt)}</dd></div>}
            </dl>
            {nc.description && <p className="mt-4 whitespace-pre-wrap text-sm text-slate-700">{nc.description}</p>}
            {nc.effectiveness && <p className="mt-4 rounded-lg bg-emerald-50 px-3 py-2 text-sm text-emerald-900"><b>Verificación de eficacia:</b> {nc.effectiveness}</p>}
          </Card>

          <Card title={corrective ? "Tratamiento y análisis de causa (10.2.1)" : "Tratamiento"}>
            {canWrite && open ? (
              <ActionForm action={saveNcAnalysisAction} className="space-y-4">
                <input type="hidden" name="ncId" value={nc.id} />
                <Field label="Corrección inmediata" hint="Qué se hizo para controlar y corregir la no conformidad y sus consecuencias"><textarea name="correction" rows={2} maxLength={4000} defaultValue={nc.correction ?? ""} className={input} /></Field>
                {corrective && (
                  <>
                    <fieldset>
                      <legend className="mb-1 text-xs font-medium text-slate-600">5 porqués: pregunta «¿por qué?» hasta llegar a la causa que, si se elimina, evita que se repita</legend>
                      <div className="space-y-2">
                        {[0, 1, 2, 3, 4].map((i) => (
                          <div key={i} className="flex items-center gap-2"><span className="w-20 shrink-0 text-xs text-slate-500">¿Por qué? {i + 1}</span><input name="why" maxLength={500} defaultValue={an.whys[i] ?? ""} className={input} /></div>
                        ))}
                      </div>
                    </fieldset>
                    <fieldset>
                      <legend className="mb-1 text-xs font-medium text-slate-600">Espina de pescado (6M): causas posibles por categoría</legend>
                      <div className="grid gap-3 sm:grid-cols-2">
                        {NC_CAUSE_CATEGORIES.map((c) => <Field key={c.key} label={c.label}><input name={`cause.${c.key}`} maxLength={1000} defaultValue={an.causes[c.key] ?? ""} className={input} /></Field>)}
                      </div>
                    </fieldset>
                    <Field label="Causa raíz *" hint="Obligatoria para cerrar"><textarea name="rootCause" rows={2} maxLength={2000} defaultValue={nc.rootCause ?? ""} className={input} /></Field>
                    <Field label="¿Existen o podrían ocurrir no conformidades similares?"><textarea name="similar" rows={2} maxLength={2000} defaultValue={nc.similar ?? ""} className={input} /></Field>
                  </>
                )}
                <Field label="Riesgos, oportunidades o cambios al SGC que se deben actualizar" hint="Matriz de riesgos, documentos, procesos (10.2.1 e y f)"><textarea name="sgcChanges" rows={2} maxLength={2000} defaultValue={nc.sgcChanges ?? ""} className={input} /></Field>
                <SubmitButton className={btn.secondary}>Guardar análisis</SubmitButton>
              </ActionForm>
            ) : (
              <dl className="space-y-3 text-sm">
                <div><dt className="text-xs text-slate-500">Corrección inmediata</dt><dd className="whitespace-pre-wrap">{nc.correction ?? "—"}</dd></div>
                {corrective && an.whys.length > 0 && <div><dt className="text-xs text-slate-500">5 porqués</dt><dd><ol className="list-decimal pl-5">{an.whys.map((w, i) => <li key={i}>{w}</li>)}</ol></dd></div>}
                {corrective && Object.keys(an.causes).length > 0 && (
                  <div><dt className="text-xs text-slate-500">Espina de pescado</dt><dd className="grid gap-1 sm:grid-cols-2">{NC_CAUSE_CATEGORIES.filter((c) => an.causes[c.key]).map((c) => <span key={c.key}><b className="font-medium">{c.label}:</b> {an.causes[c.key]}</span>)}</dd></div>
                )}
                {corrective && <div><dt className="text-xs text-slate-500">Causa raíz</dt><dd className="whitespace-pre-wrap">{nc.rootCause ?? "—"}</dd></div>}
                {nc.similar && <div><dt className="text-xs text-slate-500">No conformidades similares</dt><dd className="whitespace-pre-wrap">{nc.similar}</dd></div>}
                {nc.sgcChanges && <div><dt className="text-xs text-slate-500">Cambios al SGC</dt><dd className="whitespace-pre-wrap">{nc.sgcChanges}</dd></div>}
              </dl>
            )}
          </Card>

          <Card title={`Acciones correctivas${actions.length ? ` · ${actions.filter((a) => a.status === "DONE").length}/${actions.length} hechas` : ""}`} padded={false}>
            <ul className="divide-y divide-slate-100 text-sm">
              {actions.map((a) => (
                <li key={a.id} className="flex flex-wrap items-center justify-between gap-2 px-5 py-3">
                  <div className="min-w-0">
                    <p className={a.status === "DONE" ? "text-slate-500 line-through" : "font-medium"}>{a.title}</p>
                    <p className="text-xs text-slate-500">
                      Responsable: {a.assigneeId ? name.get(a.assigneeId) ?? "—" : "—"} · Fecha límite: {date(a.dueDate)}
                      {isOverdue(a) && <span className="ml-1 font-medium text-rose-600">Vencida</span>}
                    </p>
                  </div>
                  {canWrite && open && (
                    <ActionForm action={toggleNcAction}>
                      <input type="hidden" name="ncId" value={nc.id} /><input type="hidden" name="taskId" value={a.id} />
                      <input type="hidden" name="done" value={a.status === "DONE" ? "0" : "1"} />
                      <SubmitButton className={btn.small} pendingText="…">{a.status === "DONE" ? "Marcar pendiente" : "Marcar hecha"}</SubmitButton>
                    </ActionForm>
                  )}
                </li>
              ))}
              {actions.length === 0 && <li className="px-5 py-3 text-slate-400">Aún no hay acciones correctivas.</li>}
            </ul>
            {canWrite && open && (
              <ActionForm action={addNcAction} className="grid gap-3 border-t border-slate-100 p-5 sm:grid-cols-3">
                <input type="hidden" name="ncId" value={nc.id} />
                <Field label="Acción *" className="sm:col-span-3"><input name="title" required maxLength={200} className={input} placeholder="Qué se hará para eliminar la causa" /></Field>
                <Field label="Responsable"><select name="assigneeId" defaultValue={ctx.user.id} className={input}>{users.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}</select></Field>
                <Field label="Fecha límite *"><input name="dueDate" type="date" required className={input} /></Field>
                <div className="flex items-end"><SubmitButton className={btn.secondary}>Agregar acción</SubmitButton></div>
              </ActionForm>
            )}
          </Card>
        </div>

        <div className="space-y-6">
          {canWrite && open && (
            <Card title="Cerrar con verificación de eficacia">
              {phase === "to_verify" && corrective && !nc.rootCause ? (
                <p className="text-sm text-amber-700">Las acciones están hechas. Registra la causa raíz en el análisis para poder cerrar.</p>
              ) : phase === "to_verify" ? (
                <ActionForm action={closeNc} className="space-y-3">
                  <input type="hidden" name="ncId" value={nc.id} />
                  <Field label="¿Cómo se comprobó que el problema no se repite? *"><textarea name="verification" required rows={4} maxLength={2000} className={input} /></Field>
                  <SubmitButton className={btn.primary}>Cerrar no conformidad</SubmitButton>
                </ActionForm>
              ) : (
                <p className="text-sm text-slate-500">{phase === "no_actions" ? "Registra al menos una acción correctiva." : "Se podrá cerrar cuando todas las acciones estén hechas."}</p>
              )}
            </Card>
          )}
          {canWrite && !open && (
            <Card title="Reabrir">
              <ActionForm action={reopenNc} className="space-y-3">
                <input type="hidden" name="ncId" value={nc.id} />
                <Field label="Motivo *"><textarea name="reason" required rows={3} maxLength={2000} className={input} /></Field>
                <SubmitButton className={btn.secondary}>Reabrir</SubmitButton>
              </ActionForm>
            </Card>
          )}
          <Card title="Historial" padded={false}>
            <ul className="divide-y divide-slate-100 text-sm">
              {history.map((h) => (
                <li key={h.id} className="px-5 py-2.5">
                  <p className="whitespace-pre-wrap">{h.content}</p>
                  <p className="text-xs text-slate-400">{h.userId ? name.get(h.userId) ?? "" : ""} · {dateTime(h.createdAt)}</p>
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
