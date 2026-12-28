import { parseDateKey } from "@/lib/core/parse";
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
  ["4245", "Utilidad en venta de propiedades, planta y equipo", "INCOME"],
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
  ["5405", "Impuesto de renta y complementarios", "EXPENSE"],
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

/** Categoría de gasto de Finanzas → cuenta de gasto. Impuestos va al grupo 54 (impuesto de renta y complementarios). */
const EXPENSE_ACCOUNT: Record<string, string> = {
  payroll: "5105", contractors: "5135", training: "5105", purchases: "6205", fleet: "5145", rent: "5120",
  utilities: "5135", internet: "5135", software: "5195", equipment: "5195", maintenance: "5145", supplies: "5195",
  marketing: "523560", travel: "5155", professional: "5110", taxes: "5405", banking: "5305", insurance: "5130", other: "5195",
};

/**
 * Tipo de otro ingreso de Finanzas → cuentas candidatas (la primera que exista y esté activa). Aportes de socios
 * y préstamos no son ingreso: van a patrimonio (3105) y a obligaciones financieras (2105).
 */
export const INCOME_ACCOUNTS: Record<string, string[]> = {
  other: ["4250", "4295"],
  interest: ["421005", "4210"],
  asset_sale: ["4245", "4295"],
  contribution: ["3105"],
  loan: ["2105"],
};

const n = (v: unknown) => Number(v ?? 0);
export const round2 = (v: number) => Math.round(v * 100) / 100;
const DAY = 86_400_000;
const TZ = "America/Bogota";
/** Día calendario local (Colombia) en formato YYYY-MM-DD. */
export const localDay = (d: Date = new Date()) => d.toLocaleDateString("en-CA", { timeZone: TZ });
/** Columna @db.Date a partir de YYYY-MM-DD (medianoche UTC). */
export const dayDate = (ymd: string) => new Date(`${ymd}T00:00:00.000Z`);
const isYmd = (v: unknown): v is string => typeof v === "string" && parseDateKey(v) === v;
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
    // Impuesto de renta: si el plan ya tiene otra cuenta del grupo 54 (p. ej. 540505), se usa esa y no se crea la 5405
    const has54 = [...have].some((c) => c.startsWith("54"));
    const extra = [...new Set([...missing, ...Object.values(EXPENSE_ACCOUNT), ...Object.values(INCOME_ACCOUNTS).flat()])]
      .filter((c) => !have.has(c) && !(c === "5405" && has54));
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

