// ═════════════ Aplicación de la batería de riesgo psicosocial: campañas, consentimiento, respuestas y resultados ═════════════
//
// Confidencialidad (Res. 2646/2008, Res. 2764/2022 art. 4 y 5, Ley 1090/2006):
//  - Los resultados individuales solo los ve la psicóloga designada en la campaña (psychologistUserId) y además con el
//    permiso sst.psychosocial. Un administrador con «todos los permisos» NO los ve si no es la psicóloga designada.
//    Cada consulta de un resultado individual queda en la auditoría (psychosocial.individual.view).
//  - Respuestas y resultados se guardan cifrados (crypto.ts); el consentimiento va en el participante, separado de las
//    respuestas («separados del consentimiento informado», manual general 6.2).
//  - El resto del equipo SST (sst.read) ve el avance (quién respondió, no qué) y resultados agregados de grupos con al
//    menos `minGroupSize` personas, con supresión complementaria para que no se deduzca un grupo oculto.
//  - Al cerrar, los agregados quedan guardados en la campaña; la psicóloga puede borrar después las respuestas y resultados
//    individuales (la custodia corresponde a la historia clínica ocupacional, art. 5; el empleador no conserva copias).
//
// Aplicación virtual: la Res. 2764/2022 art. 4 parágrafo dice que la aplicación virtual de la batería solo puede hacerse
// con la herramienta práctica que publique el Ministerio del Trabajo. Por eso la aplicación en línea (portal y enlace
// personal) viene apagada y quien la active debe aceptar ese aviso; sin ella, la psicóloga transcribe los formatos en papel
// (como el aplicativo Excel de los autores).

import type { ExecContext, OrgContext } from "@/lib/core/context";
import { prisma } from "@/lib/core/prisma";
import { tenantDb } from "@/lib/core/db";
import { audit } from "@/lib/core/notify";
import { hasPermission, membershipPermissions } from "@/lib/core/permissions";
import { isOrgBlocked } from "@/lib/core/org-status";
import { ValidationError } from "../../crm";
import { createRecord } from "../engine";
import { coDay, parseCo } from "../dates";
import {
  EXTRA_DIM_BAREMO, EXTRA_TOTAL_BAREMO, GENERAL_TOTAL_BAREMO, INTRA_DIM_BAREMO, INTRA_DOMAIN_BAREMO, INTRA_TOTAL_BAREMO, STRESS_BAREMO,
  EXTRA_DIMS, FICHA_FIELDS, INSTRUMENT_ORDER, INTRA_DIM_NAME, INTRA_DOMAINS, RISK_LABEL, STRESS_LABEL,
  type Forma, type InstrumentKey, type IntraDimKey, type RiskLevel, type StressLevel,
} from "./instruments";
import {
  companyIntraLevel, intraRequiredItems, isHigh, reapplicationMonths, riskLevel, scoreEstres, scoreExtralaboral, scoreGeneral,
  scoreIntralaboral, stressLevel, type Answers, type ExtraResult, type Filters, type IntraResult, type Scored, type StressResult,
} from "./scoring";
import { linkToken, newNonce, open, parseLinkToken, seal, textHash } from "./crypto";

type Db = ExecContext["db"];
const str = (v: unknown) => (typeof v === "string" ? v.trim() : "");
const DAY = 86_400_000;

export const PSY_PERMISSION = "sst.psychosocial";
export const CAMPAIGN_STATUS: Record<string, { label: string; tone: string }> = {
  draft: { label: "En preparación", tone: "slate" }, open: { label: "En aplicación", tone: "amber" }, closed: { label: "Cerrada", tone: "emerald" },
};
export const PARTICIPANT_STATUS: Record<string, { label: string; tone: string }> = {
  pending: { label: "Sin consentimiento", tone: "slate" }, consented: { label: "Respondiendo", tone: "amber" },
  completed: { label: "Completó", tone: "emerald" }, declined: { label: "No aceptó participar", tone: "rose" },
};

export type Campaign = NonNullable<Awaited<ReturnType<Db["psyCampaign"]["findFirst"]>>>;
export type Participant = NonNullable<Awaited<ReturnType<Db["psyParticipant"]["findFirst"]>>>;

// ───────────── Forma sugerida por el cargo ─────────────

const A_WORDS = /\b(jef[ea]|gerente|director|directora|coordinador|coordinadora|supervisor|supervisora|l[ií]der|capataz|profesional|analista|ingenier[oa]|contador|contadora|abogad[oa]|m[eé]dic[oa]|psic[oó]log[oa]|enfermer[oa] jefe|t[eé]cnic[oa]|tecn[oó]log[oa]|arquitect[oa]|economista|administrador|administradora|especialista|consultor|consultora|desarrollador|desarrolladora|dise[nñ]ador|dise[nñ]adora|docente|profesor|profesora)\b/i;
const B_WORDS = /\b(auxiliar|asistente|operari[oa]|operador|operadora|secretari[oa]|recepcionista|conductor|conductora|almacenista|digitador|digitadora|ayudante|conserje|servicios generales|obrer[oa]|vigilante|mensajer[oa]|cajer[oa]|aseador|aseadora|celador|celadora|bodeguero|bodeguera|empacador|empacadora|vendedor|vendedora|mesero|mesera|cocinero|cocinera|aprendiz)\b/i;

/**
 * Forma sugerida (Tabla 1 del manual intralaboral): A para jefes, profesionales y técnicos; B para auxiliares y operarios.
 * `sure` = el cargo coincidió con una sola de las dos listas; si no, se propone B y conviene revisarla.
 */
export function suggestForma(position: string | null | undefined): { forma: Forma; sure: boolean } {
  const p = position ?? "";
  const a = A_WORDS.test(p), bb = B_WORDS.test(p);
  if (bb && !a) return { forma: "B", sure: true };
  if (a && !bb) return { forma: "A", sure: true };
  if (/\bauxiliar|asistente/i.test(p)) return { forma: "B", sure: false };
  return { forma: a ? "A" : "B", sure: false };
}

// ───────────── Consentimiento informado ─────────────

/**
 * Carta de información y consentimiento por defecto (texto de Workezt, no del Ministerio): cubre lo que el manual general
 * (6.2) exige que informe — objetivo, procedimiento, tipo de resultados, uso de la información, beneficios y riesgos,
 * confidencialidad y el derecho a no participar. La psicóloga la puede reemplazar por la suya.
 */
