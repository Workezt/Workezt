import { notFound } from "next/navigation";
import Link from "@/components/plink";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { RowAction } from "@/components/row-action";
import { Badge, btn, Card, Field, input, PageHeader } from "@/components/ui";
import { coDay } from "@/lib/apps/sst/dates";
import {
  AWAITING, canDecide, canEdit, canHost, canOperate, evaluate, sees, fullName, INSIDE, passed, POINT_LABEL, POLICY_LABEL, statusOf, VISITOR_STATUS,
  type Approval, type Equipment, type Evidence, type PointKey, type VisitEvent,
} from "@/lib/apps/visits/engine";
import { visitsPage } from "../_access";
import { coDateTime, coTime, directory, OutcomeBanner, PRIORITY_TONE, StatusBadge } from "../_ui";
import {
  addVisitEquipment, addVisitNote, cancelVisitAction, decideVisit, exitVisit, finishVisit, noShowVisit, passVisit, receiveVisit, revokeVisit,
} from "../actions";

export const metadata = { title: "Visita" };

const APPROVAL_LABEL: Record<string, { l: string; tone: string }> = {
  PENDING: { l: "Pendiente", tone: "amber" }, APPROVED: { l: "Autorizado", tone: "emerald" }, DENIED: { l: "Rechazado", tone: "rose" }, REVOKED: { l: "Revocado", tone: "rose" },
};

