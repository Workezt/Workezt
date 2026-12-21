import type { OrgContext } from "@/lib/core/context";

/**
 * Piezas comunes de los tableros: tipos, periodos (hora de Colombia), cubetas de tiempo,
 * fechas de calendario, conversión a pesos y la definición única de «venta».
 */
export type Range = {
  from: Date; to: Date; prevFrom: Date; prevTo: Date; label: string; period: string; offset: number; granularity: "week" | "month";
  /** Con qué se compara (texto para mostrar) */
  prevLabel?: string;
};
/** prev definido = KPI del periodo (con variación); sin prev = foto actual ("Hoy"). hint = contexto legible. */
export type Kpi = { label: string; value: number; prev?: number; format: "money" | "number" | "percent"; invert?: boolean; hint?: string; /** Calculado sobre el periodo elegido aunque no tenga comparación */ period?: boolean; /** Etiqueta propia en vez de «Hoy»/«Periodo» (p. ej. «Proyección») */ tag?: string };
/** colors: color por barra (escala secuencial de un tono para magnitud/riesgo). */
export type Series = { name: string; color: string; values: number[]; colors?: string[] };
export type Chart = { title: string; kind: "area" | "bar"; labels: string[]; series: Series[]; format: "money" | "number" };
export type RankTable = { title: string; columns: string[]; rows: { cells: string[]; value: number; href?: string }[]; format: "money" | "number" };
/** Tabla de varias columnas ya formateadas (la primera es texto, las demás cifras). bad = fila en rojo. */
export type Grid = { title: string; columns: string[]; rows: { cells: string[]; bad?: boolean; strong?: boolean; href?: string }[]; empty?: string };
export type Note = { text: string; tone: "bad" | "info"; href?: string; link?: string };
export type BoardData = { kpis: Kpi[]; chart?: Chart; tables: RankTable[]; charts?: Chart[]; grids?: Grid[]; notes?: Note[] };
export type Board = {
  key: string; group: string; label: string; module: string; permission: string; snapshot?: boolean;
  /** Condición adicional para ver el tablero (además de app + permiso) */
  visible?: (ctx: OrgContext) => boolean;
  compute: (ctx: OrgContext, r: Range) => Promise<BoardData>;
};

export const SERIES = { primary: "#6f35b5", secondary: "#e8a33a" };
/** Secuencial violeta (claro → oscuro): más oscuro = más riesgo / magnitud. */
export const SEQ = ["#c9b6f2", "#a585e3", "#8257cf", "#5e2fa8", "#3c1676"];
export const DAY = 86400000;
export const n = (v: unknown) => Number(v ?? 0);
export const inRange = (from: Date, to: Date) => ({ gte: from, lt: to });
export const sum = <T,>(xs: T[], f: (x: T) => number) => xs.reduce((s, x) => s + f(x), 0);
export const pctOf = (a: number, b: number) => (b ? `${Math.round((a / b) * 100)} % del total` : undefined);

export function topBy<T>(items: T[], key: (x: T) => string, value: (x: T) => number, limit = 8) {
  const m = new Map<string, number>();
  for (const x of items) m.set(key(x), (m.get(key(x)) ?? 0) + value(x));
  return [...m.entries()].sort((a, b) => b[1] - a[1]).slice(0, limit);
}