export function defaultConsentText(org: string, psychologist: string) {
  const who = psychologist.trim() || "la psicóloga especialista responsable";
  return [
    `${org} realiza la evaluación de factores de riesgo psicosocial que exige la Resolución 2646 de 2008 y la Resolución 2764 de 2022, con la Batería de instrumentos del Ministerio del Trabajo. La aplica e interpreta ${who}.`,
    "Objetivo: conocer las condiciones de su trabajo, de su vida fuera del trabajo y los síntomas de estrés que pueden afectar su salud, para que la empresa planee acciones de prevención e intervención.",
    "Procedimiento: usted responde los cuestionarios (intralaboral, extralaboral, síntomas de estrés y ficha de datos generales). No hay respuestas buenas ni malas y no lo evalúan a usted como trabajador. Toma alrededor de una hora y media.",
    "Resultados y uso de la información: la psicóloga califica sus respuestas y elabora un informe individual que hace parte de su historia clínica ocupacional. La empresa solo recibe resultados agrupados de varias personas, sin nombres, para planear la intervención. Sus respuestas no se usarán para evaluar su desempeño ni para tomar decisiones sobre su contrato.",
    "Confidencialidad: sus respuestas quedan cifradas y solo la psicóloga responsable puede ver sus resultados individuales (Ley 1090 de 2006). La empresa no puede conservar copia de sus cuestionarios.",
    "Beneficios y riesgos: participar ayuda a identificar riesgos y a mejorar las condiciones de trabajo. Algunas preguntas tocan temas personales; puede pedir aclaraciones a la psicóloga en cualquier momento.",
    "Participación voluntaria: usted puede aceptar o no participar. Si no acepta, no tendrá ninguna consecuencia.",
  ].join("\n\n");
}

export type ConsentInput = { accepted: boolean; understood: boolean; name: string; document: string; signature?: string };

// ───────────── Campañas ─────────────

export type CampaignInput = {
  name: string; periodStart: string; periodEnd: string; instruments: string[];
  psychologistUserId: string; psychologistName: string; psychologistDoc: string; psychologistProfession?: string; psychologistPostgrad: string;
  psychologistCard: string; psychologistLicense: string; psychologistLicenseDate?: string; minGroupSize?: number; consentText?: string;
};

async function checkPsychologist(ctx: ExecContext, userId: string) {
  if (!userId) return;
  const m = await ctx.db.membership.findFirst({ where: { userId, status: "ACTIVE" }, include: { role: true } });
  if (!m) throw new ValidationError({ psychologistUserId: "La psicóloga debe ser un usuario activo de la empresa" });
  if (!hasPermission(membershipPermissions(m), PSY_PERMISSION)) throw new ValidationError({ psychologistUserId: "El usuario de la psicóloga necesita el permiso «Batería psicosocial: resultados individuales»" });
}

function readCampaign(input: CampaignInput) {
  const errors: Record<string, string> = {};
  const name = str(input.name);
  if (!name) errors.name = "Escribe el nombre de la aplicación";
  const ps = parseCo(input.periodStart), pe = parseCo(input.periodEnd);
  if (!ps) errors.periodStart = "Elige la fecha de inicio";
  if (!pe) errors.periodEnd = "Elige la fecha de cierre";
  if (ps && pe && pe < ps) errors.periodEnd = "La fecha de cierre es anterior al inicio";
  const instruments = INSTRUMENT_ORDER.filter((k) => input.instruments.includes(k));
  if (!instruments.includes("intralaboral")) errors.instruments = "El cuestionario intralaboral es obligatorio";
  const min = Math.round(Number(input.minGroupSize ?? 5));
  if (!(min >= 5 && min <= 50)) errors.minGroupSize = "El grupo mínimo para mostrar resultados debe ser de 5 personas o más";
  const ld = input.psychologistLicenseDate ? parseCo(input.psychologistLicenseDate) : null;
  if (Object.keys(errors).length) throw new ValidationError(errors);
  return {
    name: name.slice(0, 160), periodStart: ps!, periodEnd: pe!, instruments, minGroupSize: min,
    psychologistUserId: str(input.psychologistUserId) || null, psychologistName: str(input.psychologistName).slice(0, 160),
    psychologistDoc: str(input.psychologistDoc).slice(0, 40), psychologistProfession: str(input.psychologistProfession) || "Psicóloga",
    psychologistPostgrad: str(input.psychologistPostgrad).slice(0, 200), psychologistCard: str(input.psychologistCard).slice(0, 60),
    psychologistLicense: str(input.psychologistLicense).slice(0, 60), psychologistLicenseDate: ld,
  };
}

