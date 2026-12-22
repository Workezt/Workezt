import { notFound } from "next/navigation";
import Link from "@/components/plink";
import { requireModule } from "@/lib/core/context";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { ConfirmSubmit } from "@/components/confirm-submit";
import { Badge, btn, Card, Field, input, PageHeader, Table, td } from "@/components/ui";
import { money } from "@/lib/ui/format";
import { todayKey } from "@/lib/apps/ops-shared";
import { AREAS, ASSET_STATUS, depreciableBase, disposalNumbers, periodLabel, schedule } from "@/lib/apps/fixed-assets";
import { day } from "../../shared";
import { dispose, removeAsset, saveAsset } from "../actions";

const lifeText = (m: number) => (m % 12 === 0 ? `${m / 12} años (${m} meses)` : `${m} meses`);

export default async function AssetDetail({ params }: { params: Promise<{ id: string }> }) {
  const ctx = await requireModule("accounting", "accounting.read");
  const { id } = await params;
  const a = await ctx.db.fixedAsset.findFirst({ where: { id } });
  if (!a) notFound();
  const hideCost = ctx.restricted("deny:costs");
  const canWrite = ctx.can("accounting.write") && !hideCost;
  const [cat, employee, supplier, bill, accounts, lines, entries, employees, journals] = await Promise.all([
    ctx.db.fixedAssetCategory.findFirst({ where: { key: a.categoryKey } }),
    a.employeeId ? ctx.db.employee.findFirst({ where: { id: a.employeeId }, select: { id: true, name: true } }) : null,
    a.supplierId ? ctx.db.supplier.findFirst({ where: { id: a.supplierId }, select: { id: true, name: true } }) : null,
    a.billId ? ctx.db.bill.findFirst({ where: { id: a.billId }, select: { id: true, number: true } }) : null,
    ctx.db.account.findMany({ where: { id: { in: [a.assetAccountId, a.accumAccountId, a.expenseAccountId] } }, select: { id: true, code: true, name: true } }),
    ctx.db.fixedAssetDepLine.findMany({ where: { assetId: a.id }, include: { run: { select: { period: true, entryId: true } } } }),
    ctx.db.journalEntry.findMany({ where: { OR: [{ sourceType: { in: ["asset_acquisition", "asset_disposal"] }, sourceId: a.id }, { sourceType: "reversal", sourceId: { in: [a.acquisitionEntryId ?? "-", a.disposalEntryId ?? "-"] } }] }, select: { id: true, number: true, date: true, memo: true, status: true, sourceType: true }, orderBy: { date: "asc" } }),
    canWrite ? ctx.db.employee.findMany({ where: { status: "ACTIVE" }, select: { id: true, name: true }, orderBy: { name: "asc" }, take: 500 }) : [],
    canWrite ? ctx.db.journal.findMany({ where: { type: { in: ["BANK", "CASH"] }, active: true }, select: { id: true, code: true, name: true }, orderBy: { code: "asc" } }) : [],
  ]);
  const acc = new Map(accounts.map((x) => [x.id, `${x.code} · ${x.name}`]));
  const byPeriod = new Map(lines.map((l) => [l.run.period, l]));
  const rows = hideCost ? [] : schedule(a);
  const cur = ctx.org.currency;
  const cost = Number(a.cost), accumulated = Number(a.accumulated);
  const st = ASSET_STATUS[a.status];
  const today = todayKey();
  const preview = a.status !== "disposed" && !hideCost ? disposalNumbers(a, today, 0) : null;
  const hasDep = lines.length > 0 || accumulated > 0;
  const years = [...new Set(rows.map((r) => r.period.slice(0, 4)))];

  return (
    <>
      <PageHeader
        title={`${a.code} · ${a.name}`}
        subtitle={<>{cat?.name ?? a.categoryKey} · <Badge tone={st?.tone}>{st?.label ?? a.status}</Badge></>}
        crumbs={[{ label: "Contabilidad", href: "/accounting" }, { label: "Activos fijos", href: "/accounting/assets" }, { label: a.code }]}
      />
      <div className="grid gap-6 lg:grid-cols-3">
        <div className="space-y-6 lg:col-span-2">
          {hideCost ? (
            <Card title="Valores"><p className="text-sm text-slate-500">Tu rol no ve costos (Ocultar costos): el costo, la depreciación y el valor en libros no se muestran.</p></Card>
          ) : (
            <Card title="Tabla de depreciación" padded={false}>
              <div className="grid gap-4 border-b border-slate-100 p-4 sm:grid-cols-4">
                <div><p className="text-xs text-slate-500">Costo</p><p className="font-semibold tabular-nums">{money(cost, cur)}</p></div>
                <div><p className="text-xs text-slate-500">A depreciar</p><p className="font-semibold tabular-nums">{money(depreciableBase(a), cur)}</p></div>
                <div><p className="text-xs text-slate-500">Depreciación registrada</p><p className="font-semibold tabular-nums">{money(accumulated, cur)}</p></div>
                <div><p className="text-xs text-slate-500">Valor en libros</p><p className="font-semibold tabular-nums">{a.status === "disposed" ? "—" : money(cost - accumulated, cur)}</p></div>
              </div>
              <p className="px-4 pt-3 text-xs text-slate-500">
                {a.oneMonth ? "Menor cuantía: se deprecia todo en el mes en que empieza a usarse." : `Línea recta: ${money(depreciableBase(a) / a.usefulLifeMonths, cur)} por mes completo; el primer mes se cuenta por días desde el ${day(a.inServiceDate)}.`}
                {" "}Los meses marcados «Registrado» ya tienen asiento; los demás son la proyección.
              </p>
              {years.map((y, i) => {
                const ys = rows.filter((r) => r.period.startsWith(y));
                const total = ys.reduce((s, r) => s + r.amount, 0);
                return (
                  <details key={y} open={i === 0 || y === today.slice(0, 4)} className="border-t border-slate-100">
                    <summary className="cursor-pointer px-4 py-2 text-sm font-medium">{y} · {money(total, cur)} · valor en libros al cierre {money(ys[ys.length - 1].bookValue, cur)}</summary>
                    <Table head={["Mes", "Depreciación", "Acumulada", "Valor en libros", ""]} right={[1, 2, 3]}>
                      {ys.map((r) => {
                        const l = byPeriod.get(r.period);
                        return (
                          <tr key={r.period}>
                            <td className={`${td} capitalize`}>{periodLabel(r.period)}</td>
                            <td className={`${td} text-right tabular-nums`}>{money(l ? Number(l.amount) : r.amount, cur)}</td>
                            <td className={`${td} text-right tabular-nums`}>{money(r.accumulated, cur)}</td>
                            <td className={`${td} text-right tabular-nums`}>{money(r.bookValue, cur)}</td>
                            <td className={`${td} text-right`}>{l ? (l.run.entryId ? <Link href={`/accounting/entries/${l.run.entryId}`}><Badge tone="emerald">Registrado</Badge></Link> : <Badge tone="emerald">Registrado</Badge>) : null}</td>
                          </tr>
                        );
                      })}
                    </Table>
                  </details>
                );
              })}
              {lines.some((l) => !rows.some((r) => r.period === l.run.period)) && <p className="px-4 py-2 text-xs text-amber-700">Hay depreciación registrada fuera de la proyección (p. ej. una puesta al día): revisa el historial.</p>}
            </Card>
          )}
          <Card title="Historial contable" padded={false}>
            <Table head={["Fecha", "Asiento", "Detalle", ""]} empty={entries.length === 0 && lines.length === 0 ? "Sin asientos" : undefined}>
              {entries.map((e) => (
                <tr key={e.id}>
                  <td className={`${td} text-xs`}>{day(e.date)}</td>
                  <td className={`${td} font-mono text-xs`}><Link href={`/accounting/entries/${e.id}`} className="hover:underline">{e.number}</Link></td>
                  <td className={`${td} text-sm`}>{e.memo}</td>
                  <td className={td}>{e.status === "reversed" ? <Badge tone="rose">Reversado</Badge> : null}</td>
                </tr>
              ))}
              {[...lines].sort((x, y) => x.run.period.localeCompare(y.run.period)).map((l) => (
                <tr key={l.id}>
                  <td className={`${td} text-xs capitalize`}>{periodLabel(l.run.period)}</td>
                  <td className={`${td} font-mono text-xs`}>{l.run.entryId ? <Link href={`/accounting/entries/${l.run.entryId}`} className="hover:underline">Depreciación</Link> : "—"}</td>
                  <td className={`${td} text-sm`}>Depreciación del mes{hideCost ? "" : ` · ${money(l.amount, cur)}`}</td>
                  <td className={td} />
                </tr>
              ))}
            </Table>
          </Card>
        </div>
        <div className="space-y-6">
          <Card title="Datos">
            <dl className="space-y-2 text-sm">
              {([
                ["Fecha de compra", day(a.acquisitionDate)],
                ["En uso desde", day(a.inServiceDate)],
                ["Vida útil", lifeText(a.usefulLifeMonths)],
                ...(hideCost ? [] : [["Valor residual", money(a.salvageValue, cur)]]),
                ["Área", AREAS[a.area] ?? a.area],
                ["Ubicación", a.location || "—"],
                ["Responsable", employee?.name ?? "—"],
                ["Serial / placa", a.serial || "—"],
                ["Centro de costo", a.costCenter || "—"],
                ["Proveedor", supplier?.name ?? "—"],
              ] as [string, string][]).map(([k, v]) => <div key={k} className="flex justify-between gap-3"><dt className="text-slate-500">{k}</dt><dd className="text-right">{v}</dd></div>)}
              {bill && <div className="flex justify-between gap-3"><dt className="text-slate-500">Factura</dt><dd>{bill.number}</dd></div>}
              {a.status === "disposed" && (
                <>
                  <div className="flex justify-between gap-3"><dt className="text-slate-500">Baja</dt><dd>{a.disposedAt ? day(a.disposedAt) : "—"}</dd></div>
                  <div className="flex justify-between gap-3"><dt className="text-slate-500">Motivo</dt><dd className="text-right">{a.disposalReason}</dd></div>
                  {!hideCost && <div className="flex justify-between gap-3"><dt className="text-slate-500">Valor recibido</dt><dd>{money(a.disposalProceeds, cur)}</dd></div>}
                </>
              )}
            </dl>
            <div className="mt-4 space-y-1 border-t border-slate-100 pt-3 text-xs text-slate-500">
              <p>Activo: {acc.get(a.assetAccountId)}</p>
              <p>Depreciación acumulada: {acc.get(a.accumAccountId)}</p>
              <p>Gasto: {acc.get(a.expenseAccountId)}</p>
            </div>
            {a.notes && <p className="mt-3 whitespace-pre-line text-sm text-slate-600">{a.notes}</p>}
          </Card>
          {canWrite && a.status !== "disposed" && (
            <Card title="Editar">
              <ActionForm action={saveAsset} className="space-y-3">
                <input type="hidden" name="id" value={a.id} />
                <Field label="Nombre *"><input name="name" required defaultValue={a.name} className={input} /></Field>
                <Field label="Ubicación"><input name="location" defaultValue={a.location} className={input} /></Field>
                <Field label="Responsable"><select name="employeeId" defaultValue={a.employeeId ?? ""} className={input}><option value="">Sin responsable</option>{employees.map((e) => <option key={e.id} value={e.id}>{e.name}</option>)}</select></Field>
                <Field label="Serial / placa"><input name="serial" defaultValue={a.serial} className={input} /></Field>
                <Field label="Centro de costo"><input name="costCenter" defaultValue={a.costCenter} className={input} /></Field>
                <Field label="Notas"><textarea name="notes" rows={2} defaultValue={a.notes} className={input} /></Field>
                {!hasDep && (
                  <>
                    <Field label="Vida útil (meses)"><input name="usefulLife" inputMode="numeric" defaultValue={a.usefulLifeMonths} className={input} /><input type="hidden" name="lifeUnit" value="months" /></Field>
                    <Field label="Valor residual"><input name="salvageValue" inputMode="decimal" defaultValue={Number(a.salvageValue).toLocaleString("es-CO")} className={input} /></Field>
                    <Field label="Área"><select name="area" defaultValue={a.area} className={input}>{Object.entries(AREAS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></Field>
                    <input type="hidden" name="oneMonthField" value="1" />
                    <label className="flex items-center gap-2 text-sm"><input type="checkbox" name="oneMonth" defaultChecked={a.oneMonth} /> Menor cuantía: depreciar en el mismo mes</label>
                  </>
                )}
                {hasDep && <p className="text-xs text-slate-500">Ya tiene depreciación registrada: la vida útil, el valor residual y el área ya no se cambian.</p>}
                <SubmitButton className={btn.primary}>Guardar</SubmitButton>
              </ActionForm>
            </Card>
          )}
          {canWrite && a.status !== "disposed" && (
            <Card title="Dar de baja o vender">
              <ActionForm action={dispose} className="space-y-3">
                <input type="hidden" name="id" value={a.id} />
                <Field label="Fecha *"><input type="date" name="date" required max={today} defaultValue={today} className={input} /></Field>
                <Field label="Motivo *"><input name="reason" required className={input} placeholder="Venta, daño, robo, obsolescencia…" /></Field>
                <Field label="Valor recibido" hint="0 si es una baja sin venta"><input name="proceeds" inputMode="decimal" className={input} placeholder="0" /></Field>
                <Field label="El dinero entró a">
                  <select name="proceedsTo" defaultValue="bank" className={input}><option value="bank">Banco o caja</option><option value="receivable">Queda por cobrar (1380 deudores varios)</option></select>
                </Field>
                <Field label="Banco o caja"><select name="journalId" defaultValue="" className={input}><option value="">—</option>{journals.map((j) => <option key={j.id} value={j.id}>{j.code} · {j.name}</option>)}</select></Field>
                {preview && <p className="text-xs text-slate-500">A hoy: depreciación acumulada {money(preview.accumulated, cur)} (incluye {money(preview.catchUp, cur)} hasta la fecha, que se registra en el mismo asiento) y valor en libros {money(preview.bookValue, cur)}. La diferencia con lo recibido va a 4245 (utilidad) o 5310 (pérdida).</p>}
                <ConfirmSubmit className={btn.danger} message="¿Dar de baja el activo? Se registra el asiento y ya no se deprecia más." pendingText="Registrando…">Registrar baja</ConfirmSubmit>
              </ActionForm>
            </Card>
          )}
          {canWrite && a.status !== "disposed" && !hasDep && (
            <Card title="Registrado por error">
              <ActionForm action={removeAsset}>
                <input type="hidden" name="id" value={a.id} />
                <p className="mb-3 text-xs text-slate-500">Borra el activo{a.acquisitionEntryId ? " y reversa el asiento de compra" : ""}. Solo mientras no tenga depreciación.</p>
                <ConfirmSubmit className={btn.secondary} message="¿Borrar este activo?" pendingText="Borrando…">Borrar activo</ConfirmSubmit>
              </ActionForm>
            </Card>
          )}
        </div>
      </div>
    </>
  );
}
