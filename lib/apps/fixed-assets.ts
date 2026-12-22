import type { ExecContext } from "@/lib/core/context";
import type { TenantDb } from "@/lib/core/db";
import { nextNumber } from "@/lib/core/db";
import { audit } from "@/lib/core/notify";
import { ValidationError } from "./crm";
import { dayDate, ensureAccounting, loadSetup, postEntry, reverseSourceEntry, round2, type AccountingSetup, type EntryLineInput } from "./accounting";
import { todayKey } from "./ops-shared";
import { orgUvt } from "./tax/withholding";

/**
 * Activos fijos (propiedad, planta y equipo) con depreciación en línea recta, mensual (NIIF pymes, sección 17).
 *
 *  - Registro con consecutivo AF-0001, categoría (vida útil y cuentas PUC editables), costo, valor residual y vida útil.
 *  - Compra opcionalmente contabilizada: banco/caja, proveedores (2205) o reclasificación desde la cuenta de gasto/compras
 *    de una factura de proveedor ya registrada (6205 o 5195 → 15xx).
 *  - Corrida mensual: un asiento por mes (sourceType "asset_depreciation", sourceId = id de la corrida), una línea por
 *    activo con su código. Una sola corrida por mes (llave única + candado), en orden: la siguiente es siempre el mes
 *    siguiente a la última. Solo se revierte la última y con el periodo abierto.
 *  - Baja o venta: registra la depreciación que falte hasta la fecha, retira costo y depreciación acumulada y lleva la
 *    diferencia contra lo recibido a 4245 (utilidad) o 5310 (pérdida).
 *
 * Prorrateo (decisión documentada): se deprecia por días desde la fecha en que el activo empieza a usarse. El primer
 * mes cuenta (días restantes del mes ÷ días del mes); los siguientes son meses completos. La depreciación acumulada
 * esperada al cierre de un mes es base × meses de uso ÷ vida útil (tope: costo − valor residual), y cada corrida
 * registra la diferencia contra lo ya registrado. Así no quedan centavos sueltos, el último mes cierra exacto y un
 * activo registrado tarde (con fecha de uso en meses ya corridos) se pone al día en la siguiente corrida.
 * Menor cuantía (≤ 50 UVT del año de compra): se puede depreciar todo en el mes en que empieza a usarse.
 */

type Db = TenantDb;
const n = (v: unknown) => Number(v ?? 0);
const LOCK = (orgId: string) => `fixed-assets:${orgId}`;
const isYmd = (v: unknown): v is string => typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(dayDate(v).getTime()) && dayDate(v).toISOString().startsWith(v);
const isPeriod = (v: unknown): v is string => typeof v === "string" && /^\d{4}-(0[1-9]|1[0-2])$/.test(v);
export const ymd = (d: Date) => d.toISOString().slice(0, 10);

// ───────────────────────────── Catálogo ─────────────────────────────

export const ASSET_STATUS: Record<string, { label: string; tone: string }> = {
  active: { label: "En uso", tone: "emerald" },
  fully_depreciated: { label: "Totalmente depreciado", tone: "amber" },
  disposed: { label: "Dado de baja", tone: "slate" },
};
export const AREAS: Record<string, string> = { admin: "Administración (5160)", sales: "Ventas (5260)" };
export const ACQUISITION_MODES: Record<string, string> = {
  none: "No contabilizar ahora (ya está en la contabilidad o lo registro aparte)",
  bank: "Pagado de contado: banco o caja",
  payable: "A crédito: cuenta por pagar al proveedor (2205)",
  bill: "Ya está en una factura de proveedor: reclasificar del gasto/compras al activo",
};

export type CategoryDefault = { key: string; name: string; years: number; assetCode: string; accumCode: string; expenseCode: string; expenseSalesCode: string };
/** Vidas útiles de referencia fiscal (art. 137 E.T., Decreto 1625 de 2016 art. 1.2.1.18.4) y cuentas PUC. */
export const DEFAULT_CATEGORIES: CategoryDefault[] = [
  { key: "buildings", name: "Construcciones y edificaciones", years: 45, assetCode: "1516", accumCode: "159205", expenseCode: "516005", expenseSalesCode: "526005" },
  { key: "machinery", name: "Maquinaria y equipo", years: 10, assetCode: "1520", accumCode: "159210", expenseCode: "516010", expenseSalesCode: "526010" },
  { key: "furniture", name: "Equipo de oficina y muebles", years: 10, assetCode: "1524", accumCode: "159215", expenseCode: "516015", expenseSalesCode: "526015" },
  { key: "computers", name: "Equipo de cómputo y comunicación", years: 5, assetCode: "1528", accumCode: "159220", expenseCode: "516020", expenseSalesCode: "526020" },
  { key: "vehicles", name: "Flota y equipo de transporte", years: 10, assetCode: "1540", accumCode: "159235", expenseCode: "516035", expenseSalesCode: "526035" },
  { key: "other", name: "Otros activos", years: 10, assetCode: "1524", accumCode: "1592", expenseCode: "5160", expenseSalesCode: "5260" },
];

