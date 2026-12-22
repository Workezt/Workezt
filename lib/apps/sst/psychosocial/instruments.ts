// ═══════════════ Batería de instrumentos para la evaluación de factores de riesgo psicosocial ═══════════════
// Ministerio de la Protección Social – Pontificia Universidad Javeriana (2010), adoptada como referente técnico
// obligatorio por la Resolución 2764 de 2022 del Ministerio del Trabajo (art. 1 y 4).
//
// FUENTES OFICIALES (textos copiados al pie de la letra; no se puede modificar la forma ni el fondo, Res. 2764/2022 art. 4):
//  [M]  Manual completo de la batería (2010), publicado por el Fondo de Riesgos Laborales en cuatro partes:
//       https://fondoriesgoslaborales.gov.co/wp-content/uploads/2018/10/Bateria-riesgo-psicosocial-1.pdf  (manual general,
//         manual del cuestionario intralaboral: tablas 21–34 de calificación, factores y baremos)
//       https://fondoriesgoslaborales.gov.co/wp-content/uploads/2018/10/Bateria-riesgo-psicosocial-2.pdf  (forma B, ficha de datos generales)
//       https://fondoriesgoslaborales.gov.co/wp-content/uploads/2018/10/Bateria-riesgo-psicosocial-3.pdf
//       https://fondoriesgoslaborales.gov.co/wp-content/uploads/2018/10/Bateria-riesgo-psicosocial-4.pdf  (cuestionario para la
//         evaluación del estrés, tercera versión: tablas 4–6 y anexo 1)
//  [IA] Cuestionarios intralaborales formas A y B (texto de los ítems, idéntico al de [M] salvo tildes corregidas en «quién»):
//       https://www.fondoriesgoslaborales.gov.co/wp-content/uploads/2025/06/2.1.-Cuestionarios-de-factores-de-riesgo-psicosociales-intralaboral-forma-AyB.pdf
//  [EX] Manual del cuestionario extralaboral (versión publicada en 2025: ítems, tablas 11–18 y 34):
//       https://www.fondoriesgoslaborales.gov.co/wp-content/uploads/2025/06/3.-Manual-evaluacion-de-factores-de-riesgo-psicosociales-extralaboral.pdf
//       Diferencia con la edición de 2010 ([M] parte 3): la dimensión «Tiempo fuera del trabajo» pasó a llamarse «Balance entre
//       la vida laboral y familiar» y cambió la redacción de los ítems 14, 15 y 16 (y el encabezado de su sección). Los ítems de
//       cada dimensión, la calificación, los factores y los baremos son los mismos. Se usa la versión publicada más reciente
//       (Res. 2764/2022 art. 1 parágrafo: el Ministerio publica las actualizaciones en fondoriesgoslaborales.gov.co).
//
// Verificación hecha al cargar: cada factor de transformación es 4 × número de ítems de la dimensión (intra y extra), los
// dominios y totales suman sus dimensiones (164/84/200/44 → 492 en la forma A; 120/72/156/40 → 388 en la B; 124 extralaboral;
// 616 y 512 los totales generales), el máximo del cuestionario de estrés da 61,16 y los rangos de cada baremo son contiguos
// (lo revisa scripts/test-sst-psychosocial.ts). Los ejemplos numéricos de los manuales también están en la prueba.

export type Forma = "A" | "B";
export type InstrumentKey = "intralaboral" | "extralaboral" | "estres" | "ficha";
export type RiskLevel = "sin-riesgo" | "bajo" | "medio" | "alto" | "muy-alto";
export type StressLevel = "muy-bajo" | "bajo" | "medio" | "alto" | "muy-alto";

/** Orden recomendado por los manuales: intralaboral, extralaboral, estrés y por último la ficha de datos generales ([EX] p. 29–30). */
export const INSTRUMENT_ORDER: InstrumentKey[] = ["intralaboral", "extralaboral", "estres", "ficha"];
export const INSTRUMENT_LABEL: Record<InstrumentKey, string> = {
  intralaboral: "Cuestionario de factores de riesgo psicosocial intralaboral",
  extralaboral: "Cuestionario de factores psicosociales extralaborales",
  estres: "Cuestionario para la evaluación del estrés – tercera versión",
  ficha: "Ficha de datos generales",
};
export const INSTRUMENT_SHORT: Record<InstrumentKey, string> = { intralaboral: "Intralaboral", extralaboral: "Extralaboral", estres: "Estrés", ficha: "Ficha de datos" };

export const RISK_LABEL: Record<RiskLevel, string> = {
  "sin-riesgo": "Sin riesgo o riesgo despreciable", bajo: "Riesgo bajo", medio: "Riesgo medio", alto: "Riesgo alto", "muy-alto": "Riesgo muy alto",
};
export const STRESS_LABEL: Record<StressLevel, string> = { "muy-bajo": "Muy bajo", bajo: "Bajo", medio: "Medio", alto: "Alto", "muy-alto": "Muy alto" };
export const RISK_ORDER: RiskLevel[] = ["sin-riesgo", "bajo", "medio", "alto", "muy-alto"];
export const STRESS_ORDER: StressLevel[] = ["muy-bajo", "bajo", "medio", "alto", "muy-alto"];

/** Interpretación genérica de los niveles de riesgo ([M] cuestionario intralaboral, paso 5; igual en el extralaboral). */
export const RISK_MEANING: Record<RiskLevel, string> = {
  "sin-riesgo": "Ausencia de riesgo o riesgo tan bajo que no amerita desarrollar actividades de intervención. Las dimensiones y dominios que se encuentren bajo esta categoría serán objeto de acciones o programas de promoción.",
  bajo: "No se espera que los factores psicosociales que obtengan puntuaciones de este nivel estén relacionados con síntomas o respuestas de estrés significativas. Las dimensiones y dominios que se encuentren bajo esta categoría serán objeto de acciones o programas de intervención, a fin de mantenerlos en los niveles de riesgo más bajos posibles.",
  medio: "Nivel de riesgo en el que se esperaría una respuesta de estrés moderada. Las dimensiones y dominios que se encuentren bajo esta categoría ameritan observación y acciones sistemáticas de intervención para prevenir efectos perjudiciales en la salud.",
  alto: "Nivel de riesgo que tiene una importante posibilidad de asociación con respuestas de estrés alto y por tanto, las dimensiones y dominios que se encuentren bajo esta categoría requieren intervención en el marco de un sistema de vigilancia epidemiológica.",
  "muy-alto": "Nivel de riesgo con amplia posibilidad de asociarse a respuestas muy altas de estrés. Por consiguiente las dimensiones y dominios que se encuentren bajo esta categoría requieren intervención inmediata en el marco de un sistema de vigilancia epidemiológica.",
};
/** Interpretación genérica de los niveles de estrés ([M] parte 4, cuestionario de estrés, paso 5). */
export const STRESS_MEANING: Record<StressLevel, string> = {
  "muy-bajo": "Ausencia de síntomas de estrés u ocurrencia muy rara que no amerita desarrollar actividades de intervención específicas, salvo acciones o programas de promoción en salud.",
  bajo: "Es indicativo de baja frecuencia de síntomas de estrés y por tanto escasa afectación del estado general de salud. Es pertinente desarrollar acciones o programas de intervención, a fin de mantener la baja frecuencia de síntomas.",
  medio: "La presentación de síntomas es indicativa de una respuesta de estrés moderada. Los síntomas más frecuentes y críticos ameritan observación y acciones sistemáticas de intervención para prevenir efectos perjudiciales en la salud. Además, se sugiere identificar los factores de riesgo psicosocial intra y extralaboral que pudieran tener alguna relación con los efectos identificados.",
  alto: "La cantidad de síntomas y su frecuencia de presentación es indicativa de una respuesta de estrés alto. Los síntomas más críticos y frecuentes requieren intervención en el marco de un sistema de vigilancia epidemiológica. Además es muy importante identificar los factores de riesgo psicosocial intra y extralaboral que pudieran tener alguna relación con los efectos identificados.",
  "muy-alto": "La cantidad de síntomas y su frecuencia de presentación es indicativa de una respuesta de estrés severa y perjudicial para la salud. Los síntomas más críticos y frecuentes requieren intervención inmediata en el marco de un sistema de vigilancia epidemiológica. Así mismo, es imperativo identificar los factores de riesgo psicosocial intra y extralaboral que pudieran tener alguna relación con los efectos identificados.",
};

