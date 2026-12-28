import "dotenv/config";
import { writeFileSync } from "node:fs";
import { prisma } from "@/lib/core/prisma";
import { tenantDb } from "@/lib/core/db";
import type { ExecContext, OrgContext } from "@/lib/core/context";
import { hashPassword } from "@/lib/core/auth";
import { hasPermission, isRestricted, membershipPermissions, type Restriction } from "@/lib/core/permissions";
import { executeTransition, getWorkflow } from "@/lib/core/workflow";
import { decideApproval } from "@/lib/core/approvals";
import { applyTemplate } from "@/lib/templates/apply";
import { createProduct } from "@/lib/apps/inventory";
import { createQuote } from "@/lib/apps/sales";
import { createSalesOrder } from "@/lib/apps/sales-orders";
import { createCustomer } from "@/lib/apps/crm";
import { convertLead, createLead, markLost, moveStage } from "@/lib/apps/crm-pipeline";
import { adjustStock, checkAvailability, createWarehouse, transferBetweenWarehouses, validateTransfer } from "@/lib/apps/stock";
import { billFromPurchaseOrder, creditNote, invoiceFromSalesOrder, registerCustomerPayment, registerPayment } from "@/lib/apps/invoicing";
import { registerCustomerReturn, registerPurchaseReturn } from "@/lib/apps/returns";
import { agingReport } from "@/lib/apps/aging";
import { closePurchaseOrder, createPurchaseOrder, createRequisition, rfqFromRequisition } from "@/lib/apps/purchasing";
import { createBom, createProduction, produce, workOrderAction } from "@/lib/apps/manufacturing";
import { closeSession, createOrder, ensurePos, openSession, refundOrder } from "@/lib/apps/pos";
import { createEquipment, createMaintenanceOrder, completeMaintenanceOrder, startMaintenanceOrder } from "@/lib/apps/maintenance";
import { createCost, createIncident, createRoute, resolveTransportIncident, saveDriver, saveVehicle, setRouteStatus, setStopStatus } from "@/lib/apps/logistics";
import { addCorrectiveAction, closeNonconformity, createNonconformity, saveNcAnalysis, setActionDone } from "@/lib/apps/quality/nc";
import { createQualityRecord } from "@/lib/apps/quality/records";
import { createRecord as createSst } from "@/lib/apps/sst/engine";
import { createExpense, createIncome, loadFinance, payRecurring, saveRecurring } from "@/lib/apps/finance";
import { addReportLine, createReport, decideDocument, payAdvance, requestAdvance, settleReport, submitReport } from "@/lib/apps/expense-reports";
import { createAsset, runDepreciation } from "@/lib/apps/fixed-assets";
import { createEmployee, createTicket as createHrTicket, decideCertificate, decideOvertime, decideTimeOff, publishPayslips, requestCertificate, requestOvertime, requestTimeOff, updateEmployee, updateTicket as updateHrTicket } from "@/lib/apps/hr";
import { runPayroll } from "@/lib/apps/payroll-run";
import * as att from "@/lib/apps/attendance/engine";
import { atClock } from "@/lib/apps/attendance/rules";
import * as dot from "@/lib/apps/dotacion/engine";
import * as vis from "@/lib/apps/visits/engine";
import { addMessage, createTicket, ensureHelpdesk, updateTicket } from "@/lib/apps/helpdesk";
import { addQuestion, createSurvey, submitResponse, surveyResults, updateSurvey } from "@/lib/apps/surveys";
import { finalizeAppraisal, launchCampaign, submitAppraisalForm } from "@/lib/apps/appraisals";
import { createTask, setTaskDone } from "@/lib/apps/tasks";
import { balanceSheet, dayDate, ensureAccounting, loadSetup, localDay, syncPostings, trialBalance } from "@/lib/apps/accounting";
import { runRadar } from "@/lib/radar/engine";
import { availableBoards, makeRange } from "@/lib/analytics/boards";

/**
 * Simulación de carga y de negocio: crea varias empresas de sectores distintos con 500 colaboradores cada una y opera
 * un mes completo en todos los módulos con los roles reales. Cada paso queda como «ok», «rechazo» (mensaje de la app)
 * o «falla» (error técnico), y al final las cifras de todos los módulos deben cuadrar.
 *
 * SOLO bases locales: se niega a correr contra cualquier otro servidor.
 * Uso: DATABASE_URL=postgres://…localhost… npx tsx scripts/sim-empresas.ts --from=0 --count=5 --people=500 --out=reporte.json
 */
const arg = (k: string, d: string) => process.argv.find((a) => a.startsWith(`--${k}=`))?.split("=")[1] ?? d;
const FROM = Number(arg("from", "0")), COUNT = Number(arg("count", "1")), PEOPLE = Number(arg("people", "500")), OUT = arg("out", "sim.json"), HARD = arg("hard", "") === "1";
const host = new URL(process.env.DATABASE_URL!).hostname;
if (!["localhost", "127.0.0.1"].includes(host)) throw new Error("La simulación solo corre en una base local");

type Kind = "manufacturing" | "distribution" | "services" | "retail";
const SECTORS: [string, Kind][] = [
  ["Metalmecánica", "manufacturing"], ["Alimentos", "manufacturing"], ["Confecciones", "manufacturing"], ["Plásticos", "manufacturing"], ["Muebles", "manufacturing"],
  ["Cosméticos", "manufacturing"], ["Farmacéutica", "manufacturing"], ["Calzado", "manufacturing"], ["Papel y cartón", "manufacturing"], ["Bebidas", "manufacturing"],
  ["Autopartes", "manufacturing"], ["Estructuras solares", "manufacturing"], ["Pinturas", "manufacturing"], ["Cerámica", "manufacturing"], ["Electrodomésticos", "manufacturing"],
  ["Ferretería mayorista", "distribution"], ["Distribución de alimentos", "distribution"], ["Dispositivos médicos", "distribution"], ["Repuestos", "distribution"], ["Tecnología mayorista", "distribution"],
  ["Papelería mayorista", "distribution"], ["Agroinsumos", "distribution"], ["Licores", "distribution"], ["Químicos", "distribution"], ["Material eléctrico", "distribution"],
  ["Consultoría", "services"], ["Desarrollo de software", "services"], ["Vigilancia privada", "services"], ["Aseo y mantenimiento", "services"], ["Transporte de carga", "services"],
  ["Salud ocupacional", "services"], ["Educación", "services"], ["Publicidad", "services"], ["Ingeniería civil", "services"], ["Contabilidad", "services"],
  ["Turismo", "services"], ["Telecomunicaciones", "services"], ["Laboratorio clínico", "services"], ["Constructora", "services"], ["Logística", "services"],
  ["Supermercado", "retail"], ["Droguería", "retail"], ["Ropa", "retail"], ["Restaurantes", "retail"], ["Mascotas", "retail"],
  ["Librería", "retail"], ["Óptica", "retail"], ["Joyería", "retail"], ["Juguetería", "retail"], ["Panadería", "retail"],
];
const EXTRA = ["hr", "attendance", "dotacion", "employee_portal", "helpdesk", "surveys", "appraisals", "visits", "accounting", "finance", "quality", "sst", "purchasing", "inventory", "logistics", "maintenance", "knowledge", "campaigns", "tax"];

