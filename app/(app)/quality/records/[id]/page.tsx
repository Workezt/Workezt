import { notFound, redirect } from "next/navigation";
import Link from "@/components/plink";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { RowAction } from "@/components/row-action";
import { requireModule } from "@/lib/core/context";
import { Badge, btn, Card, Field, input, PageHeader } from "@/components/ui";
import { RecordView, SignatureInputs, SignaturesView } from "@/components/forms/fields";
import { coDate as date, coDateTime as dateTime } from "@/lib/apps/sst/dates";
import { formOf } from "@/lib/apps/quality/catalog";
import { qualityLookups } from "@/lib/apps/quality/records";
import { nextSteps } from "@/lib/apps/quality/flow";
import type { Signature } from "@/lib/forms/types";
import { signQuality, toggleQualityRecord, voidQuality } from "../../actions";
import { qualityPeople, STATUS_LABEL, STATUS_TONE, canSeeForm } from "../../_ui/data";

export const metadata = { title: "Formato llenado" };

export default async function QualityRecordPage({ params }: PageProps<"/quality/records/[id]">) {
  const ctx = await requireModule("quality", "quality.read");
  const { id } = await params;
  const rec = await ctx.db.qualityRecord.findUnique({ where: { id } });
  if (!rec) notFound();
  const def = formOf(rec.formKey);
  if (!def) notFound();
  if (!canSeeForm(ctx, def.key)) redirect("/forbidden?p=quality.confidential");
  const [{ all }, lookups] = await Promise.all([qualityPeople(ctx), qualityLookups(ctx, { all: true })]);
  const data = rec.data as Record<string, unknown>;
  const sigs = rec.signatures as Signature[];
  const missing = (def.signatures ?? []).filter((x) => !sigs.some((y) => y.role === x.role));
  const voided = rec.status === "void";
  const voidInfo = (data as { _void?: { reason: string; at: string } })._void;
  const canWrite = ctx.can("quality.write") && !voided;
  const steps = canWrite ? nextSteps(def.key, rec.code, data) : [];
  return (
    <div className="mx-auto max-w-4xl">
      <PageHeader
        title={`${rec.code} · ${rec.title}`}
        crumbs={[{ label: "Formatos", href: "/quality/forms" }, { label: def.name, href: `/quality/forms/${def.key}` }, { label: rec.code }]}
        subtitle={<span className="flex flex-wrap items-center gap-2">
          <Badge tone={STATUS_TONE[rec.status]}>{STATUS_LABEL[rec.status] ?? rec.status}</Badge>
          <span>{date(rec.date)}</span>
          {rec.dueDate && <span>· Vence {date(rec.dueDate)}</span>}
          <span className="text-xs text-slate-400">· {def.norm} · Registrado {dateTime(rec.createdAt)}</span>
        </span>}
        actions={<>
          <Link href={`/print/quality/${rec.id}`} target="_blank" className={btn.secondary}>Imprimir / PDF</Link>
          {canWrite && rec.status === "open" && <Link href={`/quality/records/${rec.id}/edit`} className={btn.secondary}>Editar</Link>}
          {canWrite && (def.closable || rec.status === "closed") && <RowAction action={toggleQualityRecord} fields={{ id: rec.id, status: rec.status === "closed" ? "open" : "closed" }} label={rec.status === "closed" ? "Reabrir" : "Cerrar"} />}
        </>}
      />
      <div className="space-y-5">
        {voided && voidInfo && <div role="status" className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-700">Anulado el {date(voidInfo.at)}: {voidInfo.reason}. Se conserva como información documentada del SGC.</div>}
        {steps.length > 0 && (
          <div className="flex flex-wrap items-center gap-2 rounded-xl border border-violet-200 bg-violet-50 px-4 py-3 text-sm">
            <span className="text-violet-900">Siguiente paso:</span>
            {steps.map((s) => <Link key={s.href} href={s.href} className={btn.small}>{s.label}</Link>)}
          </div>
        )}
        <Card><RecordView def={def} data={data} people={all} lookups={lookups} /></Card>
        {def.signatures?.length ? (
          <Card title="Firmas">
            <SignaturesView def={def} signatures={sigs} />
            {canWrite && missing.length > 0 && (
              <ActionForm action={signQuality} className="mt-6 space-y-4 border-t border-slate-100 pt-5">
                <input type="hidden" name="id" value={rec.id} />
                <SignatureInputs def={def} signed={sigs} />
                <SubmitButton className={btn.primary}>Guardar firmas</SubmitButton>
              </ActionForm>
            )}
          </Card>
        ) : null}
        {def.retention && <p className="text-xs text-slate-400">Conservación: {def.retention}</p>}
        {canWrite && (
          <details className="rounded-xl border border-slate-200 bg-white px-4 py-3 text-sm">
            <summary className="cursor-pointer text-slate-500">Anular registro</summary>
            <p className="mt-2 text-xs text-slate-500">La información documentada del SGC no se elimina: el registro se anula con un motivo y queda guardado.</p>
            <ActionForm action={voidQuality} className="mt-3 flex flex-wrap items-end gap-3">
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
