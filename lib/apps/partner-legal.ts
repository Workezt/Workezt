import type { ExecContext } from "@/lib/core/context";
import { ValidationError } from "./crm";
import { checkProfile, profileFromForm, profileTaxId, type ProfileData } from "./tax/fiscal";

/**
 * Datos legales de la ficha de un cliente o proveedor, validados sin escribir nada: con ellos se arma el nombre,
 * el NIT y los datos de contacto de la ficha, y el perfil del RUT (FiscalProfile) que usan Impuestos y la factura electrónica.
 * Sin número de documento no hay perfil del RUT (se puede completar después).
 */
export async function legalFromForm(ctx: ExecContext, form: FormData) {
  const raw = profileFromForm(form);
  const email = String(form.get("email") ?? "").trim();
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new ValidationError({ email: "El correo no es válido" });
  if (raw.legalName.length < 2) throw new ValidationError({ legalName: "Escribe la razón social o el nombre completo" });
  const profile: ProfileData | null = raw.idNumber ? await checkProfile(ctx, { ...raw, einvoiceEmail: raw.einvoiceEmail || email }) : null;
  return {
    name: (raw.tradeName || raw.legalName).slice(0, 200),
    taxId: profile ? profileTaxId(profile) : null,
    email: email || null,
    phone: raw.phone || null,
    city: raw.cityName || null,
    address: raw.address || null,
    profile,
  };
}

export const CUSTOMER_EXTRAS = ["website", "mobile", "industry", "legalRepName", "legalRepId", "source", "notes"] as const;
export const SUPPLIER_EXTRAS = ["website", "mobile", "industry", "legalRepName", "legalRepId", "contactName", "contactPosition", "contactEmail", "contactPhone", "bankName", "bankAccountType", "bankAccountNumber", "bankAccountHolder", "notes"] as const;

/** Datos de la ficha que vienen del formulario además del RUT: ausente = no se toca, vacío = sin dato (null con `nulls`). */
export function partnerExtras<K extends string>(form: FormData, keys: readonly K[]): Partial<Record<K, string>>;
export function partnerExtras<K extends string>(form: FormData, keys: readonly K[], nulls: true): Partial<Record<K, string | null>>;
export function partnerExtras<K extends string>(form: FormData, keys: readonly K[], nulls = false) {
  const out: Partial<Record<K, string | null>> = {};
  for (const k of keys) {
    if (!form.has(k)) continue;
    const v = String(form.get(k) ?? "").trim().slice(0, k === "notes" ? 4000 : 500);
    out[k] = nulls ? v || null : v;
  }
  const o = out as Record<string, string | null>;
  if (o.bankAccountType && !["AHORROS", "CORRIENTE"].includes(o.bankAccountType)) o.bankAccountType = nulls ? null : "";
  return out;
}
