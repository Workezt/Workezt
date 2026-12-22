import { notFound } from "next/navigation";
import Link from "@/components/plink";
import { requireModule } from "@/lib/core/context";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { Badge, btn, Card, Field, input, PageHeader, Table, td } from "@/components/ui";
import { isSyncedSource } from "@/lib/apps/accounting";
import { reverse } from "../../actions";
import { amt, day, sourceHref, sourceLabel } from "../../shared";

export default async function EntryDetail({ params }: { params: Promise<{ id: string }> }) {
  const ctx = await requireModule("accounting", "accounting.read");
  const { id } = await params;
  const e = await ctx.db.journalEntry.findUnique({ where: { id }, include: { lines: { include: { account: true } } } });
  if (!e) notFound();
  const [journal, reversal, original] = await Promise.all([
    e.journalId ? ctx.db.journal.findUnique({ where: { id: e.journalId } }) : null,
    e.reversedById ? ctx.db.journalEntry.findUnique({ where: { id: e.reversedById }, select: { id: true, number: true } }) : null,
    e.sourceType === "reversal" && e.sourceId ? ctx.db.journalEntry.findUnique({ where: { id: e.sourceId }, select: { id: true, number: true } }) : null,
  ]);
  const debit = e.lines.reduce((s, l) => s + Number(l.debit), 0);
  const credit = e.lines.reduce((s, l) => s + Number(l.credit), 0);
  const href = e.sourceType !== "reversal" ? sourceHref(e.sourceType, e.sourceId) : null;
  const lockDate = (await ctx.db.accountingConfig.findUnique({ where: { organizationId: ctx.orgId }, select: { lockDate: true } }))?.lockDate ?? null;
  // El cierre del año se reversa (reabre el año) solo con permiso de cierre y con el año desbloqueado;
  // lo que viene de la conciliación bancaria se deshace desde Conciliación
  const closingOk = e.sourceType !== "closing" || (ctx.can("accounting.close") && !(lockDate && e.date.getTime() <= lockDate.getTime()));
  const canReverse = ctx.can("accounting.write") && e.status === "posted" && e.sourceType !== "reversal" && e.sourceType !== "bank_line" && closingOk;

  return (
    <>
      <PageHeader
        title={`Asiento ${e.number}`}
        subtitle={e.memo}
        crumbs={[{ label: "Contabilidad", href: "/accounting" }, { label: "Asientos", href: "/accounting/entries" }, { label: e.number }]}
      />
      <div className="grid gap-6 lg:grid-cols-3">
        <Card title="Movimientos" padded={false} className="lg:col-span-2">
          <Table head={["Cuenta", "Tercero", "Detalle", "Débito", "Crédito"]} right={[3, 4]}>
            {e.lines.map((l) => (
              <tr key={l.id}>
                <td className={td}><Link href={`/accounting/reports?r=ledger&account=${l.accountId}`} className="hover:underline"><span className="font-mono text-xs text-slate-500">{l.account.code}</span> {l.account.name}</Link></td>
                <td className={td}>{l.partnerName}{l.partnerNit && <span className="block text-xs text-slate-400">NIT {l.partnerNit}</span>}</td>
                <td className={`${td} text-xs text-slate-500`}>{l.description}</td>
                <td className={`${td} text-right tabular-nums`}>{amt(Number(l.debit))}</td>
                <td className={`${td} text-right tabular-nums`}>{amt(Number(l.credit))}</td>
              </tr>
            ))}
            <tr className="bg-slate-50 font-semibold">
              <td className={td} colSpan={3}>Totales</td>
              <td className={`${td} text-right tabular-nums`}>{amt(debit)}</td>
              <td className={`${td} text-right tabular-nums`}>{amt(credit)}</td>
            </tr>
          </Table>
        </Card>
        <div className="space-y-6">
          <Card title="Datos">
            <dl className="space-y-2 text-sm">
              <div className="flex justify-between"><dt className="text-slate-500">Fecha</dt><dd>{day(e.date)}</dd></div>
              <div className="flex justify-between"><dt className="text-slate-500">Diario</dt><dd>{journal ? `${journal.code} · ${journal.name}` : "—"}</dd></div>
              <div className="flex justify-between"><dt className="text-slate-500">Origen</dt><dd>{href ? <Link href={href} className="text-[var(--ork-violet)] hover:underline">{sourceLabel(e.sourceType)}</Link> : sourceLabel(e.sourceType)}</dd></div>
              <div className="flex justify-between"><dt className="text-slate-500">Referencia</dt><dd>{e.reference || "—"}</dd></div>
              <div className="flex justify-between"><dt className="text-slate-500">Estado</dt><dd>{e.status === "reversed" ? <Badge tone="rose">Reversado</Badge> : <Badge tone="emerald">Contabilizado</Badge>}</dd></div>
              {reversal && <div className="flex justify-between"><dt className="text-slate-500">Reversado por</dt><dd><Link href={`/accounting/entries/${reversal.id}`} className="text-[var(--ork-violet)] hover:underline">{reversal.number}</Link></dd></div>}
              {original && <div className="flex justify-between"><dt className="text-slate-500">Reversa a</dt><dd><Link href={`/accounting/entries/${original.id}`} className="text-[var(--ork-violet)] hover:underline">{original.number}</Link></dd></div>}
            </dl>
          </Card>
          {e.status === "posted" && e.sourceType === "bank_line" && ctx.can("accounting.write") && (
            <Card title="Reversar"><p className="text-sm text-slate-500">Este asiento salió de la <Link href="/accounting/reconcile" className="text-[var(--ork-violet)] hover:underline">conciliación bancaria</Link>. Deshaz la conciliación allí para anularlo.</p></Card>
          )}
          {canReverse && (
            <Card title="Reversar">
              <p className="mb-3 text-sm text-slate-500">
                Crea un asiento espejo que lo anula. No se borra nada.{" "}
                {e.sourceType === "closing" && "Reabre el año: sus ingresos y gastos vuelven a quedar abiertos."}
              </p>
              {isSyncedSource(e.sourceType) && (
                <p className="mb-3 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900">
                  Esto solo anula el asiento: el documento de origen ({sourceLabel(e.sourceType).toLowerCase()}) sigue vigente en su módulo y <strong>no se volverá a contabilizar</strong>.
                  Para deshacer el documento, anúlalo o bórralo en su módulo{href ? <> (<Link href={href} className="underline">ir al documento</Link>)</> : null}: allí se reversa su asiento solo.
                </p>
              )}
              <ActionForm action={reverse} className="space-y-3">
                <input type="hidden" name="id" value={e.id} />
                {e.sourceType !== "closing" && <Field label="Fecha de la reversión" hint="Vacío: la misma fecha del asiento (o el primer día abierto)"><input type="date" name="date" className={input} /></Field>}
                <SubmitButton className={btn.danger}>Reversar asiento</SubmitButton>
              </ActionForm>
            </Card>
          )}
        </div>
      </div>
    </>
  );
}
