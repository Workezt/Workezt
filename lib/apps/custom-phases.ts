import type { ExecContext, OrgContext } from "@/lib/core/context";
import { fieldOptions, getFieldDefs, validateCustomFields, validateField, type FieldDef } from "@/lib/core/custom-fields";
import { json } from "@/lib/core/db";
import { addActivity, audit } from "@/lib/core/notify";
import { parseDateTimeKey } from "@/lib/core/parse";
import { ValidationError } from "./crm";
import { after, checkRowRefs, entityType, getCustomEntity, isFinalState, lineType } from "./custom-objects";

/**
 * Fases de un registro del Builder: «Iniciar» agrega una línea con la fase, la hora del servidor y quién la hizo;
 * «Finalizar» la cierra. Se activa por objeto diciendo qué campo de línea guarda cada cosa (settings.phases).
 */
export type PhaseSettings = { phaseField: string; startField: string; endField: string; userField: string };
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

/** Configuración usable: null si está apagada o si alguno de sus campos ya no existe. */
export function phasesOf(ent: { settings: unknown; hasLines: boolean }, lineDefs: FieldDef[]): PhaseSettings | null {
  const p = isObj(ent.settings) && isObj(ent.settings.phases) ? ent.settings.phases : null;
  if (!p || !ent.hasLines) return null;
  const c = { phaseField: String(p.phaseField ?? ""), startField: String(p.startField ?? ""), endField: String(p.endField ?? ""), userField: String(p.userField ?? "") };
  const type = (k: string) => lineDefs.find((d) => d.key === k)?.type;
  return ["text", "select"].includes(type(c.phaseField) ?? "") && type(c.startField) === "datetime" && type(c.endField) === "datetime" && (!c.userField || type(c.userField) === "user") ? c : null;
}

export async function savePhaseSettings(ctx: ExecContext, id: string, d: PhaseSettings) {
  const ent = await ctx.db.customEntity.findUniqueOrThrow({ where: { id } });
  const off = !d.phaseField && !d.startField && !d.endField;
  if (!off) {
    const defs = await getFieldDefs(ctx.db, lineType(ent.key));
    if (d.startField === d.endField) throw new ValidationError({ endField: "El inicio y el fin deben ser campos distintos" });
    if (!phasesOf({ settings: { phases: d }, hasLines: ent.hasLines }, defs)) throw new ValidationError({ phaseField: "Elige el campo de la fase y los de inicio y fin (de tipo Fecha y hora)" });
    if (defs.find((f) => f.key === d.endField)?.required) throw new ValidationError({ endField: "El campo de fin no puede ser obligatorio: queda vacío hasta que se finaliza la fase" });
  }
  await ctx.db.customEntity.update({ where: { id }, data: { settings: json({ ...(isObj(ent.settings) ? ent.settings : {}), phases: off ? null : d }) } });
  await audit(ctx, "CustomEntityUpdated", "custom_entity", id, { key: ent.key, phases: off ? null : d });
}

/** Hora del servidor como la guardan los campos de fecha y hora (hora de Colombia, al minuto). */
const nowKey = () => parseDateTimeKey(`${new Date().toISOString().slice(0, 16)}+00:00`)!;
const open = (p: PhaseSettings, data: unknown) => isObj(data) && !!data[p.startField] && !data[p.endField];
export const openPhases = <T extends { data: unknown }>(p: PhaseSettings, lines: T[]) => lines.filter((l) => open(p, l.data));

async function load(ctx: ExecContext, key: string, id: string) {
  const ent = await getCustomEntity(ctx, key);
  const rec = ent && (await ctx.db.customRecord.findFirst({ where: { id, entityKey: key } }));
  if (!ent || !rec) throw new ValidationError({ entity: "Registro no encontrado" });
  if (await isFinalState(ctx, key, rec.status)) throw new ValidationError({ status: "El registro ya está cerrado" });
  const defs = await getFieldDefs(ctx.db, lineType(key)), p = phasesOf(ent, defs);
  if (!p) throw new ValidationError({ entity: "Este objeto no tiene configurado el registro de fases" });
  return { rec, defs, p };
}

