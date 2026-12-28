"use client";

import { useEffect, useRef, useState } from "react";
import { fromPacks, type Pack } from "@/lib/apps/units";
import { useTaxExempt } from "./tax-mode";

/** Editor de líneas reutilizable (requisiciones, compras, pedidos, producción, transferencias). */
export type LineProduct = { id: string; sku: string; name: string; price: number; taxRate?: number; /** Texto para el cliente de la ficha del producto */ salesDescription?: string | null; /** Compras: unidad del producto y empaque en que lo vende el proveedor */ unit?: string; pack?: Pack | null };

/** Descripción de la línea al elegir un producto: nombre y, si tiene, su texto para el cliente. */
export const lineText = (p: { name: string; salesDescription?: string | null }) => (p.salesDescription ? `${p.name} — ${p.salesDescription}` : p.name);
export type Line = { productId: string; description: string; quantity: number; unitPrice: number; taxRate: number; /** Compras: descuento % */ discountPct?: number; /** Compras: línea libre que es un servicio */ isService?: boolean };
/** Lista de precios por proveedor: proveedor → producto → precio pactado, compra mínima y días de entrega. */
export type PriceBook = Record<string, Record<string, { price: number; minQty: number; leadDays: number }>>;

const cell = "w-full rounded-md border border-slate-300 bg-white px-2 py-1.5 text-sm";

/**
 * Compra por empaque: se escriben los rollos y el precio del rollo; la línea queda en la unidad del producto (metros).
 * Mientras se escribe se respeta lo tecleado; al salir se muestra lo que corresponde a la línea.
 */
function PackInputs({ line, pack, unit, index, withPrice, fmt, onChange }: { line: Line; pack: Pack; unit: string; index: number; withPrice: boolean; fmt: (v: number) => string; onChange: (patch: Partial<Line>) => void }) {
  const [draft, setDraft] = useState<{ count?: string; price?: string }>({});
  const count = draft.count ?? String(Math.round((line.quantity / pack.factor) * 1000) / 1000);
  const price = draft.price ?? String(Math.round(line.unitPrice * pack.factor * 100) / 100);
  const asked = Number(draft.price);
  // El precio por unidad va al centavo: si el empaque no divide exacto, la línea no suma igual al precio escrito
  const real = Math.round(line.unitPrice * pack.factor * 100) / 100;
  return (
    <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[11px] text-stone-600">
      <input aria-label={`Cantidad de ${pack.name}, línea ${index + 1}`} className={`${cell} !w-16 !py-1`} type="number" min="0" step="any" value={count}
        onChange={(e) => { setDraft((d) => ({ ...d, count: e.target.value })); onChange({ quantity: fromPacks(pack, Number(e.target.value), 0).quantity }); }} onBlur={() => setDraft((d) => ({ ...d, count: undefined }))} />
      <span>{pack.name} × {pack.factor.toLocaleString("es-CO")} {unit}</span>
      {withPrice && <>
        <span>a</span>
        <input aria-label={`Precio por ${pack.name}, línea ${index + 1}`} className={`${cell} !w-28 !py-1`} type="number" min="0" step="any" value={price}
          onChange={(e) => { setDraft((d) => ({ ...d, price: e.target.value })); onChange({ unitPrice: fromPacks(pack, 0, Number(e.target.value)).unitPrice }); }} onBlur={() => setDraft((d) => ({ ...d, price: undefined }))} />
        <span>cada uno</span>
        {draft.price !== undefined && Math.abs(asked - real) >= 0.01 && <span role="status" className="w-full text-amber-700">El precio por {unit} se redondea al centavo: cada {pack.name.toLowerCase()} queda en {fmt(real)}</span>}
      </>}
    </div>
  );
}

