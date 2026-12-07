/**
 * Escenarios de pago (condiciones de pago): cuánto paga el cliente y en qué momento.
 * Sin dependencias de servidor: lo usan el editor de cotizaciones, los formularios y los documentos.
 */
export type PayTrigger = "order" | "delivery" | "invoice";
export type PayLine = { percent: number; trigger: PayTrigger; days: number; method?: string; note?: string };
export type TermOpt = { id: string; name: string; lines: PayLine[]; customerId: string | null; isDefault?: boolean };

export const TRIGGERS: { key: PayTrigger; label: string; short: string; help: string }[] = [
  { key: "order", label: "Al aprobar (anticipo)", short: "al aprobar", help: "Se cobra cuando el cliente acepta la cotización, antes de producir o despachar." },
  { key: "delivery", label: "Contra entrega", short: "contra entrega", help: "Se cobra al entregar la mercancía o el servicio." },
  { key: "invoice", label: "Después de facturar", short: "después de facturar", help: "Crédito: se cobra a los días indicados desde la factura." },
];
const TRIGGER = new Map(TRIGGERS.map((t) => [t.key, t]));

/** Escenarios listos para crear con un clic. */
export const PRESETS: { name: string; lines: PayLine[] }[] = [
  { name: "Contado", lines: [{ percent: 100, trigger: "order", days: 0 }] },
  { name: "Contra entrega", lines: [{ percent: 100, trigger: "delivery", days: 0 }] },
  { name: "50% anticipo, 50% contra entrega", lines: [{ percent: 50, trigger: "order", days: 0 }, { percent: 50, trigger: "delivery", days: 0 }] },
  { name: "30% anticipo, 70% contra entrega", lines: [{ percent: 30, trigger: "order", days: 0 }, { percent: 70, trigger: "delivery", days: 0 }] },
  { name: "50% anticipo, saldo a 30 días", lines: [{ percent: 50, trigger: "order", days: 0 }, { percent: 50, trigger: "invoice", days: 30 }] },
  { name: "40% anticipo, 30% contra entrega, 30% a 30 días", lines: [{ percent: 40, trigger: "order", days: 0 }, { percent: 30, trigger: "delivery", days: 0 }, { percent: 30, trigger: "invoice", days: 30 }] },
  { name: "Crédito 30 días", lines: [{ percent: 100, trigger: "invoice", days: 30 }] },
  { name: "Crédito 60 días", lines: [{ percent: 100, trigger: "invoice", days: 60 }] },
];

/** Lee las líneas guardadas (las antiguas solo tenían { percent, days }: se cobran tras facturar). */
export function readLines(raw: unknown): PayLine[] {
  if (!Array.isArray(raw)) return [{ percent: 100, trigger: "invoice", days: 30 }];
  // Formato antiguo: una cuota a 0 días junto a cuotas a crédito era un anticipo ("30% anticipo, saldo a 60 días")
  const legacyCredit = raw.some((r) => !(r as Record<string, unknown>)?.trigger && Number((r as Record<string, unknown>)?.days) > 0);
  return raw.map((r) => {
    const o = (r ?? {}) as Record<string, unknown>;
    const legacy = !o.trigger;
    const trigger = (legacy ? (legacyCredit && !Number(o.days) ? "order" : "invoice") : ["order", "delivery", "invoice"].includes(String(o.trigger)) ? o.trigger : "invoice") as PayTrigger;
    return {
      percent: Number(o.percent) || 0, trigger, days: Math.max(0, Math.round(Number(o.days) || 0)),
      ...(o.method ? { method: String(o.method).slice(0, 40) } : {}), ...(o.note ? { note: String(o.note).slice(0, 120) } : {}),
    };
  });
}

/** Problemas del escenario (vacío = válido). */
export function validateLines(lines: PayLine[]): string | null {
  if (!lines.length) return "Agrega al menos un pago";
  if (lines.length > 8) return "Máximo 8 pagos por escenario";
  if (lines.some((l) => !Number.isFinite(l.percent) || l.percent <= 0)) return "Cada pago debe tener un porcentaje mayor que 0";
  if (lines.some((l) => !Number.isFinite(l.days) || l.days < 0 || l.days > 365)) return "Los días deben estar entre 0 y 365";
  const total = Math.round(lines.reduce((s, l) => s + l.percent, 0) * 100) / 100;
  if (total !== 100) return `Los porcentajes suman ${total}%: deben sumar 100%`;
  return null;
}

/** Momento de un pago en palabras: "al aprobar", "contra entrega", "a 30 días de la factura". */
export function whenText(l: PayLine) {
  if (l.trigger === "invoice") return l.days ? `a ${l.days} días de la factura` : "al facturar";
  const base = TRIGGER.get(l.trigger)?.short ?? "";
  return l.days ? `${base} + ${l.days} días` : base;
}

/** Resumen de una línea: "50% al aprobar · 50% contra entrega". */
export function describeLines(lines: PayLine[]) {
  return lines.map((l) => `${l.percent}% ${whenText(l)}${l.method ? ` (${l.method})` : ""}`).join(" · ");
}

export type PlanRow = PayLine & { amount: number; when: string; dueAt: Date | null };

/**
 * Plan de pagos sobre un total: valor de cada cuota (la última absorbe el redondeo) y su fecha
 * si ya ocurrió el evento que la dispara (aprobación, entrega o factura).
 */
export function buildPlan(lines: PayLine[], total: number, refs: { approvedAt?: Date | null; deliveredAt?: Date | null; invoicedAt?: Date | null } = {}): PlanRow[] {
  let acc = 0;
  return lines.map((l, i) => {
    const amount = i === lines.length - 1 ? Math.round((total - acc) * 100) / 100 : Math.round(((total * l.percent) / 100) * 100) / 100;
    acc += amount;
    const base = l.trigger === "order" ? refs.approvedAt : l.trigger === "delivery" ? refs.deliveredAt : refs.invoicedAt;
    return { ...l, amount, when: whenText(l), dueAt: base ? new Date(base.getTime() + l.days * 86400000) : null };
  });
}

/** Lo que el cliente debe pagar antes de despachar (anticipos). */
export function upfrontPercent(lines: PayLine[]) {
  return lines.filter((l) => l.trigger === "order").reduce((s, l) => s + l.percent, 0);
}
