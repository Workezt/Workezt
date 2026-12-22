import NextLink from "next/link";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { Badge, btn, Card, Field, input } from "@/components/ui";
import { date, dateTime } from "@/lib/ui/format";
import { DIST_KINDS, FLOW_ACTIONS, type ReadState } from "@/lib/apps/knowledge";
import { addDist, confirmRead, removeDist, reviewDoc, saveFlow, sendToReview, withdrawFromReview } from "../actions";

type FlowItem = {
  id: string; status: string; version: number; reviewerIds: string[]; reviewStage: string | null; reviewSubmittedById: string | null;
  reviewSubmittedAt: Date | null; reviewedById: string | null; reviewedAt: Date | null; readReminderDays: number;
};
type FlowEvent = { id: string; version: number; action: string; actorId: string | null; note: string | null; createdAt: Date };

/** Aviso para quien debe leer el documento: confirma la lectura de la versión que tiene en pantalla. */
export function ReadBanner({ id, version }: { id: string; version: number }) {
  return (
    <div role="status" className="mb-6 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[var(--ork-violet)]/30 bg-[var(--ork-violet)]/5 px-4 py-3 text-sm">
      <span><b>Este documento está en tu lista de lectura</b> (versión v{version}). Léelo completo y confirma que lo leíste y lo entendiste.</span>
      <ActionForm action={confirmRead}>
        <input type="hidden" name="id" value={id} /><input type="hidden" name="version" value={version} />
        <SubmitButton className={btn.primary} pendingText="Confirmando…">Leí y entendí</SubmitButton>
      </ActionForm>
    </div>
  );
}

const STEPS = [["edit", "Elaboración"], ["IN_REVIEW", "Revisión"], ["TO_APPROVE", "Aprobación"], ["done", "Vigente"]] as const;

/** Estado del flujo autor → revisor → aprobador, acciones del paso actual y línea de tiempo. */
export function FlowCard({ item, events, userMap, actorId, hasPending, pendingAuthorId, canWrite, canReview }: {
  item: FlowItem; events: FlowEvent[]; userMap: Map<string, string>; actorId: string; hasPending: boolean; pendingAuthorId: string | null;
  canWrite: boolean; canReview: boolean; canApprove: boolean;
}) {
  const stage = item.reviewStage;
  const name = (u: string | null) => (u ? userMap.get(u) ?? "—" : "—");
  const current = stage ?? (hasPending ? "edit" : "done");
  const isReviewer = canReview && item.reviewerIds.includes(actorId);
  const ownChange = actorId === pendingAuthorId || actorId === item.reviewSubmittedById;
  return (
    <Card title="Revisión y aprobación">
      {item.reviewerIds.length > 0 ? (
        <>
          <ol className="mb-4 flex flex-wrap gap-1.5 text-xs">
            {STEPS.map(([k, l], i) => (
              <li key={k} className={`rounded-full px-3 py-1 ${current === k ? "bg-[var(--ork-ink)] text-white" : "bg-white text-slate-500 ring-1 ring-slate-200"}`}>{i + 1}. {l}</li>
            ))}
          </ol>
          <p className="mb-3 text-sm text-slate-600">Revisan: {item.reviewerIds.map(name).join(", ")}.</p>
          {!stage && hasPending && (
            <div className="flex flex-wrap items-center gap-3 text-sm">
              <span className="text-slate-600">Cuando el cambio esté listo, envíalo a revisión. No se puede aprobar sin revisarse.</span>
              {canWrite && <ActionForm action={sendToReview}><input type="hidden" name="id" value={item.id} /><SubmitButton className={btn.primary} pendingText="Enviando…">Enviar a revisión</SubmitButton></ActionForm>}
            </div>
          )}
          {stage === "IN_REVIEW" && (
            <div className="space-y-3 text-sm">
              <p className="text-slate-600">Enviado por {name(item.reviewSubmittedById)} el {dateTime(item.reviewSubmittedAt)}. Espera a un revisor.</p>
              {isReviewer && (ownChange
                ? <p className="text-xs text-slate-500">Otra persona debe revisarlo: tú escribiste o enviaste este cambio.</p>
                : (
                  <div className="grid gap-3 sm:grid-cols-2">
                    <ActionForm action={reviewDoc} className="space-y-2 rounded-lg bg-emerald-50/50 p-3">
                      <input type="hidden" name="id" value={item.id} /><input type="hidden" name="decision" value="approve" />
                      <Field label="Comentario (opcional)"><input name="note" maxLength={1000} className={input} placeholder="Revisado sin observaciones" /></Field>
                      <SubmitButton className={btn.primary} pendingText="Enviando…">Pasar a aprobación</SubmitButton>
                    </ActionForm>
                    <ActionForm action={reviewDoc} className="space-y-2 rounded-lg bg-rose-50/50 p-3">
                      <input type="hidden" name="id" value={item.id} /><input type="hidden" name="decision" value="return" />
                      <Field label="Qué debe corregirse *"><textarea name="note" required minLength={5} maxLength={1000} rows={2} className={input} /></Field>
                      <SubmitButton className={btn.secondary} pendingText="Devolviendo…">Devolver al autor</SubmitButton>
                    </ActionForm>
                  </div>
                ))}
            </div>
          )}
          {stage === "TO_APPROVE" && <p className="text-sm text-slate-600">Revisado por {name(item.reviewedById)} el {dateTime(item.reviewedAt)}. Falta la aprobación de alguien distinto del autor{item.reviewedById ? " y, si hay más personas que aprueban, del revisor" : ""}.</p>}
          {stage && canWrite && (
            <ActionForm action={withdrawFromReview} className="mt-3">
              <input type="hidden" name="id" value={item.id} />
              <SubmitButton className={btn.small} pendingText="Retirando…">Retirar de revisión para editar</SubmitButton>
            </ActionForm>
          )}
        </>
      ) : <p className="text-sm text-slate-500">Sin revisores asignados: el cambio pasa directo a aprobación.</p>}
      {events.length > 0 && (
        <ol className="mt-4 space-y-2 border-t border-slate-100 pt-3 text-sm">
          {events.map((e) => (
            <li key={e.id} className="flex gap-3">
              <span className="w-32 shrink-0 text-xs text-slate-400">{dateTime(e.createdAt)}</span>
              <span>
                <b className="font-medium">{name(e.actorId)}</b> {(FLOW_ACTIONS[e.action] ?? e.action).toLowerCase()} · v{e.version}
                {e.note && <span className={`block text-xs ${e.action === "RETURNED" ? "text-rose-700" : "text-slate-500"}`}>{e.note}</span>}
              </span>
            </li>
          ))}
        </ol>
      )}
    </Card>
  );
}

