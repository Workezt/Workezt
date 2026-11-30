import { randomBytes } from "node:crypto";
import { prisma } from "@/lib/core/prisma";
import { tenantDb, type TenantDb } from "@/lib/core/db";
import type { ExecContext } from "@/lib/core/context";
import { hashPassword } from "@/lib/core/auth";
import { addDaysKey, civil, todayKey } from "@/lib/apps/ops-shared";
import { createWarehouse, operationType } from "@/lib/apps/stock";
import { createBom } from "@/lib/apps/manufacturing";
import { createAssemblyRun, createProductionRun, createStandardOperation, createTimeEntry } from "@/lib/apps/plant";
import { createRoute, addStop, checklistFor, saveChecklist } from "@/lib/apps/logistics";
import { createCustomEntity } from "@/lib/apps/custom-objects";
import { E } from "@/lib/apps/flipper/engine";

const demo = "[DEMO GEU]";
const label = (value: string) => `${demo} ${value}`;
const host = "aws-1-us-east-1.pooler.supabase.com";
const username = "postgres.oaeumchwwnknlkzqpwpy";
const geuId = "cmww8joeg00002zi1ccka7ie0";
const dryRun = !process.argv.includes("--apply");
const rollback = new Error("Rollback de verificación");
const today = todayKey();
const day = (offset: number) => civil(addDaysKey(today, offset));
const dataOf = (values: Record<string, unknown>) => (key: string) => String(values[key] ?? "");

const teams = [
  { key: "ADMIN", count: 3, area: "Administración", title: "Analista administrativo" },
  { key: "EMPLOYEE", count: 8, area: "Administración", title: "Auxiliar de apoyo" },
  { key: "MANAGEMENT", count: 4, area: "Gerencia", title: "Coordinador de unidad" },
  { key: "SALES", count: 8, area: "Comercial", title: "Asesor comercial" },
  { key: "INVENTORY", count: 6, area: "Operaciones", title: "Analista de almacén y compras" },
  { key: "PRODUCTION", count: 10, area: "Operaciones", title: "Operario de planta" },
  { key: "FINANCE", count: 5, area: "Finanzas", title: "Analista financiero" },
  { key: "QUALITY", count: 5, area: "Gestión de Calidad", title: "Inspector de calidad" },
  { key: "VIEWER", count: 1, area: "Gerencia", title: "Analista de indicadores" },
];
const givenNames = ["Ana", "Julián", "Mariana", "Felipe", "Daniela", "Diego", "Lucía", "Mateo", "Sara", "Tomás"];
const surnames = ["Rojas", "Mora", "Pardo", "Suárez", "Vega"];