/** Colombia está en UTC−5 todo el año: la medianoche de allá son las 05:00 UTC. */
export const CO = 5 * 3600000;
export const TZ = "America/Bogota";
/** Medianoche (hora de Colombia) del día en que cae `d` en Colombia, sin importar la zona del servidor. */
export const colombiaDayStart = (d = new Date()) => new Date(Date.parse(`${d.toLocaleDateString("en-CA", { timeZone: TZ })}T00:00:00.000Z`) + CO);
/** Una fecha elegida en un calendario (medianoche UTC) pertenece a ese día, no a la noche anterior en Colombia. */
export const at = (d: Date) => (d.getTime() % DAY === 0 ? new Date(d.getTime() + DAY / 2) : d);
/** Para campos que pueden ser fecha de calendario (medianoche UTC): consulta amplia y luego se filtra con `within()`. */
export const wide = (from: Date, to?: Date) => ({ gte: new Date(from.getTime() - DAY), ...(to ? { lt: to } : {}) });
export const within = (d: Date, from: Date, to?: Date) => at(d) >= from && (!to || at(d) < to);
/** Día "YYYY-MM-DD" de una fecha: de calendario si es medianoche UTC; si no, el día en Colombia. */
export const dayOf = (d: Date) => (d.getTime() % DAY === 0 ? d.toISOString().slice(0, 10) : d.toLocaleDateString("en-CA", { timeZone: TZ }));
/** Límite de calendario (medianoche UTC) del día colombiano en que empieza `d`: sirve para columnas @db.Date. */
export const civilBound = (d: Date) => new Date(`${d.toLocaleDateString("en-CA", { timeZone: TZ })}T00:00:00.000Z`);

// ─────────────────────────── Definiciones de negocio ───────────────────────────

/**
 * «Venta» = pedido confirmado (o entregado). Los que esperan aprobación, los borradores y los cancelados no son ventas.
 * Cifras con nombre propio en los tableros: «Pedidos (con IVA)» = total del pedido · «Ventas sin IVA» = subtotal ·
 * «Facturado» = facturas con IVA menos notas crédito.
 */
export const NOT_SOLD = ["canceled", "to_approve", "draft"];
export const soldWhere = { status: { notIn: NOT_SOLD } };

/** Valor en pesos: en COP tal cual; en otra moneda con su TRM; sin TRM, null (no se suma, se avisa). */
export const toCop = (amount: unknown, currency?: string | null, rate?: unknown) => {
  if (!currency || currency.toUpperCase() === "COP") return n(amount);
  const r = n(rate);
  return r > 0 ? n(amount) * r : null;
};
export const foreignNote = (count: number, one: string, many: string) => (count ? `${count} ${count === 1 ? one : many} en otra moneda sin TRM (no se suman)` : undefined);
export const joinHints = (...xs: (string | undefined)[]) => xs.filter(Boolean).join(" · ") || undefined;

/** Lo facturado es neto: las notas crédito restan. */
export const invoiced = (xs: { type: string; total: unknown }[]) => sum(xs, (i) => (i.type === "OUT_REFUND" ? -1 : 1) * n(i.total));
/** Valor que falta por recibir (con IVA) de una orden de compra, en la moneda de la orden. */
export const toReceive = (lines: { productId: string | null; quantity: unknown; receivedQty: unknown; unitPrice: unknown; taxRate: unknown }[], services: Set<string>) =>
  sum(lines.filter((l) => l.productId && !services.has(l.productId)), (l) => Math.max(0, n(l.quantity) - n(l.receivedQty)) * n(l.unitPrice) * (1 + n(l.taxRate) / 100));
export const serviceIds = async (ctx: Pick<OrgContext, "db">) => new Set((await ctx.db.product.findMany({ where: { kind: "SERVICE" }, select: { id: true } })).map((p) => p.id));

/** Facturas de venta con saldo abierto: el mismo criterio de la cartera por edades, «Cartera vencida» y Radar. */
export const openReceivableWhere = { type: { in: ["OUT_INVOICE", "OUT_DEBIT"] }, status: "issued", balance: { gt: 0 } };

/**
 * Valor del inventario: existencias en ubicaciones internas × costo promedio del producto (incluye productos inactivos
 * que aún tienen unidades). Una sola cifra para los tableros de Inventario y Almacén.
 */
