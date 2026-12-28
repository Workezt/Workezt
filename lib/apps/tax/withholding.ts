import { parseDateKey } from "@/lib/core/parse";
import type { ExecContext } from "@/lib/core/context";
import { emitEvent } from "@/lib/core/events";
import { ValidationError } from "../crm";
import { orgProfile, partnerProfile } from "./fiscal";
import { taxConfig } from "./config";

/**
 * Retenciones: en la fuente (renta), IVA y ICA.
 * - En compras (bill) la empresa es agente retenedor: la retención reduce lo que se le paga al proveedor
 *   y queda como pasivo (2365 / 2367 / 2368) hasta declararla (formulario 350 y declaración de ICA).
 * - En ventas (invoice) el cliente retiene a la empresa: reduce la cartera y queda como anticipo de impuestos (1355).
 * La tabla es configurable por empresa: el Decreto 572 de 2025 cambió bases (fue suspendido por el Consejo de
 * Estado el 7-may-2026 y la suspensión se revocó con efectos desde el 1-jul-2026); se dejan las dos tablas para
 * que el contador elija la que aplique.
 */

const n = (v: unknown) => Number(v ?? 0);
const r2 = (v: number) => Math.round(v * 100) / 100;

/** Valor de la UVT por año (Resolución DIAN 000193 de 2024 → 2025; Resolución 000238 de 2025 → 2026; Resolución 000045 de 2026 → 2027). */
export const UVT: Record<number, number> = { 2025: 49_799, 2026: 52_374, 2027: 55_673 };
/** UVT del año: la que fijó la empresa (Impuestos → Retenciones) o la oficial que trae Workezt; si no hay, la del último año conocido. */
export function uvtFor(year: number, overrides: Record<string, number> = {}) {
  if (overrides[String(year)] > 0) return { value: overrides[String(year)], year, official: true, custom: true };
  if (UVT[year]) return { value: UVT[year], year, official: true, custom: false };
  const known = { ...UVT, ...Object.fromEntries(Object.entries(overrides).map(([y, v]) => [Number(y), v])) } as Record<number, number>;
  const years = Object.keys(known).map(Number);
  const last = Math.max(...years.filter((y) => y <= year), Math.min(...years));
  return { value: known[last], year: last, official: false, custom: false };
}

/** UVT del año con los valores configurados por la empresa. */
export async function orgUvt(ctx: ExecContext, year: number) {
  return uvtFor(year, (await taxConfig(ctx)).uvt);
}

export type ConceptSeed = { kind: "RTEFTE" | "RTEIVA" | "RTEICA"; code: string; name: string; baseUvt: number; rate: number; rateNonDeclarant?: number; accountCode: string; active?: boolean };

const IVA_ACC = "2367";
const FTE_ACC = "2365";
const ICA_ACC = "2368";

