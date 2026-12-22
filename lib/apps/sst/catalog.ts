/**
 * Formatos del SG-SST (Colombia). Cada formato define sus campos; la app los diligencia, lista, imprime
 * y usa sus datos para indicadores, matriz de peligros y plan de trabajo. Para agregar un formato basta
 * con agregarlo aquí: los registros se guardan como SstRecord con `formKey` y las respuestas en `data`.
 *
 * Normas citadas (vigentes a diciembre de 2026): Decreto 1072 de 2015 (Libro 2, Parte 2, Título 4, Capítulo 6),
 * Resolución 0312 de 2019, Resolución 1401 de 2007, Resolución 1843 de 2025 (evaluaciones médicas, derogó la
 * 2346 de 2007), Resolución 3461 de 2025 (comités de convivencia, derogó la 652 y la 1356 de 2012),
 * Resolución 4272 de 2021, Resolución 2400 de 1979, Resolución 2013 de 1986, Resolución 2764 de 2022,
 * Ley 1010 de 2006, Ley 1562 de 2012, Ley 2365 de 2024, Ley 1581 de 2012 y GTC 45.
 */

import type { FormDef as BaseFormDef } from "@/lib/forms/types";

export type { Column, FieldDef, Opt } from "@/lib/forms/types";
import type { FieldDef, Opt } from "@/lib/forms/types";

export type Phase = "planear" | "hacer" | "verificar" | "actuar";

/**
 * Campo de un formato del SG-SST. `confidential`: dato de salud dentro de un formato que no es confidencial
 * en su conjunto (p. ej. la lesión y la incapacidad en el reporte de accidente). Quien tiene sst.read ve el
 * evento, pero estos campos solo los ve, imprime y edita quien tiene sst.confidential (ver `visibleDef`).
 */
export type SstFieldDef = FieldDef & { confidential?: boolean };

/** Formato del SG-SST: agrupado por fase del ciclo PHVA (ver lib/forms/types.ts). */
export type FormDef = Omit<BaseFormDef<Phase>, "fields"> & { fields: SstFieldDef[] };

export const PHASES: { key: Phase; label: string; hint: string }[] = [
  { key: "planear", label: "Planear", hint: "Evaluación inicial, peligros, plan anual y objetivos" },
  { key: "hacer", label: "Hacer", hint: "Capacitación, EPP, inspecciones, salud y emergencias" },
  { key: "verificar", label: "Verificar", hint: "Accidentes, investigaciones, comités e indicadores" },
  { key: "actuar", label: "Actuar", hint: "Acciones correctivas, preventivas y de mejora" },
];

const o = (...xs: string[]): Opt[] => xs.map((x) => ({ value: x, label: x }));

export const HAZARD_CLASSES = o("Biológico", "Físico", "Químico", "Psicosocial", "Biomecánico", "Condiciones de seguridad", "Fenómenos naturales");

/** GTC 45: nivel de deficiencia, exposición y consecuencia */
export const ND_OPTS: Opt[] = [{ value: "10", label: "10 · Muy alto" }, { value: "6", label: "6 · Alto" }, { value: "2", label: "2 · Medio" }, { value: "0", label: "0 · Bajo" }];
export const NE_OPTS: Opt[] = [{ value: "4", label: "4 · Continua" }, { value: "3", label: "3 · Frecuente" }, { value: "2", label: "2 · Ocasional" }, { value: "1", label: "1 · Esporádica" }];
export const NC_OPTS: Opt[] = [{ value: "100", label: "100 · Mortal o catastrófico" }, { value: "60", label: "60 · Muy grave" }, { value: "25", label: "25 · Grave" }, { value: "10", label: "10 · Leve" }];

const SIGN_WORKER = { role: "worker", label: "Trabajador" };
const SIGN_RESP = { role: "sst", label: "Responsable del SG-SST" };

