/**
 * Sitio web: formulario público de contacto/cotización conectado al CRM.
 *
 *  - Cada empresa tiene su formulario en /f/<slug> (también incrustable con ?embed=1 en su propio sitio).
 *  - Un envío crea una solicitud (WebLead). Si "convertir automáticamente" está activo, además crea o
 *    reutiliza el cliente (por email), agrega el contacto, abre una oportunidad y avisa al responsable.
 *  - Antiabuso sin servicios externos: campo trampa, marca de tiempo firmada por el servidor (tiempo mínimo de
 *    llenado y vigencia máxima) y límite por huella de IP y por empresa. Lo que pasa del límite no se rechaza:
 *    queda en espera en la bandeja (sin pasar al CRM) para que una persona lo revise.
 *  - Ley 1581: cada solicitud guarda el texto exacto de la autorización, la política enlazada y cuándo se aceptó.
 */
import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { prisma } from "@/lib/core/prisma";
import { tenantDb, json, type TenantDb } from "@/lib/core/db";
import type { ExecContext } from "@/lib/core/context";
import { emitEvent } from "@/lib/core/events";
import { addActivity, notify, usersWithRole } from "@/lib/core/notify";
import { getFieldDefs } from "@/lib/core/custom-fields";
import { consentData, CustomerInput, ValidationError } from "./crm";
import { CLOSED, crmConfig, leadData, lockCustomerKeys, nextAssignee } from "./crm-pipeline";
import { getWorkflow, initialState } from "@/lib/core/workflow";

/** Origen con el que quedan las oportunidades del formulario (coincide con la lista de orígenes del CRM). */
const WEB_SOURCE = "Sitio web";

/* ─────────────────────────────── Configuración ─────────────────────────────── */

export type WebsiteConfig = {
  enabled: boolean;
  title: string;
  intro: string;
  successMessage: string;
  /** Opciones de "¿Qué te interesa?"; vacío = no se pregunta */
  interests: string[];
  /** Número de WhatsApp con indicativo (solo dígitos), p. ej. 573160268619 */
  whatsapp: string;
  /** Teléfono, correo y dirección que se muestran junto al formulario (opcionales) */
  phone: string;
  email: string;
  address: string;
  /** Responsable de las solicitudes (recibe aviso y queda como dueño de la oportunidad) */
  ownerId: string | null;
  /** Crear cliente + contacto + oportunidad al recibir cada solicitud */
  autoConvert: boolean;
  askCompany: boolean;
  askCity: boolean;
  privacyUrl: string;
  /** Versión de la política (opcional, p. ej. "v2 · 2026-03"); si está vacía se usa una huella del texto y la URL */
  privacyVersion: string;
};

export const DEFAULT_CONFIG: WebsiteConfig = {
  enabled: false,
  title: "Contáctanos",
  intro: "Déjanos tus datos y un asesor te contactará en horario hábil.",
  successMessage: "¡Gracias! Recibimos tu solicitud y te contactaremos pronto.",
  interests: [],
  whatsapp: "",
  phone: "",
  email: "",
  address: "",
  ownerId: null,
  // Formularios nuevos: revisión manual. Los que ya existen conservan lo que tenían guardado.
  autoConvert: false,
  askCompany: true,
  askCity: true,
  privacyUrl: "",
  privacyVersion: "",
};

export function websiteConfig(settings: unknown): WebsiteConfig {
  const raw = ((settings ?? {}) as { website?: Partial<WebsiteConfig> }).website ?? {};
  return { ...DEFAULT_CONFIG, ...raw, interests: Array.isArray(raw.interests) ? raw.interests.filter((x) => typeof x === "string") : [] };
}

const digits = (v: string) => v.replace(/\D/g, "");

