"use server";

import { randomBytes } from "node:crypto";
import { redirect } from "next/navigation";
import { hashPassword } from "@/lib/core/auth";
import { prisma } from "@/lib/core/prisma";
import { tenantDb } from "@/lib/core/db";
import { getSessionUser } from "@/lib/core/context";
import { writeSession } from "@/lib/core/auth";
import { purgeNewOrganization } from "@/lib/core/purge-org";
import { applyTemplate, ensureBaseRoles } from "@/lib/templates/apply";
import { nitDv, saveProfile } from "@/lib/apps/tax/fiscal";
import { COMPANY_SIZES, DEPARTMENTS, GOALS, OPERATIONS, type CompanyProfile } from "@/lib/onboarding/profile";
import { getTemplate } from "@/lib/templates/industries";
import { safeAction } from "@/lib/ui/action";
import type { ActionResult } from "@/components/action-form";

const s = (f: FormData, k: string) => String(f.get(k) ?? "").trim();
const slugify = (v: string) => v.toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40);

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

type ClientGrant = { id: string; newHash: string; prevHash: string | null };

/**
 * Deshace lo que una creación fallida hizo con la cuenta del cliente: quita su acceso a esa empresa y
 * - si ya no tiene ninguna empresa y nunca puso su propia contraseña, borra la cuenta (nadie la puede usar);
 * - si sigue en otras empresas y esta creación le había cambiado la contraseña temporal, devuelve la
 *   anterior, la que otra creación ya le entregó.
 * Bloquea la fila del usuario para no chocar con otra creación simultánea.
 */
async function releaseClientAccount(grant: ClientGrant, orgId: string) {
  await prisma.$transaction(async (tx) => {
    const [u] = await tx.$queryRaw<{ passwordHash: string; mustChangePassword: boolean }[]>`SELECT "passwordHash", "mustChangePassword" FROM "User" WHERE "id" = ${grant.id} FOR UPDATE`;
    if (!u) return;
    await tx.membership.deleteMany({ where: { userId: grant.id, organizationId: orgId } });
    if (u.mustChangePassword && (await tx.membership.count({ where: { userId: grant.id } })) === 0) {
      await tx.user.delete({ where: { id: grant.id } });
    } else if (grant.prevHash && u.passwordHash === grant.newHash) {
      await tx.user.update({ where: { id: grant.id }, data: { passwordHash: grant.prevHash } });
    }
  }).catch((err) => console.error("[onboarding] no se pudo liberar la cuenta del cliente", grant.id, err));
}

