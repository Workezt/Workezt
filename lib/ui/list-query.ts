/**
 * Búsqueda de listas del lado del servidor. Todo vive en la URL:
 *   f=k1,k2           filtros predefinidos (los del mismo grupo se combinan con O)
 *   s=campo:valor     búsqueda por campo (repetible; mismo campo → O, campos distintos → Y)
 *   d=campo:periodo   filtro de fecha: 2026-10 (mes) · 2026-Q4 (trimestre) · 2026 (año)
 *   cx=campo~op~valor filtro personalizado (repetible, se combinan con Y)
 *   cg=<base64url>    filtro personalizado de varias reglas (como Odoo): { m: "all" | "any", r: [{ f, o, v }] }
 *   group=a,b         agrupación en varios niveles
 *   q=texto           búsqueda simple (compatibilidad) → primer campo de búsqueda
 */

export type SP = Record<string, string | string[] | undefined>;
export type FieldKind = "text" | "number" | "date" | "select" | "boolean";
/** Campo para filtros personalizados y agrupaciones personalizadas (se envía al cliente). */
export type ListField = { key: string; label: string; kind: FieldKind; options?: { value: string; label: string }[]; groupable?: boolean };

export const OPS: Record<FieldKind, { op: string; label: string }[]> = {
  text: [{ op: "contains", label: "contiene" }, { op: "ncontains", label: "no contiene" }, { op: "eq", label: "es igual a" }, { op: "set", label: "está establecido" }, { op: "unset", label: "no está establecido" }],
  number: [{ op: "eq", label: "=" }, { op: "ne", label: "≠" }, { op: "gt", label: ">" }, { op: "gte", label: "≥" }, { op: "lt", label: "<" }, { op: "lte", label: "≤" }],
  date: [{ op: "gte", label: "desde" }, { op: "lte", label: "hasta" }, { op: "eq", label: "el día" }, { op: "set", label: "está establecido" }, { op: "unset", label: "no está establecido" }],
  select: [{ op: "in", label: "es uno de" }, { op: "nin", label: "no es ninguno de" }, { op: "eq", label: "es" }, { op: "ne", label: "no es" }, { op: "set", label: "está establecido" }, { op: "unset", label: "no está establecido" }],
  boolean: [{ op: "true", label: "es verdadero" }, { op: "false", label: "es falso" }],
};

const all = (v: string | string[] | undefined) => (Array.isArray(v) ? v : v ? [v] : []);
const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] ?? "" : v ?? "");

export function parseList(sp: SP, defaultSearchField?: string) {
  const search = new Map<string, string[]>();
  for (const raw of all(sp.s)) {
    const i = raw.indexOf(":");
    if (i <= 0) continue;
    const k = raw.slice(0, i), v = raw.slice(i + 1).trim();
    if (v) search.set(k, [...(search.get(k) ?? []), v]);
  }
  const q = one(sp.q).trim();
  if (q && defaultSearchField) search.set(defaultSearchField, [...(search.get(defaultSearchField) ?? []), q]);
  const dates = new Map<string, string[]>();
  for (const raw of all(sp.d)) {
    const [k, p] = raw.split(":");
    if (k && p) dates.set(k, [...(dates.get(k) ?? []), p]);
  }
  const custom = all(sp.cx).map((raw) => { const [field, op, ...rest] = raw.split("~"); return { field, op, value: rest.join("~") }; }).filter((c) => c.field && c.op);
  const customGroups = all(sp.cg).map(decodeRuleGroup).filter((g): g is RuleGroup => !!g);
  return {
    filters: one(sp.f).split(",").filter(Boolean),
    search, dates, custom, customGroups,
    groups: one(sp.group).split(",").filter(Boolean),
    page: Math.max(1, Number(one(sp.page)) || 1),
    sort: one(sp.sort), dir: one(sp.dir) === "asc" ? ("asc" as const) : ("desc" as const),
    view: one(sp.view) || "list",
    isEmpty: Object.keys(sp).length === 0,
  };
}

