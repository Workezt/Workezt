import type { Standard } from "./systems";

/**
 * Numerales que se pueden auditar, por norma, con preguntas guía para la lista de verificación.
 * Solo el número y un título corto en palabras propias (no se copia el texto de las normas). Las normas del
 * sistema integrado comparten la estructura común del anexo SL (4 a 10); a cada una se le suman sus numerales propios.
 * Las preguntas son orientativas: el equipo auditor las ajusta en cada auditoría.
 */

/** `own`: numeral propio de la norma (no de la estructura común) */
export type AuditClause = { key: string; standard: Standard; num: string; title: string; questions: string[]; own: boolean };

const SYSTEM_NAME: Record<Standard, string> = {
  iso9001: "de calidad", iso14001: "ambiental", iso45001: "de seguridad y salud en el trabajo",
  iso27001: "de seguridad de la información", antisoborno: "antisoborno",
};
export const STANDARD_SHORT: Record<Standard, string> = {
  iso9001: "ISO 9001", iso14001: "ISO 14001", iso45001: "ISO 45001", iso27001: "ISO/IEC 27001", antisoborno: "ISO 37001",
};

/** Estructura común (anexo SL): número, título y preguntas; «{s}» se cambia por el nombre del sistema. */
const COMMON: [num: string, title: string, questions: string[]][] = [
  ["4.1", "Contexto: asuntos internos y externos", [
    "¿Están identificados los asuntos internos y externos que afectan al sistema {s}? ¿Cuándo se revisaron por última vez?",
    "¿Cómo se usa ese análisis para decidir riesgos, objetivos o cambios?",
  ]],
  ["4.2", "Partes interesadas y lo que esperan", [
    "¿Quiénes son las partes interesadas del proceso y qué necesitan de él?",
    "¿Se sabe cuáles de esas necesidades son obligatorias (leyes, contratos) y cómo se cumplen?",
  ]],
  ["4.3", "Alcance del sistema", ["¿El alcance del sistema {s} está escrito y disponible? ¿Este proceso está dentro de él?"]],
  ["4.4", "Procesos del sistema", [
    "¿El proceso tiene definidas sus entradas, salidas, responsables, recursos e indicadores?",
    "¿La caracterización del proceso corresponde a cómo se trabaja hoy?",
  ]],
  ["5.1", "Liderazgo y compromiso", ["¿Cómo demuestra la dirección su apoyo al sistema {s} (recursos, revisiones, comunicación)?"]],
  ["5.2", "Política", ["¿La política {s} está aprobada, comunicada y el equipo del proceso sabe cómo se relaciona con su trabajo?"]],
  ["5.3", "Roles, responsabilidades y autoridades", ["¿Están asignadas y comunicadas las responsabilidades del proceso? ¿El equipo las conoce?"]],
  ["6.1", "Riesgos y oportunidades", [
    "¿Los riesgos y oportunidades del proceso están identificados y valorados?",
    "¿Las acciones definidas para los riesgos se hicieron y se revisó si funcionaron?",
  ]],
  ["6.2", "Objetivos y cómo lograrlos", [
    "¿El proceso tiene objetivos medibles, con responsable, plazo y recursos?",
    "¿Se hace seguimiento a los objetivos y qué se hace cuando no se cumplen?",
  ]],
  ["6.3", "Planificación de los cambios", ["¿Los últimos cambios del proceso se planearon (propósito, consecuencias, recursos, responsables)?"]],
  ["7.1", "Recursos", [
    "¿El proceso cuenta con las personas, la infraestructura y el ambiente que necesita?",
    "Si se usan equipos de medición, ¿están verificados o calibrados y se conserva la evidencia?",
  ]],
  ["7.2", "Competencia", [
    "¿Está definida la competencia que necesita cada cargo del proceso?",
    "¿Hay evidencia de formación, experiencia o evaluación de las personas que lo ejecutan?",
  ]],
  ["7.3", "Toma de conciencia", ["¿Las personas conocen la política, los objetivos que les aplican y qué pasa si no se cumplen los requisitos?"]],
  ["7.4", "Comunicación", ["¿Está claro qué se comunica, a quién, cuándo y por qué medio en este proceso?"]],
  ["7.5", "Información documentada", [
    "¿Los documentos que usa el proceso están vigentes, aprobados y disponibles donde se necesitan?",
    "¿Los registros se conservan, se protegen y se pueden encontrar con facilidad?",
  ]],
  ["8.1", "Planificación y control de la operación", [
    "¿Están definidos los criterios y controles con los que se ejecuta el proceso?",
    "¿Se controlan los procesos o servicios contratados con terceros?",
  ]],
  ["9.1", "Seguimiento, medición y análisis", [
    "¿Qué se mide en el proceso, con qué frecuencia y quién analiza los resultados?",
    "¿Los indicadores del proceso cumplen la meta? Si no, ¿qué se hizo?",
  ]],
  ["9.2", "Auditoría interna", ["¿Se ejecutó el programa de auditorías y se trataron los hallazgos de la auditoría anterior?"]],
  ["9.3", "Revisión por la dirección", ["¿La última revisión por la dirección trató las entradas requeridas y sus decisiones se están cumpliendo?"]],
  ["10.1", "Mejora", ["¿Qué mejoras se han hecho en el proceso desde la última auditoría?"]],
  ["10.2", "No conformidad y acción correctiva", [
    "¿Los problemas del proceso se registran, se analiza su causa y se verifica que las acciones funcionaron?",
    "¿Hay acciones correctivas vencidas o problemas cerrados que se repitieron?",
  ]],
  ["10.3", "Mejora continua", ["¿Se usan los resultados (indicadores, auditorías, quejas) para mejorar el sistema {s}?"]],
];

