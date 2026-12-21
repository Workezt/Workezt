import type { ExecContext } from "@/lib/core/context";
import type { TenantDb } from "@/lib/core/db";
import { json, nextNumber } from "@/lib/core/db";
import { emitEvent } from "@/lib/core/events";
import { ValidationError } from "./crm";

/**
 * Contabilidad de partida doble.
 *  - Plan de cuentas PUC (Colombia) sembrado al activar la app; editable.
 *  - Asientos manuales y automáticos: facturas, notas crédito, facturas de proveedor, pagos, gastos de
 *    Finanzas y ventas de punto de venta se contabilizan solos con `syncPostings` (idempotente: un
 *    documento → un asiento, por la llave única sourceType + sourceId).
 *  - Extractos bancarios y conciliación contra pagos o contra una cuenta (comisiones, 4×1000…).
 *  - Reportes: balance de prueba, libro mayor, estado de resultados, balance general e IVA.
 *  - Cierre anual: lleva ingresos y gastos a la utilidad del ejercicio y bloquea el periodo.
 */

export type AccountType = "ASSET" | "LIABILITY" | "EQUITY" | "INCOME" | "EXPENSE";
export const ACCOUNT_TYPES: { id: AccountType; label: string }[] = [
  { id: "ASSET", label: "Activo" },
  { id: "LIABILITY", label: "Pasivo" },
  { id: "EQUITY", label: "Patrimonio" },
  { id: "INCOME", label: "Ingreso" },
  { id: "EXPENSE", label: "Gasto / costo" },
];
export const ACCOUNT_TYPE_LABEL = Object.fromEntries(ACCOUNT_TYPES.map((t) => [t.id, t.label])) as Record<string, string>;
/** Naturaleza débito: el saldo normal es débito − crédito. */
export const isDebitNature = (type: string) => type === "ASSET" || type === "EXPENSE";

/** Plan de cuentas base (PUC colombiano, cuentas de uso común). [código, nombre, tipo, concilia] */
export const DEFAULT_CHART: [string, string, AccountType, boolean?][] = [
  ["1105", "Caja", "ASSET"],
  ["1110", "Bancos", "ASSET"],
  ["1305", "Clientes", "ASSET", true],
  ["1330", "Anticipos y avances", "ASSET", true],
  ["1355", "Anticipo de impuestos y contribuciones", "ASSET"],
  ["1380", "Deudores varios", "ASSET", true],
  ["1435", "Mercancías no fabricadas por la empresa", "ASSET"],
  ["1524", "Equipo de oficina", "ASSET"],
  ["1528", "Equipo de computación y comunicación", "ASSET"],
  ["1540", "Flota y equipo de transporte", "ASSET"],
  ["1592", "Depreciación acumulada", "ASSET"],
  ["2105", "Bancos nacionales (obligaciones financieras)", "LIABILITY"],
  ["2205", "Proveedores nacionales", "LIABILITY", true],
  ["2335", "Costos y gastos por pagar", "LIABILITY", true],
  ["2365", "Retención en la fuente", "LIABILITY"],
  ["2368", "Impuesto de industria y comercio retenido", "LIABILITY"],
  ["240805", "IVA generado", "LIABILITY"],
  ["240810", "IVA descontable", "LIABILITY"],
  ["2505", "Salarios por pagar", "LIABILITY"],
  ["2610", "Provisiones para prestaciones sociales", "LIABILITY"],
  ["2805", "Anticipos y avances recibidos", "LIABILITY", true],
  ["3105", "Capital suscrito y pagado", "EQUITY"],
  ["3605", "Utilidad del ejercicio", "EQUITY"],
  ["3610", "Pérdida del ejercicio", "EQUITY"],
  ["3705", "Utilidades acumuladas", "EQUITY"],
  ["4135", "Comercio al por mayor y al menor", "INCOME"],
  ["4175", "Devoluciones en ventas", "INCOME"],
  ["4210", "Ingresos financieros", "INCOME"],
  ["4250", "Recuperaciones", "INCOME"],
  ["4295", "Ingresos diversos", "INCOME"],
  ["5105", "Gastos de personal", "EXPENSE"],
  ["5110", "Honorarios", "EXPENSE"],
  ["5115", "Impuestos", "EXPENSE"],
  ["5120", "Arrendamientos", "EXPENSE"],
  ["5130", "Seguros", "EXPENSE"],
  ["5135", "Servicios", "EXPENSE"],
  ["5145", "Mantenimiento y reparaciones", "EXPENSE"],
  ["5155", "Gastos de viaje", "EXPENSE"],
  ["5160", "Depreciaciones", "EXPENSE"],
  ["5195", "Gastos diversos", "EXPENSE"],
  ["523560", "Publicidad, propaganda y promoción", "EXPENSE"],
  ["5305", "Gastos financieros", "EXPENSE"],
  ["6135", "Costo de ventas: comercio al por mayor y al menor", "EXPENSE"],
  ["6205", "Compras de mercancías", "EXPENSE"],
];

/** Roles contables → cuenta por defecto. Se pueden cambiar en Configuración. */
export const ACCOUNT_ROLES = {
  receivable: { label: "Cartera de clientes", code: "1305" },
  payable: { label: "Proveedores", code: "2205" },
  sales: { label: "Ingresos por ventas", code: "4135" },
  salesReturns: { label: "Devoluciones en ventas", code: "4175" },
  purchases: { label: "Compras", code: "6205" },
  taxOut: { label: "IVA generado", code: "240805" },
  taxIn: { label: "IVA descontable", code: "240810" },
  cash: { label: "Caja (diarios de efectivo)", code: "1105" },
  bank: { label: "Bancos (diarios de banco)", code: "1110" },
  expensesPayable: { label: "Gastos por pagar", code: "2335" },
  profit: { label: "Utilidad del ejercicio", code: "3605" },
  loss: { label: "Pérdida del ejercicio", code: "3610" },
} as const;
export type AccountRole = keyof typeof ACCOUNT_ROLES;

/** Categoría de gasto de Finanzas → cuenta de gasto. */
const EXPENSE_ACCOUNT: Record<string, string> = {
  payroll: "5105", contractors: "5135", training: "5105", purchases: "6205", fleet: "5145", rent: "5120",
  utilities: "5135", internet: "5135", software: "5195", equipment: "5195", maintenance: "5145", supplies: "5195",
  marketing: "523560", travel: "5155", professional: "5110", taxes: "5115", banking: "5305", insurance: "5130", other: "5195",
};

const n = (v: unknown) => Number(v ?? 0);
export const round2 = (v: number) => Math.round(v * 100) / 100;
const DAY = 86_400_000;
const TZ = "America/Bogota";
/** Día calendario local (Colombia) en formato YYYY-MM-DD. */
export const localDay = (d: Date = new Date()) => d.toLocaleDateString("en-CA", { timeZone: TZ });
/** Columna @db.Date a partir de YYYY-MM-DD (medianoche UTC). */
export const dayDate = (ymd: string) => new Date(`${ymd}T00:00:00.000Z`);
const isYmd = (v: unknown): v is string => typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(dayDate(v).getTime());
/**
 * Fecha contable de un documento. Un instante exacto a medianoche UTC es una fecha de calendario (columna
 * @db.Date o "AAAA-MM-DD" de un formulario): se toma tal cual. Si se pasara a hora de Colombia caería el día
 * anterior (un gasto del 1 de enero quedaría en el año anterior). Cualquier otro instante → día local.
 */
const docDay = (d: Date) => {
  const iso = d.toISOString();
  return iso.endsWith("T00:00:00.000Z") ? dayDate(iso.slice(0, 10)) : dayDate(localDay(d));
};
/** Violación de llave única (p. ej. el mismo documento contabilizado a la vez por dos procesos). */
const isUniqueViolation = (e: unknown) => (e as { code?: string })?.code === "P2002";
/**
 * Ajuste al peso: si total ≠ base + IVA por centavos de redondeo (máx. 1 peso), la diferencia va a la base
 * para que el asiento cuadre con el total del documento (lo que de verdad se cobra o se paga).
 */
function fitBase(total: number, sub: number, tax: number) {
  const diff = round2(total - sub - tax);
  return Math.abs(diff) <= 1 ? round2(total - tax) : sub;
}
/** Clase PUC → tipo de cuenta (1 activo, 2 pasivo, 3 patrimonio, 4 ingresos, 5-7 gastos y costos). */
const CLASS_TYPE: Record<string, AccountType> = { "1": "ASSET", "2": "LIABILITY", "3": "EQUITY", "4": "INCOME", "5": "EXPENSE", "6": "EXPENSE", "7": "EXPENSE" };

type Db = TenantDb;
const asDb = (tx: unknown) => tx as Db;

// ───────────────────────────── Configuración y plan de cuentas ─────────────────────────────

export type AccountingSetup = {
  lockDate: Date | null;
  roles: Record<AccountRole, { id: string; code: string; name: string }>;
  journalAccounts: Record<string, string>;
};

/** Siembra el plan de cuentas, la configuración y los diarios mínimos (idempotente). */
export async function ensureAccounting(ctx: ExecContext) {
  const count = await ctx.db.account.count();
  if (count === 0) {
    await ctx.db.account.createMany({
      data: DEFAULT_CHART.map(([code, name, type, reconcile]) => ({ organizationId: ctx.orgId, code, name, type, reconcile: !!reconcile })),
      skipDuplicates: true,
    });
  } else {
    // Si alguien borró o nunca tuvo una cuenta de rol, se recrea para que la contabilización no falle
    const have = new Set((await ctx.db.account.findMany({ select: { code: true } })).map((a) => a.code));
    const missing = Object.values(ACCOUNT_ROLES).map((r) => r.code).filter((c) => !have.has(c));
    const extra = [...new Set([...missing, ...Object.values(EXPENSE_ACCOUNT)])].filter((c) => !have.has(c));
    if (extra.length) {
      await ctx.db.account.createMany({
        data: DEFAULT_CHART.filter(([code]) => extra.includes(code)).map(([code, name, type, reconcile]) => ({ organizationId: ctx.orgId, code, name, type, reconcile: !!reconcile })),
        skipDuplicates: true,
      });
    }
  }
  await ctx.db.accountingConfig.upsert({ where: { organizationId: ctx.orgId }, create: { organizationId: ctx.orgId }, update: {} });
  const journals = await ctx.db.journal.findMany({ select: { type: true } });
  const types = new Set(journals.map((j) => j.type));
  const defaults: [string, string, string][] = [
    ["VEN", "Ventas", "SALE"], ["COM", "Compras", "PURCHASE"], ["BNK", "Banco", "BANK"], ["CAJ", "Caja", "CASH"], ["VAR", "Operaciones varias", "GENERAL"],
  ];
  for (const [code, name, type] of defaults) {
    if (types.has(type)) continue;
    await ctx.db.journal.upsert({
      where: { organizationId_code: { organizationId: ctx.orgId, code } },
      create: { organizationId: ctx.orgId, code, name, type },
      update: {},
    });
  }
}

