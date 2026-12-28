import { resolve } from "node:path";
import { NextRequest } from "next/server";
import readXlsxFile from "read-excel-file/node";
import { prisma } from "@/lib/core/prisma";
import { generateApiKey } from "@/lib/core/api-auth";
import { saveFile } from "@/lib/core/files";
import { executeTransition, getWorkflow } from "@/lib/core/workflow";
import { createCustomer } from "@/lib/apps/crm";
import { createProduct } from "@/lib/apps/inventory";
import { createEmployee } from "@/lib/apps/hr";
import { createSalesOrder } from "@/lib/apps/sales-orders";
import { createTransfer, defaultWarehouse, operationType, validateTransfer } from "@/lib/apps/stock";
import { invoiceFromSalesOrder } from "@/lib/apps/invoicing";
import { createExpense } from "@/lib/apps/finance";
import { localDay, syncPostings } from "@/lib/apps/accounting";
import { createAsset } from "@/lib/apps/fixed-assets";
import { addReportLine, createReport } from "@/lib/apps/expense-reports";
import { deliver, loadBoard, pickPeriod, saveKit, setupDotacion } from "@/lib/apps/dotacion/engine";
import { actorOf, saveProfile } from "@/lib/apps/attendance/engine";
import { createCampaign } from "@/lib/apps/sst/psychosocial/campaign";
import { type Kit, pdf, png, plus, type Who } from "./kit";
import { persona, plataforma } from "./plataforma";

/**
 * Todas las descargas y rutas GET/POST. Los datos se crean en la empresa «ajena» del kit (así las demás áreas encuentran
 * la suya intacta) y la persona de otra empresa es la dueña de la principal.
 */
type Any = any; // eslint-disable-line @typescript-eslint/no-explicit-any
type Got = { status: number; type: string; disp: string; text: string; json: Any; buf: Buffer; to: string; headers: Headers };
let first = true;