export async function saveWebsiteConfig(ctx: ExecContext, input: Partial<WebsiteConfig>) {
  const org = await prisma.organization.findUniqueOrThrow({ where: { id: ctx.orgId }, select: { settings: true } });
  const current = websiteConfig(org.settings);
  const next: WebsiteConfig = { ...current, ...input };
  next.title = next.title.trim().slice(0, 120) || DEFAULT_CONFIG.title;
  next.intro = next.intro.trim().slice(0, 600);
  next.successMessage = next.successMessage.trim().slice(0, 300) || DEFAULT_CONFIG.successMessage;
  next.interests = [...new Set(next.interests.map((s) => s.trim()).filter(Boolean))].slice(0, 20).map((s) => s.slice(0, 80));
  next.whatsapp = digits(next.whatsapp).slice(0, 15);
  if (next.whatsapp && next.whatsapp.length < 10) throw new ValidationError({ whatsapp: "WhatsApp con indicativo de país, p. ej. 573160268619" });
  next.phone = next.phone.trim().slice(0, 60);
  next.email = next.email.trim().slice(0, 120);
  if (next.email && !z.email().safeParse(next.email).success) throw new ValidationError({ email: "Correo inválido" });
  next.address = next.address.trim().slice(0, 200);
  next.privacyUrl = next.privacyUrl.trim();
  if (next.privacyUrl && !/^https:\/\/\S+$/i.test(next.privacyUrl)) throw new ValidationError({ privacyUrl: "La política de datos debe ser una URL https://" });
  // Ley 1581: no se publica un formulario que recoge datos personales sin su política de tratamiento
  if (next.enabled && !next.privacyUrl) throw new ValidationError({ privacyUrl: "Para activar el formulario, pon el enlace de tu política de tratamiento de datos (Ley 1581)" });
  next.privacyVersion = (next.privacyVersion ?? "").trim().slice(0, 60);
  if (next.ownerId) {
    const m = await ctx.db.membership.findFirst({ where: { userId: next.ownerId, status: "ACTIVE" } });
    if (!m) throw new ValidationError({ ownerId: "El responsable debe ser un usuario activo de la empresa" });
  }
  const settings = { ...((org.settings ?? {}) as object), website: next };
  await prisma.organization.update({ where: { id: ctx.orgId }, data: { settings: json(settings) } });
  return next;
}

/* ─────────────────────────────── Envío público ─────────────────────────────── */

const LeadInput = z.object({
  name: z.string().trim().min(2, "Escribe tu nombre").max(120),
  company: z.string().trim().max(160).default(""),
  email: z.email("Correo inválido").trim().max(160),
  phone: z.string().trim().max(40).default(""),
  city: z.string().trim().max(80).default(""),
  interest: z.string().trim().max(80).default(""),
  message: z.string().trim().max(3000).default(""),
  consent: z.literal(true, { error: "Debes aceptar el tratamiento de datos" }),
});

/** Organización pública por slug, solo si está activa y con el formulario y la app encendidos. */
export async function publicForm(slug: string) {
  const org = await prisma.organization.findUnique({
    where: { slug },
    // Solo cuentan las apps encendidas: al desactivar "Sitio web" el registro queda con enabled=false
    select: { id: true, slug: true, name: true, status: true, branding: true, settings: true, modules: { where: { moduleKey: { in: ["website", "crm"] }, enabled: true }, select: { moduleKey: true } } },
  });
  if (!org || org.status !== "ACTIVE" || !org.modules.some((m) => m.moduleKey === "website")) return null;
  const config = websiteConfig(org.settings);
  if (!config.enabled) return null;
  const b = (org.branding ?? {}) as { displayName?: string; logoUrl?: string; primaryColor?: string };
  return { orgId: org.id, slug: org.slug, name: b.displayName || org.name, logoUrl: b.logoUrl, color: b.primaryColor, config, hasCrm: org.modules.some((m) => m.moduleKey === "crm") };
}

export const ipHashOf = (ip: string, orgId: string) => createHash("sha256").update(`${orgId}:${ip}:${process.env.AUTH_SECRET ?? ""}`).digest("hex").slice(0, 32);

/**
 * Límites: hasta `perIp10min` por IP y `perOrgHour` por empresa pasan normal; de ahí hasta `hold*` quedan en espera
 * (en la bandeja, sin pasar al CRM ni disparar automatizaciones); más allá se descartan en silencio.
 */
export const RATE = { perIp10min: 3, perOrgHour: 60, holdPerIp10min: 20, holdPerOrgHour: 300, minSeconds: 3, maxAgeHours: 24 };

/** Texto exacto de la autorización de datos que ve el visitante (se guarda con cada solicitud). */
export const consentText = (orgName: string) =>
  `Autorizo a ${orgName} a tratar mis datos personales para atender esta solicitud, de acuerdo con la Ley 1581 de 2012 y su política de tratamiento de datos.`;

