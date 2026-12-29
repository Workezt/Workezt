import type { ExecContext, OrgContext } from "@/lib/core/context";
import { lotProductField, relationOf as targetOf, type FieldDef } from "@/lib/core/custom-fields";
import { json } from "@/lib/core/db";
import { getEntityOrNull } from "@/lib/core/entities";
import { audit } from "@/lib/core/notify";
import { canSeeOwned } from "@/lib/core/scope";
import { ValidationError } from "./crm";

/**
 * Objetos del Builder dentro de la cadena de venta: un registro (p. ej. una visita o un caso) se liga a un pedido
 * y a una orden de producción, se ve en Trazabilidad y, si la empresa lo configura, retiene la producción o el
 * despacho hasta que el registro esté liberado. Nada de esto mueve inventario: la orden de producción lo consume.
 *
 * Ojo: estas funciones también corren dentro de una transacción (produce, moveInTx): consultas en serie.
 */
export type RequireRecord = "no" | "made" | "all";
export type ChainSettings = {
  orderField: string; productionField: string; customerField: string; productField: string; quantityField: string;
  /** Estados en los que el registro cuenta como liberado */
  released: string[];
  /** Sin liberar no se termina la orden de producción / no sale la mercancía */
  blockProduction: boolean; blockDelivery: boolean;
  /** Qué productos exigen tener registro: ninguno, los que se fabrican o todos */
  requireRecord: RequireRecord;
};

type Def = FieldDef & { entityType?: string };
type Entity = { id: string; key: string; label: string; labelPlural: string; prefix: string; icon: string; hasLines: boolean; settings: unknown };
export type ChainObject = { ent: Entity; chain: ChainSettings; defs: Def[] };

const FIELDS = { orderField: "sales_order", productionField: "production", customerField: "customer", productField: "product" } as const;
const n = (v: unknown) => Number(v ?? 0);
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

/** Configuración vigente: lo guardado y, si nunca se configuró, el primer campo de cada relación. */
export function chainOf(ent: { settings: unknown }, defs: FieldDef[]): ChainSettings {
  const saved = isObj(ent.settings) && isObj(ent.settings.chain) ? ent.settings.chain : {};
  const pick = (k: keyof typeof FIELDS) => (typeof saved[k] === "string" ? (saved[k] as string) : defs.find((d) => targetOf(d) === FIELDS[k])?.key ?? "");
  return {
    orderField: pick("orderField"), productionField: pick("productionField"), customerField: pick("customerField"), productField: pick("productField"),
    quantityField: typeof saved.quantityField === "string" ? saved.quantityField : "",
    released: Array.isArray(saved.released) ? saved.released.map(String) : [],
    blockProduction: saved.blockProduction === true, blockDelivery: saved.blockDelivery === true,
    requireRecord: saved.requireRecord === "made" || saved.requireRecord === "all" ? saved.requireRecord : "no",
  };
}

/** Objetos activos que se ligan a pedidos u órdenes de producción. */
export async function chainObjects(ctx: ExecContext): Promise<ChainObject[]> {
  const ents = await ctx.db.customEntity.findMany({ where: { active: true }, orderBy: { createdAt: "asc" } });
  if (!ents.length) return [];
  const defs = await ctx.db.customFieldDefinition.findMany({ where: { active: true, entityType: { in: ents.map((e) => `x:${e.key}`) } }, orderBy: { position: "asc" } });
  return ents.map((ent) => { const own = defs.filter((d) => d.entityType === `x:${ent.key}`); return { ent, defs: own, chain: chainOf(ent, own) }; })
    .filter((o) => o.chain.orderField || o.chain.productionField);
}

