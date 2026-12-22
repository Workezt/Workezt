/**
 * Dotación de ley: reglas puras (sin base de datos), para probarlas solas.
 *
 *  - Periodos de ley: 30 de abril, 31 de agosto y 20 de diciembre (arts. 230 y 232 C.S.T.).
 *  - Derecho: hasta 2 SMMLV y tres meses o más de servicio en la fecha límite → «ley»; menos de tres meses → «nuevo»
 *    (Talento Humano decide); más de 2 SMMLV → «voluntaria» (puede incluirla); sin salario o sin ingreso → «dato».
 *  - Necesidad de compra por prenda × corte × talla: lo que falta entregar − lo que hay en bodega − lo que viene en camino.
 */

export const LETTERS = ["XS", "S", "M", "L", "XL", "XXL", "XXXL"];
const evens = (a: number, b: number) => Array.from({ length: (b - a) / 2 + 1 }, (_, i) => String(a + i * 2));
export const PANTS_WOMEN = evens(6, 20);
export const PANTS_MEN = evens(28, 46);
export const SHOES = Array.from({ length: 14 }, (_, i) => String(33 + i));

/** Juegos de tallas para elegir en el catálogo. */
export const SIZE_SETS: Record<string, { label: string; sizes: string[] }> = {
  letters: { label: "Letras XS a XXXL", sizes: LETTERS },
  pants: { label: "Pantalón: 6 a 20 dama y 28 a 46 caballero", sizes: [...PANTS_WOMEN, ...PANTS_MEN] },
  pantsWomen: { label: "Pantalón dama 6 a 20", sizes: PANTS_WOMEN },
  pantsMen: { label: "Pantalón caballero 28 a 46", sizes: PANTS_MEN },
  shoes: { label: "Calzado 33 a 46", sizes: SHOES },
  overall: { label: "Overol: letras y 28 a 46", sizes: [...LETTERS, ...PANTS_MEN] },
};

export const GROUPS = ["Superior", "Inferior", "Calzado", "Abrigo", "Conjunto", "EPP", "Otro"] as const;

export type Cut = "" | "DAMA" | "CABALLERO";
export const CUT_LABEL: Record<string, string> = { DAMA: "dama", CABALLERO: "caballero", "?": "sexo sin definir", "": "" };
/** Valor del atributo «Corte» de la variante en Inventario. */
export const CUT_VARIANT: Record<string, string> = { DAMA: "Dama", CABALLERO: "Caballero" };

/** Catálogo inicial (genérico): nombre, grupo, tallas, corte, encabezados de Excel que lo reconocen. */
export const DEFAULT_CATALOG: { name: string; group: string; sizes: string[]; hasCut: boolean; aliases: string[] }[] = [
  { name: "Camisa de cuello", group: "Superior", sizes: LETTERS, hasCut: true, aliases: ["camisa cuello", "camisa"] },
  { name: "Camiseta polo", group: "Superior", sizes: LETTERS, hasCut: true, aliases: ["polo", "camisa polo", "camibuso polo", "camibuso"] },
  { name: "Camiseta cuello redondo", group: "Superior", sizes: LETTERS, hasCut: false, aliases: ["tshirt", "t-shirt", "camiseta", "camibuso cuello redondo"] },
  { name: "Jean", group: "Inferior", sizes: [...PANTS_WOMEN, ...PANTS_MEN], hasCut: false, aliases: ["jean", "pantalon jean"] },
  { name: "Pantalón drill", group: "Inferior", sizes: [...PANTS_WOMEN, ...PANTS_MEN], hasCut: false, aliases: ["pantalon drill", "drill", "pantalon"] },
  { name: "Botas de seguridad", group: "Calzado", sizes: SHOES, hasCut: false, aliases: ["botas", "bota", "botas de seguridad"] },
  { name: "Zapatos", group: "Calzado", sizes: SHOES, hasCut: false, aliases: ["zapatos", "zapato"] },
  { name: "Chaqueta", group: "Abrigo", sizes: LETTERS, hasCut: false, aliases: ["chaqueta", "chaqueta jean", "buzo"] },
  { name: "Overol dos piezas", group: "Conjunto", sizes: [...LETTERS, ...PANTS_MEN], hasCut: false, aliases: ["overol", "overol dos piezas", "overol enterizo"] },
  { name: "Antifluido dos piezas", group: "Conjunto", sizes: LETTERS, hasCut: false, aliases: ["antifluido", "antifluido dos piezas"] },
];

