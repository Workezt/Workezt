"use server";

import { revalidatePath } from "next/cache";
import { randomBytes } from "node:crypto";
import { prisma } from "@/lib/core/prisma";
import { actionContext } from "@/lib/core/context";
import { hashPassword } from "@/lib/core/auth";
import { withSeat } from "@/lib/core/seats";
import { hasPermission, canGrantPermissions, isRestrictionKey, membershipPermissions } from "@/lib/core/permissions";
import { buildCatalog, buildPersonalCatalog, permissionsFromForm, personalPermissionsFromForm } from "@/lib/core/permission-catalog";
import { Prisma } from "@/lib/generated/prisma/client";
import { BASE_ROLES } from "@/lib/templates/industries";
import { audit } from "@/lib/core/notify";
import { generateApiKey } from "@/lib/core/api-auth";
import { attemptDelivery, matchesEvent, newWebhookSecret } from "@/lib/core/webhooks";
import { EVENTS } from "@/lib/core/event-catalog";
import { CURRENCIES, TIMEZONES } from "@/lib/core/org-options";
import { getModule, missingDependencies } from "@/lib/modules/registry";
import { enableModules, ensureModuleBases } from "@/lib/templates/apply";
import { safeAction } from "@/lib/ui/action";
import { nitDv } from "@/lib/apps/tax/nit";
import { splitNit } from "@/lib/apps/tax/fiscal";
import { MODULE_LABEL } from "@/lib/launcher";
import { passwordResetScope, setGroupAccess } from "@/lib/core/group-access";
import type { ActionResult } from "@/components/action-form";

const s = (f: FormData, k: string) => String(f.get(k) ?? "").trim();

export async function saveCompany(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await actionContext("org.settings.manage");
    if (!s(form, "name")) return { error: "Escribe el nombre de la empresa" };
    if (s(form, "name").length > 120 || s(form, "legalName").length > 200) return { error: "El nombre o la razón social es demasiado largo" };
    const current = await prisma.organization.findUniqueOrThrow({ where: { id: ctx.orgId }, select: { timezone: true, taxId: true, legalName: true } });
    // NIT: solo números y, opcional, el dígito de verificación (900.123.456-7 → 900123456-7). Se valida solo si cambió.
    let taxId = s(form, "taxId").replace(/[.\s]/g, "") || null;
    if (taxId && taxId !== current.taxId) {
      const nit = taxId.match(/^(\d{5,15})(?:-(\d))?$/);
      if (!nit) return { error: "El NIT debe tener solo números y, si quieres, el dígito de verificación. Ej.: 900123456-7" };
      if (nit[2] && nitDv(nit[1]) !== nit[2]) return { error: `El dígito de verificación no corresponde: para el NIT ${nit[1]} es ${nitDv(nit[1])}` };
      taxId = nit[2] ? `${nit[1]}-${nit[2]}` : nit[1];
    }
    const currency = s(form, "currency") || ctx.org.currency, timezone = s(form, "timezone") || current.timezone;
    if (currency !== ctx.org.currency && !CURRENCIES.includes(currency)) return { error: "Elige una moneda de la lista" };
    if (timezone !== current.timezone && !TIMEZONES.some(([key]) => key === timezone)) return { error: "Elige una zona horaria de la lista" };
    const settings: Record<string, unknown> = { ...ctx.org.settings };
    // Cada bloque llega solo si la empresa usa esa app: lo que no se mostró no se borra
    if (form.has("staleOpportunityDays")) {
      const limits = { staleOpportunityDays: Number(s(form, "staleOpportunityDays") || 14), approvalPendingDays: Number(s(form, "approvalPendingDays") || 2), repeatedNcThreshold: Number(s(form, "repeatedNcThreshold") || 3) };
      if (Object.values(limits).some((n) => !Number.isInteger(n) || n < 1 || n > 3650)) return { error: "Los umbrales de Radar deben ser números enteros desde 1" };
      settings.radar = { ...limits, repeatedNcWindowDays: 90 };
    }
    if (form.has("hrSettings")) settings.hr = { ...(settings.hr as object | undefined), saturdayWorkday: form.get("saturdayWorkday") === "on" };
    const legalName = s(form, "legalName") || null;
    // La razón social y el NIT también son los del RUT de la empresa (Impuestos): se mantienen iguales en los dos lados
    const rut: Prisma.FiscalProfileUpdateManyMutationInput = {};
    if (legalName && legalName !== current.legalName) rut.legalName = legalName;
    if (taxId && taxId !== current.taxId) {
      const nit = splitNit(taxId);
      Object.assign(rut, { idType: "31", idNumber: nit.number, dv: nit.dv || nitDv(nit.number) });
    }
    await prisma.$transaction(async (tx) => {
      await tx.organization.update({
        where: { id: ctx.orgId },
        data: { name: s(form, "name"), legalName, taxId, currency, timezone, settings: settings as Prisma.InputJsonValue },
      });
      if (Object.keys(rut).length) await tx.fiscalProfile.updateMany({ where: { organizationId: ctx.orgId, partnerType: "org", partnerId: ctx.orgId }, data: rut });
    });
    if (Object.keys(rut).length) revalidatePath("/tax", "layout");
    await audit(ctx, "OrganizationUpdated", "organization", ctx.orgId, {});
    revalidatePath("/", "layout");
    return { ok: "Configuración guardada" };
  });
}