/** Opciones de respuesta de los cuestionarios intra y extralaboral (orden del formato impreso). */
export const LIKERT5 = ["Siempre", "Casi siempre", "Algunas veces", "Casi nunca", "Nunca"] as const;
/** Opciones del cuestionario de estrés. */
export const LIKERT4 = ["Siempre", "Casi siempre", "A veces", "Nunca"] as const;

/** Un rango de un baremo: [desde, hasta] en puntaje transformado (un decimal). Cinco rangos por fila, del nivel más bajo al más alto. */
export type Baremo = readonly [readonly [number, number], readonly [number, number], readonly [number, number], readonly [number, number], readonly [number, number]];
const b = (...r: [number, number][]) => r as unknown as Baremo;

/** Ocupación según la Tabla 1 del cuestionario intralaboral y la Tabla 16 del extralaboral. */
export const FORMA_LABEL: Record<Forma, string> = {
  A: "Forma A · jefes, profesionales y técnicos",
  B: "Forma B · auxiliares y operarios",
};
export const FORMA_HELP: Record<Forma, string> = {
  A: "Jefes (cargos de dirección o jefatura con personas a cargo) y profesionales o técnicos (dominio de una técnica o conocimiento, buen nivel de autonomía, toman decisiones con su criterio sin supervisar a otros).",
  B: "Auxiliares (conocimiento de una técnica o destreza, menor autonomía, siguen orientaciones de un superior) y operarios (no requieren conocimientos especiales, siguen instrucciones precisas).",
};

// ───────────── Cuestionario intralaboral ─────────────

export type IntraDimKey =
  | "liderazgo" | "relaciones" | "retroalimentacion" | "colaboradores"
  | "claridad" | "capacitacion" | "participacion" | "oportunidades" | "control"
  | "ambientales" | "emocionales" | "cuantitativas" | "influencia" | "responsabilidad" | "cargaMental" | "consistencia" | "jornada"
  | "pertenencia" | "reconocimiento";
export type IntraDomainKey = "liderazgo" | "control" | "demandas" | "recompensas";

export const INTRA_DOMAINS: { key: IntraDomainKey; name: string; dims: IntraDimKey[] }[] = [
  { key: "liderazgo", name: "Liderazgo y relaciones sociales en el trabajo", dims: ["liderazgo", "relaciones", "retroalimentacion", "colaboradores"] },
  { key: "control", name: "Control sobre el trabajo", dims: ["claridad", "capacitacion", "participacion", "oportunidades", "control"] },
  { key: "demandas", name: "Demandas del trabajo", dims: ["ambientales", "emocionales", "cuantitativas", "influencia", "responsabilidad", "cargaMental", "consistencia", "jornada"] },
  { key: "recompensas", name: "Recompensas", dims: ["pertenencia", "reconocimiento"] },
];

export const INTRA_DIM_NAME: Record<IntraDimKey, string> = {
  liderazgo: "Características del liderazgo",
  relaciones: "Relaciones sociales en el trabajo",
  retroalimentacion: "Retroalimentación del desempeño",
  colaboradores: "Relación con los colaboradores (subordinados)",
  claridad: "Claridad de rol",
  capacitacion: "Capacitación",
  participacion: "Participación y manejo del cambio",
  oportunidades: "Oportunidades para el uso y desarrollo de habilidades y conocimientos",
  control: "Control y autonomía sobre el trabajo",
  ambientales: "Demandas ambientales y de esfuerzo físico",
  emocionales: "Demandas emocionales",
  cuantitativas: "Demandas cuantitativas",
  influencia: "Influencia del trabajo sobre el entorno extralaboral",
  responsabilidad: "Exigencias de responsabilidad del cargo",
  cargaMental: "Demandas de carga mental",
  consistencia: "Consistencia del rol",
  jornada: "Demandas de la jornada de trabajo",
  pertenencia: "Recompensas derivadas de la pertenencia a la organización y del trabajo que se realiza",
  reconocimiento: "Reconocimiento y compensación",
};

const range = (a: number, z: number) => Array.from({ length: z - a + 1 }, (_, i) => a + i);

/** Tabla 23 [M]: ítems de cada dimensión (null = la forma no evalúa la dimensión). */
export const INTRA_DIM_ITEMS: Record<Forma, Record<IntraDimKey, number[] | null>> = {
  A: {
    liderazgo: range(63, 75), relaciones: range(76, 89), retroalimentacion: range(90, 94), colaboradores: range(115, 123),
    claridad: range(53, 59), capacitacion: range(60, 62), participacion: range(48, 51), oportunidades: range(39, 42), control: [44, 45, 46],
    ambientales: range(1, 12), emocionales: range(106, 114), cuantitativas: [13, 14, 15, 32, 43, 47], influencia: range(35, 38),
    responsabilidad: [19, 22, 23, 24, 25, 26], cargaMental: [16, 17, 18, 20, 21], consistencia: [27, 28, 29, 30, 52], jornada: [31, 33, 34],
    pertenencia: [95, 102, 103, 104, 105], reconocimiento: range(96, 101),
  },
  B: {
    liderazgo: range(49, 61), relaciones: range(62, 73), retroalimentacion: range(74, 78), colaboradores: null,
    claridad: range(41, 45), capacitacion: range(46, 48), participacion: range(38, 40), oportunidades: range(29, 32), control: [34, 35, 36],
    ambientales: range(1, 12), emocionales: range(89, 97), cuantitativas: [13, 14, 15], influencia: range(25, 28),
    responsabilidad: null, cargaMental: range(16, 20), consistencia: null, jornada: [21, 22, 23, 24, 33, 37],
    pertenencia: range(85, 88), reconocimiento: range(79, 84),
  },
};

/** Tablas 21 y 22 [M]: ítems que se califican Siempre = 0 … Nunca = 4. Los demás, Siempre = 4 … Nunca = 0. */
export const INTRA_SIEMPRE_CERO: Record<Forma, ReadonlySet<number>> = {
  A: new Set([4, 5, 6, 9, 12, 14, 32, 34, ...range(39, 51), ...range(53, 79), ...range(81, 105)]),
  B: new Set([4, 5, 6, 9, 12, 14, 22, 24, ...range(29, 65), ...range(67, 88), 97]),
};

/** Dimensiones que admiten hasta un ítem sin respuesta ([M] p. 79, «Importante»). En las demás todos los ítems deben responderse. */
export const INTRA_ONE_MISSING: ReadonlySet<IntraDimKey> = new Set(["liderazgo", "relaciones", "colaboradores", "ambientales"]);

/** Tabla 25 [M]: factores de transformación de las dimensiones. */
export const INTRA_DIM_FACTOR: Record<Forma, Partial<Record<IntraDimKey, number>>> = {
  A: { liderazgo: 52, relaciones: 56, retroalimentacion: 20, colaboradores: 36, claridad: 28, capacitacion: 12, participacion: 16, oportunidades: 16, control: 12, ambientales: 48, emocionales: 36, cuantitativas: 24, influencia: 16, responsabilidad: 24, cargaMental: 20, consistencia: 20, jornada: 12, pertenencia: 20, reconocimiento: 24 },
  B: { liderazgo: 52, relaciones: 48, retroalimentacion: 20, claridad: 20, capacitacion: 12, participacion: 12, oportunidades: 16, control: 12, ambientales: 48, emocionales: 36, cuantitativas: 12, influencia: 16, cargaMental: 20, jornada: 24, pertenencia: 16, reconocimiento: 24 },
};
/** Tabla 26 [M]: factores de los dominios. */
export const INTRA_DOMAIN_FACTOR: Record<Forma, Record<IntraDomainKey, number>> = {
  A: { liderazgo: 164, control: 84, demandas: 200, recompensas: 44 },
  B: { liderazgo: 120, control: 72, demandas: 156, recompensas: 40 },
};
/** Tabla 27 [M]: factor del total del cuestionario intralaboral. */
export const INTRA_TOTAL_FACTOR: Record<Forma, number> = { A: 492, B: 388 };
/** Tabla 28 [M] / Tabla 15 [EX]: factor del total general (intralaboral + extralaboral). */
export const GENERAL_TOTAL_FACTOR: Record<Forma, number> = { A: 616, B: 512 };

