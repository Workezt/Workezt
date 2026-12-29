import { conditionMet, type ConditionGroup, type ConditionNode } from "./conditions";

/**
 * Reglas de una transición que van más allá de la condición y la aprobación. Todas son opcionales:
 * una transición sin `rules` se comporta como siempre.
 */
export type LineRule = {
  /** Campo de línea y valor que identifican la línea (p. ej. Fase = Fabricación). Sin campo, sirve cualquier línea */ field?: string; value?: string;
  /** Campos que deben estar llenos en esa línea */ required: string[];
};
export type TransitionRules = {
  /** Roles que pueden ejecutarla, además de tener el permiso. El Propietario siempre puede */ roles?: string[];
  lines?: LineRule;
  /** Campos del registro que se piden cada vez que se ejecuta (p. ej. el motivo de una devolución) */ ask?: string[];
  /** Quien solicita la aprobación no la aprueba, sin excepciones */ forbidSelf?: boolean;
};

/** Tipos de campo que se pueden pedir al ejecutar una transición. */
export const ASKABLE = ["text", "textarea", "number", "currency", "date", "datetime", "select", "multiselect", "email", "phone", "url"];

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
export const rulesOf = (t: { rules?: unknown }): TransitionRules => (isObj(t.rules) ? (t.rules as TransitionRules) : {});

export const roleAllowed = (rules: TransitionRules, ctx: { role: { key: string } }) => !rules.roles?.length || ctx.role.key === "OWNER" || rules.roles.includes(ctx.role.key);

const norm = (v: unknown) => String(v ?? "").trim().toLowerCase();
const blank = (v: unknown) => v === undefined || v === null || v === false || v === "" || (Array.isArray(v) && !v.length);

/**
 * null si alguna línea cumple; si no, los campos que le faltan a la más completa (vacío: no hay ninguna de esas).
 */
export function lineGap(rule: LineRule | undefined, lines: unknown): string[] | null {
  if (!rule) return null;
  const rows = (Array.isArray(lines) ? lines : []).map((l) => (isObj(l) && isObj(l.data) ? l.data : {}));
  const same = rows.filter((r) => { const v = rule.field ? r[rule.field] : null; return !rule.field || (Array.isArray(v) ? v.some((x) => norm(x) === norm(rule.value)) : norm(v) === norm(rule.value)); });
  const gaps = same.map((r) => rule.required.filter((k) => blank(r[k])));
  if (!gaps.length) return [];
  const best = gaps.reduce((a, b) => (b.length < a.length ? b : a));
  return best.length ? best : null;
}

/** La condición, dando por cumplido lo que se le va a pedir a la persona al ejecutar. */
export function guardAllows(node: ConditionNode | null | undefined, facts: unknown, ask: string[] = []): boolean {
  if (!node) return true;
  if ("field" in node) return ask.some((k) => node.field === `customFields.${k}` || node.field === k) || conditionMet(node, facts);
  const g = node as ConditionGroup;
  return (g.all ?? []).every((n) => guardAllows(n, facts, ask)) && (!g.any?.length || g.any.some((n) => guardAllows(n, facts, ask)));
}