export async function loadSetup(ctx: ExecContext): Promise<AccountingSetup> {
  const [cfg, accounts] = await Promise.all([
    ctx.db.accountingConfig.findUnique({ where: { organizationId: ctx.orgId } }),
    ctx.db.account.findMany({ select: { id: true, code: true, name: true, active: true } }),
  ]);
  const byCode = new Map(accounts.map((a) => [a.code, a]));
  const custom = (cfg?.accounts ?? {}) as Record<string, string>;
  const roles = {} as AccountingSetup["roles"];
  for (const [role, def] of Object.entries(ACCOUNT_ROLES) as [AccountRole, { code: string }][]) {
    const acc = byCode.get(custom[role] ?? def.code) ?? byCode.get(def.code);
    if (!acc) throw new ValidationError({ accounts: `Falta la cuenta ${def.code} (${ACCOUNT_ROLES[role].label}) en el plan de cuentas` });
    roles[role] = { id: acc.id, code: acc.code, name: acc.name };
  }
  return { lockDate: cfg?.lockDate ?? null, roles, journalAccounts: (cfg?.journalAccounts ?? {}) as Record<string, string> };
}

/** Cuenta contable de un diario de banco/caja. */
async function journalAccountId(ctx: ExecContext, setup: AccountingSetup, journalId: string) {
  const code = setup.journalAccounts[journalId];
  if (code) {
    const acc = await ctx.db.account.findUnique({ where: { organizationId_code: { organizationId: ctx.orgId, code } }, select: { id: true } });
    if (acc) return acc.id;
  }
  const j = await ctx.db.journal.findUnique({ where: { id: journalId }, select: { type: true } });
  return j?.type === "CASH" ? setup.roles.cash.id : setup.roles.bank.id;
}

export async function saveAccountingConfig(ctx: ExecContext, d: { roles: Record<string, string>; journalAccounts: Record<string, string> }) {
  const codes = new Set((await ctx.db.account.findMany({ where: { active: true }, select: { code: true } })).map((a) => a.code));
  const roles: Record<string, string> = {};
  for (const [role, code] of Object.entries(d.roles)) {
    if (!(role in ACCOUNT_ROLES) || !code) continue;
    if (!codes.has(code)) throw new ValidationError({ [role]: `La cuenta ${code} no existe o está inactiva` });
    roles[role] = code;
  }
  const journals = new Set((await ctx.db.journal.findMany({ where: { type: { in: ["BANK", "CASH"] } }, select: { id: true } })).map((j) => j.id));
  const journalAccounts: Record<string, string> = {};
  for (const [jid, code] of Object.entries(d.journalAccounts)) {
    if (!journals.has(jid) || !code) continue;
    if (!codes.has(code)) throw new ValidationError({ journal: `La cuenta ${code} no existe o está inactiva` });
    journalAccounts[jid] = code;
  }
  await ctx.db.accountingConfig.upsert({
    where: { organizationId: ctx.orgId },
    create: { organizationId: ctx.orgId, accounts: json(roles), journalAccounts: json(journalAccounts) },
    update: { accounts: json(roles), journalAccounts: json(journalAccounts) },
  });
}

export async function createAccount(ctx: ExecContext, d: { code: string; name: string; type: string; reconcile?: boolean }) {
  const code = d.code.trim();
  const name = d.name.trim();
  if (!/^\d{1,10}$/.test(code)) throw new ValidationError({ code: "El código debe tener solo números (ej. 110505)" });
  if (code.length < 4) throw new ValidationError({ code: "Usa al menos 4 dígitos (cuenta PUC, ej. 1110). Las clases y grupos de 1 y 2 dígitos los arma el sistema en los reportes." });
  if (!name) throw new ValidationError({ name: "Escribe el nombre de la cuenta" });
  if (!ACCOUNT_TYPES.some((t) => t.id === d.type)) throw new ValidationError({ type: "Tipo de cuenta inválido" });
  const cls = CLASS_TYPE[code[0]];
  if (!cls) throw new ValidationError({ code: "El código debe empezar por 1 a 7 (clases del PUC). Las cuentas de orden (8 y 9) no se manejan aquí." });
  if (cls !== d.type) throw new ValidationError({ type: `Las cuentas que empiezan por ${code[0]} son de tipo ${ACCOUNT_TYPE_LABEL[cls]}` });
  const exists = await ctx.db.account.findUnique({ where: { organizationId_code: { organizationId: ctx.orgId, code } } });
  if (exists) throw new ValidationError({ code: `Ya existe la cuenta ${code}` });
  return ctx.db.account.create({ data: { organizationId: ctx.orgId, code, name, type: d.type, reconcile: !!d.reconcile } });
}

/** Cuentas que se usan en la contabilización automática (roles y cuentas de bancos/caja). */
async function systemAccountIds(ctx: ExecContext) {
  const setup = await loadSetup(ctx);
  const codes = Object.values(setup.journalAccounts);
  const mapped = codes.length ? await ctx.db.account.findMany({ where: { code: { in: codes } }, select: { id: true } }) : [];
  return new Set([...Object.values(setup.roles).map((r) => r.id), ...mapped.map((a) => a.id)]);
}

export async function toggleAccount(ctx: ExecContext, id: string) {
  const a = await ctx.db.account.findUniqueOrThrow({ where: { id } });
  if (a.active && (await systemAccountIds(ctx)).has(id)) {
    throw new ValidationError({ id: "Esta cuenta se usa para contabilizar automáticamente (o es la de un banco o caja). Cámbiala en Cierre y configuración antes de desactivarla." });
  }
  return ctx.db.account.update({ where: { id }, data: { active: !a.active } });
}

/** Borra una cuenta creada por error. Nunca una con movimientos (para esas: desactivar). */
export async function deleteAccount(ctx: ExecContext, id: string) {
  const a = await ctx.db.account.findUniqueOrThrow({ where: { id } });
  const used = await ctx.db.journalEntryLine.count({ where: { accountId: a.id, entry: { organizationId: ctx.orgId } } });
  if (used) throw new ValidationError({ id: `La cuenta ${a.code} tiene ${used} movimiento(s): no se puede borrar. Desactívala para que no se use más.` });
  if ((await systemAccountIds(ctx)).has(a.id)) throw new ValidationError({ id: "Esta cuenta se usa para contabilizar automáticamente. Cámbiala en Cierre y configuración antes de borrarla." });
  const concept = await ctx.db.withholdingConcept.findFirst({ where: { accountCode: a.code }, select: { name: true } });
  if (concept) throw new ValidationError({ id: `La retención «${concept.name}» usa esta cuenta` });
  await ctx.db.account.delete({ where: { id: a.id } });
  return a;
}

/** Subcuentas activas de una cuenta (por prefijo del código PUC). */
async function hasSubaccounts(ctx: ExecContext, code: string) {
  return (await ctx.db.account.count({ where: { code: { startsWith: code, not: code }, active: true } })) > 0;
}

/** Los asientos que registra una persona van a cuentas de movimiento, no a cuentas que ya tienen subcuentas. */
async function assertMovementAccounts(ctx: ExecContext, ids: string[]) {
  const accounts = await ctx.db.account.findMany({ where: { id: { in: [...new Set(ids)] } }, select: { code: true, name: true } });
  for (const a of accounts) {
    if (await hasSubaccounts(ctx, a.code)) throw new ValidationError({ lines: `La cuenta ${a.code} ${a.name} tiene subcuentas: registra en la subcuenta que corresponda` });
  }
}

// ───────────────────────────── Asientos ─────────────────────────────

export type EntryLineInput = { accountId: string; debit?: number; credit?: number; partnerName?: string; description?: string };
export type EntryInput = {
  date: Date; journalId?: string | null; reference?: string; memo?: string;
  sourceType?: string; sourceId?: string | null; lines: EntryLineInput[];
};

/** Valida (cuadre, cuentas, periodo bloqueado) y registra un asiento. */
export async function postEntry(ctx: ExecContext, d: EntryInput, opts: { db?: Db; setup?: AccountingSetup; allowInactive?: boolean } = {}) {
  const db = opts.db ?? ctx.db;
  const setup = opts.setup ?? (await loadSetup(ctx));
  if (Number.isNaN(d.date.getTime())) throw new ValidationError({ date: "Fecha inválida" });
  if (setup.lockDate && d.date.getTime() <= setup.lockDate.getTime()) {
    throw new ValidationError({ date: `El periodo está cerrado hasta el ${setup.lockDate.toISOString().slice(0, 10)}. Usa una fecha posterior.` });
  }
  const lines = d.lines
    .map((l) => ({ ...l, debit: round2(n(l.debit)), credit: round2(n(l.credit)) }))
    .filter((l) => l.debit !== 0 || l.credit !== 0);
  if (lines.length < 2) throw new ValidationError({ lines: "Un asiento necesita al menos dos líneas con valor" });
  for (const l of lines) {
    if (l.debit < 0 || l.credit < 0) throw new ValidationError({ lines: "Los valores no pueden ser negativos" });
    if (l.debit > 0 && l.credit > 0) throw new ValidationError({ lines: "Cada línea va al débito o al crédito, no a ambos" });
    if (!Number.isFinite(l.debit) || !Number.isFinite(l.credit)) throw new ValidationError({ lines: "Valor inválido" });
  }
  const debit = round2(lines.reduce((s, l) => s + l.debit, 0));
  const credit = round2(lines.reduce((s, l) => s + l.credit, 0));
  if (Math.abs(debit - credit) > 0.005) throw new ValidationError({ lines: `El asiento no cuadra: débitos ${debit.toLocaleString("es-CO")} ≠ créditos ${credit.toLocaleString("es-CO")}` });
  const ids = [...new Set(lines.map((l) => l.accountId))];
  // Una reversión deshace lo registrado aunque la cuenta se haya desactivado después
  const accounts = await db.account.findMany({ where: { id: { in: ids }, ...(opts.allowInactive ? {} : { active: true }) }, select: { id: true } });
  if (accounts.length !== ids.length) throw new ValidationError({ lines: "Hay cuentas que no existen o están inactivas" });

  const entry = await db.journalEntry.create({
    data: {
      organizationId: ctx.orgId, number: await nextNumber(db, ctx.orgId, "AS", 6), date: d.date, journalId: d.journalId ?? null,
      reference: d.reference ?? "", memo: d.memo ?? "", sourceType: d.sourceType ?? "manual", sourceId: d.sourceId ?? null,
      total: debit, createdById: ctx.actorId,
      lines: { create: lines.map((l) => ({ accountId: l.accountId, debit: l.debit, credit: l.credit, partnerName: l.partnerName ?? "", description: l.description ?? "" })) },
    },
  });
  return entry;
}

