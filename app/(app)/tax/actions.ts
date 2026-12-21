"use server";

import { revalidatePath } from "next/cache";
import { actionContext } from "@/lib/core/context";
import { safeAction } from "@/lib/ui/action";
import type { ActionResult } from "@/components/action-form";
import { checkProfile, profileTaxId, storeProfile, type PartnerType } from "@/lib/apps/tax/fiscal";
import type { TenantDb } from "@/lib/core/db";
import { addCustomerWithholding, applyTable, ensureConcepts, ensureTaxAccounts, removeCustomerWithholding, saveConcept, setBillWithholdings, TABLES } from "@/lib/apps/tax/withholding";
import { debitNote, emitInvoice, emitPayroll, emitSupportDoc, lastMessages, retryDocument, saveResolution, saveSettings } from "@/lib/apps/tax/einvoice";
import { saveCertificate, saveUvt } from "@/lib/apps/tax/config";
import { saveDeadline } from "@/lib/apps/tax/reports";
import { crmOwnId, ValidationError, visibleInvoice } from "@/lib/apps/crm";

const s = (f: FormData, k: string) => String(f.get(k) ?? "").trim();
const num = (f: FormData, k: string) => Number(s(f, k).replace(/\s/g, "").replace(",", "."));
const optNum = (f: FormData, k: string) => (s(f, k) === "" ? null : num(f, k));
const write = () => actionContext("tax.write", "tax");

/** Datos del RUT (empresa, cliente o proveedor). */
export async function saveProfileAction(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await write();
    const type = s(form, "partnerType") as PartnerType;
    if (!["org", "customer", "supplier"].includes(type)) throw new Error("Tercero inválido");
    const id = type === "org" ? ctx.orgId : s(form, "partnerId");
    if (type === "customer") await ctx.db.customer.findUniqueOrThrow({ where: { id } });
    if (type === "supplier") await ctx.db.supplier.findUniqueOrThrow({ where: { id } });
    const data = await checkProfile(ctx, {
      personType: s(form, "personType"), idType: s(form, "idType"), idNumber: s(form, "idNumber"), dv: s(form, "dv"), legalName: s(form, "legalName"),
      tradeName: s(form, "tradeName"), vatRegime: s(form, "vatRegime"), responsibilities: form.getAll("responsibilities").map(String),
      incomeDeclarant: form.get("incomeDeclarant") === "on", invoiceObligated: form.get("invoiceObligated") === "on",
      cityCode: s(form, "cityCode"), cityName: s(form, "cityName"), department: s(form, "department"), address: s(form, "address"), postalCode: s(form, "postalCode"),
      einvoiceEmail: s(form, "einvoiceEmail"), phone: s(form, "phone"), ciiu: s(form, "ciiu"), icaRatePerMil: num(form, "icaRatePerMil") || 0,
      defaultConceptId: s(form, "defaultConceptId") || null,
    });
    await ctx.db.$transaction(async (t) => {
      const tx = t as unknown as TenantDb;
      await storeProfile(ctx, type, id, data, tx);
      // La razón social y el NIT de la empresa son los mismos en Ajustes › Empresa
      if (type === "org") await tx.organization.update({ where: { id: ctx.orgId }, data: { legalName: data.legalName, taxId: profileTaxId(data) } });
    });
    if (type === "org") {
      const vatPeriod = s(form, "vatPeriod"), icaPeriod = s(form, "icaPeriod");
      if (["BIMESTRAL", "CUATRIMESTRAL"].includes(vatPeriod) && ["BIMESTRAL", "ANUAL"].includes(icaPeriod)) {
        await ctx.db.fiscalProfile.update({ where: { organizationId_partnerType_partnerId: { organizationId: ctx.orgId, partnerType: "org", partnerId: ctx.orgId } }, data: { vatPeriod, icaPeriod } });
      }
      await ensureTaxAccounts(ctx);
      await ensureConcepts(ctx);
    }
    revalidatePath("/tax");
    if (type === "org") revalidatePath("/settings");
    return { ok: "Datos tributarios guardados" };
  });
}

