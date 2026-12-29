import { requirePermission } from "@/lib/core/context";
import { CUSTOMIZABLE_ENTITIES } from "@/lib/core/entities";
import { FIELD_TYPES, fieldOptions, relationOf, RELATION_TARGETS } from "@/lib/core/custom-fields";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { Badge, btn, Card, Field, input, PageHeader } from "@/components/ui";
import { editField, saveField, toggleField } from "../actions";

export const metadata = { title: "Campos personalizados" };
const TYPE = Object.fromEntries(FIELD_TYPES.map((t) => [t.type, t.label]));

export default async function Fields({ searchParams }: PageProps<"/studio/fields">) {
  const ctx = await requirePermission("studio.manage");
  const { entity } = await searchParams;
  const customs = await ctx.db.customEntity.findMany({ where: { active: true }, orderBy: { createdAt: "asc" } });
  const entities = [
    ...customs.flatMap((c) => [
      { type: `x:${c.key}`, labelPlural: `${c.labelPlural} (objeto)`, label: c.label },
      ...(c.hasLines ? [{ type: `x:${c.key}:line`, labelPlural: `${c.labelPlural} · líneas`, label: `${c.label} · línea` }] : []),
    ]),
    ...CUSTOMIZABLE_ENTITIES.filter((e) => ctx.hasModule(e.module)),
  ];
  const defs = await ctx.db.customFieldDefinition.findMany({ orderBy: [{ entityType: "asc" }, { position: "asc" }] });
  return (
    <>
      <PageHeader title="Campos personalizados" crumbs={[{ label: "Builder", href: "/studio" }, { label: "Campos" }]} subtitle="Aparecen solos en formularios, listas, importación y automatizaciones." />
      <div className="grid gap-6 lg:grid-cols-3">
        <div className="space-y-4 lg:col-span-2">
          {entities.map((e) => {
            const list = defs.filter((d) => d.entityType === e.type);
            return (
              <Card key={e.type} title={e.labelPlural} padded={false}>
                {list.length === 0 ? <p className="px-5 py-4 text-sm text-slate-400">Sin campos personalizados.</p> : (
                  <ul className="divide-y divide-slate-100">
                    {list.map((d) => (
                      <li key={d.id} className={`flex flex-wrap items-center gap-2 px-5 py-2.5 text-sm ${d.active ? "" : "opacity-50"}`}>
                        <span className="font-medium">{d.label}</span>
                        <Badge tone="blue">{TYPE[d.type]}</Badge>
                        {d.type === "relation" && <span className="text-xs text-slate-500">{RELATION_TARGETS.find((t) => t.key === relationOf(d))?.label}</span>}
                        {d.required && <Badge tone="amber">Obligatorio</Badge>}
                        {fieldOptions(d).length > 0 && <span className="text-xs text-slate-500">{fieldOptions(d).map((o) => o.label).join(", ")}</span>}
                        <form action={toggleField} className="ml-auto"><input type="hidden" name="id" value={d.id} /><button className={btn.ghost}>{d.active ? "Desactivar" : "Activar"}</button></form>
                        <details className="w-full">
                          <summary className="cursor-pointer text-xs text-slate-500">Editar</summary>
                          <ActionForm action={editField} className="mt-3 grid gap-3 sm:grid-cols-2">
                            <input type="hidden" name="id" value={d.id} />
                            <Field label="Etiqueta *"><input name="label" required defaultValue={d.label} className={input} /></Field>
                            <Field label="Ayuda"><input name="helpText" defaultValue={d.helpText ?? ""} className={input} /></Field>
                            {(d.type === "select" || d.type === "multiselect") && <Field label="Opciones" hint="Una por línea."><textarea name="options" rows={4} defaultValue={fieldOptions(d).map((o) => `${o.value}:${o.label}`).join("\n")} className={input} /></Field>}
                            <Field label="Orden"><input name="position" type="number" min={1} defaultValue={d.position + 1} className={input} /></Field>
                            <label className="flex items-center gap-2"><input type="checkbox" name="required" defaultChecked={d.required} /> Obligatorio</label>
                            <div className="sm:col-span-2"><SubmitButton className={btn.small}>Guardar campo</SubmitButton></div>
                          </ActionForm>
                        </details>
                      </li>
                    ))}
                  </ul>
                )}
              </Card>
            );
          })}
        </div>
        <Card title="Nuevo campo">
          <ActionForm action={saveField} className="space-y-3">
            <Field label="Dónde va"><select name="entityType" defaultValue={typeof entity === "string" ? entity : undefined} className={input}>{entities.map((e) => <option key={e.type} value={e.type}>{e.label}</option>)}</select></Field>
            <Field label="Etiqueta *"><input name="label" required className={input} placeholder="Zona comercial" /></Field>
            <Field label="Tipo"><select name="type" className={input}>{FIELD_TYPES.map((t) => <option key={t.type} value={t.type}>{t.label}</option>)}</select></Field>
            <Field label="Relación con (tipo Relación)"><select name="relationTarget" className={input}>{RELATION_TARGETS.map((t) => <option key={t.key} value={t.key}>{t.label}{t.chain ? " (solo objetos)" : ""}</option>)}</select></Field>
            <Field label="Opciones (listas)" hint="Una por línea. Formato valor:Etiqueta o solo Etiqueta."><textarea name="options" rows={3} className={input} /></Field>
            <details className="space-y-3 text-sm"><summary className="cursor-pointer text-slate-600">Validaciones (opcional)</summary>
            <div className="grid grid-cols-2 gap-2">
              <Field label="Mínimo"><input name="min" type="number" className={input} /></Field>
              <Field label="Máximo"><input name="max" type="number" className={input} /></Field>
            </div>
            <Field label="Longitud máxima"><input name="maxLength" type="number" className={input} /></Field>
            <Field label="Patrón (regex)"><input name="pattern" className={input} placeholder="^[A-Z]{3}-\d+$" /></Field>
            <Field label="Mensaje si no cumple el patrón"><input name="patternMessage" className={input} /></Field>
            </details>
            <Field label="Ayuda"><input name="helpText" className={input} /></Field>
            <label className="flex items-center gap-2 text-sm"><input type="checkbox" name="required" /> Obligatorio</label>
            <SubmitButton className={btn.primary}>Crear campo</SubmitButton>
          </ActionForm>
        </Card>
      </div>
    </>
  );
}
