import NextLink from "next/link";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { CopyButton } from "@/components/copy-button";
import { Badge, btn, Card, Field, input } from "@/components/ui";
import { dateTime } from "@/lib/ui/format";
import { dotacionPurchases, groupByGarment, purchaseText, STATUS_PO } from "@/lib/apps/dotacion/engine";
import { purchaseAction } from "../actions";
import { canWrite, dotacionPage, Header, N, Note, one, PeriodChips, pl, SetupNeeded, SizeChips, type SP } from "../_ui";

export const metadata = { title: "Comprar dotación" };

/** Cuánto pedir de cada prenda y talla: lo que falta entregar menos la bodega y lo que ya viene en camino. */
export default async function Buy({ searchParams }: PageProps<"/dotacion/comprar">) {
  const sp: SP = await searchParams;
  const { ctx, period, all, board } = await dotacionPage(sp, "dotacion.write");
  if (!period || !board) return <><Header title="Comprar" subtitle="Cuánto pedir de cada prenda y talla." /><SetupNeeded ctx={ctx} /></>;
  const groups = groupByGarment(board, board.bal.toBuy);
  const total = groups.reduce((s, g) => s + g.total, 0);
  const orders = await dotacionPurchases(ctx);
  const suppliers = await ctx.db.supplier.findMany({ where: { active: true }, select: { name: true }, orderBy: { name: "asc" }, take: 300 });
  const can = canWrite(ctx) && ctx.can("purchasing.write") && !period.closedAt;
  const created = one(sp.ok);
  const createdPo = created ? orders.find((o) => o.number === created) : null;
  const orgName = board.org.legalName || board.org.name;

  return (
    <>
      <Header title="Comprar" subtitle="Lo que falta entregar, menos lo que hay en bodega y lo que ya viene en camino."
        actions={<a href={`/dotacion/export?p=${period.id}&only=comprar`} className={btn.secondary}>Descargar Excel</a>} />
      <PeriodChips all={all} current={period.id} path="/dotacion/comprar" />
      {createdPo && (
        <Note tone="ok" title={`Orden ${createdPo.number} creada en Compras`}>
          Confírmala con el proveedor y, cuando llegue, recíbela en <NextLink href={`/purchasing/orders/${createdPo.id}`} className="font-medium underline">Compras</NextLink>: las prendas entran a la bodega de Dotación.
        </Note>
      )}
      {!board.wh && <Note tone="warn" title="Falta la bodega de Dotación">Elígela en <NextLink href="/dotacion/configuracion" className="underline">Configuración</NextLink> para poder comprar.</Note>}

      <div className="grid gap-6 lg:grid-cols-5">
        <Card title={`Por comprar · ${N(total)}`} className="lg:col-span-3">
          {board.bal.noSize > 0 && <p className="mb-3 rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-800">{pl(board.bal.noSize, "prenda no se cuenta", "prendas no se cuentan")} porque falta la talla. Complétala en Personas.</p>}
          {groups.length === 0 ? <p className="py-4 text-sm text-slate-400">No falta comprar nada para este periodo.</p> : can && board.wh ? (
            <ActionForm action={purchaseAction} className="space-y-4">
              <input type="hidden" name="periodId" value={period.id} />
              <div className="divide-y divide-slate-100">
                {groups.map((g) => {
                  const gk = `${g.itemId}~${g.cut}`, unknown = g.cut === "?";
                  return (
                    <div key={gk} className="py-3">
                      <label className="flex items-center gap-3">
                        <input type="checkbox" name="g" value={gk} defaultChecked={!unknown} className="h-5 w-5 accent-[var(--ork-violet)]" />
                        <span className="font-medium text-slate-900">{g.label}</span><span className="text-sm text-slate-500">· {N(g.total)}</span>
                      </label>
                      {unknown && <p className="ml-8 text-xs text-rose-600">Hay personas sin sexo definido: complétalo en su ficha para saber el corte.</p>}
                      <div className="ml-8"><SizeChips sizes={g.sizes} /></div>
                      <div className="ml-8 mt-2 max-w-[220px]"><Field label="Precio por unidad"><input name={`price.${gk}`} inputMode="numeric" placeholder="Opcional" defaultValue={Number(board.itemMap.get(g.itemId)?.price ?? 0) || ""} className={input} /></Field></div>
                    </div>
                  );
                })}
              </div>
              <Field label="Proveedor" hint="Escribe o elige. Si es nuevo, se crea en Compras → Proveedores.">
                <input name="supplier" list="dot-suppliers" required autoComplete="off" className={input} />
              </Field>
              <datalist id="dot-suppliers">{suppliers.map((s) => <option key={s.name} value={s.name} />)}</datalist>
              <Field label="Nota para el proveedor"><input name="note" className={input} maxLength={500} /></Field>
              <SubmitButton className={btn.primary} pendingText="Creando…">Crear orden de compra</SubmitButton>
            </ActionForm>
          ) : (
            <div className="divide-y divide-slate-100">
              {groups.map((g) => <div key={`${g.itemId}~${g.cut}`} className="py-3"><b className="font-medium">{g.label}</b> <span className="text-sm text-slate-500">· {N(g.total)}</span><SizeChips sizes={g.sizes} /></div>)}
              {!ctx.can("purchasing.write") && <p className="pt-3 text-xs text-slate-500">Para crear la orden necesitas el permiso de Compras.</p>}
            </div>
          )}
        </Card>

        <Card title="Pedidos a proveedores" padded={false} className="lg:col-span-2">
          {orders.length === 0 ? <p className="px-5 py-6 text-sm text-slate-400">Todavía no hay pedidos.</p> : (
            <ul className="divide-y divide-slate-100">
              {orders.map((o) => {
                const st = STATUS_PO[o.status] ?? { label: o.status, tone: "slate" };
                return (
                  <li key={o.id} className="px-5 py-3 text-sm">
                    <div className="flex items-center justify-between gap-2">
                      <NextLink href={`/purchasing/orders/${o.id}`} className="font-medium text-[var(--ork-violet)] hover:underline">{o.number} · {o.supplier}</NextLink>
                      <Badge tone={st.tone}>{st.label}</Badge>
                    </div>
                    <p className="text-slate-500">{N(o.received)} de {pl(o.ordered, "prenda recibida", "prendas recibidas")} · {dateTime(o.createdAt)}</p>
                    <div className="mt-2 flex gap-2">
                      <CopyButton text={purchaseText(orgName, o)} label="Copiar para WhatsApp" />
                      {o.status !== "canceled" && o.received < o.ordered && <NextLink href={`/purchasing/orders/${o.id}`} className={btn.small}>Confirmar o recibir</NextLink>}
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </Card>
      </div>
    </>
  );
}