/** Reversa un asiento con otro asiento espejo (no se borra nada: rastro de auditoría). */
export async function reverseEntry(ctx: ExecContext, entryId: string, date?: Date, opts: { setup?: AccountingSetup; keepSource?: boolean; auto?: boolean } = {}) {
  const setup = opts.setup ?? (await loadSetup(ctx));
  const e = await ctx.db.journalEntry.findUniqueOrThrow({ where: { id: entryId }, include: { lines: true } });
  if (e.status === "reversed") throw new ValidationError({ status: "El asiento ya fue reversado" });
  if (e.sourceType === "reversal") throw new ValidationError({ status: "No se reversa un asiento de reversión" });
  const locked = (d: Date) => !!setup.lockDate && d.getTime() <= setup.lockDate.getTime();
  const lockedMsg = () => `El periodo está cerrado hasta el ${setup.lockDate!.toISOString().slice(0, 10)}`;
  if (date && Number.isNaN(date.getTime())) throw new ValidationError({ date: "Fecha inválida" });
  if (!opts.auto) {
    // Lo que pide una persona: nada en periodo cerrado ni antes del asiento original
    if (date && locked(date)) throw new ValidationError({ date: `${lockedMsg()}. Elige una fecha posterior o deja la fecha vacía.` });
    if (date && date.getTime() < e.date.getTime()) throw new ValidationError({ date: "La reversión no puede tener fecha anterior al asiento" });
    // El cierre del año solo se deshace en su misma fecha y con el año abierto (reabrir el año)
    if (e.sourceType === "closing" && locked(e.date)) throw new ValidationError({ status: `${lockedMsg()}: quita el bloqueo del periodo antes de reabrir el año` });
    if (e.sourceType === "bank_line") throw new ValidationError({ status: "Este asiento salió de la conciliación bancaria: deshazlo desde Conciliación para que el movimiento del extracto quede pendiente otra vez" });
  }
  // Por defecto la reversión anula en la misma fecha (deshacer); si ese periodo está cerrado, va al primer día abierto
  let when = e.sourceType === "closing" ? e.date : date ?? e.date;
  if (locked(when)) when = new Date(setup.lockDate!.getTime() + DAY);
  return ctx.db.$transaction(async (tx) => {
    const rev = await postEntry(ctx, {
      date: when, journalId: e.journalId, reference: e.number, memo: `Reversión de ${e.number}${e.memo ? ` · ${e.memo}` : ""}`,
      sourceType: "reversal", sourceId: e.id,
      lines: e.lines.map((l) => ({ accountId: l.accountId, debit: n(l.credit), credit: n(l.debit), partnerName: l.partnerName, description: l.description })),
    }, { db: asDb(tx), setup, allowInactive: true });
    const claimed = await tx.journalEntry.updateMany({
      where: { id: e.id, status: "posted" },
      // Liberar la llave de origen permite volver a contabilizar el documento (p. ej. reconciliar de nuevo)
      data: { status: "reversed", reversedById: rev.id, ...(opts.keepSource ? {} : { sourceId: null, sourceType: `${e.sourceType}:reversed` }) },
    });
    if (claimed.count !== 1) throw new ValidationError({ status: "Otra persona modificó el asiento. Recarga." });
    return rev;
  });
}

/** Asiento manual desde el formulario (filas cuenta / débito / crédito). */
export async function createManualEntry(ctx: ExecContext, d: { date: string; journalId?: string; reference?: string; memo?: string; lines: EntryLineInput[]; token?: string }) {
  if (!isYmd(d.date)) throw new ValidationError({ date: "Fecha inválida" });
  // El diario se busca con ctx.db (filtra por empresa): un id ajeno no se acepta
  const journalId = d.journalId
    ? (await ctx.db.journal.findUnique({ where: { id: d.journalId }, select: { id: true } }))?.id
    : (await ctx.db.journal.findFirst({ where: { type: "GENERAL", active: true }, select: { id: true } }))?.id ?? null;
  if (journalId === undefined) throw new ValidationError({ journalId: "Diario no encontrado" });
  await assertMovementAccounts(ctx, d.lines.filter((l) => n(l.debit) || n(l.credit)).map((l) => l.accountId));
  // `token` (uno por formulario) evita el asiento doble por doble clic o reintento: la llave única
  // (organización, origen, documento) rechaza el segundo y se devuelve el primero
  const token = d.token?.trim().slice(0, 64) || null;
  if (token) {
    const prev = await ctx.db.journalEntry.findFirst({ where: { sourceType: "manual", sourceId: token } });
    if (prev) return prev;
  }
  let e;
  try {
    e = await postEntry(ctx, { date: dayDate(d.date), journalId, reference: d.reference, memo: d.memo, sourceType: "manual", sourceId: token, lines: d.lines });
  } catch (err) {
    const prev = token && isUniqueViolation(err) ? await ctx.db.journalEntry.findFirst({ where: { sourceType: "manual", sourceId: token } }) : null;
    if (prev) return prev;
    throw err;
  }
  await emitEvent(ctx, "JournalEntryPosted", "journal_entry", e.id, { number: e.number, total: n(e.total) });
  return e;
}

// ───────────────────────────── Contabilización automática ─────────────────────────────

/** Fecha contable respetando el bloqueo: si cae en periodo cerrado, va al primer día abierto. */
function postingDate(setup: AccountingSetup, d: Date) {
  const day = docDay(d);
  if (setup.lockDate && day.getTime() <= setup.lockDate.getTime()) return new Date(setup.lockDate.getTime() + DAY);
  return day;
}

/** La reversión falló porque otro proceso la hizo primero (no es un error para mostrar). */
async function alreadyReversed(ctx: ExecContext, entryId: string, e: unknown) {
  if (isUniqueViolation(e)) return true;
  return (await ctx.db.journalEntry.findUnique({ where: { id: entryId }, select: { status: true } }))?.status === "reversed";
}

async function postedIds(ctx: ExecContext, sourceType: string) {
  return (await ctx.db.journalEntry.findMany({ where: { sourceType }, select: { sourceId: true } })).map((e) => e.sourceId!).filter(Boolean);
}

export type SyncResult = { posted: number; reversed: number; pending: number; errors: string[] };

/**
 * Contabiliza los documentos que aún no tienen asiento y reversa los de documentos anulados.
 * Procesa por lotes (`limit` por tipo) para no bloquear la página con históricos grandes.
 */
