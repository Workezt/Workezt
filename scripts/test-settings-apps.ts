import "dotenv/config";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { prisma } from "@/lib/core/prisma";
import { tenantDb } from "@/lib/core/db";
import { signSession } from "@/lib/core/auth";
import { nitDv } from "@/lib/apps/tax/nit";
import { ensureBaseRoles, enableModules } from "@/lib/templates/apply";
import type { ExecContext } from "@/lib/core/context";

/**
 * Ajustes y Aplicaciones, de punta a punta contra la app local (next dev): carga cada pantalla con dueño,
 * administrador limitado y usuario sin permisos, y ejecuta las acciones reales del servidor
 * (usuarios, roles, empresa, apariencia, aplicaciones, auditoría y API).
 * Requiere la app corriendo: BASE=http://localhost:3123 por defecto.
 */
const BASE = process.env.SETTINGS_TEST_BASE ?? "http://localhost:3123";
const SLUG = "test-settings-apps", SLUG_B = "test-settings-apps-b", DOMAIN = "test-settings-apps.local";
const mail = (n: string) => `${n}@${DOMAIN}`;
const PLAN = "test-settings-apps-plan";

async function cleanup() {
  for (const slug of [SLUG, SLUG_B]) {
    const org = await prisma.organization.findUnique({ where: { slug } });
    if (!org) continue;
    const w = { where: { organizationId: org.id } };
    for (const del of [
      () => prisma.auditLog.deleteMany(w), () => prisma.domainEvent.deleteMany(w), () => prisma.notification.deleteMany(w),
      () => prisma.apiKey.deleteMany(w), () => prisma.webhookEndpoint.deleteMany(w), () => prisma.workflow.deleteMany(w), () => prisma.automation.deleteMany(w),
      () => prisma.membership.deleteMany(w), () => prisma.role.deleteMany(w), () => prisma.organizationModule.deleteMany(w), () => prisma.sequence.deleteMany(w),
      () => prisma.fiscalProfile.deleteMany(w), () => prisma.withholdingConcept.deleteMany(w), () => prisma.accountingConfig.deleteMany(w), () => prisma.account.deleteMany(w),
      () => prisma.journal.deleteMany(w), () => prisma.tax.deleteMany(w), () => prisma.paymentTerm.deleteMany(w), () => prisma.subscription.deleteMany(w),
    ]) await del().catch(() => undefined);
    await prisma.organization.delete({ where: { id: org.id } });
  }
  await prisma.subscription.deleteMany({ where: { planKey: PLAN } });
  await prisma.plan.deleteMany({ where: { key: PLAN } });
  const users = await prisma.user.findMany({ where: { email: { endsWith: `@${DOMAIN}` } }, select: { id: true } });
  await prisma.userSession.deleteMany({ where: { userId: { in: users.map((u) => u.id) } } });
  await prisma.user.deleteMany({ where: { id: { in: users.map((u) => u.id) } } });
}

// ───────── Cliente HTTP: páginas y acciones del servidor ─────────
async function page(tok: string, path: string) {
  const r = await fetch(BASE + path, { headers: { cookie: `orkest_session=${tok}` }, redirect: "manual" });
  const body = await r.text();
  return { status: r.status, body, location: r.headers.get("location") ?? "", broken: /Application error|__next_error__/.test(body) && (r.status === 200 || r.status >= 500) };
}

function actionId(file: string, name: string) {
  const man = JSON.parse(readFileSync(".next/dev/server/server-reference-manifest.json", "utf8")).node as Record<string, { filename: string; exportedName: string }>;
  const id = Object.keys(man).find((k) => man[k].exportedName === name && man[k].filename === file);
  if (!id) throw new Error(`No encontré la acción ${name} en ${file}: carga primero la pantalla que la usa`);
  return id;
}