const policyVersion = (c: WebsiteConfig, text: string) => c.privacyVersion || createHash("sha256").update(`${text}\n${c.privacyUrl}`).digest("hex").slice(0, 12);

/* Marca de tiempo del formulario firmada por el servidor: el visitante no puede adelantarla ni inventarla. */
function tokenSecret() {
  const s = process.env.AUTH_SECRET ?? "";
  if (s.length < 32) throw new Error("AUTH_SECRET no está configurado: no se puede firmar el formulario público");
  return s;
}
const tokenSig = (orgId: string, ts: string) => createHmac("sha256", tokenSecret()).update(`web-form:${orgId}:${ts}`).digest("base64url");

/** Token que va oculto en el formulario: «momento.firma». */
export const formToken = (orgId: string, now = Date.now()) => `${now}.${tokenSig(orgId, String(now))}`;

/** ok | forged (firma inválida o de otra empresa) | fast (llenado instantáneo) | expired (página abierta demasiado tiempo). */
export function checkFormToken(orgId: string, token: string, now = Date.now()): "ok" | "forged" | "fast" | "expired" {
  const [ts, sig] = (token ?? "").split(".");
  if (!ts || !sig || !/^\d{10,16}$/.test(ts)) return "forged";
  const want = Buffer.from(tokenSig(orgId, ts)), got = Buffer.from(sig);
  if (want.length !== got.length || !timingSafeEqual(want, got)) return "forged";
  const age = now - Number(ts);
  if (age < RATE.minSeconds * 1000) return "fast";
  if (age > RATE.maxAgeHours * 3600_000) return "expired";
  return "ok";
}

export type SubmitMeta = { ip: string; userAgent: string; source: string; utm: Record<string, string>; token: string; honeypot: string; now?: number };

/**
 * Recibe un envío del formulario público. Devuelve { ok } o lanza ValidationError con mensajes para el visitante.
 * Los envíos de robots (campo trampa, marca de tiempo falsa o llenado instantáneo) se aceptan en silencio sin guardar nada.
 * Si el formulario pasa su límite de envíos, la solicitud igual se guarda, pero en espera: no pasa sola al CRM.
 */