// ─────────── Registro ───────────
type Row = { org: string; step: string; kind: "rechazo" | "falla" | "descuadre" | "permitido"; msg: string };
const rows: Row[] = [];
const stats = new Map<string, { n: number; ok: number; ms: number; max: number }>();
let org = "", checks = 0;
const text = (e: unknown) => { const x = e as Error & { errors?: Record<string, string> }; return x?.errors ? Object.values(x.errors).join(" | ") : x?.message ?? String(e); };
/** Error técnico: Prisma, JavaScript o Postgres. Lo demás es un mensaje pensado para la persona. */
const technical = (e: unknown) => { const x = e as Error; return /^Prisma|TypeError|RangeError|ReferenceError|SyntaxError|DriverAdapter/.test(x?.name ?? "") || /prisma|invocation|Cannot read|is not a|undefined|violates|deadlock|timed? ?out|No record|ECONN/i.test(text(e)); };
export async function step<T>(name: string, fn: () => Promise<T>): Promise<T | null> {
  const s = stats.get(name) ?? { n: 0, ok: 0, ms: 0, max: 0 }; stats.set(name, s); s.n++;
  const t0 = performance.now();
  try { const r = await fn(); s.ok++; return r; }
  catch (e) { rows.push({ org, step: name, kind: technical(e) ? "falla" : "rechazo", msg: text(e).replace(/\s+/g, " ").slice(-400) }); return null; }
  finally { const ms = performance.now() - t0; s.ms += ms; s.max = Math.max(s.max, ms); }
}
/** Lo que la app debe impedir: si lo permite, es un hallazgo. */
async function deny(name: string, fn: () => Promise<unknown>) {
  checks++;
  try { await fn(); rows.push({ org, step: name, kind: "permitido", msg: "La app lo permitió y no debía" }); }
  catch (e) { if (technical(e)) rows.push({ org, step: name, kind: "falla", msg: text(e).replace(/\s+/g, " ").slice(-400) }); }
}
const check = (name: string, ok: boolean, detail = "") => { checks++; if (!ok) rows.push({ org, step: name, kind: "descuadre", msg: detail }); };
const same = (name: string, a: number, b: number, tol = 0.02) => check(name, Math.abs(a - b) <= tol, `${a} ≠ ${b}`);
const n = (v: unknown) => Number(v ?? 0);
const r2 = (v: number) => Math.round(v * 100) / 100;
const sum = <T>(xs: T[], f: (x: T) => number) => r2(xs.reduce((s, x) => s + f(x), 0));
const receipt = () => new File([Buffer.from("%PDF-1.4 recibo")], "recibo.pdf", { type: "application/pdf" });
const day = (s: string) => new Date(`${s}T00:00:00.000Z`);
const plus = (s: string, d: number) => new Date(day(s).getTime() + d * 864e5).toISOString().slice(0, 10);

const FN = ["Ana", "Luis", "Marta", "Carlos", "Diana", "Jorge", "Paula", "Andrés", "Sofía", "Iván", "Luz", "Pedro", "Karen", "Óscar", "Nubia", "Hugo", "Laura", "Mateo", "Íngrid", "Raúl"];
const LN = ["Gómez", "Rodríguez", "Muñoz", "Peña", "Torres", "O'Neill", "Castaño", "De la Hoz", "Ibáñez", "Quintero", "Ruiz", "Vargas", "Zapata", "Niño", "Suárez"];
const AREAS = ["Gerencia", "Comercial", "Bodega", "Finanzas", "Calidad", "Producción", "Talento Humano", "Compras", "Logística", "Sistemas"];