/** Numerales propios de la ISO 9001 (además de la estructura común). */
const ISO9001_EXTRA: [string, string, string[]][] = [
  ["7.1.5", "Recursos de seguimiento y medición", ["¿Los equipos o métodos de medición dan resultados confiables? ¿Hay registros de su verificación?"]],
  ["7.1.6", "Conocimiento de la organización", ["¿Está identificado y disponible el conocimiento necesario para el proceso? ¿Cómo se conserva cuando alguien se va?"]],
  ["8.2", "Requisitos de productos y servicios", [
    "¿Cómo se revisan los requisitos del cliente antes de comprometerse (cotización, contrato, pedido)?",
    "¿Cómo se atienden y registran los cambios que pide el cliente?",
  ]],
  ["8.3", "Diseño y desarrollo", ["Si el proceso diseña, ¿hay etapas, revisiones, verificación y validación del diseño con evidencia?"]],
  ["8.4", "Control de proveedores externos", [
    "¿Los proveedores se seleccionan, evalúan y reevalúan con criterios definidos?",
    "¿Se verifica lo comprado antes de usarlo?",
  ]],
  ["8.5", "Producción y prestación del servicio", [
    "¿El trabajo se hace en condiciones controladas (instrucciones, equipos adecuados, personal competente)?",
    "¿Se puede identificar y rastrear el producto o servicio cuando se requiere? ¿Se cuida la propiedad del cliente?",
  ]],
  ["8.6", "Liberación de productos y servicios", ["¿Hay evidencia de que se verificó el producto o servicio antes de entregarlo y de quién lo autorizó?"]],
  ["8.7", "Control de salidas no conformes", ["¿Qué se hace con lo que no cumple? ¿Se registra, se separa y se decide qué hacer con ello?"]],
  ["9.1.2", "Satisfacción del cliente", ["¿Cómo se conoce la opinión de los clientes y qué se hace con los resultados?"]],
];

const ISO14001_EXTRA: [string, string, string[]][] = [
  ["6.1.2", "Aspectos ambientales", ["¿Están identificados los aspectos ambientales del proceso y cuáles son significativos?", "¿Se actualizó la matriz cuando cambió la operación?"]],
  ["6.1.3", "Requisitos legales ambientales", ["¿Están identificados los requisitos legales ambientales que aplican al proceso (residuos, vertimientos, emisiones)?"]],
  ["8.2", "Preparación y respuesta ante emergencias ambientales", ["¿Hay planes ante derrames u otras emergencias ambientales y se han probado?"]],
  ["9.1.2", "Evaluación del cumplimiento legal ambiental", ["¿Se evaluó el cumplimiento de los requisitos legales ambientales y se conservan los resultados?"]],
];