export async function syncPostings(ctx: ExecContext, limit = 200): Promise<SyncResult> {
  await ensureAccounting(ctx);
  const setup = await loadSetup(ctx);
  const r: SyncResult = { posted: 0, reversed: 0, pending: 0, errors: [] };
  const journals = await ctx.db.journal.findMany({ where: { active: true }, select: { id: true, type: true } });
  const jSale = journals.find((j) => j.type === "SALE")?.id ?? null;
  const jPurchase = journals.find((j) => j.type === "PURCHASE")?.id ?? null;
  const jBank = journals.find((j) => j.type === "BANK")?.id ?? null;

  const run = async (label: string, fn: () => Promise<unknown>) => {
    try {
      await fn();
      r.posted++;
    } catch (e) {
      if (isUniqueViolation(e)) return; // otro proceso (doble clic, otra pestaña) ya lo contabilizó
      if (r.errors.length < 10) r.errors.push(`${label}: ${(e as Error).message}`);
    }
  };

  // Facturas y notas crédito de cliente
  const invDone = await postedIds(ctx, "invoice");
  const invoices = await ctx.db.invoice.findMany({
    where: { id: { notIn: invDone }, status: { in: ["issued", "paid"] } },
    include: { customer: { select: { name: true } } }, orderBy: { issuedAt: "asc" }, take: limit,
  });
  // Facturas creadas sin desglose (solo total) desde una cotización: se toma la base y el IVA de la cotización
  const noSplit = invoices.filter((i) => i.quoteId && n(i.subtotal) === 0 && n(i.tax) === 0);
  const quotes = noSplit.length ? await ctx.db.quote.findMany({ where: { id: { in: noSplit.map((i) => i.quoteId!) } }, select: { id: true, subtotal: true, tax: true, total: true } }) : [];
  const quoteSplit = new Map(quotes.map((q) => [q.id, q]));
  for (const inv of invoices) {
    const refund = inv.type === "OUT_REFUND";
    const total = n(inv.total);
    let sub = n(inv.subtotal), tax = n(inv.tax);
    const q = inv.quoteId && sub === 0 && tax === 0 ? quoteSplit.get(inv.quoteId) : undefined;
    if (q && Math.abs(n(q.total) - total) <= 1) { sub = n(q.subtotal); tax = n(q.tax); }
    sub = fitBase(total, sub, tax);
    if (!(total > 0)) continue;
    const partner = inv.customer.name;
    await run(inv.number, () => postEntry(ctx, {
      date: postingDate(setup, inv.issuedAt), journalId: jSale, reference: inv.number, memo: refund ? `Nota crédito ${inv.number}` : `Factura ${inv.number}`,
      sourceType: "invoice", sourceId: inv.id,
      lines: refund
        ? [
          { accountId: setup.roles.salesReturns.id, debit: sub, partnerName: partner },
          { accountId: setup.roles.taxOut.id, debit: tax, partnerName: partner },
          { accountId: setup.roles.receivable.id, credit: total, partnerName: partner },
        ]
        : [
          { accountId: setup.roles.receivable.id, debit: total, partnerName: partner },
          { accountId: setup.roles.sales.id, credit: sub, partnerName: partner },
          { accountId: setup.roles.taxOut.id, credit: tax, partnerName: partner },
        ],
    }, { setup }));
  }

  // Facturas de proveedor
  const billDone = await postedIds(ctx, "bill");
  const bills = await ctx.db.bill.findMany({
    where: { id: { notIn: billDone }, status: { in: ["posted", "paid"] } },
    include: { supplier: { select: { name: true } } }, orderBy: { issuedAt: "asc" }, take: limit,
  });
  for (const b of bills) {
    const total = n(b.total), tax = n(b.tax), sub = fitBase(total, n(b.subtotal), tax);
    if (!(total > 0)) continue;
    const partner = b.supplier.name;
    await run(b.number, () => postEntry(ctx, {
      date: postingDate(setup, b.issuedAt), journalId: jPurchase, reference: b.supplierRef || b.number, memo: `Factura de proveedor ${b.number}`,
      sourceType: "bill", sourceId: b.id,
      lines: [
        { accountId: setup.roles.purchases.id, debit: sub, partnerName: partner },
        { accountId: setup.roles.taxIn.id, debit: tax, partnerName: partner },
        { accountId: setup.roles.payable.id, credit: total, partnerName: partner },
      ],
    }, { setup }));
  }

  // Pagos (cobros y pagos a proveedor)
  const payDone = await postedIds(ctx, "payment");
  const payments = await ctx.db.payment.findMany({ where: { id: { notIn: payDone } }, orderBy: { date: "asc" }, take: limit });
  for (const p of payments) {
    const amount = n(p.amount);
    if (!(amount > 0)) continue;
    const cashAcc = await journalAccountId(ctx, setup, p.journalId);
    const inbound = p.direction === "INBOUND";
    await run(p.number, () => postEntry(ctx, {
      date: postingDate(setup, p.date), journalId: p.journalId, reference: p.reference || p.number, memo: `${inbound ? "Cobro" : "Pago"} ${p.number}`,
      sourceType: "payment", sourceId: p.id,
      lines: inbound
        ? [{ accountId: cashAcc, debit: amount, partnerName: p.partnerName }, { accountId: setup.roles.receivable.id, credit: amount, partnerName: p.partnerName }]
        : [{ accountId: setup.roles.payable.id, debit: amount, partnerName: p.partnerName }, { accountId: cashAcc, credit: amount, partnerName: p.partnerName }],
    }, { setup }));
  }

  // Gastos registrados en Finanzas
  const expDone = await postedIds(ctx, "fin_expense");
  const expenses = await ctx.db.finExpense.findMany({ where: { id: { notIn: expDone } }, orderBy: { spentOn: "asc" }, take: limit });
  if (expenses.length) {
    const codes = await ctx.db.account.findMany({ where: { code: { in: [...new Set(Object.values(EXPENSE_ACCOUNT))] } }, select: { id: true, code: true } });
    const byCode = new Map(codes.map((a) => [a.code, a.id]));
    const bankAcc = jBank ? await journalAccountId(ctx, setup, jBank) : setup.roles.bank.id;
    for (const e of expenses) {
      const amount = n(e.amount);
      if (!(amount > 0)) continue;
      const expAcc = byCode.get(EXPENSE_ACCOUNT[e.category] ?? "5195") ?? byCode.get("5195");
      if (!expAcc) continue;
      await run(`Gasto ${e.description || e.vendor}`, () => postEntry(ctx, {
        date: postingDate(setup, e.spentOn), journalId: e.paid ? jBank : null, reference: e.vendor, memo: e.description || "Gasto",
        sourceType: "fin_expense", sourceId: e.id,
        lines: [
          { accountId: expAcc, debit: amount, partnerName: e.vendor },
          { accountId: e.paid ? bankAcc : setup.roles.expensesPayable.id, credit: amount, partnerName: e.vendor },
        ],
      }, { setup }));
    }
  }

  // Ventas de punto de venta (si la app está instalada)
  r.posted += await syncPosOrders(ctx, setup, limit, r.errors);
  r.posted += await syncPosCashMoves(ctx, setup, limit, r.errors);

  // Retenciones (practicadas en compras o que nos practicaron los clientes)
  r.posted += await syncWithholdings(ctx, setup, limit, r);

  // Documentos anulados después de contabilizados → reversión
  const voided = await ctx.db.journalEntry.findMany({ where: { status: "posted", sourceType: { in: ["invoice", "bill"] } }, select: { id: true, sourceType: true, sourceId: true } });
  if (voided.length) {
    const invVoid = new Set((await ctx.db.invoice.findMany({ where: { status: "void", id: { in: voided.filter((v) => v.sourceType === "invoice").map((v) => v.sourceId!) } }, select: { id: true } })).map((x) => x.id));
    const billVoid = new Set((await ctx.db.bill.findMany({ where: { status: "void", id: { in: voided.filter((v) => v.sourceType === "bill").map((v) => v.sourceId!) } }, select: { id: true } })).map((x) => x.id));
    for (const v of voided) {
      if (!(invVoid.has(v.sourceId!) || billVoid.has(v.sourceId!))) continue;
      try {
        // La anulación ocurre hoy: la reversión va con la fecha de hoy
        await reverseEntry(ctx, v.id, dayDate(localDay()), { setup, keepSource: true, auto: true });
        r.reversed++;
      } catch (e) {
        if (await alreadyReversed(ctx, v.id, e)) continue;
        if (r.errors.length < 10) r.errors.push((e as Error).message);
      }
    }
  }

  r.pending = await pendingPostings(ctx);
  return r;
}

/**
 * Retenciones: cada una es un asiento propio enlazado a la retención.
 * Compra: Dr proveedores · Cr 2365/2367/2368 (lo retenido se le debe a la DIAN o al municipio).
 * Venta: Dr 1355 anticipo de impuestos · Cr clientes. Si la retención se quita o el documento se anula, se reversa.
 */
async function syncWithholdings(ctx: ExecContext, setup: AccountingSetup, limit: number, r: SyncResult) {
  let posted = 0;
  const done = await postedIds(ctx, "withholding");
  const rows = await ctx.db.withholding.findMany({ where: { id: { notIn: done } }, orderBy: { date: "asc" }, take: limit });
  if (rows.length) {
    const concepts = await ctx.db.withholdingConcept.findMany({ select: { id: true, accountCode: true } });
    const accOf = new Map(concepts.map((c) => [c.id, c.accountCode]));
    const fallback: Record<string, string> = { RTEFTE: "2365", RTEIVA: "2367", RTEICA: "2368" };
    const accounts = await ctx.db.account.findMany({ where: { code: { in: ["2365", "2367", "2368", "1355", ...concepts.map((c) => c.accountCode)] } }, select: { id: true, code: true } });
    const byCode = new Map(accounts.map((a) => [a.code, a.id]));
    const live = new Set([
      ...(await ctx.db.bill.findMany({ where: { id: { in: rows.filter((w) => w.sourceType === "bill").map((w) => w.sourceId) }, status: { not: "void" } }, select: { id: true } })).map((x) => x.id),
      ...(await ctx.db.invoice.findMany({ where: { id: { in: rows.filter((w) => w.sourceType === "invoice").map((w) => w.sourceId) }, status: { not: "void" } }, select: { id: true } })).map((x) => x.id),
    ]);
    for (const w of rows) {
      const amount = n(w.amount);
      if (!(amount > 0) || !live.has(w.sourceId)) continue;
      const sale = w.sourceType === "invoice";
      const taxAcc = byCode.get(sale ? "1355" : (w.conceptId && accOf.get(w.conceptId)) || fallback[w.kind] || "2365");
      if (!taxAcc) { if (r.errors.length < 10) r.errors.push(`Retención ${w.conceptName}: falta la cuenta en el plan de cuentas`); continue; }
      try {
        await postEntry(ctx, {
          date: postingDate(setup, w.date), reference: w.partnerName, memo: `${sale ? "Retención que nos practicó" : "Retención practicada a"} ${w.partnerName} · ${w.conceptName}`,
          sourceType: "withholding", sourceId: w.id,
          lines: sale
            ? [{ accountId: taxAcc, debit: amount, partnerName: w.partnerName }, { accountId: setup.roles.receivable.id, credit: amount, partnerName: w.partnerName }]
            : [{ accountId: setup.roles.payable.id, debit: amount, partnerName: w.partnerName }, { accountId: taxAcc, credit: amount, partnerName: w.partnerName }],
        }, { setup });
        posted++;
      } catch (e) {
        if (isUniqueViolation(e)) continue;
        if (r.errors.length < 10) r.errors.push(`Retención ${w.conceptName}: ${(e as Error).message}`);
      }
    }
  }
  // Retenciones quitadas (o de documentos anulados) cuyo asiento sigue vigente → reversión
  const open = await ctx.db.journalEntry.findMany({ where: { status: "posted", sourceType: "withholding" }, select: { id: true, sourceId: true } });
  if (open.length) {
    const ws = await ctx.db.withholding.findMany({ where: { id: { in: open.map((o) => o.sourceId!) } }, select: { id: true, sourceType: true, sourceId: true } });
    const voidDocs = new Set([
      ...(await ctx.db.bill.findMany({ where: { status: "void", id: { in: ws.filter((w) => w.sourceType === "bill").map((w) => w.sourceId) } }, select: { id: true } })).map((x) => x.id),
      ...(await ctx.db.invoice.findMany({ where: { status: "void", id: { in: ws.filter((w) => w.sourceType === "invoice").map((w) => w.sourceId) } }, select: { id: true } })).map((x) => x.id),
    ]);
    const alive = new Map(ws.map((w) => [w.id, w]));
    for (const o of open) {
      const w = alive.get(o.sourceId!);
      if (w && !voidDocs.has(w.sourceId)) continue;
      try {
        await reverseEntry(ctx, o.id, dayDate(localDay()), { setup, keepSource: !!w, auto: true });
        r.reversed++;
      } catch (e) {
        if (await alreadyReversed(ctx, o.id, e)) continue;
        if (r.errors.length < 10) r.errors.push((e as Error).message);
      }
    }
  }
  return posted;
}

