"use client";

import { useState } from "react";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { savePaymentTermAction } from "@/app/(app)/sales/payment-term-actions";
import { buildPlan, describeLines, PRESETS, TRIGGERS, validateLines, type PayLine, type PayTrigger } from "@/lib/ui/payment-plan";

const field = "w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-sm outline-none focus:border-[var(--ork-violet)] focus:ring-2 focus:ring-[var(--ork-violet)]/20";
const money = (v: number) => v.toLocaleString("es-CO", { style: "currency", currency: "COP", maximumFractionDigits: 0 });
const TONE: Record<PayTrigger, string> = { order: "#7c3aed", delivery: "#f59e0b", invoice: "#1a6fe6" };

/**
 * Constructor de escenarios de pago: atajos (contado, contra entrega, 50/50…), filas con % + momento + días
 * + método, y vista previa con valores sobre un monto de ejemplo.
 */
type BuilderProps = {
  customerId?: string; customerName?: string; methods?: readonly string[];
  initial?: { id: string; name: string; lines: PayLine[]; description?: string | null; isDefault?: boolean };
  sample?: number; onDone?: () => void;
};

export function PaymentTermBuilder(props: BuilderProps) {
  // El estado vive dentro del formulario: al guardar, ActionForm lo monta de nuevo y queda limpio y coherente
  return (
    <ActionForm action={savePaymentTermAction} className="space-y-4">
      <BuilderFields {...props} />
    </ActionForm>
  );
}

