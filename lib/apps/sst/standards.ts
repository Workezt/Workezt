/**
 * Estándares mínimos del SG-SST — Resolución 0312 de 2019.
 *  - Tabla de valores (art. 27): 60 ítems con su peso; suman 100.
 *  - Empresas de 10 o menos trabajadores, riesgo I-III (art. 3): 7 estándares.
 *  - Empresas de 11 a 50 trabajadores, riesgo I-III (art. 9): 21 estándares.
 *  - Más de 50 trabajadores, o riesgo IV-V (art. 16): los 60 ítems.
 * Calificación (art. 28): menor a 60 % crítico, 60 a 85 % moderadamente aceptable, mayor a 85 % aceptable.
 * Para las empresas pequeñas los ítems de la tabla que no les aplican reciben el puntaje máximo, así que
 * su puntaje es 100 menos el peso de los ítems de la tabla que cubre cada estándar que no cumplen.
 */

export type Item = { code: string; name: string; weight: number; group: string };

const G = {
  rec: "I. Recursos",
  gi: "II. Gestión integral del SG-SST",
  sal: "III. Gestión de la salud",
  pel: "IV. Gestión de peligros y riesgos",
  ame: "V. Gestión de amenazas",
  ver: "VI. Verificación del SG-SST",
  mej: "VII. Mejoramiento",
};

export const CYCLE_OF_GROUP: Record<string, string> = {
  [G.rec]: "Planear", [G.gi]: "Planear", [G.sal]: "Hacer", [G.pel]: "Hacer", [G.ame]: "Hacer", [G.ver]: "Verificar", [G.mej]: "Actuar",
};

