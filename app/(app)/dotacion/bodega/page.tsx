import NextLink from "next/link";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { btn, Card, Field, input } from "@/components/ui";
import { dateTime } from "@/lib/ui/format";
import { groupByGarment, keyLabel } from "@/lib/apps/dotacion/engine";
import { CUT_LABEL, key, sizeOrder } from "@/lib/apps/dotacion/rules";
import { countAction } from "../actions";
import { canWrite, dotacionPage, Header, N, Note, one, SetupNeeded, SizeChips, type SP } from "../_ui";

export const metadata = { title: "Bodega de dotación" };

/** Lo que hay en la bodega de Dotación, por prenda y talla, y el conteo físico. */
export default async function Stock({ searchParams }: PageProps<"/dotacion/bodega">) {
  const sp: SP = await searchParams;
  const { ctx, period, board } = await dotacionPage(sp);
  if (!period || !board) return <><Header title="Bodega" subtitle="Lo que hay disponible para entregar." /><SetupNeeded ctx={ctx} /></>;
  const stock = new Map([...board.stock].filter(([, q]) => q !== 0));
  const groups = groupByGarment(board, stock);
  const units = [...stock.values()].filter((q) => q > 0).reduce((a, b) => a + b, 0);
  const negative = [...stock.values()].some((q) => q < 0);
  const w = canWrite(ctx);
  const garments = [...board.itemMap.values()].filter((i) => i.active).flatMap((i) => (i.hasCut ? [{ k: `${i.id}~DAMA`, label: `${i.name} dama` }, { k: `${i.id}~CABALLERO`, label: `${i.name} caballero` }] : [{ k: `${i.id}~`, label: i.name }]));
  const pick = one(sp.count);
  const [pickItem, pickCut = ""] = pick.split("~");
  const item = pick ? board.itemMap.get(pickItem) : null;
  const productIds = [...board.productOf.values()];
  const counts = board.wh && productIds.length ? await ctx.db.stockMovement.findMany({
    where: { type: "ADJUST", productId: { in: productIds }, OR: [{ fromLocationId: board.wh.stockLocationId! }, { toLocationId: board.wh.stockLocationId! }] },
    orderBy: { createdAt: "desc" }, take: 20, select: { id: true, productId: true, quantity: true, toLocationId: true, reference: true, createdAt: true },
  }) : [];
  const keyOfProduct = new Map([...board.productOf].map(([k, id]) => [id, k]));

  return (
    <>
      <Header title="Bodega" subtitle={`Lo que hay disponible para entregar${board.wh ? ` en ${board.wh.name}` : ""}. Es la misma existencia de Inventario.`}
        actions={board.wh ? <NextLink href="/inventory/warehouses" className={btn.secondary}>Ver en Inventario</NextLink> : undefined} />
      {!board.wh && <Note tone="warn" title="Falta la bodega de Dotación">Elígela en <NextLink href="/dotacion/configuracion" className="underline">Configuración</NextLink>.</Note>}
      <div className="grid gap-6 lg:grid-cols-5">
        <Card title={`Existencias · ${N(units)}`} className="lg:col-span-3">
          {negative && <p className="mb-3 rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-800">Los números en rojo son prendas entregadas que nunca se registraron como recibidas. Haz un conteo para corregirlos.</p>}
          {groups.length === 0 ? <p className="py-4 text-sm text-slate-400">La bodega está vacía. Registra un conteo de lo que ya tienes, o recibe un pedido en Compras.</p> : (
            <div className="divide-y divide-slate-100">
              {groups.map((g) => (
                <div key={`${g.itemId}~${g.cut}`} className="py-3">
                  <div className="flex items-center justify-between"><b className="font-medium text-slate-900">{g.label}</b><span className="text-sm tabular-nums text-slate-500">{N(g.total)}</span></div>
                  <SizeChips sizes={g.sizes} />
                </div>
              ))}
            </div>
          )}
        </Card>
        <div className="space-y-6 lg:col-span-2">
          {w && board.wh && (
            <Card title="Registrar conteo">
              <form className="mb-3 flex gap-2">
                <input type="hidden" name="p" value={period.id} />
                <select name="count" defaultValue={pick} className={input} aria-label="Prenda que vas a contar">
                  <option value="">Elige la prenda</option>
                  {garments.map((g) => <option key={g.k} value={g.k}>{g.label}</option>)}
                </select>
                <button className={btn.secondary}>Contar</button>
              </form>
              {item && (
                <ActionForm action={countAction} className="space-y-3">
                  <p className="text-sm text-slate-600">Escribe cuántas unidades hay realmente de {item.name.toLowerCase()}{pickCut ? ` ${CUT_LABEL[pickCut]}` : ""}. Workezt ajusta solo la diferencia.</p>
                  <input type="hidden" name="itemId" value={item.id} /><input type="hidden" name="cut" value={pickCut} />
                  <div className="grid grid-cols-[repeat(auto-fill,minmax(80px,1fr))] gap-2">
                    {[...item.sizes].sort((a, b) => sizeOrder(a) - sizeOrder(b)).map((s) => {
                      const q = board.stock.get(key(item.id, pickCut, s)) ?? 0;
                      return (
                        <Field key={s} label={s}>
                          <input type="hidden" name={`e.${s}`} value={q} />
                          <input type="number" min={0} step={1} name={`c.${s}`} defaultValue={Math.max(0, q)} className={`${input} ${q < 0 ? "border-rose-300" : ""}`} />
                        </Field>
                      );
                    })}
                  </div>
                  <Field label="Razón"><input name="note" defaultValue="Conteo físico" className={input} /></Field>
                  <SubmitButton className={btn.primary}>Guardar conteo</SubmitButton>
                </ActionForm>
              )}
            </Card>
          )}
          <Card title="Últimos conteos" padded={false}>
            {counts.length === 0 ? <p className="px-5 py-6 text-sm text-slate-400">Sin conteos.</p> : (
              <ul className="divide-y divide-slate-100">
                {counts.map((c) => {
                  const k = keyOfProduct.get(c.productId);
                  const [itemId, cut, size] = (k ?? "~~").split("~");
                  const up = c.toLocationId === board.wh?.stockLocationId;
                  return (
                    <li key={c.id} className="px-5 py-2.5 text-sm">
                      {keyLabel(board, itemId, cut)}, talla {size}: <b className={up ? "text-emerald-700" : "text-rose-700"}>{up ? "+" : "−"}{N(Number(c.quantity))}</b>
                      <p className="text-xs text-slate-500">{dateTime(c.createdAt)} · {c.reference}</p>
                    </li>
                  );
                })}
              </ul>
            )}
          </Card>
        </div>
      </div>
    </>
  );
}