/** Tablas 29 (forma A) y 30 (forma B) [M]: baremos de las dimensiones. */
export const INTRA_DIM_BAREMO: Record<Forma, Partial<Record<IntraDimKey, Baremo>>> = {
  A: {
    liderazgo: b([0, 3.8], [3.9, 15.4], [15.5, 30.8], [30.9, 46.2], [46.3, 100]),
    relaciones: b([0, 5.4], [5.5, 16.1], [16.2, 25.0], [25.1, 37.5], [37.6, 100]),
    retroalimentacion: b([0, 10.0], [10.1, 25.0], [25.1, 40.0], [40.1, 55.0], [55.1, 100]),
    colaboradores: b([0, 13.9], [14.0, 25.0], [25.1, 33.3], [33.4, 47.2], [47.3, 100]),
    claridad: b([0, 0.9], [1.0, 10.7], [10.8, 21.4], [21.5, 39.3], [39.4, 100]),
    capacitacion: b([0, 0.9], [1.0, 16.7], [16.8, 33.3], [33.4, 50.0], [50.1, 100]),
    participacion: b([0, 12.5], [12.6, 25.0], [25.1, 37.5], [37.6, 50.0], [50.1, 100]),
    oportunidades: b([0, 0.9], [1.0, 6.3], [6.4, 18.8], [18.9, 31.3], [31.4, 100]),
    control: b([0, 8.3], [8.4, 25.0], [25.1, 41.7], [41.8, 58.3], [58.4, 100]),
    ambientales: b([0, 14.6], [14.7, 22.9], [23.0, 31.3], [31.4, 39.6], [39.7, 100]),
    emocionales: b([0, 16.7], [16.8, 25.0], [25.1, 33.3], [33.4, 47.2], [47.3, 100]),
    cuantitativas: b([0, 25.0], [25.1, 33.3], [33.4, 45.8], [45.9, 54.2], [54.3, 100]),
    influencia: b([0, 18.8], [18.9, 31.3], [31.4, 43.8], [43.9, 50.0], [50.1, 100]),
    responsabilidad: b([0, 37.5], [37.6, 54.2], [54.3, 66.7], [66.8, 79.2], [79.3, 100]),
    cargaMental: b([0, 60.0], [60.1, 70.0], [70.1, 80.0], [80.1, 90.0], [90.1, 100]),
    consistencia: b([0, 15.0], [15.1, 25.0], [25.1, 35.0], [35.1, 45.0], [45.1, 100]),
    jornada: b([0, 8.3], [8.4, 25.0], [25.1, 33.3], [33.4, 50.0], [50.1, 100]),
    pertenencia: b([0, 0.9], [1.0, 5.0], [5.1, 10.0], [10.1, 20.0], [20.1, 100]),
    reconocimiento: b([0, 4.2], [4.3, 16.7], [16.8, 25.0], [25.1, 37.5], [37.6, 100]),
  },
  B: {
    liderazgo: b([0, 3.8], [3.9, 13.5], [13.6, 25.0], [25.1, 38.5], [38.6, 100]),
    relaciones: b([0, 6.3], [6.4, 14.6], [14.7, 27.1], [27.2, 37.5], [37.6, 100]),
    retroalimentacion: b([0, 5.0], [5.1, 20.0], [20.1, 30.0], [30.1, 50.0], [50.1, 100]),
    claridad: b([0, 0.9], [1.0, 5.0], [5.1, 15.0], [15.1, 30.0], [30.1, 100]),
    capacitacion: b([0, 0.9], [1.0, 16.7], [16.8, 25.0], [25.1, 50.0], [50.1, 100]),
    participacion: b([0, 16.7], [16.8, 33.3], [33.4, 41.7], [41.8, 58.3], [58.4, 100]),
    oportunidades: b([0, 12.5], [12.6, 25.0], [25.1, 37.5], [37.6, 56.3], [56.4, 100]),
    control: b([0, 33.3], [33.4, 50.0], [50.1, 66.7], [66.8, 75.0], [75.1, 100]),
    ambientales: b([0, 22.9], [23.0, 31.3], [31.4, 39.6], [39.7, 47.9], [48.0, 100]),
    emocionales: b([0, 19.4], [19.5, 27.8], [27.9, 38.9], [39.0, 47.2], [47.3, 100]),
    cuantitativas: b([0, 16.7], [16.8, 33.3], [33.4, 41.7], [41.8, 50.0], [50.1, 100]),
    influencia: b([0, 12.5], [12.6, 25.0], [25.1, 31.3], [31.4, 50.0], [50.1, 100]),
    cargaMental: b([0, 50.0], [50.1, 65.0], [65.1, 75.0], [75.1, 85.0], [85.1, 100]),
    jornada: b([0, 25.0], [25.1, 37.5], [37.6, 45.8], [45.9, 58.3], [58.4, 100]),
    pertenencia: b([0, 0.9], [1.0, 6.3], [6.4, 12.5], [12.6, 18.8], [18.9, 100]),
    reconocimiento: b([0, 0.9], [1.0, 12.5], [12.6, 25.0], [25.1, 37.5], [37.6, 100]),
  },
};
/** Tablas 31 (forma A) y 32 (forma B) [M]: baremos de los dominios. */
export const INTRA_DOMAIN_BAREMO: Record<Forma, Record<IntraDomainKey, Baremo>> = {
  A: {
    liderazgo: b([0, 9.1], [9.2, 17.7], [17.8, 25.6], [25.7, 34.8], [34.9, 100]),
    control: b([0, 10.7], [10.8, 19.0], [19.1, 29.8], [29.9, 40.5], [40.6, 100]),
    demandas: b([0, 28.5], [28.6, 35.0], [35.1, 41.5], [41.6, 47.5], [47.6, 100]),
    recompensas: b([0, 4.5], [4.6, 11.4], [11.5, 20.5], [20.6, 29.5], [29.6, 100]),
  },
  B: {
    liderazgo: b([0, 8.3], [8.4, 17.5], [17.6, 26.7], [26.8, 38.3], [38.4, 100]),
    control: b([0, 19.4], [19.5, 26.4], [26.5, 34.7], [34.8, 43.1], [43.2, 100]),
    demandas: b([0, 26.9], [27.0, 33.3], [33.4, 37.8], [37.9, 44.2], [44.3, 100]),
    recompensas: b([0, 2.5], [2.6, 10.0], [10.1, 17.5], [17.6, 27.5], [27.6, 100]),
  },
};
/** Tabla 33 [M]: baremo del puntaje total intralaboral. */
export const INTRA_TOTAL_BAREMO: Record<Forma, Baremo> = {
  A: b([0, 19.7], [19.8, 25.8], [25.9, 31.5], [31.6, 38.0], [38.1, 100]),
  B: b([0, 20.6], [20.7, 26.0], [26.1, 31.2], [31.3, 38.7], [38.8, 100]),
};
/** Tabla 34 [M] y [EX]: baremo del puntaje total general (intralaboral + extralaboral). */
export const GENERAL_TOTAL_BAREMO: Record<Forma, Baremo> = {
  A: b([0, 18.8], [18.9, 24.4], [24.5, 29.5], [29.6, 35.4], [35.5, 100]),
  B: b([0, 19.9], [20.0, 24.8], [24.9, 29.5], [29.6, 35.4], [35.5, 100]),
};