export async function saveConceptAction(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await write();
    await ensureTaxAccounts(ctx);
    await saveConcept(ctx, {
      id: s(form, "id") || undefined, kind: s(form, "kind"), code: s(form, "code"), name: s(form, "name"), baseUvt: num(form, "baseUvt"), rate: num(form, "rate"),
      rateNonDeclarant: optNum(form, "rateNonDeclarant"), accountCode: s(form, "accountCode"), active: form.get("active") === "on",
    });
    revalidatePath("/tax/withholdings");
    return { ok: "Concepto guardado" };
  });
}

export async function applyTableAction(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await write();
    const t = s(form, "table") as keyof typeof TABLES;
    if (!TABLES[t]) throw new Error("Tabla inválida");
    await ensureTaxAccounts(ctx);
    await applyTable(ctx, t);
    revalidatePath("/tax/withholdings");
    return { ok: `Bases actualizadas: ${TABLES[t].label}` };
  });
}

/** Recalcula (o fija a mano) las retenciones de una factura de proveedor. */
export async function billWithholdingsAction(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await actionContext("invoicing.write", "tax");
    // Un vendedor limitado a lo suyo, o un rol sin costos, no toca facturas de proveedor (igual que al pagar)
    if (crmOwnId(ctx) || ctx.restricted("deny:costs")) throw new ValidationError({ billId: "Factura de proveedor no encontrada" });
    await ensureTaxAccounts(ctx);
    const billId = s(form, "billId");
    const mode = s(form, "mode");
    const manual = mode === "manual"
      ? form.getAll("conceptId").map((c, i) => ({ conceptId: String(c), base: Number(String(form.getAll("base")[i] ?? "").replace(",", ".")) })).filter((m) => m.conceptId)
      : mode === "none" ? [] : undefined;
    const r = await setBillWithholdings(ctx, billId, manual);
    revalidatePath(`/invoicing/bills/${billId}`);
    return { ok: r.rows.length ? `Retenciones aplicadas: ${r.total.toLocaleString("es-CO")}` : "La compra quedó sin retenciones" };
  });
}

export async function customerWithholdingAction(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await actionContext("invoicing.write", "tax");
    const id = s(form, "invoiceId");
    await visibleInvoice(ctx, id);
    await ensureTaxAccounts(ctx);
    await addCustomerWithholding(ctx, id, { kind: s(form, "kind"), base: num(form, "base"), rate: num(form, "rate"), conceptName: s(form, "conceptName") });
    revalidatePath(`/invoicing/${id}`);
    return { ok: "Retención registrada" };
  });
}

export async function removeCustomerWithholdingAction(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await actionContext("invoicing.write", "tax");
    if (crmOwnId(ctx)) {
      const w = await ctx.db.withholding.findUnique({ where: { id: s(form, "id") }, select: { sourceType: true, sourceId: true } });
      if (!w || w.sourceType !== "invoice") throw new ValidationError({ id: "Retención no encontrada" });
      await visibleInvoice(ctx, w.sourceId);
    }
    await removeCustomerWithholding(ctx, s(form, "id"));
    revalidatePath(`/invoicing/${s(form, "invoiceId")}`);
  });
}

// ───────────────────────────── Documentos electrónicos ─────────────────────────────

export async function saveSettingsAction(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await write();
    await saveSettings(ctx, { provider: s(form, "provider"), environment: s(form, "environment"), softwareId: s(form, "softwareId"), softwarePin: s(form, "softwarePin"), apiUser: s(form, "apiUser"), autoSend: form.get("autoSend") === "on" });
    revalidatePath("/tax/einvoicing");
    return { ok: "Configuración guardada" };
  });
}

export async function saveResolutionAction(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await write();
    await saveResolution(ctx, {
      id: s(form, "id") || undefined, docType: s(form, "docType"), number: s(form, "number"), issuedAt: s(form, "issuedAt") || undefined, prefix: s(form, "prefix"),
      rangeFrom: num(form, "rangeFrom"), rangeTo: num(form, "rangeTo"), next: s(form, "next") ? num(form, "next") : undefined,
      validFrom: s(form, "validFrom") || undefined, validTo: s(form, "validTo") || undefined, technicalKey: s(form, "technicalKey"), active: form.get("active") === "on",
    });
    revalidatePath("/tax/einvoicing");
    return { ok: "Resolución guardada" };
  });
}

