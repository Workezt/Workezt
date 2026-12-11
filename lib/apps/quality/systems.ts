/**
 * Sistema integrado: además de la ISO 9001 (siempre activa), cada empresa marca las normas que maneja y
 * Calidad le suma sus formatos y tareas. Lo común (documentos, auditorías, problemas, riesgos, matriz legal,
 * revisión de la gerencia, metas) lo comparten todas, como pide la estructura común de las normas ISO de
 * sistemas de gestión (anexo SL).
 *
 * Referencias (los numerales se citan sin año cuando son iguales en las ediciones vigentes):
 *  - ISO 14001 (gestión ambiental): 6.1.2 aspectos ambientales, 6.1.3 requisitos legales, 8.1 control
 *    operacional, 8.2 emergencias, 9.1.1 seguimiento y 9.1.2 evaluación del cumplimiento. Decreto 1076 de
 *    2015 (residuos peligrosos y registro de generadores del IDEAM) y Resolución 2184 de 2019 (colores de las
 *    canecas: blanco, negro y verde).
 *  - ISO 45001 (seguridad y salud): lo grueso vive en SG-SST (Decreto 1072 de 2015 y Resolución 0312 de
 *    2019); aquí se suma la consulta y participación de los trabajadores (5.4).
 *  - ISO/IEC 27001:2022 (seguridad de la información) con sus 93 controles del anexo A, y Ley 1581 de 2012
 *    (datos personales): consultas en 10 días hábiles y reclamos en 15 (arts. 14 y 15), registro de bases
 *    de datos ante la SIC (Decreto 090 de 2018) y reporte de incidentes a la SIC (art. 17 n).
 *  - ISO 37001 (antisoborno) y Circular Básica Jurídica de la Supersociedades, capítulos X (SAGRILAFT) y
 *    XIII (PTEE): matriz de riesgo, debida diligencia, regalos, conflictos de interés, señales de alerta,
 *    reportes a la UIAF (ROS y ausencia de ROS) e informe del oficial de cumplimiento.
 */

import { opts as o, type FieldDef, type FormDef, type Opt } from "@/lib/forms/types";

export type Standard = "iso9001" | "iso14001" | "iso45001" | "iso27001" | "antisoborno";

export const STANDARDS: { key: Standard; label: string; short: string; what: string; law: string; always?: boolean }[] = [
  { key: "iso9001", label: "Calidad", short: "ISO 9001", always: true,
    what: "Clientes contentos y trabajo bien hecho: procesos, formatos, problemas, auditorías y metas.",
    law: "Voluntaria. La piden clientes grandes y muchas licitaciones." },
  { key: "iso14001", label: "Ambiental", short: "ISO 14001",
    what: "Cuidar el agua, la energía y los residuos, y cumplir la ley ambiental.",
    law: "La norma es voluntaria, pero la ley ambiental (residuos, vertimientos, emisiones) es obligatoria para todos." },
  { key: "iso45001", label: "Seguridad y salud", short: "ISO 45001",
    what: "Se apoya en SG-SST y le suma lo que pide la ISO 45001.",
    law: "El SG-SST es obligatorio para todo empleador (Decreto 1072 de 2015 y Resolución 0312 de 2019). La ISO 45001 es voluntaria." },
  { key: "iso27001", label: "Información y datos personales", short: "ISO 27001",
    what: "Proteger la información de la empresa y los datos personales de clientes y equipo.",
    law: "La Ley 1581 de 2012 de datos personales es obligatoria para todos. La ISO 27001 es voluntaria." },
  { key: "antisoborno", label: "Antisoborno y lavado de activos", short: "ISO 37001 · SAGRILAFT · PTEE",
    what: "Conocer a clientes y proveedores, prevenir el soborno y reportar lo sospechoso.",
    law: "SAGRILAFT y PTEE son obligatorios para las empresas vigiladas por la Supersociedades que pasan sus topes de ingresos o activos, o de ciertos sectores. La ISO 37001 es voluntaria." },
];

const KNOWN = new Set(STANDARDS.map((s) => s.key));
/** Normas activas de la empresa (la ISO 9001 siempre). */
export function enabledStandards(settings: unknown): Standard[] {
  const raw = ((settings ?? {}) as Record<string, unknown>).qualityStandards;
  const list = Array.isArray(raw) ? raw.filter((x): x is Standard => typeof x === "string" && KNOWN.has(x as Standard)) : [];
  return ["iso9001", ...list.filter((s) => s !== "iso9001")];
}
export function validateStandards(list: string[]): Standard[] {
  return [...new Set(list)].filter((s): s is Standard => KNOWN.has(s as Standard) && s !== "iso9001");
}

const YES_NO = o("Sí", "No");
const LEVEL = o("Alto", "Medio", "Bajo");
const scale = (...labels: string[]): Opt[] => labels.map((l, i) => ({ value: String(i + 1), label: `${i + 1} · ${l}` }));
const PROB = scale("Rara vez", "Improbable", "Posible", "Probable", "Casi seguro");
const IMPACT = scale("Insignificante", "Menor", "Moderado", "Mayor", "Catastrófico");
const BANDS = [
  { min: 1, label: "Bajo", tone: "emerald" }, { min: 5, label: "Moderado", tone: "cyan" },
  { min: 10, label: "Alto", tone: "amber" }, { min: 15, label: "Extremo", tone: "rose" },
];
const processField: FieldDef = { key: "process", label: "Proceso", type: "lookup", source: "process" };
const KEEP_3 = "Digital en Workezt · 3 años desde su cierre · Eliminación segura";
const KEEP_5 = "Digital en Workezt · 5 años · Eliminación segura";
const KEEP_VIGENTE = "Digital en Workezt · Mientras esté vigente y 3 años más (versión obsoleta) · Eliminación";
const KEEP_SAGRILAFT = "Digital en Workezt · 10 años (Circular Básica Jurídica de la Supersociedades) · Reserva legal";
const SIGN_ELABORA = { role: "elabora", label: "Elaboró" };
const SIGN_APRUEBA = { role: "aprueba", label: "Aprobó (alta dirección)" };
const OFICIAL = { role: "oficial", label: "Oficial de cumplimiento" };
const SISTEMAS = ["Calidad", "Ambiental", "Seguridad y salud", "Información y datos personales", "Antisoborno y lavado de activos"];

