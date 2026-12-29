import type { ExecContext, OrgContext } from "@/lib/core/context";
import { json, nextNumber } from "@/lib/core/db";
import { emitEvent } from "@/lib/core/events";
import { checkFieldReferences, getFieldDefs, relationTarget, validateCustomFields } from "@/lib/core/custom-fields";
import { getWorkflow, initialState } from "@/lib/core/workflow";
import { audit } from "@/lib/core/notify";
import { ValidationError } from "./crm";
import { chainOf, checkChainRefs, checkSameOrder, relationNames, SEARCHED_TARGETS } from "./custom-chain";

/**
 * Objetos personalizados (Studio): cada organización crea sus propias entidades
 * — p. ej. "Visita técnica", "Requisición de mantenimiento" — con campos, líneas,
 * workflow, permisos, reglas y automatizaciones, sin escribir código.
 * entityType = "x:<clave>"  ·  campos de línea = "x:<clave>:line"
 */
export const CUSTOM_ICONS = ["wrench", "clipboard", "truck", "calendar", "flask", "people", "tasks", "approvals", "quality", "inventory", "purchasing", "studio"];
const COLORS = ["slate", "blue", "indigo", "amber", "violet", "emerald"];

const RESERVED_PREFIXES = new Set(["TK", "FP", "RUT", "OC", "REC", "DES", "FV", "PAG", "POS", "AS", "INC", "MT", "RQ", "OP", "TUR", "PV", "NC", "COT"]);

export const entityType = (key: string) => `x:${key}`;
export const lineType = (key: string) => `x:${key}:line`;

export async function createCustomEntity(ctx: ExecContext, d: {
  key: string; label: string; labelPlural: string; icon?: string; prefix?: string; hasLines?: boolean; states?: string[];
}) {
  const key = (d.key.trim() || d.label).normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 40);
  if (!key || !d.label.trim() || !d.labelPlural.trim()) throw new ValidationError({ label: "El nombre y el plural son obligatorios" });
  if (await ctx.db.customEntity.findFirst({ where: { key } })) throw new ValidationError({ key: `Ya existe un objeto llamado así (${key})` });
  const base = (d.prefix?.trim() || key.replace(/_/g, "").slice(0, 3)).toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 5) || "OBJ";
  // El consecutivo se lleva por prefijo: compartirlo con facturas u otros documentos les dejaría saltos
  const taken = async (p: string) => RESERVED_PREFIXES.has(p) || Boolean(await ctx.db.customEntity.findFirst({ where: { prefix: p } })) || Boolean(await ctx.db.sequence.findFirst({ where: { key: p } }));
  let prefix = base;
  if (d.prefix?.trim() && (await taken(base))) throw new ValidationError({ prefix: `El prefijo ${base} ya se usa en otros documentos: elige otro` });
  for (let n = 2; await taken(prefix); n++) prefix = `${base}${n}`;
  const ent = await ctx.db.customEntity.create({
    data: { organizationId: ctx.orgId, key, label: d.label.trim(), labelPlural: d.labelPlural.trim(), icon: CUSTOM_ICONS.includes(d.icon ?? "") ? d.icon! : "studio", prefix, hasLines: !!d.hasLines },
  });

  // Workflow lineal configurable: estados en orden + cancelación
  const names = (d.states?.length ? d.states : ["Borrador", "En proceso", "Completado"]).map((s) => s.trim()).filter(Boolean);
  const states = names.map((label, i) => ({ key: i === 0 ? "draft" : `s${i}`, label, color: COLORS[i % COLORS.length], isInitial: i === 0, isFinal: i === names.length - 1, position: i }));
  states.push({ key: "canceled", label: "Cancelado", color: "rose", isInitial: false, isFinal: true, position: states.length });
  const perm = `custom.${key}.write`;
  await ctx.db.workflow.create({
    data: {
      organizationId: ctx.orgId, entityType: entityType(key), key: `x_${key}_default`, name: `Flujo · ${ent.label}`, isDefault: true,
      states: { create: states },
      transitions: {
        create: [
          ...states.slice(0, names.length - 1).map((s, i) => ({ fromKey: s.key, toKey: states[i + 1].key, label: states[i + 1].label, permission: perm, actions: json([]), position: i })),
          ...states.slice(0, names.length - 1).map((s, i) => ({ fromKey: s.key, toKey: "canceled", label: "Cancelar", permission: perm, actions: json([]), position: 100 + i })),
        ],
      },
    },
  });
  await audit(ctx, "CustomEntityCreated", "custom_entity", ent.id, { key });
  return ent;
}

