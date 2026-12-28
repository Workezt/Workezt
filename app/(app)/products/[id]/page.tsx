import Link from "@/components/plink";
import { notFound } from "next/navigation";
import { requireModule } from "@/lib/core/context";
import { isTracked, lotStock } from "@/lib/apps/lots";
import { getFieldDefs } from "@/lib/core/custom-fields";
import { RecordTopBar, type SmartButton } from "@/components/record/top-bar";
import { Chatter } from "@/components/record/chatter";
import { StatusPill } from "@/components/list/status-pill";
import { date, money, num } from "@/lib/ui/format";
import { RULE_ACTION } from "@/lib/ui/stock-labels";
import { ProductForm } from "../product-form";
import { listFamilies } from "@/lib/apps/families";
import { toggleArchive } from "../actions";
import { ActionForm } from "@/components/action-form";
import { nowMs } from "@/lib/ui/clock";
import { operationalProducts } from "@/lib/apps/operational-products";
import { packPrices, priceHistory } from "@/lib/apps/pricing";
import { PricesCard } from "./prices-card";
import { comboDetail, isKit } from "@/lib/apps/combos";
import { ComboCard } from "./combo-card";
import { SupplierPricesCard } from "./supplier-prices-card";
import { listSupplierPrices } from "@/lib/apps/supplier-prices";
import { variantCandidates, variantSummary } from "@/lib/apps/variants";
import { VariantOfBanner, VariantsCard } from "./variants-card";

const n = (v: unknown) => Number(v ?? 0);
const YEAR = 365 * 86400000;

