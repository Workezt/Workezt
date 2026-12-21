import type { ExecContext } from "@/lib/core/context";
import { getEntity } from "@/lib/core/entities";
import { getFieldDefs, relationTarget, validateField, validateCustomFields, type FieldDef } from "@/lib/core/custom-fields";
import { parseAmount, parseDateKey } from "@/lib/core/parse";
import type { TenantDb } from "@/lib/core/db";
import { CustomerInput, createCustomer, ValidationError } from "@/lib/apps/crm";
import { checkSupplierTaxId } from "@/lib/apps/partners";
import { SUPPLIER_EXTRAS } from "@/lib/apps/partner-legal";
import { checkProfile, ID_TYPES, profileTaxId, RESPONSIBILITIES, splitNit, storeProfile, VAT_REGIMES, type ProfileData, type ProfileInput } from "@/lib/apps/tax/fiscal";
import { createEmployee } from "@/lib/apps/hr";
import { ProductInput, createProduct } from "@/lib/apps/inventory";

/**
 * Import Engine: CSV/XLSX → mapeo de columnas → validación completa → importación.
 * Nunca inserta datos inválidos silenciosamente: si hay errores el usuario los ve
 * fila por fila y debe decidir explícitamente importar solo las filas válidas.
 */
export const IMPORTABLE = ["customer", "product", "supplier", "contact", "employee"] as const;

/** `run` = la fila pasó la validación pero falló al guardarse. */
export type RowError = { row: number; field: string; message: string; run?: boolean };
type Ctx = ExecContext & { can?: (permission: string) => boolean };
type Row = Record<string, string>;

/** Datos del RUT de clientes y proveedores: no son columnas de la ficha sino de su perfil tributario (FiscalProfile). */
const RUT_COLUMNS = [
  { key: "rut.personType", label: "Tipo de persona", required: false },
  { key: "rut.idType", label: "Tipo de documento", required: false },
  { key: "rut.dv", label: "DV", required: false },
  { key: "rut.vatRegime", label: "Régimen de IVA", required: false },
  { key: "rut.responsibilities", label: "Responsabilidades fiscales", required: false },
  { key: "rut.einvoiceEmail", label: "Correo factura electrónica", required: false },
  { key: "rut.cityCode", label: "Código DANE del municipio", required: false },
  { key: "rut.department", label: "Departamento", required: false },
  { key: "rut.postalCode", label: "Código postal", required: false },
];

/** Columnas que no son un campo del registro sino una referencia a otro por su nombre o documento (o datos del RUT). */
const REFERENCES: Record<string, { key: string; label: string; required: boolean }[]> = {
  customer: RUT_COLUMNS,
  supplier: RUT_COLUMNS,
  employee: [
    { key: "department", label: "Departamento", required: false },
    { key: "managerDocument", label: "Documento del jefe", required: false },
  ],
  contact: [{ key: "customer", label: "Cliente (nombre o NIT)", required: false }],
};

const norm = (s: string) => s.toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/[^a-z0-9]/g, "");
/** NIT o documento comparable: sin puntos ni espacios y sin dígito de verificación. */
const docKey = (v: unknown) => String(v ?? "").trim().replace(/-\d$/, "").replace(/[^\da-z]/gi, "").toLowerCase();

/** Encabezados únicos y con nombre: dos columnas iguales no se pisan. */
function table(records: string[][]) {
  const nonEmpty = records.filter((r) => r.some((v) => v.trim() !== ""));
  const seen = new Map<string, number>();
  const headers = (nonEmpty.shift() ?? []).map((raw, i) => {
    const h = raw.trim().replace(/\s+/g, " ") || `Columna ${i + 1}`;
    const n = (seen.get(h) ?? 0) + 1;
    seen.set(h, n);
    return n > 1 ? `${h} (${n})` : h;
  });
  return { headers, rows: nonEmpty.map((r): Row => Object.fromEntries(headers.map((h, i) => [h, (r[i] ?? "").trim()]))) };
}

/** Excel en español suele guardar CSV en Windows-1252: sin esto las tildes y la ñ llegan dañadas. */
export function decodeCsv(buf: ArrayBuffer | Uint8Array) {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(buf);
  } catch {
    return new TextDecoder("windows-1252").decode(buf);
  }
}