export async function getCustomEntity(ctx: ExecContext, key: string) {
  return ctx.db.customEntity.findFirst({ where: { key, active: true } });
}

export async function updateCustomEntity(ctx: ExecContext, id: string, d: { label: string; labelPlural: string; icon: string; titleField: string; active: boolean }) {
  const ent = await ctx.db.customEntity.findUniqueOrThrow({ where: { id } });
  if (!d.label.trim() || !d.labelPlural.trim()) throw new ValidationError({ label: "El nombre y el plural son obligatorios" });
  if (d.titleField && !(await getFieldDefs(ctx.db, entityType(ent.key))).some((f) => f.key === d.titleField)) throw new ValidationError({ titleField: "Ese campo no existe" });
  await ctx.db.customEntity.update({ where: { id }, data: { label: d.label.trim(), labelPlural: d.labelPlural.trim(), icon: CUSTOM_ICONS.includes(d.icon) ? d.icon : ent.icon, titleField: d.titleField || null, active: d.active } });
  await audit(ctx, "CustomEntityUpdated", "custom_entity", id, { key: ent.key, active: d.active });
}

/** Valida datos y líneas con los campos vigentes. */
async function cleanRecord(ctx: ExecContext, key: string, values: Record<string, unknown>, lines: Record<string, unknown>[], kept?: ReadonlySet<unknown>) {
  const ent = await getCustomEntity(ctx, key);
  if (!ent) throw new ValidationError({ entity: "Objeto no encontrado" });
  const defs = await getFieldDefs(ctx.db, entityType(key));
  const cf = validateCustomFields(defs, values);
  if (!cf.ok) throw new ValidationError(cf.errors);
  // Un usuario o un cliente de otra empresa no se puede enlazar
  const refs = { ...(await checkChainRefs(ctx, defs, cf.values, kept)), ...(await checkFieldReferences(ctx.db, defs, cf.values, kept)) };
  if (Object.keys(refs).length) throw new ValidationError(refs);
  await checkSameOrder(ctx, chainOf(ent, defs), cf.values);
  const lineDefs = ent.hasLines ? await getFieldDefs(ctx.db, lineType(key)) : [];
  const cleanLines: object[] = [];
  for (const [i, l] of lines.entries()) {
    const r = validateCustomFields(lineDefs, l && typeof l === "object" ? l : {});
    const bad = r.ok ? { ...(await checkChainRefs(ctx, lineDefs, r.values, kept)), ...(await checkFieldReferences(ctx.db, lineDefs, r.values, kept)) } : r.errors;
    if (Object.keys(bad).length) throw new ValidationError(Object.fromEntries(Object.entries(bad).map(([k, v]) => [`línea ${i + 1} · ${k}`, v])));
    if (Object.keys(r.values).length) cleanLines.push(r.values);
  }
  return { ent, values: cf.values, lines: cleanLines };
}

/** Un registro en un estado final queda como constancia: no se edita. */
export async function isFinalState(ctx: ExecContext, key: string, status: string) {
  return Boolean((await getWorkflow(ctx.db, entityType(key)))?.states.find((x) => x.key === status)?.isFinal);
}

/** Usuarios, pedidos, órdenes y lotes ya guardados en el registro y en sus líneas. */
async function savedRefs(ctx: ExecContext, key: string, rows: unknown[]) {
  const defs = [...(await getFieldDefs(ctx.db, entityType(key))), ...(await getFieldDefs(ctx.db, lineType(key)))].filter((d) => d.type === "user" || ["user", ...SEARCHED_TARGETS].includes(relationTarget(d) ?? ""));
  return new Set(rows.flatMap((row) => defs.map((d) => (row as Record<string, unknown> | null)?.[d.key])).filter(Boolean));
}