export async function inviteUser(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await actionContext("org.users.manage");
    const email = s(form, "email").toLowerCase();
    const role = await ctx.db.role.findUnique({ where: { id: s(form, "roleId") } });
    if (!email || !role) return { error: "Email y rol son obligatorios" };
    if (role.key === "OWNER" && ctx.role.key !== "OWNER") return { error: "Solo un propietario puede asignar el rol Propietario" };
    if (!canGrantPermissions(ctx.permissions, role.permissions)) return { error: "No puedes asignar un rol con más acceso que el tuyo" };
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return { error: "Ingresa un correo electrónico válido" };
    const known = await prisma.user.findUnique({ where: { email } });
    if (known && (await ctx.db.membership.findFirst({ where: { userId: known.id } }))) return { error: "El usuario ya pertenece a esta organización" };
    const tempPassword = known ? null : randomBytes(18).toString("base64url");
    const passwordHash = tempPassword && (await hashPassword(tempPassword));
    const user = await withSeat(ctx.orgId, async (tx) => {
      const u = known ?? await tx.user.create({ data: { email, name: s(form, "name") || email.split("@")[0], passwordHash: passwordHash!, mustChangePassword: true } });
      await tx.membership.create({ data: { organizationId: ctx.orgId, userId: u.id, roleId: role.id, title: s(form, "title") || null } });
      return u;
    }, known?.id);
    await audit(ctx, "UserInvited", "user", user.id, { email, role: role.key });
    revalidatePath("/settings/users");
    return { ok: tempPassword ? `Usuario creado. Contraseña temporal: ${tempPassword}` : "Usuario existente agregado a la organización" };
  });
}

export async function updateMembership(form: FormData) {
  const ctx = await actionContext("org.users.manage");
  const m = await ctx.db.membership.findUniqueOrThrow({ where: { id: s(form, "id") }, include: { role: true } });
  if (m.userId === ctx.user.id) throw new Error("No puedes modificar tu propio acceso");
  if (m.role.key === "OWNER" && ctx.role.key !== "OWNER") throw new Error("Solo un propietario puede modificar a otro propietario");
  if (!canGrantPermissions(ctx.permissions, m.role.permissions) || !canGrantPermissions(ctx.permissions, membershipPermissions(m))) throw new Error("No puedes modificar un usuario con más acceso que el tuyo");
  const roleId = s(form, "roleId");
  const status = s(form, "status");
  if (status && !["ACTIVE", "DISABLED"].includes(status)) throw new Error("Estado de acceso inválido");
  if (roleId) {
    const target = await ctx.db.role.findUniqueOrThrow({ where: { id: roleId } });
    if (target.key === "OWNER" && ctx.role.key !== "OWNER") throw new Error("Solo un propietario puede asignar el rol Propietario");
    if (!canGrantPermissions(ctx.permissions, target.permissions)) throw new Error("No puedes asignar un rol con más acceso que el tuyo");
  }
  const save = (db: Prisma.TransactionClient) => db.membership.update({
    where: {
      id: m.id,
      organizationId: ctx.orgId,
      status: m.status,
      roleId: m.roleId,
      role: { permissions: { equals: m.role.permissions } },
      permissionsOverride: { equals: m.permissionsOverride ?? Prisma.DbNull },
    },
    data: { ...(roleId && roleId !== m.roleId ? { roleId, permissionsOverride: Prisma.DbNull } : {}), ...(status ? { status } : {}) },
  });
  // Reactivar a alguien vuelve a ocupar un cupo
  if (status === "ACTIVE" && m.status === "DISABLED") await withSeat(ctx.orgId, save, m.userId);
  else await save(prisma);
  await audit(ctx, "MembershipUpdated", "membership", m.id, { roleId, status });
  revalidatePath("/settings/users");
}

