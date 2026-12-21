import type { ExecContext } from "@/lib/core/context";
import { emitEvent } from "@/lib/core/events";
import { ValidationError } from "../crm";
import { coDay, coStart, parseCo } from "../sst/dates";
import { readSignatures, stableJson } from "@/lib/forms/read";
import type { Lookups, Signature } from "@/lib/forms/types";
import { DUTIES, formOf, PROCESS_KINDS, SUGGESTED_PROCESSES, type FormDef } from "./catalog";

/**
 * Registros de los formatos del SGC (QualityRecord) y mapa de procesos (QualityProcess).
 * Mismas reglas que el SG-SST: consecutivo por formato sin duplicados, doble clic sin registros repetidos,
 * los registros no se eliminan (se anulan con motivo) y solo se cierran los formatos cerrables.
 */

type Db = ExecContext["db"];
/** Solo lectura: basta con la base de la empresa (sirve con el contexto de página o el de ejecución). */
type ReadCtx = { db: Db };

// ───────────── Catálogos de la empresa que usan los formatos ─────────────

/** Opciones de procesos, clientes y proveedores para los campos `lookup`. */
export async function qualityLookups(ctx: ReadCtx, opts: { all?: boolean } = {}): Promise<Lookups> {
  const [processes, customers, suppliers] = await Promise.all([
    ctx.db.qualityProcess.findMany({ where: opts.all ? {} : { active: true }, orderBy: [{ position: "asc" }, { code: "asc" }], select: { id: true, code: true, name: true } }),
    ctx.db.customer.findMany({ orderBy: { name: "asc" }, select: { id: true, name: true }, take: 2000 }),
    ctx.db.supplier.findMany({ orderBy: { name: "asc" }, select: { id: true, name: true }, take: 2000 }),
  ]);
  return {
    process: processes.map((p) => ({ value: p.id, label: `${p.code} · ${p.name}` })),
    customer: customers.map((c) => ({ value: c.id, label: c.name })),
    supplier: suppliers.map((s) => ({ value: s.id, label: s.name })),
  };
}

/** Los lookups del formulario deben ser registros de esta empresa. */
async function checkRefs(ctx: ExecContext, def: FormDef, data: Record<string, unknown>) {
  for (const f of def.fields) {
    if (f.type !== "lookup" && f.type !== "employee" && f.type !== "employees") continue;
    const ids = (Array.isArray(data[f.key]) ? (data[f.key] as string[]) : [data[f.key]]).filter((x): x is string => typeof x === "string" && !!x);
    if (!ids.length) continue;
    const uniq = [...new Set(ids)];
    const where = { id: { in: uniq } };
    const found = f.type === "employee" || f.type === "employees" ? await ctx.db.employee.count({ where })
      : f.source === "process" ? await ctx.db.qualityProcess.count({ where })
      : f.source === "customer" ? await ctx.db.customer.count({ where })
      : await ctx.db.supplier.count({ where });
    if (found !== uniq.length) throw new ValidationError({ [f.key]: `«${f.label}»: elige un registro de tu empresa` });
  }
}

/** Título del registro: el texto del campo título, o el nombre del proceso, cliente o trabajador que referencia. */
async function titleOf(db: Db, def: FormDef, data: Record<string, unknown>) {
  const v = data[def.titleField];
  const field = def.fields.find((f) => f.key === def.titleField);
  if (typeof v === "string" && v && field?.type === "employee") return (await db.employee.findUnique({ where: { id: v }, select: { name: true } }))?.name ?? def.name;
  if (typeof v === "string" && v && field?.type === "lookup") {
    const p = field.source === "process" ? await db.qualityProcess.findUnique({ where: { id: v }, select: { code: true, name: true } }) : null;
    if (p) return `${p.code} · ${p.name}`;
    const c = field.source === "customer" ? await db.customer.findUnique({ where: { id: v }, select: { name: true } })
      : field.source === "supplier" ? await db.supplier.findUnique({ where: { id: v }, select: { name: true } }) : null;
    return c?.name ?? def.name;
  }
  if (typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v) && field?.type === "date") {
    const day = new Date(`${v}T12:00:00Z`).toLocaleDateString("es-CO", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });
    return `${def.name} · ${day}`;
  }
  // Una sola línea: el título sale en listas y migas aunque el campo sea un texto largo
  const s = (typeof v === "string" ? v : String(v ?? "")).replace(/\s+/g, " ").trim();
  return (s || def.name).slice(0, 160);
}

// ───────────── Registros ─────────────

/** Siguiente consecutivo del formato: el mayor número usado + 1 (llamar dentro de `locked`). */
async function nextCode(db: Db, formKey: string, prefix: string) {
  const codes = await db.qualityRecord.findMany({ where: { formKey }, select: { code: true } });
  const n = codes.reduce((m, c) => Math.max(m, Number(c.code.split("-").pop()) || 0), 0) + 1;
  return `${prefix}-${String(n).padStart(4, "0")}`;
}