export async function createCampaign(ctx: ExecContext, input: CampaignInput) {
  const data = readCampaign(input);
  await checkPsychologist(ctx, data.psychologistUserId ?? "");
  const org = await prisma.organization.findUniqueOrThrow({ where: { id: ctx.orgId }, select: { name: true } });
  const consentText = str(input.consentText) || defaultConsentText(org.name, data.psychologistName);
  const c = await ctx.db.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtext(${`psy:${ctx.orgId}`}))::text`;
    const db = tx as unknown as Db;
    const twin = ctx.actorId && await db.psyCampaign.findFirst({ where: { name: data.name, createdById: ctx.actorId, periodStart: data.periodStart, periodEnd: data.periodEnd, createdAt: { gte: new Date(Date.now() - 20_000) } } });
    if (twin) return twin;
    const codes = await db.psyCampaign.findMany({ select: { code: true } });
    const n = codes.reduce((m, x) => Math.max(m, Number(x.code.split("-").pop()) || 0), 0) + 1;
    return db.psyCampaign.create({ data: { organizationId: ctx.orgId, code: `PSI-${String(n).padStart(4, "0")}`, ...data, consentText: consentText.slice(0, 20_000), createdById: ctx.actorId } });
  });
  await audit(ctx, "psychosocial.campaign.create", "PsyCampaign", c.id, { code: c.code, name: c.name, psychologistUserId: c.psychologistUserId });
  return c;
}

export async function updateCampaign(ctx: ExecContext, id: string, input: CampaignInput) {
  const c = await ctx.db.psyCampaign.findUniqueOrThrow({ where: { id } });
  if (c.status === "closed") throw new ValidationError({ status: "La aplicación está cerrada" });
  const data = readCampaign(input);
  const responses = await ctx.db.psyResponse.count({ where: { campaignId: id } });
  if (data.psychologistUserId !== c.psychologistUserId) {
    // Con respuestas guardadas, solo la psicóloga actual puede entregar la campaña a otra (así nadie se asigna los resultados)
    if (responses > 0 && ctx.actorId !== c.psychologistUserId) throw new ValidationError({ psychologistUserId: "Ya hay respuestas: solo la psicóloga responsable actual puede entregar la aplicación a otra psicóloga" });
    await checkPsychologist(ctx, data.psychologistUserId ?? "");
  }
  if (responses > 0 && data.instruments.join() !== c.instruments.join()) throw new ValidationError({ instruments: "Ya hay respuestas: no se pueden cambiar los instrumentos" });
  const consentText = str(input.consentText) || c.consentText;
  if (consentText !== c.consentText && await ctx.db.psyParticipant.count({ where: { campaignId: id, consentAt: { not: null } } })) {
    throw new ValidationError({ consentText: "Ya hay consentimientos firmados con este texto: no se puede cambiar" });
  }
  const up = await ctx.db.psyCampaign.update({ where: { id }, data: { ...data, consentText: consentText.slice(0, 20_000) } });
  await audit(ctx, "psychosocial.campaign.update", "PsyCampaign", id, data.psychologistUserId !== c.psychologistUserId ? { psychologistUserId: { from: c.psychologistUserId, to: data.psychologistUserId } } : {});
  return up;
}

/** Texto del aviso que se acepta al activar la aplicación en línea. */
export const VIRTUAL_NOTICE = "La Resolución 2764 de 2022 (artículo 4, parágrafo) indica que la aplicación virtual de la batería solo puede hacerse con la herramienta práctica que publique el Ministerio del Trabajo, cumpliendo los criterios de seguridad de la información. Antes de activar la aplicación en línea en Workezt, confirme con su asesor legal, la ARL o la psicóloga responsable que su empresa puede hacerlo. Si no, aplique los cuestionarios en papel y la psicóloga transcribe las respuestas.";

export async function setVirtual(ctx: ExecContext & { userName?: string }, id: string, enabled: boolean, acknowledged: boolean) {
  const c = await ctx.db.psyCampaign.findUniqueOrThrow({ where: { id } });
  if (c.status === "closed") throw new ValidationError({ status: "La aplicación está cerrada" });
  if (enabled && !acknowledged) throw new ValidationError({ ack: "Para activar la aplicación en línea confirme que leyó el aviso legal" });
  await ctx.db.psyCampaign.update({ where: { id }, data: { virtualEnabled: enabled, virtualAck: enabled ? { userId: ctx.actorId, name: ctx.userName ?? "", at: new Date().toISOString(), notice: textHash(VIRTUAL_NOTICE) } : c.virtualAck ?? undefined } });
  await audit(ctx, enabled ? "psychosocial.virtual.enable" : "psychosocial.virtual.disable", "PsyCampaign", id);
}

export async function setCampaignStatus(ctx: ExecContext, id: string, status: "open" | "draft") {
  const c = await ctx.db.psyCampaign.findUniqueOrThrow({ where: { id } });
  if (c.status === "closed") throw new ValidationError({ status: "La aplicación está cerrada" });
  if (status === "open") {
    const missing = [!c.psychologistUserId && "usuario de la psicóloga", !c.psychologistName && "nombre", !c.psychologistCard && "tarjeta profesional", !c.psychologistLicense && "licencia en SST"].filter(Boolean);
    if (missing.length) throw new ValidationError({ psychologist: `Para abrir la aplicación faltan datos de la psicóloga: ${missing.join(", ")}` });
    if (!await ctx.db.psyParticipant.count({ where: { campaignId: id } })) throw new ValidationError({ participants: "Incluya al menos un trabajador" });
  }
  await ctx.db.psyCampaign.update({ where: { id }, data: { status } });
  await audit(ctx, `psychosocial.campaign.${status}`, "PsyCampaign", id);
}

// ───────────── Participantes ─────────────

export async function addParticipants(ctx: ExecContext, campaignId: string, employeeIds: string[]) {
  const c = await ctx.db.psyCampaign.findUniqueOrThrow({ where: { id: campaignId } });
  if (c.status === "closed") throw new ValidationError({ status: "La aplicación está cerrada" });
  const ids = [...new Set(employeeIds.filter(Boolean))];
  const emps = await ctx.db.employee.findMany({ where: { id: { in: ids } }, select: { id: true, position: true, departmentId: true } });
  if (emps.length !== ids.length) throw new ValidationError({ employees: "Hay trabajadores que no son de la empresa" });
  const units = new Map((await ctx.db.orgUnit.findMany({ where: { id: { in: emps.map((e) => e.departmentId).filter((x): x is string => !!x) } }, select: { id: true, name: true } })).map((u) => [u.id, u.name]));
  const existing = new Set((await ctx.db.psyParticipant.findMany({ where: { campaignId }, select: { employeeId: true } })).map((p) => p.employeeId));
  let added = 0;
  for (const e of emps) {
    if (existing.has(e.id)) continue;
    const s = suggestForma(e.position);
    await ctx.db.psyParticipant.create({
      data: {
        organizationId: ctx.orgId, campaignId, employeeId: e.id, forma: s.forma, formaSuggested: s.sure ? s.forma : `${s.forma}?`,
        area: e.departmentId ? units.get(e.departmentId) ?? null : null, position: e.position ?? null, linkNonce: newNonce(),
      },
    });
    added++;
  }
  return added;
}

async function intraStarted(db: Db, participantId: string) {
  return (await db.psyResponse.count({ where: { participantId, instrument: "intralaboral" } })) > 0;
}

/** Cerrada la aplicación, sus participantes ya no se tocan: el informe quedó con esos datos. */
async function assertCampaignOpen(db: Db, campaignId: string) {
  if ((await db.psyCampaign.findUniqueOrThrow({ where: { id: campaignId }, select: { status: true } })).status === "closed") throw new ValidationError({ status: "La aplicación está cerrada" });
}

export async function setForma(ctx: ExecContext, participantId: string, forma: string) {
  if (forma !== "A" && forma !== "B") throw new ValidationError({ forma: "Forma inválida" });
  const p = await ctx.db.psyParticipant.findUniqueOrThrow({ where: { id: participantId } });
  await assertCampaignOpen(ctx.db, p.campaignId);
  if (await intraStarted(ctx.db, participantId)) throw new ValidationError({ forma: "Ya empezó el cuestionario intralaboral: no se puede cambiar la forma" });
  await ctx.db.psyParticipant.update({ where: { id: p.id }, data: { forma } });
}

export async function removeParticipant(ctx: ExecContext, participantId: string) {
  const p = await ctx.db.psyParticipant.findUniqueOrThrow({ where: { id: participantId } });
  await assertCampaignOpen(ctx.db, p.campaignId);
  if (p.consentAt || await ctx.db.psyResponse.count({ where: { participantId } })) throw new ValidationError({ participant: "Ya firmó o respondió: no se puede quitar" });
  await ctx.db.psyParticipant.delete({ where: { id: p.id } });
}

/** Nuevo enlace personal (el anterior deja de funcionar). */
export async function rotateLink(ctx: ExecContext, participantId: string) {
  await assertCampaignOpen(ctx.db, (await ctx.db.psyParticipant.findUniqueOrThrow({ where: { id: participantId }, select: { campaignId: true } })).campaignId);
  const p = await ctx.db.psyParticipant.update({ where: { id: participantId }, data: { linkNonce: newNonce() } });
  return linkToken(p.id, p.linkNonce);
}
export const participantLink = (p: Pick<Participant, "id" | "linkNonce">) => `/f/psi/${linkToken(p.id, p.linkNonce)}`;

// ───────────── Acceso a un participante ─────────────

export type Access = { ctx: ExecContext; campaign: Campaign; participant: Participant; by: "worker" | "psychologist" };

/** La psicóloga designada (con sst.psychosocial). Es lo único que abre resultados individuales y la transcripción. */
export function isPsychologist(ctx: OrgContext, campaign: Pick<Campaign, "psychologistUserId">) {
  return !!ctx.actorId && campaign.psychologistUserId === ctx.actorId && ctx.can(PSY_PERMISSION);
}

export async function psychologistAccess(ctx: OrgContext, participantId: string): Promise<Access> {
  const participant = await ctx.db.psyParticipant.findUniqueOrThrow({ where: { id: participantId } });
  const campaign = await ctx.db.psyCampaign.findUniqueOrThrow({ where: { id: participant.campaignId } });
  if (!isPsychologist(ctx, campaign)) throw new ValidationError({ access: "Solo la psicóloga responsable de la aplicación puede ver o transcribir respuestas individuales" });
  return { ctx, campaign, participant, by: "psychologist" };
}

/** Trabajador desde el portal: su propia participación, en una aplicación abierta con la aplicación en línea activa. */
export async function portalAccess(ctx: ExecContext, employeeId: string, participantId: string): Promise<Access> {
  const participant = await ctx.db.psyParticipant.findFirst({ where: { id: participantId, employeeId } });
  if (!participant) throw new ValidationError({ access: "Esta evaluación no es tuya" });
  const campaign = await ctx.db.psyCampaign.findUniqueOrThrow({ where: { id: participant.campaignId } });
  if (campaign.status !== "open" || !campaign.virtualEnabled) throw new ValidationError({ access: "Esta evaluación no está abierta para responder en línea" });
  return { ctx: { ...ctx, actorId: ctx.actorId }, campaign, participant, by: "worker" };
}

/** Enlace personal firmado: no requiere cuenta. Devuelve null si el enlace no vale (firma, empresa suspendida, campaña cerrada). */
export async function tokenAccess(token: string): Promise<(Access & { orgName: string; branding: unknown }) | null> {
  const parsed = parseLinkToken(token);
  if (!parsed) return null;
  const raw = await prisma.psyParticipant.findUnique({ where: { id: parsed.participantId } });
  if (!raw || !parsed.check(raw.linkNonce)) return null;
  const org = await prisma.organization.findUnique({ where: { id: raw.organizationId }, select: { name: true, status: true, branding: true } });
  if (!org || isOrgBlocked(org.status)) return null;
  const ctx: ExecContext = { orgId: raw.organizationId, db: tenantDb(raw.organizationId), actorId: null };
  const campaign = await ctx.db.psyCampaign.findUnique({ where: { id: raw.campaignId } });
  if (!campaign || campaign.status !== "open" || !campaign.virtualEnabled) return null;
  return { ctx, campaign, participant: raw, by: "worker", orgName: org.name, branding: org.branding };
}

// ───────────── Consentimiento y respuestas ─────────────

export async function recordConsent(a: Access, input: ConsentInput) {
  const { ctx, campaign, participant } = a;
  if (campaign.status !== "open") throw new ValidationError({ status: "La aplicación no está abierta" });
  if (participant.consentAt) throw new ValidationError({ consent: "El consentimiento ya quedó registrado" });
  const name = str(input.name), document = str(input.document);
  const errors: Record<string, string> = {};
  if (!name) errors.name = "Escriba su nombre completo";
  if (!document) errors.document = "Escriba su número de cédula";
  if (input.accepted && !input.understood) errors.understood = "Para participar, confirme que la información fue clara y comprensible (o pida aclaración a la psicóloga)";
  if (Object.keys(errors).length) throw new ValidationError(errors);
  const signature = typeof input.signature === "string" && input.signature.startsWith("data:image/png;base64,") && input.signature.length < 300_000 ? input.signature : undefined;
  const consent = { accepted: !!input.accepted, understood: !!input.understood, name: name.slice(0, 160), document: document.slice(0, 40), signature, by: a.by, actorId: ctx.actorId, at: new Date().toISOString(), textHash: textHash(campaign.consentText) };
  const done = await ctx.db.psyParticipant.updateMany({ where: { id: participant.id, consentAt: null }, data: { consent, consentAt: new Date(), status: input.accepted ? "consented" : "declined" } });
  if (!done.count) throw new ValidationError({ consent: "El consentimiento ya quedó registrado" });
  await audit(ctx, input.accepted ? "psychosocial.consent.accept" : "psychosocial.consent.decline", "PsyParticipant", participant.id, { by: a.by });
}

export type ResponseData = { answers?: Answers; filters?: Filters; fields?: Record<string, string> };
const respContext = (orgId: string, pid: string, inst: string) => `${orgId}:psy-resp:${pid}:${inst}`;
const resultContext = (orgId: string, pid: string) => `${orgId}:psy-result:${pid}`;
const notesContext = (orgId: string, pid: string) => `${orgId}:psy-notes:${pid}`;

function maxOption(inst: InstrumentKey) { return inst === "estres" ? 3 : 4; }
function itemCount(inst: InstrumentKey, forma: Forma) { return inst === "intralaboral" ? (forma === "A" ? 123 : 97) : inst === "ficha" ? 0 : 31; }

/** Limpia lo que llega del formulario: solo ítems válidos, opciones dentro de la escala y campos de la ficha conocidos. */
export function cleanResponse(inst: InstrumentKey, forma: Forma, data: ResponseData): ResponseData {
  if (inst === "ficha") {
    const fields: Record<string, string> = {};
    const allowed = new Set(FICHA_FIELDS.flatMap((f) => f.type === "place" ? [`${f.key}.city`, `${f.key}.dept`] : f.type === "years" ? [`${f.key}.less`, `${f.key}.years`] : [f.key]));
    for (const [k, v] of Object.entries(data.fields ?? {})) {
      if (!allowed.has(k) || typeof v !== "string" || !v.trim()) continue;
      const f = FICHA_FIELDS.find((x) => k.startsWith(x.key));
      if (f?.type === "choice" && !f.options!.includes(v)) continue;
      fields[k] = v.trim().slice(0, 200);
    }
    return { fields };
  }
  const answers: Answers = {};
  const max = maxOption(inst), n = itemCount(inst, forma);
  for (const [k, v] of Object.entries(data.answers ?? {})) {
    const item = Number(k), opt = Number(v);
    if (Number.isInteger(item) && item >= 1 && item <= n && Number.isInteger(opt) && opt >= 0 && opt <= max) answers[item] = opt;
  }
  if (inst !== "intralaboral") return { answers };
  const filters: Filters = { servicio: typeof data.filters?.servicio === "boolean" ? data.filters.servicio : null, jefe: forma === "A" && typeof data.filters?.jefe === "boolean" ? data.filters.jefe : null };
  // Con «No» en la pregunta filtro sus ítems no se responden: si llegaron, se descartan
  const required = new Set(intraRequiredItems(forma, filters));
  for (const k of Object.keys(answers)) if (!required.has(Number(k))) delete answers[Number(k)];
  return { answers, filters };
}

/** Lo que falta para enviar un instrumento (el manual pide revisar que todo esté contestado, sin obligar). */
export function missingOf(inst: InstrumentKey, forma: Forma, data: ResponseData): number[] {
  if (inst === "ficha") return [];
  if (inst === "intralaboral") return intraRequiredItems(forma, data.filters ?? {}).filter((n) => data.answers?.[n] == null);
  return Array.from({ length: 31 }, (_, i) => i + 1).filter((n) => data.answers?.[n] == null);
}

export async function readResponse(a: Access, inst: InstrumentKey): Promise<{ data: ResponseData; status: string } | null> {
  const r = await a.ctx.db.psyResponse.findUnique({ where: { participantId_instrument: { participantId: a.participant.id, instrument: inst } } });
  if (!r) return null;
  return { data: open<ResponseData>(r.dataEnc, respContext(a.ctx.orgId, a.participant.id, inst)) ?? {}, status: r.status };
}

/**
 * Guarda el avance o envía un instrumento. Reglas: consentimiento aceptado antes de responder; un envío por instrumento
 * (después ya no se cambia); las preguntas filtro del intralaboral son obligatorias para enviarlo. Se puede enviar con
 * ítems sin responder si la persona así lo decide (`allowMissing`), como dice el manual: en ningún caso se obliga.
 */
export async function saveResponse(a: Access, inst: InstrumentKey, data: ResponseData, opts: { submit: boolean; allowMissing?: boolean }) {
  const { ctx, campaign, participant } = a;
  if (campaign.status !== "open") throw new ValidationError({ status: "La aplicación no está abierta" });
  if (!campaign.instruments.includes(inst)) throw new ValidationError({ instrument: "Este instrumento no hace parte de la aplicación" });
  if (participant.status !== "consented") throw new ValidationError({ consent: participant.status === "pending" ? "Primero debe aceptar el consentimiento informado" : participant.status === "declined" ? "No aceptó participar" : "Ya completó la evaluación" });
  const forma = participant.forma as Forma;
  const clean = cleanResponse(inst, forma, data);
  const prev = await ctx.db.psyResponse.findUnique({ where: { participantId_instrument: { participantId: participant.id, instrument: inst } } });
  if (prev?.status === "submitted") throw new ValidationError({ instrument: "Este cuestionario ya fue enviado" });
  if (opts.submit) {
    if (inst === "intralaboral" && (clean.filters?.servicio == null || (forma === "A" && clean.filters?.jefe == null))) {
      throw new ValidationError({ filters: forma === "A" ? "Responda Sí o No en «En mi trabajo debo brindar servicio a clientes o usuarios» y en «Soy jefe de otras personas en mi trabajo»" : "Responda Sí o No en «En mi trabajo debo brindar servicio a clientes o usuarios»" });
    }
    const missing = missingOf(inst, forma, clean);
    if (missing.length && !opts.allowMissing) throw new ValidationError({ missing: `Faltan ${missing.length} preguntas por responder (${missing.slice(0, 12).join(", ")}${missing.length > 12 ? "…" : ""}). Si prefiere no responderlas, marque «Enviar así»` });
  }
  const answered = clean.fields ? Object.keys(clean.fields).length : Object.keys(clean.answers ?? {}).length;
  const row = {
    dataEnc: seal(clean, respContext(ctx.orgId, participant.id, inst)), answered, source: a.by,
    status: opts.submit ? "submitted" : "draft", submittedAt: opts.submit ? new Date() : null,
  };
  await ctx.db.psyResponse.upsert({
    where: { participantId_instrument: { participantId: participant.id, instrument: inst } },
    create: { organizationId: ctx.orgId, campaignId: campaign.id, participantId: participant.id, instrument: inst, ...row },
    update: row,
  });
  if (opts.submit) await finishIfComplete(a);
}

async function finishIfComplete(a: Access) {
  const { ctx, campaign, participant } = a;
  const subs = await ctx.db.psyResponse.findMany({ where: { participantId: participant.id, status: "submitted" }, select: { instrument: true } });
  const done = new Set(subs.map((s) => s.instrument));
  if (!campaign.instruments.every((i) => done.has(i))) return;
  const result = await computeResult(a);
  await ctx.db.psyParticipant.update({ where: { id: participant.id }, data: { status: "completed", completedAt: new Date(), resultEnc: seal(result, resultContext(ctx.orgId, participant.id)) } });
}

export type PersonResult = {
  forma: Forma; filters: Filters;
  intralaboral: IntraResult | null; extralaboral: ExtraResult | null; estres: StressResult | null; general: Scored;
  scoredAt: string;
};

export async function computeResult(a: Access): Promise<PersonResult> {
  const forma = a.participant.forma as Forma;
  const get = async (i: InstrumentKey) => a.campaign.instruments.includes(i) ? (await readResponse(a, i))?.data ?? null : null;
  const [intra, extra, est] = [await get("intralaboral"), await get("extralaboral"), await get("estres")];
  const intralaboral = intra ? scoreIntralaboral(forma, intra.answers ?? {}, intra.filters ?? {}) : null;
  const extralaboral = extra ? scoreExtralaboral(forma, extra.answers ?? {}) : null;
  const estres = est ? scoreEstres(forma, est.answers ?? {}) : null;
  return { forma, filters: intra?.filters ?? {}, intralaboral, extralaboral, estres, general: scoreGeneral(forma, intralaboral, extralaboral), scoredAt: new Date().toISOString() };
}

// ───────────── Resultados individuales (solo la psicóloga) ─────────────

export async function individualResult(ctx: OrgContext, participantId: string) {
  const a = await psychologistAccess(ctx, participantId);
  await audit(ctx, "psychosocial.individual.view", "PsyParticipant", participantId, { campaign: a.campaign.code });
  const result = open<PersonResult>(a.participant.resultEnc, resultContext(ctx.orgId, participantId));
  const notes = open<{ observations: string; recommendations: string }>(a.participant.notesEnc, notesContext(ctx.orgId, participantId));
  const ficha = a.campaign.instruments.includes("ficha") ? (await readResponse(a, "ficha"))?.data.fields ?? null : null;
  return { ...a, result, notes, ficha };
}

export async function saveNotes(ctx: OrgContext, participantId: string, observations: string, recommendations: string) {
  const a = await psychologistAccess(ctx, participantId);
  await ctx.db.psyParticipant.update({ where: { id: a.participant.id }, data: { notesEnc: seal({ observations: observations.slice(0, 10_000), recommendations: recommendations.slice(0, 10_000) }, notesContext(ctx.orgId, participantId)) } });
  await audit(ctx, "psychosocial.individual.notes", "PsyParticipant", participantId);
}

/** Personas con total intralaboral, extralaboral, general o estrés alto o muy alto (para vigilancia epidemiológica). Solo la psicóloga. */
export async function highRiskPeople(ctx: OrgContext, campaignId: string) {
  const c = await ctx.db.psyCampaign.findUniqueOrThrow({ where: { id: campaignId } });
  if (!isPsychologist(ctx, c)) throw new ValidationError({ access: "Solo la psicóloga responsable" });
  const ps = await ctx.db.psyParticipant.findMany({ where: { campaignId, status: "completed" } });
  const emps = new Map((await ctx.db.employee.findMany({ where: { id: { in: ps.map((p) => p.employeeId) } }, select: { id: true, name: true } })).map((e) => [e.id, e.name]));
  await audit(ctx, "psychosocial.individual.list", "PsyCampaign", campaignId, { kind: "high-risk" });
  return ps.flatMap((p) => {
    const r = open<PersonResult>(p.resultEnc, resultContext(ctx.orgId, p.id));
    if (!r) return [];
    const flags = [
      isHigh(r.intralaboral?.total.level) && `Intralaboral: ${RISK_LABEL[r.intralaboral!.total.level!]}`,
      isHigh(r.extralaboral?.total.level) && `Extralaboral: ${RISK_LABEL[r.extralaboral!.total.level!]}`,
      isHigh(r.estres?.level) && `Estrés: ${STRESS_LABEL[r.estres!.level!]}`,
    ].filter((x): x is string => !!x);
    return flags.length ? [{ participantId: p.id, name: emps.get(p.employeeId) ?? "—", forma: p.forma, flags }] : [];
  });
}

// ───────────── Resultados agregados ─────────────

export type GroupBy = "forma" | "area" | "position";
export type Metric = { key: string; label: string; kind: "dim" | "domain" | "total" | "extra" | "extraTotal" | "general" | "stress" };
export type AggCell = { n: number; mean: number | null; level: string | null; high: number };
export type AggRow = { forma: Forma; group: string; n: number; suppressed: boolean; cells: Record<string, AggCell> };
export type Aggregate = { groupBy: GroupBy; minGroupSize: number; metrics: Metric[]; rows: AggRow[]; completed: number; generatedAt: string };

/** Columnas del mapa de calor: dimensiones y dominios intralaborales, total, extralaboral, total general y estrés. */
export function metricsFor(instruments: string[]): Metric[] {
  const out: Metric[] = [];
  for (const d of INTRA_DOMAINS) {
    for (const k of d.dims) out.push({ key: `dim.${k}`, label: INTRA_DIM_NAME[k], kind: "dim" });
    out.push({ key: `domain.${d.key}`, label: `Dominio: ${d.name}`, kind: "domain" });
  }
  out.push({ key: "total", label: "Total intralaboral", kind: "total" });
  if (instruments.includes("extralaboral")) {
    for (const d of EXTRA_DIMS) out.push({ key: `extra.${d.key}`, label: d.name, kind: "extra" });
    out.push({ key: "extraTotal", label: "Total extralaboral", kind: "extraTotal" });
    out.push({ key: "general", label: "Total general (intra + extralaboral)", kind: "general" });
  }
  if (instruments.includes("estres")) out.push({ key: "stress", label: "Síntomas de estrés", kind: "stress" });
  return out;
}

function pick(r: PersonResult, key: string): number | null {
  if (key === "total") return r.intralaboral?.total.score ?? null;
  if (key === "extraTotal") return r.extralaboral?.total.score ?? null;
  if (key === "general") return r.general.score;
  if (key === "stress") return r.estres?.score ?? null;
  const [kind, k] = key.split(".");
  if (kind === "dim") return r.intralaboral?.dims[k as IntraDimKey]?.score ?? null;
  if (kind === "domain") return r.intralaboral?.domains[k as keyof IntraResult["domains"]]?.score ?? null;
  if (kind === "extra") return r.extralaboral?.dims[k as keyof ExtraResult["dims"]]?.score ?? null;
  return null;
}
function levelFor(forma: Forma, key: string, score: number): string | null {
  const [kind, k] = key.split(".");
  if (key === "total") return riskLevel(score, INTRA_TOTAL_BAREMO[forma]);
  if (key === "extraTotal") return riskLevel(score, EXTRA_TOTAL_BAREMO[forma]);
  if (key === "general") return riskLevel(score, GENERAL_TOTAL_BAREMO[forma]);
  if (key === "stress") return stressLevel(score, STRESS_BAREMO[forma]);
  if (kind === "dim") { const bm = INTRA_DIM_BAREMO[forma][k as IntraDimKey]; return bm ? riskLevel(score, bm) : null; }
  if (kind === "domain") return riskLevel(score, INTRA_DOMAIN_BAREMO[forma][k as keyof typeof INTRA_DOMAIN_BAREMO["A"]]);
  if (kind === "extra") return riskLevel(score, EXTRA_DIM_BAREMO[forma][k as keyof typeof EXTRA_DIM_BAREMO["A"]]);
  return null;
}
const round1 = (x: number) => Math.round(x * 10 + 1e-9) / 10;

/**
 * Agregados por grupo (siempre separados por forma, porque los baremos cambian). Cada celda: personas con dato, puntaje
 * promedio, nivel del promedio en el baremo de la forma y cuántas quedaron en alto o muy alto. Grupos con menos de
 * `min` personas se ocultan; si en una forma queda un solo grupo oculto, también se oculta el siguiente más pequeño
 * (supresión complementaria: si no, se deduciría restando del total).
 */
export function aggregateResults(people: { forma: Forma; area: string | null; position: string | null; result: PersonResult }[], groupBy: GroupBy, min: number, instruments: string[]): Aggregate {
  const metrics = metricsFor(instruments);
  const groups = new Map<string, { forma: Forma; group: string; rs: PersonResult[] }>();
  for (const p of people) {
    const g = groupBy === "forma" ? FORMA_GROUP[p.forma] : (groupBy === "area" ? p.area : p.position) || "Sin dato";
    const k = `${p.forma}|${g}`;
    if (!groups.has(k)) groups.set(k, { forma: p.forma, group: g, rs: [] });
    groups.get(k)!.rs.push(p.result);
  }
  const rows: AggRow[] = [...groups.values()].map(({ forma, group, rs }) => {
    const cells: Record<string, AggCell> = {};
    for (const m of metrics) {
      const vals = rs.map((r) => pick(r, m.key)).filter((v): v is number => v != null);
      const mean = vals.length ? round1(vals.reduce((s, v) => s + v, 0) / vals.length) : null;
      const high = vals.filter((v) => isHigh(levelFor(forma, m.key, v))).length;
      cells[m.key] = { n: vals.length, mean, level: mean == null ? null : levelFor(forma, m.key, mean), high };
    }
    return { forma, group, n: rs.length, suppressed: rs.length < min, cells };
  });
  for (const f of ["A", "B"] as Forma[]) {
    const mine = rows.filter((r) => r.forma === f);
    if (mine.length > 1 && mine.filter((r) => r.suppressed).length === 1) {
      const next = mine.filter((r) => !r.suppressed).sort((x, y) => x.n - y.n)[0];
      if (next) next.suppressed = true;
    }
  }
  for (const r of rows) if (r.suppressed) r.cells = {};
  rows.sort((x, y) => x.forma.localeCompare(y.forma) || x.group.localeCompare(y.group, "es"));
  return { groupBy, minGroupSize: min, metrics, rows, completed: people.length, generatedAt: new Date().toISOString() };
}
export const FORMA_GROUP: Record<Forma, string> = { A: "Jefes, profesionales y técnicos", B: "Auxiliares y operarios" };

async function peopleOf(ctx: ExecContext, campaignId: string) {
  const ps = await ctx.db.psyParticipant.findMany({ where: { campaignId, status: "completed" } });
  return ps.flatMap((p) => {
    const result = open<PersonResult>(p.resultEnc, resultContext(ctx.orgId, p.id));
    return result ? [{ forma: p.forma as Forma, area: p.area, position: p.position, result }] : [];
  });
}

/** Resultados agregados (sst.read). Con la campaña cerrada salen de la foto guardada al cerrar. */
export async function campaignAggregate(ctx: ExecContext, campaignId: string, groupBy: GroupBy): Promise<Aggregate> {
  const c = await ctx.db.psyCampaign.findUniqueOrThrow({ where: { id: campaignId } });
  const saved = (c.aggregate as Record<string, Aggregate> | null)?.[groupBy];
  if (c.status === "closed" && saved) return saved;
  return aggregateResults(await peopleOf(ctx, campaignId), groupBy, c.minGroupSize, c.instruments);
}

const csvCell = (raw: string) => {
  const v = /^\s*[=+\-@]|^[\t\r]/.test(raw) ? `'${raw}` : raw;
  return /[";\r\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v;
};
const levelLabel = (key: string, level: string | null) => !level ? "" : key === "stress" ? STRESS_LABEL[level as StressLevel] : RISK_LABEL[level as RiskLevel];

