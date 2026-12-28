/* Situaciones difíciles sobre una empresa ya simulada (la llama sim-empresas.ts con --hard=1). */
import { prisma } from "@/lib/core/prisma";
import { tenantDb } from "@/lib/core/db";
import { applyTemplate, enableModules, ensureModuleBases } from "@/lib/templates/apply";
import { decideApproval } from "@/lib/core/approvals";
import { createProduct, updateProduct } from "@/lib/apps/inventory";
import { createQuote } from "@/lib/apps/sales";
import { createSalesOrder } from "@/lib/apps/sales-orders";
import { createCustomer, setCustomerArchived } from "@/lib/apps/crm";
import { adjustStock, createTransfer, operationType, registerInOut, reverseTransfer, transferBetweenWarehouses, validateTransfer } from "@/lib/apps/stock";
import { billFromPurchaseOrder, creditNote, invoiceFromSalesOrder, registerPayment } from "@/lib/apps/invoicing";
import { createPurchaseOrder, createRequisition, rfqFromRequisition } from "@/lib/apps/purchasing";
import { createBom, createProduction, produce } from "@/lib/apps/manufacturing";
import { registerCustomerReturn } from "@/lib/apps/returns";
import { closeSession, createOrder, ensurePos, openSession, refundOrder } from "@/lib/apps/pos";
import { createExpense, loadFinance, payRecurring, saveRecurring } from "@/lib/apps/finance";
import { createEmployee, decideTimeOff, requestTimeOff, updateEmployee } from "@/lib/apps/hr";
import { runPayroll } from "@/lib/apps/payroll-run";
import { legalPayroll } from "@/lib/apps/payroll";
import { actorOf, people, recordPunch } from "@/lib/apps/attendance/engine";
import { atClock } from "@/lib/apps/attendance/rules";
import { dayDate, localDay, setLockDate, syncPostings, trialBalance } from "@/lib/apps/accounting";
import { runDepreciation } from "@/lib/apps/fixed-assets";
import { safeAction } from "@/lib/ui/action";
import { createTicket } from "@/lib/apps/helpdesk";
import { createTask } from "@/lib/apps/tasks";
import { createNonconformity } from "@/lib/apps/quality/nc";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type H = any;
const n = (v: unknown) => Number(v ?? 0);
const D = (s: string) => new Date(`${s}T00:00:00.000Z`);
const wins = async (ps: Promise<unknown>[]) => (await Promise.allSettled(ps)).filter((r) => r.status === "fulfilled").length;