export async function submitLead(slug: string, raw: unknown, meta: SubmitMeta): Promise<{ ok: true; leadId: string | null; held?: boolean }> {
  const form = await publicForm(slug);
  if (!form) throw new ValidationError({ form: "Este formulario no está disponible" });
  const now = meta.now ?? Date.now();
  // Robots: no se les dice nada para no enseñarles la regla
  const token = checkFormToken(form.orgId, meta.token, now);
  if (meta.honeypot || token === "forged" || token === "fast") return { ok: true, leadId: null };
  if (token === "expired") throw new ValidationError({ form: "Esta página lleva mucho tiempo abierta. Recárgala y envía tus datos de nuevo." });

  const parsed = LeadInput.safeParse(raw);
  if (!parsed.success) throw new ValidationError(Object.fromEntries(parsed.error.issues.map((i) => [i.path.join(".") || "form", i.message])));
  const d = parsed.data;
  if (form.config.interests.length && d.interest && !form.config.interests.includes(d.interest)) d.interest = "";

  const db = tenantDb(form.orgId);
  const ipHash = ipHashOf(meta.ip, form.orgId);
  const text = consentText(form.name);
  // Contar y guardar con la empresa bloqueada: una ráfaga simultánea no se cuela por debajo del límite
  const saved = await db.$transaction(async (t) => {
    const tx = t as unknown as TenantDb;
    await (t as unknown as RawTx).$queryRaw`SELECT pg_advisory_xact_lock(hashtext(${`web-lead:${form.orgId}`}))::text`;
    const [byIp, byOrg] = await Promise.all([
      tx.webLead.count({ where: { ipHash, createdAt: { gte: new Date(now - 10 * 60_000) } } }),
      tx.webLead.count({ where: { createdAt: { gte: new Date(now - 60 * 60_000) } } }),
    ]);
    if (byIp >= RATE.holdPerIp10min || byOrg >= RATE.holdPerOrgHour) return null;
    const held = byIp >= RATE.perIp10min || byOrg >= RATE.perOrgHour;
    const lead = await tx.webLead.create({
      data: {
        organizationId: form.orgId, ...d, consent: true, ipHash, userAgent: meta.userAgent.slice(0, 300), createdAt: new Date(now),
        source: meta.source.slice(0, 500), utm: json(meta.utm), held,
        consentText: text, consentPolicyUrl: form.config.privacyUrl, consentPolicyVersion: policyVersion(form.config, text), consentAt: new Date(now),
      },
    });
    // Un solo aviso por tanda en espera (no uno por envío)
    const firstHeld = held && (await tx.webLead.count({ where: { held: true, createdAt: { gte: new Date(now - 60 * 60_000) } } })) === 1;
    return { lead, held, firstHeld };
  });
  if (!saved) return { ok: true, leadId: null, held: true };
  const { lead } = saved;
  const ctx: ExecContext = { orgId: form.orgId, db, actorId: null };
  if (saved.held) {
    if (saved.firstHeld) {
      await notify(ctx, await recipients(ctx, form.config.ownerId), {
        title: "Solicitudes web en espera", body: "Llegaron muchas solicitudes seguidas. Quedaron en la bandeja sin pasar al CRM: revísalas.", link: "/website?status=NEW",
      });
    }
    return { ok: true, leadId: lead.id, held: true };
  }
  await emitEvent(ctx, "WebLeadReceived", "web_lead", lead.id, { name: lead.name, email: lead.email, interest: lead.interest });

  // Sin la app CRM encendida no se crean clientes ni oportunidades: la solicitud queda en la bandeja
  if (form.config.autoConvert && form.hasCrm) {
    // Si el paso al CRM falla, la solicitud queda guardada como nueva y el visitante igual recibe su confirmación:
    // el problema es interno y se le avisa al responsable.
    try {
      await convertLead(ctx, lead.id, form.config.ownerId);
    } catch (e) {
      console.error("[ORKEST] No se pudo pasar la solicitud web al CRM:", e);
      await notify(ctx, await recipients(ctx, form.config.ownerId), {
        title: `Solicitud web sin pasar al CRM: ${lead.company || lead.name}`,
        body: `Revísala en la bandeja. Motivo: ${e instanceof Error ? e.message : "error interno"}`.slice(0, 280), link: "/website",
      });
    }
  } else {
    await notify(ctx, await recipients(ctx, form.config.ownerId), {
      title: `Nueva solicitud web: ${lead.company || lead.name}`, body: lead.interest || lead.message.slice(0, 140), link: "/website",
    });
  }
  return { ok: true, leadId: lead.id };
}

type RawTx = { $queryRaw: (q: TemplateStringsArray, ...v: unknown[]) => Promise<unknown> };

/** Avisos: al responsable si sigue activo en la empresa; si no, a los propietarios. */
async function recipients(ctx: ExecContext, ownerId: string | null) {
  if (ownerId && (await ctx.db.membership.findFirst({ where: { userId: ownerId, status: "ACTIVE" }, select: { id: true } }))) return [ownerId];
  return usersWithRole(ctx, "OWNER");
}

/* ─────────────────────────────── Convertir y descartar ─────────────────────────────── */

/** Días en los que un nuevo envío del mismo correo y el mismo interés se suma a la oportunidad abierta en vez de abrir otra. */
export const REPEAT_DAYS = 30;

/**
 * Pasa una solicitud al CRM siguiendo la configuración del CRM:
 *  - Con prospectos (useLeads): abre un prospecto con los datos del visitante (enlazado al cliente si su correo ya
 *    existe); el cliente se crea al convertir el prospecto.
 *  - Sin prospectos: reutiliza o crea el cliente, agrega el contacto y abre la oportunidad.
 * El responsable es el del formulario; si no hay, el siguiente en turno de la asignación automática.
 * Todo (reserva de la solicitud, cliente, contacto, oportunidad, actividades) va en una sola transacción:
 * si algo falla no queda nada a medias y un reintento no duplica.
 */