/** Controles del anexo A de la ISO/IEC 27001:2022 (93), por tema. */
const ANNEX_A: Record<string, string[]> = {
  "Organizacionales (5.1 a 5.37)": [
    "5.1 Políticas de seguridad de la información", "5.2 Roles y responsabilidades", "5.3 Segregación de funciones", "5.4 Responsabilidades de la dirección",
    "5.5 Contacto con las autoridades", "5.6 Contacto con grupos de interés especial", "5.7 Inteligencia de amenazas", "5.8 Seguridad en la gestión de proyectos",
    "5.9 Inventario de información y activos", "5.10 Uso aceptable de la información y los activos", "5.11 Devolución de activos", "5.12 Clasificación de la información",
    "5.13 Etiquetado de la información", "5.14 Transferencia de información", "5.15 Control de acceso", "5.16 Gestión de identidades", "5.17 Información de autenticación (contraseñas)",
    "5.18 Derechos de acceso", "5.19 Seguridad en las relaciones con proveedores", "5.20 Seguridad en los acuerdos con proveedores", "5.21 Seguridad en la cadena de suministro de TIC",
    "5.22 Seguimiento y cambios de los servicios de proveedores", "5.23 Seguridad en servicios en la nube", "5.24 Planificación de la gestión de incidentes",
    "5.25 Evaluación y decisión sobre eventos de seguridad", "5.26 Respuesta a incidentes", "5.27 Aprendizaje de los incidentes", "5.28 Recolección de evidencias",
    "5.29 Seguridad durante una interrupción", "5.30 Preparación de las TIC para la continuidad", "5.31 Requisitos legales, reglamentarios y contractuales",
    "5.32 Derechos de propiedad intelectual", "5.33 Protección de los registros", "5.34 Privacidad y protección de datos personales", "5.35 Revisión independiente de la seguridad",
    "5.36 Cumplimiento de políticas y normas de seguridad", "5.37 Procedimientos operativos documentados",
  ],
  "Personas (6.1 a 6.8)": [
    "6.1 Verificación de antecedentes", "6.2 Términos y condiciones del empleo", "6.3 Concienciación, educación y formación", "6.4 Proceso disciplinario",
    "6.5 Responsabilidades al terminar o cambiar de empleo", "6.6 Acuerdos de confidencialidad", "6.7 Trabajo remoto", "6.8 Reporte de eventos de seguridad",
  ],
  "Físicos (7.1 a 7.14)": [
    "7.1 Perímetros de seguridad física", "7.2 Controles físicos de entrada", "7.3 Seguridad de oficinas e instalaciones", "7.4 Monitoreo de la seguridad física",
    "7.5 Protección contra amenazas físicas y ambientales", "7.6 Trabajo en áreas seguras", "7.7 Escritorio y pantalla limpios", "7.8 Ubicación y protección de equipos",
    "7.9 Seguridad de los activos fuera de la empresa", "7.10 Medios de almacenamiento", "7.11 Servicios de suministro (energía, internet)", "7.12 Seguridad del cableado",
    "7.13 Mantenimiento de equipos", "7.14 Eliminación o reutilización segura de equipos",
  ],
  "Tecnológicos (8.1 a 8.34)": [
    "8.1 Dispositivos de usuario final", "8.2 Derechos de acceso privilegiado", "8.3 Restricción de acceso a la información", "8.4 Acceso al código fuente",
    "8.5 Autenticación segura", "8.6 Gestión de la capacidad", "8.7 Protección contra malware", "8.8 Gestión de vulnerabilidades técnicas", "8.9 Gestión de la configuración",
    "8.10 Eliminación de información", "8.11 Enmascaramiento de datos", "8.12 Prevención de fuga de datos", "8.13 Copias de respaldo", "8.14 Redundancia de las instalaciones de procesamiento",
    "8.15 Registro de eventos (logs)", "8.16 Actividades de monitoreo", "8.17 Sincronización de relojes", "8.18 Uso de programas utilitarios privilegiados",
    "8.19 Instalación de software en sistemas en operación", "8.20 Seguridad de redes", "8.21 Seguridad de los servicios de red", "8.22 Segregación de redes", "8.23 Filtrado web",
    "8.24 Uso de criptografía", "8.25 Ciclo de vida de desarrollo seguro", "8.26 Requisitos de seguridad de las aplicaciones", "8.27 Arquitectura de sistemas seguros",
    "8.28 Codificación segura", "8.29 Pruebas de seguridad en desarrollo y aceptación", "8.30 Desarrollo contratado externamente", "8.31 Separación de entornos de desarrollo, prueba y producción",
    "8.32 Gestión de cambios", "8.33 Información de prueba", "8.34 Protección de los sistemas durante las auditorías",
  ],
};
export const ANNEX_A_COUNT = Object.values(ANNEX_A).reduce((n, l) => n + l.length, 0);