/** Tabla con las bases del Decreto 572 de 2025 (vigente desde el 1-jun-2025; ver nota arriba). */
export const TABLE_572: ConceptSeed[] = [
  { kind: "RTEFTE", code: "COMPRAS", name: "Compras generales", baseUvt: 10, rate: 2.5, rateNonDeclarant: 3.5, accountCode: FTE_ACC },
  { kind: "RTEFTE", code: "SERVICIOS", name: "Servicios generales", baseUvt: 2, rate: 4, rateNonDeclarant: 6, accountCode: FTE_ACC },
  { kind: "RTEFTE", code: "HONORARIOS_PJ", name: "Honorarios y comisiones – persona jurídica", baseUvt: 0, rate: 11, accountCode: FTE_ACC },
  { kind: "RTEFTE", code: "HONORARIOS_PN", name: "Honorarios y comisiones – persona natural", baseUvt: 0, rate: 10, rateNonDeclarant: 10, accountCode: FTE_ACC },
  { kind: "RTEFTE", code: "ARREND_INMUEBLES", name: "Arrendamiento de bienes inmuebles", baseUvt: 10, rate: 3.5, accountCode: FTE_ACC },
  { kind: "RTEFTE", code: "ARREND_MUEBLES", name: "Arrendamiento de bienes muebles", baseUvt: 0, rate: 4, accountCode: FTE_ACC },
  { kind: "RTEFTE", code: "TRANSP_CARGA", name: "Transporte nacional de carga", baseUvt: 2, rate: 1, accountCode: FTE_ACC },
  { kind: "RTEFTE", code: "TRANSP_PASAJEROS", name: "Transporte nacional de pasajeros (terrestre)", baseUvt: 10, rate: 3.5, accountCode: FTE_ACC },
  { kind: "RTEFTE", code: "TEMPORALES", name: "Servicios temporales de empleo (sobre AIU)", baseUvt: 2, rate: 1, accountCode: FTE_ACC },
  { kind: "RTEFTE", code: "ASEO_VIGILANCIA", name: "Aseo y vigilancia (sobre AIU)", baseUvt: 2, rate: 2, accountCode: FTE_ACC },
  { kind: "RTEFTE", code: "HOTELES", name: "Hoteles y restaurantes", baseUvt: 2, rate: 3.5, accountCode: FTE_ACC },
  { kind: "RTEFTE", code: "AGRICOLAS", name: "Productos agrícolas o pecuarios sin procesar", baseUvt: 70, rate: 1.5, accountCode: FTE_ACC },
  { kind: "RTEFTE", code: "COMBUSTIBLES", name: "Combustibles derivados del petróleo", baseUvt: 0, rate: 0.1, accountCode: FTE_ACC },
  { kind: "RTEIVA", code: "RETEIVA", name: "Retención de IVA (15 % del IVA)", baseUvt: 0, rate: 15, accountCode: IVA_ACC },
  // ICA: la tarifa y la base las fija cada municipio; quedan inactivas hasta que se configuren.
  { kind: "RTEICA", code: "ICA_COMPRAS", name: "ReteICA compras (tarifa del municipio)", baseUvt: 27, rate: 0, accountCode: ICA_ACC, active: false },
  { kind: "RTEICA", code: "ICA_SERVICIOS", name: "ReteICA servicios (tarifa del municipio)", baseUvt: 4, rate: 0, accountCode: ICA_ACC, active: false },
];

/** Bases que regían antes del Decreto 572 de 2025 (las que aplican mientras esté suspendido). */
const BEFORE_572: Record<string, number> = { COMPRAS: 27, SERVICIOS: 4, ARREND_INMUEBLES: 27, TRANSP_CARGA: 4, TRANSP_PASAJEROS: 27, TEMPORALES: 4, ASEO_VIGILANCIA: 4, HOTELES: 4, AGRICOLAS: 92 };
export const TABLE_BEFORE_572: ConceptSeed[] = TABLE_572.map((c) => (c.code in BEFORE_572 ? { ...c, baseUvt: BEFORE_572[c.code] } : c));

export const TABLES = { "572": { label: "Decreto 572 de 2025", rows: TABLE_572 }, before: { label: "Tabla anterior al Decreto 572", rows: TABLE_BEFORE_572 } } as const;

export const KIND_LABEL: Record<string, string> = { RTEFTE: "Retención en la fuente", RTEIVA: "Retención de IVA", RTEICA: "Retención de ICA" };

/** Cuentas que usan las retenciones (se crean si el plan de cuentas no las tiene). */
const TAX_ACCOUNTS: [string, string, string][] = [
  ["2365", "Retención en la fuente", "LIABILITY"],
  ["2367", "Impuesto a las ventas retenido", "LIABILITY"],
  ["2368", "Impuesto de industria y comercio retenido", "LIABILITY"],
  ["1355", "Anticipo de impuestos y contribuciones", "ASSET"],
];

export async function ensureTaxAccounts(ctx: ExecContext) {
  const have = new Set((await ctx.db.account.findMany({ where: { code: { in: TAX_ACCOUNTS.map((a) => a[0]) } }, select: { code: true } })).map((a) => a.code));
  const missing = TAX_ACCOUNTS.filter(([code]) => !have.has(code));
  if (missing.length) await ctx.db.account.createMany({ data: missing.map(([code, name, type]) => ({ organizationId: ctx.orgId, code, name, type })), skipDuplicates: true });
}

/** Siembra los conceptos (idempotente: solo agrega los que faltan). */
export async function ensureConcepts(ctx: ExecContext) {
  if ((await ctx.db.withholdingConcept.count()) > 0) return;
  await ctx.db.withholdingConcept.createMany({
    data: TABLE_572.map((c, i) => ({ organizationId: ctx.orgId, kind: c.kind, code: c.code, name: c.name, baseUvt: c.baseUvt, rate: c.rate, rateNonDeclarant: c.rateNonDeclarant ?? null, accountCode: c.accountCode, active: c.active ?? true, sort: i })),
    skipDuplicates: true,
  });
}

