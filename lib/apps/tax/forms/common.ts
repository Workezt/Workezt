import type { ExecContext } from "@/lib/core/context";
import { csvSafe } from "@/lib/ui/csv";
import { ValidationError } from "../../crm";
import { OBLIGATION_LABEL } from "../reports";

/**
 * Piezas comunes de los borradores de formularios DIAN. Son BORRADORES para el contador: nada se presenta desde Workezt.
 * Cada renglón lleva su número de casilla solo si se verificó contra el formulario oficial; si no, `box` queda vacío y
 * la pantalla muestra «verificar con el formulario oficial».
 */

export const DRAFT_NOTICE = "Borrador — revisa y presenta en el portal DIAN";

/** Renglón de un borrador. */
export type Box = {
  /** Clave interna del renglón */
  key?: string;
  /** Número de casilla del formulario oficial (vacío = no verificado) */
  box: string;
  label: string;
  value: number;
  /** Sección del formulario (para agrupar en pantalla) */
  section: string;
  /** Enlace a los documentos que suman este valor */
  href?: string;
  /** Explicación corta de cómo se calculó */
  hint?: string;
  /** Renglón que Workezt no puede calcular (queda en 0 para que lo llene el contador) */
  manual?: boolean;
  /** Total (se muestra en negrita) */
  total?: boolean;
};

export type Draft = { form: string; title: string; period: string; periodLabel: string; obligation: string; boxes: Box[]; warnings: string[]; sources: string[]; payable: number };

/**
 * Art. 577 E.T.: los valores de las declaraciones se aproximan, renglón por renglón, al múltiplo de mil más cercano
 * (fracciones menores de 500 hacia abajo). Concepto DIAN 65791 de 2013 y Oficio DIAN 3550 de 2026:
 * https://normograma.dian.gov.co/dian/compilacion/docs/oficio_dian_3550_2026.htm
 */
export const round1000 = (v: number) => Math.round(v / 1000) * 1000;

export const n = (v: unknown) => Number(v ?? 0);
export const r2 = (v: number) => Math.round(v * 100) / 100;

/** Inicio de un día en Colombia (UTC−5) como instante. */
export const bogotaDay = (y: number, m0: number, d = 1) => new Date(Date.UTC(y, m0, d, 5));
/** Día (columna @db.Date) a medianoche UTC. */
export const utcDay = (y: number, m0: number, d = 1) => new Date(Date.UTC(y, m0, d));

export const MONTHS = ["Enero", "Febrero", "Marzo", "Abril", "Mayo", "Junio", "Julio", "Agosto", "Septiembre", "Octubre", "Noviembre", "Diciembre"];

/** CSV (punto y coma, para Excel en español) de un borrador. */
export function draftCsv(d: Draft) {
  const esc = (v: unknown) => { const s = csvSafe(v); return /[";\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
  const head = [[`${d.title} · ${d.periodLabel}`], [DRAFT_NOTICE], [], ["Sección", "Casilla", "Concepto", "Valor", "Nota"]];
  const rows = d.boxes.map((b) => [b.section, b.box || "verificar", b.label, b.value, b.manual ? "Llenar a mano" : b.hint ?? ""]);
  return [...head, ...rows, [], ...d.warnings.map((w) => ["Aviso", w])].map((l) => l.map(esc).join(";")).join("\r\n");
}

/** Vencimiento del calendario tributario de la obligación y periodo (para «marcar como presentado»). */
export async function filingOf(ctx: ExecContext, obligation: string, period: string) {
  return ctx.db.taxDeadline.findUnique({ where: { organizationId_obligation_period: { organizationId: ctx.orgId, obligation, period } } });
}

/**
 * Marca la obligación del calendario como presentada con el número del formulario (radicado) y la fecha en que se presentó
 * en el portal DIAN. `undo` la deja otra vez pendiente.
 */
export async function markFiled(ctx: ExecContext, d: { obligation: string; period: string; filingNumber?: string; filedOn?: string; amount?: number | null; undo?: boolean }) {
  if (!OBLIGATION_LABEL[d.obligation]) throw new ValidationError({ obligation: "Obligación inválida" });
  if (!/^\d{4}(-(\d{2}|B[1-6]|C[1-3]|Q[1-3]))?$/.test(d.period)) throw new ValidationError({ period: "Periodo inválido" });
  const key = { organizationId_obligation_period: { organizationId: ctx.orgId, obligation: d.obligation, period: d.period } };
  if (d.undo) {
    const cur = await ctx.db.taxDeadline.findUnique({ where: key });
    if (cur) await ctx.db.taxDeadline.update({ where: key, data: { filedAt: null, filingNumber: "", filedAmount: null } });
    return;
  }
  const filingNumber = (d.filingNumber ?? "").replace(/\s/g, "");
  if (!/^\d{6,20}$/.test(filingNumber)) throw new ValidationError({ filingNumber: "Escribe el número del formulario que dio el portal DIAN (solo números)" });
  const today = new Date().toLocaleDateString("en-CA", { timeZone: "America/Bogota" });
  const filedOn = d.filedOn || today;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(filedOn) || Number.isNaN(Date.parse(`${filedOn}T00:00:00Z`))) throw new ValidationError({ filedOn: "Fecha inválida" });
  if (filedOn > today) throw new ValidationError({ filedOn: "La fecha de presentación no puede ser futura" });
  const data = { filedAt: new Date(`${filedOn}T00:00:00.000Z`), filingNumber, filedAmount: d.amount ?? null };
  return ctx.db.taxDeadline.upsert({ where: key, create: { organizationId: ctx.orgId, obligation: d.obligation, period: d.period, ...data }, update: data });
}