/** Rango [desde, hasta) de un periodo: 2026-10 · 2026-Q4 · 2026 */
export function periodRange(p: string): [Date, Date] | null {
  let m = /^(\d{4})-(\d{2})$/.exec(p);
  if (m) { const y = +m[1], mo = +m[2] - 1; return [new Date(y, mo, 1), new Date(y, mo + 1, 1)]; }
  m = /^(\d{4})-Q([1-4])$/.exec(p);
  if (m) { const y = +m[1], q = +m[2] - 1; return [new Date(y, q * 3, 1), new Date(y, q * 3 + 3, 1)]; }
  m = /^(\d{4})$/.exec(p);
  if (m) { const y = +m[1]; return [new Date(y, 0, 1), new Date(y + 1, 0, 1)]; }
  return null;
}

/** Filtro de fecha: periodos del mismo campo se combinan con O. Devuelve condiciones para AND. */
export function dateWhere(dates: Map<string, string[]>, column: (field: string) => string | null) {
  const and: Record<string, unknown>[] = [];
  for (const [field, periods] of dates) {
    const col = column(field);
    if (!col) continue;
    const ors = periods.map(periodRange).filter((r): r is [Date, Date] => !!r).map(([a, b]) => ({ [col]: { gte: a, lt: b } }));
    if (ors.length) and.push({ OR: ors });
  }
  return and;
}

export type Rule = { field: string; op: string; value: string };
export type RuleGroup = { mode: "all" | "any"; rules: Rule[] };
/** Separador de valores múltiples ("es uno de"). */
export const MULTI_SEP = "|";

