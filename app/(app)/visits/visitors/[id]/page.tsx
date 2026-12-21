import { notFound } from "next/navigation";
import Link from "@/components/plink";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { RowAction } from "@/components/row-action";
import { Badge, btn, Card, Field, input, PageHeader } from "@/components/ui";
import { coDay } from "@/lib/apps/sst/dates";
import { DOC_TYPES, fullName, operatesSite, RELATIONS, VISITOR_STATUS, type Permit } from "@/lib/apps/visits/engine";
import { visitsPage } from "../../_access";
import { coDate, coDateTime, directory, StatusBadge } from "../../_ui";
import { addPermitAction, revokePermitAction, saveVisitorAction, setVisitorStatusAction } from "../../actions";

export const metadata = { title: "Perfil del visitante" };

const TONE: Record<string, string> = { ACTIVE: "emerald", RESTRICTED: "amber", BLOCKED: "rose" };

export default async function VisitorProfile({ params }: PageProps<"/visits/visitors/[id]">) {
  const { ctx, actor } = await visitsPage("reception");
  const { id } = await params;
  const isNew = id === "new";
  const allSites = await ctx.db.visitSite.findMany({ orderBy: { name: "asc" } });
  const mine = actor.manage ? undefined : allSites.filter((s) => operatesSite(actor, s)).map((s) => s.id);
  const p = isNew ? null : await ctx.db.visitor.findFirst({ where: { id }, include: { visits: { where: mine ? { siteId: { in: mine } } : {}, include: { site: { select: { name: true } } }, orderBy: { scheduledAt: "desc" }, take: 50 } } });
  if (!isNew && !p) notFound();
  const { userName, deptName, units } = await directory(ctx);
  const sites = allSites;
  const site = new Map(sites.map((s) => [s.id, s.name]));
  const history = (p?.statusHistory ?? []) as { status: string; from?: string; reason: string; by: string; at: string }[];
  const permits = (p?.permits ?? []) as Permit[];
  const today = coDay();

  return (
    <div className="space-y-6">
      <PageHeader title={p ? fullName(p) : "Nuevo perfil"} crumbs={[{ label: "Visitas", href: "/visits" }, { label: "Visitantes", href: "/visits/visitors" }, { label: p ? fullName(p) : "Nuevo" }]}
        subtitle={p && <span className="flex items-center gap-2"><Badge tone={TONE[p.status]}>{VISITOR_STATUS[p.status as keyof typeof VISITOR_STATUS]}</Badge> {p.docType} {p.docNumber} · {p.relation}</span>} />
      <div className="grid gap-6 lg:grid-cols-3">
        <div className="space-y-6 lg:col-span-2">
          <Card title="Datos">
            <ActionForm action={saveVisitorAction} className="space-y-4">
              {p && <input type="hidden" name="id" value={p.id} />}
              <div className="grid gap-4 md:grid-cols-2">
                <Field label="Documento">
                  <div className="flex gap-2">
                    <select name="docType" defaultValue={p?.docType ?? "CC"} className={`${input} w-24`}>{DOC_TYPES.map((d) => <option key={d}>{d}</option>)}</select>
                    <input name="docNumber" required defaultValue={p?.docNumber} className={input} />
                  </div>
                </Field>
                <Field label="Relación"><select name="relation" defaultValue={p?.relation ?? "Visitante"} className={input}>{RELATIONS.map((r) => <option key={r}>{r}</option>)}</select></Field>
                <Field label="Nombres"><input name="firstName" required defaultValue={p?.firstName} className={input} /></Field>
                <Field label="Apellidos"><input name="lastName" required defaultValue={p?.lastName} className={input} /></Field>
                <Field label="Empresa"><input name="company" defaultValue={p?.company ?? ""} className={input} /></Field>
                <Field label="Celular"><input name="phone" defaultValue={p?.phone ?? ""} className={input} /></Field>
                <Field label="Correo"><input type="email" name="email" defaultValue={p?.email ?? ""} className={input} /></Field>
                <Field label="Placa"><input name="plate" defaultValue={p?.plate ?? ""} className={input} /></Field>
                <Field label="EPS"><input name="eps" defaultValue={p?.eps ?? ""} className={input} /></Field>
                <Field label="ARL"><input name="arl" defaultValue={p?.arl ?? ""} className={input} /></Field>
              </div>
              <SubmitButton className={btn.primary}>{p ? "Guardar" : "Crear perfil"}</SubmitButton>
            </ActionForm>
          </Card>

          {p && (
            <Card title={`Visitas (${p.visits.length})`}>
              {p.visits.length === 0 ? <p className="text-sm text-slate-500">Aún no tiene visitas.</p> : (
                <ul className="divide-y divide-slate-100 text-sm">
                  {p.visits.map((v) => (
                    <li key={v.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
                      <span><Link href={`/visits/${v.id}`} className="font-medium text-slate-900 hover:text-[var(--ork-violet)]">{coDateTime(v.scheduledAt)}</Link> <span className="text-slate-500">· {v.site.name} · {userName(v.hostId)} · {v.reason}</span></span>
                      <StatusBadge status={v.status} />
                    </li>
                  ))}
                </ul>
              )}
            </Card>
          )}
        </div>

        {p && (
          <div className="space-y-6">
            <Card title="Estado de seguridad">
              <p className="text-sm text-slate-600">Bloqueado o restringido impide el ingreso aunque tenga cita, permiso o prioridad alta.</p>
              {actor.manage ? (
                <ActionForm action={setVisitorStatusAction} className="mt-3 space-y-2">
                  <input type="hidden" name="id" value={p.id} />
                  <select name="status" defaultValue={p.status} className={input} aria-label="Estado">{Object.entries(VISITOR_STATUS).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select>
                  <input name="reason" required placeholder="Motivo del cambio" className={input} aria-label="Motivo" />
                  <SubmitButton className={btn.secondary}>Cambiar estado</SubmitButton>
                </ActionForm>
              ) : <p className="mt-2 text-xs text-slate-500">Solo la administración de Visitas cambia el estado.</p>}
              {history.length > 0 && (
                <ol className="mt-4 space-y-2 text-xs text-slate-600">
                  {[...history].reverse().map((h, i) => <li key={i}><b>{VISITOR_STATUS[h.status as keyof typeof VISITOR_STATUS]}</b> · {h.reason} · {userName(h.by)} · {coDate(h.at)}</li>)}
                </ol>
              )}
            </Card>

            <Card title="Permisos de ingreso sin cita">
              <p className="text-sm text-slate-600">Para proveedores o contratistas frecuentes: entran sin cita en la sede indicada hasta la fecha límite.</p>
              <ul className="mt-3 space-y-2 text-sm">
                {permits.map((pm) => {
                  const live = !pm.revokedAt && pm.validTo >= today;
                  return (
                    <li key={pm.id} className="flex items-start justify-between gap-2">
                      <span className={live ? "" : "text-slate-400 line-through"}>{site.get(pm.siteId) ?? "Sede"}{pm.departmentId ? ` · ${deptName(pm.departmentId)}` : ""} · hasta {pm.validTo} · {pm.reason}</span>
                      {live && actor.manage && <RowAction action={revokePermitAction} fields={{ id: p.id, permitId: pm.id }} label="Revocar" />}
                    </li>
                  );
                })}
                {permits.length === 0 && <li className="text-slate-500">Sin permisos.</li>}
              </ul>
              {actor.manage && sites.length > 0 && (
                <ActionForm action={addPermitAction} className="mt-3 space-y-2">
                  <input type="hidden" name="id" value={p.id} />
                  <select name="siteId" className={input} aria-label="Sede">{sites.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</select>
                  <select name="departmentId" className={input} aria-label="Departamento"><option value="">Cualquier departamento</option>{units.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}</select>
                  <input type="date" name="validTo" min={today} required className={input} aria-label="Válido hasta" />
                  <input name="reason" required placeholder="Motivo (p. ej. Contrato de mantenimiento)" className={input} aria-label="Motivo" />
                  <SubmitButton className={btn.secondary}>Dar permiso</SubmitButton>
                </ActionForm>
              )}
            </Card>
          </div>
        )}
      </div>
    </div>
  );
}