/** Secciones del formato impreso: el encabezado aparece antes del ítem `from` ([IA]). */
export type Section = { from: number; text: string; filter?: { key: "servicio" | "jefe"; question: string; instruction: string } };
export const INTRA_SECTIONS: Record<Forma, Section[]> = {
  A: [
    { from: 1, text: "Las siguientes preguntas están relacionadas con las condiciones ambientales del(los) sitio(s) o lugar(es) donde habitualmente realiza su trabajo." },
    { from: 13, text: "Para responder a las siguientes preguntas piense en la cantidad de trabajo que usted tiene a cargo." },
    { from: 16, text: "Las siguientes preguntas están relacionadas con el esfuerzo mental que le exige su trabajo." },
    { from: 22, text: "Las siguientes preguntas están relacionadas con las responsabilidades y actividades que usted debe hacer en su trabajo" },
    { from: 31, text: "Las siguientes preguntas están relacionadas con la jornada de trabajo." },
    { from: 39, text: "Las siguientes preguntas están relacionadas con las decisiones y el control que le permite su trabajo." },
    { from: 48, text: "Las siguientes preguntas están relacionadas con cualquier tipo de cambio que ocurra en su trabajo." },
    { from: 53, text: "Las siguientes preguntas están relacionadas con la información que la empresa le ha dado sobre su trabajo." },
    { from: 60, text: "Las siguientes preguntas están relacionadas con la formación y capacitación que la empresa le facilita para hacer su trabajo." },
    { from: 63, text: "Las siguientes preguntas están relacionadas con el o los jefes con quien tenga más contacto." },
    { from: 76, text: "Las siguientes preguntas indagan sobre las relaciones con otras personas y el apoyo entre las personas de su trabajo." },
    { from: 90, text: "Las siguientes preguntas están relacionadas con la información que usted recibe sobre su rendimiento en el trabajo." },
    { from: 95, text: "Las siguientes preguntas están relacionadas con la satisfacción, reconocimiento y la seguridad que le ofrece su trabajo." },
    {
      from: 106, text: "Las siguientes preguntas están relacionadas con la atención a clientes y usuarios.",
      filter: { key: "servicio", question: "En mi trabajo debo brindar servicio a clientes o usuarios:", instruction: "Si su respuesta fue SÍ por favor responda las siguientes preguntas. Si su respuesta fue NO pase a las preguntas de la página siguiente." },
    },
    {
      from: 115, text: "Las siguientes preguntas están relacionadas con las personas que usted supervisa o dirige.",
      filter: { key: "jefe", question: "Soy jefe de otras personas en mi trabajo:", instruction: "Si su respuesta fue SÍ por favor responda las siguientes preguntas. Si su respuesta fue NO pase a las preguntas de la siguiente sección: FICHA DE DATOS GENERALES." },
    },
  ],
  B: [
    { from: 1, text: "Las siguientes preguntas están relacionadas con las condiciones ambientales del(los) sitio(s) o lugar(es) donde habitualmente realiza su trabajo." },
    { from: 13, text: "Para responder a las siguientes preguntas piense en la cantidad de trabajo que usted tiene a cargo." },
    { from: 16, text: "Las siguientes preguntas están relacionadas con el esfuerzo mental que le exige su trabajo." },
    { from: 21, text: "Las siguientes preguntas están relacionadas con la jornada de trabajo." },
    { from: 29, text: "Las siguientes preguntas están relacionadas con las decisiones y el control que le permite su trabajo." },
    { from: 38, text: "Las siguientes preguntas están relacionadas con cualquier tipo de cambio que ocurra en su trabajo." },
    { from: 41, text: "Las siguientes preguntas están relacionadas con la información que la empresa le ha dado sobre su trabajo" },
    { from: 46, text: "Las siguientes preguntas están relacionadas con la formación y capacitación que la empresa le facilita para hacer su trabajo." },
    { from: 49, text: "Las siguientes preguntas están relacionadas con el o los jefes con quien tenga más contacto." },
    { from: 62, text: "Las siguientes preguntas indagan sobre las relaciones con otras personas y el apoyo entre las personas de su trabajo." },
    { from: 74, text: "Las siguientes preguntas están relacionadas con la información que usted recibe sobre su rendimiento en el trabajo." },
    { from: 79, text: "Las siguientes preguntas están relacionadas con la satisfacción, reconocimiento y la seguridad que le ofrece su trabajo." },
    {
      from: 89, text: "Las siguientes preguntas están relacionadas con la atención a clientes y usuarios.",
      filter: { key: "servicio", question: "En mi trabajo debo brindar servicio a clientes o usuarios:", instruction: "Si su respuesta fue SÍ por favor responda las siguientes preguntas. Si su respuesta fue NO pase a las preguntas de la siguiente sección: FICHA DE DATOS GENERALES." },
    },
  ],
};
/** Ítems que dependen de cada pregunta filtro (si la respuesta es «No», no se responden). */
export const FILTER_ITEMS: Record<Forma, { servicio: number[]; jefe: number[] | null }> = {
  A: { servicio: range(106, 114), jefe: range(115, 123) },
  B: { servicio: range(89, 97), jefe: null },
};

/** Instrucciones del formato ([IA], forma A y B). */
export const INTRA_INSTRUCTIONS = [
  "Este cuestionario de factores psicosociales busca conocer su opinión sobre algunos aspectos de su trabajo.",
  "Le agradecemos que usted se sirva contestar las siguientes preguntas de forma absolutamente sincera. Las respuestas que usted dé al cuestionario no son ni buenas ni malas, lo importante es que reflejen su manera de pensar sobre su trabajo.",
  "Al responder por favor lea cuidadosamente cada pregunta, luego piense cómo es su trabajo y responda a todas las preguntas, en cada una de ellas marque una sola respuesta. Señale con una “X” en la casilla de la respuesta que refleje mejor su trabajo. Si se equivoca en una respuesta táchela y escriba la correcta.",
  "Tenga presente que el cuestionario NO lo evalúa a usted como trabajador, sino busca conocer cómo es el trabajo que le han asignado.",
  "Sus respuestas serán manejadas de forma absolutamente confidencial.",
  "Si tiene dudas respecto a una pregunta, solicite mayor explicación a la persona que le entregó el cuestionario.",
  "El cuestionario no tiene límite de tiempo; sin embargo, aproximadamente usted requerirá una hora para contestar todas las preguntas.",
  "Gracias por su colaboración.",
];

