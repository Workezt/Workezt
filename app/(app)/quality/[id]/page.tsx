import Link from "@/components/plink";
import { notFound } from "next/navigation";
import { requireModule } from "@/lib/core/context";
import { orgPeople, orgUsers } from "@/lib/core/members";
import { isOverdue, NC_PHASE_LABEL, NC_PHASE_TONE, NC_SOURCE, ncActions, ncPhase } from "@/lib/apps/quality";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { Badge, btn, Card, Field, input, PageHeader, SEVERITY_LABEL, SEVERITY_TONE } from "@/components/ui";
import { date, dateTime } from "@/lib/ui/format";
import { addNcAction, closeNc, reopenNc, toggleNcAction } from "../actions";

export const metadata = { title: "No conformidad" };

export default async function NonconformityDetail({ params }: PageProps<"/quality/[id]">) {
  const ctx = await requireModule("quality", "quality.read");
  const { id } = await params;
  const nc = await ctx.db.nonconformity.findFirst({ where: { id }, include: { supplier: { select: { id: true, name: true } } } });
  if (!nc) notFound();
  const [actions, product, users, people, history] = await Promise.all([
    ncActions(ctx, nc.id),
    nc.productId ? ctx.db.product.findFirst({ where: { id: nc.productId }, select: { name: true, sku: true } }) : null,
    orgUsers(ctx), orgPeople(ctx),
    ctx.db.activity.findMany({ where: { entityType: NC_SOURCE, entityId: nc.id }, orderBy: { createdAt: "desc" }, take: 50 }),
  ]);
  const name = new Map(people.map((p) => [p.id, p.name]));
  const phase = ncPhase(nc.status, actions);
  const canWrite = ctx.can("quality.write");
  const open = nc.status !== "closed";

  return (
    <>
      <PageHeader title={`${nc.code} · ${nc.title}`} crumbs={[{ label: "Calidad", href: "/quality" }, { label: nc.code }]}
        subtitle={<span className="flex flex-wrap items-center gap-2">
          <Badge tone={SEVERITY_TONE[nc.severity]}>Severidad {SEVERITY_LABEL[nc.severity] ?? nc.severity}</Badge>
          <Badge tone={NC_PHASE_TONE[phase]}>{NC_PHASE_LABEL[phase]}</Badge>
          <span>Registrada el {date(nc.createdAt)}</span>
        </span>} />
      <div className="grid gap-6 lg:grid-cols-3">
        <div className="space-y-6 lg:col-span-2">
          <Card title="Detalle">
            <dl className="grid gap-3 text-sm sm:grid-cols-2">
              <div><dt className="text-xs text-slate-500">Proveedor</dt><dd>{nc.supplier ? <Link href={`/purchasing/suppliers/${nc.supplier.id}`} className="hover:underline">{nc.supplier.name}</Link> : "—"}</dd></div>
              <div><dt className="text-xs text-slate-500">Producto</dt><dd>{product ? `${product.name}${product.sku ? ` (${product.sku})` : ""}` : "—"}</dd></div>
            </dl>
            {nc.description && <p className="mt-4 whitespace-pre-wrap text-sm text-slate-700">{nc.description}</p>}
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
              {phase === "to_verify" ? (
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
