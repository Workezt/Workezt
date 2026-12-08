"use client";

import { useState } from "react";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { TransferModes } from "./transfer-modes";
import { WarehouseFields, type WarehouseKinds } from "./warehouse-fields";
import { adjustAction, inOutAction, quickTransferAction, saveWarehouse } from "./actions";

const REASONS = {
  in: ["Sobrante encontrado", "Devolución interna", "Existencia inicial", "Otro"],
  out: ["Avería", "Vencido", "Pérdida o robo", "Consumo interno", "Muestra o donación", "Otro"],
};

type P = { id: string; sku: string; name: string; unit: string };
type W = { id: string; code: string; name: string; locationId: string; /** Quién recibe allí, si no es quien envía */ receiver?: string };
const field = "w-full rounded-lg border border-stone-300 bg-white px-3 py-2 text-sm outline-none focus:border-[var(--ork-violet)]";
const label = "mb-1 block text-xs font-medium text-stone-700";

/** Panel lateral de Existencias: trasladar entre bodegas, ajustar y crear almacén. */
export function StockPanel({ products, warehouses, qty, defaultProductId, limit, canCreate, kinds, newProductHref, people }: {
  products: P[]; warehouses: W[]; qty: Record<string, Record<string, number>>; defaultProductId?: string; limit: number; canCreate: boolean; kinds: WarehouseKinds;
  /** Personas que pueden recibir en una bodega nueva */ people: { id: string; name: string }[];
  /** Enlace para crear un producto (solo si el usuario puede crearlos) */
  newProductHref?: string;
}) {
  // Sin unidades o con un solo almacén no hay nada que trasladar: se abre en «Entradas y salidas»
  const hasStock = (id?: string) => !!id && Object.values(qty[id] ?? {}).some((n) => n > 0);
  const [tab, setTab] = useState<"move" | "adjust" | "new">(warehouses.length < 2 || (defaultProductId && !hasStock(defaultProductId)) ? "adjust" : "move");
  const [productId, setProductId] = useState(defaultProductId ?? products[0]?.id ?? "");
  const withStock = warehouses.filter((w) => (qty[productId]?.[w.id] ?? 0) > 0);
  const [fromId, setFromId] = useState(withStock[0]?.id ?? warehouses[0]?.id ?? "");
  const [toId, setToId] = useState(warehouses.find((w) => w.id !== (withStock[0]?.id ?? warehouses[0]?.id))?.id ?? "");
  const [adjWh, setAdjWh] = useState(warehouses[0]?.id ?? "");
  const [how, setHow] = useState<"count" | "in" | "out">("count");
  const p = products.find((x) => x.id === productId);
  const avail = qty[productId]?.[fromId] ?? 0;

  const pickProduct = (id: string) => {
    setProductId(id);
    const first = warehouses.find((w) => (qty[id]?.[w.id] ?? 0) > 0);
    if (first) { setFromId(first.id); if (toId === first.id) setToId(warehouses.find((w) => w.id !== first.id)?.id ?? ""); }
  };

  return (
    <section className="rounded-2xl border border-[var(--ork-rule)] bg-white">
      <div role="tablist" className="grid grid-cols-3 border-b border-stone-200 text-sm">
        {([["move", "Trasladar"], ["adjust", "Entradas y salidas"], ["new", "Nuevo almacén"]] as const).map(([k, l]) => (
          <button key={k} role="tab" aria-selected={tab === k} onClick={() => setTab(k)}
            className={`px-2 py-3 font-medium ${tab === k ? "border-b-2 border-[var(--ork-purple)] text-[var(--ork-purple)]" : "text-stone-600 hover:text-stone-900"}`}>{l}</button>
        ))}
      </div>
      <div className="p-4">
        {tab !== "new" && products.length === 0 && (
          <div className="py-6 text-center text-sm">
            <p className="font-medium text-stone-800">Todavía no hay productos</p>
            <p className="mt-1 text-stone-600">Crea uno para poder darle entrada, ajustarlo o trasladarlo.</p>
            {newProductHref && <a href={newProductHref} className="mt-3 inline-block rounded-full bg-[var(--brand)] px-4 py-2 font-medium text-white">+ Nuevo producto</a>}
          </div>
        )}
        {tab !== "new" && products.length > 0 && (
          <label className="mb-3 block"><span className={label}>Producto</span>
            <select value={productId} onChange={(e) => pickProduct(e.target.value)} className={field}>{products.map((x) => <option key={x.id} value={x.id}>{x.sku} · {x.name}</option>)}</select>
          </label>
        )}

        {tab === "move" && products.length > 0 && warehouses.length < 2 && (
          <p className="rounded-lg bg-amber-50 px-3 py-2.5 text-sm text-amber-800">Solo tienes un almacén. Para trasladar necesitas otro: créalo en <button type="button" onClick={() => setTab("new")} className="font-medium underline">Nuevo almacén</button>. Para sumar o restar unidades usa <button type="button" onClick={() => setTab("adjust")} className="font-medium underline">Entradas y salidas</button>.</p>
        )}
        {tab === "move" && products.length > 0 && warehouses.length >= 2 && (
          <div className="space-y-3">
            {/* Los selectores van fuera del <form> para que no se reinicien al completar la acción */}
            <div className="grid grid-cols-[1fr_auto_1fr] items-end gap-2">
              <label><span className={label}>Desde</span>
                <select value={fromId} onChange={(e) => setFromId(e.target.value)} className={field}>{warehouses.map((w) => <option key={w.id} value={w.id}>{w.code} ({qty[productId]?.[w.id] ?? 0})</option>)}</select>
              </label>
              <button type="button" aria-label="Intercambiar origen y destino" onClick={() => { setFromId(toId); setToId(fromId); }} className="mb-1 grid h-9 w-9 place-items-center rounded-full border border-stone-300 hover:border-[var(--ork-violet)]">⇄</button>
              <label><span className={label}>Hacia</span>
                <select value={toId} onChange={(e) => setToId(e.target.value)} className={field}>{warehouses.map((w) => <option key={w.id} value={w.id} disabled={w.id === fromId}>{w.code} ({qty[productId]?.[w.id] ?? 0})</option>)}</select>
              </label>
            </div>
            <ActionForm action={quickTransferAction} className="space-y-3">
              <input type="hidden" name="productId" value={productId} />
              <input type="hidden" name="fromWarehouseId" value={fromId} />
              <input type="hidden" name="toWarehouseId" value={toId} />
              <label className="block"><span className={label}>Cantidad <span className="font-normal text-stone-500">· hay en el origen: {avail.toLocaleString("es-CO")} {p?.unit}</span></span>
                <input name="quantity" type="number" step="any" min="0" required className={field} />
              </label>
              <label className="block"><span className={label}>Nota (opcional)</span><input name="note" className={field} placeholder="Traslado para producción" /></label>
              <TransferModes receiver={warehouses.find((w) => w.id === toId)?.receiver} dispatcher={warehouses.find((w) => w.id === fromId)?.receiver} />
              <SubmitButton className="w-full rounded-lg bg-[var(--ork-purple)] px-4 py-2 text-sm font-medium text-white hover:bg-[var(--ork-violet)]" pendingText="Trasladando…">{warehouses.find((w) => w.id === fromId)?.receiver ? "Pedir traslado" : "Trasladar"}</SubmitButton>
            </ActionForm>
          </div>
        )}

        {tab === "adjust" && products.length > 0 && (
          <div className="space-y-3">
          <label className="block"><span className={label}>Almacén</span>
            <select value={adjWh} onChange={(e) => setAdjWh(e.target.value)} className={field}>{warehouses.map((w) => <option key={w.id} value={w.id}>{w.code} · {w.name} ({qty[productId]?.[w.id] ?? 0})</option>)}</select>
          </label>
          <div className="grid grid-cols-3 gap-1 rounded-lg bg-stone-100 p-1 text-sm">
            {([["count", "Conté"], ["in", "Entra"], ["out", "Sale"]] as const).map(([k, l]) => <button key={k} type="button" aria-pressed={how === k} onClick={() => setHow(k)} className={`rounded-md px-2 py-1.5 ${how === k ? "bg-white font-semibold shadow-sm" : "text-stone-600"}`}>{l}</button>)}
          </div>
          {warehouses.find((w) => w.id === adjWh)?.receiver ? (
            <p className="rounded-lg bg-[var(--ork-lavender)]/30 px-3 py-2.5 text-sm text-stone-700">Esta bodega la maneja <b>{warehouses.find((w) => w.id === adjWh)!.receiver}</b>: solo esa persona registra entradas, salidas y conteos aquí. Para enviarle mercancía usa <button type="button" onClick={() => setTab("move")} className="font-medium underline">Trasladar</button>.</p>
          ) : how === "count" ? (
            <ActionForm key="count" action={adjustAction} className="space-y-3">
              <input type="hidden" name="productId" value={productId} />
              <input type="hidden" name="locationId" value={warehouses.find((w) => w.id === adjWh)?.locationId ?? ""} />
              <label className="block"><span className={label}>¿Cuánto hay en total?</span><input name="quantity" type="number" step="any" min="0" required className={field} /></label>
              <label className="block"><span className={label}>Nota (opcional)</span><input name="reason" className={field} placeholder="Conteo cíclico" /></label>
              <SubmitButton className="w-full rounded-lg bg-[var(--ork-purple)] px-4 py-2 text-sm font-medium text-white hover:bg-[var(--ork-violet)]">Dejar en esa cantidad</SubmitButton>
            </ActionForm>
          ) : (
            <ActionForm key={how} action={inOutAction} className="space-y-3">
              <input type="hidden" name="productId" value={productId} /><input type="hidden" name="warehouseId" value={adjWh} /><input type="hidden" name="direction" value={how} />
              <label className="block"><span className={label}>{how === "in" ? "¿Cuánto entra?" : "¿Cuánto sale?"} <span className="font-normal text-stone-500">· {p?.unit}</span></span><input name="quantity" type="number" step="any" min="0" required className={field} /></label>
              <label className="block"><span className={label}>Motivo</span><select name="reason" className={field}>{REASONS[how].map((r) => <option key={r}>{r}</option>)}</select></label>
              <label className="block"><span className={label}>Nota (opcional)</span><input name="note" maxLength={80} className={field} /></label>
              <SubmitButton className="w-full rounded-lg bg-[var(--ork-purple)] px-4 py-2 text-sm font-medium text-white hover:bg-[var(--ork-violet)]">{how === "in" ? "Registrar entrada" : "Registrar salida"}</SubmitButton>
            </ActionForm>
          )}
          </div>
        )}

        {tab === "new" && (
          <div>
            <p className="mb-3 text-sm text-stone-600">Tienes <b>{warehouses.length}</b> de <b>{limit}</b> almacenes activos.</p>
            <div className="mb-3 h-2 overflow-hidden rounded-full bg-stone-100"><div className="h-full rounded-full bg-[var(--ork-violet)]" style={{ width: `${(warehouses.length / limit) * 100}%` }} /></div>
            {canCreate && warehouses.length < limit ? (
              <ActionForm action={saveWarehouse} className="space-y-3">
                <WarehouseFields kinds={kinds} people={people} />
                <SubmitButton className="w-full rounded-lg bg-[var(--ork-purple)] px-4 py-2 text-sm font-medium text-white hover:bg-[var(--ork-violet)]">Crear almacén</SubmitButton>
              </ActionForm>
            ) : <p className="rounded-lg bg-amber-50 p-3 text-sm text-amber-900">Llegaste al máximo. Archiva un almacén vacío en «Almacenes» para crear otro.</p>}
          </div>
        )}
      </div>
    </section>
  );
}