export async function saveChainSettings(ctx: ExecContext, id: string, d: ChainSettings) {
  const ent = await ctx.db.customEntity.findUniqueOrThrow({ where: { id } });
  const defs = await ctx.db.customFieldDefinition.findMany({ where: { active: true, entityType: `x:${ent.key}` } });
  for (const [k, target] of Object.entries(FIELDS) as [keyof typeof FIELDS, string][]) {
    if (d[k] && !defs.some((f) => f.key === d[k] && targetOf(f) === target)) throw new ValidationError({ [k]: "Ese campo no existe o es de otro tipo" });
  }
  if (d.quantityField && !defs.some((f) => f.key === d.quantityField && f.type === "number")) throw new ValidationError({ quantityField: "La cantidad debe ser un campo numérico" });
  const wf = await ctx.db.workflow.findFirst({ where: { entityType: `x:${ent.key}`, isDefault: true }, include: { states: true } });
  const released = d.released.filter((s) => s !== "canceled" && wf?.states.some((x) => x.key === s));
  if (d.blockProduction || d.blockDelivery) {
    if (!released.length) throw new ValidationError({ released: "Marca al menos un estado que cuente como liberado" });
    if (d.blockDelivery && !d.orderField) throw new ValidationError({ orderField: "Para retener el despacho, elige el campo que guarda el pedido de venta" });
    if (d.blockProduction && !d.orderField && !d.productionField) throw new ValidationError({ productionField: "Para retener la producción, elige el campo del pedido o de la orden de producción" });
  }
  if (d.requireRecord !== "no" && !d.orderField) throw new ValidationError({ orderField: "Para exigir el registro, elige el campo que guarda el pedido de venta" });
  const chain: ChainSettings = { ...d, released };
  await ctx.db.customEntity.update({ where: { id }, data: { settings: json({ ...(isObj(ent.settings) ? ent.settings : {}), chain }) } });
  await audit(ctx, "CustomEntityUpdated", "custom_entity", id, { key: ent.key, chain });
}

// ───────────── Registros ligados ─────────────

const has = (field: string, id: string) => ({ data: { path: [field], equals: id } });
export type LinkedRecord = { id: string; number: string; status: string; data: unknown; createdAt: Date; updatedAt: Date };

/** Registros de un objeto ligados a estos pedidos u órdenes de producción (incluye cancelados). */
export async function linkedRecords(ctx: ExecContext, o: ChainObject, ids: { orders?: string[]; productions?: string[]; self?: string }): Promise<LinkedRecord[]> {
  const OR = [
    ...(o.chain.orderField ? (ids.orders ?? []).map((id) => has(o.chain.orderField, id)) : []),
    ...(o.chain.productionField ? (ids.productions ?? []).map((id) => has(o.chain.productionField, id)) : []),
    ...(ids.self ? [{ id: ids.self }] : []),
  ];
  if (!OR.length) return [];
  return ctx.db.customRecord.findMany({ where: { entityKey: o.ent.key, OR }, orderBy: { createdAt: "asc" }, select: { id: true, number: true, status: true, data: true, createdAt: true, updatedAt: true } });
}

const value = (r: { data: unknown }, field: string) => (field && isObj(r.data) ? String(r.data[field] ?? "") : "");
/** Un registro sin producto escrito cuenta para todo su pedido. */
const covers = (o: ChainObject, r: LinkedRecord, products: string[]) => { const p = value(r, o.chain.productField); return !p || products.includes(p); };

type Production = { id: string; productId: string; salesOrderId: string | null };

/** Registros que responden por una orden de producción: los que la tienen enlazada o, si no hay, los del mismo pedido y producto. */
async function recordsOfProduction(ctx: ExecContext, o: ChainObject, mo: Production) {
  const direct = (await linkedRecords(ctx, o, { productions: [mo.id] })).filter((r) => r.status !== "canceled");
  if (direct.length || !mo.salesOrderId) return direct;
  return (await linkedRecords(ctx, o, { orders: [mo.salesOrderId] })).filter((r) => r.status !== "canceled" && covers(o, r, [mo.productId]));
}

export async function recordsOfOrder(ctx: ExecContext, o: ChainObject, orderId: string) {
  const mos = o.chain.productionField ? await ctx.db.productionOrder.findMany({ where: { salesOrderId: orderId }, select: { id: true } }) : [];
  return linkedRecords(ctx, o, { orders: [orderId], productions: mos.map((m) => m.id) });
}

// ───────────── Liberación ─────────────

async function describe(ctx: ExecContext, o: ChainObject, records: LinkedRecord[]) {
  const wf = await ctx.db.workflow.findFirst({ where: { entityType: `x:${o.ent.key}`, isDefault: true }, include: { states: true } });
  return records.slice(0, 3).map((r) => `${r.number} (${wf?.states.find((s) => s.key === r.status)?.label ?? r.status})`).join(", ") + (records.length > 3 ? ` y ${records.length - 3} más` : "");
}