export const FORMS: FormDef[] = [
  // ─────────────── PLANEAR ───────────────
  {
    key: "peligro", prefix: "PEL", name: "Identificación de peligros y valoración de riesgos", phase: "planear",
    description: "Cada fila de la matriz de peligros: proceso, actividad, peligro, controles y valoración con la metodología GTC 45. La app calcula nivel de probabilidad, nivel de riesgo y aceptabilidad.",
    norm: "Decreto 1072/2015 art. 2.2.4.6.15 · GTC 45", frequency: "Al menos una vez al año, y cuando haya cambios o accidentes graves",
    titleField: "hazardDescription",
    fields: [
      { key: "process", label: "Proceso", type: "text", required: true },
      { key: "zone", label: "Zona o lugar", type: "text" },
      { key: "activity", label: "Actividad", type: "text", required: true },
      { key: "task", label: "Tarea", type: "text" },
      { key: "routine", label: "¿Rutinaria?", type: "select", options: o("Sí", "No") },
      { key: "hazardClass", label: "Clasificación del peligro", type: "select", options: HAZARD_CLASSES, required: true },
      { key: "hazardDescription", label: "Descripción del peligro", type: "text", required: true, wide: true },
      { key: "effects", label: "Efectos posibles en la salud", type: "textarea", wide: true },
      { key: "ctrlSource", label: "Controles existentes en la fuente", type: "text" },
      { key: "ctrlMedium", label: "Controles existentes en el medio", type: "text" },
      { key: "ctrlPerson", label: "Controles existentes en el individuo", type: "text" },
      { key: "nd", label: "Nivel de deficiencia (ND)", type: "select", options: ND_OPTS, required: true },
      { key: "ne", label: "Nivel de exposición (NE)", type: "select", options: NE_OPTS, required: true },
      { key: "nc", label: "Nivel de consecuencia (NC)", type: "select", options: NC_OPTS, required: true },
      { key: "exposed", label: "Número de expuestos", type: "number" },
      { key: "worstConsequence", label: "Peor consecuencia", type: "text" },
      { key: "legal", label: "¿Existe requisito legal específico?", type: "select", options: o("Sí", "No") },
      { key: "mElimination", label: "Medida: eliminación", type: "text" },
      { key: "mSubstitution", label: "Medida: sustitución", type: "text" },
      { key: "mEngineering", label: "Medida: controles de ingeniería", type: "text" },
      { key: "mAdmin", label: "Medida: controles administrativos, señalización", type: "text" },
      { key: "mPpe", label: "Medida: elementos de protección personal", type: "text" },
    ],
  },
  {
    key: "plan", prefix: "PLA", name: "Actividad del plan anual de trabajo", phase: "planear",
    description: "Cada actividad del plan anual del SG-SST con responsable, recursos y fecha. El plan muestra su cumplimiento mes a mes.",
    norm: "Decreto 1072/2015 art. 2.2.4.6.8 num. 7 · Res. 0312/2019 est. 2.4.1", frequency: "Se programa al inicio del año y se actualiza al ejecutar",
    titleField: "activity", dateField: "scheduled", dueField: "scheduled", closable: true,
    fields: [
      { key: "activity", label: "Actividad", type: "text", required: true, wide: true },
      { key: "cycle", label: "Ciclo PHVA", type: "select", options: o("Planear", "Hacer", "Verificar", "Actuar"), required: true },
      { key: "group", label: "Grupo de estándares", type: "select", options: o("Estructura", "Proceso", "Resultado"), hint: "Alimenta los indicadores de estructura, proceso y resultado (Res. 0312/2019 art. 30)" },
      { key: "objective", label: "Objetivo del SG-SST al que aporta", type: "text" },
      { key: "goal", label: "Meta de la actividad", type: "text" },
      { key: "owner", label: "Responsable", type: "text", required: true },
      { key: "scheduled", label: "Fecha programada", type: "date", required: true },
      { key: "resources", label: "Recursos (humanos, técnicos, financieros)", type: "text" },
      { key: "budget", label: "Presupuesto", type: "number" },
      { key: "evidence", label: "Evidencia de ejecución", type: "textarea", wide: true },
    ],
  },
  {
    key: "matriz-legal", prefix: "LEG", name: "Requisito de la matriz legal", phase: "planear",
    description: "Normas de SST que aplican a la empresa, qué exigen y cómo se cumplen.",
    norm: "Decreto 1072/2015 art. 2.2.4.6.8 · Res. 0312/2019 est. 2.7.1", frequency: "Actualizar cuando salgan normas nuevas",
    titleField: "norm",
    fields: [
      { key: "norm", label: "Norma (tipo, número y año)", type: "text", required: true },
      { key: "issuer", label: "Entidad que la expide", type: "text" },
      { key: "article", label: "Artículos que aplican", type: "text" },
      { key: "requirement", label: "Qué exige", type: "textarea", required: true, wide: true },
      { key: "evidence", label: "Evidencia de cumplimiento", type: "textarea", wide: true },
      { key: "compliance", label: "Estado", type: "select", options: o("Cumple", "Cumple parcialmente", "No cumple"), required: true },
      { key: "owner", label: "Responsable", type: "text" },
    ],
  },
  {
    key: "objetivo", prefix: "OBJ", name: "Objetivo y meta del SG-SST", phase: "planear",
    description: "Objetivos claros, medibles y con meta, coherentes con la política de SST.",
    norm: "Decreto 1072/2015 art. 2.2.4.6.18 · Res. 0312/2019 est. 2.2.1", frequency: "Anual",
    titleField: "objective",
    fields: [
      { key: "objective", label: "Objetivo", type: "text", required: true, wide: true },
      { key: "indicator", label: "Indicador y fórmula", type: "text", required: true },
      { key: "goal", label: "Meta", type: "text", required: true },
      { key: "period", label: "Periodicidad de medición", type: "select", options: o("Mensual", "Trimestral", "Semestral", "Anual") },
      { key: "owner", label: "Responsable", type: "text" },
      { key: "result", label: "Resultado del periodo", type: "text" },
    ],
  },

  {
    key: "documento", prefix: "DOC", name: "Documento del SG-SST", phase: "planear",
    description: "Control de los documentos del sistema: política, reglamento de higiene y seguridad industrial, plan de emergencias, programas, procedimientos y protocolos, con su versión y próxima revisión.",
    norm: "Decreto 1072/2015 art. 2.2.4.6.12 y 2.2.4.6.13 · Res. 0312/2019 est. 2.5.1", frequency: "Revisión al menos anual",
    titleField: "name", dateField: "approved", dueField: "review",
    fields: [
      { key: "name", label: "Nombre del documento", type: "text", required: true, wide: true },
      { key: "kind", label: "Tipo", type: "select", required: true, options: o(
        "Política de SST", "Reglamento de higiene y seguridad industrial", "Objetivos del SG-SST", "Plan de prevención, preparación y respuesta ante emergencias",
        "Programa de capacitación", "Programa de vigilancia epidemiológica", "Profesiograma / perfiles de cargo", "Protocolo de prevención del acoso sexual (Ley 2365/2024)",
        "Reglamento del Comité de Convivencia", "Procedimiento de reporte e investigación de accidentes", "Procedimiento de gestión del cambio",
        "Procedimiento de adquisiciones y contratistas", "Programa de mantenimiento", "Plan estratégico de seguridad vial", "Otro") },
      { key: "version", label: "Versión", type: "text", required: true },
      { key: "approved", label: "Fecha de aprobación", type: "date", required: true },
      { key: "approvedBy", label: "Aprobado por", type: "text" },
      { key: "review", label: "Próxima revisión", type: "date" },
      { key: "communicated", label: "¿Comunicado al COPASST / trabajadores?", type: "select", options: o("Sí", "No") },
      { key: "location", label: "Ubicación del documento o enlace", type: "text", wide: true },
    ],
  },

  // ─────────────── HACER ───────────────
  {
    key: "capacitacion", prefix: "CAP", name: "Registro de capacitación, inducción o reinducción", phase: "hacer",
    description: "Asistencia a inducciones, reinducciones, capacitaciones y entrenamientos en SST. Imprime la planilla con espacio de firma por asistente.",
    norm: "Decreto 1072/2015 art. 2.2.4.6.11 · Res. 0312/2019 est. 1.2.1 y 1.2.2", frequency: "Según el programa de capacitación",
    titleField: "topic", dateField: "date", retain20: true, signatures: [{ role: "trainer", label: "Facilitador" }],
    fields: [
      { key: "topic", label: "Tema", type: "text", required: true, wide: true },
      { key: "kind", label: "Tipo", type: "select", options: o("Inducción", "Reinducción", "Capacitación", "Entrenamiento", "Charla de 5 minutos"), required: true },
      { key: "date", label: "Fecha", type: "date", required: true },
      { key: "hours", label: "Duración (horas)", type: "number" },
      { key: "trainer", label: "Facilitador", type: "text", required: true },
      { key: "provider", label: "Entidad (ARL, interna, externa)", type: "text" },
      { key: "attendees", label: "Asistentes", type: "employees", wide: true },
      { key: "external", label: "Asistentes externos o contratistas", type: "rows", columns: [{ key: "name", label: "Nombre" }, { key: "doc", label: "Documento" }, { key: "company", label: "Empresa" }], rows: 4, wide: true },
      { key: "content", label: "Contenido tratado", type: "textarea", wide: true },
      { key: "evaluation", label: "Evaluación de la capacitación", type: "select", options: o("Sí, con evaluación escrita", "Sí, práctica", "No") },
    ],
  },
  {
    key: "epp", prefix: "EPP", name: "Entrega de elementos de protección personal", phase: "hacer",
    description: "Constancia de entrega de EPP y dotación al trabajador, con su firma y la instrucción de uso.",
    norm: "Res. 2400/1979 art. 176-177 · Decreto 1072/2015 art. 2.2.4.6.24 · Res. 0312/2019 est. 4.2.6", frequency: "Al ingreso y en cada reposición",
    titleField: "employee", dateField: "date", retain20: true, signatures: [SIGN_WORKER, { role: "delivery", label: "Quien entrega" }],
    fields: [
      { key: "employee", label: "Trabajador", type: "employee", required: true },
      { key: "date", label: "Fecha de entrega", type: "date", required: true },
      { key: "reason", label: "Motivo", type: "select", options: o("Ingreso", "Reposición por desgaste", "Pérdida", "Cambio de cargo", "Dotación periódica"), required: true },
      { key: "items", label: "Elementos entregados", type: "rows", columns: [{ key: "item", label: "Elemento" }, { key: "qty", label: "Cantidad", type: "number" }, { key: "ref", label: "Referencia / talla" }, { key: "life", label: "Vida útil" }], rows: 6, wide: true },
      { key: "instructed", label: "¿Se instruyó en uso, cuidado y reposición?", type: "select", options: o("Sí", "No"), required: true },
      { key: "notes", label: "Observaciones", type: "textarea", wide: true },
    ],
  },
  {
    key: "inspeccion", prefix: "INS", name: "Inspección de seguridad", phase: "hacer",
    description: "Inspección planeada de instalaciones, orden y aseo, extintores, botiquines, herramientas o EPP, con hallazgos y responsables.",
    norm: "Decreto 1072/2015 art. 2.2.4.6.24 · Res. 0312/2019 est. 4.2.4", frequency: "Según el programa de inspecciones (mínimo trimestral con el COPASST o Vigía)",
    titleField: "area", dateField: "date", dueField: "dueDate", closable: true, signatures: [{ role: "inspector", label: "Inspector" }, { role: "area", label: "Responsable del área" }],
    fields: [
      { key: "kind", label: "Tipo de inspección", type: "select", options: o("Locativa general", "Orden y aseo", "Extintores", "Botiquín y camilla", "Herramientas y equipos", "Elementos de protección personal", "Instalaciones eléctricas", "Sustancias químicas", "Vehículos"), required: true },
      { key: "area", label: "Área o lugar", type: "text", required: true },
      { key: "date", label: "Fecha", type: "date", required: true },
      { key: "inspector", label: "Inspector", type: "text", required: true },
      { key: "copasst", label: "¿Participó el COPASST o Vigía?", type: "select", options: o("Sí", "No") },
      {
        key: "checklist", label: "Lista de verificación", type: "checklist", wide: true,
        items: [
          "Pisos, pasillos y escaleras despejados y en buen estado",
          "Señalización de seguridad y rutas de evacuación visibles",
          "Iluminación y ventilación adecuadas",
          "Extintores cargados, señalizados, accesibles y con fecha vigente",
          "Botiquín dotado y con elementos vigentes",
          "Instalaciones eléctricas sin cables expuestos ni tomas sobrecargadas",
          "Herramientas y equipos en buen estado y con guardas",
          "Sustancias químicas rotuladas, con hoja de seguridad y almacenadas correctamente",
          "Trabajadores usando los EPP requeridos",
          "Orden y aseo en puestos de trabajo",
          "Salidas de emergencia sin obstáculos",
        ],
      },
      { key: "findings", label: "Hallazgos y acciones", type: "rows", columns: [{ key: "finding", label: "Hallazgo" }, { key: "action", label: "Acción" }, { key: "owner", label: "Responsable" }, { key: "date", label: "Fecha", type: "date" }], rows: 5, wide: true },
      { key: "dueDate", label: "Fecha límite para cerrar hallazgos", type: "date" },
    ],
  },
  {
    key: "acto-condicion", prefix: "RAC", name: "Reporte de acto o condición insegura", phase: "hacer",
    description: "Cualquier trabajador reporta actos o condiciones inseguras; el responsable del SG-SST define y cierra la acción.",
    norm: "Decreto 1072/2015 art. 2.2.4.6.10 num. 4 y 2.2.4.6.14 · Res. 0312/2019 est. 2.8.1", frequency: "Cuando se presente",
    titleField: "description", dateField: "date", dueField: "dueDate", closable: true,
    fields: [
      { key: "kind", label: "Tipo", type: "select", options: o("Acto inseguro", "Condición insegura", "Sugerencia de mejora"), required: true },
      { key: "date", label: "Fecha", type: "date", required: true },
      { key: "place", label: "Lugar", type: "text", required: true },
      { key: "reporter", label: "Reportado por", type: "text" },
      { key: "description", label: "Descripción", type: "textarea", required: true, wide: true },
      { key: "immediate", label: "Acción inmediata tomada", type: "textarea", wide: true },
      { key: "action", label: "Acción definitiva", type: "textarea", wide: true },
      { key: "owner", label: "Responsable de la acción", type: "text" },
      { key: "dueDate", label: "Fecha límite", type: "date" },
    ],
  },
  {
    key: "ats", prefix: "ATS", name: "Análisis de trabajo seguro (ATS)", phase: "hacer",
    description: "Antes de una tarea de riesgo: pasos, peligros de cada paso y controles. Lo firman quienes ejecutan.",
    norm: "Decreto 1072/2015 art. 2.2.4.6.24", frequency: "Antes de cada tarea no rutinaria o de alto riesgo",
    titleField: "task", dateField: "date", signatures: [SIGN_WORKER, { role: "supervisor", label: "Supervisor" }],
    fields: [
      { key: "task", label: "Tarea", type: "text", required: true, wide: true },
      { key: "date", label: "Fecha", type: "date", required: true },
      { key: "place", label: "Lugar", type: "text" },
      { key: "workers", label: "Ejecutores", type: "employees", wide: true },
      { key: "steps", label: "Pasos de la tarea", type: "rows", columns: [{ key: "step", label: "Paso" }, { key: "hazard", label: "Peligro / riesgo" }, { key: "control", label: "Control" }], rows: 6, wide: true },
      { key: "ppe", label: "EPP requeridos", type: "multi", options: o("Casco", "Gafas", "Protección auditiva", "Guantes", "Botas de seguridad", "Arnés", "Respirador", "Careta", "Ropa de trabajo"), wide: true },
    ],
  },
  {
    key: "permiso-alturas", prefix: "PTA", name: "Permiso de trabajo en alturas", phase: "hacer",
    description: "Autorización para trabajos a 2 metros o más: trabajadores certificados, sistema de acceso, protección contra caídas, plan de rescate y firmas.",
    norm: "Res. 4272/2021", frequency: "Cada trabajo en alturas (vigencia máxima de una jornada)",
    titleField: "task", dateField: "date", dueField: "validUntil", closable: true,
    signatures: [{ role: "coordinator", label: "Coordinador de trabajo en alturas" }, SIGN_WORKER, { role: "emitter", label: "Emisor del permiso" }],
    fields: [
      { key: "task", label: "Trabajo a realizar", type: "text", required: true, wide: true },
      { key: "place", label: "Lugar", type: "text", required: true },
      { key: "date", label: "Fecha", type: "date", required: true },
      { key: "validUntil", label: "Válido hasta", type: "datetime", required: true },
      { key: "height", label: "Altura aproximada (m)", type: "number", required: true },
      { key: "workers", label: "Trabajadores autorizados", type: "employees", wide: true },
      { key: "access", label: "Sistema de acceso", type: "select", options: o("Andamio", "Escalera", "Plataforma elevadora", "Acceso por cuerdas", "Estructura fija", "Otro") },
      { key: "protection", label: "Medidas de protección contra caídas", type: "multi", options: o("Arnés de cuerpo completo", "Eslinga con absorbedor", "Línea de vida", "Punto de anclaje certificado", "Barandas", "Red de seguridad", "Delimitación y señalización del área"), wide: true },
      {
        key: "checklist", label: "Verificación previa", type: "checklist", wide: true,
        items: [
          "Trabajadores con certificado de trabajo en alturas vigente",
          "Aptitud médica para trabajo en alturas",
          "Seguridad social (ARL) vigente",
          "Equipos de protección contra caídas inspeccionados",
          "Punto de anclaje verificado",
          "Área delimitada y señalizada",
          "Plan de rescate definido y comunicado",
          "Condiciones climáticas adecuadas",
          "Herramientas aseguradas contra caída",
        ],
      },
      { key: "rescue", label: "Plan de rescate", type: "textarea", wide: true },
    ],
  },
  {
    key: "examen", prefix: "EMO", name: "Evaluación médica ocupacional", phase: "hacer",
    description: "Concepto del médico especialista en SST con recomendaciones o restricciones. Solo se registra el concepto: la historia clínica ocupacional la custodia el prestador y el empleador no puede guardar copia sin autorización expresa del trabajador. La norma prohíbe usar la expresión «no apto».",
    norm: "Res. 1843/2025 · Res. 0312/2019 est. 3.1.4 y 3.1.6", frequency: "Pre-ingreso, periódica (según el SG-SST, máximo cada 3 años), cambio de ocupación, post-incapacidad (30 días o más), retorno laboral (90 días o más de ausencia), seguimiento y egreso (dentro de 5 días hábiles del retiro)",
    titleField: "employee", dateField: "date", dueField: "next", sensitive: true, retain20: true,
    fields: [
      { key: "employee", label: "Trabajador", type: "employee", required: true },
      { key: "kind", label: "Tipo de evaluación", type: "select", options: o("Pre-ingreso", "Periódica programada", "Periódica por cambio de ocupación", "Post-incapacidad", "Retorno laboral", "Seguimiento o control", "Egreso"), required: true },
      { key: "date", label: "Fecha de la evaluación", type: "date", required: true },
      { key: "ips", label: "Prestador de SST o médico especialista (licencia SST)", type: "text", required: true },
      { key: "concept", label: "Concepto", type: "select", options: o("Sin recomendaciones ni restricciones", "Con recomendaciones", "Con restricciones temporales", "Con restricciones permanentes"), required: true, hint: "Res. 1843/2025 art. 19: no se usa «no apto», salvo regímenes especiales" },
      { key: "restrictions", label: "Recomendaciones y restricciones", type: "textarea", wide: true },
      { key: "restrictionUntil", label: "Vigencia de las restricciones (hasta)", type: "date" },
      { key: "adaptBy", label: "Fecha límite para adaptar las condiciones de trabajo", type: "date", hint: "20 días hábiles después de la evaluación (art. 5 lit. f)" },
      { key: "followUp", label: "¿Requiere seguimiento?", type: "select", options: o("No", "Sí") },
      { key: "copyDelivered", label: "Fecha de entrega de copia del concepto al trabajador", type: "date", hint: "Conserve la constancia de entrega (art. 5 lit. i)" },
      { key: "next", label: "Fecha de la próxima evaluación", type: "date" },
    ],
  },
  {
    key: "ausentismo", prefix: "AUS", name: "Registro de ausentismo por causa médica", phase: "hacer",
    description: "Incapacidades por enfermedad general, accidente de trabajo o enfermedad laboral. Alimenta el indicador de ausentismo.",
    norm: "Res. 0312/2019 art. 30", frequency: "Cada incapacidad",
    titleField: "employee", dateField: "from", sensitive: true,
    fields: [
      { key: "employee", label: "Trabajador", type: "employee", required: true },
      { key: "origin", label: "Origen", type: "select", options: o("Enfermedad general", "Accidente de trabajo", "Enfermedad laboral", "Licencia de maternidad o paternidad"), required: true },
      { key: "from", label: "Desde", type: "date", required: true },
      { key: "days", label: "Días de incapacidad", type: "number", required: true },
      { key: "diagnosis", label: "Sistema afectado (general, sin diagnóstico ni datos clínicos)", type: "text" },
      { key: "issuer", label: "Entidad que expide (EPS / ARL)", type: "text" },
    ],
  },
  {
    key: "simulacro", prefix: "SIM", name: "Simulacro de emergencia", phase: "hacer",
    description: "Ejecución y evaluación de simulacros del plan de prevención, preparación y respuesta ante emergencias.",
    norm: "Decreto 1072/2015 art. 2.2.4.6.25 · Res. 0312/2019 est. 5.1.1", frequency: "Mínimo una vez al año",
    titleField: "scenario", dateField: "date",
    fields: [
      { key: "scenario", label: "Escenario", type: "text", required: true, wide: true },
      { key: "kind", label: "Tipo de emergencia", type: "select", options: o("Sismo", "Incendio", "Evacuación general", "Derrame químico", "Emergencia médica", "Inundación", "Otro"), required: true },
      { key: "date", label: "Fecha", type: "date", required: true },
      { key: "participants", label: "Número de participantes", type: "number" },
      { key: "time", label: "Tiempo total de evacuación (minutos)", type: "number" },
      { key: "brigade", label: "¿Actuó la brigada?", type: "select", options: o("Sí", "No") },
      { key: "strengths", label: "Fortalezas", type: "textarea", wide: true },
      { key: "improvements", label: "Oportunidades de mejora", type: "textarea", wide: true },
    ],
  },
  {
    key: "brigada", prefix: "BRI", name: "Integrante de la brigada de emergencias", phase: "hacer",
    description: "Brigadistas con su rol, capacitación y dotación.",
    norm: "Decreto 1072/2015 art. 2.2.4.6.25 num. 11 · Res. 0312/2019 est. 5.1.2", frequency: "Actualizar cuando cambie la brigada",
    titleField: "employee", dateField: "since", dueField: "trainingDue",
    fields: [
      { key: "employee", label: "Brigadista", type: "employee", required: true },
      { key: "role", label: "Rol", type: "select", options: o("Primeros auxilios", "Contra incendios", "Evacuación y rescate", "Líder de brigada"), required: true },
      { key: "since", label: "Desde", type: "date", required: true },
      { key: "training", label: "Última capacitación", type: "text" },
      { key: "trainingDue", label: "Próxima capacitación", type: "date" },
      { key: "equipment", label: "Dotación entregada", type: "text" },
    ],
  },

  {
    key: "psicosocial", prefix: "PSI", name: "Evaluación de factores de riesgo psicosocial", phase: "hacer",
    description: "Aplicación de la batería de instrumentos de riesgo psicosocial, con el nivel de riesgo resultante y la fecha de la próxima aplicación. Los resultados individuales son confidenciales: aquí solo va el resultado general.",
    norm: "Res. 2764/2022 · Res. 0312/2019 est. 4.1.1", frequency: "Anual si el riesgo es alto; cada 2 años si es medio o bajo",
    titleField: "scope", dateField: "date", dueField: "next",
    fields: [
      { key: "scope", label: "Población evaluada", type: "text", required: true, wide: true },
      { key: "date", label: "Fecha de aplicación", type: "date", required: true },
      { key: "provider", label: "Psicólogo especialista en SST (licencia)", type: "text", required: true },
      { key: "participants", label: "Número de participantes", type: "number" },
      { key: "level", label: "Nivel de riesgo general", type: "select", options: o("Sin riesgo o despreciable", "Bajo", "Medio", "Alto", "Muy alto"), required: true },
      { key: "findings", label: "Dimensiones críticas (resultado general)", type: "textarea", wide: true },
      { key: "next", label: "Próxima aplicación", type: "date", required: true },
    ],
  },

  // ─────────────── VERIFICAR ───────────────
  {
    key: "accidente", prefix: "ACC", name: "Reporte de accidente, incidente o enfermedad laboral", phase: "verificar",
    description: "Registro interno del evento con los datos del FURAT. Los accidentes de trabajo y enfermedades laborales se reportan a la ARL y a la EPS dentro de los 2 días hábiles siguientes; los mortales también a la Dirección Territorial del Ministerio del Trabajo. Alimenta los indicadores de frecuencia, severidad y mortalidad.",
    norm: "Decreto 1072/2015 art. 2.2.4.6.12 · Res. 156/2005 · Res. 0312/2019 est. 3.2.1 · Ley 1562/2012", frequency: "Cada evento",
    titleField: "description", dateField: "date", closable: true, retain20: true,
    signatures: [{ role: "reporter", label: "Quien reporta" }, SIGN_RESP],
    fields: [
      { key: "kind", label: "Tipo de evento", type: "select", options: o("Accidente de trabajo", "Incidente", "Enfermedad laboral"), required: true },
      { key: "employee", label: "Trabajador afectado", type: "employee" },
      { key: "date", label: "Fecha del evento", type: "date", required: true },
      { key: "time", label: "Hora", type: "text", hint: "HH:MM" },
      { key: "place", label: "Lugar exacto", type: "text", required: true },
      { key: "ownWork", label: "¿Realizaba su labor habitual?", type: "select", options: o("Sí", "No") },
      { key: "description", label: "Descripción del evento", type: "textarea", required: true, wide: true },
      // Datos de salud del trabajador: solo con sst.confidential (Ley 1581/2012 art. 5; Res. 1843/2025)
      { key: "injury", label: "Tipo de lesión", type: "select", options: o("Sin lesión", "Golpe o contusión", "Herida", "Fractura", "Torcedura o esguince", "Quemadura", "Amputación", "Intoxicación", "Lesión múltiple", "Otra"), confidential: true },
      { key: "bodyPart", label: "Parte del cuerpo afectada", type: "text", confidential: true },
      { key: "diagnosis", label: "Diagnóstico (enfermedad laboral o lesión)", type: "text", hint: "Según el concepto médico o la calificación de origen", confidential: true },
      { key: "agent", label: "Agente (máquina, herramienta, superficie…)", type: "text" },
      { key: "mechanism", label: "Mecanismo (caída, golpe, atrapamiento…)", type: "text" },
      { key: "severity", label: "Gravedad", type: "select", options: o("Leve", "Grave", "Mortal"), required: true },
      { key: "disabilityDays", label: "Días de incapacidad", type: "number", confidential: true },
      { key: "chargedDays", label: "Días cargados (por secuelas, según tabla)", type: "number", confidential: true },
      { key: "newCase", label: "Enfermedad laboral: ¿caso nuevo en el periodo?", type: "select", options: o("Sí", "No") },
      { key: "caseEnd", label: "Enfermedad laboral: fecha de alta o cierre del caso", type: "date", hint: "Mientras no tenga fecha, el caso cuenta en la prevalencia de cada año (cerrar el reporte no termina la enfermedad)", confidential: true },
      { key: "arlReported", label: "Fecha de reporte a la ARL y la EPS (FURAT)", type: "date", hint: "Dentro de los 2 días hábiles siguientes" },
      { key: "arlNumber", label: "Número de radicado ARL", type: "text" },
      { key: "ministryReported", label: "Fecha de reporte a la Dirección Territorial del Ministerio del Trabajo", type: "date", hint: "Accidentes graves y mortales y enfermedades laborales: dentro de los 2 días hábiles siguientes (Decreto 1072/2015 art. 2.2.4.1.7)" },
      { key: "ministryNumber", label: "Radicado del Ministerio del Trabajo", type: "text" },
      { key: "witnesses", label: "Testigos", type: "rows", columns: [{ key: "name", label: "Nombre" }, { key: "doc", label: "Documento" }, { key: "phone", label: "Teléfono" }], rows: 3, wide: true },
    ],
  },
  {
    key: "investigacion", prefix: "INV", name: "Investigación de incidente, accidente o enfermedad laboral", phase: "verificar",
    description: "Investigación con el equipo que exige la norma (jefe inmediato, COPASST o Vigía y responsable del SG-SST), causas inmediatas y básicas, y plan de acción. Plazo: 15 días siguientes al evento; si fue grave o mortal, el informe se remite a la ARL en ese mismo plazo.",
    norm: "Res. 1401/2007 · Res. 0312/2019 est. 3.2.2", frequency: "Cada incidente, accidente o enfermedad laboral",
    titleField: "event", dateField: "date", dueField: "dueDate", closable: true, retain20: true,
    signatures: [{ role: "boss", label: "Jefe inmediato" }, { role: "copasst", label: "Representante COPASST / Vigía" }, SIGN_RESP],
    fields: [
      { key: "event", label: "Evento investigado (código del reporte)", type: "text", required: true, hint: "Ej.: ACC-0004", wide: true },
      { key: "date", label: "Fecha de la investigación", type: "date", required: true },
      { key: "team", label: "Equipo investigador", type: "rows", columns: [{ key: "name", label: "Nombre" }, { key: "role", label: "Rol" }], rows: 4, wide: true },
      { key: "facts", label: "Descripción de los hechos", type: "textarea", required: true, wide: true },
      { key: "immediateActs", label: "Causas inmediatas: actos subestándar", type: "textarea", wide: true },
      { key: "immediateConditions", label: "Causas inmediatas: condiciones subestándar", type: "textarea", wide: true },
      { key: "personal", label: "Causas básicas: factores personales", type: "textarea", wide: true },
      { key: "job", label: "Causas básicas: factores del trabajo", type: "textarea", wide: true },
      { key: "actions", label: "Plan de acción", type: "rows", columns: [{ key: "action", label: "Acción" }, { key: "kind", label: "Tipo (fuente / medio / trabajador)" }, { key: "owner", label: "Responsable" }, { key: "date", label: "Fecha", type: "date" }], rows: 5, wide: true },
      { key: "dueDate", label: "Fecha límite de las acciones", type: "date" },
      { key: "arlSent", label: "Fecha de remisión del informe a la ARL (accidente grave o mortal)", type: "date", hint: "Dentro de los 15 días siguientes al evento (Res. 1401/2007 art. 14)" },
    ],
  },
  {
    key: "acta-copasst", prefix: "COP", name: "Acta de reunión del COPASST o Vigía", phase: "verificar",
    description: "Reunión mensual del Comité Paritario de SST (o del Vigía en empresas de menos de 10 trabajadores), y extraordinaria tras un accidente grave: asistentes, temas y compromisos. El desarrollo puede precargarse con los datos del mes.",
    norm: "Res. 2013/1986 · Decreto 1072/2015 art. 2.2.4.6.2 · Res. 0312/2019 est. 1.1.6", frequency: "Mensual",
    titleField: "number", dateField: "date", signatures: [{ role: "president", label: "Presidente" }, { role: "secretary", label: "Secretario" }],
    fields: [
      { key: "committee", label: "Comité", type: "select", options: o("COPASST", "Vigía de SST"), required: true },
      { key: "kind", label: "Tipo de reunión", type: "select", options: o("Ordinaria", "Extraordinaria"), hint: "Extraordinaria: dentro de los 5 días siguientes a un accidente grave o mortal (Res. 2013/1986 art. 7)" },
      { key: "number", label: "Acta número", type: "text", required: true },
      { key: "date", label: "Fecha", type: "date", required: true },
      { key: "attendees", label: "Asistentes", type: "employees", wide: true },
      { key: "agenda", label: "Orden del día", type: "textarea", required: true, wide: true },
      { key: "development", label: "Desarrollo de la reunión", type: "textarea", wide: true },
      { key: "commitments", label: "Compromisos", type: "rows", columns: [{ key: "what", label: "Compromiso" }, { key: "owner", label: "Responsable" }, { key: "date", label: "Fecha", type: "date" }], rows: 5, wide: true },
    ],
  },
  {
    key: "acta-ccl", prefix: "CCL", name: "Acta del Comité de Convivencia Laboral", phase: "verificar",
    description: "Reunión ordinaria mensual o extraordinaria (cada vez que llega una queja) del Comité de Convivencia Laboral. Quórum: la mitad más uno. No incluya nombres de las partes: use el código del caso.",
    norm: "Res. 3461/2025 art. 9 y 10 · Ley 1010/2006 · Res. 0312/2019 est. 1.1.8", frequency: "Mensual y cada vez que se reciba una queja",
    titleField: "number", dateField: "date", signatures: [{ role: "president", label: "Presidente" }, { role: "secretary", label: "Secretario" }],
    fields: [
      { key: "number", label: "Acta número", type: "text", required: true },
      { key: "kind", label: "Tipo de reunión", type: "select", options: o("Ordinaria", "Extraordinaria por queja"), required: true },
      { key: "date", label: "Fecha", type: "date", required: true },
      { key: "attendees", label: "Asistentes", type: "employees", wide: true },
      { key: "quorum", label: "¿Hubo quórum (mitad más uno)?", type: "select", options: o("Sí", "No"), required: true },
      { key: "cases", label: "Códigos de los casos tratados", type: "text", hint: "Ej.: CCQ-0002" },
      { key: "development", label: "Desarrollo (sin datos que identifiquen a las partes)", type: "textarea", wide: true },
      { key: "commitments", label: "Compromisos", type: "rows", columns: [{ key: "what", label: "Compromiso" }, { key: "owner", label: "Responsable" }, { key: "date", label: "Fecha", type: "date" }], rows: 4, wide: true },
    ],
  },
  {
    key: "queja-ccl", prefix: "CCQ", name: "Caso del Comité de Convivencia Laboral", phase: "verificar",
    description: "Trámite preventivo de una queja de acoso laboral con los plazos de la norma: 5 días para recibirla, examinar el caso, escuchar a las partes y proponer el plan de mejora (prorrogables con justificación), y máximo 65 días calendario en total. El comité no decide si hubo acoso. El acoso sexual no es competencia del comité: se tramita por el procedimiento de la Ley 2365 de 2024.",
    norm: "Res. 3461/2025 art. 6 · Ley 1010/2006", frequency: "Cada queja",
    titleField: "caseCode", dateField: "received", dueField: "deadline", closable: true, sensitive: true,
    fields: [
      { key: "caseCode", label: "Código interno del caso (sin nombres)", type: "text", required: true },
      { key: "received", label: "Fecha de recepción de la queja", type: "date", required: true },
      { key: "deadline", label: "Fecha límite del trámite (65 días calendario)", type: "date", required: true },
      { key: "heard", label: "Fecha en que se escuchó a las partes", type: "date" },
      { key: "dialogue", label: "Fecha de la reunión de diálogo", type: "date" },
      { key: "plan", label: "Plan de mejora y compromisos", type: "textarea", wide: true },
      { key: "extension", label: "Justificación de prórrogas", type: "textarea", wide: true },
      { key: "outcome", label: "Resultado", type: "select", options: o("En trámite", "Acuerdo y seguimiento mensual", "Sin acuerdo: informado a la alta dirección", "Recomendaciones incumplidas: informado a la alta dirección", "Archivado") },
      { key: "management", label: "Fecha del informe a la alta dirección", type: "date" },
    ],
  },
  {
    key: "comite", prefix: "COM", name: "Conformación de comité o vigía", phase: "planear",
    description: "Elección o designación del COPASST, el Vigía de SST o el Comité de Convivencia Laboral, con sus integrantes. Vigencia de 2 años: la app avisa cuándo hay que renovarlo. Las empresas con 2 o más centros de trabajo conforman un Comité de Convivencia central y uno por centro.",
    norm: "Res. 2013/1986 · Decreto 1072/2015 art. 2.2.4.6.2 · Res. 3461/2025 art. 3 y 5 · Res. 0312/2019 est. 1.1.6 y 1.1.8", frequency: "Cada 2 años",
    titleField: "committee", dateField: "communicated", dueField: "expires",
    fields: [
      { key: "committee", label: "Comité", type: "select", options: o("COPASST", "Vigía de SST", "Comité de Convivencia Laboral"), required: true },
      { key: "site", label: "Centro de trabajo", type: "text", hint: "Si la empresa tiene varios" },
      { key: "communicated", label: "Fecha de comunicación de la elección o designación", type: "date", required: true },
      { key: "expires", label: "Vence (2 años después)", type: "date", required: true },
      { key: "election", label: "Mecanismo de elección de los trabajadores", type: "text", hint: "Votación secreta con escrutinio público" },
      { key: "members", label: "Integrantes", type: "rows", columns: [{ key: "name", label: "Nombre" }, { key: "side", label: "Representa (empleador / trabajadores)" }, { key: "role", label: "Principal / suplente" }, { key: "position", label: "Cargo en el comité" }], rows: 8, wide: true },
      { key: "training", label: "Capacitación de los integrantes", type: "textarea", wide: true },
    ],
  },
  {
    key: "auditoria", prefix: "AUD", name: "Auditoría interna del SG-SST", phase: "verificar",
    description: "Auditoría anual de cumplimiento del SG-SST, planificada con el COPASST.",
    norm: "Decreto 1072/2015 art. 2.2.4.6.29 · Res. 0312/2019 est. 6.1.2 y 6.1.4", frequency: "Anual",
    titleField: "scope", dateField: "date", signatures: [{ role: "auditor", label: "Auditor" }],
    fields: [
      { key: "scope", label: "Alcance", type: "text", required: true, wide: true },
      { key: "date", label: "Fecha", type: "date", required: true },
      { key: "auditor", label: "Auditor (competente e independiente)", type: "text", required: true },
      { key: "copasst", label: "¿Se planificó con el COPASST?", type: "select", options: o("Sí", "No") },
      { key: "findings", label: "Hallazgos", type: "rows", columns: [{ key: "finding", label: "Hallazgo" }, { key: "kind", label: "Tipo (NC mayor / menor / observación)" }, { key: "clause", label: "Requisito" }], rows: 6, wide: true },
      { key: "conclusion", label: "Conclusión", type: "textarea", wide: true },
    ],
  },
  {
    key: "revision-direccion", prefix: "RVD", name: "Revisión por la alta dirección", phase: "verificar",
    description: "Revisión anual del SG-SST por la gerencia: resultados, indicadores, auditoría y decisiones.",
    norm: "Decreto 1072/2015 art. 2.2.4.6.31 · Res. 0312/2019 est. 6.1.3", frequency: "Anual",
    titleField: "period", dateField: "date", signatures: [{ role: "manager", label: "Representante legal" }, SIGN_RESP],
    fields: [
      { key: "period", label: "Periodo revisado", type: "text", required: true },
      { key: "date", label: "Fecha", type: "date", required: true },
      { key: "participants", label: "Participantes", type: "text" },
      { key: "results", label: "Resultados del SG-SST e indicadores", type: "textarea", wide: true },
      { key: "audit", label: "Resultados de la auditoría", type: "textarea", wide: true },
      { key: "resources", label: "Suficiencia de recursos", type: "textarea", wide: true },
      { key: "decisions", label: "Decisiones y cambios", type: "textarea", required: true, wide: true },
    ],
  },

  // ─────────────── ACTUAR ───────────────
  {
    key: "accion", prefix: "ACM", name: "Acción correctiva, preventiva o de mejora", phase: "actuar",
    description: "Acciones originadas en inspecciones, investigaciones, auditorías, la autoevaluación o requerimientos de la ARL y autoridades.",
    norm: "Decreto 1072/2015 art. 2.2.4.6.33 · Res. 0312/2019 est. 7.1.1 a 7.1.4", frequency: "Cuando se identifique",
    titleField: "description", dateField: "date", dueField: "dueDate", closable: true,
    fields: [
      { key: "kind", label: "Tipo", type: "select", options: o("Correctiva", "Preventiva", "De mejora"), required: true },
      { key: "origin", label: "Origen", type: "select", options: o("Inspección", "Investigación de accidente", "Auditoría", "Autoevaluación de estándares", "Revisión por la dirección", "Requerimiento ARL o autoridad", "Reporte de trabajadores", "Otro"), required: true },
      { key: "reference", label: "Registro de origen (código)", type: "text" },
      { key: "date", label: "Fecha", type: "date", required: true },
      { key: "description", label: "Descripción del problema", type: "textarea", required: true, wide: true },
      { key: "cause", label: "Causa raíz", type: "textarea", wide: true },
      { key: "action", label: "Acción a tomar", type: "textarea", required: true, wide: true },
      { key: "owner", label: "Responsable", type: "text", required: true },
      { key: "dueDate", label: "Fecha límite", type: "date", required: true },
      { key: "effectiveness", label: "Verificación de eficacia", type: "textarea", wide: true },
    ],
  },
];

