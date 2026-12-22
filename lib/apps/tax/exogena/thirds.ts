import type { ExecContext } from "@/lib/core/context";
import { nitDv, splitNit } from "../fiscal";

/**
 * Datos del tercero que piden los formatos de exógena: tipo y número de documento, DV, apellidos y nombres (persona
 * natural) o razón social (persona jurídica), dirección, departamento y municipio (código DANE) y país.
 * Salen de los datos tributarios (RUT) del cliente o proveedor y, si no hay, de su ficha; los colaboradores, de su ficha.
 */

export type Third = {
  key: string;
  kind: "customer" | "supplier" | "employee" | "pos" | "minor";
  idType: string; id: string; dv: string;
  /** Persona natural: apellidos y nombres; persona jurídica: razón social */
  natural: boolean;
  last1: string; last2: string; first1: string; first2: string; company: string;
  /** Nombre como se ve en Workezt */
  name: string;
  address: string; dept: string; city: string; country: string;
  /** Enlace a la ficha donde se corrige */
  href?: string;
};

/** Código de país de la DIAN para Colombia (tabla de países de exógena; verificar con el anexo del año). */
export const COUNTRY_CO = "169";

/** Tercero agrupado de cuantías menores (resolución de exógena: NIT 222222222, tipo de documento 43). */
export const MINOR_ID = "222222222";
export const MINOR_TYPE = "43";
/** Consumidor final sin identificar en la factura electrónica y el punto de venta (Res. 000165 de 2023: 222222222222). */
export const FINAL_CONSUMER_ID = "222222222222";

/** Tipo de documento de la ficha del colaborador → código DIAN. */
const EMP_DOC: Record<string, string> = { CC: "13", CE: "22", TI: "12", PPT: "48", PEP: "47", PASAPORTE: "41", NIT: "31" };
/** Tipo de documento del punto de venta (texto libre o código) → código DIAN. */
const POS_DOC: Record<string, string> = { CC: "13", "13": "13", NIT: "31", "31": "31", CE: "22", "22": "22", PASAPORTE: "41", "41": "41", TI: "12", "12": "12", PPT: "48", "48": "48", PEP: "47", "47": "47", "42": "42", "50": "50" };

/**
 * Separa un nombre de persona natural en apellidos y nombres. Con 4 palabras se asume «nombre nombre apellido apellido»,
 * con 3 «nombre apellido apellido» y con 2 «nombre apellido». Es una suposición: queda como aviso para revisar.
 */
export function splitPersonName(full: string) {
  const w = full.trim().split(/\s+/).filter(Boolean);
  if (w.length >= 4) return { first1: w[0], first2: w.slice(1, w.length - 2).join(" "), last1: w[w.length - 2], last2: w[w.length - 1] };
  if (w.length === 3) return { first1: w[0], first2: "", last1: w[1], last2: w[2] };
  if (w.length === 2) return { first1: w[0], first2: "", last1: w[1], last2: "" };
  return { first1: w[0] ?? "", first2: "", last1: "", last2: "" };
}

const blank = { last1: "", last2: "", first1: "", first2: "", company: "" };

function build(base: Omit<Third, "last1" | "last2" | "first1" | "first2" | "company" | "natural">, natural: boolean): Third {
  return natural ? { ...base, natural, ...blank, ...splitPersonName(base.name) } : { ...base, natural, ...blank, company: base.name };
}

