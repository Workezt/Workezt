import { notFound, redirect } from "next/navigation";
import Link from "@/components/plink";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { RowAction } from "@/components/row-action";
import { requireModule } from "@/lib/core/context";
import { Badge, btn, Card, Field, input, PageHeader } from "@/components/ui";
import { coDate as date, coDateTime as dateTime } from "@/lib/apps/sst/dates";
import { formOf } from "@/lib/apps/sst/catalog";
import { EVAL_KEY, type Signature } from "@/lib/apps/sst/engine";
import { managementHref } from "@/lib/apps/sst/management";
import { cancelRecord, signRecord, toggleRecord } from "../../actions";
import { RecordView, SignatureInputs, SignaturesView } from "../../_ui/fields";
import { canSee, sstPeople } from "../../_ui/data";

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
  const { all } = await sstPeople(ctx);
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
          <span>{date(rec.date)}</span>
          {rec.dueDate && <span>· Vence {date(rec.dueDate)}</span>}
          <span className="text-xs text-slate-400">· Registrado {dateTime(rec.createdAt)}</span>
        </span>}
        actions={<>
          <Link href={`/print/sst/${rec.id}`} target="_blank" className={btn.secondary}>Imprimir / PDF</Link>
          {canWrite && def.key === "accidente" && <Link href={`/sst/forms/investigacion/new?f.event=${rec.code}`} className={btn.secondary}>Investigar</Link>}
          {canWrite && rec.status === "open" && <Link href={`/sst/records/${rec.id}/edit`} className={btn.secondary}>Editar</Link>}
          {canWrite && (def.closable || rec.status === "closed") && <RowAction action={toggleRecord} fields={{ id: rec.id, status: rec.status === "closed" ? "open" : "closed" }} label={rec.status === "closed" ? "Reabrir" : "Cerrar"} />}
        </>}
      />
      <div className="space-y-5">
        {voided && voidInfo && <div role="status" className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-700">Anulado el {date(voidInfo.at)}: {voidInfo.reason}. Se conserva como soporte del SG-SST y no cuenta en indicadores.</div>}
        <Card><RecordView def={def} data={rec.data as Record<string, unknown>} people={all} /></Card>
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