/** Grupo de reglas ↔ parámetro de URL (base64url de JSON UTF-8; funciona en navegador y servidor). */
export function encodeRuleGroup(g: RuleGroup) {
  const json = JSON.stringify({ m: g.mode, r: g.rules.map((r) => ({ f: r.field, o: r.op, v: r.value })) });
  const bin = Array.from(new TextEncoder().encode(json), (b) => String.fromCharCode(b)).join("");
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
export function decodeRuleGroup(raw: string): RuleGroup | null {
  try {
    const bin = atob(raw.replace(/-/g, "+").replace(/_/g, "/"));
    const json = new TextDecoder().decode(Uint8Array.from(bin, (c) => c.charCodeAt(0)));
    const o = JSON.parse(json) as { m?: string; r?: { f?: unknown; o?: unknown; v?: unknown }[] };
    const rules = (o.r ?? []).filter((r) => typeof r.f === "string" && typeof r.o === "string").slice(0, 20).map((r) => ({ field: String(r.f), op: String(r.o), value: typeof r.v === "string" ? r.v : "" }));
    return rules.length ? { mode: o.m === "any" ? "any" : "all", rules } : null;
  } catch {
    return null;
  }
}

/**
 * Convierte grupos de reglas en condiciones para AND: cada grupo es un OR ("cualquiera") o un AND ("todas")
 * de las condiciones que devuelve `ruleWhere` (las reglas sobre campos desconocidos se ignoran).
 */
export function ruleGroupsWhere<W>(groups: RuleGroup[], ruleWhere: (r: Rule) => W | undefined): W[] {
  const out: W[] = [];
  for (const g of groups) {
    const conds = g.rules.map(ruleWhere).filter((w): w is W => w !== undefined);
    if (!conds.length) continue;
    out.push((conds.length === 1 ? conds[0] : g.mode === "any" ? { OR: conds } : { AND: conds }) as W);
  }
  return out;
}

/** Condición Prisma para un filtro personalizado sobre una columna simple. */
export function customCondition(kind: FieldKind, op: string, raw: string): unknown {
  if (op === "in" || op === "nin") {
    const vals = raw.split(MULTI_SEP).map((x) => x.trim()).filter(Boolean);
    if (!vals.length) return undefined;
    return op === "in" ? { in: vals } : { notIn: vals };
  }
  const v = kind === "number" ? Number(raw) : kind === "date" ? new Date(raw) : raw;
  if (kind === "number" && !Number.isFinite(v as number)) return undefined;
  if (kind === "date" && Number.isNaN((v as Date).getTime?.())) { if (!["set", "unset"].includes(op)) return undefined; }
  switch (op) {
    case "contains": return { contains: raw, mode: "insensitive" };
    case "ncontains": return { not: { contains: raw, mode: "insensitive" } };
    case "eq":
      if (kind === "date") { const d = v as Date; const e = new Date(d); e.setDate(e.getDate() + 1); return { gte: d, lt: e }; }
      return kind === "text" ? { equals: raw, mode: "insensitive" } : { equals: v };
    case "ne": return { not: v };
    case "gt": return { gt: v };
    case "gte": return { gte: v };
    case "lt": return { lt: v };
    case "lte": if (kind === "date") { const e = new Date(v as Date); e.setDate(e.getDate() + 1); return { lt: e }; } return { lte: v };
    case "set": return { not: null };
    case "unset": return null;
    case "true": return true;
    case "false": return false;
  }
  return undefined;
}

/** Periodos que ofrece el menú de fechas: últimos 3 meses, trimestres del año y últimos 3 años. */
export function datePeriods(now = new Date()) {
  const months = [0, 1, 2].map((i) => { const d = new Date(now.getFullYear(), now.getMonth() - i, 1); return { key: `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`, label: d.toLocaleDateString("es-CO", { month: "long" }) }; });
  const y = now.getFullYear();
  const quarters = [1, 2, 3, 4].map((q) => ({ key: `${y}-Q${q}`, label: `T${q}` }));
  const years = [0, 1, 2].map((i) => ({ key: String(y - i), label: String(y - i) }));
  return { months, quarters, years };
}

/** Etiqueta legible de un periodo: "octubre 2026", "T4 2026", "2026" */
export function periodLabel(p: string) {
  let m = /^(\d{4})-(\d{2})$/.exec(p);
  if (m) return new Date(+m[1], +m[2] - 1, 1).toLocaleDateString("es-CO", { month: "long", year: "numeric" });
  m = /^(\d{4})-Q([1-4])$/.exec(p);
  if (m) return `T${m[2]} ${m[1]}`;
  return p;
}

/**
 * Evalúa una regla sobre un valor ya cargado (listas que filtran en memoria).
 * Devuelve undefined si la regla no aplica (valor inválido), para ignorarla.
 */
export function matchValue(kind: FieldKind, op: string, raw: string, v: unknown): boolean | undefined {
  const empty = v === null || v === undefined || v === "";
  if (op === "set") return !empty;
  if (op === "unset") return empty;
  if (op === "true") return v === true;
  if (op === "false") return v !== true;
  if (op === "in" || op === "nin") {
    const vals = raw.split(MULTI_SEP).map((x) => x.trim()).filter(Boolean);
    if (!vals.length) return undefined;
    const hit = !empty && vals.includes(String(v));
    return op === "in" ? hit : !hit;
  }
  if (kind === "text" || kind === "select") {
    const s = empty ? "" : String(v).toLowerCase(), q = raw.toLowerCase();
    if (op === "contains") return s.includes(q);
    if (op === "ncontains") return !s.includes(q);
    if (op === "eq") return s === q;
    if (op === "ne") return s !== q;
    return undefined;
  }
  if (kind === "number") {
    const a = Number(v), b = Number(raw);
    if (!Number.isFinite(b) || empty) return empty ? false : undefined;
    return op === "eq" ? a === b : op === "ne" ? a !== b : op === "gt" ? a > b : op === "gte" ? a >= b : op === "lt" ? a < b : op === "lte" ? a <= b : undefined;
  }
  if (kind === "date") {
    const d = new Date(raw);
    if (Number.isNaN(d.getTime())) return undefined;
    if (empty) return false;
    const t = (v instanceof Date ? v : new Date(String(v))).getTime(), from = d.getTime(), next = from + 86_400_000;
    return op === "eq" ? t >= from && t < next : op === "gte" ? t >= from : op === "lte" ? t < next : op === "gt" ? t >= next : op === "lt" ? t < from : undefined;
  }
  return undefined;
}

/** ¿El registro cumple los filtros personalizados? (cx = todas; cada grupo cg = todas o cualquiera). */
export function matchCustom(L: { custom: Rule[]; customGroups: RuleGroup[] }, test: (r: Rule) => boolean | undefined) {
  for (const r of L.custom) if (test(r) === false) return false;
  for (const g of L.customGroups) {
    const res = g.rules.map(test).filter((x): x is boolean => x !== undefined);
    if (!res.length) continue;
    if (g.mode === "any" ? !res.some(Boolean) : !res.every(Boolean)) return false;
  }
  return true;
}
