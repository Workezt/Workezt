import Link from "@/components/plink";
import { requireModule } from "@/lib/core/context";
import { ControlPanel } from "@/components/list/control-panel";
import { DataTable, type Column, type Group, type Row } from "@/components/list/data-table";
import { StatusPill } from "@/components/list/status-pill";
import { ProductThumb } from "@/components/product-thumb";
import { btn } from "@/components/ui";
import { operationalProducts } from "@/lib/apps/operational-products";
import type { Prisma } from "@/lib/generated/prisma/client";
import { money } from "@/lib/ui/format";
import { customCondition, parseList, ruleGroupsWhere, type ListField, type Rule } from "@/lib/ui/list-query";

export const metadata = { title: "Productos" };
const PAGE_SIZE = 48;
const n = (v: unknown) => Number(v ?? 0);
const KIND: Record<string, { label: string; tone: string }> = { GOODS: { label: "Con inventario", tone: "blue" }, SERVICE: { label: "Servicio", tone: "violet" }, COMBO: { label: "Kit", tone: "amber" } };

export default async function Products({ searchParams }: PageProps<"/products">) {
  const ctx = await requireModule("products", "products.read");
  const hideCost = ctx.restricted("deny:costs");
  const sp = await searchParams;
  const str = (k: string) => (typeof sp[k] === "string" ? (sp[k] as string) : "");
  const f = str("f").split(",").filter(Boolean);
  const view = str("view") || "kanban";
  const q = str("q").trim().slice(0, 120);

  const where: Prisma.ProductWhereInput = { ...operationalProducts(ctx.org.slug), active: !f.includes("archived") };
  if (f.includes("sold")) where.canBeSold = true;
  if (f.includes("purchased")) where.canBePurchased = true;
  const kinds = f.filter((k) => k.startsWith("kind:")).map((k) => k.slice(5));
  if (kinds.length) where.kind = { in: kinds };
  if (q) where.OR = [{ name: { contains: q, mode: "insensitive" } }, { sku: { contains: q, mode: "insensitive" } }, { barcode: { contains: q, mode: "insensitive" } }, { category: { contains: q, mode: "insensitive" } }];

  if (f.includes("low")) {
    where.AND = [{ kind: "GOODS", minStock: { gt: 0 }, stock: { lt: ctx.db.product.fields.minStock } }];
  }
  if (f.includes("out")) {
    const conditions = Array.isArray(where.AND) ? where.AND : [];
    where.AND = [...conditions, { kind: "GOODS", stock: { lte: 0 } }];
  }
  // ── Filtro personalizado ──
  const POLICY = [{ value: "ORDER", label: "Lo pedido" }, { value: "DELIVERY", label: "Lo entregado" }];
  const fields: ListField[] = [
    { key: "name", label: "Nombre", kind: "text" },
    { key: "sku", label: "Referencia (SKU)", kind: "text" },
    { key: "barcode", label: "Código de barras", kind: "text" },
    { key: "category", label: "Categoría", kind: "text", groupable: true },
    { key: "kind", label: "Tipo", kind: "select", options: Object.entries(KIND).map(([value, v]) => ({ value, label: v.label })), groupable: true },
    { key: "unit", label: "Unidad", kind: "text", groupable: true },
    { key: "price", label: "Precio de venta", kind: "number" },
    ...(!hideCost ? [{ key: "cost", label: "Costo", kind: "number" } as ListField] : []),
    { key: "stock", label: "Existencias", kind: "number" },
    { key: "minStock", label: "Mínimo", kind: "number" },
    { key: "taxRate", label: "IVA %", kind: "number" },
    { key: "invoicePolicy", label: "Se factura por", kind: "select", options: POLICY, groupable: true },
    { key: "canBeSold", label: "Se puede vender", kind: "boolean", groupable: true },
    { key: "canBePurchased", label: "Se puede comprar", kind: "boolean", groupable: true },
    { key: "createdAt", label: "Fecha de creación", kind: "date" },
  ];
  const L = parseList(sp);
  const ruleWhere = (r: Rule): Prisma.ProductWhereInput | undefined => {
    const fd = fields.find((x) => x.key === r.field);
    const cond = fd ? customCondition(fd.kind, r.op, r.value) : undefined;
    return cond === undefined ? undefined : ({ [r.field]: cond } as Prisma.ProductWhereInput);
  };
  const extra = [...L.custom.map(ruleWhere).filter((w): w is Prisma.ProductWhereInput => !!w), ...ruleGroupsWhere(L.customGroups, ruleWhere)];
  if (extra.length) where.AND = [...(Array.isArray(where.AND) ? where.AND : where.AND ? [where.AND] : []), ...extra];
  const sort = str("sort");
  const direction = str("dir") === "desc" ? "desc" : "asc";
  const sortable = ["sku", "name", "category", "price", "stock", ...(!hideCost ? ["cost"] : [])];
  const orderBy = [sortable.includes(sort) ? { [sort]: direction } : { name: "asc" as const }, { id: "asc" as const }];
  const total = await ctx.db.product.count({ where });
  const requestedPage = Number(str("page")) || 1;
  const page = Math.min(Math.max(1, Math.floor(requestedPage)), Math.max(1, Math.ceil(total / PAGE_SIZE)));
  const offset = (page - 1) * PAGE_SIZE;
  const sortByMargin = sort === "margin" && !hideCost;
  let products = await ctx.db.product.findMany({
    where, orderBy,
    ...(sortByMargin ? {} : { skip: offset, take: PAGE_SIZE }),
  });
  if (sortByMargin) {
    const margin = (p: (typeof products)[number]) => n(p.price) ? (n(p.price) - n(p.cost)) / n(p.price) : -1;
    const sign = direction === "asc" ? 1 : -1;
    products = products.sort((a, b) => sign * (margin(a) - margin(b))).slice(offset, offset + PAGE_SIZE);
  }
  const quickFilter = (filter: string) => {
    const params = new URLSearchParams();
    for (const [key, value] of Object.entries(sp)) {
      if (key === "f" || key === "page" || value === undefined) continue;
      for (const entry of Array.isArray(value) ? value : [value]) params.append(key, entry);
    }
    const next = f.filter((key) => !["low", "out", "archived"].includes(key));
    if (filter) next.push(filter);
    if (next.length) params.set("f", next.join(","));
    return params.size ? `/products?${params}` : "/products";
  };

  const toRow = (p: (typeof products)[number]): Row => {
    const marginPct = !hideCost && p.canBeSold && n(p.price) ? ((n(p.price) - n(p.cost)) / n(p.price)) * 100 : null;
    const low = n(p.minStock) > 0 && n(p.stock) < n(p.minStock);
    return {
      id: p.id, href: `/products/${p.id}`,
      raw: { sku: p.sku, name: p.name, kind: KIND[p.kind]?.label ?? p.kind, category: p.category ?? "", price: n(p.price), cost: hideCost ? "" : n(p.cost), margin: hideCost ? "" : marginPct ?? "", stock: n(p.stock), unit: p.unit },
      cells: {
        sku: <span className="font-mono text-xs">{p.sku}</span>,
        name: <span className="font-medium">{p.name}</span>,
        kind: <StatusPill label={KIND[p.kind]?.label ?? p.kind} tone={KIND[p.kind]?.tone} />,
        category: p.category ?? "—",
        price: p.canBeSold ? money(p.price, ctx.org.currency) : <span className="text-stone-400">No se vende</span>,
        cost: hideCost ? "" : money(p.cost, ctx.org.currency),
        margin: marginPct === null ? <span className="text-stone-400">—</span> : <span className={marginPct < 15 ? "font-semibold text-rose-700" : ""}>{marginPct.toLocaleString("es-CO", { maximumFractionDigits: 1 })} %</span>,
        stock: p.kind === "GOODS" ? <span className={low ? "font-semibold text-rose-700" : ""}>{n(p.stock).toLocaleString("es-CO")} {p.unit}</span> : <span className="text-stone-400">—</span>,
      },
    };
  };
  const columns: Column[] = [
    { key: "sku", label: "Referencia", sortable: true, width: "140px" },
    { key: "name", label: "Producto", sortable: true },
    { key: "kind", label: "Tipo", width: "130px" },
    { key: "category", label: "Categoría", sortable: true, width: "150px" },
    { key: "price", label: "Precio de venta", align: "right", sortable: true, width: "150px" },
    ...(hideCost ? [] : [
      { key: "cost", label: "Costo", align: "right" as const, sortable: true, optional: true, width: "140px" },
      { key: "margin", label: "Margen", align: "right" as const, sortable: true, optional: true, width: "100px" },
    ]),
    { key: "stock", label: "A mano", align: "right", sortable: true, width: "130px" },
  ];
  const group = str("group");
  let groups: Group[] | undefined;
  if (group) {
    const gk1 = (g: string, p: (typeof products)[number]) => {
      if (g === "kind") return KIND[p.kind]?.label ?? p.kind;
      if (g === "unit") return p.unit;
      if (g === "invoicePolicy") return POLICY.find((x) => x.value === p.invoicePolicy)?.label ?? p.invoicePolicy;
      if (g === "canBeSold") return p.canBeSold ? "Se vende" : "No se vende";
      if (g === "canBePurchased") return p.canBePurchased ? "Se compra" : "No se compra";
      return p.category ?? "Sin categoría";
    };
    const gk = (p: (typeof products)[number]) => group.split(",").map((g) => gk1(g, p)).join("  ›  ");
    const map = new Map<string, typeof products>();
    for (const p of products) map.set(gk(p), [...(map.get(gk(p)) ?? []), p]);
    groups = [...map.entries()].map(([label, ps]) => ({ key: label, label, rows: ps.map(toRow) }));
  }

  return (
    <>
      <ControlPanel title="Productos" newHref={ctx.can("products.write") ? "/products/new" : undefined} fields={fields}
        filters={[
          { group: "uso", options: [{ key: "sold", label: "Disponible para venta" }, { key: "purchased", label: "Disponible para compra" }] },
          { group: "tipo", options: [{ key: "kind:GOODS", label: "Con inventario" }, { key: "kind:SERVICE", label: "Servicios" }, { key: "kind:COMBO", label: "Kits" }] },
          { group: "stock", options: [{ key: "low", label: "Bajo el mínimo" }, { key: "out", label: "Sin existencias" }, { key: "archived", label: "Archivados" }] },
        ]}
        groupBys={[{ key: "category", label: "Categoría" }, { key: "kind", label: "Tipo de producto" }]}
        views={[{ key: "kanban", label: "Tablero", icon: "kanban" }, { key: "list", label: "Lista", icon: "list" }]}
        pager={{ from: products.length ? offset + 1 : 0, to: offset + products.length, total }} />

      <nav aria-label="Vistas rápidas del catálogo" className="mb-4 flex flex-wrap gap-2">
        {[["", "Catálogo activo"], ["low", "Bajo el mínimo"], ["out", "Sin existencias"], ["archived", "Archivados"]].map(([key, label]) => {
          const current = key ? f.includes(key) : !f.some((value) => ["low", "out", "archived"].includes(value));
          return <Link key={key} href={quickFilter(key)} aria-current={current ? "page" : undefined} className={current ? btn.primary : btn.small}>{label}</Link>;
        })}
      </nav>

      {view === "list" ? (
        <DataTable canExport={!ctx.restricted("deny:export")} storageKey="products" columns={columns} rows={products.map(toRow)} groups={groups} moneyColumns={["price", "cost"]} />
      ) : products.length === 0 ? (
        <p className="py-16 text-center text-stone-500">No hay productos con estos filtros.</p>
      ) : (
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3 2xl:grid-cols-4">
          {products.map((p) => {
            const low = n(p.minStock) > 0 && n(p.stock) < n(p.minStock);
            return (
              <Link key={p.id} href={`/products/${p.id}`} className="flex gap-3 rounded-xl border border-[var(--ork-rule)] bg-white p-3 transition hover:border-[var(--ork-violet)] hover:shadow-md">
                <ProductThumb name={p.name} category={p.category} />
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-semibold" title={p.name}>{p.name}</p>
                  <p className="mt-0.5 text-xs text-stone-500"><span className="font-mono">{p.sku}</span>{p.category && <span> · {p.category}</span>}</p>
                  <p className="mt-1 text-sm">{p.canBeSold ? <>Precio: <b className="tabular-nums">{money(p.price, ctx.org.currency)}</b></> : <span className="text-stone-500">{hideCost ? "Insumo" : <>Costo: {money(p.cost, ctx.org.currency)}</>}</span>}</p>
                  {p.kind === "GOODS"
                    ? <p className={`text-xs ${low ? "font-semibold text-rose-700" : "text-stone-600"}`}>A mano: {n(p.stock).toLocaleString("es-CO")} {p.unit}{low ? ` · mínimo ${n(p.minStock).toLocaleString("es-CO")}` : ""}</p>
                    : <p className="text-xs text-stone-600">{KIND[p.kind]?.label}</p>}
                </div>
              </Link>
            );
          })}
        </div>
      )}
    </>
  );
}