// ───────── Texto ─────────
export const norm = (s: unknown) => String(s ?? "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/\s+/g, " ").trim();
export const digits = (s: unknown) => String(s ?? "").replace(/[^0-9A-Za-z]/g, "").toUpperCase();
/** «JUAN  PÉREZ de la ROSA» → «Juan Pérez de la Rosa» */
export const titleCase = (s: string) => String(s || "").toLowerCase().replace(/\s+/g, " ").trim()
  .replace(/(^|\s)(\S)/g, (_m, a: string, b: string) => a + b.toUpperCase())
  .replace(/ (De|Del|La|Los|Las|Y)(?= )/g, (x) => x.toLowerCase());
/** «OPERARIO DE PLANTA» → «Operario de planta» (siglas comunes en mayúscula) */
export const sentence = (s: unknown) => {
  const t = String(s ?? "").toLowerCase().replace(/\s+/g, " ").trim();
  return (t.charAt(0).toUpperCase() + t.slice(1)).replace(/\b(pvc|cnc|hseq|sst|epp|sena)\b/gi, (x) => x.toUpperCase());
};
/** Tallas escritas a mano: «m, L ,xl» → ["M","L","XL"], sin repetir. */
export const parseSizes = (s: string) => [...new Set(String(s).split(/[,;\n]/).map((x) => x.trim().toUpperCase().replace(/\s+/g, "")).filter(Boolean))];
/** Orden natural de tallas: letras en su orden, números de menor a mayor. */
export const sizeOrder = (t: string) => { const i = LETTERS.indexOf(t); return i >= 0 ? i : Number(t) || 999; };

// ───────── Periodos ─────────
const DEADLINE: Record<number, string> = { 1: "04-30", 2: "08-31", 3: "12-20" };
export const periodDeadline = (year: number, n: number) => `${year}-${DEADLINE[n]}`;
export const periodLabel = (p: { year: number; n: number }) => `Periodo ${p.n} de ${p.year}`;
export const nextPeriod = (p: { year: number; n: number }) => (p.n < 3 ? { year: p.year, n: p.n + 1 } : { year: p.year + 1, n: 1 });
/** Periodo en el que cae un día: 1 = enero–abril, 2 = mayo–agosto, 3 = septiembre–diciembre. */
export function periodFor(day: string) {
  const year = Number(day.slice(0, 4)), m = Number(day.slice(5, 7));
  return { year, n: m <= 4 ? 1 : m <= 8 ? 2 : 3 };
}
/** Días entre dos días civiles "YYYY-MM-DD" (b − a). */
export const daysBetween = (a: string, b: string) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000);

/** Día en que se cumplen tres meses desde el ingreso (31 de noviembre no existe: 30). */
export function threeMonthsFrom(hire: string) {
  const [y, m, d] = hire.split("-").map(Number);
  const target = new Date(Date.UTC(y, m - 1 + 3, 1));
  const last = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0)).getUTCDate();
  target.setUTCDate(Math.min(d, last));
  return target.toISOString().slice(0, 10);
}

