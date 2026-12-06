import { Field, input } from "@/components/ui-base";

export type WarehouseKinds = Record<string, string>;

/** Datos de un almacén: los mismos al crear y al editar. */
export function WarehouseFields({ kinds, value }: { kinds: WarehouseKinds; value?: { name: string; kind: string; address: string | null; contact: string | null } }) {
  return (
    <>
      <Field label="Nombre *"><input name="name" required maxLength={80} defaultValue={value?.name} className={input} placeholder="Bodega Barranquilla" /></Field>
      <Field label="Tipo" hint="Lo que esté en «Averías y cuarentena» no se puede vender."><select name="kind" defaultValue={value?.kind ?? "STANDARD"} className={input}>{Object.entries(kinds).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></Field>
      <Field label="Dirección"><input name="address" maxLength={200} defaultValue={value?.address ?? ""} className={input} placeholder="Opcional" /></Field>
      <Field label="Responsable y teléfono"><input name="contact" maxLength={120} defaultValue={value?.contact ?? ""} className={input} placeholder="Opcional" /></Field>
      {!value && <Field label="Código" hint="Opcional: si lo dejas vacío, se crea a partir del nombre."><input name="code" maxLength={6} className={`${input} uppercase`} placeholder="BAQ" /></Field>}
    </>
  );
}
