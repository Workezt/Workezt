"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { actionContext } from "@/lib/core/context";
import { audit } from "@/lib/core/notify";
import { safeAction } from "@/lib/ui/action";
import type { ActionResult } from "@/components/action-form";
import { ValidationError } from "@/lib/apps/crm";
import {
  ACCOUNT_ROLES, addStatementLines, autoReconcile, closeYear, createAccount, createManualEntry, deleteAccount, deleteStatementLine,
  isSyncedSource, MANUAL_LINES_MAX, parseAmount, parseDay, parseStatement, reconcileWithAccount, reconcileWithPayment, reverseEntry, saveAccountingConfig,
  setLockDate, syncPostings, toggleAccount, unreconcile,
} from "@/lib/apps/accounting";

const write = () => actionContext("accounting.write", "accounting");
const manage = () => actionContext("accounting.close", "accounting");
const s = (form: FormData, k: string) => String(form.get(k) ?? "").trim();
const done = (ok: string): ActionResult => {
  revalidatePath("/accounting", "layout");
  return { ok };
};

export async function runSync(): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await write();
    const r = await syncPostings(ctx, 500);
    const msg = [`${r.posted} documento(s) contabilizado(s)`];
    if (r.reversed) msg.push(`${r.reversed} reversado(s) por anulación`);
    const left = r.pending - r.failed;
    if (left > 0) msg.push(`quedan ${left} por contabilizar: vuelve a ejecutar`);
    // Los que tienen error no frenan a los demás: se muestran con su motivo para corregirlos en su módulo
    if (r.failed) msg.push(`${r.failed} con error (siguen pendientes)`);
    if (r.errors.length) return { error: `${msg.join(" · ")}. Errores: ${r.errors.join(" | ")}${r.failed > r.errors.length ? " | …" : ""}` };
    return done(msg.join(" · "));
  });
}

export async function addEntry(_: ActionResult, form: FormData): Promise<ActionResult> {
  let id = "";
  const res = await safeAction(async () => {
    const ctx = await write();
    const lines = [];
    for (let i = 0; i < MANUAL_LINES_MAX; i++) {
      const accountId = s(form, `account_${i}`);
      const debit = s(form, `debit_${i}`), credit = s(form, `credit_${i}`);
      if (!accountId && !debit && !credit) continue;
      if (!accountId) throw new ValidationError({ lines: `Fila ${i + 1}: elige la cuenta` });
      lines.push({
        accountId, debit: debit ? parseAmount(debit) : 0, credit: credit ? parseAmount(credit) : 0,
        partnerName: s(form, `partner_${i}`), partnerNit: s(form, `nit_${i}`), description: s(form, `desc_${i}`),
      });
    }
    const e = await createManualEntry(ctx, { date: s(form, "date"), journalId: s(form, "journalId"), reference: s(form, "reference"), memo: s(form, "memo"), lines, token: s(form, "token") });
    await audit(ctx, "create", "journal_entry", e.id, { number: e.number });
    id = e.id;
  });
  if (res?.error) return res;
  revalidatePath("/accounting", "layout");
  redirect(`/accounting/entries/${id}`);
}

export async function reverse(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await write();
    const date = s(form, "date");
    const entry = await ctx.db.journalEntry.findUnique({ where: { id: s(form, "id") }, select: { sourceType: true } });
    if (!entry) throw new ValidationError({ id: "Asiento no encontrado" });
    // Reversar el cierre reabre el año: lo hace solo quien puede cerrar periodos
    if (entry.sourceType === "closing" && !ctx.can("accounting.close")) throw new Error("Permiso requerido: accounting.close");
    const rev = await reverseEntry(ctx, s(form, "id"), date ? new Date(`${parseDay(date)}T00:00:00.000Z`) : undefined);
    await audit(ctx, "reverse", "journal_entry", s(form, "id"), { reversal: rev.number });
    // El documento de origen sigue vigente en su módulo y no se vuelve a contabilizar
    if (isSyncedSource(entry.sourceType)) return done(`Asiento reversado con ${rev.number}. El documento de origen sigue vigente y no se volverá a contabilizar: para deshacerlo, anúlalo en su módulo.`);
    return done(`Asiento reversado con ${rev.number}`);
  });
}

export async function addAccount(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await write();
    const a = await createAccount(ctx, { code: s(form, "code"), name: s(form, "name"), type: s(form, "type"), reconcile: form.get("reconcile") === "on" });
    return done(`Cuenta ${a.code} creada`);
  });
}