async function seed(ctx: ExecContext) {
  const { db, orgId } = ctx;
  const org = { organizationId: orgId };
  const owner = await db.membership.findFirstOrThrow({ where: { role: { key: "OWNER" }, status: "ACTIVE" }, select: { userId: true } });
  if (await db.warehouse.findFirst({ where: { code: "GEUDEM" }, select: { id: true } })) {
    throw Error("Ya existe la bodega GEUDEM. Revisa la carga anterior antes de repetirla.");
  }

  const roles = new Map((await db.role.findMany({ select: { key: true, id: true } })).map(({ key, id }) => [key, id]));
  const departments = await db.orgUnit.createManyAndReturn({
    data: [...new Set(teams.map(({ area }) => area))].map((area) => ({ ...org, kind: "DEPARTMENT", name: label(area) })),
  });
  const staff = teams.flatMap((team) => Array.from({ length: team.count }, () => team)).map((team, index) => ({
    ...team,
    name: label(`${givenNames[index % givenNames.length]} ${surnames[Math.floor(index / givenNames.length)]}`),
    email: `colaborador${String(index + 1).padStart(2, "0")}@geu-demo.example`,
    departmentId: departments.find(({ name }) => name === label(team.area))!.id,
    roleId: roles.get(team.key)!,
  }));
  if (staff.length !== 50 || staff.some(({ roleId }) => !roleId)) throw Error("No se encontraron todos los roles requeridos.");
  const passwordHash = await hashPassword(randomBytes(32).toString("base64url"));
  const users = new Map((await db.user.createManyAndReturn({
    data: staff.map(({ name, email }) => ({ name, email, passwordHash })),
    select: { id: true, email: true },
  })).map(({ id, email }) => [email, id]));
  await db.membership.createMany({
    data: staff.map(({ email, roleId, title, departmentId }) => ({ ...org, userId: users.get(email)!, roleId, title, departmentId })),
  });
  const employees = await db.employee.createManyAndReturn({
    data: staff.map(({ email, name, title, departmentId }, index) => ({
      ...org, userId: users.get(email)!, email, name, position: title, departmentId,
      documentNumber: `GEUDEMO-${index + 1}`, hireDate: day(-40 - index * 12), salaryAmount: 1_800_000 + index * 53_000,
      site: index % 2 === 0 ? "Planta Bogotá" : "Centro de distribución",
    })),
    select: { id: true, email: true },
  });
  const userIn = (key: string) => users.get(staff.find((person) => person.key === key)!.email)!;
  const employeeIn = (key: string) => employees.find(({ email }) => email === staff.find((person) => person.key === key)!.email)!.id;
  const seller = userIn("SALES"), buyer = userIn("INVENTORY"), operator = userIn("PRODUCTION");
  const quality = userIn("QUALITY"), finance = userIn("FINANCE"), manager = userIn("MANAGEMENT");
  const hr = userIn("ADMIN");
  for (const department of departments) {
    const lead = staff.find(({ departmentId }) => departmentId === department.id)!;
    const managerId = employees.find(({ email }) => email === lead.email)!.id;
    await db.employee.updateMany({ where: { departmentId: department.id, NOT: { id: managerId } }, data: { managerId } });
  }
  const employeeId = employeeIn("EMPLOYEE");
  const ticketType = await db.hrRequestCategory.create({ data: { ...org, name: label("Dotación y seguridad"), defaultResponsibleId: hr } });
  await Promise.all([
    db.hrTicket.create({ data: { ...org, categoryId: ticketType.id, employeeId, code: "DEMO-GEU-HR-01", subject: label("Reposición de guantes de planta"), description: "Ejemplo de solicitud interna de dotación.", responsibleId: hr, dueDate: day(2) } }),
    db.timeOffRequest.createMany({ data: [
      { ...org, employeeId, type: "VACATION", startDate: day(12), endDate: day(16), durationDays: 5, reason: label("Vacaciones de muestra") },
      { ...org, employeeId: employeeIn("PRODUCTION"), type: "PERMIT", startDate: day(-2), endDate: day(-2), durationDays: 1, status: "APPROVED", isPaid: true, reviewedById: hr, reason: label("Permiso aprobado") },
    ] }),
    db.attendanceRecord.createMany({ data: employees.flatMap(({ id }, index) => [-2, -1, 0].map((offset) => ({
      ...org, employeeId: id, date: day(offset), status: index % 13 === 0 ? "LATE" : "PRESENT",
      checkIn: index % 13 === 0 ? "07:25" : "07:00",
      checkOut: "15:00",
    }))) }),
    db.overtimeRequest.create({ data: { ...org, employeeId: employeeIn("PRODUCTION"), date: day(-1), startTime: "17:00", endTime: "19:00", hours: 2, overtimeType: "DIURNA", reason: label("Cierre de lote") } }),
    db.payslip.createMany({ data: staff.map(({ email }, index) => {
      const grossAmount = 1_800_000 + index * 53_000;
      const deductions = Math.round(grossAmount * 0.08);
      return { ...org, employeeId: employees.find((employee) => employee.email === email)!.id, period: today.slice(0, 7), grossAmount, deductions, netAmount: grossAmount - deductions, paymentDueDate: day(5) };
    }) }),
    db.certificateRequest.create({ data: { ...org, employeeId, addressee: label("Entidad de ejemplo") } }),
    db.candidate.createMany({ data: ["AUXILIAR", "OPERARIO", "COMERCIAL"].map((position, index) => ({
      ...org, fullName: label(`Candidato ${index + 1}`), position, stage: ["RECIBIDO", "ENTREVISTA", "OFERTA"][index], createdById: hr,
    })) }),
    db.employeeAsset.create({ data: { ...org, employeeId, type: "EPP", name: label("Kit de protección"), serial: "DEMO-GEU-EPP-01", deliveredAt: day(-7), createdById: hr } }),
    db.hrAnnouncement.create({ data: { ...org, title: label("Capacitación de seguridad"), body: "Simulación de un comunicado de planta.", category: "SST", isImportant: true } }),
  ]);
  const benefit = await db.benefit.create({ data: { ...org, title: label("Auxilio de formación"), description: "Beneficio ficticio para mostrar las solicitudes del portal.", category: "EDUCACION", isFeatured: true } });
  await db.benefitRequest.create({ data: { ...org, benefitId: benefit.id, employeeId, note: label("Curso de Excel") } });

  const warehouse = await createWarehouse(ctx, { code: "GEUDEM", name: label("Bodega de simulación") });
  const stockLocationId = warehouse.stockLocationId;
  const [receipt, dispatch] = await Promise.all([operationType(ctx, warehouse.id, "RECEIPT"), operationType(ctx, warehouse.id, "DELIVERY")]);
  const supplier = await db.supplier.create({ data: { ...org, name: label("Polímeros del Centro"), email: "proveedor@geu-demo.example" } });
  const catalog = [
    { name: "Sello industrial EPDM", category: "Cauchos", price: 43_000, cost: 22_000, stock: 225, minStock: 80 },
    { name: "Perfil de polipropileno", category: "Plastic", price: 82_000, cost: 47_000, stock: 160, minStock: 70 },
    { name: "Soporte galvanizado para riel solar", category: "Structure", price: 130_000, cost: 72_000, stock: 40, minStock: 50 },
    { name: "Conector para sistema solar", category: "Energy", price: 58_000, cost: 34_000, stock: 540, minStock: 120 },
    { name: "Rodamiento industrial importado", category: "Repuesto", price: 64_000, cost: 29_000, stock: 110, minStock: 40 },
    { name: "Polipropileno granulado", category: "Materia prima", price: 7_500, cost: 5_200, stock: 340, minStock: 150 },
  ];
  const products = await db.product.createManyAndReturn({ data: catalog.map(({ name, ...item }, index) => ({
    ...org, ...item, sku: `GEU-DEMO-${index + 1}`, name: label(name), defaultSupplierId: supplier.id,
  })) });
  products.sort((a, b) => a.sku.localeCompare(b.sku));
  const [seal, profile, bracket, , , resin] = products;
  await db.stockQuant.createMany({ data: products.map(({ id, stock }) => ({ ...org, productId: id, locationId: stockLocationId, quantity: stock })) });
  await db.reorderRule.create({ data: { ...org, productId: bracket.id, locationId: stockLocationId, minQty: 50, maxQty: 125, action: "BUY", trigger: "MANUAL" } });
  const openingQuantity = (index: number) => Number(products[index].stock) + Array.from({ length: 8 }, (_, i) => i + 1)
    .filter((sale) => sale % 5 === index).reduce((total, sale) => total + 60 + sale * 13, 0);
  const opening = await db.transfer.create({ data: {
    ...org, number: "DEMO-GEU-REC-01", operationTypeId: receipt.id, srcLocationId: receipt.defaultSrcId!, destLocationId: stockLocationId,
    status: "done", scheduledAt: day(-75), doneAt: day(-75), origin: label("Existencias iniciales"),
    lines: { create: products.map(({ id, name }, index) => ({ productId: id, description: name, quantity: openingQuantity(index), doneQty: openingQuantity(index) })) },
  } });
  await db.stockMovement.createMany({ data: products.map(({ id }, index) => ({
    ...org, productId: id, type: "IN", quantity: openingQuantity(index), fromLocationId: receipt.defaultSrcId,
    toLocationId: stockLocationId, transferId: opening.id, reference: opening.origin, createdAt: day(-75), userId: buyer,
  })) });

  const pricelist = await db.pricelist.create({ data: {
    ...org, name: label("Tarifa mayorista industrial"), items: { create: { productId: seal.id, minQty: 100, discountPct: 5 } },
  } });
  const customerNames = ["Montajes Solares Norte", "Talleres Horizonte", "Soluciones Plásticas del Occidente", "Distribuciones Cordillera", "Energía Altiplano", "Ingeniería Industrial del Valle"];
  const customers = await db.customer.createManyAndReturn({ data: customerNames.map((name, i) => ({
    ...org, name: label(name), email: `cliente${i + 1}@geu-demo.example`, city: ["Bogotá", "Medellín", "Cali"][i % 3], ownerId: seller, pricelistId: pricelist.id,
  })) });
  await db.opportunity.createMany({ data: customers.map(({ id }, index) => ({
    ...org, customerId: id, ownerId: seller, title: label(`Venta industrial ${index + 1}`),
    amount: 4_200_000 + index * 2_300_000, status: ["new", "qualified", "proposal", "won", "lost", "proposal"][index],
    lastActivityAt: day(index === 5 ? -20 : -index),
  })) });
  const bank = await db.journal.findFirst({ where: { type: "BANK" }, select: { id: true } });
  const sales = [];
  for (let index = 0; index < 12; index++) {
    const customer = customers[index % customers.length];
    const product = products[index % 5];
    const number = String(index + 1).padStart(2, "0");
    const issueDate = day(index < 9 ? -7 * (index + 1) : -index + 9);
    const quantity = 60 + index * 13;
    const unitPrice = Number(product.price);
    const subtotal = quantity * unitPrice;
    const tax = Math.round(subtotal * 0.19);
    const total = subtotal + tax;
    const line = { productId: product.id, description: product.name, quantity, unitPrice, taxRate: 19 };
    const quote = await db.quote.create({ data: {
      ...org, number: `DEMO-GEU-COT-${number}`, customerId: customer.id, ownerId: seller, status: index < 9 ? "converted" : index === 9 ? "pending_approval" : index === 10 ? "sent" : "draft",
      subtotal, tax, total, createdAt: issueDate, lines: { create: { ...line, total: subtotal } },
    } });
    if (index === 9) await db.approval.create({ data: {
      ...org, entityType: "quote", entityId: quote.id, requiredRoleKey: "MANAGEMENT", requestedById: seller,
      reason: label("Revisar condiciones para un cliente industrial"), onApproveState: "approved", onRejectState: "sent",
    } });
    if (index >= 9) continue;
    const paid = !!bank && index % 3 !== 0;
    const order = await db.salesOrder.create({ data: {
      ...org, number: `DEMO-GEU-PV-${number}`, customerId: customer.id, quoteId: quote.id, ownerId: seller, warehouseId: warehouse.id,
      status: index === 0 ? "confirmed" : "done", deliveryStatus: index === 0 ? "none" : "full",
      invoiceStatus: "invoiced", subtotal, tax, total, createdAt: issueDate,
      lines: { create: { ...line, total: subtotal, deliveredQty: index === 0 ? 0 : quantity, invoicedQty: quantity } },
    }, include: { lines: true } });
    sales.push(order);
    const delivery = await db.transfer.create({ data: {
      ...org, number: `DEMO-GEU-ENT-${number}`, operationTypeId: dispatch.id, srcLocationId: stockLocationId, destLocationId: dispatch.defaultDestId!,
      origin: order.number, sourceType: "sales_order", sourceId: order.id, scheduledAt: issueDate, status: index === 0 ? "ready" : "done",
      doneAt: index === 0 ? null : issueDate, partnerName: customer.name,
      lines: { create: { productId: product.id, sourceLineId: order.lines[0].id, quantity, doneQty: index === 0 ? 0 : quantity } },
    } });
    if (index > 0) await db.stockMovement.create({ data: {
      ...org, productId: product.id, type: "OUT", quantity, fromLocationId: stockLocationId, toLocationId: dispatch.defaultDestId,
      transferId: delivery.id, reference: order.number, userId: buyer, createdAt: issueDate,
    } });
    const invoice = await db.invoice.create({ data: {
      ...org, number: `DEMO-GEU-FV-${number}`, customerId: customer.id, salesOrderId: order.id, quoteId: quote.id, subtotal, tax,
      total, balance: paid ? 0 : total, issuedAt: issueDate, dueDate: day(-7 * (index + 1) + 30),
      status: paid ? "paid" : "issued", paidAt: paid ? issueDate : null, lines: { create: { ...line, salesOrderLineId: order.lines[0].id, subtotal } },
    } });
    if (paid && bank) await db.payment.create({ data: {
      ...org, number: `DEMO-GEU-RECIBO-${number}`, direction: "INBOUND", journalId: bank.id, invoiceId: invoice.id, partnerName: customer.name,
      amount: total, date: issueDate, reference: label("Transferencia de ejemplo"), createdById: finance,
    } });
  }
  const req = await db.requisition.create({ data: {
    ...org, number: "DEMO-GEU-RQ-01", area: label("Planta Plastic"), requesterId: operator,
    status: "approved", neededBy: day(3), lines: { create: { productId: resin.id, description: resin.name, quantity: 280 } },
  } });
  const purchase = await db.purchaseOrder.create({ data: {
    ...org, number: "DEMO-GEU-OC-01", supplierId: supplier.id, requisitionId: req.id, ownerId: buyer, warehouseId: warehouse.id,
    status: "received", receiptStatus: "full", billStatus: "billed", subtotal: 1_456_000, tax: 276_640, total: 1_732_640, expectedAt: day(-2),
    lines: { create: { productId: resin.id, description: resin.name, quantity: 280, unitPrice: 5200, taxRate: 19, total: 1_456_000, receivedQty: 280, billedQty: 280 } },
  } });
  await db.bill.create({ data: {
    ...org, number: "DEMO-GEU-FACT-PROV-01", supplierRef: "DEMO-PL-001", supplierId: supplier.id, purchaseOrderId: purchase.id,
    subtotal: 1_456_000, tax: 276_640, total: 1_732_640, balance: 1_732_640, issuedAt: day(-2), dueDate: day(28),
    lines: { create: { productId: resin.id, description: resin.name, quantity: 280, unitPrice: 5200, taxRate: 19, subtotal: 1_456_000 } },
  } });

  const machine = await db.workCenter.create({ data: { ...org, code: "DEMO-INY-01", name: label("Inyectora 180 t"), kind: "MACHINE", costPerHour: 92_000, location: warehouse.name } });
  const station = await db.workCenter.create({ data: { ...org, code: "DEMO-ENS-01", name: label("Mesa de ensamble"), kind: "ASSEMBLY", costPerHour: 43_000, location: warehouse.name } });
  const mold = await db.mold.create({ data: { ...org, code: "DEMO-ML-01", name: label("Molde de perfiles"), status: "IN_USE" } });
  await db.moldChange.create({ data: { ...org, workCenterId: machine.id, moldId: mold.id, startedAt: day(-3), changedById: operator, notes: label("Montaje de muestra") } });
  const bom = await createBom(ctx, { code: "DEMO-GEU-BOM-01", productId: profile.id, lines: [{ componentId: resin.id, quantity: 0.25 }], operations: [
    { workCenterId: machine.id, name: "Inyección", durationMinutes: 1 },
    { workCenterId: station.id, name: "Ensamble y empaque", durationMinutes: 1 },
  ] });
  const production = await db.productionOrder.create({ data: {
    ...org, number: "DEMO-GEU-OP-01", productId: profile.id, bomId: bom.id, ownerId: operator, warehouseId: warehouse.id,
    srcLocationId: stockLocationId, destLocationId: stockLocationId, status: "in_progress", quantity: 800, producedQty: 360,
    scheduledAt: day(-3), startedAt: day(-3), origin: label("Plan de planta"),
    components: { create: { productId: resin.id, required: 200, consumed: 90 } },
    workOrders: { create: [
      { workCenterId: machine.id, name: "Inyección", status: "in_progress", expectedMinutes: 480 },
      { workCenterId: station.id, name: "Ensamble y empaque", expectedMinutes: 180, position: 1 },
    ] },
  } });
  const op = await createStandardOperation(ctx, { code: "DEMO-GEU-ENS", name: label("Empaque de perfiles"), family: "Plastic", standardSeconds: 50 });
  for (let index = 0; index < 4; index++) {
    const productionDate = addDaysKey(today, -index);
    await createProductionRun(ctx, dataOf({
      workCenterId: machine.id, operatorId: operator, productionId: production.id, moldId: mold.id, productionDate,
      startTime: "07:00", endTime: "12:00", material: resin.name, injectionWeight: 261, pieceWeight: 248, cycle: 64, cavities: 2,
      zone1: 187, zone2: 201, zone3: 211, produced: 332 + index * 11, damaged: 3, nonConforming: index + 1, downtimeMinutes: index * 5,
      observations: label("Corrida de demostración"),
    }));
    await createAssemblyRun(ctx, dataOf({ workCenterId: station.id, leaderId: operator, productId: profile.id, productionId: production.id, productionDate,
      startTime: "13:00", endTime: "17:00", assembled: 250 + index * 8, defective: 2, workerCount: 3, reworked: 1, observations: label("Ensamble de muestra") }));
    await createTimeEntry(ctx, dataOf({ operatorId: operator, workDate: productionDate, startTime: "13:00", endTime: "17:00",
      section: "EMPAQUE", productionId: production.id, operationId: op.id, quantity: 250 + index * 8 }));
  }

  const equipment = await db.equipment.create({ data: { ...org, code: "DEMO-EQ-01", name: machine.name, type: "MACHINE", workCenterId: machine.id, location: warehouse.name } });
  const repair = await db.maintenanceOrder.create({ data: {
    ...org, number: "DEMO-GEU-MT-01", equipmentId: equipment.id, type: "CORRECTIVE", priority: "HIGH",
    status: "IN_PROGRESS", reportedById: operator, assignedToId: operator, description: label("Revisar fluctuación de temperatura en zona 2"),
  } });
  await db.maintenanceQuote.create({ data: { ...org, supplierId: supplier.id, maintenanceOrderId: repair.id, supplier: supplier.name, description: label("Resistencia y termopar"), amount: 760_000 } });
  const vehicle = await db.vehicle.create({ data: { ...org, plate: "DEMO-GEU-01", type: "CAMION" } });
  const driver = await db.driver.create({ data: { ...org, fullName: label("Conductor de muestra") } });
  const logistics = { ...ctx, actorId: buyer };
  const route = await createRoute(logistics, { date: today, vehicleId: vehicle.id, driverId: driver.id, notes: label("Ruta de entregas industriales"), salesOrderIds: [sales[0].id] });
  await addStop(logistics, route.id, { customerId: customers[1].id, address: "Bodega ficticia de demostración", city: "Bogotá", notes: label("Visita técnica") });
  await saveChecklist(logistics, { vehicleId: vehicle.id, driverId: driver.id, date: today, initials: "DG", items: Object.fromEntries(checklistFor("CAMION").map(({ key }) => [key, "B"])) });
  await db.transportCost.create({ data: { ...org, vehicleId: vehicle.id, date: day(-1), category: "COMBUSTIBLE", amount: 410_000, notes: label("Combustible del recorrido"), createdById: buyer } });
  await db.transportIncident.create({ data: { ...org, vehicleId: vehicle.id, driverId: driver.id, date: day(0), type: "Retraso", description: label("Recepción reprogramada"), createdById: buyer } });

  await seedOtherPillars(ctx, { owner: owner.userId, seller, quality, finance, manager, customerId: customers[0].id, supplierId: supplier.id, productId: seal.id, orderId: production.id });
}

