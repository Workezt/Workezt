"use server";

import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { METRIC_MAP } from "@/lib/analytics/metrics";
import { actionContext } from "@/lib/core/context";
import { json } from "@/lib/core/db";
import { FIELD_TYPES, RELATION_TARGETS } from "@/lib/core/custom-fields";
import { checkActions } from "@/lib/core/automations";
import { OPERATORS } from "@/lib/core/conditions";
import { CUSTOMIZABLE_ENTITIES, getEntity } from "@/lib/core/entities";
import { getModule } from "@/lib/modules/registry";
import { EVENT_MAP } from "@/lib/core/event-catalog";
import { audit } from "@/lib/core/notify";
import { safeAction } from "@/lib/ui/action";
import type { ActionResult } from "@/components/action-form";

const s = (f: FormData, k: string) => String(f.get(k) ?? "").trim();
/** Clave técnica a partir de lo que escribió la persona: "Zona comercial" → zona_comercial */
const slug = (v: string) => v.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 60);

function optionsFromText(text: string, known: { value: string; label: string }[] = []) {
  const list = text.split("\n").map((l) => l.trim()).filter(Boolean).map((l) => {
    const [value, label] = l.includes(":") ? [l.slice(0, l.indexOf(":")).trim(), l.slice(l.indexOf(":") + 1).trim()] : ["", l];
    // Si la opción ya existía conserva su valor: los registros guardados siguen apuntando a ella
    return { value: value || known.find((o) => o.label === label)?.value || slug(label), label: label || value };
  });
  return list.filter((o, i) => o.value && list.findIndex((x) => x.value === o.value) === i);
}

// ─── Custom fields ───
export async function saveField(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await actionContext("studio.manage");
    const entityType = s(form, "entityType");
    const key = slug(s(form, "key") || s(form, "label"));
    const type = s(form, "type");
    const custom = entityType.startsWith("x:") ? await ctx.db.customEntity.findFirst({ where: { key: entityType.split(":")[1] } }) : null;
    if (!CUSTOMIZABLE_ENTITIES.some((e) => e.type === entityType) && !custom) return { error: "Entidad no personalizable" };
    if (!FIELD_TYPES.some((t) => t.type === type)) return { error: "Tipo inválido" };
    if (!key || !s(form, "label")) return { error: "Escribe el nombre del campo" };
    const listOptions = optionsFromText(s(form, "options"));
    if ((type === "select" || type === "multiselect") && listOptions.length === 0) return { error: "Define al menos una opción" };
    const target = s(form, "relationTarget") || "customer";
    const related = RELATION_TARGETS.find((t) => t.key === target);
    if (type === "relation" && !related) return { error: "Elige con qué se relaciona el campo" };
    if (type === "relation" && related?.chain && !custom) return { error: `Un campo hacia «${related.label}» solo se puede crear en un objeto personalizado` };
    const options = type === "relation" ? { entityType: target } : listOptions;
    const num = (k: string) => (s(form, k) === "" ? undefined : Number(s(form, k)));
    const validation = Object.fromEntries(Object.entries({
      min: num("min"), max: num("max"), maxLength: num("maxLength"), pattern: s(form, "pattern") || undefined, patternMessage: s(form, "patternMessage") || undefined,
    }).filter(([, v]) => v !== undefined));
    if (validation.pattern) { try { new RegExp(String(validation.pattern)); } catch { return { error: "Expresión regular inválida" }; } }
    const exists = await ctx.db.customFieldDefinition.findFirst({ where: { entityType, key } });
    if (exists) return { error: `Ya existe el campo "${key}" en esta entidad` };
    const position = await ctx.db.customFieldDefinition.count({ where: { entityType } });
    await ctx.db.customFieldDefinition.create({
      data: { organizationId: ctx.orgId, entityType, key, label: s(form, "label"), type, options, validation, required: form.get("required") === "on", helpText: s(form, "helpText") || null, position },
    });
    await audit(ctx, "CustomFieldCreated", "custom_field", null, { entityType, key, type });
    revalidatePath("/studio/fields");
    return { ok: `Campo "${s(form, "label")}" creado` };
  });
}

/** Cambia nombre, ayuda, obligatoriedad, orden y opciones. El tipo y la clave no cambian: hay datos guardados con ellos. */
export async function editField(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await actionContext("studio.manage");
    const f = await ctx.db.customFieldDefinition.findUniqueOrThrow({ where: { id: s(form, "id") } });
    if (!s(form, "label")) return { error: "Escribe el nombre del campo" };
    const known = Array.isArray(f.options) ? (f.options as { value: string; label: string }[]) : [];
    const list = f.type === "select" || f.type === "multiselect";
    const options = list ? optionsFromText(s(form, "options"), known) : undefined;
    if (options && !options.length) return { error: "Define al menos una opción" };
    const position = Number(s(form, "position"));
    await ctx.db.customFieldDefinition.update({ where: { id: f.id }, data: {
      label: s(form, "label"), helpText: s(form, "helpText") || null, required: form.get("required") === "on",
      ...(options ? { options } : {}), ...(Number.isInteger(position) && position >= 1 ? { position: position - 1 } : {}),
    } });
    await audit(ctx, "CustomFieldUpdated", "custom_field", f.id, { entityType: f.entityType, key: f.key });
    revalidatePath("/studio/fields");
    return { ok: "Campo guardado" };
  });
}

