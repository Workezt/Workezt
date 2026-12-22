import Link from "@/components/plink";
import { notFound } from "next/navigation";
import { requireModule } from "@/lib/core/context";
import { orgPeople } from "@/lib/core/members";
import { graphNodes } from "@/lib/apps/graph";
import { anotherApprover, flowTimeline, KNOWLEDGE_STATUS, KNOWLEDGE_TYPES, lineDiff, readStatus, RELATIONS, REVIEW_STAGE } from "@/lib/apps/knowledge";
import { hasPermission, membershipPermissions } from "@/lib/core/permissions";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { Badge, btn, Card, Field, input, PageHeader, SEVERITY_LABEL, SEVERITY_TONE } from "@/components/ui";
import { date, dateTime } from "@/lib/ui/format";
import { addRelation, approveKnowledge, discardRevision, obsoleteDoc, reactivateDoc, removeRelation, restoreVersion, saveDocMeta, saveKnowledge } from "../actions";
import { DistributionCard, FlowCard, FlowSettingsCard, ReadBanner } from "../_ui/flow";
import { DocFields } from "../_ui/doc-fields";
import { RemoveVideoButton, VideoUploader } from "@/components/video-uploader";
import { fileUrl } from "@/lib/core/files";
import { mediaConfigured } from "@/lib/core/media";

const REL = Object.fromEntries(RELATIONS.map((r) => [r.value, r.label]));
const VIEWS = [["cambios", "Cambios"], ["revision", "Revisión"], ["vigente", "Vigente"]] as const;

