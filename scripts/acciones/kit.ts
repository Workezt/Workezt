import { readdirSync, statSync } from "node:fs";
import { resolve } from "node:path";
import type { AsyncLocalStorage } from "node:async_hooks";
import { prisma } from "@/lib/core/prisma";
import { tenantDb } from "@/lib/core/db";
import { hashPassword, signSession } from "@/lib/core/auth";
import type { ExecContext, OrgContext } from "@/lib/core/context";
import { getContext } from "@/lib/core/context";
import { applyTemplate, enableModules, ensureModuleBases } from "@/lib/templates/apply";
import { MODULES } from "@/lib/modules/registry";
import { createProduct } from "@/lib/apps/inventory";
import { createCustomer } from "@/lib/apps/crm";
import { createEmployee } from "@/lib/apps/hr";
import { ensureAccounting } from "@/lib/apps/accounting";

/**
 * Ejecuta los botones reales (server actions) como una persona con sesión, rol y empresa.
 * Un escenario recibe el `Kit` y usa `k.act(quién, acción, campos)`; el informe dice qué botón falló y cuáles nadie usó.
 */
type Any = any; // eslint-disable-line @typescript-eslint/no-explicit-any
export type Result = { ok?: string; error?: string; errors?: Record<string, string>; redirect?: string; notFound?: boolean; value?: Any; thrown?: string };
export type Finding = { org: string; action: string; kind: "falla" | "rechazo" | "permitido" | "revisar"; msg: string };
export type Who = "dueno" | "admin" | "gerente" | "ventas" | "ventas2" | "bodega" | "finanzas" | "calidad" | "produccion" | "rrhh" | "recepcion" | "lector" | "raso" | "raso2" | "nadie" | "ajeno" | "anonimo";
export type Fields = Record<string, string | number | boolean | null | undefined | File | (string | File)[]>;

const browser = (globalThis as Any).__browser as AsyncLocalStorage<{ jar: Map<string, string>; after: Promise<unknown>[]; ip?: string; headers?: Record<string, string> }>;
export const used = new Map<string, { calls: number; ok: number }>();
export const findings: Finding[] = [];
const names = new Map<Any, string>();

