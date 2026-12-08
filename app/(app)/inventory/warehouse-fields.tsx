import { Field, input } from "@/components/ui-base";

export type WarehouseKinds = Record<string, string>;

/** Datos de un almacén: los mismos al crear y al editar. */
export function WarehouseFields({ kinds, value, people, canAssign = false }: {
  kinds: WarehouseKinds; value?: { name: string; kind: string; address: string | null; contact: string | null; receiverIds?: string[] };
  /** Personas activas que pueden ser responsables de recibir (sin la lista no se muestra el campo) */
  people?: { id: string; name: string }[];
  /** Puede cambiar quién recibe (administra usuarios o ya es responsable). Al crear, siempre. */
  canAssign?: boolean;
}) {
  const editable = !value || canAssign;
  const chosen = new Set(value?.receiverIds ?? []);
  return (
    <>
      <Field label="Nombre *"><input name="name" required maxLength={80} defaultValue={value?.name} className={input} placeholder="Bodega Barranquilla" /></Field>
      <Field label="Tipo" hint="Lo que esté en «Averías y cuarentena» no se puede vender."><select name="kind" defaultValue={value?.kind ?? "STANDARD"} className={input}>{Object.entries(kinds).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></Field>
      <Field label="Dirección"><input name="address" maxLength={200} defaultValue={value?.address ?? ""} className={input} placeholder="Opcional" /></Field>
      <Field label="Responsable y teléfono"><input name="contact" maxLength={120} defaultValue={value?.contact ?? ""} className={input} placeholder="Opcional" /></Field>
      {people && (
        <fieldset className="sm:col-span-2">
          <legend className="mb-1 block text-xs font-medium text-slate-600">Quién recibe en esta bodega</legend>
          {editable ? (
            <>
              <input type="hidden" name="receivers" value="1" />
              <div className="flex max-h-40 flex-wrap gap-2 overflow-y-auto">
                {people.map((p) => (
                  <label key={p.id} className="flex cursor-pointer items-center gap-1.5 rounded-full border border-stone-300 px-3 py-1 text-sm has-checked:border-[var(--ork-violet)] has-checked:bg-[var(--ork-lavender)]/30">
                    <input type="checkbox" name="receiverIds" value={p.id} defaultChecked={chosen.has(p.id)} className="accent-[var(--ork-violet)]" />{p.name}
                  </label>
                ))}
              </div>
            </>
          ) : <p className="text-sm">{people.filter((p) => chosen.has(p.id)).map((p) => p.name).join(", ") || "Cualquiera con permiso de inventario"}</p>}
          <p className="mt-1 text-xs text-slate-400">{editable ? "Solo estas personas confirman lo que llega de otra bodega. Si no eliges a nadie, lo confirma cualquiera con permiso de inventario." : "Solo un administrador de usuarios o quien ya recibe aquí puede cambiarlo."}</p>
        </fieldset>
      )}
      {!value && <Field label="Código" hint="Opcional: si lo dejas vacío, se crea a partir del nombre."><input name="code" maxLength={6} className={`${input} uppercase`} placeholder="BAQ" /></Field>}
    </>
  );
}
