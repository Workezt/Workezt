"use server";

import { randomBytes } from "node:crypto";
import { generateApiKey } from "@/lib/core/api-auth";
import { hashPassword } from "@/lib/core/auth";
import { seatUsage } from "@/lib/core/seats";
import { platformApiScopes } from "./api-scopes";
import type { ActionResult } from "@/components/action-form";
import { termLabels, type Terms } from "./terms";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { prisma } from "@/lib/core/prisma";
import { requirePlatformAdmin } from "@/lib/core/context";

const s = (f: FormData, k: string) => String(f.get(k) ?? "").trim();

/** Acciones de OR-K sobre organizaciones: estado y plan. Quedan en la auditoría de plataforma. */
export async function platformOrgAction(form: FormData) {
  const admin = await requirePlatformAdmin();
  const orgId = s(form, "orgId");
  const op = s(form, "op");
  if (!orgId) throw new Error("Selecciona una organización");
  const outcome = await prisma.$transaction(async (tx) => {
    let details: Record<string, string>;
    switch (op) {
      case "status": {
        const status = s(form, "status");
        if (!["ACTIVE", "SUSPENDED"].includes(status)) throw new Error("Estado inválido");
        // Bloquea la fila: la decisión y el cambio ven el mismo estado aunque la creación lo esté tocando
        await tx.$queryRaw`SELECT "id" FROM "Organization" WHERE "id" = ${orgId} FOR UPDATE`;
        const current = await tx.organization.findUnique({ where: { id: orgId }, select: { status: true, settings: true } });
        // Una empresa que se está creando, o cuya creación falló o se abandonó, no tiene todo lo necesario: no se activa a mano
        if (status === "ACTIVE" && (current?.status === "CREATING" || (current?.settings as { onboardingFailed?: boolean } | null)?.onboardingFailed)) return "incompleta" as const;
        // Suspender una creación en curso o abandonada la marca como fallida: ya no se podrá reactivar
        const failed = current?.status === "CREATING" ? { settings: { ...(current.settings as object), onboardingFailed: true } } : {};
        await tx.organization.update({ where: { id: orgId }, data: { status, ...failed } });
        details = { status };
        break;
      }
      case "plan": {
        const planKey = s(form, "planKey");
        const plan = await tx.plan.findUnique({ where: { key: planKey }, select: { active: true } });
        if (!plan?.active) throw new Error("El plan seleccionado no está disponible");
        const current = await tx.subscription.findUnique({
          where: { organizationId: orgId },
          select: { planKey: true },
        });
        if (current?.planKey === planKey) return;
        await tx.subscription.upsert({
          where: { organizationId: orgId },
          create: { organizationId: orgId, planKey, status: "ACTIVE" },
          update: { planKey },
        });
        details = { planKey, previousPlanKey: current?.planKey ?? "" };
        break;
      }
      case "flag": {
        const flagKey = s(form, "flagKey");
        if (!(await tx.featureFlag.findUnique({ where: { key: flagKey }, select: { key: true } }))) throw new Error("Función desconocida");
        const value = s(form, "enabled");
        if (value !== "0" && value !== "1") throw new Error("Estado de función inválido");
        const enabled = value === "1";
        await tx.organizationFeatureFlag.upsert({
          where: { organizationId_flagKey: { organizationId: orgId, flagKey } },
          create: { organizationId: orgId, flagKey, enabled },
          update: { enabled },
        });
        details = { flagKey, enabled: value };
        break;
      }
      default:
        throw new Error("Acción inválida");
    }
    await tx.platformAuditLog.create({ data: { actorId: admin.id, action: `org.${op}`, targetOrg: orgId, details } });
  });
  if (outcome === "incompleta") redirect(`/platform?org=${encodeURIComponent(orgId)}&aviso=incompleta`);
  revalidatePath("/platform");
}

