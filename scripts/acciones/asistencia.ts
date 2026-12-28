import { type Fields, type Kit, load, pdf, plus } from "./kit";
import type { Prisma } from "@/lib/generated/prisma/client";
import { prisma } from "@/lib/core/prisma";
import { addDays, coKey, periodOf, shiftPeriod } from "@/lib/apps/attendance/rules";
import { workbook } from "@/lib/apps/attendance/xlsx";

const D = (f: string) => new Date(`${f}T00:00:00.000Z`);

export async function run(k: Kit) {
  const A = await load("app/(app)/asistencia/actions.ts"), db = k.db, hr = "rrhh" as const, boss = "produccion" as const;
  const settings = async () => ((await prisma.organization.findUniqueOrThrow({ where: { id: k.org.id } })).settings ?? {}) as Record<string, Prisma.InputJsonValue>;
  const prev = shiftPeriod(periodOf(coKey()), -1), F = prev.b, F0 = addDays(F, -1);

  // ── Configuración ──
  const cfg: Fields = { startDate: plus(0), toleranceMin: "10", absentAfterMin: "30", exitPin: "2468", sitesText: "Planta | 6.2442 | -75.5812 | 150" };
  await k.act(hr, A.saveSettingsAction, cfg);
  await k.act(boss, A.saveSettingsAction, cfg, { fails: /Solo Talento Humano/ });
  await k.act("raso", A.saveSettingsAction, cfg, { fails: /No tienes acceso/ });
  await k.act(hr, A.saveSettingsAction, { ...cfg, startDate: plus(-3) }, { fails: /hoy o una fecha futura/ });
  await k.act(hr, A.saveSettingsAction, { ...cfg, toleranceMin: "40" }, { fails: /mayor que la tolerancia/ });
  await k.act(hr, A.saveSettingsAction, { ...cfg, exitPin: "ab" }, { fails: /entre 4 y 8/ });
  await k.act(hr, A.saveSettingsAction, { ...cfg, sitesText: "Planta | 600 | 1" }, { fails: /Línea 1/ });
  await k.act(hr, A.saveSettingsAction, { ...cfg, exitPin: "" });
  type Att = { startDate: string; holidaysOff: boolean; kioskExitPinHash: string | null; sites: unknown[] };
  const att = (await settings()).attendance as unknown as Att;
  k.check("saveSettingsAction", att.startDate === plus(0) && !att.holidaysOff && !!att.kioskExitPinHash && att.sites.length === 1, "configuración guardada y el código anterior se conserva");
  // La marcación lleva semanas funcionando: se corre el inicio hacia atrás para tener días con faltas
  await prisma.organization.update({ where: { id: k.org.id }, data: { settings: { ...(await settings()), attendance: { ...att, startDate: F0 } as unknown as Prisma.InputJsonValue } } });

  // ── Personas, turnos y PIN ──
  const all = ["0", "1", "2", "3", "4", "5", "6"];
  const p1: Fields = { name: "Pedro Turno", documentNumber: "80.000.001", position: "Inyector", area: "Inyección", site: "Planta", managerId: k.emp.produccion.id, shiftStart: "06:00", shiftEnd: "14:00", workDays: all };
  await k.act(hr, A.addPersonAction, p1);
  await k.act(hr, A.addPersonAction, p1, { fails: /ya es de Pedro/ });
  await k.act(hr, A.addPersonAction, { ...p1, documentNumber: "80000009", shiftEnd: "" }, { fails: /Completa la entrada y la salida/ });
  await k.act(hr, A.addPersonAction, { ...p1, documentNumber: "80000009", workDays: [] }, { fails: /al menos un día/ });
  await k.act(boss, A.addPersonAction, { ...p1, documentNumber: "80000009" }, { fails: /Solo Talento Humano/ });
  await k.act(hr, A.addPersonAction, { ...p1, name: "Paula Tarde", documentNumber: "80000002", shiftStart: "14:00", shiftEnd: "22:00" });
  const P1 = await db.employee.findFirstOrThrow({ where: { documentNumber: "80000001" }, include: { department: true } }), P2 = await db.employee.findFirstOrThrow({ where: { documentNumber: "80000002" } });
  const prof = (id: string) => db.attendanceProfile.findFirstOrThrow({ where: { employeeId: id } });
  k.check("addPersonAction", P1.department?.name === "Inyección" && P1.departmentId === P2.departmentId && P1.managerId === k.emp.produccion.id && (await prof(P1.id)).workDays.length === 7, "ficha básica, área sin repetir y turno");
  await k.act(hr, A.saveProfileAction, { employeeId: P1.id, managerId: k.emp.produccion.id, shiftStart: "06:00", shiftEnd: "14:00", workDays: all });
  await k.act(hr, A.saveProfileAction, { employeeId: P1.id, managerId: P1.id, shiftStart: "06:00", shiftEnd: "14:00", workDays: all }, { fails: /su propio jefe/ });
  await k.act(hr, A.saveProfileAction, { employeeId: P1.id, shiftStart: "06:00", shiftEnd: "23:30", workDays: all }, { fails: /16 horas/ });
  await k.act("ajeno", A.saveProfileAction, { employeeId: P1.id, shiftStart: "06:00", shiftEnd: "14:00", workDays: all }, { fails: /no encontrada/ });
  await k.act(hr, A.setPinAction, { employeeId: P1.id, pin: "1234" }, { fails: /fácil de adivinar/ });
  await k.act(hr, A.setPinAction, { employeeId: P1.id, pin: "7391" });
  await k.act(boss, A.setPinAction, { employeeId: P1.id, pin: "7392" }, { fails: /Solo Talento Humano/ });
  await k.act(hr, A.setPinAction, { employeeId: P2.id, pin: "8264" });
  await k.act(hr, A.setPinAction, { employeeId: P2.id, pin: "", clear: "1" });
  k.check("setPinAction", (await prof(P1.id)).kioskPinHash && !(await prof(P2.id)).kioskPinHash && (await prof(P1.id)).shiftStart === "06:00", "asigna y borra el PIN sin tocar el turno");

  // ── Justificar y decidir ──
  const kase = () => db.attendanceCase.findFirstOrThrow({ where: { employeeId: P1.id, date: D(F) } });
  const rep = { employeeId: P1.id, date: F, motive: "Cita médica", note: "Trajo orden", hasSupport: true };
  await k.act(boss, A.reportCaseAction, { ...rep, file: pdf("orden.pdf") });
  await k.act(boss, A.reportCaseAction, { ...rep, motive: "" }, { fails: /Elige el motivo/ });
  await k.act(boss, A.reportCaseAction, { ...rep, motive: "Otro", note: "" }, { fails: /Explica el motivo/ });
  await k.act("ventas", A.reportCaseAction, { ...rep, file: pdf("x.pdf") }, { fails: /no es de tu equipo/ });
  await k.act(boss, A.reportCaseAction, { ...rep, date: plus(3) }, { fails: /no ha llegado|futur|no tiene una falta|todavía/i });
  k.check("reportCaseAction", (await kase()).motive === "Cita médica" && (await kase()).fileId && (await db.fileObject.count({ where: { entityType: "hr_attendance" } })) === 1, "motivo con soporte y sin archivos sueltos");
  await k.act(boss, A.decideCaseAction, { employeeId: P1.id, date: F, decision: "JUST_PAID" }, { fails: /Solo Talento Humano/ });
  await k.act(hr, A.decideCaseAction, { employeeId: P1.id, date: F, decision: "RETURNED", note: "" }, { fails: /qué debe corregir/ });
  await k.act(hr, A.decideCaseAction, { employeeId: P1.id, date: F, decision: "RETURNED", note: "Falta la firma" });
  await k.act(boss, A.reportCaseAction, { ...rep, note: "Ya firmada" });
  k.check("reportCaseAction", (await kase()).fileId && (await kase()).note === "Ya firmada", "corregir sin adjuntar conserva el soporte");
  await k.act(hr, A.decideCaseAction, { employeeId: P1.id, date: F, decision: "JUST_PAID", note: "" });
  await k.act(boss, A.reportCaseAction, rep, { fails: /ya decidió/ });
  k.check("decideCaseAction", (await kase()).decision === "JUST_PAID" && (await db.attendanceRecord.findFirstOrThrow({ where: { employeeId: P1.id, date: D(F) } })).status === "ABSENT", "justificada con pago y contada como ausencia");

  // ── Corregir marcaciones ──
  const punch = { employeeId: P2.id, date: F, checkIn: "14:20", checkOut: "22:00", reason: "Olvidó marcar" };
  await k.act(hr, A.manualPunchAction, punch);
  await k.act(hr, A.manualPunchAction, { ...punch, reason: "" }, { fails: /razón del cambio/ });
  await k.act(hr, A.manualPunchAction, { ...punch, checkIn: "" }, { fails: /Escribe también la entrada/ });
  await k.act(hr, A.manualPunchAction, { ...punch, date: plus(1) }, { fails: /todavía no ha llegado/ });
  await k.act(boss, A.manualPunchAction, punch, { fails: /Solo Talento Humano/ });
  const rec = await db.attendanceRecord.findFirstOrThrow({ where: { employeeId: P2.id, date: D(F) } });
  k.check("manualPunchAction", rec.status === "LATE" && rec.lateMin === 20 && !rec.earlyMin && rec.source === "MANUAL" && rec.editReason === "Olvidó marcar", `20 min tarde (${rec.lateMin})`);

  // ── Cobertura ──
  const cover = { absentId: P1.id, date: F, replacementId: P2.id };
  await k.act(boss, A.assignCoverAction, cover);
  await k.act(boss, A.assignCoverAction, cover);
  k.check("assignCoverAction", (await db.shiftCoverage.count({ where: { absentEmployeeId: P1.id } })) === 1, "un solo reemplazo");
  await k.act(boss, A.assignCoverAction, { ...cover, replacementId: k.emp.raso.id }, { fails: /no está disponible/ });
  await k.act(boss, A.assignCoverAction, { ...cover, absentId: P2.id, replacementId: P1.id }, { fails: /no tiene una ausencia/ });
  await k.act("ventas", A.assignCoverAction, cover, { fails: /no es de tu equipo/ });
  await k.act("ventas", A.removeCoverAction, cover, { fails: /no es de tu equipo/ });
  await k.act(boss, A.removeCoverAction, { absentId: P1.id, date: F });
  k.check("removeCoverAction", !(await db.shiftCoverage.count({ where: { absentEmployeeId: P1.id } })), "se quita");

  // ── Permisos ──
  const leave = { employeeId: P1.id, type: "PERMIT", subType: "PERSONAL", startDate: plus(5), endDate: plus(6), reason: "Trámite" };
  await k.act(boss, A.requestLeaveAction, leave);
  await k.act(boss, A.requestLeaveAction, leave, { fails: /Ya hay una ausencia/ });
  await k.act("ventas", A.requestLeaveAction, leave, { fails: /no es de tu equipo/ });
  await k.act(boss, A.requestLeaveAction, { ...leave, startDate: "" }, { fails: /fecha válida/ });
  const lv = await db.timeOffRequest.findFirstOrThrow({ where: { employeeId: P1.id } });
  await k.act(boss, A.decideLeaveAction, { id: lv.id, status: "APPROVED", isPaid: "" }, { fails: /remunerado/ });
  await k.act(boss, A.decideLeaveAction, { id: lv.id, status: "REJECTED", isPaid: "", reviewNote: "" }, { fails: /motivo de rechazo/ });
  await k.act("ventas", A.decideLeaveAction, { id: lv.id, status: "APPROVED", isPaid: "yes" }, { fails: /Solo talento humano o el jefe/ });
  await k.act(boss, A.decideLeaveAction, { id: lv.id, status: "APPROVED", isPaid: "no", reviewNote: "" });
  k.check("decideLeaveAction", (await db.timeOffRequest.findUniqueOrThrow({ where: { id: lv.id } })).isPaid === false, "aprobado sin pago");
  await k.act(hr, A.revokeLeaveAction, { id: lv.id, reviewNote: "" }, { fails: /motivo de la anulación/ });
  await k.act(hr, A.revokeLeaveAction, { id: lv.id, reviewNote: "Ya no viaja" });
  k.check("revokeLeaveAction", (await db.timeOffRequest.findUniqueOrThrow({ where: { id: lv.id } })).status === "CANCELLED", "anulado");

  // ── Cierre de quincena ──
  await k.act(hr, A.closePeriodAction, { period: prev.id }, { fails: /casos sin decidir/ });
  await k.act(hr, A.decideCaseAction, { employeeId: P1.id, date: F0, decision: "UNJUSTIFIED", note: "" });
  await k.act(hr, A.decideCaseAction, { employeeId: P2.id, date: F0, decision: "JUST_UNPAID", note: "" });
  await k.act(hr, A.closePeriodAction, { period: periodOf(coKey()).id }, { fails: /todavía no termina/ });
  await k.act(hr, A.closePeriodAction, { period: "2026-99-1" }, { fails: /Quincena inválida/ });
  await k.act(boss, A.closePeriodAction, { period: prev.id }, { fails: /Solo Talento Humano/ });
  await k.act(hr, A.closePeriodAction, { period: prev.id });
  await k.act(hr, A.manualPunchAction, punch, { fails: /cerrada/ });
  await k.act(hr, A.decideCaseAction, { employeeId: P1.id, date: F, decision: "UNJUSTIFIED" }, { fails: /cerrada/ });
  await k.act(boss, A.removeCoverAction, { absentId: P1.id, date: F }, { fails: /cerrada/ });
  await k.act(boss, A.requestLeaveAction, { ...leave, startDate: F, endDate: F }, { fails: /cerrada/ });
  await k.act(hr, A.reopenPeriodAction, { period: prev.id, reason: "" }, { fails: /por qué se reabre/ });
  await k.act(hr, A.reopenPeriodAction, { period: prev.id, reason: "Llegó un soporte" });
  await k.act(hr, A.reopenPeriodAction, { period: prev.id, reason: "Otra vez" }, { fails: /no está cerrada/ });
  const close = await db.attendanceClose.findMany({ where: { period: prev.id } });
  k.check("reopenPeriodAction", close.length === 1 && !close[0].closed && close[0].reopenReason === "Llegó un soporte", "reabierta con su motivo");
  await k.act(hr, A.manualPunchAction, { ...punch, checkIn: "", checkOut: "" });
  k.check("manualPunchAction", !(await db.attendanceRecord.count({ where: { employeeId: P2.id, date: D(F) } })), "sin horas se borra la marcación");

  // ── Kiosco ──
  const today = () => db.attendanceRecord.findMany({ where: { employeeId: P1.id, date: D(coKey()) } });
  await k.call(hr, A.kioskIdentifyAction, ["80000001", "7391"]);
  await k.call(hr, A.kioskIdentifyAction, ["80000001", "0001"], { fails: /quedan 4 intentos/ });
  await k.call(hr, A.kioskIdentifyAction, ["99999999", "0001"], { fails: /No encontramos/ });
  await k.call(hr, A.kioskIdentifyAction, ["80000002", "8264"], { fails: /no tienes PIN/ });
  await k.call("raso", A.kioskIdentifyAction, ["80000001", "7391"], { fails: /no puede usar el kiosco/ });
  const in1 = await k.call(hr, A.kioskPunchAction, ["80.000.001", "7391"]);
  const in2 = await k.call(hr, A.kioskPunchAction, ["80000001", "7391"]);
  k.check("kioskPunchAction", in1.value.kind === "in" && in2.value.kind === "already" && (await today()).length === 1 && (await today())[0].source === "KIOSK" && !(await today())[0].checkOutAt, "dos toques, una sola entrada");
  for (let i = 0; i < 4; i++) await k.call(hr, A.kioskPunchAction, ["80000001", "0001"], { fails: /PIN incorrecto/ });
  await k.call(hr, A.kioskPunchAction, ["80000001", "0001"], { fails: /se bloqueó/ });
  await k.call(hr, A.kioskPunchAction, ["80000001", "7391"], { fails: /Demasiados intentos/ });
  await k.call(hr, A.kioskExitAction, ["2468"]);
  await k.call(hr, A.kioskExitAction, ["1111"], { fails: /Código incorrecto/ });

  // ── Portal ──
  await k.act("raso", A.myPinAction, { pin: "5820", pin2: "5821" }, { fails: /no coinciden/ });
  await k.act("raso", A.myPinAction, { pin: "5820", pin2: "5820" });
  await k.act("raso", A.myPinAction, { current: "0000", pin: "6931", pin2: "6931" }, { fails: /actual no coincide/ });
  await k.act("raso", A.myPinAction, { current: "5820", pin: "6931", pin2: "6931" });
  const far = await k.call("raso", A.portalPunchAction, [{ lat: 4.6, lng: -74.08, acc: 10 }]), near = await k.call("raso2", A.portalPunchAction, [{ lat: 6.2442, lng: -75.5812, acc: 10 }]);
  k.check("portalPunchAction", far.value.outOfRange === true && near.value.outOfRange === false && near.value.site === "Planta", "avisa si marcó lejos de la planta");
  await k.call("recepcion", A.portalPunchAction, [null]);
  k.check("portalPunchAction", (await db.attendanceRecord.count({ where: { employeeId: { in: [k.emp.raso.id, k.emp.raso2.id, k.emp.recepcion.id] }, source: "PORTAL" } })) === 3, "tres entradas desde el portal");
  await k.call("ajeno", A.portalPunchAction, [null], { fails: /ficha de colaborador/ });

  // ── Importar la plantilla ──
  const table = [
    ["Reporte de personal"],
    ["Número de Documento", "Primer Apellido", "Segundo Apellido", "Nombre", "Especialidad", "Área", "Contrato", "Turno", "Supervisor", "Lugares de trabajo", "Código"],
    ["80000001", "Turno", "", "Pedro", "Inyector senior", "Inyección", "Indefinido", "07:00 - 15:00", k.emp.produccion.name, "Planta", "C01"],
    ["80000003", "Nueva", "Uno", "Rosa", "Empacadora", "Empaque nuevo", "Obra o labor", "14:00 - 22:00", "Nadie Conocido", "Planta", "C02"],
    ["", "Sin", "", "Documento", "", "", "", "", "", "", ""],
  ];
  const xlsx = () => new File([new Uint8Array(workbook([{ name: "Personal", rows: table }]))], "personal.xlsx");
  const c0 = await db.employee.count();
  const dry = await k.act(hr, A.importRosterAction, { file: xlsx(), createMissing: true, mode: "check" });
  k.check("importRosterAction", dry.value?.report?.created === 1 && dry.value.report.updated === 1 && dry.value.report.skipped === 1 && (await db.employee.count()) === c0, "revisar no guarda nada");
  await k.act(hr, A.importRosterAction, { file: xlsx(), createMissing: true, mode: "save" });
  const rosa = await db.employee.findFirstOrThrow({ where: { documentNumber: "80000003" }, include: { department: true } });
  k.check("importRosterAction", rosa.contractType === "WORK_OR_LABOR" && rosa.department?.name === "Empaque nuevo" && (await prof(P1.id)).shiftStart === "07:00" && (await prof(P1.id)).kioskPinHash, "crea, actualiza el turno y conserva el PIN");
  const csv = new File([`Cédula;Nombre;Cargo;Turno\n80000003;Rosa Nueva Uno;Empacadora;22:00 - 06:00\n`], "personal.csv", { type: "text/csv" });
  await k.act(hr, A.importRosterAction, { file: csv, createMissing: true, mode: "save" });
  k.check("importRosterAction", (await db.employee.count()) === c0 + 1 && (await prof(rosa.id)).shiftStart === "22:00", "importar de nuevo por CSV no duplica");
  await k.act(hr, A.importRosterAction, { mode: "save" }, { fails: /Elige el archivo/ });
  await k.act(hr, A.importRosterAction, { file: new File(["x"], "viejo.xls"), mode: "save" }, { fails: /Excel antiguo/ });
  await k.act(hr, A.importRosterAction, { file: new File(["no es excel"], "malo.xlsx"), mode: "save" }, { fails: /No se pudo leer/ });
  await k.act(boss, A.importRosterAction, { file: xlsx(), mode: "save" }, { fails: /Solo Talento Humano/ });

  // Se deja la marcación sin iniciar para no afectar los demás escenarios de esta empresa
  const { attendance: _drop, ...rest } = await settings(); void _drop;
  await prisma.organization.update({ where: { id: k.org.id }, data: { settings: rest } });
}