function BuilderFields({ customerId, customerName, methods = [], initial, sample = 10_000_000, onDone }: BuilderProps) {
  const [name, setName] = useState(initial?.name ?? "");
  const [lines, setLines] = useState<PayLine[]>(initial?.lines ?? [{ percent: 50, trigger: "order", days: 0 }, { percent: 50, trigger: "delivery", days: 0 }]);
  const total = Math.round(lines.reduce((s, l) => s + (l.percent || 0), 0) * 100) / 100;
  const problem = validateLines(lines);
  const plan = buildPlan(lines, sample);
  const set = (i: number, patch: Partial<PayLine>) => setLines((ls) => ls.map((l, j) => (j === i ? { ...l, ...patch } : l)));
  const remaining = Math.max(0, Math.round((100 - total) * 100) / 100);

  return (
    <>
      {initial?.id && <input type="hidden" name="id" value={initial.id} />}
      {customerId && <input type="hidden" name="customerId" value={customerId} />}
      <input type="hidden" name="lines" value={JSON.stringify(lines)} />

      {!initial && (
        <div>
          <p className="mb-1.5 text-xs font-semibold uppercase tracking-wider text-slate-500">Empieza con un escenario típico</p>
          <div className="flex flex-wrap gap-1.5">
            {PRESETS.map((p) => (
              <button key={p.name} type="button" onClick={() => { setLines(p.lines.map((l) => ({ ...l }))); setName(customerName ? `${p.name} · ${customerName}` : p.name); }}
                className="rounded-full border border-slate-200 bg-white px-3 py-1 text-xs font-medium text-slate-700 transition hover:border-[var(--ork-violet)] hover:text-[var(--ork-violet)]">
                {p.name}
              </button>
            ))}
          </div>
        </div>
      )}

      <div className="grid gap-3 sm:grid-cols-2">
        <label className="text-sm"><span className="mb-1 block text-xs font-medium text-slate-600">Nombre del escenario</span>
          <input name="name" value={name} onChange={(e) => setName(e.target.value)} required minLength={2} maxLength={80} placeholder="Ej. 50% anticipo y 50% contra entrega" className={field} /></label>
        <label className="text-sm"><span className="mb-1 block text-xs font-medium text-slate-600">Nota (opcional)</span>
          <input name="description" defaultValue={initial?.description ?? ""} maxLength={300} placeholder="Ej. Acordado con compras en 2026" className={field} /></label>
      </div>

      <div className="overflow-hidden rounded-xl border border-slate-200">
        <table className="w-full text-sm">
          <thead className="bg-slate-50 text-left text-xs text-slate-500">
            <tr><th className="px-3 py-2 font-medium">%</th><th className="px-3 py-2 font-medium">Momento</th><th className="px-3 py-2 font-medium">Días</th>{methods.length > 0 && <th className="px-3 py-2 font-medium">Método</th>}<th className="px-3 py-2 text-right font-medium">Ejemplo</th><th className="w-8" /></tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {lines.map((l, i) => (
              <tr key={i}>
                <td className="w-24 px-3 py-2"><input type="number" min={1} max={100} step="0.01" value={l.percent || ""} aria-label={`Porcentaje del pago ${i + 1}`} onChange={(e) => set(i, { percent: Number(e.target.value) })} className={field} /></td>
                <td className="px-3 py-2">
                  <select value={l.trigger} aria-label={`Momento del pago ${i + 1}`} onChange={(e) => set(i, { trigger: e.target.value as PayTrigger })} className={field}>
                    {TRIGGERS.map((t) => <option key={t.key} value={t.key}>{t.label}</option>)}
                  </select>
                </td>
                <td className="w-24 px-3 py-2"><input type="number" min={0} max={365} value={l.days} aria-label={`Días del pago ${i + 1}`} onChange={(e) => set(i, { days: Number(e.target.value) })} className={field} /></td>
                {methods.length > 0 && (
                  <td className="px-3 py-2">
                    <select value={l.method ?? ""} aria-label={`Método del pago ${i + 1}`} onChange={(e) => set(i, { method: e.target.value || undefined })} className={field}>
                      <option value="">Cualquiera</option>{methods.map((m) => <option key={m}>{m}</option>)}
                    </select>
                  </td>
                )}
                <td className="px-3 py-2 text-right tabular-nums text-slate-600">{money(plan[i]?.amount ?? 0)}</td>
                <td className="px-1 py-2">
                  {lines.length > 1 && (
                    <button type="button" onClick={() => setLines((ls) => ls.filter((_, j) => j !== i))} aria-label={`Quitar pago ${i + 1}`} className="rounded p-1 text-slate-400 hover:bg-rose-50 hover:text-rose-600">
                      <svg aria-hidden="true" viewBox="0 0 20 20" className="h-4 w-4" fill="currentColor"><path d="M6.3 5.3a1 1 0 0 1 1.4 0L10 7.6l2.3-2.3a1 1 0 1 1 1.4 1.4L11.4 9l2.3 2.3a1 1 0 0 1-1.4 1.4L10 10.4l-2.3 2.3a1 1 0 0 1-1.4-1.4L8.6 9 6.3 6.7a1 1 0 0 1 0-1.4z" /></svg>
                    </button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 bg-slate-50/60 px-3 py-2">
          <button type="button" disabled={lines.length >= 8} onClick={() => setLines((ls) => [...ls, { percent: remaining || 10, trigger: "invoice", days: 30 }])}
            className="text-xs font-semibold text-[var(--ork-violet)] hover:underline disabled:opacity-40">+ Agregar pago</button>
          <span className={`text-xs font-semibold ${total === 100 ? "text-emerald-600" : "text-rose-600"}`}>Suma {total}%{total !== 100 && ` · falta ${remaining > 0 ? `${remaining}%` : `quitar ${Math.round((total - 100) * 100) / 100}%`}`}</span>
        </div>
      </div>

      {/* Vista previa: barra proporcional y frase */}
      <div className="rounded-xl bg-[var(--ork-violet)]/[0.05] p-3">
        <div className="flex h-2.5 overflow-hidden rounded-full bg-slate-200" role="img" aria-label={describeLines(lines)}>
          {lines.map((l, i) => <span key={i} style={{ width: `${Math.min(100, l.percent)}%`, background: TONE[l.trigger], opacity: 1 - i * 0.12 }} />)}
        </div>
        <p className="mt-2 text-sm text-slate-700"><span className="font-semibold">Así paga el cliente:</span> {describeLines(lines) || "—"}</p>
        <p className="mt-0.5 text-xs text-slate-500">Ejemplo sobre una venta de {money(sample)}.</p>
      </div>

      <div className="flex flex-wrap items-center gap-4">
        {customerId ? (
          <label className="flex items-center gap-2 text-sm"><input type="checkbox" name="makeCustomerDefault" defaultChecked className="h-4 w-4 accent-[var(--ork-violet)]" /> Usarlo siempre con {customerName ?? "este cliente"}</label>
        ) : (
          <label className="flex items-center gap-2 text-sm"><input type="checkbox" name="isDefault" defaultChecked={initial?.isDefault} className="h-4 w-4 accent-[var(--ork-violet)]" /> Escenario por defecto de la empresa</label>
        )}
        <div className="ml-auto flex gap-2">
          {onDone && <button type="button" onClick={onDone} className="rounded-lg border border-slate-300 px-3 py-1.5 text-sm">Cerrar</button>}
          <SubmitButton disabled={!!problem} className="rounded-lg bg-[var(--ork-purple)] px-4 py-1.5 text-sm font-medium text-white disabled:opacity-50" pendingText="Guardando…">{initial ? "Guardar cambios" : "Crear escenario"}</SubmitButton>
        </div>
      </div>
      {problem && total === 100 && <p role="alert" className="text-xs text-rose-600">{problem}</p>}
    </>
  );
}