/** Parser CSV con comillas, separador coma, punto y coma o tabulador (autodetectado). */
export function parseCsv(text: string) {
  const clean = text.replace(/^﻿/, "");
  const firstLine = clean.split(/\r?\n/, 1)[0] ?? "";
  const count = (c: string) => firstLine.split(c).length;
  const sep = [",", ";", "\t"].reduce((best, c) => (count(c) > count(best) ? c : best));
  const records: string[][] = [];
  let field = "", row: string[] = [], quoted = false;
  for (let i = 0; i < clean.length; i++) {
    const c = clean[i];
    if (quoted) {
      if (c === '"' && clean[i + 1] === '"') { field += '"'; i++; }
      else if (c === '"') quoted = false;
      else field += c;
    } else if (c === '"' && field === "") quoted = true;
    else if (c === sep) { row.push(field); field = ""; }
    else if (c === "\n" || c === "\r") {
      if (c === "\r" && clean[i + 1] === "\n") i++;
      row.push(field); records.push(row); row = []; field = "";
    } else field += c;
  }
  if (field || row.length) { row.push(field); records.push(row); }
  return table(records);
}

export async function parseXlsx(buf: Buffer) {
  const { readSheet } = await import("read-excel-file/node");
  const data = (await readSheet(buf)) as unknown[][];
  const cell = (v: unknown) => {
    if (v === null || v === undefined) return "";
    if (v instanceof Date) return v.toISOString().slice(0, 10);
    // Un número de Excel con tres decimales (1.234) no es "mil doscientos treinta y cuatro"
    if (typeof v === "number") return String(v).replace(/(\.\d{3})$/, "$10");
    return String(v).trim();
  };
  return table(data.map((r) => r.map(cell)));
}

export async function targetFields(ctx: Ctx, entityType: string) {
  const def = getEntity(entityType);
  const base = def.fields
    .filter((f) => f.importable && !(f.key === "salaryAmount" && ctx.can && !ctx.can("hr.payroll.write")))
    .map((f) => ({ key: f.key, label: f.label, required: !!f.required }));
  const custom = def.customizable
    ? (await getFieldDefs(ctx.db, entityType)).map((f) => ({ key: `cf.${f.key}`, label: `${f.label} (personalizado)`, required: f.required }))
    : [];
  return [...base, ...(REFERENCES[entityType] ?? []), ...custom];
}

/** Otros nombres con los que suelen llegar las columnas. */
const SYNONYMS: Record<string, string[]> = {
  name: ["nombre", "razonsocial", "nombrecompleto", "cliente", "proveedor", "producto", "descripcion", "nombredelproducto", "empleado", "colaborador", "nombresyapellidos"],
  taxId: ["nit", "documento", "identificacion", "cedula", "nitcedula", "rut"], documentNumber: ["cedula", "documento", "identificacion", "cc", "numerodedocumento"],
  email: ["correo", "correoelectronico", "mail"], phone: ["telefono", "celular", "movil", "whatsapp"], city: ["ciudad", "municipio"],
  sku: ["codigo", "referencia", "ref", "codigoproducto"], barcode: ["codigodebarras", "ean", "ean13"], category: ["categoria", "familia", "linea", "grupo"],
  unit: ["unidad", "unidaddemedida", "um"], price: ["precio", "precioventa", "preciodeventa", "pvp"], cost: ["costo", "costounitario", "preciocompra"], taxRate: ["iva", "impuesto"],
  stock: ["existencia", "existencias", "cantidad", "inventario", "saldo"], minStock: ["minimo", "stockminimo"], position: ["cargo", "puesto"], site: ["sede"],
  hireDate: ["ingreso", "fechaingreso", "fechadeingreso"], salaryAmount: ["salario", "sueldo", "salariobase"], department: ["area", "departamento"], managerDocument: ["documentojefe", "cedulajefe"],
  customer: ["empresa", "cliente"],
  address: ["direccion", "domicilio", "direccionfiscal"], mobile: ["celular", "movil", "whatsapp"], website: ["web", "sitioweb", "paginaweb", "url", "www"],
  industry: ["sector", "actividad", "actividadeconomica", "industria", "giro"], legalRepName: ["representantelegal", "replegal", "representante"],
  legalRepId: ["documentorepresentante", "cedularepresentante", "cedularepresentantelegal", "documentorepresentantelegal"], source: ["origen", "fuente", "canal", "comollego"],
  notes: ["notas", "nota", "observaciones", "comentarios"], contactName: ["contacto", "nombrecontacto", "personadecontacto"], contactPosition: ["cargocontacto", "cargodelcontacto"],
  contactEmail: ["correocontacto", "emailcontacto"], contactPhone: ["telefonocontacto", "celularcontacto"], bankName: ["banco", "entidadbancaria", "entidadfinanciera"],
  bankAccountType: ["tipodecuenta", "tipocuenta"], bankAccountNumber: ["numerodecuenta", "numerocuenta", "cuenta", "nocuenta", "cuentabancaria"], bankAccountHolder: ["titular", "titulardelacuenta", "titularcuenta"],
  "rut.personType": ["tipopersona", "tipodepersona", "persona", "naturaleza"], "rut.idType": ["tipodocumento", "tipodedocumento", "tipoid", "tipoidentificacion", "tipodeidentificacion"],
  "rut.dv": ["dv", "digitoverificacion", "digitodeverificacion"], "rut.vatRegime": ["regimen", "regimeniva", "regimendeiva", "regimentributario", "responsabilidadiva"],
  "rut.responsibilities": ["responsabilidades", "responsabilidadesfiscales", "casilla53"], "rut.einvoiceEmail": ["correofacturacion", "correofactura", "emailfacturacion", "correofe", "correofacturaelectronica", "emailfacturaelectronica"],
  "rut.cityCode": ["dane", "codigodane", "codigomunicipio", "codigodanemunicipio"], "rut.department": ["departamento", "depto", "dpto"], "rut.postalCode": ["codigopostal", "cp", "postal"],
};

