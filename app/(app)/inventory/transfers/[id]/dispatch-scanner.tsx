"use client";

import { useRef, useState, type FormEvent } from "react";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { btn, input } from "@/components/ui-base";
import { num } from "@/lib/ui/format";
import { validateTransferAction } from "../../actions";

type Line = {
  id: string;
  productId: string;
  name: string;
  sku: string;
  barcode: string | null;
  pending: number;
  unit: string;
};

type Scan = { name: string; amounts: Record<string, number> };
type ScanState = { counts: Record<string, number>; history: Scan[]; message: string; error: boolean };
const initial: ScanState = { counts: {}, history: [], message: "", error: false };
const units = (quantity: number) => Math.round(quantity * 1000);
const normalize = (code: string) => code.trim().toUpperCase();

/**
 * Escáner de código de barras para transferencias. En despachos (`strict`) exige escanear todo lo pedido;
 * en recepciones y traslados internos se confirma lo escaneado y lo faltante queda en un backorder.
 */
export function DispatchScanner({ id, lines, noun = "despacho", strict = true }: { id: string; lines: Line[]; noun?: string; strict?: boolean }) {
  const [state, setState] = useState(initial);
  const codeField = useRef<HTMLInputElement>(null);
  const complete = state.history.length > 0 && lines.every((line) => (state.counts[line.id] ?? 0) === units(line.pending));
  const completed = lines.filter((line) => (state.counts[line.id] ?? 0) === units(line.pending)).length;

  function scan(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const code = normalize(String(form.get("code") ?? ""));
    const quantity = units(Number(form.get("quantity")));
    if (codeField.current) {
      codeField.current.value = "";
      codeField.current.focus();
    }
    if (!code || !Number.isSafeInteger(quantity) || quantity <= 0) return;
    const matches = lines.filter((line) => normalize(line.sku) === code || (line.barcode && normalize(line.barcode) === code));
    const productCount = new Set(matches.map((line) => line.productId)).size;

    setState((previous) => {
      if (productCount !== 1) return {
        ...previous,
        error: true,
        message: productCount ? "El código coincide con varios productos. Revisa las referencias." : `El código no corresponde a un producto de esta ${noun === "despacho" ? "orden de despacho" : noun}.`,
      };
      const remaining = matches.reduce((sum, line) => sum + units(line.pending) - (previous.counts[line.id] ?? 0), 0);
      if (quantity > remaining) return { ...previous, error: true, message: `Cantidad superior a lo pendiente de ${matches[0].name}. Quedan ${num(remaining / 1000)}.` };
      const counts = { ...previous.counts };
      const amounts: Record<string, number> = {};
      let unassigned = quantity;
      for (const line of matches) {
        const scanned = counts[line.id] ?? 0;
        const amount = Math.min(unassigned, units(line.pending) - scanned);
        if (amount > 0) {
          amounts[line.id] = amount;
          counts[line.id] = scanned + amount;
          unassigned -= amount;
        }
        if (!unassigned) break;
      }
      const name = matches[0].name;
      return { counts, history: [...previous.history, { name, amounts }], error: false, message: `${name} · +${num(quantity / 1000)} ${matches[0].unit}` };
    });
  }

  function undo() {
    setState((previous) => {
      const last = previous.history.at(-1);
      if (!last) return previous;
      const counts = { ...previous.counts };
      for (const [line, amount] of Object.entries(last.amounts)) counts[line] -= amount;
      return { counts, history: previous.history.slice(0, -1), error: false, message: `Lectura deshecha: ${last.name}.` };
    });
    codeField.current?.focus();
  }

  return (
    <div className="space-y-4">
      <p className="text-sm text-slate-600">Lee el código de barras o escribe el SKU y pulsa Enter. Cada lectura suma la cantidad indicada.</p>
      <form onSubmit={scan} className="flex flex-wrap items-end gap-3">
        <label className="min-w-48 flex-1 space-y-1 text-sm font-medium">
          <span>Código de barras o SKU</span>
          <input ref={codeField} name="code" className={`${input} font-mono`} autoComplete="off" autoCapitalize="off" required maxLength={160} />
        </label>
        <label className="w-36 space-y-1 text-sm font-medium">
          <span>Cantidad por lectura</span>
          <input name="quantity" type="number" min="0.001" step="0.001" defaultValue="1" className={input} required />
        </label>
        <button className={btn.secondary}>Añadir lectura</button>
        <button type="button" disabled={!state.history.length} onClick={undo} className={btn.secondary}>Deshacer última</button>
      </form>
      <p role="status" className={`min-h-5 text-sm ${state.error ? "font-medium text-rose-700" : "text-slate-600"}`}>{state.message}</p>
      <div className="overflow-x-auto">
        <table className="w-full text-left text-sm">
          <thead><tr className="border-b border-[var(--ork-rule)] text-slate-600"><th scope="col" className="py-2">Producto</th><th scope="col" className="px-2">Esperado</th><th scope="col" className="px-2">Escaneado</th><th scope="col" className="px-2">Faltante</th></tr></thead>
          <tbody>
            {lines.map((line) => {
              const scanned = state.counts[line.id] ?? 0;
              const remaining = units(line.pending) - scanned;
              return (
                <tr key={line.id} className="border-b border-[var(--ork-rule)]">
                  <th scope="row" className="py-2 font-medium">{line.name}<span className="block font-mono text-xs text-slate-500">{line.sku}{line.barcode && line.barcode !== line.sku ? ` · ${line.barcode}` : ""}</span></th>
                  <td className="px-2 tabular-nums">{num(line.pending)} {line.unit}</td>
                  <td className="px-2 tabular-nums">{num(scanned / 1000)}</td>
                  <td className="px-2 tabular-nums">{remaining ? num(remaining / 1000) : "Completo"}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <ActionForm action={validateTransferAction} className="space-y-3">
        <input type="hidden" name="id" value={id} />
        {strict && <input type="hidden" name="mode" value="scan" />}
        {lines.map((line) => <input key={line.id} type="hidden" name={`done_${line.id}`} value={(state.counts[line.id] ?? 0) / 1000} />)}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <p className="text-sm text-slate-600">{completed} de {lines.length} líneas completas. {strict ? `Para un ${noun} parcial, usa el modo manual.` : "Lo que no escanees queda pendiente en una nueva transferencia (backorder)."}</p>
          <fieldset disabled={strict ? !complete : state.history.length === 0}>
            <SubmitButton className={btn.primary} pendingText="Confirmando…">{`Confirmar ${noun}`}</SubmitButton>
          </fieldset>
        </div>
      </ActionForm>
    </div>
  );
}