export async function toggleField(form: FormData) {
  const ctx = await actionContext("studio.manage");
  const f = await ctx.db.customFieldDefinition.findUnique({ where: { id: s(form, "id") } });
  if (f) await ctx.db.customFieldDefinition.update({ where: { id: f.id }, data: { active: !f.active } });
  revalidatePath("/studio/fields");
}

// ─── Workflows ───
export async function addState(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await actionContext("studio.manage");
    const wf = await ctx.db.workflow.findUniqueOrThrow({ where: { id: s(form, "workflowId") }, include: { states: true } });
    const key = slug(s(form, "key") || s(form, "label"));
    if (!key) return { error: "Escribe el nombre del estado" };
    if (wf.states.some((x) => x.key === key || x.label.toLowerCase() === s(form, "label").toLowerCase())) return { error: "Ya existe ese estado" };
    await ctx.db.workflow.update({ where: { id: wf.id }, data: { states: { create: { key, label: s(form, "label"), color: s(form, "color") || "slate", isFinal: form.get("isFinal") === "on", position: wf.states.length } } } });
    revalidatePath(`/studio/workflows/${wf.id}`);
    return { ok: "Estado agregado" };
  });
}

export async function renameState(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await actionContext("studio.manage");
    const wf = await ctx.db.workflow.findUniqueOrThrow({ where: { id: s(form, "workflowId") } });
    if (!s(form, "label")) return { error: "Escribe el nombre del estado" };
    await ctx.db.workflow.update({ where: { id: wf.id }, data: { states: { update: { where: { id: s(form, "stateId") }, data: { label: s(form, "label"), color: s(form, "color") || "slate" } } } } });
    await audit(ctx, "WorkflowChanged", "workflow", wf.id, { state: s(form, "label") });
    revalidatePath(`/studio/workflows/${wf.id}`);
    return { ok: "Estado guardado" };
  });
}

export async function addTransition(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await actionContext("studio.manage");
    const wf = await ctx.db.workflow.findUniqueOrThrow({ where: { id: s(form, "workflowId") }, include: { transitions: true, states: true } });
    const from = s(form, "fromKey"), to = s(form, "toKey"), isState = (k: string) => wf.states.some((x) => x.key === k);
    if (!s(form, "label")) return { error: "Nombre de la acción obligatorio" };
    if ((from !== "*" && !isState(from)) || !isState(to)) return { error: "Elige estados que existan en el flujo" };
    if (from === to) return { error: "El estado de salida y el de llegada deben ser distintos" };
    const entity = getEntity(wf.entityType), permission = s(form, "permission");
    if (permission && permission !== entity.writePermission && !getModule(entity.module)?.permissions.some((p) => p.key === permission)) return { error: "Elige quién puede hacerlo" };
    const threshold = s(form, "approvalField") && s(form, "approvalValue") !== "";
    if (threshold && !Number.isFinite(Number(s(form, "approvalValue")))) return { error: "El valor que pide aprobación no es un número" };
    if (threshold && (!isState(s(form, "pendingState")) || !(await ctx.db.role.findFirst({ where: { key: s(form, "approvalRole") } })))) return { error: "Elige quién aprueba y en qué estado espera" };
    const guardField = s(form, "guardField"), guardOp = OPERATORS.find((o) => o.op === s(form, "guardOp"));
    if (guardField && !guardOp) return { error: "Hay una condición incompleta" };
    if (guardField && guardOp!.needsValue && s(form, "guardValue") === "") return { error: "Escribe el valor de la condición" };
    if (wf.transitions.some((t) => t.fromKey === from && t.toKey === to && t.label === s(form, "label"))) return { error: "Ese paso ya existe entre esos dos estados" };
    await ctx.db.workflow.update({
      where: { id: wf.id },
      data: {
        transitions: {
          create: {
            fromKey: s(form, "fromKey"), toKey: s(form, "toKey"), label: s(form, "label"), permission: permission || null,
            guard: guardField ? json({ all: [{ field: guardField, op: s(form, "guardOp"), value: s(form, "guardValue") }] }) : undefined,
            approval: threshold
              ? json({ when: { all: [{ field: s(form, "approvalField"), op: s(form, "approvalOp") || "gt", value: Number(s(form, "approvalValue")) }] }, role: s(form, "approvalRole"), pendingState: s(form, "pendingState") })
              : undefined,
            position: wf.transitions.length,
          },
        },
      },
    });
    await audit(ctx, "WorkflowChanged", "workflow", wf.id, { added: s(form, "label") });
    revalidatePath(`/studio/workflows/${wf.id}`);
    return { ok: "Transición agregada" };
  });
}