/** Cuentas PUC que este módulo crea si faltan (siempre la cuenta de 4 dígitos, para no partir cuentas que ya tienen movimientos). */
const STANDARD: Record<string, [string, "ASSET" | "INCOME" | "EXPENSE"]> = {
  "1516": ["Construcciones y edificaciones", "ASSET"],
  "1520": ["Maquinaria y equipo", "ASSET"],
  "1524": ["Equipo de oficina", "ASSET"],
  "1528": ["Equipo de computación y comunicación", "ASSET"],
  "1540": ["Flota y equipo de transporte", "ASSET"],
  "1592": ["Depreciación acumulada", "ASSET"],
  "5160": ["Depreciaciones", "EXPENSE"],
  "5260": ["Depreciaciones (gastos de ventas)", "EXPENSE"],
  "4245": ["Utilidad en venta de propiedades, planta y equipo", "INCOME"],
  "5310": ["Pérdida en venta y retiro de bienes", "EXPENSE"],
  "1380": ["Deudores varios", "ASSET"],
  "5195": ["Gastos diversos", "EXPENSE"],
};

/** Siembra las categorías por defecto de la empresa (idempotente). */
export async function ensureCategories(ctx: ExecContext, db: Db = ctx.db) {
  const have = await db.fixedAssetCategory.count();
  if (have >= DEFAULT_CATEGORIES.length) return;
  await db.fixedAssetCategory.createMany({
    data: DEFAULT_CATEGORIES.map((c) => ({
      organizationId: ctx.orgId, key: c.key, name: c.name, usefulLifeMonths: c.years * 12,
      assetCode: c.assetCode, accumCode: c.accumCode, expenseCode: c.expenseCode, expenseSalesCode: c.expenseSalesCode,
    })),
    skipDuplicates: true,
  });
}

export async function listCategories(ctx: ExecContext) {
  await ensureCategories(ctx);
  const rows = await ctx.db.fixedAssetCategory.findMany();
  const order = new Map(DEFAULT_CATEGORIES.map((c, i) => [c.key, i]));
  return rows.sort((a, b) => (order.get(a.key) ?? 99) - (order.get(b.key) ?? 99));
}

/**
 * Cuenta para un código: la cuenta activa con ese código; si es una subcuenta de 6 dígitos que la empresa no tiene,
 * la cuenta de 4 dígitos que la agrupa; si tampoco existe y es una cuenta PUC estándar, se crea la de 4 dígitos.
 */
async function resolveAccount(ctx: ExecContext, db: Db, code: string, field = "accounts") {
  const tries = code.length > 4 ? [code, code.slice(0, 4)] : [code];
  const found = await db.account.findMany({ where: { code: { in: tries } }, select: { id: true, code: true, active: true } });
  for (const c of tries) {
    const a = found.find((x) => x.code === c);
    if (a?.active) return a.id;
    if (a && !a.active) throw new ValidationError({ [field]: `La cuenta ${c} está inactiva en el plan de cuentas. Actívala o cambia la cuenta en la categoría.` });
  }
  const base = tries[tries.length - 1];
  const std = STANDARD[base];
  if (!std) throw new ValidationError({ [field]: `La cuenta ${code} no existe en el plan de cuentas. Créala o cambia la cuenta en la categoría.` });
  await db.account.createMany({ data: [{ organizationId: ctx.orgId, code: base, name: std[0], type: std[1] }], skipDuplicates: true });
  return (await db.account.findFirstOrThrow({ where: { code: base }, select: { id: true } })).id;
}

/** ¿El código se puede usar (existe activo, o se puede crear)? */
async function assertUsableCode(ctx: ExecContext, code: string, field: string, prefix: RegExp, what: string) {
  if (!/^\d{4,10}$/.test(code)) throw new ValidationError({ [field]: `${what}: escribe un código PUC de 4 o más dígitos` });
  if (!prefix.test(code)) throw new ValidationError({ [field]: `${what}: el código ${code} no corresponde a esta clase de cuenta` });
  const tries = code.length > 4 ? [code, code.slice(0, 4)] : [code];
  const found = await ctx.db.account.findMany({ where: { code: { in: tries }, active: true }, select: { code: true } });
  if (found.length || STANDARD[tries[tries.length - 1]]) return;
  throw new ValidationError({ [field]: `${what}: la cuenta ${code} no existe o está inactiva` });
}

export async function updateCategory(ctx: ExecContext, key: string, d: { name: string; usefulLifeMonths: number; assetCode: string; accumCode: string; expenseCode: string; expenseSalesCode: string }) {
  await ensureCategories(ctx);
  const cat = await ctx.db.fixedAssetCategory.findFirst({ where: { key } });
  if (!cat) throw new ValidationError({ key: "Categoría no encontrada" });
  const name = d.name.trim();
  if (!name) throw new ValidationError({ name: "Escribe el nombre de la categoría" });
  if (!Number.isInteger(d.usefulLifeMonths) || d.usefulLifeMonths < 1 || d.usefulLifeMonths > 1200) throw new ValidationError({ usefulLifeMonths: "La vida útil va de 1 a 1.200 meses" });
  await assertUsableCode(ctx, d.assetCode, "assetCode", /^15/, "Cuenta del activo");
  await assertUsableCode(ctx, d.accumCode, "accumCode", /^159/, "Depreciación acumulada");
  await assertUsableCode(ctx, d.expenseCode, "expenseCode", /^5/, "Gasto de depreciación");
  await assertUsableCode(ctx, d.expenseSalesCode, "expenseSalesCode", /^5/, "Gasto de depreciación de ventas");
  return ctx.db.fixedAssetCategory.update({
    where: { id: cat.id },
    data: { name, usefulLifeMonths: d.usefulLifeMonths, assetCode: d.assetCode, accumCode: d.accumCode, expenseCode: d.expenseCode, expenseSalesCode: d.expenseSalesCode },
  });
}

