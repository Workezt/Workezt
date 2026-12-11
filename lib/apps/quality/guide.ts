/**
 * Guía en lenguaje sencillo de los formatos del SGC: agrupados por la situación en la que se usan
 * (no por capítulo de la norma) y con una frase de para qué sirve y cuándo se llena.
 * La referencia a la norma sigue en el catálogo (catalog.ts) para auditores y para la impresión.
 */

/** Tarjeta especial que no es un formato del catálogo: la no conformidad vive en /quality/nc. */
export const NC_CARD = "nc";

export type UseGroup = { key: string; label: string; hint: string; steps?: boolean; forms: string[] };

export const USE_GROUPS: UseGroup[] = [
  {
    key: "proyecto", label: "Cada proyecto", steps: true,
    hint: "Del pedido del cliente a la entrega, en este orden. Cada formato te lleva al siguiente.",
    forms: ["brief", "diseno", "autorizacion-imagen", "produccion", "liberacion", "entrega", "salida-nc"],
  },
  { key: "clientes", label: "Clientes", hint: "Saber qué piensan y responder cuando algo no les gusta.", forms: ["satisfaccion", "queja"] },
  { key: "fallas", label: "Cuando algo falla o se puede mejorar", hint: "Arreglar el problema, encontrar la causa y evitar que se repita.", forms: [NC_CARD, "oportunidad", "cambio"] },
  { key: "proveedores", label: "Proveedores y equipos", hint: "A quién le compras o contratas y los equipos que salen de la empresa.", forms: ["proveedor", "equipos"] },
  { key: "personas", label: "Personas", hint: "Qué hace cada cargo, cómo se escoge y se prepara al equipo y cómo se le comunica.", forms: ["cargo", "prueba-habilidades", "induccion", "plan-capacitacion", "formacion", "memorando"] },
  { key: "reuniones", label: "Reuniones y documentos", hint: "Dejar por escrito lo que se habla y se decide, cuidar los documentos y saber quién entra.", forms: ["acta", "documento", "comunicaciones", "archivo", "control-ingreso"] },
  { key: "planear", label: "Planear el año", hint: "Se llenan una vez al año o cuando la empresa cambia. Empieza por aquí si vas a montar el sistema.", forms: ["contexto", "partes-interesadas", "caracterizacion", "politica", "riesgo"] },
  { key: "revisar", label: "Revisar cómo vamos", hint: "Medir resultados, hacer auditorías internas y que la gerencia revise el sistema.", forms: ["medicion", "auditoria-programa", "auditoria-plan", "auditoria-lista", "auditoria-informe", "auditoria-evaluacion", "revision-direccion"] },
];