export async function saveMemberPermissions(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await actionContext("org.users.manage");
    if (!ctx.can("org.roles.manage")) return { error: "Necesitas permiso para gestionar roles y permisos" };
    const member = await ctx.db.membership.findUniqueOrThrow({ where: { id: s(form, "id") }, include: { role: true } });
    if (member.userId === ctx.user.id || member.role.isSystem || member.role.key === "OWNER") return { error: "Este acceso no se puede personalizar" };
    if (member.roleId !== s(form, "roleId")) return { error: "El perfil base cambió. Recarga la pantalla antes de guardar." };
    const current = membershipPermissions(member);
    if (!canGrantPermissions(ctx.permissions, current) || !canGrantPermissions(ctx.permissions, member.role.permissions)) {
      return { error: "No puedes modificar este nivel de acceso" };
    }

    const reset = s(form, "mode") === "inherit";
    let permissions = membershipPermissions({ ...member, permissionsOverride: null });
    if (!reset) {
      const customs = await ctx.db.customEntity.findMany({ select: { key: true, labelPlural: true, active: true } });
      const catalog = buildPersonalCatalog(ctx.modules, customs.filter(({ active }) => active));
      permissions = personalPermissionsFromForm(form, catalog, current, customs.map(({ key }) => key));
    }
    if (!canGrantPermissions(ctx.permissions, permissions)) return { error: "No puedes otorgar permisos que no tienes ni quitar tus restricciones de acceso" };

    await ctx.db.$transaction([
      ctx.db.membership.update({
        where: {
          id: member.id,
          roleId: member.roleId,
          role: { permissions: { equals: member.role.permissions } },
          permissionsOverride: { equals: member.permissionsOverride ?? Prisma.DbNull },
        },
        data: { permissionsOverride: reset ? Prisma.DbNull : permissions },
      }),
      ctx.db.auditLog.create({ data: {
        organizationId: ctx.orgId,
        actorId: ctx.actorId,
        action: reset ? "MemberPermissionsRestored" : "MemberPermissionsSaved",
        entityType: "membership",
        entityId: member.id,
        changes: { before: current, after: permissions },
      } }),
    ]);
    revalidatePath("/settings/users");
    return { ok: reset ? "Permisos del perfil base restaurados" : "Permisos personales guardados" };
  });
}

export async function updateMembershipResult(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    await updateMembership(form);
    return { ok: "Acceso actualizado" };
  });
}

export async function saveRole(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await actionContext("org.roles.manage");
    const id = s(form, "id");
    const existing = id ? await ctx.db.role.findUniqueOrThrow({ where: { id } }) : null;
    if (existing?.isSystem) return { error: "El rol Propietario no se puede modificar" };
    if (existing && !canGrantPermissions(ctx.permissions, existing.permissions)) return { error: "No puedes modificar un rol con más acceso que el tuyo" };
    const customs = await ctx.db.customEntity.findMany({ where: { active: true }, select: { key: true, labelPlural: true } });
    const catalog = buildCatalog(ctx.modules, customs);
    const permissions = permissionsFromForm(form, catalog, existing?.permissions ?? []);
    // Nadie puede otorgar permisos que no tiene (anti-escalamiento). Las restricciones solo quitan poder.
    if (!canGrantPermissions(ctx.permissions, permissions)) return { error: "No puedes otorgar permisos que no tienes ni quitar tus restricciones de acceso" };
    const name = s(form, "name").slice(0, 80), description = s(form, "description").slice(0, 300) || null;
    // Quien edita su propio rol no puede quitarse el acceso a esta pantalla (lo haría otro administrador)
    if (existing && existing.id === ctx.role.id && !hasPermission(permissions, "org.roles.manage")) {
      const mine = await ctx.db.membership.findFirst({ where: { userId: ctx.user.id }, select: { permissionsOverride: true } });
      if (mine && mine.permissionsOverride === null) return { error: "No puedes quitarle a tu propio rol el permiso de gestionar roles: perderías el acceso a esta pantalla. Pide a otro administrador que lo haga." };
    }
    if (existing) {
      await ctx.db.role.update({ where: { id: existing.id }, data: { name: name || existing.name, description, permissions } });
    } else {
      const key = (s(form, "key") || name).toUpperCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^A-Z0-9]+/g, "_").replace(/^_|_$/g, "");
      if (!key || !name) return { error: "El nombre es obligatorio" };
      if (await ctx.db.role.findFirst({ where: { key } })) return { error: `Ya existe un rol con la clave ${key}` };
      await ctx.db.role.create({ data: { organizationId: ctx.orgId, key, name, description, permissions } });
    }
    await audit(ctx, "RoleSaved", "role", id || null, { permissions });
    revalidatePath("/settings/roles");
    return { ok: "Rol guardado" };
  });
}