/** Cambia las bases de los conceptos a una de las dos tablas (no toca tarifas de ICA ni conceptos propios). */
export async function applyTable(ctx: ExecContext, table: keyof typeof TABLES) {
  await ensureConcepts(ctx);
  for (const c of TABLES[table].rows) {
    if (c.kind === "RTEICA") continue;
    await ctx.db.withholdingConcept.updateMany({ where: { kind: c.kind, code: c.code }, data: { baseUvt: c.baseUvt, rate: c.rate, rateNonDeclarant: c.rateNonDeclarant ?? null } });
  }
}

export async function saveConcept(ctx: ExecContext, d: { id?: string; kind: string; code: string; name: string; baseUvt: number; rate: number; rateNonDeclarant?: number | null; accountCode: string; active: boolean }) {
  const errors: Record<string, string> = {};
  if (!KIND_LABEL[d.kind]) errors.kind = "Tipo inválido";
  const code = d.code.trim().toUpperCase().replace(/\s+/g, "_");
  if (!code) errors.code = "Escribe un código";
  if (!d.name.trim()) errors.name = "Escribe el nombre";
  if (!Number.isFinite(d.baseUvt) || d.baseUvt < 0) errors.baseUvt = "Base inválida";
  if (!Number.isFinite(d.rate) || d.rate < 0 || d.rate > 100) errors.rate = "Tarifa inválida";
  if (d.rateNonDeclarant != null && (!Number.isFinite(d.rateNonDeclarant) || d.rateNonDeclarant < 0 || d.rateNonDeclarant > 100)) errors.rateNonDeclarant = "Tarifa inválida";
  if (d.active && d.rate === 0) errors.rate = "Un concepto activo necesita tarifa";
  // La tarifa de ICA la publican los municipios «por mil»; aquí va en porcentaje (9,66 por mil = 0,966 %). Ninguna pasa de 2 %.
  if (d.kind === "RTEICA" && d.rate > 2) errors.rate = `La tarifa de ReteICA va en porcentaje: ${d.rate} por mil se escribe ${Math.round(d.rate * 100) / 1000} %`;
  if (!(await ctx.db.account.findFirst({ where: { code: d.accountCode } }))) errors.accountCode = "Esa cuenta no existe en el plan de cuentas";
  if (Object.keys(errors).length) throw new ValidationError(errors);
  const data = { kind: d.kind, code, name: d.name.trim(), baseUvt: d.baseUvt, rate: d.rate, rateNonDeclarant: d.rateNonDeclarant ?? null, accountCode: d.accountCode, active: d.active };
  const dup = await ctx.db.withholdingConcept.findFirst({ where: { kind: d.kind, code, ...(d.id ? { id: { not: d.id } } : {}) } });
  if (dup) throw new ValidationError({ code: "Ya existe un concepto con ese código" });
  return d.id ? ctx.db.withholdingConcept.update({ where: { id: d.id }, data }) : ctx.db.withholdingConcept.create({ data: { organizationId: ctx.orgId, ...data } });
}

// ───────────────────────────── Cálculo ─────────────────────────────

type Concept = { id: string; kind: string; code: string; name: string; baseUvt: unknown; rate: unknown; rateNonDeclarant: unknown; accountCode: string; active: boolean };
type Party = { personType: string; vatRegime: string; responsibilities: string[]; incomeDeclarant: boolean };
/** La empresa compradora: además del RUT, si es agente de ReteICA y (persona natural) agente de retención en la fuente. */
type Buyer = Party & { icaAgent?: boolean; naturalAgent?: boolean };
export type Line = { amount: number; tax: number; service: boolean };
export type Proposed = { kind: string; conceptId: string; conceptName: string; base: number; rate: number; amount: number; accountCode: string };

