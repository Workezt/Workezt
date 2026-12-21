import Link from "@/components/plink";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { opsOptions } from "@/components/ops";
import { btn, Card, Field, input } from "@/components/ui";
import { FUEL_TYPES, VEHICLE_DOCS } from "@/lib/apps/logistics";
import { dayKey } from "@/lib/apps/ops-shared";
import { saveVehicleAction } from "../actions";

type Vehicle = {
  id: string; plate: string; type: string;
  soatDue: Date | null; technicalReviewDue: Date | null; policyDue: Date | null; operationCardDue: Date | null; extinguisherDue: Date | null;
  brand: string | null; line: string | null; modelYear: number | null; color: string | null; engineNumber: string | null; vin: string | null;
  capacityKg: unknown; capacityM3: unknown; fuelType: string | null; ownership: string; ownerName: string | null; ownerDocument: string | null;
  propertyCardNumber: string | null; insurer: string | null; policyNumber: string | null; odometerKm: number | null; gpsProvider: string | null; gpsId: string | null;
};

const val = (v: unknown) => (v === null || v === undefined ? "" : String(v));

/** Ficha completa del vehículo: identificación, capacidad, propiedad, documentos, seguro, kilometraje y GPS. */
export function VehicleForm({ vehicle, cancelHref }: { vehicle?: Vehicle; cancelHref: string }) {
  const v = vehicle;
  const iso = (d: Date | null | undefined) => (d ? dayKey(d) : "");
  return (
    <ActionForm action={saveVehicleAction} className="max-w-6xl space-y-5">
      {v && <input type="hidden" name="id" value={v.id} />}
      <div className="grid items-start gap-5 lg:grid-cols-2">
        <div className="space-y-5">
          <Card title="Identificación">
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label="Placa *"><input name="plate" defaultValue={v?.plate} required className={`${input} uppercase`} /></Field>
              <Field label="Tipo"><select name="type" defaultValue={v?.type} className={input}>{opsOptions("vehicleType")}</select></Field>
              <Field label="Marca"><input name="brand" defaultValue={val(v?.brand)} placeholder="Chevrolet, Renault, Yamaha…" className={input} /></Field>
              <Field label="Línea / modelo"><input name="line" defaultValue={val(v?.line)} placeholder="NHR, Kangoo, NMAX…" className={input} /></Field>
              <Field label="Año del modelo"><input name="modelYear" type="number" min="1950" max="2100" defaultValue={val(v?.modelYear)} className={input} /></Field>
              <Field label="Color"><input name="color" defaultValue={val(v?.color)} className={input} /></Field>
              <Field label="Número de motor"><input name="engineNumber" defaultValue={val(v?.engineNumber)} className={`${input} uppercase`} /></Field>
              <Field label="VIN / número de chasis"><input name="vin" defaultValue={val(v?.vin)} className={`${input} uppercase`} /></Field>
              <Field label="Número de tarjeta de propiedad" className="sm:col-span-2"><input name="propertyCardNumber" defaultValue={val(v?.propertyCardNumber)} className={input} /></Field>
            </div>
          </Card>
          <Card title="Capacidad y combustible">
            <div className="grid gap-4 sm:grid-cols-3">
              <Field label="Carga máxima (kg)"><input name="capacityKg" type="number" min="0" step="0.01" defaultValue={val(v?.capacityKg)} className={input} /></Field>
              <Field label="Volumen (m³)"><input name="capacityM3" type="number" min="0" step="0.01" defaultValue={val(v?.capacityM3)} className={input} /></Field>
              <Field label="Combustible">
                <select name="fuelType" defaultValue={val(v?.fuelType)} className={input}>
                  <option value="">—</option>
                  {Object.entries(FUEL_TYPES).map(([k, label]) => <option key={k} value={k}>{label}</option>)}
                </select>
              </Field>
            </div>
          </Card>
          <Card title="Propiedad">
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label="El vehículo es" className="sm:col-span-2">
                <select name="ownership" defaultValue={v?.ownership ?? "PROPIO"} className={input}>
                  <option value="PROPIO">Propio de la empresa</option>
                  <option value="TERCERO">De un tercero (contratista, alquilado)</option>
                </select>
              </Field>
              <Field label="Propietario" hint="Obligatorio si es de un tercero"><input name="ownerName" defaultValue={val(v?.ownerName)} className={input} /></Field>
              <Field label="NIT o cédula del propietario"><input name="ownerDocument" defaultValue={val(v?.ownerDocument)} inputMode="numeric" className={input} /></Field>
            </div>
          </Card>
        </div>
        <div className="space-y-5">
          <Card title="Documentos y vencimientos">
            <div className="grid gap-4 sm:grid-cols-2">
              {VEHICLE_DOCS.map((d) => <Field key={d.key} label={`Vence ${d.label}`}><input type="date" name={d.key} defaultValue={iso(v?.[d.key])} className={input} /></Field>)}
            </div>
            <p className="mt-3 text-xs text-slate-400">Con el SOAT o la técnico-mecánica vencidos el vehículo no puede salir a ruta. Logística recibe un aviso 15 días antes de cada vencimiento.</p>
          </Card>
          <Card title="Seguro">
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label="Aseguradora"><input name="insurer" defaultValue={val(v?.insurer)} placeholder="Sura, Bolívar, Allianz…" className={input} /></Field>
              <Field label="Número de póliza"><input name="policyNumber" defaultValue={val(v?.policyNumber)} className={input} /></Field>
            </div>
          </Card>
          <Card title="Kilometraje y GPS">
            <div className="grid gap-4 sm:grid-cols-3">
              <Field label="Kilometraje actual"><input name="odometerKm" type="number" min="0" step="1" defaultValue={val(v?.odometerKm)} className={input} /></Field>
              <Field label="Proveedor de GPS"><input name="gpsProvider" defaultValue={val(v?.gpsProvider)} placeholder="Opcional" className={input} /></Field>
              <Field label="ID del GPS"><input name="gpsId" defaultValue={val(v?.gpsId)} placeholder="Opcional" className={input} /></Field>
            </div>
          </Card>
        </div>
      </div>
      <div className="flex gap-2">
        <SubmitButton className={btn.primary}>{v ? "Guardar ficha" : "Crear vehículo"}</SubmitButton>
        <Link href={cancelHref} className={btn.secondary}>Cancelar</Link>
      </div>
    </ActionForm>
  );
}