const ISO45001_EXTRA: [string, string, string[]][] = [
  ["5.4", "Consulta y participación de los trabajadores", ["¿Cómo se consulta y hace participar a los trabajadores (COPASST, reportes, inspecciones)?"]],
  ["6.1.2", "Peligros y valoración de riesgos", ["¿La matriz de peligros del proceso está actualizada y los controles se aplican en la práctica?"]],
  ["8.1.2", "Eliminar peligros y reducir riesgos", ["¿Los controles siguen el orden: eliminar, sustituir, controles de ingeniería, administrativos y elementos de protección?"]],
  ["8.2", "Preparación y respuesta ante emergencias", ["¿El plan de emergencias está vigente, se hicieron simulacros y se corrigió lo encontrado?"]],
  ["10.2", "Incidentes y acciones correctivas", ["¿Los incidentes y accidentes se investigan, con participación de los trabajadores, y se cumplen las acciones?"]],
];

const ISO27001_EXTRA: [string, string, string[]][] = [
  ["6.1.2", "Valoración de riesgos de seguridad de la información", ["¿Los riesgos sobre la información del proceso están identificados y valorados con un método definido?"]],
  ["6.1.3", "Tratamiento de riesgos y declaración de aplicabilidad", ["¿La declaración de aplicabilidad está vigente y los controles elegidos están implementados?"]],
  ["A.5", "Controles organizacionales", ["¿Están vigentes las políticas, los accesos, la relación con proveedores y la gestión de incidentes que aplican al proceso?"]],
  ["A.6", "Controles de personas", ["¿El personal firmó confidencialidad, recibió formación en seguridad y sabe cómo reportar eventos?"]],
  ["A.7", "Controles físicos", ["¿Las áreas, equipos y medios con información están protegidos (acceso, escritorio limpio, eliminación segura)?"]],
  ["A.8", "Controles tecnológicos", ["¿Hay copias de respaldo probadas, protección contra malware, gestión de accesos privilegiados y registros de eventos?"]],
];

const ISO37001_EXTRA: [string, string, string[]][] = [
  ["5.3.2", "Función de cumplimiento antisoborno", ["¿La función de cumplimiento tiene independencia, recursos y acceso a la dirección?"]],
  ["8.2", "Debida diligencia", ["¿Se hace debida diligencia a clientes, proveedores y socios según su riesgo, y está al día?"]],
  ["8.7", "Regalos, hospitalidad y donaciones", ["¿Los regalos, invitaciones y donaciones se registran y se aprueban según la política?"]],
  ["8.9", "Reporte de inquietudes", ["¿Existe un canal para reportar sospechas, conocido por el equipo y que protege a quien reporta?"]],
];

const EXTRA: Record<Standard, [string, string, string[]][]> = {
  iso9001: ISO9001_EXTRA, iso14001: ISO14001_EXTRA, iso45001: ISO45001_EXTRA, iso27001: ISO27001_EXTRA, antisoborno: ISO37001_EXTRA,
};

const numOrder = (n: string) => n.replace(/^A\./, "99.").split(".").map((x) => x.padStart(3, "0")).join(".");

/** Todos los numerales auditables, por norma y en orden. */
export const AUDIT_CLAUSES: AuditClause[] = (Object.keys(EXTRA) as Standard[]).flatMap((standard) => {
  const extra = EXTRA[standard];
  const replaced = new Set(extra.map(([n]) => n));
  const mk = (own: boolean) => ([num, title, qs]: [string, string, string[]]) => ({ key: `${standard}:${num}`, standard, num, title, own, questions: qs.map((q) => q.replaceAll("{s}", SYSTEM_NAME[standard])) });
  const list = [...COMMON.filter(([n]) => !replaced.has(n)).map(mk(false)), ...extra.map(mk(true))];
  return list.sort((a, b) => numOrder(a.num).localeCompare(numOrder(b.num)));
});
export const CLAUSE_BY_KEY = new Map(AUDIT_CLAUSES.map((c) => [c.key, c]));
export const clauseLabel = (key: string) => {
  const c = CLAUSE_BY_KEY.get(key);
  return c ? `${STANDARD_SHORT[c.standard]} ${c.num} ${c.title}` : key;
};
export const clausesOf = (standards: readonly string[]) => AUDIT_CLAUSES.filter((c) => standards.includes(c.standard));