export async function switchAccount(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await write();
    const a = await toggleAccount(ctx, s(form, "id"));
    return done(a.active ? "Cuenta activada" : "Cuenta desactivada");
  });
}

export async function removeAccount(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await write();
    const a = await deleteAccount(ctx, s(form, "id"));
    await audit(ctx, "delete", "account", a.id, { code: a.code, name: a.name });
    return done(`Cuenta ${a.code} borrada`);
  });
}

export async function importStatement(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await write();
    const { rows, errors } = parseStatement(s(form, "text"));
    if (!rows.length) throw new ValidationError({ text: errors[0] ?? "No se encontraron movimientos. Pega fecha; descripción; valor" });
    const n = await addStatementLines(ctx, s(form, "journalId"), rows);
    const dup = rows.length - n;
    return done(`${n} movimiento(s) importado(s)${dup ? ` · ${dup} ya estaban importados y se omitieron` : ""}${errors.length ? ` · ${errors.length} línea(s) omitida(s): ${errors.slice(0, 3).join(" | ")}` : ""}`);
  });
}

export async function addStatementLine(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await write();
    const amount = parseAmount(s(form, "amount"));
    if (!amount) throw new ValidationError({ amount: "El valor del movimiento debe ser distinto de cero" });
    const signed = s(form, "direction") === "out" ? -Math.abs(amount) : Math.abs(amount);
    await addStatementLines(ctx, s(form, "journalId"), [{ date: parseDay(s(form, "date")), description: s(form, "description") || "Movimiento", reference: s(form, "reference"), amount: signed }], { dedupe: false });
    return done("Movimiento agregado");
  });
}

export async function matchPayment(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await write();
    await reconcileWithPayment(ctx, s(form, "lineId"), s(form, "paymentId"));
    return done("Conciliado");
  });
}

export async function matchAccount(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await write();
    if (!s(form, "accountId")) throw new ValidationError({ accountId: "Elige la cuenta contrapartida" });
    await reconcileWithAccount(ctx, s(form, "lineId"), s(form, "accountId"), s(form, "memo"));
    return done("Conciliado con asiento");
  });
}

export async function runAutoReconcile(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await write();
    await syncPostings(ctx);
    const n = await autoReconcile(ctx, s(form, "journalId"));
    return done(n ? `${n} movimiento(s) conciliado(s) automáticamente` : "No hubo coincidencias exactas; concilia los demás a mano");
  });
}

export async function undoReconcile(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await write();
    await unreconcile(ctx, s(form, "lineId"));
    return done("Conciliación deshecha");
  });
}

export async function removeStatementLine(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await write();
    await deleteStatementLine(ctx, s(form, "lineId"));
    return done("Movimiento eliminado");
  });
}

export async function saveConfig(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await manage();
    const roles = Object.fromEntries(Object.keys(ACCOUNT_ROLES).map((r) => [r, s(form, `role_${r}`)]));
    const journalAccounts: Record<string, string> = {};
    for (const [k, v] of form.entries()) if (k.startsWith("journal_") && String(v).trim()) journalAccounts[k.slice(8)] = String(v).trim();
    await saveAccountingConfig(ctx, { roles, journalAccounts });
    await audit(ctx, "update", "accounting_config", null, { roles, journalAccounts });
    return done("Configuración contable guardada");
  });
}

export async function saveLockDate(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await manage();
    const v = s(form, "lockDate");
    await setLockDate(ctx, v || null);
    await audit(ctx, "update", "accounting_lock", null, { lockDate: v || null });
    return done(v ? `Periodo bloqueado hasta ${v}` : "Bloqueo de periodo retirado");
  });
}

export async function runCloseYear(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await manage();
    // Antes de cerrar, todo lo del año debe quedar contabilizado: si no, entraría al año siguiente sin aviso
    const sync = await syncPostings(ctx, 1000);
    if (sync.errors.length) throw new ValidationError({ year: `Hay documentos que no se pudieron contabilizar; corrígelos antes de cerrar el año: ${sync.errors.slice(0, 3).join(" · ")}` });
    if (sync.pending > 0) throw new ValidationError({ year: `Faltan ${sync.pending} documentos por contabilizar. Ejecuta la contabilización hasta que no quede ninguno y vuelve a cerrar el año.` });
    const r = await closeYear(ctx, Number(s(form, "year")));
    await audit(ctx, "close_year", "journal_entry", r.entry.id, { year: s(form, "year"), result: r.result });
    return done(`Año cerrado con el asiento ${r.entry.number}. ${r.result >= 0 ? "Utilidad" : "Pérdida"}: ${Math.abs(r.result).toLocaleString("es-CO")}`);
  });
}