/** Lee y valida el asistente completo antes de crear nada, para no dejar empresas a medias. */
function readForm(form: FormData) {
  const errors: Record<string, string> = {};
  const name = s(form, "name");
  if (name.length < 2) errors.name = "Escribe el nombre de la empresa";
  const size = s(form, "size");
  if (!COMPANY_SIZES.some((x) => x.key === size)) errors.size = "Elige el tamaño del equipo";
  const description = s(form, "description").slice(0, 400);
  if (description.length < 10) errors.description = "Cuéntanos en una frase a qué se dedica tu empresa";
  const year = Number(s(form, "foundedYear"));
  const foundedYear = Number.isInteger(year) && year >= 1800 && year <= new Date().getFullYear() ? year : undefined;

  const email = s(form, "email");
  if (!EMAIL.test(email)) errors.email = "Escribe un correo válido para la empresa";
  const phone = s(form, "phone");
  if (phone.replace(/\D/g, "").length < 7) errors.phone = "Escribe un teléfono válido";
  const address = s(form, "address");
  if (!address) errors.address = "Escribe la dirección";
  const department = s(form, "department");
  if (!(DEPARTMENTS as readonly string[]).includes(department)) errors.department = "Elige el departamento";
  const cityName = s(form, "cityName");
  if (!cityName) errors.cityName = "Escribe el municipio";
  const cityCode = s(form, "cityCode");
  if (cityCode && !/^\d{5}$/.test(cityCode)) errors.cityCode = "El código DANE del municipio tiene 5 dígitos";
  let website = s(form, "website");
  if (website.length > 200) errors.website = "El sitio web es demasiado largo (máximo 200 caracteres)";
  if (website && !/^https?:\/\//i.test(website)) website = `https://${website}`;
  if (website && !errors.website) {
    try {
      const url = new URL(website);
      if (!/^https?:$/.test(url.protocol) || !url.hostname.includes(".")) throw new Error();
      website = url.toString().replace(/\/$/, "");
    } catch { errors.website = "Escribe un sitio web válido, por ejemplo miempresa.com"; }
  }

  const personType = s(form, "personType") === "NATURAL" ? "NATURAL" : "JURIDICA";
  const idType = personType === "JURIDICA" ? "31" : s(form, "idType");
  if (!["13", "22", "41", "48", "31"].includes(idType)) errors.idType = "Elige el tipo de documento";
  const idNumber = idType === "31" || idType === "13" ? s(form, "idNumber").replace(/\D/g, "") : s(form, "idNumber");
  if (idNumber.length < 5) errors.idNumber = personType === "JURIDICA" ? "Escribe el NIT" : "Escribe el número de documento";
  const legalName = s(form, "legalName");
  if (!legalName) errors.legalName = personType === "JURIDICA" ? "Escribe la razón social" : "Escribe tu nombre completo";
  const vatRegime = s(form, "vatRegime");
  if (!["RESPONSABLE_IVA", "NO_RESPONSABLE_IVA", "SIMPLE"].includes(vatRegime)) errors.vatRegime = "Elige el régimen de IVA";
  const ciiu = s(form, "ciiu");
  if (ciiu && !/^\d{4}$/.test(ciiu)) errors.ciiu = "El código CIIU tiene 4 dígitos";
  let responsibilities = form.getAll("responsibilities").map(String);
  if (vatRegime === "SIMPLE" && !responsibilities.includes("O-47")) responsibilities.push("O-47");
  if (responsibilities.some((r) => r !== "R-99-PN")) responsibilities = responsibilities.filter((r) => r !== "R-99-PN");

  const tpl = getTemplate(s(form, "template"));
  if (!tpl || tpl.status !== "available") errors.template = "Elige el tipo de negocio";
  const operations = form.getAll("operations").map(String).filter((k) => OPERATIONS.some((o) => o.key === k));
  const goals = form.getAll("goals").map(String).filter((k) => GOALS.some((g) => g.key === k));
  if (!goals.length) errors.goals = "Elige al menos un objetivo";

  return {
    errors, name, tpl, color: s(form, "color") || "#6f35b5", vatPeriod: s(form, "vatPeriod") === "CUATRIMESTRAL" ? "CUATRIMESTRAL" : "BIMESTRAL",
    fiscal: { personType, idType, idNumber, legalName, vatRegime, responsibilities, ciiu, address, cityName, cityCode, department, phone, email },
    company: { tradeName: name, size, foundedYear, description, website: website || undefined, email, phone, city: cityName, department, operations, goals } satisfies CompanyProfile,
  };
}

/** Paso 1 del onboarding: crea la organización con su perfil y datos del RUT, aplica la plantilla y deja al usuario como propietario. */
export async function createOrganization(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const session = await getSessionUser();
    if (!session) redirect("/login");
    const d = readForm(form);
    const messages = Object.values(d.errors);
    if (messages.length || !d.tpl) return { error: messages.length === 1 ? messages[0] : "Revisa estos datos", errors: messages.length > 1 ? d.errors : undefined };
    const { fiscal, company, tpl } = d;
    // El administrador de Workezt crea empresas para clientes: el propietario es el cliente, nunca él
    const forClient = session.user.isPlatformAdmin;
    const ownerEmail = s(form, "ownerEmail").toLowerCase();
    const ownerName = s(form, "ownerName");
    if (forClient) {
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(ownerEmail)) return { error: "Escribe el correo del administrador de la empresa" };
      if (!ownerName) return { error: "Escribe el nombre del administrador de la empresa" };
      const existing = await prisma.user.findUnique({ where: { email: ownerEmail }, select: { isPlatformAdmin: true } });
      if (existing?.isPlatformAdmin) return { error: "Ese correo es de un administrador de Workezt: escribe el del cliente" };
    }
    const taxId = fiscal.idType === "31" ? `${fiscal.idNumber}-${nitDv(fiscal.idNumber)}` : fiscal.idNumber;

    let slug = slugify(d.name) || "empresa";
    if (await prisma.organization.findUnique({ where: { slug } })) slug = `${slug}-${Date.now().toString(36).slice(-4)}`;
    const org = await prisma.organization.create({ data: {
      // Nace en CREATING: nadie entra ni los procesos automáticos escriben en ella hasta que quede completa
      slug, name: d.name, legalName: fiscal.legalName, taxId, status: "CREATING", onboardingStep: 2,
      branding: { displayName: d.name, primaryColor: d.color },
      settings: { company },
    } });
    let tempPassword: string | null = null;
    let clientGrant: ClientGrant | null = null;
    try {
      const ctx = { orgId: org.id, db: tenantDb(org.id), actorId: session.user.id };
      await ensureBaseRoles(ctx);
      // Las apps de la plantilla más las que piden sus respuestas de «Cómo trabajas»
      await applyTemplate(ctx, tpl.key, OPERATIONS.filter((o) => company.operations.includes(o.key)).flatMap((o) => [...o.modules]));
      await saveProfile(ctx, "org", org.id, {
        ...fiscal, tradeName: d.name, einvoiceEmail: fiscal.email, incomeDeclarant: true, invoiceObligated: true,
      });
      await ctx.db.fiscalProfile.update({
        where: { organizationId_partnerType_partnerId: { organizationId: org.id, partnerType: "org", partnerId: org.id } },
        data: { vatPeriod: d.vatPeriod },
      });
      const owner = await ctx.db.role.findFirstOrThrow({ where: { key: "OWNER" } });
      let ownerId = session.user.id;
      if (forClient) {
        // La cuenta del cliente se toma bloqueada, en la misma transacción que su acceso. Si nunca puso su
        // propia contraseña, se le genera una temporal nueva para entregársela: nadie queda con una clave
        // que no conoce. Si dos creaciones crean el mismo correo a la vez, la perdedora reintenta y la adopta.
        const pw = randomBytes(12).toString("base64url");
        const newHash = await hashPassword(pw);
        const claim = () => prisma.$transaction(async (tx) => {
          const [found] = await tx.$queryRaw<{ id: string; passwordHash: string; mustChangePassword: boolean }[]>`SELECT "id", "passwordHash", "mustChangePassword" FROM "User" WHERE "email" = ${ownerEmail} FOR UPDATE`;
          let grant: ClientGrant | null = null;
          let id = found?.id;
          if (!found) {
            id = (await tx.user.create({ data: { email: ownerEmail, name: ownerName, passwordHash: newHash, mustChangePassword: true }, select: { id: true } })).id;
            grant = { id, newHash, prevHash: null };
          } else if (found.mustChangePassword) {
            await tx.user.update({ where: { id: found.id }, data: { passwordHash: newHash } });
            grant = { id: found.id, newHash, prevHash: found.passwordHash };
          }
          await tx.membership.create({ data: { organizationId: org.id, userId: id!, roleId: owner.id, title: "Propietario" } });
          return { id: id!, grant };
        });
        const made = await claim().catch((e) => {
          if ((e as { code?: string }).code === "P2002") return claim();
          throw e;
        });
        // Solo después de confirmada la transacción: si se revirtió, nada cambió en la cuenta
        ownerId = made.id;
        if (made.grant) { clientGrant = made.grant; tempPassword = pw; }
      } else {
        await ctx.db.membership.create({ data: { organizationId: org.id, userId: ownerId, roleId: owner.id, title: "Propietario" } });
      }
      if (await prisma.plan.findUnique({ where: { key: "growth" } })) await prisma.subscription.create({ data: { organizationId: org.id, planKey: "growth", status: "TRIAL" } });
      // Solo pasa a ACTIVE si sigue en creación: si OR-K la suspendió mientras tanto, se respeta
      const activated = await prisma.organization.updateMany({ where: { id: org.id, status: "CREATING" }, data: { status: "ACTIVE" } });
      if (!activated.count) throw new Error("OR-K suspendió esta empresa mientras se creaba, así que no quedó creada. Comunícate con soporte.");
      if (forClient) await prisma.platformAuditLog.create({ data: { actorId: session.user.id, action: "org.created", targetOrg: org.id, details: { name: d.name, owner: ownerEmail, ownerId } } })
        .catch((err) => console.error("[onboarding] no se registró la auditoría", org.id, err));
    } catch (e) {
      console.error("[onboarding] falló la creación de la empresa, se deshace", org.id, e);
      // Se deshace todo: la empresa y la cuenta del cliente que se acababa de crear (nadie vio su contraseña)
      const purged = await purgeNewOrganization(org.id);
      if (clientGrant) await releaseClientAccount(clientGrant, org.id);
      if (!purged) {
        // Si no se pudo borrar, queda suspendida y marcada: el panel no deja reactivarla
        await prisma.organization.update({ where: { id: org.id }, data: { status: "SUSPENDED", slug: `${org.slug}-fallida-${Date.now().toString(36)}`, settings: { company, onboardingFailed: true } } })
          .catch((err) => console.error("[onboarding] no se pudo suspender la empresa incompleta", org.id, err));
      }
      throw e;
    }

    if (!forClient) {
      await writeSession({ sub: session.user.id, org: org.id });
      redirect("/");
    }
    return { ok: tempPassword
      ? `Empresa «${d.name}» creada. Entrégale a ${ownerEmail} esta contraseña temporal (se le pedirá cambiarla): ${tempPassword}`
      : `Empresa «${d.name}» creada. ${ownerEmail} ya tenía cuenta: entra con su contraseña de siempre y elige la empresa.` };
  });
}
