import { operatorsFor, OPERATORS, type Condition, type ConditionGroup, type ConditionNode } from "@/lib/core/conditions";
import type { ExecContext } from "@/lib/core/context";
import { relationOf, validateField, type FieldDef } from "@/lib/core/custom-fields";
import { json } from "@/lib/core/db";
import { getEntity } from "@/lib/core/entities";
import { audit } from "@/lib/core/notify";
import { ASKABLE, type TransitionRules } from "@/lib/core/transition-rules";
import type { TransitionApproval } from "@/lib/core/workflow";
import { getModule } from "@/lib/modules/registry";
import { Prisma } from "@/lib/generated/prisma/client";
import { ValidationError } from "./crm";

/** Editor de transiciones: lo que se puede configurar y su validación. */
export type GuardField = { key: string; label: string; type: string; def?: FieldDef };

/** Campos que sirven para condiciones: los de la entidad, los personalizados y el estado. */
export async function guardFields(ctx: ExecContext, entityType: string): Promise<GuardField[]> {
  const defs = await ctx.db.customFieldDefinition.findMany({ where: { entityType, active: true }, orderBy: { position: "asc" } });
  return [
    ...getEntity(entityType).fields.map((f) => ({ key: f.key, label: f.label, type: f.type as string })),
    ...defs.map(({ key, label, type, required, options, validation }) => ({ key: `customFields.${key}`, label, type, def: { key, label, type, required, options, validation } })),
    { key: "status", label: "Estado", type: "status" },
  ];
}

/** Un campo del Builder se puede nombrar con o sin «customFields.» (así lo hacen los flujos instalados). */
export const findField = (fields: GuardField[], key?: string) => fields.find((f) => f.key === key) ?? fields.find((f) => f.key === `customFields.${key}`);

/** Lista simple de condiciones (todas o cualquiera) si el editor puede mostrarla; null si es más compleja. */
export function simpleGroup(g: ConditionGroup | null | undefined): { mode: "all" | "any"; list: Condition[] } | null {
  if (!g) return { mode: "all", list: [] };
  const all = g.all ?? [], any = g.any ?? [];
  if (all.length && any.length) return null;
  const list = any.length ? any : all;
  return list.every((n: ConditionNode) => "field" in n) ? { mode: any.length ? "any" : "all", list: list as Condition[] } : null;
}

export type TransitionInput = {
  id?: string; label: string; fromKey: string; toKey: string; permission: string;
  /** "keep": la condición guardada es más compleja de lo que muestra el editor y no se toca */ guard: ConditionGroup | null | "keep";
  approval: { mode: "none" | "always" | "when" | "keep"; field?: string; op?: string; value?: string; role?: string; pendingState?: string };
  rules: TransitionRules;
};

function cleanCondition(fields: GuardField[], states: { key: string }[], c: Partial<Condition>): Condition {
  const f = findField(fields, c.field), op = OPERATORS.find((o) => o.op === c.op);
  const fail = (m: string): never => { throw new ValidationError({ guard: m }); };
  if (!f || !op) return fail("Hay una condición incompleta");
  if (!operatorsFor(f.type).includes(op.op)) return fail(`«${op.label}» no aplica a ${f.label}`);
  if (!op.needsValue) return { field: f.key, op: op.op };
  const raw = c.value;
  if (String(raw ?? "").trim() === "") return fail(`Escribe el valor de la condición de ${f.label}`);
  if (f.type === "status" && !states.some((s) => s.key === raw)) return fail("Ese estado no existe en el flujo");
  if (f.type === "status") return { field: f.key, op: op.op, value: raw };
  // Mismas reglas que al guardar el campo: una fecha o una opción mal escritas nunca se cumplirían
  const [value, error] = validateField({ key: f.key, label: f.label, type: f.type === "multiselect" ? "select" : f.type, required: true, options: f.def?.options ?? [], validation: {} }, raw);
  return error ? fail(error) : { field: f.key, op: op.op, value };
}