export default async function VisitDetail({ params, searchParams }: PageProps<"/visits/[id]">) {
  const { ctx, actor } = await visitsPage();
  const { id } = await params;
  const sp = await searchParams;
  const v = await ctx.db.visit.findFirst({ where: { id }, include: { site: true, visitor: true } });
  if (!v || !sees(actor, v, v.site)) notFound();
  const { userName, deptName } = await directory(ctx);
  const status = statusOf(v);
  const op = canOperate(actor, v.site), host = canHost(actor, v), dec = canDecide(actor, v, v.site), edit = canEdit(actor, v, v.site);
  const ap = v.approvals as Partial<Record<PointKey, Approval>>;
  const equipment = v.equipment as Equipment[];
  const events = v.events as VisitEvent[];
  const notes = v.notes as VisitEvent[];
  const evidence = v.evidence as Evidence;
  const insideNow = op ? await ctx.db.visit.count({ where: { siteId: v.siteId, status: { in: INSIDE }, id: { not: v.id } } }) : 0;
  const info = { today: coDay(), insideAtSite: insideNow, capacity: v.site.capacity };
  const points: PointKey[] = ["entry", "host"];
  const closed = ["CANCELLED", "NO_SHOW", "LEFT"].includes(status);
  const pendingPoint = points.find((k) => ap[k]?.s === "PENDING");
  const outcome = typeof sp.o === "string" && typeof sp.t === "string" ? { level: sp.o, title: sp.t, detail: typeof sp.d === "string" ? sp.d : "" } : null;
  const canPass = op && !!v.arrivedAt && !closed && !passed(v, "host") && !AWAITING.includes(status);

  return (
    <div className="space-y-6">
      <PageHeader title={fullName(v)} crumbs={[{ label: "Visitas", href: "/visits" }, { label: "Agenda", href: "/visits/agenda" }, { label: v.code }]}
        subtitle={<span className="flex flex-wrap items-center gap-2"><StatusBadge status={status} /> {v.code} · {coDateTime(v.scheduledAt)} · {v.site.name}
          {v.origin === "WALK_IN" && <Badge tone="cyan">Sin cita</Badge>}{v.priority !== "MEDIA" && <Badge tone={PRIORITY_TONE[v.priority]}>Prioridad {v.priority.toLowerCase()}</Badge>}</span>}
        actions={<>
          {edit && <Link href={`/visits/new?edit=${v.id}`} className={btn.secondary}>Editar</Link>}
          {op && status === "SCHEDULED" && <RowAction action={noShowVisit} fields={{ id: v.id }} label="No se presentó" />}
        </>} />

      {outcome && <OutcomeBanner level={outcome.level} title={outcome.title} detail={outcome.detail} />}
      {typeof sp.warn === "string" && <OutcomeBanner level="warn" title="Visita agendada, con una advertencia" detail={sp.warn} />}

      {/* Lo que toca hacer ahora */}
      {!closed && (
        <Card title="Siguiente paso">
          <div className="space-y-4">
            {op && status === "SCHEDULED" && (
              <div className="flex flex-wrap items-center justify-between gap-3">
                <p className="text-sm text-slate-600">Cuando la persona llegue, registra su documento, firma y equipos.</p>
                <Link href={`/visits/checkin?visit=${v.id}`} className={btn.primary}>Registrar ingreso</Link>
              </div>
            )}
            {dec && pendingPoint && (
              <div className="space-y-3 rounded-xl border border-amber-200 bg-amber-50/60 p-4">
                <p className="font-medium text-amber-900">{fullName(v)} espera autorización: {POINT_LABEL[pendingPoint].toLowerCase()}.</p>
                <div className="flex flex-wrap items-start gap-3">
                  <ActionForm action={decideVisit}>
                    <input type="hidden" name="id" value={v.id} /><input type="hidden" name="point" value={pendingPoint} /><input type="hidden" name="approve" value="1" />
                    <SubmitButton className={btn.primary} pendingText="Autorizando…">Autorizar</SubmitButton>
                  </ActionForm>
                  <ActionForm action={decideVisit} className="flex flex-1 flex-wrap items-start gap-2">
                    <input type="hidden" name="id" value={v.id} /><input type="hidden" name="point" value={pendingPoint} /><input type="hidden" name="approve" value="0" />
                    <input name="reason" placeholder="Motivo del rechazo" className={`${input} min-w-48 flex-1`} />
                    <SubmitButton className={btn.danger} pendingText="Rechazando…">Rechazar</SubmitButton>
                  </ActionForm>
                </div>
              </div>
            )}
            {op && AWAITING.includes(status) && !dec && <p className="text-sm text-amber-800">Esperando la respuesta del anfitrión o del departamento. Cuando respondan podrás dejarlo pasar.</p>}
            {canPass && (
              <ActionForm action={passVisit} className="flex flex-wrap items-center justify-between gap-3">
                <input type="hidden" name="id" value={v.id} />
                <p className="text-sm text-slate-600">{passed(v, "entry") ? "Ya ingresó. Confirma cuando vaya hacia el anfitrión." : "Llegó. Revisa el estado de los puntos y déjalo pasar."}</p>
                <SubmitButton className={btn.primary} pendingText="Verificando…">Dejar pasar</SubmitButton>
              </ActionForm>
            )}
            {host && status === "ON_THE_WAY" && (
              <ActionForm action={receiveVisit} className="flex flex-wrap items-center justify-between gap-3">
                <input type="hidden" name="id" value={v.id} />
                <p className="text-sm text-slate-600">Va en camino desde {coTime(passed(v, "host")?.at)}. Confírmalo cuando llegue contigo.</p>
                <SubmitButton className={btn.primary}>Confirmar que llegó</SubmitButton>
              </ActionForm>
            )}
            {host && status === "RECEIVED" && (
              <ActionForm action={finishVisit} className="flex flex-wrap items-center justify-between gap-3">
                <input type="hidden" name="id" value={v.id} />
                <p className="text-sm text-slate-600">En atención desde {coTime(v.receivedAt)}. Al terminar, recepción registrará la salida.</p>
                <SubmitButton className={btn.primary}>Terminar atención</SubmitButton>
              </ActionForm>
            )}
            {op && v.arrivedAt && (
              <details className="rounded-xl border border-slate-200 p-4" open={status === "FINISHED" || status === "REJECTED"}>
                <summary className="cursor-pointer text-sm font-medium text-slate-900">Registrar salida</summary>
                <ActionForm action={exitVisit} className="mt-3 space-y-3">
                  <input type="hidden" name="id" value={v.id} />
                  {equipment.length > 0 && (
                    <div className="space-y-2">
                      <p className="text-xs text-slate-500">Confirma cuántas unidades salen de cada equipo. Si hay diferencia, escribe qué pasó.</p>
                      {equipment.map((e) => (
                        <label key={e.id} className="flex items-center justify-between gap-3 text-sm">
                          <span>{e.desc}{e.serial ? ` · ${e.serial}` : ""} <span className="text-slate-500">(entró {e.qty})</span></span>
                          <input type="number" name={`out.${e.id}`} min={0} max={999} defaultValue={e.qty} className={`${input} w-24`} />
                        </label>
                      ))}
                    </div>
                  )}
                  <Field label="Observación"><input name="note" className={input} placeholder={equipment.length ? "Obligatoria si los equipos no coinciden" : "Opcional"} /></Field>
                  <SubmitButton className={btn.primary}>Registrar salida</SubmitButton>
                </ActionForm>
              </details>
            )}
            {!op && !host && !(dec && pendingPoint) && <p className="text-sm text-slate-600">{status === "SCHEDULED" ? "Recepción registrará el ingreso cuando la persona llegue; recibirás un aviso." : "Sin acciones pendientes para ti."}</p>}
          </div>
        </Card>
      )}

      <div className="grid gap-6 lg:grid-cols-3">
        <div className="space-y-6 lg:col-span-2">
          <Card title="Puntos de control">
            <ul className="space-y-3">
              {points.map((k) => {
                const p = passed(v, k);
                const e = closed || p ? null : evaluate(v, v.visitor, k, info);
                const a = ap[k];
                return (
                  <li key={k} className="flex flex-wrap items-start justify-between gap-3 rounded-xl border border-slate-200 p-3">
                    <div>
                      <p className="font-medium text-slate-900">{POINT_LABEL[k]}</p>
                      <p className="text-xs text-slate-500">Política: {POLICY_LABEL[k === "entry" ? v.entryPolicy : v.hostPolicy]}</p>
                      {p && <p className="mt-1 text-sm text-emerald-700">✓ Confirmado {coTime(p.at)} por {userName(p.by)} · {p.point}</p>}
                      {e && <p className={`mt-1 text-sm ${e.level === "ok" ? "text-emerald-700" : e.level === "bad" ? "text-rose-700" : e.level === "warn" ? "text-amber-800" : "text-slate-600"}`}>{e.msg}</p>}
                      {a && <p className="mt-1 text-xs text-slate-500">Autorización: <Badge tone={APPROVAL_LABEL[a.s].tone}>{APPROVAL_LABEL[a.s].l}</Badge> {a.by && `· ${userName(a.by)}`} · {coTime(a.at)}{a.r ? ` · ${a.r}` : ""}</p>}
                    </div>
                    {dec && !p && !closed && a?.s !== "REVOKED" && a?.s !== "DENIED" && (
                      <ActionForm action={revokeVisit} className="flex items-start gap-2">
                        <input type="hidden" name="id" value={v.id} /><input type="hidden" name="point" value={k} />
                        <input name="reason" placeholder="Motivo" className={`${input} w-40`} aria-label="Motivo de la revocación" />
                        <SubmitButton className={btn.small} pendingText="…">Revocar</SubmitButton>
                      </ActionForm>
                    )}
                  </li>
                );
              })}
            </ul>
          </Card>

          <Card title="Equipos">
            {equipment.length === 0 ? <p className="text-sm text-slate-500">{v.expectedEquipment ? `Se esperaba: ${v.expectedEquipment}.` : "No registró equipos."}</p> : (
              <ul className="divide-y divide-slate-100 text-sm">
                {equipment.map((e) => (
                  <li key={e.id} className="flex justify-between py-2">
                    <span>{e.desc}{e.serial ? <span className="text-slate-500"> · Serie {e.serial}</span> : null}</span>
                    <span className={e.out != null && e.out !== e.qty ? "font-medium text-rose-700" : "text-slate-600"}>Entró {e.qty}{e.out != null ? ` · Salió ${e.out}` : ""}</span>
                  </li>
                ))}
              </ul>
            )}
            {op && v.arrivedAt && !v.exitAt && (
              <ActionForm action={addVisitEquipment} className="mt-3 flex flex-wrap items-start gap-2">
                <input type="hidden" name="id" value={v.id} />
                <input name="desc" placeholder="Equipo" className={`${input} min-w-40 flex-1`} aria-label="Equipo" />
                <input name="serial" placeholder="Serie" className={`${input} w-32`} aria-label="Serie" />
                <input name="qty" type="number" min={1} defaultValue={1} className={`${input} w-20`} aria-label="Cantidad" />
                <SubmitButton className={btn.small}>Agregar</SubmitButton>
              </ActionForm>
            )}
            {v.exitNote && <p className="mt-3 text-sm text-slate-600">Observación de salida: {v.exitNote}</p>}
          </Card>

          <Card title="Bitácora">
            <ol className="space-y-2 text-sm">
              {[...events].reverse().map((e, i) => (
                <li key={i} className="flex gap-3"><span className="w-28 shrink-0 text-xs text-slate-500">{coDateTime(e.at)}</span><span>{e.t} <span className="text-slate-500">· {userName(e.by)}</span></span></li>
              ))}
            </ol>
          </Card>
        </div>

        <div className="space-y-6">
          <Card title="Detalle">
            <dl className="space-y-2 text-sm">
              <Row k="Atiende" v={`${userName(v.hostId)}${v.substituteId ? ` (suplente: ${userName(v.substituteId)})` : ""}`} />
              <Row k="Departamento" v={deptName(v.departmentId)} />
              <Row k="Motivo" v={v.reason} />
              <Row k="Duración" v={`${v.durationMin} min`} />
              {v.company && <Row k="Empresa" v={v.company} />}
              {v.plate && <Row k="Placa" v={v.plate} />}
              {(op || actor.manage) && v.docNumber && <Row k="Documento" v={`${v.docType ?? ""} ${v.docNumber}`} />}
              {v.escort && <Row k="Acompañamiento" v="Requerido" />}
              {v.requireEpsArl && <Row k="EPS y ARL" v={v.visitor ? `${v.visitor.eps ?? "—"} · ${v.visitor.arl ?? "—"}` : "Exigidas"} />}
              {v.arrivedAt && <Row k="Llegó" v={`${coTime(v.arrivedAt)} · ${v.arrivalPoint ?? ""}`} />}
              {v.exitAt && <Row k="Salió" v={coTime(v.exitAt)} />}
              {v.cancelledAt && <Row k="Cancelada" v={`${coDateTime(v.cancelledAt)}${v.cancelReason ? ` · ${v.cancelReason}` : ""}`} />}
            </dl>
            {v.visitor && (op || actor.manage) && (
              <p className="mt-3 text-sm">
                <Link href={`/visits/visitors/${v.visitor.id}`} className="font-medium text-[var(--ork-violet)]">Ver perfil del visitante</Link>
                {v.visitor.status !== "ACTIVE" && <> · <Badge tone="rose">{VISITOR_STATUS[v.visitor.status as keyof typeof VISITOR_STATUS]}</Badge></>}
              </p>
            )}
          </Card>

          <Card title="Recomendaciones">
            {v.recommendation && <p className="text-sm text-slate-700">{v.recommendation}</p>}
            {notes.map((n, i) => <p key={i} className="mt-2 text-sm text-slate-700">{n.t} <span className="text-xs text-slate-500">· {userName(n.by)} · {coTime(n.at)}</span></p>)}
            {!v.recommendation && notes.length === 0 && <p className="text-sm text-slate-500">Sin recomendaciones.</p>}
            {!closed && (
              <ActionForm action={addVisitNote} className="mt-3 flex gap-2">
                <input type="hidden" name="id" value={v.id} />
                <input name="note" placeholder="Agregar recomendación" className={input} aria-label="Recomendación" />
                <SubmitButton className={btn.small}>Agregar</SubmitButton>
              </ActionForm>
            )}
          </Card>

          {op && (evidence.signature || evidence.photoId || evidence.docPhotoId || evidence.consentAt) && (
            <Card title="Evidencia del ingreso">
              <p className="mb-3 text-xs text-slate-500">Solo la ven recepción de esta sede y la administración de Visitas.</p>
              <div className="space-y-3">
                {evidence.consentAt && <p className="text-sm text-slate-700">Aceptó el aviso de privacidad: {coDateTime(evidence.consentAt)}</p>}
                {evidence.photoId && <a href={`/files/${evidence.photoId}`} target="_blank" rel="noreferrer" className="block text-sm font-medium text-[var(--ork-violet)]">Foto del visitante</a>}
                {evidence.docPhotoId && <a href={`/files/${evidence.docPhotoId}`} target="_blank" rel="noreferrer" className="block text-sm font-medium text-[var(--ork-violet)]">Foto del documento</a>}
                {evidence.signature && (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img src={evidence.signature} alt="Firma del visitante" className="h-24 w-full rounded-lg border border-slate-200 bg-white object-contain" />
                )}
              </div>
            </Card>
          )}

          {edit && !v.arrivedAt && (
            <Card title="Cancelar visita">
              <ActionForm action={cancelVisitAction} className="space-y-2">
                <input type="hidden" name="id" value={v.id} />
                <input name="reason" placeholder="Motivo (opcional)" className={input} aria-label="Motivo de la cancelación" />
                <SubmitButton className={btn.danger} pendingText="Cancelando…">Cancelar visita</SubmitButton>
              </ActionForm>
            </Card>
          )}
        </div>
      </div>
    </div>
  );
}

function Row({ k, v }: { k: string; v: string }) {
  return <div className="flex justify-between gap-3"><dt className="text-slate-500">{k}</dt><dd className="text-right text-slate-900">{v}</dd></div>;
}