/** Toma el registro (nadie más escribe sus líneas mientras tanto) y marca una versión nueva. */
async function inRecord<T>(ctx: ExecContext, rec: { id: string; status: string; updatedAt: Date }, fn: (tx: ExecContext["db"]) => Promise<T>) {
  return ctx.db.$transaction(async (tx) => {
    const own = await tx.customRecord.updateMany({ where: { id: rec.id, status: rec.status }, data: { updatedAt: after(rec.updatedAt) } });
    if (own.count !== 1) throw new ValidationError({ entity: "El registro cambió de estado mientras tanto. Revisa el estado actual." });
    return fn(tx as unknown as ExecContext["db"]);
  });
}

export async function startPhase(ctx: OrgContext, key: string, id: string, phase: string) {
  if (!ctx.can(`custom.${key}.write`)) throw new Error(`Permiso requerido: custom.${key}.write`);
  const { rec, defs, p } = await load(ctx, key, id);
  const def = defs.find((d) => d.key === p.phaseField)!;
  const [value, error] = validateField({ ...def, required: true }, phase);
  if (error) throw new ValidationError({ phase: error });
  const name = fieldOptions(def).find((o) => o.value === value)?.label ?? String(value);
  await inRecord(ctx, rec, async (tx) => {
    const lines = await tx.customRecordLine.findMany({ where: { recordId: id } });
    const mine = openPhases(p, lines).some((l) => { const d = l.data as Record<string, unknown>; return d[p.phaseField] === value && (!p.userField || d[p.userField] === ctx.user.id); });
    if (mine) throw new ValidationError({ phase: `${name} ya está iniciada: finalízala antes de iniciarla otra vez` });
    await tx.customRecordLine.create({ data: { recordId: id, position: Math.max(-1, ...lines.map((l) => l.position)) + 1, data: json({ [p.phaseField]: value, [p.startField]: nowKey(), ...(p.userField ? { [p.userField]: ctx.user.id } : {}) }) } });
  });
  await addActivity(ctx, entityType(key), id, `Fase iniciada: ${name}`);
  return name;
}

/** `input`: los demás campos de la línea (material, lote…). La fase, las horas y la persona no se reciben de la pantalla. */
export async function finishPhase(ctx: OrgContext, key: string, id: string, lineId: string, input: Record<string, unknown>) {
  if (!ctx.can(`custom.${key}.write`)) throw new Error(`Permiso requerido: custom.${key}.write`);
  const { rec, defs, p } = await load(ctx, key, id);
  const own = new Set(Object.values(p).filter(Boolean)), rest = defs.filter((d) => !own.has(d.key));
  const r = validateCustomFields(rest, input);
  if (!r.ok) throw new ValidationError(r.errors);
  const name = await inRecord(ctx, rec, async (tx) => {
    const line = await tx.customRecordLine.findFirst({ where: { id: lineId, recordId: id } });
    if (!line) throw new ValidationError({ line: "La fase cambió mientras tanto. Recarga la página." });
    const old = line.data as Record<string, unknown>;
    if (!open(p, old)) throw new ValidationError({ line: "Esta fase ya estaba finalizada" });
    const bad = await checkRowRefs({ ...ctx, db: tx }, rest, r.values, new Set(Object.values(old)));
    if (Object.keys(bad).length) throw new ValidationError(bad);
    const kept = Object.fromEntries(Object.entries(old).filter(([k]) => !rest.some((d) => d.key === k)));
    await tx.customRecordLine.update({ where: { id: line.id }, data: { data: json({ ...kept, ...r.values, [p.endField]: nowKey(), ...(p.userField && !old[p.userField] ? { [p.userField]: ctx.user.id } : {}) }) } });
    const def = defs.find((d) => d.key === p.phaseField)!;
    return fieldOptions(def).find((o) => o.value === old[p.phaseField])?.label ?? String(old[p.phaseField] ?? "Fase");
  });
  await addActivity(ctx, entityType(key), id, `Fase finalizada: ${name}`);
  return name;
}
