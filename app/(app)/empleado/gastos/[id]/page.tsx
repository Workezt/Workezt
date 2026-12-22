import { notFound } from "next/navigation";
import NextLink from "next/link";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { btn, Card, PageHeader, Table, td } from "@/components/ui";
import { money } from "@/lib/ui/format";
import { CATEGORY_LABEL } from "@/lib/apps/finance";
import { ATT_LINE, expenseSettings, REPORT_STATUS } from "@/lib/apps/expense-reports";
import { LineFields, StatusBadge } from "../../../finance/reports/ui";
import { day, RowAction } from "../../../finance/shared";
import { NoProfile, portal } from "../../_me";
import { myDeleteAction, myLineAction, myReceiptAction, myRemoveLineAction, mySubmitAction } from "../actions";

export const metadata = { title: "Legalización · Mis gastos" };

export default async function MyReport({ params }: { params: Promise<{ id: string }> }) {
  const { ctx, me } = await portal();
  if (!me) return <NoProfile title="Mis gastos" />;
  if (!ctx.hasModule("finance")) notFound();
  const { id } = await params;
  // Solo lo propio: una legalización de otra persona no existe para el portal
  const r = await ctx.db.expenseReport.findFirst({ where: { id, employeeId: me.id }, include: { lines: { orderBy: { spentOn: "asc" } } } });
  if (!r) notFound();
  const [cfg, files] = await Promise.all([
    expenseSettings(ctx),
    ctx.db.fileObject.findMany({ where: { entityType: ATT_LINE, entityId: { in: r.lines.map((l) => l.id) } }, select: { id: true, name: true, entityId: true } }),
  ]);
  const cur = ctx.org.currency;
  const editable = r.status === "draft" || r.status === "rejected";
  const filesOf = (lineId: string) => files.filter((f) => f.entityId === lineId);
  const balance = Number(r.balance);

  return (
    <>
      <PageHeader title={`${r.number} · ${r.title}`} crumbs={[{ label: "Mis gastos", href: "/empleado/gastos" }]}
        actions={<div className="flex items-center gap-2"><StatusBadge map={REPORT_STATUS} status={r.status} />{editable && <RowAction action={myDeleteAction} fields={{ id: r.id }} label="Eliminar" tone="danger" />}</div>} />
      {r.status === "rejected" && r.rejectReason && <p className="mb-4 rounded-lg bg-rose-50 px-4 py-2 text-sm text-rose-700">Finanzas la rechazó: {r.rejectReason}. Corrige y vuelve a enviarla.</p>}
      {r.status === "approved" && <p className="mb-4 rounded-lg bg-violet-50 px-4 py-2 text-sm text-violet-800">Aprobada. {balance > 0 ? `La empresa te debe ${money(balance, cur)}.` : `Debes devolver ${money(-balance, cur)} del anticipo.`}</p>}
      {r.status === "legalized" && <p className="mb-4 rounded-lg bg-emerald-50 px-4 py-2 text-sm text-emerald-700">Legalizada{r.settlement === "payroll" ? ": el saldo se cruza con la nómina" : ""}.</p>}

      <div className="grid gap-6 lg:grid-cols-3">
        <Card title={`Gastos · ${money(r.total, cur)}`} padded={false} className="lg:col-span-2">
          <Table head={["Fecha", "A quién", "Categoría", "Soporte", "Valor", ""]} right={[4]} empty={r.lines.length === 0 && "Agrega tus gastos con la foto del soporte"}>
            {r.lines.map((l) => (
              <tr key={l.id}>
                <td className={`${td} whitespace-nowrap`}>{day(l.spentOn)}</td>
                <td className={td}>{l.vendor}{l.description && <p className="text-xs text-slate-500">{l.description}</p>}</td>
                <td className={td}>{CATEGORY_LABEL[l.category] ?? l.category}</td>
                <td className={td}>
                  {filesOf(l.id).map((f) => <a key={f.id} href={`/empleado/gastos/soporte/${f.id}`} target="_blank" rel="noopener" className="block truncate text-xs text-[var(--ork-violet)] hover:underline">📎 {f.name}</a>)}
                  {filesOf(l.id).length === 0 && Number(l.amount) > cfg.receiptMin && <span className="text-xs text-rose-600">Falta</span>}
                  {(editable || r.status === "submitted") && (
                    <ActionForm action={myReceiptAction} className="mt-1 flex items-center gap-1">
                      <input type="hidden" name="id" value={l.id} />
                      <input type="file" name="receipt" accept="image/*,application/pdf" capture="environment" aria-label="Soporte" className="w-28 text-[11px]" />
                      <SubmitButton className={btn.small}>Subir</SubmitButton>
                    </ActionForm>
                  )}
                </td>
                <td className={`${td} text-right font-mono tabular-nums`}>{money(l.amount, cur)}</td>
                <td className={`${td} text-right`}>{editable && <RowAction action={myRemoveLineAction} fields={{ id: l.id }} label="Quitar" tone="danger" />}</td>
              </tr>
            ))}
          </Table>
          {editable && r.lines.length > 0 && (
            <div className="border-t border-slate-100 p-4">
              <ActionForm action={mySubmitAction}>
                <input type="hidden" name="id" value={r.id} />
                <SubmitButton className={btn.primary}>Enviar a Finanzas</SubmitButton>
              </ActionForm>
            </div>
          )}
        </Card>
        {editable && (
          <Card title="Agregar gasto">
            <ActionForm action={myLineAction} className="space-y-3">
              <input type="hidden" name="reportId" value={r.id} />
              <LineFields suppliers={[]} receiptMin={cfg.receiptMin} />
              <SubmitButton className={btn.primary}>Agregar</SubmitButton>
            </ActionForm>
            <p className="mt-3 text-xs text-slate-400"><NextLink href="/empleado/gastos" className="hover:underline">← Volver a mis gastos</NextLink></p>
          </Card>
        )}
      </div>
    </>
  );
}