/** Sugerencia automática de mapeo; cada campo se propone para una sola columna. */
export function suggestMapping(headers: string[], fields: { key: string; label: string }[]) {
  const mapping: Record<string, string> = {};
  const used = new Set<string>();
  const key = (f: { key: string }) => f.key.replace("cf.", "");
  const passes: ((h: string, f: { key: string; label: string }) => boolean)[] = [
    (h, f) => norm(key(f)) === h || norm(f.label.replace(" (personalizado)", "")) === h,
    (h, f) => Boolean(SYNONYMS[f.key]?.includes(h)),
    (h, f) => h.length >= 4 && (norm(f.label).startsWith(h) || h.startsWith(norm(f.label.split(" ")[0]))),
  ];
  for (const match of passes) for (const h of headers) {
    if (mapping[h]) continue;
    const f = fields.find((x) => !used.has(x.key) && match(norm(h), x));
    if (f) { mapping[h] = f.key; used.add(f.key); }
  }
  return mapping;
}

/** Fila → registro. Las celdas vacías no se envían: aplica el valor por defecto del campo. */
function buildRecord(row: Row, mapping: Record<string, string>) {
  const rec: Record<string, string> = {}, customFields: Record<string, unknown> = {};
  for (const [col, target] of Object.entries(mapping)) {
    const v = row[col];
    if (!target || v === undefined || v === "") continue;
    if (target.startsWith("cf.")) customFields[target.slice(3)] = v;
    else rec[target] = v;
  }
  return { rec, customFields };
}

const NUMERIC: Record<string, string[]> = { product: ["price", "cost", "taxRate", "stock", "minStock"], employee: ["salaryAmount"] };
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

type Lookup = (d: FieldDef, v: string) => string | undefined;

/**
 * En el archivo, un campo Usuario o Relación viene escrito (correo, nombre, NIT, código): se traduce al id
 * de un registro de esta empresa. Se carga una sola vez por validación o tanda.
 */
async function referenceLookup(ctx: ExecContext, defs: FieldDef[]): Promise<Lookup> {
  const targets = new Set(defs.map((d) => (d.type === "user" ? "user" : d.type === "relation" ? relationTarget(d) ?? "customer" : "")).filter(Boolean));
  const index = new Map<string, Map<string, string>>();
  const add = (t: string, id: string, ...keys: (string | null | undefined)[]) => {
    const m = index.get(t) ?? new Map<string, string>();
    index.set(t, m);
    m.set(id, id);
    for (const k of keys) if (k && norm(k)) m.set(norm(k), id);
  };
  for (const t of targets) {
    if (t === "user") for (const m of await ctx.db.membership.findMany({ where: { status: "ACTIVE" }, select: { userId: true, user: { select: { name: true, email: true } } } })) add(t, m.userId, m.user.email, m.user.name);
    if (t === "customer") for (const c of await ctx.db.customer.findMany({ select: { id: true, name: true, taxId: true } })) add(t, c.id, c.name, docKey(c.taxId));
    if (t === "supplier") for (const c of await ctx.db.supplier.findMany({ select: { id: true, name: true, taxId: true } })) add(t, c.id, c.name, docKey(c.taxId));
    if (t === "product") for (const c of await ctx.db.product.findMany({ select: { id: true, name: true, sku: true } })) add(t, c.id, c.name, c.sku);
    if (t === "employee") for (const c of await ctx.db.employee.findMany({ select: { id: true, name: true, documentNumber: true } })) add(t, c.id, c.name, docKey(c.documentNumber));
  }
  return (d, v) => {
    const m = index.get(d.type === "user" ? "user" : relationTarget(d) ?? "customer");
    return m?.get(v.trim()) ?? m?.get(norm(v)) ?? m?.get(norm(docKey(v)));
  };
}