// ───────────────────────────── Cálculo ─────────────────────────────

const parts = (d: string) => d.split("-").map(Number) as [number, number, number];
const daysIn = (y: number, m: number) => new Date(Date.UTC(y, m, 0)).getUTCDate();
const monthIdx = (y: number, m: number) => y * 12 + (m - 1);
export const periodOf = (d: Date | string) => (typeof d === "string" ? d : ymd(d)).slice(0, 7);
/** Último día del mes AAAA-MM. */
export const periodEnd = (p: string) => { const [y, m] = p.split("-").map(Number); return `${p}-${String(daysIn(y, m)).padStart(2, "0")}`; };
export const nextPeriod = (p: string) => { const [y, m] = p.split("-").map(Number); return m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, "0")}`; };
export const prevPeriod = (p: string) => { const [y, m] = p.split("-").map(Number); return m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, "0")}`; };
export const periodLabel = (p: string) => new Date(`${p}-01T12:00:00Z`).toLocaleDateString("es-CO", { month: "long", year: "numeric", timeZone: "UTC" });

/** Meses de uso (con fracción por días) desde `start` hasta `through`, ambos incluidos. */
export function serviceMonths(start: string, through: string) {
  if (through < start) return 0;
  const [ys, ms, ds] = parts(start);
  const [yt, mt, dt] = parts(through);
  const dimS = daysIn(ys, ms);
  if (ys === yt && ms === mt) return (dt - ds + 1) / dimS;
  return (dimS - ds + 1) / dimS + (monthIdx(yt, mt) - monthIdx(ys, ms) - 1) + dt / daysIn(yt, mt);
}

type Depreciable = { inServiceDate: Date; cost: unknown; salvageValue: unknown; usefulLifeMonths: number; oneMonth: boolean };
export const depreciableBase = (a: Depreciable) => round2(Math.max(0, n(a.cost) - n(a.salvageValue)));

/** Depreciación acumulada que debería tener el activo al final del día `through` (AAAA-MM-DD). */
export function expectedAccumulated(a: Depreciable, through: string) {
  const base = depreciableBase(a);
  const start = ymd(a.inServiceDate);
  if (through < start || base <= 0) return 0;
  if (a.oneMonth) return base;
  const sm = serviceMonths(start, through);
  return round2(Math.min(base, (base * sm) / a.usefulLifeMonths));
}

export type ScheduleRow = { period: string; amount: number; accumulated: number; bookValue: number };
/** Tabla de depreciación proyectada mes a mes, desde el mes en que empieza a usarse hasta quedar depreciado (o la baja). */
export function schedule(a: Depreciable & { disposedAt?: Date | null }): ScheduleRow[] {
  const base = depreciableBase(a);
  const cost = n(a.cost);
  const rows: ScheduleRow[] = [];
  let p = periodOf(a.inServiceDate);
  const stop = a.disposedAt ? periodOf(a.disposedAt) : null;
  let prev = 0;
  for (let i = 0; i < a.usefulLifeMonths + 2 && base > 0; i++) {
    const through = stop === p ? ymd(a.disposedAt!) : periodEnd(p);
    const acc = expectedAccumulated(a, through);
    rows.push({ period: p, amount: round2(acc - prev), accumulated: acc, bookValue: round2(cost - acc) });
    prev = acc;
    if (acc >= base || stop === p) break;
    p = nextPeriod(p);
  }
  return rows;
}

/** Tope de menor cuantía: 50 UVT del año. */
export async function lowValueThreshold(ctx: ExecContext, year: number) {
  return 50 * (await orgUvt(ctx, year)).value;
}

// ───────────────────────────── Registro ─────────────────────────────

export type AssetInput = {
  name: string; categoryKey: string; acquisitionDate: string; inServiceDate: string; cost: number; salvageValue?: number;
  usefulLifeMonths?: number | null; oneMonth?: boolean; area?: string; location?: string; employeeId?: string | null;
  supplierId?: string | null; billId?: string | null; serial?: string; costCenter?: string; notes?: string;
  /** Contabilizar la compra: none | bank | payable | bill */
  acquisition?: string; journalId?: string | null;
  /** Cuenta de la que se reclasifica (modo bill): la de compras de la configuración o 5195 */
  reclassCode?: string | null;
};

async function optionalRef(db: Db, kind: "employee" | "supplier" | "bill", id: string | null | undefined) {
  const s = String(id ?? "").trim();
  if (!s) return null;
  const row = kind === "employee" ? await db.employee.findFirst({ where: { id: s }, select: { id: true } })
    : kind === "supplier" ? await db.supplier.findFirst({ where: { id: s }, select: { id: true } })
      : await db.bill.findFirst({ where: { id: s }, select: { id: true } });
  if (!row) throw new ValidationError({ [`${kind}Id`]: kind === "employee" ? "Responsable no encontrado" : kind === "supplier" ? "Proveedor no encontrado" : "Factura de proveedor no encontrada" });
  return row.id;
}

