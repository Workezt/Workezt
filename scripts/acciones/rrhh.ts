import { type Fields, form, type Kit, load, pdf, plus, type Who } from "./kit";
import { prisma } from "@/lib/core/prisma";
import { legalMonthlyHours } from "@/lib/apps/payroll";
import { countWorkdays } from "@/lib/core/workdays";

const n = (v: unknown) => Number(v ?? 0);
const D = (f: string) => new Date(`${f}T00:00:00.000Z`);
const day = (d: Date | null | undefined) => d?.toISOString().slice(0, 10) ?? null;

/** Todo lo que envía el formulario completo de la ficha (con permiso de nómina). */
const ficha = (k: Kit, o: Fields = {}): Fields => ({
  documentType: "CC", documentNumber: "", email: "", phone: "6041234567", position: "Operaria", departmentId: k.area.id, managerId: k.emp.gerente.id, site: "Planta", costCenter: "Producción", status: "ACTIVE",
  contractType: "INDEFINITE", contractNumber: "C-1", hireDate: "2024-02-01", contractEndDate: "", trialEndDate: "", workDescription: "", workSchedule: "FULL_TIME",
  salaryAmount: "2.000.000", salaryPeriod: "MONTHLY", bonusAmount: "", transportAllowance: "", eps: "Sura", afp: "Protección", severanceFund: "Protección", arl: "Sura", arlRiskLevel: "3", compensationFund: "Comfama",
  paymentFrequency: "MONTHLY", payFrom0: "28", payTo0: "30", bankName: "Bancolombia", bankAccountType: "SAVINGS", bankAccountNumber: "123456789",
  documentIssueDate: "2010-05-05", documentIssuePlace: "Medellín", nationality: "Colombiana", birthDate: "1992-03-04", birthPlace: "Medellín", sex: "F", maritalStatus: "SOLTERO", bloodType: "O+", educationLevel: "TECNICO", profession: "Técnica",
  privateEmail: "personal@ejemplo.local", privatePhone: "3001112233", city: "Medellín", privateAddress: "Calle 1", emergencyContact: "Mamá", emergencyRelation: "Madre", emergencyPhone: "3009998877",
  dependentsPresent: "1", depName: ["Hijo Uno", "", ""], depRelation: ["HIJO", "HIJO", "HIJO"], depDocument: ["111", "", ""], depBirthDate: ["2018-01-01", "", ""],
  hrNotes: "Nota privada", userId: "", ...o,
});

