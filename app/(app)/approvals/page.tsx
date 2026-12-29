import Link from "@/components/plink";
import { requirePermission } from "@/lib/core/context";
import { canDecide, canOpenDocument, COST_DOCS, creditToday, mustBeOther, visibleReason } from "@/lib/core/approvals";
import { recordSummary, type RecordSummary } from "@/lib/apps/custom-summary";
import { getEntityOrNull } from "@/lib/core/entities";
import { orgPeople } from "@/lib/core/members";
import { ActionForm } from "@/components/action-form";
import { Badge, btn, Card, PageHeader } from "@/components/ui";
import { ago, dateTime, money } from "@/lib/ui/format";
import { decideApprovalAction } from "../entity-actions";
import { retryFollowUpAction } from "./actions";

export const metadata = { title: "Aprobaciones" };

export default async function Approvals() {
  const ctx = await requirePermission("approvals.read");
  // Bandeja: lo que le toca decidir a su rol y lo que la persona pidió (quien decide todas, ve todas)
  const mine = ctx.can("approvals.override") ? {} : { OR: [{ requiredRoleKey: ctx.role.key }, { requestedById: ctx.user.id }, { decidedById: ctx.user.id }] };
  const [pending, history, stuck, users, roles] = await Promise.all([
    ctx.db.approval.findMany({ where: { status: "PENDING", ...mine }, orderBy: { createdAt: "asc" }, take: 100 }),
    ctx.db.approval.findMany({ where: { status: { not: "PENDING" }, ...mine }, orderBy: { decidedAt: "desc" }, take: 60 }),
    // Decididas, pero con acciones que fallaron (cambio de estado, recepción…): se pueden reintentar
    ctx.db.approval.findMany({ where: { status: { not: "PENDING" }, followUpError: { not: null }, ...mine }, orderBy: { followUpAt: "desc" }, take: 30 }),
    orgPeople(ctx), ctx.db.role.findMany({ select: { key: true, name: true } }),
  ]);
  const hideCost = ctx.restricted("deny:costs");
  const roleName = (k: string) => roles.find((r) => r.key === k)?.name ?? k;
  // Documento de cada aprobación pendiente: número, contraparte, monto y líneas, para decidir sin abrirlo
  type Doc = { raw: Record<string, unknown>; title: string; hidden: boolean; noCost: boolean; party?: string; total?: number; currency?: string; lines: { description: string; quantity: number; total: number }[]; notes?: string; credit?: string; record?: RecordSummary | null };
  const docs = new Map<string, Doc | null>(await Promise.all(pending.map(async (a) => {
    const def = getEntityOrNull(a.entityType);
    const r = def ? await def.load(ctx.db, a.entityId).catch(() => null) : null;
    if (!def || !r) return [a.id, null] as const;
    // Registro del Builder: sus propios campos y líneas, no los de un documento de venta
    if (a.entityType.startsWith("x:")) {
      const hidden = !canOpenDocument(ctx, a.entityType, r);
      return [a.id, { raw: r, title: def.title(r), hidden, noCost: false, lines: [] as Doc["lines"], record: hidden ? null : await recordSummary(ctx, a.entityType.slice(2), r) }] as const;
    }
    const party = (r.supplier as { name?: string } | undefined)?.name ?? (r.customer as { name?: string } | undefined)?.name ?? (typeof r.area === "string" ? `Área: ${r.area}` : undefined);
    const lines = Array.isArray(r.lines) ? (r.lines as Record<string, unknown>[]).filter((l) => !l.kind || l.kind === "PRODUCT").map((l) => ({ description: String(l.description ?? ""), quantity: Number(l.quantity ?? 0), total: Number(l.total ?? l.subtotal ?? 0) })) : [];
    // Pedido por cupo o mora: cómo está el cliente HOY, junto al motivo original (informa, no bloquea)
    const credit = (await creditToday(ctx, a, r).catch(() => null))?.text;
    return [a.id, { raw: r, credit, title: def.title(r), hidden: !canOpenDocument(ctx, a.entityType, r), noCost: hideCost && COST_DOCS.has(a.entityType), party, total: r.total !== undefined ? Number(r.total) : undefined, currency: typeof r.currency === "string" ? r.currency : undefined, lines, notes: typeof r.notes === "string" ? r.notes : undefined }] as const;
  })));
  const userMap = new Map(users.map((u) => [u.id, u.name]));
  const visible = (a: { entityType: string }) => canOpenDocument(ctx, a.entityType);
  const shown = pending.filter((a) => visible(a) && !docs.get(a.id)?.hidden);
  // Historial: en ventas con alcance «solo lo suyo», solo documentos propios
  const scoped = ctx.restricted("scope:own:sales") ? history.filter((a) => ["quote", "sales_order", "opportunity"].includes(a.entityType)) : [];
  const ownerOf = new Map(await Promise.all(scoped.map(async (a) => [a.id, await getEntityOrNull(a.entityType)!.load(ctx.db, a.entityId).catch(() => null)] as const)));
  const past = history.filter((a) => visible(a) && (!ownerOf.has(a.id) || canOpenDocument(ctx, a.entityType, ownerOf.get(a.id) ?? { ownerId: null }))).slice(0, 30);
  const own = new Set((await Promise.all(shown.map(async (a) => ((await mustBeOther(ctx, a, docs.get(a.id)?.raw ?? null)) ? a.id : "")))).filter(Boolean));
  // Reintentar: quien puede decidir y abrir el documento (en ventas «solo lo suyo», solo los suyos)
  const retry = (await Promise.all(stuck.filter((a) => canDecide(ctx, a.requiredRoleKey) && visible(a)).map(async (a) => {
    const raw = await getEntityOrNull(a.entityType)?.load(ctx.db, a.entityId).catch(() => null);
    return raw && canOpenDocument(ctx, a.entityType, raw) ? a : null;
  }))).filter((a): a is (typeof stuck)[number] => a !== null);
  const reason = (a: { entityType: string; reason: string }) => visibleReason(ctx, a, a.reason);
  const link = (a: { entityType: string; entityId: string }) => getEntityOrNull(a.entityType)?.path(a.entityId) ?? "/approvals";

  return (
    <>
      <PageHeader title="Aprobaciones" subtitle={`Operaciones que esperan visto bueno antes de continuar. Tu rol: ${ctx.role.name}${ctx.can("approvals.override") ? " — puedes decidir todas" : " — solo decides las de tu rol"}.`} />
      <div className="space-y-3">
        {shown.map((a) => (
          <Card key={a.id}>
            {(() => { const d = docs.get(a.id); return (
            <div className="grid gap-4 lg:grid-cols-[1fr_auto]">
              <div className="min-w-0">
                <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
                  <Link href={link(a)} className="font-display text-xl uppercase tracking-tight text-[var(--ork-purple)] hover:underline">{d?.title ?? reason(a)}</Link>
                  {d?.total !== undefined && !d.noCost && <span className="text-lg font-semibold tabular-nums">{money(d.total, d.currency)}</span>}
                  {d?.party && <span className="text-sm text-slate-600">{d.party}</span>}
                </div>
                <p className="mt-1 whitespace-pre-line text-sm text-slate-700">{reason(a)}</p>
                {d?.credit && <p className={`mt-1 text-sm font-medium ${d.credit.includes("supera") || d.credit.includes("tiene facturas") ? "text-rose-700" : "text-emerald-700"}`}>{d.credit}</p>}
                <p className="mt-1 text-xs text-slate-500">Debe aprobar: <Badge tone="amber">{roleName(a.requiredRoleKey)}</Badge> · solicitado por <b>{a.requestedById ? userMap.get(a.requestedById) ?? "—" : "Workezt"}</b> · {ago(a.createdAt)}</p>
                {d?.record && (
                  <div className="mt-3 text-sm">
                    <p className="text-slate-600">{d.record.object}{d.record.title ? ` · ${d.record.title}` : ""} · en {d.record.status}</p>
                    {d.record.fields.length > 0 && <dl className="mt-2 grid gap-x-6 gap-y-1.5 sm:grid-cols-2">{d.record.fields.map((f) => <div key={f.label} className="min-w-0"><dt className="text-xs text-slate-500">{f.label}</dt><dd className="line-clamp-3 break-words">{f.value}</dd></div>)}</dl>}
                    {d.record.lines.length > 0 && (
                      <ul className="mt-3 divide-y divide-slate-100 rounded-lg border border-slate-200">
                        {d.record.moreLines > 0 && <li className="px-3 py-1.5 text-xs text-slate-500">{d.record.moreLines === 1 ? "1 línea anterior" : `${d.record.moreLines} líneas anteriores`}…</li>}
                        {d.record.lines.map((l, i) => <li key={i} className="px-3 py-1.5">{l}</li>)}
                      </ul>
                    )}
                  </div>
                )}
                {d && d.lines.length > 0 && (
                  <ul className="mt-3 divide-y divide-slate-100 rounded-lg border border-slate-200 text-sm">
                    {d.lines.slice(0, 5).map((l, i) => (
                      <li key={i} className="flex justify-between gap-3 px-3 py-1.5"><span className="truncate">{l.description}</span><span className="shrink-0 tabular-nums text-slate-600">{l.quantity.toLocaleString("es-CO")}{d.noCost ? "" : ` · ${money(l.total, d.currency)}`}</span></li>
                    ))}
                    {d.lines.length > 5 && <li className="px-3 py-1.5 text-xs text-slate-500">y {d.lines.length - 5} línea(s) más…</li>}
                  </ul>
                )}
                {d?.notes && <p className="mt-2 text-xs italic text-slate-500">Nota: {d.notes}</p>}
              </div>
              {canDecide(ctx, a.requiredRoleKey) ? (
                <ActionForm action={decideApprovalAction} className="flex flex-col gap-2 lg:w-64">
                  <input type="hidden" name="approvalId" value={a.id} />
                  <textarea name="comment" rows={2} placeholder="Comentario (obligatorio si rechazas)" aria-label="Comentario" className="rounded-lg border border-slate-300 px-3 py-1.5 text-sm" />
                  <div className="flex gap-2">
                    <button name="decision" value="reject" className={`${btn.danger} flex-1`}>Rechazar</button>
                    {!own.has(a.id) && <button name="decision" value="approve" className={`${btn.primary} flex-1`}>Aprobar</button>}
                  </div>
                  {own.has(a.id) && <p className="text-xs text-slate-500">Es tu solicitud: la aprueba otra persona.</p>}
                  <Link href={link(a)} className="text-center text-xs text-[var(--ork-violet)] hover:underline">Abrir documento completo →</Link>
                </ActionForm>
              ) : <Badge>Esperando a {roleName(a.requiredRoleKey)}</Badge>}
            </div>
            ); })()}
          </Card>
        ))}
        {shown.length === 0 && <p className="py-6 text-center text-sm text-slate-400">No hay aprobaciones pendientes.</p>}
      </div>
      {retry.length > 0 && (
        <>
          <h2 className="mb-3 mt-10 text-sm font-semibold text-slate-700">Decididas con acciones pendientes</h2>
          <div className="space-y-3">
            {retry.map((a) => (
              <Card key={a.id}>
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="min-w-0">
                    <Link href={link(a)} className="font-medium hover:underline">{reason(a)}</Link>
                    <p className="mt-1 text-sm text-rose-700">{a.status === "APPROVED" ? "Aprobado" : "Rechazado"}, pero falló: {visibleReason(ctx, a, a.followUpError ?? "")}</p>
                    <p className="mt-1 text-xs text-slate-500">{a.decidedById && userMap.get(a.decidedById)} · {dateTime(a.decidedAt)}</p>
                  </div>
                  <ActionForm action={retryFollowUpAction}>
                    <input type="hidden" name="approvalId" value={a.id} />
                    <button className={btn.primary}>Reintentar</button>
                  </ActionForm>
                </div>
              </Card>
            ))}
          </div>
        </>
      )}
      <h2 className="mb-3 mt-10 text-sm font-semibold text-slate-700">Historial</h2>
      <Card padded={false}>
        <ul className="divide-y divide-slate-100 text-sm">
          {past.map((a) => (
            <li key={a.id} className="flex flex-wrap justify-between gap-2 px-5 py-2.5">
              <span className="min-w-0"><Link href={link(a)} className="hover:underline">{reason(a)}</Link>{a.comment && <span className="block text-xs text-slate-500">{visibleReason(ctx, a, a.comment)}</span>}{a.followUpError && <span className="block text-xs text-rose-700">Falló: {visibleReason(ctx, a, a.followUpError)}</span>}</span>
              <span className="text-xs text-slate-500"><Badge tone={a.status === "APPROVED" ? "emerald" : a.status === "CANCELED" ? "slate" : "rose"}>{a.status === "APPROVED" ? "Aprobada" : a.status === "CANCELED" ? "Anulada" : "Rechazada"}</Badge> {a.decidedById && userMap.get(a.decidedById)} · {dateTime(a.decidedAt)}</span>
            </li>
          ))}
          {past.length === 0 && <li className="px-5 py-4 text-slate-400">Sin historial.</li>}
        </ul>
      </Card>
    </>
  );
}