/**
 * Calcula las retenciones de una compra. Reglas:
 * - Retención en la fuente: no a autorretenedores (O-15) ni al régimen simple (art. 911 E.T.); el concepto sale del
 *   proveedor o, si no tiene, de compras/servicios según la línea. Se aplica si el valor del grupo llega a la base.
 * - ReteIVA (15 %): si la empresa es gran contribuyente (O-13) o agente de retención de IVA (O-23) y el proveedor
 *   es responsable de IVA y no es gran contribuyente; usa la misma base mínima del concepto de renta.
 * - ReteICA: solo si la empresa es agente de retención de ICA en su municipio (Impuestos → Empresa), con el concepto
 *   activo (tarifa del municipio) y su propia base.
 * - Una persona natural practica retención en la fuente solo si está marcada como agente (art. 368-2 E.T.).
 * - Base mínima por operación, no por factura (`prior`): una compra que se factura por partes (varias facturas de la
 *   misma orden) se mide completa. Regla exacta, por grupo (concepto de compras o de servicios, o el concepto fijo
 *   del proveedor): si lo de esta factura + lo de las facturas anteriores no anuladas de la misma orden (mismo
 *   grupo, antes de IVA) llega a la base, se retiene sobre el valor de ESTA factura (y su IVA). Lo de las facturas
 *   anteriores no se vuelve a retener aquí: si quedaron por debajo de la base y sin retención, el ajuste de lo
 *   anterior se hace a mano en la factura que cruza la base («Fijar retenciones a mano»).
 */
export function computeWithholdings(o: { buyer: Buyer; seller: Party; concepts: Concept[]; defaultConceptId?: string | null; lines: Line[]; uvt: number; prior?: Line[] }): Proposed[] {
  const active = o.concepts.filter((c) => c.active);
  const by = (kind: string, code: string) => active.find((c) => c.kind === kind && c.code === code);
  const out: Proposed[] = [];
  // Régimen simple: no practica retenciones en la fuente salvo las laborales (art. 911 E.T.)
  const buyerSimple = o.buyer.vatRegime === "SIMPLE" || o.buyer.responsibilities.includes("O-47");
  const buyerAgent = !buyerSimple && (o.buyer.personType === "JURIDICA" || o.buyer.responsibilities.includes("O-13") || o.buyer.naturalAgent === true);
  const sellerExempt = o.seller.responsibilities.includes("O-15") || o.seller.vatRegime === "SIMPLE" || o.seller.responsibilities.includes("O-47");
  const fixed = o.defaultConceptId ? active.find((c) => c.id === o.defaultConceptId && c.kind === "RTEFTE") : undefined;
  const prior = o.prior ?? [];
  const groups = fixed
    ? [{ concept: fixed, lines: o.lines, prior, service: o.lines.some((l) => l.service) }]
    : [true, false].map((service) => ({ concept: by("RTEFTE", service ? "SERVICIOS" : "COMPRAS"), lines: o.lines.filter((l) => l.service === service), prior: prior.filter((l) => l.service === service), service }));
  const nonDecl = o.seller.personType === "NATURAL" && !o.seller.incomeDeclarant;
  const buyerIvaAgent = o.buyer.responsibilities.includes("O-13") || o.buyer.responsibilities.includes("O-23");
  // A un gran contribuyente no se le retiene IVA (solo lo hacen las entidades del Estado, art. 437-2 E.T.)
  const sellerIva = o.seller.vatRegime === "RESPONSABLE_IVA" && !o.seller.responsibilities.includes("O-13");
  const reteIva = by("RTEIVA", "RETEIVA");
  for (const g of groups) {
    const base = r2(g.lines.reduce((s, l) => s + l.amount, 0));
    const tax = r2(g.lines.reduce((s, l) => s + l.tax, 0));
    if (!(base > 0) || !g.concept) continue;
    // La operación completa: esta factura más las anteriores de la misma orden
    const operation = r2(base + g.prior.reduce((s, l) => s + l.amount, 0));
    const reaches = operation >= n(g.concept.baseUvt) * o.uvt;
    if (buyerAgent && !sellerExempt && reaches) {
      const rate = nonDecl && g.concept.rateNonDeclarant != null ? n(g.concept.rateNonDeclarant) : n(g.concept.rate);
      out.push({ kind: "RTEFTE", conceptId: g.concept.id, conceptName: g.concept.name, base, rate, amount: Math.round((base * rate) / 100), accountCode: g.concept.accountCode });
    }
    if (reteIva && buyerIvaAgent && sellerIva && tax > 0 && reaches) {
      out.push({ kind: "RTEIVA", conceptId: reteIva.id, conceptName: reteIva.name, base: tax, rate: n(reteIva.rate), amount: Math.round((tax * n(reteIva.rate)) / 100), accountCode: reteIva.accountCode });
    }
    const ica = by("RTEICA", g.service ? "ICA_SERVICIOS" : "ICA_COMPRAS");
    if (o.buyer.icaAgent === true && ica && n(ica.rate) > 0 && operation >= n(ica.baseUvt) * o.uvt) {
      out.push({ kind: "RTEICA", conceptId: ica.id, conceptName: ica.name, base, rate: n(ica.rate), amount: Math.round((base * n(ica.rate)) / 100), accountCode: ica.accountCode });
    }
  }
  return out.filter((w) => w.amount > 0);
}