/** Configuración contable. `db`: el cliente de una transacción en curso (no se pide otra conexión). */
export async function loadSetup(ctx: ExecContext, db: Db = ctx.db): Promise<AccountingSetup> {
  const cfg = await db.accountingConfig.findUnique({ where: { organizationId: ctx.orgId } });
  const accounts = await db.account.findMany({ select: { id: true, code: true, name: true, active: true } });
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
async function journalAccountId(ctx: ExecContext, setup: AccountingSetup, journalId: string, db: Db = ctx.db) {
  const code = setup.journalAccounts[journalId];
  if (code) {
    const acc = await db.account.findUnique({ where: { organizationId_code: { organizationId: ctx.orgId, code } }, select: { id: true } });
    if (acc) return acc.id;
  }
  const j = await db.journal.findUnique({ where: { id: journalId }, select: { type: true } });
  return j?.type === "CASH" ? setup.roles.cash.id : setup.roles.bank.id;
}

/** Cuenta contable de cada diario de la empresa (bancos y cajas con su cuenta; los demás con la de bancos). */
async function journalAccountMap(ctx: ExecContext, setup: AccountingSetup, db: Db = ctx.db) {
  const [journals, accounts] = [
    await db.journal.findMany({ select: { id: true, type: true } }),
    await db.account.findMany({ where: { code: { in: Object.values(setup.journalAccounts) } }, select: { id: true, code: true } }),
  ];
  const byCode = new Map(accounts.map((a) => [a.code, a.id]));
  const map = new Map<string, string>();
  for (const j of journals) {
    const mapped = setup.journalAccounts[j.id] ? byCode.get(setup.journalAccounts[j.id]) : undefined;
    map.set(j.id, mapped ?? (j.type === "CASH" ? setup.roles.cash.id : setup.roles.bank.id));
  }
  return map;
}

/** Diarios activos en orden estable (código, luego id): el "banco por defecto" es siempre el mismo. */
async function orderedJournals(db: Db) {
  return db.journal.findMany({ where: { active: true }, select: { id: true, type: true, code: true }, orderBy: [{ code: "asc" }, { id: "asc" }] });
}

/** NIT / documento sin puntos, espacios ni dígito de verificación ("900.123.456-7" → "900123456"). */
export function nitDigits(raw: string | null | undefined) {
  const clean = String(raw ?? "").replace(/[.,\s]/g, "");
  const m = clean.match(/^(\d+)-\d$/);
  return (m ? m[1] : clean.replace(/[^0-9A-Za-z]/g, "")).slice(0, 30);
}

/** NIT de un cliente o proveedor: el del RUT registrado (perfil fiscal) o, si no hay, el de su ficha. */
async function partnerNit(ctx: ExecContext, db: Db, partnerType: "customer" | "supplier", partnerId: string | null | undefined, taxId?: string | null) {
  if (!partnerId) return nitDigits(taxId);
  const p = await db.fiscalProfile.findUnique({
    where: { organizationId_partnerType_partnerId: { organizationId: ctx.orgId, partnerType, partnerId } }, select: { idNumber: true },
  });
  return nitDigits(p?.idNumber || taxId);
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

export type EntryLineInput = { accountId: string; debit?: number; credit?: number; partnerName?: string; partnerNit?: string; description?: string };
export type EntryInput = {
  date: Date; journalId?: string | null; reference?: string; memo?: string;
  sourceType?: string; sourceId?: string | null; lines: EntryLineInput[];
};

/** Error con el código de llave única de Prisma: el documento ya tiene asiento (los llamadores lo tratan igual). */
class DuplicateSourceError extends Error {
  code = "P2002";
  constructor(sourceType: string) { super(`Este documento ya tiene asiento (${sourceType})`); }
}

/**
 * Valida (cuadre, cuentas, periodo bloqueado) y registra un asiento. El consecutivo se toma en la misma
 * transacción que el asiento: si el registro falla (p. ej. el documento ya tenía asiento) el número no se gasta.
 * `db`: el cliente de una transacción en curso; sin él se abre una propia.
 */
export async function postEntry(ctx: ExecContext, d: EntryInput, opts: { db?: Db; setup?: AccountingSetup; allowInactive?: boolean } = {}) {
  const setup = opts.setup ?? (await loadSetup(ctx, opts.db));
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
  const sourceType = d.sourceType ?? "manual";
  const sourceId = d.sourceId ?? null;

  const write = async (db: Db) => {
    // Una reversión deshace lo registrado aunque la cuenta se haya desactivado después
    const accounts = await db.account.findMany({ where: { id: { in: ids }, ...(opts.allowInactive ? {} : { active: true }) }, select: { id: true } });
    if (accounts.length !== ids.length) throw new ValidationError({ lines: "Hay cuentas que no existen o están inactivas" });
    // El documento ya contabilizado se detecta antes de tomar consecutivo (la llave única sigue siendo la garantía)
    if (sourceId && (await db.journalEntry.findFirst({ where: { sourceType, sourceId }, select: { id: true } }))) throw new DuplicateSourceError(sourceType);
    return db.journalEntry.create({
      data: {
        organizationId: ctx.orgId, number: await nextNumber(db, ctx.orgId, "AS", 6), date: d.date, journalId: d.journalId ?? null,
        reference: d.reference ?? "", memo: d.memo ?? "", sourceType, sourceId,
        total: debit, createdById: ctx.actorId,
        lines: {
          create: lines.map((l) => ({
            accountId: l.accountId, debit: l.debit, credit: l.credit, partnerName: (l.partnerName ?? "").slice(0, 200),
            partnerNit: nitDigits(l.partnerNit), description: l.description ?? "",
          })),
        },
      },
    });
  };
  return opts.db ? write(opts.db) : ctx.db.$transaction((t) => write(asDb(t)));
}

/**
 * Orígenes cuya llave se libera al reversar, porque volver a registrarlos es lo esperado: la conciliación bancaria
 * (deshacer y conciliar de nuevo) y el cierre del año (reabrir y volver a cerrar). Para los documentos de otros
 * módulos (facturas, pagos, gastos, punto de venta…) la llave se conserva: si se liberara, la siguiente
 * sincronización volvería a contabilizar el documento y la reversión no serviría de nada.
 */
const REPOSTABLE_SOURCES = new Set(["bank_line", "closing"]);
/** ¿El asiento viene de un documento de otro módulo (que se anula allá, no aquí)? */
export const isSyncedSource = (sourceType: string) => !["manual", "reversal", "closing", "bank_line"].includes(sourceType) && !sourceType.includes(":");

/**
 * Reversa un asiento con otro asiento espejo (no se borra nada: rastro de auditoría).
 * `db`: cliente de una transacción en curso (la reversión queda dentro de ella). `memo`: motivo que se agrega.
 */
export async function reverseEntry(
  ctx: ExecContext, entryId: string, date?: Date,
  opts: { setup?: AccountingSetup; keepSource?: boolean; auto?: boolean; db?: Db; memo?: string } = {},
) {
  const setup = opts.setup ?? (await loadSetup(ctx, opts.db));
  const e = await (opts.db ?? ctx.db).journalEntry.findUniqueOrThrow({ where: { id: entryId }, include: { lines: true } });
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
  const keepSource = opts.keepSource ?? !REPOSTABLE_SOURCES.has(e.sourceType);
  const run = async (tx: Db) => {
    const rev = await postEntry(ctx, {
      date: when, journalId: e.journalId, reference: e.number,
      memo: `Reversión de ${e.number}${e.memo ? ` · ${e.memo}` : ""}${opts.memo ? ` · ${opts.memo}` : ""}`.slice(0, 500),
      sourceType: "reversal", sourceId: e.id,
      lines: e.lines.map((l) => ({ accountId: l.accountId, debit: n(l.credit), credit: n(l.debit), partnerName: l.partnerName, partnerNit: l.partnerNit, description: l.description })),
    }, { db: tx, setup, allowInactive: true });
    const claimed = await tx.journalEntry.updateMany({
      where: { id: e.id, status: "posted" },
      // Liberar la llave de origen permite volver a contabilizar el documento (conciliar de nuevo, volver a cerrar el año)
      data: { status: "reversed", reversedById: rev.id, ...(keepSource || !e.sourceId ? {} : { sourceId: null, sourceType: `${e.sourceType}:reversed` }) },
    });
    if (claimed.count !== 1) throw new ValidationError({ status: "Otra persona modificó el asiento. Recarga." });
    return rev;
  };
  return opts.db ? run(opts.db) : ctx.db.$transaction((t) => run(asDb(t)));
}

/**
 * Reversa el asiento vigente de un documento de otro módulo dentro de la transacción del llamador (anular una
 * factura, borrar o corregir un gasto, devolver un ingreso a proyectado…). Conserva la llave de origen, así la
 * sincronización no vuelve a contabilizar ese documento. Devuelve null si el documento no tenía asiento vigente.
 * Fecha: la indicada, o la del asiento original (deshacer); si ese periodo está cerrado, el primer día abierto.
 * Para evitar carreras con la sincronización, modifica o bloquea el documento ANTES de llamar esta función
 * (la sincronización lo vuelve a leer con bloqueo dentro de su transacción).
 */
export async function reverseSourceEntry(ctx: ExecContext, db: Db, sourceType: string, sourceId: string, opts?: { date?: Date; memo?: string }): Promise<{ reversedId: string } | null> {
  const e = await db.journalEntry.findFirst({ where: { sourceType, sourceId, status: "posted" }, select: { id: true } });
  if (!e) return null;
  const rev = await reverseEntry(ctx, e.id, opts?.date, { db, auto: true, keepSource: true, memo: opts?.memo });
  return { reversedId: rev.id };
}

/** Asiento manual desde el formulario (filas cuenta / débito / crédito). */
export async function createManualEntry(ctx: ExecContext, d: { date: string; journalId?: string; reference?: string; memo?: string; lines: EntryLineInput[]; token?: string }) {
  if (!isYmd(d.date)) throw new ValidationError({ date: "Fecha inválida" });
  if (d.lines.length > MANUAL_LINES_MAX) throw new ValidationError({ lines: `Máximo ${MANUAL_LINES_MAX} líneas por asiento` });
  // El diario se busca con ctx.db (filtra por empresa): un id ajeno no se acepta
  const journalId = d.journalId
    ? (await ctx.db.journal.findUnique({ where: { id: d.journalId }, select: { id: true } }))?.id
    : (await ctx.db.journal.findFirst({ where: { type: "GENERAL", active: true }, select: { id: true }, orderBy: [{ code: "asc" }, { id: "asc" }] }))?.id ?? null;
  if (journalId === undefined) throw new ValidationError({ journalId: "Diario no encontrado" });
  await assertMovementAccounts(ctx, d.lines.filter((l) => n(l.debit) || n(l.credit)).map((l) => l.accountId));
  // `token` (uno por formulario) evita el asiento doble por doble clic o reintento: la llave única
  // (organización, origen, documento) rechaza el segundo y se devuelve el primero
  const token = d.token?.trim().slice(0, 64) || null;
  if (token) {
    const prev = await ctx.db.journalEntry.findFirst({ where: { sourceType: "manual", sourceId: token } });
    if (prev) return prev;
  }
  const lines = await withPartnerNits(ctx, d.lines);
  let e;
  try {
    e = await postEntry(ctx, { date: dayDate(d.date), journalId, reference: d.reference, memo: d.memo, sourceType: "manual", sourceId: token, lines });
  } catch (err) {
    const prev = token && isUniqueViolation(err) ? await ctx.db.journalEntry.findFirst({ where: { sourceType: "manual", sourceId: token } }) : null;
    if (prev) return prev;
    throw err;
  }
  await emitEvent(ctx, "JournalEntryPosted", "journal_entry", e.id, { number: e.number, total: n(e.total) });
  return e;
}

/** Máximo de líneas de un asiento manual. */
export const MANUAL_LINES_MAX = 60;

/**
 * Tercero de un asiento manual: si se escribió el nombre de un cliente o proveedor registrado y no el NIT,
 * se completa con el NIT de su ficha (para los auxiliares por tercero y la información exógena).
 */
async function withPartnerNits(ctx: ExecContext, lines: EntryLineInput[]) {
  const names = [...new Set(lines.filter((l) => l.partnerName?.trim() && !l.partnerNit?.trim()).map((l) => l.partnerName!.trim()))];
  if (!names.length) return lines;
  const or = names.map((name) => ({ name: { equals: name, mode: "insensitive" as const } }));
  const [customers, suppliers] = [
    await ctx.db.customer.findMany({ where: { OR: or, taxId: { not: null } }, select: { id: true, name: true, taxId: true } }),
    await ctx.db.supplier.findMany({ where: { OR: or, taxId: { not: null } }, select: { id: true, name: true, taxId: true } }),
  ];
  const byName = new Map<string, string>();
  for (const p of [...suppliers, ...customers]) byName.set(p.name.trim().toLowerCase(), nitDigits(p.taxId));
  return lines.map((l) => (l.partnerName?.trim() && !l.partnerNit?.trim() ? { ...l, partnerNit: byName.get(l.partnerName.trim().toLowerCase()) ?? "" } : l));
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

/**
 * Documentos que se contabilizan solos: tabla, fecha (orden de la cola) y condición para tener asiento.
 * Es la misma condición para la sincronización y para el conteo de pendientes, así lo que se cuenta como
 * pendiente es exactamente lo que la sincronización intenta (no hay documentos que nunca salgan de la cola).
 * SQL directo: cada condición filtra la empresa a mano (alias s).
 */
const SOURCES = {
  invoice: { table: "Invoice", date: `s."issuedAt"`, where: `s."status" IN ('issued', 'paid') AND s."total" > 0` },
  // Facturas de proveedor y notas crédito de proveedor (IN_REFUND: valores negativos; estado credit | applied)
  bill: { table: "Bill", date: `s."issuedAt"`, where: `s."status" IN ('posted', 'paid', 'credit', 'applied') AND s."total" <> 0` },
  // Un pago reversado queda en cero
  payment: { table: "Payment", date: `s."date"`, where: `s."amount" > 0` },
  fin_expense: { table: "FinExpense", date: `s."spentOn"`, where: `s."amount" > 0` },
  // Un ingreso proyectado (scheduled) no ha llegado: no se contabiliza
  fin_income: { table: "FinIncome", date: `s."receivedOn"`, where: `s."status" = 'received' AND s."amount" > 0` },
  pos_order: { table: "PosOrder", date: `s."createdAt"`, where: `s."status" IN ('paid', 'partial', 'refunded') AND (s."total" <> 0 OR s."tax" <> 0)` },
  pos_cash_move: { table: "PosCashMove", date: `s."createdAt"`, where: `s."amount" > 0` },
  // Turnos cerrados con faltante o sobrante en el arqueo
  pos_cash_diff: { table: "PosSession", date: `COALESCE(s."closedAt", s."openedAt")`, where: `s."status" = 'closed' AND s."closingCash" IS NOT NULL AND s."expectedCash" IS NOT NULL AND s."closingCash" <> s."expectedCash"` },
  // Retenciones de documentos vigentes (las de documentos anulados no se contabilizan)
  withholding: {
    table: "Withholding", date: `s."date"`,
    where: `s."amount" <> 0 AND (
      (s."sourceType" = 'bill' AND EXISTS (SELECT 1 FROM "Bill" b WHERE b."id" = s."sourceId" AND b."organizationId" = s."organizationId" AND b."status" <> 'void'))
      OR (s."sourceType" = 'invoice' AND EXISTS (SELECT 1 FROM "Invoice" i WHERE i."id" = s."sourceId" AND i."organizationId" = s."organizationId" AND i."status" <> 'void')))`,
  },
} as const;
type SourceType = keyof typeof SOURCES;
const SOURCE_NAME: Record<SourceType, string> = {
  invoice: "Factura", bill: "Factura de proveedor", payment: "Pago", fin_expense: "Gasto", fin_income: "Ingreso",
  pos_order: "Venta POS", pos_cash_move: "Movimiento de caja", pos_cash_diff: "Arqueo", withholding: "Retención",
};

/** Condición SQL "este documento aún no tiene asiento" (NOT EXISTS: escala sin listas de ids). */
const unposted = (type: SourceType) =>
  `NOT EXISTS (SELECT 1 FROM "JournalEntry" e WHERE e."organizationId" = s."organizationId" AND e."sourceType" = '${type}' AND e."sourceId" = s."id")`;

/** Siguientes documentos por contabilizar de un tipo, en orden de fecha; `skip`: los ya intentados en esta pasada. */
async function candidateIds(ctx: ExecContext, type: SourceType, take: number, skip: string[]) {
  const src = SOURCES[type];
  const rows = await ctx.db.$queryRawUnsafe<{ id: string }[]>(
    `SELECT s."id" FROM "${src.table}" s WHERE s."organizationId" = $1 AND ${src.where} AND ${unposted(type)}
     AND NOT (s."id" = ANY($2::text[])) ORDER BY ${src.date} ASC, s."id" ASC LIMIT $3`,
    ctx.orgId, skip, take,
  );
  return rows.map((r) => r.id);
}

/** Cuántos documentos faltan por contabilizar (los que tienen error también cuentan: siguen sin asiento). */
export async function pendingPostings(ctx: ExecContext) {
  const parts = (Object.keys(SOURCES) as SourceType[]).map((t) =>
    `(SELECT COUNT(*) FROM "${SOURCES[t].table}" s WHERE s."organizationId" = $1 AND ${SOURCES[t].where} AND ${unposted(t)})`);
  const [row] = await ctx.db.$queryRawUnsafe<{ n: string }[]>(`SELECT (${parts.join(" + ")})::text AS n`, ctx.orgId);
  return Number(row?.n ?? 0);
}

/**
 * Bloquea el documento de origen dentro de la transacción del asiento: si otro proceso lo está anulando,
 * borrando o corrigiendo, se espera a que termine y luego se vuelve a leer. Los gastos e ingresos de Finanzas
 * usan el mismo candado de aplicación que Finanzas (fin-expense:id / fin-income:id).
 */
async function lockSource(ctx: ExecContext, tx: Db, type: SourceType, id: string) {
  if (type === "fin_expense" || type === "fin_income") {
    await tx.$queryRawUnsafe(`SELECT pg_advisory_xact_lock(hashtext($1))::text`, `${type === "fin_expense" ? "fin-expense" : "fin-income"}:${id}`);
  }
  await tx.$queryRawUnsafe(`SELECT 1 FROM "${SOURCES[type].table}" WHERE "id" = $1 AND "organizationId" = $2 FOR UPDATE`, id, ctx.orgId);
}

export type SyncResult = {
  posted: number; reversed: number; pending: number;
  /** Documentos que no se pudieron contabilizar en esta pasada (siguen pendientes, "con error") */
  failed: number;
  errors: string[];
};

/** Datos de la empresa que se leen una vez por pasada (fuera de las transacciones de cada documento). */
type SyncEnv = {
  setup: AccountingSetup;
  jSale: string | null; jPurchase: string | null; jBank: string | null;
  /** Diarios de banco y caja existentes (para validar el diario de un gasto o ingreso) */
  cashJournals: Set<string>;
  journalAcc: Map<string, string>;
  /** Cuentas activas por código */
  accByCode: Map<string, string>;
};

/** Primera cuenta activa de la lista de códigos; `prefix`: si ninguna existe, la primera activa con ese prefijo. */
function pickAccount(env: SyncEnv, codes: string[], prefix?: string) {
  for (const c of codes) { const id = env.accByCode.get(c); if (id) return id; }
  if (prefix) for (const [code, id] of [...env.accByCode].sort((a, b) => a[0].localeCompare(b[0]))) if (code.startsWith(prefix)) return id;
  return undefined;
}

/** Asiento de un documento, armado con lo que se lee dentro de la transacción (null: ya no se contabiliza). */
type Build = (tx: Db, id: string) => Promise<{ label: string; entry: EntryInput } | null>;

/**
 * Contabiliza los documentos que aún no tienen asiento y reversa los de documentos anulados o borrados.
 * Procesa por lotes (`limit` asientos nuevos por tipo). Un documento que no se puede contabilizar (cuenta
 * inactiva, descuadre…) se reporta con su motivo y se salta: no detiene a los que vienen detrás.
 */
export async function syncPostings(ctx: ExecContext, limit = 200): Promise<SyncResult> {
  await ensureAccounting(ctx);
  const setup = await loadSetup(ctx);
  const r: SyncResult = { posted: 0, reversed: 0, pending: 0, failed: 0, errors: [] };
  const journals = await orderedJournals(ctx.db);
  const allJournals = await ctx.db.journal.findMany({ where: { type: { in: ["BANK", "CASH"] } }, select: { id: true } });
  const env: SyncEnv = {
    setup,
    jSale: journals.find((j) => j.type === "SALE")?.id ?? null,
    jPurchase: journals.find((j) => j.type === "PURCHASE")?.id ?? null,
    jBank: journals.find((j) => j.type === "BANK")?.id ?? null,
    cashJournals: new Set(allJournals.map((j) => j.id)),
    journalAcc: await journalAccountMap(ctx, setup),
    accByCode: new Map((await ctx.db.account.findMany({ where: { active: true }, select: { id: true, code: true } })).map((a) => [a.code, a.id])),
  };
  const builders = sourceBuilders(ctx, env);
  for (const type of Object.keys(SOURCES) as SourceType[]) await drain(ctx, env, r, type, limit, builders[type]);
  await reverseStale(ctx, setup, r);
  r.pending = await pendingPostings(ctx);
  return r;
}

/** Contabiliza la cola de un tipo de documento: cada uno en su transacción, releído con bloqueo. */
async function drain(ctx: ExecContext, env: SyncEnv, r: SyncResult, type: SourceType, limit: number, build: Build) {
  const skip: string[] = [];
  let posted = 0, failed = 0;
  const page = Math.max(1, Math.min(limit, 200));
  // Tope de fallas por tipo y pasada: con cientos de documentos dañados no se alarga la página sin fin
  while (posted < limit && failed < 100) {
    const ids = await candidateIds(ctx, type, page, skip);
    if (!ids.length) break;
    for (const id of ids) {
      let label = `${SOURCE_NAME[type]} ${id.slice(-6)}`;
      try {
        const ok = await ctx.db.$transaction(async (t) => {
          const tx = asDb(t);
          await lockSource(ctx, tx, type, id);
          const b = await build(tx, id);
          if (!b) return false; // se borró, se anuló o cambió mientras tanto
          label = b.label;
          await postEntry(ctx, b.entry, { db: tx, setup: env.setup });
          return true;
        }, { timeout: 20_000 });
        if (ok) { posted++; r.posted++; } else skip.push(id);
      } catch (e) {
        skip.push(id);
        if (isUniqueViolation(e)) continue; // otro proceso (doble clic, otra pestaña) ya lo contabilizó
        failed++; r.failed++;
        if (r.errors.length < 10) r.errors.push(`${label}: ${(e as Error).message}`);
      }
      if (posted >= limit || failed >= 100) break;
    }
  }
}

/** Arma el asiento de cada tipo de documento. Todo se lee con `tx` (la transacción del asiento). */
function sourceBuilders(ctx: ExecContext, env: SyncEnv): Record<SourceType, Build> {
  const { setup } = env;
  const cashAcc = (journalId: string | null | undefined) => (journalId && env.journalAcc.get(journalId)) || setup.roles.bank.id;
  /** Diario de banco/caja elegido en Finanzas; si no hay o ya no existe, el banco por defecto. */
  const moneyJournal = (journalId: string | null | undefined) => (journalId && env.cashJournals.has(journalId) ? journalId : env.jBank);

  return {
    // Facturas y notas crédito de cliente
    invoice: async (tx, id) => {
      const inv = await tx.invoice.findUnique({ where: { id }, include: { customer: { select: { id: true, name: true, taxId: true } } } });
      if (!inv || !["issued", "paid"].includes(inv.status) || !(n(inv.total) > 0)) return null;
      const refund = inv.type === "OUT_REFUND";
      const total = n(inv.total);
      let sub = n(inv.subtotal), tax = n(inv.tax);
      // Facturas creadas sin desglose (solo total) desde una cotización: se toma la base y el IVA de la cotización
      if (inv.quoteId && sub === 0 && tax === 0) {
        const q = await tx.quote.findUnique({ where: { id: inv.quoteId }, select: { subtotal: true, tax: true, total: true } });
        if (q && Math.abs(n(q.total) - total) <= 1) { sub = n(q.subtotal); tax = n(q.tax); }
      }
      sub = fitBase(total, sub, tax);
      const p = { partnerName: inv.customer.name, partnerNit: await partnerNit(ctx, tx, "customer", inv.customer.id, inv.customer.taxId) };
      return {
        label: inv.number,
        entry: {
          date: postingDate(setup, inv.issuedAt), journalId: env.jSale, reference: inv.number, memo: refund ? `Nota crédito ${inv.number}` : `Factura ${inv.number}`,
          sourceType: "invoice", sourceId: inv.id,
          lines: refund
            ? [
              { accountId: setup.roles.salesReturns.id, debit: sub, ...p },
              { accountId: setup.roles.taxOut.id, debit: tax, ...p },
              { accountId: setup.roles.receivable.id, credit: total, ...p },
            ]
            : [
              { accountId: setup.roles.receivable.id, debit: total, ...p },
              { accountId: setup.roles.sales.id, credit: sub, ...p },
              { accountId: setup.roles.taxOut.id, credit: tax, ...p },
            ],
        },
      };
    },

    // Facturas de proveedor
    bill: async (tx, id) => {
      const b = await tx.bill.findUnique({ where: { id }, include: { supplier: { select: { id: true, name: true, taxId: true } } } });
      if (!b || !["posted", "paid", "credit", "applied"].includes(b.status) || n(b.total) === 0) return null;
      // Nota crédito de proveedor (valores negativos): el asiento de la factura al revés
      const refund = b.type === "IN_REFUND" || n(b.total) < 0;
      const total = Math.abs(n(b.total)), tax = Math.abs(n(b.tax)), sub = fitBase(total, Math.abs(n(b.subtotal)), tax);
      const p = { partnerName: b.supplier.name, partnerNit: await partnerNit(ctx, tx, "supplier", b.supplier.id, b.supplier.taxId) };
      return {
        label: b.number,
        entry: {
          date: postingDate(setup, b.issuedAt), journalId: env.jPurchase, reference: b.supplierRef || b.number, memo: `${refund ? "Nota crédito de proveedor" : "Factura de proveedor"} ${b.number}`,
          sourceType: "bill", sourceId: b.id,
          lines: refund
            ? [
                { accountId: setup.roles.payable.id, debit: total, ...p },
                { accountId: setup.roles.purchases.id, credit: sub, ...p },
                { accountId: setup.roles.taxIn.id, credit: tax, ...p },
              ]
            : [
                { accountId: setup.roles.purchases.id, debit: sub, ...p },
                { accountId: setup.roles.taxIn.id, debit: tax, ...p },
                { accountId: setup.roles.payable.id, credit: total, ...p },
              ],
        },
      };
    },

    // Pagos (cobros y pagos a proveedor)
    payment: async (tx, id) => {
      const pay = await tx.payment.findUnique({ where: { id } });
      if (!pay || !(n(pay.amount) > 0)) return null;
      const amount = n(pay.amount);
      let nit = "";
      if (pay.invoiceId) {
        const inv = await tx.invoice.findUnique({ where: { id: pay.invoiceId }, select: { customer: { select: { id: true, taxId: true } } } });
        if (inv) nit = await partnerNit(ctx, tx, "customer", inv.customer.id, inv.customer.taxId);
      } else if (pay.billId) {
        const bill = await tx.bill.findUnique({ where: { id: pay.billId }, select: { supplier: { select: { id: true, taxId: true } } } });
        if (bill) nit = await partnerNit(ctx, tx, "supplier", bill.supplier.id, bill.supplier.taxId);
      }
      const p = { partnerName: pay.partnerName, partnerNit: nit };
      const acc = cashAcc(pay.journalId);
      const inbound = pay.direction === "INBOUND";
      return {
        label: pay.number,
        entry: {
          date: postingDate(setup, pay.date), journalId: pay.journalId, reference: pay.reference || pay.number, memo: `${inbound ? "Cobro" : "Pago"} ${pay.number}`,
          sourceType: "payment", sourceId: pay.id,
          lines: inbound
            ? [{ accountId: acc, debit: amount, ...p }, { accountId: setup.roles.receivable.id, credit: amount, ...p }]
            : [{ accountId: setup.roles.payable.id, debit: amount, ...p }, { accountId: acc, credit: amount, ...p }],
        },
      };
    },

    /**
     * Gastos de Finanzas: Dr gasto de la categoría (base) · Dr IVA descontable (si lo trae) ·
     * Cr banco/caja del que salió (pagado) o Cr costos y gastos por pagar 2335 (por pagar).
     */
    fin_expense: async (tx, id) => {
      const e = await tx.finExpense.findUnique({ where: { id } });
      if (!e || !(n(e.amount) > 0)) return null;
      const label = `Gasto ${e.description || e.vendor || id.slice(-6)}`;
      const amount = round2(n(e.amount)), tax = round2(n(e.taxAmount));
      if (tax < 0 || tax >= amount) throw new ValidationError({ taxAmount: `${label}: el IVA (${tax.toLocaleString("es-CO")}) debe ser menor que el valor total` });
      const code = EXPENSE_ACCOUNT[e.category] ?? "5195";
      const expAcc = e.category === "taxes" ? pickAccount(env, [code], "54") ?? pickAccount(env, ["5115", "5195"]) : pickAccount(env, [code, "5195"]);
      if (!expAcc) throw new Error(`falta la cuenta de gasto ${code} en el plan de cuentas`);
      const sup = e.supplierId ? await tx.supplier.findUnique({ where: { id: e.supplierId }, select: { id: true, name: true, taxId: true } }) : null;
      const p = { partnerName: sup?.name || e.vendor, partnerNit: sup ? await partnerNit(ctx, tx, "supplier", sup.id, sup.taxId) : "" };
      const journalId = e.paid ? moneyJournal(e.journalId) : null;
      return {
        label,
        entry: {
          date: postingDate(setup, e.spentOn), journalId, reference: (sup?.name || e.vendor).slice(0, 200), memo: e.description || "Gasto",
          sourceType: "fin_expense", sourceId: e.id,
          lines: [
            { accountId: expAcc, debit: round2(amount - tax), ...p },
            { accountId: setup.roles.taxIn.id, debit: tax, ...p },
            { accountId: e.paid ? cashAcc(journalId) : setup.roles.expensesPayable.id, credit: amount, ...p },
          ],
        },
      };
    },

    /**
     * Otros ingresos recibidos en Finanzas: Dr banco/caja al que entró · Cr según el tipo (otros ingresos 4250,
     * rendimientos 4210, venta de activo 4245, aporte de socios 3105, préstamo recibido 2105).
     */
    fin_income: async (tx, id) => {
      const i = await tx.finIncome.findUnique({ where: { id } });
      if (!i || i.status !== "received" || !(n(i.amount) > 0)) return null;
      const label = `Ingreso ${i.description || id.slice(-6)}`;
      const codes = INCOME_ACCOUNTS[i.kind] ?? INCOME_ACCOUNTS.other;
      const other = pickAccount(env, codes, codes[0].slice(0, 2) === "42" ? "42" : undefined);
      if (!other) throw new Error(`falta la cuenta ${codes[0]} en el plan de cuentas`);
      const cust = i.customerId ? await tx.customer.findUnique({ where: { id: i.customerId }, select: { id: true, name: true, taxId: true } }) : null;
      const p = { partnerName: cust?.name ?? "", partnerNit: cust ? await partnerNit(ctx, tx, "customer", cust.id, cust.taxId) : "" };
      const journalId = moneyJournal(i.journalId);
      const amount = round2(n(i.amount));
      return {
        label,
        entry: {
          date: postingDate(setup, i.receivedOn), journalId, reference: cust?.name ?? "", memo: i.description || "Ingreso",
          sourceType: "fin_income", sourceId: i.id,
          lines: [
            { accountId: cashAcc(journalId), debit: amount, ...p, description: i.description },
            { accountId: other, credit: amount, ...p, description: i.description },
          ],
        },
      };
    },

    /** Ventas del punto de venta: Dr caja/banco · Cr ingresos · Cr IVA. Las devoluciones (total negativo) al contrario. */
    pos_order: async (tx, id) => {
      const o = await tx.posOrder.findUnique({ where: { id }, include: { payments: true } });
      if (!o || !["paid", "partial", "refunded"].includes(o.status) || (n(o.total) === 0 && n(o.tax) === 0)) return null;
      const nit = o.customerDoc ? nitDigits(o.customerDoc) : o.customerId ? await partnerNit(ctx, tx, "customer", o.customerId, (await tx.customer.findUnique({ where: { id: o.customerId }, select: { taxId: true } }))?.taxId) : "";
      const side = (accountId: string, v: number, description = ""): EntryLineInput =>
        v >= 0 ? { accountId, debit: v, partnerName: o.customerName, partnerNit: nit, description } : { accountId, credit: -v, partnerName: o.customerName, partnerNit: nit, description };
      const lines: EntryLineInput[] = [];
      for (const p of o.payments) if (n(p.amount) !== 0) lines.push(side(cashAcc(p.journalId), n(p.amount), p.method));
      // Lo cobrado manda: si difiere del total por centavos de redondeo, se ajusta la base (máx. 1 peso)
      const paid = round2(o.payments.reduce((s, p) => s + n(p.amount), 0));
      lines.push(side(setup.roles.sales.id, -(Math.abs(paid - n(o.total)) <= 1 ? round2(paid - n(o.tax)) : n(o.subtotal))));
      lines.push(side(setup.roles.taxOut.id, -n(o.tax)));
      const refund = !!o.refundOfId;
      return {
        label: o.number,
        entry: { date: postingDate(setup, o.createdAt), journalId: o.payments[0]?.journalId ?? null, reference: o.number, memo: `${refund ? "Devolución" : "Venta"} POS ${o.number}`, sourceType: "pos_order", sourceId: o.id, lines },
      };
    },

    /** Caja del POS. Entrada: Dr caja · Cr banco/caja de origen. Retiro: Dr destino · Cr caja. Gasto: Dr gasto · Cr caja. */
    pos_cash_move: async (tx, id) => {
      const m = await tx.posCashMove.findUnique({ where: { id }, include: { session: { include: { register: true } } } });
      if (!m || !(n(m.amount) > 0)) return null;
      const amount = n(m.amount);
      const cash = cashAcc(m.session.register.cashJournalId);
      let other: string;
      if (m.kind === "EXPENSE") {
        const acc = pickAccount(env, [m.accountCode ?? "5195", "5195"]);
        if (!acc) throw new Error(`No existe la cuenta de gasto ${m.accountCode ?? "5195"}`);
        other = acc;
      } else other = m.counterJournalId ? cashAcc(m.counterJournalId) : setup.roles.bank.id;
      const lines: EntryLineInput[] = m.kind === "IN"
        ? [{ accountId: cash, debit: amount, description: m.reason }, { accountId: other, credit: amount, description: m.reason }]
        : [{ accountId: other, debit: amount, description: m.reason }, { accountId: cash, credit: amount, description: m.reason }];
      return {
        label: `Movimiento de caja ${m.reason}`,
        entry: { date: postingDate(setup, m.createdAt), journalId: m.session.register.cashJournalId, reference: m.session.number, memo: `POS ${m.kind === "IN" ? "entrada" : m.kind === "OUT" ? "retiro" : "gasto"}: ${m.reason}`, sourceType: "pos_cash_move", sourceId: m.id, lines },
      };
    },

    /** Faltante (Dr 5195 · Cr caja) o sobrante (Dr caja · Cr 4295) del arqueo de un turno. */
    pos_cash_diff: async (tx, id) => {
      const s = await tx.posSession.findUnique({ where: { id }, include: { register: true } });
      if (!s || s.status !== "closed" || s.closingCash === null || s.expectedCash === null) return null;
      const diff = round2(n(s.closingCash) - n(s.expectedCash));
      if (diff === 0) return null;
      const shortage = diff < 0;
      const code = shortage ? POS_CASH_DIFF_ACCOUNTS.shortage : POS_CASH_DIFF_ACCOUNTS.surplus;
      const other = env.accByCode.get(code);
      if (!other) throw new Error(`Falta la cuenta ${code} (${shortage ? "gastos diversos" : "ingresos diversos"}) en el plan de cuentas`);
      const cash = cashAcc(s.register.cashJournalId);
      const amount = Math.abs(diff);
      const description = `${shortage ? "Faltante" : "Sobrante"} de caja ${s.number}`;
      return {
        label: `Arqueo ${s.number}`,
        entry: {
          date: postingDate(setup, s.closedAt ?? s.openedAt), journalId: s.register.cashJournalId, reference: s.number, memo: `POS ${description.toLowerCase()}`, sourceType: "pos_cash_diff", sourceId: s.id,
          lines: shortage
            ? [{ accountId: other, debit: amount, description }, { accountId: cash, credit: amount, description }]
            : [{ accountId: cash, debit: amount, description }, { accountId: other, credit: amount, description }],
        },
      };
    },

    /**
     * Retenciones: cada una es un asiento propio enlazado a la retención.
     * Compra: Dr proveedores · Cr 2365/2367/2368 (lo retenido se le debe a la DIAN o al municipio).
     * Venta: Dr 1355 anticipo de impuestos · Cr clientes.
     */
    withholding: async (tx, id) => {
      const w = await tx.withholding.findUnique({ where: { id } });
      if (!w || n(w.amount) === 0) return null;
      const live = w.sourceType === "bill"
        ? await tx.bill.findFirst({ where: { id: w.sourceId, status: { not: "void" } }, select: { id: true } })
        : w.sourceType === "invoice" ? await tx.invoice.findFirst({ where: { id: w.sourceId, status: { not: "void" } }, select: { id: true } }) : null;
      if (!live) return null;
      const sale = w.sourceType === "invoice";
      const label = `Retención ${w.conceptName}`;
      const concept = !sale && w.conceptId ? await tx.withholdingConcept.findUnique({ where: { id: w.conceptId }, select: { accountCode: true } }) : null;
      const fallback: Record<string, string> = { RTEFTE: "2365", RTEIVA: "2367", RTEICA: "2368" };
      const code = sale ? "1355" : concept?.accountCode || fallback[w.kind] || "2365";
      const taxAcc = env.accByCode.get(code) ?? (await tx.account.findFirst({ where: { code }, select: { id: true } }))?.id;
      if (!taxAcc) throw new Error(`falta la cuenta ${code} en el plan de cuentas`);
      const p = { partnerName: w.partnerName, partnerNit: nitDigits(w.partnerIdNumber) };
      // Retención negativa (reverso proporcional por nota crédito): lados invertidos con el valor absoluto
      const amt = Math.abs(n(w.amount)), neg = n(w.amount) < 0;
      const [dr, cr] = sale ? [taxAcc, setup.roles.receivable.id] : [setup.roles.payable.id, taxAcc];
      return {
        label,
        entry: {
          date: postingDate(setup, w.date), reference: w.partnerName, memo: `${sale ? "Retención que nos practicó" : "Retención practicada a"} ${w.partnerName} · ${w.conceptName}`,
          sourceType: "withholding", sourceId: w.id,
          lines: neg
            ? [{ accountId: cr, debit: amt, ...p }, { accountId: dr, credit: amt, ...p }]
            : [{ accountId: dr, debit: amt, ...p }, { accountId: cr, credit: amt, ...p }],
        },
      };
    },
  };
}

/**
 * Asientos vigentes cuyo documento ya no vale → reversión con fecha de hoy: facturas y facturas de proveedor
 * anuladas, pagos reversados (en cero), gastos borrados, ingresos borrados o devueltos a proyectado, y
 * retenciones quitadas o de documentos anulados. Es la red de seguridad: los módulos ya reversan en su propia
 * transacción con reverseSourceEntry. Se conserva la llave (no se vuelve a contabilizar), salvo en un ingreso que
 * volvió a proyectado o una retención que ya no existe: ahí se libera para contabilizarlo cuando vuelva a aplicar.
 */
async function reverseStale(ctx: ExecContext, setup: AccountingSetup, r: SyncResult) {
  const org = `s."organizationId" = e."organizationId"`;
  const liveWh = `EXISTS (SELECT 1 FROM "Withholding" w WHERE w."id" = e."sourceId" AND w."organizationId" = e."organizationId" AND (
    (w."sourceType" = 'bill' AND EXISTS (SELECT 1 FROM "Bill" b WHERE b."id" = w."sourceId" AND b."organizationId" = w."organizationId" AND b."status" <> 'void'))
    OR (w."sourceType" = 'invoice' AND EXISTS (SELECT 1 FROM "Invoice" i WHERE i."id" = w."sourceId" AND i."organizationId" = w."organizationId" AND i."status" <> 'void'))))`;
  const rows = await ctx.db.$queryRawUnsafe<{ id: string; keep: boolean }[]>(
    `SELECT e."id",
       CASE WHEN e."sourceType" = 'fin_income' AND EXISTS (SELECT 1 FROM "FinIncome" s WHERE s."id" = e."sourceId" AND ${org}) THEN false
            WHEN e."sourceType" = 'withholding' AND NOT EXISTS (SELECT 1 FROM "Withholding" s WHERE s."id" = e."sourceId" AND ${org}) THEN false
            ELSE true END AS "keep"
     FROM "JournalEntry" e
     WHERE e."organizationId" = $1 AND e."status" = 'posted' AND e."sourceId" IS NOT NULL AND (
       (e."sourceType" = 'invoice' AND EXISTS (SELECT 1 FROM "Invoice" s WHERE s."id" = e."sourceId" AND ${org} AND s."status" = 'void'))
       OR (e."sourceType" = 'bill' AND EXISTS (SELECT 1 FROM "Bill" s WHERE s."id" = e."sourceId" AND ${org} AND s."status" = 'void'))
       OR (e."sourceType" = 'payment' AND EXISTS (SELECT 1 FROM "Payment" s WHERE s."id" = e."sourceId" AND ${org} AND s."amount" <= 0))
       OR (e."sourceType" = 'fin_expense' AND NOT EXISTS (SELECT 1 FROM "FinExpense" s WHERE s."id" = e."sourceId" AND ${org}))
       OR (e."sourceType" = 'fin_income' AND NOT EXISTS (SELECT 1 FROM "FinIncome" s WHERE s."id" = e."sourceId" AND ${org} AND s."status" = 'received'))
       OR (e."sourceType" = 'withholding' AND NOT ${liveWh})
     ) ORDER BY e."date" ASC, e."id" ASC LIMIT 1000`,
    ctx.orgId,
  );
  for (const v of rows) {
    try {
      // La anulación ocurre hoy: la reversión va con la fecha de hoy
      await reverseEntry(ctx, v.id, dayDate(localDay()), { setup, keepSource: v.keep, auto: true });
      r.reversed++;
    } catch (e) {
      if (await alreadyReversed(ctx, v.id, e)) continue;
      if (r.errors.length < 10) r.errors.push((e as Error).message);
    }
  }
}

/** Cuentas del faltante (gasto) y sobrante (ingreso) de caja al cerrar un turno del POS. */
export const POS_CASH_DIFF_ACCOUNTS = { shortage: "5195", surplus: "4295" } as const;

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

/**
 * Quien tiene «Ocultar costos, márgenes y utilidad» (deny:costs) no ve costos (clases 6 y 7) ni la utilidad o
 * pérdida (grupo 36). El estado de resultados y el balance general la revelan: se bloquean completos.
 */
export const isCostAccount = (code: string) => /^[67]/.test(code) || code.startsWith("36");
export const COSTS_HIDDEN_MSG = "Tu rol no permite ver costos, márgenes ni utilidad (Ocultar costos). Pide a un administrador este reporte.";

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
  const where = { accountId, entry: { organizationId: ctx.orgId, date: { gte: from, lte: to } } };
  const [lines, total] = await Promise.all([
    ctx.db.journalEntryLine.findMany({
      where,
      include: { entry: { select: { id: true, number: true, date: true, memo: true, reference: true } } },
      // Fecha y luego orden de registro (el número como texto no ordena bien: AS-1000000 < AS-999999)
      orderBy: [{ entry: { date: "asc" } }, { entry: { createdAt: "asc" } }, { id: "asc" }],
      take,
    }),
    ctx.db.journalEntryLine.aggregate({ where, _sum: { debit: true, credit: true } }),
  ]);
  let running = opening;
  const rows = lines.map((l) => {
    running = round2(running + signed(account.type, n(l.debit), n(l.credit)));
    return { id: l.id, entry: l.entry, partnerName: l.partnerName, partnerNit: l.partnerNit, description: l.description, debit: n(l.debit), credit: n(l.credit), balance: running };
  });
  // El saldo final es el real del periodo aunque la lista se corte en `take` movimientos
  const closing = round2(opening + signed(account.type, n(total._sum.debit), n(total._sum.credit)));
  return { account, opening, rows, closing, truncated: lines.length === take };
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

export type VatPeriodicity = "BIMESTRAL" | "CUATRIMESTRAL";
/** Periodicidad de IVA de la empresa (la de su RUT en Impuestos; por defecto bimestral). */
export async function vatPeriodicity(ctx: ExecContext): Promise<VatPeriodicity> {
  const p = await ctx.db.fiscalProfile.findUnique({ where: { organizationId_partnerType_partnerId: { organizationId: ctx.orgId, partnerType: "org", partnerId: ctx.orgId } }, select: { vatPeriod: true } });
  return p?.vatPeriod === "CUATRIMESTRAL" ? "CUATRIMESTRAL" : "BIMESTRAL";
}

/** Periodos de IVA del año: bimestres (ene-feb, mar-abr…) o cuatrimestres (ene-abr, may-ago, sep-dic). Fechas inclusivas. */
export function vatPeriods(year: number, periodicity: VatPeriodicity = "BIMESTRAL") {
  const size = periodicity === "CUATRIMESTRAL" ? 4 : 2;
  const M = ["Ene", "Feb", "Mar", "Abr", "May", "Jun", "Jul", "Ago", "Sep", "Oct", "Nov", "Dic"];
  return Array.from({ length: 12 / size }, (_, i) => {
    const m1 = i * size + 1;
    const from = dayDate(`${year}-${String(m1).padStart(2, "0")}-01`);
    const to = new Date(Date.UTC(year, m1 - 1 + size, 0));
    return { label: `${M[m1 - 1]}–${M[m1 - 2 + size]}`, from, to };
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

  // El asiento de cierre y el bloqueo del año van juntos: o quedan los dos o ninguno
  const entry = await ctx.db.$transaction(async (t) => {
    const tx = asDb(t);
    const e = await postEntry(ctx, { date: end, reference: `Cierre ${year}`, memo: `Cierre del ejercicio ${year}`, sourceType: "closing", sourceId: String(year), lines }, { db: tx, setup });
    await tx.accountingConfig.upsert({ where: { organizationId: ctx.orgId }, create: { organizationId: ctx.orgId, lockDate: end }, update: { lockDate: end } });
    return e;
  }).catch((e) => { throw isUniqueViolation(e) ? new ValidationError({ year: `El año ${year} ya está cerrado` }) : e; });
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
  const setup = line.entryId ? await loadSetup(ctx) : undefined;
  // La reversión y el movimiento pendiente otra vez van en la misma transacción
  await ctx.db.$transaction(async (t) => {
    const tx = asDb(t);
    const claimed = await tx.bankStatementLine.updateMany({ where: { id: lineId, status: "reconciled" }, data: { status: "unreconciled", paymentId: null, entryId: null, reconciledAt: null } });
    if (claimed.count !== 1) throw new ValidationError({ lineId: "Otra persona cambió este movimiento. Recarga." });
    // La llave del asiento del extracto se libera: el movimiento se puede volver a conciliar
    if (line.entryId) await reverseEntry(ctx, line.entryId, undefined, { auto: true, db: tx, setup, keepSource: false });
  });
}

export async function deleteStatementLine(ctx: ExecContext, lineId: string) {
  const line = await ctx.db.bankStatementLine.findUniqueOrThrow({ where: { id: lineId } });
  if (line.status === "reconciled") throw new ValidationError({ lineId: "Primero deshaz la conciliación" });
  const lockDate = (await ctx.db.accountingConfig.findUnique({ where: { organizationId: ctx.orgId }, select: { lockDate: true } }))?.lockDate;
  if (lockDate && line.date.getTime() <= lockDate.getTime()) {
    throw new ValidationError({ lineId: `El movimiento es de un periodo cerrado (hasta el ${lockDate.toISOString().slice(0, 10)}): no se puede eliminar` });
  }
  await ctx.db.bankStatementLine.delete({ where: { id: lineId } });
}

/**
 * Saldo en libros de cada diario de banco o caja. Si la cuenta contable es solo de ese diario, es el saldo de la
 * cuenta. Si varios diarios comparten la cuenta, cada uno toma los movimientos de los asientos de su diario; los
 * de asientos sin diario (o de otro diario, p. ej. un saldo inicial en Operaciones varias) van al primero de ellos.
 */
export async function bookBalances(ctx: ExecContext, setup?: AccountingSetup) {
  const s = setup ?? (await loadSetup(ctx));
  const journals = await ctx.db.journal.findMany({ where: { type: { in: ["BANK", "CASH"] } }, select: { id: true, active: true }, orderBy: [{ code: "asc" }, { id: "asc" }] });
  const accOf = await journalAccountMap(ctx, s);
  const byAcc = new Map<string, string[]>();
  for (const j of [...journals.filter((x) => x.active), ...journals.filter((x) => !x.active)]) {
    const a = accOf.get(j.id) ?? s.roles.bank.id;
    byAcc.set(a, [...(byAcc.get(a) ?? []), j.id]);
  }
  const out = new Map<string, number>(journals.map((j) => [j.id, 0]));
  if (!byAcc.size) return out;
  // SQL directo (agrupa por el diario del asiento): se filtra la empresa a mano
  const rows = await ctx.db.$queryRawUnsafe<{ accountId: string; journalId: string | null; net: string }[]>(
    `SELECT l."accountId", e."journalId", (COALESCE(SUM(l."debit"), 0) - COALESCE(SUM(l."credit"), 0))::text AS net
     FROM "JournalEntryLine" l JOIN "JournalEntry" e ON e."id" = l."entryId"
     WHERE e."organizationId" = $1 AND l."accountId" = ANY($2::text[]) GROUP BY l."accountId", e."journalId"`,
    ctx.orgId, [...byAcc.keys()],
  );
  for (const r of rows) {
    const group = byAcc.get(r.accountId)!;
    const target = group.length === 1 || !r.journalId || !group.includes(r.journalId) ? group[0] : r.journalId;
    out.set(target, round2((out.get(target) ?? 0) + Number(r.net)));
  }
  return out;
}

/**
 * Cuadre de un banco o caja: saldo en libros (cuenta contable del diario) contra la suma del extracto,
 * lo pendiente por conciliar y la diferencia que queda sin explicar.
 */
export async function reconcileSummary(ctx: ExecContext, journalId: string) {
  await bankJournal(ctx, journalId);
  const setup = await loadSetup(ctx);
  const books = await bookBalances(ctx, setup);
  const stmt = await ctx.db.bankStatementLine.groupBy({ by: ["status"], where: { journalId }, _sum: { amount: true }, _count: true });
  const bookBalance = books.get(journalId) ?? 0;
  const statement = round2(stmt.reduce((s, x) => s + n(x._sum.amount), 0));
  const open = stmt.find((x) => x.status === "unreconciled");
  // Pagos del diario aún sin casar con el extracto (están en libros pero el banco no los muestra todavía)
  const taken = (await ctx.db.bankStatementLine.findMany({ where: { paymentId: { not: null } }, select: { paymentId: true } })).map((l) => l.paymentId!);
  const openPay = await ctx.db.payment.groupBy({ by: ["direction"], where: { journalId, id: { notIn: taken }, amount: { gt: 0 } }, _sum: { amount: true }, _count: true });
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
  const [journals, recv, recvOver, pay, payOver, stmt, entries] = await Promise.all([
    ctx.db.journal.findMany({ where: { active: true }, orderBy: { code: "asc" } }),
    ctx.db.invoice.aggregate({ where: { status: "issued", type: { in: ["OUT_INVOICE", "OUT_DEBIT"] } }, _sum: { balance: true }, _count: true }),
    ctx.db.invoice.aggregate({ where: { status: "issued", type: { in: ["OUT_INVOICE", "OUT_DEBIT"] }, dueDate: { lt: today } }, _sum: { balance: true }, _count: true }),
    ctx.db.bill.aggregate({ where: { status: "posted" }, _sum: { balance: true }, _count: true }),
    ctx.db.bill.aggregate({ where: { status: "posted", dueDate: { lt: today } }, _sum: { balance: true }, _count: true }),
    ctx.db.bankStatementLine.groupBy({ by: ["journalId", "status"], _sum: { amount: true }, _count: true }),
    ctx.db.journalEntry.count(),
  ]);
  const setup = await loadSetup(ctx);
  const books = await bookBalances(ctx, setup);
  const accOf = await journalAccountMap(ctx, setup);
  const banks = [];
  for (const j of journals.filter((x) => x.type === "BANK" || x.type === "CASH")) {
    const accId = accOf.get(j.id) ?? setup.roles.bank.id;
    const acc = await ctx.db.account.findUnique({ where: { id: accId }, select: { code: true, name: true } });
    const s = stmt.filter((x) => x.journalId === j.id);
    banks.push({
      id: j.id, code: j.code, name: j.name, type: j.type, account: acc ? `${acc.code} ${acc.name}` : "",
      book: books.get(j.id) ?? 0,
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
