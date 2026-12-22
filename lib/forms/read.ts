import { ValidationError } from "@/lib/apps/crm";
import { parseCo } from "@/lib/apps/sst/dates";
import type { ChecklistValue, FieldDef, FormDef, RowValue, Signature } from "./types";

const str = (v: FormDataEntryValue | null) => (typeof v === "string" ? v.trim() : "");

/** Lee los campos de un formato desde FormData con nombres `f.<campo>`; valida obligatorios. */
export function readFields(def: FormDef, form: FormData): Record<string, unknown> {
  const data: Record<string, unknown> = {};
  const errors: Record<string, string> = {};
  for (const f of def.fields) data[f.key] = readField(f, form);
  for (const f of def.fields) {
    if (!("required" in f) || !f.required) continue;
    const v = data[f.key];
    // Listas (trabajadores, opciones múltiples, filas, listas de verificación): obligatorias = al menos un elemento
    const empty = v === "" || v == null || (Array.isArray(v) && v.length === 0) || (typeof v === "object" && !Array.isArray(v) && Object.keys(v as object).length === 0);
    if (empty) errors[f.key] = f.type === "rows" ? `Agrega al menos una fila en «${f.label}»` : f.type === "employees" || f.type === "multi" ? `Elige al menos una opción en «${f.label}»` : f.type === "checklist" ? `Califica al menos un ítem de «${f.label}»` : `Completa «${f.label}»`;
  }
  if (Object.keys(errors).length) throw new ValidationError(errors);
  return data;
}

function readField(f: FieldDef, form: FormData): unknown {
  const n = `f.${f.key}`;
  switch (f.type) {
    case "number": {
      const s = str(form.get(n)).replace(",", ".");
      if (!s) return "";
      const x = Number(s);
      if (!Number.isFinite(x) || x < 0) throw new ValidationError({ [f.key]: `«${f.label}» debe ser un número` });
      return x;
    }
    case "date":
    case "datetime": {
      const s = str(form.get(n));
      if (s && !(f.type === "date" ? /^\d{4}-\d{2}-\d{2}$/ : /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?$/).test(s)) throw new ValidationError({ [f.key]: `«${f.label}» no es una fecha válida` });
      if (s && !parseCo(s)) throw new ValidationError({ [f.key]: `«${f.label}» no es una fecha válida` });
      return s;
    }
    case "select": {
      // Solo valores del catálogo: un valor inventado rompería los puntajes y los filtros
      const s = str(form.get(n));
      if (s && !f.options.some((o) => o.value === s)) throw new ValidationError({ [f.key]: `«${f.label}»: opción no válida` });
      return s;
    }
    case "multi": {
      const allowed = new Set(f.options.map((o) => o.value));
      return form.getAll(n).map(str).filter((x) => x && allowed.has(x));
    }
    case "employees":
      return form.getAll(n).map(str).filter(Boolean);
    case "checklist": {
      const out: ChecklistValue = {};
      f.items.forEach((_, i) => {
        const a = str(form.get(`${n}.${i}`)) as ChecklistValue[string]["a"];
        const obs = str(form.get(`${n}.${i}.obs`));
        if (a || obs) out[i] = { a: (["C", "NC", "NA"].includes(a) ? a : "") as ChecklistValue[string]["a"], ...(obs ? { obs } : {}) };
      });
      return out;
    }
    case "rows": {
      const rows: RowValue[] = [];
      for (let i = 0; i < 50; i++) {
        if (!f.columns.some((c) => form.has(`${n}.${i}.${c.key}`))) break;
        const r: RowValue = {};
        for (const c of f.columns) { const v = str(form.get(`${n}.${i}.${c.key}`)); if (v) r[c.key] = v; }
        if (Object.keys(r).length) rows.push(r);
      }
      return rows;
    }
    default:
      return str(form.get(n));
  }
}

/** Firmas enviadas desde el formulario: `sig.<rol>` (imagen PNG) y `sig.<rol>.name` */
export function readSignatures(def: FormDef, form: FormData, prev: Signature[] = [], by: string | null = null): Signature[] {
  const out = [...prev];
  for (const s of def.signatures ?? []) {
    const image = str(form.get(`sig.${s.role}`));
    const name = str(form.get(`sig.${s.role}.name`));
    if (!image) {
      if (name) throw new ValidationError({ sig: `Dibuja la firma de ${name} (${s.label}) o borra el nombre` });
      continue;
    }
    if (!image.startsWith("data:image/png;base64,") || image.length > 400_000) throw new ValidationError({ sig: "Firma no válida" });
    if (!name) throw new ValidationError({ sig: `Escribe el nombre de quien firma como ${s.label}` });
    // Una firma puesta no se reemplaza: para firmar de nuevo hay que cambiar el registro (las firmas se retiran) o anularlo
    const done = out.find((x) => x.role === s.role);
    if (done) throw new ValidationError({ sig: `${done.name} ya firmó como ${s.label}: esa firma no se puede reemplazar` });
    out.push({ role: s.role, label: s.label, name, image, signedAt: new Date().toISOString(), by });
  }
  return out;
}

/** JSON con las llaves ordenadas (Postgres reordena las llaves de los campos JSON). */
export const stableJson = (v: unknown): string =>
  Array.isArray(v) ? `[${v.map(stableJson).join(",")}]`
  : v && typeof v === "object" ? `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${stableJson((v as Record<string, unknown>)[k])}`).join(",")}}`
  : JSON.stringify(v ?? null);