/** Propuesta para una factura de proveedor según el RUT de la empresa y del proveedor. */
export async function proposeForBill(ctx: ExecContext, billId: string) {
  await ensureConcepts(ctx);
  const bill = await ctx.db.bill.findUniqueOrThrow({ where: { id: billId }, include: { supplier: true, lines: true } });
  const [org, seller, concepts, cfg] = await Promise.all([
    orgProfile(ctx),
    partnerProfile(ctx, "supplier", bill.supplierId, { name: bill.supplier.name, taxId: bill.supplier.taxId, email: bill.supplier.email }),
    ctx.db.withholdingConcept.findMany({ orderBy: { sort: "asc" } }),
    taxConfig(ctx),
  ]);
  // Facturas anteriores (no anuladas) de la misma orden: la base mínima se mide sobre la operación completa.
  // «Anterior» = fecha de la factura más temprana; con la misma fecha, la registrada antes (consecutivo).
  const siblings = bill.purchaseOrderId
    ? (await ctx.db.bill.findMany({ where: { purchaseOrderId: bill.purchaseOrderId, id: { not: bill.id }, status: { not: "void" } }, include: { lines: true } }))
      .filter((b) => b.issuedAt < bill.issuedAt || (b.issuedAt.getTime() === bill.issuedAt.getTime() && b.number.localeCompare(bill.number, "en", { numeric: true }) < 0))
    : [];
  const allLines = [...bill.lines, ...siblings.flatMap((b) => b.lines)];
  const services = new Set((await ctx.db.product.findMany({ where: { id: { in: allLines.map((l) => l.productId ?? "") }, kind: "SERVICE" }, select: { id: true } })).map((p) => p.id));
  // Una línea sin producto es una compra de bienes, salvo que en la orden se haya marcado como servicio
  const freeIds = allLines.filter((l) => !l.productId && l.purchaseOrderLineId).map((l) => l.purchaseOrderLineId!);
  const freeService = new Set(freeIds.length ? (await ctx.db.purchaseOrderLine.findMany({ where: { id: { in: freeIds }, isService: true, order: { organizationId: ctx.orgId } }, select: { id: true } })).map((l) => l.id) : []);
  const toLine = (l: (typeof allLines)[number]): Line => ({
    amount: n(l.subtotal), tax: r2((n(l.subtotal) * n(l.taxRate)) / 100),
    service: l.productId ? services.has(l.productId) : !!l.purchaseOrderLineId && freeService.has(l.purchaseOrderLineId),
  });
  const lines = bill.lines.map(toLine);
  const prior = siblings.flatMap((b) => b.lines).map(toLine);
  // El año de la UVT es el de la factura del proveedor, no el día en que se registró
  const billYear = Number(billDate(bill).toLocaleDateString("en-CA", { timeZone: "America/Bogota" }).slice(0, 4));
  const uvt = await orgUvt(ctx, billYear);
  const gaps: string[] = [];
  if (!org) gaps.push("Faltan los datos tributarios de la empresa (Impuestos → Empresa): sin ellos no se calculan retenciones.");
  if (!seller.saved) gaps.push("El proveedor no tiene datos tributarios: se asumió persona jurídica responsable de IVA.");
  if (!uvt.official) gaps.push(`No hay UVT para ${billYear}; se usó la de ${uvt.year}. Regístrala en Impuestos → Retenciones.`);
  if (org && concepts.some((c) => c.kind === "RTEICA" && c.active && n(c.rate) > 0) && !cfg.agent.reteIca) gaps.push("La ReteICA está configurada pero la empresa no está marcada como agente de retención de ICA (Impuestos → Empresa): no se practicó.");
  const buyer = org ? { ...org, icaAgent: cfg.agent.reteIca, naturalAgent: cfg.agent.naturalPerson } : null;
  const proposed = buyer ? computeWithholdings({ buyer, seller, concepts, defaultConceptId: seller.defaultConceptId, lines, prior, uvt: uvt.value }) : [];
  return { bill, seller, proposed, gaps, uvt };
}