/** Revisores y recordatorio de lectura del documento. */
export function FlowSettingsCard({ item, reviewerOptions }: { item: FlowItem; reviewerOptions: { id: string; name: string }[] }) {
  return (
    <Card title="Flujo del documento">
      <ActionForm action={saveFlow} className="space-y-3 text-sm">
        <input type="hidden" name="id" value={item.id} />
        <fieldset>
          <legend className="mb-1 text-xs text-slate-500">Revisores (opcional: sin revisores, el cambio va directo a aprobación)</legend>
          {reviewerOptions.length === 0 && <p className="text-xs text-slate-400">Nadie tiene el permiso «Revisar documentos».</p>}
          <div className="max-h-40 space-y-1 overflow-auto">
            {reviewerOptions.map((r) => (
              <label key={r.id} className="flex items-center gap-2"><input type="checkbox" name="reviewerIds" value={r.id} defaultChecked={item.reviewerIds.includes(r.id)} /> {r.name}</label>
            ))}
          </div>
        </fieldset>
        <Field label="Recordar la lectura a los (días)" hint="Después de publicada cada versión; 0 = no recordar">
          <input type="number" name="readReminderDays" min={0} max={90} defaultValue={item.readReminderDays} className={input} />
        </Field>
        <SubmitButton className={btn.secondary}>Guardar flujo</SubmitButton>
      </ActionForm>
    </Card>
  );
}

type Dist = { id: string; kind: string; refId: string };
const KIND = Object.fromEntries(DIST_KINDS.map((k) => [k.value, k.label]));

