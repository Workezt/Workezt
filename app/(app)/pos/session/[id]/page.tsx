import { notFound } from "next/navigation";
import Link from "@/components/plink";
import { requireModule } from "@/lib/core/context";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { btn, Card, Field, input, PageHeader, Table, td } from "@/components/ui";
import { dateTime, money } from "@/lib/ui/format";
import { CASH_KIND, EXPENSE_ACCOUNTS, zReport } from "@/lib/apps/pos-extras";
import { canSeeSession } from "@/lib/apps/pos";
import { cashMoveAction, closeShift } from "../../actions";
import { Terminal } from "./terminal";

export const metadata = { title: "Caja · Punto de venta" };

export default async function SessionPage({ params, searchParams }: PageProps<"/pos/session/[id]">) {
  const ctx = await requireModule("pos", "pos.read");
  const { id } = await params;
  const sp = await searchParams;
  const view = sp.close ? "close" : sp.cash ? "cash" : "sell";
  const exists = await ctx.db.posSession.findUnique({ where: { id }, select: { id: true, openedById: true } });
  // El cajero solo ve sus propios turnos
  if (!exists || !canSeeSession(ctx, exists)) notFound();
  const z = await zReport(ctx, id);
  const s = z.session;
  const cur = ctx.org.currency;
  const open = s.status === "open";
  const canSell = ctx.can("pos.write") && open;
  const tab = (key: string, label: string, href: string) => <Link href={href} className={`rounded-full px-3 py-1 text-sm ${view === key ? "bg-[var(--ork-purple)] text-white" : "text-stone-700 hover:bg-stone-100"}`}>{label}</Link>;

  const header = (
    <PageHeader
      title={`${s.register.name} · ${s.number}`}
      subtitle={open ? `Turno abierto ${dateTime(s.openedAt)} por ${z.openedBy} · base ${money(s.openingCash, cur)} · ${z.tickets} ventas · ${money(z.net, cur)}` : `Turno cerrado ${dateTime(s.closedAt)} por ${z.closedBy}`}
      crumbs={[{ label: "Punto de venta", href: "/pos" }, { label: s.number }]}
      actions={
        <div className="flex flex-wrap items-center gap-2">
          {canSell && <div className="flex gap-1 rounded-full border border-[var(--ork-rule)] p-0.5">
            {tab("sell", "Vender", `/pos/session/${s.id}`)}{tab("cash", "Entradas / salidas", `/pos/session/${s.id}?cash=1`)}{tab("close", "Cerrar turno", `/pos/session/${s.id}?close=1`)}
          </div>}
          <Link href={`/pos/orders?session=${s.id}`} className={btn.secondary}>Ventas ({z.orders})</Link>
          <Link href={`/print/pos/session/${s.id}`} target="_blank" className={btn.secondary}>{open ? "Informe X" : "Informe Z"}</Link>
        </div>
      }
    />
  );

  if (canSell && view === "sell") {
    const products = await ctx.db.product.findMany({ where: { active: true, canBeSold: true, kind: { in: ["GOODS", "SERVICE", "COMBO"] } }, orderBy: { name: "asc" }, take: 3000, select: { id: true, name: true, sku: true, barcode: true, price: true, taxRate: true, category: true, stock: true, kind: true } });
    const r = s.register;
    return (
      <>
        {header}
        <Terminal
          sessionId={s.id}
          rules={{ maxDiscountPct: ctx.can("pos.manage") ? 100 : r.maxDiscountPct, allowPriceChange: r.allowPriceChange || ctx.can("pos.manage"), autoPrint: r.autoPrint, quickCash: r.quickCash }}
          canCreateCustomer={ctx.can("crm.customers.write") && ctx.hasModule("crm")}
          products={products.map((p) => ({ id: p.id, name: p.name, sku: p.sku, barcode: p.barcode, price: Number(p.price), taxRate: Number(p.taxRate), category: p.category, stock: Number(p.stock), goods: p.kind === "GOODS" }))}
        />
      </>
    );
  }

  const journals = view === "cash" ? await ctx.db.journal.findMany({ where: { active: true, type: { in: ["BANK", "CASH"] }, id: { not: s.register.cashJournalId } }, orderBy: { code: "asc" } }) : [];
  const line = (l: string, v: unknown, cls = "") => <div key={l} className={`flex justify-between ${cls}`}><dt className="text-slate-500">{l}</dt><dd className="tabular-nums">{money(v as number, cur)}</dd></div>;

  return (
    <>
      {header}
      <div className="grid gap-6 lg:grid-cols-2">
        <Card title={open ? "Resumen del turno (informe X)" : "Cierre del turno (informe Z)"}>
          <dl className="space-y-2 text-sm">
            {line("Ventas", z.sales)}
            {line("Devoluciones", -z.refunds)}
            <div className="flex justify-between font-semibold"><dt>Neto</dt><dd className="tabular-nums">{money(z.net, cur)}</dd></div>
            <div className="flex justify-between text-xs text-slate-500"><dt>{z.tickets} tiquetes · promedio</dt><dd className="tabular-nums">{money(z.avgTicket, cur)}</dd></div>
            <div className="flex justify-between text-xs text-slate-500"><dt>IVA incluido</dt><dd className="tabular-nums">{money(z.tax, cur)}</dd></div>
            <hr className="border-slate-100" />
            {Object.entries(z.byMethod).map(([m, v]) => line(z.payLabel[m] ?? m, v))}
            <hr className="border-slate-100" />
            {line("Base inicial", s.openingCash)}
            {line("Efectivo de ventas", z.byMethod.cash)}
            {z.cashIn > 0 && line("Entradas de efectivo", z.cashIn)}
            {z.cashOut > 0 && line("Retiros y gastos", -z.cashOut)}
            <div className="flex justify-between font-semibold"><dt>Efectivo esperado</dt><dd className="tabular-nums">{money(z.expectedCash, cur)}</dd></div>
            {!open && (
              <>
                {line("Efectivo contado", s.closingCash)}
                <div className={`flex justify-between font-semibold ${z.difference === 0 ? "text-emerald-700" : "text-rose-600"}`}><dt>{z.difference! > 0 ? "Sobrante" : z.difference! < 0 ? "Faltante" : "Diferencia"}</dt><dd className="tabular-nums">{money(z.difference, cur)}</dd></div>
                {s.note && <p className="text-xs text-slate-500">Nota: {s.note}</p>}
              </>
            )}
          </dl>
        </Card>

        {canSell && view === "close" && (
          <Card title="Cerrar turno (arqueo)">
            <ActionForm action={closeShift} className="space-y-3">
              <input type="hidden" name="sessionId" value={s.id} />
              <Field label="Efectivo contado en caja *" hint={`Cuenta billetes y monedas. Esperado: ${money(z.expectedCash, cur)}`}><input name="closingCash" required inputMode="decimal" autoFocus className={input} /></Field>
              <Field label="Observaciones"><textarea name="note" rows={3} className={input} placeholder="Explica cualquier diferencia" /></Field>
              <SubmitButton className={btn.danger} pendingText="Cerrando…">Cerrar turno</SubmitButton>
              <p className="text-xs text-slate-500">Después del cierre podrás imprimir el informe Z.</p>
            </ActionForm>
          </Card>
        )}

        {canSell && view === "cash" && (
          <Card title="Entrada o salida de efectivo">
            <ActionForm action={cashMoveAction} className="space-y-3">
              <input type="hidden" name="sessionId" value={s.id} />
              <Field label="Tipo"><select name="kind" className={input}><option value="OUT">Retiro (consignar / caja fuerte)</option><option value="EXPENSE">Gasto pagado con la caja</option><option value="IN">Entrada (más base o sencillo)</option></select></Field>
              <Field label="Valor *"><input name="amount" required inputMode="decimal" className={input} /></Field>
              <Field label="Motivo *"><input name="reason" required className={input} placeholder="Consignación, compra de bolsas, sencillo…" /></Field>
              <Field label="Banco o caja de contrapartida (retiros y entradas)"><select name="counterJournalId" className={input}>{journals.map((j) => <option key={j.id} value={j.id}>{j.name}</option>)}</select></Field>
              <Field label="Cuenta del gasto (solo gastos)"><select name="accountCode" className={input}>{EXPENSE_ACCOUNTS.map((a) => <option key={a.code} value={a.code}>{a.code} · {a.label}</option>)}</select></Field>
              <SubmitButton className={btn.primary}>Registrar</SubmitButton>
            </ActionForm>
          </Card>
        )}

        {z.moves.length > 0 && (
          <Card title="Movimientos de efectivo" padded={false} className="lg:col-span-2">
            <Table head={["Hora", "Tipo", "Motivo", "Valor"]} right={[3]}>
              {z.moves.map((m) => (
                <tr key={m.id} className="border-t border-stone-100">
                  <td className={td}>{dateTime(m.createdAt)}</td><td className={td}>{CASH_KIND[m.kind]}</td><td className={td}>{m.reason}</td>
                  <td className={`${td} text-right tabular-nums ${m.kind === "IN" ? "text-emerald-700" : "text-rose-600"}`}>{m.kind === "IN" ? "+" : "−"}{money(m.amount, cur)}</td>
                </tr>
              ))}
            </Table>
          </Card>
        )}

        {z.byProduct.length > 0 && (
          <Card title="Lo más vendido en el turno" padded={false} className="lg:col-span-2">
            <Table head={["Producto", "Cantidad", "Total"]} right={[1, 2]}>
              {z.byProduct.slice(0, 15).map((p) => (
                <tr key={p.name} className="border-t border-stone-100"><td className={td}>{p.name}</td><td className={`${td} text-right`}>{p.qty.toLocaleString("es-CO")}</td><td className={`${td} text-right tabular-nums`}>{money(p.total, cur)}</td></tr>
              ))}
            </Table>
          </Card>
        )}
      </div>
    </>
  );
}