export async function situaciones(h: H) {
  const { o, db, sys, as, users, emps, owner, sales, stock, fin, plant, hr, buyer, boss, raso, wh, wh2, goods, raws, customers, suppliers, line, go, step, deny, check, same, okOrder, ym, today, kind } = h;
  const mk = async (qty: number, extra: object = {}) => createProduct(stock, { sku: `H${Math.random().toString(36).slice(2, 9)}`, name: "Prueba difícil", price: 10_000, cost: 4_000, stock: qty, ...extra });
  const order = async (p: H, q: number) => { const s = await createSalesOrder(sales, { customerId: customers[0].id, warehouseId: wh.id, lines: [line(p, q)] }); await okOrder(s.id); return s; };
  const trOf = (id: string) => db.transfer.findFirstOrThrow({ where: { sourceId: id, status: { notIn: ["done", "canceled"] } }, include: { lines: true } });
  const at = async (p: H) => n((await db.product.findUniqueOrThrow({ where: { id: p.id } })).stock);

  // ═══ 1. Doble clic y dos personas a la vez ═══
  await step("D1 entregar dos veces a la vez", async () => {
    const p = await mk(10), s = await order(p, 4), t = await trOf(s.id);
    await wins([validateTransfer(stock, t.id), validateTransfer(h.dispatch, t.id), validateTransfer(stock, t.id)]);
    same("Triple clic en entregar descuenta una vez", await at(p), 6);
    const inv = await wins([invoiceFromSalesOrder(fin, s.id), invoiceFromSalesOrder(h.fin2, s.id), invoiceFromSalesOrder(fin, s.id)]);
    check("Triple clic en facturar deja una factura", inv === 1 && (await db.invoice.count({ where: { salesOrderId: s.id } })) === 1, `${inv} facturas`);
    const i = await db.invoice.findFirstOrThrow({ where: { salesOrderId: s.id } });
    await wins([1, 2, 3].map(() => registerPayment(fin, { invoiceId: i.id, amount: n(i.total), strict: true })));
    same("Triple clic en cobrar cobra una vez", (await db.payment.findMany({ where: { invoiceId: i.id } })).reduce((a: number, x: H) => a + n(x.amount), 0), n(i.total));
    await deny("Anular con nota crédito dos veces", async () => { if ((await wins([creditNote(fin, i.id, undefined, "x"), creditNote(fin, i.id, undefined, "x")])) < 2) throw new Error("bien"); });
  });
  await step("D2 últimas unidades para dos vendedores", async () => {
    const p = await mk(5), a = await order(p, 5), b = await order(p, 5);
    const [ta, tb] = [await trOf(a.id), await trOf(b.id)];
    await wins([validateTransfer(stock, ta.id), validateTransfer(stock, tb.id)]);
    check("No se vende dos veces la misma existencia", (await at(p)) >= 0, `quedó en ${await at(p)}`);
  });
  await step("D3 numeración con diez a la vez", async () => {
    const rs = await Promise.all(Array.from({ length: 10 }, (_, i) => createQuote(as(13 + (i % 5)), { customerId: customers[i % customers.length].id, lines: [line(goods[0], 1)] })));
    check("Diez cotizaciones a la vez tienen números distintos", new Set(rs.map((r: H) => r.number)).size === 10);
  });
  await step("D4 misma cédula a la vez", async () => {
    const doc = `77${Date.now()}`, d = { name: "Doble Ingreso", position: "Auxiliar", hireDate: D(today), documentNumber: doc, salaryAmount: 2_500_000 };
    await wins([createEmployee(hr, { ...d }), createEmployee(hr, { ...d }), createEmployee(hr, { ...d })]);
    const c = await db.employee.count({ where: { documentNumber: doc } }); check("Doble clic al contratar crea una sola ficha", c === 1, `${c} fichas con la misma cédula`);
  });
  await step("D5 mismo cliente a la vez", async () => {
    const d = { name: "Cliente Doble SAS", taxId: "901777888" }; await wins([1, 2, 3].map(() => createCustomer(sales, { ...d })));
    const c = await db.customer.count({ where: { name: d.name } }); check("Doble clic al crear cliente crea uno solo", c === 1, `${c} clientes con el mismo NIT`);
  });
  await step("D6 mismo código de producto a la vez", async () => {
    await wins([1, 2, 3].map(() => createProduct(stock, { sku: "DOBLE", name: "Doble", price: 1, cost: 1 }))); const c = await db.product.count({ where: { sku: "DOBLE" } }); check("Doble clic al crear producto crea uno solo", c === 1, String(c));
  });
  await step("D7 comprar y recibir a la vez", async () => {
    const p = await mk(0), po = await createPurchaseOrder(buyer, { supplierId: suppliers[0].id, warehouseId: wh.id, lines: [{ productId: p.id, description: "x", quantity: 10, unitPrice: 4_000, taxRate: 19 }] });
    await wins([go(buyer, "purchase_order", po.id, "purchase", "draft"), go(buyer, "purchase_order", po.id, "purchase", "draft")]);
    check("Confirmar dos veces deja una recepción", (await db.transfer.count({ where: { sourceId: po.id, status: { not: "canceled" } } })) === 1);
    const t = await trOf(po.id); await wins([validateTransfer(stock, t.id), validateTransfer(stock, t.id)]); same("Recibir dos veces suma una", await at(p), 10);
    await wins([billFromPurchaseOrder(fin, po.id, "DOB-1"), billFromPurchaseOrder(fin, po.id, "DOB-2")]);
    const bs = await db.bill.findMany({ where: { purchaseOrderId: po.id } }); check("Facturar compra dos veces deja una", bs.length === 1, String(bs.length));
    const b = await db.bill.findFirstOrThrow({ where: { id: bs[0].id } }); await wins([1, 2].map(() => registerPayment(fin, { billId: b.id, amount: n(b.balance), strict: true })));
    same("Pagar dos veces paga una", (await db.payment.findMany({ where: { billId: b.id } })).reduce((a: number, x: H) => a + n(x.amount), 0), n(b.balance));
  });
  await step("D8 requisición convertida dos veces", async () => {
    const rq = await createRequisition(plant, { warehouseId: wh.id, lines: [{ productId: goods[0].id, description: "x", quantity: 2, unitPrice: 10 }] }); await go(plant, "requisition", rq.id, "submitted", "draft"); await go(boss, "requisition", rq.id, "approved", "submitted");
    await wins([1, 2, 3].map(() => rfqFromRequisition(buyer, rq.id, suppliers[0].id))); const c = await db.purchaseOrder.count({ where: { requisitionId: rq.id } }); check("Una requisición genera una sola orden", c === 1, String(c));
  });
  await step("D9 gasto recurrente dos veces", async () => {
    await saveRecurring(fin, { name: "Doble pago", category: "rent", amount: 1_000, frequency: "monthly", dueDay: 5, startOn: `${ym}-01` }); const r = await db.finRecurringCost.findFirstOrThrow({ where: { name: "Doble pago" } });
    check("Pagar el recurrente tres veces a la vez paga una", (await wins([1, 2, 3].map(() => payRecurring(fin, r.id, ym)))) === 1);
  });
  await step("D10 vacaciones dos veces", async () => {
    const i = 70, d = { type: "PERMIT", subType: "PERSONAL", startDate: D("2027-02-08"), endDate: D("2027-02-09") }; await wins([1, 2, 3].map(() => requestTimeOff(as(i), emps[i].id, { ...d })));
    const ts = await db.timeOffRequest.findMany({ where: { employeeId: emps[i].id, startDate: D("2027-02-08") } }); check("Enviar el permiso tres veces deja uno", ts.length === 1, String(ts.length));
    if (ts[0]) check("Aprobar dos veces decide una", (await wins([decideTimeOff(hr, ts[0].id, "APPROVED", null, true), decideTimeOff(hr, ts[0].id, "REJECTED", "no")])) === 1);
  });
  await step("D11 marcar entrada con triple toque", async () => {
    const p = (await people(hr, await actorOf(hr))).find((x: H) => x.id === emps[60].id)!; await wins([1, 2, 3].map(() => recordPunch(hr, p, atClock(`${ym}-23`, "07:01"), "KIOSK")));
    const rs = await db.attendanceRecord.findMany({ where: { employeeId: p.id, date: D(`${ym}-23`) } }); check("Triple toque marca solo la entrada", rs.length === 1 && !rs[0].checkOut, JSON.stringify(rs.map((r: H) => [r.checkIn, r.checkOut])));
  });
  await step("D12 aprobar a la vez", async () => {
    const q = await createPurchaseOrder(buyer, { supplierId: suppliers[1].id, warehouseId: wh.id, lines: [{ productId: goods[0].id, description: "grande", quantity: 1_000, unitPrice: 90_000, taxRate: 19 }] });
    const { executeTransition, getWorkflow } = await import("@/lib/core/workflow"); const tr = (await getWorkflow(db, "purchase_order"))!.transitions.find((t) => t.fromKey === "draft" && t.toKey === "purchase")!;
    await executeTransition(buyer, "purchase_order", q.id, tr.id); const a = await db.approval.findFirstOrThrow({ where: { entityId: q.id, status: "PENDING" } });
    await deny("Comprador aprueba su propia compra", () => decideApproval(buyer, a.id, true)); check("Aprobar y rechazar a la vez decide una", (await wins([decideApproval(boss, a.id, true), decideApproval(boss, a.id, false, "no")])) === 1);
  });
  if (kind === "manufacturing" && raws.length) await step("D13 producir dos veces", async () => {
    const p = await mk(0); await createBom(plant, { productId: p.id, lines: [{ componentId: raws[0].id, quantity: 1 }] }); const m = await createProduction(plant, { productId: p.id, quantity: 7, warehouseId: wh.id }); await go(plant, "production", m.id, "confirmed", "draft");
    await wins([1, 2, 3].map(() => produce(plant, m.id))); same("Producir con triple clic suma una vez", await at(p), 7);
    await deny("Lista de materiales que se contiene a sí misma", () => createBom(plant, { productId: p.id, lines: [{ componentId: p.id, quantity: 1 }] }));
  });
  await step("D14 caja", async () => {
    await enableModules(sys, ["pos"]); await ensurePos(owner); const reg = await db.posRegister.findFirstOrThrow();
    await wins([openSession(owner, reg.id, 50_000), openSession(owner, reg.id, 50_000)]); const ss = await db.posSession.findMany({ where: { registerId: reg.id, status: { not: "closed" } } }); check("Abrir caja dos veces deja un turno", ss.length === 1, String(ss.length));
    const p = await mk(3), sale = (k: string) => createOrder(owner, ss[0].id, { lines: [{ productId: p.id, quantity: 1 }], payments: [{ method: "cash", amount: 11_900 }], clientKey: k } as H);
    await wins([sale(`doble-${ss[0].id}`), sale(`doble-${ss[0].id}`), sale(`doble-${ss[0].id}`)]); const os = await db.posOrder.findMany({ where: { sessionId: ss[0].id } }); check("Triple clic en cobrar vende una vez", os.length === 1, String(os.length));
    await wins([refundOrder(owner, os[0].id, "cash"), refundOrder(owner, os[0].id, "cash")]); same("Devolver dos veces devuelve una", (await db.posOrder.findMany({ where: { sessionId: ss[0].id } })).reduce((a: number, x: H) => a + n(x.total), 0), 0); same("Y el inventario vuelve igual", await at(p), 3);
    await wins([closeSession(owner, ss[0].id, 50_000), closeSession(owner, ss[0].id, 50_000)]); await deny("Vender con la caja cerrada", () => sale(`cerrada-${ss[0].id}`));
  });

  // ═══ 2. Datos raros ═══
  const weird = ["Ñandú & Cía. <script>alert(1)</script>", "'; DROP TABLE \"User\"; --", "🚀 Emoji S.A.S 👩‍🔬", "Línea\ncon\tsaltos", "ا‎لعربية 中文", "%_\\"];
  for (const w of weird) { await step("R1 cliente con texto raro", () => createCustomer(sales, { name: w })); await step("R2 producto con texto raro", () => mk(1, { name: w })); await step("R3 ticket con texto raro", () => createTicket(owner, { subject: w, description: w.repeat(200) })); await step("R4 tarea con texto raro", () => createTask(owner, { title: w })); }
  await deny("Producto con precio negativo", () => mk(1, { price: -5 })); await deny("Producto con precio que no es número", () => mk(1, { price: "abc" })); await deny("Producto sin nombre", () => mk(1, { name: "  " }));
  await deny("Producto con existencia negativa", () => mk(-3));
  await step("R5 precio gigante", async () => { const p = await mk(5, { price: 999_999_999, cost: 1 }); const s = await order(p, 5); same("Total de pedido gigante exacto", n(s.total), Math.round(999_999_999 * 5 * 119) / 100); });
 
  const viaPantalla = async (label: string, fn: () => Promise<unknown>) => { const r = await safeAction(async () => { await fn(); }); check(label, /demasiado grande/.test((r as { error?: string })?.error ?? ""), JSON.stringify(r)); };
  await viaPantalla("Precio más grande de lo que cabe", () => mk(1, { price: 1e20 }));
  await viaPantalla("Pedido con cantidad más grande de lo que cabe", () => order(goods[0], 1e18));
  // Lo de otra empresa «no existe»: la pantalla lo dice en español
  await step("R6 decimales finos", async () => { const p = await mk(10, { unit: "KG", price: 3_333.33 }); const s = await order(p, 0.333); await validateTransfer(stock, (await trOf(s.id)).id); same("Existencia con decimales", await at(p), 9.667, 0.0005); await invoiceFromSalesOrder(fin, s.id); });
  await deny("Pedido con cantidad cero", () => order(goods[0], 0)); await deny("Pedido con cantidad negativa", () => order(goods[0], -2)); await deny("Pedido sin líneas", () => createSalesOrder(sales, { customerId: customers[0].id, lines: [] })); await deny("Pedido sin cliente", () => createSalesOrder(sales, { customerId: "", lines: [line(goods[0], 1)] }));
  await deny("Gasto con fecha imposible", () => createExpense(fin, { spentOn: "2026-02-31", category: "rent", amount: 100, vendor: "x" })); await deny("Gasto de cero", () => createExpense(fin, { spentOn: today, category: "rent", amount: 0, vendor: "x" })); await deny("Tarea con fecha imposible", () => createTask(owner, { title: "x", dueDate: "2026-13-45" }));
  await deny("Pago negativo", async () => { const i = await db.invoice.findFirstOrThrow({ where: { status: "issued" } }); return registerPayment(fin, { invoiceId: i.id, amount: -100, strict: true }); });
  await deny("Vacaciones con fechas al revés", () => requestTimeOff(as(71), emps[71].id, { type: "VACATION", startDate: D("2027-03-10"), endDate: D("2027-03-01") })); await deny("Colaborador que nace después de entrar", () => createEmployee(hr, { name: "Futuro", position: "x", hireDate: D("2020-01-01"), birthDate: D("2021-01-01"), salaryAmount: 2_500_000 }));

  // ═══ 3. Una empresa no toca a la otra ═══
  const ajena = async (label: string, fn: () => Promise<unknown>) => { const r = await safeAction(async () => { await fn(); }) as { error?: string } | undefined; check(label, !!r?.error && !/No se pudo completar|undefined|null/.test(r.error), JSON.stringify(r)); };
  await step("A1 otra empresa", async () => {
    const x = await prisma.organization.create({ data: { slug: `${o.slug}-ajena`, name: "Empresa ajena", status: "ACTIVE" } }), xs = { orgId: x.id, db: tenantDb(x.id), actorId: null } as H; await applyTemplate(xs, "services", ["purchasing", "manufacturing", "inventory", "hr", "finance"]);
    check("Empresa de servicios con Compras y Producción tiene sus pasos", (await xs.db.workflow.count({ where: { entityType: { in: ["requisition", "purchase_order", "production"] } } })) === 3);
    const alien = { ...owner, orgId: x.id, db: tenantDb(x.id), org: { ...owner.org, id: x.id } } as H; const so = await db.salesOrder.findFirstOrThrow(), inv = await db.invoice.findFirstOrThrow(), po = await db.purchaseOrder.findFirstOrThrow(), tr = await db.transfer.findFirstOrThrow(), e = emps[30];
    await ajena("Ajena: facturar pedido", () => invoiceFromSalesOrder(alien, so.id)); await ajena("Ajena: cobrar factura", () => registerPayment(alien, { invoiceId: inv.id, amount: 1, strict: true })); await ajena("Ajena: facturar compra", () => billFromPurchaseOrder(alien, po.id, "z")); await ajena("Ajena: validar entrega", () => validateTransfer(alien, tr.id)); await ajena("Ajena: pedir ausencia", () => requestTimeOff(alien, e.id, { type: "PERMIT", startDate: D("2027-01-20"), endDate: D("2027-01-20") }));
    await ajena("Ajena: editar colaborador", () => updateEmployee(alien, e.id, { name: "Robado", position: "x", hireDate: D("2024-01-01") })); await ajena("Ajena: editar producto", () => updateProduct(alien, goods[0].id, { sku: "Z", name: "Robado" })); await ajena("Ajena: ajustar inventario", () => adjustStock(alien, goods[0].id, wh.stockLocationId, 1)); await ajena("Ajena: cotizar con producto de otra", () => createQuote(alien, { customerId: customers[0].id, lines: [line(goods[0], 1)] })); await ajena("Ajena: no conformidad con proveedor de otra", () => createNonconformity(alien, { title: "x", supplierId: suppliers[0].id } as H));
  });
  await step("A2 activar Compras después", async () => {
    const x = await prisma.organization.create({ data: { slug: `${o.slug}-tarde`, name: "Empresa que activa después", status: "ACTIVE" } }), xs = { orgId: x.id, db: tenantDb(x.id), actorId: null } as H; await applyTemplate(xs, "services"); const before = await xs.db.workflow.count();
    const keys = await enableModules(xs, ["purchasing", "manufacturing"]); await ensureModuleBases(xs, keys); await ensureModuleBases(xs, keys); check("Activar apps después instala sus pasos una sola vez", (await xs.db.workflow.count()) === before + 3 && (await xs.db.warehouse.count()) === 1, `${before} → ${await xs.db.workflow.count()}`);
  });

  // ═══ 4. Inventario ═══
  await deny("Traslado de más de lo que hay", () => transferBetweenWarehouses(stock, { productId: goods[0].id, fromWarehouseId: wh2.id, toWarehouseId: wh.id, quantity: 99_999, validate: true })); await deny("Ajuste a negativo", () => adjustStock(stock, goods[0].id, wh.stockLocationId, -5));
  await step("I1 deshacer una entrega", async () => { const p = await mk(8); await adjustStock(stock, p.id, wh.stockLocationId, 5); const t = await db.transfer.findFirstOrThrow({ where: { lines: { some: { productId: p.id } } }, orderBy: { createdAt: "desc" } }); same("Ajuste a 5", await at(p), 5); await wins([reverseTransfer(owner, t.id), reverseTransfer(owner, t.id)]); same("Deshacer dos veces devuelve una", await at(p), 8); });
  await step("I2 devolver más de lo vendido", async () => {
    const p = await mk(8), s = await order(p, 3); await validateTransfer(stock, (await trOf(s.id)).id); const inv = await invoiceFromSalesOrder(fin, s.id), l = await db.salesOrderLine.findFirstOrThrow({ where: { salesOrderId: s.id } }), ret = (q: number) => registerCustomerReturn(stock, { salesOrderId: s.id, invoiceId: inv.id, lines: [{ lineId: l.id, quantity: q }], reason: "No le sirvió", creditNote: true } as H);
    await deny("Devolver 4 de 3", () => ret(4)); await wins([ret(2), ret(2)]); same("Dos devoluciones de 2 a la vez sobre 3 solo entra una", await at(p), 7);
  });
  await step("I3 lotes", async () => {
    const p = await mk(0, { tracking: "lot" }), t = await createTransfer(stock, { operationTypeId: (await operationType(stock, wh.id, "RECEIPT"))!.id, lines: [{ productId: p.id, quantity: 10 }] }), tl = await db.transferLine.findFirstOrThrow({ where: { transferId: t.id } });
    await validateTransfer(stock, t.id, undefined, { lots: { [tl.id]: [{ name: "L1", qty: 4, expiresAt: D("2027-01-10") }, { name: "L2", qty: 6, expiresAt: D("2028-01-10") }] } }); const s = await order(p, 5); await validateTransfer(stock, (await trOf(s.id)).id); same("Lotes: queda lo que debe", (await db.lotQuant.findMany({ where: { productId: p.id, locationId: wh.stockLocationId } })).reduce((a: number, x: H) => a + n(x.quantity), 0), 5);
  });
  await step("I4 comprar por rollo", async () => { const p = await mk(0, { unit: "M", purchaseUnit: "Rollo", purchaseFactor: 100, contentQty: undefined }); const po = await createPurchaseOrder(buyer, { supplierId: suppliers[0].id, warehouseId: wh.id, lines: [{ productId: p.id, description: "Tela", quantity: 250, unitPrice: 3_333.33, taxRate: 19 }] }); await go(buyer, "purchase_order", po.id, "purchase", "draft"); await validateTransfer(stock, (await trOf(po.id)).id); same("2,5 rollos entran como 250 metros", await at(p), 250); same("Total de compra con centavos", n(po.total), 991_665.68, 0.02); });
  await step("I5 entrada y salida manual a la vez", async () => { const p = await mk(5); await wins([registerInOut(stock, { type: "OUT", warehouseId: wh.id, lines: [{ productId: p.id, quantity: 5 }], reason: "Consumo" } as H), registerInOut(stock, { type: "OUT", warehouseId: wh.id, lines: [{ productId: p.id, quantity: 5 }], reason: "Consumo" } as H)]); check("Dos salidas a la vez no dejan negativo", (await at(p)) >= 0, String(await at(p))); });

  // ═══ 5. Cambio de año ═══
  await step("Y1 nómina de enero", async () => {
    const low = await createEmployee(hr, { name: "Gana Mínimo", position: "Operario", hireDate: D("2025-03-01"), salaryAmount: 1_750_905, documentNumber: `66${Date.now()}` }), settings = (await prisma.organization.findUniqueOrThrow({ where: { id: o.id } })).settings;
    const r = await runPayroll(hr, "2027-01", settings); check("Enero avisa a quien gana menos del nuevo mínimo", r.warnings.some((w) => /menos del salario mínimo de 2027/.test(w) ), r.warnings.join(" | "));
    const slip = await db.payslip.findFirstOrThrow({ where: { employeeId: low.employee.id, period: { startsWith: "2027-01" } } }); same("Enero usa el auxilio 2027", n(slip.grossAmount), 1_750_905 + legalPayroll(2027).transportAllowance, 1);
    check("Enero no revive a los retirados", (await db.payslip.count({ where: { period: { startsWith: "2027-01" }, employee: { status: "TERMINATED" } } } as H)) === 0);
    const two = await wins([runPayroll(hr, "2027-02", settings), runPayroll(hr, "2027-02", settings)]); const ps = await db.payslip.findMany({ where: { period: { startsWith: "2027-02" } }, select: { employeeId: true, period: true } }); check("Liquidar el mes dos veces a la vez no duplica", new Set(ps.map((p: H) => p.employeeId + p.period)).size === ps.length, `${ps.length} desprendibles, ${two} corridas`);
  });
  await step("Y2 turno de fin de año", async () => { const p = (await people(hr, await actorOf(hr))).find((x: H) => x.shiftStart === "22:00")!; await recordPunch(hr, p, atClock("2026-12-31", "22:02"), "KIOSK"); await recordPunch(hr, p, atClock("2026-12-31", "06:01", 1), "KIOSK"); const r = await db.attendanceRecord.findMany({ where: { employeeId: p.id, date: { gte: D("2026-12-31") } } }); check("El turno del 31 cierra el 1 de enero", r.length === 1 && r[0].checkOut === "06:01", JSON.stringify(r.map((x: H) => [x.date, x.checkIn, x.checkOut]))); });
  await step("Y3 vacaciones que cruzan el año", () => requestTimeOff(hr, emps[5].id, { type: "VACATION", startDate: D("2026-12-29"), endDate: D("2027-01-08") }, { byHr: true })); await step("Y4 finanzas de enero", () => loadFinance(fin, "2027-01")); await step("Y5 depreciar diciembre", () => runDepreciation(fin, "2026-12"));

  // ═══ 6. Ciclo de vida ═══
  await step("V1 cliente con cartera se archiva", async () => { const i = await db.invoice.findFirst({ where: { status: "issued", balance: { gt: 0 } } }); if (i) await setCustomerArchived(sales, i.customerId, true).then(() => setCustomerArchived(sales, i.customerId, false)).catch((e: Error) => { if (/prisma/i.test(e.message)) throw e; }); });
  await step("V2 cambiar precio no cambia lo vendido", async () => { const p = await mk(9), s = await order(p, 2); await updateProduct(stock, p.id, { sku: p.sku, name: p.name, price: 99_000, cost: 4_000 }); await validateTransfer(stock, (await trOf(s.id)).id); const i = await invoiceFromSalesOrder(fin, s.id); same("La factura respeta el precio del pedido", n(i.subtotal), 20_000); });
  await step("V3 se retira el jefe", async () => { const b = emps[3], t = await requestTimeOff(as(73), emps[73].id, { type: "PERMIT", subType: "PERSONAL", startDate: D("2027-02-15"), endDate: D("2027-02-15") }); const e = await db.employee.findUniqueOrThrow({ where: { id: b.id } }); await updateEmployee(hr, b.id, { name: e.name, position: e.position, hireDate: e.hireDate, status: "TERMINATED", terminationDate: D(today), terminationReason: "RESIGNATION" }); await decideTimeOff(hr, t.id, "APPROVED", null, true); });
  await step("V4 mes cerrado", async () => {
    await syncPostings(fin); await setLockDate(fin, localDay()); const p = await mk(4), s = await order(p, 1); await validateTransfer(stock, (await trOf(s.id)).id); await invoiceFromSalesOrder(fin, s.id); await createExpense(fin, { spentOn: today, category: "rent", amount: 5_000, vendor: "Tarde" }); const r = await syncPostings(fin); check("Con el mes cerrado lo nuevo pasa al siguiente", r.errors.length === 0 && r.pending === 0, r.errors.join(" | ")); await setLockDate(fin, null); const tb = await trialBalance(fin, dayDate("2000-01-01"), dayDate("2100-01-01")); same("Débitos = créditos tras el cierre", tb.totals.debit, tb.totals.credit);
  });
  await deny("Colaborador raso aprueba permisos de otro", async () => { const t = await requestTimeOff(as(74), emps[74].id, { type: "PERMIT", subType: "PERSONAL", startDate: D("2027-02-16"), endDate: D("2027-02-16") }); return decideTimeOff(raso, t.id, "APPROVED", null, true); }); void users;
}
