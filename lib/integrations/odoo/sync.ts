/* eslint-disable @typescript-eslint/no-explicit-any -- recorre filas genéricas de Odoo (XML-RPC) y delegados de Prisma por nombre */
/**
 * Sincronización Odoo → Workezt (una sola dirección; Odoo manda).
 *
 * - Odoo solo se LEE (ver ./client.ts).
 * - Cada registro copiado queda enlazado a su id de Odoo en ExternalRef: la siguiente pasada lo ACTUALIZA, no lo duplica.
 * - Sin cursor = copia completa (maestros + documentos desde `since`). Con cursor = solo lo que cambió en Odoo
 *   desde ese write_date (más lo que esos cambios necesiten: clientes, productos, líneas…).
 * - Existencias: se recalculan completas para cada producto que tuvo movimiento.
 * - Líneas de pedidos, facturas, listas de materiales y componentes: se reemplazan por las de Odoo para cada documento tocado.
 */
import { randomUUID, randomBytes } from "node:crypto";
import { prisma } from "@/lib/core/prisma";
import { tenantDb } from "@/lib/core/db";
import type { ExecContext } from "@/lib/core/context";
import { hashPassword } from "@/lib/core/auth";
import { createWarehouse, virtualLocation, type VirtualKind } from "@/lib/apps/stock";
import { odoo, readAll } from "./client";

type R = Record<string, any>;
export const SYSTEM = "odoo";
export type SyncStats = Record<string, {
  created: number; updated: number; deleted?: number;
  /** Registros que se dejaron sin tocar a propósito (p. ej. asientos de un periodo cerrado o que quedarían descuadrados) */
  skipped?: number;
  /** Motivos legibles de lo omitido, para mostrarlos a la persona */
  issues?: string[];
}>;

const newId = () => "c" + randomUUID().replace(/-/g, "").slice(0, 24);
const m2o = (v: unknown) => (Array.isArray(v) ? (v[0] as number) : undefined);
const m2oName = (v: unknown) => (Array.isArray(v) ? String(v[1]) : undefined);
const dt = (v: unknown) => (typeof v === "string" && v ? new Date(v.length === 10 ? v + "T00:00:00Z" : v.replace(" ", "T") + "Z") : undefined);
const str = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : null);
const n = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : 0);
/** Porcentaje entre 0 y 100 (Odoo admite descuentos absurdos, p. ej. 34760 %) */
const pct = (v: unknown) => Math.min(100, Math.max(0, n(v)));
const uniq = <T>(a: Iterable<T | undefined | null | false>) => [...new Set([...a].filter((x): x is T => x !== undefined && x !== null && x !== false))];
const chunk = <T>(a: T[], k: number) => Array.from({ length: Math.ceil(a.length / k) }, (_, i) => a.slice(i * k, i * k + k));
const isUnique = (e: unknown) => (e as { code?: string })?.code === "P2002";
async function pool<T>(items: T[], size: number, fn: (t: T) => Promise<void>) {
  for (const c of chunk(items, size)) await Promise.all(c.map(fn));
}
/** Lee por ids en bloques (dominios con listas enormes no caben en una petición). */
async function readIds<T = R>(model: string, field: string, ids: number[], domain: unknown[], fields: string[]) {
  const out: T[] = [];
  for (const c of chunk(uniq(ids), 2000)) out.push(...(await readAll<T>(model, [[field, "in", c], ...domain], fields)));
  return out;
}

/** Enlaces id de Odoo ↔ id de Workezt, cargados a demanda. */
class Refs {
  private maps = new Map<string, Map<number, string>>();
  private asked = new Map<string, Set<number>>();
  constructor(private orgId: string) {}
  private map(model: string) {
    let m = this.maps.get(model);
    if (!m) { m = new Map(); this.maps.set(model, m); this.asked.set(model, new Set()); }
    return m;
  }
  async ensure(model: string, ids: Iterable<number | undefined>) {
    const m = this.map(model), asked = this.asked.get(model)!;
    const missing = uniq(ids).filter((i) => !asked.has(i));
    for (const c of chunk(missing, 5000)) {
      const rows = await prisma.externalRef.findMany({ where: { organizationId: this.orgId, system: SYSTEM, model, externalId: { in: c } }, select: { externalId: true, localId: true } });
      for (const r of rows) m.set(r.externalId, r.localId);
      for (const i of c) asked.add(i);
    }
  }
  get(model: string, ext: number | undefined) { return ext === undefined ? undefined : this.map(model).get(ext); }
  remember(model: string, ext: number, localId: string) { this.map(model).set(ext, localId); this.asked.get(model)!.add(ext); }
  row(model: string, ext: number, localId: string) { return { id: newId(), organizationId: this.orgId, system: SYSTEM, model, externalId: ext, localId }; }
  async link(model: string, ext: number, localId: string) {
    await prisma.externalRef.upsert({
      where: { organizationId_system_model_externalId: { organizationId: this.orgId, system: SYSTEM, model, externalId: ext } },
      create: this.row(model, ext, localId), update: { localId },
    });
    this.remember(model, ext, localId);
  }
  async forget(model: string, localIds: string[]) {
    for (const c of chunk(localIds, 5000)) await prisma.externalRef.deleteMany({ where: { organizationId: this.orgId, system: SYSTEM, model, localId: { in: c } } });
    const m = this.map(model), gone = new Set(localIds);
    for (const [k, v] of m) if (gone.has(v)) m.delete(k);
  }
}

type Item = { ext: number; row: R };
type UpsertOpts = {
  /** Fila alternativa cuando choca con una clave única (p. ej. número repetido → "S0001 #123") */
  conflict?: (row: R, ext: number, err: unknown) => R;
  /** Registro de Workezt que ya existe con la misma clave única: se enlaza a él en vez de crear otro */
  adopt?: (row: R) => Promise<string | null | undefined>;
  /** Campos que solo se ponen al crear */
  createOnly?: string[];
};