async function generalJournal(db: Db, type = "GENERAL") {
  return (await db.journal.findFirst({ where: { type, active: true }, orderBy: [{ code: "asc" }, { id: "asc" }], select: { id: true } }))?.id ?? null;
}

/** Cuenta de banco/caja de un diario (la configurada en Contabilidad; si no, la de bancos o caja). */
async function cashAccountOf(ctx: ExecContext, db: Db, setup: AccountingSetup, journalId: string) {
  const j = await db.journal.findFirst({ where: { id: journalId, type: { in: ["BANK", "CASH"] }, active: true }, select: { id: true, type: true } });
  if (!j) throw new ValidationError({ journalId: "Elige un banco o caja activo" });
  const code = setup.journalAccounts[j.id];
  if (code) {
    const acc = await db.account.findFirst({ where: { code, active: true }, select: { id: true } });
    if (acc) return { accountId: acc.id, journalId: j.id };
  }
  return { accountId: j.type === "CASH" ? setup.roles.cash.id : setup.roles.bank.id, journalId: j.id };
}

function assertOpen(setup: AccountingSetup, d: Date, field: string) {
  if (setup.lockDate && d.getTime() <= setup.lockDate.getTime()) {
    throw new ValidationError({ [field]: `El periodo contable está cerrado hasta el ${ymd(setup.lockDate)}. Usa una fecha posterior.` });
  }
}

export async function createAsset(ctx: ExecContext, d: AssetInput) {
  await ensureAccounting(ctx);
  await ensureCategories(ctx);
  const name = d.name.trim();
  if (!name) throw new ValidationError({ name: "Escribe el nombre del activo" });
  const cat = await ctx.db.fixedAssetCategory.findFirst({ where: { key: d.categoryKey } });
  if (!cat) throw new ValidationError({ categoryKey: "Elige la categoría" });
  if (!isYmd(d.acquisitionDate)) throw new ValidationError({ acquisitionDate: "Fecha de compra inválida" });
  if (!isYmd(d.inServiceDate)) throw new ValidationError({ inServiceDate: "Fecha de inicio de uso inválida" });
  if (d.inServiceDate < d.acquisitionDate) throw new ValidationError({ inServiceDate: "El activo no puede empezar a usarse antes de comprarlo" });
  if (d.acquisitionDate > todayKey()) throw new ValidationError({ acquisitionDate: "La fecha de compra no puede ser futura" });
  const cost = round2(n(d.cost));
  const salvage = round2(n(d.salvageValue));
  if (!Number.isFinite(cost) || cost <= 0) throw new ValidationError({ cost: "El costo debe ser mayor que cero" });
  if (!Number.isFinite(salvage) || salvage < 0 || salvage >= cost) throw new ValidationError({ salvageValue: "El valor residual va de 0 a menos que el costo" });
  const life = d.usefulLifeMonths ? Number(d.usefulLifeMonths) : cat.usefulLifeMonths;
  if (!Number.isInteger(life) || life < 1 || life > 1200) throw new ValidationError({ usefulLifeMonths: "La vida útil va de 1 a 1.200 meses" });
  const area = d.area === "sales" ? "sales" : "admin";
  const oneMonth = !!d.oneMonth;
  if (oneMonth) {
    const year = Number(d.acquisitionDate.slice(0, 4));
    const top = await lowValueThreshold(ctx, year);
    if (cost > top) throw new ValidationError({ oneMonth: `Solo los activos de menor cuantía (hasta 50 UVT: $${top.toLocaleString("es-CO")} en ${year}) se pueden depreciar en el mismo mes` });
  }
  const mode = d.acquisition && d.acquisition in ACQUISITION_MODES ? d.acquisition : "none";
  const [employeeId, supplierId, billId] = [
    await optionalRef(ctx.db, "employee", d.employeeId), await optionalRef(ctx.db, "supplier", d.supplierId), await optionalRef(ctx.db, "bill", d.billId),
  ];
  if (mode === "payable" && !supplierId) throw new ValidationError({ supplierId: "Elige el proveedor al que se le debe" });
  if (mode === "bill" && !billId) throw new ValidationError({ billId: "Elige la factura de proveedor donde se registró la compra" });

  return ctx.db.$transaction(async (t) => {
    const tx = t as unknown as Db;
    const setup = await loadSetup(ctx, tx);
    const acqDate = dayDate(d.acquisitionDate);
    if (mode !== "none") assertOpen(setup, acqDate, "acquisitionDate");
    const [assetAccountId, accumAccountId, expenseAccountId] = [
      await resolveAccount(ctx, tx, cat.assetCode), await resolveAccount(ctx, tx, cat.accumCode),
      await resolveAccount(ctx, tx, area === "sales" ? cat.expenseSalesCode : cat.expenseCode),
    ];
    const code = await nextNumber(tx, ctx.orgId, "AF", 4);
    const asset = await tx.fixedAsset.create({
      data: {
        organizationId: ctx.orgId, code, name: name.slice(0, 200), categoryKey: cat.key, acquisitionDate: acqDate, inServiceDate: dayDate(d.inServiceDate),
        cost, salvageValue: salvage, usefulLifeMonths: life, oneMonth, area, location: (d.location ?? "").trim().slice(0, 200),
        employeeId, supplierId, billId, serial: (d.serial ?? "").trim().slice(0, 100), costCenter: (d.costCenter ?? "").trim().slice(0, 100),
        notes: (d.notes ?? "").trim().slice(0, 2000), assetAccountId, accumAccountId, expenseAccountId, createdById: ctx.actorId,
      },
    });
    if (mode !== "none") {
      const supplier = supplierId ? await tx.supplier.findFirst({ where: { id: supplierId }, select: { name: true, taxId: true } }) : null;
      const p = { partnerName: supplier?.name ?? "", partnerNit: supplier?.taxId ?? "" };
      let credit: { accountId: string; journalId: string | null };
      let memo: string;
      if (mode === "bank") {
        if (!d.journalId) throw new ValidationError({ journalId: "Elige el banco o caja con que se pagó" });
        credit = await cashAccountOf(ctx, tx, setup, d.journalId);
        memo = `Compra de activo fijo ${code} ${name}`;
      } else if (mode === "payable") {
        credit = { accountId: setup.roles.payable.id, journalId: await generalJournal(tx, "PURCHASE") };
        memo = `Compra a crédito de activo fijo ${code} ${name}`;
      } else {
        const bill = await tx.bill.findFirst({ where: { id: billId! }, select: { number: true, status: true } });
        if (!bill || bill.status === "void") throw new ValidationError({ billId: "La factura de proveedor está anulada" });
        const from = d.reclassCode === "5195" ? await resolveAccount(ctx, tx, "5195") : setup.roles.purchases.id;
        credit = { accountId: from, journalId: await generalJournal(tx) };
        memo = `Reclasificación al activo fijo ${code} (factura ${bill.number})`;
      }
      const e = await postEntry(ctx, {
        date: acqDate, journalId: credit.journalId, reference: code, memo: memo.slice(0, 500), sourceType: "asset_acquisition", sourceId: asset.id,
        lines: [
          { accountId: assetAccountId, debit: cost, description: `${code} ${name}`, ...p },
          { accountId: credit.accountId, credit: cost, description: `${code} ${name}`, ...p },
        ],
      }, { db: tx, setup });
      await tx.fixedAsset.update({ where: { id: asset.id }, data: { acquisitionEntryId: e.id } });
      return { ...asset, acquisitionEntryId: e.id };
    }
    return asset;
  }, { timeout: 20_000 });
}