export async function deleteRole(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await actionContext("org.roles.manage");
    const role = await ctx.db.role.findUniqueOrThrow({ where: { id: s(form, "id") }, include: { _count: { select: { memberships: true } } } });
    if (role.isSystem || BASE_ROLES.some((b) => b.key === role.key)) return { error: "Los roles base no se eliminan; puedes ajustar sus permisos" };
    if (!canGrantPermissions(ctx.permissions, role.permissions)) return { error: "No puedes eliminar un rol con más acceso que el tuyo" };
    if (role._count.memberships) return { error: "Reasigna primero a los usuarios de este rol" };
    const [workflows, automations] = await Promise.all([ctx.db.workflow.findMany({ include: { transitions: true } }), ctx.db.automation.findMany()]);
    const uses = (value: unknown) => JSON.stringify(value ?? null).includes(`"role":${JSON.stringify(role.key)}`);
    const usedBy = [...workflows.filter((w) => w.transitions.some((t) => uses(t.approval) || uses(t.actions))), ...automations.filter((a) => uses(a.actions))].map((x) => x.name);
    if (usedBy.length) return { error: `Lo usan: ${usedBy.slice(0, 3).join(", ")}. Cambia el rol allí primero.` };
    await ctx.db.role.delete({ where: { id: role.id } });
    await audit(ctx, "RoleDeleted", "role", role.id, { key: role.key });
    revalidatePath("/settings/roles");
  });
}

/**
 * Apps que el plan de la empresa no incluye. No bloquea si la empresa no tiene suscripción, si el plan no lista apps
 * o las incluye todas («*»), ni las apps que la empresa ya tuvo activas alguna vez (las de su plantilla al crearse o
 * las que activó el equipo de Workezt): apagarlas y volverlas a prender no les quita lo que ya usaban.
 */
async function outsidePlan(orgId: string, keys: string[]) {
  const sub = await prisma.subscription.findUnique({ where: { organizationId: orgId }, select: { plan: { select: { name: true, modules: true } } } });
  const allowed = sub?.plan.modules ?? [];
  if (!allowed.length || allowed.includes("*")) return null;
  const had = new Set((await prisma.organizationModule.findMany({ where: { organizationId: orgId, moduleKey: { in: keys } }, select: { moduleKey: true } })).map((m) => m.moduleKey));
  const missing = keys.filter((k) => !allowed.includes(k) && !had.has(k));
  return missing.length ? { plan: sub!.plan.name, missing } : null;
}

export async function toggleModule(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await actionContext("org.modules.manage");
    const key = s(form, "key");
    const mod = getModule(key);
    if (!mod || mod.status !== "available") return { error: "Esta aplicación no está disponible." };
    const wasOn = ctx.modules.has(key);
    if (wasOn) {
      const dependents = [...ctx.modules].filter((k) => getModule(k)?.dependsOn?.includes(key)).map((k) => MODULE_LABEL[k] ?? getModule(k)?.name ?? k);
      if (dependents.length) return { error: `${MODULE_LABEL[key] ?? mod.name} no se puede desactivar porque la usan: ${dependents.join(", ")}. Desactiva esas apps primero.` };
      await ctx.db.organizationModule.updateMany({ where: { moduleKey: key }, data: { enabled: false } });
    } else {
      const keys = [key, ...missingDependencies(key, ctx.modules)];
      const blocked = ctx.user.isPlatformAdmin ? null : await outsidePlan(ctx.orgId, keys);
      if (blocked) {
        const names = blocked.missing.map((k) => MODULE_LABEL[k] ?? getModule(k)?.name ?? k);
        return { error: blocked.missing[0] === key
          ? `${names[0]} no está incluida en tu plan ${blocked.plan}. Escríbenos para cambiar de plan.`
          : `${MODULE_LABEL[key] ?? mod.name} necesita ${names.join(", ")}, que no ${names.length === 1 ? "está incluida" : "están incluidas"} en tu plan ${blocked.plan}. Escríbenos para cambiar de plan.` };
      }
      await ensureModuleBases(ctx, await enableModules(ctx, keys));
    }
    await audit(ctx, wasOn ? "ModuleDisabled" : "ModuleEnabled", "module", key);
    revalidatePath("/", "layout");
  });
}

