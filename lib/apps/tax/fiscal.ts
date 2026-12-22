import type { ExecContext } from "@/lib/core/context";
import type { TenantDb } from "@/lib/core/db";
import { ValidationError } from "../crm";
import { nitDv } from "./nit";

export { nitDv };

/** Datos del RUT de la empresa, clientes y proveedores (ver prisma/schema/tax.prisma → FiscalProfile). */

export type PartnerType = "org" | "customer" | "supplier";

/** Tipos de documento con su código DIAN (tabla 13.2.1 del anexo técnico de factura electrónica). */
export const ID_TYPES = [
  { code: "31", label: "NIT" },
  { code: "13", label: "Cédula de ciudadanía" },
  { code: "22", label: "Cédula de extranjería" },
  { code: "41", label: "Pasaporte" },
  { code: "42", label: "Documento de identificación extranjero" },
  { code: "50", label: "NIT de otro país" },
  { code: "12", label: "Tarjeta de identidad" },
  { code: "11", label: "Registro civil" },
  { code: "47", label: "PEP (permiso especial de permanencia)" },
  { code: "48", label: "PPT (permiso por protección temporal)" },
] as const;
export const ID_TYPE_LABEL: Record<string, string> = Object.fromEntries(ID_TYPES.map((t) => [t.code, t.label]));

/** Responsabilidades fiscales que pide la factura electrónica (casilla 53 del RUT). */
export const RESPONSIBILITIES = [
  { code: "O-13", label: "Gran contribuyente" },
  { code: "O-15", label: "Autorretenedor" },
  { code: "O-23", label: "Agente de retención IVA" },
  { code: "O-47", label: "Régimen simple de tributación" },
  { code: "R-99-PN", label: "No aplica – otros" },
] as const;

export const VAT_REGIMES = [
  { code: "RESPONSABLE_IVA", label: "Responsable de IVA" },
  { code: "NO_RESPONSABLE_IVA", label: "No responsable de IVA" },
  { code: "SIMPLE", label: "Régimen simple de tributación" },
] as const;

/** Separa «900123456-7» en número y DV. */
export function splitNit(raw: string) {
  const clean = raw.replace(/[.,\s]/g, "");
  const m = clean.match(/^(\d+)-(\d)$/);
  return m ? { number: m[1], dv: m[2] } : { number: clean.replace(/\D/g, ""), dv: "" };
}

export type Profile = Awaited<ReturnType<typeof getProfile>>;

export async function getProfile(ctx: ExecContext, partnerType: PartnerType, partnerId: string) {
  return ctx.db.fiscalProfile.findUnique({ where: { organizationId_partnerType_partnerId: { organizationId: ctx.orgId, partnerType, partnerId } } });
}

/** Perfil de la empresa (si no existe, lo arma con el NIT de la organización). */
export async function orgProfile(ctx: ExecContext) {
  return getProfile(ctx, "org", ctx.orgId);
}

/** Perfil de un cliente o proveedor; si no tiene, se infiere uno básico de su NIT. */
export async function partnerProfile(ctx: ExecContext, partnerType: "customer" | "supplier", partnerId: string, fallback: { name: string; taxId?: string | null; email?: string | null; city?: string | null; address?: string | null }) {
  const p = await getProfile(ctx, partnerType, partnerId);
  if (p) return { ...p, saved: true as const };
  const { number, dv } = splitNit(fallback.taxId ?? "");
  return {
    saved: false as const, partnerType, partnerId, personType: "JURIDICA", idType: "31", idNumber: number, dv: dv || (number ? nitDv(number) : ""),
    legalName: fallback.name, tradeName: "", vatRegime: "RESPONSABLE_IVA", responsibilities: ["R-99-PN"], incomeDeclarant: true, invoiceObligated: true,
    cityCode: "", cityName: fallback.city ?? "", department: "", address: fallback.address ?? "", postalCode: "", country: "CO",
    einvoiceEmail: fallback.email ?? "", phone: "", ciiu: "", icaRatePerMil: 0, defaultConceptId: null as string | null,
  };
}