type Manual = { conceptId: string; base: number };

/** Guarda las retenciones de la compra (reemplaza las anteriores) y ajusta el saldo por pagar. */
export async function setBillWithholdings(ctx: ExecContext, billId: string, manual?: Manual[]) {
  const { bill, seller, proposed } = await proposeForBill(ctx, billId);
  if (bill.status !== "posted") throw new ValidationError({ status: "Solo se ajustan retenciones de facturas por pagar" });
  // Un pago anulado queda en 0 y no cuenta
  if (await ctx.db.payment.count({ where: { billId, amount: { gt: 0 } } })) throw new ValidationError({ status: "La factura ya tiene pagos: anula el pago antes de cambiar las retenciones" });
  let rows = proposed;
  if (manual) {
    const concepts = await ctx.db.withholdingConcept.findMany({ where: { id: { in: manual.map((m) => m.conceptId) } } });
    rows = manual.map((m) => {
      const c = concepts.find((x) => x.id === m.conceptId);
      if (!c) throw new ValidationError({ conceptId: "Concepto inválido" });
      if (!Number.isFinite(m.base) || m.base <= 0) throw new ValidationError({ base: "Base inválida" });
      const nonDecl = seller.personType === "NATURAL" && !seller.incomeDeclarant;
      const rate = nonDecl && c.rateNonDeclarant != null ? n(c.rateNonDeclarant) : n(c.rate);
      return { kind: c.kind, conceptId: c.id, conceptName: c.name, base: r2(m.base), rate, amount: Math.round((m.base * rate) / 100), accountCode: c.accountCode };
    });
  }
  const total = rows.reduce((s, w) => s + w.amount, 0);
  if (total >= n(bill.total)) throw new ValidationError({ base: "Las retenciones no pueden igualar o superar el total de la factura" });
  const old = await ctx.db.withholding.findMany({ where: { sourceType: "bill", sourceId: billId } });
  const before = old.reduce((s, w) => s + n(w.amount), 0);
  const balance = r2(n(bill.balance) + before - total);
  if (balance < 0) throw new ValidationError({ base: "Las retenciones superan lo que queda por pagar después de las notas crédito: escribe la base ya descontadas las notas" });
  await ctx.db.$transaction(async (tx) => {
    const claimed = await tx.bill.updateMany({ where: { id: bill.id, balance: bill.balance, status: "posted" }, data: { balance } });
    if (claimed.count !== 1) throw new ValidationError({ status: "La factura cambió. Recarga antes de continuar." });
    await tx.withholding.deleteMany({ where: { sourceType: "bill", sourceId: billId } });
    if (rows.length) await tx.withholding.createMany({ data: rows.map((w) => ({
      organizationId: ctx.orgId, sourceType: "bill", sourceId: billId, kind: w.kind, conceptId: w.conceptId, conceptName: w.conceptName,
      base: w.base, rate: w.rate, amount: w.amount, partnerName: seller.legalName || bill.supplier.name, partnerIdNumber: seller.idNumber, date: dayOf(billDate(bill)),
    })) });
  });
  await emitEvent(ctx, "WithholdingApplied", "bill", bill.id, { number: bill.number, total });
  return { rows, total, balance };
}

/**
 * Retención que el cliente le practicó a la empresa sobre una factura de venta (según su certificado o el pago).
 * Fecha: la del certificado si se escribe; si no, la de la factura (no la del día en que se registra: una retención
 * de una factura de marzo registrada en mayo es del bimestre de marzo en el IVA y en la renta).
 */