// ───────── Derecho ─────────
export type Entitlement = "ley" | "nuevo" | "voluntaria" | "dato";
export const ENTITLEMENT: Record<Entitlement, { label: string; tone: string; hint: string }> = {
  ley: { label: "Le corresponde por ley", tone: "emerald", hint: "Gana hasta dos salarios mínimos y lleva tres meses o más" },
  nuevo: { label: "Menos de 3 meses", tone: "amber", hint: "En la fecha límite no cumple tres meses de servicio: Talento Humano decide" },
  voluntaria: { label: "Entrega voluntaria", tone: "slate", hint: "Gana más de dos salarios mínimos: la empresa decide si la incluye" },
  dato: { label: "Falta un dato", tone: "rose", hint: "Falta el salario o la fecha de ingreso en su ficha" },
};

/** Derecho de una persona en un periodo, calculado con su ficha. */
export function entitlement(e: { salary: number | null; hireDate: string | null }, deadline: string, smmlv: number): Entitlement {
  if (e.hireDate && threeMonthsFrom(e.hireDate) > deadline) return "nuevo";
  if (e.salary != null && e.salary > 2 * smmlv) return "voluntaria";
  if (e.salary == null || !e.hireDate) return "dato";
  return "ley";
}

/**
 * ¿Recibe en el periodo? La decisión de Talento Humano manda. Sin decisión: ley, nuevo y dato reciben
 * (los nuevos y los que tienen datos pendientes se señalan para revisar); la voluntaria no, salvo que se incluya.
 */
export function receives(right: Entitlement, decision: boolean | null | undefined, kitSize: number) {
  if (kitSize === 0) return false;
  if (decision != null) return decision;
  return right !== "voluntaria";
}

// ───────── Corte y llaves ─────────
/** Corte de una prenda para una persona: «?» si la prenda tiene corte y el sexo no está definido. */
export const cutFor = (hasCut: boolean, sex: string | null | undefined): Cut | "?" => (!hasCut ? "" : sex === "F" ? "DAMA" : sex === "M" ? "CABALLERO" : "?");
export const key = (itemId: string, cut: string, size: string) => `${itemId}~${cut}~${size}`;
export const splitKey = (k: string) => { const [itemId, cut, size] = k.split("~"); return { itemId, cut, size }; };

// ───────── Avance y necesidades ─────────
export type KitLine = { itemId: string; size: string; qty: number };
export type Person = {
  id: string; name: string; sex: string | null; receives: boolean; kit: KitLine[];
  /** Entregado en el periodo por prenda */ delivered: Map<string, number>;
};

/** Lo que le falta a una persona en el periodo, prenda por prenda. */
export function pendingOf(p: Person) {
  if (!p.receives) return [];
  return p.kit.map((k) => ({ ...k, total: k.qty, qty: Math.max(0, k.qty - (p.delivered.get(k.itemId) ?? 0)) })).filter((x) => x.qty > 0);
}

export type Progress = { status: "no" | "pen" | "par" | "ok"; total: number; done: number };
export function progressOf(p: Person): Progress {
  if (!p.receives) return { status: "no", total: 0, done: 0 };
  let total = 0, done = 0;
  for (const k of p.kit) { total += k.qty; done += Math.min(k.qty, p.delivered.get(k.itemId) ?? 0); }
  return { status: done >= total ? "ok" : done ? "par" : "pen", total, done };
}
export const PROGRESS: Record<Progress["status"], { label: string; tone: string }> = {
  pen: { label: "Pendiente", tone: "amber" }, par: { label: "Parcial", tone: "amber" }, ok: { label: "Completa", tone: "emerald" }, no: { label: "No recibe", tone: "slate" },
};

/** Lo pendiente de todas las personas por prenda × corte × talla; lo que no tiene talla se cuenta aparte. */
export function needs(people: Person[], hasCut: (itemId: string) => boolean) {
  const out = new Map<string, number>();
  let noSize = 0;
  for (const p of people) {
    for (const x of pendingOf(p)) {
      if (!x.size) { noSize += x.qty; continue; }
      const k = key(x.itemId, cutFor(hasCut(x.itemId), p.sex), x.size);
      out.set(k, (out.get(k) ?? 0) + x.qty);
    }
  }
  return { byKey: out, noSize };
}