export async function convertLead(ctx: ExecContext, leadId: string, ownerId?: string | null) {
  const lead = await ctx.db.webLead.findUniqueOrThrow({ where: { id: leadId } });
  if (lead.status === "CONVERTED") throw new Error("Esta solicitud ya se pasó al CRM");
  const [cfg, wf, org] = await Promise.all([
    crmConfig(ctx), getWorkflow(ctx.db, "opportunity"),
    prisma.organization.findUnique({ where: { id: ctx.orgId }, select: { settings: true } }),
  ]);
  const active = async (u: string | null | undefined) => !!u && !!(await ctx.db.membership.findFirst({ where: { userId: u, status: "ACTIVE" }, select: { id: true } }));
  const formOwner = ownerId ?? websiteConfig(org?.settings).ownerId;
  // Un responsable que ya no está activo en la empresa no recibe avisos ni oportunidades
  const owner = (await active(formOwner)) ? formOwner! : (await nextAssignee(ctx)) ?? ((await active(ctx.actorId)) ? ctx.actorId : null);
  const email = lead.email.toLowerCase();
  const consent = { dataConsent: lead.consent, dataConsentAt: lead.consentAt ?? lead.createdAt, dataConsentChannel: "WEB" };
  const campaign = ((lead.utm ?? {}) as Record<string, string>).utm_campaign ?? "";

  const r = await ctx.db.$transaction(async (t) => {
    const tx = t as unknown as TenantDb;
    const txCtx: ExecContext = { ...ctx, db: tx };
    const claimed = await tx.webLead.updateMany({ where: { id: lead.id, status: { not: "CONVERTED" } }, data: { status: "CONVERTED", held: false, handledById: ctx.actorId, handledAt: new Date() } });
    if (claimed.count === 0) throw new Error("Esta solicitud ya se pasó al CRM");
    // Dos solicitudes del mismo correo a la vez no crean dos clientes
    await lockCustomerKeys(tx, ctx.orgId, { email });
    let customer =
      (await tx.customer.findFirst({ where: { email: { equals: email, mode: "insensitive" } } })) ??
      (await tx.contact.findFirst({ where: { email: { equals: email, mode: "insensitive" }, customerId: { not: null } }, include: { customer: true } }))?.customer ??
      null;
    let missing: string[] = [];
    let isNew = false;
    if (!customer && !cfg.useLeads) {
      // Una empresa de 1 letra (p. ej. "X") no es un nombre válido en el CRM: el cliente queda a nombre de la persona
      const asCompany = lead.company.trim().length >= 2;
      const created = await createCustomerFromWeb(txCtx, { name: asCompany ? lead.company : lead.name, email: asCompany ? "" : email, phone: lead.phone, city: lead.city, ownerId: owner ?? "", source: WEB_SOURCE }, consent);
      customer = created.customer; missing = created.missing; isNew = true;
    }
    if (customer && !cfg.useLeads && !(await tx.contact.findFirst({ where: { customerId: customer.id, email: { equals: email, mode: "insensitive" } } }))) {
      await tx.contact.create({ data: { organizationId: ctx.orgId, customerId: customer.id, name: lead.name, email, phone: lead.phone || null, ...consentData(consent) } });
    }
    // La misma persona pidiendo lo mismo otra vez (p. ej. envió dos veces) no abre otra oportunidad: se suma a la abierta
    const previous = await tx.webLead.findFirst({
      where: {
        id: { not: lead.id }, status: "CONVERTED", opportunityId: { not: null }, interest: lead.interest,
        email: { equals: email, mode: "insensitive" }, createdAt: { gte: new Date(lead.createdAt.getTime() - REPEAT_DAYS * 86_400_000) },
      },
      orderBy: { createdAt: "desc" },
    });
    const openOpp = previous?.opportunityId
      ? await tx.opportunity.findFirst({ where: { id: previous.opportunityId, status: { notIn: CLOSED }, ...(customer ? { OR: [{ customerId: customer.id }, { customerId: null }] } : {}) } })
      : null;
    const repeated = !!openOpp;
    const kind = cfg.useLeads ? "LEAD" : "OPPORTUNITY";
    const opp = openOpp ?? await tx.opportunity.create({ data: {
      organizationId: ctx.orgId, kind, status: initialState(wf, "new"), ownerId: owner, customerId: customer?.id ?? null, convertedAt: kind === "OPPORTUNITY" ? new Date() : null,
      ...leadData({
        title: `Web · ${lead.interest || "Solicitud de contacto"} · ${lead.company || lead.name}`.slice(0, 160),
        contactName: lead.name, companyName: lead.company, email, phone: lead.phone, city: lead.city, source: WEB_SOURCE,
        description: lead.message, productInterest: lead.interest, campaign, ...consent,
      }),
    } });
    const detail = [
      `${repeated ? "Nueva solicitud de la misma persona" : "Solicitud"} desde el sitio web${lead.source ? ` (${lead.source})` : ""}.`,
      `${lead.name} · ${lead.email}${lead.phone ? ` · ${lead.phone}` : ""}${lead.city ? ` · ${lead.city}` : ""}`,
      lead.interest && `Interés: ${lead.interest}`,
      lead.message && `Mensaje: ${lead.message}`,
      lead.consent && `Autorizó el tratamiento de datos el ${(lead.consentAt ?? lead.createdAt).toLocaleString("es-CO", { timeZone: "America/Bogota" })}.`,
    ].filter(Boolean).join("\n");
    await addActivity(txCtx, "opportunity", opp.id, detail, "NOTE");
    if (isNew && customer) {
      await addActivity(txCtx, "customer", customer.id, missing.length
        ? `Cliente creado desde el formulario del sitio web. Completa: ${missing.join(", ")}.`
        : "Cliente creado desde el formulario del sitio web.");
    }
    await tx.webLead.update({ where: { id: lead.id }, data: { customerId: customer?.id ?? null, opportunityId: opp.id } });
    return { customer, opp, isNew, repeated };
  });

  // Eventos y avisos, ya guardado todo
  const { customer, opp, isNew, repeated } = r;
  if (isNew && customer) await emitEvent(ctx, "CustomerCreated", "customer", customer.id, { name: customer.name, source: "website" });
  if (!repeated) await emitEvent(ctx, "LeadCreated", "opportunity", opp.id, { title: opp.title, amount: Number(opp.amount), kind: opp.kind, source: "website" });
  const who = customer?.name ?? (lead.company || lead.name);
  await notify(ctx, await recipients(ctx, owner), {
    title: `${repeated ? "Nueva solicitud web en una oportunidad abierta" : opp.kind === "LEAD" ? "Nuevo prospecto desde la web" : "Nueva oportunidad desde la web"}: ${who}`,
    body: lead.interest || lead.message.slice(0, 140) || lead.email, link: customer && opp.kind !== "LEAD" ? `/crm/customers/${customer.id}` : `/crm/opportunities/${opp.id}`,
  });
  return { customerId: customer?.id ?? null, opportunityId: opp.id, newCustomer: isNew, repeated, kind: opp.kind };
}

