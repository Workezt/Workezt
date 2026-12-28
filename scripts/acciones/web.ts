import { type Kit, load } from "./kit";
import { formToken, websiteConfig } from "@/lib/apps/website";
import { prisma } from "@/lib/core/prisma";

export async function run(k: Kit) {
  const W = await load("app/(app)/website/actions.ts"), P = await load("app/f/[slug]/actions.ts");
  const db = k.db, slug = k.org.slug;
  const cfg = async () => websiteConfig((await prisma.organization.findUniqueOrThrow({ where: { id: k.org.id } })).settings);
  const token = () => formToken(k.org.id, Date.now() - 10_000);
  const send = { name: "Laura Web", company: "Web Nueva", email: "laura@web.local", phone: "3007778899", city: "Medellín", interest: "Estantería", message: "Quiero precio", consent: true, website: "", src: "inicio", utm_source: "google", utm_campaign: "lanza" };
  const post = (x: object = {}, o: object = {}) => k.act("anonimo", P.sendLead, { ...send, t: token(), ...x }, { open: true, args: [slug], ...o });

  await post({}, { fails: /no está disponible/ });
  const web = { enabled: true, autoConvert: false, askCompany: true, askCity: true, title: "Escríbenos", intro: "Hola", successMessage: "Gracias", interests: "Estantería\nServicio", whatsapp: "573001112233", phone: "601", email: "web@ejemplo.local", address: "Cl 1", ownerId: k.users.ventas.id, privacyUrl: "https://ejemplo.co/datos", privacyVersion: "v1" };
  await k.act("ventas", W.saveWebsite, web);
  const c = await cfg();
  k.check("saveWebsite", c.enabled && c.interests.length === 2 && c.ownerId === k.users.ventas.id && c.privacyVersion === "v1", JSON.stringify(c).slice(0, 200));
  await k.act("ventas", W.saveWebsite, { ...web, privacyUrl: "" }, { fails: /política/ });
  await k.act("ventas", W.saveWebsite, { ...web, privacyUrl: "http://x.co" }, { fails: /https/ });
  await k.act("ventas", W.saveWebsite, { ...web, whatsapp: "300" }, { fails: /WhatsApp/ });
  await k.act("ventas", W.saveWebsite, { ...web, ownerId: k.users.ajeno.id }, { fails: /usuario activo/ });
  await k.act("lector", W.saveWebsite, web, { fails: /[Pp]ermiso/ });
  const other = ((await prisma.organization.findUniqueOrThrow({ where: { id: k.org.id } })).settings ?? {}) as object;
  k.check("saveWebsite", Object.keys(other).length >= 1, "se perdieron otros ajustes de la empresa");

  // Formulario público
  await post({ consent: false }, { fails: /autoriz|datos/i });
  await post({ email: "malo" }, { fails: /[Cc]orreo/ });
  await post({ t: formToken(k.org.id, Date.now() - 25 * 36e5) }, { fails: /mucho tiempo abierta/ });
  const leads = () => db.webLead.findMany({ orderBy: { createdAt: "asc" } });
  await post({ website: "http://spam" });
  k.check("sendLead", (await leads()).length === 0, "la trampa para robots guardó la solicitud");
  await post();
  await post({ name: "Otro Curioso", email: "otro@web.local", company: "", interest: "Servicio" });
  const [l1, l2] = await leads();
  k.check("sendLead", (await leads()).length === 2 && l1.consent && !!l1.consentAt && l1.consentPolicyUrl === web.privacyUrl && l1.status === "NEW" && (l1.utm as { utm_campaign?: string }).utm_campaign === "lanza" && l1.organizationId === k.org.id, "solicitud");
  await k.act("anonimo", P.sendLead, { ...send, t: token() }, { open: true, args: [`${slug}-no-existe`], fails: /no está disponible/ });

  // Bandeja
  await k.act("ajeno", W.convertLeadAction, { id: l1.id }, { fails: /encontr/i });
  await k.act("ventas", W.convertLeadAction, { id: l1.id });
  const l1b = await db.webLead.findUniqueOrThrow({ where: { id: l1.id } });
  const opp = await db.opportunity.findUniqueOrThrow({ where: { id: l1b.opportunityId ?? "" } });
  k.check("convertLeadAction", l1b.status === "CONVERTED" && opp.ownerId === k.users.ventas.id && opp.campaign === "lanza" && opp.dataConsent && opp.productInterest === "Estantería", "paso al CRM");
  await k.act("ventas", W.convertLeadAction, { id: l1.id }, { fails: /ya se pasó/ });
  await k.act("ventas", W.discardLeadAction, { id: l1.id }, { fails: /no se descarta/ });
  await k.act("ventas", W.reopenLeadAction, { id: l2.id }, { fails: /Solo se puede reabrir/ });
  await k.act("ventas", W.discardLeadAction, { id: l2.id });
  k.check("discardLeadAction", (await db.webLead.findUniqueOrThrow({ where: { id: l2.id } })).status === "DISCARDED", "descartar");
  await k.act("ajeno", W.reopenLeadAction, { id: l2.id }, { fails: /reabrir|encontr/i });
  await k.act("ventas", W.reopenLeadAction, { id: l2.id });
  k.check("reopenLeadAction", (await db.webLead.findUniqueOrThrow({ where: { id: l2.id } })).status === "NEW", "reabrir");

  // Paso automático al CRM; la misma persona con el mismo interés no abre otra oportunidad
  await k.act("ventas", W.saveWebsite, { ...web, autoConvert: true });
  const n = await db.opportunity.count();
  await post();
  k.check("sendLead", (await db.opportunity.count()) === n && (await db.webLead.count({ where: { opportunityId: opp.id } })) === 2, `automático y repetido: ${await db.opportunity.count()} oportunidades (había ${n})`);
}