/** De lo pendiente: cuánto cubre la bodega, cuánto viene en camino y cuánto falta comprar. */
export function balance(need: Map<string, number>, noSize: number, stock: Map<string, number>, transit: Map<string, number>) {
  const toBuy = new Map<string, number>();
  let pending = noSize, inStock = 0, ordered = 0, buy = noSize;
  for (const [k, q] of need) {
    const h = Math.min(q, Math.max(0, stock.get(k) ?? 0));
    const v = Math.min(q - h, Math.max(0, transit.get(k) ?? 0));
    const f = q - h - v;
    pending += q; inStock += h; ordered += v; buy += f;
    if (f > 0) toBuy.set(k, f);
  }
  return { toBuy, pending, inStock, ordered, buy, noSize };
}

// ───────── Datos por completar ─────────
export type CheckInput = {
  sex: string | null; hireDate: string | null; position: string | null; department: string | null; salary: number | null; document: string | null;
  kit: { itemId: string; size: string; group: string; name: string }[];
};
export const CHECKS: Record<string, string> = {
  prendas: "Sin prendas asignadas", talla: "Con una talla por confirmar", sexo: "Sexo y talla de pantalón no coinciden", calzado: "Sin calzado",
  ficha: "Ficha incompleta", salario: "Sin dato de salario", cedula: "Sin cédula",
};
/** Qué le falta revisar a una persona (llaves de CHECKS) y el detalle legible. */
export function checksOf(e: CheckInput) {
  const keys = new Set<string>(), notes: string[] = [];
  if (!e.kit.length) { keys.add("prendas"); notes.push("sin prendas asignadas"); }
  for (const k of e.kit.filter((x) => !x.size)) { keys.add("talla"); notes.push(`falta la talla de ${k.name.toLowerCase()}`); }
  for (const k of e.kit.filter((x) => x.group === "Inferior" && /^\d+$/.test(x.size))) {
    const n = Number(k.size);
    if (e.sex === "M" && n <= 20) { keys.add("sexo"); notes.push(`${k.name.toLowerCase()} en talla de dama con sexo masculino`); }
    if (e.sex === "F" && n >= 28) { keys.add("sexo"); notes.push(`${k.name.toLowerCase()} en talla de caballero con sexo femenino`); }
  }
  if (e.kit.length && !e.kit.some((k) => k.group === "Calzado")) { keys.add("calzado"); notes.push("sin calzado"); }
  if (!e.sex) { keys.add("ficha"); notes.push("falta el sexo"); }
  if (!e.hireDate) { keys.add("ficha"); notes.push("falta la fecha de ingreso"); }
  if (!e.position) { keys.add("ficha"); notes.push("falta el cargo"); }
  if (!e.department) { keys.add("ficha"); notes.push("falta el área"); }
  if (e.salary == null && e.kit.length) { keys.add("salario"); notes.push("falta el salario"); }
  if (!e.document) { keys.add("cedula"); notes.push("falta la cédula"); }
  return { keys, notes };
}

// ───────── Importación del Excel ─────────
export type SheetRows = { name: string; rows: unknown[][] };
export type ImportedPerson = {
  sheet: string; row: number; company: string; name: string; hireDate: string | null; rawHire: string; area: string; areaCode: string; site: string;
  position: string; sex: string; salary: number | null; salaryFlag: "si" | "no" | null; document: string;
  sizes: { header: string; value: string }[];
};
export type ParsedBook = { people: ImportedPerson[]; garmentHeaders: string[]; skippedSheets: string[]; duplicates: string[] };

