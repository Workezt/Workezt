import { randomBytes, randomUUID } from "node:crypto";
import type { ExecContext } from "@/lib/core/context";
import { prisma } from "@/lib/core/prisma";
import { json, tenantDb } from "@/lib/core/db";
import { emitEvent } from "@/lib/core/events";
import { notify } from "@/lib/core/notify";
import { ValidationError } from "./crm";
import { isOrgBlocked } from "@/lib/core/org-status";

/**
 * Encuestas: preguntas de texto, opción única, opción múltiple y escala 1–5.
 * Se responden dentro de Workezt (una vez por persona, salvo anónimas) o por enlace público.
 * También sirven de plantilla para las evaluaciones de desempeño (kind = appraisal).
 */

export const QUESTION_KINDS = [
  { id: "scale", label: "Escala 1 a 5" },
  { id: "single", label: "Opción única" },
  { id: "multiple", label: "Opción múltiple" },
  { id: "text", label: "Texto corto" },
  { id: "textarea", label: "Texto largo" },
] as const;
export const QUESTION_KIND_LABEL: Record<string, string> = Object.fromEntries(QUESTION_KINDS.map((k) => [k.id, k.label]));

export const SURVEY_KINDS: Record<string, string> = {
  general: "General", appraisal: "Plantilla de evaluación", feedback360: "Retroalimentación 360", customer: "Satisfacción de clientes", climate: "Clima laboral",
};
/**
 * Solo estas se pueden responder por enlace público. Las internas (clima, 360, plantillas de evaluación)
 * se responden dentro de Workezt: un enlace abierto dejaría que cualquiera de afuera las llene.
 */
export const PUBLIC_KINDS = ["customer", "general"];
export const allowsPublicLink = (kind: string) => PUBLIC_KINDS.includes(kind);
export const SURVEY_STATUS: Record<string, string> = { draft: "Borrador", open: "Abierta", closed: "Cerrada" };
export const SCALE_LABELS = ["", "Muy bajo", "Bajo", "Aceptable", "Bueno", "Excelente"];

type Q = { kind: string; label: string; options?: string[]; required?: boolean };
export const TEMPLATES: Record<string, { title: string; kind: string; description: string; questions: Q[] }> = {
  appraisal: {
    title: "Evaluación de desempeño", kind: "appraisal", description: "Plantilla estándar para autoevaluación y evaluación del jefe.",
    questions: [
      { kind: "scale", label: "Cumplimiento de objetivos y resultados" },
      { kind: "scale", label: "Calidad del trabajo" },
      { kind: "scale", label: "Productividad y manejo del tiempo" },
      { kind: "scale", label: "Trabajo en equipo y colaboración" },
      { kind: "scale", label: "Comunicación" },
      { kind: "scale", label: "Iniciativa y solución de problemas" },
      { kind: "scale", label: "Cumplimiento de normas y procedimientos" },
      { kind: "textarea", label: "Principales logros del periodo" },
      { kind: "textarea", label: "Aspectos por mejorar y plan de desarrollo", required: false },
    ],
  },
  feedback360: {
    title: "Retroalimentación 360", kind: "feedback360", description: "Opinión de compañeros, jefes y colaboradores sobre una persona.",
    questions: [
      { kind: "text", label: "¿A quién evalúas?" },
      { kind: "single", label: "Tu relación con esta persona", options: ["Jefe", "Compañero", "Colaborador a cargo", "Cliente interno"] },
      { kind: "scale", label: "Liderazgo" },
      { kind: "scale", label: "Comunicación" },
      { kind: "scale", label: "Colaboración" },
      { kind: "scale", label: "Orientación a resultados" },
      { kind: "textarea", label: "¿Qué debería seguir haciendo?" },
      { kind: "textarea", label: "¿Qué debería mejorar?" },
    ],
  },
  climate: {
    title: "Encuesta de clima laboral", kind: "climate", description: "Cómo se sienten las personas en la empresa. Se recomienda anónima.",
    questions: [
      { kind: "scale", label: "Me siento satisfecho con mi trabajo" },
      { kind: "scale", label: "Tengo las herramientas para hacer bien mi trabajo" },
      { kind: "scale", label: "Mi jefe me da retroalimentación útil" },
      { kind: "scale", label: "Hay buena comunicación entre áreas" },
      { kind: "scale", label: "Recomendaría la empresa como lugar para trabajar" },
      { kind: "multiple", label: "¿Qué valoras más?", options: ["Salario", "Ambiente", "Aprendizaje", "Flexibilidad", "Estabilidad", "Beneficios"] },
      { kind: "textarea", label: "¿Qué cambiarías?", required: false },
    ],
  },
  customer: {
    title: "Satisfacción del cliente", kind: "customer", description: "Para enviar a clientes después de una venta o un servicio.",
    questions: [
      { kind: "scale", label: "¿Qué tan satisfecho estás con nuestro producto o servicio?" },
      { kind: "scale", label: "¿Qué tan probable es que nos recomiendes?" },
      { kind: "single", label: "¿Cómo nos conociste?", options: ["Recomendación", "Redes sociales", "Búsqueda en internet", "Vendedor", "Otro"] },
      { kind: "textarea", label: "¿Qué podemos mejorar?", required: false },
    ],
  },
};