export default async function KnowledgeDetail({ params, searchParams }: PageProps<"/knowledge/[id]">) {
  const ctx = await requireModule("knowledge", "knowledge.read");
  const { id } = await params;
  const sp = await searchParams;
  const k = await ctx.db.knowledgeItem.findFirst({ where: { id } });
  if (!k) notFound();
  // El historial se lista sin contenido: el texto de una versión se carga solo al abrirla
  const shownVersionId = typeof sp.v === "string" ? sp.v : "";
  const [versions, shownVersion, allEdges] = await Promise.all([
    ctx.db.knowledgeVersion.findMany({ where: { itemId: k.id }, orderBy: { version: "desc" }, select: { id: true, version: true, title: true, changeNote: true, createdById: true, createdAt: true, reviewedById: true, approvedById: true, approvedAt: true } }),
    shownVersionId ? ctx.db.knowledgeVersion.findFirst({ where: { id: shownVersionId, itemId: k.id }, select: { id: true, body: true } }) : null,
    ctx.db.graphEdge.findMany({ where: { OR: [{ fromType: "KNOWLEDGE", fromId: id }, { toType: "KNOWLEDGE", toId: id }] } }),
  ]);
  const [users, nodes, insights, videos, processes] = await Promise.all([
    orgPeople(ctx), graphNodes(ctx, { ensure: allEdges.flatMap((e) => [{ type: e.fromType, id: e.fromId }, { type: e.toType, id: e.toId }]) }),
    ctx.hasModule("radar") && ctx.can("radar.read") ? ctx.db.insight.findMany({ where: { entityType: "knowledge", entityId: id, status: "OPEN" } }) : [],
    ctx.db.fileObject.findMany({ where: { entityType: "knowledge_video", entityId: id }, orderBy: { createdAt: "asc" }, select: { id: true, name: true, size: true } }),
    ctx.db.qualityProcess.findMany({ orderBy: [{ position: "asc" }, { code: "asc" }], select: { id: true, code: true, name: true, active: true } }),
  ]);
  const proc = processes.find((p) => p.id === k.processId);
  const archived = k.status === "archived";
  const st = KNOWLEDGE_STATUS[k.status] ?? KNOWLEDGE_STATUS.draft;
  const reviewLate = !archived && k.reviewDue && k.reviewDue < new Date();
  const userMap = new Map(users.map((u) => [u.id, u.name]));
  // Solo relaciones cuyos dos extremos existen en esta empresa (se ocultan las de registros borrados)
  const edges = allEdges.filter((e) => nodes.has(`${e.fromType}:${e.fromId}`) && nodes.has(`${e.toType}:${e.toId}`));
  const self = `KNOWLEDGE:${id}`;
  const canWrite = ctx.can("knowledge.write") && !archived;
  const canApprove = ctx.can("knowledge.approve");
  // Revisión pendiente de un vigente: solo la ven quienes editan o aprueban; los demás leen lo aprobado
  const hasDraft = k.status === "published" && !!k.draftAt && k.draftBody !== null;
  const seeDraft = hasDraft && (canWrite || canApprove);
  const view = VIEWS.some(([v]) => v === sp.ver) ? (sp.ver as string) : "cambios";
  const diff = seeDraft && view === "cambios" ? lineDiff(k.body, k.draftBody ?? "") : null;
  const lastAuthor = versions[0]?.createdById ?? null;
  // Si nadie más puede aprobar (empresa pequeña), el autor aprueba y queda auditado
  const soleApprover = canApprove && !(await anotherApprover(ctx, ctx.db));
  const ownDraft = hasDraft && k.draftById === ctx.actorId && !soleApprover;
  // Flujo de revisión: con revisores asignados no se aprueba hasta que un revisor lo pase a aprobación
  const [events, dists, reads, members, roles, departments] = await Promise.all([
    flowTimeline(ctx, k.id),
    ctx.db.knowledgeDistribution.findMany({ where: { itemId: k.id }, orderBy: { createdAt: "asc" } }),
    readStatus(ctx, [k]),
    ctx.db.membership.findMany({ where: { status: "ACTIVE" }, select: { userId: true, permissionsOverride: true, role: { select: { permissions: true } } } }),
    ctx.db.role.findMany({ orderBy: { name: "asc" }, select: { id: true, name: true } }),
    ctx.db.orgUnit.findMany({ where: { kind: "DEPARTMENT", active: true }, orderBy: { name: "asc" }, select: { id: true, name: true } }),
  ]);
  const stage = k.reviewStage;
  const needsReview = k.reviewerIds.length > 0 && stage !== "TO_APPROVE";
  const pendingAuthorId = k.status === "published" ? k.draftById : lastAuthor;
  const hasPending = !archived && (k.status !== "published" || hasDraft);
  const reviewerOptions = members.filter((m) => hasPermission(membershipPermissions(m), "knowledge.review")).map((m) => ({ id: m.userId, name: userMap.get(m.userId) ?? "—" }));
  const read = reads.get(k.id) ?? null;
  const editable = canWrite && !stage;
  const qs = (o: Record<string, string>) => { const q = new URLSearchParams(Object.entries({ ver: typeof sp.ver === "string" ? sp.ver : "", v: shownVersionId, ...o }).filter(([, v]) => v)); return q.size ? `?${q}` : ""; };
  const nodeLink = (type: string, nid: string, label: string | undefined) => type === "KNOWLEDGE" && nid !== id
    ? <Link href={`/knowledge/${nid}`} className="hover:underline">{label ?? type}</Link>
    : <span className={`${type}:${nid}` === self ? "font-medium" : ""}>{label ?? type}</span>;

  return (
    <>
      <PageHeader title={k.docCode ? `${k.docCode} · ${k.title}` : k.title} crumbs={[{ label: "Conocimiento", href: "/knowledge" }, { label: k.docCode ?? k.title }]}
        subtitle={<span className="flex flex-wrap items-center gap-2">
          {KNOWLEDGE_TYPES.find((t) => t.value === k.type)?.label} · v{k.version} · dueño {k.ownerId ? userMap.get(k.ownerId) ?? "—" : "—"}
          {proc && <span>· {proc.code} · {proc.name}</span>}
          {k.origin === "EXTERNAL" && <Badge tone="cyan">Externo{k.issuer ? ` · ${k.issuer}` : ""}</Badge>}
          <Badge tone={SEVERITY_TONE[k.criticality]}>Criticidad {SEVERITY_LABEL[k.criticality]}</Badge>
          <Badge tone={st.tone}>{k.status === "published" ? `Vigente · aprobado por ${userMap.get(k.approvedById ?? "") ?? "—"}${k.approvedAt ? ` el ${date(k.approvedAt)}` : ""}` : st.label}</Badge>
          {hasDraft && <Badge tone="amber">Revisión pendiente</Badge>}
          {stage && REVIEW_STAGE[stage] && <Badge tone={REVIEW_STAGE[stage].tone}>{REVIEW_STAGE[stage].label}</Badge>}
          {read && read.pct !== null && <Badge tone={read.pct === 100 ? "emerald" : "slate"}>Leído {read.pct}%</Badge>}
          {k.reviewDue && !archived && <Badge tone={reviewLate ? "rose" : "slate"}>{reviewLate ? "Revisión vencida" : "Revisar"} {date(k.reviewDue)}</Badge>}
        </span>}
        actions={<>
          {k.status !== "published" && !archived && canApprove && !needsReview && (lastAuthor && lastAuthor === ctx.actorId && !soleApprover
            ? <span className="self-center text-xs text-slate-500">Otra persona debe aprobarlo: tú escribiste la última versión</span>
            : <ActionForm action={approveKnowledge}><input type="hidden" name="id" value={k.id} /><input type="hidden" name="version" value={k.version} /><SubmitButton className={btn.primary}>Aprobar y publicar</SubmitButton></ActionForm>
          )}
          {archived && canApprove && (
            <ActionForm action={reactivateDoc}><input type="hidden" name="id" value={k.id} /><SubmitButton className={btn.secondary}>Reactivar</SubmitButton></ActionForm>
          )}
        </>} />
      {archived && (
        <div role="status" className="mb-6 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-800">
          <b>Documento obsoleto</b> desde el {date(k.obsoleteAt)}: {k.obsoleteReason}. Se conserva para consulta y no debe usarse.
        </div>
      )}
      {insights.length > 0 && (
        <div className="mb-6 rounded-xl border border-rose-200 bg-rose-50 p-4 text-sm text-rose-800">
          {insights.map((i) => <p key={i.id}><b>Radar:</b> {i.title}. {i.detail} → {i.recommendedAction}</p>)}
        </div>
      )}
      {read && read.pending.includes(ctx.actorId ?? "") && <ReadBanner id={k.id} version={k.version} />}
      <div className="grid gap-6 lg:grid-cols-3">
        <div className="space-y-6 lg:col-span-2">
          {(k.reviewerIds.length > 0 || events.length > 0) && (
            <FlowCard item={k} events={events} userMap={userMap} actorId={ctx.actorId ?? ""} hasPending={hasPending} pendingAuthorId={pendingAuthorId}
              canWrite={canWrite} canReview={ctx.can("knowledge.review")} canApprove={canApprove} />
          )}
          {seeDraft && (
            <Card title="Revisión pendiente de aprobación">
              <div className="mb-3 flex flex-wrap items-start justify-between gap-3 text-sm">
                <p className="text-slate-600">
                  {k.draftById ? userMap.get(k.draftById) ?? "—" : "—"} · {dateTime(k.draftAt)}{k.draftChangeNote && <span className="block text-slate-500">{k.draftChangeNote}</span>}
                  <span className="block text-xs text-slate-500">Mientras no se apruebe, quienes consultan el documento siguen viendo la versión vigente v{k.version}.</span>
                </p>
                <div className="flex flex-wrap gap-2">
                  {canApprove && !needsReview && (ownDraft
                    ? <span className="self-center text-xs text-slate-500">Otra persona debe aprobarlo: tú escribiste esta revisión</span>
                    : <ActionForm action={approveKnowledge}><input type="hidden" name="id" value={k.id} /><input type="hidden" name="revision" value="1" /><input type="hidden" name="draftAt" value={k.draftAt!.getTime()} /><SubmitButton className={btn.primary}>Aprobar revisión</SubmitButton></ActionForm>)}
                  {canWrite && !stage && <ActionForm action={discardRevision}><input type="hidden" name="id" value={k.id} /><SubmitButton className={btn.secondary} pendingText="Descartando…">Descartar revisión</SubmitButton></ActionForm>}
                </div>
              </div>
              <div className="mb-2 flex gap-1.5 text-xs">
                {VIEWS.map(([v, l]) => <Link key={v} href={`/knowledge/${k.id}${qs({ ver: v })}`} className={`rounded-full px-3 py-1 ${view === v ? "bg-[var(--ork-ink)] text-white" : "bg-white text-slate-600 ring-1 ring-slate-200"}`}>{l}</Link>)}
              </div>
              {view === "cambios" ? (
                <>
                  {k.draftTitle !== k.title && <p className="mb-2 text-sm"><span className="text-rose-700 line-through">{k.title}</span> → <span className="text-emerald-700">{k.draftTitle}</span></p>}
                  {diff ? (
                    <pre className="max-h-96 overflow-auto rounded-lg bg-slate-50 p-3 text-xs">{diff.map((l, i) => (
                      <div key={i} className={l.op === "+" ? "bg-emerald-50 text-emerald-800" : l.op === "-" ? "bg-rose-50 text-rose-800 line-through" : "text-slate-600"}>{l.op} {l.text || " "}</div>
                    ))}</pre>
                  ) : <p className="text-sm text-slate-500">El texto es muy largo para comparar línea a línea: usa las vistas Revisión y Vigente.</p>}
                </>
              ) : (
                <>
                  <p className="mb-1 text-sm font-medium">{view === "revision" ? k.draftTitle : k.title}</p>
                  <pre className="max-h-96 overflow-auto whitespace-pre-wrap rounded-lg bg-slate-50 p-3 text-sm">{(view === "revision" ? k.draftBody : k.body) || "(sin contenido)"}</pre>
                </>
              )}
            </Card>
          )}
          <Card title={editable && hasDraft ? "Editar la revisión" : "Contenido"}>
            {canWrite && stage && <p className="mb-3 rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-800">El cambio está {stage === "IN_REVIEW" ? "en revisión" : "por aprobar"}: no se edita mientras tanto. Retíralo de revisión si necesitas corregirlo.</p>}
            {editable ? (
              <ActionForm action={saveKnowledge} className="space-y-3">
                <input type="hidden" name="id" value={k.id} />
                <input type="hidden" name="version" value={k.version} />
                {k.status === "published" && <input type="hidden" name="draftAt" value={k.draftAt ? k.draftAt.getTime() : 0} />}
                <input name="title" defaultValue={hasDraft ? k.draftTitle ?? k.title : k.title} required maxLength={200} className={input} aria-label="Título" />
                <textarea name="body" defaultValue={hasDraft ? k.draftBody ?? k.body : k.body} rows={14} className={`${input} font-mono`} aria-label="Contenido" />
                <Field label={k.docCode && k.status === "published" ? "Descripción del cambio *" : "Descripción del cambio"} hint="Queda en el control de cambios del documento">
                  <input name="changeNote" maxLength={500} defaultValue={hasDraft ? k.draftChangeNote ?? "" : ""} className={input} placeholder="Qué cambió y por qué" />
                </Field>
                {k.status === "published" && <p className="text-xs text-slate-500">El documento está vigente: lo que guardes queda como revisión pendiente y no cambia lo que ven los demás hasta que otra persona la apruebe.{k.reviewerIds.length > 0 && " Después envíala a revisión."}</p>}
                <SubmitButton className={btn.secondary}>{k.status === "published" ? "Guardar revisión" : "Guardar nueva versión"}</SubmitButton>
              </ActionForm>
            ) : <pre className="whitespace-pre-wrap text-sm">{k.body}</pre>}
          </Card>
          {(videos.length > 0 || canWrite) && (
            <Card title={`Videos${videos.length ? ` · ${videos.length}` : ""}`}>
              {videos.length === 0 && <p className="mb-3 text-sm text-slate-500">Agrega un video para explicar el procedimiento (inducción, paso a paso en planta…).</p>}
              <div className="space-y-5">
                {videos.map((v) => (
                  <figure key={v.id}>
                    <video src={fileUrl(v.id)} controls playsInline preload="metadata" className="aspect-video w-full rounded-xl bg-black" />
                    <figcaption className="mt-1.5 flex items-center justify-between gap-2 text-xs text-slate-500">
                      <span className="truncate">{v.name} · {(v.size / 1048576).toFixed(1)} MB</span>
                      {canWrite && <RemoveVideoButton target={{ kind: "knowledge", itemId: k.id }} fileId={v.id} />}
                    </figcaption>
                  </figure>
                ))}
              </div>
              {canWrite && (
                <div className="mt-4 border-t border-slate-100 pt-4">
                  {mediaConfigured()
                    ? <VideoUploader target={{ kind: "knowledge", itemId: k.id }} label="Agregar video" />
                    : <p className="text-xs text-amber-700">El almacenamiento de videos aún no está configurado.</p>}
                </div>
              )}
            </Card>
          )}
          <Card title="Historial de versiones" padded={false}>
            <ul className="divide-y divide-slate-100 text-sm">
              {versions.map((v) => {
                const open = shownVersion?.id === v.id;
                return (
                  <li key={v.id} className="px-5 py-2">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span>v{v.version} · {v.title}{v.version === k.version && <span className="ml-2 text-xs text-emerald-700">actual</span>}{v.changeNote && <span className="block text-xs text-slate-500">{v.changeNote}</span>}
                        {(v.reviewedById || v.approvedById) && <span className="block text-xs text-slate-400">{v.reviewedById && `Revisó ${userMap.get(v.reviewedById) ?? "—"}`}{v.reviewedById && v.approvedById && " · "}{v.approvedById && `Aprobó ${userMap.get(v.approvedById) ?? "—"}${v.approvedAt ? ` el ${date(v.approvedAt)}` : ""}`}</span>}</span>
                      <span className="flex items-center gap-3 text-xs text-slate-400">
                        {v.createdById ? userMap.get(v.createdById) ?? "" : ""} · {dateTime(v.createdAt)}
                        <Link href={`/knowledge/${k.id}${qs({ v: open ? "" : v.id })}`} scroll={false} className="text-[var(--ork-violet)] hover:underline">{open ? "Ocultar" : "Ver"}</Link>
                      </span>
                    </div>
                    {open && (
                      <>
                        <pre className="mt-2 max-h-80 overflow-auto whitespace-pre-wrap rounded-lg bg-slate-50 p-3 text-xs">{shownVersion.body || "(sin contenido)"}</pre>
                        {canWrite && v.version !== k.version && (
                          <ActionForm action={restoreVersion} className="mt-2">
                            <input type="hidden" name="id" value={k.id} /><input type="hidden" name="versionId" value={v.id} />
                            <SubmitButton className={btn.small} pendingText="Restaurando…">Restaurar esta versión</SubmitButton>
                          </ActionForm>
                        )}
                      </>
                    )}
                  </li>
                );
              })}
            </ul>
          </Card>
        </div>
        <div className="space-y-6">
        <DistributionCard item={k} dists={dists} read={read} userMap={userMap} roles={roles} departments={departments} people={users.filter((u) => u.active)} canWrite={canWrite} />
        {canWrite && <FlowSettingsCard item={k} reviewerOptions={reviewerOptions} />}
        <Card title="Control del documento">
          {canWrite ? (
            <ActionForm action={saveDocMeta} className="space-y-3">
              <input type="hidden" name="id" value={k.id} />
              <DocFields compact processes={processes.filter((p) => p.active || p.id === k.processId)} values={k} />
              <SubmitButton className={btn.secondary}>Guardar datos</SubmitButton>
            </ActionForm>
          ) : (
            <dl className="space-y-2 text-sm">
              <div><dt className="text-xs text-slate-500">Código</dt><dd>{k.docCode ?? "—"}</dd></div>
              <div><dt className="text-xs text-slate-500">Proceso</dt><dd>{proc ? `${proc.code} · ${proc.name}` : "—"}</dd></div>
              <div><dt className="text-xs text-slate-500">Origen</dt><dd>{k.origin === "EXTERNAL" ? `Externo${k.issuer ? ` · ${k.issuer}` : ""}` : "Interno"}</dd></div>
              {k.externalRef && <div><dt className="text-xs text-slate-500">Referencia</dt><dd className="break-words">{k.externalRef}</dd></div>}
            </dl>
          )}
          {!archived && canApprove && (
            <details className="mt-4 border-t border-slate-100 pt-3 text-sm">
              <summary className="cursor-pointer text-slate-500">Marcar como obsoleto</summary>
              <ActionForm action={obsoleteDoc} className="mt-2 space-y-2">
                <input type="hidden" name="id" value={k.id} />
                <Field label="Motivo *"><input name="reason" required minLength={5} maxLength={500} className={input} placeholder="Reemplazado por…, ya no aplica…" /></Field>
                <SubmitButton className={btn.danger}>Marcar obsoleto</SubmitButton>
              </ActionForm>
            </details>
          )}
        </Card>
        <Card title="Relaciones (grafo)">
          <ul className="mb-4 space-y-2 text-sm">
            {edges.map((e) => {
              const from = nodes.get(`${e.fromType}:${e.fromId}`), to = nodes.get(`${e.toType}:${e.toId}`);
              return (
                <li key={e.id} className="flex items-start justify-between gap-2 rounded-lg bg-slate-50 px-3 py-2">
                  <span>
                    {nodeLink(e.fromType, e.fromId, from?.label)}
                    <span className="mx-1 text-xs text-slate-500">{REL[e.relation] ?? e.relation}</span>
                    {nodeLink(e.toType, e.toId, to?.label)}
                  </span>
                  {canWrite && (
                    <ActionForm action={removeRelation}>
                      <input type="hidden" name="id" value={k.id} /><input type="hidden" name="edgeId" value={e.id} />
                      <SubmitButton className="text-xs text-slate-400 hover:text-rose-600" pendingText="…" aria-label="Quitar relación">Quitar</SubmitButton>
                    </ActionForm>
                  )}
                </li>
              );
            })}
            {edges.length === 0 && <li className="text-slate-400">Sin relaciones.</li>}
          </ul>
          {canWrite && (
            <ActionForm action={addRelation} className="space-y-2 border-t border-slate-100 pt-3">
              <input type="hidden" name="id" value={k.id} />
              <Field label="Origen"><select name="source" defaultValue={self} className={input}>{[...nodes.entries()].map(([key, n]) => <option key={key} value={key}>{n.sub}: {n.label}</option>)}</select></Field>
              <Field label="Relación"><select name="relation" className={input}>{RELATIONS.map((r) => <option key={r.value} value={r.value}>{r.label}</option>)}</select></Field>
              <Field label="Destino"><select name="target" className={input}>{[...nodes.entries()].map(([key, n]) => <option key={key} value={key}>{n.sub}: {n.label}</option>)}</select></Field>
              <SubmitButton className={btn.secondary}>Agregar relación</SubmitButton>
            </ActionForm>
          )}
        </Card>
        </div>
      </div>
    </>
  );
}
