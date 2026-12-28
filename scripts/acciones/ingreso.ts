import { prisma } from "@/lib/core/prisma";
import { verifyPassword } from "@/lib/core/auth";
import { getSessionUser } from "@/lib/core/context";
import { clearLoginFailures } from "@/lib/core/login-throttle";
import { encryptSecret, generateTotpSecret, totpCode } from "@/lib/core/totp";
import { nitDv } from "@/lib/apps/tax/nit";
import { type Fields, Kit, load, type Who } from "./kit";
import { persona, PLAT, plataforma } from "./plataforma";

type Any = any; // eslint-disable-line @typescript-eslint/no-explicit-any
const web = "navegador" as Who;

export async function run(k: Kit) {
  const L = await load("app/login/actions.ts"), N = await load("app/onboarding/actions.ts");
  const mail = (who: string) => `${who}@${k.org.slug}.local`, fresh = () => k.jars.set(web, new Map());
  const session = () => k.run(web, () => getSessionUser());
  // Todas las empresas simuladas comparten la misma dirección IP: se limpia el freno para no arrastrar intentos
  const calm = () => clearLoginFailures(["ip:127.0.0.1", "e:"]);
  const enter = (email: string, password: string, next = "", o: Any = {}) => k.act(web, L.login, { email, password, next }, { open: true, ...o });
  calm(); fresh();

  // ═══ Ingreso ═══
  await enter(mail("ventas"), "equivocada", "", { fails: /Credenciales inválidas/ });
  await enter(mail("nadie-existe"), Kit.password, "", { fails: /Credenciales inválidas/ });
  await enter("", "", "", { fails: /Credenciales inválidas/ });
  k.check("login", !(await session()), "un intento fallido no debía abrir sesión");
  let r = await enter(` ${mail("ventas").toUpperCase()} `, Kit.password);
  k.check("login", r.redirect === "/" && (await session())?.user.id === k.users.ventas.id && (await session())?.activeOrgId === k.org.id, `debía entrar a su empresa: ${r.redirect}`);
  for (const [next, to] of [["/crm/customers?q=a", "/crm/customers?q=a"], ["//otro.local", "/"], ["https://otro.local", "/"], ["/\\otro.local", "/"]]) {
    fresh(); r = await enter(mail("ventas"), Kit.password, next);
    k.check("login", r.redirect === to, `destino ${next}: ${r.redirect}`);
  }
  const before = await prisma.userSession.count({ where: { userId: k.users.ventas.id, revokedAt: null } }), jar = new Map(k.jars.get(web)!);
  r = await k.call(web, L.logout, [], { open: true });
  k.jars.set("copia" as Who, jar);
  k.check("logout", r.redirect === "/login" && !(await session()) && !(await k.run("copia" as Who, () => getSessionUser())) && (await prisma.userSession.count({ where: { userId: k.users.ventas.id, revokedAt: null } })) === before - 1, "salir debía cerrar la sesión también en el servidor");
  await k.call(web, L.logout, [], { open: true });

  // Varias empresas: elige con cuál; sin empresa: a crearla; empresa suspendida: no entra a ella
  await persona(k, "variasemp", { orgId: k.org.id, role: "SALES" }); await persona(k, "variasemp", { orgId: k.other.org.id, role: "SALES" });
  fresh(); k.check("login", (await enter(mail("variasemp"), Kit.password)).redirect === "/empresas", "con varias empresas debía elegir");
  fresh(); k.check("login", (await enter(mail("variasemp"), Kit.password, "/tasks")).redirect === "/tasks", "con un enlace concreto debía ir directo");
  const solo = await persona(k, "sinempresa");
  fresh(); k.check("login", (await enter(mail("sinempresa"), Kit.password)).redirect === "/onboarding/new", "sin empresa debía ir a crearla");
  process.env.WORKEZT_OPERATIONAL = "1";
  try { fresh(); await enter(mail("sinempresa"), Kit.password, "", { fails: /no tiene acceso a una empresa/ }); } finally { delete process.env.WORKEZT_OPERATIONAL; }
  await plataforma(k);
  for (const [next, to] of [["", "/platform"], ["/platform/cuenta", "/platform/cuenta"], ["/platform/../crm", "/platform"]]) { fresh(); r = await enter(mail(PLAT), Kit.password, next); k.check("login", r.redirect === to, `administrador de Workezt con ${next}: ${r.redirect}`); }

  // Freno: 8 fallos bloquean ese correo, incluso con la clave correcta
  calm(); await persona(k, "frenada", { orgId: k.org.id });
  for (let i = 0; i < 8; i++) { await enter(mail("frenada"), "mala", "", { fails: /Credenciales inválidas/ }); calm(); }
  await enter(mail("frenada"), Kit.password, "", { fails: /Demasiados intentos/ });
  clearLoginFailures([`e:${mail("frenada")}`]); calm();
  fresh(); k.check("login", (await enter(mail("frenada"), Kit.password)).redirect === "/", "pasado el bloqueo debía entrar");

  // ═══ Segundo paso ═══
  const secret = generateTotpSecret(), t = await persona(k, "dospasos", { orgId: k.org.id, role: "SALES" });
  await prisma.user.update({ where: { id: t.id }, data: { totpSecret: encryptSecret(secret), totpEnabledAt: new Date() } });
  fresh(); await k.act(web, L.verifySecondFactor, { code: totpCode(secret) }, { fails: /se agotó/ });
  r = await enter(mail("dospasos"), Kit.password, "/tasks");
  k.check("login", r.redirect === "/login/verificar" && !(await session()), "debía pedir el código sin abrir sesión");
  const wrong = String((Number(totpCode(secret)) + 1) % 1_000_000).padStart(6, "0");
  await k.act(web, L.verifySecondFactor, { code: wrong }, { fails: /no es correcto/ });
  await k.act(web, L.verifySecondFactor, { code: "" }, { fails: /no es correcto/ });
  // «nadie» no tiene la espera del segundo paso: se le niega
  r = await k.act(web, L.verifySecondFactor, { code: totpCode(secret) });
  k.check("verifySecondFactor", r.redirect === "/tasks" && (await session())?.user.id === t.id, "con el código debía entrar al enlace pedido");
  await k.act(web, L.verifySecondFactor, { code: totpCode(secret) }, { fails: /se agotó/ });

  // ═══ Crear empresa ═══
  const nit = "901234567", name = `Nueva ${k.org.slug}`;
  const base: Fields = {
    name, size: "2-10", description: "Fabricamos muebles a la medida", foundedYear: "2015", color: "#0e7490", email: "hola@nueva.local", phone: "601 345 6789", address: "Calle 1 # 2-3", department: "Antioquia", cityName: "Medellín", cityCode: "05001",
    website: "nueva.local", personType: "JURIDICA", idType: "31", idNumber: "901.234.567", legalName: "Nueva S.A.S.", vatRegime: "RESPONSABLE_IVA", ciiu: "3110", responsibilities: ["O-15", "R-99-PN"], vatPeriod: "CUATRIMESTRAL",
    template: k.org.templateKey ?? "services", operations: ["store", "machines"], goals: ["sell", "cash"],
  };
  const me = "sinempresa" as Who, orgs = () => prisma.organization.count({ where: { name: { startsWith: name } } });
  let e = await k.act(me, N.createOrganization, { ...base, name: "", email: "x", goals: [] }, { fails: /Revisa estos datos/ });
  k.check("createOrganization", ["name", "email", "goals"].every((f) => e.errors?.[f]) && Object.keys(e.errors ?? {}).length === 3, `errores por campo: ${JSON.stringify(e.errors)}`);
  for (const [f, v, re] of [["cityCode", "12", /DANE/], ["ciiu", "1", /CIIU/], ["website", "hola mundo", /sitio web/], ["template", "nada", /tipo de negocio/], ["department", "Narnia", /departamento/], ["idNumber", "12", /NIT/], ["size", "9", /tamaño/]] as [string, string, RegExp][]) await k.act(me, N.createOrganization, { ...base, [f]: v }, { fails: re });
  k.check("createOrganization", (await orgs()) === 0, "un formulario con errores no debía crear nada");
  const an = await k.act("anonimo", N.createOrganization, base, { open: true });
  k.check("createOrganization", an.redirect === "/login" && (await orgs()) === 0, "sin sesión debía mandar a ingresar");

  r = await k.act(me, N.createOrganization, base, { open: true });
  const created = (id: string) => prisma.organization.findFirstOrThrow({ where: { name, memberships: { some: { userId: id } } }, include: { modules: true, memberships: { include: { role: true } }, roles: true, subscription: true } });
  const o = await created(solo.id), rut = await prisma.fiscalProfile.findFirstOrThrow({ where: { organizationId: o.id, partnerType: "org" } }), on = new Set(o.modules.filter((m) => m.enabled).map((m) => m.moduleKey));
  k.check("createOrganization", r.redirect === "/" && o.status === "ACTIVE" && o.memberships.length === 1 && o.memberships[0].role.key === "OWNER" && o.roles.length >= 11, `empresa creada: ${o.status}`);
  k.check("createOrganization", o.taxId === `${nit}-${nitDv(nit)}` && rut.idNumber === nit && rut.legalName === "Nueva S.A.S." && rut.vatPeriod === "CUATRIMESTRAL" && rut.responsibilities.join() === "O-15", `RUT: ${JSON.stringify([o.taxId, rut.idNumber, rut.vatPeriod, rut.responsibilities])}`);
  const c = (o.settings as Any).company;
  k.check("createOrganization", on.has("pos") && on.has("maintenance") && c.website === "https://nueva.local" && c.foundedYear === 2015 && c.goals.join() === "sell,cash", "debía activar las apps de sus respuestas y guardar el perfil");
  k.check("createOrganization", (await k.ctx(me)).orgId === o.id, "debía quedar dentro de la empresa nueva");

  // El administrador de Workezt la crea para un cliente (dos veces con el mismo nombre y correo: contraseña nueva, otra empresa)
  const client: Fields = { ...base, personType: "NATURAL", idType: "13", idNumber: "1.020.304.050", legalName: "Ana Prueba", vatRegime: "SIMPLE", responsibilities: ["R-99-PN"], operations: [], ownerName: "Ana Prueba", ownerEmail: mail("anaprueba").toUpperCase() };
  await k.act(PLAT, N.createOrganization, { ...client, ownerEmail: "" }, { fails: /correo del administrador/ });
  await k.act(PLAT, N.createOrganization, { ...client, ownerName: "" }, { fails: /nombre del administrador/ });
  await k.act(PLAT, N.createOrganization, { ...client, ownerEmail: mail(PLAT) }, { fails: /administrador de Workezt/ });
  k.check("createOrganization", (await orgs()) === 1, "los intentos con error no debían dejar empresas");
  e = await k.act(PLAT, N.createOrganization, client, { open: true });
  const ana = await prisma.user.findUniqueOrThrow({ where: { email: mail("anaprueba") } }), o2 = await created(ana.id);
  const rut2 = await prisma.fiscalProfile.findFirstOrThrow({ where: { organizationId: o2.id, partnerType: "org" } });
  k.check("createOrganization", o2.memberships.length === 1 && o2.slug !== o.slug && ana.mustChangePassword && await verifyPassword(e.ok?.split(": ").pop() ?? "", ana.passwordHash), "el propietario debía ser solo el cliente, con la contraseña mostrada");
  k.check("createOrganization", o2.taxId === "1020304050" && rut2.responsibilities.join() === "O-47" && rut2.idType === "13", `persona natural en régimen simple: ${JSON.stringify([o2.taxId, rut2.responsibilities])}`);
  k.check("createOrganization", (await prisma.platformAuditLog.count({ where: { targetOrg: o2.id, action: "org.created" } })) === 1, "debía quedar en la auditoría de la plataforma");
  calm(); clearLoginFailures([`e:${mail(PLAT)}`]);
}
