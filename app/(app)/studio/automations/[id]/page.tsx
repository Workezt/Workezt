import { notFound } from "next/navigation";
import { requireModule } from "@/lib/core/context";
import { OPERATORS, type Condition, type ConditionGroup } from "@/lib/core/conditions";
import { EVENTS } from "@/lib/core/event-catalog";
import { ACTION_TYPES, type ActionSpec } from "@/lib/core/automations";
import { ENTITIES } from "@/lib/core/entities";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { btn, Card, Field, input, PageHeader } from "@/components/ui";
import { deleteAutomation, saveAutomation } from "../../actions";
import { AutomationBuilder } from "./builder";

export default async function AutomationEditor({ params }: PageProps<"/studio/automations/[id]">) {
  const ctx = await requireModule("automations", "automations.manage");
  const { id } = await params;
  const existing = id === "new" ? null : await ctx.db.automation.findUnique({ where: { id } });
  if (id !== "new" && !existing) notFound();
  const [roles, defs, workflows, objects] = await Promise.all([ctx.db.role.findMany({ orderBy: { name: "asc" } }), ctx.db.customFieldDefinition.findMany({ where: { active: true } }),
    ctx.db.workflow.findMany({ where: { isDefault: true }, include: { states: { orderBy: { position: "asc" } } } }), ctx.db.customEntity.findMany({ where: { active: true } })]);

  // Solo eventos de apps activas (o del Core)
  const events = EVENTS.filter((e) => !e.module || ctx.hasModule(e.module));
  const fieldsByEntity: Record<string, { value: string; label: string }[]> = {};
  for (const e of Object.values(ENTITIES)) {
    fieldsByEntity[e.type] = [
      ...e.fields.map((f) => ({ value: f.key, label: f.label })),
      ...(e.hasWorkflow ? [{ value: "status", label: "Estado" }] : []),
      ...defs.filter((d) => d.entityType === e.type).map((d) => ({ value: `customFields.${d.key}`, label: `${d.label} (personalizado)` })),
    ];
  }
  if (fieldsByEntity.nonconformity) fieldsByEntity.nonconformity.push({ value: "severity", label: "Severidad" });
  if (fieldsByEntity.product) fieldsByEntity.product.push({ value: "event.stock", label: "Evento: existencia" });

  // Objetos de Builder: comparten evento; se distinguen por la condición "Objeto"
  const objectName = new Map(objects.map((o) => [`x:${o.key}`, o.label]));
  const objectFields = defs.filter((d) => objectName.has(d.entityType));
  fieldsByEntity.custom = [{ value: "entityKey", label: "Objeto (clave)" }, { value: "number", label: "Número" }, ...objectFields.map((d) => ({ value: `customFields.${d.key}`, label: `${d.label} (${objectName.get(d.entityType)})` }))];
  const statesByEntity: Record<string, { value: string; label: string }[]> = { custom: [] };
  for (const w of workflows) {
    const list = w.states.map((x) => ({ value: x.key, label: x.label }));
    if (w.entityType.startsWith("x:")) { if (objectName.has(w.entityType)) statesByEntity.custom.push(...list.filter((x) => !statesByEntity.custom.some((y) => y.value === x.value)).map((x) => ({ ...x, label: `${x.label} (${objectName.get(w.entityType)})` }))); }
    else statesByEntity[w.entityType] = list;
  }
  const customByEntity: Record<string, { value: string; label: string }[]> = { custom: objectFields.map((d) => ({ value: d.key, label: `${d.label} (${objectName.get(d.entityType)})` })) };
  for (const d of defs) if (!d.entityType.startsWith("x:")) (customByEntity[d.entityType] ??= []).push({ value: d.key, label: d.label });

  const cg = (existing?.conditions ?? { all: [] }) as ConditionGroup;
  const mode = cg.any?.length ? "any" : "all";
  const conditions = ((mode === "any" ? cg.any : cg.all) ?? []).filter((c): c is Condition => "field" in c);

  return (
    <>
      <PageHeader title={existing ? existing.name : "Nueva regla / automatización"} crumbs={[{ label: "Builder", href: "/studio" }, { label: "Automatizaciones", href: "/studio/automations" }, { label: existing ? "Editar" : "Nueva" }]} />
      <Card className="max-w-3xl">
        <ActionForm action={saveAutomation} className="space-y-6">
          {existing && <input type="hidden" name="id" value={existing.id} />}
          <div className="grid gap-4 sm:grid-cols-3">
            <Field label="Nombre *"><input name="name" required defaultValue={existing?.name} className={input} /></Field>
            <Field label="Tipo"><select name="kind" defaultValue={existing?.kind ?? "AUTOMATION"} className={input}><option value="RULE">Regla de negocio</option><option value="AUTOMATION">Automatización</option></select></Field>
            <Field label="Descripción"><input name="description" defaultValue={existing?.description ?? ""} className={input} /></Field>
          </div>
          <AutomationBuilder
            events={events.map((e) => ({ type: e.type, label: e.label, entityType: e.entityType }))}
            fieldsByEntity={fieldsByEntity}
            statesByEntity={statesByEntity}
            customByEntity={customByEntity}
            operators={OPERATORS}
            actionTypes={ACTION_TYPES.map((a) => ({ value: a.type, label: a.label }))}
            roles={roles.map((r) => ({ value: r.key, label: r.name }))}
            initial={{ trigger: existing?.trigger ?? "", mode, conditions, actions: (existing?.actions ?? []) as ActionSpec[] as never }}
          />
          <SubmitButton className={btn.primary}>Guardar</SubmitButton>
        </ActionForm>
        {existing && (
          <details className="mt-6 text-sm">
            <summary className="cursor-pointer text-[var(--ork-pink)]">Eliminar regla</summary>
            <ActionForm action={deleteAutomation} className="mt-2"><input type="hidden" name="id" value={existing.id} /><SubmitButton className={btn.danger} pendingText="Eliminando…">Confirmar eliminación</SubmitButton></ActionForm>
          </details>
        )}
      </Card>
    </>
  );
}