/** Convierte números y fechas escritos a mano; devuelve los errores de formato. */
function typed(entityType: string, row: Row, mapping: Record<string, string>, defs: FieldDef[], lookup?: Lookup) {
  const { rec, customFields } = buildRecord(row, mapping);
  const problems: [string, string][] = [];
  for (const d of defs) {
    const v = customFields[d.key];
    if (v === undefined) continue;
    if (d.type === "number" || d.type === "currency") customFields[d.key] = parseAmount(v) ?? v;
    if (d.type === "date") customFields[d.key] = parseDateKey(v) ?? "fecha inválida";
    if ((d.type === "user" || d.type === "relation") && lookup) {
      const id = lookup(d, String(v));
      if (id) customFields[d.key] = id;
      else problems.push([`cf.${d.key}`, `${d.label}: no se encontró "${v}" en Workezt`]);
    }
  }
  const out: Record<string, unknown> = { ...rec, customFields };
  for (const k of NUMERIC[entityType] ?? []) {
    if (rec[k] === undefined) continue;
    let n = parseAmount(rec[k].replace(/%$/, ""));
    if (n === null || Number.isNaN(n)) { problems.push([k, `"${rec[k]}" no es un número`]); continue; }
    if (n < 0) { problems.push([k, "No puede ser negativo"]); continue; }
    // Excel guarda 19 % como 0,19
    if (k === "taxRate" && n > 0 && n < 1) n = Math.round(n * 10000) / 100;
    out[k] = n;
  }
  if (rec.hireDate !== undefined) {
    const d = parseDateKey(rec.hireDate);
    if (d) out.hireDate = d; else problems.push(["hireDate", `"${rec.hireDate}" no es una fecha. Usa día/mes/año o año-mes-día`]);
  }
  if (rec.email !== undefined && !EMAIL.test(rec.email)) problems.push(["email", "Correo inválido"]);
  if (entityType === "supplier") {
    if (rec.contactEmail !== undefined && !EMAIL.test(rec.contactEmail)) problems.push(["contactEmail", "El correo del contacto no es válido"]);
    if (rec.bankAccountType !== undefined) {
      const t = BANK_TYPES[norm(rec.bankAccountType)];
      if (t) out.bankAccountType = t; else problems.push(["bankAccountType", `"${rec.bankAccountType}" no es un tipo de cuenta: escribe AHORROS o CORRIENTE`]);
    }
  }
  return { rec: out, customFields, problems };
}

const BANK_TYPES: Record<string, string> = { ahorros: "AHORROS", ahorro: "AHORROS", cuentadeahorros: "AHORROS", ca: "AHORROS", corriente: "CORRIENTE", cuentacorriente: "CORRIENTE", cc: "CORRIENTE" };
const PERSON_ALIASES: Record<string, string> = { natural: "NATURAL", personanatural: "NATURAL", pn: "NATURAL", juridica: "JURIDICA", personajuridica: "JURIDICA", pj: "JURIDICA", empresa: "JURIDICA", sociedad: "JURIDICA" };
const ID_ALIASES: Record<string, string> = {
  nit: "31", cc: "13", cedula: "13", ce: "22", cedulaextranjeria: "22", pasaporte: "41", pa: "41", pp: "41", nitextranjero: "50", nitdeotropais: "50",
  ti: "12", tarjetaidentidad: "12", rc: "11", registrocivil: "11", pep: "47", ppt: "48", die: "42", documentoextranjero: "42",
};
const VAT_ALIASES: Record<string, string> = {
  responsable: "RESPONSABLE_IVA", responsableiva: "RESPONSABLE_IVA", comun: "RESPONSABLE_IVA", regimencomun: "RESPONSABLE_IVA",
  noresponsable: "NO_RESPONSABLE_IVA", noresponsableiva: "NO_RESPONSABLE_IVA", simplificado: "NO_RESPONSABLE_IVA", regimensimplificado: "NO_RESPONSABLE_IVA",
  simple: "SIMPLE", regimensimple: "SIMPLE", rst: "SIMPLE",
};
const RESP_ALIASES: Record<string, string> = { "13": "O-13", "15": "O-15", "23": "O-23", "47": "O-47", noaplica: "R-99-PN", ninguna: "R-99-PN", r99: "R-99-PN", agentederetencion: "O-23", regimensimple: "O-47" };
/** Código a partir del código mismo, de su nombre («Cédula de ciudadanía») o de una abreviatura («CC»). */
const toCode = (list: readonly { code: string; label: string }[], aliases: Record<string, string>, v: string) =>
  list.find((x) => norm(x.code) === norm(v) || norm(x.label) === norm(v))?.code ?? aliases[norm(v)];
