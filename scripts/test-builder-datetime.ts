import assert from "node:assert/strict";
import { formatFieldValue, validateField, type FieldDef } from "@/lib/core/custom-fields";
import { parseDateTimeKey } from "@/lib/core/parse";

/** Builder: la fecha y hora se guarda y se ve como se escribió, sin importar el formato ni la zona del servidor. */
const def = (type: string, options: unknown = []): FieldDef => ({ key: type, label: type, type, required: false, options, validation: {} });

function dates() {
  const at = "2026-12-28T16:00:00.000Z";
  const zone = process.env.TZ;
  // El resultado no depende de la zona del servidor (producción corre en Bogotá)
  for (const tz of ["America/Bogota", "UTC", "Asia/Tokyo"]) {
    process.env.TZ = tz;
    for (const s of ["2026-12-28 16:00", "2026-12-28T16:00", "28/12/2026 16:00", "28-12-2026, 4:00 p. m.", "2026-12-28 4:00 PM", "2026-12-28T16:00:00-05:00", "2026-12-28T21:00:00+00:00", at]) {
      assert.deepEqual(validateField(def("datetime"), s), [at, null], `${s} en ${tz}`);
    }
    assert.match(formatFieldValue(def("datetime"), at), /4:00\s*p/, tz);
  }
  if (zone === undefined) delete process.env.TZ; else process.env.TZ = zone;
  assert.equal(parseDateTimeKey("05/12/2026 16:00"), "2026-12-05T16:00:00.000Z", "día/mes, no mes/día");
  assert.equal(parseDateTimeKey("2026-12-28 12:00 a. m."), "2026-12-28T00:00:00.000Z");
  assert.equal(parseDateTimeKey("2026-12-28 12:30 pm"), "2026-12-28T12:30:00.000Z");
  assert.equal(parseDateTimeKey("2026-12-28"), "2026-12-28T00:00:00.000Z");
  for (const bad of ["", "ayer", "2026-02-30 10:00", "2026-12-28 25:00", "2026-12-28 10:75", "2026-12-28 16:00 pm"]) assert.equal(parseDateTimeKey(bad), null, bad);
  assert.match(String(validateField(def("datetime"), "ayer")[1]), /no es una fecha y hora válida/);
}

dates();
console.log("✓ Builder: fecha y hora");