export const FORM_BY_KEY = new Map(FORMS.map((f) => [f.key, f]));
export const formOf = (key: string) => FORM_BY_KEY.get(key);

// ───────────── Campos confidenciales dentro de formatos no confidenciales ─────────────

/** Claves de los campos con datos de salud del formato (vacío si no tiene). */
export const confidentialKeys = (def: Pick<FormDef, "fields">) => def.fields.filter((f) => f.confidential).map((f) => f.key);

/**
 * El formato tal como lo ve quien NO tiene sst.confidential: sin sus campos de salud. Se usa para ver,
 * listar, imprimir, exportar y editar; al guardar, los campos ocultos conservan su valor (`mergeHidden`).
 */
export function visibleDef(def: FormDef, confidential: boolean): FormDef {
  if (confidential || !def.fields.some((f) => f.confidential)) return def;
  return { ...def, fields: def.fields.filter((f) => !f.confidential) };
}

/** Datos sin los campos de salud (para quien no tiene sst.confidential). */
export function visibleData(def: FormDef, data: Record<string, unknown>, confidential: boolean): Record<string, unknown> {
  if (confidential) return data;
  const hide = new Set(confidentialKeys(def));
  return hide.size ? Object.fromEntries(Object.entries(data).filter(([k]) => !hide.has(k))) : data;
}

/** Edición parcial: lo que no se pudo ver (campos de salud) se conserva tal como estaba; nunca se borra. */
export function mergeHidden(def: FormDef, prev: Record<string, unknown>, next: Record<string, unknown>, confidential: boolean) {
  if (confidential) return next;
  const out = { ...next };
  for (const k of confidentialKeys(def)) { if (k in prev) out[k] = prev[k]; else delete out[k]; }
  return out;
}
