import { notFound } from "next/navigation";
import { requirePermission } from "@/lib/core/context";
import { describe, type ConditionGroup } from "@/lib/core/conditions";
import type { TransitionApproval } from "@/lib/core/workflow";
import { findField, guardFields, hasRelations, simpleGroup } from "@/lib/apps/workflow-editor";
import { formRelations } from "@/lib/apps/custom-objects";
import { namesFor } from "@/lib/core/condition-names";
import { fieldOptions, getFieldDefs } from "@/lib/core/custom-fields";
import { orgPeople } from "@/lib/core/members";
import { ASKABLE, rulesOf } from "@/lib/core/transition-rules";
import { EditTransition, TransitionForm, type EditableTransition, type EditorData } from "@/components/transition-form";
import { ACTION_TYPES } from "@/lib/core/automations";
import { getEntity } from "@/lib/core/entities";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { Badge, btn, Card, Field, input, PageHeader } from "@/components/ui";
import { getModule } from "@/lib/modules/registry";
import { addState, deleteTransition, renameState } from "../../actions";

const COLORS = ["slate", "blue", "indigo", "violet", "emerald", "amber", "rose", "cyan"];
const COLOR_NAME: Record<string, string> = { slate: "Gris", blue: "Azul", indigo: "Índigo", violet: "Violeta", emerald: "Verde", amber: "Ámbar", rose: "Rojo", cyan: "Cian" };