export async function savePlatformTerms(_previous: ActionResult, form: FormData): Promise<ActionResult> {
  const admin = await requirePlatformAdmin();
  const orgId = s(form, "orgId");
  if (!orgId) return { error: "Selecciona una organización." };
  const terms: Terms = {};
  for (const key of Object.keys(termLabels) as (keyof Terms)[]) {
    const value = s(form, key);
    if (!value) continue;
    const amount = Number(value);
    if (!/^\d+$/.test(value) || !Number.isSafeInteger(amount) || amount > 2_147_483_647) {
      return { error: `${termLabels[key]} debe ser un número entero entre 0 y 2.147.483.647.` };
    }
    terms[key] = amount;
  }

  const saved = await prisma.$transaction(async (tx) => {
    const updated = await tx.$executeRaw`
      UPDATE "Organization"
      SET "settings" = jsonb_set(
        CASE WHEN jsonb_typeof("settings") = 'object' THEN "settings" ELSE '{}'::jsonb END,
        '{platformTerms}',
        ${JSON.stringify(terms)}::jsonb
      ), "updatedAt" = now()
      WHERE "id" = ${orgId}
    `;
    if (!updated) return false;
    await tx.platformAuditLog.create({
      data: { actorId: admin.id, action: "org.terms", targetOrg: orgId, details: terms },
    });
    return true;
  });
  if (!saved) return { error: "La organización ya no está disponible." };
  revalidatePath("/platform");
  return { ok: "Condiciones guardadas." };
}

export async function createPlatformApiKey(_previous: ActionResult, form: FormData): Promise<ActionResult> {
  const admin = await requirePlatformAdmin();
  const orgId = s(form, "orgId");
  const name = s(form, "name");
  const scopes = [...new Set(form.getAll("scopes").map(String))];
  if (!name || name.length > 100) return { error: "Escribe un nombre de hasta 100 caracteres." };
  if (!scopes.length) return { error: "Selecciona al menos un permiso." };
  const days = [30, 90, 365].includes(Number(s(form, "days"))) ? Number(s(form, "days")) : 365;
  const expiresAt = new Date(Date.now() + days * 864e5);

  const result = await prisma.$transaction(async (tx) => {
    const org = await tx.organization.findUnique({
      where: { id: orgId },
      select: { status: true, modules: { where: { enabled: true }, select: { moduleKey: true } } },
    });
    if (!org || org.status !== "ACTIVE") return { error: "La organización debe estar activa para generar claves." };
    const allowed = platformApiScopes(new Set(org.modules.map((module) => module.moduleKey)));
    if (scopes.some((scope) => !allowed.has(scope))) return { error: "Algún permiso ya no está disponible para esta organización." };
    const { prefix, token, hash } = generateApiKey();
    await tx.apiKey.create({
      data: { organizationId: orgId, name, prefix, keyHash: hash, scopes, createdById: admin.id, expiresAt },
    });
    await tx.platformAuditLog.create({
      data: { actorId: admin.id, action: "org.api_key_created", targetOrg: orgId, details: { prefix, name, scopes, expiresAt } },
    });
    return { ok: `Copia esta clave ahora. Solo se muestra una vez: ${token}` };
  });
  revalidatePath("/platform");
  return result;
}

export async function revokePlatformApiKey(form: FormData) {
  const admin = await requirePlatformAdmin();
  const orgId = s(form, "orgId");
  const id = s(form, "id");
  await prisma.$transaction(async (tx) => {
    const key = await tx.apiKey.findFirst({
      where: { id, organizationId: orgId, revokedAt: null },
      select: { prefix: true, name: true },
    });
    if (!key) return;
    const result = await tx.apiKey.updateMany({
      where: { id, organizationId: orgId, revokedAt: null },
      data: { revokedAt: new Date() },
    });
    if (result.count) {
      await tx.platformAuditLog.create({
        data: { actorId: admin.id, action: "org.api_key_revoked", targetOrg: orgId, details: key },
      });
    }
  });
  revalidatePath("/platform");
}

