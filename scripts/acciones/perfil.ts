import { type Kit, load, plus } from "./kit";
import { prisma } from "@/lib/core/prisma";
import { signSession, verifyPassword } from "@/lib/core/auth";
import { decryptSecret, totpCode } from "@/lib/core/totp";

/** Zonas horarias que ofrece la lista de Mi perfil → Calendario (app/(app)/mi-perfil/page.tsx). */
const ZONES = ["America/Bogota", "America/Mexico_City", "America/Lima", "America/Guayaquil", "America/Panama", "America/Caracas", "America/Santiago", "America/Argentina/Buenos_Aires", "America/Sao_Paulo", "America/New_York", "America/Los_Angeles", "Europe/Madrid", "UTC"];

export async function run(k: Kit) {
  const P = await load("app/(app)/mi-perfil/actions.ts"), id = k.users.raso2.id, open = { open: true };
  const user = () => prisma.user.findUniqueOrThrow({ where: { id } });
  const nav = async (sid?: string) => new Map([["orkest_session", await signSession({ sub: id, org: k.org.id, sid })]]);

  // ── Encabezado ──
  await k.act("raso2", P.saveIdentity, { name: "Raso Dos", phone: "604 444 5566", mobile: "+57 300 123 4567" }, open);
  await k.act("raso2", P.saveIdentity, { name: "R" }, { fails: /entre 2 y 100/ });
  await k.act("raso2", P.saveIdentity, { name: "Raso Dos", phone: "llámame" }, { fails: /teléfonos/ });
  const anon = await k.act("anonimo", P.saveIdentity, { name: "Nadie" }, { open: true });
  k.check("saveIdentity", /login/.test(anon.redirect ?? ""), "sin sesión va al ingreso");
  let u = await user();
  k.check("saveIdentity", u.name === "Raso Dos" && u.phone === "604 444 5566" && u.mobile === "+57 300 123 4567", "nombre y teléfonos");

  // ── Preferencias ──
  await k.act("raso2", P.savePreferences, { defaultWarehouseId: k.wh2.id, signature: "Raso Dos\nOperario" }, open);
  const mem = () => k.db.membership.findFirstOrThrow({ where: { userId: id } });
  k.check("savePreferences", (await user()).signature === "Raso Dos\nOperario" && (await mem()).defaultWarehouseId === k.wh2.id, "firma y bodega");
  const otherWh = await k.other.db.warehouse.findFirstOrThrow();
  await k.act("raso2", P.savePreferences, { defaultWarehouseId: otherWh.id }, { fails: /no existe en esta empresa/ });
  await k.act("raso2", P.savePreferences, { defaultWarehouseId: "", signature: "" }, open);
  k.check("savePreferences", (await user()).signature === null && (await mem()).defaultWarehouseId === null, "se pueden vaciar");

  // ── Calendario ──
  for (const timezone of ["", ...ZONES]) await k.act("raso2", P.saveCalendar, { timezone, days: ["1", "2", "5"], start: "07:00", end: "16:00" }, open);
  await k.act("raso2", P.saveCalendar, { timezone: "America/Lima", days: ["1", "2", "5"], start: "07:00", end: "16:00" }, open);
  u = await user();
  const wh = u.workHours as { days: number[]; start: string; end: string };
  k.check("saveCalendar", u.timezone === "America/Lima" && wh.days.join() === "1,2,5" && wh.start === "07:00" && wh.end === "16:00", "zona y horario");
  await k.act("raso2", P.saveCalendar, { days: "1", start: "18:00", end: "08:00" }, { fails: /posterior a la de entrada/ });
  await k.act("raso2", P.saveCalendar, { timezone: "Marte/Base", days: "1", start: "08:00", end: "17:00" }, { fails: /no válida/ });

  // ── Privado ──
  const priv = { privateEmail: "raso2@correo.local", privatePhone: "3000000000", privateAddress: "Calle 5", city: "Itagüí", birthDate: "1991-06-07", emergencyContact: "Tía", emergencyRelation: "Tía", emergencyPhone: "3010000000" };
  await k.act("raso2", P.savePrivate, priv, open);
  const e = await k.db.employee.findUniqueOrThrow({ where: { id: k.emp.raso2.id } });
  k.check("savePrivate", e.privateEmail === priv.privateEmail && e.city === "Itagüí" && e.birthDate?.toISOString().slice(0, 10) === "1991-06-07" && Number(e.salaryAmount) === 2_500_000, "datos privados sin tocar el salario");
  await k.act("raso2", P.savePrivate, { ...priv, privateEmail: "malo" }, { fails: /correo personal/ });
  await k.act("raso2", P.savePrivate, { ...priv, birthDate: plus(5) }, { fails: /nacimiento/ });
  await k.act("ajeno", P.savePrivate, priv, { fails: /No tienes ficha/ });

  // ── Equipos ──
  const mk = () => prisma.userSession.create({ data: { userId: id, userAgent: "Prueba" } });
  const [here, a, b, c] = [await mk(), await mk(), await mk(), await mk()], foreign = await prisma.userSession.create({ data: { userId: k.users.raso.id } });
  k.jars.set("raso2", await nav(here.id));
  const dead = async (s: string) => !!(await prisma.userSession.findUniqueOrThrow({ where: { id: s } })).revokedAt;
  await k.act("raso2", P.revokeDevice, { id: a.id }, { plain: true, open: true });
  await k.act("raso2", P.revokeDevice, { id: foreign.id }, { plain: true, open: true });
  k.check("revokeDevice", (await dead(a.id)) && !(await dead(foreign.id)) && !(await dead(b.id)), "cierra solo el equipo elegido y nunca el de otra persona");
  await k.call("raso2", P.revokeOtherDevices, [], open);
  k.check("revokeOtherDevices", (await dead(b.id)) && (await dead(c.id)) && !(await dead(here.id)) && !(await dead(foreign.id)), "cierra los demás y conserva el actual");
  const old = k.jars.get("raso2")!;
  k.jars.set("raso2", await nav(b.id));
  k.check("revokeOtherDevices", !(await k.ctx("raso2")), "la sesión cerrada ya no entra");
  k.jars.set("raso2", old);

  // ── Contraseña ──
  const pw = (current: string, next: string, confirm = next) => ({ current, next, confirm });
  const { password } = (await import("./kit")).Kit, fresh = "Lluvia-Verde-4821";
  await k.act("raso2", P.changeOwnPassword, pw("equivocada", fresh), { fails: /actual no es correcta/ });
  await k.act("raso2", P.changeOwnPassword, pw(password, fresh, "otra"), { fails: /no coincide/ });
  await k.act("raso2", P.changeOwnPassword, pw(password, "corta1"), { fails: /al menos 10/ });
  await k.act("raso2", P.changeOwnPassword, pw(password, password), { fails: /distinta/ });
  await k.act("raso2", P.changeOwnPassword, pw(password, `${k.emp.raso2.documentNumber}-xy`), { fails: /documento/ });
  const d = await mk();
  await k.act("raso2", P.changeOwnPassword, pw(password, fresh), open);
  k.check("changeOwnPassword", (await verifyPassword(fresh, (await user()).passwordHash)) && (await dead(d.id)) && !!(await k.ctx("raso2")), "cambia, cierra los otros equipos y sigo adentro");

  // ── Dos pasos ──
  await k.act("raso2", P.confirmTwoFactor, { code: "123456" }, { fails: /Vuelve a empezar/ });
  await k.call("raso2", P.startTwoFactor, [], open);
  k.check("startTwoFactor", (await user()).totpSecret && !(await user()).totpEnabledAt, "secreto por confirmar");
  await k.call("raso2", P.cancelTwoFactorSetup, [], open);
  k.check("cancelTwoFactorSetup", !(await user()).totpSecret, "cancelar borra el secreto");
  await k.call("raso2", P.startTwoFactor, [], open);
  const secret = decryptSecret((await user()).totpSecret!), good = totpCode(secret);
  await k.act("raso2", P.confirmTwoFactor, { code: good === "000000" ? "111111" : "000000" }, { fails: /no coincide/ });
  await k.act("raso2", P.confirmTwoFactor, { code: `${good.slice(0, 3)} ${good.slice(3)}` }, open);
  k.check("confirmTwoFactor", (await user()).totpEnabledAt, "queda activa");
  await k.call("raso2", P.cancelTwoFactorSetup, [], open);
  await k.call("raso2", P.startTwoFactor, [], open);
  k.check("cancelTwoFactorSetup", decryptSecret((await user()).totpSecret!) === secret, "activa, no se cancela ni se cambia sin contraseña");
  await k.act("raso2", P.disableTwoFactor, { password: "mala" }, { fails: /no es correcta/ });
  await k.act("raso2", P.disableTwoFactor, { password: fresh }, open);
  k.check("disableTwoFactor", !(await user()).totpEnabledAt && !(await user()).totpSecret, "desactivada");

  // ── Claves API propias ──
  const key = (who: "dueno" | "admin", x: string) => k.db.apiKey.create({ data: { organizationId: k.org.id, name: "Mi clave", prefix: `${x}-${k.org.slug}`, keyHash: x, scopes: [], createdById: k.users[who].id } });
  const [mineK, other] = [await key("admin", "pa"), await key("dueno", "pd")];
  await k.act("admin", P.revokeOwnApiKey, { id: other.id }, { plain: true, open: true });
  k.check("revokeOwnApiKey", !(await k.db.apiKey.findUniqueOrThrow({ where: { id: other.id } })).revokedAt, "no elimina la clave de otra persona");
  await k.act("admin", P.revokeOwnApiKey, { id: mineK.id }, { plain: true, open: true });
  k.check("revokeOwnApiKey", (await k.db.apiKey.findUniqueOrThrow({ where: { id: mineK.id } })).revokedAt, "elimina la propia");
}
