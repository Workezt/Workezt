"use server";

import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { METRIC_MAP } from "@/lib/analytics/metrics";
import { actionContext } from "@/lib/core/context";
import { json } from "@/lib/core/db";
import { saveTransition, type TransitionInput } from "@/lib/apps/workflow-editor";
import { FIELD_TYPES, RELATION_TARGETS } from "@/lib/core/custom-fields";
import { checkActions } from "@/lib/core/automations";
import { OPERATORS, type Operator } from "@/lib/core/conditions";
import { CUSTOMIZABLE_ENTITIES } from "@/lib/core/entities";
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

/** Agrega una transición o, con `id`, guarda los cambios de una existente. */
export async function addTransition(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await actionContext("studio.manage");
    const workflowId = s(form, "workflowId"), id = s(form, "id") || undefined;
    let guard: TransitionInput["guard"] = null;
    if (form.get("guardKeep")) guard = "keep";
    else if (s(form, "conditions")) { try { guard = JSON.parse(s(form, "conditions")); } catch { return { error: "Hay una condición incompleta" }; } }
    else if (s(form, "guardField")) guard = { all: [{ field: s(form, "guardField"), op: s(form, "guardOp") as Operator, value: s(form, "guardValue") }] };
    const mode = s(form, "approvalMode") || (s(form, "approvalField") && s(form, "approvalValue") !== "" ? "when" : "none");
    if (!["none", "always", "when", "keep"].includes(mode)) return { error: "Elige cuándo se pide aprobación" };
    // Reservarla sin decir a quién la dejaría abierta a todos sin avisar
    if (form.get("rolesOn") === "on" && !form.getAll("roles").length) return { error: "Marca al menos un rol, o quita «Solo estos roles»" };
    await saveTransition(ctx, workflowId, {
      id, label: s(form, "label"), fromKey: s(form, "fromKey"), toKey: s(form, "toKey"), permission: s(form, "permission"), guard,
      approval: { mode: mode as TransitionInput["approval"]["mode"], field: s(form, "approvalField"), op: s(form, "approvalOp") || "gt", value: s(form, "approvalValue"), role: s(form, "approvalRole"), pendingState: s(form, "pendingState") },
      rules: {
        roles: form.getAll("roles").map(String), ask: form.getAll("ask").map(String), forbidSelf: form.get("forbidSelf") === "on",
        ...(form.get("linesOn") === "on" ? { lines: { field: s(form, "lineField") || undefined, value: s(form, "lineValue"), required: form.getAll("lineRequired").map(String) } } : {}),
      },
    });
    revalidatePath(`/studio/workflows/${workflowId}`);
    return { ok: id ? "Transición guardada" : "Transición agregada" };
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
