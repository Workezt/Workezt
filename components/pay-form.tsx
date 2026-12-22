import { ActionForm, SubmitButton } from "./action-form";
import { payAction } from "@/app/(app)/invoicing/actions";
import { todayKey } from "@/lib/apps/ops-shared";
import { btn } from "./ui";

/** Formulario compacto de pago con diario, fecha (hoy en Colombia, no futura) y referencia (cobro de factura o pago a proveedor). */
export function PayForm({ invoiceId, billId, balance, journals }: { invoiceId?: string; billId?: string; balance: number; journals: { id: string; name: string }[] }) {
  const today = todayKey();
  const field = "rounded-full border border-slate-300 px-3 py-1 text-xs";
  return (
    <ActionForm action={payAction} className="flex flex-wrap items-center gap-1">
      {invoiceId && <input type="hidden" name="invoiceId" value={invoiceId} />}
      {billId && <input type="hidden" name="billId" value={billId} />}
      <input name="amount" type="number" min="1" step="any" defaultValue={balance} className={`w-32 ${field}`} aria-label="Valor" />
      <select name="journalId" className="rounded-full border border-slate-300 px-2 py-1 text-xs" aria-label="Diario">{journals.map((j) => <option key={j.id} value={j.id}>{j.name}</option>)}</select>
      <input name="date" type="date" defaultValue={today} max={today} required className={field} aria-label="Fecha del pago" />
      <input name="reference" maxLength={120} placeholder="Referencia (transferencia, cheque…)" className={`w-44 ${field}`} aria-label="Referencia" />
      <SubmitButton className={btn.small} pendingText="…">{billId ? "Pagar" : "Registrar pago"}</SubmitButton>
    </ActionForm>
  );
}
