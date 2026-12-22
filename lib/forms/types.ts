/**
 * Motor de formatos compartido (SG-SST, Calidad…). Un formato es una definición de campos; la app lo
 * diligencia, lo lista, lo imprime en blanco o diligenciado y lo firma. Los registros guardan las
 * respuestas en un JSON, así que agregar o ajustar un formato no exige migrar la base de datos.
 */

export type Opt = { value: string; label: string };
export type Column = { key: string; label: string; type?: "text" | "number" | "date"; options?: string[] };

/** Catálogos de la empresa que un campo puede referenciar (se guarda el id). */
export type LookupSource = "process" | "customer" | "supplier";
export type Lookups = Partial<Record<LookupSource, Opt[]>>;

export type FieldDef =
  | { key: string; label: string; type: "text" | "textarea" | "date" | "datetime" | "number"; required?: boolean; hint?: string; wide?: boolean; section?: string }
  | { key: string; label: string; type: "select"; options: Opt[]; required?: boolean; hint?: string; wide?: boolean; section?: string }
  | { key: string; label: string; type: "multi"; options: Opt[]; required?: boolean; hint?: string; wide?: boolean; section?: string }
  /** Trabajador de Talento humano (se guarda employeeId del registro si es el campo `employee`) */
  | { key: string; label: string; type: "employee"; required?: boolean; hint?: string; wide?: boolean; section?: string }
  /** Varios trabajadores (asistentes, participantes, expuestos) */
  | { key: string; label: string; type: "employees"; required?: boolean; hint?: string; wide?: boolean; section?: string }
  /** Registro de un catálogo de la empresa: proceso del SGC, cliente o proveedor */
  | { key: string; label: string; type: "lookup"; source: LookupSource; required?: boolean; hint?: string; wide?: boolean; section?: string }
  /** Lista de verificación: cada ítem se califica Cumple / No cumple / No aplica, con observación */
  | { key: string; label: string; type: "checklist"; items: string[]; required?: boolean; hint?: string; wide?: boolean; section?: string }
  /** Tabla de filas libres (elementos entregados, pasos de la tarea, compromisos…) */
  | { key: string; label: string; type: "rows"; columns: Column[]; rows?: number; required?: boolean; hint?: string; wide?: boolean; section?: string };

/** Puntaje calculado a partir de campos numéricos o de selección con valor numérico. */
export type ScoreDef = {
  label: string;
  fields: string[];
  /** sum: suma; avg: promedio de los campos respondidos; product: multiplica (probabilidad × impacto) */
  mode: "sum" | "avg" | "product";
  /** Bandas de interpretación de menor a mayor: la última cuyo `min` se alcance */
  bands?: { min: number; label: string; tone: string }[];
  /** Valor máximo posible (se muestra «x de max») */
  max?: number;
};

export type FormDef<G extends string = string> = {
  key: string;
  /** Prefijo del consecutivo de los registros */
  prefix: string;
  name: string;
  /** Agrupación del catálogo (fase PHVA en SG-SST, capítulo de la norma en Calidad) */
  phase: G;
  /** Para qué sirve y qué norma lo pide */
  description: string;
  norm: string;
  /** Cada cuánto se diligencia (guía) */
  frequency: string;
  fields: FieldDef[];
  /** Campo que da el título del registro en los listados */
  titleField: string;
  /** Campo que da la fecha del hecho (si no, la de digitación) */
  dateField?: string;
  /** Campo con fecha límite o vencimiento */
  dueField?: string;
  /** Firmas que pide el formato */
  signatures?: { role: string; label: string }[];
  /** Si el registro se cierra (acciones, permisos, investigaciones) */
  closable?: boolean;
  /** Texto legal que se muestra antes de los campos y en la impresión (autorizaciones, declaraciones) */
  terms?: string[];
  /** Puntajes que se calculan y muestran en el registro */
  scores?: ScoreDef[];
  /** Conservación y disposición del registro (listado maestro de registros) */
  retention?: string;
  /**
   * Datos de salud (sensibles según la Ley 1581 de 2012 y confidenciales según la Res. 1843 de 2025):
   * solo los ve quien tiene el permiso confidencial del módulo.
   */
  sensitive?: boolean;
  /** Conservación mínima de 20 años (Decreto 1072/2015 art. 2.2.4.6.13 y Res. 1843/2025 art. 30): no se elimina, se anula */
  retain20?: boolean;
};

/** `by`: usuario de Workezt con cuya sesión se capturó la firma (quien firma puede ser otra persona, en el mismo dispositivo). */
export type Signature = { role: string; label: string; name: string; image: string; signedAt: string; by?: string | null };
export type RowValue = Record<string, string>;
export type ChecklistValue = Record<string, { a: "C" | "NC" | "NA" | ""; obs?: string }>;

/** Opciones con el mismo texto como valor */
export const opts = (...xs: string[]): Opt[] => xs.map((x) => ({ value: x, label: x }));

/** Campos que ocupan la fila completa en el formulario y la impresión */
export const isBlock = (f: FieldDef) => ["checklist", "rows", "employees"].includes(f.type);

/** Calcula un puntaje del registro; null si falta algún dato (en `product`) o ninguno (en sum/avg). */
export function scoreOf(s: ScoreDef, data: Record<string, unknown>): { value: number; band?: { label: string; tone: string } } | null {
  const vals = s.fields.map((k) => data[k]).filter((v) => v !== "" && v != null).map(Number).filter(Number.isFinite);
  if (!vals.length || (s.mode === "product" && vals.length < s.fields.length)) return null;
  const raw = s.mode === "product" ? vals.reduce((a, b) => a * b, 1) : vals.reduce((a, b) => a + b, 0);
  const value = s.mode === "avg" ? Math.round((raw / vals.length) * 100) / 100 : raw;
  const band = s.bands?.filter((b) => value >= b.min).pop();
  return { value, band };
}