export async function inventoryValue(ctx: Pick<OrgContext, "db">) {
  const g = await ctx.db.stockQuant.groupBy({ by: ["productId", "locationId"], where: { quantity: { gt: 0 }, location: { kind: "INTERNAL" } }, _sum: { quantity: true } });
  const pids = [...new Set(g.map((x) => x.productId))], lids = [...new Set(g.map((x) => x.locationId))];
  const [products, locations] = await Promise.all([
    pids.length ? ctx.db.product.findMany({ where: { id: { in: pids } }, select: { id: true, name: true, sku: true, unit: true, cost: true } }) : [],
    lids.length ? ctx.db.location.findMany({ where: { id: { in: lids } }, select: { id: true, name: true, warehouse: { select: { code: true, name: true } } } }) : [],
  ]);
  const pm = new Map(products.map((p) => [p.id, p])), lm = new Map(locations.map((l) => [l.id, l]));
  const rows = g.map((x) => {
    const p = pm.get(x.productId), l = lm.get(x.locationId);
    const qty = n(x._sum.quantity);
    return { productId: x.productId, product: p?.name ?? "—", sku: p?.sku ?? "", unit: p?.unit ?? "", location: l?.name ?? "—",
      warehouse: l?.warehouse ? `${l.warehouse.code} · ${l.warehouse.name}` : l?.name ?? "—", qty, value: qty * n(p?.cost) };
  });
  const byProduct = new Map<string, { name: string; unit: string; qty: number; value: number }>();
  for (const r of rows) {
    const b = byProduct.get(r.productId) ?? { name: r.product, unit: r.unit, qty: 0, value: 0 };
    b.qty += r.qty; b.value += r.value;
    byProduct.set(r.productId, b);
  }
  return { value: sum(rows, (r) => r.value), units: sum(rows, (r) => r.qty), refs: byProduct.size, rows, byProduct };
}
export const INVENTORY_VALUE_LABEL = "Valor del inventario";
export const INVENTORY_VALUE_HINT = (refs: number) => `${refs} referencias con existencias · a costo promedio, en ubicaciones internas`;

/** Texto de la variación: % relativo, o puntos para cifras que ya son porcentajes . */
export function deltaText(value: number, prev: number, format: Kpi["format"]) {
  if (format === "percent") {
    const d = value - prev;
    return Math.abs(d) < 0.05 ? "= 0 pts" : `${d > 0 ? "▲" : "▼"} ${Math.abs(d).toLocaleString("es-CO", { maximumFractionDigits: 1 })} pts`;
  }
  const pct = prev ? ((value - prev) / Math.abs(prev)) * 100 : 0;
  return Math.abs(pct) < 0.5 ? "= 0 %" : `${pct > 0 ? "▲" : "▼"} ${Math.abs(pct).toLocaleString("es-CO", { maximumFractionDigits: Math.abs(pct) > 100 ? 0 : 1 })} %`;
}

// ─────────────────────────── Periodos ───────────────────────────

export const PERIODS: Record<string, { label: string; short: string; days?: number; month?: "mtd" | "lm" | "ly" }> = {
  "30": { label: "Últimos 30 días", short: "30 días", days: 30 }, "90": { label: "Últimos 90 días", short: "90 días", days: 90 },
  "180": { label: "Últimos 6 meses", short: "6 meses", days: 180 }, "365": { label: "Últimos 12 meses", short: "12 meses", days: 365 },
  mtd: { label: "Este mes", short: "Este mes", month: "mtd" },
  lm: { label: "Mes anterior", short: "Mes anterior", month: "lm" },
  ly: { label: "Mismo mes del año pasado", short: "Vs. año pasado", month: "ly" },
};

const fmtDay = (d: Date) => d.toLocaleDateString("es-CO", { day: "numeric", month: "short", year: "numeric", timeZone: TZ });
/** Medianoche de Colombia del día 1 del mes (m0 = mes base 0; acepta desbordes: −1 = diciembre anterior). */
const monthStartCo = (y: number, m0: number) => new Date(Date.UTC(y, m0, 1) + CO);
const span = (from: Date, to: Date) => `${fmtDay(from)} – ${fmtDay(new Date(to.getTime() - 1))}`;

/**
 * Periodo del tablero. Ventanas móviles (30/90/180/365 días) contra la ventana anterior, o meses de Colombia:
 *  - «Este mes»: del 1 a hoy contra los mismos días del mes anterior.
 *  - «Mes anterior»: el mes completo contra el mes que lo precede.
 *  - «Mismo mes del año pasado»: del 1 a hoy contra los mismos días de ese mes hace un año.
 */