async function seedOtherPillars(ctx: ExecContext, ids: {
  owner: string; seller: string; quality: string; finance: string; manager: string;
  customerId: string; supplierId: string; productId: string; orderId: string;
}) {
  const db = ctx.db;
  const org = { organizationId: ctx.orgId };
  const campaign = await db.campaign.create({ data: {
    ...org, name: label("Soluciones industriales y energía"), sellerId: ids.seller, productId: ids.productId,
    platform: "Meta Ads", startDate: day(-12), investment: 216, sales: 11_700_000, leads: 159, notes: "Campaña ficticia con resultados de nueve días.",
    dailyEntries: { create: Array.from({ length: 9 }, (_, i) => ({
      ...org, fecha: day(i - 8), mensajes: 13 + i, transacciones: i % 3 + 1,
      presupuestoPublicidad: 24, ventaDelDia: 700_000 + i * 150_000,
    })) },
  } });
  await db.sellerCalendarSetting.create({ data: { ...org, userId: ids.seller, workDays: [1, 2, 3, 4, 5] } });
  await db.webLead.createMany({ data: ["Sello industrial", "Proyecto solar", "Perfil a medida"].map((interest, i) => ({
    ...org, name: label(`Consulta web ${i + 1}`), email: `solicitud${i + 1}@geu-demo.example`, interest, message: "Solicitud de demostración sin contacto real.",
    city: "Bogotá", consent: true, source: "demo-geu", status: i === 2 ? "CONVERTED" : "NEW", customerId: i === 2 ? ids.customerId : null,
  })) });
  const state = E.defaultState();
  const client = E.newClient({ name: label("Montajes Solares Norte"), brands: ["GEU Energy", "GEU Plastic"] });
  const proposal = E.newQuote(state, client);
  proposal.number = "DEMO-GEU-FLP-01";
  proposal.name = label("Propuesta de crecimiento digital");
  const capacity = state.catalog.find(({ id }: { id: string }) => id === "cap_design");
  if (!capacity) throw Error("No hay una capacidad de diseño en el catálogo de Flipper.");
  E.newLine(proposal, capacity, { mode: "shared", brandIds: proposal.brandIds });
  await db.flipperClient.create({ data: { ...org, id: client.id, name: client.name, data: client, updatedById: ids.seller } });
  await db.flipperQuote.create({ data: { ...org, id: proposal.id, number: proposal.number, clientName: client.name, status: proposal.status,
    net: E.computeTotals(proposal).net, data: proposal, updatedById: ids.seller } });

  await db.finRecurringCost.createMany({ data: [
    { ...org, name: label("Arriendo de bodega"), category: "rent", amount: 6_400_000, dueDay: 5, startOn: day(-59), vendor: "Inmobiliaria de ejemplo", createdById: ids.finance },
    { ...org, name: label("Energía de planta"), category: "utilities", amount: 3_200_000, dueDay: 15, startOn: day(-59), createdById: ids.finance },
  ] });
  await db.finExpense.createMany({ data: [-43, -27, -12, -4, 0].map((offset, i) => ({
    ...org, spentOn: day(offset), category: i % 2 ? "maintenance" : "supplies", amount: 360_000 + i * 172_000,
    description: label(i % 2 ? "Mantenimiento de moldes" : "Insumos de planta"), customerId: ids.customerId, createdById: ids.finance, paid: i !== 4,
  })) });
  await db.finIncome.createMany({ data: [-3, 16].map((offset, i) => ({
    ...org, receivedOn: day(offset), description: label(i ? "Ingreso proyectado por capacitación" : "Servicio industrial de ejemplo"), status: i ? "scheduled" : "received",
    amount: i ? 2_500_000 : 1_800_000, customerId: ids.customerId, createdById: ids.finance,
  })) });
  const [year, month] = today.split("-").map(Number);
  await db.finBudget.createMany({ data: [
    { ...org, year, month, category: "utilities", amount: 3_600_000 },
    { ...org, year, month, category: "maintenance", amount: 2_200_000 },
  ], skipDuplicates: true });

  const nc = await db.nonconformity.create({ data: {
    ...org, code: "DEMO-GEU-NC-01", title: label("Dureza fuera de tolerancia"),
    description: "Lote de prueba detectado en inspección de recepción.", severity: "HIGH", supplierId: ids.supplierId, productId: ids.productId,
  } });
  await db.nonconformity.create({ data: {
    ...org, code: "DEMO-GEU-NC-02", title: label("Certificado de lote revisado"),
    description: "Ejemplo de hallazgo cerrado después de documentar la corrección.", severity: "LOW", supplierId: ids.supplierId, productId: ids.productId, status: "closed",
  } });
  const procedure = label("Control de calidad de sellos");
  const body = "1. Verificar material y lote.\n2. Medir dureza en tres puntos.\n3. Registrar desviaciones y avisar a Calidad.";
  const knowledge = await db.knowledgeItem.create({ data: {
    ...org, type: "PROCEDURE", title: procedure, body, status: "published", ownerId: ids.quality, criticality: "HIGH", approvedAt: day(-1), approvedById: ids.manager,
    versions: { create: { version: 1, title: procedure, body, createdById: ids.quality } },
  } });
  await db.graphEdge.create({ data: { ...org, fromType: "USER", fromId: ids.quality, relation: "KNOWS", toType: "KNOWLEDGE", toId: knowledge.id } });
  await db.sonarSession.create({ data: {
    ...org, title: label("Revisión de planta y calidad"), facilitatorId: ids.manager, area: "Producción", participants: [ids.manager, ids.quality],
    summary: "Ejercicio de identificación de riesgos y acciones correctivas.",
    items: { create: [
      { ...org, kind: "RISK", title: label("Variación de dureza entre lotes"), ownerId: ids.quality },
      { ...org, kind: "ACTION", title: label("Revisar plan de muestreo"), ownerId: ids.quality },
      { ...org, kind: "OPPORTUNITY", title: label("Estandarizar inspección en recepción"), ownerId: ids.manager },
    ] },
  } });
  await db.insight.createMany({ data: [
    { ...org, detectorKey: "demo-geu-quality", fingerprint: "demo-geu-quality-01", kind: "RISK", severity: "HIGH",
      title: label("Revisar lote con desviación"), entityType: "nonconformity", entityId: nc.id,
      recommendedAction: "Completar la acción correctiva y validar el lote de muestra.", responsibleUserId: ids.quality },
    { ...org, detectorKey: "demo-geu-production", fingerprint: "demo-geu-production-01", kind: "DELAY", severity: "HIGH",
      title: label("Orden de producción con avance parcial"), entityType: "production", entityId: ids.orderId,
      recommendedAction: "Confirmar tiempos de máquina y fecha de entrega.", responsibleUserId: ids.manager },
  ] });
  await db.task.createMany({ data: [
    { ...org, title: label("Revisar solicitud de compras de planta"), assigneeId: ids.owner, dueDate: day(1) },
    { ...org, title: label("Auditar recepción del lote de sellos"), assigneeId: ids.quality, dueDate: day(2), sourceType: "nonconformity", sourceId: nc.id },
    { ...org, title: label("Revisar resultados de campaña"), assigneeId: ids.seller, dueDate: day(3), sourceType: "campaign", sourceId: campaign.id },
    { ...org, title: label("Preparar cierre de gastos"), assigneeId: ids.finance, dueDate: day(-2), status: "DONE" },
  ] });
  await db.notification.create({ data: { ...org, userId: ids.owner, title: label("Datos de demostración disponibles"), body: "Empieza por Usuarios, Inventario o Calidad.", link: "/settings/users" } });
  const visit = await createCustomEntity(ctx, {
    key: "visita_demo_geu", label: label("Visita técnica"), labelPlural: label("Visitas técnicas"), icon: "wrench", prefix: "DEMO-VT",
    states: ["Programada", "En sitio", "Informe entregado"],
  });
  await db.customFieldDefinition.createMany({ data: [
    { ...org, entityType: `x:${visit.key}`, key: "cliente", label: "Cliente", type: "text", position: 0 },
    { ...org, entityType: `x:${visit.key}`, key: "hallazgo", label: "Hallazgo", type: "textarea", position: 1 },
  ] });
  await db.customRecord.create({ data: {
    ...org, entityKey: visit.key, number: "DEMO-GEU-VT-01", ownerId: ids.quality, status: "s1",
    data: { cliente: label("Montajes Solares Norte"), hallazgo: "Inspección programada de anclajes industriales." },
  } });
  await db.importJob.create({ data: {
    ...org, entityType: "product", fileName: "DEMO-GEU-productos.xlsx", status: "VALIDATED", headers: ["SKU", "Nombre"],
    rows: [{ SKU: "DEMO-IMPORT-01", Nombre: "Producto ficticio para probar una importación" }],
    mapping: { SKU: "sku", Nombre: "name" }, totalRows: 1, validRows: 1, createdById: ids.owner,
  } });
  await db.automation.create({ data: {
    ...org, name: label("Seguimiento de no conformidad"), kind: "AUTOMATION", trigger: "NonconformityCreated", enabled: false,
    conditions: { all: [{ field: "severity", op: "eq", value: "HIGH" }] },
    actions: [{ type: "CREATE_TASK", title: label("Verificar acción correctiva"), assignTo: { role: "QUALITY" }, dueInDays: 2 }],
  } });
  await db.priceSimulation.create({ data: {
    ...org, userId: ids.owner, name: label("Precio de sello industrial"), shipping: 25_000, marginPct: 25,
    items: { create: { productId: ids.productId, name: label("Sello industrial"), quantity: 20, unitCost: 22_000 } },
  } });
}