/** Asigna un administrador (rol Propietario) a una empresa. Un mismo correo puede administrar varias empresas. */
export async function addPlatformOrgAdmin(_previous: ActionResult, form: FormData): Promise<ActionResult> {
  const admin = await requirePlatformAdmin();
  const orgId = s(form, "orgId");
  const email = s(form, "email").toLowerCase();
  const name = s(form, "name");
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return { error: "Ingresa un correo electrónico válido." };
  const role = await prisma.role.findFirst({ where: { organizationId: orgId, key: { in: ["OWNER", "ADMIN"] } }, orderBy: { key: "desc" } });
  if (!role) return { error: "La empresa no tiene un rol de administrador configurado." };
  let tempPassword: string | null = null;
  const result = await prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT "id" FROM "Organization" WHERE "id" = ${orgId} FOR UPDATE`;
    let user = await tx.user.findUnique({ where: { email } });
    const occupies = user && (await tx.membership.findFirst({ where: { organizationId: orgId, userId: user.id, status: { not: "DISABLED" } } }));
    const seats = await seatUsage(orgId, tx);
    if (!occupies && seats.full) return { error: `Cupo de usuarios completo (${seats.used} de ${seats.limit}). Amplíalo en Condiciones o desactiva a alguien.` };
    if (!user) {
      tempPassword = randomBytes(12).toString("base64url");
      user = await tx.user.create({
        data: { email, name: name || email.split("@")[0], passwordHash: await hashPassword(tempPassword), mustChangePassword: true },
      });
    }
    const existing = await tx.membership.findUnique({ where: { organizationId_userId: { organizationId: orgId, userId: user.id } } });
    if (existing?.status === "ACTIVE" && existing.roleId === role.id) return { error: "Este correo ya administra esta empresa." };
    await tx.membership.upsert({
      where: { organizationId_userId: { organizationId: orgId, userId: user.id } },
      create: { organizationId: orgId, userId: user.id, roleId: role.id, title: "Administrador" },
      update: { roleId: role.id, status: "ACTIVE" },
    });
    await tx.platformAuditLog.create({ data: { actorId: admin.id, action: "org.admin_added", targetOrg: orgId, details: { email } } });
    return null;
  });
  if (result) return result;
  revalidatePath("/platform");
  return { ok: tempPassword ? `Administrador creado. Contraseña temporal (se pedirá cambiarla): ${tempPassword}` : "Empresa asignada al administrador." };
}

/** Quita a una persona de una empresa (no borra su cuenta ni sus otras empresas). */
export async function removePlatformOrgAdmin(form: FormData) {
  const admin = await requirePlatformAdmin();
  const orgId = s(form, "orgId");
  const id = s(form, "id");
  // Bloquea la empresa mientras decide: dos retiros simultáneos no pueden dejarla sin propietario
  const result = await prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT "id" FROM "Organization" WHERE "id" = ${orgId} FOR UPDATE`;
    const membership = await tx.membership.findFirst({ where: { id, organizationId: orgId }, include: { user: { select: { email: true } }, role: { select: { key: true } } } });
    if (!membership || membership.status === "DISABLED") return "gone" as const;
    // Una empresa nunca se queda sin propietario: nadie podría administrarla
    if (membership.role.key === "OWNER" && membership.status === "ACTIVE") {
      const owners = await tx.membership.count({ where: { organizationId: orgId, status: "ACTIVE", role: { key: "OWNER" } } });
      if (owners <= 1) return "last-owner" as const;
    }
    await tx.membership.update({ where: { id: membership.id }, data: { status: "DISABLED" } });
    await tx.platformAuditLog.create({ data: { actorId: admin.id, action: "org.admin_removed", targetOrg: orgId, details: { email: membership.user.email } } });
    return "removed" as const;
  });
  if (result === "gone") redirect(`/platform?org=${encodeURIComponent(orgId)}&seccion=administradores&aviso=acceso-inexistente`);
  if (result === "last-owner") redirect(`/platform?org=${encodeURIComponent(orgId)}&seccion=administradores&aviso=ultimo-propietario`);
  revalidatePath("/platform");
}