export function makeRange(period = "90", asked = 0, now = new Date()): Range {
  const p = PERIODS[period] ?? PERIODS["90"];
  const key = period in PERIODS ? period : "90";
  // Hasta el final de hoy en Colombia (una venta de las 8 p. m. ya cuenta en el periodo, aunque el servidor esté en UTC)
  const end = new Date(colombiaDayStart(now).getTime() + DAY);
  if (p.month) {
    const [y, m, d] = now.toLocaleDateString("en-CA", { timeZone: TZ }).split("-").map(Number);
    let from: Date, to: Date, prevFrom: Date, prevTo: Date;
    if (p.month === "lm") {
      from = monthStartCo(y, m - 2); to = monthStartCo(y, m - 1); prevFrom = monthStartCo(y, m - 3); prevTo = from;
    } else {
      from = monthStartCo(y, m - 1); to = end;
      prevFrom = p.month === "mtd" ? monthStartCo(y, m - 2) : monthStartCo(y - 1, m - 1);
      const prevMonthEnd = p.month === "mtd" ? monthStartCo(y, m - 1) : monthStartCo(y - 1, m);
      prevTo = new Date(Math.min(prevFrom.getTime() + d * DAY, prevMonthEnd.getTime()));
    }
    const monthName = (x: Date) => x.toLocaleDateString("es-CO", { month: "long", year: "numeric", timeZone: TZ });
    return {
      from, to, prevFrom, prevTo, period: key, offset: 0, granularity: "week",
      label: p.month === "lm" ? monthName(from) : span(from, to),
      prevLabel: p.month === "lm" ? monthName(prevFrom) : span(prevFrom, prevTo),
    };
  }
  const days = p.days!;
  const offset = Math.min(60, Math.max(0, Math.floor(asked) || 0));
  const to = new Date(end.getTime() - offset * days * DAY);
  const from = new Date(to.getTime() - days * DAY);
  const prevFrom = new Date(from.getTime() - days * DAY);
  return {
    from, to, prevFrom, prevTo: from, period: key, offset,
    label: offset === 0 ? p.label : span(from, to), prevLabel: span(prevFrom, from), granularity: days <= 31 ? "week" : "month",
  };
}

/** Cubetas de tiempo (semanas o meses) del rango. */
export function buckets(r: Range) {
  const out: { label: string; from: Date; to: Date }[] = [];
  if (r.granularity === "week") {
    for (let t = r.from.getTime(); t < r.to.getTime(); t += 7 * DAY) {
      const f = new Date(t), e = new Date(Math.min(t + 7 * DAY, r.to.getTime()));
      out.push({ label: f.toLocaleDateString("es-CO", { day: "numeric", month: "short", timeZone: TZ }), from: f, to: e });
    }
  } else {
    // Meses calendario de Colombia: cada uno empieza el día 1 a las 00:00 de allá (05:00 UTC)
    const [y0, m0] = r.from.toLocaleDateString("en-CA", { timeZone: TZ }).split("-").map(Number);
    for (let i = 0; ; i++) {
      const f = new Date(Date.UTC(y0, m0 - 1 + i, 1) + CO), e = new Date(Date.UTC(y0, m0 + i, 1) + CO);
      if (f >= r.to) break;
      out.push({ label: f.toLocaleDateString("es-CO", { month: "short", year: "2-digit", timeZone: TZ }).replace(".", ""), from: f < r.from ? r.from : f, to: e > r.to ? r.to : e });
    }
  }
  return out;
}

export function bucketize<T>(r: Range, items: T[], date: (x: T) => Date, value: (x: T) => number) {
  const bs = buckets(r);
  return { labels: bs.map((b) => b.label), values: bs.map((b) => items.filter((x) => within(date(x), b.from, b.to)).reduce((s, x) => s + value(x), 0)) };
}