export async function run(k: Kit) {
  const H = await load("app/(app)/hr/actions.ts"), db = k.db, hr: Who = "rrhh";
  const doc = (i: number) => String(70_000_000 + i);
  const jwt = async (userId: string) => { const { signSession } = await import("@/lib/core/auth"); return new Map([["orkest_session", await signSession({ sub: userId, org: k.org.id })]]); };

  // ── Departamentos ──
  await k.act(hr, H.saveDepartment, { name: "Empaque", code: "EMP", description: "Línea de empaque" });
  const dep = await db.orgUnit.findFirstOrThrow({ where: { name: "Empaque" } });
  await k.act(hr, H.saveDepartment, { name: "empaque" }, { fails: /Ya existe un departamento/ });
  await k.act(hr, H.saveDepartment, { name: " " }, { fails: /Nombre obligatorio/ });
  await k.act(hr, H.saveDepartment, { id: dep.id, name: "Empaque final", code: "EMP", description: "Línea", active: "off" });
  const dep2 = await db.orgUnit.findUniqueOrThrow({ where: { id: dep.id } });
  k.check("saveDepartment", dep2.name === "Empaque final" && !dep2.active && dep2.kind === "DEPARTMENT", "editar y desactivar el departamento");
  await k.act("ajeno", H.saveDepartment, { id: dep.id, name: "Robado" }, { fails: /no encontrad/i });
  await k.act("ventas", H.saveDepartment, { name: "Ventas X" }, { fails: /Permiso requerido/ });

  // ── Selección → contratación ──
  const mail = `ana@${k.org.slug}.local`;
  await k.act(hr, H.saveCandidate, { fullName: "Ana Nueva", position: "Operaria", email: mail, phone: "3000000000", source: "Referido", notes: "Buena", file: pdf("hv.pdf") });
  const cand = await db.candidate.findFirstOrThrow({ where: { email: mail } });
  k.check("saveCandidate", cand.stage === "POSTULADO" && cand.fileId && (await db.fileObject.findUnique({ where: { id: cand.fileId } }))?.entityId === cand.id, "candidato con su hoja de vida");
  await k.act(hr, H.saveCandidate, { fullName: "", position: "X" }, { fails: /Nombre y cargo/ });
  await k.act(hr, H.saveCandidate, { id: cand.id, fullName: "Ana Nueva", position: "Operaria", email: mail, phone: "3000000001", source: "Referido", notes: "Muy buena" });
  const cand2 = await db.candidate.findUniqueOrThrow({ where: { id: cand.id } });
  k.check("saveCandidate", cand2.fileId === cand.fileId && cand2.notes === "Muy buena", "editar sin archivo conserva la hoja de vida");
  await k.act("ajeno", H.saveCandidate, { id: cand.id, fullName: "Z", position: "Z" }, { fails: /no encontrad/i });
  await k.act(hr, H.moveCandidate, { id: cand.id, stage: "OFERTA" }, { plain: true });
  k.check("moveCandidate", (await db.candidate.findUniqueOrThrow({ where: { id: cand.id } })).stage === "OFERTA", "pasa a oferta");
  await k.act("ajeno", H.moveCandidate, { id: cand.id, stage: "DESCARTADO" }, { plain: true, open: true });
  await k.act(hr, H.moveCandidate, { id: cand.id, stage: "INVENTADA" }, { plain: true, open: true });
  k.check("moveCandidate", (await db.candidate.findUniqueOrThrow({ where: { id: cand.id } })).stage === "OFERTA", "ni otra empresa ni una etapa inventada lo mueven");

  await k.act(hr, H.saveEmployee, ficha(k, { name: "Ana Nueva", email: mail, documentNumber: doc(1), candidateId: cand.id, createAccount: true, departmentId: k.area.id }));
  const ana = await db.employee.findFirstOrThrow({ where: { documentNumber: doc(1) } });
  k.check("saveEmployee", ana.userId && n(ana.salaryAmount) === 2_000_000 && day(ana.hireDate) === "2024-02-01" && ana.arlRiskLevel === 3 && (ana.dependents as unknown[]).length === 1 && ana.bankAccountNumber === "123456789", "ficha completa con salario, banco, beneficiario y usuario");
  k.check("saveEmployee", (ana.payWindows as { from: number; to: number }[]).map((w) => `${w.from}-${w.to}`).join() === "28-30", `días de pago: ${JSON.stringify(ana.payWindows)}`);
  k.check("saveEmployee", (await db.candidate.findUniqueOrThrow({ where: { id: cand.id } })).stage === "CONTRATADO", "el candidato queda contratado");
  const mem = await db.membership.findFirst({ where: { userId: ana.userId! }, include: { role: true } });
  k.check("saveEmployee", mem?.role.key === "EMPLOYEE" && mem.status === "ACTIVE", "acceso con rol Colaborador");
  await k.act(hr, H.saveEmployee, ficha(k, { name: "Ana Repetida", documentNumber: doc(1).replace(/(\d)(?=(\d{3})+$)/g, "$1.") }), { fails: /Ya existe un colaborador con este documento/ });
  await k.act(hr, H.saveEmployee, ficha(k, { name: "", documentNumber: doc(9) }), { fails: /Nombre obligatorio/ });
  await k.act(hr, H.saveEmployee, ficha(k, { name: "Sin fin", documentNumber: doc(9), contractType: "FIXED_TERM" }), { fails: /término fijo/ });
  await k.act(hr, H.saveEmployee, ficha(k, { name: "Mínimo", documentNumber: doc(9), salaryAmount: "900000" }), { fails: /salario mínimo/ });
  await k.act(hr, H.saveEmployee, ficha(k, { name: "Letras", documentNumber: doc(9), salaryAmount: "dos millones" }), { fails: /no es un valor válido/ });
  await k.act("ventas", H.saveEmployee, ficha(k, { name: "X", documentNumber: doc(9) }), { fails: /Permiso requerido/ });
  k.check("saveEmployee", (await db.employee.count({ where: { documentNumber: { in: [doc(1), doc(9)] } } })) === 1, "los intentos rechazados no crean fichas");
  await k.act(hr, H.saveEmployee, ficha(k, { id: ana.id, name: "Ana Nueva", email: mail, documentNumber: doc(1), userId: ana.userId, position: "Líder", salaryAmount: "2000000" }));
  const ana2 = await db.employee.findUniqueOrThrow({ where: { id: ana.id } });
  k.check("saveEmployee", ana2.position === "Líder" && ana2.userId === ana.userId && n(ana2.salaryAmount) === 2_000_000 && ana2.hrNotes === "Nota privada", "editar conserva lo demás");
  await k.act(hr, H.saveEmployee, ficha(k, { id: ana.id, name: "Ana Nueva", documentNumber: doc(1), userId: ana.userId, managerId: ana.id }), { fails: /su propio jefe/ });
  await k.act("ajeno", H.saveEmployee, ficha(k, { id: ana.id, name: "Robada", documentNumber: doc(8), departmentId: "", managerId: "" }), { fails: /no encontrad/i });
  // Quien edita fichas sin permiso de nómina no toca pago ni banco
  await db.membership.updateMany({ where: { userId: k.users.recepcion.id }, data: { permissionsOverride: ["hr.employees.read", "hr.employees.write"] } });
  await k.act("recepcion", H.saveEmployee, ficha(k, { id: ana.id, name: "Ana Nueva", email: mail, documentNumber: doc(1), userId: ana.userId, position: "Coordinadora", salaryAmount: "9000000", bankAccountNumber: "666" }));
  const ana3 = await db.employee.findUniqueOrThrow({ where: { id: ana.id } });
  k.check("saveEmployee", ana3.position === "Coordinadora" && n(ana3.salaryAmount) === 2_000_000 && ana3.bankAccountNumber === "123456789", "sin permiso de nómina no cambia salario ni banco");
  await prisma.$executeRaw`UPDATE "Membership" SET "permissionsOverride" = NULL WHERE "userId" = ${k.users.recepcion.id}`;
  await k.act(hr, H.saveEmployee, ficha(k, { name: "Beto Quincena", documentNumber: doc(2), email: "", salaryAmount: "3000000", paymentFrequency: "BIWEEKLY", payFrom0: "14", payTo0: "15", payFrom1: "28", payTo1: "30", sex: "M", dependentsPresent: "1" }));
  const beto = await db.employee.findFirstOrThrow({ where: { documentNumber: doc(2) } });
  k.jars.set("anonimo", await jwt(ana.userId!)); // Ana entra con su propio usuario
  const yo: Who = "anonimo";

  // ── Notas, habilidades, elementos y documentos ──
  await k.act(hr, H.addEmployeeNote, { employeeId: ana.id, type: "RECONOCIMIENTO", note: "Excelente mes" });
  await k.act(hr, H.addEmployeeNote, { employeeId: ana.id, type: "SEGUIMIENTO", note: "" }, { fails: /Escribe la nota/ });
  await k.act("ajeno", H.addEmployeeNote, { employeeId: ana.id, note: "x" }, { fails: /no encontrad/i });
  const note = await db.employeeNote.findMany({ where: { employeeId: ana.id } });
  k.check("addEmployeeNote", note.length === 1 && note[0].type === "RECONOCIMIENTO" && note[0].authorId === k.users.rrhh.id, "una nota con su autora");
  await k.act(hr, H.saveEmployeeSkill, { employeeId: ana.id, category: "Máquinas", name: "Inyectora 250T", level: "3", expiresAt: plus(100) });
  await k.act(hr, H.saveEmployeeSkill, { employeeId: ana.id, category: "Máquinas", name: "Inyectora  250T", level: "5", expiresAt: "" });
  const sk = await db.employeeSkill.findMany({ where: { employeeId: ana.id } });
  k.check("saveEmployeeSkill", sk.length === 1 && sk[0].level === 5, "la misma habilidad se actualiza, no se repite");
  await k.act(hr, H.saveEmployeeSkill, { employeeId: ana.id, category: "Máquinas", name: "" }, { fails: /habilidad/ });
  await k.act("ajeno", H.deleteEmployeeSkill, { id: sk[0].id }, { plain: true, open: true });
  k.check("deleteEmployeeSkill", (await db.employeeSkill.count({ where: { id: sk[0].id } })) === 1, "otra empresa no la borra");
  await k.act(hr, H.deleteEmployeeSkill, { id: sk[0].id }, { plain: true });
  k.check("deleteEmployeeSkill", (await db.employeeSkill.count({ where: { id: sk[0].id } })) === 0, "se quita");
  await k.act(hr, H.saveAsset, { employeeId: ana.id, name: "Portátil", type: "COMPUTO", serial: "SN1", deliveredAt: plus(-3), notes: "Con cargador" });
  await k.act(hr, H.saveAsset, { employeeId: ana.id, name: "Celular", type: "MOVIL", serial: "", deliveredAt: plus(3) }, { fails: /no puede ser futura/ });
  await k.act(hr, H.saveAsset, { employeeId: "", name: "Celular" }, { fails: /obligatorios/ });
  await k.act("ajeno", H.saveAsset, { employeeId: ana.id, name: "Celular" }, { fails: /no encontrad/i });
  const asset = await db.employeeAsset.findFirstOrThrow({ where: { employeeId: ana.id } });
  await k.act(hr, H.closeAsset, { id: asset.id, status: "DEVUELTO" });
  await k.act(hr, H.closeAsset, { id: asset.id, status: "PERDIDO" }, { fails: /ya estaba cerrada/ });
  const as2 = await db.employeeAsset.findUniqueOrThrow({ where: { id: asset.id } });
  k.check("closeAsset", as2.status === "DEVUELTO" && as2.returnedAt && as2.notes === "Con cargador", "devuelto y conserva las notas");
  await k.act(hr, H.saveAsset, { employeeId: ana.id, name: "Taladro", type: "HERRAMIENTA" });
  await k.act(hr, H.uploadEmployeeDocument, { employeeId: ana.id, name: "Contrato 2026", category: "CONTRATO", expiresAt: plus(20), file: pdf("c.pdf") });
  await k.act(yo, H.uploadEmployeeDocument, { self: "1", name: "Diploma", category: "CONTRATO", file: pdf("d.pdf") });
  await k.act(yo, H.uploadEmployeeDocument, { employeeId: beto.id, name: "Ajeno", file: pdf() }, { fails: /Permiso requerido/ });
  await k.act(hr, H.uploadEmployeeDocument, { employeeId: ana.id, name: "Vacío", category: "OTRO" }, { fails: /Adjunta el archivo/ });
  const docs = await db.employeeDocument.findMany({ where: { employeeId: ana.id }, orderBy: { createdAt: "asc" } });
  k.check("uploadEmployeeDocument", docs.length === 2 && docs[1].uploadedBySelf && docs[1].category === "OTRO" && !docs[0].uploadedBySelf, "uno de RR. HH. y uno del portal");
  await k.act("ajeno", H.deleteEmployeeDocument, { id: docs[0].id }, { plain: true, open: true });
  k.check("deleteEmployeeDocument", (await db.employeeDocument.count({ where: { id: docs[0].id } })) === 1, "otra empresa no lo borra");
  await k.act(hr, H.deleteEmployeeDocument, { id: docs[0].id }, { plain: true });
  k.check("deleteEmployeeDocument", !(await db.employeeDocument.count({ where: { id: docs[0].id } })) && !(await db.fileObject.count({ where: { id: docs[0].fileId } })), "se borra con su archivo");

  // ── Ausencias ──
  const v1 = plus(10), v2 = plus(16), wd = countWorkdays(D(v1), D(v2), { saturday: true, holidays: true });
  await k.act(yo, H.submitTimeOff, { type: "VACATION", startDate: v1, endDate: v2, reason: "Descanso" });
  const vac = await db.timeOffRequest.findFirstOrThrow({ where: { employeeId: ana.id, type: "VACATION" } });
  k.check("submitTimeOff", vac.status === "PENDING" && vac.durationDays === wd, `días hábiles ${vac.durationDays}, esperados ${wd}`);
  await k.act(yo, H.submitTimeOff, { type: "VACATION", startDate: v1, endDate: v2 }, { fails: /Ya hay una ausencia/ });
  await k.act(yo, H.submitTimeOff, { type: "UNPAID", startDate: plus(-5), endDate: plus(-5) }, { fails: /fechas pasadas/ });
  await k.act(yo, H.submitTimeOff, { type: "VACATION", startDate: plus(40), endDate: plus(200) }, { fails: /suficientes días/ });
  await k.act(yo, H.submitTimeOff, { type: "INCAPACITY", startDate: plus(-1), endDate: plus(-1) }, { fails: /soporte/ });
  await k.act(yo, H.submitTimeOff, { type: "PERMIT", subType: "PERSONAL", startDate: plus(30), endDate: plus(29) }, { fails: /igual o posterior/ });
  await k.act(yo, H.submitTimeOff, { employeeId: beto.id, type: "VACATION", startDate: plus(30), endDate: plus(31) }, { fails: /Permiso requerido/ });
  await k.act(yo, H.submitTimeOff, { type: "PERMIT", subType: "HORAS", startDate: plus(25), startTime: "14:00", endTime: "16:30", reason: "Cita" });
  const horas = await db.timeOffRequest.findFirstOrThrow({ where: { employeeId: ana.id, subType: "HORAS" } });
  k.check("submitTimeOff", horas.hours === 2.5 && horas.durationDays === 0, "permiso de 2,5 horas");
  await k.act(yo, H.decideTimeOffAction, { id: vac.id, status: "APPROVED" }, { fails: /Solo talento humano o el jefe/ });
  await k.act("gerente", H.decideTimeOffAction, { id: vac.id, status: "APPROVED", reviewNote: "" }); // su jefe
  k.check("decideTimeOffAction", (await db.timeOffRequest.findUniqueOrThrow({ where: { id: vac.id } })).status === "APPROVED", "vacaciones aprobadas");
  k.check("decideTimeOffAction", await prisma.notification.count({ where: { userId: ana.userId!, title: { contains: "vacaciones fue aprobada" } } }), "se avisa a la persona");
  await k.act(hr, H.decideTimeOffAction, { id: vac.id, status: "REJECTED", reviewNote: "x" }, { fails: /ya fue decidida/ });
  await k.act(hr, H.decideTimeOffAction, { id: horas.id, status: "REJECTED" }, { fails: /motivo de rechazo/ });
  await k.act(hr, H.decideTimeOffAction, { id: horas.id, status: "APPROVED" }, { fails: /remunerado/ });
  await k.act(hr, H.decideTimeOffAction, { id: horas.id, status: "APPROVED", isPaid: "yes" });
  await k.act("ajeno", H.decideTimeOffAction, { id: horas.id, status: "APPROVED", isPaid: "yes" }, { fails: /no encontrad/i });
  await k.act(hr, H.revokeTimeOffAction, { id: vac.id, reviewNote: "" }, { fails: /motivo de la anulación/ });
  await k.act(hr, H.revokeTimeOffAction, { id: vac.id, reviewNote: "Cambio de planes" });
  await k.act(hr, H.revokeTimeOffAction, { id: vac.id, reviewNote: "Otra vez" }, { fails: /aprobadas/ });
  k.check("revokeTimeOffAction", (await db.timeOffRequest.findUniqueOrThrow({ where: { id: vac.id } })).status === "CANCELLED", "anulada");
  await k.act(yo, H.submitTimeOff, { type: "INCAPACITY", incapacityType: "ENFERMEDAD_GENERAL", startDate: plus(60), endDate: plus(61), epsName: "Sura", file: pdf("inc.pdf") });
  const inc = await db.timeOffRequest.findFirstOrThrow({ where: { employeeId: ana.id, type: "INCAPACITY" } });
  k.check("submitTimeOff", inc.incapacityNumber && inc.fileId && inc.durationDays === 2, "incapacidad con número y soporte");

  // ── Horas extras y nómina del mes ──
  const extra = plus(-2), ym = extra.slice(0, 7);
  await k.act(yo, H.submitOvertime, { date: extra, startTime: "17:00", endTime: "19:00", overtimeType: "DIURNA", reason: "Pedido" });
  await k.act(yo, H.submitOvertime, { date: extra, startTime: "18:00", endTime: "20:00", overtimeType: "DIURNA" }, { fails: /Ya hay horas extras/ });
  await k.act(yo, H.submitOvertime, { date: plus(2), startTime: "17:00", endTime: "19:00", overtimeType: "DIURNA" }, { fails: /después de trabajarlas/ });
  await k.act(hr, H.submitOvertime, { employeeId: beto.id, date: extra, startTime: "22:00", endTime: "02:00", overtimeType: "NOCTURNA" });
  const ot = await db.overtimeRequest.findFirstOrThrow({ where: { employeeId: ana.id } }), ot2 = await db.overtimeRequest.findFirstOrThrow({ where: { employeeId: beto.id } });
  k.check("submitOvertime", ot.hours === 2 && ot2.hours === 4, "2 h, y 4 h pasando la medianoche");
  await k.act(hr, H.decideOvertimeAction, { id: ot2.id, status: "REJECTED" }, { fails: /motivo de rechazo/ });
  await k.act(hr, H.decideOvertimeAction, { id: ot2.id, status: "REJECTED", reviewNote: "No autorizadas" });
  await k.act("gerente", H.decideOvertimeAction, { id: ot.id, status: "APPROVED" });
  await k.act(hr, H.decideOvertimeAction, { id: ot.id, status: "APPROVED" }, { fails: /Ya fue decidida/ });
  k.check("decideOvertimeAction", (await db.overtimeRequest.findUniqueOrThrow({ where: { id: ot.id } })).status === "APPROVED" && (await db.overtimeRequest.findUniqueOrThrow({ where: { id: ot2.id } })).status === "REJECTED", "una aprobada y otra rechazada");

  await k.act(hr, H.savePayrollParams, { year: ym.slice(0, 4), minimumWage: "1.800.000", transportAllowance: "250.000", manual: true, exempt: true });
  type Pay = { payroll?: { minimumWage: number; transportAllowance: number; manual: boolean; exempt: boolean } };
  const org1 = (await prisma.organization.findUniqueOrThrow({ where: { id: k.org.id } })).settings as Pay;
  k.check("savePayrollParams", org1.payroll?.minimumWage === 1_800_000 && org1.payroll.transportAllowance === 250_000 && org1.payroll.exempt, "parámetros manuales");
  await k.act(hr, H.savePayrollParams, { year: ym.slice(0, 4), minimumWage: "100", transportAllowance: "250000", manual: true }, { fails: /salario mínimo/ });
  await k.act("finanzas", H.savePayrollParams, { manual: true }, { fails: /Permiso requerido/ });
  await k.act(hr, H.runPayrollAction, { month: "2026-13" }, { fails: /Elige el mes/ });
  await k.act(hr, H.runPayrollAction, { month: ym });
  const slip = await db.payslip.findFirstOrThrow({ where: { employeeId: ana.id, period: { startsWith: ym } } });
  // 2.000.000 + auxilio 250.000 + 2 h extra diurnas (25 %); salud y pensión 4 % sin auxilio
  const extraPay = Math.round((2_000_000 / legalMonthlyHours(extra)) * 1.25 * 2), base = 2_000_000 + extraPay;
  k.check("runPayrollAction", Math.abs(n(slip.grossAmount) - (base + 250_000)) <= 1, `devengado ${slip.grossAmount}, esperado ${base + 250_000}`);
  k.check("runPayrollAction", Math.abs(n(slip.deductions) - 2 * Math.round(base * 0.04)) <= 2 && n(slip.netAmount) === n(slip.grossAmount) - n(slip.deductions), `deducciones ${slip.deductions}`);
  k.check("runPayrollAction", slip.status === "DRAFT" && !(await prisma.notification.count({ where: { userId: ana.userId!, title: { contains: "desprendible" } } })), "queda en borrador y no avisa");
  const qs = await db.payslip.findMany({ where: { employeeId: beto.id }, orderBy: { period: "asc" } });
  k.check("runPayrollAction", qs.length === 2 && qs.reduce((s, x) => s + n(x.grossAmount), 0) === 3_250_000, `dos quincenas: ${qs.map((q) => `${q.period} ${q.grossAmount}`).join(", ")}`);
  const total = await db.payslip.count();
  await k.act(hr, H.runPayrollAction, { month: ym });
  k.check("runPayrollAction", (await db.payslip.count()) === total, "liquidar dos veces no duplica");
  // Un borrador todavía no se ha revisado ni publicado: no debe poder quedar pagado
  await k.act(hr, H.togglePayslipPaid, { id: qs[0].id, paid: "1" }, { plain: true });
  k.check("togglePayslipPaid", !(await db.payslip.findUniqueOrThrow({ where: { id: qs[0].id } })).isPaid, "un desprendible en BORRADOR quedó marcado como pagado");
  await k.act(hr, H.discardDraftsAction, { month: ym });
  k.check("discardDraftsAction", (await db.payslip.count({ where: { period: { startsWith: ym }, status: "DRAFT", isPaid: false } })) === 0, "sin borradores");
  k.check("discardDraftsAction", (await db.payslip.count({ where: { id: qs[0].id } })) === 1 || !(await db.auditLog.count({ where: { action: "PayslipPaid", entityId: qs[0].id } })), "descartar borradores borró un desprendible ya marcado como pagado");
  await k.act(hr, H.runPayrollAction, { month: ym });
  const s2 = await db.payslip.findFirstOrThrow({ where: { employeeId: ana.id } });
  const pub = () => db.payslip.count({ where: { status: "PUBLISHED" } }), pub0 = await pub();
  await k.act(hr, H.publishPayslipsAction, { id: s2.id });
  k.check("publishPayslipsAction", (await pub()) === pub0 + 1 && (await prisma.notification.count({ where: { userId: ana.userId!, title: { contains: "desprendible" } } })) === 1, "publica solo uno y avisa una vez");
  await k.act(hr, H.publishPayslipsAction, { month: ym });
  await k.act(hr, H.publishPayslipsAction, { month: "" }, { fails: /Elige el mes/ });
  k.check("publishPayslipsAction", (await db.payslip.count({ where: { status: "DRAFT" } })) === 0, "todo publicado");
  await k.act(hr, H.discardDraftsAction, { month: ym });
  k.check("discardDraftsAction", (await db.payslip.count()) === total, "descartar no borra lo publicado");
  await k.act(hr, H.togglePayslipPaid, { id: s2.id, paid: "1" }, { plain: true });
  const paid = await db.payslip.findUniqueOrThrow({ where: { id: s2.id } });
  await k.act(hr, H.togglePayslipPaid, { id: s2.id, paid: "1" }, { plain: true });
  k.check("togglePayslipPaid", paid.isPaid && paid.paidAt && +(await db.payslip.findUniqueOrThrow({ where: { id: s2.id } })).paidAt! === +paid.paidAt, "doble clic no cambia el pago");
  await k.act(hr, H.togglePayslipPaid, { id: s2.id, paid: "0" }, { plain: true });
  k.check("togglePayslipPaid", !(await db.payslip.findUniqueOrThrow({ where: { id: s2.id } })).isPaid, "deshacer el pago");
  await k.act(hr, H.savePayslip, { employeeId: beto.id, period: "2025-01", grossAmount: "1.500.000", deductions: "120.000", paymentDueDate: plus(3), epsAmount: "60000", pensionAmount: "60000", file: pdf("nomina.pdf") });
  const man = await db.payslip.findFirstOrThrow({ where: { employeeId: beto.id, period: "2025-01" } });
  k.check("savePayslip", n(man.netAmount) === 1_380_000 && man.status === "PUBLISHED" && man.fileId, "neto = devengado − deducciones");
  await k.act(hr, H.savePayslip, { employeeId: beto.id, period: "2025-01", grossAmount: "1500000", deductions: "0" }, { fails: /ya tiene desprendible/ });
  await k.act(hr, H.savePayslip, { employeeId: beto.id, period: "2025-02", grossAmount: "100", deductions: "200" }, { fails: /Deducciones inválidas/ });
  await k.act("ajeno", H.savePayslip, { employeeId: beto.id, period: "2025-03", grossAmount: "100", deductions: "0" }, { fails: /no encontrad/i });
  await k.act(hr, H.savePayrollParams, { year: ym.slice(0, 4), minimumWage: "1", transportAllowance: "1", exempt: true });
  const org2 = (await prisma.organization.findUniqueOrThrow({ where: { id: k.org.id } })).settings as Pay;
  k.check("savePayrollParams", !org2.payroll?.manual && org2.payroll!.minimumWage > 1_000_000, "al quitar «manual» vuelve a los valores legales");

  // ── Asistencia registrada desde Talento humano ──
  await k.act(hr, H.saveAttendance, { employeeId: beto.id, date: plus(-1), status: "LATE", checkIn: "08:20", checkOut: "17:00", note: "Bus" });
  await k.act(hr, H.saveAttendance, { employeeId: beto.id, date: plus(-1), status: "PRESENT", checkIn: "08:00", checkOut: "17:00" });
  const at = await db.attendanceRecord.findMany({ where: { employeeId: beto.id } });
  k.check("saveAttendance", at.length === 1 && at[0].status === "PRESENT" && at[0].checkIn === "08:00", "un registro por día");
  await k.act(hr, H.saveAttendance, { employeeId: beto.id, date: plus(2), status: "PRESENT" }, { fails: /no han llegado/ });
  await k.act(hr, H.saveAttendance, { employeeId: beto.id, date: plus(-1), checkIn: "17:00", checkOut: "08:00" }, { fails: /posterior a la entrada/ });

  // ── Certificados ──
  await k.act(yo, H.submitCertificate, { addressee: "Banco", includeSalary: true });
  await k.act(yo, H.submitCertificate, { addressee: "Banco" }, { fails: /pendiente de aprobación/ });
  const cert = await db.certificateRequest.findFirstOrThrow({ where: { employeeId: ana.id } });
  await k.act("gerente", H.decideCertificateAction, { id: cert.id, status: "APPROVED" }, { fails: /Permiso requerido/ });
  await k.act(hr, H.decideCertificateAction, { id: cert.id, status: "REJECTED" }, { fails: /motivo de rechazo/ });
  await k.act(hr, H.decideCertificateAction, { id: cert.id, status: "APPROVED" });
  await k.act(hr, H.decideCertificateAction, { id: cert.id, status: "APPROVED" }, { fails: /ya decidida/ });
  k.check("decideCertificateAction", (await db.certificateRequest.findUniqueOrThrow({ where: { id: cert.id } })).status === "APPROVED" && cert.includeSalary, "certificado aprobado");

  // ── Beneficios ──
  const ben = { title: "Gimnasio", category: "BIENESTAR", description: "Descuento", detail: "50 %", frequency: "Mensual", expiresAt: plus(90), order: "2", isFeatured: true };
  await k.act(hr, H.saveBenefit, ben);
  const b = await db.benefit.findFirstOrThrow({ where: { title: "Gimnasio" } });
  await k.act(hr, H.saveBenefit, { ...ben, id: b.id, title: "Gimnasio plus", isFeatured: false });
  await k.act(hr, H.saveBenefit, { ...ben, title: "" }, { fails: /obligatorios/ });
  await k.act(hr, H.saveBenefit, { ...ben, order: "1.5" }, { fails: /número entero/ });
  await k.act("ajeno", H.saveBenefit, { ...ben, id: b.id }, { fails: /no encontrad/i });
  const bb = await db.benefit.findUniqueOrThrow({ where: { id: b.id } });
  k.check("saveBenefit", bb.title === "Gimnasio plus" && !bb.isFeatured && bb.order === 2 && bb.isActive, "beneficio editado");
  await k.act(hr, H.toggleBenefit, { id: b.id }, { plain: true });
  await k.act(yo, H.submitBenefitRequest, { benefitId: b.id }, { fails: /no disponible/ });
  await k.act(hr, H.toggleBenefit, { id: b.id }, { plain: true });
  await k.act(yo, H.submitBenefitRequest, { benefitId: b.id, note: "Me interesa" });
  await k.act(yo, H.submitBenefitRequest, { benefitId: b.id }, { fails: /solicitud pendiente/ });
  const br = await db.benefitRequest.findFirstOrThrow({ where: { employeeId: ana.id } });
  await k.act("raso", H.decideBenefitAction, { id: br.id, status: "APPROVED" }, { fails: /Permiso requerido/ });
  await k.act(hr, H.decideBenefitAction, { id: br.id, status: "QUIZAS" }, { fails: /Decisión inválida/ });
  await k.act(hr, H.decideBenefitAction, { id: br.id, status: "APPROVED" });
  k.check("decideBenefitAction", (await db.benefitRequest.findUniqueOrThrow({ where: { id: br.id } })).status === "APPROVED", "beneficio aprobado");

  // ── Noticias ──
  const news = { title: "Jornada de salud", category: "BIENESTAR", body: "El viernes", authorName: "Talento humano", scheduledAt: "" };
  await k.act(hr, H.saveAnnouncement, { ...news, isImportant: true });
  const an = await db.hrAnnouncement.findFirstOrThrow({ where: { title: news.title } });
  const seen = () => prisma.notification.count({ where: { userId: ana.userId!, title: { startsWith: "Jornada de salud" } } });
  k.check("saveAnnouncement", an.notifiedAt && (await seen()) === 1, "avisa a la gente");
  await k.act(hr, H.saveAnnouncement, { ...news, id: an.id, body: "El sábado" });
  k.check("saveAnnouncement", (await seen()) === 1, "editar no vuelve a avisar");
  await k.act(hr, H.saveAnnouncement, { ...news, title: "Futura", scheduledAt: plus(5) });
  k.check("saveAnnouncement", !(await db.hrAnnouncement.findFirstOrThrow({ where: { title: "Futura" } })).notifiedAt, "la programada no avisa todavía");
  await k.act(hr, H.saveAnnouncement, { ...news, body: "" }, { fails: /obligatorios/ });
  await k.act(yo, H.markAnnouncementRead, { id: an.id }, { plain: true });
  await k.act(yo, H.markAnnouncementRead, { id: an.id }, { plain: true });
  k.check("markAnnouncementRead", (await db.hrAnnouncementRead.count({ where: { announcementId: an.id } })) === 1, "una sola lectura por persona");
  // Botón sin mensaje de error: con ids de otra empresa lanza una excepción; aquí importa que no cambie nada
  await k.run("ajeno", () => H.toggleAnnouncement(form({ id: an.id }))).catch(() => undefined);
  k.check("toggleAnnouncement", (await db.hrAnnouncement.findUniqueOrThrow({ where: { id: an.id } })).isActive, "otra empresa no la oculta");
  await k.act(hr, H.toggleAnnouncement, { id: an.id }, { plain: true });
  k.check("toggleAnnouncement", !(await db.hrAnnouncement.findUniqueOrThrow({ where: { id: an.id } })).isActive, "se oculta");

  // ── Centro de solicitudes ──
  await k.act(hr, H.saveCategory, { name: "Soporte TI", defaultResponsibleId: k.users.rrhh.id, allowedDepartmentIds: [k.area.id], fields: "Equipo afectado | select | Portátil, Celular | obligatorio\nPlaca | text" });
  const cat = await db.hrRequestCategory.findFirstOrThrow({ where: { name: "Soporte TI" } });
  k.check("saveCategory", (cat.fieldsSchema as { key: string }[]).map((f) => f.key).join() === "equipo_afectado,placa" && cat.allowedDepartmentIds[0] === k.area.id, "campos y departamentos");
  await k.act(hr, H.saveCategory, { name: "" }, { fails: /Nombre obligatorio/ });
  await k.act(hr, H.saveCategory, { name: "Mala", defaultResponsibleId: k.users.ajeno.id }, { fails: /usuario activo de la empresa/ });
  await k.act(hr, H.saveCategory, { name: "Mala", allowedDepartmentIds: ["no-existe"] }, { fails: /ya no existe/ });
  const tk = { categoryId: cat.id, subject: "No prende", description: "El portátil no prende", priority: "ALTA", location: "Planta", x_equipo_afectado: "Portátil", x_placa: "A1", responsibleId: "", files: [pdf("a.pdf"), pdf("b.pdf")] };
  await k.act(yo, H.submitTicket, tk);
  await k.act(yo, H.submitTicket, { ...tk, x_equipo_afectado: "" }, { fails: /es obligatorio/ });
  await k.act(yo, H.submitTicket, { ...tk, subject: "" }, { fails: /Asunto obligatorio/ });
  const t = await db.hrTicket.findFirstOrThrow({ where: { employeeId: ana.id } });
  k.check("submitTicket", (await db.hrTicket.count({ where: { employeeId: ana.id } })) === 1 && t.responsibleId === k.users.rrhh.id && Math.round((+t.dueDate! - +t.createdAt) / 36e5) === 24, "plazo de 24 h y responsable por defecto");
  k.check("submitTicket", (await db.fileObject.count({ where: { entityType: "hr_ticket" } })) === 2, "los rechazados no dejan archivos sueltos");
  await k.act(yo, H.commentTicketAction, { id: t.id, message: "¿Novedades?" });
  await k.act(hr, H.commentTicketAction, { id: t.id, message: "", files: [pdf("guia.pdf")] });
  await k.act(hr, H.commentTicketAction, { id: t.id, message: "" }, { fails: /Escribe un comentario/ });
  await k.act("raso", H.commentTicketAction, { id: t.id, message: "Metiche" }, { fails: /No autorizado/ });
  k.check("commentTicketAction", (await db.hrTicketComment.count({ where: { ticketId: t.id } })) === 1 && (await db.fileObject.count({ where: { entityId: t.id } })) === 3, "un comentario y tres adjuntos");
  await k.act(yo, H.updateTicketAction, { id: t.id, priority: "URGENTE" }, { fails: /Solo talento humano/ });
  await k.act(yo, H.updateTicketAction, { id: t.id, status: "FINALIZADO" }, { fails: /Solo puedes cancelar/ });
  await k.act(hr, H.updateTicketAction, { id: t.id, status: "EN_PROCESO", priority: "URGENTE", responsibleId: k.users.produccion.id });
  const t2 = await db.hrTicket.findUniqueOrThrow({ where: { id: t.id } });
  k.check("updateTicketAction", t2.status === "EN_PROCESO" && Math.round((+t2.dueDate! - +t2.createdAt) / 36e5) === 12 && t2.responsibleId === k.users.produccion.id && t2.subject === "No prende", "prioridad, plazo y responsable");
  await k.act(yo, H.updateTicketAction, { id: t.id, status: "CANCELADO" }, { fails: /pendiente/ });
  await k.act("produccion", H.updateTicketAction, { id: t.id, status: "FINALIZADO" });
  k.check("updateTicketAction", (await db.hrTicket.findUniqueOrThrow({ where: { id: t.id } })).resolvedAt, "el responsable la finaliza");
  await k.act(hr, H.toggleCategory, { id: cat.id }, { plain: true });
  await k.act(yo, H.submitTicket, tk, { fails: /no disponible/ });
  await k.act(hr, H.saveCategory, { id: cat.id, name: "Soporte TI", defaultResponsibleId: "", fields: "" });
  k.check("saveCategory", !(await db.hrRequestCategory.findUniqueOrThrow({ where: { id: cat.id } })).active, "editar no la reactiva");

  // ── Portal: cancelar lo propio y actualizar datos ──
  await k.act("raso", H.cancelMyRequest, { kind: "timeOff", id: inc.id }, { plain: true });
  k.check("cancelMyRequest", (await db.timeOffRequest.findUniqueOrThrow({ where: { id: inc.id } })).status === "PENDING", "nadie cancela lo de otra persona");
  await k.act(yo, H.cancelMyRequest, { kind: "timeOff", id: inc.id }, { plain: true });
  k.check("cancelMyRequest", (await db.timeOffRequest.findUniqueOrThrow({ where: { id: inc.id } })).status === "CANCELLED", "la dueña sí");
  await k.act(yo, H.submitOvertime, { date: plus(-1), startTime: "17:00", endTime: "18:00", overtimeType: "DIURNA" });
  await k.act(yo, H.submitCertificate, {});
  await k.act(yo, H.submitBenefitRequest, { benefitId: b.id });
  for (const [kind, row] of [["overtime", await db.overtimeRequest.findFirst({ where: { employeeId: ana.id, status: "PENDING" } })], ["certificate", await db.certificateRequest.findFirst({ where: { employeeId: ana.id, status: "PENDING" } })], ["benefit", await db.benefitRequest.findFirst({ where: { employeeId: ana.id, status: "PENDING" } })]] as const) await k.act(yo, H.cancelMyRequest, { kind, id: row!.id }, { plain: true });
  k.check("cancelMyRequest", !(await db.overtimeRequest.count({ where: { employeeId: ana.id, status: "PENDING" } })) && !(await db.certificateRequest.count({ where: { employeeId: ana.id, status: "PENDING" } })) && !(await db.benefitRequest.count({ where: { employeeId: ana.id, status: "PENDING" } })), "cancela horas extras, certificado y beneficio");
  const mine = { phone: "6040000000", privatePhone: "3111111111", privateEmail: "ana@correo.local", privateAddress: "Calle 9", city: "Bello", emergencyContact: "Luis", emergencyRelation: "Hermano", emergencyPhone: "3222222222", maritalStatus: "CASADO", educationLevel: "TECNOLOGO", profession: "Tecnóloga" };
  await k.act(yo, H.updateMyProfile, mine);
  await k.act(yo, H.updateMyProfile, { ...mine, privateEmail: "malo" }, { fails: /correo personal/ });
  const me = await db.employee.findUniqueOrThrow({ where: { id: ana.id } });
  k.check("updateMyProfile", me.city === "Bello" && me.maritalStatus === "CASADO" && n(me.salaryAmount) === 2_000_000 && me.position === "Coordinadora", "actualiza sus datos y nada contractual");

  // ── Retiro ──
  await k.act(yo, H.submitTimeOff, { type: "VACATION", startDate: plus(45), endDate: plus(46) });
  const out = { id: ana.id, name: "Ana Nueva", email: mail, documentNumber: doc(1), userId: ana.userId, status: "TERMINATED", salaryAmount: "2000000" };
  await k.act(hr, H.saveEmployee, ficha(k, { ...out, terminationDate: plus(0), terminationReason: "" }), { fails: /motivo del retiro/ });
  const bye = await k.act(hr, H.saveEmployee, ficha(k, { ...out, terminationDate: plus(0), terminationReason: "RESIGNATION" }));
  const gone = await db.employee.findUniqueOrThrow({ where: { id: ana.id } });
  k.check("saveEmployee", gone.status === "TERMINATED" && day(gone.terminationDate) === plus(0) && gone.terminationReason === "RESIGNATION" && /1 elemento/.test(bye.ok ?? ""), `retiro: ${bye.ok}`);
  k.check("saveEmployee", (await db.membership.findFirstOrThrow({ where: { userId: ana.userId! } })).status === "DISABLED" && !(await db.timeOffRequest.count({ where: { employeeId: ana.id, status: "PENDING" } })), "se quita el acceso y se cancela lo pendiente");
  await k.act(yo, H.updateMyProfile, mine, { fails: /Sesión no válida/ });
  await k.act(hr, H.saveAsset, { employeeId: ana.id, name: "Casco" }, { fails: /retirado/ });
  k.jars.set("anonimo", new Map());
}