export function DocLines({ products, withPrice = true, withTax = true, freeText = true, name = "lines", currency = "COP", purchaseLayout = false, priceBook, priceLabel = "Precio unit.", initial, withDiscount = false, serviceToggle = false, noVatSuppliers, currencyField }: {
  products: LineProduct[]; withPrice?: boolean; withTax?: boolean; freeText?: boolean; name?: string; currency?: string; purchaseLayout?: boolean; priceLabel?: string;
  /** Columna de descuento % por línea */
  withDiscount?: boolean;
  /** Las líneas libres (sin producto) se pueden marcar como servicio */
  serviceToggle?: boolean;
  /** Compras: proveedores no responsables de IVA (campo supplierId del formulario): al elegirlos las líneas van al 0 % */
  noVatSuppliers?: string[];
  /** Nombre del campo de moneda del formulario: los valores se muestran en esa moneda */
  currencyField?: string;
  /** Compras: usa el precio pactado con el proveedor elegido (campo supplierId del formulario) y sugiere la llegada (campo expectedAt). */
  priceBook?: PriceBook;
  /** Líneas del documento que se está editando */
  initial?: Line[];
}) {
  const [cur, setCur] = useState(currency);
  const fmt = (value: number) => value.toLocaleString("es-CO", {
    style: "currency", currency: cur, maximumFractionDigits: purchaseLayout && cur !== "COP" ? 2 : 0,
  });
  const empty = { productId: "", description: "", quantity: 1, unitPrice: 0, taxRate: 19 };
  const [lines, setLines] = useState<Line[]>(initial?.length ? initial : [empty]);
  const update = (i: number, patch: Partial<Line>) => setLines((ls) => ls.map((l, j) => (j === i ? { ...l, ...patch } : l)));

  // Precio pactado con el proveedor elegido en el mismo formulario
  const root = useRef<HTMLDivElement>(null);
  const [supplierId, setSupplierId] = useState("");
  const autoDate = useRef("");
  const deal = (productId: string, sid = supplierId) => (priceBook && productId ? priceBook[sid]?.[productId] : undefined);
  // Los precios pactados y los costos están en pesos: en otra moneda se sugieren divididos por la TRM (sin TRM, en cero)
  const money = useRef({ cur: currency, rate: 0 });
  const suggest = (p: LineProduct | undefined, sid: string, m = money.current) => {
    if (!p) return undefined;
    const cop = deal(p.id, sid)?.price ?? p.price;
    return !currencyField || m.cur === "COP" ? cop : m.rate > 0 ? Math.round((cop / m.rate) * 100) / 100 : 0;
  };
  const priceFor = (p: LineProduct | undefined, sid = supplierId) => suggest(p, sid);
  const noVat = !!noVatSuppliers && !!supplierId && noVatSuppliers.includes(supplierId);
  useEffect(() => {
    if (!priceBook && !noVatSuppliers) return;
    const form = root.current?.closest("form");
    const sel = form?.elements.namedItem("supplierId") as HTMLSelectElement | null;
    if (!form || !sel) return;
    setSupplierId(sel.value);
    const onChange = (e: Event) => {
      if (e.target !== sel) return;
      setSupplierId(sel.value);
      // Al cambiar de proveedor, las líneas toman su precio pactado (si lo tiene) y, si no cobra IVA, van al 0 %
      const zero = !!noVatSuppliers?.includes(sel.value);
      setLines((ls) => ls.map((l) => {
        const d = priceBook && l.productId ? priceBook[sel.value]?.[l.productId] : undefined;
        const p = products.find((x) => x.id === l.productId);
        return { ...l, ...(d ? { unitPrice: suggest(p, sel.value) ?? d.price } : {}), ...(noVatSuppliers ? { taxRate: zero ? 0 : p?.taxRate ?? (l.taxRate || 19) } : {}) };
      }));
    };
    form.addEventListener("change", onChange);
    return () => form.removeEventListener("change", onChange);
  }, [priceBook, noVatSuppliers, products]);
  // Moneda elegida en el mismo formulario
  useEffect(() => {
    if (!currencyField) return;
    const form = root.current?.closest("form");
    const sel = form?.elements.namedItem(currencyField) as HTMLSelectElement | null;
    if (!form || !sel) return;
    const trm = form.elements.namedItem("exchangeRate") as HTMLInputElement | null;
    const read = () => ({ cur: sel.value || currency, rate: Number(trm?.value) || 0 });
    money.current = read();
    setCur(money.current.cur);
    const onChange = (e: Event) => {
      if (e.target !== sel && e.target !== trm) return;
      const before = money.current, now = read(), sid = (form.elements.namedItem("supplierId") as HTMLSelectElement | null)?.value ?? "";
      money.current = now;
      setCur(now.cur);
      // Solo cambian los precios sugeridos: lo que la persona escribió se respeta
      setLines((ls) => ls.map((l) => {
        const p = products.find((x) => x.id === l.productId);
        return p && (l.unitPrice === 0 || l.unitPrice === suggest(p, sid, before)) ? { ...l, unitPrice: suggest(p, sid, now) ?? l.unitPrice } : l;
      }));
    };
    form.addEventListener("change", onChange);
    return () => form.removeEventListener("change", onChange);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- suggest solo lee props y refs
  }, [currencyField, currency, products, priceBook]);
  // Llegada sugerida: hoy + el mayor plazo de entrega de los productos (sin pisar una fecha escrita a mano)
  const lead = Math.max(0, ...lines.map((l) => deal(l.productId)?.leadDays ?? 0));
  useEffect(() => {
    if (!priceBook) return;
    const input = root.current?.closest("form")?.elements.namedItem("expectedAt") as HTMLInputElement | null;
    if (!input || (input.value && input.value !== autoDate.current)) return;
    const next = lead > 0 ? new Date(Date.now() + lead * 864e5).toISOString().slice(0, 10) : "";
    input.value = next;
    autoDate.current = next;
  }, [lead, priceBook]);
  // Dentro de un TaxModeScope en "Sin IVA" todas las líneas van al 0 %
  const exempt = useTaxExempt() || noVat;
  // Mismo redondeo que el servidor: precio neto al centavo, subtotal por línea e IVA por línea
  const r2 = (v: number) => Math.round(v * 100) / 100;
  const lineTotal = (l: Line) => r2(l.quantity * r2(l.unitPrice * (1 - (withDiscount ? l.discountPct ?? 0 : 0) / 100)));
  const subtotal = lines.reduce((s, l) => s + lineTotal(l), 0);
  const tax = exempt ? 0 : lines.reduce((s, l) => s + Math.round(lineTotal(l) * l.taxRate) / 100, 0);

  return (
    <div ref={root} className="space-y-3">
      <input type="hidden" name={name} value={JSON.stringify(lines.filter((l) => l.productId || l.description))} />
      <div className="overflow-x-auto">
        <table className={`w-full text-sm ${purchaseLayout ? "min-w-[820px] table-fixed" : "min-w-[620px]"}`}>
          <thead><tr className="text-left text-[11px] uppercase tracking-wide text-slate-500">
            <th className={`py-2 pr-2 ${purchaseLayout ? "w-[29%]" : ""}`}>Producto</th>{freeText && <th className="pr-2">Descripción</th>}<th className="w-24 pr-2">Cantidad</th>
            {withPrice && <th className="w-36 pr-2">{priceLabel}</th>}{withPrice && withDiscount && <th className="w-20 pr-2">Desc. %</th>}{withPrice && withTax && <th className="w-20 pr-2">IVA %</th>}
            {withPrice && <th className="w-32 text-right">Subtotal</th>}<th className="w-8" />
          </tr></thead>
          <tbody>
            {lines.map((l, i) => (
              <tr key={i}>
                <td className="py-1 pr-2">
                  <select aria-label={`Producto, línea ${i + 1}`} className={cell} value={l.productId} onChange={(e) => {
                    const p = products.find((x) => x.id === e.target.value);
                    update(i, { productId: e.target.value, description: p ? lineText(p) : l.description, unitPrice: priceFor(p) ?? l.unitPrice, taxRate: p?.taxRate ?? l.taxRate });
                  }}>
                    <option value="">{freeText ? purchaseLayout ? "Descripción libre" : "Libre…" : "Selecciona…"}</option>
                    {products.map((p) => <option key={p.id} value={p.id}>{p.sku} · {p.name}</option>)}
                  </select>
                  {priceBook && supplierId && l.productId && (() => {
                    const d = deal(l.productId);
                    if (!d) return <p className="mt-1 text-[11px] text-stone-500">Sin precio pactado con este proveedor · se usa el costo</p>;
                    return (
                      <p className="mt-1 text-[11px] text-stone-600">
                        Precio pactado{d.leadDays > 0 && <> · entrega en {d.leadDays} día{d.leadDays === 1 ? "" : "s"}</>}
                        {d.minQty > 0 && <span className={l.quantity < d.minQty ? "font-semibold text-amber-700" : ""}> · compra mínima {d.minQty.toLocaleString("es-CO")}</span>}
                      </p>
                    );
                  })()}
                  {(() => {
                    const p = purchaseLayout ? products.find((x) => x.id === l.productId) : undefined;
                    return p?.pack ? <PackInputs key={p.id} line={l} pack={p.pack} unit={p.unit ?? ""} index={i} withPrice={withPrice} fmt={fmt} onChange={(patch) => update(i, patch)} /> : null;
                  })()}
                </td>
                {freeText && <td className="pr-2"><input aria-label={`Descripción, línea ${i + 1}`} placeholder={purchaseLayout ? "Describe el producto o servicio" : undefined} className={cell} value={l.description} onChange={(e) => update(i, { description: e.target.value })} />
                  {serviceToggle && !l.productId && (
                    <label className="mt-1 flex items-center gap-1.5 text-[11px] text-stone-600"><input type="checkbox" checked={!!l.isService} onChange={(e) => update(i, { isService: e.target.checked })} /> Es un servicio (no se recibe en bodega)</label>
                  )}
                </td>}
                <td className="pr-2"><input aria-label={`Cantidad, línea ${i + 1}`} className={cell} type="number" min="0" step="any" value={l.quantity} onChange={(e) => update(i, { quantity: Number(e.target.value) })} /></td>
                {withPrice && <td className="pr-2"><input aria-label={`${priceLabel}, línea ${i + 1}`} className={cell} type="number" min="0" step="any" value={l.unitPrice} onChange={(e) => update(i, { unitPrice: Number(e.target.value) })} /></td>}
                {withPrice && withDiscount && <td className="pr-2"><input aria-label={`Descuento %, línea ${i + 1}`} className={cell} type="number" min="0" max="100" step="any" value={l.discountPct ?? 0} onChange={(e) => update(i, { discountPct: Number(e.target.value) })} /></td>}
                {withPrice && withTax && <td className="pr-2"><input className={`${cell} disabled:bg-stone-100 disabled:text-stone-500`} type="number" min="0" max="100" step="any" value={exempt ? 0 : l.taxRate} disabled={exempt} aria-label="IVA %" onChange={(e) => update(i, { taxRate: Number(e.target.value) })} /></td>}
                {withPrice && <td className="text-right font-medium">{fmt(lineTotal(l))}</td>}
                <td className="text-right">{lines.length > 1 && <button type="button" aria-label="Quitar línea" onClick={() => setLines((ls) => ls.filter((_, j) => j !== i))} className="px-2 text-slate-400 hover:text-[var(--ork-pink)]">×</button>}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {noVat && <p role="status" className="rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-900">Este proveedor no es responsable de IVA: no puede cobrarlo, las líneas van al 0 %.</p>}
      <button type="button" onClick={() => setLines((ls) => [...ls, { ...empty, taxRate: noVat ? 0 : empty.taxRate }])} className="text-sm font-medium text-[var(--ork-violet)]">+ Agregar línea</button>
      {withPrice && (
        <div className={`ml-auto max-w-sm space-y-2 text-sm tabular-nums ${purchaseLayout ? "rounded-xl border border-[var(--ork-rule)] bg-slate-50 p-4" : ""}`}>
          <div className="flex justify-between"><span className="text-slate-500">Subtotal</span><span>{fmt(subtotal)}</span></div>
          {withTax && <div className="flex justify-between"><span className="text-slate-500">Impuestos{exempt && " (exento)"}</span><span>{fmt(tax)}</span></div>}
          <div className="flex justify-between border-t border-slate-200 pt-1 text-base font-semibold"><span>Total</span><span>{fmt(subtotal + (withTax ? tax : 0))}</span></div>
        </div>
      )}
    </div>
  );
}