/**
 * Contabiliza ventas del punto de venta: Dr caja/banco · Cr ingresos · Cr IVA.
 * Las devoluciones (total negativo) generan el asiento contrario. Los pagos se guardan netos de cambio.
 */
async function syncPosOrders(ctx: ExecContext, setup: AccountingSetup, limit: number, errors: string[]) {
  const done = await postedIds(ctx, "pos_order");
  const orders = await ctx.db.posOrder.findMany({ where: { id: { notIn: done }, status: { in: ["paid", "partial", "refunded"] }, total: { not: 0 } }, include: { payments: true }, orderBy: { createdAt: "asc" }, take: limit });
  let posted = 0;
  const side = (accountId: string, v: number, partnerName = "", description = ""): EntryLineInput =>
    v >= 0 ? { accountId, debit: v, partnerName, description } : { accountId, credit: -v, partnerName, description };
  for (const o of orders) {
    try {
      const lines: EntryLineInput[] = [];
      for (const p of o.payments) {
        if (n(p.amount) === 0) continue;
        lines.push(side(await journalAccountId(ctx, setup, p.journalId), n(p.amount), o.customerName, p.method));
      }
      // Lo cobrado manda: si difiere del total por centavos de redondeo, se ajusta la base (máx. 1 peso)
      const paid = round2(o.payments.reduce((s, p) => s + n(p.amount), 0));
      lines.push(side(setup.roles.sales.id, -(Math.abs(paid - n(o.total)) <= 1 ? round2(paid - n(o.tax)) : n(o.subtotal)), o.customerName));
      lines.push(side(setup.roles.taxOut.id, -n(o.tax), o.customerName));
      const refund = n(o.total) < 0;
      await postEntry(ctx, { date: postingDate(setup, o.createdAt), journalId: o.payments[0]?.journalId ?? null, reference: o.number, memo: `${refund ? "Devolución" : "Venta"} POS ${o.number}`, sourceType: "pos_order", sourceId: o.id, lines }, { setup });
      posted++;
    } catch (e) {
      if (isUniqueViolation(e)) continue;
      if (errors.length < 10) errors.push(`${o.number}: ${(e as Error).message}`);
    }
  }
  return posted;
}

/**
 * Entradas y salidas de efectivo del POS. Entrada: Dr caja · Cr banco/caja de origen.
 * Retiro: Dr banco/caja destino · Cr caja. Gasto: Dr cuenta de gasto · Cr caja.
 */
async function syncPosCashMoves(ctx: ExecContext, setup: AccountingSetup, limit: number, errors: string[]) {
  const done = await postedIds(ctx, "pos_cash_move");
  const moves = await ctx.db.posCashMove.findMany({ where: { id: { notIn: done } }, include: { session: { include: { register: true } } }, orderBy: { createdAt: "asc" }, take: limit });
  let posted = 0;
  for (const m of moves) {
    try {
      const amount = n(m.amount);
      const cashAcc = await journalAccountId(ctx, setup, m.session.register.cashJournalId);
      let other: string;
      if (m.kind === "EXPENSE") {
        const acc = await ctx.db.account.findFirst({ where: { code: m.accountCode ?? "5195" } }) ?? await ctx.db.account.findFirst({ where: { code: "5195" } });
        if (!acc) throw new Error(`No existe la cuenta de gasto ${m.accountCode ?? "5195"}`);
        other = acc.id;
      } else other = m.counterJournalId ? await journalAccountId(ctx, setup, m.counterJournalId) : setup.roles.bank.id;
      const lines: EntryLineInput[] = m.kind === "IN"
        ? [{ accountId: cashAcc, debit: amount, description: m.reason }, { accountId: other, credit: amount, description: m.reason }]
        : [{ accountId: other, debit: amount, description: m.reason }, { accountId: cashAcc, credit: amount, description: m.reason }];
      await postEntry(ctx, { date: postingDate(setup, m.createdAt), journalId: m.session.register.cashJournalId, reference: m.session.number, memo: `POS ${m.kind === "IN" ? "entrada" : m.kind === "OUT" ? "retiro" : "gasto"}: ${m.reason}`, sourceType: "pos_cash_move", sourceId: m.id, lines }, { setup });
      posted++;
    } catch (e) {
      if (isUniqueViolation(e)) continue;
      if (errors.length < 10) errors.push(`Movimiento de caja ${m.reason}: ${(e as Error).message}`);
    }
  }
  return posted + await syncPosCashDifferences(ctx, setup, limit, errors);
}

/** Cuentas del faltante (gasto) y sobrante (ingreso) de caja al cerrar un turno del POS. */
export const POS_CASH_DIFF_ACCOUNTS = { shortage: "5195", surplus: "4295" } as const;

/** Turnos cerrados con diferencia (contado ≠ esperado). SQL directo: se filtra la empresa a mano. */
async function cashDiffSessionIds(ctx: ExecContext) {
  const rows = await ctx.db.$queryRaw<{ id: string }[]>`SELECT "id" FROM "PosSession" WHERE "organizationId" = ${ctx.orgId} AND "status" = 'closed' AND "closingCash" IS NOT NULL AND "expectedCash" IS NOT NULL AND "closingCash" <> "expectedCash"`;
  return rows.map((r) => r.id);
}

/**
 * Faltante o sobrante del arqueo de cada turno: un asiento por turno (origen pos_cash_diff + id del turno).
 * Faltante: Dr 5195 gastos diversos · Cr caja. Sobrante: Dr caja · Cr 4295 ingresos diversos.
 */
async function syncPosCashDifferences(ctx: ExecContext, setup: AccountingSetup, limit: number, errors: string[]) {
  const done = await postedIds(ctx, "pos_cash_diff");
  const doneSet = new Set(done);
  const ids = (await cashDiffSessionIds(ctx)).filter((id) => !doneSet.has(id));
  if (!ids.length) return 0;
  const sessions = await ctx.db.posSession.findMany({ where: { id: { in: ids } }, include: { register: true }, orderBy: { closedAt: "asc" }, take: limit });
  if (!sessions.length) return 0;
  const accounts = await ctx.db.account.findMany({ where: { code: { in: Object.values(POS_CASH_DIFF_ACCOUNTS) } }, select: { id: true, code: true } });
  const byCode = new Map(accounts.map((a) => [a.code, a.id]));
  let posted = 0;
  for (const s of sessions) {
    try {
      const diff = round2(n(s.closingCash) - n(s.expectedCash));
      const shortage = diff < 0;
      const code = shortage ? POS_CASH_DIFF_ACCOUNTS.shortage : POS_CASH_DIFF_ACCOUNTS.surplus;
      const other = byCode.get(code);
      if (!other) throw new Error(`Falta la cuenta ${code} (${shortage ? "gastos diversos" : "ingresos diversos"}) en el plan de cuentas`);
      const cashAcc = await journalAccountId(ctx, setup, s.register.cashJournalId);
      const amount = Math.abs(diff);
      const description = `${shortage ? "Faltante" : "Sobrante"} de caja ${s.number}`;
      const lines: EntryLineInput[] = shortage
        ? [{ accountId: other, debit: amount, description }, { accountId: cashAcc, credit: amount, description }]
        : [{ accountId: cashAcc, debit: amount, description }, { accountId: other, credit: amount, description }];
      await postEntry(ctx, { date: postingDate(setup, s.closedAt ?? s.openedAt), journalId: s.register.cashJournalId, reference: s.number, memo: `POS ${description.toLowerCase()}`, sourceType: "pos_cash_diff", sourceId: s.id, lines }, { setup });
      posted++;
    } catch (e) {
      if (isUniqueViolation(e)) continue;
      if (errors.length < 10) errors.push(`Arqueo ${s.number}: ${(e as Error).message}`);
    }
  }
  return posted;
}

/** Cuántos documentos faltan por contabilizar. */
export async function pendingPostings(ctx: ExecContext) {
  // La consulta directa va sola (fuera del Promise.all): no se mezcla con otras en la misma conexión
  const diffIds = await cashDiffSessionIds(ctx);
  const [inv, bill, pay, exp, pos, wh, cm, cd] = await Promise.all([
    postedIds(ctx, "invoice"), postedIds(ctx, "bill"), postedIds(ctx, "payment"), postedIds(ctx, "fin_expense"), postedIds(ctx, "pos_order"), postedIds(ctx, "withholding"), postedIds(ctx, "pos_cash_move"), postedIds(ctx, "pos_cash_diff"),
  ]);
  const counts = await Promise.all([
    ctx.db.invoice.count({ where: { id: { notIn: inv }, status: { in: ["issued", "paid"] }, total: { gt: 0 } } }),
    ctx.db.bill.count({ where: { id: { notIn: bill }, status: { in: ["posted", "paid"] }, total: { gt: 0 } } }),
    ctx.db.payment.count({ where: { id: { notIn: pay }, amount: { gt: 0 } } }),
    ctx.db.finExpense.count({ where: { id: { notIn: exp }, amount: { gt: 0 } } }),
    ctx.db.posOrder.count({ where: { id: { notIn: pos }, status: { in: ["paid", "partial", "refunded"] }, total: { not: 0 } } }),
    ctx.db.posCashMove.count({ where: { id: { notIn: cm } } }),
    // Arqueos con faltante o sobrante sin asiento
    Promise.resolve(diffIds.filter((id) => !new Set(cd).has(id)).length),
    // Las retenciones de documentos anulados no se contabilizan (ver syncPostings): no cuentan como pendientes
    ctx.db.withholding.findMany({ where: { id: { notIn: wh }, amount: { gt: 0 } }, select: { sourceType: true, sourceId: true } }).then(async (rows) => {
      if (!rows.length) return 0;
      const ids = (t: string) => rows.filter((w) => w.sourceType === t).map((w) => w.sourceId);
      const live = new Set([
        ...(await ctx.db.bill.findMany({ where: { id: { in: ids("bill") }, status: { not: "void" } }, select: { id: true } })).map((x) => x.id),
        ...(await ctx.db.invoice.findMany({ where: { id: { in: ids("invoice") }, status: { not: "void" } }, select: { id: true } })).map((x) => x.id),
      ]);
      return rows.filter((w) => live.has(w.sourceId)).length;
    }),
  ]);
  return counts.reduce((a, b) => a + b, 0);
}