type Result = { ok?: string; error?: string } | undefined;
/** Llama una acción (prevState, FormData) tal como lo hace el navegador. Devuelve su resultado o el error lanzado. */
async function act(tok: string, path: string, name: string, fields: Record<string, string | string[]>, file = "app/(app)/settings/actions.ts"): Promise<Result> {
  const fd = new FormData();
  for (const [k, v] of Object.entries(fields)) for (const x of [v].flat()) fd.append(`_1_${k}`, x);
  fd.append("0", JSON.stringify(["$undefined", "$K1"]));
  return send(tok, path, actionId(file, name), fd);
}
async function send(tok: string, path: string, id: string, body: FormData | string): Promise<Result> {
  const r = await fetch(BASE + path, { method: "POST", headers: { cookie: `orkest_session=${tok}`, "Next-Action": id, Accept: "text/x-component", ...(typeof body === "string" ? { "Content-Type": "text/plain;charset=UTF-8" } : {}) }, body });
  const text = await r.text();
  const line = text.split("\n").reverse().find((l) => /^1:[{"]/.test(l));
  if (!line) return { error: `HTTP ${r.status}: ${text.slice(0, 200)}` };
  const v = JSON.parse(line.slice(2));
  if (v === "$undefined") return undefined;
  if (typeof v === "object" && v && "digest" in v) return { error: String(v.message ?? "error del servidor") };
  return v;
}
const okR = (r: Result, msg: string) => assert.ok(!r?.error, `${msg}: ${r?.error}`);
const errR = (r: Result, re: RegExp, msg: string) => assert.match(r?.error ?? "(sin error)", re, msg);

async function main() {
  await cleanup();
  const health = await fetch(`${BASE}/login`).catch(() => null);
  if (!health) throw new Error(`La app no responde en ${BASE}. Arranca next dev antes de esta prueba.`);

  // ───────── Empresa de prueba: dueño, segundo dueño, admin limitado, usuario sin permisos, comercial y admin de plataforma ─────────
  const o = await prisma.organization.create({ data: { slug: SLUG, name: "Ajustes de prueba", status: "ACTIVE", timezone: "America/Bogota", settings: { platformTerms: { users: 6 } } } });
  const b = await prisma.organization.create({ data: { slug: SLUG_B, name: "Otra empresa", status: "ACTIVE" } });
  const base: ExecContext = { orgId: o.id, db: tenantDb(o.id), actorId: null };
  try {
    await ensureBaseRoles(base);
    await enableModules(base, ["crm", "products", "sales", "inventory"]);
    const roles = Object.fromEntries((await base.db.role.findMany()).map((r) => [r.key, r]));
    const LIMITED = await base.db.role.create({ data: { organizationId: o.id, key: "LIMITED", name: "Admin limitado", permissions: ["org.users.manage", "org.roles.manage", "org.settings.manage", "org.modules.manage", "audit.read", "crm.*", "deny:export"] } });
    const CHILD = await base.db.role.create({ data: { organizationId: o.id, key: "CHILD", name: "Solo CRM", permissions: ["crm.customers.read", "deny:export"] } });
    const NONE = await base.db.role.create({ data: { organizationId: o.id, key: "NONE", name: "Sin acceso", permissions: ["deny:export"] } });
    const people = [["owner", roles.OWNER.id], ["owner2", roles.OWNER.id], ["lim", LIMITED.id], ["nobody", NONE.id], ["sales", roles.SALES.id], ["padmin", roles.OWNER.id]] as const;
    const U: Record<string, { id: string; membershipId: string }> = {};
    for (const [n, roleId] of people) {
      const u = await prisma.user.create({ data: { email: mail(n), name: n, passwordHash: "x", isPlatformAdmin: n === "padmin" } });
      const m = await prisma.membership.create({ data: { organizationId: o.id, userId: u.id, roleId } });
      U[n] = { id: u.id, membershipId: m.id };
    }
    const T: Record<string, string> = {};
    for (const n of Object.keys(U)) T[n] = await signSession({ sub: U[n].id, org: o.id });
    // Registro de otra empresa: nunca debe aparecer en la auditoría de esta
    await prisma.auditLog.create({ data: { organizationId: b.id, action: "FugaOtraEmpresa", entityType: "customer", entityId: "leak-b", changes: { name: "Cliente secreto B" } } });
    // Registro con un nombre que Excel abriría como fórmula
    await prisma.auditLog.create({ data: { organizationId: o.id, action: "delete", entityType: "customer", entityId: "gone-1", changes: { name: "=HYPERLINK(\"http://x\";\"clic\")" } } });

    // ───────── 1. Pantallas con dueño, admin limitado y usuario sin permisos ─────────
    const routes = ["/settings", "/settings/appearance", "/settings/users", "/settings/roles", "/settings/roles?new=1", "/settings/modules", "/settings/audit",
      "/settings/audit?desde=2026-02-31&hasta=x&pagina=99999999999999999999", "/settings/audit?area=ventas&usuario=sistema&q=%3D1", "/settings/integrations", "/aplicaciones/comercial", "/aplicaciones/administracion"];
    let loaded = 0;
    for (const who of ["owner", "lim", "nobody"]) {
      for (const r of routes) {
        const p = await page(T[who], r);
        assert.ok(!p.broken && p.status < 500, `${who} ${r}: HTTP ${p.status} con error`);
        const settingsPage = r.startsWith("/settings");
        if (r === "/settings/integrations") assert.ok(p.status === 404 || p.status === 307, `${who} no es del equipo Workezt: API y webhooks no existe para él (HTTP ${p.status})`);
        else if (who === "nobody" && settingsPage) assert.ok(p.status === 307 || /forbidden/.test(p.location) || /NEXT_REDIRECT;[^;]*;\/forbidden/.test(p.body), `${who} ${r} debía ir a /forbidden (HTTP ${p.status})`);
        else assert.equal(p.status, 200, `${who} ${r}`);
        loaded++;
      }
    }
    const pa = await page(T.padmin, "/settings/integrations");
    assert.equal(pa.status, 200, "el admin de plataforma sí ve API y webhooks");
    assert.ok((await page(T.lim, "/settings/users")).body.includes("Sin acceso"), "el admin limitado ve la lista de usuarios");
    console.log(`1. ${loaded + 1} cargas de pantalla sin errores (dueño, admin limitado, sin permisos, admin de plataforma)`);

    // ───────── 2. Invitar: cupo, rol Propietario y escalamiento ─────────
    errR(await act(T.lim, "/settings/users", "inviteUser", { email: mail("x1"), roleId: CHILD.id }), /Cupo de usuarios completo/, "cupo lleno");
    errR(await act(T.nobody, "/settings/users", "inviteUser", { email: mail("x1"), roleId: CHILD.id }), /Permiso requerido/, "sin permiso no invita");
    okR(await act(T.owner, "/settings/users", "updateMembershipResult", { id: U.sales.membershipId, status: "DISABLED" }), "el dueño desactiva al comercial");
    errR(await act(T.lim, "/settings/users", "inviteUser", { email: mail("x1"), roleId: roles.OWNER.id }), /Solo un propietario/, "limitado no asigna Propietario");
    errR(await act(T.lim, "/settings/users", "inviteUser", { email: mail("x1"), roleId: roles.ADMIN.id }), /más acceso que el tuyo/, "limitado no asigna Administrador");
    errR(await act(T.lim, "/settings/users", "inviteUser", { email: "no-es-correo", roleId: CHILD.id }), /correo electrónico válido/, "correo inválido");
    errR(await act(T.lim, "/settings/users", "inviteUser", { email: mail("x1"), roleId: "rol-que-no-existe" }), /obligatorios/, "rol inexistente");
    // Un rol de otra empresa no se puede usar
    const foreignRole = await prisma.role.create({ data: { organizationId: b.id, key: "FOREIGN", name: "Ajeno", permissions: [] } });
    errR(await act(T.lim, "/settings/users", "inviteUser", { email: mail("x1"), roleId: foreignRole.id }), /obligatorios/, "rol de otra empresa");
    const inv = await act(T.lim, "/settings/users", "inviteUser", { email: mail("x1"), name: "Nuevo", roleId: CHILD.id });
    assert.match(inv?.ok ?? "", /Contraseña temporal/, `invitación: ${inv?.error}`);
    errR(await act(T.lim, "/settings/users", "inviteUser", { email: mail("x1"), roleId: CHILD.id }), /Cupo|ya pertenece/, "no se repite");
    errR(await act(T.owner, "/settings/users", "updateMembershipResult", { id: U.sales.membershipId, status: "ACTIVE" }), /Cupo de usuarios completo/, "reactivar exige cupo");
    console.log("2. Invitar: cupo respetado, sin Propietario ni Administrador para el limitado, correo y rol validados, reactivar exige cupo");

    // ───────── 3. Cambiar rol, desactivar: sin autoservicio ni escalamiento ─────────
    errR(await act(T.lim, "/settings/users", "updateMembershipResult", { id: U.lim.membershipId, status: "DISABLED" }), /tu propio acceso/, "no se desactiva a sí mismo");
    errR(await act(T.owner, "/settings/users", "updateMembershipResult", { id: U.owner.membershipId, roleId: CHILD.id }), /tu propio acceso/, "el dueño no se quita a sí mismo");
    errR(await act(T.lim, "/settings/users", "updateMembershipResult", { id: U.owner.membershipId, status: "DISABLED" }), /propietario/, "limitado no toca al dueño");
    errR(await act(T.lim, "/settings/users", "updateMembershipResult", { id: U.nobody.membershipId, roleId: roles.OWNER.id }), /Solo un propietario/, "limitado no promueve a Propietario");
    errR(await act(T.lim, "/settings/users", "updateMembershipResult", { id: U.nobody.membershipId, roleId: roles.ADMIN.id }), /más acceso/, "limitado no promueve a Administrador");
    errR(await act(T.lim, "/settings/users", "updateMembershipResult", { id: U.nobody.membershipId, status: "BORRADO" }), /inválido/, "estado inválido");
    okR(await act(T.lim, "/settings/users", "updateMembershipResult", { id: U.nobody.membershipId, roleId: CHILD.id }), "limitado asigna un rol menor");
    assert.equal((await base.db.membership.findUniqueOrThrow({ where: { id: U.nobody.membershipId } })).roleId, CHILD.id);
    okR(await act(T.owner, "/settings/users", "updateMembershipResult", { id: U.owner2.membershipId, status: "DISABLED" }), "un dueño desactiva a otro dueño");
    const owners = await base.db.membership.count({ where: { status: "ACTIVE", role: { key: "OWNER" } } });
    assert.ok(owners >= 1, "la empresa siempre conserva un dueño activo");
    console.log("3. Cambiar rol/estado: nadie se modifica a sí mismo, el limitado no escala, la empresa conserva dueño");

    // ───────── 4. Permisos individuales ─────────
    const custom = (fields: Record<string, string | string[]>) => act(T.lim, "/settings/users", "saveMemberPermissions", { id: U.nobody.membershipId, roleId: CHILD.id, ...fields });
    errR(await custom({ "lvl:sales.quotes": "write" }), /No puedes otorgar/, "no otorga ventas (no las tiene)");
    errR(await custom({ permissions: "integrations.manage" }), /No puedes otorgar/, "no otorga integraciones");
    // Debe heredar sus restricciones (deny:export) a quien personaliza
    errR(await custom({ "lvl:crm.customers": "write" }), /restricciones/, "no puede quitar su restricción de exportar");
    okR(await custom({ "lvl:crm.customers": "write", permissions: "deny:export" }), "otorga lo que tiene, con su restricción");
    const after = await base.db.membership.findUniqueOrThrow({ where: { id: U.nobody.membershipId } });
    assert.ok(Array.isArray(after.permissionsOverride) && (after.permissionsOverride as string[]).includes("crm.customers.write"));
    errR(await act(T.lim, "/settings/users", "saveMemberPermissions", { id: U.lim.membershipId, roleId: LIMITED.id, permissions: "*" }), /no se puede personalizar/, "no se personaliza a sí mismo");
    errR(await act(T.lim, "/settings/users", "saveMemberPermissions", { id: U.owner.membershipId, roleId: roles.OWNER.id }), /no se puede personalizar/, "no personaliza al dueño");
    okR(await custom({ mode: "inherit" }), "restaurar permisos del perfil");
    assert.equal((await base.db.membership.findUniqueOrThrow({ where: { id: U.nobody.membershipId } })).permissionsOverride, null);
    console.log("4. Permisos personales: solo lo que el administrador tiene, con sus restricciones; nunca a sí mismo ni al dueño");

    // ───────── 5. Restablecer contraseña ─────────
    errR(await act(T.lim, "/settings/users", "resetMemberPassword", { id: U.owner.membershipId }), /propietario/, "no restablece al dueño");
    errR(await act(T.lim, "/settings/users", "resetMemberPassword", { id: U.lim.membershipId }), /tu propia contraseña/, "no a sí mismo");
    errR(await act(T.owner, "/settings/users", "resetMemberPassword", { id: U.padmin.membershipId }), /otra organización/, "no a un admin de plataforma");
    const reset = await act(T.lim, "/settings/users", "resetMemberPassword", { id: U.nobody.membershipId });
    assert.match(reset?.ok ?? "", /Contraseña temporal/, `reset: ${reset?.error}`);
    const oldSession = await page(T.nobody, "/settings/modules");
    assert.ok(oldSession.status !== 200 || /login/.test(oldSession.location), "la sesión anterior queda cerrada");
    await new Promise((r) => setTimeout(r, 1100));
    T.nobody = await signSession({ sub: U.nobody.id, org: o.id });
    console.log("5. Restablecer contraseña: no al dueño, ni a sí mismo, ni a cuentas compartidas; cierra la sesión anterior");

    // ───────── 6. Roles ─────────
    errR(await act(T.lim, "/settings/roles", "saveRole", { name: "Todo poderoso", "lvl:sales.quotes": "write" }), /No puedes otorgar/, "no crea roles con más poder");
    errR(await act(T.lim, "/settings/roles", "saveRole", { name: "Sin restricción", "lvl:crm.customers": "read" }), /restricciones/, "el rol nuevo hereda su restricción");
    okR(await act(T.lim, "/settings/roles", "saveRole", { name: "Vendedor externo", "lvl:crm.customers": "read", permissions: "deny:export" }), "crea un rol dentro de su alcance");
    const ext = await base.db.role.findFirstOrThrow({ where: { key: "VENDEDOR_EXTERNO" } });
    errR(await act(T.lim, "/settings/roles", "saveRole", { name: "Vendedor externo", permissions: "deny:export" }), /Ya existe/, "clave repetida");
    errR(await act(T.lim, "/settings/roles", "saveRole", { id: roles.ADMIN.id, name: "Admin" }), /más acceso/, "no edita Administrador");
    errR(await act(T.owner, "/settings/roles", "saveRole", { id: roles.OWNER.id, name: "Dueño" }), /no se puede modificar/, "Propietario intocable");
    errR(await act(T.lim, "/settings/roles", "saveRole", { id: LIMITED.id, name: "Admin limitado", permissions: ["org.users.manage", "deny:export"] }), /tu propio rol/, "no se quita gestionar roles");
    errR(await act(T.lim, "/settings/roles", "deleteRole", { id: roles.VIEWER.id }), /roles base/, "no borra roles base");
    errR(await act(T.owner, "/settings/roles", "deleteRole", { id: roles.OWNER.id }), /roles base/, "no borra Propietario");
    errR(await act(T.lim, "/settings/roles", "deleteRole", { id: CHILD.id }), /Reasigna primero/, "no borra un rol en uso");
    errR(await act(T.lim, "/settings/roles", "deleteRole", { id: foreignRole.id }), /no encontrado|no pertenece/, "no borra roles de otra empresa");
    errR(await act(T.nobody, "/settings/roles", "deleteRole", { id: ext.id }), /Permiso requerido/, "sin permiso no borra");
    okR(await act(T.lim, "/settings/roles", "deleteRole", { id: ext.id }), "borra un rol sin uso");
    assert.equal(await base.db.role.count({ where: { id: ext.id } }), 0);
    assert.equal(await prisma.role.count({ where: { id: foreignRole.id } }), 1);
    console.log("6. Roles: crear/editar/borrar dentro del alcance; base, Propietario y roles en uso protegidos");

    // ───────── 7. Empresa y apariencia ─────────
    const nit = "900123456", dv = nitDv(nit), wrong = String((Number(dv) + 1) % 10);
    errR(await act(T.lim, "/settings", "saveCompany", { name: "Ajustes", taxId: `${nit}-${wrong}` }), /dígito de verificación/, "DV incorrecto");
    errR(await act(T.lim, "/settings", "saveCompany", { name: "Ajustes", taxId: "NIT-ABC" }), /solo números/, "NIT con letras");
    errR(await act(T.lim, "/settings", "saveCompany", { name: "" }), /nombre/, "nombre obligatorio");
    errR(await act(T.lim, "/settings", "saveCompany", { name: "Ajustes", currency: "XYZ" }), /moneda/, "moneda fuera de la lista");
    errR(await act(T.nobody, "/settings", "saveCompany", { name: "Hackeada" }), /Permiso requerido/, "sin permiso");
    okR(await act(T.lim, "/settings", "saveCompany", { name: "Ajustes S.A.S.", legalName: "Ajustes de prueba S.A.S.", taxId: `900.123.456-${dv}` }), "guardar empresa");
    const saved = await prisma.organization.findUniqueOrThrow({ where: { id: o.id } });
    assert.equal(saved.taxId, `${nit}-${dv}`, "NIT normalizado");
    assert.equal(saved.name, "Ajustes S.A.S.");

    await page(T.owner, "/settings/appearance");
    const look = actionId("app/(app)/settings/appearance/actions.ts", "saveAppearance");
    const appearance = (logoUrl: string, theme: unknown = {}, tok = T.lim) => send(tok, "/settings/appearance", look, JSON.stringify([{ theme, displayName: "Mi marca", logoUrl }]));
    for (const bad of ["javascript:alert(1)", "//evil.example/logo.png", "http://inseguro.example/logo.png", "https://x.example/a b.png", "data:text/html,<script>"]) {
      errR(await appearance(bad), /https:\/\//, `logo rechazado: ${bad}`);
    }
    errR(await appearance("https://cdn.example/logo.png", {}, T.nobody), /Permiso requerido/, "sin permiso no cambia la apariencia");
    okR(await appearance("https://cdn.example/logo.png", { primary: "#123456", accent: "red;}body{x", iconPack: "classic", iconSize: "xl", canvas: "dots" }), "guardar apariencia");
    const branding = (await prisma.organization.findUniqueOrThrow({ where: { id: o.id } })).branding as { logoUrl?: string; theme: Record<string, string> };
    assert.equal(branding.logoUrl, "https://cdn.example/logo.png");
    assert.equal(branding.theme.primary, "#123456");
    assert.match(branding.theme.accent, /^#[0-9a-f]{6}$/i, "color inválido → color por defecto");
    assert.equal(branding.theme.iconPack, "area", "forma de íconos fija Workezt 3D");
    assert.equal(branding.theme.iconSize, "md", "tamaño inválido → md");
    assert.equal(branding.theme.canvas, "dots");
    console.log("7. Empresa (NIT con dígito de verificación, nombre, moneda) y apariencia normalizada con logo solo https");

    // ───────── 8. Aplicaciones: dependencias y rutas apagadas ─────────
    errR(await act(T.lim, "/settings/modules", "toggleModule", { key: "crm" }), /la usan: .*/, "no se apaga CRM mientras Ventas lo usa");
    errR(await act(T.lim, "/settings/modules", "toggleModule", { key: "documents" }), /no está disponible/, "app planeada");
    errR(await act(T.lim, "/settings/modules", "toggleModule", { key: "no-existe" }), /no está disponible/, "app inexistente");
    errR(await act(T.nobody, "/settings/modules", "toggleModule", { key: "sales" }), /Permiso requerido/, "sin permiso");
    assert.equal((await page(T.owner, "/sales/quotes")).status, 200, "ventas abre activa");
    okR(await act(T.lim, "/settings/modules", "toggleModule", { key: "sales" }), "apagar ventas");
    for (const r of ["/sales/quotes", "/sales/orders"]) assert.equal((await page(T.owner, r)).status, 404, `${r} no abre con la app apagada`);
    assert.ok(!(await page(T.owner, "/aplicaciones/comercial")).body.includes('href="/sales'), "el lanzador ya no muestra Ventas");
    okR(await act(T.lim, "/settings/modules", "toggleModule", { key: "accounting" }), "encender contabilidad");
    const on = new Set((await base.db.organizationModule.findMany({ where: { enabled: true } })).map((m) => m.moduleKey));
    assert.ok(on.has("accounting") && on.has("invoicing"), "encender una app enciende sus dependencias");
    okR(await act(T.lim, "/settings/modules", "toggleModule", { key: "sales" }), "volver a encender ventas");
    assert.equal((await page(T.owner, "/sales/quotes")).status, 200);
    console.log("8. Aplicaciones: dependencias respetadas al apagar y encender; rutas de una app apagada dan 404");

    // ───────── 8b. Plan: no se encienden apps que el plan no incluye ─────────
    await prisma.plan.upsert({ where: { key: PLAN }, update: { modules: ["crm", "products", "sales", "inventory", "invoicing", "accounting", "appraisals"] }, create: { key: PLAN, name: "Plan de prueba", modules: ["crm", "products", "sales", "inventory", "invoicing", "accounting", "appraisals"] } });
    await prisma.subscription.create({ data: { organizationId: o.id, planKey: PLAN, status: "ACTIVE" } });
    errR(await act(T.lim, "/settings/modules", "toggleModule", { key: "hr" }), /no está incluida en tu plan Plan de prueba/, "app fuera del plan");
    errR(await act(T.lim, "/settings/modules", "toggleModule", { key: "appraisals" }), /necesita .*no .*incluidas? en tu plan/, "dependencia fuera del plan");
    assert.equal(await base.db.organizationModule.count({ where: { moduleKey: "hr" } }), 0, "no quedó encendida");
    okR(await act(T.padmin, "/settings/modules", "toggleModule", { key: "hr" }), "el equipo de Workezt sí la enciende");
    okR(await act(T.padmin, "/settings/modules", "toggleModule", { key: "hr" }), "y la apaga");
    okR(await act(T.lim, "/settings/modules", "toggleModule", { key: "hr" }), "una app que la empresa ya tuvo se puede volver a encender");
    okR(await act(T.lim, "/settings/modules", "toggleModule", { key: "hr" }), "apagar de nuevo");
    await prisma.plan.update({ where: { key: PLAN }, data: { modules: ["*"] } });
    okR(await act(T.lim, "/settings/modules", "toggleModule", { key: "helpdesk" }), "plan con todas las apps («*»)");
    console.log("8b. Plan: apps fuera del plan bloqueadas salvo para el equipo de Workezt o si ya las tuvo; «*» = todas");

    // ───────── 8c. Razón social y NIT iguales en Ajustes y en Impuestos (RUT de la empresa) ─────────
    await enableModules(base, ["tax"]);
    const settingsPage = await page(T.owner, "/settings");
    assert.ok(settingsPage.body.includes("Datos del RUT y facturación electrónica") && settingsPage.body.includes('href="/tax/company"'), "Ajustes enlaza al RUT de la empresa");
    const companyPage = await page(T.owner, "/tax/company");
    assert.ok(companyPage.body.includes("Ajustes de prueba S.A.S."), "el RUT nuevo toma la razón social, no el nombre comercial");
    // Ajustes › Empresa → RUT de la empresa (si ya existe)
    await base.db.fiscalProfile.create({ data: { organizationId: o.id, partnerType: "org", partnerId: o.id, personType: "JURIDICA", idType: "31", idNumber: nit, dv, legalName: "Ajustes de prueba S.A.S.", address: "Calle 1" } });
    okR(await act(T.lim, "/settings", "saveCompany", { name: "Ajustes S.A.S.", legalName: "Otra razón S.A.S.", taxId: "800.111.222" }), "cambiar razón social y NIT en Ajustes");
    const rut = await base.db.fiscalProfile.findFirstOrThrow({ where: { partnerType: "org", partnerId: o.id } });
    assert.equal(rut.legalName, "Otra razón S.A.S."); assert.equal(rut.idType, "31"); assert.equal(rut.idNumber, "800111222"); assert.equal(rut.dv, nitDv("800111222"));
    assert.equal(rut.address, "Calle 1", "lo demás del RUT no se toca");
    // Impuestos › Empresa → Ajustes
    const rutSaved = await act(T.owner, "/tax/company", "saveProfileAction", {
      partnerType: "org", personType: "JURIDICA", idType: "31", idNumber: "901234567", dv: "", legalName: "Razón desde el RUT S.A.S.", vatRegime: "RESPONSABLE_IVA",
      cityCode: "11001", cityName: "Bogotá", address: "Calle 1", invoiceObligated: "on", incomeDeclarant: "on",
    }, "app/(app)/tax/actions.ts");
    assert.equal(rutSaved?.ok, "Datos tributarios guardados", JSON.stringify(rutSaved));
    const synced = await prisma.organization.findUniqueOrThrow({ where: { id: o.id } });
    assert.equal(synced.legalName, "Razón desde el RUT S.A.S."); assert.equal(synced.taxId, `901234567-${nitDv("901234567")}`);
    console.log("8c. Razón social y NIT sincronizados entre Ajustes › Empresa e Impuestos › Empresa");

    // ───────── 9. Auditoría: empresa, filtros, CSV ─────────
    const audit = await page(T.owner, "/settings/audit");
    assert.ok(!audit.body.includes("FugaOtraEmpresa") && !audit.body.includes("Cliente secreto B"), "no muestra registros de otra empresa");
    assert.ok(audit.body.includes("Descargar CSV"));
    assert.ok(!(await page(T.lim, "/settings/audit")).body.includes("Descargar CSV"), "con «no exportar» no aparece la descarga");
    const csvDenied = await fetch(`${BASE}/settings/audit/export`, { headers: { cookie: `orkest_session=${T.lim}` }, redirect: "manual" });
    assert.equal(csvDenied.status, 403, "con «no exportar» no descarga la auditoría");
    const csvNobody = await fetch(`${BASE}/settings/audit/export`, { headers: { cookie: `orkest_session=${T.nobody}` }, redirect: "manual" });
    assert.notEqual(csvNobody.status, 200, "sin permiso no descarga");
    const csv = await (await fetch(`${BASE}/settings/audit/export?desde=2026-02-31&hasta=nada`, { headers: { cookie: `orkest_session=${T.owner}` } })).text();
    assert.ok(!csv.includes("FugaOtraEmpresa") && !csv.includes("Cliente secreto B"), "el CSV no trae otra empresa");
    assert.ok(csv.includes("'=HYPERLINK"), "la fórmula queda neutralizada con apóstrofo");
    assert.ok(!/(^|;)"?=HYPERLINK/m.test(csv), "ninguna celda empieza con =");
    assert.ok(csv.includes("Usuario invitado") || csv.includes("UserInvited"), "el CSV trae las acciones de esta empresa");
    const roleOnly = await (await fetch(`${BASE}/settings/audit/export?area=seguridad`, { headers: { cookie: `orkest_session=${T.owner}` } })).text();
    assert.ok(!roleOnly.includes("HYPERLINK"), "el filtro por área aplica también al CSV");
    const future = await page(T.owner, "/settings/audit?desde=2099-01-01");
    assert.ok(/No hay registros con estos filtros/.test(future.body), "rango sin registros");
    const sys = await page(T.owner, `/settings/audit?usuario=sistema&pagina=999`);
    assert.equal(sys.status, 200, "página fuera de rango muestra la última");
    console.log("9. Auditoría: solo esta empresa, filtros y fechas inválidas sin errores, CSV sin fórmulas y respetando «no exportar»");

    // ───────── 10. API y webhooks: solo el equipo Workezt ─────────
    errR(await act(T.owner, "/settings/users", "createApiKey", { name: "k", scopes: "crm.customers.read" }), /equipo de Workezt/, "dueño cliente no crea llaves");
    errR(await act(T.owner, "/settings/users", "createWebhook", { url: "https://hook.example", events: "*" }), /equipo de Workezt/, "dueño cliente no crea webhooks");
    errR(await act(T.lim, "/settings/users", "createApiKey", { name: "k", scopes: "crm.customers.read" }), /Permiso requerido|equipo de Workezt/, "limitado tampoco");
    assert.equal(await base.db.apiKey.count(), 0);
    assert.equal(await base.db.webhookEndpoint.count(), 0);
    const key = await act(T.padmin, "/settings/integrations", "createApiKey", { name: "Soporte", scopes: "crm.customers.read", days: "30" });
    assert.match(key?.ok ?? "", /Copia la llave/, `admin de plataforma: ${key?.error}`);
    console.log("10. API y webhooks: el cliente no ve ni usa sus acciones; el equipo Workezt sí");

    console.log("\nOK: Ajustes y Aplicaciones");
  } finally {
    await cleanup();
    await prisma.$disconnect();
  }
}

main().catch(async (e) => { console.error(e); await prisma.$disconnect(); process.exit(1); });