export async function updateRecord(ctx: ExecContext, key: string, id: string, input: Record<string, unknown>, lines: Record<string, unknown>[] = []) {
  const rec = await ctx.db.customRecord.findFirst({ where: { id, entityKey: key }, include: { lines: { select: { data: true } } } });
  if (!rec) throw new ValidationError({ entity: "Registro no encontrado" });
  if (await isFinalState(ctx, key, rec.status)) throw new ValidationError({ status: "El registro ya está cerrado y no se puede editar" });
  // Editar no obliga a cambiar a quien ya estaba asignado, aunque se haya retirado
  const kept = await savedRefs(ctx, key, [rec.data, ...rec.lines.map((l) => l.data)]);
  const clean = await cleanRecord(ctx, key, input, lines, kept);
  // Los campos desactivados no aparecen en el formulario, pero su valor se conserva
  const active = new Set((await getFieldDefs(ctx.db, entityType(key))).map((f) => f.key));
  const hidden = Object.fromEntries(Object.entries(rec.data as Record<string, unknown>).filter(([k]) => !active.has(k)));
  await ctx.db.customRecord.update({
    where: { id },
    data: { data: { ...hidden, ...clean.values } as object, ...(clean.ent.hasLines ? { lines: { deleteMany: {}, create: clean.lines.map((data, position) => ({ data, position })) } } : {}) },
  });
  await audit(ctx, "CustomRecordUpdated", entityType(key), id, { number: rec.number });
}

export async function createRecord(ctx: ExecContext, key: string, input: Record<string, unknown>, rows: Record<string, unknown>[] = []) {
  const { ent, values, lines } = await cleanRecord(ctx, key, input, rows);
  const wf = await getWorkflow(ctx.db, entityType(key));
  const rec = await ctx.db.customRecord.create({
    data: {
      organizationId: ctx.orgId, entityKey: key, number: await nextNumber(ctx.db, ctx.orgId, ent.prefix), status: initialState(wf, "draft"),
      data: values as object, ownerId: ctx.actorId, lines: { create: lines.map((data, position) => ({ data, position })) },
    },
  });
  await emitEvent(ctx, "CustomRecordCreated", entityType(key), rec.id, { number: rec.number, object: ent.label });
  return rec;
}

/** Opciones para campos tipo relación (cliente, producto, proveedor, empleado, usuario). */
async function relationChoices(ctx: ExecContext) {
  const [customers, products, suppliers, employees, members] = await Promise.all([
    ctx.db.customer.findMany({ select: { id: true, name: true }, orderBy: { name: "asc" }, take: 500 }),
    ctx.db.product.findMany({ select: { id: true, name: true, sku: true }, orderBy: { name: "asc" }, take: 1000 }),
    ctx.db.supplier.findMany({ select: { id: true, name: true }, orderBy: { name: "asc" } }),
    ctx.db.employee.findMany({ select: { id: true, name: true }, orderBy: { name: "asc" } }),
    ctx.db.membership.findMany({ include: { user: true } }),
  ]);
  return {
    customer: customers, supplier: suppliers, employee: employees,
    product: products.map((p) => ({ id: p.id, name: `${p.sku} · ${p.name}` })),
    user: members.map((m) => ({ id: m.userId, name: m.user.name })),
  } as Record<string, { id: string; name: string }[]>;
}

/** Para formularios: las listas y, además, lo que el registro ya tiene aunque no quepa en ellas. */
export async function formRelations(ctx: OrgContext, defs: Parameters<typeof relationNames>[1], rows: unknown[]) {
  const [lists, used] = await Promise.all([relationChoices(ctx), relationNames(ctx, defs, rows)]);
  for (const [t, xs] of Object.entries(used)) lists[t] = [...(lists[t] ?? []), ...xs.filter((x) => !lists[t]?.some((c) => c.id === x.id)).map(({ id, name }) => ({ id, name }))];
  return lists;
}
