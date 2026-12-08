"use client";

import { useState } from "react";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { btn, Field, input } from "@/components/ui-base";
import { TransferModes } from "../../transfer-modes";
import { saveTransfer } from "../../actions";

type P = { id: string; sku: string; barcode: string | null; name: string; unit: string };
type W = { id: string; code: string; name: string; /** Quién recibe allí, si no es quien envía */ receiver?: string };
/** Existencia y cantidad libre (sin lo apartado) por producto y almacén. */
type Stock = Record<string, Record<string, { have: number; free: number }>>;
const fmt = (v: number) => v.toLocaleString("es-CO", { maximumFractionDigits: 3 });

/** Traslado de varios productos: elige origen y destino, agrega lo que hay en el origen y decide cómo viaja. */
export function TransferForm({ products, warehouses, stock, defaultFrom }: { products: P[]; warehouses: W[]; stock: Stock; defaultFrom?: string }) {
  const first = warehouses.find((w) => w.id === defaultFrom) ?? warehouses[0];
  const [from, setFrom] = useState(first.id);
  const [to, setTo] = useState(warehouses.find((w) => w.id !== first.id)!.id);
  const [q, setQ] = useState("");
  const [lines, setLines] = useState<{ productId: string; quantity: string }[]>([]);
  const at = (id: string, wh = from) => stock[id]?.[wh] ?? { have: 0, free: 0 };
  const byId = new Map(products.map((p) => [p.id, p]));
  const text = q.trim().toLowerCase();
  const matches = products.filter((p) => at(p.id).have > 0 && !lines.some((l) => l.productId === p.id)
    && (!text || `${p.sku} ${p.barcode ?? ""} ${p.name}`.toLowerCase().includes(text)));
  const add = (p: P) => { setLines((ls) => [...ls, { productId: p.id, quantity: "1" }]); setQ(""); };
  const onKey = (e: React.KeyboardEvent) => {
    if (e.key !== "Enter") return;
    e.preventDefault(); // Enter (o el lector de códigos) agrega; no envía el formulario
    if (!text) return;
    const exact = products.find((p) => p.barcode?.toLowerCase() === text || p.sku.toLowerCase() === text);
    const there = exact && lines.find((l) => l.productId === exact.id);
    if (there) { setLines((ls) => ls.map((l) => (l === there ? { ...l, quantity: String(Number(l.quantity || 0) + 1) } : l))); setQ(""); }
    else if (exact && at(exact.id).have > 0) add(exact);
    else if (matches.length === 1) add(matches[0]);
  };
  const value = (s: string) => Number(s.replace(",", "."));
  const wrong = lines.filter((l) => !(value(l.quantity) > 0)).length;
  const options = (other: string) => warehouses.map((w) => <option key={w.id} value={w.id} disabled={w.id === other}>{w.code} · {w.name}</option>);

  return (
    <ActionForm action={saveTransfer} className="space-y-6">
      <input type="hidden" name="mode" value="warehouses" />
      <input type="hidden" name="fromWarehouseId" value={from} /><input type="hidden" name="toWarehouseId" value={to} />
      <input type="hidden" name="lines" value={JSON.stringify(lines.map((l) => ({ productId: l.productId, quantity: value(l.quantity) })))} />
      <div className="grid items-end gap-3 sm:grid-cols-[1fr_auto_1fr]">
        <Field label="Sale de"><select value={from} onChange={(e) => setFrom(e.target.value)} className={input}>{options(to)}</select></Field>
        <button type="button" aria-label="Intercambiar origen y destino" onClick={() => { setFrom(to); setTo(from); }} className="mx-auto mb-1 grid h-9 w-9 place-items-center rounded-full border border-stone-300 hover:border-[var(--ork-violet)]">⇄</button>
        <Field label="Llega a"><select value={to} onChange={(e) => setTo(e.target.value)} className={input}>{options(from)}</select></Field>
      </div>

      <div>
        <Field label="Agregar productos"><input value={q} onChange={(e) => setQ(e.target.value)} onKeyDown={onKey} className={input} placeholder="Busca por nombre o referencia, o escanea el código" /></Field>
        <ul className="mt-2 max-h-56 divide-y divide-stone-100 overflow-y-auto rounded-xl border border-stone-200">
          {matches.slice(0, 30).map((p) => (
            <li key={p.id}><button type="button" onClick={() => add(p)} className="flex w-full items-center justify-between gap-3 px-3 py-2 text-left text-sm hover:bg-stone-50">
              <span><b className="font-medium">{p.name}</b> <span className="font-mono text-xs text-stone-500">{p.sku}</span></span>
              <span className="shrink-0 tabular-nums text-stone-600">{fmt(at(p.id).free)} {p.unit} libres <span className="ml-2 font-semibold text-[var(--ork-violet)]">+ Agregar</span></span>
            </button></li>
          ))}
          {matches.length === 0 && <li className="px-3 py-4 text-center text-sm text-stone-500">{text ? "Ningún producto con existencias aquí coincide." : "No hay más productos con existencias en este almacén."}</li>}
          {matches.length > 30 && <li className="px-3 py-2 text-center text-xs text-stone-500">Se muestran 30 de {matches.length}: escribe para acotar</li>}
        </ul>
      </div>

      {lines.length > 0 && (
        <div className="overflow-x-auto rounded-xl border border-stone-200">
          <table className="w-full text-sm">
            <thead><tr className="border-b border-stone-200 text-left text-[13px]"><th className="px-3 py-2">Producto</th><th className="px-2 py-2 text-right sm:px-3">Hay</th><th className="w-24 px-2 py-2 text-right sm:w-40 sm:px-3">Cantidad</th><th className="w-10" /></tr></thead>
            <tbody>{lines.map((l) => {
              const p = byId.get(l.productId)!, s = at(l.productId), n = value(l.quantity);
              const warn = n > s.have ? `Faltan ${fmt(n - s.have)}` : n > s.free ? `${fmt(s.have - s.free)} apartadas` : "";
              const set = (quantity: string) => setLines((ls) => ls.map((x) => (x.productId === l.productId ? { ...x, quantity } : x)));
              return (
                <tr key={l.productId} className="border-b border-stone-100 last:border-0">
                  <td className="px-3 py-2"><span className="font-medium">{p.name}</span> <span className="font-mono text-xs text-stone-500">{p.sku}</span></td>
                  <td className="px-3 py-2 text-right tabular-nums">{fmt(s.have)} {p.unit} <button type="button" onClick={() => set(String(Math.max(0, s.free)))} className="block w-full text-right text-xs text-[var(--ork-violet)] underline">Todo lo libre</button></td>
                  <td className="px-3 py-2 text-right"><input inputMode="decimal" value={l.quantity} onChange={(e) => set(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") e.preventDefault(); }} aria-label={`Cantidad de ${p.name}`} className={`w-20 rounded-lg border px-2 py-1.5 text-right tabular-nums ${!(n > 0) ? "border-rose-500" : "border-stone-300"}`} />{warn && <p className="mt-1 text-xs text-amber-800">{warn}</p>}</td>
                  <td><button type="button" aria-label={`Quitar ${p.name}`} onClick={() => setLines((ls) => ls.filter((x) => x.productId !== l.productId))} className="px-2 text-stone-500 hover:text-rose-700">✕</button></td>
                </tr>
              );
            })}</tbody>
          </table>
        </div>
      )}

      <TransferModes receiver={warehouses.find((w) => w.id === to)?.receiver} dispatcher={warehouses.find((w) => w.id === from)?.receiver} />
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Nota (opcional)"><input name="origin" maxLength={120} className={input} placeholder="Traslado semanal, placa del vehículo…" /></Field>
        <Field label="Fecha programada (solo si queda pendiente)"><input name="scheduledAt" type="date" className={input} /></Field>
      </div>
      {lines.length > 0 && !wrong
        ? <SubmitButton className={btn.primary} pendingText="Trasladando…">{`Trasladar ${lines.length} ${lines.length === 1 ? "producto" : "productos"}`}</SubmitButton>
        : <p className="text-sm text-stone-500">{wrong ? "Corrige las cantidades marcadas para continuar." : "Agrega al menos un producto para continuar."}</p>}
    </ActionForm>
  );
}