/** Errores del perfil (checkProfile) en la columna de la importación que los causó. */
const RUT_ERROR_KEY: Record<string, string> = { idNumber: "taxId", legalName: "name" };

/**
 * Datos del RUT de la fila, con los mismos valores por defecto que el formulario. Solo si trae número de documento.
 * Sin tipo de documento: NIT si trae DV (o «-7» al final) o es persona jurídica; cédula si es persona natural; y si no
 * dice nada, NIT cuando tiene forma de NIT de empresa (9 dígitos que empiezan por 8 o 9) y cédula en otro caso.
 * Deja en `rec.taxId` el NIT como se guarda en la ficha (900123456-7).
 */
async function importProfile(ctx: ExecContext, rec: Record<string, unknown>, problems: [string, string][]): Promise<ProfileData | null> {
  const s = (k: string) => String(rec[k] ?? "").trim();
  const idNumber = s("taxId");
  if (!idNumber) return null;
  const before = problems.length;
  const personType = s("rut.personType") ? PERSON_ALIASES[norm(s("rut.personType"))] : undefined;
  if (s("rut.personType") && !personType) problems.push(["rut.personType", `"${s("rut.personType")}" no es un tipo de persona: escribe Natural o Jurídica`]);
  let idType = s("rut.idType") ? toCode(ID_TYPES, ID_ALIASES, s("rut.idType")) : undefined;
  if (s("rut.idType") && !idType) problems.push(["rut.idType", `"${s("rut.idType")}" no es un tipo de documento: escribe NIT, CC (cédula), CE, pasaporte…`]);
  const digits = splitNit(idNumber);
  const companyShape = /^[89]\d{8}$/.test(digits.number);
  idType ??= digits.dv || s("rut.dv") || personType === "JURIDICA" ? "31" : personType === "NATURAL" ? "13" : companyShape ? "31" : "13";
  const vatRegime = s("rut.vatRegime") ? toCode(VAT_REGIMES, VAT_ALIASES, s("rut.vatRegime")) : "RESPONSABLE_IVA";
  if (!vatRegime) problems.push(["rut.vatRegime", `"${s("rut.vatRegime")}" no es un régimen: escribe Responsable de IVA, No responsable o Simple`]);
  const responsibilities: string[] = [];
  for (const r of s("rut.responsibilities").split(/[,;|]/).map((x) => x.trim()).filter(Boolean)) {
    const c = toCode(RESPONSIBILITIES, RESP_ALIASES, r);
    if (c) responsibilities.push(c); else problems.push(["rut.responsibilities", `"${r}" no es una responsabilidad fiscal: usa los códigos O-13, O-15, O-23, O-47 o R-99-PN separados por coma`]);
  }
  if (problems.length > before) return null;
  // Excel quita el cero inicial del código DANE (05001 → 5001)
  const cityCode = s("rut.cityCode").replace(/\s/g, "");
  const input: ProfileInput = {
    personType: personType ?? ((idType === "31" && companyShape) || idType === "50" ? "JURIDICA" : "NATURAL"), idType, idNumber, dv: s("rut.dv"),
    legalName: s("name"), vatRegime: vatRegime!, responsibilities, incomeDeclarant: true, invoiceObligated: true,
    cityCode: /^\d{4}$/.test(cityCode) ? `0${cityCode}` : cityCode, cityName: s("city"), department: s("rut.department"), address: s("address"),
    postalCode: s("rut.postalCode"), einvoiceEmail: s("rut.einvoiceEmail") || s("email"), phone: s("phone"),
  };
  try {
    const data = await checkProfile(ctx, input);
    rec.taxId = profileTaxId(data);
    return data;
  } catch (e) {
    if (!(e instanceof ValidationError)) throw e;
    for (const [k, m] of Object.entries(e.errors)) problems.push([RUT_ERROR_KEY[k] ?? `rut.${k}`, m]);
    return null;
  }
}