/** Lista de distribución, avance de lectura de la versión vigente y descarga de la evidencia. */
export function DistributionCard({ item, dists, read, userMap, roles, departments, people, canWrite }: {
  item: FlowItem; dists: Dist[]; read: ReadState | null; userMap: Map<string, string>;
  roles: { id: string; name: string }[]; departments: { id: string; name: string }[]; people: { id: string; name: string }[]; canWrite: boolean;
}) {
  const roleName = new Map(roles.map((r) => [r.id, r.name])), deptName = new Map(departments.map((d) => [d.id, d.name]));
  const label = (d: Dist) => (d.kind === "ROLE" ? roleName.get(d.refId) : d.kind === "DEPARTMENT" ? deptName.get(d.refId) : userMap.get(d.refId)) ?? "(ya no existe)";
  const taken = new Set(dists.map((d) => `${d.kind}:${d.refId}`));
  const editable = canWrite && item.status !== "archived";
  return (
    <Card title="Distribución y lectura">
      {dists.length === 0
        ? <p className="mb-3 text-sm text-slate-500">Nadie debe confirmar la lectura. Agrega roles, departamentos o personas que deben leerlo.</p>
        : (
          <ul className="mb-3 space-y-1.5 text-sm">
            {dists.map((d) => (
              <li key={d.id} className="flex items-center justify-between gap-2 rounded-lg bg-slate-50 px-3 py-1.5">
                <span><span className="text-xs text-slate-500">{KIND[d.kind]}:</span> {label(d)}</span>
                {editable && (
                  <ActionForm action={removeDist}>
                    <input type="hidden" name="id" value={item.id} /><input type="hidden" name="distId" value={d.id} />
                    <SubmitButton className="text-xs text-slate-400 hover:text-rose-600" pendingText="…">Quitar</SubmitButton>
                  </ActionForm>
                )}
              </li>
            ))}
          </ul>
        )}
      {item.status === "archived" && dists.length > 0 && <p className="mb-3 text-xs text-slate-500">Documento obsoleto: ya no se pide la lectura. Las confirmaciones hechas se conservan.</p>}
      {item.status !== "published" && item.status !== "archived" && dists.length > 0 && <p className="mb-3 text-xs text-slate-500">Al publicarse, cada persona de la distribución quedará con la lectura pendiente y recibirá un aviso.</p>}
      {read && read.required > 0 && (
        <div className="mb-3 text-sm">
          <p className="mb-1 flex items-center justify-between gap-2">
            <span>{read.read} de {read.required} confirmaron la v{item.version}</span>
            <Badge tone={read.pct === 100 ? "emerald" : read.pct && read.pct >= 50 ? "amber" : "rose"}>{read.pct}%</Badge>
          </p>
          <div className="h-1.5 overflow-hidden rounded-full bg-slate-100"><div className="h-full bg-[var(--ork-violet)]" style={{ width: `${read.pct}%` }} /></div>
          {read.pending.length > 0 && (
            <details className="mt-2">
              <summary className="cursor-pointer text-xs text-slate-500">Faltan {read.pending.length}</summary>
              <ul className="mt-1 space-y-0.5 text-xs text-slate-600">{read.pending.slice(0, 100).map((u) => <li key={u}>{userMap.get(u) ?? "—"}</li>)}</ul>
            </details>
          )}
          {read.acks.size > 0 && (
            <details className="mt-1">
              <summary className="cursor-pointer text-xs text-slate-500">Ya leyeron {read.acks.size}</summary>
              <ul className="mt-1 space-y-0.5 text-xs text-slate-600">{[...read.acks].slice(0, 100).map(([u, at]) => <li key={u}>{userMap.get(u) ?? "—"} · {date(at)}</li>)}</ul>
            </details>
          )}
        </div>
      )}
      {dists.length > 0 && <NextLink href={`/knowledge/${item.id}/lecturas`} prefetch={false} className={`${btn.small} mb-3 inline-block`}>Descargar evidencia de lectura (CSV)</NextLink>}
      {editable && (
        <ActionForm action={addDist} className="flex gap-2 border-t border-slate-100 pt-3">
          <input type="hidden" name="id" value={item.id} />
          <select name="target" required className={`${input} min-w-0 flex-1`} aria-label="Agregar a la distribución" defaultValue="">
            <option value="" disabled>Agregar rol, departamento o persona…</option>
            <optgroup label="Roles">{roles.filter((r) => !taken.has(`ROLE:${r.id}`)).map((r) => <option key={r.id} value={`ROLE:${r.id}`}>{r.name}</option>)}</optgroup>
            {departments.length > 0 && <optgroup label="Departamentos">{departments.filter((d) => !taken.has(`DEPARTMENT:${d.id}`)).map((d) => <option key={d.id} value={`DEPARTMENT:${d.id}`}>{d.name}</option>)}</optgroup>}
            <optgroup label="Personas">{people.filter((p) => !taken.has(`USER:${p.id}`)).map((p) => <option key={p.id} value={`USER:${p.id}`}>{p.name}</option>)}</optgroup>
          </select>
          <SubmitButton className={btn.secondary} pendingText="…">Agregar</SubmitButton>
        </ActionForm>
      )}
    </Card>
  );
}