// ───────────────────────────── Saldos y reportes ─────────────────────────────

export type AccountBalance = { id: string; code: string; name: string; type: string; debit: number; credit: number; balance: number };

/** Débitos y créditos por cuenta en un rango de fechas (ambos extremos opcionales, inclusivos). */
export async function balances(ctx: ExecContext, range: { from?: Date; to?: Date } = {}) {
  const date: { gte?: Date; lte?: Date } = {};
  if (range.from) date.gte = range.from;
  if (range.to) date.lte = range.to;
  const rows = await ctx.db.journalEntryLine.groupBy({
    by: ["accountId"],
    where: { entry: { organizationId: ctx.orgId, ...(range.from || range.to ? { date } : {}) } },
    _sum: { debit: true, credit: true },
  });
  return new Map(rows.map((r) => [r.accountId, { debit: n(r._sum.debit), credit: n(r._sum.credit) }]));
}

const signed = (type: string, debit: number, credit: number) => round2(isDebitNature(type) ? debit - credit : credit - debit);

/** Balance de prueba: saldo inicial, movimientos del periodo y saldo final por cuenta. */
export async function trialBalance(ctx: ExecContext, from: Date, to: Date) {
  const [accounts, before, period] = await Promise.all([
    ctx.db.account.findMany({ orderBy: { code: "asc" } }),
    balances(ctx, { to: new Date(from.getTime() - DAY) }),
    balances(ctx, { from, to }),
  ]);
  const rows = accounts.map((a) => {
    const b = before.get(a.id) ?? { debit: 0, credit: 0 };
    const p = period.get(a.id) ?? { debit: 0, credit: 0 };
    const opening = signed(a.type, b.debit, b.credit);
    return { id: a.id, code: a.code, name: a.name, type: a.type, opening, debit: round2(p.debit), credit: round2(p.credit), closing: round2(opening + signed(a.type, p.debit, p.credit)) };
  }).filter((r) => r.opening !== 0 || r.debit !== 0 || r.credit !== 0);
  const totals = { debit: round2(rows.reduce((s, r) => s + r.debit, 0)), credit: round2(rows.reduce((s, r) => s + r.credit, 0)) };
  return { rows, totals };
}

/** Agrupa por los dos primeros dígitos del PUC (41 Operacionales, 51 Administración…). */
const PUC_GROUPS: Record<string, string> = {
  "11": "Disponible", "12": "Inversiones", "13": "Deudores", "14": "Inventarios", "15": "Propiedad, planta y equipo", "16": "Intangibles", "17": "Diferidos", "19": "Valorizaciones",
  "21": "Obligaciones financieras", "22": "Proveedores", "23": "Cuentas por pagar", "24": "Impuestos, gravámenes y tasas", "25": "Obligaciones laborales", "26": "Pasivos estimados y provisiones", "27": "Diferidos", "28": "Otros pasivos",
  "31": "Capital social", "32": "Superávit de capital", "33": "Reservas", "36": "Resultados del ejercicio", "37": "Resultados de ejercicios anteriores",
  "41": "Ingresos operacionales", "42": "Ingresos no operacionales",
  "51": "Gastos operacionales de administración", "52": "Gastos operacionales de ventas", "53": "Gastos no operacionales", "54": "Impuesto de renta",
  "61": "Costo de ventas", "62": "Compras", "71": "Costos de producción",
};
export const groupName = (code: string) => PUC_GROUPS[code.slice(0, 2)] ?? `Grupo ${code.slice(0, 2)}`;

type Group = { code: string; name: string; total: number; accounts: { id: string; code: string; name: string; amount: number }[] };
function groupAccounts(list: { id: string; code: string; name: string; amount: number }[]): Group[] {
  const map = new Map<string, Group>();
  for (const a of list) {
    if (a.amount === 0) continue;
    const g = a.code.slice(0, 2);
    const grp = map.get(g) ?? { code: g, name: groupName(a.code), total: 0, accounts: [] };
    grp.accounts.push(a);
    grp.total = round2(grp.total + a.amount);
    map.set(g, grp);
  }
  return [...map.values()].sort((a, b) => a.code.localeCompare(b.code));
}

/** Estado de resultados del periodo. Excluye el asiento de cierre (si no, todo daría cero). */
export async function incomeStatement(ctx: ExecContext, from: Date, to: Date) {
  const [accounts, rows] = await Promise.all([
    ctx.db.account.findMany({ where: { type: { in: ["INCOME", "EXPENSE"] } }, orderBy: { code: "asc" } }),
    ctx.db.journalEntryLine.groupBy({
      by: ["accountId"],
      where: { entry: { organizationId: ctx.orgId, date: { gte: from, lte: to }, sourceType: { not: "closing" } } },
      _sum: { debit: true, credit: true },
    }),
  ]);
  const sums = new Map(rows.map((r) => [r.accountId, { debit: n(r._sum.debit), credit: n(r._sum.credit) }]));
  const pick = (type: string) => accounts.filter((a) => a.type === type).map((a) => {
    const s = sums.get(a.id) ?? { debit: 0, credit: 0 };
    return { id: a.id, code: a.code, name: a.name, amount: signed(a.type, s.debit, s.credit) };
  });
  const income = groupAccounts(pick("INCOME"));
  const allExpense = groupAccounts(pick("EXPENSE"));
  const costs = allExpense.filter((g) => g.code.startsWith("6") || g.code.startsWith("7"));
  const expenses = allExpense.filter((g) => !(g.code.startsWith("6") || g.code.startsWith("7")));
  const totalIncome = round2(income.reduce((s, g) => s + g.total, 0));
  const totalCosts = round2(costs.reduce((s, g) => s + g.total, 0));
  const totalExpenses = round2(expenses.reduce((s, g) => s + g.total, 0));
  return { income, costs, expenses, totalIncome, totalCosts, totalExpenses, grossProfit: round2(totalIncome - totalCosts), netResult: round2(totalIncome - totalCosts - totalExpenses) };
}

/** Balance general a una fecha. El resultado no cerrado se muestra como "Resultado del periodo". */
export async function balanceSheet(ctx: ExecContext, at: Date) {
  const [accounts, sums] = await Promise.all([ctx.db.account.findMany({ orderBy: { code: "asc" } }), balances(ctx, { to: at })]);
  const of = (type: string) => accounts.filter((a) => a.type === type).map((a) => {
    const s = sums.get(a.id) ?? { debit: 0, credit: 0 };
    return { id: a.id, code: a.code, name: a.name, amount: signed(a.type, s.debit, s.credit) };
  });
  const assets = groupAccounts(of("ASSET"));
  const liabilities = groupAccounts(of("LIABILITY"));
  const equity = groupAccounts(of("EQUITY"));
  const unclosed = round2(of("INCOME").reduce((s, a) => s + a.amount, 0) - of("EXPENSE").reduce((s, a) => s + a.amount, 0));
  const totalAssets = round2(assets.reduce((s, g) => s + g.total, 0));
  const totalLiabilities = round2(liabilities.reduce((s, g) => s + g.total, 0));
  const totalEquity = round2(equity.reduce((s, g) => s + g.total, 0) + unclosed);
  return { assets, liabilities, equity, unclosed, totalAssets, totalLiabilities, totalEquity, balanced: Math.abs(totalAssets - totalLiabilities - totalEquity) < 0.01 };
}

/** Libro mayor de una cuenta con saldo acumulado. */
export async function ledger(ctx: ExecContext, accountId: string, from: Date, to: Date, take = 500) {
  const account = await ctx.db.account.findUniqueOrThrow({ where: { id: accountId } });
  const before = (await balances(ctx, { to: new Date(from.getTime() - DAY) })).get(accountId) ?? { debit: 0, credit: 0 };
  const opening = signed(account.type, before.debit, before.credit);
  const lines = await ctx.db.journalEntryLine.findMany({
    where: { accountId, entry: { organizationId: ctx.orgId, date: { gte: from, lte: to } } },
    include: { entry: { select: { id: true, number: true, date: true, memo: true, reference: true } } },
    orderBy: [{ entry: { date: "asc" } }, { entry: { number: "asc" } }],
    take,
  });
  let running = opening;
  const rows = lines.map((l) => {
    running = round2(running + signed(account.type, n(l.debit), n(l.credit)));
    return { id: l.id, entry: l.entry, partnerName: l.partnerName, description: l.description, debit: n(l.debit), credit: n(l.credit), balance: running };
  });
  return { account, opening, rows, closing: running, truncated: lines.length === take };
}

/** IVA del periodo: generado (ventas) − descontable (compras) = a pagar. */
export async function vatReport(ctx: ExecContext, from: Date, to: Date) {
  const setup = await loadSetup(ctx);
  const sums = await balances(ctx, { from, to });
  const out = sums.get(setup.roles.taxOut.id) ?? { debit: 0, credit: 0 };
  const inn = sums.get(setup.roles.taxIn.id) ?? { debit: 0, credit: 0 };
  const generated = round2(out.credit - out.debit);
  const deductible = round2(inn.debit - inn.credit);
  return { generated, deductible, payable: round2(generated - deductible) };
}

/** Bimestres de IVA del año (Colombia: ene-feb, mar-abr…). */
export function vatPeriods(year: number) {
  return Array.from({ length: 6 }, (_, i) => {
    const m1 = i * 2 + 1;
    const from = dayDate(`${year}-${String(m1).padStart(2, "0")}-01`);
    const to = new Date(Date.UTC(year, m1 + 1, 0));
    const names = ["Ene–Feb", "Mar–Abr", "May–Jun", "Jul–Ago", "Sep–Oct", "Nov–Dic"];
    return { label: names[i], from, to };
  });
}

// ───────────────────────────── Cierre ─────────────────────────────

export async function setLockDate(ctx: ExecContext, ymd: string | null) {
  if (ymd !== null && !isYmd(ymd)) throw new ValidationError({ lockDate: "Fecha inválida" });
  await ctx.db.accountingConfig.upsert({
    where: { organizationId: ctx.orgId },
    create: { organizationId: ctx.orgId, lockDate: ymd ? dayDate(ymd) : null },
    update: { lockDate: ymd ? dayDate(ymd) : null },
  });
}

