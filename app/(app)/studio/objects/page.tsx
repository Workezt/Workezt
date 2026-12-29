import Link from "@/components/plink";
import { requirePermission } from "@/lib/core/context";
import { CUSTOM_ICONS, entityType, lineType } from "@/lib/apps/custom-objects";
import { AppIcon } from "@/components/app-icons";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { btn, Card, Field, input, PageHeader } from "@/components/ui";
import { chainOf } from "@/lib/apps/custom-chain";
import { phasesOf } from "@/lib/apps/custom-phases";
import { relationOf } from "@/lib/core/custom-fields";
import { editCustomEntity, saveCustomEntity, saveObjectChain, saveObjectPhases } from "../../x/actions";

export const metadata = { title: "Objetos personalizados" };

export default async function CustomObjects() {
  const ctx = await requirePermission("studio.manage");
  const ents = await ctx.db.customEntity.findMany({ orderBy: { createdAt: "asc" } });
  const counts = await Promise.all(ents.map((e) => ctx.db.customRecord.count({ where: { entityKey: e.key } })));
  const fields = await ctx.db.customFieldDefinition.groupBy({ by: ["entityType"], where: { entityType: { startsWith: "x:" } }, _count: true });
  const titles = await ctx.db.customFieldDefinition.findMany({ where: { active: true, entityType: { in: ents.flatMap((e) => [entityType(e.key), lineType(e.key)]) } }, orderBy: { position: "asc" } });
  const flows = new Map((await ctx.db.workflow.findMany({ where: { isDefault: true, entityType: { in: ents.map((e) => entityType(e.key)) } }, include: { states: { orderBy: { position: "asc" } } } })).map((w) => [w.entityType, w.states]));
  const fc = (t: string) => fields.find((f) => f.entityType === t)?._count ?? 0;
  return (
    <>
      <PageHeader title="Objetos personalizados" crumbs={[{ label: "Builder", href: "/studio" }, { label: "Objetos" }]}
        subtitle="Crea entidades propias de la empresa (visitas técnicas, solicitudes internas, inspecciones…) con campos, líneas, flujo, permisos y automatizaciones. Aparecen como una app más en el inicio." />
      <div className="grid gap-6 lg:grid-cols-3">
        <div className="grid content-start gap-4 sm:grid-cols-2 lg:col-span-2">
          {ents.map((e, i) => (
            <Card key={e.id}>
              <div className="flex gap-3">
                <span className="grid h-12 w-12 shrink-0 place-items-center rounded-2xl border border-black/5 bg-white shadow-sm"><AppIcon name={e.icon} size={30} /></span>
                <div className="min-w-0 flex-1">
                  <p className="font-semibold">{e.labelPlural}{!e.active && <span className="ml-2 text-xs font-normal text-slate-500">Desactivado</span>}</p>
                  <p className="text-xs text-slate-500"><code>{entityType(e.key)}</code> · prefijo {e.prefix} · {counts[i]} registros</p>
                  <p className="mt-1 text-xs text-slate-500">{fc(entityType(e.key))} campos{e.hasLines ? ` · ${fc(lineType(e.key))} campos de línea` : ""}</p>
                  <div className="mt-3 flex flex-wrap gap-1.5">
                    {e.active && <Link href={`/x/${e.key}`} className={btn.small}>Abrir</Link>}
                    <Link href={`/studio/fields?entity=${encodeURIComponent(entityType(e.key))}`} className={btn.small}>Campos</Link>
                    <Link href="/studio/workflows" className={btn.small}>Flujo</Link>
                  </div>
                  <details className="mt-3 text-sm">
                    <summary className="cursor-pointer text-slate-600">Editar</summary>
                    <ActionForm action={editCustomEntity} className="mt-3 space-y-3">
                      <input type="hidden" name="id" value={e.id} /><input type="hidden" name="icon" value={e.icon} />
                      <Field label="Nombre *"><input name="label" required defaultValue={e.label} className={input} /></Field>
                      <Field label="Plural *"><input name="labelPlural" required defaultValue={e.labelPlural} className={input} /></Field>
                      <Field label="Título del registro"><select name="titleField" defaultValue={e.titleField ?? ""} className={input}><option value="">Solo el número</option>{titles.filter((f) => f.entityType === entityType(e.key)).map((f) => <option key={f.id} value={f.key}>{f.label}</option>)}</select></Field>
                      <label className="flex items-center gap-2"><input type="checkbox" name="active" defaultChecked={e.active} /> Activo (al quitarlo se oculta, sin borrar registros)</label>
                      <SubmitButton className={btn.small}>Guardar</SubmitButton>
                    </ActionForm>
                  </details>
                  <ChainSettingsForm ent={e} defs={titles.filter((f) => f.entityType === entityType(e.key))} states={(flows.get(entityType(e.key)) ?? []).filter((s) => s.key !== "canceled")} />
                  {e.hasLines && <PhaseSettingsForm ent={e} defs={titles.filter((f) => f.entityType === lineType(e.key))} />}
                </div>
              </div>
            </Card>
          ))}
          {ents.length === 0 && <p className="text-sm text-slate-400">Aún no hay objetos personalizados.</p>}
        </div>
        <Card title="Nuevo objeto">
          <ActionForm action={saveCustomEntity} className="space-y-3">
            <div className="grid grid-cols-2 gap-2">
              <Field label="Nombre *"><input name="label" required className={input} placeholder="Visita técnica" /></Field>
              <Field label="Plural *"><input name="labelPlural" required className={input} placeholder="Visitas técnicas" /></Field>
            </div>
            <Field label="Prefijo del número" hint="Opcional. Ejemplo: VT-00001"><input name="prefix" maxLength={5} className={input} placeholder="VT" /></Field>
            <Field label="Estados del flujo" hint="En orden, separados por coma. Se agrega «Cancelado»."><input name="states" className={input} placeholder="Programada, En curso, Realizada, Cerrada" /></Field>
            <Field label="Ícono">
              <div className="grid grid-cols-6 gap-1.5">
                {CUSTOM_ICONS.map((ic, i) => (
                  <label key={ic} className="grid cursor-pointer place-items-center rounded-lg border border-slate-200 p-1.5 has-[:checked]:border-[var(--ork-violet)] has-[:checked]:bg-[var(--ork-lavender)]/20">
                    <input type="radio" name="icon" value={ic} defaultChecked={i === 0} className="sr-only" /><AppIcon name={ic} size={24} />
                  </label>
                ))}
              </div>
            </Field>
            <label className="flex items-center gap-2 text-sm"><input type="checkbox" name="hasLines" /> Tiene líneas (detalle de productos, ítems…)</label>
            <SubmitButton className={btn.primary}>Crear y definir campos →</SubmitButton>
          </ActionForm>
        </Card>
      </div>
    </>
  );
}