export const ITEMS_60: Item[] = [
  { code: "1.1.1", group: G.rec, weight: 0.5, name: "Responsable del Sistema de Gestión de SST" },
  { code: "1.1.2", group: G.rec, weight: 0.5, name: "Responsabilidades en el SG-SST" },
  { code: "1.1.3", group: G.rec, weight: 0.5, name: "Asignación de recursos para el SG-SST" },
  { code: "1.1.4", group: G.rec, weight: 0.5, name: "Afiliación al Sistema General de Riesgos Laborales" },
  { code: "1.1.5", group: G.rec, weight: 0.5, name: "Pago de pensión de trabajadores de alto riesgo" },
  { code: "1.1.6", group: G.rec, weight: 0.5, name: "Conformación del COPASST" },
  { code: "1.1.7", group: G.rec, weight: 0.5, name: "Capacitación de los integrantes del COPASST" },
  { code: "1.1.8", group: G.rec, weight: 0.5, name: "Conformación del Comité de Convivencia Laboral" },
  { code: "1.2.1", group: G.rec, weight: 2, name: "Programa de capacitación en promoción y prevención (PyP)" },
  { code: "1.2.2", group: G.rec, weight: 2, name: "Inducción y reinducción en SG-SST y actividades de PyP" },
  { code: "1.2.3", group: G.rec, weight: 2, name: "Responsables del SG-SST con curso virtual de 50 horas" },
  { code: "2.1.1", group: G.gi, weight: 1, name: "Política de SST firmada, fechada y comunicada al COPASST" },
  { code: "2.2.1", group: G.gi, weight: 1, name: "Objetivos definidos, claros, medibles y con metas, documentados y revisados" },
  { code: "2.3.1", group: G.gi, weight: 1, name: "Evaluación inicial e identificación de prioridades" },
  { code: "2.4.1", group: G.gi, weight: 2, name: "Plan anual de trabajo con objetivos, metas, responsables, recursos y cronograma, firmado" },
  { code: "2.5.1", group: G.gi, weight: 2, name: "Archivo o retención documental del SG-SST" },
  { code: "2.6.1", group: G.gi, weight: 1, name: "Rendición de cuentas sobre el desempeño" },
  { code: "2.7.1", group: G.gi, weight: 2, name: "Matriz legal" },
  { code: "2.8.1", group: G.gi, weight: 1, name: "Mecanismos de comunicación y autorreporte en SST" },
  { code: "2.9.1", group: G.gi, weight: 1, name: "Identificación y evaluación de SST para la adquisición de productos y servicios" },
  { code: "2.10.1", group: G.gi, weight: 2, name: "Evaluación y selección de proveedores y contratistas" },
  { code: "2.11.1", group: G.gi, weight: 1, name: "Evaluación del impacto de cambios internos y externos en el SG-SST" },
  { code: "3.1.1", group: G.sal, weight: 1, name: "Descripción sociodemográfica y diagnóstico de condiciones de salud" },
  { code: "3.1.2", group: G.sal, weight: 1, name: "Actividades de promoción y prevención en salud" },
  { code: "3.1.3", group: G.sal, weight: 1, name: "Información al médico de los perfiles de cargo" },
  { code: "3.1.4", group: G.sal, weight: 1, name: "Realización de evaluaciones médicas ocupacionales: peligros, periodicidad, comunicación al trabajador" },
  { code: "3.1.5", group: G.sal, weight: 1, name: "Custodia de historias clínicas" },
  { code: "3.1.6", group: G.sal, weight: 1, name: "Restricciones y recomendaciones médico-laborales" },
  { code: "3.1.7", group: G.sal, weight: 1, name: "Estilos de vida y entornos saludables (tabaquismo, alcoholismo, farmacodependencia)" },
  { code: "3.1.8", group: G.sal, weight: 1, name: "Agua potable, servicios sanitarios y disposición de basuras" },
  { code: "3.1.9", group: G.sal, weight: 1, name: "Eliminación adecuada de residuos sólidos, líquidos o gaseosos" },
  { code: "3.2.1", group: G.sal, weight: 2, name: "Reporte de accidentes de trabajo y enfermedad laboral a la ARL, EPS y Dirección Territorial del Ministerio del Trabajo" },
  { code: "3.2.2", group: G.sal, weight: 2, name: "Investigación de incidentes, accidentes y enfermedades laborales" },
  { code: "3.2.3", group: G.sal, weight: 1, name: "Registro y análisis estadístico de incidentes, accidentes y enfermedades laborales" },
  { code: "3.3.1", group: G.sal, weight: 1, name: "Medición de la frecuencia de la accidentalidad" },
  { code: "3.3.2", group: G.sal, weight: 1, name: "Medición de la severidad de la accidentalidad" },
  { code: "3.3.3", group: G.sal, weight: 1, name: "Medición de la mortalidad por accidentes de trabajo" },
  { code: "3.3.4", group: G.sal, weight: 1, name: "Medición de la prevalencia de la enfermedad laboral" },
  { code: "3.3.5", group: G.sal, weight: 1, name: "Medición de la incidencia de la enfermedad laboral" },
  { code: "3.3.6", group: G.sal, weight: 1, name: "Medición del ausentismo por causa médica" },
  { code: "4.1.1", group: G.pel, weight: 4, name: "Metodología para la identificación de peligros, evaluación y valoración de riesgos" },
  { code: "4.1.2", group: G.pel, weight: 4, name: "Identificación de peligros con participación de todos los niveles de la empresa" },
  { code: "4.1.3", group: G.pel, weight: 3, name: "Identificación de sustancias catalogadas como cancerígenas o con toxicidad aguda" },
  { code: "4.1.4", group: G.pel, weight: 4, name: "Mediciones ambientales (químicos, físicos y biológicos)" },
  { code: "4.2.1", group: G.pel, weight: 2.5, name: "Implementación de medidas de prevención y control de peligros/riesgos identificados" },
  { code: "4.2.2", group: G.pel, weight: 2.5, name: "Verificación de aplicación de medidas de prevención y control por parte de los trabajadores" },
  { code: "4.2.3", group: G.pel, weight: 2.5, name: "Elaboración de procedimientos, instructivos, fichas y protocolos" },
  { code: "4.2.4", group: G.pel, weight: 2.5, name: "Realización de inspecciones sistemáticas a instalaciones, maquinaria o equipos con participación del COPASST" },
  { code: "4.2.5", group: G.pel, weight: 2.5, name: "Mantenimiento periódico de instalaciones, equipos, máquinas y herramientas" },
  { code: "4.2.6", group: G.pel, weight: 2.5, name: "Entrega de elementos de protección personal (EPP), se verifica con contratistas y subcontratistas" },
  { code: "5.1.1", group: G.ame, weight: 5, name: "Plan de prevención, preparación y respuesta ante emergencias" },
  { code: "5.1.2", group: G.ame, weight: 5, name: "Brigada de prevención conformada, capacitada y dotada" },
  { code: "6.1.1", group: G.ver, weight: 1.25, name: "Definición de indicadores del SG-SST de acuerdo con las condiciones de la empresa" },
  { code: "6.1.2", group: G.ver, weight: 1.25, name: "La empresa adelanta auditoría por lo menos una vez al año" },
  { code: "6.1.3", group: G.ver, weight: 1.25, name: "Revisión anual por la alta dirección, resultados y alcance de la auditoría" },
  { code: "6.1.4", group: G.ver, weight: 1.25, name: "Planificación de auditorías con el COPASST" },
  { code: "7.1.1", group: G.mej, weight: 2.5, name: "Definición de acciones preventivas y correctivas con base en resultados del SG-SST" },
  { code: "7.1.2", group: G.mej, weight: 2.5, name: "Acciones de mejora conforme a la revisión de la alta dirección" },
  { code: "7.1.3", group: G.mej, weight: 2.5, name: "Acciones de mejora con base en investigaciones de accidentes y enfermedades laborales" },
  { code: "7.1.4", group: G.mej, weight: 2.5, name: "Elaboración del plan de mejoramiento e implementación de medidas y acciones correctivas solicitadas por autoridades y ARL" },
];