export default async function WorkflowEditor({ params }: PageProps<"/studio/workflows/[id]">) {
  const ctx = await requirePermission("studio.manage");
  const { id } = await params;
  const wf = await ctx.db.workflow.findUnique({ where: { id }, include: { states: { orderBy: { position: "asc" } }, transitions: { orderBy: { position: "asc" } } } });
  if (!wf) notFound();
  const roles = await ctx.db.role.findMany();
  const entity = getEntity(wf.entityType);
  const custom = wf.entityType.startsWith("x:");
  const fields = await guardFields(ctx, wf.entityType);
  const defs = fields.flatMap((f) => (f.def ? [f.def] : [])), guards = wf.transitions.flatMap((t) => [t.guard as ConditionGroup | null, (t.approval as TransitionApproval | null)?.when ?? null]);
  const [names, people, lineDefs, relations] = await Promise.all([
    namesFor(ctx, wf.entityType, guards), orgPeople(ctx), custom ? getFieldDefs(ctx.db, `${wf.entityType}:line`) : [],
    hasRelations(fields) ? formRelations(ctx, defs, guards.flatMap((g) => [...(g?.all ?? []), ...(g?.any ?? [])]).flatMap((c) => ("field" in c ? [{ [c.field.replace(/^customFields\./, "")]: c.value }] : []))) : {},
  ]);
  const own = wf.entityType.startsWith("x:") ? [] : getModule(entity.module)?.permissions ?? [];
  const permissions = own.some((p) => p.key === entity.writePermission) ? own : [{ key: entity.writePermission, label: "Quien puede editar estos registros" }, ...own];
  const label = (k: string) => k === "*" ? "Cualquiera" : wf.states.find((s) => s.key === k)?.label ?? k;
  const lineLabel = (k: string) => lineDefs.find((d) => d.key === k)?.label ?? k;
  const lineOption = (k: string, v?: string) => { const d = lineDefs.find((x) => x.key === k); return (d && fieldOptions(d).find((o) => o.value === v)?.label) ?? v; };
  const roleName = (k: string) => roles.find((r) => r.key === k)?.name ?? k;
  const data: EditorData = {
    workflowId: wf.id, states: wf.states.map(({ key, label }) => ({ key, label })), roles: roles.map(({ key, name }) => ({ key, name })), permissions: permissions.map(({ key, label }) => ({ key, label })), fields,
    askable: custom ? defs.filter((d) => ASKABLE.includes(d.type)).map(({ key, label }) => ({ key, label })) : [],
    lineDefs: lineDefs.map(({ key, label, type, required, options, validation }) => ({ key, label, type, required, options, validation })), users: people.filter((x) => x.active).map(({ id, name }) => ({ id, name })), relations,
  };
  const editing = (t: (typeof wf.transitions)[number]): EditableTransition => {
    const ap = t.approval as TransitionApproval | null, when = simpleGroup(ap?.when), one = when?.mode === "all" && when.list.length === 1 && ["gt", "gte"].includes(when.list[0].op) && findField(fields, when.list[0].field) ? when.list[0] : null, guard = simpleGroup(t.guard as ConditionGroup | null);
    return {
      id: t.id, label: t.label, fromKey: t.fromKey, toKey: t.toKey, permission: t.permission ?? "", guard: guard && { ...guard, list: guard.list.map((c) => ({ ...c, field: findField(fields, c.field)?.key ?? c.field })) }, guardText: describe(t.guard as ConditionGroup | null, names), rules: rulesOf(t),
      approval: !ap ? { mode: "none" } : { role: ap.role, pendingState: ap.pendingState, ...(when && !when.list.length ? { mode: "always" } : one ? { mode: "when", field: findField(fields, one.field)!.key, op: one.op, value: String(one.value) } : { mode: "keep", text: describe(ap.when, names) }) },
    };
  };
  const editable = ctx.flags.has("studio.workflow_editor");

  return (
    <>
      <PageHeader title={wf.name} crumbs={[{ label: "Builder", href: "/studio" }, { label: "Flujos", href: "/studio/workflows" }, { label: wf.name }]} subtitle={wf.entityType.startsWith("x:") ? "Objeto personalizado" : entity.labelPlural} />
      <div className="grid gap-6 lg:grid-cols-3">
        <div className="space-y-6 lg:col-span-2">
          <Card title="Estados">
            <div className="flex flex-wrap gap-2">
              {wf.states.map((s) => <Badge key={s.id} tone={s.color}>{s.label}{s.isInitial ? " · inicial" : ""}{s.isFinal ? " · final" : ""}</Badge>)}
            </div>
            {editable && (
              <details className="mt-4 text-sm">
                <summary className="cursor-pointer text-slate-600">Cambiar nombre, color u orden</summary>
                <div className="mt-3 space-y-2">
                  {wf.states.map((s, i) => (
                    <ActionForm key={s.id} action={renameState} className="flex flex-wrap items-center gap-2">
                      <input type="hidden" name="workflowId" value={wf.id} /><input type="hidden" name="stateId" value={s.id} />
                      <input name="label" required defaultValue={s.label} aria-label={`Nombre de ${s.label}`} className={`${input} max-w-52`} />
                      <select name="color" defaultValue={s.color} aria-label={`Color de ${s.label}`} className={`${input} max-w-32`}>{[...new Set([s.color, ...COLORS])].map((c) => <option key={c} value={c}>{COLOR_NAME[c] ?? c}</option>)}</select>
                      <select key={i} name="position" defaultValue={i + 1} aria-label={`Lugar de ${s.label}`} className={`${input} max-w-20`}>{wf.states.map((x, n) => <option key={x.id} value={n + 1}>{n + 1}</option>)}</select>
                      <SubmitButton className={btn.small}>Guardar</SubmitButton>
                      <SubmitButton name="move" value="up" className={btn.small} disabled={i === 0} pendingText="…"><span aria-hidden="true">↑</span><span className="sr-only">Subir {s.label}</span></SubmitButton>
                      <SubmitButton name="move" value="down" className={btn.small} disabled={i === wf.states.length - 1} pendingText="…"><span aria-hidden="true">↓</span><span className="sr-only">Bajar {s.label}</span></SubmitButton>
                    </ActionForm>
                  ))}
                </div>
              </details>
            )}
          </Card>
          <Card title="Transiciones" padded={false}>
            <ul className="divide-y divide-slate-100">
              {wf.transitions.map((t) => {
                const ap = t.approval as TransitionApproval | null, rules = rulesOf(t);
                return (
                  <li key={t.id} className="px-5 py-3 text-sm">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-medium">{t.label}</span>
                      <span className="text-slate-500">{label(t.fromKey)} → {label(t.toKey)}</span>
                      {t.permission && <Badge>{permissions.find((p) => p.key === t.permission)?.label ?? t.permission}</Badge>}
                      {editable && <form action={deleteTransition} className="ml-auto"><input type="hidden" name="workflowId" value={wf.id} /><input type="hidden" name="transitionId" value={t.id} /><button className="text-xs text-rose-600 hover:underline">Eliminar</button></form>}
                    </div>
                    {t.guard && <p className="mt-1 text-xs text-slate-500">Condición: {describe(t.guard as ConditionGroup, names)}</p>}
                    {ap && <p className="mt-1 text-xs text-amber-700">Aprobación de <b>{roleName(ap.role)}</b> {simpleGroup(ap.when)?.list.length === 0 ? "siempre" : `si ${describe(ap.when, names)}`} → espera en “{label(ap.pendingState)}”</p>}
                    {!!rules.roles?.length && <p className="mt-1 text-xs text-slate-500">Solo: {rules.roles.map(roleName).join(", ")}</p>}
                    {!!rules.ask?.length && <p className="mt-1 text-xs text-slate-500">Pide: {rules.ask.map((k) => defs.find((d) => d.key === k)?.label ?? k).join(", ")}</p>}
                    {rules.lines && <p className="mt-1 text-xs text-slate-500">Exige una línea{rules.lines.field ? ` con ${lineLabel(rules.lines.field)} «${lineOption(rules.lines.field, rules.lines.value)}»` : ""}{rules.lines.required.length ? ` y ${rules.lines.required.map(lineLabel).join(", ")}` : ""}</p>}
                    {rules.forbidSelf && <p className="mt-1 text-xs text-amber-700">Quien la solicita no puede aprobarla.</p>}
                    {Array.isArray(t.actions) && t.actions.length > 0 && <p className="mt-1 text-xs text-slate-500">Acciones: {(t.actions as { type: string }[]).map((a) => ACTION_TYPES.find((x) => x.type === a.type)?.label ?? a.type).join(", ")}</p>}
                    {editable && <EditTransition data={data} transition={editing(t)} />}
                  </li>
                );
              })}
            </ul>
          </Card>
        </div>
        {editable && (
          <div className="space-y-6">
            <Card title="Agregar transición">
              <TransitionForm data={data} />
            </Card>
            <Card title="Agregar estado">
              <ActionForm action={addState} className="space-y-3">
                <input type="hidden" name="workflowId" value={wf.id} />
                <Field label="Nombre *"><input name="label" required className={input} /></Field>
                <Field label="Color"><select name="color" className={input}>{COLORS.map((c) => <option key={c} value={c}>{COLOR_NAME[c]}</option>)}</select></Field>
                {/* Por defecto antes de los estados finales, no detrás de Cerrado y Cancelado */}
                <Field label="Después de"><select key={wf.states.length} name="after" defaultValue={wf.states.findLast((s) => !s.isFinal)?.key} className={input}>{wf.states.map((s) => <option key={s.key} value={s.key}>{s.label}</option>)}</select></Field>
                <label className="flex items-center gap-2 text-sm"><input type="checkbox" name="isFinal" /> Estado final</label>
                <SubmitButton className={btn.secondary}>Agregar estado</SubmitButton>
              </ActionForm>
            </Card>
          </div>
        )}
      </div>
    </>
  );
}