/** Formatos de las normas del sistema integrado. `standard` indica con qué norma se activan (sin ella, son comunes). */
export const SYSTEM_FORMS: (FormDef<"contexto" | "planificacion" | "apoyo" | "operacion" | "evaluacion" | "mejora"> & { standard?: Standard })[] = [
  // ─────────────── Común a todas las normas ───────────────
  {
    key: "requisitos-legales", prefix: "MRL", name: "Matriz de requisitos legales y otros requisitos", phase: "planificacion",
    description: "Leyes, decretos, resoluciones y otros requisitos que aplican a la empresa, qué exigen, cómo se cumplen y la evaluación periódica de su cumplimiento.",
    norm: "ISO 9001 4.2 y 8.2.2 · ISO 14001 6.1.3 y 9.1.2 · ISO 45001 6.1.3 y 9.1.2 · ISO/IEC 27001 4.2 y A.5.31 · ISO 37001 4.1",
    frequency: "Al menos una vez al año y cuando salga una norma nueva", retention: KEEP_VIGENTE,
    titleField: "period", dateField: "date", dueField: "review",
    fields: [
      { key: "period", label: "Periodo", type: "text", required: true, hint: "Ej.: 2027" },
      { key: "date", label: "Fecha de evaluación", type: "date", required: true },
      { key: "items", label: "Requisitos", type: "rows", rows: 12, wide: true,
        columns: [
          { key: "system", label: "Sistema", options: SISTEMAS }, { key: "norm", label: "Norma (ley, decreto, resolución)" }, { key: "article", label: "Artículo" },
          { key: "requires", label: "Qué exige" }, { key: "how", label: "Cómo se cumple" }, { key: "evidence", label: "Evidencia" },
          { key: "ok", label: "¿Cumple?", options: ["Sí", "Parcial", "No"] }, { key: "owner", label: "Responsable" },
        ] },
      { key: "conclusion", label: "Conclusión de la evaluación del cumplimiento", type: "textarea", hint: "Si algo no se cumple, repórtalo como problema para corregirlo." },
      { key: "review", label: "Próxima evaluación", type: "date" },
    ],
    signatures: [SIGN_ELABORA, SIGN_APRUEBA],
  },

  // ─────────────── ISO 14001 · Ambiental ───────────────
  {
    key: "aspectos-ambientales", prefix: "AAM", name: "Matriz de aspectos e impactos ambientales", phase: "planificacion", standard: "iso14001",
    description: "Actividades de la empresa, el aspecto ambiental (lo que se usa o se bota) y su impacto, valorados para saber cuáles son significativos y cómo se controlan, con perspectiva de ciclo de vida.",
    norm: "ISO 14001 6.1.2 y 8.1", frequency: "Una vez al año o cuando cambie una actividad", retention: KEEP_VIGENTE,
    titleField: "period", dateField: "date", dueField: "review",
    fields: [
      { key: "period", label: "Periodo", type: "text", required: true, hint: "Ej.: 2027" },
      { key: "date", label: "Fecha", type: "date", required: true },
      processField,
      { key: "items", label: "Aspectos e impactos", type: "rows", rows: 10, wide: true,
        hint: "Significativo si (frecuencia × gravedad) es 12 o más, si lo regula una ley o si una parte interesada lo exige.",
        columns: [
          { key: "activity", label: "Actividad" },
          { key: "aspect", label: "Aspecto", options: ["Consumo de energía", "Consumo de agua", "Consumo de papel e insumos", "Consumo de combustible", "Residuos aprovechables", "Residuos no aprovechables", "Residuos peligrosos (RESPEL)", "Aparatos eléctricos y electrónicos (RAEE)", "Vertimientos", "Emisiones y ruido", "Otro"] },
          { key: "impact", label: "Impacto", options: ["Agotamiento de recursos", "Contaminación del agua", "Contaminación del suelo", "Contaminación del aire", "Ruido", "Cambio climático", "Afectación a la comunidad"] },
          { key: "condition", label: "Condición", options: ["Normal", "Anormal", "Emergencia"] },
          { key: "freq", label: "Frecuencia (1-5)", type: "number" }, { key: "severity", label: "Gravedad (1-5)", type: "number" },
          { key: "legal", label: "¿Lo regula una ley?", options: ["Sí", "No"] },
          { key: "significant", label: "¿Significativo?", options: ["Sí", "No"] },
          { key: "control", label: "Control" },
        ] },
      { key: "review", label: "Próxima revisión", type: "date" },
    ],
    signatures: [SIGN_ELABORA, SIGN_APRUEBA],
  },
  {
    key: "residuos", prefix: "RES", name: "Registro de generación y entrega de residuos", phase: "operacion", standard: "iso14001",
    description: "Cuánto residuo se genera por tipo y a quién se entrega, con el certificado del gestor. Sirve para la meta de aprovechamiento y para la ley de residuos peligrosos.",
    norm: "ISO 14001 8.1 y 9.1.1 · Decreto 1076 de 2015 (residuos peligrosos) · Resolución 2184 de 2019", frequency: "Cada mes", retention: KEEP_5,
    titleField: "month", dateField: "date",
    fields: [
      { key: "month", label: "Mes", type: "text", required: true, hint: "Ej.: Marzo 2027" },
      { key: "date", label: "Fecha de corte", type: "date", required: true },
      { key: "items", label: "Residuos del mes", type: "rows", rows: 8, wide: true,
        hint: "Canecas: blanca (aprovechables), negra (no aprovechables) y verde (orgánicos). Si generas 10 kg o más al mes de residuos peligrosos debes estar inscrito en el registro de generadores del IDEAM.",
        columns: [
          { key: "kind", label: "Tipo", options: ["Aprovechable (blanca)", "Orgánico (verde)", "No aprovechable (negra)", "Peligroso (RESPEL)", "Eléctrico y electrónico (RAEE)", "Otro"] },
          { key: "kg", label: "Cantidad (kg)", type: "number" }, { key: "date", label: "Fecha de entrega", type: "date" },
          { key: "handler", label: "Gestor o receptor" }, { key: "cert", label: "Certificado o acta n.º" },
        ] },
      { key: "notes", label: "Novedades", type: "textarea" },
    ],
    signatures: [{ role: "resp", label: "Responsable ambiental" }],
  },
  {
    key: "consumos", prefix: "CON", name: "Seguimiento de consumos de recursos", phase: "evaluacion", standard: "iso14001",
    description: "Consumo del mes de energía, agua, combustible y papel, con la meta de ahorro y las acciones si se pasa.",
    norm: "ISO 14001 9.1.1", frequency: "Cada mes", retention: KEEP_5,
    titleField: "month", dateField: "date",
    fields: [
      { key: "month", label: "Mes", type: "text", required: true, hint: "Ej.: Marzo 2027" },
      { key: "date", label: "Fecha de corte", type: "date", required: true },
      { key: "energy", label: "Energía (kWh)", type: "number", section: "Consumos" },
      { key: "water", label: "Agua (m³)", type: "number" },
      { key: "fuel", label: "Combustible (galones)", type: "number" },
      { key: "paper", label: "Papel (resmas)", type: "number" },
      { key: "people", label: "Personas en la sede", type: "number", hint: "Para comparar el consumo por persona" },
      { key: "analysis", label: "Comparación con la meta y el mes anterior", type: "textarea", section: "Análisis" },
      { key: "actions", label: "Acciones si se pasó de la meta", type: "textarea" },
    ],
  },
  {
    key: "emergencia-ambiental", prefix: "EAM", name: "Preparación y respuesta ante emergencias ambientales", phase: "operacion", standard: "iso14001",
    description: "Posibles emergencias ambientales (derrame, incendio, fuga, inundación), cómo se responde, los recursos y el resultado del simulacro.",
    norm: "ISO 14001 8.2", frequency: "Una vez al año y después de cada emergencia o simulacro", retention: KEEP_3,
    titleField: "scenario", dateField: "date",
    fields: [
      { key: "scenario", label: "Emergencia", type: "select", required: true, options: o("Derrame de sustancias", "Incendio", "Fuga de gas", "Inundación", "Manejo inadecuado de residuos peligrosos", "Otra") },
      { key: "date", label: "Fecha", type: "date", required: true },
      { key: "kind", label: "Tipo de registro", type: "select", options: o("Plan de respuesta", "Simulacro", "Emergencia real") },
      { key: "response", label: "Cómo se responde (pasos)", type: "textarea", required: true },
      { key: "resources", label: "Recursos disponibles", type: "checklist", items: ["Kit antiderrames", "Extintores", "Brigada capacitada", "Números de emergencia visibles", "Hojas de seguridad de los productos", "Punto de encuentro señalizado"] },
      { key: "result", label: "Resultado y lecciones aprendidas", type: "textarea", section: "Resultado" },
      { key: "improve", label: "¿Hay que cambiar el plan?", type: "select", options: YES_NO },
    ],
    signatures: [{ role: "resp", label: "Responsable" }],
  },

  // ─────────────── ISO 45001 · Seguridad y salud ───────────────
  {
    key: "consulta-participacion", prefix: "CPT", name: "Consulta y participación de los trabajadores", phase: "apoyo", standard: "iso45001",
    description: "Constancia de que se consultó a los trabajadores que no son directivos sobre los temas que pide la norma y de lo que se hizo con sus aportes.",
    norm: "ISO 45001 5.4 · Decreto 1072/2015 art. 2.2.4.6.8", frequency: "Cuando haya un tema que consultar (mínimo en cada cambio importante)", retention: KEEP_3,
    titleField: "topic", dateField: "date",
    fields: [
      { key: "topic", label: "Tema consultado", type: "text", required: true },
      { key: "date", label: "Fecha", type: "date", required: true },
      { key: "about", label: "Sobre qué se consultó", type: "multi", options: o("Peligros y riesgos", "Controles y elementos de protección", "Requisitos legales", "Objetivos de seguridad y salud", "Contratistas y compras", "Investigación de incidentes", "Capacitación", "Cambios en el trabajo") },
      { key: "how", label: "Cómo se consultó", type: "select", options: o("Reunión", "Encuesta", "COPASST o vigía", "Buzón o correo", "Otro") },
      { key: "people", label: "Trabajadores que participaron", type: "employees" },
      { key: "inputs", label: "Qué dijeron", type: "textarea" },
      { key: "decision", label: "Qué se hizo con sus aportes", type: "textarea" },
    ],
    signatures: [{ role: "resp", label: "Responsable del SG-SST" }],
  },

  // ─────────────── ISO 27001 · Información y datos personales ───────────────
  {
    key: "activos-informacion", prefix: "AIN", name: "Inventario de activos de información", phase: "apoyo", standard: "iso27001",
    description: "Información, programas, equipos y servicios en la nube que tiene la empresa, quién responde por cada uno y qué tan importante es protegerlos (confidencialidad, integridad y disponibilidad).",
    norm: "ISO/IEC 27001 A.5.9 y A.5.12", frequency: "Una vez al año y al comprar o quitar un activo importante", retention: KEEP_VIGENTE,
    titleField: "period", dateField: "date", dueField: "review",
    fields: [
      { key: "period", label: "Periodo", type: "text", required: true, hint: "Ej.: 2027" },
      { key: "date", label: "Fecha", type: "date", required: true },
      { key: "items", label: "Activos", type: "rows", rows: 12, wide: true,
        columns: [
          { key: "asset", label: "Activo" },
          { key: "kind", label: "Tipo", options: ["Información", "Programa o aplicación", "Servicio en la nube", "Equipo", "Red", "Personas", "Instalación"] },
          { key: "owner", label: "Dueño" }, { key: "where", label: "Dónde está" },
          { key: "c", label: "Confidencialidad", options: ["Alta", "Media", "Baja"] }, { key: "i", label: "Integridad", options: ["Alta", "Media", "Baja"] },
          { key: "a", label: "Disponibilidad", options: ["Alta", "Media", "Baja"] }, { key: "personal", label: "¿Datos personales?", options: ["Sí", "No"] },
        ] },
      { key: "review", label: "Próxima revisión", type: "date" },
    ],
    signatures: [SIGN_ELABORA, SIGN_APRUEBA],
  },
  {
    key: "riesgo-informacion", prefix: "RSI", name: "Riesgo de seguridad de la información", phase: "planificacion", standard: "iso27001",
    description: "Lo que podría afectar la confidencialidad, integridad o disponibilidad de un activo, qué tan grave sería, los controles del anexo A y el tratamiento que aprueba el dueño del riesgo.",
    norm: "ISO/IEC 27001 6.1.2, 6.1.3, 8.2 y 8.3", frequency: "Una vez al año o ante cambios e incidentes", retention: KEEP_VIGENTE,
    titleField: "risk", dateField: "date", dueField: "review",
    fields: [
      { key: "risk", label: "Riesgo", type: "text", required: true, wide: true, hint: "Ej.: Pérdida del material de un proyecto por daño del disco" },
      { key: "date", label: "Fecha", type: "date", required: true },
      { key: "asset", label: "Activo afectado", type: "text" },
      { key: "threat", label: "Amenaza", type: "select", options: o("Robo o pérdida", "Daño del equipo", "Virus o ransomware", "Acceso no autorizado", "Error humano", "Fuga de información", "Caída del servicio o proveedor", "Desastre natural", "Otra") },
      { key: "vuln", label: "Vulnerabilidad (qué la hace posible)", type: "textarea" },
      { key: "cia", label: "Qué se afecta", type: "multi", options: o("Confidencialidad", "Integridad", "Disponibilidad") },
      { key: "prob", label: "Probabilidad", type: "select", options: PROB, section: "Valoración" },
      { key: "impact", label: "Impacto", type: "select", options: IMPACT },
      { key: "controls", label: "Controles del anexo A que aplica", type: "textarea", hint: "Ej.: 8.13 Copias de respaldo, 5.15 Control de acceso" },
      { key: "treatment", label: "Tratamiento", type: "select", options: o("Reducir con controles", "Aceptar", "Transferir (seguro o proveedor)", "Evitar"), section: "Tratamiento" },
      { key: "plan", label: "Plan de tratamiento (qué, quién, cuándo)", type: "textarea" },
      { key: "rprob", label: "Probabilidad residual", type: "select", options: PROB },
      { key: "rimpact", label: "Impacto residual", type: "select", options: IMPACT },
      { key: "accepted", label: "¿El dueño del riesgo acepta el riesgo residual?", type: "select", options: YES_NO },
      { key: "review", label: "Próxima revisión", type: "date" },
    ],
    scores: [
      { label: "Riesgo inherente", fields: ["prob", "impact"], mode: "product", max: 25, bands: BANDS },
      { label: "Riesgo residual", fields: ["rprob", "rimpact"], mode: "product", max: 25, bands: BANDS },
    ],
    signatures: [{ role: "owner", label: "Dueño del riesgo" }],
  },
  {
    key: "soa", prefix: "DDA", name: "Declaración de aplicabilidad", phase: "planificacion", standard: "iso27001",
    description: `Los ${ANNEX_A_COUNT} controles del anexo A de la ISO/IEC 27001:2022: cuáles aplican, cuáles están implementados y por qué se excluye alguno.`,
    norm: "ISO/IEC 27001 6.1.3 d)", frequency: "Una vez al año o cuando cambien los riesgos", retention: KEEP_VIGENTE,
    titleField: "version", dateField: "date", dueField: "review",
    fields: [
      { key: "version", label: "Versión", type: "text", required: true },
      { key: "date", label: "Fecha", type: "date", required: true },
      ...Object.entries(ANNEX_A).map(([theme, items], i): FieldDef => ({
        key: `a${i + 5}`, label: `Controles ${theme.toLowerCase()}`, type: "checklist", items, section: theme,
        hint: i === 0 ? "Cumple = aplica y está implementado · No cumple = aplica pero falta · No aplica = se excluye (escribe por qué en la observación)" : undefined,
      })),
      { key: "review", label: "Próxima revisión", type: "date" },
    ],
    signatures: [SIGN_ELABORA, SIGN_APRUEBA],
  },
  {
    key: "incidente-seguridad", prefix: "ISI", name: "Incidente de seguridad de la información", phase: "mejora", standard: "iso27001",
    description: "Un evento que afectó o pudo afectar la información: qué pasó, cómo se contuvo, si hubo datos personales comprometidos y si se reportó a la SIC.",
    norm: "ISO/IEC 27001 A.5.24 a A.5.28 · Ley 1581 de 2012 art. 17 n)", frequency: "Cada vez que ocurra", retention: KEEP_5,
    titleField: "title", dateField: "date", dueField: "sicDue", closable: true,
    fields: [
      { key: "title", label: "Qué pasó (en pocas palabras)", type: "text", required: true, wide: true },
      { key: "date", label: "Fecha en que se detectó", type: "date", required: true },
      { key: "kind", label: "Tipo", type: "select", options: o("Pérdida o robo de equipo", "Virus o ransomware", "Acceso no autorizado", "Correo engañoso (phishing)", "Fuga o envío por error", "Caída de un servicio", "Otro") },
      { key: "description", label: "Detalle", type: "textarea" },
      { key: "assets", label: "Activos afectados", type: "text" },
      { key: "containment", label: "Qué se hizo para contenerlo", type: "textarea", section: "Respuesta" },
      { key: "cause", label: "Causa", type: "textarea" },
      { key: "personal", label: "¿Se comprometieron datos personales?", type: "select", required: true, options: YES_NO, section: "Datos personales" },
      { key: "sicDue", label: "Reportar a la SIC antes del", type: "date", hint: "Si hubo datos personales: dentro de los 15 días hábiles siguientes a la detección, en el Registro Nacional de Bases de Datos." },
      { key: "sicDate", label: "Fecha del reporte a la SIC", type: "date" },
      { key: "notified", label: "¿Se avisó a los titulares afectados?", type: "select", options: YES_NO },
      { key: "lessons", label: "Lo aprendido y qué se cambia", type: "textarea", section: "Cierre" },
    ],
    signatures: [{ role: "resp", label: "Responsable de seguridad de la información" }],
  },
  {
    key: "bases-datos", prefix: "RBD", name: "Inventario de bases de datos personales", phase: "apoyo", standard: "iso27001",
    description: "Las bases de datos con datos personales (clientes, empleados, proveedores, cámaras…): para qué se usan, si tienen autorización, quién las maneja y si están registradas ante la SIC.",
    norm: "Ley 1581 de 2012 · Decreto 1074 de 2015 · Decreto 090 de 2018 (RNBD) · ISO/IEC 27001 A.5.34", frequency: "Una vez al año y al crear una base nueva", retention: KEEP_VIGENTE,
    titleField: "period", dateField: "date", dueField: "review",
    fields: [
      { key: "period", label: "Periodo", type: "text", required: true, hint: "Ej.: 2027" },
      { key: "date", label: "Fecha", type: "date", required: true },
      { key: "rnbd", label: "¿La empresa debe registrar sus bases ante la SIC?", type: "select", options: o("Sí (activos de más de 100.000 UVT o entidad pública)", "No"),
        hint: "Registro Nacional de Bases de Datos (Decreto 090 de 2018). Aunque no estés obligado, debes cumplir la Ley 1581." },
      { key: "policy", label: "¿Hay política de tratamiento de datos publicada?", type: "select", options: YES_NO },
      { key: "items", label: "Bases de datos", type: "rows", rows: 8, wide: true,
        columns: [
          { key: "name", label: "Base de datos" }, { key: "purpose", label: "Para qué se usa" },
          { key: "who", label: "De quién son los datos", options: ["Clientes", "Empleados y aspirantes", "Proveedores", "Visitantes y videovigilancia", "Menores de edad", "Otros"] },
          { key: "sensitive", label: "¿Datos sensibles?", options: ["Sí", "No"] }, { key: "consent", label: "¿Hay autorización?", options: ["Sí", "No", "No se necesita"] },
          { key: "processor", label: "Encargado externo" }, { key: "registered", label: "¿Registrada en el RNBD?", options: ["Sí", "No", "No aplica"] },
        ] },
      { key: "review", label: "Próxima revisión", type: "date" },
    ],
    signatures: [{ role: "resp", label: "Responsable del tratamiento de datos" }],
  },
  {
    key: "consulta-titular", prefix: "PTD", name: "Consulta o reclamo sobre datos personales", phase: "mejora", standard: "iso27001",
    description: "Una persona pide saber qué datos suyos tiene la empresa, corregirlos, que se borren o revocar su autorización, y la respuesta que se le dio a tiempo.",
    norm: "Ley 1581 de 2012 arts. 14 y 15 · Decreto 1074 de 2015", frequency: "Cada vez que llegue", retention: KEEP_5,
    titleField: "holder", dateField: "received", dueField: "deadline", closable: true,
    fields: [
      { key: "holder", label: "Titular (quién pide)", type: "text", required: true },
      { key: "received", label: "Fecha en que llegó", type: "date", required: true },
      { key: "kind", label: "Tipo", type: "select", required: true, options: o("Consulta (qué datos tienen)", "Reclamo: corregir o actualizar", "Reclamo: borrar los datos", "Reclamo: revocar la autorización", "Reclamo: incumplimiento") },
      { key: "channel", label: "Por dónde llegó", type: "select", options: o("Correo", "Formulario web", "Escrito", "Teléfono", "Otro") },
      { key: "request", label: "Qué pide", type: "textarea", required: true },
      { key: "deadline", label: "Responder antes del", type: "date", required: true,
        hint: "Consulta: 10 días hábiles (prorrogables 5 avisando el motivo). Reclamo: 15 días hábiles (prorrogables 8)." },
      { key: "answer", label: "Respuesta", type: "textarea", section: "Respuesta" },
      { key: "answered", label: "Fecha de la respuesta", type: "date" },
    ],
    signatures: [{ role: "resp", label: "Responsable del tratamiento de datos" }],
  },

  // ─────────────── Antisoborno y lavado de activos ───────────────
  {
    key: "riesgo-cumplimiento", prefix: "RLA", name: "Matriz de riesgos de soborno, corrupción y lavado de activos", phase: "planificacion", standard: "antisoborno",
    description: "Riesgos de soborno, corrupción, lavado de activos, financiación del terrorismo y de armas (LA/FT/FPADM) por factor de riesgo, con sus controles y el riesgo que queda.",
    norm: "ISO 37001 4.5 · Circular Básica Jurídica de la Supersociedades cap. X (SAGRILAFT) y XIII (PTEE)", frequency: "Una vez al año y ante cambios del negocio", retention: KEEP_SAGRILAFT,
    titleField: "period", dateField: "date", dueField: "review",
    fields: [
      { key: "period", label: "Periodo", type: "text", required: true, hint: "Ej.: 2027" },
      { key: "date", label: "Fecha", type: "date", required: true },
      { key: "items", label: "Riesgos", type: "rows", rows: 10, wide: true,
        columns: [
          { key: "factor", label: "Factor de riesgo", options: ["Clientes", "Proveedores y contratistas", "Empleados", "Productos y servicios", "Canales", "Zonas geográficas", "Contratos con el Estado", "Socios"] },
          { key: "kind", label: "Riesgo", options: ["Soborno", "Corrupción", "Lavado de activos", "Financiación del terrorismo", "Financiación de armas"] },
          { key: "desc", label: "Descripción" }, { key: "prob", label: "Probabilidad (1-5)", type: "number" }, { key: "impact", label: "Impacto (1-5)", type: "number" },
          { key: "control", label: "Control" }, { key: "residual", label: "Riesgo residual", options: ["Bajo", "Moderado", "Alto", "Extremo"] }, { key: "owner", label: "Responsable" },
        ] },
      { key: "review", label: "Próxima revisión", type: "date" },
    ],
    signatures: [OFICIAL, SIGN_APRUEBA],
  },
  {
    key: "debida-diligencia", prefix: "DDC", name: "Debida diligencia de la contraparte", phase: "operacion", standard: "antisoborno",
    description: "Conocer a un cliente, proveedor, empleado o socio antes de trabajar con él: identificación, beneficiario final, si es persona expuesta políticamente (PEP), consulta en listas y nivel de riesgo.",
    norm: "ISO 37001 8.2 · Circular Básica Jurídica de la Supersociedades cap. X y XIII", frequency: "Al vincular a la contraparte y al menos una vez al año", retention: KEEP_SAGRILAFT,
    titleField: "name", dateField: "date", dueField: "next",
    fields: [
      { key: "name", label: "Nombre o razón social", type: "text", required: true },
      { key: "date", label: "Fecha", type: "date", required: true },
      { key: "kind", label: "Tipo de contraparte", type: "select", required: true, options: o("Cliente", "Proveedor o contratista", "Empleado", "Socio o accionista", "Aliado") },
      { key: "id", label: "NIT o documento", type: "text", required: true },
      { key: "owner", label: "Beneficiario final (quién es el dueño real)", type: "textarea", hint: "Las personas naturales que la controlan o tienen el 5 % o más" },
      { key: "pep", label: "¿Es persona expuesta políticamente (PEP) o tiene vínculo con una?", type: "select", required: true, options: YES_NO },
      { key: "lists", label: "Consulta en listas", type: "checklist", section: "Consultas",
        hint: "Cumple = consultado sin coincidencias · No cumple = hay coincidencia · No aplica = no se consultó (explica por qué)",
        items: ["Listas vinculantes del Consejo de Seguridad de la ONU", "Lista OFAC (Estados Unidos)", "Antecedentes disciplinarios (Procuraduría)", "Responsables fiscales (Contraloría)", "Antecedentes judiciales (Policía)", "Noticias negativas en internet"] },
      { key: "funds", label: "Origen de los fondos o actividad económica", type: "textarea" },
      { key: "risk", label: "Nivel de riesgo", type: "select", required: true, options: LEVEL, section: "Resultado" },
      { key: "enhanced", label: "Debida diligencia intensificada (si es PEP o riesgo alto)", type: "textarea", hint: "Qué más se verificó y quién de la alta dirección aprobó la vinculación" },
      { key: "decision", label: "Decisión", type: "select", required: true, options: o("Vincular", "Vincular con seguimiento", "No vincular") },
      { key: "next", label: "Próxima actualización", type: "date" },
    ],
    signatures: [{ role: "resp", label: "Quien hizo la debida diligencia" }, OFICIAL],
  },
  {
    key: "regalos", prefix: "RGH", name: "Registro de regalos, atenciones e invitaciones", phase: "operacion", standard: "antisoborno",
    description: "Regalos, comidas, viajes o invitaciones que se dan o se reciben, su valor y si se aprobaron, para que no se usen como soborno.",
    norm: "ISO 37001 8.7 · PTEE (Supersociedades)", frequency: "Cada vez que se dé o se reciba uno", retention: KEEP_SAGRILAFT,
    titleField: "what", dateField: "date",
    fields: [
      { key: "what", label: "Qué fue", type: "text", required: true },
      { key: "date", label: "Fecha", type: "date", required: true },
      { key: "direction", label: "¿Se dio o se recibió?", type: "select", required: true, options: o("Se dio", "Se recibió") },
      { key: "person", label: "Trabajador de la empresa", type: "employee" },
      { key: "other", label: "A quién o de quién", type: "text", required: true },
      { key: "public", label: "¿Es servidor público?", type: "select", required: true, options: YES_NO, hint: "A un servidor público no se le da nada que pueda verse como pago por una decisión." },
      { key: "value", label: "Valor aproximado (pesos)", type: "number" },
      { key: "reason", label: "Motivo", type: "textarea" },
      { key: "decision", label: "Decisión", type: "select", options: o("Aceptado", "Rechazado", "Devuelto", "Donado") },
      { key: "approver", label: "Aprobó", type: "text" },
    ],
  },
  {
    key: "conflicto-interes", prefix: "DCI", name: "Declaración de conflicto de interés", phase: "apoyo", standard: "antisoborno", sensitive: true,
    description: "Cada trabajador declara si tiene intereses personales, familiares o de negocios que choquen con los de la empresa, y qué medida se toma.",
    norm: "ISO 37001 7.2.2 y 8.5 · PTEE (Supersociedades)", frequency: "Al ingresar, una vez al año y cuando surja un conflicto", retention: KEEP_SAGRILAFT,
    titleField: "employee", dateField: "date",
    fields: [
      { key: "employee", label: "Trabajador", type: "employee", required: true },
      { key: "date", label: "Fecha", type: "date", required: true },
      { key: "has", label: "¿Tiene algún conflicto de interés?", type: "select", required: true, options: YES_NO },
      { key: "kind", label: "Tipo", type: "multi", options: o("Familiar que trabaja con un cliente o proveedor", "Negocio propio relacionado", "Participación en otra empresa", "Relación con un servidor público", "Otro") },
      { key: "detail", label: "Detalle", type: "textarea" },
      { key: "measure", label: "Medida que se toma", type: "textarea", hint: "Ej.: no participa en las decisiones de compra con ese proveedor" },
      { key: "commitment", label: "Me comprometo a cumplir la política antisoborno y a avisar si surge un conflicto", type: "select", required: true, options: o("Sí, me comprometo") },
    ],
    signatures: [{ role: "worker", label: "Trabajador" }, OFICIAL],
  },
  {
    key: "senal-alerta", prefix: "SAL", name: "Reporte interno de señal de alerta u operación inusual", phase: "mejora", standard: "antisoborno", sensitive: true, closable: true,
    description: "Cualquier persona reporta algo sospechoso (soborno, pago raro, contraparte en listas); el oficial de cumplimiento lo analiza y decide si se reporta a la UIAF.",
    norm: "ISO 37001 8.9 y 8.10 · Circular Básica Jurídica de la Supersociedades cap. X (ROS) y XIII", frequency: "Cada vez que se detecte", retention: KEEP_SAGRILAFT,
    titleField: "title", dateField: "date",
    terms: [
      "Este reporte es reservado: solo lo ven el oficial de cumplimiento y quien tenga el permiso de información confidencial. No se le cuenta a la persona o empresa reportada. Quien reporta de buena fe no puede recibir represalias.",
    ],
    fields: [
      { key: "title", label: "Qué se detectó (en pocas palabras)", type: "text", required: true, wide: true },
      { key: "date", label: "Fecha", type: "date", required: true },
      { key: "kind", label: "Tipo", type: "select", options: o("Posible soborno o corrupción", "Operación inusual de un cliente", "Operación inusual de un proveedor", "Coincidencia en listas", "Pago en efectivo fuera de lo normal", "Otro") },
      { key: "detail", label: "Detalle (quién, qué, cuánto, cuándo)", type: "textarea", required: true },
      { key: "reporter", label: "Quién reporta (opcional)", type: "text", hint: "Puede ser anónimo" },
      { key: "analysis", label: "Análisis del oficial de cumplimiento", type: "textarea", section: "Análisis" },
      { key: "decision", label: "Decisión", type: "select", options: o("Se descarta (justificado)", "Seguimiento", "Reportar a la UIAF (ROS)", "Investigación interna") },
      { key: "rosDate", label: "Fecha del reporte a la UIAF", type: "date", hint: "El ROS se envía de inmediato por el SIREL, sin necesidad de certeza del delito." },
    ],
    signatures: [OFICIAL],
  },
  {
    key: "reporte-uiaf", prefix: "RUI", name: "Reporte a la UIAF", phase: "evaluacion", standard: "antisoborno", sensitive: true,
    description: "Constancia de los reportes enviados a la UIAF por el SIREL: operaciones sospechosas (ROS) o la ausencia de ellas en el periodo.",
    norm: "Circular Básica Jurídica de la Supersociedades cap. X (SAGRILAFT)", frequency: "Según el calendario de la UIAF y cada vez que haya un ROS", retention: KEEP_SAGRILAFT,
    titleField: "period", dateField: "date",
    fields: [
      { key: "period", label: "Periodo reportado", type: "text", required: true, hint: "Ej.: 1.er trimestre 2027" },
      { key: "date", label: "Fecha de envío", type: "date", required: true },
      { key: "kind", label: "Tipo de reporte", type: "select", required: true, options: o("Reporte de operación sospechosa (ROS)", "Ausencia de operaciones sospechosas (AROS)", "Otro reporte objetivo") },
      { key: "number", label: "Número de radicado", type: "text" },
      { key: "notes", label: "Observaciones", type: "textarea" },
    ],
    signatures: [OFICIAL],
  },
  {
    key: "informe-cumplimiento", prefix: "ICU", name: "Informe del oficial de cumplimiento", phase: "evaluacion", standard: "antisoborno",
    description: "Informe a la junta directiva o al máximo órgano sobre cómo funciona el sistema antisoborno y de lavado de activos y qué hay que mejorar.",
    norm: "ISO 37001 9.3 · Circular Básica Jurídica de la Supersociedades cap. X y XIII", frequency: "Al menos una vez al año", retention: KEEP_SAGRILAFT,
    titleField: "period", dateField: "date",
    fields: [
      { key: "period", label: "Periodo", type: "text", required: true, hint: "Ej.: 2027" },
      { key: "date", label: "Fecha", type: "date", required: true },
      { key: "activities", label: "Lo que se hizo (debidas diligencias, capacitaciones, actualizaciones)", type: "textarea", section: "Resultados" },
      { key: "risks", label: "Cambios en los riesgos", type: "textarea" },
      { key: "alerts", label: "Señales de alerta y reportes (sin datos reservados)", type: "textarea", hint: "Solo cifras: no incluyas nombres ni detalles de los ROS." },
      { key: "training", label: "Capacitación del personal", type: "textarea" },
      { key: "gaps", label: "Fallas encontradas y recomendaciones", type: "textarea", section: "Conclusiones" },
      { key: "board", label: "Decisiones de la junta o máximo órgano", type: "textarea" },
    ],
    signatures: [OFICIAL, { role: "board", label: "Presidente de la junta o representante legal" }],
  },
];