/** Productos sin registro, según lo que exige la configuración. Cada grupo son los ids que valen por el mismo renglón. */
async function withoutRecord(ctx: ExecContext, o: ChainObject, records: LinkedRecord[], groups: string[][]) {
  if (o.chain.requireRecord === "no") return null;
  for (const g of groups) {
    if (records.some((r) => covers(o, r, g))) continue;
    if (o.chain.requireRecord === "made" && !(await ctx.db.bom.findFirst({ where: { productId: { in: g }, active: true, type: "NORMAL" }, select: { id: true } }))) continue;
    return (await ctx.db.product.findFirst({ where: { id: g[0] }, select: { name: true } }))?.name ?? "un producto";
  }
  return null;
}

/** Por qué todavía no se puede terminar esta orden de producción (null si nada lo impide). */
export async function productionHold(ctx: ExecContext, mo: Production): Promise<string | null> {
  for (const o of await chainObjects(ctx)) {
    if (!o.chain.blockProduction) continue;
    const records = await recordsOfProduction(ctx, o, mo);
    const held = records.filter((r) => !o.chain.released.includes(r.status));
    if (held.length) return `Falta liberar ${await describe(ctx, o, held)} antes de terminar la orden de producción`;
    // Se exige registro a lo que se vendió, no a los subensambles que la planta fabrica para armarlo
    const sold = mo.salesOrderId && !records.length ? await ctx.db.salesOrder.findFirst({ where: { id: mo.salesOrderId, lines: { some: { productId: mo.productId } } }, select: { id: true } }) : null;
    const missing = sold ? await withoutRecord(ctx, o, records, [[mo.productId]]) : null;
    if (missing) return `Falta crear y liberar «${o.ent.label}» de ${missing} antes de terminar la orden de producción`;
  }
  return null;
}

/** Por qué todavía no puede salir esta mercancía de un pedido (null si nada lo impide). */
export async function deliveryHold(ctx: ExecContext, orderId: string, lines: { productId: string; sourceLineId: string | null }[]): Promise<string | null> {
  const objects = (await chainObjects(ctx)).filter((o) => o.chain.blockDelivery);
  if (!objects.length || !lines.length) return null;
  // Un kit sale por sus componentes: también vale el producto del renglón vendido
  const so = await ctx.db.salesOrder.findUnique({ where: { id: orderId }, select: { lines: { select: { id: true, productId: true } } } });
  const groups = lines.map((l) => { const sold = so?.lines.find((x) => x.id === l.sourceLineId)?.productId; return sold && sold !== l.productId ? [sold, l.productId] : [l.productId]; });
  for (const o of objects) {
    const records = (await recordsOfOrder(ctx, o, orderId)).filter((r) => r.status !== "canceled" && covers(o, r, groups.flat()));
    const held = records.filter((r) => !o.chain.released.includes(r.status));
    if (held.length) return `Falta liberar ${await describe(ctx, o, held)} antes de despachar`;
    const missing = await withoutRecord(ctx, o, records, groups);
    if (missing) return `Falta crear y liberar «${o.ent.label}» de ${missing} antes de despachar`;
  }
  return null;
}

export async function assertProductionReleased(ctx: ExecContext, mo: Production) {
  const hold = await productionHold(ctx, mo);
  if (hold) throw new ValidationError({ release: hold });
}
export async function assertDeliveryReleased(ctx: ExecContext, orderId: string, lines: { productId: string; sourceLineId: string | null }[]) {
  const hold = await deliveryHold(ctx, orderId, lines);
  if (hold) throw new ValidationError({ release: hold });
}

// ───────────── Relaciones ─────────────

/** Relaciones que se buscan en el servidor y dependen de lo que el rol puede ver. */
export const SEARCHED_TARGETS = ["sales_order", "production", "lot"];
type Who = Pick<OrgContext, "can" | "hasModule">;