export const INTRA_A_ITEMS: readonly string[] = [
  /* 1 */ "El ruido en el lugar donde trabajo es molesto",
  /* 2 */ "En el lugar donde trabajo hace mucho frío",
  /* 3 */ "En el lugar donde trabajo hace mucho calor",
  /* 4 */ "El aire en el lugar donde trabajo es fresco y agradable",
  /* 5 */ "La luz del sitio donde trabajo es agradable",
  /* 6 */ "El espacio donde trabajo es cómodo",
  /* 7 */ "En mi trabajo me preocupa estar expuesto a sustancias químicas que afecten mi salud",
  /* 8 */ "Mi trabajo me exige hacer mucho esfuerzo físico",
  /* 9 */ "Los equipos o herramientas con los que trabajo son cómodos",
  /* 10 */ "En mi trabajo me preocupa estar expuesto a microbios, animales o plantas que afecten mi salud",
  /* 11 */ "Me preocupa accidentarme en mi trabajo",
  /* 12 */ "El lugar donde trabajo es limpio y ordenado",
  /* 13 */ "Por la cantidad de trabajo que tengo debo quedarme tiempo adicional",
  /* 14 */ "Me alcanza el tiempo de trabajo para tener al día mis deberes",
  /* 15 */ "Por la cantidad de trabajo que tengo debo trabajar sin parar",
  /* 16 */ "Mi trabajo me exige hacer mucho esfuerzo mental",
  /* 17 */ "Mi trabajo me exige estar muy concentrado",
  /* 18 */ "Mi trabajo me exige memorizar mucha información",
  /* 19 */ "En mi trabajo tengo que tomar decisiones difíciles muy rápido",
  /* 20 */ "Mi trabajo me exige atender a muchos asuntos al mismo tiempo",
  /* 21 */ "Mi trabajo requiere que me fije en pequeños detalles",
  /* 22 */ "En mi trabajo respondo por cosas de mucho valor",
  /* 23 */ "En mi trabajo respondo por dinero de la empresa",
  /* 24 */ "Como parte de mis funciones debo responder por la seguridad de otros",
  /* 25 */ "Respondo ante mi jefe por los resultados de toda mi área de trabajo",
  /* 26 */ "Mi trabajo me exige cuidar la salud de otras personas",
  /* 27 */ "En el trabajo me dan órdenes contradictorias",
  /* 28 */ "En mi trabajo me piden hacer cosas innecesarias",
  /* 29 */ "En mi trabajo se presentan situaciones en las que debo pasar por alto normas o procedimientos",
  /* 30 */ "En mi trabajo tengo que hacer cosas que se podrían hacer de una forma más práctica",
  /* 31 */ "Trabajo en horario de noche",
  /* 32 */ "En mi trabajo es posible tomar pausas para descansar",
  /* 33 */ "Mi trabajo me exige laborar en días de descanso, festivos o fines de semana",
  /* 34 */ "En mi trabajo puedo tomar fines de semana o días de descanso al mes",
  /* 35 */ "Cuando estoy en casa sigo pensando en el trabajo",
  /* 36 */ "Discuto con mi familia o amigos por causa de mi trabajo",
  /* 37 */ "Debo atender asuntos de trabajo cuando estoy en casa",
  /* 38 */ "Por mi trabajo el tiempo que paso con mi familia y amigos es muy poco",
  /* 39 */ "Mi trabajo me permite desarrollar mis habilidades",
  /* 40 */ "Mi trabajo me permite aplicar mis conocimientos",
  /* 41 */ "Mi trabajo me permite aprender nuevas cosas",
  /* 42 */ "Me asignan el trabajo teniendo en cuenta mis capacidades.",
  /* 43 */ "Puedo tomar pausas cuando las necesito",
  /* 44 */ "Puedo decidir cuánto trabajo hago en el día",
  /* 45 */ "Puedo decidir la velocidad a la que trabajo",
  /* 46 */ "Puedo cambiar el orden de las actividades en mi trabajo",
  /* 47 */ "Puedo parar un momento mi trabajo para atender algún asunto personal",
  /* 48 */ "Los cambios en mi trabajo han sido beneficiosos",
  /* 49 */ "Me explican claramente los cambios que ocurren en mi trabajo",
  /* 50 */ "Puedo dar sugerencias sobre los cambios que ocurren en mi trabajo",
  /* 51 */ "Cuando se presentan cambios en mi trabajo se tienen en cuenta mis ideas y sugerencias",
  /* 52 */ "Los cambios que se presentan en mi trabajo dificultan mi labor",
  /* 53 */ "Me informan con claridad cuáles son mis funciones",
  /* 54 */ "Me informan cuáles son las decisiones que puedo tomar en mi trabajo",
  /* 55 */ "Me explican claramente los resultados que debo lograr en mi trabajo",
  /* 56 */ "Me explican claramente el efecto de mi trabajo en la empresa",
  /* 57 */ "Me explican claramente los objetivos de mi trabajo",
  /* 58 */ "Me informan claramente quién me puede orientar para hacer mi trabajo",
  /* 59 */ "Me informan claramente con quién puedo resolver los asuntos de trabajo",
  /* 60 */ "La empresa me permite asistir a capacitaciones relacionadas con mi trabajo",
  /* 61 */ "Recibo capacitación útil para hacer mi trabajo",
  /* 62 */ "Recibo capacitación que me ayuda a hacer mejor mi trabajo",
  /* 63 */ "Mi jefe me da instrucciones claras",
  /* 64 */ "Mi jefe ayuda a organizar mejor el trabajo",
  /* 65 */ "Mi jefe tiene en cuenta mis puntos de vista y opiniones",
  /* 66 */ "Mi jefe me anima para hacer mejor mi trabajo",
  /* 67 */ "Mi jefe distribuye las tareas de forma que me facilita el trabajo",
  /* 68 */ "Mi jefe me comunica a tiempo la información relacionada con el trabajo",
  /* 69 */ "La orientación que me da mi jefe me ayuda a hacer mejor el trabajo",
  /* 70 */ "Mi jefe me ayuda a progresar en el trabajo",
  /* 71 */ "Mi jefe me ayuda a sentirme bien en el trabajo",
  /* 72 */ "Mi jefe ayuda a solucionar los problemas que se presentan en el trabajo",
  /* 73 */ "Siento que puedo confiar en mi jefe",
  /* 74 */ "Mi jefe me escucha cuando tengo problemas de trabajo",
  /* 75 */ "Mi jefe me brinda su apoyo cuando lo necesito",
  /* 76 */ "Me agrada el ambiente de mi grupo de trabajo",
  /* 77 */ "En mi grupo de trabajo me tratan de forma respetuosa",
  /* 78 */ "Siento que puedo confiar en mis compañeros de trabajo",
  /* 79 */ "Me siento a gusto con mis compañeros de trabajo",
  /* 80 */ "En mi grupo de trabajo algunas personas me maltratan",
  /* 81 */ "Entre compañeros solucionamos los problemas de forma respetuosa",
  /* 82 */ "Hay integración en mi grupo de trabajo",
  /* 83 */ "Mi grupo de trabajo es muy unido",
  /* 84 */ "Las personas en mi trabajo me hacen sentir parte del grupo",
  /* 85 */ "Cuando tenemos que realizar trabajo de grupo los compañeros colaboran",
  /* 86 */ "Es fácil poner de acuerdo al grupo para hacer el trabajo",
  /* 87 */ "Mis compañeros de trabajo me ayudan cuando tengo dificultades",
  /* 88 */ "En mi trabajo las personas nos apoyamos unos a otros",
  /* 89 */ "Algunos compañeros de trabajo me escuchan cuando tengo problemas",
  /* 90 */ "Me informan sobre lo que hago bien en mi trabajo",
  /* 91 */ "Me informan sobre lo que debo mejorar en mi trabajo",
  /* 92 */ "La información que recibo sobre mi rendimiento en el trabajo es clara",
  /* 93 */ "La forma como evalúan mi trabajo en la empresa me ayuda a mejorar",
  /* 94 */ "Me informan a tiempo sobre lo que debo mejorar en el trabajo",
  /* 95 */ "En la empresa confían en mi trabajo",
  /* 96 */ "En la empresa me pagan a tiempo mi salario",
  /* 97 */ "El pago que recibo es el que me ofreció la empresa",
  /* 98 */ "El pago que recibo es el que merezco por el trabajo que realizo",
  /* 99 */ "En mi trabajo tengo posibilidades de progresar",
  /* 100 */ "Las personas que hacen bien el trabajo pueden progresar en la empresa",
  /* 101 */ "La empresa se preocupa por el bienestar de los trabajadores",
  /* 102 */ "Mi trabajo en la empresa es estable",
  /* 103 */ "El trabajo que hago me hace sentir bien",
  /* 104 */ "Siento orgullo de trabajar en esta empresa",
  /* 105 */ "Hablo bien de la empresa con otras personas",
  /* 106 */ "Atiendo clientes o usuarios muy enojados",
  /* 107 */ "Atiendo clientes o usuarios muy preocupados",
  /* 108 */ "Atiendo clientes o usuarios muy tristes",
  /* 109 */ "Mi trabajo me exige atender personas muy enfermas",
  /* 110 */ "Mi trabajo me exige atender personas muy necesitadas de ayuda",
  /* 111 */ "Atiendo clientes o usuarios que me maltratan",
  /* 112 */ "Para hacer mi trabajo debo demostrar sentimientos distintos a los míos",
  /* 113 */ "Mi trabajo me exige atender situaciones de violencia",
  /* 114 */ "Mi trabajo me exige atender situaciones muy tristes o dolorosas",
  /* 115 */ "Tengo colaboradores que comunican tarde los asuntos de trabajo",
  /* 116 */ "Tengo colaboradores que tienen comportamientos irrespetuosos",
  /* 117 */ "Tengo colaboradores que dificultan la organización del trabajo",
  /* 118 */ "Tengo colaboradores que guardan silencio cuando les piden opiniones",
  /* 119 */ "Tengo colaboradores que dificultan el logro de los resultados del trabajo",
  /* 120 */ "Tengo colaboradores que expresan de forma irrespetuosa sus desacuerdos",
  /* 121 */ "Tengo colaboradores que cooperan poco cuando se necesita",
  /* 122 */ "Tengo colaboradores que me preocupan por su desempeño",
  /* 123 */ "Tengo colaboradores que ignoran las sugerencias para mejorar su trabajo",
];