/** Datos descriptivos (siempre); vida útil, valor residual, área y menor cuantía solo si aún no tiene depreciación. */
export async function updateAsset(ctx: ExecContext, id: string, d: {
  name: string; location?: string; employeeId?: string | null; serial?: string; costCenter?: string; notes?: string;
  usefulLifeMonths?: number | null; salvageValue?: number | null; area?: string; oneMonth?: boolean;
}) {
  const a = await ctx.db.fixedAsset.findFirst({ where: { id } });
  if (!a) throw new ValidationError({ id: "Activo no encontrado" });
  if (a.status === "disposed") throw new ValidationError({ id: "El activo ya se dio de baja: no se modifica" });
  const name = d.name.trim();
  if (!name) throw new ValidationError({ name: "Escribe el nombre del activo" });
  const employeeId = await optionalRef(ctx.db, "employee", d.employeeId);
  const data: Record<string, unknown> = {
    name: name.slice(0, 200), location: (d.location ?? "").trim().slice(0, 200), employeeId, serial: (d.serial ?? "").trim().slice(0, 100),
    costCenter: (d.costCenter ?? "").trim().slice(0, 100), notes: (d.notes ?? "").trim().slice(0, 2000),
  };
  const touched = (d.usefulLifeMonths != null && d.usefulLifeMonths !== a.usefulLifeMonths) || (d.salvageValue != null && round2(d.salvageValue) !== n(a.salvageValue))
    || (d.area != null && d.area !== a.area) || (d.oneMonth != null && d.oneMonth !== a.oneMonth);
  if (touched) {
    const lines = await ctx.db.fixedAssetDepLine.count({ where: { assetId: a.id } });
    if (lines || n(a.accumulated) > 0) throw new ValidationError({ usefulLifeMonths: "El activo ya tiene depreciación registrada: la vida útil, el valor residual y el área ya no se cambian (revierte las corridas o registra un ajuste contable)." });
    const life = d.usefulLifeMonths ?? a.usefulLifeMonths;
    if (!Number.isInteger(life) || life < 1 || life > 1200) throw new ValidationError({ usefulLifeMonths: "La vida útil va de 1 a 1.200 meses" });
    const salvage = round2(d.salvageValue ?? n(a.salvageValue));
    if (salvage < 0 || salvage >= n(a.cost)) throw new ValidationError({ salvageValue: "El valor residual va de 0 a menos que el costo" });
    const oneMonth = d.oneMonth ?? a.oneMonth;
    if (oneMonth && !a.oneMonth) {
      const year = a.acquisitionDate.getUTCFullYear();
      const top = await lowValueThreshold(ctx, year);
      if (n(a.cost) > top) throw new ValidationError({ oneMonth: `Solo los activos de menor cuantía (hasta 50 UVT: $${top.toLocaleString("es-CO")} en ${year}) se deprecian en el mismo mes` });
    }
    Object.assign(data, { usefulLifeMonths: life, salvageValue: salvage, oneMonth });
    const area = d.area === "sales" ? "sales" : d.area === "admin" ? "admin" : a.area;
    if (area !== a.area) {
      const cat = await ctx.db.fixedAssetCategory.findFirst({ where: { key: a.categoryKey } });
      if (cat) data.expenseAccountId = await resolveAccount(ctx, ctx.db, area === "sales" ? cat.expenseSalesCode : cat.expenseCode);
      data.area = area;
    }
  }
  return ctx.db.fixedAsset.update({ where: { id: a.id }, data });
}