export const actionFiles = () => {
  const walk = (d: string): string[] => readdirSync(d).flatMap((e) => (statSync(`${d}/${e}`).isDirectory() ? walk(`${d}/${e}`) : [`${d}/${e}`]));
  return walk("app").filter((f) => /actions\.ts$/.test(f));
};
/** Carga un archivo de acciones y registra el nombre de cada botón. Úsalo para obtener las acciones: `const A = await load("app/(app)/tasks/actions.ts")`. */
export async function load(file: string): Promise<Any> {
  const mod = await import(resolve(file)), m = mod.default && !Object.keys(mod).some((k) => k !== "default" && k !== "module.exports") ? mod.default : mod;
  for (const [k, v] of Object.entries(m)) if (typeof v === "function") { names.set(v, `${file}#${k}`); if (!used.has(`${file}#${k}`)) used.set(`${file}#${k}`, { calls: 0, ok: 0 }); }
  return m;
}
export const technical = (t: string) => /Invalid `|prisma|invocation|Cannot read|is not a |is not defined|undefined|\bnull\b|\bNaN\b|\[object|violates|deadlock|timed? ?out|No se pudo completar la operación|ECONN|Unexpected|JSON/i.test(t);
export const form = (f: Fields) => { const d = new FormData(); for (const [k, v] of Object.entries(f)) { if (v === null || v === undefined || v === false) continue; for (const x of Array.isArray(v) ? v : [v]) d.append(k, x instanceof File ? x : x === true ? "on" : String(x)); } return d; };
export const pdf = (name = "soporte.pdf") => new File([Buffer.from("%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF")], name, { type: "application/pdf" });
export const png = (name = "foto.png") => new File([Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64")], name, { type: "image/png" });
export const plus = (d: number) => new Date(Date.now() - 5 * 36e5 + d * 864e5).toISOString().slice(0, 10);

const ROLES: Partial<Record<Who, string>> = { dueno: "OWNER", admin: "ADMIN", gerente: "MANAGEMENT", ventas: "SALES", ventas2: "SALES", bodega: "INVENTORY", finanzas: "FINANCE", calidad: "QUALITY", produccion: "PRODUCTION", rrhh: "HR", recepcion: "RECEPTION", lector: "VIEWER", raso: "EMPLOYEE", raso2: "EMPLOYEE", nadie: "NADA" };

export class Kit {
  jars = new Map<Who, Map<string, string>>(); users = {} as Record<Who, { id: string; email: string; name: string }>; emp = {} as Record<Who, Any>;
  org!: Any; db!: ExecContext["db"]; sys!: ExecContext; other!: { org: Any; db: ExecContext["db"] };
  customers: Any[] = []; suppliers: Any[] = []; goods: Any[] = []; raw!: Any; service!: Any; lot!: Any; wh!: Any; wh2!: Any; area!: Any;
  static password = "Simulacion-2026!";

  static async create(i: number, kind: string, hash: string, slug: string) {
    const k = new Kit(), now = Date.now().toString(36);
    const mk = async (s: string, name: string) => {
      const org = await prisma.organization.create({ data: { slug: s, name, status: "ACTIVE", onboardingStep: 11 } });
      await prisma.subscription.create({ data: { organizationId: org.id, planKey: "enterprise", status: "ACTIVE" } });
      const sys: ExecContext = { orgId: org.id, db: tenantDb(org.id), actorId: null };
      await applyTemplate(sys, kind); await ensureModuleBases(sys, await enableModules(sys, MODULES.map((m) => m.key))); await ensureAccounting(sys);
      return { org, sys };
    };
    const a = await mk(slug, `Empresa ${i + 1} ${now} SAS`); k.org = a.org; k.sys = a.sys; k.db = a.sys.db;
    await k.db.role.create({ data: { organizationId: k.org.id, key: "HR", name: "Talento Humano", permissions: ["hr.*", "attendance.*", "dotacion.*", "surveys.*", "appraisals.*", "sst.*"] } });
    await k.db.role.create({ data: { organizationId: k.org.id, key: "NADA", name: "Sin permisos", permissions: [] } });
    k.area = await k.db.orgUnit.create({ data: { organizationId: k.org.id, kind: "DEPARTMENT", name: "Operaciones" } });
    const roles = new Map((await k.db.role.findMany()).map((r) => [r.key, r.id]));
    let c = 0;
    for (const [who, role] of Object.entries(ROLES) as [Who, string][]) {
      const u = await prisma.user.create({ data: { email: `${who}@${slug}.local`, name: `${who[0].toUpperCase()}${who.slice(1)} Prueba`, passwordHash: hash } });
      await k.db.membership.create({ data: { organizationId: k.org.id, userId: u.id, roleId: roles.get(role)!, ...(who === "nadie" ? { permissionsOverride: [] } : {}) } });
      k.users[who] = u; k.jars.set(who, new Map([["orkest_session", await signSession({ sub: u.id, org: k.org.id })]]));
      k.emp[who] = (await createEmployee(k.sys, { name: u.name, email: u.email, position: "Cargo de prueba", hireDate: new Date("2024-01-15T00:00:00Z"), birthDate: new Date("1990-05-05T00:00:00Z"), documentNumber: String(10_000_000 + i * 1000 + c++), salaryAmount: 2_500_000, userId: u.id, departmentId: k.area.id, managerId: who === "dueno" ? null : k.emp.dueno.id })).employee;
    }
    k.wh = await k.db.warehouse.findFirstOrThrow({ where: { active: true }, orderBy: { position: "asc" } });
    k.wh2 = await (await import("@/lib/apps/stock")).createWarehouse(k.sys, { code: "B2", name: "Bodega norte" });
    for (let j = 0; j < 3; j++) k.customers.push(await createCustomer(k.sys, { name: `Cliente ${j}`, taxId: String(900_000_100 + j), email: `cliente${j}@ejemplo.local`, phone: "3001234567", ownerId: j < 2 ? k.users.ventas.id : k.users.ventas2.id }));
    for (let j = 0; j < 2; j++) k.suppliers.push(await k.db.supplier.create({ data: { organizationId: k.org.id, name: `Proveedor ${j}`, taxId: String(800_000_100 + j), email: `prov${j}@ejemplo.local` } }));
    for (let j = 0; j < 3; j++) k.goods.push(await createProduct(k.sys, { sku: `P${j}`, name: `Producto ${j}`, price: 10_000 * (j + 1), cost: 4_000 * (j + 1), stock: 500 }));
    k.raw = await createProduct(k.sys, { sku: "MP", name: "Materia prima", price: 0, cost: 1_000, stock: 1_000 });
    k.service = await createProduct(k.sys, { sku: "SV", name: "Servicio", kind: "SERVICE", price: 80_000, cost: 0 });
    k.lot = await createProduct(k.sys, { sku: "LT", name: "Con lote", price: 5_000, cost: 2_000, stock: 0, tracking: "lot" });
    const b = await mk(`${slug}-ajena`, `Ajena ${i + 1} SAS`); k.other = { org: b.org, db: b.sys.db };
    const u = await prisma.user.create({ data: { email: `ajeno@${slug}.local`, name: "Dueño Ajeno", passwordHash: hash } });
    await b.sys.db.membership.create({ data: { organizationId: b.org.id, userId: u.id, roleId: (await b.sys.db.role.findFirstOrThrow({ where: { key: "OWNER" } })).id } });
    k.users.ajeno = u; k.jars.set("ajeno", new Map([["orkest_session", await signSession({ sub: u.id, org: b.org.id })]])); k.jars.set("anonimo", new Map());
    return k;
  }
  /** Corre código como esa persona (lecturas con getContext, funciones de lib…). */
  async run<T>(who: Who, fn: () => Promise<T>): Promise<T> {
    const after: Promise<unknown>[] = [];
    return browser.run({ jar: this.jars.get(who)!, after }, async () => { try { return await fn(); } finally { await Promise.allSettled(after); } });
  }
  ctx(who: Who): Promise<OrgContext> { return this.run(who, async () => (await getContext())!); }

  private async exec(who: Who, fn: Any, args: Any[]): Promise<Result> {
    const errs: string[] = [], old = console.error;
    try {
      const v = await this.run(who, () => fn(...args));
      return v && typeof v === "object" && !Array.isArray(v) ? { ...v, value: v } : { value: v };
    } catch (e) {
      const x = e as Error & { digest?: string; errors?: Record<string, string> };
      if (x.digest?.startsWith("NEXT_REDIRECT")) return { redirect: x.digest.split(";")[2], ok: "→" };
      if (/NEXT_(HTTP_ERROR_FALLBACK;404|NOT_FOUND)/.test(x.digest ?? "")) return { notFound: true, error: "404" };
      return { thrown: x.stack?.slice(0, 900), error: x.errors ? Object.values(x.errors).join(" | ") : x.message };
    } finally { console.error = old; void errs; }
  }
  note(action: string, kind: Finding["kind"], msg: string) { findings.push({ org: this.org.slug, action, kind, msg: msg.replace(/\s+/g, " ").slice(0, 500) }); }

  /**
   * Pulsa un botón con formulario (prev, FormData). Antes lo intenta «nadie» (sin permisos) con los mismos datos: debe negarse
   * (salvo `open`, para botones de todo el mundo). Un error devuelve hallazgo salvo que se espere con `fails`.
   * `args`: argumentos previos al estado (acciones con .bind(null, id)). `plain`: la acción recibe solo (FormData).
   */
  async act(who: Who, fn: Any, fields: Fields = {}, o: { fails?: RegExp; open?: boolean; args?: Any[]; plain?: boolean } = {}): Promise<Result> {
    const mk = () => [...(o.args ?? []), ...(o.plain ? [] : [undefined]), form(fields)];
    return this.press(who, fn, mk, o);
  }
  /** Botón que recibe argumentos sueltos en vez de formulario. */
  async call(who: Who, fn: Any, args: Any[] = [], o: { fails?: RegExp; open?: boolean } = {}): Promise<Result> { return this.press(who, fn, () => structuredClone(args), o); }

  private async press(who: Who, fn: Any, mk: () => Any[], o: { fails?: RegExp; open?: boolean }): Promise<Result> {
    const name = names.get(fn) ?? fn?.name ?? "?"; const u = used.get(name) ?? { calls: 0, ok: 0 }; used.set(name, u);
    if (typeof fn !== "function") { this.note(name, "falla", "La acción no existe"); return { error: "no existe" }; }
    if (!o.open && !o.fails) {
      const r = await this.exec("nadie", fn, mk());
      const denied = !!r.error || r.notFound || /forbidden|login/.test(r.redirect ?? "");
      if (!denied) this.note(name, "permitido", `Alguien sin permisos pudo usarlo: ${JSON.stringify(r).slice(0, 200)}`);
    }
    const r = await this.exec(who, fn, mk()); u.calls++;
    const t = [r.error, r.ok, ...Object.values(r.errors ?? {})].filter(Boolean).join(" | ");
    if (r.thrown && technical(t) || (t && technical(t))) this.note(name, "falla", `${who}: ${t} ${r.thrown?.split("\n").slice(1, 4).join(" ") ?? ""}`);
    else if (o.fails) { if (!r.error && !r.errors) this.note(name, "permitido", `${who}: debía rechazar (${o.fails})`); else if (!o.fails.test(t)) this.note(name, "revisar", `${who}: esperaba ${o.fails} y dijo: ${t}`); else u.ok += 0; }
    else if (r.error || r.errors) this.note(name, "rechazo", `${who}: ${t}`);
    else u.ok++;
    return r;
  }
  /** Una comprobación de negocio: el dato quedó como debe. */
  check(action: string, ok: unknown, msg = "") { checks.n++; if (!ok) this.note(action, "revisar", `Comprobación: ${msg}`); }
}
export const checks = { n: 0 };