export type ProfileInput = {
  personType: string; idType: string; idNumber: string; dv?: string; legalName: string; tradeName?: string; vatRegime: string;
  responsibilities: string[]; incomeDeclarant: boolean; invoiceObligated: boolean; cityCode?: string; cityName?: string; department?: string;
  address?: string; postalCode?: string; country?: string; einvoiceEmail?: string; phone?: string; ciiu?: string; icaRatePerMil?: number; defaultConceptId?: string | null;
};

/** Valida y guarda el perfil. Para NIT exige que el DV escrito coincida con el calculado. */
export async function saveProfile(ctx: ExecContext, partnerType: PartnerType, partnerId: string, d: ProfileInput) {
  return storeProfile(ctx, partnerType, partnerId, await checkProfile(ctx, d));
}

export type ProfileData = Awaited<ReturnType<typeof checkProfile>>;

/** Guarda un perfil ya validado con checkProfile. `db` permite hacerlo dentro de una transacción. */
export function storeProfile(ctx: ExecContext, partnerType: PartnerType, partnerId: string, data: ProfileData, db: TenantDb = ctx.db) {
  return db.fiscalProfile.upsert({
    where: { organizationId_partnerType_partnerId: { organizationId: ctx.orgId, partnerType, partnerId } },
    create: { organizationId: ctx.orgId, partnerType, partnerId, ...data },
    update: data,
  });
}

/** NIT o documento como se guarda en la ficha del cliente o proveedor: 900123456-7 o el número. */
export function profileTaxId(p: { idType: string; idNumber: string; dv: string }) {
  return p.idType === "31" && p.dv ? `${p.idNumber}-${p.dv}` : p.idNumber;
}

/**
 * Lee los datos del RUT de un formulario (mismos nombres que ProfileForm y PartnerLegalFields).
 * Un campo que el formulario no trae queda `undefined` y no se toca al guardar: la ficha de Compras o CRM no tiene
 * CIIU, tarifa de ICA ni concepto de retención, y editarla no puede borrarlos.
 */
export function profileFromForm(form: FormData): ProfileInput {
  const s = (k: string) => String(form.get(k) ?? "").trim();
  const opt = (k: string) => (form.has(k) ? s(k) : undefined);
  const ica = opt("icaRatePerMil");
  return {
    personType: s("personType"), idType: s("idType"), idNumber: s("idNumber"), dv: s("dv"), legalName: s("legalName"), tradeName: opt("tradeName"),
    vatRegime: s("vatRegime"), responsibilities: form.getAll("responsibilities").map(String), incomeDeclarant: form.get("incomeDeclarant") === "on",
    invoiceObligated: form.get("invoiceObligated") === "on", cityCode: opt("cityCode"), cityName: opt("cityName"), department: opt("department"),
    address: opt("address"), postalCode: opt("postalCode"), country: opt("country"), einvoiceEmail: opt("einvoiceEmail"), phone: opt("phone"), ciiu: opt("ciiu"),
    icaRatePerMil: ica === undefined ? undefined : ica === "" ? 0 : Number(ica.replace(/\s/g, "").replace(",", ".")),
    defaultConceptId: form.has("defaultConceptId") ? s("defaultConceptId") || null : undefined,
  };
}