export const INTRA_B_ITEMS: readonly string[] = [
  /* 1 */ "El ruido en el lugar donde trabajo es molesto",
  /* 2 */ "En el lugar donde trabajo hace mucho frío",
  /* 3 */ "En el lugar donde trabajo hace mucho calor",
  /* 4 */ "El aire en el lugar donde trabajo es fresco y agradable",
  /* 5 */ "La luz del sitio donde trabajo es agradable",
  /* 6 */ "El espacio donde trabajo es cómodo",
  /* 7 */ "En mi trabajo me preocupa estar expuesto a sustancias químicas que afecten mi salud",
  /* 8 */ "Mi trabajo me exige hacer mucho esfuerzo físico",
  /* 9 */ "Los equipos o herramientas con los que trabajo son cómodos",
  /* 10 */ "En mi trabajo me preocupa estar expuesto a microbios, animales o plantas que afecten mi salud",
  /* 11 */ "Me preocupa accidentarme en mi trabajo",
  /* 12 */ "El lugar donde trabajo es limpio y ordenado",
  /* 13 */ "Por la cantidad de trabajo que tengo debo quedarme tiempo adicional",
  /* 14 */ "Me alcanza el tiempo de trabajo para tener al día mis deberes",
  /* 15 */ "Por la cantidad de trabajo que tengo debo trabajar sin parar",
  /* 16 */ "Mi trabajo me exige hacer mucho esfuerzo mental",
  /* 17 */ "Mi trabajo me exige estar muy concentrado",
  /* 18 */ "Mi trabajo me exige memorizar mucha información",
  /* 19 */ "En mi trabajo tengo que hacer cálculos matemáticos",
  /* 20 */ "Mi trabajo requiere que me fije en pequeños detalles",
  /* 21 */ "Trabajo en horario de noche",
  /* 22 */ "En mi trabajo es posible tomar pausas para descansar",
  /* 23 */ "Mi trabajo me exige laborar en días de descanso, festivos o fines de semana",
  /* 24 */ "En mi trabajo puedo tomar fines de semana o días de descanso al mes",
  /* 25 */ "Cuando estoy en casa sigo pensando en el trabajo",
  /* 26 */ "Discuto con mi familia o amigos por causa de mi trabajo",
  /* 27 */ "Debo atender asuntos de trabajo cuando estoy en casa",
  /* 28 */ "Por mi trabajo el tiempo que paso con mi familia y amigos es muy poco",
  /* 29 */ "En mi trabajo puedo hacer cosas nuevas",
  /* 30 */ "Mi trabajo me permite desarrollar mis habilidades",
  /* 31 */ "Mi trabajo me permite aplicar mis conocimientos",
  /* 32 */ "Mi trabajo me permite aprender nuevas cosas",
  /* 33 */ "Puedo tomar pausas cuando las necesito",
  /* 34 */ "Puedo decidir cuánto trabajo hago en el día",
  /* 35 */ "Puedo decidir la velocidad a la que trabajo",
  /* 36 */ "Puedo cambiar el orden de las actividades en mi trabajo",
  /* 37 */ "Puedo parar un momento mi trabajo para atender algún asunto personal",
  /* 38 */ "Me explican claramente los cambios que ocurren en mi trabajo",
  /* 39 */ "Puedo dar sugerencias sobre los cambios que ocurren en mi trabajo",
  /* 40 */ "Cuando se presentan cambios en mi trabajo se tienen en cuenta mis ideas y sugerencias",
  /* 41 */ "Me informan con claridad cuáles son mis funciones",
  /* 42 */ "Me informan cuáles son las decisiones que puedo tomar en mi trabajo",
  /* 43 */ "Me explican claramente los resultados que debo lograr en mi trabajo",
  /* 44 */ "Me explican claramente los objetivos de mi trabajo",
  /* 45 */ "Me informan claramente con quién puedo resolver los asuntos de trabajo",
  /* 46 */ "La empresa me permite asistir a capacitaciones relacionadas con mi trabajo",
  /* 47 */ "Recibo capacitación útil para hacer mi trabajo",
  /* 48 */ "Recibo capacitación que me ayuda a hacer mejor mi trabajo",
  /* 49 */ "Mi jefe ayuda a organizar mejor el trabajo",
  /* 50 */ "Mi jefe tiene en cuenta mis puntos de vista y opiniones",
  /* 51 */ "Mi jefe me anima para hacer mejor mi trabajo",
  /* 52 */ "Mi jefe distribuye las tareas de forma que me facilita el trabajo",
  /* 53 */ "Mi jefe me comunica a tiempo la información relacionada con el trabajo",
  /* 54 */ "La orientación que me da mi jefe me ayuda a hacer mejor el trabajo",
  /* 55 */ "Mi jefe me ayuda a progresar en el trabajo",
  /* 56 */ "Mi jefe me ayuda a sentirme bien en el trabajo",
  /* 57 */ "Mi jefe ayuda a solucionar los problemas que se presentan en el trabajo",
  /* 58 */ "Mi jefe me trata con respeto",
  /* 59 */ "Siento que puedo confiar en mi jefe",
  /* 60 */ "Mi jefe me escucha cuando tengo problemas de trabajo",
  /* 61 */ "Mi jefe me brinda su apoyo cuando lo necesito",
  /* 62 */ "Me agrada el ambiente de mi grupo de trabajo",
  /* 63 */ "En mi grupo de trabajo me tratan de forma respetuosa",
  /* 64 */ "Siento que puedo confiar en mis compañeros de trabajo",
  /* 65 */ "Me siento a gusto con mis compañeros de trabajo",
  /* 66 */ "En mi grupo de trabajo algunas personas me maltratan",
  /* 67 */ "Entre compañeros solucionamos los problemas de forma respetuosa",
  /* 68 */ "Mi grupo de trabajo es muy unido",
  /* 69 */ "Cuando tenemos que realizar trabajo de grupo los compañeros colaboran",
  /* 70 */ "Es fácil poner de acuerdo al grupo para hacer el trabajo",
  /* 71 */ "Mis compañeros de trabajo me ayudan cuando tengo dificultades",
  /* 72 */ "En mi trabajo las personas nos apoyamos unos a otros",
  /* 73 */ "Algunos compañeros de trabajo me escuchan cuando tengo problemas",
  /* 74 */ "Me informan sobre lo que hago bien en mi trabajo",
  /* 75 */ "Me informan sobre lo que debo mejorar en mi trabajo",
  /* 76 */ "La información que recibo sobre mi rendimiento en el trabajo es clara",
  /* 77 */ "La forma como evalúan mi trabajo en la empresa me ayuda a mejorar",
  /* 78 */ "Me informan a tiempo sobre lo que debo mejorar en el trabajo",
  /* 79 */ "En la empresa me pagan a tiempo mi salario",
  /* 80 */ "El pago que recibo es el que me ofreció la empresa",
  /* 81 */ "El pago que recibo es el que merezco por el trabajo que realizo",
  /* 82 */ "En mi trabajo tengo posibilidades de progresar",
  /* 83 */ "Las personas que hacen bien el trabajo pueden progresar en la empresa",
  /* 84 */ "La empresa se preocupa por el bienestar de los trabajadores",
  /* 85 */ "Mi trabajo en la empresa es estable",
  /* 86 */ "El trabajo que hago me hace sentir bien",
  /* 87 */ "Siento orgullo de trabajar en esta empresa",
  /* 88 */ "Hablo bien de la empresa con otras personas",
  /* 89 */ "Atiendo clientes o usuarios muy enojados",
  /* 90 */ "Atiendo clientes o usuarios muy preocupados",
  /* 91 */ "Atiendo clientes o usuarios muy tristes",
  /* 92 */ "Mi trabajo me exige atender personas muy enfermas",
  /* 93 */ "Mi trabajo me exige atender personas muy necesitadas de ayuda",
  /* 94 */ "Atiendo clientes o usuarios que me maltratan",
  /* 95 */ "Mi trabajo me exige atender situaciones de violencia",
  /* 96 */ "Mi trabajo me exige atender situaciones muy tristes o dolorosas",
  /* 97 */ "Puedo expresar tristeza o enojo frente a las personas que atiendo",
];

// ───────────── Cuestionario extralaboral ([EX]) ─────────────