/** Estándar de empresa pequeña → ítems de la tabla de valores que cubre */
export type SmallStandard = { code: string; name: string; covers: string[] };

export const STANDARDS_7: SmallStandard[] = [
  { code: "1", name: "Asignación de persona que diseña el Sistema de Gestión de SST", covers: ["1.1.1"] },
  { code: "2", name: "Afiliación al Sistema de Seguridad Social Integral", covers: ["1.1.4"] },
  { code: "3", name: "Capacitación en SST", covers: ["1.2.1", "1.2.2"] },
  { code: "4", name: "Plan Anual de Trabajo", covers: ["2.4.1"] },
  { code: "5", name: "Evaluaciones médicas ocupacionales", covers: ["3.1.4"] },
  { code: "6", name: "Identificación de peligros; evaluación y valoración de riesgos", covers: ["4.1.1", "4.1.2"] },
  { code: "7", name: "Medidas de prevención y control frente a peligros/riesgos identificados", covers: ["4.2.1", "4.2.2"] },
];

export const STANDARDS_21: SmallStandard[] = [
  { code: "1", name: "Asignación de una persona que diseñe el Sistema de Gestión de SST", covers: ["1.1.1"] },
  { code: "2", name: "Asignación de recursos para el Sistema de Gestión de SST", covers: ["1.1.3"] },
  { code: "3", name: "Afiliación al Sistema de Seguridad Social Integral", covers: ["1.1.4"] },
  { code: "4", name: "Conformación y funcionamiento del COPASST", covers: ["1.1.6", "1.1.7"] },
  { code: "5", name: "Conformación y funcionamiento del Comité de Convivencia Laboral", covers: ["1.1.8"] },
  { code: "6", name: "Programa de capacitación", covers: ["1.2.1", "1.2.2"] },
  { code: "7", name: "Política de Seguridad y Salud en el Trabajo", covers: ["2.1.1"] },
  { code: "8", name: "Plan Anual de Trabajo", covers: ["2.4.1"] },
  { code: "9", name: "Archivo y retención documental del Sistema de Gestión de SST", covers: ["2.5.1"] },
  { code: "10", name: "Descripción sociodemográfica y diagnóstico de condiciones de salud", covers: ["3.1.1"] },
  { code: "11", name: "Actividades de medicina del trabajo y de prevención y promoción de la salud", covers: ["3.1.2"] },
  { code: "12", name: "Evaluaciones médicas ocupacionales", covers: ["3.1.4"] },
  { code: "13", name: "Restricciones y recomendaciones médicas laborales", covers: ["3.1.6"] },
  { code: "14", name: "Reporte de accidentes de trabajo y enfermedades laborales", covers: ["3.2.1"] },
  { code: "15", name: "Investigación de incidentes, accidentes de trabajo y enfermedades cuando sean diagnosticadas como laborales", covers: ["3.2.2"] },
  { code: "16", name: "Identificación de peligros y evaluación y valoración de riesgos", covers: ["4.1.1", "4.1.2"] },
  { code: "17", name: "Mantenimiento periódico de instalaciones, equipos, máquinas y herramientas", covers: ["4.2.5"] },
  { code: "18", name: "Entrega de los elementos de protección personal (EPP) y capacitación en uso adecuado", covers: ["4.2.6"] },
  { code: "19", name: "Plan de prevención, preparación y respuesta ante emergencias", covers: ["5.1.1"] },
  { code: "20", name: "Brigada de prevención, preparación y respuesta ante emergencias", covers: ["5.1.2"] },
  { code: "21", name: "Revisión por la alta dirección", covers: ["6.1.3"] },
];