type Defs = { key: string; label: string; type: string; required: boolean; options: unknown; validation: unknown }[];

/** Cómo se liga el objeto a pedidos y producción, y qué se retiene hasta que el registro esté liberado. */
function ChainSettingsForm({ ent, defs, states }: { ent: { id: string; key: string; label: string; settings: unknown }; defs: Defs; states: { key: string; label: string }[] }) {
  const c = chainOf(ent, defs);
  const to = (target: string) => defs.filter((d) => relationOf(d) === target);
  const pick = (name: "orderField" | "productionField" | "customerField" | "productField" | "quantityField", label: string, list: Defs) => (
    <Field label={label}><select name={name} defaultValue={c[name]} className={input}><option value="">Ninguno</option>{list.map((d) => <option key={d.key} value={d.key}>{d.label}</option>)}</select></Field>
  );
  return (
    <details className="mt-2 text-sm">
      <summary className="cursor-pointer text-slate-600">Conexión con ventas y producción</summary>
      {!to("sales_order").length && !to("production").length ? (
        <p className="mt-2 text-xs text-slate-500">Para conectarlo, primero crea en <Link href={`/studio/fields?entity=${encodeURIComponent(entityType(ent.key))}`} className="underline">Campos</Link> un campo de tipo Relación hacia «Pedido de venta» u «Orden de producción».</p>
      ) : (
        <ActionForm action={saveObjectChain} className="mt-3 space-y-3">
          <input type="hidden" name="id" value={ent.id} />
          <p className="text-xs text-slate-500">Qué campo guarda cada dato. Con esto, desde un pedido se crea «{ent.label}» con el cliente, el producto y la cantidad ya cargados.</p>
          {pick("orderField", "Pedido de venta", to("sales_order"))}
          {pick("productionField", "Orden de producción", to("production"))}
          {pick("customerField", "Cliente", to("customer"))}
          {pick("productField", "Producto", to("product"))}
          {pick("quantityField", "Cantidad", defs.filter((d) => d.type === "number"))}
          <fieldset className="space-y-1.5 border-t border-slate-100 pt-3">
            <legend className="sr-only">Liberación</legend>
            <p className="font-medium">Cuenta como liberado cuando está en</p>
            {states.map((s) => <label key={s.key} className="flex items-center gap-2"><input type="checkbox" name="released" value={s.key} defaultChecked={c.released.includes(s.key)} /> {s.label}</label>)}
          </fieldset>
          <div className="space-y-1.5 border-t border-slate-100 pt-3">
            <p className="font-medium">Mientras no esté liberado</p>
            <label className="flex items-center gap-2"><input type="checkbox" name="blockProduction" defaultChecked={c.blockProduction} /> No se puede terminar la orden de producción</label>
            <label className="flex items-center gap-2"><input type="checkbox" name="blockDelivery" defaultChecked={c.blockDelivery} /> No se puede despachar el pedido</label>
          </div>
          <Field label="Si el pedido no tiene registro" hint="Solo aplica a lo que marcaste arriba.">
            <select name="requireRecord" defaultValue={c.requireRecord} className={input}>
              <option value="no">Se permite terminar y despachar</option>
              <option value="made">Exigirlo a los productos con lista de materiales</option>
              <option value="all">Exigirlo a todos los productos</option>
            </select>
          </Field>
          <SubmitButton className={btn.small}>Guardar conexión</SubmitButton>
        </ActionForm>
      )}
    </details>
  );
}