/** CSV (punto y coma, coma decimal) de los agregados: una fila por grupo y medida. Los grupos ocultos salen sin datos. */
export function aggregateCsv(agg: Aggregate, code: string) {
  const rows = [["Aplicación", "Forma", "Grupo", "Personas", "Medida", "Personas con dato", "Puntaje promedio", "Nivel del promedio", "En riesgo alto o muy alto"]];
  for (const r of agg.rows) {
    if (r.suppressed) { rows.push([code, r.forma, r.group, `menos de ${agg.minGroupSize}`, "Grupo oculto por confidencialidad", "", "", "", ""]); continue; }
    for (const m of agg.metrics) {
      const c = r.cells[m.key];
      if (!c || (m.kind === "dim" && c.n === 0 && c.mean == null && !levelFor(r.forma, m.key, 0))) continue;
      rows.push([code, r.forma, r.group, String(r.n), m.label, String(c.n), c.mean == null ? "" : String(c.mean).replace(".", ","), levelLabel(m.key, c.level), String(c.high)]);
    }
  }
  return rows.map((r) => r.map(csvCell).join(";")).join("\r\n");
}

// ───────────── Cierre, periodicidad e intervención ─────────────

/**
 * Cierra la aplicación: nivel intralaboral de la empresa por forma (Res. 2764/2022 art. 3 parágrafo), próxima aplicación
 * (12 meses si alguna forma quedó en alto o muy alto, si no 24) y foto de los agregados. Quienes no terminaron quedan como están.
 */