/** Terceros de clientes y proveedores de la empresa (por id). */
export async function loadThirds(ctx: ExecContext) {
  const [profiles, customers, suppliers, employees] = await Promise.all([
    ctx.db.fiscalProfile.findMany({ where: { partnerType: { in: ["customer", "supplier"] } } }),
    ctx.db.customer.findMany({ select: { id: true, name: true, taxId: true, address: true, city: true } }),
    ctx.db.supplier.findMany({ select: { id: true, name: true, taxId: true, address: true, city: true } }),
    ctx.db.employee.findMany({ select: { id: true, name: true, documentType: true, documentNumber: true, privateAddress: true, city: true } }),
  ]);
  const prof = new Map(profiles.map((p) => [`${p.partnerType}:${p.partnerId}`, p]));
  const out = new Map<string, Third>();
  const partner = (kind: "customer" | "supplier", x: { id: string; name: string; taxId: string | null; address: string | null; city: string | null }) => {
    const p = prof.get(`${kind}:${x.id}`);
    const href = kind === "customer" ? `/tax/partners/customer/${x.id}` : `/tax/partners/supplier/${x.id}`;
    if (p) {
      return build({ key: `${kind}:${x.id}`, kind, idType: p.idType, id: p.idNumber, dv: p.idType === "31" ? p.dv || (p.idNumber ? nitDv(p.idNumber) : "") : "", name: p.legalName || x.name,
        address: p.address, dept: p.cityCode.slice(0, 2), city: p.cityCode.slice(2), country: p.country === "CO" || !p.country ? COUNTRY_CO : p.country, href }, p.personType === "NATURAL");
    }
    const { number, dv } = splitNit(x.taxId ?? "");
    return build({ key: `${kind}:${x.id}`, kind, idType: "31", id: number, dv: dv || (number ? nitDv(number) : ""), name: x.name, address: x.address ?? "", dept: "", city: "", country: COUNTRY_CO, href }, false);
  };
  for (const c of customers) out.set(`customer:${c.id}`, partner("customer", c));
  for (const s of suppliers) out.set(`supplier:${s.id}`, partner("supplier", s));
  for (const e of employees) {
    const idType = EMP_DOC[e.documentType] ?? "13";
    const id = (e.documentNumber ?? "").replace(idType === "41" ? /\s/g : /\D/g, "");
    out.set(`employee:${e.id}`, build({ key: `employee:${e.id}`, kind: "employee", idType, id, dv: idType === "31" && id ? nitDv(id) : "", name: e.name, address: e.privateAddress ?? "", dept: "", city: "", country: COUNTRY_CO, href: `/hr/employees/${e.id}` }, true));
  }
  return out;
}

/** Cliente del punto de venta identificado en la orden (sin cliente registrado). */
export function posThird(o: { customerDocType: string | null; customerDoc: string | null; customerName: string }): Third | null {
  const doc = (o.customerDoc ?? "").replace(/[^\dA-Za-z]/g, "");
  if (!doc || doc === FINAL_CONSUMER_ID || /^2{9,}$/.test(doc)) return null;
  const idType = POS_DOC[(o.customerDocType ?? "").toUpperCase()] ?? "13";
  const { number, dv } = idType === "31" ? splitNit(o.customerDoc ?? "") : { number: doc, dv: "" };
  return build({ key: `pos:${idType}:${number}`, kind: "pos", idType, id: number, dv: idType === "31" ? dv || nitDv(number) : "", name: o.customerName || "Cliente punto de venta", address: "", dept: "", city: "", country: COUNTRY_CO }, idType !== "31");
}

export const minorThird = (label = "Cuantías menores"): Third => ({ key: "minor", kind: "minor", idType: MINOR_TYPE, id: MINOR_ID, dv: "", natural: false, ...blank, company: label, name: label, address: "", dept: "", city: "", country: COUNTRY_CO });

/** Lo que le falta a un tercero para reportarlo en exógena. */
export function thirdGaps(t: Third): string[] {
  if (t.kind === "minor") return [];
  const g: string[] = [];
  if (!t.id) g.push("número de documento");
  if (t.idType === "31" && t.id && !t.dv) g.push("dígito de verificación");
  if (t.natural && (!t.last1 || !t.first1)) g.push("primer apellido y primer nombre");
  if (!t.natural && !t.company) g.push("razón social");
  if (t.country === COUNTRY_CO && t.kind !== "pos") {
    if (!t.address) g.push("dirección");
    if (!/^\d{2}$/.test(t.dept) || !/^\d{3}$/.test(t.city)) g.push("código DANE del municipio");
  }
  return g;
}
