import Link from "@/components/plink";
import { requireModule } from "@/lib/core/context";
import { receiverOptions, WAREHOUSE_KINDS, warehouseLimit, type WarehouseKind } from "@/lib/apps/stock";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { Badge, btn, Card, PageHeader } from "@/components/ui";
import { money, num } from "@/lib/ui/format";
import { WarehouseFields } from "../warehouse-fields";
import { saveWarehouse, warehouseAction } from "../actions";

export const metadata = { title: "Almacenes" };

export default async function Warehouses() {
  const ctx = await requireModule("inventory", "inventory.read");
  const [warehouses, quants, limit, people] = await Promise.all([
    ctx.db.warehouse.findMany({ orderBy: [{ active: "desc" }, { position: "asc" }], }),
    ctx.db.stockQuant.findMany({ include: { location: true, product: { select: { cost: true } } } }),
    warehouseLimit(ctx),
    receiverOptions(ctx),
  ]);
  const nameOf = new Map(people.map((p) => [p.id, p.name]));
  const manageUsers = ctx.can("org.users.manage");
  const active = warehouses.filter((w) => w.active);
  const main = active.find((w) => w.kind !== "QUARANTINE");
  const canWrite = ctx.can("inventory.write");
  const stats = (id: string) => {
    const qs = quants.filter((x) => x.location.warehouseId === id && Number(x.quantity) !== 0);
    return { refs: new Set(qs.map((x) => x.productId)).size, units: qs.reduce((s, x) => s + Number(x.quantity), 0), value: qs.reduce((s, x) => s + Number(x.quantity) * Number(x.product.cost), 0) };
  };
  return (
    <>
      <PageHeader title="Almacenes" subtitle={`${active.length} de ${limit} almacenes activos. La principal es la que se usa cuando un documento no indica almacén.`} />
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
        <div className="space-y-4 lg:col-span-2">
          {warehouses.map((w) => {
            const st = stats(w.id);
            return (
              <Card key={w.id} className={w.active ? "" : "opacity-60"}
                title={<span className="flex w-full flex-wrap items-center gap-2"><span className="rounded-md bg-[var(--ork-purple)] px-2 py-0.5 font-mono text-[11px] text-white">{w.code}</span><Link href={`/inventory?wh=${w.id}`} className="hover:underline">{w.name}</Link>{w.id === main?.id && <Badge tone="violet">Principal</Badge>}<Badge tone={w.kind === "QUARANTINE" ? "amber" : "slate"}>{WAREHOUSE_KINDS[w.kind as WarehouseKind] ?? w.kind}</Badge>{!w.active && <Badge>Archivado</Badge>}{w.active && <Link href={`/inventory?wh=${w.id}`} className={`${btn.small} whitespace-nowrap normal-case tracking-normal`}>Ver existencias →</Link>}</span>}>
                <div className="grid grid-cols-2 gap-4 sm:grid-cols-3">
                  <div><p className="text-xs text-stone-500">Referencias con stock</p><p className="text-lg font-semibold tabular-nums">{st.refs}</p></div>
                  <div><p className="text-xs text-stone-500">Unidades</p><p className="text-lg font-semibold tabular-nums">{num(st.units)}</p></div>
                  {!ctx.restricted("deny:costs") && <div><p className="text-xs text-stone-500">Valor a costo</p><p className="text-lg font-semibold tabular-nums">{money(st.value, ctx.org.currency)}</p></div>}
                </div>
                {(w.address || w.contact) && <p className="mt-3 text-sm text-stone-600">{[w.address, w.contact].filter(Boolean).join(" · ")}</p>}
                {w.receiverIds.length > 0 && <p className="mt-2 text-sm"><span className="text-stone-500">Recibe:</span> <b>{w.receiverIds.map((u) => nameOf.get(u) ?? "persona inactiva").join(" o ")}</b></p>}
                {canWrite && (
                  <div className="mt-4 flex flex-wrap items-start gap-2 border-t border-stone-100 pt-3">
                    {w.active && <Link href={`/inventory/transfers/new?from=${w.id}`} className={btn.small}>Trasladar desde aquí</Link>}
                    {w.active && <Link href={`/inventory/counts?wh=${w.id}`} className={btn.small}>Contar</Link>}
                    {w.active && w.id !== main?.id && w.kind !== "QUARANTINE" && (
                      <ActionForm action={warehouseAction}><input type="hidden" name="id" value={w.id} /><input type="hidden" name="op" value="main" /><SubmitButton className={btn.small}>Hacer principal</SubmitButton></ActionForm>
                    )}
                    <ActionForm action={warehouseAction}>
                      <input type="hidden" name="id" value={w.id} /><input type="hidden" name="op" value={w.active ? "archive" : "restore"} />
                      <SubmitButton className={btn.small}>{w.active ? "Archivar" : "Restaurar"}</SubmitButton>
                    </ActionForm>
                    <details className="w-full">
                      <summary className="cursor-pointer text-sm font-medium text-[var(--ork-violet)]">Editar datos</summary>
                      <ActionForm action={warehouseAction} className="mt-3 grid gap-3 sm:grid-cols-2">
                        <input type="hidden" name="id" value={w.id} /><input type="hidden" name="op" value="update" />
                        <WarehouseFields kinds={WAREHOUSE_KINDS} value={w} people={people} canAssign={manageUsers || w.receiverIds.includes(ctx.user.id)} />
                        <div><SubmitButton className={btn.primary}>Guardar</SubmitButton></div>
                      </ActionForm>
                    </details>
                  </div>
                )}
              </Card>
            );
          })}
        </div>
        {canWrite && (
          <Card title="Nuevo almacén">
            <p className="mb-2 text-sm text-stone-600">{active.length} de {limit} usados</p>
            <div className="mb-4 h-2 overflow-hidden rounded-full bg-stone-100"><div className="h-full rounded-full bg-[var(--ork-violet)]" style={{ width: `${(active.length / limit) * 100}%` }} /></div>
            {active.length < limit ? (
              <ActionForm action={saveWarehouse} className="space-y-3">
                <WarehouseFields kinds={WAREHOUSE_KINDS} people={people} />
                <SubmitButton className={btn.primary}>Crear almacén</SubmitButton>
              </ActionForm>
            ) : <p className="rounded-lg bg-amber-50 p-3 text-sm text-amber-900">Llegaste al máximo de {limit}. Archiva un almacén vacío para crear otro.</p>}
          </Card>
        )}
      </div>
    </>
  );
}
