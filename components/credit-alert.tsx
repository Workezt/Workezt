import Link from "@/components/plink";
import type { CreditStatus } from "@/lib/apps/credit";
import { money } from "@/lib/ui/format";

/** Aviso de cupo de crédito y mora al vender. No bloquea: solo informa para decidir. */
export function CreditAlert({ status, customerId, currency, what = "este documento" }: { status: CreditStatus; customerId: string; currency?: string; what?: string }) {
  if (!status.exceeds && !status.inArrears) return null;
  const m = (v: number) => money(v, currency);
  return (
    <div role="alert" className="mb-4 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-900">
      <p className="font-semibold">{status.exceeds && status.inArrears ? "Cliente en mora y sobre el cupo" : status.exceeds ? "Supera el cupo de crédito" : "Cliente en mora"}</p>
      <ul className="mt-1 space-y-0.5">
        {status.inArrears && <li>Tiene <b>{m(status.overdue)}</b> en facturas vencidas.</li>}
        {status.exceeds && status.limit !== null && (
          <li>Cupo <b>{m(status.limit)}</b> · ya usa {m(status.used)}{status.pendingOrders > 0 ? ` (incluye ${m(status.pendingOrders)} de pedidos sin facturar)` : ""}{status.adding > 0 ? ` · con ${what} quedaría en ${m(status.used + status.adding)}` : ""}.</li>
        )}
      </ul>
      <p className="mt-1 text-xs text-rose-800">Puedes continuar; revisa con cartera antes de despachar. <Link href={`/crm/customers/${customerId}`} className="underline">Ver cliente</Link></p>
    </div>
  );
}