export type ExtraDimKey = "balance" | "familiares" | "comunicacion" | "economica" | "vivienda" | "influencia" | "desplazamiento";
export const EXTRA_DIMS: { key: ExtraDimKey; name: string; items: number[]; factor: number }[] = [
  { key: "balance", name: "Balance entre la vida laboral y familiar", items: [14, 15, 16, 17], factor: 16 },
  { key: "familiares", name: "Relaciones familiares", items: [22, 25, 27], factor: 12 },
  { key: "comunicacion", name: "Comunicación y relaciones interpersonales", items: [18, 19, 20, 21, 23], factor: 20 },
  { key: "economica", name: "Situación económica del grupo familiar", items: [29, 30, 31], factor: 12 },
  { key: "vivienda", name: "Características de la vivienda y de su entorno", items: range(5, 13), factor: 36 },
  { key: "influencia", name: "Influencia del entorno extralaboral sobre el trabajo", items: [24, 26, 28], factor: 12 },
  { key: "desplazamiento", name: "Desplazamiento vivienda – trabajo – vivienda", items: [1, 2, 3, 4], factor: 16 },
];
/** Tabla 11 [EX]: ítems que se califican Siempre = 4 … Nunca = 0 (los demás, Siempre = 0 … Nunca = 4). */
export const EXTRA_SIEMPRE_CUATRO: ReadonlySet<number> = new Set([2, 3, 6, 24, 26, 28, 30, 31]);
/** Tabla 14 [EX]. */
export const EXTRA_TOTAL_FACTOR = 124;
/** Tablas 17 (jefes, profesionales y técnicos → forma A) y 18 (auxiliares y operarios → forma B) [EX]. */
export const EXTRA_DIM_BAREMO: Record<Forma, Record<ExtraDimKey, Baremo>> = {
  A: {
    balance: b([0, 6.3], [6.4, 25.0], [25.1, 37.5], [37.6, 50.0], [50.1, 100]),
    familiares: b([0, 8.3], [8.4, 25.0], [25.1, 33.3], [33.4, 50.0], [50.1, 100]),
    comunicacion: b([0, 0.9], [1.0, 10.0], [10.1, 20.0], [20.1, 30.0], [30.1, 100]),
    economica: b([0, 8.3], [8.4, 25.0], [25.1, 33.3], [33.4, 50.0], [50.1, 100]),
    vivienda: b([0, 5.6], [5.7, 11.1], [11.2, 13.9], [14.0, 22.2], [22.3, 100]),
    influencia: b([0, 8.3], [8.4, 16.7], [16.8, 25.0], [25.1, 41.7], [41.8, 100]),
    desplazamiento: b([0, 0.9], [1.0, 12.5], [12.6, 25.0], [25.1, 43.8], [43.9, 100]),
  },
  B: {
    balance: b([0, 6.3], [6.4, 25.0], [25.1, 37.5], [37.6, 50.0], [50.1, 100]),
    familiares: b([0, 8.3], [8.4, 25.0], [25.1, 33.3], [33.4, 50.0], [50.1, 100]),
    comunicacion: b([0, 5.0], [5.1, 15.0], [15.1, 25.0], [25.1, 35.0], [35.1, 100]),
    economica: b([0, 16.7], [16.8, 25.0], [25.1, 41.7], [41.8, 50.0], [50.1, 100]),
    vivienda: b([0, 5.6], [5.7, 11.1], [11.2, 16.7], [16.8, 27.8], [27.9, 100]),
    influencia: b([0, 0.9], [1.0, 16.7], [16.8, 25.0], [25.1, 41.7], [41.8, 100]),
    desplazamiento: b([0, 0.9], [1.0, 12.5], [12.6, 25.0], [25.1, 43.8], [43.9, 100]),
  },
};
export const EXTRA_TOTAL_BAREMO: Record<Forma, Baremo> = {
  A: b([0, 11.3], [11.4, 16.9], [17.0, 22.6], [22.7, 29.0], [29.1, 100]),
  B: b([0, 12.9], [13.0, 17.7], [17.8, 24.2], [24.3, 32.3], [32.4, 100]),
};
/** «Características de la vivienda y de su entorno» admite hasta un ítem sin respuesta; las demás, ninguno ([EX] p. 32). */
export const EXTRA_ONE_MISSING: ReadonlySet<ExtraDimKey> = new Set(["vivienda"]);

export const EXTRA_ITEMS: readonly string[] = [
  /* 1 */ "Es fácil trasportarme entre mi casa y el trabajo",
  /* 2 */ "Tengo que tomar varios medios de transporte para llegar a mi lugar de trabajo",
  /* 3 */ "Paso mucho tiempo viajando de ida y regreso al trabajo",
  /* 4 */ "Me trasporto cómodamente entre mi casa y el trabajo",
  /* 5 */ "La zona donde vivo es segura",
  /* 6 */ "En la zona donde vivo se presentan hurtos y mucha delincuencia",
  /* 7 */ "Desde donde vivo me es fácil llegar al centro médico donde me atienden",
  /* 8 */ "Cerca a mi vivienda las vías están en buenas condiciones",
  /* 9 */ "Cerca a mi vivienda encuentro fácilmente transporte",
  /* 10 */ "Las condiciones de mi vivienda son buenas",
  /* 11 */ "En mi vivienda hay servicios de agua y luz",
  /* 12 */ "Las condiciones de mi vivienda me permiten descansar cuando lo requiero",
  /* 13 */ "Las condiciones de mi vivienda me permiten sentirme cómodo",
  /* 14 */ "Tengo tiempo para actividades de esparcimiento",
  /* 15 */ "Tengo tiempo suficiente para descansar",
  /* 16 */ "Mi trabajo me permite tener disponibilidad para atender compromisos personales y familiares",
  /* 17 */ "Tengo tiempo para compartir con mi familia o amigos",
  /* 18 */ "Tengo buena comunicación con las personas cercanas",
  /* 19 */ "Las relaciones con mis amigos son buenas",
  /* 20 */ "Converso con personas cercanas sobre diferentes temas",
  /* 21 */ "Mis amigos están dispuestos a escucharme cuando tengo problemas",
  /* 22 */ "Cuento con el apoyo de mi familia cuando tengo problemas",
  /* 23 */ "Puedo hablar con personas cercanas sobre las cosas que me pasan",
  /* 24 */ "Mis problemas personales o familiares afectan mi trabajo",
  /* 25 */ "La relación con mi familia cercana es cordial",
  /* 26 */ "Mis problemas personales o familiares me quitan la energía que necesito para trabajar",
  /* 27 */ "Los problemas con mis familiares los resolvemos de manera amistosa",
  /* 28 */ "Mis problemas personales o familiares afectan mis relaciones en el trabajo",
  /* 29 */ "El dinero que ganamos en el hogar alcanza para cubrir los gastos básicos",
  /* 30 */ "Tengo otros compromisos económicos que afectan mucho el presupuesto familiar",
  /* 31 */ "En mi hogar tenemos deudas difíciles de pagar",
];
export const EXTRA_SECTIONS: Section[] = [
  { from: 1, text: "Las siguientes preguntas están relacionadas con varias condiciones de la zona donde usted vive:" },
  { from: 14, text: "Las siguientes preguntas están relacionadas con el balance entre la vida laboral y familiar:" },
];
export const EXTRA_INSTRUCTIONS = [
  "Este cuestionario de factores psicosociales busca conocer su opinión sobre algunos aspectos de su vida familiar y personal.",
  "Le agradecemos que usted se sirva contestar las siguientes preguntas de forma absolutamente sincera. Las respuestas que usted dé al cuestionario no son ni buenas ni malas, lo importante es que reflejen su manera de pensar sobre las condiciones de su vida familiar y personal.",
  "Sus respuestas serán manejadas de forma absolutamente confidencial.",
  "Es muy importante que usted responda a todas las preguntas y en cada una de ellas marque una sola respuesta.",
  "Por favor lea cuidadosamente cada pregunta y conteste señalando con una “X” en la casilla de la respuesta que mejor se ajuste a su modo de pensar. Si se equivoca en una respuesta táchela y escriba la correcta.",
  "Si tiene dudas respecto a una pregunta, solicite mayor explicación a la persona que le entregó el cuestionario.",
  "El cuestionario no tiene límite de tiempo; sin embargo, el tiempo aproximado que usted requiere para contestar todas las preguntas es de 10 minutos.",
  "Gracias por su colaboración.",
];

// ───────────── Cuestionario para la evaluación del estrés – tercera versión ([M] parte 4) ─────────────