export default async function ProductDetail({ params, searchParams }: PageProps<"/products/[id]">) {
  const ctx = await requireModule("products", "products.read");
  const { id } = await params;
  const { aviso } = await searchParams;
  // Compras del producto: solo con permiso de compras; los precios, además, solo si el rol puede ver costos
  const canSeePurchases = ctx.hasModule("purchasing") && ctx.can("purchasing.read");
  const hideCost = ctx.restricted("deny:costs");
  const p = await ctx.db.product.findUnique({ where: { id, AND: [operationalProducts(ctx.org.slug)] } });
  if (!p) notFound();
  const since = new Date(nowMs() - YEAR);
  const [defs, cats, suppliers, order, soLines, poLines, boms, rules, quants, warehouses] = await Promise.all([
    getFieldDefs(ctx.db, "product"),
    ctx.db.product.findMany({ where: { category: { not: null } }, distinct: ["category"], select: { category: true } }),
    ctx.hasModule("purchasing") ? ctx.db.supplier.findMany({ where: { OR: [{ active: true }, ...(p.defaultSupplierId ? [{ id: p.defaultSupplierId }] : [])] }, select: { id: true, name: true }, orderBy: { name: "asc" } }) : [],
    ctx.db.product.findMany({ where: { ...operationalProducts(ctx.org.slug), active: p.active }, select: { id: true }, orderBy: { name: "asc" } }),
    ctx.hasModule("sales") ? ctx.db.salesOrderLine.findMany({ where: { productId: id, order: { organizationId: ctx.orgId, createdAt: { gte: since }, status: { not: "canceled" }, ...(ctx.restricted("scope:own:sales") ? { ownerId: ctx.user.id } : {}) } }, include: { order: { include: { customer: true } } }, orderBy: { order: { createdAt: "desc" } } }) : [],
    canSeePurchases ? ctx.db.purchaseOrderLine.findMany({ where: { productId: id, order: { organizationId: ctx.orgId, createdAt: { gte: since }, status: { in: ["purchase", "received"] } } }, include: { order: { include: { supplier: true } } }, orderBy: { order: { createdAt: "desc" } } }) : [],
    ctx.hasModule("manufacturing") ? ctx.db.bom.count({ where: { productId: id } }) : 0,
    ctx.hasModule("inventory") ? ctx.db.reorderRule.findMany({ where: { productId: id } }) : [],
    ctx.db.stockQuant.findMany({ where: { productId: id }, include: { location: true } }),
    ctx.db.warehouse.findMany({ orderBy: { position: "asc" } }),
  ]);
  const families = (await listFamilies(ctx)).options;
  const kit = await isKit(ctx, id, p.kind);
  const showSupplierPrices = canSeePurchases && p.canBePurchased && !hideCost;
  const [packs, history, combo, goods, supplierPrices] = await Promise.all([
    packPrices(ctx, id), priceHistory(ctx, id),
    kit ? comboDetail(ctx, id) : null,
    kit && ctx.can("products.write") ? ctx.db.product.findMany({ where: { ...operationalProducts(ctx.org.slug), active: true, kind: "GOODS", id: { not: id } }, select: { sku: true, name: true }, orderBy: { name: "asc" } }) : [],
    showSupplierPrices ? listSupplierPrices(ctx, id) : [],
  ]);
  // Variantes: un principal muestra las suyas (y productos sueltos que podrían serlo); una variante, a qué pertenece
  const canWrite = ctx.can("products.write");
  const [vSum, vCandidates, vAttrs, vParent] = await Promise.all([
    !p.parentId && !kit ? variantSummary(ctx, id) : null,
    !p.parentId && !kit && p.active && canWrite ? variantCandidates(ctx, p, ctx.org.slug) : [],
    !p.parentId && p.kind !== "COMBO" && canWrite ? ctx.db.productAttribute.findMany({ orderBy: { name: "asc" }, select: { id: true, name: true, values: true } }) : [],
    p.parentId ? ctx.db.product.findUnique({ where: { id: p.parentId }, select: { id: true, name: true, sku: true } }) : null,
  ]);
  const vSiblings = p.parentId ? (await ctx.db.product.findMany({ where: { parentId: p.parentId, active: true, id: { not: id } }, select: { id: true, name: true, variantValues: true }, orderBy: { sku: "asc" }, take: 40 }))
    .map((x) => ({ id: x.id, name: x.name, values: (x.variantValues ?? {}) as Record<string, string> })) : [];
  const idx = order.findIndex((o) => o.id === id);
  const sold = soLines.reduce((s, l) => s + n(l.quantity), 0), bought = poLines.reduce((s, l) => s + n(l.quantity), 0);
  const smart: SmartButton[] = [];
  if (p.kind === "GOODS") smart.push({ label: "A mano", value: `${num(p.stock)} ${p.unit}`, href: ctx.hasModule("inventory") ? `/inventory/moves?product=${p.id}` : `/inventory?q=${encodeURIComponent(p.sku)}`, icon: "📦" });
  if (ctx.hasModule("sales") && p.canBeSold) smart.push({ label: "Vendido (12 m)", value: `${num(sold)} ${p.unit}`, href: "/sales/orders", icon: "📈" });
  if (canSeePurchases && p.canBePurchased) smart.push({ label: "Comprado (12 m)", value: `${num(bought)} ${p.unit}`, href: "/purchasing/orders", icon: "🛒" });
  if (boms) smart.push({ label: "Lista de materiales", value: boms, href: "/manufacturing/boms", icon: "🧩" });
  if (rules.length) smart.push({ label: "Reabastecimiento", value: `${rules.length} regla(s)`, href: "/inventory/replenishment", icon: "🔁" });
  const lname = new Map(quants.map((q) => [q.locationId, q.location.name]));

  const salesTab = soLines.length === 0 ? <p className="text-sm text-stone-500">Sin ventas en los últimos 12 meses.</p> : (
    <table className="w-full text-sm"><thead><tr className="text-left text-[13px] font-semibold"><th className="py-1.5">Pedido</th><th>Cliente</th><th>Fecha</th><th className="text-right">Cantidad</th><th className="text-right">Precio</th></tr></thead>
      <tbody>{soLines.slice(0, 12).map((l) => <tr key={l.id} className="border-t border-stone-100"><td className="py-1.5"><Link href={`/sales/orders/${l.order.id}`} className="text-[var(--ork-violet)] hover:underline">{l.order.number}</Link></td><td>{l.order.customer.name}</td><td>{date(l.order.createdAt)}</td><td className="text-right tabular-nums">{num(l.quantity)}</td><td className="text-right tabular-nums">{money(l.unitPrice)}</td></tr>)}</tbody></table>
  );
  const purchaseTab = !canSeePurchases ? <p className="text-sm text-stone-500">El historial de compras lo ven quienes tienen acceso a Compras.</p> : poLines.length === 0 ? <p className="text-sm text-stone-500">Sin compras confirmadas en los últimos 12 meses.</p> : (
    <table className="w-full text-sm"><thead><tr className="text-left text-[13px] font-semibold"><th className="py-1.5">Orden</th><th>Proveedor</th><th>Fecha</th><th className="text-right">Cantidad</th>{!hideCost && <th className="text-right">Precio</th>}</tr></thead>
      <tbody>{poLines.slice(0, 12).map((l) => <tr key={l.id} className="border-t border-stone-100"><td className="py-1.5"><Link href={`/purchasing/orders/${l.order.id}`} className="text-[var(--ork-violet)] hover:underline">{l.order.number}</Link></td><td>{l.order.supplier.name}</td><td>{date(l.order.createdAt)}</td><td className="text-right tabular-nums">{num(l.quantity)}</td>{!hideCost && <td className="text-right tabular-nums">{money(l.unitPrice, l.order.currency)}</td>}</tr>)}</tbody></table>
  );
  const inventoryTab = p.kind !== "GOODS" ? <p className="text-sm text-stone-500">Los servicios y kits no llevan existencias propias.</p> : (
    <div className="grid gap-6 md:grid-cols-2">
      <div><p className="mb-2 text-sm font-semibold">Existencias por almacén</p>
        <ul className="space-y-1 text-sm">{warehouses.map((w) => {
          const qty = quants.filter((q) => q.location.warehouseId === w.id && q.location.kind === "INTERNAL").reduce((s, q) => s + n(q.quantity), 0);
          return <li key={w.id} className="flex justify-between border-b border-stone-100 py-1"><span>{w.code} · {w.name}</span><span className="tabular-nums">{num(qty)} {p.unit}</span></li>;
        })}</ul>
        {!ctx.restricted("deny:costs") && <p className="mt-2 text-sm text-stone-600">Valor a costo: <b>{money(n(p.stock) * n(p.cost))}</b></p>}
      </div>
      <div><p className="mb-2 text-sm font-semibold">Reglas de reabastecimiento</p>
        {rules.length === 0 ? <p className="text-sm text-stone-500">Sin reglas. <Link href="/inventory/replenishment" className="text-[var(--ork-violet)] underline">Crear una</Link></p> : (
          <ul className="space-y-1 text-sm">{rules.map((r) => <li key={r.id} className="border-b border-stone-100 py-1">{lname.get(r.locationId) ?? "Ubicación"}: mín {num(r.minQty)} · máx {num(r.maxQty)} · {RULE_ACTION[r.action]}</li>)}</ul>
        )}
      </div>
    </div>
  );

  return (
    <>
      <RecordTopBar listLabel="Productos" listHref="/products" title={`[${p.sku}] ${p.name}`} newHref={ctx.can("products.write") ? "/products/new" : undefined} smart={smart}
        pager={{ index: idx + 1, total: order.length, prevHref: idx > 0 ? `/products/${order[idx - 1].id}` : undefined, nextHref: idx < order.length - 1 ? `/products/${order[idx + 1].id}` : undefined }} />
      <div className="mx-auto max-w-[1180px] space-y-6">
        <div className="min-w-0 space-y-3">
          <div className="flex flex-wrap items-center justify-end gap-3">
            <div className="order-2 flex gap-2">
              {ctx.hasModule("sales") && p.canBeSold && <Link href={`/sales/quotes/new`} className="rounded-full border border-[var(--ork-rule)] bg-white px-4 py-1.5 text-sm font-medium text-stone-700 hover:border-[var(--ork-violet)]/50">Cotizar</Link>}
              {ctx.hasModule("manufacturing") && boms > 0 && <Link href={`/manufacturing/orders/new?productId=${p.id}`} className="rounded-full border border-[var(--ork-rule)] bg-white px-4 py-1.5 text-sm font-medium text-stone-700 hover:border-[var(--ork-violet)]/50">Producir</Link>}
              {ctx.can("products.write") && (
                <ActionForm action={toggleArchive}><input type="hidden" name="id" value={p.id} /><input type="hidden" name="active" value={p.active ? "0" : "1"} />
                  <button className="rounded-full border border-[var(--ork-rule)] bg-white px-4 py-1.5 text-sm font-medium text-stone-700 hover:border-[var(--ork-violet)]/50">{p.active ? "Archivar" : "Restaurar"}</button></ActionForm>
              )}
            </div>
            {!p.active && <StatusPill label="Archivado" tone="slate" />}
          </div>
          {aviso === "imagen" && <div role="status" className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-800">El producto quedó creado, pero la imagen no se pudo guardar. Súbela de nuevo desde aquí (no lo crees otra vez).</div>}
          {vParent && <VariantOfBanner parent={vParent} values={(p.variantValues ?? {}) as Record<string, string>} siblings={vSiblings} />}
          <ProductForm families={families} kitMode={combo?.mode} currency={ctx.org.currency} key={String(p.price) + (ctx.restricted("deny:costs") ? "" : String(p.cost)) + p.name} hideCost={ctx.restricted("deny:costs")} product={ctx.restricted("deny:costs") ? { ...p, cost: 0 } : p} defs={defs} suppliers={suppliers} categories={cats.map((c) => c.category!)} canWrite={ctx.can("products.write")}
            salesTab={salesTab} purchaseTab={purchaseTab} inventoryTab={inventoryTab} />
        </div>
        {vSum && (vSum.variants.length > 0 || canWrite) && <VariantsCard productId={p.id} unit={p.unit} currency={ctx.org.currency} sum={vSum} candidates={vCandidates} attributes={vAttrs} canWrite={canWrite} />}
        {isTracked(p.tracking) && ctx.hasModule("inventory") && ctx.can("inventory.read") && (await (async () => {
          const ls = await lotStock(ctx, p.id);
          const byLot = new Map<string, { id: string; name: string; qty: number; expiresAt: Date | null }>();
          for (const q of ls.lots) {
            const cur = byLot.get(q.lotId) ?? { id: q.lotId, name: q.lot.name, qty: 0, expiresAt: q.lot.expiresAt };
            cur.qty += n(q.quantity); byLot.set(q.lotId, cur);
          }
          const rows = [...byLot.values()].filter((x) => x.qty !== 0).sort((a, b) => (a.expiresAt?.getTime() ?? Infinity) - (b.expiresAt?.getTime() ?? Infinity));
          return (
            <section className="rounded-2xl border border-[var(--ork-rule)] bg-white p-5">
              <div className="mb-3 flex items-center justify-between"><h2 className="text-sm font-semibold">{p.tracking === "serial" ? "Números de serie" : "Lotes"} en existencia</h2><Link href={`/inventory/lots?product=${p.id}`} className="text-xs text-[var(--ork-violet)] underline">Ver trazabilidad</Link></div>
              {rows.length === 0 && ls.untracked === 0 ? <p className="text-sm text-slate-400">Sin existencia.</p> : (
                <ul className="flex flex-wrap gap-2 text-xs">
                  {rows.slice(0, 40).map((r) => <li key={r.id}><Link href={`/inventory/lots/${r.id}`} className="inline-block rounded-md bg-slate-100 px-2 py-1 font-mono hover:underline">{r.name}{p.tracking !== "serial" ? ` · ${r.qty.toLocaleString("es-CO")}` : ""}{r.expiresAt ? ` · vence ${r.expiresAt.toLocaleDateString("es-CO")}` : ""}</Link></li>)}
                  {rows.length > 40 && <li className="px-2 py-1 text-slate-500">y {rows.length - 40} más…</li>}
                </ul>
              )}
              {ls.untracked !== 0 && <p className="mt-3 text-xs text-amber-800">{ls.untracked.toLocaleString("es-CO")} {p.unit} sin lote asignado (existencia anterior al seguimiento). Las salidas la usan cuando no alcanzan los lotes.</p>}
            </section>
          );
        })())}
        {combo && <ComboCard d={combo} options={goods.map((g) => `[${g.sku}] ${g.name}`)} canWrite={ctx.can("products.write")} showCost={!ctx.restricted("deny:costs")} />}
        {showSupplierPrices && <SupplierPricesCard productId={p.id} unit={p.unit} rows={supplierPrices} suppliers={suppliers} defaultSupplierId={p.defaultSupplierId} canWrite={ctx.can("purchasing.write")} />}
        {p.canBeSold && <PricesCard productId={p.id} unit={p.unit} price={p.price} packs={packs} history={history} canWrite={ctx.can("products.write")} />}
        <Chatter ctx={ctx} entityType="product" entityId={p.id} canWrite={ctx.can("products.write")} />
      </div>
    </>
  );
}