/** Para qué sirve (una frase) y cuándo se llena, sin términos de la norma. */
export const PLAIN: Record<string, { title: string; what: string; when: string }> = {
  brief: { title: "Lo que pidió el cliente (brief)", what: "Lo que el cliente pidió: qué quiere, para cuándo y cómo se va a medir que quedó bien.", when: "Cuando se aprueba un proyecto" },
  diseno: { title: "Diseño de la idea", what: "La idea, el guion o el boceto: cada revisión, que cumpla lo que pidió el cliente y que él lo apruebe antes de producir.", when: "Cuando el proyecto necesita crear una idea, un guion o un diseño" },
  "autorizacion-imagen": { title: "Permiso de uso de imagen y voz", what: "El permiso firmado de cada persona que sale en fotos, video o audio.", when: "Antes de grabar o fotografiar" },
  produccion: { title: "Seguimiento de producción", what: "El seguimiento del proyecto: cronograma, lista de chequeo, equipo, material y tiempos.", when: "Uno por proyecto, mientras se produce" },
  liberacion: { title: "Revisión final antes de entregar", what: "La revisión final contra lo que pidió el cliente, y quién aprueba que se entregue.", when: "Antes de entregar" },
  entrega: { title: "Entrega al cliente", what: "La constancia de que el cliente recibió todo y quedó conforme.", when: "Al cerrar el proyecto" },
  "salida-nc": { title: "Entregable con fallas", what: "Qué salió mal en una pieza o servicio, cómo se corrigió y quién lo autorizó.", when: "Cuando algo no cumple lo acordado" },
  satisfaccion: { title: "Encuesta de satisfacción", what: "Encuesta para saber qué tan contento quedó el cliente.", when: "Al menos una vez al año" },
  queja: { title: "Queja, reclamo o sugerencia", what: "Una queja, reclamo, sugerencia o felicitación del cliente y la respuesta que se le dio.", when: "Cuando llegue" },
  [NC_CARD]: { title: "Problema a resolver", what: "Un problema que hay que resolver de fondo: qué pasó, por qué, qué se hará y si funcionó.", when: "Cuando se detecte un problema" },
  oportunidad: { title: "Idea de mejora", what: "Una idea para hacer algo mejor, con responsable y fecha.", when: "Cuando surja la idea" },
  cambio: { title: "Plan para un cambio", what: "El plan para un cambio importante (proceso, sede, servicio nuevo) sin que nada se descuadre.", when: "Antes de hacer el cambio" },
  proveedor: { title: "Calificación de proveedor", what: "Calificar a un proveedor o contratista de 1 a 5 para decidir si se sigue trabajando con él.", when: "Al contratarlo y una vez al año" },
  equipos: { title: "Préstamo de equipos", what: "Qué equipo sale (cámaras, luces, sonido, computadores), quién lo lleva y en qué estado vuelve.", when: "Cada vez que se presta" },
  cargo: { title: "Funciones del cargo", what: "Qué hace cada cargo, de qué responde y qué se necesita saber para ocuparlo.", when: "Al crear o cambiar un cargo" },
  induccion: { title: "Inducción de personal nuevo", what: "Lo que se le explica a quien entra a la empresa y si quedó claro.", when: "Cuando alguien ingresa" },
  formacion: { title: "Evaluación de capacitación", what: "Cómo estuvo una capacitación y si de verdad sirvió en el trabajo.", when: "Después de cada capacitación" },
  "prueba-habilidades": { title: "Prueba práctica del aspirante", what: "Una prueba práctica para ver si quien aspira a un cargo sabe hacer el trabajo.", when: "Al escoger a alguien nuevo" },
  "plan-capacitacion": { title: "Plan de capacitación del año", what: "Qué capacitaciones se darán en el año, a quién, quién las da y en qué mes.", when: "Al inicio del año" },
  memorando: { title: "Memorando", what: "Un aviso, instrucción, felicitación o llamado de atención por escrito, con firma de recibido.", when: "Cuando haya que dejarlo por escrito" },
  archivo: { title: "Envío al archivo muerto", what: "Lo que se guarda en el archivo muerto: qué es, en qué caja queda y hasta cuándo se guarda.", when: "Al menos una vez al año" },
  "control-ingreso": { title: "Registro de visitantes", what: "Quién entra a la oficina, a qué viene, a quién visita y a qué hora sale.", when: "Cada día que haya visitas" },
  acta: { title: "Acta de reunión", what: "Quiénes asistieron a una reunión, qué se habló y qué quedó pendiente con responsable.", when: "En cada reunión" },
  documento: { title: "Pedir cambio de un documento", what: "Pedir que se cree, cambie o elimine un procedimiento, instructivo o formato.", when: "Cuando un documento debe cambiar" },
  comunicaciones: { title: "Plan de comunicaciones", what: "Qué se comunica, a quién, cuándo y por qué medio, dentro y fuera de la empresa.", when: "Una vez al año" },
  contexto: { title: "Análisis de la empresa (DOFA)", what: "Lo que ayuda o frena a la empresa por dentro y por fuera (DOFA) y qué se hará al respecto.", when: "Una vez al año" },
  "partes-interesadas": { title: "Quiénes nos afectan y qué esperan", what: "Quiénes se ven afectados por la empresa (clientes, equipo, proveedores…) y qué esperan.", when: "Una vez al año" },
  caracterizacion: { title: "Ficha del proceso", what: "La ficha de cada proceso: para qué existe, quién lo lidera, qué recibe y qué entrega.", when: "Al crear un proceso o cuando cambie" },
  politica: { title: "Política y metas de calidad", what: "El compromiso de calidad de la empresa y las metas medibles del año.", when: "Una vez al año" },
  riesgo: { title: "Riesgo de un proceso", what: "Algo que podría salir mal en un proceso, qué tan grave sería y cómo se previene.", when: "Una vez al año o cuando algo cambie" },
  medicion: { title: "Medición de una meta", what: "El resultado de una meta que se mide por fuera de la app, comparado con lo esperado.", when: "Cada vez que toque medirla" },
  "auditoria-programa": { title: "Calendario de auditorías del año", what: "Qué procesos se van a auditar en el año y cuándo.", when: "Al inicio del año" },
  "auditoria-plan": { title: "Agenda de una auditoría", what: "La agenda de una auditoría: qué se revisa, con quién y a qué hora.", when: "Antes de cada auditoría" },
  "auditoria-lista": { title: "Preguntas de la auditoría", what: "Las preguntas que hace el auditor y lo que encontró en cada una.", when: "Durante la auditoría" },
  "auditoria-informe": { title: "Informe de auditoría", what: "Los resultados de la auditoría: lo bueno, lo que hay que mejorar y los problemas.", when: "Al terminar la auditoría" },
  "auditoria-evaluacion": { title: "Calificación del auditor", what: "El área auditada califica cómo le fue con el auditor.", when: "Después de la auditoría" },
  "revision-direccion": { title: "Revisión de la gerencia", what: "La gerencia revisa cómo va todo el sistema y decide qué mejorar. Se llena sola con los datos de la app.", when: "Una vez al año" },
};

/** Nombre sencillo del formato para la pantalla (el nombre oficial queda en la impresión y como referencia). */
export const titleOf = (key: string, official: string) => PLAIN[key]?.title ?? official;
