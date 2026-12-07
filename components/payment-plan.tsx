import { buildPlan, type PayLine, type PayTrigger } from "@/lib/ui/payment-plan";

const TONE: Record<PayTrigger, string> = { order: "#7c3aed", delivery: "#f59e0b", invoice: "#1a6fe6" };
const LABEL: Record<PayTrigger, string> = { order: "Anticipo", delivery: "Contra entrega", invoice: "Crédito" };
const money = (v: number, currency = "COP") => v.toLocaleString("es-CO", { style: "currency", currency, maximumFractionDigits: 0 });
const day = (d: Date) => d.toLocaleDateString("es-CO", { day: "2-digit", month: "short", year: "numeric" });

/** Reparte lo pagado sobre las cuotas en orden: cuánto cubre cada una. */
function coverage(amounts: number[], paid: number) {
  const out: number[] = [];
  let left = paid;
  for (const a of amounts) {
    out.push(Math.min(a, Math.max(0, left)));
    left -= a;
  }
  return out;
}

/** Barra proporcional del escenario: un tramo por cuota, color según el momento. */
export function PaymentPlanBar({ lines }: { lines: PayLine[] }) {
  return (
    <div>
      <div className="flex h-2 overflow-hidden rounded-full bg-slate-200" aria-hidden="true">
        {lines.map((l, i) => <span key={i} style={{ width: `${Math.min(100, l.percent)}%`, background: TONE[l.trigger], opacity: 1 - i * 0.12 }} />)}
      </div>
      <div className="mt-1.5 flex flex-wrap gap-x-3 gap-y-1 text-[11px] text-slate-500">
        {[...new Set(lines.map((l) => l.trigger))].map((t) => (
          <span key={t} className="inline-flex items-center gap-1"><span className="h-2 w-2 rounded-full" style={{ background: TONE[t] }} />{LABEL[t]}</span>
        ))}
      </div>
    </div>
  );
}

/**
 * Plan de pagos de un documento: cada cuota con su valor, momento, fecha (si ya ocurrió el evento)
 * y, si se pasa lo pagado, qué cuotas están cubiertas.
 */
export function PaymentPlanTable({ lines, total, currency = "COP", paid, refs, compact = false }: {
  lines: PayLine[]; total: number; currency?: string; paid?: number;
  refs?: { approvedAt?: Date | null; deliveredAt?: Date | null; invoicedAt?: Date | null }; compact?: boolean;
}) {
  const plan = buildPlan(lines, total, refs);
  const got = coverage(plan.map((r) => r.amount), paid ?? 0);
  const now = new Date();
  return (
    <table className="w-full text-sm">
      <thead>
        <tr className="text-left text-[11px] uppercase tracking-wider text-slate-500">
          <th className="py-1.5 pr-2 font-semibold">Cuota</th><th className="py-1.5 pr-2 font-semibold">Cuándo</th>
          {!compact && <th className="py-1.5 pr-2 font-semibold">Fecha</th>}
          <th className="py-1.5 text-right font-semibold">Valor</th>
          {paid !== undefined && <th className="py-1.5 pl-2 text-right font-semibold">Estado</th>}
        </tr>
      </thead>
      <tbody className="divide-y divide-slate-100">
        {plan.map((r, i) => {
          const g = got[i];
          const state = paid === undefined ? null : g >= r.amount - 0.5 ? "paid" : g > 0 ? "partial" : r.dueAt && r.dueAt < now ? "late" : "pending";
          return (
            <tr key={i}>
              <td className="py-1.5 pr-2">
                <span className="inline-flex items-center gap-1.5"><span className="h-2 w-2 shrink-0 rounded-full" style={{ background: TONE[r.trigger] }} aria-hidden="true" />{r.percent}%</span>
              </td>
              <td className="py-1.5 pr-2 text-slate-600">{r.when}{r.method && <span className="text-slate-400"> · {r.method}</span>}</td>
              {!compact && <td className="py-1.5 pr-2 text-slate-500">{r.dueAt ? day(r.dueAt) : "—"}</td>}
              <td className="py-1.5 text-right font-medium tabular-nums">{money(r.amount, currency)}</td>
              {state && (
                <td className="py-1.5 pl-2 text-right">
                  <span className={`rounded-md px-1.5 py-0.5 text-[11px] font-semibold ${state === "paid" ? "bg-emerald-50 text-emerald-700" : state === "partial" ? "bg-amber-50 text-amber-700" : state === "late" ? "bg-rose-50 text-rose-700" : "bg-slate-100 text-slate-600"}`}>
                    {state === "paid" ? "Pagada" : state === "partial" ? `Abono ${money(g, currency)}` : state === "late" ? "Vencida" : "Pendiente"}
                  </span>
                </td>
              )}
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}
