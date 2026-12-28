import { prisma } from "@/lib/core/prisma";
import { hashPassword, signSession, verifyPassword } from "@/lib/core/auth";
import { decryptSecret, totpCode } from "@/lib/core/totp";
import { form, type Fields, Kit, load, type Who } from "./kit";

type Any = any; // eslint-disable-line @typescript-eslint/no-explicit-any
export const PLAT = "plataforma" as Who;
let hash = "";

/** Persona nueva con sesión propia (para probar cierres, contraseñas y accesos sin dañar a las demás). */
export async function persona(k: Kit, who: string, o: { orgId?: string; role?: string; admin?: boolean } = {}) {
  hash ||= await hashPassword(Kit.password);
  const email = `${who}@${k.org.slug}.local`;
  const u = await prisma.user.upsert({ where: { email }, update: {}, create: { email, name: `${who} Simulacro`, passwordHash: hash, isPlatformAdmin: !!o.admin } });
  if (o.orgId) {
    const role = await prisma.role.findFirstOrThrow({ where: { organizationId: o.orgId, key: o.role ?? "EMPLOYEE" } });
    await prisma.membership.upsert({ where: { organizationId_userId: { organizationId: o.orgId, userId: u.id } }, update: {}, create: { organizationId: o.orgId, userId: u.id, roleId: role.id } });
  }
  k.users[who as Who] = u;
  k.jars.set(who as Who, new Map([["orkest_session", await signSession({ sub: u.id, org: o.orgId })]]));
  return u;
}
/** El administrador de Workezt de esta corrida; con `inside`, además trabaja dentro de la empresa como propietario. */
export async function plataforma(k: Kit, inside = false) {
  return k.jars.has(PLAT) && !inside ? k.users[PLAT] : persona(k, PLAT, { admin: true, ...(inside ? { orgId: k.org.id, role: "OWNER" } : {}) });
}
/** Acción sin mensaje en pantalla (form simple): true si se negó o falló. No deja hallazgo por el texto técnico del error. */
export async function niega(k: Kit, who: Who, fn: Any, fields: Fields): Promise<boolean> {
  try { await k.run(who, () => fn(form(fields))); return false; }
  catch (e) { return !/NEXT_REDIRECT/.test((e as { digest?: string }).digest ?? "") || /forbidden|login|aviso/.test((e as { digest?: string }).digest ?? ""); }
}