/**
 * Cliente creado por un visitante: valida los datos básicos igual que el CRM, pero los campos personalizados
 * obligatorios quedan vacíos (el visitante no los conoce) y se listan para que el comercial los complete.
 */
async function createCustomerFromWeb(ctx: ExecContext, raw: Record<string, string>, consent: { dataConsent: boolean; dataConsentAt: Date; dataConsentChannel: string }) {
  const parsed = CustomerInput.safeParse(raw);
  if (!parsed.success) throw new ValidationError(Object.fromEntries(parsed.error.issues.map((i) => [i.path.join(".") || "form", i.message])));
  const defs = await getFieldDefs(ctx.db, "customer");
  const missing = defs.filter((d) => d.required).map((d) => d.label);
  const customer = await ctx.db.customer.create({ data: { ...parsed.data, ...consentData(consent), customFields: {}, organizationId: ctx.orgId } });
  return { customer, missing };
}

export async function discardLead(ctx: ExecContext, leadId: string) {
  const lead = await ctx.db.webLead.findUniqueOrThrow({ where: { id: leadId } });
  if (lead.status === "CONVERTED") throw new Error("Una solicitud ya convertida no se descarta; gestiona la oportunidad en el CRM");
  await ctx.db.webLead.update({ where: { id: leadId }, data: { status: "DISCARDED", handledById: ctx.actorId, handledAt: new Date() } });
}

export async function reopenLead(ctx: ExecContext, leadId: string) {
  // Solo se reabre lo descartado: reabrir una ya convertida permitiría pasarla dos veces al CRM
  const r = await ctx.db.webLead.updateMany({ where: { id: leadId, status: "DISCARDED" }, data: { status: "NEW", handledById: null, handledAt: null } });
  if (r.count === 0) throw new Error("Solo se puede reabrir una solicitud descartada");
}

/** Enlace de WhatsApp con mensaje inicial. */
export const whatsappLink = (number: string, text: string) => `https://wa.me/${digits(number)}?text=${encodeURIComponent(text)}`;