export async function closeCampaign(ctx: ExecContext, id: string, interventionStart?: string) {
  const c = await ctx.db.psyCampaign.findUniqueOrThrow({ where: { id } });
  if (c.status !== "open") throw new ValidationError({ status: "Solo se cierra una aplicación abierta" });
  const people = await peopleOf(ctx, id);
  if (!people.length) throw new ValidationError({ status: "Nadie ha completado la evaluación todavía" });
  const companyRisk: Record<string, ReturnType<typeof companyIntraLevel>> = {};
  for (const f of ["A", "B"] as Forma[]) {
    const totals = people.filter((p) => p.forma === f).map((p) => p.result.intralaboral?.total.raw).filter((x): x is number => x != null);
    if (totals.length) companyRisk[f] = companyIntraLevel(f, totals);
  }
  const start = interventionStart ? parseCo(interventionStart) : null;
  const from = start ?? new Date();
  const months = reapplicationMonths(Object.values(companyRisk).map((r) => r.level));
  const next = new Date(from); next.setUTCMonth(next.getUTCMonth() + months);
  const aggregate = Object.fromEntries((["forma", "area", "position"] as GroupBy[]).map((g) => [g, aggregateResults(people, g, c.minGroupSize, c.instruments)]));
  await ctx.db.psyCampaign.update({ where: { id }, data: { status: "closed", closedAt: new Date(), companyRisk, nextDueDate: next, interventionStart: start, aggregate: JSON.parse(JSON.stringify(aggregate)) } });
  await audit(ctx, "psychosocial.campaign.close", "PsyCampaign", id, { months });
  return { companyRisk, nextDueDate: next, months };
}