/** Botones «Iniciar» y «Finalizar» fase: qué campo de línea guarda cada dato. */
function PhaseSettingsForm({ ent, defs }: { ent: { id: string; key: string; hasLines: boolean; settings: unknown }; defs: Defs }) {
  const p = phasesOf(ent, defs), of = (...types: string[]) => defs.filter((d) => types.includes(d.type));
  const pick = (name: "phaseField" | "startField" | "endField" | "userField", label: string, list: Defs) => (
    <Field label={label}><select name={name} defaultValue={p?.[name] ?? ""} className={input}><option value="">Ninguno</option>{list.map((d) => <option key={d.key} value={d.key}>{d.label}</option>)}</select></Field>
  );
  return (
    <details className="mt-2 text-sm">
      <summary className="cursor-pointer text-slate-600">Botones Iniciar y Finalizar fase</summary>
      {of("datetime").length < 2 || !of("text", "select").length ? (
        <p className="mt-2 text-xs text-slate-500">Crea primero en <Link href={`/studio/fields?entity=${encodeURIComponent(lineType(ent.key))}`} className="underline">Campos de línea</Link> el nombre de la fase (Texto o Lista) y dos de tipo Fecha y hora: inicio y fin.</p>
      ) : (
        <ActionForm action={saveObjectPhases} className="mt-3 space-y-3">
          <input type="hidden" name="id" value={ent.id} />
          <p className="text-xs text-slate-500">Cada fase queda en una línea, con la hora del servidor y quién la hizo. Para apagarlo, deja todo en «Ninguno».</p>
          {pick("phaseField", "Fase", of("text", "select"))}
          {pick("startField", "Inicio", of("datetime"))}
          {pick("endField", "Fin", of("datetime"))}
          {pick("userField", "Realizado por", of("user"))}
          <SubmitButton className={btn.small}>Guardar fases</SubmitButton>
        </ActionForm>
      )}
    </details>
  );
}