export async function deleteTransition(form: FormData) {
  const ctx = await actionContext("studio.manage");
  const wf = await ctx.db.workflow.findUnique({ where: { id: s(form, "workflowId") } });
  if (!wf) return revalidatePath("/studio/workflows");
  await ctx.db.workflow.update({ where: { id: wf.id }, data: { transitions: { deleteMany: { id: s(form, "transitionId") } } } });
  await audit(ctx, "WorkflowChanged", "workflow", wf.id, { removed: s(form, "transitionId") });
  revalidatePath(`/studio/workflows/${wf.id}`);
}

// ─── Automations / Business rules ───
export async function saveAutomation(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await actionContext("automations.manage", "automations");
    const trigger = s(form, "trigger");
    if (!EVENT_MAP.has(trigger)) return { error: "Evento inválido" };
    let conditions: unknown, actions: unknown;
    try {
      conditions = JSON.parse(s(form, "conditions") || '{"all":[]}');
      actions = JSON.parse(s(form, "actions") || "[]");
    } catch { return { error: "Definición inválida" }; }
    if (!Array.isArray(actions) || actions.length === 0) return { error: "Agrega al menos una acción" };
    if (!s(form, "name")) return { error: "Nombre obligatorio" };
    const group = (conditions ?? {}) as Record<string, unknown>;
    const list = (Array.isArray(group.any) ? group.any : Array.isArray(group.all) ? group.all : []) as { field?: string; op?: string; value?: unknown }[];
    for (const c of list) {
      if (!("field" in c)) continue;
      const op = OPERATORS.find((o) => o.op === c.op);
      if (!c.field || !op) return { error: "Hay una condición incompleta" };
      if (op.needsValue && String(c.value ?? "").trim() === "") return { error: "Escribe el valor de cada condición" };
      if (["gt", "gte", "lt", "lte"].includes(op.op) && !Number.isFinite(Number(c.value))) return { error: `"${c.value}" no es un número: escribe el valor sin puntos ni signos` };
    }
    const problem = await checkActions(ctx, EVENT_MAP.get(trigger)!.entityType, actions);
    if (problem) return { error: problem };
    const data = { name: s(form, "name"), description: s(form, "description") || null, kind: s(form, "kind") || "AUTOMATION", trigger, conditions: json(conditions), actions: json(actions) };
    const id = s(form, "id");
    if (id) await ctx.db.automation.update({ where: { id }, data });
    else await ctx.db.automation.create({ data: { ...data, organizationId: ctx.orgId } });
    await audit(ctx, id ? "AutomationUpdated" : "AutomationCreated", "automation", id || null, { name: data.name, trigger });
    redirect("/studio/automations");
  });
}

export async function toggleAutomation(form: FormData) {
  const ctx = await actionContext("automations.manage", "automations");
  const enabled = s(form, "enabled") === "1";
  const r = await ctx.db.automation.updateMany({ where: { id: s(form, "id"), enabled: !enabled }, data: { enabled } });
  if (r.count) await audit(ctx, enabled ? "AutomationEnabled" : "AutomationDisabled", "automation", s(form, "id"));
  revalidatePath("/studio/automations");
}

export async function deleteAutomation(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await actionContext("automations.manage", "automations");
    const a = await ctx.db.automation.findUniqueOrThrow({ where: { id: s(form, "id") } });
    await ctx.db.automation.delete({ where: { id: a.id } });
    await audit(ctx, "AutomationDeleted", "automation", a.id, { name: a.name });
    redirect("/studio/automations");
  });
}

// ─── Dashboards / templates ───
export async function saveDashboard(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await actionContext("studio.manage");
    const dash = await ctx.db.dashboard.findFirst({ where: { isDefault: true } });
    const widgets = form.getAll("widget").map((w) => JSON.parse(String(w)) as { type: string; metric?: string; title: string })
      .filter((w) => (w.type === "kpi" ? METRIC_MAP.has(w.metric ?? "") : ["insights", "approvals", "tasks"].includes(w.type)))
      .map(({ type, metric, title }) => ({ type, ...(metric ? { metric } : {}), title: String(title) }));
    if (dash) await ctx.db.dashboard.update({ where: { id: dash.id }, data: { widgets } });
    else await ctx.db.dashboard.create({ data: { organizationId: ctx.orgId, name: "Inicio", isDefault: true, widgets } });
    revalidatePath("/dashboard");
    revalidatePath("/studio/dashboards");
    return { ok: "Guardado. Ya se ve en Tableros → Mi día" };
  });
}

export async function saveDocTemplate(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await actionContext("studio.manage");
    const id = s(form, "id");
    const data = { name: s(form, "name"), entityType: s(form, "entityType"), body: String(form.get("body") ?? "") };
    if (!data.name || !data.body) return { error: "Nombre y contenido son obligatorios" };
    if (id) await ctx.db.documentTemplate.update({ where: { id }, data });
    else await ctx.db.documentTemplate.create({ data: { ...data, organizationId: ctx.orgId } });
    revalidatePath("/studio/templates");
    return { ok: "Plantilla guardada" };
  });
}