export async function saveTransition(ctx: ExecContext, workflowId: string, d: TransitionInput) {
  const wf = await ctx.db.workflow.findUniqueOrThrow({ where: { id: workflowId }, include: { transitions: true, states: true } });
  const current = d.id ? wf.transitions.find((t) => t.id === d.id) : undefined;
  if (d.id && !current) throw new ValidationError({ id: "Esa transición ya no existe. Recarga la página." });
  const isState = (k?: string) => wf.states.some((x) => x.key === k), label = d.label.trim();
  if (!label) throw new ValidationError({ label: "Nombre de la acción obligatorio" });
  if ((d.fromKey !== "*" && !isState(d.fromKey)) || !isState(d.toKey)) throw new ValidationError({ toKey: "Elige estados que existan en el flujo" });
  if (d.fromKey === d.toKey) throw new ValidationError({ toKey: "El estado de salida y el de llegada deben ser distintos" });
  const entity = getEntity(wf.entityType), custom = wf.entityType.startsWith("x:");
  if (d.permission && d.permission !== entity.writePermission && d.permission !== current?.permission && !getModule(entity.module)?.permissions.some((p) => p.key === d.permission)) throw new ValidationError({ permission: "Elige quién puede hacerlo" });

  const fields = await guardFields(ctx, wf.entityType);
  let guard: ConditionGroup | null = null;
  if (d.guard === "keep") guard = (current?.guard ?? null) as ConditionGroup | null;
  else if (d.guard) {
    const simple = simpleGroup(d.guard);
    if (!simple) throw new ValidationError({ guard: "Hay una condición incompleta" });
    const list = simple.list.map((c) => cleanCondition(fields, wf.states, c));
    if (list.length) guard = { [simple.mode]: list };
  }

  const roles = new Set((await ctx.db.role.findMany({ select: { key: true } })).map((r) => r.key));
  const old = (current?.approval ?? null) as TransitionApproval | null, a = d.approval;
  let approval: TransitionApproval | null = null;
  if (a.mode === "keep") approval = old;
  if (a.mode === "always" || a.mode === "when" || (a.mode === "keep" && old)) {
    if (!a.role || !roles.has(a.role) || !isState(a.pendingState)) throw new ValidationError({ approval: "Elige quién aprueba y en qué estado espera" });
    let when = a.mode === "keep" ? old!.when : undefined;
    if (a.mode === "when") {
      const f = fields.find((x) => x.key === a.field && ["number", "currency"].includes(x.type)), value = String(a.value ?? "").trim();
      if (!f || !["gt", "gte"].includes(a.op ?? "")) throw new ValidationError({ approval: "Elige el campo que pide aprobación" });
      if (value === "" || !Number.isFinite(Number(value))) throw new ValidationError({ approval: "El valor que pide aprobación no es un número" });
      when = { all: [{ field: f.key, op: a.op as "gt" | "gte", value: Number(value) }] };
    }
    approval = { ...(when ? { when } : {}), role: a.role, pendingState: a.pendingState!, ...(old?.reason ? { reason: old.reason } : {}) };
  }

  const rules: TransitionRules = {};
  const chosen = [...new Set(d.rules.roles ?? [])];
  if (chosen.some((k) => !roles.has(k))) throw new ValidationError({ roles: "Uno de los roles ya no existe" });
  if (chosen.length) rules.roles = chosen;
  if (d.rules.forbidSelf && approval) rules.forbidSelf = true;
  if (custom && d.rules.ask?.length) {
    const ask = [...new Set(d.rules.ask)];
    if (ask.some((k) => !fields.some((f) => f.key === `customFields.${k}` && ASKABLE.includes(f.type)))) throw new ValidationError({ ask: "Uno de los campos que se piden no existe o es de un tipo que no se puede pedir ahí" });
    rules.ask = ask;
  }
  if (custom && d.rules.lines) {
    const defs = await ctx.db.customFieldDefinition.findMany({ where: { entityType: `${wf.entityType}:line`, active: true } });
    const { field, value } = d.rules.lines, required = [...new Set(d.rules.lines.required)];
    if (required.some((k) => !defs.some((f) => f.key === k))) throw new ValidationError({ lines: "Uno de los campos de línea ya no existe" });
    const where = field ? defs.find((f) => f.key === field) : undefined;
    if (field && (!where || !["select", "multiselect", "text"].includes(where.type))) throw new ValidationError({ lines: "La línea se identifica por un campo de texto o de lista" });
    const [clean, error] = where ? validateField({ ...where, type: where.type === "multiselect" ? "select" : where.type, required: true }, value) : [undefined, null];
    if (error) throw new ValidationError({ lines: `Línea obligatoria: ${error}` });
    if (!where && !defs.length) throw new ValidationError({ lines: "Este objeto no tiene campos de línea" });
    rules.lines = { ...(where ? { field: where.key, value: String(clean) } : {}), required };
  }
  if (wf.transitions.some((t) => t.id !== d.id && t.fromKey === d.fromKey && t.toKey === d.toKey && t.label === label)) throw new ValidationError({ label: "Ese paso ya existe entre esos dos estados" });
  const orNull = (v: object | null) => (v ? json(v) : Prisma.DbNull);
  const data = {
    fromKey: d.fromKey, toKey: d.toKey, label, permission: d.permission || null, guard: orNull(guard), approval: orNull(approval),
    // En los objetos del Builder se guarda siempre (aunque vacío): así, al aprobar se vuelve a revisar la condición
    rules: orNull(custom || Object.keys(rules).length ? rules : null),
  };
  await ctx.db.workflow.update({ where: { id: wf.id }, data: { transitions: current ? { update: { where: { id: current.id }, data } } : { create: { ...data, position: Math.max(-1, ...wf.transitions.map((t) => t.position)) + 1 } } } });
  await audit(ctx, "WorkflowChanged", "workflow", wf.id, { [current ? "edited" : "added"]: label, rules });
}