export async function addCustomerWithholding(ctx: ExecContext, invoiceId: string, d: { kind: string; base: number; rate: number; conceptName?: string; date?: string }) {
  const inv = await ctx.db.invoice.findUniqueOrThrow({ where: { id: invoiceId }, include: { customer: true } });
  if (inv.status !== "issued" || inv.type === "OUT_REFUND") throw new ValidationError({ status: "Solo se registran retenciones en facturas pendientes de pago" });
  if (!KIND_LABEL[d.kind]) throw new ValidationError({ kind: "Tipo inválido" });
  if (!Number.isFinite(d.base) || d.base <= 0) throw new ValidationError({ base: "Base inválida" });
  if (!Number.isFinite(d.rate) || d.rate <= 0 || d.rate > 100) throw new ValidationError({ rate: "Tarifa inválida" });
  if (d.date && parseDateKey(d.date) !== d.date) throw new ValidationError({ date: "Fecha inválida" });
  if (d.date && d.date > new Date().toLocaleDateString("en-CA", { timeZone: "America/Bogota" })) throw new ValidationError({ date: "La fecha del certificado no puede ser futura" });
  const date = d.date ? new Date(`${d.date}T00:00:00.000Z`) : dayOf(inv.issuedAt);
  const amount = Math.round((d.base * d.rate) / 100);
  if (amount > n(inv.balance)) throw new ValidationError({ base: "La retención supera el saldo de la factura" });
  const cust = await partnerProfile(ctx, "customer", inv.customerId, { name: inv.customer.name, taxId: inv.customer.taxId });
  const balance = r2(n(inv.balance) - amount);
  await ctx.db.$transaction(async (tx) => {
    const claimed = await tx.invoice.updateMany({ where: { id: inv.id, balance: inv.balance, status: "issued" }, data: { balance, ...(balance <= 0 ? { status: "paid", paidAt: new Date() } : {}) } });
    if (claimed.count !== 1) throw new ValidationError({ status: "El saldo cambió. Recarga la factura." });
    await tx.withholding.create({ data: {
      organizationId: ctx.orgId, sourceType: "invoice", sourceId: inv.id, kind: d.kind, conceptName: d.conceptName?.trim() || KIND_LABEL[d.kind],
      base: r2(d.base), rate: d.rate, amount, partnerName: cust.legalName || inv.customer.name, partnerIdNumber: cust.idNumber, date,
    } });
  });
  await emitEvent(ctx, "WithholdingApplied", "invoice", inv.id, { number: inv.number, total: amount });
  return { amount, balance };
}

/** Quita una retención de cliente mal registrada (devuelve el valor al saldo). */
export async function removeCustomerWithholding(ctx: ExecContext, id: string) {
  const w = await ctx.db.withholding.findUniqueOrThrow({ where: { id } });
  if (w.sourceType !== "invoice") throw new ValidationError({ id: "Las retenciones de compras se ajustan desde la factura de proveedor" });
  const inv = await ctx.db.invoice.findUniqueOrThrow({ where: { id: w.sourceId } });
  if (inv.status === "void") throw new ValidationError({ status: "La factura está anulada" });
  await ctx.db.$transaction(async (tx) => {
    await tx.withholding.delete({ where: { id } });
    // Solo vuelve a deberse lo que no cubren notas crédito, pagos ni las demás retenciones
    const sum = (rows: { v: unknown }[]) => rows.reduce((s, x) => s + Math.abs(n(x.v)), 0);
    const notes = await tx.invoice.findMany({ where: { organizationId: ctx.orgId, refundOfId: inv.id, type: "OUT_REFUND", status: { not: "void" } }, select: { total: true } });
    const pays = await tx.payment.findMany({ where: { organizationId: ctx.orgId, invoiceId: inv.id }, select: { amount: true } });
    const rest = await tx.withholding.findMany({ where: { organizationId: ctx.orgId, sourceType: "invoice", sourceId: inv.id }, select: { amount: true } });
    const owed = r2(n(inv.total) - sum(notes.map((x) => ({ v: x.total }))) - sum(pays.map((x) => ({ v: x.amount }))) - sum(rest.map((x) => ({ v: x.amount }))));
    const balance = Math.max(n(inv.balance), Math.min(owed, r2(n(inv.balance) + n(w.amount))));
    await tx.invoice.update({ where: { id: inv.id }, data: { balance, ...(balance > 0 ? { status: "issued", paidAt: null } : {}) } });
  });
}

/** Fecha de la compra para impuestos: la de la factura del proveedor (si se registró) o la del registro. */
const billDate = (b: { issuedAt: Date; supplierInvoiceDate?: Date | null }) => b.supplierInvoiceDate ?? b.issuedAt;