/** Qué hace único a cada registro, para no crear dos veces lo mismo. */
function identities(entityType: string, r: Record<string, unknown>): [string, string][] {
  const name = norm(String(r.name ?? "")), tax = docKey(r.taxId), email = String(r.email ?? "").trim().toLowerCase(), doc = docKey(r.documentNumber);
  switch (entityType) {
    case "product": return [["sku", String(r.sku ?? "").trim()], ["barcode", String(r.barcode ?? "").trim().toUpperCase()]];
    case "employee": return doc ? [["documentNumber", doc]] : [["email", email]];
    case "contact": return [["name", email ? `${name}|${email}` : ""]];
    // Sin NIT, dos clientes son el mismo si se llaman igual
    default: return tax ? [["taxId", tax]] : [["name", name]];
  }
}

async function existingIdentities(ctx: ExecContext, entityType: string) {
  const rows: Record<string, unknown>[] = entityType === "product" ? await ctx.db.product.findMany({ select: { sku: true, barcode: true } })
    : entityType === "customer" ? await ctx.db.customer.findMany({ select: { name: true, taxId: true } })
    : entityType === "supplier" ? await ctx.db.supplier.findMany({ select: { name: true, taxId: true } })
    : entityType === "contact" ? await ctx.db.contact.findMany({ select: { name: true, email: true } })
    : await ctx.db.employee.findMany({ select: { documentNumber: true, email: true } });
  const set = new Set<string>();
  for (const r of rows) {
    for (const [k, v] of identities(entityType, r)) if (v) set.add(`${k}:${v}`);
    // El archivo puede traer el registro sin NIT, o el colaborador sin documento
    if ((entityType === "customer" || entityType === "supplier") && r.name) set.add(`name:${norm(String(r.name))}`);
    if (entityType === "employee" && r.email) set.add(`email:${String(r.email).toLowerCase()}`);
  }
  return set;
}

async function customerIndex(ctx: ExecContext) {
  const index = new Map<string, string>();
  for (const c of await ctx.db.customer.findMany({ select: { id: true, name: true, taxId: true } })) {
    index.set(norm(c.name), c.id);
    if (c.taxId) index.set(docKey(c.taxId), c.id);
  }
  return (v: string) => index.get(docKey(v)) ?? index.get(norm(v));
}

export async function validateRows(ctx: Ctx, entityType: string, rows: Row[], mapping: Record<string, string>) {
  const errors: RowError[] = [];
  const valid: number[] = [];
  const defs = getEntity(entityType).customizable ? await getFieldDefs(ctx.db, entityType) : [];
  const fields = await targetFields(ctx, entityType);
  const label = (k: string) => fields.find((f) => f.key === k)?.label ?? k;
  const targets = Object.values(mapping).filter(Boolean);
  for (const f of fields) {
    const n = targets.filter((t) => t === f.key).length;
    if (f.required && n === 0) errors.push({ row: 0, field: f.label, message: "Campo obligatorio sin columna asignada" });
    if (n > 1) errors.push({ row: 0, field: f.label, message: "Hay varias columnas asignadas a este campo: deja solo una" });
  }
  for (const t of new Set(targets)) if (!fields.some((f) => f.key === t)) errors.push({ row: 0, field: t, message: "No puedes importar este campo" });
  if (errors.length) return { errors, valid };

  const existing = await existingIdentities(ctx, entityType);
  const inFile = new Map<string, number>();
  const findCustomer = entityType === "contact" && targets.includes("customer") ? await customerIndex(ctx) : null;
  const lookup = await referenceLookup(ctx, defs);

  const partner = entityType === "customer" || entityType === "supplier";
  for (const [idx, row] of rows.entries()) {
    const n = idx + 2; // fila 1 = encabezados
    const { rec, customFields, problems } = typed(entityType, row, mapping, defs, lookup);
    // Datos del RUT: mismas reglas que el formulario (DV del NIT, tipo de documento, régimen…)
    if (partner) await importProfile(ctx, rec, problems);
    const found = new Map<string, string>(problems);
    const schema = entityType === "customer" ? CustomerInput : entityType === "product" ? ProductInput : null;
    for (const f of fields) if (f.required && !f.key.startsWith("cf.") && rec[f.key] === undefined && !found.has(f.key)) found.set(f.key, `${f.label} obligatorio`);
    const parsed = schema?.safeParse(rec);
    if (parsed && !parsed.success) for (const i of parsed.error.issues) { const k = String(i.path[0] ?? ""); if (!found.has(k)) found.set(k, i.message); }
    for (const d of defs) {
      if (found.has(`cf.${d.key}`)) continue;
      const [, err] = validateField(d, customFields[d.key]);
      if (err) found.set(`cf.${d.key}`, err);
    }
    if (findCustomer && rec.customer && !findCustomer(String(rec.customer))) found.set("customer", `No existe el cliente "${rec.customer}"`);
    for (const [k, v] of identities(entityType, rec)) {
      if (!v) continue;
      const id = `${k}:${v}`, earlier = inFile.get(id);
      if (existing.has(id)) found.set(k, `Ya existe en Workezt (${String(rec[k] ?? v)})`);
      else if (earlier) found.set(k, `Repetido en el archivo (fila ${earlier})`);
      else inFile.set(id, n);
    }
    if (found.size) errors.push(...[...found].map(([k, message]) => ({ row: n, field: label(k), message })));
    else valid.push(idx);
  }
  return { errors, valid };
}