/** Valida los datos del RUT y los deja listos para guardar (sin escribir nada). */
export async function checkProfile(ctx: ExecContext, d: ProfileInput) {
  const errors: Record<string, string> = {};
  if (!["NATURAL", "JURIDICA"].includes(d.personType)) errors.personType = "Tipo de persona inválido";
  if (!ID_TYPE_LABEL[d.idType]) errors.idType = "Tipo de documento inválido";
  // «900.123.456-7» escrito completo en el número: el dígito después del guion es el DV, no parte del NIT
  const typed = d.idType === "31" ? splitNit(d.idNumber) : null;
  const idNumber = typed ? typed.number : d.idType === "13" ? d.idNumber.replace(/\D/g, "") : d.idNumber.trim();
  if (!idNumber) errors.idNumber = "Escribe el número de documento";
  else if (d.idType === "31" && !/^\d{1,15}$/.test(idNumber)) errors.idNumber = "El NIT tiene solo números (máximo 15) y, si quieres, el dígito de verificación después de un guion";
  let dv = (d.dv ?? "").trim();
  if (typed?.dv) {
    if (dv && dv !== typed.dv) errors.dv = "El dígito de verificación no coincide con el escrito después del guion";
    dv = typed.dv;
  }
  if (d.idType === "31" && idNumber) {
    const calc = nitDv(idNumber);
    if (dv && dv !== calc) errors.dv = `El dígito de verificación de ese NIT es ${calc}`;
    dv = calc;
  } else dv = "";
  if (d.personType === "JURIDICA" && d.idType !== "31" && d.idType !== "50") errors.idType = "Una persona jurídica se identifica con NIT";
  if (!d.legalName.trim()) errors.legalName = "Escribe la razón social o el nombre";
  if (!VAT_REGIMES.some((r) => r.code === d.vatRegime)) errors.vatRegime = "Régimen inválido";
  const resp = d.responsibilities.filter((r) => RESPONSIBILITIES.some((x) => x.code === r));
  if (d.cityCode && !/^\d{5}$/.test(d.cityCode)) errors.cityCode = "El código DANE del municipio tiene 5 dígitos";
  if (d.einvoiceEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(d.einvoiceEmail)) errors.einvoiceEmail = "Correo inválido";
  const ica = Number(d.icaRatePerMil ?? 0);
  if (!Number.isFinite(ica) || ica < 0 || ica > 50) errors.icaRatePerMil = "Tarifa de ICA por mil inválida";
  if (d.defaultConceptId) {
    const c = await ctx.db.withholdingConcept.findUnique({ where: { id: d.defaultConceptId } });
    if (!c) errors.defaultConceptId = "Concepto de retención inválido";
  }
  if (Object.keys(errors).length) throw new ValidationError(errors);
  // Opcionales: lo que no vino (undefined) no se escribe; al crear el perfil quedan los valores por defecto
  const optional = {
    tradeName: d.tradeName?.trim(), cityCode: d.cityCode, cityName: d.cityName?.trim(), department: d.department?.trim(), address: d.address?.trim(),
    postalCode: d.postalCode?.trim(), country: d.country === undefined ? undefined : d.country || "CO", einvoiceEmail: d.einvoiceEmail?.trim(), phone: d.phone?.trim(),
    ciiu: d.ciiu?.trim(), icaRatePerMil: d.icaRatePerMil === undefined ? undefined : ica, defaultConceptId: d.defaultConceptId === undefined ? undefined : d.defaultConceptId || null,
  };
  type Opt = { [K in keyof typeof optional]?: Exclude<(typeof optional)[K], undefined> };
  const data = {
    personType: d.personType, idType: d.idType, idNumber, dv, legalName: d.legalName.trim(), vatRegime: d.vatRegime,
    responsibilities: resp.length ? resp : ["R-99-PN"], incomeDeclarant: d.personType === "JURIDICA" ? true : d.incomeDeclarant, invoiceObligated: d.invoiceObligated,
    ...(Object.fromEntries(Object.entries(optional).filter(([, v]) => v !== undefined)) as Opt),
  };
  return data;
}

/** Faltantes para que un tercero reciba factura electrónica (o la empresa la emita). */
export function einvoiceGaps(p: { idType: string; idNumber: string; legalName: string; einvoiceEmail: string; address: string; cityCode: string } | null, role: "emisor" | "adquiriente"): string[] {
  if (!p) return [`Faltan los datos tributarios del ${role}`];
  const gaps: string[] = [];
  if (!p.idNumber) gaps.push(`Número de documento del ${role}`);
  if (!p.legalName) gaps.push(`Razón social del ${role}`);
  if (role === "adquiriente" && !p.einvoiceEmail) gaps.push("Correo de facturación electrónica del cliente");
  if (role === "emisor" && (!p.address || !p.cityCode)) gaps.push("Dirección y código DANE del municipio de la empresa");
  return gaps;
}