/** Fecha desde la que cuenta la periodicidad: el inicio de la intervención (art. 3). Recalcula la próxima aplicación. */
export async function setInterventionStart(ctx: ExecContext, id: string, date: string) {
  const c = await ctx.db.psyCampaign.findUniqueOrThrow({ where: { id } });
  const d = parseCo(date);
  if (!d) throw new ValidationError({ date: "Elige la fecha" });
  if (c.status !== "closed") throw new ValidationError({ status: "Primero cierre la aplicación" });
  const months = reapplicationMonths(Object.values((c.companyRisk ?? {}) as Record<string, { level: RiskLevel | null }>).map((r) => r.level));
  const next = new Date(d); next.setUTCMonth(next.getUTCMonth() + months);
  await ctx.db.psyCampaign.update({ where: { id }, data: { interventionStart: d, nextDueDate: next } });
}

/**
 * Borra las respuestas y resultados individuales de una aplicación cerrada (solo la psicóloga, después de entregar los
 * informes a la historia clínica ocupacional). Los agregados guardados al cerrar se conservan.
 */
export async function purgeIndividual(ctx: OrgContext, id: string) {
  const c = await ctx.db.psyCampaign.findUniqueOrThrow({ where: { id } });
  if (!isPsychologist(ctx, c)) throw new ValidationError({ access: "Solo la psicóloga responsable" });
  if (c.status !== "closed") throw new ValidationError({ status: "Primero cierre la aplicación" });
  const r = await ctx.db.psyResponse.deleteMany({ where: { campaignId: id } });
  await ctx.db.psyParticipant.updateMany({ where: { campaignId: id }, data: { resultEnc: null, notesEnc: null } });
  await ctx.db.psyCampaign.update({ where: { id }, data: { purgedAt: new Date() } });
  await audit(ctx, "psychosocial.individual.purge", "PsyCampaign", id, { responses: r.count });
  return r.count;
}

