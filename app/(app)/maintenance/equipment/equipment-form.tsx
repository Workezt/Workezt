import Link from "@/components/plink";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { opsOptions } from "@/components/ops";
import { btn, Card, Field, input } from "@/components/ui";
import { CRITICALITY, METER_UNITS } from "@/lib/apps/maintenance";
import { dayKey } from "@/lib/apps/ops-shared";
import { saveEquipment } from "../actions";

type Equipment = {
  id: string; code: string; name: string; type: string; location: string | null; workCenterId: string | null; moldId: string | null;
  brand: string | null; model: string | null; serial: string | null; supplierId: string | null; purchaseDate: Date | null; purchaseCost: unknown;
  warrantyEnd: Date | null; criticality: string; meterUnit: string | null; meterReading: unknown; notes: string | null;
};
type Option = { id: string; code?: string; name: string; active?: boolean };

/** Ficha del equipo por secciones: identificación, datos técnicos, compra y garantía, uso y notas. */
export function EquipmentForm({ equipment: e, centers, molds, suppliers, cancelHref }: { equipment?: Equipment; centers: Option[]; molds: Option[]; suppliers: Option[]; cancelHref: string }) {
  const day = (d: Date | null) => (d ? dayKey(d) : "");
  const n = (v: unknown) => (v === null || v === undefined ? "" : String(Number(v)));
  return (
    <ActionForm action={saveEquipment} className="max-w-6xl space-y-5">
      {e && <input type="hidden" name="id" value={e.id} />}
      <div className="grid items-start gap-5 lg:grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)]">
        <div className="space-y-5">
          <Card title="Identificación">
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label="Código *"><input name="code" defaultValue={e?.code} required placeholder="INY-01" className={input} /></Field>
              <Field label="Nombre *"><input name="name" defaultValue={e?.name} required placeholder="Inyectora Haitian 250" className={input} /></Field>
              <Field label="Tipo"><select name="type" defaultValue={e?.type ?? "MACHINE"} className={input}>{opsOptions("equipmentType")}</select></Field>
              <Field label="Qué tan crítico es" hint="Qué tanto frena la operación si se detiene">
                <select name="criticality" defaultValue={e?.criticality ?? "MEDIUM"} className={input}>
                  {Object.entries(CRITICALITY).map(([k, [label]]) => <option key={k} value={k}>{label}</option>)}
                </select>
              </Field>
              <Field label="Ubicación"><input name="location" defaultValue={e?.location ?? ""} placeholder="Planta 1, nave B" className={input} /></Field>
              <Field label="Máquina / centro de trabajo">
                <select name="workCenterId" defaultValue={e?.workCenterId ?? ""} className={input}>
                  <option value="">—</option>
                  {centers.filter((c) => c.active !== false || c.id === e?.workCenterId).map((c) => <option key={c.id} value={c.id}>{c.code} · {c.name}</option>)}
                </select>
              </Field>
              <Field label="Molde"><select name="moldId" defaultValue={e?.moldId ?? ""} className={input}><option value="">—</option>{molds.map((m) => <option key={m.id} value={m.id}>{m.code} · {m.name}</option>)}</select></Field>
            </div>
          </Card>
          <Card title="Datos técnicos">
            <div className="grid gap-4 sm:grid-cols-3">
              <Field label="Marca"><input name="brand" defaultValue={e?.brand ?? ""} className={input} /></Field>
              <Field label="Modelo"><input name="model" defaultValue={e?.model ?? ""} className={input} /></Field>
              <Field label="Número de serie"><input name="serial" defaultValue={e?.serial ?? ""} className={input} /></Field>
            </div>
          </Card>
          <Card title="Notas y ficha técnica">
            <textarea name="notes" rows={6} defaultValue={e?.notes ?? ""} placeholder="Capacidad, potencia, voltaje, lubricantes, recomendaciones del fabricante…" className={input} />
          </Card>
        </div>
        <div className="space-y-5">
          <Card title="Compra y garantía">
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label="Proveedor" className="sm:col-span-2">
                <select name="supplierId" defaultValue={e?.supplierId ?? ""} className={input}>
                  <option value="">— Sin proveedor —</option>
                  {suppliers.filter((s) => s.active !== false || s.id === e?.supplierId).map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
                </select>
              </Field>
              <Field label="Fecha de compra"><input type="date" name="purchaseDate" defaultValue={day(e?.purchaseDate ?? null)} className={input} /></Field>
              <Field label="Costo de compra"><input name="purchaseCost" type="number" min="0" step="any" defaultValue={n(e?.purchaseCost)} className={input} /></Field>
              <Field label="Garantía hasta" className="sm:col-span-2"><input type="date" name="warrantyEnd" defaultValue={day(e?.warrantyEnd ?? null)} className={input} /></Field>
            </div>
          </Card>
          <Card title="Uso (medidor)">
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label="Se mide en">
                <select name="meterUnit" defaultValue={e?.meterUnit ?? ""} className={input}>
                  <option value="">— No aplica —</option>
                  {Object.entries(METER_UNITS).map(([k, label]) => <option key={k} value={k}>{label}</option>)}
                </select>
              </Field>
              <Field label="Lectura actual"><input name="meterReading" type="number" min="0" step="any" defaultValue={n(e?.meterReading)} className={input} /></Field>
            </div>
          </Card>
        </div>
      </div>
      <div className="flex gap-2">
        <SubmitButton className={btn.primary}>{e ? "Guardar cambios" : "Crear equipo"}</SubmitButton>
        <Link href={cancelHref} className={btn.secondary}>Cancelar</Link>
      </div>
    </ActionForm>
  );
}
