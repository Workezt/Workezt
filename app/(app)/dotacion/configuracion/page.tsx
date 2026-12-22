import { requireModule } from "@/lib/core/context";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { Badge, btn, Card, Field, input } from "@/components/ui";
import { dateTime, money } from "@/lib/ui/format";
import { dotacionWarehouse } from "@/lib/apps/dotacion/engine";
import { GROUPS, SIZE_SETS } from "@/lib/apps/dotacion/rules";
import { saveItemAction, warehouseAction } from "../actions";
import { Header, SetupNeeded } from "../_ui";

export const metadata = { title: "Configuración de dotación" };

const ACTIONS: Record<string, string> = {
  DotacionSetup: "Preparó Dotación", DotacionWarehouseSet: "Cambió la bodega", DotacionPeriodOpened: "Abrió un periodo", DotacionPeriodClosed: "Cerró un periodo",
  DotacionPeriodReopened: "Reabrió un periodo", DotacionDecision: "Decidió si una persona recibe", DotacionItemCreated: "Agregó una prenda", DotacionItemUpdated: "Editó una prenda",
  DotacionKitSaved: "Guardó prendas y tallas", DotacionPurchaseCreated: "Creó una orden de compra", DotacionCount: "Registró un conteo", DotacionDelivered: "Registró una entrega",
  DotacionExchanged: "Registró un cambio de talla", DotacionDeliveryCanceled: "Anuló una entrega", DotacionImported: "Importó el Excel",
};

function detail(c: Record<string, unknown>) {
  const parts = [c.employee, c.number, c.name, c.period, c.item, c.supplier, c.warehouse, c.reason].filter((x) => typeof x === "string" && x);
  return parts.join(" · ");
}

function ItemForm({ item }: { item?: { id: string; name: string; group: string; sizes: string[]; hasCut: boolean; price: unknown; importAliases: string[]; active: boolean } }) {
  return (
    <ActionForm action={saveItemAction} className="grid gap-3 sm:grid-cols-2">
      {item && <input type="hidden" name="id" value={item.id} />}
      <Field label="Nombre"><input name="name" required defaultValue={item?.name} className={input} /></Field>
      <Field label="Tipo"><select name="group" defaultValue={item?.group ?? "Superior"} className={input}>{GROUPS.map((g) => <option key={g}>{g}</option>)}</select></Field>
      <Field label="Juego de tallas"><select name="preset" defaultValue="" className={input}><option value="">Las que escribo abajo</option>{Object.entries(SIZE_SETS).map(([k, v]) => <option key={k} value={k}>{v.label}</option>)}</select></Field>
      <Field label="Tallas, separadas por coma"><input name="sizes" defaultValue={item?.sizes.join(", ") ?? "XS, S, M, L, XL, XXL, XXXL"} className={input} /></Field>
      <Field label="Precio de referencia por unidad"><input name="price" inputMode="numeric" defaultValue={Number(item?.price ?? 0) || ""} className={input} /></Field>
      <Field label="Otros nombres en el Excel" hint="Separados por coma"><input name="aliases" defaultValue={item?.importAliases.join(", ")} className={input} /></Field>
      <label className="flex min-h-11 items-center gap-3 text-sm"><input type="checkbox" name="hasCut" defaultChecked={item?.hasCut} className="h-5 w-5 accent-[var(--ork-violet)]" />Tiene corte de dama y de caballero</label>
      {item && <label className="flex min-h-11 items-center gap-3 text-sm"><input type="hidden" name="activeField" value="1" /><input type="checkbox" name="active" defaultChecked={item.active} className="h-5 w-5 accent-[var(--ork-violet)]" />Disponible para asignar</label>}
      <div className="sm:col-span-2"><SubmitButton className={btn.primary}>{item ? "Guardar" : "Agregar prenda"}</SubmitButton></div>
    </ActionForm>
  );
}