export async function createWebhook(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await actionContext("integrations.manage");
    if (!ctx.user.isPlatformAdmin) throw new Error("Las integraciones las configura el equipo de Workezt.");
    try { new URL(s(form, "url")); } catch { return { error: "URL inválida" }; }
    const events = s(form, "events").split(",").map((e) => e.trim()).filter(Boolean);
    if (!events.length) return { error: "Indica al menos un evento (o *)" };
    const unknown = events.find((e) => !EVENTS.some((known) => matchesEvent([e], known.webhook)));
    if (unknown) return { error: `El evento "${unknown}" no existe` };
    const secret = newWebhookSecret();
    await ctx.db.webhookEndpoint.create({ data: { organizationId: ctx.orgId, url: s(form, "url"), description: s(form, "description") || null, events, secret } });
    await audit(ctx, "WebhookCreated", "webhook", null, { url: s(form, "url"), events });
    revalidatePath("/settings/integrations");
    return { ok: `Webhook creado. Secreto de firma: ${secret}` };
  });
}

export async function toggleWebhook(form: FormData) {
  const ctx = await actionContext("integrations.manage");
  if (!ctx.user.isPlatformAdmin) throw new Error("Las integraciones las configura el equipo de Workezt.");
  const w = await ctx.db.webhookEndpoint.findUniqueOrThrow({ where: { id: s(form, "id") } });
  await ctx.db.webhookEndpoint.update({ where: { id: w.id }, data: { active: !w.active } });
  revalidatePath("/settings/integrations");
}

export async function retryDelivery(form: FormData) {
  const ctx = await actionContext("integrations.manage");
  if (!ctx.user.isPlatformAdmin) throw new Error("Las integraciones las configura el equipo de Workezt.");
  const d = await ctx.db.webhookDelivery.findUniqueOrThrow({ where: { id: s(form, "id") } });
  await ctx.db.webhookDelivery.update({ where: { id: d.id }, data: { status: "PENDING", nextAttemptAt: new Date() } });
  await attemptDelivery(d.id);
  revalidatePath("/settings/integrations");
}

export async function createApiKey(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await actionContext("integrations.manage");
    if (!ctx.user.isPlatformAdmin) throw new Error("Las integraciones las configura el equipo de Workezt.");
    const requested = form.getAll("scopes").map(String).filter((p) => !isRestrictionKey(p) && hasPermission(ctx.permissions, p));
    if (!requested.length) return { error: "Selecciona al menos un permiso" };
    const scopes = [...new Set([...requested, ...ctx.permissions.filter(isRestrictionKey)])];
    // Vencimiento obligatorio (30, 90 o 365 días), como las API keys de Odoo
    const days = [30, 90, 365].includes(Number(s(form, "days"))) ? Number(s(form, "days")) : 90;
    const expiresAt = new Date(Date.now() + days * 864e5);
    const k = generateApiKey();
    await ctx.db.apiKey.create({ data: { organizationId: ctx.orgId, name: s(form, "name").slice(0, 80) || "API key", prefix: k.prefix, keyHash: k.hash, scopes, createdById: ctx.user.id, expiresAt } });
    await audit(ctx, "ApiKeyCreated", "api_key", null, { prefix: k.prefix, scopes, expiresAt });
    revalidatePath("/settings/integrations");
    return { ok: `Copia la llave ahora, no se volverá a mostrar: ${k.token}` };
  });
}

export async function revokeApiKey(form: FormData) {
  const ctx = await actionContext("integrations.manage");
  if (!ctx.user.isPlatformAdmin) throw new Error("Las integraciones las configura el equipo de Workezt.");
  const key = await ctx.db.apiKey.findFirst({ where: { id: s(form, "id"), revokedAt: null } });
  if (!key) return;
  await ctx.db.apiKey.update({ where: { id: key.id }, data: { revokedAt: new Date() } });
  await audit(ctx, "ApiKeyRevoked", "api_key", key.id, { prefix: key.prefix });
  revalidatePath("/settings/integrations");
}