const optionsOf = (q: { options: unknown }) => (Array.isArray(q.options) ? (q.options as string[]) : []);

export async function createSurvey(ctx: ExecContext, d: { title: string; description?: string; kind?: string; anonymous?: boolean; publicLink?: boolean; template?: string }) {
  const tpl = d.template ? TEMPLATES[d.template] : undefined;
  const title = (d.title || tpl?.title || "").trim();
  if (!title) throw new ValidationError({ title: "Escribe el título" });
  // La plantilla manda sobre el tipo: el de clima es anónimo, el de evaluación aparece en Evaluaciones y el de clientes lleva enlace
  const kind = tpl?.kind ?? (d.kind && d.kind in SURVEY_KINDS ? d.kind : "general");
  return ctx.db.$transaction(async (tx) => {
    // Doble envío: la misma persona, el mismo título y tipo en 20 segundos abre la que ya se creó
    await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtext(${`survey:${ctx.orgId}:${ctx.actorId}`}))::text`;
    const twin = ctx.actorId && await tx.survey.findFirst({ where: { organizationId: ctx.orgId, createdById: ctx.actorId, title: title.slice(0, 200), kind, createdAt: { gte: new Date(Date.now() - 20_000) } } });
    if (twin) return twin;
    return tx.survey.create({ data: {
      organizationId: ctx.orgId, publicToken: publicToken(), title: title.slice(0, 200), description: (d.description ?? tpl?.description ?? "").slice(0, 2000), kind,
      anonymous: d.anonymous ?? kind === "climate", publicLink: allowsPublicLink(kind) && (d.publicLink ?? kind === "customer"), createdById: ctx.actorId,
      questions: tpl ? { create: tpl.questions.map((q, i) => ({ position: i, kind: q.kind, label: q.label, options: json(q.options ?? []), required: q.required ?? true })) } : undefined,
    } });
  });
}

export async function updateSurvey(ctx: ExecContext, id: string, d: { title: string; description: string; anonymous: boolean; publicLink: boolean; status: string }) {
  if (!d.title.trim()) throw new ValidationError({ title: "Escribe el título" });
  if (!(d.status in SURVEY_STATUS)) throw new ValidationError({ status: "Estado inválido" });
  const before = await ctx.db.survey.findUniqueOrThrow({ where: { id }, include: { _count: { select: { responses: true } } } });
  // Las plantillas de evaluación no son anónimas ni dejan de serlo desde aquí: cada parte lleva quién la llenó
  const anonymous = before.kind === "appraisal" ? before.anonymous : d.anonymous;
  if (before.anonymous !== anonymous && before._count.responses > 0) {
    throw new ValidationError({ anonymous: "Ya hay respuestas: no se puede cambiar si la encuesta es anónima. Crea una nueva." });
  }
  if (d.status === "open" && !(await ctx.db.survey.findUniqueOrThrow({ where: { id }, include: { _count: { select: { questions: true } } } }))._count.questions) {
    throw new ValidationError({ status: "Agrega al menos una pregunta antes de abrir la encuesta" });
  }
  // Las internas (y las plantillas de evaluación) nunca quedan con enlace público; si tenían uno, se apaga
  const publicLink = allowsPublicLink(before.kind) && d.publicLink;
  const s = await ctx.db.survey.update({ where: { id }, data: { title: d.title.trim().slice(0, 200), description: d.description.slice(0, 2000), anonymous, publicLink, status: d.status } });
  // Al abrir una encuesta interna se avisa a todo el equipo; las de clientes y las plantillas, no
  if (s.status === "open" && before.status === "draft" && !["customer", "appraisal"].includes(s.kind)) {
    const team = await ctx.db.membership.findMany({ where: { status: "ACTIVE" }, select: { userId: true } });
    await notify(ctx, team.map((m) => m.userId).filter((u) => u !== ctx.actorId), { title: `Encuesta: ${s.title}`, body: s.anonymous ? "Es anónima. Tu opinión cuenta." : "Tienes una encuesta por responder", link: `/surveys/${s.id}?tab=answer` });
  }
  return s;
}

/** Con respuestas ya enviadas, cambiar las preguntas dañaría los resultados. */
async function assertNoResponses(ctx: ExecContext, surveyId: string) {
  if (await ctx.db.surveyResponse.count({ where: { surveyId } })) throw new ValidationError({ question: "Ya hay respuestas: no se pueden cambiar las preguntas. Crea una copia para la siguiente vez." });
}

/** Enlace público de la encuesta: aleatorio de verdad (el cuid() del esquema es predecible). */
const publicToken = () => randomBytes(18).toString("base64url");

/** Copia las preguntas en una encuesta nueva en borrador (para repetirla o corregirla). */
export async function duplicateSurvey(ctx: ExecContext, id: string) {
  const s = await ctx.db.survey.findUniqueOrThrow({ where: { id }, include: { questions: { orderBy: { position: "asc" } } } });
  return ctx.db.survey.create({ data: {
    organizationId: ctx.orgId, publicToken: publicToken(), title: `${s.title} (copia)`.slice(0, 200), description: s.description, kind: s.kind, anonymous: s.anonymous, publicLink: s.publicLink && allowsPublicLink(s.kind), createdById: ctx.actorId,
    questions: { create: s.questions.map((q, position) => ({ position, kind: q.kind, label: q.label, options: json(q.options), required: q.required })) },
  } });
}

export async function addQuestion(ctx: ExecContext, surveyId: string, d: { kind: string; label: string; options?: string; required?: boolean }) {
  const s = await ctx.db.survey.findUniqueOrThrow({ where: { id: surveyId }, include: { questions: { select: { position: true } } } });
  await assertNoResponses(ctx, surveyId);
  if (!QUESTION_KINDS.some((k) => k.id === d.kind)) throw new ValidationError({ kind: "Tipo de pregunta inválido" });
  const label = d.label.trim();
  if (!label) throw new ValidationError({ label: "Escribe la pregunta" });
  const options = [...new Set((d.options ?? "").split(/\r?\n/).map((o) => o.trim()).filter(Boolean))].slice(0, 30);
  if ((d.kind === "single" || d.kind === "multiple") && options.length < 2) throw new ValidationError({ options: "Escribe al menos dos opciones, una por línea" });
  const position = Math.max(-1, ...s.questions.map((q) => q.position)) + 1;
  return prisma.surveyQuestion.create({ data: { surveyId: s.id, position, kind: d.kind, label: label.slice(0, 500), options: json(d.kind === "single" || d.kind === "multiple" ? options : []), required: d.required ?? true } });
}

/** Las preguntas son hijas de la encuesta: se valida la pertenencia a la organización a través de ella. */
async function ownQuestion(ctx: ExecContext, questionId: string) {
  const q = await prisma.surveyQuestion.findUnique({ where: { id: questionId } });
  if (!q || !(await ctx.db.survey.findUnique({ where: { id: q.surveyId }, select: { id: true } }))) throw new ValidationError({ question: "Pregunta no encontrada" });
  return q;
}

export async function deleteQuestion(ctx: ExecContext, questionId: string) {
  const q = await ownQuestion(ctx, questionId);
  await assertNoResponses(ctx, q.surveyId);
  await prisma.surveyQuestion.delete({ where: { id: q.id } });
}

export async function moveQuestion(ctx: ExecContext, questionId: string, dir: -1 | 1) {
  const q = await ownQuestion(ctx, questionId);
  const all = await prisma.surveyQuestion.findMany({ where: { surveyId: q.surveyId }, orderBy: { position: "asc" } });
  const i = all.findIndex((x) => x.id === q.id);
  const j = i + dir;
  if (j < 0 || j >= all.length) return;
  [all[i], all[j]] = [all[j], all[i]];
  await prisma.$transaction(all.map((x, k) => prisma.surveyQuestion.update({ where: { id: x.id }, data: { position: k } })));
}

type Question = { id: string; kind: string; label: string; options: unknown; required: boolean };

/** Valida y normaliza respuestas: obligatorias, escala 1–5, opciones existentes. */
export function normalizeAnswers(questions: Question[], raw: Record<string, unknown>) {
  const out: Record<string, string | number | string[]> = {};
  for (const q of questions) {
    const given = raw[q.id], v = typeof given === "string" ? given.trim() : given;
    const empty = v === undefined || v === null || v === "" || (Array.isArray(v) && v.length === 0);
    if (empty) {
      if (q.required) throw new ValidationError({ [q.id]: `Responde: ${q.label}` });
      continue;
    }
    if (q.kind === "scale") {
      const n = Number(Array.isArray(v) ? v[0] : v);
      if (!Number.isInteger(n) || n < 1 || n > 5) throw new ValidationError({ [q.id]: `Calificación inválida en: ${q.label}` });
      out[q.id] = n;
    } else if (q.kind === "single") {
      const s = String(Array.isArray(v) ? v[0] : v);
      if (!optionsOf(q).includes(s)) throw new ValidationError({ [q.id]: `Opción inválida en: ${q.label}` });
      out[q.id] = s;
    } else if (q.kind === "multiple") {
      const arr = (Array.isArray(v) ? v : [v]).map(String);
      if (arr.some((x) => !optionsOf(q).includes(x))) throw new ValidationError({ [q.id]: `Opción inválida en: ${q.label}` });
      out[q.id] = [...new Set(arr)];
    } else {
      out[q.id] = String(Array.isArray(v) ? v.join(", ") : v).trim().slice(0, 5000);
    }
  }
  return out;
}

/** Respuesta interna (usuario con sesión). Una por persona salvo anónimas; las de evaluación se controlan en appraisals. */
export async function submitResponse(ctx: ExecContext, surveyId: string, raw: Record<string, unknown>, opts: { name: string; appraisalId?: string; role?: string } = { name: "" }) {
  const s = await ctx.db.survey.findUniqueOrThrow({ where: { id: surveyId }, include: { questions: { orderBy: { position: "asc" } } } });
  if (!opts.appraisalId && s.status !== "open") throw new ValidationError({ status: "La encuesta no está abierta" });
  if (!opts.appraisalId && s.kind === "appraisal") throw new ValidationError({ status: "Las plantillas de evaluación se responden desde cada evaluación" });
  if (!s.questions.length) throw new ValidationError({ status: "La encuesta no tiene preguntas" });
  const answers = normalizeAnswers(s.questions, raw);
  const data = {
    organizationId: ctx.orgId, surveyId, answers: json(answers), appraisalId: opts.appraisalId ?? null, role: opts.role ?? "",
    respondentUserId: s.anonymous ? null : ctx.actorId, respondentName: s.anonymous ? "" : opts.name.slice(0, 120),
    // Anónima: id aleatorio y solo el día (no la hora), para que no se pueda cruzar con el registro de participación
    ...(s.anonymous ? { id: randomUUID(), submittedAt: new Date(`${new Date().toISOString().slice(0, 10)}T12:00:00Z`) } : {}),
  };
  // …y la participación tampoco lleva su hora ni un id ordenado en el tiempo
  const participation = { organizationId: ctx.orgId, surveyId, userId: ctx.actorId!, ...(s.anonymous ? { id: randomUUID(), createdAt: s.createdAt } : {}) };
  // Una respuesta por persona, también en las anónimas: se registra quién participó (no qué respondió)
  // en la misma transacción; la base rechaza el segundo envío aunque lleguen al mismo tiempo.
  const once = !opts.appraisalId && !!ctx.actorId;
  let r;
  try {
    r = once
      ? (await ctx.db.$transaction([
        ctx.db.surveyParticipation.create({ data: participation }),
        ctx.db.surveyResponse.create({ data }),
      ]))[1]
      : await ctx.db.surveyResponse.create({ data });
  } catch (e) {
    if ((e as { code?: string }).code === "P2002") throw new ValidationError({ status: "Ya respondiste esta encuesta" });
    throw e;
  }
  // Anónima de verdad: tampoco la auditoría guarda quién respondió
  await emitEvent(s.anonymous ? { ...ctx, actorId: null } : ctx, "SurveyAnswered", "survey", surveyId, { title: s.title });
  return r;
}

export async function publicSurvey(token: string) {
  if (!token || token.length < 10) return null;
  const s = await prisma.survey.findUnique({ where: { publicToken: token }, include: { questions: { orderBy: { position: "asc" } } } });
  // Un enlace que quedó activo en una encuesta interna (de antes de esta regla) tampoco recibe respuestas
  if (!s || !s.publicLink || !allowsPublicLink(s.kind)) return null;
  const org = await prisma.organization.findUnique({ where: { id: s.organizationId }, select: { name: true, status: true, branding: true } });
  if (!org || isOrgBlocked(org.status)) return null;
  const mod = await prisma.organizationModule.findFirst({ where: { organizationId: s.organizationId, moduleKey: "surveys", enabled: true } });
  if (!mod) return null;
  return { survey: s, org };
}

// Freno por dirección IP del enlace público (en memoria de cada servidor): evita llenar una encuesta con respuestas falsas.
// Holgado (20 cada 10 min) porque una oficina entera puede salir a internet con la misma IP.
const PUBLIC_IP_WINDOW = 10 * 60_000, PUBLIC_IP_MAX = 20;
const publicHits = new Map<string, number[]>();
export function publicSurveyThrottled(key: string | undefined, now = Date.now()) {
  if (!key) return false;
  const recent = (publicHits.get(key) ?? []).filter((t) => now - t < PUBLIC_IP_WINDOW);
  if (publicHits.size > 10_000) publicHits.clear();
  if (recent.length >= PUBLIC_IP_MAX) { publicHits.set(key, recent); return true; }
  publicHits.set(key, [...recent, now]);
  return false;
}

export async function submitPublicSurvey(token: string, d: { name: string; answers: Record<string, unknown>; honeypot?: string; ip?: string }) {
  const p = await publicSurvey(token);
  if (!p) throw new ValidationError({ survey: "Encuesta no disponible" });
  if (p.survey.status !== "open") throw new ValidationError({ survey: "La encuesta ya no recibe respuestas" });
  if (d.honeypot) throw new ValidationError({ survey: "No se pudo enviar" });
  const answers = normalizeAnswers(p.survey.questions, d.answers);
  if (publicSurveyThrottled(d.ip ? `${p.survey.id}:${d.ip}` : undefined)) throw new ValidationError({ survey: "Recibimos varias respuestas seguidas desde tu conexión. Intenta de nuevo en unos minutos." });
  const ctx: ExecContext = { orgId: p.survey.organizationId, db: tenantDb(p.survey.organizationId), actorId: null };
  await ctx.db.surveyResponse.create({
    data: { organizationId: ctx.orgId, surveyId: p.survey.id, answers: json(answers), respondentName: p.survey.anonymous ? "" : d.name.trim().slice(0, 120) },
  });
  await emitEvent(ctx, "SurveyAnswered", "survey", p.survey.id, { title: p.survey.title, public: true });
}

/** Resultados agregados por pregunta. */
/** Respuestas mínimas para mostrar resultados de una encuesta anónima. */
export const MIN_ANONYMOUS_RESPONSES = 3;

export async function surveyResults(ctx: ExecContext, surveyId: string, opts: { appraisalId?: string | null } = {}) {
  const s = await ctx.db.survey.findUniqueOrThrow({ where: { id: surveyId }, include: { questions: { orderBy: { position: "asc" } } } });
  const responses = await ctx.db.surveyResponse.findMany({
    where: { surveyId, ...(opts.appraisalId === undefined ? { appraisalId: null } : opts.appraisalId ? { appraisalId: opts.appraisalId } : {}) },
    orderBy: { submittedAt: "desc" },
  });
  const questions = s.questions.map((q) => {
    const vals = responses.map((r) => (r.answers as Record<string, unknown>)[q.id]).filter((v) => v !== undefined && v !== "");
    if (q.kind === "scale") {
      const nums = vals.map(Number).filter((n) => n >= 1 && n <= 5);
      const dist = [1, 2, 3, 4, 5].map((k) => nums.filter((n) => n === k).length);
      return { ...q, count: nums.length, avg: nums.length ? nums.reduce((a, b) => a + b, 0) / nums.length : null, dist, counts: null, texts: null };
    }
    if (q.kind === "single" || q.kind === "multiple") {
      const flat = vals.flatMap((v) => (Array.isArray(v) ? v : [v])).map(String);
      const counts = optionsOf(q).map((o) => ({ option: o, n: flat.filter((x) => x === o).length }));
      return { ...q, count: vals.length, avg: null, dist: null, counts, texts: null };
    }
    // En las anónimas los textos van en orden alfabético, no por hora de envío
    const texts = vals.slice(0, 100).map(String);
    return { ...q, count: vals.length, avg: null, dist: null, counts: null, texts: s.anonymous ? texts.sort((a, b) => a.localeCompare(b, "es")) : texts };
  });
  // Con muy pocas respuestas una encuesta anónima deja de serlo: no se muestran resultados hasta tener el mínimo
  if (s.anonymous && responses.length > 0 && responses.length < MIN_ANONYMOUS_RESPONSES) {
    return { survey: s, total: responses.length, hidden: true, questions: [] as typeof questions, responses: [] as typeof responses };
  }
  return { survey: s, total: responses.length, hidden: false, questions, responses };
}