export function canRelate(ctx: Who, target: string) {
  const may = (m: string, p: string) => ctx.hasModule(m) && ctx.can(p);
  if (target === "sales_order") return may("sales", "sales.quotes.read");
  if (target === "production") return may("manufacturing", "manufacturing.read");
  if (target === "lot") return may("inventory", "inventory.read") || may("manufacturing", "manufacturing.read");
  return true;
}

/** Alcance del rol y coherencia de los vínculos nuevos. `kept`: lo que el registro ya tenía. */
export async function checkChainRefs(ctx: ExecContext & Partial<OrgContext>, defs: FieldDef[], values: Record<string, unknown>, kept?: ReadonlySet<unknown>) {
  const errors: Record<string, string> = {};
  for (const d of defs) {
    const target = targetOf(d), id = values[d.key] ? String(values[d.key]) : "";
    if (!id || !target || !SEARCHED_TARGETS.includes(target)) continue;
    if (!kept?.has(id) && ctx.can && ctx.hasModule) {
      const who = ctx as OrgContext;
      if (!canRelate(who, target)) { errors[d.key] = `${d.label}: tu rol no puede elegirlo`; continue; }
      if (target === "sales_order") {
        const so = await ctx.db.salesOrder.findUnique({ where: { id }, select: { ownerId: true } });
        if (!so || !canSeeOwned(who, "sales", so.ownerId)) { errors[d.key] = `${d.label}: el valor elegido no existe`; continue; }
      }
    }
    if (target === "lot") {
      const field = lotProductField(defs, d.key), product = field ? values[field] : null;
      const lot = product ? await ctx.db.stockLot.findUnique({ where: { id }, select: { productId: true } }) : null;
      if (lot && lot.productId !== product) errors[d.key] = `${d.label}: ese lote es de otro producto`;
    }
  }
  return errors;
}

/** La orden de producción enlazada debe ser del mismo pedido (si es de alguno). */
export async function checkSameOrder(ctx: ExecContext, chain: ChainSettings, values: Record<string, unknown>) {
  const order = values[chain.orderField], production = values[chain.productionField];
  if (!order || !production) return;
  const mo = await ctx.db.productionOrder.findUnique({ where: { id: String(production) }, select: { number: true, salesOrderId: true } });
  if (mo?.salesOrderId && mo.salesOrderId !== order) throw new ValidationError({ [chain.productionField]: `La orden de producción ${mo.number} es de otro pedido` });
}

export type RelatedChoice = { id: string; name: string; href?: string };

/** Nombre y enlace de lo que ya está guardado en los campos de relación (solo esos registros). */
export async function relationNames(ctx: OrgContext, defs: FieldDef[], rows: unknown[]): Promise<Record<string, RelatedChoice[]>> {
  const ids = new Map<string, Set<string>>();
  for (const d of defs) {
    const t = targetOf(d);
    if (t) for (const r of rows) if (isObj(r) && r[d.key]) ids.set(t, (ids.get(t) ?? new Set()).add(String(r[d.key])));
  }
  const out: Record<string, RelatedChoice[]> = {};
  const link = (target: string, id: string) => {
    if (target === "lot") return ctx.hasModule("inventory") && ctx.can("inventory.read") ? `/inventory/lots/${id}` : undefined;
    const e = getEntityOrNull(target);
    return e && ctx.hasModule(e.module) && ctx.can(e.readPermission) ? e.path(id) : undefined;
  };
  for (const [target, set] of ids) {
    const where = { id: { in: [...set] } }, name = { where, select: { id: true, name: true } };
    const named = (xs: { id: string; name: string }[]) => xs.map((x) => ({ ...x, href: link(target, x.id) }));
    if (target === "customer") out[target] = named(await ctx.db.customer.findMany(name));
    if (target === "supplier") out[target] = named(await ctx.db.supplier.findMany(name));
    if (target === "employee") out[target] = named(await ctx.db.employee.findMany(name));
    if (target === "lot") out[target] = named(await ctx.db.stockLot.findMany(name));
    if (target === "product") out[target] = named((await ctx.db.product.findMany({ where, select: { id: true, name: true, sku: true } })).map((p) => ({ id: p.id, name: `${p.sku} · ${p.name}` })));
    if (target === "production") out[target] = named((await ctx.db.productionOrder.findMany({ where, select: { id: true, number: true } })).map((p) => ({ id: p.id, name: p.number })));
    if (target === "user") out[target] = (await ctx.db.membership.findMany({ where: { userId: where.id }, include: { user: true } })).map((m) => ({ id: m.userId, name: m.user.name }));
    if (target === "sales_order") {
      const orders = await ctx.db.salesOrder.findMany({ where, select: { id: true, number: true, ownerId: true, customer: { select: { name: true } } } });
      // Quien no puede ver el pedido ve solo su número
      out[target] = orders.map((o) => (canRelate(ctx, target) && canSeeOwned(ctx, "sales", o.ownerId) ? { id: o.id, name: `${o.number} · ${o.customer.name}`, href: link(target, o.id) } : { id: o.id, name: o.number }));
    }
  }
  return out;
}