/** Cierre anual: salda ingresos y gastos contra la utilidad (o pérdida) del ejercicio y bloquea el año. */
export async function closeYear(ctx: ExecContext, year: number) {
  if (!Number.isInteger(year) || year < 2000 || year > 2100) throw new ValidationError({ year: "Año inválido" });
  const setup = await loadSetup(ctx);
  const end = dayDate(`${year}-12-31`);
  if (end.getTime() >= dayDate(localDay()).getTime()) throw new ValidationError({ year: "Solo se cierran años terminados" });
  const exists = await ctx.db.journalEntry.findFirst({ where: { sourceType: "closing", sourceId: String(year) } });
  if (exists) throw new ValidationError({ year: `El año ${year} ya está cerrado (asiento ${exists.number})` });
  if (setup.lockDate && setup.lockDate.getTime() >= end.getTime()) {
    throw new ValidationError({ year: `El periodo está bloqueado hasta el ${setup.lockDate.toISOString().slice(0, 10)}. Quita el bloqueo (o llévalo a una fecha anterior al 31 de diciembre de ${year}) para registrar el cierre.` });
  }

  const accounts = await ctx.db.account.findMany({ where: { type: { in: ["INCOME", "EXPENSE"] } } });
  const sums = await balances(ctx, { from: dayDate(`${year}-01-01`), to: end });
  const lines: EntryLineInput[] = [];
  let result = 0;
  for (const a of accounts) {
    const s = sums.get(a.id);
    if (!s) continue;
    const net = round2(s.debit - s.credit); // saldo débito neto
    if (net === 0) continue;
    // Se lleva la cuenta a cero con el movimiento contrario
    lines.push(net > 0 ? { accountId: a.id, credit: net, description: "Cierre" } : { accountId: a.id, debit: -net, description: "Cierre" });
    result = round2(result - net); // utilidad = créditos − débitos
  }
  if (!lines.length) throw new ValidationError({ year: `No hay movimientos de ingresos o gastos en ${year}` });
  if (result > 0) lines.push({ accountId: setup.roles.profit.id, credit: result, description: `Utilidad ${year}` });
  else if (result < 0) lines.push({ accountId: setup.roles.loss.id, debit: -result, description: `Pérdida ${year}` });

  const entry = await postEntry(ctx, { date: end, reference: `Cierre ${year}`, memo: `Cierre del ejercicio ${year}`, sourceType: "closing", sourceId: String(year), lines }, { setup })
    .catch((e) => { throw isUniqueViolation(e) ? new ValidationError({ year: `El año ${year} ya está cerrado` }) : e; });
  await setLockDate(ctx, `${year}-12-31`);
  await emitEvent(ctx, "FiscalYearClosed", "journal_entry", entry.id, { year, result });
  return { entry, result };
}

// ───────────────────────────── Extractos y conciliación ─────────────────────────────

/** Convierte "1.234.567,89", "$ -1,234.50", "(2.000)" o "1500" a número. */
export function parseAmount(raw: string): number {
  let s = raw.trim().replace(/[$\s]/g, "").replace(/COP/i, "");
  let neg = false;
  if (/^\(.*\)$/.test(s)) { neg = true; s = s.slice(1, -1); }
  if (s.startsWith("-")) { neg = true; s = s.slice(1); }
  if (s.endsWith("-")) { neg = true; s = s.slice(0, -1); }
  const lastComma = s.lastIndexOf(","), lastDot = s.lastIndexOf(".");
  if (lastComma >= 0 && lastDot >= 0) {
    const dec = lastComma > lastDot ? "," : ".";
    s = dec === "," ? s.replace(/\./g, "").replace(",", ".") : s.replace(/,/g, "");
  } else if (lastComma >= 0) {
    // Una sola coma con 1-2 decimales → decimal; si no, separador de miles
    s = /,\d{1,2}$/.test(s) && s.split(",").length === 2 ? s.replace(",", ".") : s.replace(/,/g, "");
  } else if (lastDot >= 0) {
    // Puntos como miles (1.234.567) o un punto con 3 dígitos (1.500) → miles en Colombia
    if (s.split(".").length > 2 || /\.\d{3}$/.test(s)) s = s.replace(/\./g, "");
  }
  const v = Number(s);
  if (!Number.isFinite(v) || s === "") throw new ValidationError({ amount: `Valor inválido: ${raw}` });
  return round2(neg ? -v : v);
}

/** Convierte "2026-11-30", "30/11/2026" o "30-11-2026" a YYYY-MM-DD. */
export function parseDay(raw: string): string {
  const s = raw.trim();
  let m = s.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})$/);
  let ymd: string | null = null;
  if (m) ymd = `${m[1]}-${m[2].padStart(2, "0")}-${m[3].padStart(2, "0")}`;
  m = s.match(/^(\d{1,2})[-/](\d{1,2})[-/](\d{4})$/);
  if (m) ymd = `${m[3]}-${m[2].padStart(2, "0")}-${m[1].padStart(2, "0")}`;
  if (!ymd || !isYmd(ymd) || localDay(dayDate(ymd)) === "Invalid Date") throw new ValidationError({ date: `Fecha inválida: ${raw}` });
  const [y, mo, d] = ymd.split("-").map(Number);
  const dt = new Date(Date.UTC(y, mo - 1, d));
  if (dt.getUTCMonth() !== mo - 1) throw new ValidationError({ date: `Fecha inválida: ${raw}` });
  return ymd;
}

/**
 * Lee un extracto pegado desde Excel o CSV. Columnas: fecha; descripción; valor  (o fecha; descripción;
 * débito; crédito). Acepta separador ; , o tabulador y omite encabezados.
 */
export function parseStatement(text: string) {
  const rows: { date: string; description: string; reference: string; amount: number }[] = [];
  const errors: string[] = [];
  // Solo espacios: un tabulador final es una celda vacía (p. ej. crédito vacío al pegar desde Excel)
  const lines = text.split(/\r?\n/).map((l) => l.replace(/^ +| +$/g, "")).filter((l) => l.trim());
  // Encabezado con débito/crédito (o cargo/abono, retiro/depósito): todas las filas traen la salida y la entrada en columnas separadas
  const twoColumns = lines.length > 0 && !/\d{1,2}[-/]\d{1,2}[-/]\d{2,4}/.test(lines[0]) && /d[eé]bito|cr[eé]dito|cargo|abono|retiro|dep[oó]sito/i.test(lines[0]);
  lines.forEach((line, i) => {
    const sep = line.includes("\t") ? "\t" : line.includes(";") ? ";" : ",";
    const cols = line.split(sep).map((c) => c.trim().replace(/^"|"$/g, ""));
    if (cols.length < 3) { errors.push(`Línea ${i + 1}: se esperaban al menos 3 columnas`); return; }
    try {
      const date = parseDay(cols[0]);
      let amount: number;
      if (twoColumns || (cols.length >= 4 && cols[3] !== "" && /\d/.test(cols[3]))) {
        // fecha; descripción; débito (sale); crédito (entra)
        const out = cols[2] ? Math.abs(parseAmount(cols[2])) : 0;
        const inn = cols[3] ? Math.abs(parseAmount(cols[3])) : 0; // la celda de crédito puede faltar
        amount = round2(inn - out);
      } else amount = parseAmount(cols[2]);
      if (amount === 0) throw new Error("valor en cero");
      rows.push({ date, description: cols[1] || "Movimiento", reference: cols[4] ?? "", amount });
    } catch (e) {
      if (i === 0) return; // encabezado
      errors.push(`Línea ${i + 1}: ${(e as Error).message}`);
    }
  });
  return { rows, errors };
}

async function bankJournal(ctx: ExecContext, journalId: string) {
  const j = await ctx.db.journal.findUnique({ where: { id: journalId } });
  if (!j || !["BANK", "CASH"].includes(j.type)) throw new ValidationError({ journalId: "Selecciona un diario de banco o caja" });
  return j;
}

export async function addStatementLines(ctx: ExecContext, journalId: string, rows: { date: string; description: string; reference?: string; amount: number }[], opts: { dedupe?: boolean } = {}) {
  await bankJournal(ctx, journalId);
  if (!rows.length) throw new ValidationError({ text: "No hay movimientos para importar" });
  if (rows.length > 2000) throw new ValidationError({ text: "Máximo 2.000 movimientos por importación" });
  // Volver a pegar el mismo extracto no duplica movimientos: se omite lo que ya está (misma fecha, valor,
  // descripción y referencia). Dos movimientos idénticos en un mismo extracto sí se respetan.
  const key = (date: string, amount: number, description: string, reference: string) => `${date}|${round2(amount)}|${description.slice(0, 300)}|${reference.slice(0, 120)}`;
  const dates = [...new Set(rows.map((r) => r.date))].map(dayDate);
  const existing = await ctx.db.bankStatementLine.findMany({ where: { journalId, date: { in: dates } }, select: { date: true, amount: true, description: true, reference: true } });
  const have = new Map<string, number>();
  for (const x of existing) { const k = key(x.date.toISOString().slice(0, 10), n(x.amount), x.description, x.reference); have.set(k, (have.get(k) ?? 0) + 1); }
  const fresh = rows.filter((r) => {
    const k = key(r.date, r.amount, r.description, r.reference ?? "");
    const left = have.get(k) ?? 0;
    if (left > 0 && opts.dedupe !== false) { have.set(k, left - 1); return false; }
    return true;
  });
  if (!fresh.length) return 0;
  const res = await ctx.db.bankStatementLine.createMany({
    data: fresh.map((r) => ({ organizationId: ctx.orgId, journalId, date: dayDate(r.date), description: r.description.slice(0, 300), reference: (r.reference ?? "").slice(0, 120), amount: r.amount, createdById: ctx.actorId })),
  });
  return res.count;
}

/** Pagos candidatos para conciliar un movimiento: mismo diario, mismo valor y sentido, fecha cercana. */
export async function suggestMatches(ctx: ExecContext, lineId: string) {
  const line = await ctx.db.bankStatementLine.findUniqueOrThrow({ where: { id: lineId } });
  const amount = Math.abs(n(line.amount));
  const window = 20 * DAY;
  const taken = (await ctx.db.bankStatementLine.findMany({ where: { paymentId: { not: null } }, select: { paymentId: true } })).map((l) => l.paymentId!);
  const candidates = await ctx.db.payment.findMany({
    where: {
      id: { notIn: taken }, journalId: line.journalId, direction: n(line.amount) > 0 ? "INBOUND" : "OUTBOUND",
      amount: { gte: amount - 0.5, lte: amount + 0.5 },
      date: { gte: new Date(line.date.getTime() - window), lte: new Date(line.date.getTime() + window) },
    },
    take: 10,
  });
  return candidates.sort((a, b) => Math.abs(a.date.getTime() - line.date.getTime()) - Math.abs(b.date.getTime() - line.date.getTime()));
}