const COLS: Record<string, RegExp> = {
  company: /^empresa/, name: /^(nombres?|nombre completo|nombres y apellidos)$/, hire: /^fecha de ingreso/, area: /^(area|departamento)/, position: /^cargo/,
  sex: /^sexo|^genero/, salary: /salario|sueldo/, document: /^(cedula|numero de documento|documento|identificacion|cc)\b/, site: /^sede/,
};
/** Columnas que el Excel trae calculadas y no son prendas. */
const IGNORED = /^(mas de 3 meses|cumple 3 meses|derecho|recibe|por revisar|observaciones?|notas?|item|no\.?|#|consecutivo|edad|telefono|celular|correo)$/;

/** Fecha de Excel (Date, número de serie o texto) → "YYYY-MM-DD". */
export function excelDate(v: unknown): string | null {
  if (v instanceof Date && !Number.isNaN(v.getTime())) return v.toISOString().slice(0, 10);
  if (typeof v === "number" && v > 20000 && v < 80000) return new Date(Date.UTC(1899, 11, 30) + Math.round(v) * 86_400_000).toISOString().slice(0, 10);
  const t = String(v ?? "").trim();
  const iso = /^(\d{4})-(\d{1,2})-(\d{1,2})/.exec(t), loc = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/.exec(t);
  const [y, m, d] = iso ? [iso[1], iso[2], iso[3]] : loc ? [loc[3], loc[2], loc[1]] : [];
  if (!y) return null;
  const k = `${y}-${m!.padStart(2, "0")}-${d!.padStart(2, "0")}`;
  return new Date(`${k}T00:00:00Z`).toISOString().slice(0, 10) === k ? k : null;
}

/**
 * Área del Excel: quita el código contable inicial («1020 - PRODUCCION») y, si empieza por el nombre de una sede conocida
 * («PLANTA NORTE - BODEGA»), separa la sede. `sites`: sedes que ya existen o que trae la columna Sede.
 */
export function splitArea(v: unknown, sites: string[]) {
  if (v == null || v instanceof Date) return { area: "", code: "", site: "" };
  let s = String(v).replace(/\s+/g, " ").trim(), code = "", site = "";
  const m = /^(\d{3,6})\s*-*\s*(.*)$/.exec(s);
  if (m) { code = m[1]; s = m[2]; }
  for (const name of [...sites].sort((a, b) => b.length - a.length)) {
    const n = norm(name);
    if (n && norm(s).startsWith(n + " ") || norm(s) === n) {
      const rest = s.slice(name.length).replace(/^[\s-]+/, "");
      if (rest) { site = name; s = rest; }
      break;
    }
  }
  return { area: sentence(s.replace(/^[\s-]+/, "")), code, site };
}

const cellText = (v: unknown) => (v == null ? "" : v instanceof Date ? v.toISOString().slice(0, 10) : String(v).replace(/\s+/g, " ").trim());

/**
 * Lee las hojas del Excel de dotación: en cada hoja busca la fila de títulos que trae «Nombres» y «Fecha de ingreso».
 * Las demás columnas (que no son datos de la persona) son prendas y su celda trae la talla.
 */
export function parseWorkbook(sheets: SheetRows[], knownSites: string[] = []): ParsedBook {
  const people: ImportedPerson[] = [], skippedSheets: string[] = [], duplicates: string[] = [];
  const garmentHeaders = new Set<string>();
  const seen = new Set<string>();
  for (const sh of sheets) {
    const hi = sh.rows.findIndex((r) => r.some((c) => COLS.name.test(norm(c))) && r.some((c) => COLS.hire.test(norm(c))));
    if (hi < 0) { skippedSheets.push(sh.name.trim()); continue; }
    const head = sh.rows[hi].map((c) => norm(c));
    const col = (k: string) => head.findIndex((h) => COLS[k].test(h));
    const C = Object.fromEntries(Object.keys(COLS).map((k) => [k, col(k)])) as Record<string, number>;
    const used = new Set(Object.values(C).filter((i) => i >= 0));
    const garments = head.map((h, j) => (used.has(j) || !h || IGNORED.test(h) ? null : cellText(sh.rows[hi][j]))).map((h, j) => (h ? { j, header: h } : null)).filter((x): x is { j: number; header: string } => !!x);
    garments.forEach((g) => garmentHeaders.add(g.header));
    // Sedes que trae el archivo: sirven para separarlas del área
    const sites = [...new Set([...knownSites, ...(C.site >= 0 ? sh.rows.slice(hi + 1).map((r) => cellText(r[C.site])).filter(Boolean) : [])])];
    sh.rows.slice(hi + 1).forEach((r, i) => {
      const get = (k: string) => (C[k] >= 0 ? r[C[k]] : null);
      const name = cellText(get("name"));
      if (!name) return;
      const document = digits(get("document"));
      const company = cellText(get("company"));
      const dupKey = document || `${norm(company)}|${norm(name)}`;
      if (seen.has(dupKey)) { duplicates.push(titleCase(name)); return; }
      seen.add(dupKey);
      const rawHire = cellText(get("hire"));
      const a = splitArea(get("area"), sites);
      // Hay archivos con el área en la columna de cargo («1020 - PRODUCCION»)
      let position = sentence(get("position")), area = a.area, code = a.code, site = a.site;
      if (!area && /^\d{3,6}\s*-/.test(cellText(get("position")))) { const b = splitArea(get("position"), sites); area = b.area; code = b.code; site = site || b.site; position = ""; }
      const sx = cellText(get("sex")).toUpperCase();
      const salRaw = get("salary");
      const salText = norm(salRaw);
      const salNum = typeof salRaw === "number" ? salRaw : /^[\d.,$\s]+$/.test(cellText(salRaw)) && cellText(salRaw) ? Number(cellText(salRaw).replace(/[$\s.]/g, "").replace(",", ".")) : null;
      people.push({
        sheet: sh.name.trim(), row: hi + i + 2, company, name: titleCase(name), hireDate: excelDate(get("hire")), rawHire, area, areaCode: code,
        site: cellText(get("site")) ? sentence(cellText(get("site"))) : site ? sentence(site) : "", position, sex: /^(F|M)/.test(sx) ? sx[0] : sx === "MUJER" ? "F" : sx === "HOMBRE" ? "M" : "",
        salary: salNum != null && Number.isFinite(salNum) && salNum > 0 ? salNum : null, salaryFlag: salText === "si" ? "si" : salText === "no" ? "no" : null, document,
        sizes: garments.map((g) => ({ header: g.header, value: cellText(r[g.j]).toUpperCase() })).filter((s) => s.value),
      });
    });
  }
  return { people, garmentHeaders: [...garmentHeaders], skippedSheets, duplicates };
}

/** Grupo y tallas probables de una prenda nueva según las tallas que trae el Excel. */
export function guessGarment(header: string, values: string[]) {
  const nums = values.filter((v) => /^\d+$/.test(v)).map(Number);
  const h = norm(header);
  if (/bota|zapato|calzado|tenis/.test(h) || (nums.length && nums.every((n) => n >= 33 && n <= 46) && !/pantal|jean/.test(h))) return { group: "Calzado", sizes: SHOES };
  if (/pantal|jean|drill|lino|sudadera/.test(h) || (nums.length && nums.every((n) => n <= 46))) return { group: "Inferior", sizes: [...PANTS_WOMEN, ...PANTS_MEN] };
  if (/overol|antifluido|conjunto/.test(h)) return { group: "Conjunto", sizes: [...LETTERS, ...PANTS_MEN] };
  if (/chaqueta|buzo|abrigo/.test(h)) return { group: "Abrigo", sizes: LETTERS };
  return { group: "Superior", sizes: LETTERS };
}

/** ¿El texto de la columna Empresa es esta empresa? (sin «S.A.S.», tildes ni mayúsculas) */
export function sameCompany(a: string, names: string[]) {
  const clean = (s: string) => norm(s).replace(/\b(s\.?\s?a\.?\s?s\.?|s\.?a\.?|ltda\.?|sas)\b/g, "").replace(/[^a-z0-9]/g, "");
  const x = clean(a);
  return !!x && names.some((n) => { const y = clean(n); return !!y && (x === y || x.includes(y) || y.includes(x)); });
}