/** Catálogo de prendas, bodega de Dotación y últimos cambios. */
export default async function Settings() {
  const ctx = await requireModule("dotacion", "dotacion.write");
  const [items, wh, warehouses, log] = await Promise.all([
    ctx.db.dotacionItem.findMany({ orderBy: [{ sortOrder: "asc" }, { name: "asc" }] }),
    dotacionWarehouse(ctx),
    ctx.db.warehouse.findMany({ where: { active: true, kind: { not: "QUARANTINE" } }, orderBy: { position: "asc" }, select: { id: true, name: true, code: true } }),
    ctx.db.auditLog.findMany({ where: { action: { startsWith: "Dotacion" } }, orderBy: { createdAt: "desc" }, take: 40 }),
  ]);
  if (!items.length && !wh) return <><Header title="Configuración" subtitle="Catálogo de prendas y bodega." /><SetupNeeded ctx={ctx} /></>;
  const users = new Map((await ctx.db.membership.findMany({ where: { userId: { in: [...new Set(log.map((l) => l.actorId).filter((x): x is string => !!x))] } }, select: { userId: true, user: { select: { name: true } } } })).map((m) => [m.userId, m.user.name]));

  return (
    <>
      <Header title="Configuración" subtitle="Catálogo de prendas con sus tallas, la bodega de Dotación y los últimos cambios." />
      <div className="grid gap-6 lg:grid-cols-5">
        <div className="space-y-6 lg:col-span-3">
          <Card title="Catálogo de prendas" padded={false}>
            <ul className="divide-y divide-slate-100">
              {items.map((i) => (
                <li key={i.id}>
                  <details className="group px-5 py-3">
                    <summary className="flex cursor-pointer list-none items-center justify-between gap-2">
                      <span>
                        <b className="font-medium text-slate-900">{i.name}</b>
                        <small className="block text-slate-500">{i.group}{i.hasCut ? " · corte dama y caballero" : ""} · {i.sizes.join(", ")}</small>
                      </span>
                      <span className="flex shrink-0 gap-1">{!i.active && <Badge>Inactiva</Badge>}{Number(i.price) > 0 && <Badge tone="violet">{money(i.price)}</Badge>}</span>
                    </summary>
                    <div className="mt-3"><ItemForm item={i} /></div>
                  </details>
                </li>
              ))}
            </ul>
          </Card>
          <Card title="Agregar prenda"><ItemForm /></Card>
        </div>
        <div className="space-y-6 lg:col-span-2">
          <Card title="Bodega de Dotación">
            <p className="mb-3 text-sm text-slate-600">Las prendas son productos de Inventario (con una variante por corte y talla) y su existencia vive en esta bodega: compras, conteos y entregas se mueven allí.</p>
            <ActionForm action={warehouseAction} className="space-y-3">
              <Field label="Bodega"><select name="warehouseId" defaultValue={wh?.id ?? ""} className={input}><option value="">Elegir</option>{warehouses.map((w) => <option key={w.id} value={w.id}>{w.name} ({w.code})</option>)}</select></Field>
              <SubmitButton className={btn.secondary}>Guardar bodega</SubmitButton>
            </ActionForm>
            {!wh && (
              <ActionForm action={warehouseAction} className="mt-3"><input type="hidden" name="create" value="1" /><SubmitButton className={btn.primary}>Crear bodega «Dotación»</SubmitButton></ActionForm>
            )}
          </Card>
          <Card title="Últimos cambios" padded={false}>
            {log.length === 0 ? <p className="px-5 py-6 text-sm text-slate-400">Sin cambios registrados.</p> : (
              <ul className="divide-y divide-slate-100">
                {log.map((l) => (
                  <li key={l.id} className="px-5 py-2.5 text-sm">
                    {ACTIONS[l.action] ?? l.action}{detail(l.changes as Record<string, unknown>) ? `: ${detail(l.changes as Record<string, unknown>)}` : ""}
                    <p className="text-xs text-slate-500">{dateTime(l.createdAt)}{l.actorId ? ` · ${users.get(l.actorId) ?? ""}` : ""}</p>
                  </li>
                ))}
              </ul>
            )}
          </Card>
        </div>
      </div>
    </>
  );
}