/** Pagos del diario aún sin conciliar (para elegir a mano cuando no hay sugerencia exacta). */
export async function openPayments(ctx: ExecContext, journalId: string) {
  const taken = (await ctx.db.bankStatementLine.findMany({ where: { paymentId: { not: null } }, select: { paymentId: true } })).map((l) => l.paymentId!);
  // Los pagos reversados quedan en 0: no hay nada que conciliar
  return ctx.db.payment.findMany({ where: { journalId, id: { notIn: taken }, amount: { not: 0 } }, orderBy: { date: "desc" }, take: 200 });
}

export async function reconcileWithPayment(ctx: ExecContext, lineId: string, paymentId: string) {
  const line = await ctx.db.bankStatementLine.findUniqueOrThrow({ where: { id: lineId } });
  if (line.status === "reconciled") throw new ValidationError({ lineId: "El movimiento ya está conciliado" });
  const p = await ctx.db.payment.findUniqueOrThrow({ where: { id: paymentId } });
  if (p.journalId !== line.journalId) throw new ValidationError({ paymentId: "El pago es de otro diario" });
  const sign = n(line.amount) > 0 ? "INBOUND" : "OUTBOUND";
  if (p.direction !== sign) throw new ValidationError({ paymentId: n(line.amount) > 0 ? "Un ingreso del banco se concilia con un cobro" : "Una salida del banco se concilia con un pago a proveedor" });
  if (Math.abs(n(p.amount) - Math.abs(n(line.amount))) > 0.5) throw new ValidationError({ paymentId: "El valor del pago no coincide con el del extracto" });
  const used = await ctx.db.bankStatementLine.findFirst({ where: { paymentId } });
  if (used) throw new ValidationError({ paymentId: "Ese pago ya está conciliado con otro movimiento" });
  const claimed = await ctx.db.bankStatementLine.updateMany({ where: { id: lineId, status: "unreconciled" }, data: { status: "reconciled", paymentId, reconciledAt: new Date() } });
  if (claimed.count !== 1) throw new ValidationError({ lineId: "Otra persona concilió este movimiento. Recarga." });
}

/** Movimiento sin documento (comisión, interés, 4×1000…): se contabiliza contra la cuenta elegida. */
export async function reconcileWithAccount(ctx: ExecContext, lineId: string, accountId: string, memo?: string) {
  const line = await ctx.db.bankStatementLine.findUniqueOrThrow({ where: { id: lineId } });
  if (line.status === "reconciled") throw new ValidationError({ lineId: "El movimiento ya está conciliado" });
  const setup = await loadSetup(ctx);
  const bankAcc = await journalAccountId(ctx, setup, line.journalId);
  if (bankAcc === accountId) throw new ValidationError({ accountId: "Elige una cuenta distinta a la del banco" });
  await assertMovementAccounts(ctx, [accountId]);
  const amount = Math.abs(n(line.amount));
  const inflow = n(line.amount) > 0;
  return ctx.db.$transaction(async (tx) => {
    const entry = await postEntry(ctx, {
      date: line.date, journalId: line.journalId, reference: line.reference || line.description, memo: memo || line.description,
      sourceType: "bank_line", sourceId: line.id,
      lines: inflow
        ? [{ accountId: bankAcc, debit: amount, description: line.description }, { accountId, credit: amount, description: line.description }]
        : [{ accountId, debit: amount, description: line.description }, { accountId: bankAcc, credit: amount, description: line.description }],
    }, { db: asDb(tx), setup });
    const claimed = await tx.bankStatementLine.updateMany({ where: { id: lineId, status: "unreconciled" }, data: { status: "reconciled", entryId: entry.id, reconciledAt: new Date() } });
    if (claimed.count !== 1) throw new ValidationError({ lineId: "Otra persona concilió este movimiento. Recarga." });
    return entry;
  });
}

export async function unreconcile(ctx: ExecContext, lineId: string) {
  const line = await ctx.db.bankStatementLine.findUniqueOrThrow({ where: { id: lineId } });
  if (line.status !== "reconciled") throw new ValidationError({ lineId: "El movimiento no está conciliado" });
  if (line.entryId) await reverseEntry(ctx, line.entryId, undefined, { auto: true });
  await ctx.db.bankStatementLine.update({ where: { id: lineId }, data: { status: "unreconciled", paymentId: null, entryId: null, reconciledAt: null } });
}

export async function deleteStatementLine(ctx: ExecContext, lineId: string) {
  const line = await ctx.db.bankStatementLine.findUniqueOrThrow({ where: { id: lineId } });
  if (line.status === "reconciled") throw new ValidationError({ lineId: "Primero deshaz la conciliación" });
  await ctx.db.bankStatementLine.delete({ where: { id: lineId } });
}

/**
 * Cuadre de un banco o caja: saldo en libros (cuenta contable del diario) contra la suma del extracto,
 * lo pendiente por conciliar y la diferencia que queda sin explicar.
 */
export async function reconcileSummary(ctx: ExecContext, journalId: string) {
  await bankJournal(ctx, journalId);
  const setup = await loadSetup(ctx);
  const accountId = await journalAccountId(ctx, setup, journalId);
  const [book, stmt] = await Promise.all([
    ctx.db.journalEntryLine.aggregate({ where: { accountId, entry: { organizationId: ctx.orgId } }, _sum: { debit: true, credit: true } }),
    ctx.db.bankStatementLine.groupBy({ by: ["status"], where: { journalId }, _sum: { amount: true }, _count: true }),
  ]);
  const bookBalance = round2(n(book._sum.debit) - n(book._sum.credit));
  const statement = round2(stmt.reduce((s, x) => s + n(x._sum.amount), 0));
  const open = stmt.find((x) => x.status === "unreconciled");
  // Pagos del diario aún sin casar con el extracto (están en libros pero el banco no los muestra todavía)
  const taken = (await ctx.db.bankStatementLine.findMany({ where: { paymentId: { not: null } }, select: { paymentId: true } })).map((l) => l.paymentId!);
  const openPay = await ctx.db.payment.groupBy({ by: ["direction"], where: { journalId, id: { notIn: taken } }, _sum: { amount: true }, _count: true });
  const inTransit = round2(openPay.reduce((s, p) => s + (p.direction === "INBOUND" ? 1 : -1) * n(p._sum.amount), 0));
  return {
    bookBalance, statement, difference: round2(statement - bookBalance),
    unreconciled: { count: open?._count ?? 0, amount: round2(n(open?._sum.amount)) },
    paymentsNotInStatement: { count: openPay.reduce((s, p) => s + p._count, 0), amount: inTransit },
  };
}

/** Conciliación automática: casa cada movimiento con su único pago candidato exacto. */
export async function autoReconcile(ctx: ExecContext, journalId: string) {
  const lines = await ctx.db.bankStatementLine.findMany({ where: { journalId, status: "unreconciled" }, orderBy: { date: "asc" }, take: 500 });
  let matched = 0;
  for (const l of lines) {
    const c = await suggestMatches(ctx, l.id);
    const exact = c.filter((p) => Math.abs(n(p.amount) - Math.abs(n(l.amount))) < 0.01);
    if (exact.length !== 1) continue;
    try {
      await reconcileWithPayment(ctx, l.id, exact[0].id);
      matched++;
    } catch { /* otro movimiento ya lo tomó */ }
  }
  return matched;
}

// ───────────────────────────── Tablero ─────────────────────────────

export async function dashboard(ctx: ExecContext) {
  const today = dayDate(localDay());
  const [journals, recv, recvOver, pay, payOver, stmt, payByJournal, entries] = await Promise.all([
    ctx.db.journal.findMany({ where: { active: true }, orderBy: { code: "asc" } }),
    ctx.db.invoice.aggregate({ where: { status: "issued", type: { in: ["OUT_INVOICE", "OUT_DEBIT"] } }, _sum: { balance: true }, _count: true }),
    ctx.db.invoice.aggregate({ where: { status: "issued", type: { in: ["OUT_INVOICE", "OUT_DEBIT"] }, dueDate: { lt: today } }, _sum: { balance: true }, _count: true }),
    ctx.db.bill.aggregate({ where: { status: "posted" }, _sum: { balance: true }, _count: true }),
    ctx.db.bill.aggregate({ where: { status: "posted", dueDate: { lt: today } }, _sum: { balance: true }, _count: true }),
    ctx.db.bankStatementLine.groupBy({ by: ["journalId", "status"], _sum: { amount: true }, _count: true }),
    ctx.db.journalEntryLine.groupBy({ by: ["accountId"], where: { entry: { organizationId: ctx.orgId } }, _sum: { debit: true, credit: true } }),
    ctx.db.journalEntry.count(),
  ]);
  const setup = await loadSetup(ctx);
  const byAcc = new Map(payByJournal.map((r) => [r.accountId, round2(n(r._sum.debit) - n(r._sum.credit))]));
  const banks = [];
  for (const j of journals.filter((x) => x.type === "BANK" || x.type === "CASH")) {
    const accId = await journalAccountId(ctx, setup, j.id);
    const acc = await ctx.db.account.findUnique({ where: { id: accId }, select: { code: true, name: true } });
    const s = stmt.filter((x) => x.journalId === j.id);
    banks.push({
      id: j.id, code: j.code, name: j.name, type: j.type, account: acc ? `${acc.code} ${acc.name}` : "",
      book: byAcc.get(accId) ?? 0,
      statement: round2(s.reduce((a, x) => a + n(x._sum.amount), 0)),
      toReconcile: s.find((x) => x.status === "unreconciled")?._count ?? 0,
    });
  }
  return {
    receivable: { total: n(recv._sum.balance), count: recv._count, overdue: n(recvOver._sum.balance), overdueCount: recvOver._count },
    payable: { total: n(pay._sum.balance), count: pay._count, overdue: n(payOver._sum.balance), overdueCount: payOver._count },
    banks, entries, lockDate: setup.lockDate,
  };
}