/** Borra un activo registrado por error: solo sin depreciación ni baja. Reversa el asiento de compra si lo tenía. */
export async function deleteAsset(ctx: ExecContext, id: string) {
  return ctx.db.$transaction(async (t) => {
    const tx = t as unknown as Db;
    await t.$queryRaw`SELECT pg_advisory_xact_lock(hashtext(${LOCK(ctx.orgId)}))::text`;
    const a = await tx.fixedAsset.findFirst({ where: { id } });
    if (!a) throw new ValidationError({ id: "Activo no encontrado" });
    if (a.status === "disposed") throw new ValidationError({ id: "El activo ya se dio de baja: no se borra" });
    if ((await tx.fixedAssetDepLine.count({ where: { assetId: a.id } })) || n(a.accumulated) > 0) {
      throw new ValidationError({ id: "El activo tiene depreciación registrada: no se borra. Si ya no existe, dale de baja." });
    }
    await reverseSourceEntry(ctx, tx, "asset_acquisition", a.id, { memo: `Activo ${a.code} borrado` });
    await tx.fixedAsset.delete({ where: { id: a.id } });
    return a;
  }, { timeout: 20_000 });
}

// ───────────────────────────── Depreciación mensual ─────────────────────────────

/** Última corrida y el mes que sigue (o, si nunca se ha corrido, el primer mes con activos en uso y periodo abierto). */
export async function runStatus(ctx: ExecContext) {
  const last = await ctx.db.fixedAssetDepRun.findFirst({ orderBy: { period: "desc" } });
  const current = todayKey().slice(0, 7);
  if (last) return { last, next: nextPeriod(last.period), current };
  const first = await ctx.db.fixedAsset.findFirst({ where: { status: "active" }, orderBy: { inServiceDate: "asc" }, select: { inServiceDate: true } });
  const lock = (await ctx.db.accountingConfig.findFirst({ select: { lockDate: true } }))?.lockDate ?? null;
  let next = first ? periodOf(first.inServiceDate) : current;
  if (lock && periodEnd(next) <= ymd(lock)) next = nextPeriod(periodOf(lock));
  if (next > current) next = current;
  return { last: null, next, current };
}

/** Lo que registraría la corrida del mes (sin guardar nada). */
async function computeRun(db: Db, period: string) {
  const end = periodEnd(period);
  const assets = await db.fixedAsset.findMany({ where: { status: "active", inServiceDate: { lte: dayDate(end) } }, orderBy: { code: "asc" } });
  return assets
    .map((a) => ({ asset: a, amount: round2(expectedAccumulated(a, end) - n(a.accumulated)) }))
    .filter((x) => x.amount > 0);
}

export async function previewRun(ctx: ExecContext, period: string) {
  if (!isPeriod(period)) throw new ValidationError({ period: "Mes inválido" });
  const rows = await computeRun(ctx.db, period);
  return { rows: rows.map((r) => ({ id: r.asset.id, code: r.asset.code, name: r.asset.name, amount: r.amount })), total: round2(rows.reduce((s, r) => s + r.amount, 0)) };
}

/**
 * Registra la depreciación del mes `period` (AAAA-MM): un asiento con una línea de gasto y una de depreciación
 * acumulada por activo. Una sola corrida por mes; la siguiente siempre es el mes siguiente a la última.
 */
