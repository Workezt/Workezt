import Link from "@/components/plink";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { btn, input } from "@/components/ui";
import { dayDate, localDay } from "@/lib/apps/accounting";
import { runSync } from "./actions";

const isYmd = (v: unknown): v is string => typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(dayDate(v).getTime());

/** Rango ?from=&to= (por defecto: año en curso hasta hoy). */
export async function rangeParams(sp: Promise<Record<string, string | string[] | undefined>>) {
  const p = await sp;
  const today = localDay();
  const from = isYmd(p.from) ? p.from : `${today.slice(0, 4)}-01-01`;
  const to = isYmd(p.to) ? p.to : today;
  return { from, to, fromDate: dayDate(from), toDate: dayDate(to), params: p };
}

/** Fecha de una columna @db.Date (día sin hora). */
export const day = (d: Date) => d.toLocaleDateString("es-CO", { day: "2-digit", month: "short", year: "numeric", timeZone: "UTC" });

/** Formato contable: negativos entre paréntesis, sin símbolo. */
export const amt = (v: number) => {
  if (v === 0) return "—";
  const s = Math.abs(v).toLocaleString("es-CO", { minimumFractionDigits: 0, maximumFractionDigits: 2 });
  return v < 0 ? `(${s})` : s;
};

/** Filtro de rango por GET (conserva otros parámetros como ocultos). */
export function RangeForm({ from, to, path, keep = {} }: { from: string; to: string; path: string; keep?: Record<string, string> }) {
  const y = localDay().slice(0, 4);
  const quick = [
    { label: "Este año", from: `${y}-01-01`, to: localDay() },
    { label: "Año anterior", from: `${Number(y) - 1}-01-01`, to: `${Number(y) - 1}-12-31` },
    { label: "Este mes", from: `${localDay().slice(0, 7)}-01`, to: localDay() },
  ];
  const qs = (f: string, t: string) => new URLSearchParams({ ...keep, from: f, to: t }).toString();
  return (
    <div className="flex flex-wrap items-end gap-2">
      <form method="get" action={path} className="flex flex-wrap items-end gap-2">
        {Object.entries(keep).map(([k, v]) => <input key={k} type="hidden" name={k} value={v} />)}
        <label className="text-xs text-slate-500">Desde<input type="date" name="from" defaultValue={from} className={`${input} mt-1 max-w-40`} /></label>
        <label className="text-xs text-slate-500">Hasta<input type="date" name="to" defaultValue={to} className={`${input} mt-1 max-w-40`} /></label>
        <button className={btn.secondary}>Ver</button>
      </form>
      {quick.map((q) => <Link key={q.label} href={`${path}?${qs(q.from, q.to)}`} className={btn.small}>{q.label}</Link>)}
    </div>
  );
}

/** Aviso de documentos pendientes de contabilizar, con botón para hacerlo. */
export function PendingBanner({ pending, canWrite }: { pending: number; canWrite: boolean }) {
  if (!pending) return null;
  return (
    <div className="mb-6 flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">
      <p><strong>{pending.toLocaleString("es-CO")}</strong> documento(s) de Facturación, Finanzas o Punto de venta aún no tienen asiento. Los reportes no los incluyen hasta contabilizarlos. Si alguno tiene error, al contabilizar verás el motivo y los demás siguen.</p>
      {canWrite && (
        <ActionForm action={runSync}>
          <SubmitButton className={btn.primary} pendingText="Contabilizando…">Contabilizar pendientes</SubmitButton>
        </ActionForm>
      )}
    </div>
  );
}

export const SOURCE_LABEL: Record<string, string> = {
  manual: "Manual", invoice: "Factura", bill: "Factura proveedor", payment: "Pago", fin_expense: "Gasto", fin_income: "Otro ingreso",
  pos_order: "Punto de venta", pos_cash_move: "Caja del punto de venta", pos_cash_diff: "Arqueo de caja", withholding: "Retención", bank_line: "Extracto", closing: "Cierre", reversal: "Reversión", odoo: "Odoo",
};
export const sourceLabel = (t: string) => SOURCE_LABEL[t] ?? SOURCE_LABEL[t.split(":")[0]] ?? t;

export function sourceHref(type: string, id: string | null) {
  if (!id) return null;
  if (type === "invoice") return `/invoicing/${id}`;
  if (type === "bill") return `/invoicing/bills`;
  if (type === "payment") return `/invoicing/payments`;
  if (type === "fin_expense") return `/finance/expenses`;
  if (type === "fin_income") return `/finance/income`;
  if (type === "pos_order") return `/pos/orders/${id}`;
  if (type === "reversal") return `/accounting/entries/${id}`;
  return null;
}