async function company(index: number, passwordHash: string) {
  const [sector, kind] = SECTORS[index % SECTORS.length];
  const slug = `sim-${String(index + 1).padStart(2, "0")}`; org = `${slug} ${sector}`;
  let seed = 1000 + index * 7919;
  const rnd = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
  const int = (a: number, b: number) => a + Math.floor(rnd() * (b - a + 1));
  const pick = <T,>(xs: T[]) => xs[int(0, xs.length - 1)];
  const today = localDay(), ym = today.slice(0, 7), prevYm = plus(`${ym}-01`, -1).slice(0, 7), year = today.slice(0, 4);

  // ═════════ Empresa, áreas y personas ═════════
  const o = await prisma.organization.create({ data: { slug, name: `${sector} Simulada ${index + 1} SAS`, status: "ACTIVE", onboardingStep: 11, settings: { attendance: { startDate: `${ym}-01`, toleranceMin: 10, absentAfterMin: 30, holidaysOff: true } } } });
  await prisma.subscription.create({ data: { organizationId: o.id, planKey: "enterprise", status: "ACTIVE" } });
  const db = tenantDb(o.id), sys: ExecContext = { orgId: o.id, db, actorId: null };
  await applyTemplate(sys, kind, [...EXTRA, ...(kind === "retail" ? ["pos"] : []), ...(index % 4 === 0 ? ["pos"] : [])]);
  const hrRole = await db.role.create({ data: { organizationId: o.id, key: "HR", name: "Talento Humano", permissions: ["hr.*", "attendance.*", "dotacion.*", "surveys.*", "appraisals.*", "sst.*", "hr.portal"] } });
  const roles = new Map((await db.role.findMany()).map((r) => [r.key, r]));
  const modules = new Set((await db.organizationModule.findMany({ where: { enabled: true } })).map((m) => m.moduleKey));
  const areas: { id: string }[] = []; for (const a of AREAS) areas.push(await db.orgUnit.create({ data: { organizationId: o.id, kind: "DEPARTMENT", name: a } }));

  const leadRole = ["OWNER", "SALES", "INVENTORY", "FINANCE", "QUALITY", "PRODUCTION", "HR", "INVENTORY", "INVENTORY", "ADMIN"];
  const roleOf = (i: number) => (i < 10 ? leadRole[i] : i === 10 ? "MANAGEMENT" : i === 11 ? "FINANCE" : i === 12 ? "RECEPTION" : i < 18 ? "SALES" : i < 20 ? "VIEWER" : "EMPLOYEE");
  const users = await prisma.user.createManyAndReturn({ data: Array.from({ length: PEOPLE }, (_, i) => ({ email: `p${i}@${slug}.local`, name: `${FN[(i * 7 + index) % FN.length]} ${LN[(i * 3 + index) % LN.length]} ${LN[(i * 11) % LN.length]}`, passwordHash })), select: { id: true, name: true, email: true } });
  await db.membership.createMany({ data: users.map((u, i) => ({ organizationId: o.id, userId: u.id, roleId: roles.get(roleOf(i))!.id })) });
  const as = (i: number): OrgContext => {
    const r = roles.get(roleOf(i))!, permissions = membershipPermissions({ role: r, permissionsOverride: null } as never);
    return { ...sys, actorId: users[i].id, user: { ...users[i], isPlatformAdmin: false }, org: { ...o, branding: {}, settings: o.settings as object }, role: { id: r.id, key: r.key, name: r.name }, permissions, modules, flags: new Set(), memberships: [],
      can: (p: string) => hasPermission(permissions, p), restricted: (k: Restriction) => isRestricted(permissions, k), hasModule: (k: string) => k === "core" || modules.has(k) } as unknown as OrgContext;
  };
  const [owner, sales, stock, fin, quality, plant, hr, buyer, dispatch] = [0, 1, 2, 3, 4, 5, 6, 7, 8].map(as);
  const boss = as(10), fin2 = as(11), recep = as(12);
  const go = async (c: OrgContext, type: string, id: string, to: string, status: string) => {
    const tr = (await getWorkflow(db, type))!.transitions.find((t) => t.fromKey === status && t.toKey === to);
    if (!tr) throw new Error(`No hay paso ${status} → ${to} en ${type}`);
    const res = await executeTransition(c, type, id, tr.id) as { pendingApproval?: boolean };
    if (res?.pendingApproval) { const a = await db.approval.findFirstOrThrow({ where: { entityId: id, status: "PENDING" } }); await decideApproval(boss, a.id, true); }
    return res;
  };

  const emps: { id: string; userId: string; salary: number; biweekly: boolean; hire: string }[] = [];
  for (let i = 0; i < PEOPLE; i++) {
    const contract = i < 20 ? "INDEFINITE" : pick(["INDEFINITE", "INDEFINITE", "INDEFINITE", "FIXED_TERM", "WORK_OR_LABOR", "APPRENTICESHIP", "CIVIL"]);
    const salary = i < 10 ? int(6, 22) * 1_000_000 : contract === "CIVIL" ? int(2, 6) * 1_000_000 : int(19, 45) * 100_000;
    const hire = i < 20 ? "2024-02-01" : i % 40 === 0 ? `${ym}-10` : `${int(2019, 2025)}-${String(int(1, 12)).padStart(2, "0")}-${String(int(1, 28)).padStart(2, "0")}`;
    const biweekly = contract !== "CIVIL" && i % 3 === 0;
    const e = await step("Contratar colaborador", () => createEmployee(hr, {
      name: users[i].name, email: users[i].email, userId: users[i].id, documentNumber: String(1_000_000_000 + index * 100_000 + i), position: i < 10 ? `Líder de ${AREAS[i]}` : pick(["Operario", "Auxiliar", "Analista", "Técnico", "Asesor"]),
      departmentId: areas[i < 10 ? i : i % 10].id, managerId: i >= 10 ? emps[i % 10]?.id : i > 0 ? emps[0]?.id : null, contractType: contract, hireDate: day(hire), contractEndDate: contract === "FIXED_TERM" ? day("2027-11-30") : undefined,
      salaryAmount: salary, salaryPeriod: "MONTHLY", paymentFrequency: biweekly ? "BIWEEKLY" : "MONTHLY", sex: i % 2 ? "F" : "M", eps: "Sura", afp: "Porvenir", arl: "Positiva", arlRiskLevel: int(1, 5), birthDate: day(`${int(1965, 2003)}-05-${String(int(1, 28)).padStart(2, "0")}`), bankName: "Bancolombia", bankAccountNumber: String(int(1e8, 9e8)),
    }));
    if (e) emps.push({ id: e.employee.id, userId: users[i].id, salary, biweekly, hire });
  }
  check("Todos los colaboradores quedaron creados", emps.length === PEOPLE, `${emps.length} de ${PEOPLE}`);
  if (emps.length < 60) return;
  const E = (i: number) => emps[i % emps.length];
  await deny("Contratar con cédula repetida", () => createEmployee(hr, { name: "Repetido", position: "X", hireDate: day(today), documentNumber: String(1_000_000_000 + index * 100_000 + 5), salaryAmount: 2_000_000 }));

  // ═════════ Contabilidad y catálogo ═════════
  await step("Preparar contabilidad", () => ensureAccounting(fin));
  const wh = await db.warehouse.findFirstOrThrow({ where: { active: true }, orderBy: { position: "asc" } });
  const wh2 = await step("Crear segunda bodega", () => createWarehouse(owner, { code: "B2", name: "Bodega norte" }));
  type P = Awaited<ReturnType<typeof createProduct>>;
  const goods: P[] = [], raws: P[] = [], fins: P[] = [];
  for (let i = 0; i < 12; i++) {
    const cost = int(8, 900) * 100;
    const p = await step("Crear producto", () => createProduct(stock, { sku: `P${i}`, name: `${sector} producto ${i}`, price: Math.round(cost * (1.3 + rnd())), cost, stock: int(100, 600), minStock: 20, vatType: pick(["TAXED", "TAXED", "TAXED", "EXCLUDED", "EXEMPT"]), invoicePolicy: pick(["DELIVERY", "ORDER"]), category: pick(["A", "B", "C"]),
      ...(i % 5 === 0 ? { unit: "M", purchaseUnit: "Rollo", purchaseFactor: 100 } : i % 5 === 1 ? { contentQty: 500, contentUnit: "ML" } : {}) }));
    if (p) goods.push(p);
  }
  const service = await step("Crear servicio", () => createProduct(owner, { sku: "SRV", name: `Servicio de ${sector}`, price: 850_000, kind: "SERVICE", vatType: "TAXED" }));
  const terms = await db.paymentTerm.findMany();
  const suppliers: { id: string }[] = []; for (let i = 0; i < 4; i++) suppliers.push(await db.supplier.create({ data: { organizationId: o.id, name: `Proveedor ${i} ${sector}`, taxId: `90${index}${i}12345`, paymentTermId: pick(terms).id } }));
  const customers: { id: string }[] = [];
  for (let i = 0; i < 15; i++) { const c = await step("Crear cliente", () => createCustomer(sales, { name: `Cliente ${i} ${sector}`, taxId: `80${String(index).padStart(2, "0")}${100 + i}77`, email: `c${i}@cliente-${slug}.local`, creditLimit: 0, paymentTermId: pick(terms).id })); if (c) customers.push(c as { id: string }); }
  if (!customers.length || !goods.length) return;
  const line = (p: P, q: number, disc = 0) => ({ kind: "PRODUCT" as const, productId: p.id, description: p.name, quantity: q, unitPrice: n(p.price), discountPct: disc, taxRate: n(p.taxRate) });

  // ═════════ CRM → cotización → pedido → entrega → factura → pago ═════════
  for (let i = 0; i < 8; i++) {
    const seller = as(13 + (i % 5));
    const lead = await step("Crear prospecto", () => createLead(seller, { title: `Necesita ${sector} ${i}`, contactName: `${pick(FN)} ${pick(LN)}`, email: `lead${i}@${slug}.local`, phone: `3${int(100000000, 199999999)}`, amount: int(1, 40) * 500_000, source: "Web" }));
    if (!lead) continue;
    await step("Convertir prospecto en oportunidad", () => convertLead(seller, lead.id, { createCustomer: true }));
    if (i % 4 === 3) await step("Marcar oportunidad perdida", () => markLost(seller, lead.id, "Precio"));
    else for (const s of ["proposal", "negotiation", ...(i % 2 ? ["won"] : [])]) await step(`Mover oportunidad a ${s}`, () => moveStage(seller, lead.id, s));
  }
  const done: { so: string; inv?: string }[] = [];
  const st = async (m: "salesOrder" | "quote" | "purchaseOrder", id: string) => ((await (db[m] as unknown as { findUniqueOrThrow: (a: object) => Promise<{ status: string }> }).findUniqueOrThrow({ where: { id } })).status);
  const deliver = async (soId: string, partial: boolean) => {
    for (let k = 0; k < 4; k++) {
      const t = await db.transfer.findFirst({ where: { sourceType: "sales_order", sourceId: soId, status: { notIn: ["done", "canceled"] } }, include: { lines: true } });
      if (!t) return;
      await step("Comprobar disponibilidad", () => checkAvailability(dispatch, t.id));
      const r = await step("Entregar pedido", () => validateTransfer(dispatch, t.id, partial && k === 0 ? Object.fromEntries(t.lines.map((l) => [l.id, Math.max(1, Math.floor(n(l.quantity) / 2))])) : undefined));
      if (!r) return;
    }
  };
  const okOrder = async (id: string) => { if ((await st("salesOrder", id)) === "to_approve") await step("Aprobar pedido", async () => { const a = await db.approval.findFirstOrThrow({ where: { entityId: id, status: "PENDING" } }); await decideApproval(boss, a.id, true); }); };
  for (let i = 0; i < 24; i++) {
    const cust = pick(customers), seller = as(13 + (i % 5));
    const lines = [...new Set([pick(goods), pick(goods), pick(goods)])].map((p) => line(p, int(1, 9), pick([0, 0, 5, 10])));
    if (service && (kind === "services" || i % 6 === 0)) lines.push(line(service, int(1, 3)));
    let soId: string | null = null;
    if (i % 2) {
      const q = await step("Crear cotización", () => createQuote(seller, { customerId: cust.id, lines }));
      if (!q) continue;
      if (i % 11 === 3) { await step("Enviar cotización", () => go(seller, "quote", q.id, "sent", "draft")); continue; }
      await step("Enviar cotización", () => go(seller, "quote", q.id, "sent", "draft"));
      await step("Aprobar cotización", async () => go(owner, "quote", q.id, "approved", await st("quote", q.id)));
      await step("Convertir cotización en pedido", async () => go(owner, "quote", q.id, "converted", await st("quote", q.id)));
      soId = (await db.salesOrder.findFirst({ where: { quoteId: q.id } }))?.id ?? null;
      check("Cotización convertida deja pedido", !!soId, q.number);
    } else soId = (await step("Crear pedido", () => createSalesOrder(sales, { customerId: cust.id, warehouseId: wh.id, lines })))?.id ?? null;
    if (!soId) continue;
    const so = soId;
    await okOrder(so);
    if (i % 12 === 4) { await step("Cancelar pedido", async () => go(owner, "sales_order", so, "canceled", await st("salesOrder", so))); check("Pedido cancelado sin despachos abiertos", (await db.transfer.count({ where: { sourceId: so, status: { notIn: ["done", "canceled"] } } })) === 0); continue; }
    await deliver(so, i % 5 === 0);
    const inv = await step("Facturar pedido", () => invoiceFromSalesOrder(fin, so));
    done.push({ so, inv: inv?.id });
    if (!inv) continue;
    await deny("Facturar dos veces el mismo pedido", () => invoiceFromSalesOrder(fin, so));
    if (i % 3 === 0) await step("Cobrar factura completa", () => registerPayment(fin, { invoiceId: inv.id, amount: n(inv.total), strict: true }));
    else if (i % 3 === 1) await step("Abonar a factura", () => registerPayment(fin, { invoiceId: inv.id, amount: r2(n(inv.total) * 0.4), strict: true }));
    if (i % 9 === 2) await step("Nota crédito parcial", () => creditNote(fin, inv.id, r2(n(inv.total) * 0.1), "Descuento comercial"));
    if (i % 3 === 0) await deny("Cobrar más de lo que se debe", () => registerPayment(fin, { invoiceId: inv.id, amount: 1_000, strict: true }));
  }
  for (const d of done.slice(0, 5)) {
    const ls = await db.salesOrderLine.findMany({ where: { salesOrderId: d.so, productId: { in: goods.map((g) => g.id) } } });
    if (ls[0] && n(ls[0].deliveredQty) >= 1) await step("Devolución de cliente", () => registerCustomerReturn(stock, { salesOrderId: d.so, invoiceId: d.inv, lines: [{ lineId: ls[0].id, quantity: 1 }], reason: "Defecto", creditNote: false } as never));
  }
  const debtor = await db.invoice.findFirst({ where: { status: "issued", type: "OUT_INVOICE", balance: { gt: 0 } } });
  if (debtor?.customerId) await step("Pago general del cliente", async () => registerCustomerPayment(fin, { customerId: debtor.customerId!, amount: sum(await db.invoice.findMany({ where: { customerId: debtor.customerId, status: "issued", type: { in: ["OUT_INVOICE", "OUT_DEBIT"] } } }), (x) => n(x.balance)) }));

  // ═════════ Compras ═════════
  for (let i = 0; i < 10; i++) {
    const sup = pick(suppliers), ps = [...new Set([pick(goods), pick(goods)])];
    const lines = ps.map((p) => ({ productId: p.id, description: p.name, quantity: (p.purchaseUnit ? 100 : 1) * int(1, 5), unitPrice: n(p.cost), taxRate: n(p.taxRate) }));
    let id: string | null = null;
    if (i % 3 === 0) {
      const rq = await step("Crear requisición", () => createRequisition(plant, { area: "Producción", warehouseId: wh.id, lines: lines.map(({ taxRate: _t, ...l }) => l) }));
      if (!rq) continue;
      await step("Enviar requisición", () => go(plant, "requisition", rq.id, "submitted", "draft"));
      await step("Aprobar requisición", () => go(boss, "requisition", rq.id, "approved", "submitted"));
      id = (await step("Orden de compra desde requisición", () => rfqFromRequisition(buyer, rq.id, sup.id)))?.id ?? null;
    } else id = (await step("Crear orden de compra", () => createPurchaseOrder(buyer, { supplierId: sup.id, warehouseId: wh.id, lines })))?.id ?? null;
    if (!id) continue;
    const po = id;
    await step("Confirmar orden de compra", () => go(buyer, "purchase_order", po, "purchase", "draft"));
    
    const rec = await db.transfer.findFirst({ where: { sourceType: "purchase_order", sourceId: po, status: { notIn: ["done", "canceled"] } }, include: { lines: true } });
    check("La orden de compra genera recepción", !!rec); if (!rec) continue;
    if (i === 7) { await step("Cerrar orden de compra sin recibir", () => closePurchaseOrder(buyer, po, "El proveedor no tiene")); check("Compra cancelada sin recepción abierta", (await db.transfer.count({ where: { sourceId: po, status: { notIn: ["done", "canceled"] } } })) === 0); continue; }
    const partial = i % 4 === 1;
    const v = await step("Recibir compra", () => validateTransfer(stock, rec.id, partial ? Object.fromEntries(rec.lines.map((l) => [l.id, Math.max(1, Math.floor(n(l.quantity) / 2))])) : undefined));
    const bill = v && await step("Registrar factura de proveedor", () => billFromPurchaseOrder(fin, po, `FP-${index}-${i}`));
    if (bill && i % 2) await step("Pagar factura de proveedor", async () => registerPayment(fin, { billId: bill.id, amount: n((await db.bill.findUniqueOrThrow({ where: { id: bill.id } })).balance), strict: true }));
    if (bill && i === 2) { const l = await db.purchaseOrderLine.findFirstOrThrow({ where: { purchaseOrderId: po } }); await step("Devolver a proveedor", () => registerPurchaseReturn(buyer, { purchaseOrderId: po, billId: bill.id, lines: [{ lineId: l.id, quantity: 1 }], reason: "Llegó dañado", resolution: "replacement" } as never)); }
  }
  if (wh2) { await step("Traslado entre bodegas", () => transferBetweenWarehouses(stock, { productId: goods[0].id, fromWarehouseId: wh.id, toWarehouseId: wh2.id, quantity: 5 } as never)); }
  await step("Ajuste de inventario por conteo", async () => adjustStock(stock, goods[1].id, wh.stockLocationId!, 77, "Conteo físico"));

  // ═════════ Producción ═════════
  if (kind === "manufacturing") {
    for (let i = 0; i < 4; i++) { const p = await step("Crear producto", () => createProduct(stock, { sku: `MP${i}`, name: `Materia prima ${i}`, cost: int(5, 80) * 100, stock: 5_000, unit: pick(["UND", "KG", "M"]) })); if (p) raws.push(p); }
    const wc = await db.workCenter.create({ data: { organizationId: o.id, code: "ENS", name: "Ensamble", kind: "ASSEMBLY", costPerHour: 45_000 } });
    for (let i = 0; i < 3; i++) {
      const p = await step("Crear producto", () => createProduct(stock, { sku: `PT${i}`, name: `Terminado ${sector} ${i}`, price: 180_000, cost: 0 })); if (!p) continue; fins.push(p);
      await step("Crear lista de materiales", () => createBom(plant, { productId: p.id, lines: raws.slice(0, 3).map((r) => ({ componentId: r.id, quantity: int(1, 6), scrapPct: pick([0, 3, 5]) })), operations: [{ workCenterId: wc.id, name: "Armar", durationMinutes: 30 }] }));
      const q = int(4, 30), mo = await step("Crear orden de producción", () => createProduction(plant, { productId: p.id, quantity: q, warehouseId: wh.id })); if (!mo) continue;
      await step("Confirmar producción", () => go(plant, "production", mo.id, "confirmed", "draft"));
      for (const w of await db.workOrder.findMany({ where: { productionId: mo.id } })) { await step("Iniciar operación", () => workOrderAction(plant, w.id, "start")); await step("Terminar operación", () => workOrderAction(plant, w.id, "finish")); }
      if (i === 1) await step("Producir parcial", () => produce(plant, mo.id, Math.floor(q / 2)));
      await step("Producir", () => produce(plant, mo.id));
      same("Producto terminado entra completo al inventario", n((await db.product.findUniqueOrThrow({ where: { id: p.id } })).stock), q);
    }
  }

  // ═════════ Punto de venta ═════════
  if (modules.has("pos")) {
    await step("Preparar punto de venta", () => ensurePos(owner));
    const reg = await db.posRegister.findFirstOrThrow(), s = await step("Abrir caja", () => openSession(owner, reg.id, 200_000));
    if (s) {
      let cash = 200_000;
      for (let i = 0; i < 25; i++) {
        const ls = [...new Set([pick(goods), pick(goods)])].map((p) => ({ productId: p.id, quantity: int(1, 3) }));
        const total = r2(ls.reduce((a, l) => { const p = goods.find((x) => x.id === l.productId)!; return a + n(p.price) * l.quantity * (1 + n(p.taxRate) / 100); }, 0));
        const method = pick(["cash", "card", "transfer"]);
        const key = `sim-${slug}-venta-${String(i).padStart(4, "0")}`, sale = { lines: ls, payments: [{ method, amount: Math.ceil(total) + (method === "cash" ? 5_000 : 0) }], clientKey: key };
        if (method !== "cash") sale.payments[0].amount = total;
        const r = await step("Venta de caja", () => createOrder(owner, s.id, sale as never)); if (!r) continue;
        if (method === "cash") cash = r2(cash + n(r.order.total));
        if (i % 10 === 0) { const again = await step("Reintento de la misma venta", () => createOrder(owner, s.id, sale as never)); check("El reintento no vende dos veces", again?.replayed === true); }
        if (i % 12 === 5) { const rf = await step("Devolución en caja", () => refundOrder(owner, r.order.id, "cash")); if (rf) cash = r2(cash + n(rf.total)); }
      }
      const c = await step("Cerrar caja", () => closeSession(owner, s.id, cash)); if (c) same("Arqueo de caja sin diferencia", n(c.difference), 0);
    }
  }

  // ═════════ Mantenimiento, logística, calidad, SST ═════════
  const signature = "data:image/png;base64,AA";
  for (let i = 0; i < 3; i++) {
    const eq = await step("Crear equipo", () => createEquipment(plant, { name: `Máquina ${i}`, code: `EQ-${i}`, type: "MACHINE" })); if (!eq) continue;
    const m = await step("Crear orden de mantenimiento", () => createMaintenanceOrder(plant, { equipmentId: eq.id, type: pick(["CORRECTIVE", "PREVENTIVE"]), priority: "HIGH", description: "Ruido en el motor", scheduledAt: today })); if (!m) continue;
    await step("Iniciar mantenimiento", () => startMaintenanceOrder(plant, m.id));
    await step("Terminar mantenimiento", () => completeMaintenanceOrder(plant, m.id, { resolution: "Cambio de rodamiento", downtimeMinutes: 30, signatureData: signature, signedByName: "Jefe", executorSignatureData: signature, executorName: "Técnico" }));
  }
  const truck = await step("Crear vehículo", () => saveVehicle(dispatch, { plate: `SIM${100 + index}`, type: "CAMION", docs: { soat: plus(today, 200) } }));
  const driver = await step("Crear conductor", () => saveDriver(dispatch, { fullName: "", employeeId: E(30).id, licenseNumber: `L${index}`, licenseCategory: "C2", licenseDue: plus(today, 300) }));
  if (truck && driver) {
    const free: string[] = []; for (let i = 0; i < 3; i++) { const s = await step("Crear pedido", () => createSalesOrder(sales, { customerId: pick(customers).id, warehouseId: wh.id, lines: [line(goods[i], 2)] })); if (s) { free.push(s.id); await okOrder(s.id); } }
    const route = await step("Crear ruta de entrega", () => createRoute(dispatch, { date: today, vehicleId: truck.id, driverId: driver.id, salesOrderIds: free }));
    if (route) {
      await step("Iniciar ruta", () => setRouteStatus(dispatch, route.id, "IN_PROGRESS"));
      for (const [k, s] of (await db.deliveryStop.findMany({ where: { routeId: route.id }, orderBy: { position: "asc" } })).entries()) await step("Marcar parada", () => (k === 2 ? setStopStatus(dispatch, route.id, s.id, "FAILED", "Cliente cerrado") : setStopStatus(dispatch, route.id, s.id, "DELIVERED")));
      await step("Registrar costo de transporte", () => createCost(dispatch, { vehicleId: truck.id, date: today, category: "COMBUSTIBLE", amount: 180_000, routeId: route.id }));
      await step("Cerrar ruta", () => setRouteStatus(dispatch, route.id, "DONE"));
      for (const id of free) if ((await db.salesOrder.findUniqueOrThrow({ where: { id } })).deliveryStatus === "full") await step("Facturar pedido", () => invoiceFromSalesOrder(fin, id));
    }
    const inc = await step("Novedad de transporte", () => createIncident(dispatch, { vehicleId: truck.id, date: today, type: "Pinchazo", description: "Llanta trasera" }));
    if (inc) await step("Cerrar novedad de transporte", () => resolveTransportIncident(dispatch, inc.id, "Llanta cambiada"));
  }
  for (let i = 0; i < 4; i++) {
    const nc = await step("Reportar no conformidad", () => createNonconformity(quality, { title: `Producto fuera de medida ${i}`, severity: pick(["LOW", "MEDIUM", "HIGH"]), supplierId: pick(suppliers).id, productId: pick(goods).id } as never)); if (!nc) continue;
    const a = await step("Acción correctiva", () => addCorrectiveAction(quality, nc.id, { title: "Revisar calibración", assigneeId: users[4].id, dueDate: plus(today, 10) }));
    if (a && i % 2) { await step("Cumplir acción correctiva", () => setActionDone(quality, nc.id, a.id, true)); await step("Análisis de causa", () => saveNcAnalysis(quality, nc.id, { rootCause: "Máquina descalibrada" })); await step("Cerrar no conformidad", () => closeNonconformity(quality, nc.id, "Se verificó en tres lotes")); }
  }
  await step("Registro de calidad: queja", () => createQualityRecord(quality, "queja", { data: { date: today, kind: "Queja", description: "Entrega incompleta" } }));
  await step("Registro de calidad: salida no conforme", () => createQualityRecord(quality, "salida-nc", { data: { date: today, description: "Corte", kind: "Producto" } }));
  await step("SST: accidente", () => createSst(quality, "accidente", { data: { kind: "Accidente de trabajo", date: `${ym}-05`, place: "Bodega", description: "Caída", severity: "Leve", disabilityDays: "2", employee: E(40).id } }));
  await step("SST: ausentismo", () => createSst(quality, "ausentismo", { data: { employee: E(41).id, origin: "Enfermedad general", from: `${ym}-03`, days: 3 } }));

  // ═════════ Talento humano: solicitudes de muchas personas ═════════
  const workday = plus(today, 14);
  for (let i = 20; i < Math.min(140, PEOPLE); i++) {
    const me = as(i), k = i % 6, e = E(i), manager = i % 10 === 6 || i % 10 === 0 ? hr : hr;
    if (k === 0) { const t = await step("Pedir vacaciones", () => requestTimeOff(me, e.id, { type: "VACATION", startDate: day(workday), endDate: day(plus(workday, 4)) })); if (t) await step("Decidir ausencia", () => decideTimeOff(manager, t.id, i % 4 ? "APPROVED" : "REJECTED", "Revisado")); }
    if (k === 1) { const t = await step("Pedir permiso", () => requestTimeOff(me, e.id, { type: "PERMIT", subType: "CITA_MEDICA", startDate: day(workday), endDate: day(workday), reason: "Cita" })); if (t) { if (i % 12 === 1) await deny("Aprobar el permiso propio", () => decideTimeOff(me, t.id, "APPROVED", null, true)); await step("Decidir ausencia", () => decideTimeOff(manager, t.id, "APPROVED", null, i % 2 === 0)); } }
    if (k === 2) { const t = await step("Registrar incapacidad", () => requestTimeOff(hr, e.id, { type: "INCAPACITY", incapacityType: "ENFERMEDAD_GENERAL", startDate: day(`${ym}-07`), endDate: day(`${ym}-11`), epsName: "Sura" }, { byHr: true })); if (t) await step("Decidir ausencia", () => decideTimeOff(hr, t.id, "APPROVED")); }
    if (k === 3) { const t = await step("Pedir horas extra", () => requestOvertime(me, e.id, { date: day(`${ym}-15`), startTime: "17:00", endTime: "19:00", overtimeType: "DIURNA", reason: "Entrega urgente" })); if (t) await step("Decidir horas extra", () => decideOvertime(hr, t.id, "APPROVED")); }
    if (k === 4) { const t = await step("Pedir certificado laboral", () => requestCertificate(me, e.id, i % 2 === 0, "Banco")); if (t) await step("Decidir certificado", () => decideCertificate(hr, t.id, "APPROVED")); }
    if (k === 5) { const c = await db.hrRequestCategory.findFirst(); if (c) { const t = await step("Solicitud a Talento Humano", () => createHrTicket(me, { categoryId: c.id, subject: "Carné", description: "Se dañó mi carné" })); if (t) await step("Atender solicitud", () => updateHrTicket(hr, t.id, { status: "FINALIZADO" })); } }
  }
  await deny("Vacaciones en fechas pasadas", () => requestTimeOff(as(50), E(50).id, { type: "VACATION", startDate: day("2026-01-05"), endDate: day("2026-01-09") }));
  for (const i of [45, 46]) await step("Retirar colaborador", async () => { const e = await db.employee.findUniqueOrThrow({ where: { id: E(i).id } }); return updateEmployee(hr, e.id, { name: e.name, position: e.position, hireDate: e.hireDate, contractType: e.contractType, contractEndDate: e.contractEndDate, status: "TERMINATED", terminationDate: day(`${ym}-15`), terminationReason: "RESIGNATION" } as never); });

  // ═════════ Asistencia: todos marcan ═════════
  const actor = await att.actorOf(hr);
  const workers = emps.slice(10);
  await db.attendanceProfile.createMany({ data: workers.map((e, i) => ({ organizationId: o.id, employeeId: e.id, shiftStart: i % 10 === 9 ? "22:00" : "07:00", shiftEnd: i % 10 === 9 ? "06:00" : "16:00", workDays: [1, 2, 3, 4, 5, 6] })) as never });
  // Primera quincena ya trabajada: una marca por persona y día hábil
  const past = Array.from({ length: 15 }, (_, i) => `${ym}-${String(i + 1).padStart(2, "0")}`).filter((d) => day(d).getUTCDay() !== 0);
  await db.attendanceRecord.createMany({ data: past.flatMap((d) => workers.map((e, i) => ({ organizationId: o.id, employeeId: e.id, date: day(d), status: "PRESENT", source: "KIOSK", checkIn: i % 10 === 9 ? "22:00" : "07:00", checkOut: i % 10 === 9 ? "06:00" : "16:00", checkInAt: atClock(d, i % 10 === 9 ? "22:00" : "07:00"), checkOutAt: i % 10 === 9 ? atClock(d, "06:00", 1) : atClock(d, "16:00") }))) as never });
  const mark = `${ym}-22`;
  const ppl = (await step("Ver asistencia de toda la empresa", () => att.people(hr, actor))) ?? [];
  const byId = new Map(ppl.map((p) => [p.id, p]));
  for (const [i, e] of workers.entries()) {
    const p = byId.get(e.id); if (!p || i % 25 === 7) continue; // 4 % falta
    const night = i % 10 === 9, late = i % 13 === 0 ? 35 : i % 5;
    await step("Marcar entrada", () => att.recordPunch(hr, p, atClock(mark, night ? `22:${String(late).padStart(2, "0")}` : `07:${String(late).padStart(2, "0")}`), "KIOSK"));
    if (i % 30 !== 11) await step("Marcar salida", () => att.recordPunch(hr, p, night ? atClock(mark, "06:03", 1) : atClock(mark, "16:04"), "KIOSK"));
  }
  const absent = workers.filter((_, i) => i % 25 === 7).map((e) => e.id).filter((id) => byId.has(id)).slice(0, 6);
  for (const [i, id] of absent.entries()) await step("Decidir falta", () => att.decideCase(hr, actor, { employeeId: id, date: mark, decision: i % 2 ? "UNJUSTIFIED" : "JUST_PAID", note: "Revisado con el jefe" }));
  await step("Cerrar quincena de asistencia", () => att.closePeriod(hr, actor, `${ym}-1`));

  // ═════════ Nómina ═════════
  const settings = (await prisma.organization.findUniqueOrThrow({ where: { id: o.id } })).settings;
  for (const m of [prevYm, ym]) {
    const run = await step(`Liquidar nómina (${PEOPLE} personas)`, () => runPayroll(hr, m, settings)); if (!run) continue;
    check("La nómina no omite a nadie sin razón", run.skipped.filter((s) => !/cuenta de cobro/.test(s.reason)).length === 0, run.skipped.slice(0, 3).map((s) => `${s.name}: ${s.reason}`).join("; "));
    const again = await step("Repetir la nómina del mes", () => runPayroll(hr, m, settings)); check("Repetir la nómina no paga dos veces", (again?.created.length ?? 0) === 0, `${again?.created.length} desprendibles nuevos`);
    await step("Publicar nómina", () => publishPayslips(hr, { period: m }));
    await step("Publicar nómina", () => publishPayslips(hr, { period: `${m}-Q1` })); await step("Publicar nómina", () => publishPayslips(hr, { period: `${m}-Q2` }));
    const slips = await db.payslip.findMany({ where: { period: { startsWith: m } } });
    check("Neto = devengado − deducciones", slips.every((s) => Math.abs(n(s.grossAmount) - n(s.deductions) - n(s.netAmount)) < 1), slips.find((s) => Math.abs(n(s.grossAmount) - n(s.deductions) - n(s.netAmount)) >= 1)?.id);
    check("Ningún neto negativo", slips.every((s) => n(s.netAmount) >= 0));
    const paid = new Set(slips.map((s) => s.employeeId)), due = emps.filter((e) => e.hire <= `${m}-30`);
    check("Cada persona vinculada recibe su pago", due.every((e) => paid.has(e.id)), `${due.filter((e) => !paid.has(e.id)).length} sin pago en ${m}`);
  }

  // ═════════ Dotación, visitas, soporte, encuestas, evaluaciones, tareas ═════════
  await step("Preparar dotación", () => dot.setupDotacion(hr));
  const items = await db.dotacionItem.findMany(), per = await step("Periodo de dotación", () => dot.pickPeriod(hr));
  const item = items.find((x) => !x.hasCut && (x.sizes as string[]).length) ?? items[0];
  if (item) { const size = (item.sizes as string[])[0] ?? ""; for (let i = 20; i < 50; i++) await step("Asignar dotación", () => dot.saveKit(hr, E(i).id, [{ itemId: item.id, size, qty: 1 }])); if (per?.period) await step("Tablero de dotación", () => dot.loadBoard(hr, per.period!.id)); }
  const va = await vis.actorOf(owner), site = await step("Crear sede de visitas", () => vis.saveSite(owner, va, { name: "Sede principal", points: ["Portería"], operatorIds: [users[12].id], capacity: 50 }));
  if (site) for (let i = 0; i < 6; i++) {
    const s = await step("Agendar visita", () => vis.scheduleVisit(owner, va, { siteId: site.id, departmentId: areas[1].id, hostId: users[1].id, firstName: pick(FN), lastName: pick(LN), docType: "CC", docNumber: `5${index}${i}00123`, company: "Visitante SAS", date: today, time: "23:30", reason: "Reunión" })); if (!s) continue;
    const v = s.visit, ra = await vis.actorOf(recep);
    if (i === 5) { await step("Cancelar visita", () => vis.cancelVisit(owner, va, v.id, "Se aplazó")); continue; }
    await step("Registrar ingreso de visita", () => vis.checkIn(recep, ra, { visitId: v.id, docType: "CC", docNumber: `5${index}${i}00123`, firstName: v.firstName, lastName: v.lastName, eps: "Sura", arl: "Sura", consent: true, signature }));
  }
  await step("Preparar soporte", () => ensureHelpdesk(owner));
  for (let i = 0; i < 8; i++) { const t = await step("Crear ticket de soporte", () => createTicket(owner, { subject: `No llegó el pedido ${i}`, description: "Ayuda", customerId: pick(customers).id, priority: int(0, 3) })); if (t) { await step("Responder ticket", () => addMessage(owner, t.id, "Lo revisamos", false, "Soporte")); if (i % 2) await step("Resolver ticket", () => updateTicket(owner, t.id, { stage: "solved" })); } }
  const sv = await step("Crear encuesta", () => createSurvey(owner, { title: "Clima laboral", anonymous: true }));
  if (sv) {
    const q = await step("Agregar pregunta", () => addQuestion(owner, sv.id, { kind: "scale", label: "¿Recomendarías la empresa?", required: true }));
    await step("Abrir encuesta", () => updateSurvey(owner, sv.id, { title: "Clima laboral", description: "", anonymous: true, publicLink: false, status: "open" }));
    if (q) { for (let i = 20; i < Math.min(120, PEOPLE); i++) await step("Responder encuesta", () => submitResponse(as(i), sv.id, { [q.id]: int(1, 5) }, { name: users[i].name })); await deny("Responder dos veces la encuesta", () => submitResponse(as(20), sv.id, { [q.id]: 1 }, { name: "x" })); }
    await step("Resultados de encuesta", () => surveyResults(owner, sv.id));
  }
  const camp = await step("Lanzar evaluaciones de un área", () => launchCampaign(owner, { departmentId: areas[5].id, deadline: plus(today, 20), periodLabel: `${year}-S2` }));
  if (camp) {
    check("Evaluaciones para toda el área", camp.created > 0, JSON.stringify(camp.skipped.slice(0, 2)));
    for (const a of await db.appraisal.findMany({ take: 5 })) {
      const who = await db.employee.findUniqueOrThrow({ where: { id: a.employeeId } });
      const qs = await db.surveyQuestion.findMany({ where: { surveyId: a.surveyId! } }), ans = Object.fromEntries(qs.map((q) => [q.id, q.kind === "scale" ? 4 : "Bien"]));
      const self = as(users.findIndex((u) => u.id === who.userId)), man = as(users.findIndex((u) => u.id === a.managerUserId));
      await step("Autoevaluación", () => submitAppraisalForm(self, a.id, "self", ans, who.name));
      await step("Evaluación del jefe", () => submitAppraisalForm(man, a.id, "manager", ans, "Jefe"));
      await step("Cerrar evaluación", () => finalizeAppraisal(man, a.id, { finalRating: 4, managerNote: "Buen semestre" }));
    }
  }
  for (let i = 0; i < 6; i++) { const t = await step("Crear tarea", () => createTask(owner, { title: `Pendiente ${i}`, assigneeId: users[i + 1].id, dueDate: plus(today, i - 2) })); if (t && i % 2) await step("Terminar tarea", () => setTaskDone(as(i + 1), t.id, true)); }

  // ═════════ Finanzas y activos ═════════
  for (const [c, a] of [["rent", 9_000_000], ["utilities", 2_350_500], ["marketing", 1_200_000]] as const) await step("Registrar gasto", () => createExpense(fin, { spentOn: today, category: c, amount: a, vendor: `Tercero ${c}`, description: c }));
  await step("Registrar otro ingreso", () => createIncome(fin, { receivedOn: today, description: "Venta de chatarra", amount: 350_000, status: "received" }));
  const rec = await step("Gasto recurrente", () => saveRecurring(fin, { name: "Internet", category: "utilities", amount: 280_000, frequency: "monthly", dueDay: 5, startOn: `${ym}-01` })); const rid = (rec as { id?: string } | null)?.id ?? (await db.finRecurringCost.findFirst())?.id;
  if (rid) { await step("Pagar gasto recurrente", () => payRecurring(fin, rid, ym)); await deny("Pagar dos veces el recurrente", () => payRecurring(fin, rid, ym)); }
  for (let i = 0; i < 3; i++) {
    const adv = await step("Pedir anticipo", () => requestAdvance(as(60 + i), { employeeId: E(60 + i).id, amount: 400_000, purpose: "Viaje" })); if (!adv) continue;
    await step("Aprobar anticipo", () => decideDocument(fin2, "employee_advance", adv.id, true)); await step("Pagar anticipo", () => payAdvance(fin, adv.id, {}));
    const r = await step("Crear legalización", () => createReport(as(60 + i), { employeeId: E(60 + i).id, title: "Viaje", advanceId: adv.id })); if (!r) continue;
    await step("Agregar gasto a legalización", () => addReportLine(as(60 + i), r.id, { spentOn: today, category: "travel", amount: 45_000, vendor: "Taxi" }, receipt())); await step("Agregar gasto a legalización", () => addReportLine(as(60 + i), r.id, { spentOn: today, category: "travel", amount: i === 1 ? 49_000 : 20_000, vendor: "Peaje" }, receipt()));
    await step("Enviar legalización", () => submitReport(as(60 + i), r.id)); await step("Aprobar legalización", () => decideDocument(fin2, "expense_report", r.id, true)); await step("Saldar legalización", () => settleReport(fin, r.id, { method: "bank" }));
  }
  for (let i = 0; i < 3; i++) await step("Registrar activo fijo", () => createAsset(fin, { name: `Computador ${i}`, categoryKey: "computers", acquisitionDate: `${prevYm}-01`, inServiceDate: `${prevYm}-01`, cost: 4_800_000 + i }));
  await step("Depreciar", () => runDepreciation(fin, prevYm));

  // ═════════ Permisos: un colaborador raso no hace cosas de otros ═════════
  const raso = as(100);
  const anyQuote = await db.quote.findFirst({ where: { status: "sent" } });
  if (anyQuote) await deny("Colaborador aprueba una cotización", () => go(raso, "quote", anyQuote.id, "approved", "sent"));
  const pend = await db.approval.findFirst({ where: { status: "PENDING" } }); if (pend) await deny("Colaborador decide una aprobación", () => decideApproval(raso, pend.id, true));

  // ═════════ Cuadres ═════════
  const cuadres = async () => {
  const sync = await step("Contabilizar todo", () => syncPostings(fin)); if (sync) { check("Contabilización sin errores", sync.errors.length === 0, sync.errors.slice(0, 3).join(" | ")); check("Nada pendiente por contabilizar", sync.pending === 0, String(sync.pending)); }
  const setup = await loadSetup(fin), from = dayDate("2000-01-01"), to = dayDate("2100-12-31");
  const tb = await step("Balance de prueba", () => trialBalance(fin, from, to));
  if (tb) {
    same("Débitos = créditos", tb.totals.debit, tb.totals.credit);
    const bal = (id: string) => tb.rows.find((r) => r.id === id)?.closing ?? 0;
    const [ac, as_] = [await agingReport(fin, "customers"), await agingReport(fin, "suppliers")];
    same("Cartera en contabilidad = cartera por edades", bal(setup.roles.receivable.id), ac.totals.total);
    same("Proveedores en contabilidad = cuentas por pagar", bal(setup.roles.payable.id), as_.totals.total);
    same("Cartera = saldos de facturas", ac.totals.total, sum(await db.invoice.findMany({ where: { type: { in: ["OUT_INVOICE", "OUT_DEBIT"] }, status: "issued" } }), (i) => n(i.balance)));
  }
  const bs = await step("Balance general", () => balanceSheet(fin, to)); if (bs) check("Activo = pasivo + patrimonio", bs.balanced, `${bs.totalAssets} vs ${bs.totalLiabilities} + ${bs.totalEquity}`);
  await step("Finanzas del mes", () => loadFinance(fin, ym));
  await step("Radar", () => runRadar(owner));
  for (const b of availableBoards(owner)) await step(`Tablero ${b.key}`, async () => { const d = await b.compute(owner, makeRange("30")) as { kpis?: { label: string; value: unknown }[] }; for (const k of d.kpis ?? []) check(`Indicador válido en ${b.key}`, typeof k.value !== "number" || Number.isFinite(k.value), `${k.label}: ${k.value}`); });
  const [quants, moves, internal, products] = [await db.stockQuant.findMany(), await db.stockMovement.findMany(), new Set((await db.location.findMany({ where: { kind: "INTERNAL" } })).map((l) => l.id)), await db.product.findMany()];
  const kardex = new Map<string, number>();
  for (const m of moves) { if (m.toLocationId) kardex.set(`${m.productId}|${m.toLocationId}`, (kardex.get(`${m.productId}|${m.toLocationId}`) ?? 0) + n(m.quantity)); if (m.fromLocationId) kardex.set(`${m.productId}|${m.fromLocationId}`, (kardex.get(`${m.productId}|${m.fromLocationId}`) ?? 0) - n(m.quantity)); }
  const badK = quants.filter((q) => Math.abs((kardex.get(`${q.productId}|${q.locationId}`) ?? 0) - n(q.quantity)) > 1e-6); check("Kardex = existencias", badK.length === 0, `${badK.length} descuadres`);
  const badP = products.filter((p) => Math.abs(quants.filter((q) => q.productId === p.id && internal.has(q.locationId)).reduce((s, q) => s + n(q.quantity), 0) - n(p.stock)) > 1e-6); check("Existencia del producto = suma de bodegas", badP.length === 0, badP.map((p) => p.sku).join(","));
  check("Sin existencias negativas", quants.every((q) => !internal.has(q.locationId) || n(q.quantity) > -1e-9));
  const failed = await db.domainEvent.findMany({ where: { status: { not: "PROCESSED" } }, take: 3 }); check("Todos los eventos se procesaron", failed.length === 0, failed.map((e) => `${e.type}: ${e.error?.slice(-200)}`).join(" | "));
  const autos = await db.automationRun.findMany({ where: { error: { not: null } }, take: 3 }); check("Automatizaciones sin error", autos.length === 0, autos.map((a) => a.error).join(" | "));
  };
  await cuadres();
  if (HARD) {
    const { situaciones } = await import("./sim-situaciones");
    await situaciones({ o, db, sys, as, users, emps, owner, sales, stock, fin, fin2, quality, plant, hr, buyer, dispatch, boss, raso, wh, wh2, goods, raws, fins, customers, suppliers, areas, line, go, step, deny, check, same, passwordHash, okOrder, ym, today, kind });
    await cuadres();
  }
}

async function main() {
  const passwordHash = await hashPassword("Simulacion-2026!");
  await prisma.plan.upsert({ where: { key: "enterprise" }, update: {}, create: { key: "enterprise", name: "Enterprise", modules: ["*"], limits: { users: null } } });
  for (let i = FROM; i < FROM + COUNT; i++) {
    const t0 = Date.now();
    try { await company(i, passwordHash); } catch (e) { rows.push({ org, step: "La simulación se detuvo", kind: "falla", msg: (e as Error).stack?.slice(0, 700) ?? String(e) }); }
    console.log(`${org}: ${Math.round((Date.now() - t0) / 1000)}s, ${rows.filter((r) => r.org === org).length} hallazgos`);
    writeFileSync(OUT, JSON.stringify({ checks, rows, stats: Object.fromEntries(stats) }));
  }
}
main().catch((e) => { console.error(e); process.exitCode = 1; }).finally(() => prisma.$disconnect());