/** Departamento por nombre; si no existe se crea. */
async function departmentId(ctx: ExecContext, name: string) {
  const where = { kind: "DEPARTMENT", name: { equals: name, mode: "insensitive" as const } };
  return ((await ctx.db.orgUnit.findFirst({ where })) ?? (await ctx.db.orgUnit.create({ data: { organizationId: ctx.orgId, kind: "DEPARTMENT", name } }))).id;
}

type FindCustomer = (v: string) => string | undefined;

async function createRow(ctx: Ctx, entityType: string, row: Row, mapping: Record<string, string>, defs: FieldDef[], lookup: Lookup, findCustomer: FindCustomer | null) {
  const { rec, customFields, problems } = typed(entityType, row, mapping, defs, lookup);
  // Cliente o proveedor con documento: su perfil del RUT se guarda en la misma transacción que la ficha
  const profile = entityType === "customer" || entityType === "supplier" ? await importProfile(ctx, rec, problems) : null;
  if (problems.length) throw new ValidationError(Object.fromEntries(problems));
  if (entityType === "customer") return createCustomer(ctx, rec, undefined, profile ? (tx, id) => storeProfile(ctx, "customer", id, profile, tx) : undefined);
  if (entityType === "product") return createProduct(ctx, rec);
  const str = (k: string) => (rec[k] === undefined ? null : String(rec[k]));
  const cf = validateCustomFields(defs, customFields);
  if (!cf.ok) throw new ValidationError(cf.errors);
  const base = { organizationId: ctx.orgId, name: String(rec.name), email: str("email")?.toLowerCase() ?? null, phone: str("phone"), customFields: cf.values as object };
  if (entityType === "supplier") {
    // Igual que el formulario: DV del NIT y sin repetir NIT (con o sin puntos, guion o DV)
    const taxId = await checkSupplierTaxId(ctx, str("taxId") ?? "");
    const extras = Object.fromEntries(SUPPLIER_EXTRAS.filter((k) => rec[k] !== undefined).map((k) => [k, String(rec[k]).slice(0, k === "notes" ? 4000 : 500)]));
    const data = { ...base, taxId, address: str("address")?.slice(0, 500) ?? null, city: str("city")?.slice(0, 500) ?? null, ...extras };
    return ctx.db.$transaction(async (t) => {
      const tx = t as unknown as TenantDb;
      const supplier = await tx.supplier.create({ data });
      if (profile) await storeProfile(ctx, "supplier", supplier.id, profile, tx);
      return supplier;
    });
  }
  if (entityType === "contact") {
    const customerId = rec.customer && findCustomer ? findCustomer(String(rec.customer)) : undefined;
    return ctx.db.contact.create({ data: { ...base, position: str("position"), ...(customerId ? { customerId } : {}) } });
  }
  const { employee } = await createEmployee(ctx, {
    name: base.name, email: base.email, phone: base.phone, position: str("position"), documentNumber: str("documentNumber"), site: str("site"),
    hireDate: rec.hireDate ? new Date(`${rec.hireDate}T00:00:00.000Z`) : null, salaryAmount: (rec.salaryAmount as number | undefined) ?? null,
    departmentId: rec.department ? await departmentId(ctx, String(rec.department)) : null,
  });
  if (Object.keys(cf.values).length) await ctx.db.employee.update({ where: { id: employee.id }, data: { customFields: cf.values as object } });
  return employee;
}