export async function run(k: Kit) {
  const org = k.other.org.id, db = k.other.db, out: Who = "dueno";
  const get = async (who: Who, route: string, url: string, params: Record<string, string> = {}, init: Any = {}, method = "GET"): Promise<Got> => {
    const mod = await import(resolve(`app/${route}/route.ts`)), h = mod[method] ?? mod.default?.[method];
    const empty = { type: "", disp: "", text: "", json: null, buf: Buffer.alloc(0), headers: new Headers() };
    try {
      const r: Response = await k.run(who, () => h(new NextRequest(`http://127.0.0.1${url}`, { ...init, method }), { params: Promise.resolve(params) }));
      const buf = Buffer.from(await r.arrayBuffer()), text = buf.toString("utf8"); let json: Any = null;
      try { json = JSON.parse(text); } catch { /* no es JSON */ }
      return { status: r.status, type: r.headers.get("content-type") ?? "", disp: r.headers.get("content-disposition") ?? "", text, json, buf, to: r.headers.get("location") ?? "", headers: r.headers };
    } catch (e) {
      const dg = (e as { digest?: string }).digest ?? "";
      if (dg.startsWith("NEXT_REDIRECT")) return { ...empty, status: 307, to: dg.split(";")[2] };
      if (/404|NOT_FOUND/.test(dg)) return { ...empty, status: 404, to: "" };
      k.note(route, "falla", `${who} ${url}: ${(e as Error).stack?.slice(0, 400)}`);
      return { ...empty, status: 500, to: "" };
    }
  };
  /** Nadie de estos puede obtener datos: ni 200 ni archivo. */
  const closed = async (route: string, url: string, params: Record<string, string>, whos: Who[]) => {
    for (const w of whos) { const r = await get(w, route, url, params); k.check(route, r.status >= 300 && r.status !== 500, `${w} no debía descargar ${url}: ${r.status} ${r.text.slice(0, 80)}`); }
  };
  const csv = (route: string, r: Got, ...has: (string | RegExp)[]) => {
    k.check(route, r.status === 200 && /text\/csv/.test(r.type) && /attachment; filename="[\w.-]+\.csv"/.test(r.disp) && r.text.startsWith("\uFEFF"), `${r.status} ${r.type} ${r.disp}`);
    for (const x of has) k.check(route, typeof x === "string" ? r.text.includes(x) : x.test(r.text), `falta ${x} en: ${r.text.slice(0, 300)}`);
    k.check(route, !/undefined|NaN|\[object/.test(r.text), `texto técnico en el archivo: ${/.{0,60}(undefined|NaN|\[object).{0,40}/.exec(r.text)?.[0]}`);
  };
  const sheets = async (route: string, r: Got) => {
    k.check(route, r.status === 200 && /spreadsheetml/.test(r.type) && /\.xlsx/.test(r.disp), `${r.status} ${r.type} ${r.disp} ${r.text.slice(0, 80)}`);
    return new Map((await readXlsxFile(r.buf)).map((s) => [s.sheet, JSON.stringify(s.data)]));
  };

  // ═══ Personas de la empresa ═══
  const W = (s: string) => `d_${s}` as Who;
  for (const [key, permissions] of [["RRHH_D", ["hr.*", "attendance.*", "dotacion.*", "sst.*"]], ["SIN_EXPORTAR", ["*", "deny:export"]], ["SIN_COSTOS", ["*", "deny:costs"]]] as const)
    await db.role.create({ data: { organizationId: org, key, name: key, permissions: [...permissions] } });
  const who = { fin: W("fin"), hr: W("hr"), raso: W("raso"), otro: W("otro"), noexp: W("noexp"), nocost: W("nocost"), ven: W("ven"), cal: W("cal"), bod: W("bod"), adm: W("adm") };
  for (const [w, role] of [[who.fin, "FINANCE"], [who.hr, "RRHH_D"], [who.raso, "EMPLOYEE"], [who.otro, "EMPLOYEE"], [who.noexp, "SIN_EXPORTAR"], [who.nocost, "SIN_COSTOS"], [who.ven, "SALES"], [who.cal, "QUALITY"], [who.bod, "INVENTORY"], [who.adm, "ADMIN"]]) await persona(k, w, { orgId: org, role });
  const boss = await k.ctx("ajeno"), no: Who[] = [who.raso, out, "anonimo"], Y = Number(localDay().slice(0, 4)), today = localDay();
  const mkEmp = async (w: Who, doc: string) => (await createEmployee(boss, { name: k.users[w].name, email: k.users[w].email, position: "Operario", hireDate: new Date("2024-01-15T00:00:00Z"), documentNumber: doc, salaryAmount: 1_800_000, userId: k.users[w].id })).employee;
  const eRaso = await mkEmp(who.raso, "70000001"), eOtro = await mkEmp(who.otro, "70000002");

  // ═══ Datos: venta con lote, factura, gasto, activo ═══
  const wh = await defaultWarehouse(boss), cust = await createCustomer(boss, { name: "=Cliente; Descarga", taxId: "900555111" }), sup = await db.supplier.create({ data: { organizationId: org, name: "Proveedor Descarga", taxId: "800555222" } });
  const p = await createProduct(boss, { sku: "D-1", name: "Producto Descarga", price: 1_000_000, cost: 400_000, stock: 0, tracking: "lot" });
  const rec = await createTransfer(boss, { operationTypeId: (await operationType(boss, wh.id, "RECEIPT")).id, lines: [{ productId: p.id, quantity: 10 }] }), rl = await db.transferLine.findFirstOrThrow({ where: { transferId: rec.id } });
  await validateTransfer(boss, rec.id, undefined, { lots: { [rl.id]: [{ name: "LOTE 1/A", qty: 10, expiresAt: new Date("2030-01-01T00:00:00Z") }] } });
  const so = await createSalesOrder(boss, { customerId: cust.id, warehouseId: wh.id, lines: [{ kind: "PRODUCT", productId: p.id, description: p.name, quantity: 3, unitPrice: 1_000_000, discountPct: 0, taxRate: 19 }] });
  let tr = await db.transfer.findFirst({ where: { sourceId: so.id } });
  if (!tr) { const st = (await db.salesOrder.findUniqueOrThrow({ where: { id: so.id } })).status, t = (await getWorkflow(db, "sales_order"))!.transitions.find((x) => x.fromKey === st && x.toKey !== "canceled")!; await k.run("ajeno", () => executeTransition(boss, "sales_order", so.id, t.id)); tr = await db.transfer.findFirstOrThrow({ where: { sourceId: so.id } }); }
  await validateTransfer(boss, tr.id);
  const inv = await invoiceFromSalesOrder(boss, so.id);
  await createExpense(boss, { spentOn: today, category: "rent", amount: 500_000, vendor: "Arriendos SAS", supplierId: sup.id });
  await syncPostings(boss);
  const asset = await createAsset(boss, { name: "+Portátil; Descarga", categoryKey: "computers", acquisitionDate: `${Y}-01-10`, inServiceDate: `${Y}-01-10`, cost: 4_321_000 });

  // ═══ Contabilidad ═══
  let R = "(app)/accounting/assets/export", U = "/accounting/assets/export";
  csv(R, await get(who.fin, R, U), asset.code, `"'+Portátil; Descarga"`, "4321000,00", "Valor en libros");
  k.check(R, !(await get(who.fin, R, `${U}?q=nadaquever`)).text.includes(asset.code), "el filtro debía aplicar");
  const na = await get(who.nocost, R, U); csv(R, na, asset.code); k.check(R, !na.text.includes("4321000") && !na.text.includes("Costo;"), "sin costos no debía traer valores");
  k.check(R, (await get(who.noexp, R, U)).status === 403, "«no puede exportar» debía dar 403"); await closed(R, U, {}, [who.raso, "anonimo"]);
  k.check(R, !(await get(out, R, U)).text.includes("Portátil; Descarga"), "otra empresa no debía ver este activo");

  R = "(app)/accounting/reports/export"; U = "/accounting/reports/export";
  const tb = await get(who.fin, R, `${U}?r=trial`), tot = tb.text.split("\r\n").find((l) => l.includes("Totales"))?.split(";") ?? [];
  csv(R, tb, "Código;Cuenta;Tipo;Saldo inicial"); k.check(R, tot[4] === tot[5] && tot[4] !== "0,00", `débitos y créditos iguales y con movimiento: ${tot}`);
  const pl = await get(who.fin, R, `${U}?r=pl`); csv(R, pl, "Total ingresos;;;3000000,00", /(Utilidad|Pérdida) del periodo/);
  const bs = await get(who.fin, R, `${U}?r=bs`), val = (t: string) => bs.text.split("\r\n").find((l) => l.startsWith(t))?.split(";")[3];
  csv(R, bs); k.check(R, !!val("Total activo") && val("Total activo") === val("Total pasivo + patrimonio"), `el balance debía cuadrar: ${val("Total activo")} / ${val("Total pasivo + patrimonio")}`);
  const acc = await db.account.findFirstOrThrow({ where: { lines: { some: { partnerNit: { contains: "900555111" } } } } } as Any);
  csv(R, await get(who.fin, R, `${U}?r=ledger&account=${acc.id}`), "Saldo inicial", "Saldo final", `"'=Cliente; Descarga"`);
  for (const [q, s] of [["r=otro", 400], ["", 400], ["r=ledger", 400], ["r=trial&from=2026-12-31&to=2026-01-01", 400]] as const) k.check(R, (await get(who.fin, R, `${U}?${q}`)).status === s, `${q || "sin reporte"} debía dar ${s}`);
  for (const q of ["r=pl", "r=bs"]) k.check(R, (await get(who.nocost, R, `${U}?${q}`)).status === 403, `sin costos ${q} debía negarse`);
  k.check(R, !/\r\n[67]\d*;/.test((await get(who.nocost, R, `${U}?r=trial`)).text), "sin costos el balance de prueba no debía traer cuentas 6 y 7");
  k.check(R, (await get(who.noexp, R, `${U}?r=trial`)).status === 403 && (await get(out, R, `${U}?r=ledger&account=${acc.id}`)).status === 400, "sin exportar 403 y cuenta de otra empresa 400"); await closed(R, `${U}?r=trial`, {}, [who.raso, "anonimo"]);

  // ═══ Lotes ═══
  const lot = await db.stockLot.findFirstOrThrow({ where: { productId: p.id } });
  for (const x of ["retiro", "retiro-ampliado"]) {
    R = `(app)/inventory/lots/[id]/${x}`; U = `/inventory/lots/${lot.id}/${x}`;
    csv(R, await get(who.bod, R, U, { id: lot.id }), `"'=Cliente; Descarga"`, "900555111", /;3[;\r]/);
    k.check(R, (await get(who.noexp, R, U, { id: lot.id })).status === 403 && (await get(who.bod, R, U, { id: "no" })).status === 404, "sin exportar 403, lote inexistente 404"); await closed(R, U, { id: lot.id }, no);
  }

  // ═══ Impuestos ═══
  R = "(app)/tax/reports/exogena"; U = "/tax/reports/exogena";
  for (const f of ["1001", "1007", "1008", "1009"]) csv(R, await get(who.fin, R, `${U}?format=${f}&year=${Y}`), "Concepto;Tipo documento", ...(f === "1007" || f === "1008" ? ["900555111"] : []));
  for (const q of ["format=9&year=2026", "format=1001&year=x"]) k.check(R, (await get(who.fin, R, `${U}?${q}`)).status === 400, `${q} debía dar 400`);
  k.check(R, (await get(who.noexp, R, `${U}?format=1001&year=${Y}`)).status === 403 && !(await get(out, R, `${U}?format=1007&year=${Y}`)).text.includes("900555111"), "sin exportar 403; otra empresa no ve estos terceros"); await closed(R, `${U}?format=1001&year=${Y}`, {}, [who.raso, "anonimo"]);
  R = "(app)/tax/exogena/download"; U = "/tax/exogena/download";
  for (const f of ["1001", "1003", "1005", "1006", "1007", "1008", "1009"]) {
    csv(R, await get(who.fin, R, `${U}?format=${f}&year=${Y}`), ...(f === "1001" ? ["800555222"] : f === "1007" || f === "1008" ? ["900555111"] : []));
    const x = await get(who.fin, R, `${U}?format=${f}&year=${Y}&type=xml`);
    k.check(R, x.status === 200 && /application\/xml/.test(x.type) && /Dmuisca_01\d+\.xml/.test(x.disp) && /^<\?xml/.test(x.text) && (f !== "1007" || x.text.includes("900555111")), `XML ${f}: ${x.status} ${x.disp} ${x.text.slice(0, 120)}`);
  }
  k.check(R, (await get(who.fin, R, `${U}?format=2276&year=${Y}`)).status === 403, "2276 sin permiso de nómina debía dar 403"); csv(R, await get("ajeno", R, `${U}?format=2276&year=${Y}`));
  k.check(R, (await get(who.fin, R, `${U}?format=1&year=${Y}`)).status === 400 && (await get(who.noexp, R, `${U}?format=1001&year=${Y}`)).status === 403, "formato malo 400, sin exportar 403"); await closed(R, `${U}?format=1001&year=${Y}`, {}, [who.raso, "anonimo"]);
  R = "(app)/tax/forms/export"; U = "/tax/forms/export";
  for (const q of [`form=350&year=${Y}&month=12`, `form=300&year=${Y}&p=6`, `form=110&year=${Y}`]) csv(R, await get(who.fin, R, `${U}?${q}`), "Sección;Casilla;Concepto;Valor;Nota");
  for (const q of [`form=350&year=${Y}&month=13`, `form=300&year=${Y}&p=7`, "form=110&year=1", `form=1&year=${Y}`]) k.check(R, (await get(who.fin, R, `${U}?${q}`)).status === 400, `${q} debía dar 400`);
  k.check(R, (await get(who.noexp, R, `${U}?form=110&year=${Y}`)).status === 403, "sin exportar 403"); await closed(R, `${U}?form=110&year=${Y}`, {}, [who.raso, "anonimo"]);

  // ═══ Asistencia y dotación ═══
  R = "(app)/asistencia/nomina/excel"; U = "/asistencia/nomina/excel";
  await saveProfile(boss, await actorOf(boss), eRaso.id, { shiftStart: "08:00", shiftEnd: "17:00", workDays: [1, 2, 3, 4, 5], exempt: false });
  const pm = new Date(`${today.slice(0, 7)}-01T12:00:00Z`); pm.setUTCDate(0); const prev = pm.toISOString().slice(0, 7);
  await db.attendanceRecord.create({ data: { organizationId: org, employeeId: eRaso.id, date: new Date(`${prev}-10T00:00:00Z`), checkIn: "09:00", checkOut: "17:00", shiftStart: "08:00", shiftEnd: "17:00", lateMin: 60 } });
  const xa = await sheets(R, await get(who.hr, R, `${U}?q=${prev}-1`));
  k.check(R, xa.has("Resumen") && xa.get("Resumen")!.includes(eRaso.name) && xa.has("Detalle"), `novedades: ${[...xa.keys()]} ${xa.get("Resumen")?.slice(-300)}`);
  k.check(R, (await get(who.hr, R, `${U}?q=2026-13-1`)).status === 400 && (await get(who.noexp, R, `${U}?q=${prev}-1`)).status === 403, "quincena inválida 400; sin exportar 403"); await closed(R, `${U}?q=${prev}-1`, {}, [who.raso, who.fin, "anonimo"]);

  R = "(app)/dotacion/export"; U = "/dotacion/export";
  k.check(R, (await get(who.hr, R, U)).status === 404, "sin preparar debía avisar 404");
  await setupDotacion(boss);
  const it = await db.dotacionItem.findFirstOrThrow({ where: { hasCut: false } }), size = (it.sizes as string[])[0], per = (await pickPeriod(boss)).period!;
  for (const e of [eRaso, eOtro]) await saveKit(boss, e.id, [{ itemId: it.id, size, qty: 2 }]);
  const dl = await deliver(boss, { periodId: per.id, employeeId: eRaso.id, lines: [{ itemId: it.id, size, qty: 1 }], signature: `data:image/png;base64,${Buffer.from(await png().arrayBuffer()).toString("base64")}` });
  const xd = await sheets(R, await get(who.hr, R, U)); await loadBoard(boss, per.id);
  k.check(R, ["Personas", "Por comprar", "Entregas", "Pendientes", "Por revisar"].every((s) => xd.has(s)) && xd.get("Personas")!.includes("70000001") && xd.get("Personas")!.includes("1800000") && xd.get("Entregas")!.includes(dl.number) && xd.get("Pendientes")!.includes(eOtro.name), `hojas: ${[...xd.keys()]}`);
  const xb = await sheets(R, await get(who.hr, R, `${U}?only=comprar&p=${per.id}`)); k.check(R, xb.size === 1 && xb.get("Por comprar")!.includes(it.name), `solo por comprar: ${[...xb]}`);
  k.check(R, (await get(who.noexp, R, U)).status === 403, "sin exportar 403"); await closed(R, U, {}, [who.raso, who.fin, "anonimo"]);

  // ═══ Importar ═══
  R = "(app)/import/template/[entity]";
  for (const e of ["customer", "product", "supplier", "contact", "employee"]) csv(R, await get(who.adm, R, `/import/template/${e}`, { entity: e }), ...(e === "customer" ? ["EJEMPLO Comercial", "compras@ejemplo.com"] : []));
  k.check(R, (await get(who.adm, R, "/import/template/invoice", { entity: "invoice" })).status === 404, "entidad no importable 404"); await closed(R, "/import/template/customer", { entity: "customer" }, [who.raso, who.fin, "anonimo"]);
  const job = await db.importJob.create({ data: { organizationId: org, entityType: "customer", fileName: "mis clientes.xlsx", status: "FAILED", headers: ["Nombre", "Correo"], rows: [{ Nombre: "=1+1", Correo: "malo" }], errors: [{ row: 2, field: "Correo", message: "Email inválido" }], totalRows: 1, createdById: k.users.ajeno.id } });
  R = "(app)/import/[id]/errors"; csv(R, await get(who.adm, R, `/import/${job.id}/errors`, { id: job.id }), `"2";"Correo";"Email inválido";"'=1+1";"malo"`);
  k.check(R, (await get(who.adm, R, "/import/x/errors", { id: "x" })).status === 404, "inexistente 404"); await closed(R, `/import/${job.id}/errors`, { id: job.id }, no);

  // ═══ Conocimiento, auditoría y psicosocial ═══
  const doc = await db.knowledgeItem.create({ data: { organizationId: org, type: "PROCEDURE", title: "Procedimiento descarga", status: "published", version: 2, docCode: "PR-D-01" } });
  for (const w of [who.raso, who.otro]) await db.knowledgeDistribution.create({ data: { organizationId: org, itemId: doc.id, kind: "USER", refId: k.users[w].id } });
  await db.knowledgeReadAck.create({ data: { organizationId: org, itemId: doc.id, version: 2, userId: k.users[who.raso].id, ip: "10.0.0.1", userAgent: "Navegador" } });
  R = "(app)/knowledge/[id]/lecturas"; U = `/knowledge/${doc.id}/lecturas`; const lec = await get(who.cal, R, U, { id: doc.id });
  csv(R, lec, /d_otro Simulacro;[^\r]*;Pendiente/, /d_raso Simulacro;[^\r]*;Leído y entendido;[^\r]*10\.0\.0\.1/); k.check(R, lec.text.trim().split("\r\n").length === 3, "un pendiente y una lectura");
  k.check(R, (await get(who.noexp, R, U, { id: doc.id })).status === 403 && (await get(who.cal, R, U, { id: "x" })).status === 404, "sin exportar 403, inexistente 404"); await closed(R, U, { id: doc.id }, no);
  R = "(app)/settings/audit/export"; U = "/settings/audit/export";
  csv(R, await get(who.adm, R, U), "Fecha;Hora;Quién;Qué pasó", "DotacionDelivered", dl.id);
  k.check(R, (await get(who.adm, R, `${U}?q=DotacionDelivered&desde=${plus(-1)}&hasta=${plus(1)}`)).text.trim().split("\r\n").length === 2 && (await get(who.adm, R, `${U}?desde=${plus(2)}`)).text.trim().split("\r\n").length === 1, "los filtros debían aplicar");
  k.check(R, (await get(who.noexp, R, U)).status === 403 && !(await get(out, R, U)).text.includes(dl.id), "sin exportar 403; otra empresa no ve esta auditoría"); await closed(R, U, {}, [who.raso, who.fin, "anonimo"]);
  const psy = await createCampaign(boss, { name: "Batería descarga", periodStart: plus(-5), periodEnd: plus(5), instruments: ["intralaboral"], psychologistUserId: "", psychologistName: "Psi", psychologistDoc: "1", psychologistPostgrad: "SST", psychologistCard: "1", psychologistLicense: "1" });
  R = "(app)/sst/psicosocial/[id]/resultados/csv"; U = `/sst/psicosocial/${psy.id}/resultados/csv`;
  for (const g of ["", "?g=area", "?g=position", "?g=raro"]) csv(R, await get(who.cal, R, U + g, { id: psy.id }), "Aplicación;Forma;Grupo;Personas");
  k.check(R, (await get(who.noexp, R, U, { id: psy.id })).status === 403 && (await get(who.cal, R, U, { id: "x" })).status === 404, "sin exportar 403, inexistente 404"); await closed(R, U, { id: psy.id }, no);

  // ═══ Archivos ═══
  const cr = await k.ctx(who.raso), rep = await createReport(cr, { employeeId: eRaso.id, title: "Viaje" }), rline = await addReportLine(cr, rep.id, { spentOn: today, category: "travel", amount: 50_000, vendor: "Taxi" }, pdf("recibo año.pdf"), { employeeId: eRaso.id });
  const sup1 = await db.fileObject.findFirstOrThrow({ where: { entityId: rline.id } });
  R = "(app)/empleado/gastos/soporte/[id]"; const mine = await get(who.raso, R, `/empleado/gastos/soporte/${sup1.id}`, { id: sup1.id });
  k.check(R, mine.status === 200 && mine.type === "application/pdf" && mine.buf.length === sup1.size && mine.disp.includes(encodeURIComponent("recibo año.pdf")), `${mine.status} ${mine.type}`); await closed(R, `/empleado/gastos/soporte/${sup1.id}`, { id: sup1.id }, [who.otro, out, "anonimo"]);
  R = "files/[id]"; const F = (w: Who, id: string, q = "") => get(w, R, `/files/${id}${q}`, { id });
  const opens = async (what: string, id: string, yes: Who[], nope: Who[]) => {
    for (const w of yes) k.check(R, (await F(w, id)).status === 200, `${what}: ${w} debía abrirlo`);
    for (const w of nope) { const r = await F(w, id); k.check(R, [401, 403, 404].includes(r.status), `${what}: ${w} NO debía abrirlo (${r.status})`); }
    k.check(R, (await F(out, id)).status === 404 && (await F("anonimo", id)).status === 401, `${what}: otra empresa 404 y sin sesión 401`);
  };
  await opens("soporte de legalización", sup1.id, [who.fin], [who.raso, who.ven]);
  const file = (entityType: string, entityId: string | null, f = pdf()) => saveFile(boss, f, { entityType, entityId });
  await opens("adjunto de cliente", await file("att:customer", cust.id), [who.ven, who.fin], [who.raso, who.hr]);
  await opens("adjunto de factura", await file("att:invoice", inv.id), [who.fin], [who.raso, who.bod]);
  const ex = await db.finExpense.findFirstOrThrow(); await opens("adjunto de gasto", await file("att:fin_expense", ex.id), [who.fin], [who.raso, who.ven]);
  await opens("foto de producto", await file("product_image", p.id, png()), [who.ven, who.bod], [who.raso]);
  const dfile = await file("hr_document", null), hd = await db.employeeDocument.create({ data: { organizationId: org, employeeId: eRaso.id, category: "CONTRACT", name: "Contrato", fileId: dfile } });
  await db.fileObject.update({ where: { id: dfile }, data: { entityId: hd.id } }); await opens("contrato del colaborador", dfile, [who.raso, who.hr], [who.otro, who.ven]);
  await opens("foto de una visita", await file("visit_evidence", "no-existe", png()), [], [who.raso, who.ven]);
  await opens("firma de entrega de dotación", dl.signatureFileId!, [who.hr], [who.otro, who.ven]);
  const raw = (name: string, mimeType: string, storageKey = "db:x", entityType: string | null = "att:customer") => db.fileObject.create({ data: { organizationId: org, name, mimeType, size: 4, storageKey, entityType, entityId: cust.id, data: Buffer.from("<b/>") } });
  const html = await F(who.ven, (await raw("x.html", "text/html")).id), pd = await F(who.fin, sup1.id), pdd = await F(who.fin, sup1.id, "?download=1");
  k.check(R, /attachment/.test(html.disp) && html.type === "application/octet-stream" && /sandbox/.test(html.headers.get("content-security-policy") ?? ""), "un HTML subido debía descargarse, no abrirse");
  k.check(R, /^inline/.test(pd.disp) && /^attachment/.test(pdd.disp) && pd.headers.get("x-content-type-options") === "nosniff", "PDF en el navegador, o descarga si se pide");
  k.check(R, (await F(who.ven, (await raw("v.mp4", "video/mp4", "sb:x/y")).id)).status === 503, "sin Supabase el video debía responder «no disponible»");

  // ═══ API v1 ═══
  const keyOf = async (scopes: string[], createdById: string, extra: object = {}) => { const g = generateApiKey(); await prisma.apiKey.create({ data: { organizationId: org, name: "Descargas", prefix: g.prefix, keyHash: g.hash, scopes, createdById, ...extra } }); return g.token; };
  const api = (token: string | null, path: string, body?: unknown) => { const [resource, id] = path.split("?")[0].split("/").filter(Boolean); const route = !resource ? "api/v1" : id ? "api/v1/[resource]/[id]" : "api/v1/[resource]"; return get("anonimo", route, `/api/v1/${path}`, { resource, id }, { headers: { ...(token ? { authorization: `Bearer ${token}` } : {}) }, ...(body === undefined ? {} : { body: typeof body === "string" ? body : JSON.stringify(body) }) }, body === undefined ? "GET" : "POST"); };
  R = "api/v1"; const all = await keyOf(["*"], k.users.ajeno.id), read = await keyOf(["crm.customers.read"], k.users.ajeno.id), idx = await api(all, "");
  k.check(R, idx.status === 200 && idx.json.organizationId === org && idx.json.resources.length === 11, `índice: ${idx.status} ${idx.json?.resources?.length}`); k.check(R, (await api(read, "")).json.resources.map((r: Any) => r.name).join() === "customers,contacts", "la llave limitada solo ve clientes y contactos");
  for (const [what, t] of [["sin llave", null], ["inventada", `ok_deadbeef_${"0".repeat(48)}`], ["vencida", await keyOf(["*"], k.users.ajeno.id, { expiresAt: new Date(Date.now() - 1000) })], ["revocada", await keyOf(["*"], k.users.ajeno.id, { revokedAt: new Date() })], ["de alguien que ya no está", await keyOf(["*"], k.users.dueno.id)]] as const) for (const path of ["", "customers", `customers/${cust.id}`]) k.check(R, (await api(t, path)).status === 401, `llave ${what} en /${path} debía dar 401`);
  const ids: Record<string, string> = { customers: cust.id, products: p.id, invoices: inv.id, "sales-orders": so.id, suppliers: sup.id, employees: eRaso.id };
  for (const name of ["customers", "contacts", "opportunities", "quotes", "sales-orders", "invoices", "products", "suppliers", "purchase-orders", "employees", "bills"]) {
    const l = await api(all, `${name}?limit=1`); k.check(`api/v1/${name}`, l.status === 200 && l.json.data.length <= 1 && l.json.limit === 1 && l.json.hasMore === l.json.total > 1 && !/organizationId|portalToken|publicToken|accessToken/.test(l.text), `${l.status} ${l.text.slice(0, 200)}`);
    if (ids[name]) { const o = await api(all, `${name}/${ids[name]}`); k.check(`api/v1/${name}/id`, o.status === 200 && o.json.data.id === ids[name] && !/portalToken|publicToken|accessToken|birthDate|hrNotes/.test(o.text), `${o.status} ${o.text.slice(0, 300)}`); }
    k.check(`api/v1/${name}/id`, (await api(all, `${name}/no-existe`)).status === 404, "inexistente debía dar 404");
  }
  R = "api/v1/[resource]"; k.check(R, (await api(all, `customers?q=descarga`)).json.total === 1 && (await api(all, "customers?q=zzz")).json.total === 0, "la búsqueda debía filtrar");
  k.check(R, (await api(all, `customers/${k.customers[0].id}`)).status === 404, "la llave no debía leer clientes de otra empresa");
  k.check(R, (await api(read, "products")).status === 403 && (await api(read, "customers", {})).status === 403 && (await api(all, "nada")).status === 404 && (await api(all, "invoices", {})).status === 405, "permiso 403, desconocido 404, sin altas 405");
  const c1 = await api(all, "customers", { name: "Por API", taxId: "900777888" }), p1 = await api(all, "products", { sku: "API-1", name: "Por API", price: 100, cost: 50 });
  k.check(R, c1.status === 201 && !!(await db.customer.findUnique({ where: { id: c1.json.data.id } })) && p1.status === 201 && Number(p1.json.data.cost) === 50, `altas: ${c1.status} ${p1.status} ${p1.text.slice(0, 200)}`);
  for (const [path, body, s] of [["customers", "{", 400], ["customers", { name: "" }, 422], ["products", { sku: "API-1", name: "Repetido", price: 1 }, 422], ["customers", "[]", 422], ["customers", "null", 422]] as const) { const r = await api(all, path, body); k.check(R, r.status === s, `POST ${path} ${JSON.stringify(body)} debía dar ${s}: ${r.status} ${r.text.slice(0, 160)}`); }
  const cheap = await keyOf(["*", "deny:costs"], k.users.ajeno.id), nopay = await keyOf(["hr.employees.read"], k.users.ajeno.id);
  k.check(R, !("cost" in (await api(cheap, `products/${p.id}`)).json.data) && (await api(cheap, "bills")).status === 403 && !("salaryAmount" in (await api(nopay, `employees/${eRaso.id}`)).json.data) && "salaryAmount" in (await api(all, `employees/${eRaso.id}`)).json.data, "costos y salarios solo con permiso");
  k.check(R, (await get(who.ven, "api/v1/[resource]", "/api/v1/customers", { resource: "customers" })).status === 200 && (await get(who.raso, "api/v1/[resource]", "/api/v1/customers", { resource: "customers" })).status === 403, "con sesión: Comercial sí, colaborador no");
  const nested = await api(all, `sales-orders/${so.id}`); k.check("api/v1/sales-orders/id", !/"organizationId"/.test(nested.text), "el id interno de la empresa sale en los registros relacionados (cliente, líneas)");
  R = "api/v1/[resource]"; const deep = await api(cheap, `sales-orders/${so.id}`); k.check(R, !/"cost":/.test(deep.text), `sin costos, el pedido no debía traer el costo del producto: ${/.{0,40}"cost":.{0,30}/.exec(deep.text)?.[0]}`);

  // ═══ Tareas programadas ═══
  R = "api/cron/[job]"; const cron = (job: string, auth?: string) => get("anonimo", R, `/api/cron/${job}`, { job }, auth ? { headers: { authorization: auth } } : {}), old = process.env.CRON_SECRET, secret = "secreto-inventado-local-1234";
  try {
    process.env.CRON_SECRET = "corto"; k.check(R, (await cron("events", "Bearer corto")).status === 401, "un secreto corto debía dejar la tarea cerrada");
    process.env.CRON_SECRET = secret;
    k.check(R, (await cron("events")).status === 401 && (await cron("events", "Bearer otro")).status === 401 && (await cron("nada", `Bearer ${secret}`)).status === 404, "sin secreto 401, tarea desconocida 404");
    if (first) { first = false; for (const j of ["events", "webhooks", "odoo"]) { const r = await cron(j, `Bearer ${secret}`); k.check(R, r.status === 200 && r.json?.job === j && typeof r.json.processed === "number", `${j}: ${r.status} ${r.text.slice(0, 200)}`); } }
  } finally { if (old === undefined) delete process.env.CRON_SECRET; else process.env.CRON_SECRET = old; }

  // ═══ Demostración ═══
  R = "demo"; const jar = k.jars.get("anonimo")!, demo = async (email?: string, next = "") => { if (email) process.env.PUBLIC_DEMO_EMAIL = email; else delete process.env.PUBLIC_DEMO_EMAIL; jar.clear(); const r = await get("anonimo", R, `/demo${next}`), s = jar.has("orkest_session"); jar.clear(); return { to: new URL(r.to).pathname, s }; }, od = process.env.PUBLIC_DEMO_EMAIL, op = process.env.WORKEZT_OPERATIONAL;
  try {
    let d = await demo(); k.check(R, d.to === "/login" && !d.s, "sin demostración configurada va a ingresar");
    d = await demo(k.users[who.raso].email, "?next=/tasks"); k.check(R, d.to === "/tasks" && d.s, `con demostración debía entrar: ${d.to}`);
    d = await demo(k.users[who.raso].email, "?next=//malo.local"); k.check(R, d.to !== "//malo.local" && d.s, "no debía salir a otro sitio");
    d = await demo((await plataforma(k)).email); k.check(R, d.to === "/login" && !d.s, "nunca como administrador de Workezt");
    process.env.WORKEZT_OPERATIONAL = "1"; d = await demo(k.users[who.raso].email); k.check(R, d.to === "/login" && !d.s, "en operación la demostración está cerrada");
  } finally { jar.clear(); for (const [n, v] of [["PUBLIC_DEMO_EMAIL", od], ["WORKEZT_OPERATIONAL", op]] as const) if (v === undefined) delete process.env[n]; else process.env[n] = v; }

  // La empresa ajena queda sin estas personas (cupos de usuarios de otras áreas)
  await db.apiKey.deleteMany({}); await db.membership.deleteMany({ where: { userId: { in: Object.values(who).map((w) => k.users[w].id) } } });
}