const dayOf = (d: Date) => new Date(`${d.toLocaleDateString("en-CA", { timeZone: "America/Bogota" })}T00:00:00.000Z`);

// ───────────────────────────── Reportes ─────────────────────────────

/**
 * Filtro para dejar fuera las retenciones de documentos anulados (contabilidad las reversa, pero la fila queda):
 * sin él el formulario 350, los certificados y la exógena no cuadran con las facturas vigentes.
 */
export async function liveWithholdings(ctx: ExecContext) {
  const [bills, invoices] = await Promise.all([
    ctx.db.bill.findMany({ where: { status: "void" }, select: { id: true } }),
    ctx.db.invoice.findMany({ where: { status: "void" }, select: { id: true } }),
  ]);
  const ids = [...bills, ...invoices].map((x) => x.id);
  return ids.length ? { sourceId: { notIn: ids } } : {};
}

/** Resumen para el formulario 350 (retenciones practicadas en el mes, por concepto). */
export async function form350(ctx: ExecContext, year: number, month: number) {
  const from = new Date(Date.UTC(year, month - 1, 1)), to = new Date(Date.UTC(year, month, 1));
  const rows = await ctx.db.withholding.findMany({ where: { sourceType: "bill", kind: { in: ["RTEFTE", "RTEIVA"] }, date: { gte: from, lt: to }, ...(await liveWithholdings(ctx)) } });
  const map = new Map<string, { kind: string; concept: string; base: number; amount: number; count: number }>();
  for (const w of rows) {
    const k = `${w.kind}|${w.conceptName}`;
    const cur = map.get(k) ?? { kind: w.kind, concept: w.conceptName, base: 0, amount: 0, count: 0 };
    cur.base += n(w.base); cur.amount += n(w.amount); cur.count++;
    map.set(k, cur);
  }
  const lines = [...map.values()].sort((a, b) => a.kind.localeCompare(b.kind) || b.amount - a.amount);
  const renta = lines.filter((l) => l.kind === "RTEFTE").reduce((s, l) => s + l.amount, 0);
  const iva = lines.filter((l) => l.kind === "RTEIVA").reduce((s, l) => s + l.amount, 0);
  return { lines, renta, iva, total: renta + iva };
}

/** Certificados de retención por tercero (art. 381 E.T.): año gravable o bimestre (IVA). */
export async function certificateData(ctx: ExecContext, d: { partnerIdNumber: string; partnerName: string; kind: string; from: Date; to: Date }) {
  // Sin tercero no hay certificado (antes sumaba las retenciones de todos los proveedores)
  if (!d.partnerIdNumber.trim() && !d.partnerName.trim()) return { lines: [], base: 0, amount: 0 };
  const rows = await ctx.db.withholding.findMany({
    where: { sourceType: "bill", kind: d.kind, date: { gte: d.from, lt: d.to }, ...(d.partnerIdNumber ? { partnerIdNumber: d.partnerIdNumber } : { partnerName: d.partnerName }), ...(await liveWithholdings(ctx)) },
    orderBy: { date: "asc" },
  });
  const map = new Map<string, { concept: string; rate: number; base: number; amount: number }>();
  for (const w of rows) {
    const k = `${w.conceptName}|${n(w.rate)}`;
    const cur = map.get(k) ?? { concept: w.conceptName, rate: n(w.rate), base: 0, amount: 0 };
    cur.base += n(w.base); cur.amount += n(w.amount);
    map.set(k, cur);
  }
  return { lines: [...map.values()], base: rows.reduce((s, w) => s + n(w.base), 0), amount: rows.reduce((s, w) => s + n(w.amount), 0) };
}

/** Terceros a los que se les retuvo en un periodo (para emitir certificados). */
export async function withheldParties(ctx: ExecContext, from: Date, to: Date) {
  const rows = await ctx.db.withholding.groupBy({ by: ["partnerName", "partnerIdNumber", "kind"], where: { sourceType: "bill", date: { gte: from, lt: to }, ...(await liveWithholdings(ctx)) }, _sum: { base: true, amount: true } });
  return rows.map((r) => ({ name: r.partnerName, idNumber: r.partnerIdNumber, kind: r.kind, base: n(r._sum.base), amount: n(r._sum.amount) }))
    .sort((a, b) => a.name.localeCompare(b.name) || a.kind.localeCompare(b.kind));
}
