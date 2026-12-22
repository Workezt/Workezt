import { notFound, redirect } from "next/navigation";
import Link from "@/components/plink";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { RowAction } from "@/components/row-action";
import { requireModule } from "@/lib/core/context";
import { Badge, btn, Card, Field, input, PageHeader } from "@/components/ui";
import { coDate as date, coDateTime as dateTime } from "@/lib/apps/sst/dates";
import { confidentialKeys, formOf, visibleData, visibleDef } from "@/lib/apps/sst/catalog";
import { EVAL_KEY, investigationState, type Signature } from "@/lib/apps/sst/engine";
import { addAttachmentAction } from "@/app/(app)/entity-actions";
import { fileUrl } from "@/lib/core/files";
import { managementHref } from "@/lib/apps/sst/management";
import { cancelRecord, signRecord, toggleRecord } from "../../actions";
import { RecordView, SignatureInputs, SignaturesView } from "../../_ui/fields";
import { canConfidential, canSee, sstPeople } from "../../_ui/data";

export const metadata = { title: "Registro SG-SST" };

export default async function SstRecordPage({ params }: PageProps<"/sst/records/[id]">) {
  const ctx = await requireModule("sst", "sst.read");
  const { id } = await params;
  const rec = await ctx.db.sstRecord.findUnique({ where: { id } });
  if (!rec) notFound();
  if (rec.formKey === EVAL_KEY) redirect(`/sst/evaluation?id=${rec.id}`);
  const managed = managementHref(rec);
  if (managed) redirect(managed);
  const def = formOf(rec.formKey);
  if (!def) notFound();
  if (!canSee(ctx, def.key)) redirect("/forbidden?p=sst.confidential");
  const conf = canConfidential(ctx);
  const view = visibleDef(def, conf);
  const hiddenCount = def.fields.length - view.fields.length;
  const [{ all }, files, history, investigation, users] = await Promise.all([
    sstPeople(ctx),
    ctx.db.fileObject.findMany({ where: { entityType: "att:sst_record", entityId: rec.id }, orderBy: { createdAt: "desc" }, select: { id: true, name: true, size: true } }),
    ctx.db.auditLog.findMany({ where: { entityType: "sst_record", entityId: rec.id }, orderBy: { createdAt: "desc" }, take: 30, select: { id: true, action: true, changes: true, actorId: true, createdAt: true } }),
    // Estado de la investigación del evento (Res. 1401/2007: 15 días; solo cuenta una investigación cerrada)
    def.key === "accidente" ? ctx.db.sstRecord.findMany({ where: { formKey: "investigacion", status: { not: "void" } }, select: { id: true, code: true, formKey: true, date: true, status: true, data: true, employeeId: true, title: true, updatedAt: true } }).then((invs) => investigationState(rec, invs)) : null,
    ctx.db.membership.findMany({ select: { userId: true, user: { select: { name: true } } } }),
  ]);
  const who = new Map(users.map((u) => [u.userId, u.user.name]));
  const label = new Map(def.fields.map((f) => [f.key, f.label]));
  const sigs = rec.signatures as Signature[];
  const missing = (def.signatures ?? []).filter((x) => !sigs.some((y) => y.role === x.role));
  const voided = rec.status === "void";
  const voidInfo = (rec.data as { _void?: { reason: string; at: string } })._void;
  const canWrite = ctx.can("sst.write") && !voided;
  const back = `/sst/forms/${def.key}`;
  return (
    <div className="mx-auto max-w-4xl">
      <PageHeader
        title={`${rec.code} · ${rec.title}`}
        crumbs={[{ label: "Formatos", href: "/sst/forms" }, { label: def.name, href: back }, { label: rec.code }]}
        subtitle={<span className="flex flex-wrap items-center gap-2">
          <Badge tone={voided ? "rose" : rec.status === "closed" ? "emerald" : "slate"}>{voided ? "Anulado" : rec.status === "closed" ? "Cerrado" : "Abierto"}</Badge>
          {def.retain20 && <Badge tone="violet">Conservar 20 años</Badge>}
          {def.sensitive && <Badge tone="amber">Confidencial</Badge>}
          {investigation && <Badge tone={investigation.tone}>{investigation.label}</Badge>}
          <span>{date(rec.date)}</span>
          {rec.dueDate && <span>· Vence {date(rec.dueDate)}</span>}
          <span className="text-xs text-slate-400">· Registrado {dateTime(rec.createdAt)}</span>
        </span>}
        actions={<>
          <Link href={`/print/sst/${rec.id}`} target="_blank" className={btn.secondary}>Imprimir / PDF</Link>
          {canWrite && def.key === "accidente" && <Link href={`/sst/forms/investigacion/new?f.event=${rec.code}`} className={btn.secondary}>Investigar</Link>}
          {canWrite && rec.status === "open" && <Link href={`/sst/records/${rec.id}/edit`} className={btn.secondary}>Editar</Link>}
          {canWrite && def.closable && rec.status === "open" && <RowAction action={toggleRecord} fields={{ id: rec.id, status: "closed" }} label="Cerrar" />}
        </>}
      />
      <div className="space-y-5">
        {voided && voidInfo && <div role="status" className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-700">Anulado el {date(voidInfo.at)}: {voidInfo.reason}. Se conserva como soporte del SG-SST y no cuenta en indicadores.</div>}
        {canWrite && rec.status === "closed" && (
          <details className="rounded-xl border border-slate-200 bg-white px-4 py-3 text-sm">
            <summary className="cursor-pointer text-slate-600">Reabrir el registro</summary>
            <ActionForm action={toggleRecord} className="mt-3 flex flex-wrap items-end gap-3">
              <input type="hidden" name="id" value={rec.id} />
              <input type="hidden" name="status" value="open" />
              <Field label="Motivo de la reapertura" className="min-w-72 flex-1"><input name="reason" required minLength={5} className={input} /></Field>
              <SubmitButton className={btn.secondary}>Reabrir</SubmitButton>
            </ActionForm>
          </details>
        )}
        {investigation?.investigation && <p className="text-sm text-slate-600">Investigación: <Link href={`/sst/records/${investigation.investigation.id}`} className="font-medium text-[var(--ork-violet)] hover:underline">{investigation.investigation.code}</Link> · plazo {date(investigation.due)}</p>}
        <Card><RecordView def={view} data={visibleData(def, rec.data as Record<string, unknown>, conf)} people={all} /></Card>
        {hiddenCount > 0 && <p className="text-xs text-slate-500">{hiddenCount} campos con datos de salud (lesión, diagnóstico, incapacidad) solo los ve quien tiene el permiso «Ver información confidencial del SG-SST».</p>}
        {def.signatures?.length ? (
          <Card title="Firmas">
            <SignaturesView def={def} signatures={sigs} />
            {canWrite && missing.length > 0 && (
              <ActionForm action={signRecord} className="mt-6 space-y-4 border-t border-slate-100 pt-5">
                <input type="hidden" name="id" value={rec.id} />
                <SignatureInputs def={def} signed={sigs} />
                <SubmitButton className={btn.primary}>Guardar firmas</SubmitButton>
              </ActionForm>
            )}
          </Card>
        ) : null}
        <Card title={`Soportes${files.length ? ` (${files.length})` : ""}`}>
          {files.length > 0 ? (
            <ul className="mb-3 space-y-1 text-sm">
              {files.map((f) => (
                <li key={f.id} className="flex justify-between gap-2">
                  <a href={fileUrl(f.id)} target="_blank" rel="noopener" className="truncate text-[var(--ork-violet)] hover:underline">📎 {f.name}</a>
                  <span className="shrink-0 text-xs text-slate-400">{f.size < 1048576 ? `${Math.ceil(f.size / 1024)} KB` : `${(f.size / 1048576).toFixed(1)} MB`}</span>
                </li>
              ))}
            </ul>
          ) : <p className="mb-3 text-sm text-slate-400">Sin soportes. Adjunta el FURAT, el radicado de la ARL, el acta firmada u otra evidencia (foto o PDF).</p>}
          {canWrite && (
            <ActionForm action={addAttachmentAction} className="flex flex-wrap items-center gap-2">
              <input type="hidden" name="entityType" value="sst_record" />
              <input type="hidden" name="entityId" value={rec.id} />
              <input type="file" name="files" multiple accept="image/*,application/pdf" aria-label="Soportes a adjuntar" className="min-w-0 flex-1 text-xs file:mr-2 file:rounded-full file:border-0 file:bg-slate-100 file:px-3 file:py-1 file:text-xs" />
              <SubmitButton className={btn.small}>Adjuntar</SubmitButton>
            </ActionForm>
          )}
        </Card>
        {history.length > 0 && (
          <Card title="Historial de cambios">
            <ul className="space-y-1.5 text-sm">
              {history.map((h) => {
                const c = (h.changes ?? {}) as { fields?: string[]; reason?: string };
                const hidden = new Set(conf ? [] : confidentialKeys(def));
                const fields = (c.fields ?? []).map((k) => (hidden.has(k) ? "dato de salud" : label.get(k) ?? k));
                const what = h.action === "update" ? `Editó: ${[...new Set(fields)].join(", ") || "datos"}` : h.action === "close" ? "Cerró el registro" : h.action === "reopen" ? `Reabrió el registro${c.reason ? `: ${c.reason}` : ""}` : h.action;
                return <li key={h.id}><span className="text-xs text-slate-400">{dateTime(h.createdAt)} · {(h.actorId && who.get(h.actorId)) || "Sistema"}</span><br />{what}</li>;
              })}
            </ul>
          </Card>
        )}
        {canWrite && (
          <details className="rounded-xl border border-slate-200 bg-white px-4 py-3 text-sm">
            <summary className="cursor-pointer text-slate-500">Anular registro</summary>
            <p className="mt-2 text-xs text-slate-500">Los registros del SG-SST no se eliminan: se anulan con un motivo y quedan guardados{def.retain20 ? " (este formato debe conservarse al menos 20 años, Decreto 1072/2015 art. 2.2.4.6.13)" : ""}.</p>
            <ActionForm action={cancelRecord} className="mt-3 flex flex-wrap items-end gap-3">
              <input type="hidden" name="id" value={rec.id} />
              <Field label="Motivo" className="min-w-72 flex-1"><input name="reason" required minLength={5} className={input} /></Field>
              <SubmitButton className={btn.danger}>Anular</SubmitButton>
            </ActionForm>
          </details>
        )}
      </div>
    </div>
  );
}