/** Sugerencias de intervención por dominio (texto de Workezt; la Guía Técnica General de la Res. 2764/2022 es la referencia). */
export const DOMAIN_ACTIONS: Record<string, string> = {
  liderazgo: "Formar a los jefes en liderazgo, comunicación y retroalimentación; definir espacios periódicos de seguimiento y apoyo; fortalecer el trabajo en equipo y la convivencia.",
  control: "Aclarar funciones, objetivos y decisiones de cada cargo; plan de capacitación pertinente; informar y consultar los cambios; dar margen de autonomía en ritmo, pausas y orden del trabajo.",
  demandas: "Revisar cargas y tiempos, jornada, turnos y trabajo en días de descanso; pausas activas; condiciones ambientales y ergonómicas; manejo de la atención a usuarios difíciles; desconexión laboral.",
  recompensas: "Revisar pago oportuno y equidad salarial; planes de reconocimiento, desarrollo y carrera; bienestar y estabilidad.",
  extralaboral: "Programas de bienestar: orientación financiera, apoyo familiar, flexibilidad para compromisos personales, apoyo al transporte.",
  stress: "Vigilancia epidemiológica de los síntomas de estrés; talleres de manejo del estrés; remitir casos a la EPS o ARL según criterio de la psicóloga.",
};