/** Resultado del envío con la respuesta del proveedor o de la DIAN, para que se vea sin abrir el documento. */
function outcome(doc: { status: string; number: string; messages: unknown; sentAt: Date | null }) {
  const why = lastMessages(doc).slice(0, 3).join(" · ");
  if (doc.status === "accepted") return { ok: `${doc.number} aceptado` };
  if (doc.status === "rejected") return { error: `${doc.number} fue rechazado${why ? `: ${why}` : ""}. Corrige los datos y usa «Reenviar».` };
  if (doc.status === "draft") return { error: `${doc.number} no se pudo enviar${why ? `: ${why}` : ""}` };
  return { ok: `${doc.number} enviado; falta la respuesta de la DIAN` };
}

export async function emitInvoiceAction(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await actionContext("invoicing.write", "tax");
    const id = s(form, "invoiceId");
    await visibleInvoice(ctx, id);
    const doc = await emitInvoice(ctx, id);
    revalidatePath(`/invoicing/${id}`);
    return outcome(doc);
  });
}

export async function emitSupportDocAction(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await actionContext("invoicing.write", "tax");
    if (crmOwnId(ctx) || ctx.restricted("deny:costs")) throw new ValidationError({ billId: "Factura de proveedor no encontrada" });
    const id = s(form, "billId");
    const doc = await emitSupportDoc(ctx, id);
    revalidatePath(`/invoicing/bills/${id}`);
    return outcome(doc);
  });
}

export async function emitPayrollAction(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await write();
    const month = s(form, "month");
    const ids = form.getAll("employeeId").map(String).filter(Boolean);
    if (!ids.length) throw new Error("Selecciona al menos un empleado");
    const results: { ok: boolean; text: string }[] = [];
    for (const id of ids) {
      try {
        const doc = await emitPayroll(ctx, id, month);
        results.push(doc.status === "accepted" ? { ok: true, text: doc.number } : { ok: false, text: `${doc.number}: ${lastMessages(doc).join(" ") || "sin respuesta"}` });
      } catch (e) {
        const err = e as Error;
        results.push({ ok: false, text: err.name?.startsWith("PrismaClient") ? "Colaborador no encontrado" : err.message });
      }
    }
    revalidatePath("/tax/payroll");
    const bad = results.filter((r) => !r.ok);
    if (bad.length) return { error: `${results.length - bad.length} aceptadas, ${bad.length} con problemas: ${bad.map((b) => b.text).slice(0, 3).join(" · ")}` };
    return { ok: `${results.length} nóminas electrónicas aceptadas` };
  });
}

export async function resendAction(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await write();
    const doc = await retryDocument(ctx, s(form, "id"));
    revalidatePath("/tax/einvoicing");
    revalidatePath(`/tax/einvoicing/${doc.id}`);
    return outcome(doc);
  });
}

export async function debitNoteAction(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await actionContext("invoicing.write", "tax");
    const id = s(form, "invoiceId");
    await visibleInvoice(ctx, id);
    const nd = await debitNote(ctx, id, { amount: num(form, "amount"), taxRate: num(form, "taxRate"), reason: s(form, "reason") });
    revalidatePath(`/invoicing/${id}`);
    return { ok: `Nota débito ${nd.number} creada` };
  });
}

export async function saveDeadlineAction(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await write();
    const filed = s(form, "filed");
    await saveDeadline(ctx, { obligation: s(form, "obligation"), period: s(form, "period"), dueDate: form.has("dueDate") ? s(form, "dueDate") : undefined, filed: filed ? filed === "1" : undefined });
    revalidatePath("/tax/calendar");
  });
}

/** UVT de un año (si la DIAN publicó una que Workezt aún no trae). Vacío = usar la oficial. */
export async function saveUvtAction(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await write();
    const raw = s(form, "value").replace(/[.\s$]/g, "");
    await saveUvt(ctx, num(form, "year"), raw === "" ? null : Number(raw.replace(",", ".")));
    revalidatePath("/tax", "layout");
    return { ok: raw === "" ? "Se usará la UVT oficial" : "UVT guardada" };
  });
}

/** Vencimiento del certificado de firma digital. */
export async function saveCertificateAction(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await write();
    await saveCertificate(ctx, s(form, "certExpiresAt"), s(form, "certHolder"));
    revalidatePath("/tax", "layout");
    return { ok: "Certificado guardado" };
  });
}