export async function runDepreciation(ctx: ExecContext, period: string) {
  if (!isPeriod(period)) throw new ValidationError({ period: "Elige el mes (AAAA-MM)" });
  const current = todayKey().slice(0, 7);
  if (period > current) throw new ValidationError({ period: "No se deprecia un mes que aún no empieza" });
  await ensureAccounting(ctx);
  return ctx.db.$transaction(async (t) => {
    const tx = t as unknown as Db;
    await t.$queryRaw`SELECT pg_advisory_xact_lock(hashtext(${LOCK(ctx.orgId)}))::text`;
    const setup = await loadSetup(ctx, tx);
    const end = periodEnd(period);
    const date = dayDate(end);
    if (setup.lockDate && date.getTime() <= setup.lockDate.getTime()) {
      throw new ValidationError({ period: `El periodo contable está cerrado hasta el ${ymd(setup.lockDate)}: no se registra depreciación de ${periodLabel(period)}.` });
    }
    const last = await tx.fixedAssetDepRun.findFirst({ orderBy: { period: "desc" }, select: { period: true } });
    if (last) {
      if (period === last.period) throw new ValidationError({ period: `La depreciación de ${periodLabel(period)} ya está registrada` });
      if (period < last.period) {
        const exists = await tx.fixedAssetDepRun.findFirst({ where: { period }, select: { id: true } });
        throw new ValidationError({ period: exists ? `La depreciación de ${periodLabel(period)} ya está registrada` : `Ya se registró ${periodLabel(last.period)}: no se corren meses anteriores. Revierte las corridas posteriores si necesitas rehacerlo.` });
      }
      if (period !== nextPeriod(last.period)) throw new ValidationError({ period: `Primero registra ${periodLabel(nextPeriod(last.period))}: los meses se corren en orden` });
    }
    const rows = await computeRun(tx, period);
    const total = round2(rows.reduce((s, r) => s + r.amount, 0));
    const run = await tx.fixedAssetDepRun.create({ data: { organizationId: ctx.orgId, period, date, total, assetCount: rows.length, createdById: ctx.actorId } });
    if (rows.length) {
      await tx.fixedAssetDepLine.createMany({ data: rows.map((r) => ({ organizationId: ctx.orgId, runId: run.id, assetId: r.asset.id, amount: r.amount })) });
      const lines: EntryLineInput[] = rows.flatMap((r) => [
        { accountId: r.asset.expenseAccountId, debit: r.amount, description: `${r.asset.code} ${r.asset.name}`.slice(0, 200) },
        { accountId: r.asset.accumAccountId, credit: r.amount, description: `${r.asset.code} ${r.asset.name}`.slice(0, 200) },
      ]);
      const e = await postEntry(ctx, {
        date, journalId: await generalJournal(tx), reference: `DEP-${period}`, memo: `Depreciación de activos fijos · ${periodLabel(period)}`,
        sourceType: "asset_depreciation", sourceId: run.id, lines,
      }, { db: tx, setup });
      await tx.fixedAssetDepRun.update({ where: { id: run.id }, data: { entryId: e.id } });
      for (const r of rows) {
        const acc = round2(n(r.asset.accumulated) + r.amount);
        await tx.fixedAsset.update({
          where: { id: r.asset.id },
          data: { accumulated: acc, status: acc >= depreciableBase(r.asset) ? "fully_depreciated" : "active" },
        });
      }
      return { ...run, entryId: e.id };
    }
    return run;
  }, { timeout: 60_000 });
}

/** Revierte la última corrida (reversa su asiento y devuelve la depreciación acumulada de cada activo). */
export async function revertLastRun(ctx: ExecContext, runId: string) {
  return ctx.db.$transaction(async (t) => {
    const tx = t as unknown as Db;
    await t.$queryRaw`SELECT pg_advisory_xact_lock(hashtext(${LOCK(ctx.orgId)}))::text`;
    const run = await tx.fixedAssetDepRun.findFirst({ where: { id: runId }, include: { lines: { include: { asset: true } } } });
    if (!run) throw new ValidationError({ id: "Corrida no encontrada" });
    const last = await tx.fixedAssetDepRun.findFirst({ orderBy: { period: "desc" }, select: { id: true, period: true } });
    if (last?.id !== run.id) throw new ValidationError({ id: `Solo se revierte la última corrida (${last ? periodLabel(last.period) : "—"})` });
    const setup = await loadSetup(ctx, tx);
    if (setup.lockDate && run.date.getTime() <= setup.lockDate.getTime()) {
      throw new ValidationError({ id: `El periodo contable está cerrado hasta el ${ymd(setup.lockDate)}: esta depreciación ya no se revierte` });
    }
    const gone = run.lines.find((l) => l.asset.status === "disposed");
    if (gone) throw new ValidationError({ id: `El activo ${gone.asset.code} ya se dio de baja después de esta corrida: no se revierte` });
    await reverseSourceEntry(ctx, tx, "asset_depreciation", run.id, { memo: `Corrida de depreciación ${run.period} revertida` });
    for (const l of run.lines) {
      const acc = round2(Math.max(0, n(l.asset.accumulated) - n(l.amount)));
      await tx.fixedAsset.update({ where: { id: l.assetId }, data: { accumulated: acc, status: acc >= depreciableBase(l.asset) ? "fully_depreciated" : "active" } });
    }
    await tx.fixedAssetDepRun.delete({ where: { id: run.id } });
    await audit({ ...ctx, db: tx }, "revert", "fixed_asset_run", run.id, { period: run.period, total: n(run.total) });
    return run;
  }, { timeout: 60_000 });
}

// ───────────────────────────── Baja o venta ─────────────────────────────

export type DisposalInput = {
  date: string; reason: string; proceeds?: number;
  /** Dónde entra lo recibido: bank (diario de banco/caja) | receivable (1380 deudores varios) */
  proceedsTo?: string; journalId?: string | null;
};

/** Valores de la baja a una fecha (para la vista previa y para el asiento). */
export function disposalNumbers(a: Depreciable & { accumulated: unknown }, date: string, proceeds: number) {
  const catchUp = round2(Math.max(0, expectedAccumulated(a, date) - n(a.accumulated)));
  const accumulated = round2(n(a.accumulated) + catchUp);
  const bookValue = round2(n(a.cost) - accumulated);
  return { catchUp, accumulated, bookValue, result: round2(proceeds - bookValue) };
}

