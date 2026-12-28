import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { prisma } from "@/lib/core/prisma";
import { verifyPassword } from "@/lib/core/auth";
import { hasPermission, membershipPermissions } from "@/lib/core/permissions";
import { nitDv } from "@/lib/apps/tax/nit";
import { DEFAULT_THEME, PRESETS } from "@/lib/ui/theme";
import { type Kit, load, pdf, png, type Who } from "./kit";
import { niega, persona, PLAT, plataforma } from "./plataforma";

type Any = any; // eslint-disable-line @typescript-eslint/no-explicit-any

export async function run(k: Kit) {
  const S = await load("app/(app)/settings/actions.ts"), T = await load("app/(app)/settings/appearance/actions.ts");
  const org = () => prisma.organization.findUniqueOrThrow({ where: { id: k.org.id } });
  const original = await org(), role = async (key: string) => (await k.db.role.findFirstOrThrow({ where: { key } })).id;
  const member = (userId: string) => k.db.membership.findFirstOrThrow({ where: { userId }, include: { role: true } });

  // ═══ Empresa ═══
  await prisma.organization.update({ where: { id: k.org.id }, data: { settings: { ...(original.settings as object), marca: "se conserva" } } });
  const n = "900123456", base = { name: "Empresa Editada", legalName: "Empresa Editada S.A.S.", taxId: `900.123.456-${nitDv(n)}`, currency: "COP", timezone: "America/Bogota", staleOpportunityDays: "20", approvalPendingDays: "3", repeatedNcThreshold: "4", hrSettings: "1", saturdayWorkday: true };
  await k.act("admin", S.saveCompany, base);
  let o = await org(), st = o.settings as Any;
  k.check("saveCompany", o.name === base.name && o.legalName === base.legalName && o.taxId === `${n}-${nitDv(n)}` && st.radar.staleOpportunityDays === 20 && st.hr.saturdayWorkday === true && st.marca === "se conserva", `datos guardados: ${JSON.stringify([o.name, o.taxId, st])}`);
  const rut = await prisma.fiscalProfile.findFirst({ where: { organizationId: k.org.id, partnerType: "org" } });
  k.check("saveCompany", !rut || (rut.idNumber === n && rut.legalName === base.legalName), "el RUT debía quedar igual");
  await k.act("admin", S.saveCompany, { name: "Empresa Editada", legalName: base.legalName, taxId: `${n}-${nitDv(n)}`, currency: "COP", timezone: "America/Bogota" });
  o = await org(); st = o.settings as Any;
  k.check("saveCompany", st.radar.staleOpportunityDays === 20 && st.hr.saturdayWorkday === true, "lo que no se mostró en pantalla no se debía borrar");
  await k.act("admin", S.saveCompany, { ...base, name: " " }, { fails: /nombre de la empresa/ });
  await k.act("admin", S.saveCompany, { ...base, name: "x".repeat(121) }, { fails: /demasiado largo/ });
  await k.act("admin", S.saveCompany, { ...base, taxId: `${n}-${(nitDv(n) as Any * 1 + 1) % 10}` }, { fails: /dígito de verificación no corresponde/ });
  await k.act("admin", S.saveCompany, { ...base, taxId: "ABC" }, { fails: /solo números/ });
  await k.act("admin", S.saveCompany, { ...base, currency: "XXX" }, { fails: /moneda/ });
  await k.act("admin", S.saveCompany, { ...base, timezone: "Marte/Norte" }, { fails: /zona horaria/ });
  for (const v of ["0", "1.5", "abc"]) await k.act("admin", S.saveCompany, { ...base, staleOpportunityDays: v }, { fails: /enteros desde 1/ });
  await k.act("ventas", S.saveCompany, base, { fails: /Permiso requerido/ });
  k.check("saveCompany", (await prisma.organization.findUniqueOrThrow({ where: { id: k.other.org.id } })).name === k.other.org.name, "la otra empresa no debía cambiar");

  // ═══ Apariencia y logo ═══
  await k.call("admin", T.saveAppearance, [{ theme: PRESETS[2].theme, displayName: "Mi marca", logoUrl: "https://ejemplo.local/logo.png" }]);
  let b = (await org()).branding as Any;
  k.check("saveAppearance", b.displayName === "Mi marca" && b.theme.accent === PRESETS[2].theme.accent && b.primaryColor === PRESETS[2].theme.accent, "debía guardar tema, nombre y logo");
  for (const logoUrl of ["//otro.local/x.png", "javascript:alert(1)", "http://inseguro.local/a.png"]) await k.call("admin", T.saveAppearance, [{ theme: DEFAULT_THEME, displayName: "", logoUrl }], { fails: /https/ });
  await k.call("admin", T.saveAppearance, [{ theme: { primary: "rojo", canvas: "raro" }, displayName: "", logoUrl: "" }]);
  b = (await org()).branding as Any;
  k.check("saveAppearance", b.theme.primary === DEFAULT_THEME.primary && b.theme.canvas === "plain" && !b.logoUrl && !b.displayName, "un tema inválido debía volver a valores válidos y vaciar nombre y logo");
  await k.call("ventas", T.saveAppearance, [{ theme: DEFAULT_THEME, displayName: "x", logoUrl: "" }], { fails: /Permiso requerido/ });
  await k.act("admin", T.saveCompanyLogo, { logo: png("logo.png") });
  b = (await org()).branding as Any;
  k.check("saveCompanyLogo", String(b.logoUrl).startsWith("data:image/webp;base64,") && b.theme, "debía guardar el logo sin borrar el tema");
  await k.call("admin", T.saveAppearance, [{ theme: DEFAULT_THEME, displayName: "Con logo", logoUrl: b.logoUrl }]);
  k.check("saveAppearance", ((await org()).branding as Any).logoUrl === b.logoUrl, "guardar apariencia debía conservar el logo subido");
  await k.act("admin", T.saveCompanyLogo, {}, { fails: /Selecciona una imagen/ });
  await k.act("admin", T.saveCompanyLogo, { logo: pdf("logo.pdf") }, { fails: /No se pudo leer|PNG, JPG/ });
  await k.act("admin", T.saveCompanyLogo, { logo: new File([Buffer.alloc(901 * 1024)], "grande.png", { type: "image/png" }) }, { fails: /900 KB/ });
  await k.act("admin", T.saveCompanyLogo, { operation: "remove" });
  k.check("saveCompanyLogo", !((await org()).branding as Any).logoUrl && ((await org()).branding as Any).displayName === "Con logo", "debía quitar solo el logo");

  // ═══ Usuarios ═══
  const mail = `invitada@${k.org.slug}.local`, sales = await role("SALES");
  const inv = await k.act("admin", S.inviteUser, { email: mail.toUpperCase(), name: "Invitada Prueba", title: "Asesora", roleId: sales });
  const u = await prisma.user.findUniqueOrThrow({ where: { email: mail } }), temp = inv.ok?.split(": ").pop() ?? "";
  let m = await member(u.id);
  k.check("inviteUser", m.roleId === sales && m.title === "Asesora" && u.mustChangePassword && await verifyPassword(temp, u.passwordHash), "la invitada debía quedar con su rol, cargo y la contraseña mostrada");
  await k.act("admin", S.inviteUser, { email: mail, roleId: sales }, { fails: /ya pertenece/ });
  await k.act("admin", S.inviteUser, { email: "malo", roleId: sales }, { fails: /correo electrónico válido/ });
  await k.act("admin", S.inviteUser, { email: "", roleId: sales }, { fails: /obligatorios/ });
  await k.act("admin", S.inviteUser, { email: `x1@${k.org.slug}.local`, roleId: await role("OWNER") }, { fails: /Solo un propietario/ });
  const foreignRole = await k.other.db.role.findFirstOrThrow({ where: { key: "SALES" } });
  await k.act("admin", S.inviteUser, { email: `x1@${k.org.slug}.local`, roleId: foreignRole.id }, { fails: /obligatorios/ });
  await persona(k, "vecina", { orgId: k.other.org.id, role: "SALES" });
  const ex = await k.act("admin", S.inviteUser, { email: `vecina@${k.org.slug}.local`, roleId: sales });
  k.check("inviteUser", /existente/.test(ex.ok ?? "") && !/temporal/.test(ex.ok ?? ""), "a quien ya tenía cuenta no se le debía cambiar la contraseña");
  const twice = await Promise.all([1, 2].map(() => k.run("admin", () => S.inviteUser(undefined, fd({ email: `doble@${k.org.slug}.local`, roleId: sales })))));
  k.check("inviteUser", (await prisma.membership.count({ where: { organizationId: k.org.id, user: { email: `doble@${k.org.slug}.local` } } })) === 1 && twice.filter((x: Any) => x?.ok).length === 1, `doble clic: ${JSON.stringify(twice.map((x: Any) => x?.error ?? "ok"))}`);
  // Cupo completo
  const active = await k.db.membership.count({ where: { status: { not: "DISABLED" } } }), cur = (await org()).settings as object;
  await prisma.organization.update({ where: { id: k.org.id }, data: { settings: { ...cur, platformTerms: { users: active } } } });
  await k.act("admin", S.inviteUser, { email: `x2@${k.org.slug}.local`, roleId: sales }, { fails: /Cupo de usuarios completo/ });
  k.check("inviteUser", !(await prisma.user.findUnique({ where: { email: `x2@${k.org.slug}.local` } })), "sin cupo no debía crear la cuenta");

  // Cambiar rol y acceso
  await k.act("admin", S.updateMembershipResult, { id: m.id, roleId: await role("QUALITY") });
  k.check("updateMembershipResult", (await member(u.id)).role.key === "QUALITY", "debía cambiar el rol");
  await k.act("admin", S.updateMembership, { id: m.id, status: "DISABLED" }, { plain: true });
  k.check("updateMembership", (await member(u.id)).status === "DISABLED", "debía desactivar el acceso");
  await k.act("admin", S.inviteUser, { email: `lleno@${k.org.slug}.local`, roleId: sales });
  await k.act("admin", S.updateMembershipResult, { id: m.id, status: "ACTIVE" }, { fails: /Cupo de usuarios completo/ });
  await prisma.organization.update({ where: { id: k.org.id }, data: { settings: cur } });
  await k.act("admin", S.updateMembershipResult, { id: m.id, status: "ACTIVE" });
  k.check("updateMembershipResult", (await member(u.id)).status === "ACTIVE", "debía reactivarse al haber cupo");
  await k.act("admin", S.updateMembershipResult, { id: m.id, status: "BORRADO" }, { fails: /inválido/ });
  await k.act("admin", S.updateMembershipResult, { id: (await member(k.users.admin.id)).id, status: "DISABLED" }, { fails: /tu propio acceso/ });
  await k.act("admin", S.updateMembershipResult, { id: (await member(k.users.dueno.id)).id, status: "DISABLED" }, { fails: /Solo un propietario/ });
  await k.act("admin", S.updateMembershipResult, { id: m.id, roleId: await role("OWNER") }, { fails: /Solo un propietario/ });
  await k.act("ajeno", S.updateMembershipResult, { id: m.id, status: "DISABLED" }, { fails: /no encontrad/i });
  await k.act("raso", S.updateMembershipResult, { id: m.id, status: "DISABLED" }, { fails: /Permiso requerido/ });

  // Permisos personales
  m = await member(u.id);
  const pf = { id: m.id, roleId: m.roleId, "lvl:tasks": "write", "lvl:approvals": "read", "lvl:crm.customers": "read", "lvl:products": "write", permissions: ["dashboard.read", "deny:export"] };
  await k.act("admin", S.saveMemberPermissions, pf);
  const mine = membershipPermissions(await member(u.id));
  k.check("saveMemberPermissions", hasPermission(mine, "products.write") && hasPermission(mine, "crm.customers.read") && !hasPermission(mine, "crm.customers.write") && !hasPermission(mine, "quality.write") && mine.includes("deny:export") && !hasPermission(mine, "approvals.write"), `permisos personales: ${mine.join(",")}`);
  await k.act("admin", S.saveMemberPermissions, { ...pf, roleId: sales }, { fails: /perfil base cambió/ });
  await k.act("admin", S.saveMemberPermissions, { ...pf, id: (await member(k.users.admin.id)).id }, { fails: /no se puede personalizar/ });
  await k.act("ajeno", S.saveMemberPermissions, pf, { fails: /no encontrad/i });
  await k.act("admin", S.saveMemberPermissions, { id: m.id, roleId: m.roleId, mode: "inherit" });
  k.check("saveMemberPermissions", (await member(u.id)).permissionsOverride === null, "debía volver al perfil base");

  // Contraseña de un miembro
  k.jars.set("invitada" as Who, new Map()); await persona(k, "invitada");
  await prisma.user.update({ where: { id: u.id }, data: { totpSecret: "x", totpEnabledAt: new Date() } });
  const sess = await prisma.userSession.create({ data: { userId: u.id } });
  const rp = await k.act("admin", S.resetMemberPassword, { id: m.id }), u2 = await prisma.user.findUniqueOrThrow({ where: { id: u.id } });
  k.check("resetMemberPassword", await verifyPassword(rp.ok?.split(": ").pop() ?? "", u2.passwordHash) && u2.mustChangePassword && !u2.totpEnabledAt && !!(await prisma.userSession.findUniqueOrThrow({ where: { id: sess.id } })).revokedAt, "debía dar una contraseña que sirva, quitar el segundo paso y cerrar sesiones");
  await k.act("admin", S.resetMemberPassword, { id: (await member(k.users.admin.id)).id }, { fails: /tu propia contraseña/ });
  await k.act("admin", S.resetMemberPassword, { id: (await member(k.users.dueno.id)).id }, { fails: /Solo un propietario/ });
  await k.act("admin", S.resetMemberPassword, { id: (await member(k.users["vecina" as Who].id)).id }, { fails: /también pertenece a una empresa/ });
  await k.act("ajeno", S.resetMemberPassword, { id: m.id }, { fails: /no encontrad/i });
  await k.act("raso", S.resetMemberPassword, { id: m.id }, { fails: /Permiso requerido/ });

  // Grupo empresarial
  const other = k.other.org.id, boss = await persona(k, "grupo", { orgId: k.org.id, role: "OWNER" });
  const access = () => prisma.membership.findFirst({ where: { organizationId: other, userId: u.id }, include: { role: true } });
  await k.act("dueno", S.saveGroupAccess, { memberId: m.id, orgId: other, roleId: foreignRole.id }, { fails: /No administras usuarios/ });
  await prisma.membership.create({ data: { organizationId: other, userId: boss.id, roleId: (await k.other.db.role.findFirstOrThrow({ where: { key: "OWNER" } })).id } });
  await k.act("grupo" as Who, S.saveGroupAccess, { memberId: m.id, orgId: other, roleId: foreignRole.id });
  k.check("saveGroupAccess", (await access())?.role.key === "SALES" && (await access())?.status === "ACTIVE", "debía entrar a la otra empresa como Comercial");
  await k.act("grupo" as Who, S.saveGroupAccess, { memberId: m.id, orgId: other, roleId: sales }, { fails: /perfil de la lista/ });
  const rg = await k.act("grupo" as Who, S.resetMemberPassword, { id: m.id });
  k.check("resetMemberPassword", rg.ok && (await prisma.auditLog.count({ where: { organizationId: other, action: "MemberPasswordReset", entityId: u.id } })) === 1, "el cambio debía quedar en la auditoría de la otra empresa");
  await k.act("grupo" as Who, S.saveGroupAccess, { memberId: m.id, orgId: other, mode: "revoke" });
  k.check("saveGroupAccess", (await access())?.status === "DISABLED" && (await member(u.id)).status === "ACTIVE", "debía quitarle solo la otra empresa");
  await k.act("grupo" as Who, S.saveGroupAccess, { memberId: (await member(boss.id)).id, orgId: other, mode: "revoke" }, { fails: /tu propio acceso/ });

  // ═══ Roles ═══
  const rf = { name: "Auxiliar de bodega", description: "Solo mira", "lvl:products": "read", "lvl:inventory": "write", permissions: ["deny:costs"] };
  await k.act("admin", S.saveRole, rf);
  let rl = await k.db.role.findFirstOrThrow({ where: { key: "AUXILIAR_DE_BODEGA" } });
  k.check("saveRole", ["products.read", "inventory.read", "inventory.write", "deny:costs"].every((p) => rl.permissions.includes(p)) && !rl.permissions.includes("products.write"), `permisos del rol: ${rl.permissions.join(",")}`);
  await k.act("admin", S.saveRole, rf, { fails: /Ya existe un rol/ });
  await k.act("admin", S.saveRole, { ...rf, name: "" }, { fails: /obligatorio/ });
  await k.act("admin", S.saveRole, { ...rf, id: rl.id, name: "", description: "Edita", "lvl:products": "write" });
  rl = await k.db.role.findUniqueOrThrow({ where: { id: rl.id } });
  k.check("saveRole", rl.name === "Auxiliar de bodega" && rl.description === "Edita" && rl.permissions.includes("products.write") && rl.key === "AUXILIAR_DE_BODEGA", "editar sin nombre debía conservar el que tenía");
  await k.act("admin", S.saveRole, { id: await role("OWNER"), name: "Yo" }, { fails: /Propietario no se puede/ });
  await k.act("admin", S.saveRole, { name: "Escalada", "lvl:pos": "write", permissions: ["pos.manage"] }, { fails: /permisos que no tienes/ });
  await k.act("admin", S.saveRole, { id: await role("ADMIN"), name: "Administrador", "lvl:products": "read" }, { fails: /tu propio rol/ });
  await k.act("ajeno", S.saveRole, { ...rf, id: rl.id }, { fails: /no encontrad/i });
  await k.act("ventas", S.saveRole, rf, { fails: /Permiso requerido/ });
  await k.act("admin", S.updateMembershipResult, { id: m.id, roleId: rl.id });
  await k.act("admin", S.deleteRole, { id: rl.id }, { fails: /Reasigna primero/ });
  await k.act("admin", S.updateMembershipResult, { id: m.id, roleId: sales });
  const auto = await k.db.automation.create({ data: { organizationId: k.org.id, name: "Avisa al auxiliar", trigger: "ProductCreated", enabled: false, conditions: { all: [] }, actions: [{ type: "NOTIFY", to: { role: rl.key }, title: "x" }] } });
  await k.act("admin", S.deleteRole, { id: rl.id }, { fails: /Lo usan: Avisa al auxiliar/ });
  await k.db.automation.delete({ where: { id: auto.id } });
  await k.act("admin", S.deleteRole, { id: await role("SALES") }, { fails: /roles base no se eliminan/ });
  await k.act("ajeno", S.deleteRole, { id: rl.id }, { fails: /no encontrad/i });
  await k.act("admin", S.deleteRole, { id: rl.id });
  k.check("deleteRole", !(await k.db.role.findUnique({ where: { id: rl.id } })), "el rol debía borrarse");

  // ═══ Apps ═══
  const on = async (key: string) => (await k.db.organizationModule.findFirst({ where: { moduleKey: key } }))?.enabled;
  await k.act("admin", S.toggleModule, { key: "products" }, { fails: /no se puede desactivar porque la usan/ });
  await k.act("admin", S.toggleModule, { key: "inventada" }, { fails: /no está disponible/ });
  await k.act("admin", S.toggleModule, { key: "flipper" });
  k.check("toggleModule", (await on("flipper")) === false && !(await k.ctx("dueno")).hasModule("flipper"), "debía apagarse");
  await k.act("admin", S.toggleModule, { key: "flipper" });
  k.check("toggleModule", (await on("flipper")) === true, "debía volver a encenderse");
  await k.act("ventas", S.toggleModule, { key: "flipper" }, { fails: /Permiso requerido/ });
  // Plan limitado: una app que nunca tuvo y no está incluida
  await prisma.plan.upsert({ where: { key: "basico" }, update: {}, create: { key: "basico", name: "Básico", modules: ["crm"] } });
  await prisma.subscription.update({ where: { organizationId: k.org.id }, data: { planKey: "basico" } });
  const was = await k.db.organizationModule.findFirstOrThrow({ where: { moduleKey: "flipper" } });
  await k.db.organizationModule.delete({ where: { id: was.id } });
  await k.act("admin", S.toggleModule, { key: "flipper" }, { fails: /no está incluida en tu plan Básico/ });
  await prisma.subscription.update({ where: { organizationId: k.org.id }, data: { planKey: "enterprise" } });
  await k.act("admin", S.toggleModule, { key: "flipper" });
  k.check("toggleModule", (await on("flipper")) === true, "con el plan completo debía activarse");

  // ═══ Integraciones (solo el equipo de Workezt, dentro de la empresa) ═══
  await plataforma(k, true);
  let code = 500; const got: { sig: string; body: string }[] = [];
  const srv = createServer((q, s) => { let body = ""; q.on("data", (c) => (body += c)); q.on("end", () => { got.push({ sig: String(q.headers["x-orkest-signature"]), body }); s.statusCode = code; s.end(); }); });
  await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
  try {
    const url = `http://127.0.0.1:${(srv.address() as AddressInfo).port}/aviso`;
    await k.act("dueno", S.createWebhook, { url, events: "*" }, { fails: /equipo de Workezt/ });
    await k.act(PLAT, S.createWebhook, { url: "nada", events: "*" }, { fails: /URL inválida/ });
    await k.act(PLAT, S.createWebhook, { url, events: " , " }, { fails: /al menos un evento/ });
    await k.act(PLAT, S.createWebhook, { url, events: "quote.volada" }, { fails: /no existe/ });
    const w = await k.act(PLAT, S.createWebhook, { url, description: "Tienda", events: "customer.created, invoice.*" });
    const hook = await k.db.webhookEndpoint.findFirstOrThrow({ where: { url } });
    k.check("createWebhook", hook.active && hook.events.join() === "customer.created,invoice.*" && w.ok?.endsWith(hook.secret), "debía quedar activo y mostrar su secreto");
    const { enqueueWebhooks, verifySignature } = await import("@/lib/core/webhooks");
    await enqueueWebhooks(k.sys, { id: `ev-${k.org.slug}`, type: "CustomerCreated", entityType: "customer", entityId: k.customers[0].id, payload: {}, createdAt: new Date() });
    const d = await k.db.webhookDelivery.findFirstOrThrow({ where: { endpointId: hook.id } }), dv = () => k.db.webhookDelivery.findUniqueOrThrow({ where: { id: d.id } });
    await k.act(PLAT, S.retryDelivery, { id: d.id }, { plain: true });
    let x = await dv(); k.check("retryDelivery", x.status === "PENDING" && x.attempts === 1 && x.responseCode === 500, `si el destino falla debía quedar pendiente: ${x.status} ${x.attempts}`);
    code = 200;
    await k.act(PLAT, S.retryDelivery, { id: d.id }, { plain: true });
    x = await dv(); k.check("retryDelivery", x.status === "SUCCESS" && x.attempts === 2 && !x.lastError && verifySignature(hook.secret, got[1].body, got[1].sig), "debía entregarse con firma válida");
    k.check("retryDelivery", await niega(k, "ajeno", S.retryDelivery, { id: d.id }) && got.length === 2, "otra empresa no debía poder reenviar");
    await k.act(PLAT, S.toggleWebhook, { id: hook.id }, { plain: true });
    k.check("toggleWebhook", !(await k.db.webhookEndpoint.findUniqueOrThrow({ where: { id: hook.id } })).active, "debía pausarse");
    await enqueueWebhooks(k.sys, { id: `ev2-${k.org.slug}`, type: "CustomerCreated", entityType: "customer", entityId: k.customers[0].id, payload: {}, createdAt: new Date() });
    k.check("toggleWebhook", (await k.db.webhookDelivery.count({ where: { endpointId: hook.id } })) === 1, "pausado no debía recibir avisos nuevos");
    await k.act(PLAT, S.toggleWebhook, { id: hook.id }, { plain: true });
    await k.db.webhookEndpoint.delete({ where: { id: hook.id } });
  } finally { await new Promise((r) => { srv.closeAllConnections(); srv.close(r); }); }

  await k.act("dueno", S.createApiKey, { name: "x", scopes: ["products.read"] }, { fails: /equipo de Workezt/ });
  await k.act(PLAT, S.createApiKey, { name: "x" }, { fails: /al menos un permiso/ });
  const ak = await k.act(PLAT, S.createApiKey, { name: "Tienda", days: "365", scopes: ["products.read", "products.write"] });
  const key = await k.db.apiKey.findFirstOrThrow({ where: { name: "Tienda" } });
  k.check("createApiKey", key.scopes.join() === "products.read,products.write" && Math.round((key.expiresAt!.getTime() - Date.now()) / 864e5) === 365, "permisos y vencimiento elegidos");
  const { apiContext } = await import("@/lib/core/api-auth");
  const via = () => k.run("anonimo", () => apiContext(new Request("http://localhost/api/v1", { headers: { authorization: `Bearer ${ak.ok?.split(": ").pop()}` } })));
  k.check("createApiKey", (await via())?.orgId === k.org.id, "la llave mostrada debía servir");
  await k.act(PLAT, S.revokeApiKey, { id: key.id }, { plain: true });
  k.check("revokeApiKey", !(await via()), "revocada no debía servir");

  // Odoo: sin conexión configurada solo se prueba hasta ahí (nunca sale a internet)
  if (process.env.ODOO_URL) throw new Error("La simulación no debe tener Odoo configurado");
  await k.act(PLAT, S.syncOdooNow, {}, { plain: true, fails: /Falta la copia inicial/ });
  const ext = await k.db.externalSync.create({ data: { organizationId: k.org.id, system: "odoo", since: "2026-01-01", cursor: "2026-01-01 00:00:00" } });
  await k.act(PLAT, S.syncOdooNow, {}, { plain: true });
  await k.act("dueno", S.syncOdooNow, {}, { plain: true, fails: /equipo de Workezt/ });
  await k.act(PLAT, S.toggleOdooSync, {}, { plain: true });
  k.check("toggleOdooSync", !(await k.db.externalSync.findUniqueOrThrow({ where: { id: ext.id } })).enabled, "debía pausarse");
  await k.act(PLAT, S.toggleOdooSync, {}, { plain: true });
  k.check("toggleOdooSync", (await k.db.externalSync.findUniqueOrThrow({ where: { id: ext.id } })).enabled, "debía reanudarse");
  await k.db.externalSync.delete({ where: { id: ext.id } });

  await prisma.membership.deleteMany({ where: { organizationId: other, userId: { in: [boss.id, u.id] } } });
  // Se deja la empresa como estaba para los demás recorridos
  await prisma.organization.update({ where: { id: k.org.id }, data: { name: original.name, legalName: original.legalName, taxId: original.taxId, settings: original.settings as object, branding: original.branding as object } });
}
const fd = (o: Record<string, string>) => { const f = new FormData(); for (const [a, b] of Object.entries(o)) f.append(a, b); return f; };