/**
 * Genera una contraseña temporal para un miembro (p. ej. vendedores traídos de Odoo, que llegan sin acceso).
 * Si la persona también está en otras empresas, quien lo hace debe administrarlas todas (grupo empresarial):
 * así un administrador nunca toma control de una cuenta que también usa una empresa ajena.
 */
export async function resetMemberPassword(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await actionContext("org.users.manage");
    const m = await ctx.db.membership.findUniqueOrThrow({ where: { id: s(form, "id") }, include: { role: true, user: true } });
    if (m.userId === ctx.user.id) return { error: "Cambia tu propia contraseña desde tu perfil" };
    if (m.role.key === "OWNER" && ctx.role.key !== "OWNER") return { error: "Solo un propietario puede hacerlo con otro propietario" };
    if (!canGrantPermissions(ctx.permissions, m.role.permissions) || !canGrantPermissions(ctx.permissions, membershipPermissions(m))) return { error: "No puedes restablecer el acceso de un usuario con más permisos que los tuyos" };
    if (m.user.isPlatformAdmin) return { error: "Este usuario es del equipo de Workezt: debe cambiar su contraseña él mismo" };
    const scope = await passwordResetScope(ctx.user.id, ctx.orgId, m.userId);
    if (scope.error !== undefined) return { error: scope.error };
    const temp = randomBytes(18).toString("base64url");
    // Cierra las sesiones abiertas con la contraseña anterior y pide cambiar la temporal
    // También quita la verificación en dos pasos (recuperación si perdió el celular) y cierra sus equipos
    await prisma.user.update({ where: { id: m.userId }, data: { passwordHash: await hashPassword(temp), passwordChangedAt: new Date(), mustChangePassword: true, totpSecret: null, totpEnabledAt: null } });
    await prisma.userSession.updateMany({ where: { userId: m.userId, revokedAt: null }, data: { revokedAt: new Date() } });
    await audit(ctx, "MemberPasswordReset", "membership", m.id, {});
    // El cambio afecta su entrada a todas sus empresas: queda en la auditoría de cada una
    if (scope.otherOrgIds.length) await prisma.auditLog.createMany({ data: scope.otherOrgIds.map((organizationId) => ({
      organizationId, actorId: ctx.actorId, action: "MemberPasswordReset", entityType: "user", entityId: m.userId,
      changes: { user: m.user.email, resetFrom: ctx.org.name },
    })) });
    return { ok: `Contraseña temporal para ${m.user.email}: ${temp}` };
  });
}

/** Trae ya de Odoo lo que cambió (la misma pasada que hace la tarea programada). */
export async function syncOdooNow(form: FormData) {
  const ctx = await actionContext("integrations.manage");
  if (!ctx.user.isPlatformAdmin) throw new Error("Las integraciones las configura el equipo de Workezt.");
  void form;
  const { syncOdooOrganization } = await import("@/lib/integrations/odoo/runner");
  const state = await prisma.externalSync.findUnique({ where: { organizationId_system: { organizationId: ctx.orgId, system: "odoo" } } });
  if (!state?.cursor) throw new Error("Falta la copia inicial desde Odoo (scripts/odoo/import.ts).");
  await syncOdooOrganization(ctx.orgId);
  await audit(ctx, "odoo.sync_now", "organization", ctx.orgId, {});
  revalidatePath("/settings/integrations");
}

/** Pausa o reanuda la sincronización automática con Odoo. */
export async function toggleOdooSync(form: FormData) {
  const ctx = await actionContext("integrations.manage");
  if (!ctx.user.isPlatformAdmin) throw new Error("Las integraciones las configura el equipo de Workezt.");
  void form;
  const state = await prisma.externalSync.findUniqueOrThrow({ where: { organizationId_system: { organizationId: ctx.orgId, system: "odoo" } } });
  await prisma.externalSync.update({ where: { id: state.id }, data: { enabled: !state.enabled } });
  await audit(ctx, state.enabled ? "odoo.sync_paused" : "odoo.sync_resumed", "organization", ctx.orgId, {});
  revalidatePath("/settings/integrations");
}

/** Grupo empresarial: da, cambia o quita el acceso de una persona de esta empresa a otra empresa del grupo. */
export async function saveGroupAccess(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await actionContext("org.users.manage");
    const r = await setGroupAccess(ctx, {
      memberId: s(form, "memberId"), orgId: s(form, "orgId"), roleId: s(form, "roleId"), revoke: s(form, "mode") === "revoke",
    });
    if (r.ok) revalidatePath("/settings/users");
    return r;
  });
}