// ───────────── Crear desde un pedido ─────────────

/** Valores iniciales de un registro que se crea desde un renglón de un pedido. */
export async function prefillFromOrder(ctx: OrgContext, o: ChainObject, orderId: string, lineId?: string): Promise<Record<string, unknown> | null> {
  if (!o.chain.orderField || !canRelate(ctx, "sales_order")) return null;
  const so = await ctx.db.salesOrder.findUnique({ where: { id: orderId }, include: { lines: true } });
  if (!so || so.status === "canceled" || !canSeeOwned(ctx, "sales", so.ownerId)) return null;
  const line = so.lines.find((l) => l.id === lineId && l.productId);
  const data: Record<string, unknown> = { [o.chain.orderField]: so.id };
  if (o.chain.customerField) data[o.chain.customerField] = so.customerId;
  if (!line) return data;
  if (o.chain.productField) data[o.chain.productField] = line.productId;
  if (o.chain.quantityField) {
    // Lo que falta por repartir entre los registros que ya existen de ese producto
    const made = (await recordsOfOrder(ctx, o, so.id)).filter((r) => r.status !== "canceled" && value(r, o.chain.productField) === line.productId);
    const left = Math.round((n(line.quantity) - made.reduce((s, r) => s + n(value(r, o.chain.quantityField)), 0)) * 1000) / 1000;
    data[o.chain.quantityField] = left > 0 ? left : n(line.quantity);
  }
  if (o.chain.productionField && canRelate(ctx, "production")) {
    const mos = await ctx.db.productionOrder.findMany({ where: { salesOrderId: so.id, productId: line.productId!, status: { not: "canceled" } }, select: { id: true }, take: 2 });
    if (mos.length === 1) data[o.chain.productionField] = mos[0].id;
  }
  return data;
}

// ───────────── Lotes registrados ─────────────

/** Lotes que las líneas de los registros ligados anotaron para esta orden, por producto. Solo es una sugerencia. */
export async function recordedLots(ctx: ExecContext, mo: Production) {
  const out = new Map<string, { lotId: string; name: string; record: string }[]>();
  for (const o of await chainObjects(ctx)) {
    if (!o.ent.hasLines) continue;
    const lotKeys = (await ctx.db.customFieldDefinition.findMany({ where: { active: true, entityType: `x:${o.ent.key}:line` } })).filter((d) => targetOf(d) === "lot").map((d) => d.key);
    if (!lotKeys.length) continue;
    const records = await recordsOfProduction(ctx, o, mo);
    if (!records.length) continue;
    const full = await ctx.db.customRecord.findMany({ where: { id: { in: records.map((r) => r.id) } }, include: { lines: { orderBy: { position: "asc" } } } });
    const pairs = full.flatMap((r) => r.lines.flatMap((l) => lotKeys.map((k) => ({ record: r.number, lotId: value(l, k) })))).filter((x) => x.lotId);
    const lots = new Map((pairs.length ? await ctx.db.stockLot.findMany({ where: { id: { in: pairs.map((p) => p.lotId) } }, select: { id: true, name: true, productId: true } }) : []).map((l) => [l.id, l]));
    for (const p of pairs) {
      const lot = lots.get(p.lotId);
      if (!lot) continue;
      const list = out.get(lot.productId) ?? [];
      if (!list.some((x) => x.lotId === lot.id)) list.push({ lotId: lot.id, name: lot.name, record: p.record });
      out.set(lot.productId, list);
    }
  }
  return out;
}