export async function runOdooSync(orgId: string, opts: { since: string; cursor: string | null; log?: (...a: unknown[]) => void }) {
  const { since, cursor } = opts;
  const full = !cursor;
  const log = opts.log ?? (() => {});
  const refs = new Refs(orgId);
  const stats: SyncStats = {};
  const ctx = { orgId, db: tenantDb(orgId), actorId: null } as unknown as ExecContext;
  const changed = (domain: unknown[] = []) => (cursor ? [["write_date", ">", cursor], ...domain] : domain);
  const stat = (k: string) => (stats[k] ??= { created: 0, updated: 0 });

  /** Crea o actualiza filas según su enlace con Odoo. Devuelve los ids locales en el orden de `items`. */
  async function upsert(refModel: string, table: string, items: Item[], o: UpsertOpts = {}) {
    const byExt = new Map(items.map((i) => [i.ext, i]));
    const list = [...byExt.values()];
    if (!list.length) return;
    await refs.ensure(refModel, list.map((i) => i.ext));
    const delegate = (prisma as any)[table];
    const creates: Item[] = [], updates: { ext: number; id: string; row: R }[] = [];
    for (const it of list) {
      const local = refs.get(refModel, it.ext);
      if (local) updates.push({ ext: it.ext, id: local, row: it.row });
      else creates.push({ ext: it.ext, row: { ...it.row, id: newId() } });
    }
    const createOne = async (it: Item) => {
      try {
        await prisma.$transaction([delegate.create({ data: it.row }), prisma.externalRef.create({ data: refs.row(refModel, it.ext, it.row.id) })]);
        refs.remember(refModel, it.ext, it.row.id); stat(table).created++;
      } catch (e) {
        if (!isUnique(e)) throw e;
        const existing = o.adopt ? await o.adopt(it.row) : null;
        if (existing) { await refs.link(refModel, it.ext, existing); updates.push({ ext: it.ext, id: existing, row: it.row }); return; }
        if (!o.conflict) throw e;
        const row = o.conflict(it.row, it.ext, e);
        await prisma.$transaction([delegate.create({ data: row }), prisma.externalRef.create({ data: refs.row(refModel, it.ext, row.id) })]);
        refs.remember(refModel, it.ext, row.id); stat(table).created++;
      }
    };
    for (const c of chunk(creates, 1000)) {
      try {
        await prisma.$transaction([
          delegate.createMany({ data: c.map((i) => i.row) }),
          prisma.externalRef.createMany({ data: c.map((i) => refs.row(refModel, i.ext, i.row.id)) }),
        ]);
        for (const i of c) refs.remember(refModel, i.ext, i.row.id);
        stat(table).created += c.length;
      } catch (e) {
        if (!isUnique(e)) {
          // Ubica el registro que falló para que el error diga cuál es
          for (const i of c) {
            try { await createOne(i); }
            catch (err) { throw new Error(`${table} (Odoo ${refModel} #${i.ext}): ${(err as Error).message.split("\n").filter(Boolean).at(-1)} · ${JSON.stringify(i.row).slice(0, 600)}`); }
          }
          continue;
        }
        for (const i of c) await createOne(i);
      }
    }
    await pool(updates, 10, async (u) => {
      const data = { ...u.row };
      delete data.id;
      for (const k of o.createOnly ?? []) delete data[k];
      try { await delegate.update({ where: { id: u.id }, data }); }
      catch (e) {
        if ((e as { code?: string })?.code === "P2025") { await refs.forget(refModel, [u.id]); return; } // lo borraron en Workezt: se recrea en la próxima pasada
        if (!isUnique(e) || !o.conflict) throw e;
        const alt = o.conflict({ ...data, id: u.id }, u.ext, e);
        delete alt.id;
        await delegate.update({ where: { id: u.id }, data: alt });
      }
      stat(table).updated++;
    });
  }

  /** Reemplaza las líneas de los documentos tocados por las de Odoo: actualiza las que ya estaban, crea las nuevas y borra las que ya no están. */
  async function replaceChildren(refModel: string, table: string, parentField: string, parentIds: string[], items: Item[]) {
    await upsert(refModel, table, items);
    const keep = new Set(items.map((i) => refs.get(refModel, i.ext)!));
    const delegate = (prisma as any)[table];
    const stale: string[] = [];
    for (const c of chunk(parentIds, 2000)) {
      for (const r of await delegate.findMany({ where: { [parentField]: { in: c } }, select: { id: true } })) if (!keep.has(r.id)) stale.push(r.id);
    }
    for (const c of chunk(stale, 2000)) {
      try { await delegate.deleteMany({ where: { id: { in: c } } }); }
      catch { // otra cosa la referencia (p. ej. una línea de factura): se deja en cero en vez de borrarla
        const zero = table === "productionComponent" ? { required: 0, consumed: 0 } : { quantity: 0 };
        await delegate.updateMany({ where: { id: { in: c } }, data: zero });
      }
    }
    if (stale.length) { await refs.forget(refModel, stale); stat(table).deleted = (stat(table).deleted ?? 0) + stale.length; }
  }

  const addressOf = (p: R) => {
    const country = m2oName(p.country_id);
    return [str(p.street), str(p.street2), str(p.city), m2oName(p.state_id)?.replace(/\s*\(\w+\)$/, ""), str(p.zip), country && !/colombia/i.test(country) ? country : null].filter(Boolean).join(", ") || null;
  };
  /** Mezcla valores en la columna JSON customFields (no borra los que el usuario llenó en Workezt). null = quitar la llave. */
  async function mergeCustom(table: string, rows: { id: string; values: Record<string, unknown> }[]) {
    for (const c of chunk(rows, 1000)) {
      if (!c.length) continue;
      const ids = c.map((r) => r.id);
      const set = c.map((r) => JSON.stringify(Object.fromEntries(Object.entries(r.values).filter(([, v]) => v !== null && v !== undefined && v !== ""))));
      const drop = c.map((r) => `{${Object.entries(r.values).filter(([, v]) => v === null || v === undefined || v === "").map(([k]) => k).join(",")}}`);
      await prisma.$executeRawUnsafe(
        `UPDATE "${table}" t SET "customFields" = (CASE WHEN jsonb_typeof(t."customFields") = 'object' THEN t."customFields" ELSE '{}'::jsonb END - v.d::text[]) || v.s::jsonb
         FROM (SELECT unnest($1::text[]) AS id, unnest($2::text[]) AS s, unnest($3::text[]) AS d) v WHERE t."id" = v.id AND t."organizationId" = $4`, ids, set, drop, orgId);
    }
  }
  /** Campos personalizados donde caen datos de Odoo que Workezt no tiene como columna propia */
  const FIELDS: [string, string, string, string?][] = [
    ["customer", "etiquetas", "Etiquetas (Odoo)"], ["supplier", "direccion", "Dirección"], ["supplier", "etiquetas", "Etiquetas (Odoo)"],
    ["sales_order", "referencia_cliente", "Referencia del cliente", "Orden de compra o referencia que envió el cliente"], ["sales_order", "campana", "Campaña (Odoo)"],
  ];
  for (const [i, [entityType, key, label, helpText]] of FIELDS.entries()) {
    await prisma.customFieldDefinition.upsert({
      where: { organizationId_entityType_key: { organizationId: orgId, entityType, key } }, update: {},
      create: { organizationId: orgId, entityType, key, label, type: "text", helpText: helpText ?? null, position: 50 + i, options: [], validation: {} },
    });
  }

  // ───────── 1. Almacenes y ubicaciones (pocos: se revisan completos) ─────────
  const order = ["WHI", "WHP", "WHE", "WHA"]; // cadena real: inyección → piezas → ensamble → almacén
  const whs = (await readAll<R>("stock.warehouse", [], ["code", "name", "lot_stock_id", "active"]))
    .sort((a, b) => ((order.indexOf(a.code) + 99) % 99) - ((order.indexOf(b.code) + 99) % 99));
  await refs.ensure("stock.warehouse", whs.map((w) => w.id));
  for (const w of whs) {
    const local = refs.get("stock.warehouse", w.id);
    if (local) { await prisma.warehouse.update({ where: { id: local }, data: { name: w.name } }); continue; }
    if (!w.active) continue;
    const found = await prisma.warehouse.findFirst({ where: { organizationId: orgId, code: String(w.code).toUpperCase().replace(/[^A-Z0-9]/g, "") } });
    const wh = found ?? (await createWarehouse(ctx, { code: w.code, name: w.name }));
    await refs.link("stock.warehouse", w.id, wh.id);
    if (wh.stockLocationId) await refs.link("stock.location", m2o(w.lot_stock_id)!, wh.stockLocationId);
    stat("warehouse").created++;
  }
  const localWhs = await prisma.warehouse.findMany({ where: { organizationId: orgId, id: { in: uniq(whs.map((w) => refs.get("stock.warehouse", w.id))) } }, select: { id: true, code: true, stockLocationId: true } });
  const whById = new Map(localWhs.map((w) => [w.id, { id: w.id, stock: w.stockLocationId! }]));
  const whOf = (odooWh?: number) => whById.get(refs.get("stock.warehouse", odooWh)!) ?? whById.get(localWhs.find((w) => w.code === "WHA")?.id ?? "") ?? [...whById.values()].at(-1)!;
  const lotStockIds = new Set(whs.map((w) => m2o(w.lot_stock_id)));

  const odooLocs = await readAll<R>("stock.location", [["usage", "=", "internal"]], ["complete_name", "warehouse_id", "active"]);
  await refs.ensure("stock.warehouse", odooLocs.map((l) => m2o(l.warehouse_id)));
  await upsert("stock.location", "location", odooLocs.filter((l) => !lotStockIds.has(l.id)).map((l) => ({ ext: l.id, row: {
    organizationId: orgId, warehouseId: refs.get("stock.warehouse", m2o(l.warehouse_id)) ?? null, name: l.complete_name, kind: "INTERNAL", active: !!l.active,
  } })));
  await refs.ensure("stock.location", odooLocs.map((l) => l.id));
  const locOf = (v: unknown) => refs.get("stock.location", m2o(v));
  const usage = new Map((await readAll<R>("stock.location", [], ["usage"])).map((l) => [l.id, String(l.usage)]));
  const VIRTUAL: Record<string, VirtualKind> = { supplier: "SUPPLIER", customer: "CUSTOMER", production: "PRODUCTION", inventory: "ADJUSTMENT", transit: "TRANSIT" };
  const virtuals = new Map<string, string>();
  for (const kind of new Set(Object.values(VIRTUAL))) virtuals.set(kind, (await virtualLocation(ctx, kind)).id);
  /** Cualquier ubicación de Odoo: las internas a su ubicación; las demás a la virtual de su tipo */
  const anyLoc = (v: unknown) => locOf(v) ?? virtuals.get(VIRTUAL[usage.get(m2o(v)!) ?? ""] ?? "");

  // ───────── 2. Contabilidad base (pocos registros: completos) ─────────
  const jType: R = { sale: "SALE", purchase: "PURCHASE", bank: "BANK", cash: "CASH" };
  await upsert("account.journal", "journal", (await readAll<R>("account.journal", [], ["code", "name", "type", "active"])).map((j) => ({ ext: j.id, row: {
    organizationId: orgId, code: j.code, name: j.name, type: jType[j.type] ?? "GENERAL", active: j.active !== false,
  } })), { adopt: async (r) => (await prisma.journal.findFirst({ where: { organizationId: orgId, code: r.code } }))?.id });

  const taxes = await readAll<R>("account.tax", [], ["name", "amount", "amount_type", "type_tax_use", "active"]);
  const taxRate = new Map<number, number>(taxes.filter((t) => t.amount_type === "percent").map((t) => [t.id, n(t.amount)]));
  const rateOf = (ids: unknown) => Math.max(0, ...((Array.isArray(ids) ? ids : []) as number[]).map((t) => taxRate.get(t) ?? 0));
  await upsert("account.tax", "tax", taxes.filter((t) => t.amount_type === "percent" && ["sale", "purchase"].includes(t.type_tax_use)).map((t) => ({ ext: t.id, row: {
    organizationId: orgId, name: t.name, rate: n(t.amount), scope: t.type_tax_use === "sale" ? "SALE" : "PURCHASE", active: t.active !== false,
  } })));

  const terms = await readAll<R>("account.payment.term", [], ["name"]);
  const termLines = await readAll<R>("account.payment.term.line", [], ["payment_id", "value", "value_amount", "nb_days"]);
  await upsert("account.payment.term", "paymentTerm", terms.map((t) => {
    const lines = termLines.filter((l) => m2o(l.payment_id) === t.id && l.value === "percent").map((l) => ({ percent: n(l.value_amount), days: n(l.nb_days) }));
    return { ext: t.id, row: { organizationId: orgId, name: t.name, lines: lines.length ? lines : [{ percent: 100, days: 0 }], isDefault: false } };
  }), { createOnly: ["isDefault"] });
  const termOf = (v: unknown) => refs.get("account.payment.term", m2o(v)) ?? null;

  const pricelists = await readAll<R>("product.pricelist", [], ["name", "currency_id"]);
  await upsert("product.pricelist", "pricelist", pricelists.map((p, i) => ({ ext: p.id, row: {
    organizationId: orgId, name: p.name, currency: m2oName(p.currency_id) ?? "COP", isDefault: full && i === 0,
  } })), { createOnly: ["isDefault"] });
  const plOf = (v: unknown) => refs.get("product.pricelist", m2o(v)) ?? null;

  // ───────── 3. Documentos que cambiaron (se leen antes para saber qué terceros y productos necesitan) ─────────
  const soAll = await odoo<R>("sale.order", "fields_get", [], { attributes: ["type"] });
  const CAMPAIGN = "x_studio_many2many_field_5es_1jidgubio"; // campo de Studio de Kliniu: "Campaña"
  const soFields = ["name", "partner_id", "user_id", "client_order_ref", ...(CAMPAIGN in soAll ? [CAMPAIGN] : []), "date_order", "state", "amount_untaxed", "amount_tax", "amount_total", "warehouse_id", "pricelist_id", "payment_term_id", "invoice_status", "delivery_status", "commitment_date", "currency_id"];
  const soDomain = [["date_order", ">=", since], ["state", "in", ["sale", "done", "cancel"]]];
  const sos = await readAll<R>("sale.order", changed(soDomain), soFields);
  if (cursor) {
    const viaLines = uniq((await readAll<R>("sale.order.line", [["write_date", ">", cursor], ["order_id.date_order", ">=", since]], ["order_id"])).map((l) => m2o(l.order_id)));
    const have = new Set(sos.map((s) => s.id));
    sos.push(...(await readIds<R>("sale.order", "id", viaLines.filter((i) => !have.has(i)), soDomain, soFields)));
  }
  const poFields = ["name", "partner_id", "picking_type_id", "origin", "state", "receipt_status", "invoice_status", "amount_untaxed", "amount_tax", "amount_total", "date_planned", "date_approve", "date_order", "currency_id", "note"];
  const pos = await readAll<R>("purchase.order", changed([["date_order", ">=", since]]), poFields);
  if (cursor) {
    const viaLines = uniq((await readAll<R>("purchase.order.line", [["write_date", ">", cursor], ["order_id.date_order", ">=", since]], ["order_id"])).map((l) => m2o(l.order_id)));
    const have = new Set(pos.map((p) => p.id));
    pos.push(...(await readIds<R>("purchase.order", "id", viaLines.filter((i) => !have.has(i)), [["date_order", ">=", since]], poFields)));
  }
  const moves = await readAll<R>("account.move", changed([["move_type", "in", ["out_invoice", "out_refund", "in_invoice", "in_refund"]], ["invoice_date", ">=", since], ["state", "!=", "draft"]]),
    ["name", "ref", "partner_id", "move_type", "invoice_date", "invoice_date_due", "amount_untaxed", "amount_tax", "amount_total", "amount_residual", "state", "payment_state", "invoice_origin", "reversed_entry_id", "invoice_payment_term_id"]);

  // ───────── 4. Terceros: clientes, proveedores y contactos ─────────
  const pFields = ["name", "vat", "email", "phone", "city", "street", "street2", "zip", "state_id", "country_id", "category_id", "parent_id", "commercial_partner_id", "property_product_pricelist", "property_payment_term_id", "active", "function", "customer_rank", "supplier_rank"];
  const partners = new Map<number, R>();
  const base = await readAll<R>("res.partner", cursor ? [["write_date", ">", cursor]] : ["|", ["customer_rank", ">", 0], ["supplier_rank", ">", 0]], pFields);
  for (const p of base) partners.set(p.id, p);
  const changedPartners = new Set(base.map((p) => p.id));
  // Proveedores habituales de los productos (se necesitan como proveedores aunque no tengan compras)
  const sellerDomain = cursor ? [["write_date", ">", cursor]] : [];
  const changedSellers = await readAll<R>("product.supplierinfo", sellerDomain, ["partner_id", "product_tmpl_id", "product_id", "sequence"]);
  const custRefs = uniq([...sos.map((s) => m2o(s.partner_id)), ...moves.filter((m) => m.move_type.startsWith("out")).map((m) => m2o(m.partner_id))]);
  const suppRefs = uniq([...pos.map((p) => m2o(p.partner_id)), ...moves.filter((m) => m.move_type.startsWith("in")).map((m) => m2o(m.partner_id)), ...changedSellers.map((s) => m2o(s.partner_id))]);
  const loadPartners = async (ids: number[]) => { for (const p of await readIds<R>("res.partner", "id", ids.filter((i) => !partners.has(i)), [], pFields)) partners.set(p.id, p); };
  await loadPartners([...custRefs, ...suppRefs]);
  await loadPartners(uniq([...partners.values()].map((p) => m2o(p.commercial_partner_id))));
  const commercial = (pid?: number) => (pid ? (m2o(partners.get(pid)?.commercial_partner_id) ?? pid) : undefined);

  const tagNames = new Map((await readAll<R>("res.partner.category", [], ["name"])).map((t) => [t.id, String(t.name)]));
  const tagsOf = (p: R) => ((p.category_id ?? []) as number[]).map((t) => tagNames.get(t)).filter(Boolean).join(", ");
  await refs.ensure("res.partner:customer", [...partners.keys()]);
  await refs.ensure("res.partner:supplier", [...partners.keys()]);
  const isCustomer = new Set<number>(), isSupplier = new Set<number>();
  for (const p of base) {
    const c = commercial(p.id)!;
    if (p.customer_rank > 0 || refs.get("res.partner:customer", p.id)) isCustomer.add(c);
    if (p.supplier_rank > 0 || refs.get("res.partner:supplier", p.id)) isSupplier.add(c);
  }
  for (const r of custRefs) isCustomer.add(commercial(r)!);
  for (const r of suppRefs) isSupplier.add(commercial(r)!);
  const needs = (model: string, pid: number) => full || changedPartners.has(pid) || !refs.get(model, pid);
  await upsert("res.partner:customer", "customer", [...isCustomer].filter((pid) => partners.has(pid) && needs("res.partner:customer", pid)).map((pid) => {
    const p = partners.get(pid)!;
    return { ext: pid, row: { organizationId: orgId, name: str(p.name) ?? `Cliente ${pid}`, taxId: str(p.vat), email: str(p.email), phone: str(p.phone), city: str(p.city), address: addressOf(p),
      status: p.active === false ? "INACTIVE" : "ACTIVE", pricelistId: plOf(p.property_product_pricelist), paymentTermId: termOf(p.property_payment_term_id) } };
  }));
  await upsert("res.partner:supplier", "supplier", [...isSupplier].filter((pid) => partners.has(pid) && needs("res.partner:supplier", pid)).map((pid) => {
    const p = partners.get(pid)!;
    return { ext: pid, row: { organizationId: orgId, name: str(p.name) ?? `Proveedor ${pid}`, taxId: str(p.vat), email: str(p.email), phone: str(p.phone), paymentTermId: termOf(p.property_payment_term_id) } };
  }));
  // Etiquetas y dirección van a campos personalizados (sin pisar los demás valores que tenga el registro)
  await mergeCustom("Customer", [...isCustomer].filter((pid) => partners.has(pid) && refs.get("res.partner:customer", pid) && (full || changedPartners.has(pid)))
    .map((pid) => ({ id: refs.get("res.partner:customer", pid)!, values: { etiquetas: tagsOf(partners.get(pid)!) || null } })));
  await mergeCustom("Supplier", [...isSupplier].filter((pid) => partners.has(pid) && refs.get("res.partner:supplier", pid) && (full || changedPartners.has(pid)))
    .map((pid) => ({ id: refs.get("res.partner:supplier", pid)!, values: { direccion: addressOf(partners.get(pid)!), etiquetas: tagsOf(partners.get(pid)!) || null } })));
  const custOf = (pid: unknown) => refs.get("res.partner:customer", commercial(m2o(pid)));
  const suppOf = (pid: unknown) => refs.get("res.partner:supplier", commercial(m2o(pid)));
  await refs.ensure("res.partner:contact", [...partners.keys()]);
  await upsert("res.partner:contact", "contact", [...partners.values()]
    .filter((p) => commercial(p.id) !== p.id && custOf(p.id) && needs("res.partner:contact", p.id))
    .map((p) => ({ ext: p.id, row: { organizationId: orgId, customerId: custOf(p.id)!, name: str(p.name) ?? "Contacto", email: str(p.email), phone: str(p.phone), position: str(p.function) } })));

  // ───────── 5. Productos ─────────
  const UNIT: R = { Units: "UND", Dozens: "DOC", kg: "KG", g: "G", L: "L", m: "M", ml: "ML", cm: "CM", mm: "MM", t: "T", lb: "LB" };
  const prodFields = ["default_code", "barcode", "name", "categ_id", "uom_id", "list_price", "standard_price", "type", "sale_ok", "purchase_ok", "taxes_id", "active", "product_tmpl_id", "tracking"];
  const orderpoints = await readAll<R>("stock.warehouse.orderpoint", [], ["product_id", "location_id", "warehouse_id", "product_min_qty", "product_max_qty", "trigger", "route_id", "active"]);
  const minBy = new Map<number, number>(orderpoints.filter((o) => o.active).map((o) => [m2o(o.product_id)!, n(o.product_min_qty)]));
  const createdProducts = new Set<number>();
  const tmplFirst = new Map<number, number>(); // plantilla → primera variante

  async function syncProducts(prods: R[]) {
    if (!prods.length) return;
    const tmpls = uniq(prods.map((p) => m2o(p.product_tmpl_id)));
    const sellers = full ? changedSellers : await readIds<R>("product.supplierinfo", "product_tmpl_id", tmpls, [], ["partner_id", "product_tmpl_id", "product_id", "sequence"]);
    await loadPartners(uniq(sellers.map((s) => m2o(s.partner_id))));
    await refs.ensure("res.partner:supplier", uniq(sellers.map((s) => commercial(m2o(s.partner_id)))));
    const defaultSupp = new Map<number, string>();
    for (const s of [...sellers].sort((a, b) => n(a.sequence) - n(b.sequence))) {
      const t = m2o(s.product_tmpl_id)!, sid = suppOf(s.partner_id);
      if (sid && !defaultSupp.has(t)) defaultSupp.set(t, sid);
    }
    await refs.ensure("product.product", prods.map((p) => p.id));
    for (const p of prods) if (!refs.get("product.product", p.id)) createdProducts.add(p.id);
    await upsert("product.product", "product", prods.map((p) => {
      const sku = str(p.default_code) ?? `ODOO-${p.id}`;
      const uom = m2oName(p.uom_id) ?? "Units";
      return { ext: p.id, row: { organizationId: orgId, sku, name: str(p.name) ?? sku, category: m2oName(p.categ_id) ?? null, unit: UNIT[uom] ?? uom.toUpperCase(),
        price: n(p.list_price), cost: n(p.standard_price), minStock: minBy.get(p.id) ?? 0,
        kind: p.type === "service" ? "SERVICE" : p.type === "combo" ? "COMBO" : "GOODS", taxRate: rateOf(p.taxes_id),
        tracking: p.tracking === "serial" ? "serial" : p.tracking === "lot" ? "lot" : "none",
        canBeSold: !!p.sale_ok, canBePurchased: !!p.purchase_ok, defaultSupplierId: defaultSupp.get(m2o(p.product_tmpl_id)!) ?? null, active: p.active !== false, barcode: str(p.barcode) } };
    }), { conflict: (r, ext, e) => (JSON.stringify((e as { meta?: unknown }).meta ?? "").includes("barcode") ? { ...r, barcode: null } : { ...r, sku: `${r.sku}-${ext}` }) });
  }
  /** Productos que un documento necesita y todavía no están en Workezt */
  async function ensureProducts(ids: (number | undefined)[]) {
    await refs.ensure("product.product", ids);
    const missing = uniq(ids).filter((i) => !refs.get("product.product", i));
    if (missing.length) await syncProducts(await readIds<R>("product.product", "id", missing, [], prodFields));
  }
  const prodOf = (v: unknown) => refs.get("product.product", m2o(v)) ?? null;
  async function prodOfTemplate(tmplIds: number[]) {
    const missing = uniq(tmplIds).filter((t) => !tmplFirst.has(t));
    for (const v of (await readIds<R>("product.product", "product_tmpl_id", missing, [], ["product_tmpl_id"])).sort((a, b) => a.id - b.id)) {
      if (!tmplFirst.has(m2o(v.product_tmpl_id)!)) tmplFirst.set(m2o(v.product_tmpl_id)!, v.id);
    }
    await ensureProducts(tmplIds.map((t) => tmplFirst.get(t)));
  }
  const prodOfTmpl = (v: unknown) => refs.get("product.product", tmplFirst.get(m2o(v)!)) ?? null;

  if (full) await syncProducts(await readAll<R>("product.product", [], prodFields));
  else {
    const tmpls = uniq([...(await readAll<R>("product.template", [["write_date", ">", cursor]], ["id"])).map((t) => t.id), ...changedSellers.map((s) => m2o(s.product_tmpl_id))]);
    const prods = new Map((await readAll<R>("product.product", [["write_date", ">", cursor]], prodFields)).map((p) => [p.id, p]));
    for (const p of await readIds<R>("product.product", "product_tmpl_id", tmpls, [], prodFields)) prods.set(p.id, p);
    await syncProducts([...prods.values()]);
  }

  // ───────── 6. Lotes y existencias (se recalculan completas por producto tocado) ─────────
  const lotFieldsInfo = await odoo<Record<string, unknown>>("stock.lot", "fields_get", [], { attributes: ["type"] });
  const lotFields = ["name", "product_id", "create_date", ...("expiration_date" in lotFieldsInfo ? ["expiration_date"] : [])];
  async function syncLots(lots: R[]) {
    await ensureProducts(lots.map((l) => m2o(l.product_id)));
    const seen = new Set<string>();
    await upsert("stock.lot", "stockLot", lots.flatMap((l) => {
      const productId = prodOf(l.product_id), name = str(l.name)?.slice(0, 80);
      if (!productId || !name || seen.has(productId + name)) return [];
      seen.add(productId + name);
      return [{ ext: l.id, row: { organizationId: orgId, productId, name, expiresAt: dt(l.expiration_date) ?? null, createdAt: dt(l.create_date) ?? new Date() } }];
    }), { adopt: async (r) => (await prisma.stockLot.findFirst({ where: { organizationId: orgId, productId: r.productId, name: r.name } }))?.id });
  }
  await syncLots(await readAll<R>("stock.lot", changed(), lotFields));

  let stockProducts: number[];
  if (full) stockProducts = (await readAll<R>("product.product", [], ["id"])).map((p) => p.id);
  else {
    stockProducts = uniq([
      ...(await readAll<R>("stock.quant", [["write_date", ">", cursor]], ["product_id"])).map((q) => m2o(q.product_id)),
      ...(await readAll<R>("stock.move.line", [["write_date", ">", cursor]], ["product_id"])).map((q) => m2o(q.product_id)),
      ...createdProducts,
    ]);
  }
  await ensureProducts(stockProducts);
  const quants = full
    ? await readAll<R>("stock.quant", [["location_id.usage", "=", "internal"]], ["product_id", "location_id", "quantity", "lot_id"])
    : await readIds<R>("stock.quant", "product_id", stockProducts, [["location_id.usage", "=", "internal"]], ["product_id", "location_id", "quantity", "lot_id"]);
  await refs.ensure("stock.lot", quants.map((q) => m2o(q.lot_id)));
  const missingLots = uniq(quants.map((q) => m2o(q.lot_id))).filter((l) => !refs.get("stock.lot", l));
  if (missingLots.length) await syncLots(await readIds<R>("stock.lot", "id", missingLots, [], lotFields));
  {
    const localProducts = uniq(stockProducts.map((p) => refs.get("product.product", p)));
    const quantAgg = new Map<string, { productId: string; locationId: string; quantity: number }>();
    const lotAgg = new Map<string, { lotId: string; productId: string; locationId: string; quantity: number }>();
    const stockBy = new Map<string, number>();
    const lotProduct = new Map<string, string>();
    for (const c of chunk(uniq(quants.map((q) => refs.get("stock.lot", m2o(q.lot_id)))), 5000)) {
      for (const l of await prisma.stockLot.findMany({ where: { id: { in: c } }, select: { id: true, productId: true } })) lotProduct.set(l.id, l.productId);
    }
    for (const q of quants) {
      const productId = prodOf(q.product_id), locationId = locOf(q.location_id);
      if (!productId || !locationId) continue;
      const k = productId + locationId;
      const cur = quantAgg.get(k) ?? { productId, locationId, quantity: 0 };
      cur.quantity += n(q.quantity); quantAgg.set(k, cur);
      stockBy.set(productId, (stockBy.get(productId) ?? 0) + n(q.quantity));
      const lotId = refs.get("stock.lot", m2o(q.lot_id));
      if (lotId && lotProduct.get(lotId)) {
        const lk = lotId + locationId;
        const lc = lotAgg.get(lk) ?? { lotId, productId: lotProduct.get(lotId)!, locationId, quantity: 0 };
        lc.quantity += n(q.quantity); lotAgg.set(lk, lc);
      }
    }
    for (const c of chunk(localProducts, 2000)) {
      await prisma.$transaction([
        prisma.lotQuant.deleteMany({ where: { organizationId: orgId, productId: { in: c } } }),
        prisma.stockQuant.deleteMany({ where: { organizationId: orgId, productId: { in: c } } }),
      ]);
    }
    for (const c of chunk([...quantAgg.values()], 1000)) await prisma.stockQuant.createMany({ data: c.map((q) => ({ id: newId(), organizationId: orgId, ...q })) });
    for (const c of chunk([...lotAgg.values()].filter((q) => q.quantity !== 0), 1000)) await prisma.lotQuant.createMany({ data: c.map((q) => ({ id: newId(), organizationId: orgId, ...q })) });
    for (const c of chunk(localProducts, 2000)) {
      await prisma.$executeRaw`UPDATE "Product" p SET "stock" = v.s FROM (SELECT unnest(${c}::text[]) AS id, unnest(${c.map((id) => stockBy.get(id) ?? 0)}::numeric[]) AS s) v WHERE p."id" = v.id AND p."organizationId" = ${orgId}`;
    }
    stat("stock").updated += localProducts.length;
  }

  // ───────── 7. Listas de precios ─────────
  const plItems = (await readAll<R>("product.pricelist.item", changed(), ["pricelist_id", "applied_on", "product_id", "product_tmpl_id", "categ_id", "min_quantity", "compute_price", "fixed_price", "percent_price"]))
    .filter((it) => plOf(it.pricelist_id) && ["fixed", "percentage"].includes(it.compute_price));
  await ensureProducts(plItems.filter((it) => it.applied_on === "0_product_variant").map((it) => m2o(it.product_id)));
  await prodOfTemplate(uniq(plItems.filter((it) => it.applied_on === "1_product").map((it) => m2o(it.product_tmpl_id))));
  await upsert("product.pricelist.item", "pricelistItem", plItems.map((it) => ({ ext: it.id, row: {
    pricelistId: plOf(it.pricelist_id)!,
    productId: it.applied_on === "0_product_variant" ? prodOf(it.product_id) : it.applied_on === "1_product" ? prodOfTmpl(it.product_tmpl_id) : null,
    category: it.applied_on === "2_product_category" ? (m2oName(it.categ_id) ?? null) : null, minQty: n(it.min_quantity),
    fixedPrice: it.compute_price === "fixed" ? n(it.fixed_price) : null, discountPct: it.compute_price === "percentage" ? pct(it.percent_price) : null,
  } })));

  // ───────── 8. Manufactura: centros, listas de materiales y reglas de reabastecimiento ─────────
  await upsert("mrp.workcenter", "workCenter", (await readAll<R>("mrp.workcenter", [], ["code", "name", "costs_hour", "active"])).map((w) => ({ ext: w.id, row: {
    organizationId: orgId, code: str(w.code) ?? `CT${w.id}`, name: w.name, costPerHour: n(w.costs_hour), active: w.active !== false,
  } })));
  const bomFields = ["product_id", "product_tmpl_id", "code", "type", "product_qty", "active"];
  const boms = await readAll<R>("mrp.bom", changed(), bomFields);
  if (cursor) {
    const have = new Set(boms.map((b) => b.id));
    const via = uniq([
      ...(await readAll<R>("mrp.bom.line", [["write_date", ">", cursor]], ["bom_id"])).map((l) => m2o(l.bom_id)),
      ...(await readAll<R>("mrp.routing.workcenter", [["write_date", ">", cursor]], ["bom_id"])).map((l) => m2o(l.bom_id)),
    ]).filter((b) => !have.has(b));
    boms.push(...(await readIds<R>("mrp.bom", "id", via, [], bomFields)));
  }
  await ensureProducts(boms.map((b) => m2o(b.product_id)));
  await prodOfTemplate(uniq(boms.filter((b) => !m2o(b.product_id)).map((b) => m2o(b.product_tmpl_id))));
  const bomItems = boms.flatMap((b) => {
    const productId = prodOf(b.product_id) ?? prodOfTmpl(b.product_tmpl_id);
    return productId ? [{ ext: b.id, row: { organizationId: orgId, productId, code: str(b.code), type: b.type === "phantom" ? "KIT" : "NORMAL", quantity: n(b.product_qty) || 1, active: b.active !== false } }] : [];
  });
  await upsert("mrp.bom", "bom", bomItems);
  if (bomItems.length) {
    const bomIds = bomItems.map((b) => b.ext);
    const bomLines = await readIds<R>("mrp.bom.line", "bom_id", bomIds, [], ["bom_id", "product_id", "product_qty"]);
    const bomOps = await readIds<R>("mrp.routing.workcenter", "bom_id", bomIds, [], ["bom_id", "workcenter_id", "name", "time_cycle_manual", "sequence"]);
    await ensureProducts(bomLines.map((l) => m2o(l.product_id)));
    await refs.ensure("mrp.workcenter", bomOps.map((o) => m2o(o.workcenter_id)));
    const localBoms = bomIds.map((b) => refs.get("mrp.bom", b)!);
    for (const c of chunk(localBoms, 2000)) await prisma.$transaction([prisma.bomLine.deleteMany({ where: { bomId: { in: c } } }), prisma.bomOperation.deleteMany({ where: { bomId: { in: c } } })]);
    const bomOf = (v: unknown) => refs.get("mrp.bom", m2o(v));
    for (const c of chunk(bomLines.filter((l) => bomOf(l.bom_id) && prodOf(l.product_id)), 1000)) {
      await prisma.bomLine.createMany({ data: c.map((l) => ({ id: newId(), bomId: bomOf(l.bom_id)!, componentId: prodOf(l.product_id)!, quantity: n(l.product_qty) })) });
    }
    for (const c of chunk(bomOps.filter((o) => bomOf(o.bom_id) && refs.get("mrp.workcenter", m2o(o.workcenter_id))), 1000)) {
      await prisma.bomOperation.createMany({ data: c.map((o) => ({ id: newId(), bomId: bomOf(o.bom_id)!, workCenterId: refs.get("mrp.workcenter", m2o(o.workcenter_id))!, name: o.name, durationMinutes: Math.round(n(o.time_cycle_manual)) || 60, position: n(o.sequence) })) });
    }
  }
  const bomProducts = new Set((await prisma.bom.findMany({ where: { organizationId: orgId }, select: { productId: true } })).map((b) => b.productId));
  const routes = new Map((await readAll<R>("stock.route", [], ["name"])).map((r) => [r.id, String(r.name)]));
  await ensureProducts(orderpoints.map((o) => m2o(o.product_id)));
  const ruleKeys = new Set<string>();
  await upsert("stock.warehouse.orderpoint", "reorderRule", orderpoints.flatMap((o) => {
    const productId = prodOf(o.product_id), locationId = locOf(o.location_id) ?? whById.get(refs.get("stock.warehouse", m2o(o.warehouse_id))!)?.stock;
    if (!productId || !locationId || ruleKeys.has(productId + locationId)) return [];
    ruleKeys.add(productId + locationId);
    const route = routes.get(m2o(o.route_id)!) ?? "";
    const action = /manufact|fabric/i.test(route) ? "MANUFACTURE" : /buy|compra/i.test(route) ? "BUY" : bomProducts.has(productId) ? "MANUFACTURE" : "BUY";
    return [{ ext: o.id, row: { organizationId: orgId, productId, locationId, minQty: n(o.product_min_qty), maxQty: n(o.product_max_qty), trigger: o.trigger === "auto" ? "AUTO" : "MANUAL", action, active: o.active !== false } }];
  }), { adopt: async (r) => (await prisma.reorderRule.findFirst({ where: { productId: r.productId, locationId: r.locationId } }))?.id });

  // ───────── 9. Vendedores (usuarios desactivados hasta que un administrador los active) ─────────
  const odooUserIds = uniq(sos.map((s) => m2o(s.user_id)));
  await refs.ensure("res.users", odooUserIds);
  const newSellers = odooUserIds.filter((u) => !refs.get("res.users", u));
  if (newSellers.length) {
    const role = await prisma.role.findFirst({ where: { organizationId: orgId, key: "SALES" } });
    for (const u of await readIds<R>("res.users", "id", newSellers, [], ["name", "login"])) {
      const login = String(u.login ?? "").trim().toLowerCase();
      const email = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(login) ? login : `odoo-${u.id}@kliniu.local`;
      const user = (await prisma.user.findUnique({ where: { email } }))
        ?? (await prisma.user.create({ data: { email, name: String(u.name), passwordHash: await hashPassword(randomBytes(24).toString("hex")) } }));
      const m = await prisma.membership.findUnique({ where: { organizationId_userId: { organizationId: orgId, userId: user.id } } });
      if (!m && role) { await prisma.membership.create({ data: { organizationId: orgId, userId: user.id, roleId: role.id, title: "Vendedor (Odoo)", status: "DISABLED" } }); stat("vendedores").created++; }
      await refs.link("res.users", u.id, user.id);
    }
  }

  // ───────── 10. Ventas ─────────
  const DELIV: R = { partial: "partial", started: "partial", full: "full" };
  const INV: R = { "to invoice": "to_invoice", invoiced: "invoiced", upselling: "invoiced" };
  const numberConflict = (r: R, ext: number) => ({ ...r, number: `${r.number} #${ext}` });
  await upsert("sale.order", "salesOrder", sos.flatMap((s) => {
    const customerId = custOf(s.partner_id); if (!customerId) return [];
    const delivery = DELIV[s.delivery_status] ?? "none";
    return [{ ext: s.id, row: { organizationId: orgId, number: s.name, customerId, warehouseId: whOf(m2o(s.warehouse_id)).id,
      pricelistId: plOf(s.pricelist_id), paymentTermId: termOf(s.payment_term_id), ownerId: refs.get("res.users", m2o(s.user_id)) ?? null,
      status: s.state === "cancel" ? "canceled" : delivery === "full" && s.invoice_status !== "to invoice" ? "done" : "confirmed",
      deliveryStatus: delivery, invoiceStatus: INV[s.invoice_status] ?? "none", currency: m2oName(s.currency_id) ?? "COP",
      subtotal: n(s.amount_untaxed), tax: n(s.amount_tax), total: n(s.amount_total), commitmentAt: dt(s.commitment_date) ?? null, createdAt: dt(s.date_order) } }];
  }), { conflict: numberConflict });
  {
    const orderIds = sos.map((s) => s.id).filter((i) => refs.get("sale.order", i));
    const lines = await readIds<R>("sale.order.line", "order_id", orderIds, [["display_type", "=", false]], ["order_id", "product_id", "name", "product_uom_qty", "price_unit", "discount", "tax_ids", "price_subtotal", "qty_delivered", "qty_invoiced"]);
    await ensureProducts(lines.map((l) => m2o(l.product_id)));
    await replaceChildren("sale.order.line", "salesOrderLine", "salesOrderId", orderIds.map((i) => refs.get("sale.order", i)!), lines.map((l) => ({ ext: l.id, row: {
      salesOrderId: refs.get("sale.order", m2o(l.order_id))!, productId: prodOf(l.product_id), description: str(l.name) ?? "-",
      quantity: n(l.product_uom_qty), unitPrice: n(l.price_unit), discountPct: pct(l.discount), taxRate: rateOf(l.tax_ids), total: n(l.price_subtotal),
      deliveredQty: n(l.qty_delivered), invoicedQty: n(l.qty_invoiced),
    } })));
  }

  {
    const channelIds = uniq(sos.flatMap((s) => (s[CAMPAIGN] ?? []) as number[]));
    const channels = new Map(channelIds.length ? (await readIds<R>("discuss.channel", "id", channelIds, [], ["name"])).map((c) => [c.id, String(c.name)]) : []);
    await mergeCustom("SalesOrder", sos.filter((s) => refs.get("sale.order", s.id)).map((s) => ({ id: refs.get("sale.order", s.id)!, values: {
      referencia_cliente: str(s.client_order_ref), campana: ((s[CAMPAIGN] ?? []) as number[]).map((c) => channels.get(c)).filter(Boolean).join(", ") || null,
    } })));
  }

  // ───────── 10b. Cotizaciones (pedidos en borrador o enviados en Odoo) ─────────
  {
    const qDomain = [["date_order", ">=", since]];
    const quotes = await readAll<R>("sale.order", changed(qDomain), soFields);
    await refs.ensure("sale.order:quote", quotes.map((q) => q.id));
    // Las que ya se confirmaron en Odoo quedan como convertidas (el pedido ya vino arriba)
    const converted = uniq(quotes.filter((q) => !["draft", "sent"].includes(q.state)).map((q) => refs.get("sale.order:quote", q.id)));
    if (converted.length) await prisma.quote.updateMany({ where: { organizationId: orgId, id: { in: converted } }, data: { status: "converted" } });
    const open = quotes.filter((q) => ["draft", "sent"].includes(q.state));
    await loadPartners(uniq(open.map((q) => m2o(q.partner_id))));
    await loadPartners(uniq(open.map((q) => commercial(m2o(q.partner_id)))));
    await refs.ensure("res.partner:customer", open.map((q) => commercial(m2o(q.partner_id))));
    const needCust = uniq(open.map((q) => commercial(m2o(q.partner_id)))).filter((c) => !refs.get("res.partner:customer", c) && partners.has(c));
    await upsert("res.partner:customer", "customer", needCust.map((pid) => { const p = partners.get(pid)!; return { ext: pid, row: {
      organizationId: orgId, name: str(p.name) ?? `Cliente ${pid}`, taxId: str(p.vat), email: str(p.email), phone: str(p.phone), city: str(p.city), address: addressOf(p),
      status: p.active === false ? "INACTIVE" : "ACTIVE", pricelistId: plOf(p.property_product_pricelist), paymentTermId: termOf(p.property_payment_term_id) } }; }));
    await upsert("sale.order:quote", "quote", open.flatMap((q) => {
      const customerId = custOf(q.partner_id); if (!customerId) return [];
      return [{ ext: q.id, row: { organizationId: orgId, number: q.name, customerId, status: q.state === "sent" ? "sent" : "draft", currency: m2oName(q.currency_id) ?? "COP",
        subtotal: n(q.amount_untaxed), tax: n(q.amount_tax), total: n(q.amount_total), ownerId: refs.get("res.users", m2o(q.user_id)) ?? null,
        paymentTermId: termOf(q.payment_term_id), pricelistId: plOf(q.pricelist_id), createdAt: dt(q.date_order) } }];
    }), { conflict: numberConflict });
    const qIds = open.map((q) => q.id).filter((i) => refs.get("sale.order:quote", i));
    const qLines = await readIds<R>("sale.order.line", "order_id", qIds, [], ["order_id", "product_id", "name", "product_uom_qty", "price_unit", "discount", "tax_ids", "price_subtotal", "display_type", "sequence"]);
    await ensureProducts(qLines.map((l) => m2o(l.product_id)));
    await replaceChildren("sale.order.line:quote", "quoteLine", "quoteId", qIds.map((i) => refs.get("sale.order:quote", i)!), qLines.map((l) => ({ ext: l.id, row: {
      quoteId: refs.get("sale.order:quote", m2o(l.order_id))!, kind: l.display_type === "line_section" ? "SECTION" : l.display_type === "line_note" ? "NOTE" : "PRODUCT", position: n(l.sequence),
      productId: prodOf(l.product_id), description: str(l.name) ?? "-", quantity: n(l.product_uom_qty), unitPrice: n(l.price_unit), discountPct: pct(l.discount), taxRate: rateOf(l.tax_ids), total: n(l.price_subtotal),
    } })));
  }

  // ───────── 11. Compras ─────────
  const POST: R = { draft: "draft", sent: "sent", "to approve": "to_approve", purchase: "purchase", done: "received", cancel: "canceled" };
  const pickTypes = new Map((await readAll<R>("stock.picking.type", [], ["warehouse_id"])).map((t) => [t.id, m2o(t.warehouse_id)]));
  await upsert("purchase.order", "purchaseOrder", pos.flatMap((p) => {
    const supplierId = suppOf(p.partner_id); if (!supplierId) return [];
    const receipt = p.receipt_status === "full" ? "full" : p.receipt_status === "partial" ? "partial" : "none";
    return [{ ext: p.id, row: { organizationId: orgId, number: p.name, supplierId, warehouseId: whOf(pickTypes.get(m2o(p.picking_type_id)!)).id, origin: str(p.origin),
      status: p.state === "purchase" && receipt === "full" ? "received" : POST[p.state] ?? "draft", receiptStatus: receipt, billStatus: p.invoice_status === "invoiced" ? "billed" : "none",
      currency: m2oName(p.currency_id) ?? "COP", subtotal: n(p.amount_untaxed), tax: n(p.amount_tax), total: n(p.amount_total),
      expectedAt: dt(p.date_planned) ?? null, confirmedAt: dt(p.date_approve) ?? null, notes: str(typeof p.note === "string" ? p.note.replace(/<[^>]+>/g, " ") : null), createdAt: dt(p.date_order) } }];
  }), { conflict: numberConflict });
  {
    const orderIds = pos.map((p) => p.id).filter((i) => refs.get("purchase.order", i));
    const polFields = Object.keys(await odoo<R>("purchase.order.line", "fields_get", [], { attributes: ["type"] }));
    const polTax = polFields.includes("tax_ids") ? "tax_ids" : "taxes_id";
    const lines = await readIds<R>("purchase.order.line", "order_id", orderIds, [["display_type", "=", false]], ["order_id", "product_id", "name", "product_qty", "price_unit", polTax, "price_subtotal", "qty_received", "qty_invoiced"]);
    await ensureProducts(lines.map((l) => m2o(l.product_id)));
    await replaceChildren("purchase.order.line", "purchaseOrderLine", "purchaseOrderId", orderIds.map((i) => refs.get("purchase.order", i)!), lines.map((l) => ({ ext: l.id, row: {
      purchaseOrderId: refs.get("purchase.order", m2o(l.order_id))!, productId: prodOf(l.product_id), description: str(l.name) ?? "-",
      quantity: n(l.product_qty), unitPrice: n(l.price_unit), taxRate: rateOf(l[polTax]), total: n(l.price_subtotal), receivedQty: n(l.qty_received), billedQty: n(l.qty_invoiced),
    } })));
  }

  // ───────── 12. Facturas de cliente y de proveedor ─────────
  const byNumber = async (table: "salesOrder" | "purchaseOrder", origins: unknown[]) => {
    const names = uniq(origins.map((o) => str(String(o ?? "").split(",")[0])));
    const found = new Map<string, string>();
    for (const c of chunk(names, 5000)) for (const r of await (prisma as any)[table].findMany({ where: { organizationId: orgId, number: { in: c } }, select: { id: true, number: true } })) found.set(r.number, r.id);
    return (o: unknown) => found.get(str(String(o ?? "").split(",")[0]) ?? "") ?? null;
  };
  const statusOf = (m: R) => (m.state === "cancel" ? "void" : ["paid", "in_payment", "reversed"].includes(m.payment_state) ? "paid" : null);
  const moveNumber = (m: R, prefix: string) => (str(m.name) && m.name !== "/" ? String(m.name).trim() : `${prefix}-${m.id}`);
  const outMoves = moves.filter((m) => m.move_type.startsWith("out") && custOf(m.partner_id));
  const inMoves = moves.filter((m) => m.move_type.startsWith("in") && suppOf(m.partner_id));
  const soByName = await byNumber("salesOrder", outMoves.map((m) => m.invoice_origin));
  const poByName = await byNumber("purchaseOrder", inMoves.map((m) => m.invoice_origin));
  await refs.ensure("account.move:invoice", outMoves.map((m) => m2o(m.reversed_entry_id)));
  // Primero las facturas, luego las notas crédito (que apuntan a la factura original)
  const outSorted = [...outMoves].sort((a, b) => Number(a.move_type === "out_refund") - Number(b.move_type === "out_refund"));
  for (const group of [outSorted.filter((m) => m.move_type !== "out_refund"), outSorted.filter((m) => m.move_type === "out_refund")]) {
    await upsert("account.move:invoice", "invoice", group.map((m) => ({ ext: m.id, row: {
      organizationId: orgId, number: moveNumber(m, "FV"), customerId: custOf(m.partner_id)!, salesOrderId: soByName(m.invoice_origin),
      type: m.move_type === "out_refund" ? "OUT_REFUND" : "OUT_INVOICE", refundOfId: refs.get("account.move:invoice", m2o(m.reversed_entry_id)) ?? null, paymentTermId: termOf(m.invoice_payment_term_id),
      subtotal: n(m.amount_untaxed), tax: n(m.amount_tax), total: n(m.amount_total), balance: n(m.amount_residual),
      issuedAt: dt(m.invoice_date)!, dueDate: dt(m.invoice_date_due) ?? dt(m.invoice_date)!, status: statusOf(m) ?? "issued",
    } })), { conflict: numberConflict });
  }
  await upsert("account.move:bill", "bill", inMoves.map((m) => ({ ext: m.id, row: {
    organizationId: orgId, number: moveNumber(m, "FP"), supplierRef: str(m.ref), supplierId: suppOf(m.partner_id)!, purchaseOrderId: poByName(m.invoice_origin),
    subtotal: n(m.amount_untaxed), tax: n(m.amount_tax), total: n(m.amount_total), balance: n(m.amount_residual),
    issuedAt: dt(m.invoice_date)!, dueDate: dt(m.invoice_date_due) ?? dt(m.invoice_date)!, status: statusOf(m) ?? "posted",
  } })), { conflict: numberConflict });
  {
    const amlFields = Object.keys(await odoo<R>("account.move.line", "fields_get", [], { attributes: ["type"] }));
    const amlLinks = ["sale_line_ids", "purchase_line_id"].filter((f) => amlFields.includes(f));
    const invIds = outMoves.map((m) => m.id).filter((i) => refs.get("account.move:invoice", i));
    const billIds = inMoves.map((m) => m.id).filter((i) => refs.get("account.move:bill", i));
    const amls = await readIds<R>("account.move.line", "move_id", [...invIds, ...billIds], [["display_type", "=", "product"]], ["move_id", "product_id", "name", "quantity", "price_unit", "tax_ids", "price_subtotal", ...amlLinks]);
    await ensureProducts(amls.map((l) => m2o(l.product_id)));
    await refs.ensure("sale.order.line", amls.map((l) => (l.sale_line_ids ?? [])[0]));
    await refs.ensure("purchase.order.line", amls.map((l) => m2o(l.purchase_line_id)));
    const inv = new Set(invIds);
    await replaceChildren("account.move.line", "invoiceLine", "invoiceId", invIds.map((i) => refs.get("account.move:invoice", i)!), amls.filter((l) => inv.has(m2o(l.move_id)!)).map((l) => ({ ext: l.id, row: {
      invoiceId: refs.get("account.move:invoice", m2o(l.move_id))!, productId: prodOf(l.product_id), salesOrderLineId: refs.get("sale.order.line", (l.sale_line_ids ?? [])[0]) ?? null,
      description: str(l.name) ?? "-", quantity: n(l.quantity), unitPrice: n(l.price_unit), taxRate: rateOf(l.tax_ids), subtotal: n(l.price_subtotal),
    } })));
    await replaceChildren("account.move.line:bill", "billLine", "billId", billIds.map((i) => refs.get("account.move:bill", i)!), amls.filter((l) => !inv.has(m2o(l.move_id)!)).map((l) => ({ ext: l.id, row: {
      billId: refs.get("account.move:bill", m2o(l.move_id))!, productId: prodOf(l.product_id), purchaseOrderLineId: refs.get("purchase.order.line", m2o(l.purchase_line_id)) ?? null,
      description: str(l.name) ?? "-", quantity: n(l.quantity), unitPrice: n(l.price_unit), taxRate: rateOf(l.tax_ids), subtotal: n(l.price_subtotal),
    } })));
  }

  // ───────── 13. Pagos (los anulados en Odoo se quitan) ─────────
  {
    const pays = await readAll<R>("account.payment", changed([["date", ">=", since]]), ["name", "payment_type", "journal_id", "partner_id", "amount", "date", "memo", "state", "reconciled_invoice_ids", "reconciled_bill_ids"]);
    const dead = (p: R) => ["draft", "canceled", "cancel", "rejected"].includes(p.state);
    await refs.ensure("account.payment", pays.map((p) => p.id));
    const gone = uniq(pays.filter(dead).map((p) => refs.get("account.payment", p.id)));
    if (gone.length) { await prisma.payment.deleteMany({ where: { organizationId: orgId, id: { in: gone } } }); await refs.forget("account.payment", gone); stat("payment").deleted = gone.length; }
    const live = pays.filter((p) => !dead(p) && refs.get("account.journal", m2o(p.journal_id)));
    await refs.ensure("account.move:invoice", live.map((p) => (p.reconciled_invoice_ids ?? [])[0]));
    await refs.ensure("account.move:bill", live.map((p) => (p.reconciled_bill_ids ?? [])[0]));
    const rows = live.map((p) => ({ ext: p.id, row: {
      organizationId: orgId, number: str(p.name) && p.name !== "/" ? String(p.name).trim() : `PAG-${p.id}`, direction: p.payment_type === "outbound" ? "OUTBOUND" : "INBOUND",
      journalId: refs.get("account.journal", m2o(p.journal_id))!, invoiceId: refs.get("account.move:invoice", (p.reconciled_invoice_ids ?? [])[0]) ?? null,
      billId: refs.get("account.move:bill", (p.reconciled_bill_ids ?? [])[0]) ?? null, partnerName: m2oName(p.partner_id) ?? "-", amount: n(p.amount), date: dt(p.date)!, reference: str(p.memo),
    } }));
    await upsert("account.payment", "payment", rows, { conflict: numberConflict });
    // Fecha de pago de las facturas pagadas = último pago conciliado
    for (const { row } of rows) {
      if (row.invoiceId) await prisma.invoice.updateMany({ where: { id: row.invoiceId, status: "paid" }, data: { paidAt: row.date } });
      if (row.billId) await prisma.bill.updateMany({ where: { id: row.billId, status: "paid" }, data: { paidAt: row.date } });
    }
  }

  // ───────── 14. Órdenes de producción y sus componentes ─────────
  {
    const moFields = ["name", "product_id", "bom_id", "product_qty", "qty_produced", "state", "picking_type_id", "location_src_id", "location_dest_id", "origin", "date_start", "date_finished"];
    const mos = await readAll<R>("mrp.production", changed([["date_start", ">=", since]]), moFields);
    if (cursor) {
      const have = new Set(mos.map((m) => m.id));
      const via = uniq((await readAll<R>("stock.move", [["write_date", ">", cursor], ["raw_material_production_id", "!=", false]], ["raw_material_production_id"])).map((r) => m2o(r.raw_material_production_id))).filter((i) => !have.has(i));
      mos.push(...(await readIds<R>("mrp.production", "id", via, [["date_start", ">=", since]], moFields)));
    }
    const MOST: R = { draft: "draft", confirmed: "confirmed", progress: "in_progress", to_close: "in_progress", done: "done", cancel: "canceled" };
    await ensureProducts(mos.map((m) => m2o(m.product_id)));
    await refs.ensure("mrp.bom", mos.map((m) => m2o(m.bom_id)));
    await upsert("mrp.production", "productionOrder", mos.flatMap((m) => {
      const productId = prodOf(m.product_id); if (!productId) return [];
      const wh = whOf(pickTypes.get(m2o(m.picking_type_id)!));
      return [{ ext: m.id, row: { organizationId: orgId, number: str(m.name) ?? `OP-${m.id}`, productId, bomId: refs.get("mrp.bom", m2o(m.bom_id)) ?? null,
        quantity: n(m.product_qty), producedQty: n(m.qty_produced), status: MOST[m.state] ?? "draft", warehouseId: wh.id,
        srcLocationId: locOf(m.location_src_id) ?? wh.stock, destLocationId: locOf(m.location_dest_id) ?? wh.stock, origin: str(m.origin),
        scheduledAt: dt(m.date_start)!, startedAt: m.state === "draft" ? null : (dt(m.date_start) ?? null), doneAt: m.state === "done" ? (dt(m.date_finished) ?? null) : null, createdAt: dt(m.date_start) } }];
    }), { conflict: numberConflict });
    const moIds = mos.map((m) => m.id).filter((i) => refs.get("mrp.production", i));
    const raw = await readIds<R>("stock.move", "raw_material_production_id", moIds, [], ["raw_material_production_id", "product_id", "product_uom_qty", "quantity", "state"]);
    await ensureProducts(raw.map((r) => m2o(r.product_id)));
    await replaceChildren("stock.move:component", "productionComponent", "productionId", moIds.map((i) => refs.get("mrp.production", i)!), raw.filter((r) => prodOf(r.product_id)).map((r) => ({ ext: r.id, row: {
      productionId: refs.get("mrp.production", m2o(r.raw_material_production_id))!, productId: prodOf(r.product_id)!,
      required: n(r.product_uom_qty), consumed: r.state === "done" ? n(r.quantity) : 0,
    } })));
  }

  // ───────── 15. Despachos, recepciones y traslados (stock.picking) ─────────
  const ptypes = await readAll<R>("stock.picking.type", [], ["code", "warehouse_id", "sequence_code", "name", "default_location_src_id", "default_location_dest_id"]);
  {
    const KIND: R = { incoming: "RECEIPT", outgoing: "DELIVERY", internal: "INTERNAL", mrp_operation: "MANUFACTURING" };
    await refs.ensure("stock.picking.type", ptypes.map((t) => t.id));
    const claimed = new Set((await prisma.externalRef.findMany({ where: { organizationId: orgId, system: SYSTEM, model: "stock.picking.type" }, select: { localId: true } })).map((r) => r.localId));
    for (const t of ptypes) {
      if (refs.get("stock.picking.type", t.id)) continue;
      const kind = KIND[t.code] ?? "INTERNAL", wh = whOf(m2o(t.warehouse_id));
      // La primera de cada tipo usa la operación que Workezt creó con la bodega; las demás se crean con su nombre de Odoo
      const free = (await prisma.operationType.findMany({ where: { organizationId: orgId, warehouseId: wh.id, kind } })).find((o) => !claimed.has(o.id));
      const op = free ?? await prisma.operationType.create({ data: { organizationId: orgId, warehouseId: wh.id, kind, name: String(t.name), prefix: `${localWhs.find((w) => w.id === wh.id)?.code ?? "WH"}/${str(t.sequence_code) ?? kind.slice(0, 3)}`,
        defaultSrcId: anyLoc(t.default_location_src_id) ?? null, defaultDestId: anyLoc(t.default_location_dest_id) ?? null } });
      claimed.add(op.id);
      await refs.link("stock.picking.type", t.id, op.id);
    }
  }
  const pickFields = ["name", "picking_type_id", "location_id", "location_dest_id", "state", "origin", "partner_id", "scheduled_date", "date_done", "sale_id", "purchase_id", "create_date"];
  const allPicks = await readAll<R>("stock.picking", changed(["|", ["scheduled_date", ">=", since], ["state", "not in", ["done", "cancel"]]]), pickFields);
  if (cursor) {
    const have = new Set(allPicks.map((p) => p.id));
    const via = uniq((await readAll<R>("stock.move", [["write_date", ">", cursor], ["picking_id", "!=", false]], ["picking_id"])).map((m) => m2o(m.picking_id))).filter((i) => !have.has(i));
    allPicks.push(...(await readIds<R>("stock.picking", "id", via, [], pickFields)));
  }
  const PST: R = { draft: "draft", waiting: "waiting", confirmed: "waiting", assigned: "ready", done: "done", cancel: "canceled" };
  // Por bloques: con el historial completo son decenas de miles de despachos y cientos de miles de líneas
  for (const picks of chunk(allPicks, 1000)) {
    await refs.ensure("sale.order", picks.map((p) => m2o(p.sale_id)));
    await refs.ensure("purchase.order", picks.map((p) => m2o(p.purchase_id)));
    await upsert("stock.picking", "transfer", picks.flatMap((p) => {
      const operationTypeId = refs.get("stock.picking.type", m2o(p.picking_type_id));
      const srcLocationId = anyLoc(p.location_id), destLocationId = anyLoc(p.location_dest_id);
      if (!operationTypeId || !srcLocationId || !destLocationId) return [];
      const so = refs.get("sale.order", m2o(p.sale_id)), po = refs.get("purchase.order", m2o(p.purchase_id));
      return [{ ext: p.id, row: { organizationId: orgId, number: str(p.name) ?? `TR-${p.id}`, operationTypeId, srcLocationId, destLocationId, status: PST[p.state] ?? "draft",
        origin: str(p.origin), sourceType: so ? "sales_order" : po ? "purchase_order" : null, sourceId: so ?? po ?? null, partnerName: m2oName(p.partner_id) ?? null,
        scheduledAt: dt(p.scheduled_date) ?? dt(p.create_date) ?? new Date(), doneAt: p.state === "done" ? (dt(p.date_done) ?? null) : null, createdAt: dt(p.create_date) } }];
    }), { conflict: numberConflict });
    const pickIds = picks.map((p) => p.id).filter((i) => refs.get("stock.picking", i));
    const moves = await readIds<R>("stock.move", "picking_id", pickIds, [], ["picking_id", "product_id", "description_picking", "product_uom_qty", "quantity", "state", "sale_line_id", "purchase_line_id"]);
    await ensureProducts(moves.map((m) => m2o(m.product_id)));
    await refs.ensure("sale.order.line", moves.map((m) => m2o(m.sale_line_id)));
    await refs.ensure("purchase.order.line", moves.map((m) => m2o(m.purchase_line_id)));
    // Lotes movidos por cada línea (de las líneas de movimiento hechas)
    const mls = await readIds<R>("stock.move.line", "picking_id", pickIds, [["lot_id", "!=", false]], ["move_id", "lot_id", "quantity", "state"]);
    await refs.ensure("stock.lot", mls.map((l) => m2o(l.lot_id)));
    const lotsByMove = new Map<number, { lotId: string; name: string; qty: number }[]>();
    for (const l of mls) {
      const lotId = refs.get("stock.lot", m2o(l.lot_id)); if (!lotId) continue;
      const k = m2o(l.move_id)!; lotsByMove.set(k, [...(lotsByMove.get(k) ?? []), { lotId, name: m2oName(l.lot_id) ?? "", qty: n(l.quantity) }]);
    }
    await replaceChildren("stock.move:transfer", "transferLine", "transferId", pickIds.map((i) => refs.get("stock.picking", i)!), moves.filter((m) => prodOf(m.product_id)).map((m) => ({ ext: m.id, row: {
      transferId: refs.get("stock.picking", m2o(m.picking_id))!, productId: prodOf(m.product_id)!, description: str(m.description_picking) ?? m2oName(m.product_id) ?? null,
      quantity: n(m.product_uom_qty), doneQty: m.state === "done" ? n(m.quantity) : 0,
      sourceLineId: refs.get("sale.order.line", m2o(m.sale_line_id)) ?? refs.get("purchase.order.line", m2o(m.purchase_line_id)) ?? null, lots: lotsByMove.get(m.id) ?? [],
    } })));
  }

  // ───────── 16. Kardex: cada movimiento de inventario hecho (stock.move.line) ─────────
  {
    const mlFields = ["picking_id", "product_id", "quantity", "lot_id", "location_id", "location_dest_id", "date", "reference"];
    const typeOf = (l: R) => {
      const a = usage.get(m2o(l.location_id)!), b = usage.get(m2o(l.location_dest_id)!);
      if (a === "inventory" || b === "inventory") return "ADJUST";
      if (a === "production" && b === "internal") return "PRODUCE";
      if (a === "internal" && b === "production") return "CONSUME";
      if (a === "internal" && b === "internal") return "INTERNAL";
      if (b === "internal") return "IN";
      if (a === "internal") return "OUT";
      return "INTERNAL";
    };
    const mlDomain = cursor ? [["write_date", ">", cursor], ["state", "=", "done"]] : [["state", "=", "done"], ["date", ">=", since]];
    for (let offset = 0; ; offset += 5000) {
      const done = await odoo<R[]>("stock.move.line", "search_read", [mlDomain], { fields: mlFields, offset, limit: 5000, order: "id", context: { active_test: false } });
      await ensureProducts(done.map((l) => m2o(l.product_id)));
      await refs.ensure("stock.picking", done.map((l) => m2o(l.picking_id)));
      await refs.ensure("stock.lot", done.map((l) => m2o(l.lot_id)));
      await upsert("stock.move.line", "stockMovement", done.flatMap((l) => {
        const productId = prodOf(l.product_id); if (!productId) return [];
        return [{ ext: l.id, row: { organizationId: orgId, productId, type: typeOf(l), quantity: n(l.quantity), fromLocationId: anyLoc(l.location_id) ?? null, toLocationId: anyLoc(l.location_dest_id) ?? null,
          transferId: refs.get("stock.picking", m2o(l.picking_id)) ?? null, reference: str(l.reference), lotId: refs.get("stock.lot", m2o(l.lot_id)) ?? null, createdAt: dt(l.date) ?? new Date() } }];
      }));
      if (done.length < 5000) break;
    }
  }

  // ───────── 17. Contabilidad: plan de cuentas y asientos publicados ─────────
  {
    const TYPE = (t: string) => (t.startsWith("asset") || t === "off_balance" ? "ASSET" : t.startsWith("liability") ? "LIABILITY" : t.startsWith("equity") ? "EQUITY" : t.startsWith("income") ? "INCOME" : "EXPENSE");
    const accounts = await readAll<R>("account.account", [], ["code", "name", "account_type", "reconcile", "active"]);
    await upsert("account.account", "account", accounts.filter((a) => str(a.code)).map((a) => ({ ext: a.id, row: {
      organizationId: orgId, code: String(a.code).trim(), name: str(a.name) ?? String(a.code), type: TYPE(String(a.account_type ?? "")), reconcile: !!a.reconcile, active: a.active !== false,
    } })), { adopt: async (r) => (await prisma.account.findFirst({ where: { organizationId: orgId, code: r.code } }))?.id });
    const entries = await readAll<R>("account.move", changed([["date", ">=", since]]), ["name", "date", "journal_id", "ref", "state", "move_type"]);
    await refs.ensure("account.move:entry", entries.map((e) => e.id));
    // Periodo cerrado en Workezt: ni se borran ni se crean ni se cambian asientos con fecha hasta el bloqueo
    const lockDate = (await prisma.accountingConfig.findUnique({ where: { organizationId: orgId }, select: { lockDate: true } }))?.lockDate ?? null;
    const isLocked = (d: Date | null | undefined) => !!lockDate && !!d && d.getTime() <= lockDate.getTime();
    const issues: string[] = [];
    const note = (msg: string) => { if (issues.length < 20) issues.push(msg); };
    const goneIds = uniq(entries.filter((e) => e.state !== "posted").map((e) => refs.get("account.move:entry", e.id)));
    const goneRows = goneIds.length ? await prisma.journalEntry.findMany({ where: { organizationId: orgId, id: { in: goneIds } }, select: { id: true, number: true, date: true } }) : [];
    const lockedGone = goneRows.filter((r) => isLocked(r.date));
    for (const r of lockedGone) note(`Asiento ${r.number}: se anuló en Odoo pero es de un periodo cerrado en Workezt; no se borró`);
    const gone = goneRows.filter((r) => !isLocked(r.date)).map((r) => r.id);
    if (gone.length) { await prisma.journalEntry.deleteMany({ where: { organizationId: orgId, id: { in: gone } } }); await refs.forget("account.move:entry", gone); stat("journalEntry").deleted = gone.length; }
    // Un asiento cuya fecha (en Odoo o la que ya tenía en Workezt) cae en el periodo cerrado no se toca
    const existingDates = new Map((await prisma.journalEntry.findMany({
      where: { organizationId: orgId, id: { in: uniq(entries.map((e) => refs.get("account.move:entry", e.id))) } }, select: { id: true, date: true },
    })).map((r) => [r.id, r.date]));
    const lockedPosted = entries.filter((e) => e.state === "posted" && (isLocked(dt(e.date)) || isLocked(existingDates.get(refs.get("account.move:entry", e.id) ?? ""))));
    for (const e of lockedPosted.slice(0, 5)) note(`Asiento ${str(e.name) ?? e.id} de Odoo con fecha en periodo cerrado: no se importó ni se cambió`);
    if (lockedPosted.length > 5) note(`… y ${lockedPosted.length - 5} asiento(s) más de periodo cerrado`);
    const lockedIds = new Set(lockedPosted.map((e) => e.id));
    let posted = entries.filter((e) => e.state === "posted" && !lockedIds.has(e.id));
    await refs.ensure("account.move:invoice", posted.map((e) => e.id));
    await refs.ensure("account.move:bill", posted.map((e) => e.id));
    let lines = await readIds<R>("account.move.line", "move_id", posted.map((e) => e.id), [["account_id", "!=", false]], ["move_id", "account_id", "partner_id", "name", "debit", "credit"]);
    await refs.ensure("account.account", lines.map((l) => m2o(l.account_id)));
    // Líneas con cuentas que no se pudieron traer: si al quitarlas el asiento ya no cuadra, no se escribe descuadrado
    const sums = new Map<number, { d: number; c: number; dropped: number }>();
    for (const l of lines) {
      const k = m2o(l.move_id)!;
      const t = sums.get(k) ?? { d: 0, c: 0, dropped: 0 };
      if (refs.get("account.account", m2o(l.account_id))) { t.d += n(l.debit); t.c += n(l.credit); } else t.dropped++;
      sums.set(k, t);
    }
    const unbalanced = new Set([...sums].filter(([, t]) => t.dropped > 0 && Math.abs(Math.round(t.d * 100) - Math.round(t.c * 100)) > 0).map(([k]) => k));
    if (unbalanced.size) {
      const names = posted.filter((e) => unbalanced.has(e.id)).map((e) => str(e.name) ?? String(e.id));
      note(`${unbalanced.size} asiento(s) de Odoo no se importaron porque usan cuentas que no se pudieron traer y quedarían descuadrados: ${names.slice(0, 5).join(", ")}${names.length > 5 ? "…" : ""}`);
      posted = posted.filter((e) => !unbalanced.has(e.id));
      lines = lines.filter((l) => !unbalanced.has(m2o(l.move_id)!));
    }
    const skipped = lockedGone.length + lockedPosted.length + unbalanced.size;
    if (skipped) stat("journalEntry").skipped = skipped;
    if (issues.length) stat("journalEntry").issues = issues;
    const totals = new Map<number, number>();
    for (const l of lines) if (refs.get("account.account", m2o(l.account_id))) totals.set(m2o(l.move_id)!, (totals.get(m2o(l.move_id)!) ?? 0) + n(l.debit));
    await upsert("account.move:entry", "journalEntry", posted.map((e) => {
      const inv = refs.get("account.move:invoice", e.id), bill = refs.get("account.move:bill", e.id);
      return { ext: e.id, row: { organizationId: orgId, number: str(e.name) && e.name !== "/" ? String(e.name) : `ODOO-${e.id}`, date: dt(e.date)!, journalId: refs.get("account.journal", m2o(e.journal_id)) ?? null,
        reference: str(e.ref) ?? "", memo: "", sourceType: inv ? "invoice" : bill ? "bill" : "odoo", sourceId: inv ?? bill ?? String(e.id), status: "posted", total: Math.round((totals.get(e.id) ?? 0) * 100) / 100 } };
      // El estado solo se pone al crear: un asiento que se reversó en Workezt no vuelve a quedar vigente (habría doble efecto)
    }), { conflict: numberConflict, createOnly: ["status"] });
    const entryIds = posted.map((e) => e.id).filter((i) => refs.get("account.move:entry", i));
    await replaceChildren("account.move.line:entry", "journalEntryLine", "entryId", entryIds.map((i) => refs.get("account.move:entry", i)!), lines.filter((l) => refs.get("account.move:entry", m2o(l.move_id)) && refs.get("account.account", m2o(l.account_id))).map((l) => ({ ext: l.id, row: {
      entryId: refs.get("account.move:entry", m2o(l.move_id))!, accountId: refs.get("account.account", m2o(l.account_id))!, partnerName: m2oName(l.partner_id) ?? "", description: str(l.name) ?? "", debit: n(l.debit), credit: n(l.credit),
    } })));
  }

  // ───────── 18. CRM: oportunidades y prospectos ─────────
  {
    const leads = await readAll<R>("crm.lead", changed(), ["name", "partner_id", "expected_revenue", "probability", "stage_id", "type", "user_id", "date_deadline", "active", "contact_name", "partner_name", "email_from", "phone", "description", "priority", "won_status", "lost_reason_id", "date_closed", "create_date"]);
    await loadPartners(uniq(leads.map((l) => m2o(l.partner_id))));
    await loadPartners(uniq(leads.map((l) => commercial(m2o(l.partner_id)))));
    await refs.ensure("res.partner:customer", leads.map((l) => commercial(m2o(l.partner_id))));
    await refs.ensure("res.users", leads.map((l) => m2o(l.user_id)));
    await upsert("crm.lead", "opportunity", leads.map((l) => {
      const won = l.won_status === "won" || /ganad|won/i.test(m2oName(l.stage_id) ?? ""), lost = l.won_status === "lost" || (!l.active && !won);
      return { ext: l.id, row: { organizationId: orgId, customerId: custOf(l.partner_id) ?? null, title: str(l.name) ?? "Oportunidad", amount: n(l.expected_revenue),
        status: won ? "won" : lost ? "lost" : "new", kind: l.type === "lead" ? "LEAD" : "OPPORTUNITY", probability: Math.round(n(l.probability)), priority: Number(l.priority) || 0,
        ownerId: refs.get("res.users", m2o(l.user_id)) ?? null, expectedClose: dt(l.date_deadline) ?? null, contactName: str(l.contact_name) ?? "", companyName: str(l.partner_name) ?? "",
        email: str(l.email_from) ?? "", phone: str(l.phone) ?? "", description: str(typeof l.description === "string" ? l.description.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ") : null) ?? "",
        lostReason: lost ? (m2oName(l.lost_reason_id) ?? "") : "", wonAt: won ? (dt(l.date_closed) ?? null) : null, lostAt: lost ? (dt(l.date_closed) ?? null) : null, createdAt: dt(l.create_date) } };
    }));
  }

  // ───────── 19. Colaboradores (fichas de talento humano; no dan acceso ni ocupan cupo) ─────────
  {
    const emps = await readAll<R>("hr.employee", changed(), ["name", "work_email", "job_title", "mobile_phone", "work_phone", "identification_id", "active", "birthday", "private_email", "private_phone", "emergency_contact", "emergency_phone"]);
    await upsert("hr.employee", "employee", emps.map((e) => ({ ext: e.id, row: {
      organizationId: orgId, name: str(e.name) ?? "Colaborador", email: str(e.work_email), position: str(e.job_title), phone: str(e.mobile_phone) ?? str(e.work_phone), documentNumber: str(e.identification_id),
      status: e.active === false ? "TERMINATED" : "ACTIVE", birthDate: dt(e.birthday) ?? null, privateEmail: str(e.private_email), privatePhone: str(e.private_phone),
      emergencyContact: str(e.emergency_contact), emergencyPhone: str(e.emergency_phone),
    } })));
  }

  // ───────── 20. Fotos de productos (sin pisar una foto que hayan subido en Workezt) ─────────
  {
    const sniff = (b: Buffer) => (b[0] === 0x89 ? "image/png" : b[0] === 0xff ? "image/jpeg" : b.slice(0, 4).toString() === "RIFF" ? "image/webp" : b.slice(0, 3).toString() === "GIF" ? "image/gif" : b.slice(0, 5).toString().startsWith("<") ? "image/svg+xml" : "image/png");
    const tmpls = await readAll<R>("product.template", changed([["image_1920", "!=", false]]), ["id"]);
    await refs.ensure("product.template:image", tmpls.map((t) => t.id));
    for (const c of chunk(tmpls.map((t) => t.id), 50)) {
      const imgs = await readAll<R>("product.template", [["id", "in", c]], ["image_512", "name"], { pageSize: 50 });
      await prodOfTemplate(c);
      const variants = await readIds<R>("product.product", "product_tmpl_id", c, [], ["product_tmpl_id"]);
      await refs.ensure("product.product", variants.map((v) => v.id));
      for (const t of imgs) {
        if (typeof t.image_512 !== "string") continue;
        const data = Buffer.from(t.image_512, "base64");
        const productIds = uniq(variants.filter((v) => m2o(v.product_tmpl_id) === t.id).map((v) => refs.get("product.product", v.id)));
        if (!productIds.length) continue;
        let fileId = refs.get("product.template:image", t.id);
        if (fileId && !(await prisma.fileObject.findUnique({ where: { id: fileId }, select: { id: true } }))) { await refs.forget("product.template:image", [fileId]); fileId = undefined; }
        if (fileId) await prisma.fileObject.update({ where: { id: fileId }, data: { data, size: data.length, mimeType: sniff(data) } });
        else {
          fileId = newId();
          await prisma.fileObject.create({ data: { id: fileId, organizationId: orgId, name: `${String(t.name).slice(0, 180)}.${sniff(data).split("/")[1].replace("svg+xml", "svg")}`, mimeType: sniff(data), size: data.length, storageKey: `db:${fileId}`, entityType: "product_image", entityId: productIds[0], data } });
          await refs.link("product.template:image", t.id, fileId);
        }
        const r = await prisma.product.updateMany({ where: { organizationId: orgId, id: { in: productIds }, OR: [{ imageFileId: null }, { imageFileId: fileId }] }, data: { imageFileId: fileId } });
        stat("productImage").updated += r.count;
      }
    }
  }

  // ───────── 21. Adjuntos de documentos (como el chatter de Odoo) ─────────
  {
    const ENTITY: Record<string, [string, string[]]> = {
      "sale.order": ["sales_order", ["sale.order"]], "purchase.order": ["purchase_order", ["purchase.order"]], "stock.picking": ["transfer", ["stock.picking"]],
      "account.move": ["invoice", ["account.move:invoice"]], "res.partner": ["customer", ["res.partner:customer"]], "product.template": ["product", []],
      "crm.lead": ["opportunity", ["crm.lead"]], "mrp.production": ["production", ["mrp.production"]],
    };
    const atts = await readAll<R>("ir.attachment", changed([["res_model", "in", Object.keys(ENTITY)], ["res_field", "=", false], ["type", "=", "binary"], ["file_size", "<=", 8 * 1024 * 1024]]), ["res_model", "res_id", "name", "mimetype", "file_size"]);
    await refs.ensure("ir.attachment", atts.map((a) => a.id));
    const todo = atts.filter((a) => !refs.get("ir.attachment", a.id));
    for (const [model, [, refModels]] of Object.entries(ENTITY)) for (const rm of refModels) await refs.ensure(rm, todo.filter((a) => a.res_model === model).map((a) => a.res_id));
    await refs.ensure("account.move:bill", todo.filter((a) => a.res_model === "account.move").map((a) => a.res_id));
    await refs.ensure("res.partner:supplier", todo.filter((a) => a.res_model === "res.partner").map((a) => a.res_id));
    await prodOfTemplate(todo.filter((a) => a.res_model === "product.template").map((a) => a.res_id));
    const target = (a: R): [string, string] | null => {
      const [entity, refModels] = ENTITY[a.res_model];
      if (a.res_model === "product.template") { const p = prodOfTmpl([a.res_id]); return p ? [entity, p] : null; }
      for (const rm of refModels) { const id = refs.get(rm, a.res_id); if (id) return [entity, id]; }
      if (a.res_model === "account.move") { const b = refs.get("account.move:bill", a.res_id); if (b) return ["bill", b]; }
      if (a.res_model === "res.partner") { const s = refs.get("res.partner:supplier", a.res_id); if (s) return ["supplier", s]; }
      return null;
    };
    for (const c of chunk(todo.filter(target), 10)) {
      for (const a of await readAll<R>("ir.attachment", [["id", "in", c.map((x) => x.id)]], ["datas", "name", "mimetype", "res_model", "res_id"], { pageSize: 10 })) {
        const t = target(a); if (!t || typeof a.datas !== "string") continue;
        const data = Buffer.from(a.datas, "base64"), id = newId();
        await prisma.fileObject.create({ data: { id, organizationId: orgId, name: String(a.name).slice(0, 200), mimeType: str(a.mimetype) ?? "application/octet-stream", size: data.length, storageKey: `db:${id}`, entityType: `att:${t[0]}`, entityId: t[1], data } });
        await refs.link("ir.attachment", a.id, id);
        stat("attachment").created++;
      }
    }
  }

  log("listo", JSON.stringify(stats));
  return stats;
}