async function main() {
  const url = new URL(process.env.DATABASE_URL ?? "");
  if (url.hostname !== host || url.username !== username || url.port !== "5432" || url.pathname !== "/postgres"
    || url.searchParams.get("sslmode") !== "verify-full" || !url.searchParams.get("sslrootcert")) {
    throw Error("La conexión no coincide con el Session pooler verificado de Workezt.");
  }
  const geu = await prisma.organization.findUnique({ where: { slug: "geu" }, select: { id: true, status: true } });
  if (geu?.id !== geuId || geu.status !== "ACTIVE") throw Error("No se encontró la organización GEU verificada.");
  const db = tenantDb(geuId);
  try {
    await db.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`workezt:geu-demo:${geuId}`}))`;
      await seed({ db: tx as TenantDb, orgId: geuId, actorId: null });
      const [employees, users, products, invoices, runs] = await Promise.all([
        tx.employee.count({ where: { email: { endsWith: "@geu-demo.example" } } }),
        tx.membership.count({ where: { user: { email: { endsWith: "@geu-demo.example" } } } }),
        tx.product.count({ where: { sku: { startsWith: "GEU-DEMO-" } } }),
        tx.invoice.count({ where: { number: { startsWith: "DEMO-GEU-FV-" } } }),
        tx.productionRun.count({ where: { observations: label("Corrida de demostración") } }),
      ]);
      if (employees !== 50 || users !== 50 || products !== 6 || invoices !== 9 || runs !== 4) throw Error("La verificación de la carga no coincide.");
      console.log({ mode: dryRun ? "verificación, sin guardar" : "carga", employees, users, products, invoices, runs });
      if (dryRun) throw rollback;
    }, { timeout: 180_000, maxWait: 10_000 });
  } catch (error) {
    if (error !== rollback) throw error;
  }
}

main()
  .catch((error: Error) => { console.error(error.message); process.exitCode = 1; })
  .finally(() => prisma.$disconnect());
