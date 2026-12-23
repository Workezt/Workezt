import Link from "@/components/plink";
import { requireModule } from "@/lib/core/context";
import { ControlPanel } from "@/components/list/control-panel";
import { DataTable, type Column, type Group, type Row } from "@/components/list/data-table";
import { StatusPill } from "@/components/list/status-pill";
import { ProductThumb } from "@/components/product-thumb";
import { btn } from "@/components/ui";
import { operationalProducts } from "@/lib/apps/operational-products";
import { catalogHealth } from "@/lib/apps/catalog-health";
import { listFamilies, LEVELS, withDescendants } from "@/lib/apps/families";
import { commonPrefix, variantValueFromName } from "@/lib/apps/variants";
import type { Prisma } from "@/lib/generated/prisma/client";
import { money } from "@/lib/ui/format";
import { sameLabel } from "@/lib/ui/same-label";
import { customCondition, MULTI_SEP, parseList, ruleGroupsWhere, type ListField, type Rule } from "@/lib/ui/list-query";

export const metadata = { title: "Productos" };
const PAGE_SIZE = 48;
const LEVEL_KEYS = ["family", "invGroup", "subgroup"];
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

  const fams = await listFamilies(ctx);
  const famOf = new Map(fams.options.map((o) => [o.id, o]));
  const where: Prisma.ProductWhereInput = { ...operationalProducts(ctx.org.slug), active: !f.includes("archived") };
  if (f.includes("sold")) where.canBeSold = true;
  if (f.includes("purchased")) where.canBePurchased = true;
  const kinds = f.filter((k) => k.startsWith("kind:")).map((k) => k.slice(5));
  if (kinds.length) where.kind = { in: kinds };
  if (q) where.OR = [{ name: { contains: q, mode: "insensitive" } }, { sku: { contains: q, mode: "insensitive" } }, { barcode: { contains: q, mode: "insensitive" } }, { category: { contains: q, mode: "insensitive" } }, { familyId: { in: fams.options.filter((o) => sameLabel(o.label).includes(sameLabel(q) || q)).map((o) => o.id) } }];

  // Las variantes se agrupan bajo su producto principal; aparecen sueltas al buscar o al filtrar por existencias
  const showVariants = !!q || f.includes("variants") || f.includes("low") || f.includes("out");
  if (!showVariants) where.parentId = null;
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
    ...(fams.options.length ? [{ key: "familyId", label: "Familia, grupo o subgrupo", kind: "select", options: fams.options.map((o) => ({ value: o.id, label: o.label })) } as ListField] : []),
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
    // Elegir una familia incluye lo que está en sus grupos y subgrupos
    if (r.field === "familyId" && ["in", "nin", "eq", "ne"].includes(r.op)) {
      const picked = r.value.split(MULTI_SEP).filter(Boolean);
      if (!picked.length) return undefined;
      const ids = withDescendants(fams.options, picked);
      return r.op === "in" || r.op === "eq" ? { familyId: { in: ids } } : { OR: [{ familyId: null }, { familyId: { notIn: ids } }] };
    }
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
  const [total, health] = await Promise.all([ctx.db.product.count({ where }), catalogHealth(ctx, ctx.org.slug)]);
  const levelName = (p: { familyId: string | null }, i: number) => (p.familyId && famOf.get(p.familyId)?.names[i]) || "";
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
  // Productos principales con variantes: se muestra «N variantes» en la tarjeta
  const variantCounts = products.length ? await ctx.db.product.groupBy({ by: ["parentId"], where: { parentId: { in: products.map((p) => p.id) }, active: true }, _count: { _all: true }, _sum: { stock: true }, _min: { price: true }, _max: { price: true } }) : [];
  const variantInfo = new Map(variantCounts.map((v) => [v.parentId!, { count: v._count._all, stock: n(v._sum.stock), min: n(v._min.price), max: n(v._max.price) }]));
  const variantsOf = new Map([...variantInfo].map(([k, v]) => [k, v.count]));
  // Qué opciones trae cada producto principal (ej.: «100 L · 300 L»), para que las variantes agrupadas se vean de un vistazo
  const kids = variantInfo.size ? await ctx.db.product.findMany({ where: { parentId: { in: [...variantInfo.keys()] }, active: true }, select: { parentId: true, variantValues: true, name: true }, orderBy: { name: "asc" } }) : [];
  const valueText = (v: unknown) => Object.values((v ?? {}) as Record<string, string>).filter(Boolean).join(" ");
  const optionsOf = new Map<string, string[]>();
  for (const p of products) {
    if (!variantInfo.has(p.id)) continue;
    const mine = kids.filter((k) => k.parentId === p.id);
    // Si el principal no guarda su valor, se deduce de su nombre frente a sus variantes («Autoclave … 100 L» → «100 L»)
    const common = commonPrefix([p.name, ...mine.map((k) => k.name)]);
    optionsOf.set(p.id, [valueText(p.variantValues) || variantValueFromName(p.name, common), ...mine.map((k) => valueText(k.variantValues) || variantValueFromName(k.name, common))]);
  }
  const hiddenVariants = showVariants ? 0 : [...variantInfo.values()].reduce((a, v) => a + v.count, 0);
  // El precio de venta se guarda antes de impuestos: se aclara junto al valor
  const taxNote = (rate: unknown) => (n(rate) > 0 ? `+ IVA ${n(rate).toLocaleString("es-CO")} %` : "sin IVA");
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
      raw: { sku: p.sku, name: p.name, kind: KIND[p.kind]?.label ?? p.kind, category: p.category ?? "", family: levelName(p, 0), invGroup: levelName(p, 1), subgroup: levelName(p, 2), price: n(p.price), cost: hideCost ? "" : n(p.cost), margin: hideCost ? "" : marginPct ?? "", stock: n(p.stock), unit: p.unit },
      cells: {
        sku: <span className="font-mono text-xs">{p.sku}</span>,
        name: <span className="flex items-center gap-2"><ProductThumb name={p.name} category={p.category} imageId={p.imageFileId} size={28} /><span className="truncate font-medium" title={p.name}>{p.name}</span>{variantsOf.get(p.id) ? <span className="shrink-0 text-xs text-[var(--ork-violet)]">{variantsOf.get(p.id)} var.</span> : null}</span>,
        kind: <StatusPill label={KIND[p.kind]?.label ?? p.kind} tone={KIND[p.kind]?.tone} />,
        category: p.category ?? "—",
        family: levelName(p, 0) || "—", invGroup: levelName(p, 1) || "—", subgroup: levelName(p, 2) || "—",
        price: p.canBeSold ? <span title={`Precio antes de impuestos (${taxNote(p.taxRate)})`}>{money(p.price, ctx.org.currency)} <span className="text-xs text-stone-500">{taxNote(p.taxRate)}</span></span> : <span className="text-stone-400">No se vende</span>,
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
    ...(fams.options.length ? LEVEL_KEYS.map((key, i) => ({ key, label: LEVELS[i], optional: true, width: "160px" })) : []),
    { key: "price", label: "Precio de venta", align: "right", sortable: true, width: "200px" },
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
      if (LEVEL_KEYS.includes(g)) return levelName(p, LEVEL_KEYS.indexOf(g)) || ["Sin clasificar", "Sin grupo", "Sin subgrupo"][LEVEL_KEYS.indexOf(g)];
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
          { group: "uso", options: [{ key: "sold", label: "Disponible para venta" }, { key: "purchased", label: "Disponible para compra" }, { key: "variants", label: "Mostrar cada variante" }] },
          { group: "tipo", options: [{ key: "kind:GOODS", label: "Con inventario" }, { key: "kind:SERVICE", label: "Servicios" }, { key: "kind:COMBO", label: "Kits" }] },
          { group: "stock", options: [{ key: "low", label: "Bajo el mínimo" }, { key: "out", label: "Sin existencias" }, { key: "archived", label: "Archivados" }] },
        ]}
        groupBys={[...(fams.options.length ? LEVEL_KEYS.map((key, i) => ({ key, label: LEVELS[i] })) : []), { key: "category", label: "Categoría" }, { key: "kind", label: "Tipo de producto" }]}
        views={[{ key: "kanban", label: "Tablero", icon: "kanban" }, { key: "list", label: "Lista", icon: "list" }]}
        pager={{ from: products.length ? offset + 1 : 0, to: offset + products.length, total }} />

      {health.issues > 0 && (
        <Link href="/products/health" className="mb-4 flex flex-wrap items-center gap-x-3 gap-y-1 rounded-xl border border-[var(--ork-rule)] bg-white px-4 py-2.5 text-sm transition hover:border-[var(--ork-violet)]">
          <span className={`font-bold tabular-nums ${health.score >= 90 ? "text-emerald-600" : health.score >= 70 ? "text-amber-600" : "text-rose-600"}`}>{health.score}%</span>
          <span className="font-medium">Salud del catálogo</span>
          <span className="text-stone-500">
            {[health.variantGroups.length && `${health.variantGroups.length} grupos de productos repetidos`, health.noPrice.length && `${health.noPrice.length} sin precio`, !hideCost && health.noCost.length && `${health.noCost.length} sin costo`, health.badCategories.length && `${health.badCategories.length} categorías por revisar`].filter(Boolean).join(" · ")}
          </span>
          <span className="ml-auto font-semibold text-[var(--ork-violet)]">Revisar →</span>
        </Link>
      )}
      {hiddenVariants > 0 && view !== "list" && (
        <p className="mb-3 text-xs text-stone-500">Las variantes ({hiddenVariants}) se muestran dentro de su producto principal. <Link href={quickFilter("variants")} className="font-medium text-[var(--ork-violet)] hover:underline">Ver cada variante por separado</Link></p>
      )}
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
                <ProductThumb name={p.name} category={p.category} imageId={p.imageFileId} />
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-semibold" title={p.name}>{p.name}</p>
                  <p className="mt-0.5 truncate text-xs text-stone-500"><span className="font-mono">{p.sku}</span>{p.familyId && famOf.get(p.familyId) ? <span title={famOf.get(p.familyId)!.label}> · {famOf.get(p.familyId)!.names.at(-1)}</span> : p.category && <span> · {p.category}</span>}{variantsOf.get(p.id) ? <span className="font-medium text-[var(--ork-violet)]"> · {variantsOf.get(p.id)} {variantsOf.get(p.id) === 1 ? "variante" : "variantes"}</span> : null}</p>
                  <p className="mt-1 text-sm">{p.canBeSold ? <>Precio: <b className="tabular-nums">{money(p.price, ctx.org.currency)}</b> <span className="text-xs text-stone-500">{taxNote(p.taxRate)}</span></> : <span className="text-stone-500">{hideCost ? "Insumo" : <>Costo: {money(p.cost, ctx.org.currency)}</>}</span>}</p>
                  {optionsOf.get(p.id)?.length ? (
                    <p className="mt-1 flex flex-wrap gap-1">
                      {optionsOf.get(p.id)!.slice(0, 5).map((o, i) => <span key={i} className="rounded-full bg-[var(--ork-violet)]/10 px-2 py-0.5 text-[11px] font-medium text-[var(--ork-violet)]">{o}</span>)}
                      {optionsOf.get(p.id)!.length > 5 && <span className="px-1 text-[11px] text-stone-500">+{optionsOf.get(p.id)!.length - 5}</span>}
                    </p>
                  ) : null}
                  {variantInfo.get(p.id) && p.canBeSold && variantInfo.get(p.id)!.min !== variantInfo.get(p.id)!.max && <p className="text-xs text-stone-600">Variantes: {money(variantInfo.get(p.id)!.min, ctx.org.currency)} – {money(variantInfo.get(p.id)!.max, ctx.org.currency)}</p>}
                  {p.kind === "GOODS"
                    ? <p className={`text-xs ${low ? "font-semibold text-rose-700" : "text-stone-600"}`}>A mano: {n(p.stock).toLocaleString("es-CO")} {p.unit}{low ? ` · mínimo ${n(p.minStock).toLocaleString("es-CO")}` : ""}{variantInfo.get(p.id) ? <span className="text-stone-500"> · {(n(p.stock) + variantInfo.get(p.id)!.stock).toLocaleString("es-CO")} con variantes</span> : null}</p>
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