export type Tier = "7" | "21" | "60";
export const TIERS: { key: Tier; label: string }[] = [
  { key: "7", label: "10 o menos trabajadores, riesgo I, II o III (7 estándares)" },
  { key: "21", label: "11 a 50 trabajadores, riesgo I, II o III (21 estándares)" },
  { key: "60", label: "Más de 50 trabajadores, o riesgo IV o V (60 estándares)" },
];

/** Tamaño sugerido: menos de 51 trabajadores con riesgo hasta III usa la lista corta */
export function suggestTier(workers: number, maxRisk: number): Tier {
  if (maxRisk >= 4 || workers > 50) return "60";
  return workers <= 10 ? "7" : "21";
}

/** Por qué se sugiere ese tamaño (trabajadores activos y la clase de riesgo ARL más alta, Res. 0312 art. 3, 9 y 16). */
export function tierReason(workers: number, maxRisk: number): string {
  const risk = ["I", "II", "III", "IV", "V"][Math.min(Math.max(maxRisk, 1), 5) - 1];
  const w = `${workers} trabajador${workers === 1 ? "" : "es"} activo${workers === 1 ? "" : "s"}`;
  if (maxRisk >= 4) return `${w} y al menos uno con riesgo ARL ${risk}: con riesgo IV o V aplican los 60 estándares sin importar el tamaño (art. 16).`;
  if (workers > 50) return `${w} (más de 50): aplican los 60 estándares (art. 16).`;
  return workers <= 10
    ? `${w}, riesgo máximo ${risk}: 10 o menos trabajadores con riesgo I a III aplican 7 estándares (art. 3).`
    : `${w}, riesgo máximo ${risk}: de 11 a 50 trabajadores con riesgo I a III aplican 21 estándares (art. 9).`;
}

export type Answer = "cumple" | "no_cumple" | "no_aplica";
/** Ítems a calificar según el tamaño: código, nombre y peso en la tabla de valores */
export function itemsFor(tier: Tier): { code: string; name: string; weight: number; group?: string }[] {
  if (tier === "60") return ITEMS_60;
  const weight = new Map(ITEMS_60.map((i) => [i.code, i.weight]));
  return (tier === "7" ? STANDARDS_7 : STANDARDS_21).map((s) => ({ code: s.code, name: s.name, weight: s.covers.reduce((a, c) => a + (weight.get(c) ?? 0), 0) }));
}

/** `failing`: ítems calificados «No cumple» (van al plan de mejoramiento); `unanswered`: ítems sin evaluar (no suman ni crean acciones). */
export type Score = { score: number; band: "critico" | "moderado" | "aceptable"; label: string; answered: number; total: number; failing: string[]; unanswered: string[]; complete: boolean };

/**
 * Puntaje de la autoevaluación. Cumple y No aplica (justificado) suman el peso; No cumple y sin responder no.
 * Para 7 y 21 estándares, los ítems de la tabla que no les aplican suman su peso completo (art. 27).
 */
export function scoreEvaluation(tier: Tier, answers: Record<string, Answer | undefined>): Score {
  const items = itemsFor(tier);
  const outside = tier === "60" ? 0 : 100 - items.reduce((a, i) => a + i.weight, 0);
  const got = items.reduce((a, i) => a + (answers[i.code] === "cumple" || answers[i.code] === "no_aplica" ? i.weight : 0), 0);
  const score = Math.round((outside + got) * 100) / 100;
  const band = score < 60 ? "critico" : score <= 85 ? "moderado" : "aceptable";
  return {
    score, band, label: BAND_LABEL[band],
    answered: items.filter((i) => answers[i.code]).length, total: items.length,
    failing: items.filter((i) => answers[i.code] === "no_cumple").map((i) => i.code),
    unanswered: items.filter((i) => !answers[i.code]).map((i) => i.code),
    complete: items.every((i) => answers[i.code]),
  };
}

export const BAND_LABEL = { critico: "Crítico", moderado: "Moderadamente aceptable", aceptable: "Aceptable" } as const;
export const BAND_TONE = { critico: "rose", moderado: "amber", aceptable: "emerald" } as const;
/** Qué exige el art. 28 según la calificación */
export const BAND_ACTION = {
  critico: "Plan de mejoramiento inmediato, enviarlo a la ARL dentro de los 3 meses siguientes y seguimiento anual del Ministerio del Trabajo.",
  moderado: "Plan de mejoramiento, enviarlo a la ARL y mantenerlo a disposición del Ministerio del Trabajo.",
  aceptable: "Mantener la calificación e incluir las mejoras detectadas en el plan anual de trabajo.",
} as const;