export async function run(k: Kit) {
  const P = await load("app/platform/actions.ts"), C = await load("app/platform/cuenta/actions.ts");
  await plataforma(k);
  await prisma.plan.upsert({ where: { key: "growth" }, update: {}, create: { key: "growth", name: "Growth", modules: ["crm", "sales", "products", "inventory"], limits: { users: 25 } } });
  await prisma.plan.upsert({ where: { key: "retirado" }, update: {}, create: { key: "retirado", name: "Retirado", active: false } });
  await prisma.featureFlag.upsert({ where: { key: "import.xlsx" }, update: {}, create: { key: "import.xlsx", description: "Importar Excel", defaultEnabled: true } });
  const org = k.other.org.id, find = () => prisma.organization.findUniqueOrThrow({ where: { id: org }, include: { subscription: true } });
  const logs = (action: string) => prisma.platformAuditLog.count({ where: { targetOrg: org, action } });
  const ctxAjeno = async () => { const { getContext } = await import("@/lib/core/context"); return k.run("ajeno", () => getContext()); };

  // ── Estado de la empresa ──
  await k.act(PLAT, P.platformOrgAction, { orgId: org, op: "status", status: "SUSPENDED" }, { plain: true });
  k.check("platformOrgAction", (await find()).status === "SUSPENDED", "la empresa debía quedar suspendida");
  k.check("platformOrgAction", !(await ctxAjeno()), "con la empresa suspendida nadie debía poder entrar");
  await k.act(PLAT, P.platformOrgAction, { orgId: org, op: "status", status: "ACTIVE" }, { plain: true });
  k.check("platformOrgAction", (await find()).status === "ACTIVE" && !!(await ctxAjeno()), "al reactivarla debía volver a entrar");
  k.check("platformOrgAction", (await logs("org.status")) === 2, "cada cambio de estado debía quedar en la auditoría");
  await k.act(PLAT, P.platformOrgAction, { orgId: org, op: "status", status: "BORRADA" }, { plain: true, fails: /Estado inválido/ });
  await k.act(PLAT, P.platformOrgAction, { op: "status", status: "ACTIVE" }, { plain: true, fails: /Selecciona una organización/ });
  await k.act(PLAT, P.platformOrgAction, { orgId: org, op: "otra" }, { plain: true, fails: /Acción inválida/ });
  await k.act("dueno", P.platformOrgAction, { orgId: org, op: "status", status: "SUSPENDED" }, { plain: true, fails: /404/ });
  // Una creación a medias no se activa a mano; si se suspende queda marcada como fallida
  const half = await prisma.organization.create({ data: { slug: `${k.org.slug}-media`, name: "A medias", status: "CREATING", settings: { company: { size: "1" } } } });
  const r = await k.act(PLAT, P.platformOrgAction, { orgId: half.id, op: "status", status: "ACTIVE" }, { plain: true });
  k.check("platformOrgAction", /aviso=incompleta/.test(r.redirect ?? ""), "una empresa a medias no se debía activar");
  await k.act(PLAT, P.platformOrgAction, { orgId: half.id, op: "status", status: "SUSPENDED" }, { plain: true });
  const h = await prisma.organization.findUniqueOrThrow({ where: { id: half.id } }), hs = h.settings as Any;
  k.check("platformOrgAction", h.status === "SUSPENDED" && hs.onboardingFailed === true && hs.company?.size === "1", "debía quedar suspendida, marcada como fallida y con su perfil");
  await k.act(PLAT, P.platformOrgAction, { orgId: half.id, op: "status", status: "ACTIVE" }, { plain: true });
  k.check("platformOrgAction", (await prisma.organization.findUniqueOrThrow({ where: { id: half.id } })).status === "SUSPENDED", "una creación fallida no se debía reactivar");
  await prisma.organization.delete({ where: { id: half.id } });

  // ── Plan ──
  await k.act(PLAT, P.platformOrgAction, { orgId: org, op: "plan", planKey: "growth" }, { plain: true });
  k.check("platformOrgAction", (await find()).subscription?.planKey === "growth", "debía cambiar de plan");
  await k.act(PLAT, P.platformOrgAction, { orgId: org, op: "plan", planKey: "growth" }, { plain: true });
  k.check("platformOrgAction", (await logs("org.plan")) === 1, "repetir el mismo plan no debía dejar otro registro");
  await k.act(PLAT, P.platformOrgAction, { orgId: org, op: "plan", planKey: "retirado" }, { plain: true, fails: /no está disponible/ });
  await k.act(PLAT, P.platformOrgAction, { orgId: org, op: "plan", planKey: "enterprise" }, { plain: true });

  // ── Funciones ──
  await k.act(PLAT, P.platformOrgAction, { orgId: org, op: "flag", flagKey: "import.xlsx", enabled: "0" }, { plain: true });
  k.check("platformOrgAction", !(await ctxAjeno())!.flags.has("import.xlsx") && (await k.ctx("dueno")).flags.has("import.xlsx"), "la función debía apagarse solo en esa empresa");
  await k.act(PLAT, P.platformOrgAction, { orgId: org, op: "flag", flagKey: "import.xlsx", enabled: "1" }, { plain: true });
  k.check("platformOrgAction", (await ctxAjeno())!.flags.has("import.xlsx"), "la función debía volver a encenderse");
  await k.act(PLAT, P.platformOrgAction, { orgId: org, op: "flag", flagKey: "nada", enabled: "1" }, { plain: true, fails: /Función desconocida/ });
  await k.act(PLAT, P.platformOrgAction, { orgId: org, op: "flag", flagKey: "import.xlsx", enabled: "si" }, { plain: true, fails: /inválido/ });

  // ── Condiciones ──
  const before = (await find()).settings as Any, seats = (await prisma.membership.count({ where: { organizationId: org, status: { not: "DISABLED" } } })) + 1;
  await k.act(PLAT, P.savePlatformTerms, { orgId: org, users: seats, storageMb: "5000", apiCallsPerDay: "", priceMonthly: "450000" });
  const s = (await find()).settings as Any;
  k.check("savePlatformTerms", (s.platformTerms?.users === seats && s.platformTerms?.priceMonthly === 450000 && !("apiCallsPerDay" in s.platformTerms)), `condiciones guardadas: ${JSON.stringify(s.platformTerms)}`);
  k.check("savePlatformTerms", Object.keys(before ?? {}).every((x) => x in s), "guardar condiciones no debía borrar otros ajustes");
  for (const bad of ["-1", "2.5", "abc", "3000000000"]) await k.act(PLAT, P.savePlatformTerms, { orgId: org, users: bad }, { fails: /Cupo de usuarios debe ser un número entero/ });
  await k.act(PLAT, P.savePlatformTerms, { users: "5" }, { fails: /Selecciona una organización/ });
  await k.act(PLAT, P.savePlatformTerms, { orgId: "no-existe", users: "5" }, { fails: /ya no está disponible/ });

  // ── Administradores (queda un solo cupo libre) ──
  const mail = `cliente@${k.org.slug}.local`;
  const a = await k.act(PLAT, P.addPlatformOrgAdmin, { orgId: org, email: mail.toUpperCase(), name: "Cliente Nuevo" });
  const made = await prisma.user.findUnique({ where: { email: mail }, include: { memberships: { include: { role: true } } } });
  k.check("addPlatformOrgAdmin", made?.mustChangePassword && made.memberships.length === 1 && made.memberships[0].role.key === "OWNER", "debía crear la cuenta como propietario y pedirle cambiar la contraseña");
  k.check("addPlatformOrgAdmin", made && await verifyPassword(a.ok?.split(": ").pop() ?? "", made.passwordHash), "la contraseña mostrada debía servir");
  await k.act(PLAT, P.addPlatformOrgAdmin, { orgId: org, email: mail }, { fails: /ya administra/ });
  await k.act(PLAT, P.addPlatformOrgAdmin, { orgId: org, email: `tercero@${k.org.slug}.local` }, { fails: /Cupo de usuarios completo/ });
  k.check("addPlatformOrgAdmin", !(await prisma.user.findUnique({ where: { email: `tercero@${k.org.slug}.local` } })), "sin cupo no debía quedar la cuenta creada");
  await k.act(PLAT, P.addPlatformOrgAdmin, { orgId: org, email: "sin-arroba" }, { fails: /correo electrónico válido/ });
  await k.act(PLAT, P.addPlatformOrgAdmin, { orgId: "no-existe", email: mail }, { fails: /no tiene un rol/ });
  const mem = made!.memberships[0];
  await k.act(PLAT, P.removePlatformOrgAdmin, { orgId: k.org.id, id: mem.id }, { plain: true });
  k.check("removePlatformOrgAdmin", (await prisma.membership.findUniqueOrThrow({ where: { id: mem.id } })).status === "ACTIVE", "con otra empresa seleccionada no debía quitar este acceso");
  await k.act(PLAT, P.removePlatformOrgAdmin, { orgId: org, id: mem.id }, { plain: true });
  k.check("removePlatformOrgAdmin", (await prisma.membership.findUniqueOrThrow({ where: { id: mem.id } })).status === "DISABLED" && !!(await prisma.user.findUnique({ where: { email: mail } })), "debía desactivar el acceso sin borrar la cuenta");
  const last = await prisma.membership.findFirstOrThrow({ where: { organizationId: org, userId: k.users.ajeno.id } });
  const lr = await k.act(PLAT, P.removePlatformOrgAdmin, { orgId: org, id: last.id }, { plain: true });
  k.check("removePlatformOrgAdmin", /ultimo-propietario/.test(lr.redirect ?? "") && !!(await ctxAjeno()), "no debía dejar la empresa sin propietario");
  await k.act(PLAT, P.addPlatformOrgAdmin, { orgId: org, email: mail });
  k.check("addPlatformOrgAdmin", (await prisma.membership.findUniqueOrThrow({ where: { id: mem.id } })).status === "ACTIVE", "volver a asignarlo debía reactivar su acceso, sin duplicarlo");
  await k.act(PLAT, P.savePlatformTerms, { orgId: org });

  // ── Claves de la API ──
  await k.act(PLAT, P.createPlatformApiKey, { orgId: org, name: "", scopes: ["crm.customers.read"] }, { fails: /Escribe un nombre/ });
  await k.act(PLAT, P.createPlatformApiKey, { orgId: org, name: "ERP" }, { fails: /al menos un permiso/ });
  await k.act(PLAT, P.createPlatformApiKey, { orgId: org, name: "ERP", scopes: ["org.users.manage"] }, { fails: /ya no está disponible/ });
  const kr = await k.act(PLAT, P.createPlatformApiKey, { orgId: org, name: "ERP", days: "30", scopes: ["crm.customers.read", "crm.customers.read"] });
  const key = await prisma.apiKey.findFirstOrThrow({ where: { organizationId: org, name: "ERP" } }), token = kr.ok?.split(": ").pop() ?? "";
  k.check("createPlatformApiKey", key.scopes.length === 1 && Math.round((key.expiresAt!.getTime() - Date.now()) / 864e5) === 30, "permisos sin repetir y vencimiento a 30 días");
  const { apiContext } = await import("@/lib/core/api-auth");
  const via = () => k.run("anonimo", () => apiContext(new Request("http://localhost/api/v1", { headers: { authorization: `Bearer ${token}` } })));
  k.check("createPlatformApiKey", (await via())?.orgId === org, "la clave mostrada debía abrir esa empresa");
  await k.act(PLAT, P.revokePlatformApiKey, { orgId: k.org.id, id: key.id }, { plain: true });
  k.check("revokePlatformApiKey", !!(await via()), "revocar desde otra empresa no debía afectarla");
  await k.act(PLAT, P.revokePlatformApiKey, { orgId: org, id: key.id }, { plain: true });
  await k.act(PLAT, P.revokePlatformApiKey, { orgId: org, id: key.id }, { plain: true });
  k.check("revokePlatformApiKey", !(await via()) && (await logs("org.api_key_revoked")) === 1, "la clave revocada debía dejar de servir y registrarse una sola vez");

  // ── Mi cuenta de administrador ──
  const me = "platcuenta" as Who, u = await persona(k, me, { admin: true }), next = "Zafiro-Lunar-72!";
  const row = () => prisma.user.findUniqueOrThrow({ where: { id: u.id } });
  const alive = async (who: Who) => { const { getSessionUser } = await import("@/lib/core/context"); return !!(await k.run(who, () => getSessionUser())); };
  k.jars.set("platviejo" as Who, new Map(k.jars.get(me)!));
  await k.act(me, C.changeAdminPassword, { current: "otra", next, confirm: next }, { fails: /actual no es correcta/ });
  await k.act(me, C.changeAdminPassword, { current: Kit.password, next, confirm: `${next}x` }, { fails: /confirmación no coincide/ });
  await k.act(me, C.changeAdminPassword, { current: Kit.password, next: Kit.password, confirm: Kit.password }, { fails: /distinta de la actual/ });
  await k.act(me, C.changeAdminPassword, { current: Kit.password, next: "corta", confirm: "corta" }, { fails: /al menos 10/ });
  // La sesión vieja debe ser de un segundo anterior al cambio (la marca de tiempo de la sesión va en segundos y el cambio resta 1 s)
  k.jars.get("platviejo" as Who)!.set("orkest_session", await vieja(u.id));
  await k.act(me, C.changeAdminPassword, { current: Kit.password, next, confirm: next });
  k.check("changeAdminPassword", await verifyPassword(next, (await row()).passwordHash) && (await alive(me)) && !(await alive("platviejo" as Who)), "debía cambiar la contraseña, seguir en este equipo y cerrar los demás");
  await k.act("dueno", C.changeAdminPassword, { current: Kit.password, next, confirm: next }, { fails: /404/ });

  await k.act(me, C.confirmAdminTwoFactor, { code: "123456" }, { fails: /Vuelve a empezar/ });
  await k.call(me, C.startAdminTwoFactor);
  k.check("startAdminTwoFactor", (await row()).totpSecret && !(await row()).totpEnabledAt, "debía preparar el código sin activarlo todavía");
  await k.call(me, C.cancelAdminTwoFactorSetup);
  k.check("cancelAdminTwoFactorSetup", !(await row()).totpSecret, "cancelar debía borrar la preparación");
  await k.call(me, C.startAdminTwoFactor);
  const secret = decryptSecret((await row()).totpSecret!), bad = () => String((Number(totpCode(secret)) + 1) % 1_000_000).padStart(6, "0");
  await k.act(me, C.confirmAdminTwoFactor, { code: bad() }, { fails: /no coincide/ });
  await k.act(me, C.confirmAdminTwoFactor, { code: totpCode(secret) });
  k.check("confirmAdminTwoFactor", (await row()).totpEnabledAt, "debía quedar activa");
  await k.call(me, C.startAdminTwoFactor); await k.call(me, C.cancelAdminTwoFactorSetup);
  k.check("startAdminTwoFactor", decryptSecret((await row()).totpSecret!) === secret, "ya activa, empezar o cancelar no debía cambiar el secreto");
  await k.act(me, C.disableAdminTwoFactor, { password: "otra", code: totpCode(secret) }, { fails: /no son correctos/ });
  await k.act(me, C.disableAdminTwoFactor, { password: next, code: "" }, { fails: /no son correctos/ });
  await k.act(me, C.disableAdminTwoFactor, { password: next, code: totpCode(secret) });
  k.check("disableAdminTwoFactor", !(await row()).totpSecret && !(await row()).totpEnabledAt, "debía quedar desactivada");

  const dev = async (who: string) => { const sess = await prisma.userSession.create({ data: { userId: u.id } }); k.jars.set(who as Who, new Map([["orkest_session", await signSession({ sub: u.id, sid: sess.id })]])); return sess; };
  const d1 = await dev("plat1"), foreign = await prisma.userSession.create({ data: { userId: k.users.dueno.id } });
  await dev("plat2");
  await k.act(me, C.revokeAdminDevice, { id: d1.id }, { plain: true });
  await k.act(me, C.revokeAdminDevice, { id: foreign.id }, { plain: true });
  k.check("revokeAdminDevice", !(await alive("plat1" as Who)) && (await alive("plat2" as Who)) && !(await prisma.userSession.findUniqueOrThrow({ where: { id: foreign.id } })).revokedAt, "debía cerrar solo ese equipo y nunca el de otra persona");
  await k.call(me, C.revokeOtherAdminDevices);
  k.check("revokeOtherAdminDevices", (await alive(me)) && !(await alive("plat2" as Who)), "debía cerrar los demás y dejar este");
  await prisma.userSession.delete({ where: { id: foreign.id } });
}

/** Cookie de sesión emitida hace un minuto (la firma real no deja elegir la hora de emisión). */
async function vieja(sub: string) {
  const { SignJWT } = await import("jose"), { authSecret } = await import("@/lib/core/auth");
  const now = Math.floor(Date.now() / 1000);
  return new SignJWT({}).setProtectedHeader({ alg: "HS256" }).setSubject(sub).setIssuedAt(now - 60).setExpirationTime(now + 3600).sign(authSecret());
}
