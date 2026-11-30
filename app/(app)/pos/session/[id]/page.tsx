import { notFound } from "next/navigation";
import Link from "@/components/plink";
import { requireModule } from "@/lib/core/context";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { btn, Card, Field, input, PageHeader } from "@/components/ui";
import { money } from "@/lib/ui/format";
import { PAY_LABEL, sessionSummary } from "@/lib/apps/pos";
import { closeShift } from "../../actions";
import { Terminal } from "./terminal";

export const metadata = { title: "Caja · Punto de venta" };

export default async function SessionPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ close?: string }> }) {
  const ctx = await requireModule("pos", "pos.read");
  const { id } = await params;
  const { close } = await searchParams;
  const exists = await ctx.db.posSession.findUnique({ where: { id }, select: { id: true } });
  if (!exists) notFound();
  const sum = await sessionSummary(ctx, id);
  const s = sum.session;
  const cur = ctx.org.currency;
  const canSell = ctx.can("pos.write") && s.status === "open";

  const header = (
    <PageHeader
      title={`${s.register.name} · ${s.number}`}
      subtitle={s.status === "open" ? `Turno abierto ${s.openedAt.toLocaleString("es-CO", { dateStyle: "medium", timeStyle: "short" })} · base ${money(s.openingCash, cur)}` : "Turno cerrado"}
      crumbs={[{ label: "Punto de venta", href: "/pos" }, { label: s.number }]}
      actions={
        <>
          <Link href={`/pos/orders?session=${s.id}`} className={btn.secondary}>Ventas del turno ({sum.orders})</Link>
          {canSell && (close ? <Link href={`/pos/session/${s.id}`} className={btn.secondary}>Volver a vender</Link> : <Link href={`/pos/session/${s.id}?close=1`} className={btn.danger}>Cerrar turno</Link>)}
        </>
      }
    />
  );

  if (canSell && !close) {
    const [products, customers] = await Promise.all([
      ctx.db.product.findMany({ where: { active: true, canBeSold: true, kind: { in: ["GOODS", "SERVICE"] } }, orderBy: { name: "asc" }, take: 2000, select: { id: true, name: true, sku: true, barcode: true, price: true, taxRate: true, category: true, stock: true, kind: true } }),
      ctx.db.customer.findMany({ where: { status: "ACTIVE" }, orderBy: { name: "asc" }, take: 1000, select: { id: true, name: true } }),
    ]);
    return (
      <>
        {header}
        <Terminal
          sessionId={s.id}
          customers={customers}
          products={products.map((p) => ({ id: p.id, name: p.name, sku: p.sku, barcode: p.barcode, price: Number(p.price), taxRate: Number(p.taxRate), category: p.category, stock: Number(p.stock), goods: p.kind === "GOODS" }))}
        />
      </>
    );
  }

  return (
    <>
      {header}
      <div className="grid gap-6 lg:grid-cols-2">
        <Card title="Resumen del turno">
          <dl className="space-y-2 text-sm">
            <div className="flex justify-between"><dt className="text-slate-500">Ventas</dt><dd className="tabular-nums">{money(sum.sales, cur)}</dd></div>
            <div className="flex justify-between"><dt className="text-slate-500">Devoluciones</dt><dd className="tabular-nums">−{money(sum.refunds, cur)}</dd></div>
            <div className="flex justify-between font-semibold"><dt>Neto</dt><dd className="tabular-nums">{money(sum.net, cur)}</dd></div>
            <div className="flex justify-between text-xs text-slate-500"><dt>IVA incluido</dt><dd className="tabular-nums">{money(sum.tax, cur)}</dd></div>
            <hr className="border-slate-100" />
            {Object.entries(sum.byMethod).map(([m, v]) => <div key={m} className="flex justify-between"><dt className="text-slate-500">{PAY_LABEL[m] ?? m}</dt><dd className="tabular-nums">{money(v, cur)}</dd></div>)}
            <hr className="border-slate-100" />
            <div className="flex justify-between"><dt className="text-slate-500">Base inicial</dt><dd className="tabular-nums">{money(s.openingCash, cur)}</dd></div>
            <div className="flex justify-between font-semibold"><dt>Efectivo esperado</dt><dd className="tabular-nums">{money(sum.expectedCash, cur)}</dd></div>
            {s.status === "closed" && (
              <>
                <div className="flex justify-between"><dt className="text-slate-500">Efectivo contado</dt><dd className="tabular-nums">{money(s.closingCash, cur)}</dd></div>
                <div className={`flex justify-between font-semibold ${Number(s.closingCash) - Number(s.expectedCash) === 0 ? "text-emerald-700" : "text-rose-600"}`}><dt>Diferencia</dt><dd className="tabular-nums">{money(Number(s.closingCash) - Number(s.expectedCash), cur)}</dd></div>
                {s.note && <p className="text-xs text-slate-500">Nota: {s.note}</p>}
              </>
            )}
          </dl>
        </Card>
        {canSell && (
          <Card title="Cerrar turno (arqueo)">
            <ActionForm action={closeShift} className="space-y-3">
              <input type="hidden" name="sessionId" value={s.id} />
              <Field label="Efectivo contado en caja *" hint={`Esperado: ${money(sum.expectedCash, cur)}`}><input name="closingCash" required inputMode="decimal" className={input} /></Field>
              <Field label="Observaciones"><textarea name="note" rows={3} className={input} /></Field>
              <SubmitButton className={btn.danger} pendingText="Cerrando…">Cerrar turno</SubmitButton>
            </ActionForm>
          </Card>
        )}
      </div>
    </>
  );
}