/** Relación elegida en una condición (para cargar sus opciones solo si hace falta). */
export const hasRelations = (fields: GuardField[]) => fields.some((f) => f.def && relationOf(f.def));

const ordered = <T extends { position: number }>(xs: T[]) => xs.toSorted((a, b) => a.position - b.position);

/** Agrega un estado después de otro (sin `after`, al final). */
export async function addWorkflowState(ctx: ExecContext, workflowId: string, d: { key: string; label: string; color: string; isFinal: boolean; after?: string }) {
  const wf = await ctx.db.workflow.findUniqueOrThrow({ where: { id: workflowId }, include: { states: true } });
  if (!d.key) throw new ValidationError({ label: "Escribe el nombre del estado" });
  if (wf.states.some((x) => x.key === d.key || x.label.toLowerCase() === d.label.toLowerCase())) throw new ValidationError({ label: "Ya existe ese estado" });
  const list = ordered(wf.states), at = d.after ? list.findIndex((x) => x.key === d.after) : list.length - 1;
  if (d.after && at < 0) throw new ValidationError({ after: "Ese estado ya no existe. Recarga la página." });
  await ctx.db.workflow.update({ where: { id: wf.id }, data: { states: {
    create: { key: d.key, label: d.label, color: d.color, isFinal: d.isFinal, position: at + 1 },
    update: list.map((x, i) => ({ where: { id: x.id }, data: { position: i > at ? i + 1 : i } })),
  } } });
  await audit(ctx, "WorkflowChanged", "workflow", wf.id, { stateAdded: d.label });
}

/** Nombre, color y lugar de un estado (`position` desde 1). Mover no toca la clave, el inicial ni las transiciones. */
export async function editWorkflowState(ctx: ExecContext, workflowId: string, stateId: string, d: { label: string; color: string; position?: number; move?: "up" | "down" }) {
  const wf = await ctx.db.workflow.findUniqueOrThrow({ where: { id: workflowId }, include: { states: true } });
  const list = ordered(wf.states), from = list.findIndex((x) => x.id === stateId);
  if (from < 0) throw new ValidationError({ state: "Ese estado ya no existe. Recarga la página." });
  if (!d.label) throw new ValidationError({ label: "Escribe el nombre del estado" });
  if (list.some((x) => x.id !== stateId && x.label.toLowerCase() === d.label.toLowerCase() && list[from].label !== d.label)) throw new ValidationError({ label: "Ya existe ese estado" });
  const wanted = d.move ? from + (d.move === "up" ? -1 : 1) : Number.isInteger(d.position) ? d.position! - 1 : from;
  const to = Math.min(Math.max(wanted, 0), list.length - 1);
  const [moved] = list.splice(from, 1);
  list.splice(to, 0, moved);
  await ctx.db.workflow.update({ where: { id: wf.id }, data: { states: { update: list.map((x, position) => ({ where: { id: x.id }, data: { position, ...(x.id === stateId ? { label: d.label, color: d.color } : {}) } })) } } });
  await audit(ctx, "WorkflowChanged", "workflow", wf.id, { state: d.label, ...(from !== to ? { position: to + 1 } : {}) });
}