export async function disposeAsset(ctx: ExecContext, id: string, d: DisposalInput) {
  if (!isYmd(d.date)) throw new ValidationError({ date: "Fecha inválida" });
  if (d.date > todayKey()) throw new ValidationError({ date: "La fecha de la baja no puede ser futura" });
  const reason = d.reason.trim();
  if (!reason) throw new ValidationError({ reason: "Escribe el motivo (venta, daño, robo, obsolescencia…)" });
  const proceeds = round2(n(d.proceeds));
  if (!Number.isFinite(proceeds) || proceeds < 0) throw new ValidationError({ proceeds: "El valor recibido no puede ser negativo" });
  await ensureAccounting(ctx);
  return ctx.db.$transaction(async (t) => {
    const tx = t as unknown as Db;
    await t.$queryRaw`SELECT pg_advisory_xact_lock(hashtext(${LOCK(ctx.orgId)}))::text`;
    const a = await tx.fixedAsset.findFirst({ where: { id } });
    if (!a) throw new ValidationError({ id: "Activo no encontrado" });
    if (a.status === "disposed") throw new ValidationError({ id: "El activo ya se dio de baja" });
    if (d.date < ymd(a.acquisitionDate)) throw new ValidationError({ date: "La baja no puede ser anterior a la compra" });
    const setup = await loadSetup(ctx, tx);
    const date = dayDate(d.date);
    assertOpen(setup, date, "date");
    const later = await tx.fixedAssetDepLine.findFirst({ where: { assetId: a.id, run: { period: { gt: periodOf(d.date) } } }, include: { run: { select: { period: true } } } });
    if (later) throw new ValidationError({ date: `Ya se registró depreciación de ${periodLabel(later.run.period)} para este activo: usa una fecha de baja de ese mes o posterior, o revierte esas corridas.` });
    const k = disposalNumbers(a, d.date, proceeds);
    const desc = `${a.code} ${a.name}`.slice(0, 200);
    const lines: EntryLineInput[] = [
      { accountId: a.expenseAccountId, debit: k.catchUp, description: `Depreciación hasta la baja · ${desc}` },
      { accountId: a.accumAccountId, credit: k.catchUp, description: `Depreciación hasta la baja · ${desc}` },
      { accountId: a.accumAccountId, debit: k.accumulated, description: `Retiro depreciación acumulada · ${desc}` },
      { accountId: a.assetAccountId, credit: n(a.cost), description: `Retiro del costo · ${desc}` },
    ];
    let journalId = await generalJournal(tx);
    if (proceeds > 0) {
      if (d.proceedsTo === "receivable") {
        lines.push({ accountId: await resolveAccount(ctx, tx, "1380", "proceedsTo"), debit: proceeds, description: `Venta · ${desc}` });
      } else {
        if (!d.journalId) throw new ValidationError({ journalId: "Elige el banco o caja donde entró el dinero" });
        const c = await cashAccountOf(ctx, tx, setup, d.journalId);
        journalId = c.journalId;
        lines.push({ accountId: c.accountId, debit: proceeds, description: `Venta · ${desc}` });
      }
    }
    if (k.result > 0) lines.push({ accountId: await resolveAccount(ctx, tx, "4245"), credit: k.result, description: `Utilidad en venta · ${desc}` });
    if (k.result < 0) lines.push({ accountId: await resolveAccount(ctx, tx, "5310"), debit: -k.result, description: `${proceeds > 0 ? "Pérdida en venta" : "Pérdida por retiro"} · ${desc}` });
    const e = await postEntry(ctx, {
      date, journalId, reference: a.code, memo: `${proceeds > 0 ? "Venta" : "Baja"} del activo fijo ${a.code} ${a.name} · ${reason}`.slice(0, 500),
      sourceType: "asset_disposal", sourceId: a.id, lines,
    }, { db: tx, setup });
    const claimed = await tx.fixedAsset.updateMany({
      where: { id: a.id, status: { not: "disposed" } },
      data: { status: "disposed", accumulated: k.accumulated, disposedAt: date, disposalReason: reason.slice(0, 500), disposalProceeds: proceeds, disposalEntryId: e.id },
    });
    if (claimed.count !== 1) throw new ValidationError({ id: "Otra persona modificó el activo. Recarga." });
    return { entryId: e.id, ...k };
  }, { timeout: 20_000 });
}

// ───────────────────────────── Consultas ─────────────────────────────

export type AssetFilters = { q?: string; category?: string; status?: string };

export async function listAssets(ctx: ExecContext, f: AssetFilters = {}) {
  const q = (f.q ?? "").trim();
  return ctx.db.fixedAsset.findMany({
    where: {
      ...(f.category ? { categoryKey: f.category } : {}),
      ...(f.status && f.status in ASSET_STATUS ? { status: f.status } : {}),
      ...(q ? { OR: [{ code: { contains: q, mode: "insensitive" as const } }, { name: { contains: q, mode: "insensitive" as const } }, { serial: { contains: q, mode: "insensitive" as const } }, { location: { contains: q, mode: "insensitive" as const } }] } : {}),
    },
    orderBy: { code: "asc" },
    take: 2000,
  });
}

/** Totales por categoría: costo, depreciación acumulada y valor en libros (los dados de baja no suman). */
export function totalsByCategory(rows: { categoryKey: string; cost: unknown; accumulated: unknown; status: string }[]) {
  const map = new Map<string, { count: number; cost: number; accumulated: number; book: number }>();
  for (const r of rows) {
    if (r.status === "disposed") continue;
    const t = map.get(r.categoryKey) ?? { count: 0, cost: 0, accumulated: 0, book: 0 };
    t.count += 1; t.cost = round2(t.cost + n(r.cost)); t.accumulated = round2(t.accumulated + n(r.accumulated)); t.book = round2(t.cost - t.accumulated);
    map.set(r.categoryKey, t);
  }
  return map;
}