export const STRESS_ITEMS: readonly string[] = [
  /* 1 */ "Dolores en el cuello y espalda o tensión muscular.",
  /* 2 */ "Problemas gastrointestinales, úlcera péptica, acidez, problemas digestivos o del colon.",
  /* 3 */ "Problemas respiratorios.",
  /* 4 */ "Dolor de cabeza.",
  /* 5 */ "Trastornos del sueño como somnolencia durante el día o desvelo en la noche.",
  /* 6 */ "Palpitaciones en el pecho o problemas cardíacos.",
  /* 7 */ "Cambios fuertes del apetito.",
  /* 8 */ "Problemas relacionados con la función de los órganos genitales (impotencia, frigidez).",
  /* 9 */ "Dificultad en las relaciones familiares.",
  /* 10 */ "Dificultad para permanecer quieto o dificultad para iniciar actividades.",
  /* 11 */ "Dificultad en las relaciones con otras personas.",
  /* 12 */ "Sensación de aislamiento y desinterés.",
  /* 13 */ "Sentimiento de sobrecarga de trabajo.",
  /* 14 */ "Dificultad para concentrarse, olvidos frecuentes.",
  /* 15 */ "Aumento en el número de accidentes de trabajo.",
  /* 16 */ "Sentimiento de frustración, de no haber hecho lo que se quería en la vida.",
  /* 17 */ "Cansancio, tedio o desgano.",
  /* 18 */ "Disminución del rendimiento en el trabajo o poca creatividad.",
  /* 19 */ "Deseo de no asistir al trabajo.",
  /* 20 */ "Bajo compromiso o poco interés con lo que se hace.",
  /* 21 */ "Dificultad para tomar decisiones.",
  /* 22 */ "Deseo de cambiar de empleo.",
  /* 23 */ "Sentimiento de soledad y miedo.",
  /* 24 */ "Sentimiento de irritabilidad, actitudes y pensamientos negativos.",
  /* 25 */ "Sentimiento de angustia, preocupación o tristeza.",
  /* 26 */ "Consumo de drogas para aliviar la tensión o los nervios.",
  /* 27 */ "Sentimientos de que \"no vale nada\", o \" no sirve para nada\".",
  /* 28 */ "Consumo de bebidas alcohólicas o café o cigarrillo.",
  /* 29 */ "Sentimiento de que está perdiendo la razón.",
  /* 30 */ "Comportamientos rígidos, obstinación o terquedad.",
  /* 31 */ "Sensación de no poder manejar los problemas de la vida.",
];
export const STRESS_INSTRUCTION = "Señale con una X la casilla que indique la frecuencia con que se le han presentado los siguientes malestares en los últimos tres meses.";
/** Tabla 4 [M] parte 4: valor de Siempre / Casi siempre / A veces / Nunca según el grupo del ítem. */
export const STRESS_ITEM_VALUES: { items: number[]; values: readonly [number, number, number, number] }[] = [
  { items: [1, 2, 3, 9, 13, 14, 15, 23, 24], values: [9, 6, 3, 0] },
  { items: [4, 5, 6, 10, 11, 16, 17, 18, 19, 25, 26, 27, 28], values: [6, 4, 2, 0] },
  { items: [7, 8, 12, 20, 21, 22, 29, 30, 31], values: [3, 2, 1, 0] },
];
/** Paso 2 [M] parte 4: promedio de cada bloque de ítems × su peso. */
export const STRESS_BLOCKS: { from: number; to: number; weight: number }[] = [
  { from: 1, to: 8, weight: 4 }, { from: 9, to: 12, weight: 3 }, { from: 13, to: 22, weight: 2 }, { from: 23, to: 31, weight: 1 },
];
export const STRESS_FACTOR = 61.16;
/** Tabla 6 [M] parte 4: jefes, profesionales y técnicos (forma A) · auxiliares y operarios (forma B). */
export const STRESS_BAREMO: Record<Forma, Baremo> = {
  A: b([0, 7.8], [7.9, 12.6], [12.7, 17.7], [17.8, 25.0], [25.1, 100]),
  B: b([0, 6.5], [6.6, 11.8], [11.9, 17.0], [17.1, 23.4], [23.5, 100]),
};

// ───────────── Ficha de datos generales ([M] parte 2, anexo 3; igual en el anexo 2 del cuestionario de estrés) ─────────────

export type FichaField = { n: number; key: string; label: string; type: "text" | "choice" | "year" | "number" | "place" | "years"; options?: string[] };
export const FICHA_INTRO = "Las siguientes son algunas preguntas que se refieren a información general de usted o su ocupación. Por favor seleccione una sola respuesta para cada pregunta y márquela o escríbala en la casilla. Escriba con letra clara y legible.";
export const FICHA_FIELDS: FichaField[] = [
  { n: 1, key: "nombre", label: "Nombre completo:", type: "text" },
  { n: 2, key: "sexo", label: "Sexo:", type: "choice", options: ["Masculino", "Femenino"] },
  { n: 3, key: "nacimiento", label: "Año de nacimiento:", type: "year" },
  { n: 4, key: "estadoCivil", label: "Estado civil:", type: "choice", options: ["Soltero (a)", "Casado (a)", "Unión libre", "Separado (a)", "Divorciado (a)", "Viudo (a)", "Sacerdote / Monja"] },
  { n: 5, key: "estudios", label: "Último nivel de estudios que alcanzó (marque una sola opción)", type: "choice", options: ["Ninguno", "Primaria incompleta", "Primaria completa", "Bachillerato incompleto", "Bachillerato completo", "Técnico / tecnológico incompleto", "Técnico / tecnológico completo", "Profesional incompleto", "Profesional completo", "Carrera militar / policía", "Post-grado incompleto", "Post-grado completo"] },
  { n: 6, key: "ocupacion", label: "¿Cuál es su ocupación o profesión?", type: "text" },
  { n: 7, key: "residencia", label: "Lugar de residencia actual:", type: "place" },
  { n: 8, key: "estrato", label: "Seleccione y marque el estrato de los servicios públicos de su vivienda", type: "choice", options: ["1", "2", "3", "4", "5", "6", "Finca", "No sé"] },
  { n: 9, key: "vivienda", label: "Tipo de vivienda", type: "choice", options: ["Propia", "En arriendo", "Familiar"] },
  { n: 10, key: "dependientes", label: "Número de personas que dependen económicamente de usted (aunque vivan en otro lugar)", type: "number" },
  { n: 11, key: "lugarTrabajo", label: "Lugar donde trabaja actualmente:", type: "place" },
  { n: 12, key: "antiguedadEmpresa", label: "¿Hace cuántos años que trabaja en esta empresa?", type: "years" },
  { n: 13, key: "cargo", label: "¿Cuál es el nombre del cargo que ocupa en la empresa?", type: "text" },
  { n: 14, key: "tipoCargo", label: "Seleccione el tipo de cargo que más se parece al que usted desempeña y señalelo en el cuadro correspondiente de la derecha. Si tiene dudas pida apoyo a la persona que le entregó este cuestionario", type: "choice", options: ["Jefatura - tiene personal a cargo", "Profesional, analista, técnico, tecnólogo", "Auxiliar, asistente administrativo, asistente técnico", "Operario, operador, ayudante, servicios generales"] },
  { n: 15, key: "antiguedadCargo", label: "¿Hace cuántos años que desempeña el cargo u oficio actual en esta empresa?", type: "years" },
  { n: 16, key: "area", label: "Escriba el nombre del departamento, área o sección de la empresa en el que trabaja", type: "text" },
  { n: 17, key: "contrato", label: "Seleccione el tipo de contrato que tiene actualmente (marque una sola opción)", type: "choice", options: ["Temporal de menos de 1 año", "Temporal de 1 año o más", "Término indefinido", "Cooperado (cooperativa)", "Prestación de servicios", "No sé"] },
  { n: 18, key: "horas", label: "Indique cuántas horas diarias de trabajo están establecidas habitualmente por la empresa para su cargo", type: "number" },
  { n: 19, key: "salario", label: "Seleccione y marque el tipo de salario que recibe (marque una sola opción)", type: "choice", options: ["Fijo (diario, semanal, quincenal o mensual)", "Una parte fija y otra variable", "Todo variable (a destajo, por producción, por comisión)"] },
];
/** Textos de las preguntas 7, 11, 12 y 15 tal como aparecen en el formato. */
export const FICHA_PLACE = { city: "Ciudad / municipio", dept: "Departamento" };
export const FICHA_YEARS = { lessThanOne: "Si lleva menos de un año marque esta opción", years: "Si lleva más de un año, anote cuántos años" };