export type Suggestion = { forma: Forma; group: string; metricKey: string; label: string; level: string; action: string };

/** Grupos visibles con medidas en riesgo alto o muy alto → acción sugerida. */
export function suggestions(agg: Aggregate): Suggestion[] {
  const out: Suggestion[] = [];
  for (const r of agg.rows) {
    if (r.suppressed) continue;
    for (const m of agg.metrics) {
      const c = r.cells[m.key];
      if (!c?.level || !isHigh(c.level) || m.kind === "general") continue;
      const domain = m.kind === "dim" ? INTRA_DOMAINS.find((d) => d.dims.includes(m.key.slice(4) as IntraDimKey))!.key
        : m.kind === "domain" ? m.key.slice(7) : m.kind === "total" ? "demandas" : m.kind === "stress" ? "stress" : "extralaboral";
      out.push({ forma: r.forma, group: r.group, metricKey: m.key, label: m.label, level: c.level, action: m.kind === "total" ? "Intervención integral en la fuente (controles administrativos, operacionales y cambios organizacionales) en el marco del sistema de vigilancia epidemiológica." : DOMAIN_ACTIONS[domain] });
    }
  }
  return out;
}

/**
 * Lleva las sugerencias al plan de mejora del SG-SST como acciones de mejora (formato «accion»). Una por grupo y medida:
 * si ya existe una con la misma referencia no la repite.
 */
export async function createPlanActions(ctx: ExecContext, campaignId: string, owner: string, dueDate: string, keys?: string[], groupBy: GroupBy = "forma") {
  const c = await ctx.db.psyCampaign.findUniqueOrThrow({ where: { id: campaignId } });
  if (!str(owner)) throw new ValidationError({ owner: "Escribe el responsable" });
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dueDate) || !parseCo(dueDate)) throw new ValidationError({ dueDate: "Elige la fecha límite" });
  const all = suggestions(await campaignAggregate(ctx, campaignId, groupBy));
  const chosen = keys?.length ? all.filter((s) => keys.includes(suggestionKey(s))) : all;
  const existing = new Set((await ctx.db.sstRecord.findMany({ where: { formKey: "accion", status: { not: "void" } }, select: { data: true } })).map((r) => (r.data as Record<string, string>).reference));
  let created = 0;
  for (const s of chosen) {
    const reference = `${c.code} · ${suggestionKey(s)}`.slice(0, 200);
    if (existing.has(reference)) continue;
    await createRecord(ctx, "accion", {
      data: {
        kind: "De mejora", origin: "Otro", reference, date: coDay(),
        description: `Evaluación de riesgo psicosocial ${c.code} (${c.name}): ${s.label} en ${s.level === "muy-alto" ? "riesgo muy alto" : "riesgo alto"} · Forma ${s.forma} · ${s.group}`,
        cause: "", action: s.action, owner: str(owner).slice(0, 160), dueDate, effectiveness: "",
      },
    });
    existing.add(reference);
    created++;
  }
  return created;
}
export const suggestionKey = (s: Pick<Suggestion, "forma" | "group" | "metricKey">) => `Forma ${s.forma} · ${s.group} · ${s.metricKey}`;

/** Avance por estado (sin respuestas) para el equipo SST. */
export async function progress(ctx: ExecContext, campaignId: string) {
  const ps = await ctx.db.psyParticipant.groupBy({ by: ["status"], where: { campaignId }, _count: { _all: true } });
  const by = Object.fromEntries(ps.map((p) => [p.status, p._count._all])) as Record<string, number>;
  const total = Object.values(by).reduce((s, n) => s + n, 0);
  return { total, by, pct: total ? Math.round(((by.completed ?? 0) / total) * 100) : 0 };
}

/** Días desde/hasta una fecha (para la página). */
export const daysUntil = (d: Date, now = new Date()) => Math.ceil((d.getTime() - now.getTime()) / DAY);

/** Usuarios activos que pueden quedar como psicóloga responsable (tienen sst.psychosocial). */
export async function psychologistCandidates(ctx: ExecContext) {
  const ms = await ctx.db.membership.findMany({ where: { status: "ACTIVE" }, include: { user: { select: { name: true } }, role: true }, orderBy: { createdAt: "asc" } });
  return ms.map((m) => ({ id: m.userId, name: m.user.name, eligible: hasPermission(membershipPermissions(m), PSY_PERMISSION) }));
}
