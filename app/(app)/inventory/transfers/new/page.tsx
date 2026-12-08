import { requireModule } from "@/lib/core/context";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { DocLines } from "@/components/doc-lines";
import { btn, Card, Field, input, PageHeader } from "@/components/ui";
import { OP_KIND } from "@/lib/ui/stock-labels";
import { receiversForOthers } from "@/lib/apps/stock";
import { saveTransfer } from "../../actions";
import { TransferForm } from "./transfer-form";

export default async function NewTransfer({ searchParams }: PageProps<"/inventory/transfers/new">) {
  const ctx = await requireModule("inventory", "inventory.write");
  const { mode, from } = await searchParams;
  const advanced = mode === "advanced";
  const [warehouses, ops, locations, products] = await Promise.all([
    ctx.db.warehouse.findMany({ where: { active: true }, orderBy: { position: "asc" } }),
    ctx.db.operationType.findMany({ where: { warehouse: { active: true } }, include: { warehouse: true }, orderBy: [{ warehouse: { position: "asc" } }, { kind: "asc" }] }),
    ctx.db.location.findMany({ where: { active: true }, orderBy: [{ kind: "asc" }, { name: "asc" }] }).then((ls) => ls.filter((l) => l.kind !== "TRANSIT")),
    ctx.db.product.findMany({ where: { active: true, kind: "GOODS" }, orderBy: { name: "asc" } }),
  ]);
  const receivers = await receiversForOthers(ctx, warehouses);
  // Existencias y cantidad libre (sin lo apartado para salidas listas) por almacén
  const stock: Record<string, Record<string, { have: number; free: number }>> = {};
  if (!advanced) {
    const whOf = new Map(warehouses.map((w) => [w.stockLocationId, w.id]));
    const ids = warehouses.map((w) => w.stockLocationId!).filter(Boolean);
    const [quants, ready] = await Promise.all([
      ctx.db.stockQuant.findMany({ where: { locationId: { in: ids }, quantity: { not: 0 } } }),
      ctx.db.transfer.findMany({ where: { status: "ready", srcLocationId: { in: ids } }, select: { srcLocationId: true, lines: true } }),
    ]);
    for (const x of quants) (stock[x.productId] ??= {})[whOf.get(x.locationId)!] = { have: Number(x.quantity), free: Number(x.quantity) };
    for (const t of ready) for (const l of t.lines) {
      const x = stock[l.productId]?.[whOf.get(t.srcLocationId)!];
      if (x) x.free = Math.max(0, Math.round((x.free - Number(l.quantity) + Number(l.doneQty)) * 1000) / 1000);
    }
  }
  return (
    <>
      <PageHeader title="Nueva transferencia" crumbs={[{ label: "Transferencias", href: "/inventory/transfers" }, { label: "Nueva" }]}
        subtitle={advanced ? "Modo avanzado: elige el tipo de operación y las ubicaciones." : "Traslada uno o varios productos de un almacén a otro."}
        actions={<a href={advanced ? "/inventory/transfers/new" : "/inventory/transfers/new?mode=advanced"} className={btn.secondary}>{advanced ? "Entre almacenes" : "Modo avanzado"}</a>} />
      <Card>
        {!advanced ? (warehouses.length < 2
          ? <p className="text-sm text-stone-600">Necesitas al menos dos almacenes para trasladar. <a href="/inventory/warehouses" className="font-medium text-[var(--ork-violet)] underline">Crear otro almacén</a></p>
          : <TransferForm defaultFrom={typeof from === "string" ? from : undefined} stock={stock} warehouses={warehouses.map(({ id, code, name }) => ({ id, code, name, receiver: receivers.get(id) }))} products={products.map(({ id, sku, barcode, name, unit }) => ({ id, sku, barcode, name, unit }))} />
        ) : (
        <ActionForm action={saveTransfer} className="space-y-5">
          <input type="hidden" name="mode" value="advanced" />
            <div className="grid gap-4 sm:grid-cols-3">
              <Field label="Tipo de operación"><select name="operationTypeId" className={input}>{ops.map((o) => <option key={o.id} value={o.id}>{o.warehouse.code} · {o.name} ({OP_KIND[o.kind]})</option>)}</select></Field>
              <Field label="Desde (opcional)"><select name="srcLocationId" className={input}><option value="">Según tipo</option>{locations.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}</select></Field>
              <Field label="Hacia (opcional)"><select name="destLocationId" className={input}><option value="">Según tipo</option>{locations.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}</select></Field>
              <Field label="Documento origen"><input name="origin" className={input} /></Field>
              <Field label="Tercero"><input name="partnerName" className={input} /></Field>
            </div>
          <DocLines products={products.map((p) => ({ id: p.id, sku: p.sku, name: p.name, price: 0 }))} withPrice={false} freeText={false} />
          <SubmitButton className={btn.primary}>Crear transferencia</SubmitButton>
        </ActionForm>
        )}
      </Card>
    </>
  );
}