/** Al final se enlazan los jefes: así no importa el orden de las filas. */
async function linkManagers(ctx: ExecContext, rows: Row[], mapping: Record<string, string>): Promise<RowError[]> {
  if (!Object.values(mapping).includes("managerDocument")) return [];
  const people = await ctx.db.employee.findMany({ select: { id: true, documentNumber: true, managerId: true } });
  const byDoc = new Map(people.filter((p) => p.documentNumber).map((p) => [docKey(p.documentNumber), p]));
  const byId = new Map(people.map((p) => [p.id, p]));
  const errors: RowError[] = [];
  for (const [i, row] of rows.entries()) {
    const { rec } = buildRecord(row, mapping);
    const me = rec.documentNumber ? byDoc.get(docKey(rec.documentNumber)) : undefined;
    if (!rec.managerDocument || !me || me.managerId) continue;
    const boss = byDoc.get(docKey(rec.managerDocument));
    let cycle = false;
    for (let p = boss, n = 0; p && n < 100; p = p.managerId ? byId.get(p.managerId) : undefined, n++) if (p.id === me.id) { cycle = true; break; }
    if (!boss || cycle) { errors.push({ row: i + 2, field: "Documento del jefe", message: boss ? "El jefe depende de esta misma persona: asígnalo en su ficha" : "No se encontró al jefe: asígnalo en su ficha", run: true }); continue; }
    me.managerId = boss.id;
    await ctx.db.employee.update({ where: { id: me.id }, data: { managerId: boss.id } });
  }
  return errors;
}

/**
 * Importa por tandas (un archivo grande no cabe en una sola petición). Mientras está en IMPORTING,
 * `importedRows` es cuántas filas válidas ya se tomaron; cada fila se aparta antes de crearse, así que
 * un doble clic, otra pestaña o retomar tras un corte no duplican registros.
 */
export async function importBatch(ctx: Ctx, jobId: string, budgetMs = 20_000) {
  const job = await ctx.db.importJob.findUniqueOrThrow({ where: { id: jobId } });
  const rows = job.rows as Row[], mapping = job.mapping as Record<string, string>;
  const skipped = new Set((job.errors as RowError[]).filter((e) => !e.run).map((e) => e.row));
  const todo = rows.map((_, i) => i).filter((i) => !skipped.has(i + 2));
  const stopAt = Date.now() + budgetMs;
  const defs = getEntity(job.entityType).customizable ? await getFieldDefs(ctx.db, job.entityType) : [];
  const lookup = await referenceLookup(ctx, defs);
  // Índice de clientes una sola vez por tanda, no por fila
  const findCustomer = job.entityType === "contact" && Object.values(mapping).includes("customer") ? await customerIndex(ctx) : null;
  let done = job.importedRows;
  const addErrors = async (list: RowError[]) => {
    if (!list.length) return;
    const { errors } = await ctx.db.importJob.findUniqueOrThrow({ where: { id: jobId }, select: { errors: true } });
    await ctx.db.importJob.update({ where: { id: jobId }, data: { errors: [...(errors as RowError[]), ...list] } });
  };
  while (done < todo.length && Date.now() < stopAt) {
    const claim = await ctx.db.importJob.updateMany({ where: { id: jobId, status: "IMPORTING", importedRows: done }, data: { importedRows: done + 1 } });
    if (!claim.count) {
      const now = await ctx.db.importJob.findUniqueOrThrow({ where: { id: jobId }, select: { status: true, importedRows: true } });
      if (now.status !== "IMPORTING") return { finished: true, done: now.importedRows, total: todo.length, justFinished: false };
      done = now.importedRows;
      continue;
    }
    const i = todo[done++];
    try {
      await createRow(ctx, job.entityType, rows[i], mapping, defs, lookup, findCustomer);
    } catch (e) {
      const message = e instanceof ValidationError ? Object.values(e.errors)[0] : "No se pudo guardar esta fila";
      if (!(e instanceof ValidationError)) console.error("[ORKEST] Importación, fila", i + 2, e);
      await addErrors([{ row: i + 2, field: "—", message, run: true }]);
    }
  }
  if (done < todo.length) return { finished: false, done, total: todo.length, justFinished: false };
  const failed = (await ctx.db.importJob.findUniqueOrThrow({ where: { id: jobId }, select: { errors: true } })).errors as RowError[];
  const imported = todo.length - new Set(failed.filter((e) => e.run).map((e) => e.row)).size;
  const closed = await ctx.db.importJob.updateMany({ where: { id: jobId, status: "IMPORTING" }, data: { status: "IMPORTED", importedRows: imported } });
  if (closed.count && job.entityType === "employee") await addErrors(await linkManagers(ctx, rows, mapping));
  return { finished: true, done: imported, total: todo.length, justFinished: closed.count === 1 };
}