/** Un guardado a la vez por empresa y formato: dos envíos simultáneos no toman el mismo consecutivo. */
function locked<T>(ctx: ExecContext, formKey: string, fn: (db: Db) => Promise<T>) {
  return ctx.db.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtext(${`quality:${ctx.orgId}:${formKey}`}))::text`;
    return fn(tx as unknown as Db);
  });
}

/** Ventana (60 s) en que un envío idéntico de la misma persona se toma como doble clic. */
const REPEAT_WINDOW = 60_000;

const datesOf = (def: FormDef, data: Record<string, unknown>) => ({
  date: (def.dateField && parseCo(data[def.dateField])) || null,
  dueDate: def.dueField ? parseCo(data[def.dueField]) : null,
  processId: typeof data.process === "string" && data.process ? data.process : null,
});

export type RecordInput = { data: Record<string, unknown>; signatures?: Signature[] };

export async function createQualityRecord(ctx: ExecContext, formKey: string, input: RecordInput) {
  const def = formOf(formKey);
  if (!def) throw new ValidationError({ form: "Formato desconocido" });
  await checkRefs(ctx, def, input.data);
  const { rec, created } = await locked(ctx, formKey, async (db) => {
    if (ctx.actorId) {
      const recent = await db.qualityRecord.findMany({ where: { formKey, createdById: ctx.actorId, createdAt: { gte: new Date(Date.now() - REPEAT_WINDOW) } }, orderBy: { createdAt: "desc" } });
      const twin = recent.find((r) => r.status !== "void" && stableJson(r.data) === stableJson(input.data));
      if (twin) return { rec: twin, created: false };
    }
    const d = datesOf(def, input.data);
    const rec = await db.qualityRecord.create({
      data: {
        organizationId: ctx.orgId, code: await nextCode(db, def.key, def.prefix), formKey: def.key,
        title: await titleOf(db, def, input.data), date: d.date ?? new Date(), dueDate: d.dueDate, processId: d.processId,
        data: input.data as object, signatures: (input.signatures ?? []) as object[], createdById: ctx.actorId ?? null,
      },
    });
    return { rec, created: true };
  });
  if (created) await emitEvent(ctx, "QualityRecordCreated", "quality_record", rec.id, { code: rec.code, form: def.key, ...(def.sensitive ? {} : { title: rec.title }) });
  return rec;
}

/** Edita los datos de un registro abierto (las firmas se conservan salvo que se vuelvan a firmar). */
export async function updateQualityRecord(ctx: ExecContext, id: string, input: RecordInput) {
  const rec = await ctx.db.qualityRecord.findUniqueOrThrow({ where: { id } });
  const def = formOf(rec.formKey);
  if (!def) throw new ValidationError({ form: "Formato desconocido" });
  if (rec.status === "void") throw new ValidationError({ status: "El registro está anulado" });
  if (rec.status === "closed") throw new ValidationError({ status: "El registro está cerrado: reábrelo para editarlo" });
  await checkRefs(ctx, def, input.data);
  const d = datesOf(def, input.data);
  return ctx.db.qualityRecord.update({
    where: { id },
    data: {
      title: await titleOf(ctx.db, def, input.data), data: input.data as object,
      date: d.date ?? rec.date, dueDate: d.dueDate, processId: d.processId,
      ...(input.signatures ? { signatures: input.signatures as object[] } : {}),
    },
  });
}

export async function setQualityRecordStatus(ctx: ExecContext, id: string, status: "open" | "closed") {
  const rec = await ctx.db.qualityRecord.findUniqueOrThrow({ where: { id } });
  if (rec.status === "void") throw new ValidationError({ status: "El registro está anulado" });
  const def = formOf(rec.formKey);
  if (status === "closed" && !def?.closable) throw new ValidationError({ status: "Este formato no se cierra: queda abierto para editarlo" });
  return ctx.db.qualityRecord.update({ where: { id }, data: { status } });
}

/** Anula un registro: se conserva con el motivo (la información documentada del SGC no se borra). */
export async function voidQualityRecord(ctx: ExecContext, id: string, reason: string) {
  if (reason.trim().length < 5) throw new ValidationError({ reason: "Escribe el motivo de la anulación" });
  const rec = await ctx.db.qualityRecord.findUniqueOrThrow({ where: { id } });
  if (rec.status === "void") throw new ValidationError({ status: "El registro ya está anulado" });
  return ctx.db.qualityRecord.update({
    where: { id },
    data: { status: "void", data: { ...(rec.data as object), _void: { reason: reason.trim().slice(0, 500), at: new Date().toISOString(), by: ctx.actorId ?? null, prevStatus: rec.status } } },
  });
}

export async function signQualityRecord(ctx: ExecContext, id: string, form: FormData) {
  const rec = await ctx.db.qualityRecord.findUniqueOrThrow({ where: { id } });
  if (rec.status === "void") throw new ValidationError({ status: "El registro está anulado" });
  const def = formOf(rec.formKey);
  if (!def) throw new ValidationError({ form: "Formato desconocido" });
  const prev = rec.signatures as Signature[];
  const sigs = readSignatures(def, form, prev, ctx.actorId ?? null);
  if (JSON.stringify(sigs) === JSON.stringify(prev)) throw new ValidationError({ sig: "Dibuja al menos una firma" });
  return ctx.db.qualityRecord.update({ where: { id }, data: { signatures: sigs as object[] } });
}

// ───────────── Obligaciones periódicas ─────────────

export type DutyStatus = { form: string; label: string; norm: string; days: number; last: Date | null; due: Date | null; overdue: boolean };

/** Estado de las obligaciones periódicas del SGC: último registro vigente y cuándo vence. */
export async function dutyStatus(ctx: ReadCtx, now = new Date()): Promise<DutyStatus[]> {
  const last = await ctx.db.qualityRecord.groupBy({ by: ["formKey"], where: { status: { not: "void" }, formKey: { in: DUTIES.map((d) => d.form) } }, _max: { date: true } });
  const by = new Map(last.map((l) => [l.formKey, l._max.date]));
  return DUTIES.map((d) => {
    const l = by.get(d.form) ?? null;
    const due = l ? new Date(l.getTime() + d.days * 86_400_000) : null;
    return { form: d.form, label: d.label, norm: d.norm, days: d.days, last: l, due, overdue: !l || due! < now };
  });
}

/** Registros abiertos con fecha límite vencida (acciones, salidas no conformes, quejas, cambios). */
export async function overdueRecords(ctx: ReadCtx) {
  const today = coStart(coDay());
  return ctx.db.qualityRecord.findMany({ where: { status: "open", dueDate: { lt: today } }, orderBy: { dueDate: "asc" }, take: 50, select: { id: true, code: true, title: true, formKey: true, dueDate: true } });
}

// ───────────── Mapa de procesos ─────────────

const KINDS = new Set(PROCESS_KINDS.map((k) => k.key));

export type ProcessInput = { code: string; name: string; kind: string; owner?: string; objective?: string; scope?: string; position?: number };

function cleanProcess(d: ProcessInput) {
  const code = d.code.trim().toUpperCase();
  const name = d.name.trim();
  const errors: Record<string, string> = {};
  if (!/^[A-Z0-9]{1,6}$/.test(code)) errors.code = "La sigla lleva de 1 a 6 letras o números, sin espacios (ej.: GC)";
  if (!name) errors.name = "Escribe el nombre del proceso";
  if (name.length > 120) errors.name = "El nombre admite hasta 120 caracteres";
  if (!KINDS.has(d.kind)) errors.kind = "Elige el tipo de proceso";
  if (Object.keys(errors).length) throw new ValidationError(errors);
  return {
    code, name, kind: d.kind, owner: d.owner?.trim() || null, objective: d.objective?.trim() || null, scope: d.scope?.trim() || null,
    position: Number.isFinite(d.position) ? Number(d.position) : 0,
  };
}

export async function saveProcess(ctx: ExecContext, id: string | null, d: ProcessInput) {
  const data = cleanProcess(d);
  const clash = await ctx.db.qualityProcess.findFirst({ where: { code: data.code, ...(id ? { id: { not: id } } : {}) }, select: { id: true } });
  if (clash) throw new ValidationError({ code: `Ya existe un proceso con la sigla ${data.code}` });
  if (id) return ctx.db.qualityProcess.update({ where: { id }, data });
  return ctx.db.qualityProcess.create({ data: { organizationId: ctx.orgId, ...data } });
}

/** Activa o retira un proceso. Retirado no aparece en los formularios nuevos, pero sus registros se conservan. */
export async function setProcessActive(ctx: ExecContext, id: string, active: boolean) {
  return ctx.db.qualityProcess.update({ where: { id }, data: { active } });
}

/** Carga el mapa de procesos sugerido; solo crea los que no existen por sigla. */
export async function loadSuggestedProcesses(ctx: ExecContext) {
  const existing = new Set((await ctx.db.qualityProcess.findMany({ select: { code: true } })).map((p) => p.code));
  const missing = SUGGESTED_PROCESSES.filter((p) => !existing.has(p.code));
  if (missing.length) await ctx.db.qualityProcess.createMany({ data: missing.map((p, i) => ({ organizationId: ctx.orgId, ...p, position: (i + 1) * 10 })), skipDuplicates: true });
  return missing.length;
}