/** Tareas periódicas de las otras normas (se suman a las de la ISO 9001 cuando la norma está activa). */
export const SYSTEM_DUTIES: { form: string; label: string; days: number; norm: string; standard?: Standard }[] = [
  { form: "requisitos-legales", label: "Revisar que se cumplen las leyes que aplican", days: 366, norm: "ISO 9001 4.2 · ISO 14001 9.1.2 · ISO 45001 9.1.2" },
  { form: "aspectos-ambientales", label: "Actualizar los aspectos ambientales", days: 366, norm: "ISO 14001 6.1.2", standard: "iso14001" },
  { form: "residuos", label: "Registrar los residuos del mes", days: 35, norm: "ISO 14001 9.1.1 · Decreto 1076 de 2015", standard: "iso14001" },
  { form: "consumos", label: "Registrar los consumos del mes", days: 35, norm: "ISO 14001 9.1.1", standard: "iso14001" },
  { form: "emergencia-ambiental", label: "Hacer el simulacro ambiental", days: 366, norm: "ISO 14001 8.2", standard: "iso14001" },
  { form: "consulta-participacion", label: "Consultar a los trabajadores", days: 366, norm: "ISO 45001 5.4", standard: "iso45001" },
  { form: "activos-informacion", label: "Revisar los activos de información", days: 366, norm: "ISO/IEC 27001 A.5.9", standard: "iso27001" },
  { form: "riesgo-informacion", label: "Revisar los riesgos de la información", days: 366, norm: "ISO/IEC 27001 8.2", standard: "iso27001" },
  { form: "soa", label: "Revisar la declaración de aplicabilidad", days: 366, norm: "ISO/IEC 27001 6.1.3 d)", standard: "iso27001" },
  { form: "bases-datos", label: "Revisar las bases de datos personales", days: 366, norm: "Ley 1581 de 2012 · Decreto 090 de 2018", standard: "iso27001" },
  { form: "riesgo-cumplimiento", label: "Actualizar la matriz de riesgos de soborno y lavado", days: 366, norm: "ISO 37001 4.5 · SAGRILAFT", standard: "antisoborno" },
  { form: "informe-cumplimiento", label: "Informe del oficial de cumplimiento a la junta", days: 366, norm: "SAGRILAFT · PTEE", standard: "antisoborno" },
];
