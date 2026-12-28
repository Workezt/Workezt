"use client";

import { bogotaKey } from "@/lib/ui/quote-validity";
import { useMemo, useState, useTransition, type ReactNode } from "react";
import { ActionForm, SubmitButton, type ActionResult } from "@/components/action-form";
import { RecordPicker } from "@/components/record-picker";
import { lineText } from "@/components/doc-lines";
import { lookupCustomers, quickCreateCustomer } from "@/app/(app)/lookup-actions";
import { quoteReward, rewardsOf } from "../actions";
import { customerDefaultTerm } from "../payment-term-actions";
import { PaymentPlanBar, PaymentPlanTable } from "@/components/payment-plan";
import { describeLines, type TermOpt } from "@/lib/ui/payment-plan";

type Product = { id: string; sku: string; name: string; price: number; cost: number; taxRate: number; unit: string; salesDescription?: string | null };
type Opt = { id: string; name: string };
export type EditorLine = {
  kind: "PRODUCT" | "SECTION" | "NOTE" | "DISCOUNT"; productId: string; description: string; quantity: number; unitPrice: number; discountPct: number; taxRate: number;
  rewardCardId?: string | null; rewardPoints?: number | null;
};
export type EditorInitial = {
  id?: string; customerId: string; validUntil: string; paymentTermId: string; pricelistId: string; terms: string; notes: string; lines: EditorLine[];
  teamId?: string; paymentMethod?: string; channel?: string;
  customerPoRef?: string; deliveryPlace?: string; deliveryTime?: string; globalDiscountPct?: number; commissionPct?: number | null;
};
/** Existencias para el aviso al cotizar: disponible (físico − comprometido), por llegar y próxima llegada. */
export type StockHint = { available: number; incoming: number; nextArrival: string | null };
export type DeliveryOpt = { id: string; name: string; price: number; taxRate: number; freeOver: number | null };
export type TemplateOpt = { id: string; name: string; validityDays: number; terms: string; lines: EditorLine[] };

const fmt = (v: number) => v.toLocaleString("es-CO", { style: "currency", currency: "COP", maximumFractionDigits: 0 });
const cell = "w-full rounded-md border border-transparent bg-transparent px-1.5 py-1 text-sm outline-none hover:border-stone-200 focus:border-[var(--ork-violet)] focus:bg-white";
const field = "w-full rounded-lg border border-stone-300 bg-white px-3 py-2 text-sm outline-none focus:border-[var(--ork-violet)]";
const chip = "rounded-full border border-stone-300 bg-white px-3 py-1 text-sm font-medium text-stone-700 hover:border-[var(--ork-violet)] hover:text-[var(--ork-violet)]";
const r2 = (v: number) => Math.round(v * 100) / 100;
const qtyFmt = (v: number) => v.toLocaleString("es-CO", { maximumFractionDigits: 2 });
const dayFmt = (iso: string) => new Date(iso).toLocaleDateString("es-CO", { day: "numeric", month: "short" });

/** Aviso corto bajo la cantidad: «Hay 16 de 20 · llegan 10 el 12 dic» o «Sin disponible · nada en camino». */
function StockNote({ hint, wanted, unit }: { hint: StockHint; wanted: number; unit: string }) {
  const have = Math.max(0, hint.available);
  if (wanted <= have) return <p className="px-1.5 text-[11px] text-stone-500" title="Disponible = físico menos lo ya comprometido">{qtyFmt(have)} {unit} disp.</p>;
  const missing = wanted - have;
  const arrives = hint.incoming > 0 ? `llegan ${qtyFmt(hint.incoming)}${hint.nextArrival ? ` el ${dayFmt(hint.nextArrival)}` : ""}` : "nada en camino";
  const covered = hint.incoming >= missing;
  return (
    <p className={`px-1.5 text-[11px] font-medium leading-tight ${covered ? "text-amber-700" : "text-rose-700"}`} role="status"
      title={`Pides ${qtyFmt(wanted)}, hay ${qtyFmt(have)} disponibles. ${covered ? "Lo que viene en camino alcanza para completar." : "Ni con lo que viene en camino alcanza."}`}>
      {have > 0 ? `Hay ${qtyFmt(have)} de ${qtyFmt(wanted)}` : "Sin disponible"} · {arrives}
    </p>
  );
}

const isShipping = (l: EditorLine) => l.kind === "PRODUCT" && !l.productId && l.description.startsWith("Envío: ");

/** Editor de cotización: encabezado, líneas con secciones y notas, descuentos, recompensas, envío, condiciones y totales. */
export function QuoteEditor({ action, initial, products, customer, terms, customerTermId = null, pricelists, readOnlyHeader, canCreateCustomer, extra, showMargin = true, teams = [], paymentMethods = [], channels = [], deliveryMethods = [], templates = [], stock = {}, maxDiscountPct = 10, canSetCommission = false }: {
  action: (p: ActionResult, f: FormData) => Promise<ActionResult>; initial: EditorInitial;
  products: Product[]; customer: Opt | null; terms: TermOpt[]; pricelists: Opt[]; readOnlyHeader?: boolean; canCreateCustomer?: boolean;
  /** Escenario de pago habitual del cliente inicial */
  customerTermId?: string | null;
  /** Campos adicionales (p. ej. campos de Studio) dentro del mismo formulario */
  extra?: ReactNode;
  /** false si el rol tiene los costos ocultos (los costos tampoco se envían al navegador) */
  showMargin?: boolean;
  teams?: Opt[]; paymentMethods?: readonly string[]; channels?: readonly string[]; deliveryMethods?: DeliveryOpt[]; templates?: TemplateOpt[];
  /** Existencias por producto almacenable, para avisar si no alcanza (vacío = sin aviso) */
  stock?: Record<string, StockHint>;
  /** Descuento máximo sin aprobación (configuración de Ventas) */
  maxDiscountPct?: number;
  /** Solo quien administra Ventas fija la comisión del vendedor */
  canSetCommission?: boolean;
}) {
  const [head, setHead] = useState({
    customerId: initial.customerId, validUntil: initial.validUntil, paymentTermId: initial.paymentTermId, pricelistId: initial.pricelistId, terms: initial.terms, notes: initial.notes,
    teamId: initial.teamId ?? "", paymentMethod: initial.paymentMethod ?? "", channel: initial.channel ?? "",
    customerPoRef: initial.customerPoRef ?? "", deliveryPlace: initial.deliveryPlace ?? "", deliveryTime: initial.deliveryTime ?? "",
    globalDiscountPct: String(initial.globalDiscountPct ?? 0),
    ...(canSetCommission ? { commissionPct: initial.commissionPct === null || initial.commissionPct === undefined ? "" : String(initial.commissionPct) } : {}),
  });
  const g = Math.min(100, Math.max(0, Number(head.globalDiscountPct.replace(",", ".")) || 0));
  const [lines, setLines] = useState<EditorLine[]>(initial.lines.length ? initial.lines : []);
  const [dirty, setDirty] = useState(!initial.id);
  const [panel, setPanel] = useState<"" | "coupon" | "reward" | "discount" | "shipping">("");
  const [code, setCode] = useState("");
  const [discount, setDiscount] = useState({ mode: "pct", value: "" });
  const [msg, setMsg] = useState<{ tone: "ok" | "error"; text: string } | null>(null);
  const [cards, setCards] = useState<Awaited<ReturnType<typeof rewardsOf>> | null>(null);
  const [pending, start] = useTransition();
  const [clientTerm, setClientTerm] = useState<string | null>(customerTermId);
  const pm = useMemo(() => new Map(products.map((p) => [p.id, p])), [products]);
  const touch = () => setDirty(true);
  const setLine = (i: number, patch: Partial<EditorLine>) => { setLines((ls) => ls.map((l, j) => (j === i ? { ...l, ...patch } : l))); touch(); };
  const add = (kind: EditorLine["kind"]) => { setLines((ls) => [...ls, { kind, productId: "", description: kind === "SECTION" ? "Nueva sección" : "", quantity: 1, unitPrice: 0, discountPct: 0, taxRate: 19 }]); touch(); };
  const move = (i: number, d: -1 | 1) => { setLines((ls) => { const n = [...ls]; const j = i + d; if (j < 0 || j >= n.length) return ls; [n[i], n[j]] = [n[j], n[i]]; return n; }); touch(); };

  // Cantidad total pedida por producto (si el mismo producto aparece en varias líneas, el aviso usa la suma)
  const wanted = new Map<string, number>();
  for (const l of lines) if (l.kind === "PRODUCT" && l.productId) wanted.set(l.productId, (wanted.get(l.productId) ?? 0) + (l.quantity || 0));
  // Mismo redondeo de la factura: precio neto a 2 decimales (con descuento de línea y global), IVA por línea
  const sub = (l: EditorLine) => (l.kind === "PRODUCT" ? r2(l.quantity * r2(l.unitPrice * (1 - l.discountPct / 100) * (1 - g / 100))) : l.kind === "DISCOUNT" ? r2(l.unitPrice) : 0);
  const lineTax = (l: EditorLine) => Math.round(sub(l) * l.taxRate) / 100;
  const prodSub = lines.filter((l) => l.kind === "PRODUCT").reduce((s, l) => s + sub(l), 0);
  const prodTax = lines.filter((l) => l.kind === "PRODUCT").reduce((s, l) => s + lineTax(l), 0);
  const subtotal = r2(lines.reduce((s, l) => s + sub(l), 0));
  const tax = r2(lines.reduce((s, l) => s + lineTax(l), 0));
  const overMax = g > maxDiscountPct || lines.some((l) => l.kind === "PRODUCT" && 100 * (1 - (1 - l.discountPct / 100) * (1 - g / 100)) > maxDiscountPct + 1e-9 && l.discountPct > 0);
  const cost = lines.reduce((s, l) => s + (l.kind === "PRODUCT" ? l.quantity * (pm.get(l.productId)?.cost ?? 0) : 0), 0);
  const margin = subtotal - cost;
  const avgTax = prodSub ? r2((prodTax / prodSub) * 100) : 0;
  const ownTerms = terms.filter((t) => t.customerId && t.customerId === head.customerId);
  const generalTerms = terms.filter((t) => !t.customerId);
  const inheritedTerm = terms.find((t) => t.id === clientTerm) ?? terms.find((t) => !t.customerId && t.isDefault) ?? null;
  const activeTerm = terms.find((t) => t.id === head.paymentTermId) ?? inheritedTerm;
  const docTotals = () => ({ customerId: head.customerId, subtotal: r2(subtotal), total: r2(subtotal + tax), taxRate: avgTax });

  const addReward = (input: { code?: string; cardId?: string }) => start(async () => {
    setMsg(null);
    const r = await quoteReward(docTotals(), input);
    if (r.error || !r.line) { setMsg({ tone: "error", text: r.error ?? "No se pudo aplicar" }); return; }
    if (r.line.rewardCardId && lines.some((l) => l.rewardCardId === r.line!.rewardCardId)) { setMsg({ tone: "error", text: "Esa recompensa ya está aplicada" }); return; }
    setLines((ls) => [...ls, { ...r.line!, productId: "" }]);
    setMsg({ tone: "ok", text: `Aplicado: ${r.line.description}` });
    setCode(""); setPanel(""); touch();
  });

  const openRewards = () => start(async () => {
    setMsg(null);
    setPanel("reward");
    setCards(head.customerId ? await rewardsOf(head.customerId) : []);
  });

  const applyDiscount = () => {
    const v = Number(discount.value);
    if (!(v > 0)) return setMsg({ tone: "error", text: "Escribe el descuento" });
    if (discount.mode === "pct") {
      if (v > 100) return setMsg({ tone: "error", text: "El porcentaje va de 0 a 100" });
      setLines((ls) => ls.map((l) => (l.kind === "PRODUCT" && !isShipping(l) ? { ...l, discountPct: v } : l)));
      setMsg({ tone: "ok", text: `Descuento del ${v} % aplicado a todos los productos` });
    } else {
      if (v > prodSub) return setMsg({ tone: "error", text: "El descuento supera el subtotal" });
      setLines((ls) => [...ls, { kind: "DISCOUNT", productId: "", description: `Descuento de ${fmt(v)}`, quantity: 1, unitPrice: -v, discountPct: 0, taxRate: avgTax }]);
      setMsg({ tone: "ok", text: `Descuento de ${fmt(v)} agregado` });
    }
    setDiscount({ mode: discount.mode, value: "" }); setPanel(""); touch();
  };

  const addShipping = (m: DeliveryOpt) => {
    const price = m.freeOver !== null && prodSub >= m.freeOver ? 0 : m.price;
    setLines((ls) => [...ls.filter((l) => !isShipping(l)), { kind: "PRODUCT", productId: "", description: `Envío: ${m.name}${price === 0 && m.price > 0 ? " (gratis)" : ""}`, quantity: 1, unitPrice: price, discountPct: 0, taxRate: m.taxRate }]);
    setPanel(""); touch();
  };

  const applyTemplate = (id: string) => {
    const t = templates.find((x) => x.id === id);
    if (!t) return;
    setLines(t.lines.map((l) => {
      const p = l.productId ? pm.get(l.productId) : undefined;
      return { ...l, unitPrice: p && !l.unitPrice ? p.price : l.unitPrice, taxRate: p?.taxRate ?? l.taxRate };
    }));
    setHead((h) => ({ ...h, terms: t.terms || h.terms, validUntil: bogotaKey(Date.now() + t.validityDays * 86400000) }));
    touch();
  };

  return (
    <ActionForm action={action} className="space-y-6">
      {initial.id && <input type="hidden" name="id" value={initial.id} />}
      {Object.entries(head).map(([k, v]) => <input key={k} type="hidden" name={k} value={v} />)}
      <input type="hidden" name="lines" value={JSON.stringify(lines.map((l) => ({ ...l, productId: l.productId || null })))} />

      {templates.length > 0 && !initial.id && (
        <label className="flex items-center gap-3 rounded-xl bg-[var(--ork-violet)]/[0.05] px-4 py-2.5 text-sm"><span className="font-semibold text-stone-800">Plantilla</span>
          <select defaultValue="" onChange={(e) => applyTemplate(e.target.value)} className={`${field} max-w-sm`} aria-label="Plantilla de cotización">
            <option value="">Sin plantilla</option>{templates.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
          </select>
        </label>
      )}

      <div className="grid gap-x-10 gap-y-3 md:grid-cols-2">
        <label className="grid grid-cols-[120px_1fr] items-center gap-3 text-sm"><span className="font-semibold text-stone-800">Cliente</span>
          <RecordPicker label="Cliente" initial={customer} disabled={readOnlyHeader} required search={lookupCustomers} create={canCreateCustomer ? quickCreateCustomer : undefined}
            placeholder="Busca por nombre, NIT o teléfono…" onChange={(c) => {
              const id = c?.id ?? "";
              // Un escenario propio de otro cliente no aplica al nuevo
              const keep = terms.find((t) => t.id === head.paymentTermId);
              setHead({ ...head, customerId: id, paymentTermId: keep && keep.customerId && keep.customerId !== id ? "" : head.paymentTermId });
              setCards(null); touch(); setClientTerm(null);
              if (id) start(async () => setClientTerm(await customerDefaultTerm(id)));
            }} /></label>
        <label className="grid grid-cols-[120px_1fr] items-center gap-3 text-sm"><span className="font-semibold text-stone-800">Vencimiento</span>
          <input type="date" value={head.validUntil} onChange={(e) => { setHead({ ...head, validUntil: e.target.value }); touch(); }} className={field} /></label>
        <label className="grid grid-cols-[120px_1fr] items-center gap-3 text-sm"><span className="font-semibold text-stone-800">Lista de precios</span>
          <select value={head.pricelistId} onChange={(e) => { setHead({ ...head, pricelistId: e.target.value }); touch(); }} className={field}><option value="">La del cliente</option>{pricelists.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select></label>
        <label className="grid grid-cols-[120px_1fr] items-center gap-3 text-sm"><span className="font-semibold text-stone-800">Plazo de pago</span>
          <select value={head.paymentTermId} onChange={(e) => { setHead({ ...head, paymentTermId: e.target.value }); touch(); }} className={field}><option value="">{inheritedTerm ? `El del cliente: ${inheritedTerm.name}` : "El del cliente"}</option>{ownTerms.length > 0 && <optgroup label="Acordados con este cliente">{ownTerms.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}</optgroup>}<optgroup label="De la empresa">{generalTerms.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}</optgroup></select></label>
        {paymentMethods.length > 0 && (
          <label className="grid grid-cols-[120px_1fr] items-center gap-3 text-sm"><span className="font-semibold text-stone-800">Método de pago</span>
            <select value={head.paymentMethod} onChange={(e) => { setHead({ ...head, paymentMethod: e.target.value }); touch(); }} className={field}><option value="">Sin definir</option>{paymentMethods.map((m) => <option key={m}>{m}</option>)}</select></label>
        )}
        {channels.length > 0 && (
          <label className="grid grid-cols-[120px_1fr] items-center gap-3 text-sm"><span className="font-semibold text-stone-800">Canal</span>
            <select value={head.channel} onChange={(e) => { setHead({ ...head, channel: e.target.value }); touch(); }} className={field}><option value="">Sin definir</option>{channels.map((m) => <option key={m}>{m}</option>)}</select></label>
        )}
        {teams.length > 0 && (
          <label className="grid grid-cols-[120px_1fr] items-center gap-3 text-sm"><span className="font-semibold text-stone-800">Equipo de ventas</span>
            <select value={head.teamId} onChange={(e) => { setHead({ ...head, teamId: e.target.value }); touch(); }} className={field}><option value="">El del vendedor</option>{teams.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}</select></label>
        )}
        <label className="grid grid-cols-[120px_1fr] items-center gap-3 text-sm"><span className="font-semibold text-stone-800">Orden de compra del cliente</span>
          <input value={head.customerPoRef} maxLength={60} onChange={(e) => { setHead({ ...head, customerPoRef: e.target.value }); touch(); }} placeholder="N.º de OC del cliente (opcional)" className={field} /></label>
        <label className="grid grid-cols-[120px_1fr] items-center gap-3 text-sm"><span className="font-semibold text-stone-800">Lugar de entrega</span>
          <input value={head.deliveryPlace} maxLength={200} onChange={(e) => { setHead({ ...head, deliveryPlace: e.target.value }); touch(); }} placeholder="Dirección, bodega u obra" className={field} /></label>
        <label className="grid grid-cols-[120px_1fr] items-center gap-3 text-sm"><span className="font-semibold text-stone-800">Tiempo de entrega</span>
          <input value={head.deliveryTime} maxLength={120} onChange={(e) => { setHead({ ...head, deliveryTime: e.target.value }); touch(); }} placeholder="P. ej. 8 días hábiles o 15 de enero" className={field} /></label>
        <label className="grid grid-cols-[120px_1fr] items-center gap-3 text-sm"><span className="font-semibold text-stone-800">Descuento global %</span>
          <input type="number" min="0" max="100" step="any" value={head.globalDiscountPct} onChange={(e) => { setHead({ ...head, globalDiscountPct: e.target.value }); touch(); }} className={field} aria-describedby="max-discount-hint" /></label>
        {canSetCommission && (
          <label className="grid grid-cols-[120px_1fr] items-center gap-3 text-sm"><span className="font-semibold text-stone-800">Comisión del vendedor %</span>
            <input type="number" min="0" max="100" step="any" value={head.commissionPct ?? ""} onChange={(e) => { setHead({ ...head, commissionPct: e.target.value }); touch(); }} placeholder="Sin comisión" className={field} /></label>
        )}
      </div>
      <p id="max-discount-hint" className={`text-xs ${overMax ? "font-semibold text-amber-800" : "text-stone-500"}`} role={overMax ? "status" : undefined}>
        {overMax ? `Este descuento supera el ${maxDiscountPct} %: requerirá aprobación al registrar la aceptación.` : `Descuentos hasta el ${maxDiscountPct} % no requieren aprobación. Un precio por debajo de la lista de precios sí.`}
      </p>

      {extra && <div onChange={touch} className="rounded-xl border border-[var(--ork-rule)] bg-[var(--ork-paper-light)] p-4">{extra}</div>}

      <div className="overflow-x-auto rounded-xl border border-stone-200">
        <table className="w-full min-w-[860px] table-fixed text-sm">
          <colgroup><col className="w-12" /><col /><col className="w-24" /><col className="w-32" /><col className="w-20" /><col className="w-20" /><col className="w-36" /><col className="w-9" /></colgroup>
          <thead className="bg-stone-50 text-left text-[13px] font-semibold text-stone-800">
            <tr><th /><th className="px-2 py-2">Producto</th><th className="px-2 py-2 text-right">Cantidad</th><th className="px-2 py-2 text-right">Precio unit.</th><th className="px-2 py-2 text-right">Desc. %</th><th className="px-2 py-2 text-right">IVA %</th><th className="px-2 py-2 text-right">Subtotal</th><th /></tr>
          </thead>
          <tbody>
            {lines.map((l, i) => (
              <tr key={i} className={`border-t border-stone-100 ${l.kind === "SECTION" ? "bg-stone-100 font-semibold" : l.kind === "DISCOUNT" ? "bg-emerald-50/60" : ""}`}>
                <td className="px-1 text-center text-stone-400">
                  <button type="button" aria-label="Subir línea" onClick={() => move(i, -1)} className="px-0.5 hover:text-stone-800">▴</button>
                  <button type="button" aria-label="Bajar línea" onClick={() => move(i, 1)} className="px-0.5 hover:text-stone-800">▾</button>
                </td>
                {l.kind === "PRODUCT" ? (
                  <>
                    <td className="px-1 py-1">
                      <select value={l.productId} onChange={(e) => { const p = pm.get(e.target.value); setLine(i, { productId: e.target.value, description: p ? lineText(p) : l.description, unitPrice: p?.price ?? l.unitPrice, taxRate: p?.taxRate ?? l.taxRate }); }} className={`${cell} font-medium text-[var(--ork-purple)]`} aria-label="Producto">
                        <option value="">Producto libre…</option>{products.map((p) => <option key={p.id} value={p.id}>[{p.sku}] {p.name}</option>)}
                      </select>
                      {(!l.productId || l.description !== pm.get(l.productId)?.name) && <input value={l.description} onChange={(e) => setLine(i, { description: e.target.value })} placeholder="Descripción" className={`${cell} text-stone-600`} aria-label="Descripción" />}
                    </td>
                    <td className="px-1"><input type="number" step="any" min="0" value={l.quantity} onChange={(e) => setLine(i, { quantity: Number(e.target.value) })} className={`${cell} text-right`} aria-label="Cantidad" />
                      {l.productId && stock[l.productId] && <StockNote hint={stock[l.productId]} wanted={wanted.get(l.productId) ?? l.quantity} unit={pm.get(l.productId)?.unit ?? ""} />}</td>
                    <td className="px-1"><input type="number" step="any" min="0" value={l.unitPrice} onChange={(e) => setLine(i, { unitPrice: Number(e.target.value) })} className={`${cell} text-right`} aria-label="Precio unitario" /></td>
                    <td className="px-1"><input type="number" step="any" min="0" max="100" value={l.discountPct} onChange={(e) => setLine(i, { discountPct: Number(e.target.value) })} className={`${cell} text-right`} aria-label="Descuento" /></td>
                    <td className="px-1">{l.productId
                      ? <span className="block px-1.5 py-1 text-right text-stone-600" title="El IVA es el de la ficha del producto">{l.taxRate}</span>
                      : <select value={[0, 5, 19].includes(l.taxRate) ? l.taxRate : 19} onChange={(e) => setLine(i, { taxRate: Number(e.target.value) })} className={`${cell} text-right`} aria-label="IVA">{[0, 5, 19].map((r) => <option key={r} value={r}>{r}</option>)}</select>}</td>
                    <td className="px-2 text-right font-medium tabular-nums">{fmt(sub(l))}</td>
                  </>
                ) : l.kind === "DISCOUNT" ? (
                  <>
                    <td colSpan={4} className="px-2 py-2 font-medium text-emerald-800">🏷 {l.description}</td>
                    <td className="px-2 text-right text-xs text-stone-500">{l.taxRate ? `${l.taxRate} %` : "—"}</td>
                    <td className="px-2 text-right font-medium tabular-nums text-emerald-800">{fmt(sub(l))}</td>
                  </>
                ) : (
                  <td colSpan={6} className="px-1 py-1"><input value={l.description} onChange={(e) => setLine(i, { description: e.target.value })} placeholder={l.kind === "NOTE" ? "Nota para el cliente…" : "Título de la sección"} className={`${cell} ${l.kind === "NOTE" ? "italic text-stone-700" : "font-semibold"}`} aria-label={l.kind === "NOTE" ? "Nota" : "Sección"} /></td>
                )}
                <td className="text-center"><button type="button" aria-label="Eliminar línea" onClick={() => { setLines((ls) => ls.filter((_, j) => j !== i)); touch(); }} className="px-1 text-stone-400 hover:text-rose-700">🗑</button></td>
              </tr>
            ))}
            <tr className="border-t border-stone-100">
              <td />
              <td colSpan={7} className="space-x-2 px-2 py-2.5 text-sm font-medium text-[var(--ork-purple)]">
                <button type="button" onClick={() => add("PRODUCT")} className="rounded-full bg-[var(--ork-violet)]/[0.08] px-3 py-1 hover:bg-[var(--ork-violet)]/15">+ Producto</button>
                <button type="button" onClick={() => add("SECTION")} className="rounded-full bg-[var(--ork-violet)]/[0.08] px-3 py-1 hover:bg-[var(--ork-violet)]/15">+ Sección</button>
                <button type="button" onClick={() => add("NOTE")} className="rounded-full bg-[var(--ork-violet)]/[0.08] px-3 py-1 hover:bg-[var(--ork-violet)]/15">+ Nota</button>
              </td>
            </tr>
          </tbody>
        </table>
      </div>

      <div className="flex flex-wrap justify-end gap-2">
        <button type="button" onClick={() => { setPanel(panel === "coupon" ? "" : "coupon"); setMsg(null); }} className={chip}>Código de cupón</button>
        <button type="button" onClick={() => (panel === "reward" ? setPanel("") : openRewards())} className={chip}>Recompensa</button>
        <button type="button" onClick={() => { setPanel(panel === "discount" ? "" : "discount"); setMsg(null); }} className={chip}>Descuento</button>
        {deliveryMethods.length > 0 && <button type="button" onClick={() => { setPanel(panel === "shipping" ? "" : "shipping"); setMsg(null); }} className={chip}>Agregar envío</button>}
      </div>
      {panel && (
        <div className="ml-auto max-w-xl rounded-xl border border-stone-200 bg-stone-50 p-4 text-sm">
          {panel === "coupon" && (
            <div className="flex gap-2">
              <input value={code} onChange={(e) => setCode(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); addReward({ code }); } }} placeholder="Cupón, código promocional o tarjeta regalo" className={field} aria-label="Código" autoFocus />
              <button type="button" disabled={pending || !code.trim()} onClick={() => addReward({ code })} className="rounded-lg bg-[var(--ork-purple)] px-4 text-white disabled:opacity-50">{pending ? "…" : "Aplicar"}</button>
            </div>
          )}
          {panel === "reward" && (
            !head.customerId ? <p className="text-stone-500">Primero elige el cliente.</p>
              : cards === null ? <p className="text-stone-500">Buscando puntos…</p>
                : cards.length === 0 ? <p className="text-stone-500">El cliente no tiene puntos ni saldo disponibles.</p>
                  : <ul className="space-y-2">{cards.map((c) => (
                    <li key={c.id} className="flex items-center justify-between gap-3">
                      <span>{c.program} · <b>{c.type === "gift_card" ? fmt(c.points) : `${c.points.toLocaleString("es-CO")} puntos`}</b>{c.type === "loyalty" && <span className="text-stone-500"> (≈ {fmt(c.points * c.value)})</span>}</span>
                      <button type="button" disabled={pending} onClick={() => addReward(c.type === "loyalty" ? { cardId: c.id } : { code: c.code })} className="rounded-lg bg-[var(--ork-purple)] px-3 py-1 text-white disabled:opacity-50">Canjear</button>
                    </li>
                  ))}</ul>
          )}
          {panel === "discount" && (
            <div className="flex flex-wrap items-center gap-2">
              <select value={discount.mode} onChange={(e) => setDiscount({ ...discount, mode: e.target.value })} className={`${field} max-w-48`} aria-label="Tipo de descuento">
                <option value="pct">% a todas las líneas</option><option value="fixed">Valor fijo (sin IVA)</option>
              </select>
              <input type="number" min="0" step="any" value={discount.value} onChange={(e) => setDiscount({ ...discount, value: e.target.value })} className={`${field} max-w-36`} aria-label="Valor del descuento" />
              <button type="button" onClick={applyDiscount} className="rounded-lg bg-[var(--ork-purple)] px-4 py-2 text-white">Aplicar</button>
            </div>
          )}
          {panel === "shipping" && (
            <ul className="space-y-2">{deliveryMethods.map((m) => (
              <li key={m.id} className="flex items-center justify-between gap-3">
                <span>{m.name} · {fmt(m.price)}{m.freeOver !== null && <span className="text-stone-500"> (gratis desde {fmt(m.freeOver)})</span>}</span>
                <button type="button" onClick={() => addShipping(m)} className="rounded-lg bg-[var(--ork-purple)] px-3 py-1 text-white">Agregar</button>
              </li>
            ))}</ul>
          )}
        </div>
      )}
      {msg && <p role={msg.tone === "error" ? "alert" : "status"} className={`ml-auto max-w-xl rounded-lg px-3 py-2 text-sm ${msg.tone === "error" ? "bg-rose-50 text-rose-700" : "bg-emerald-50 text-emerald-800"}`}>{msg.text}</p>}

      <div className="grid gap-6 md:grid-cols-[1fr_320px]">
        <textarea value={head.terms} onChange={(e) => { setHead({ ...head, terms: e.target.value }); touch(); }} rows={4} placeholder="Condiciones comerciales (se imprimen en el documento)…" className={`${field} resize-y`} aria-label="Condiciones comerciales" />
        <dl className="space-y-1.5 text-sm">
          {g > 0 && <div className="flex justify-between text-xs text-stone-500"><dt>Descuento global</dt><dd>{g} % (incluido en cada línea)</dd></div>}
          <div className="flex justify-between"><dt className="text-stone-600">Subtotal</dt><dd className="tabular-nums">{fmt(subtotal)}</dd></div>
          <div className="flex justify-between"><dt className="text-stone-600">Impuestos</dt><dd className="tabular-nums">{fmt(tax)}</dd></div>
          <div className="flex items-baseline justify-between border-t border-stone-200 pt-2"><dt className="font-semibold">Total</dt><dd className="text-2xl font-semibold tabular-nums tracking-tight text-[var(--ork-ink)]">{fmt(subtotal + tax)}</dd></div>
          {activeTerm && (
            <div className="mt-3 rounded-xl border border-stone-200 bg-stone-50/70 p-3 [html[data-mode=dark]_&]:bg-white/5">
              <dt className="mb-1.5 flex items-baseline justify-between gap-2 text-xs font-semibold uppercase tracking-wider text-stone-500"><span>Plan de pagos</span><span className="truncate normal-case tracking-normal text-stone-400">{activeTerm.name}</span></dt>
              <dd>
                <PaymentPlanBar lines={activeTerm.lines} />
                <div className="mt-2"><PaymentPlanTable lines={activeTerm.lines} total={r2(subtotal + tax)} compact /></div>
                <p className="sr-only">{describeLines(activeTerm.lines)}</p>
                {head.customerId && <a href={`/crm/customers/${head.customerId}#pagos`} target="_blank" rel="noreferrer" className="mt-2 inline-block text-xs font-semibold text-[var(--ork-violet)] hover:underline">+ Crear un escenario para este cliente</a>}
              </dd>
            </div>
          )}
          {showMargin && <div className="flex justify-between pt-2 text-stone-600"><dt>Margen</dt><dd className={`tabular-nums ${margin < 0 ? "font-semibold text-rose-700" : ""}`}>{fmt(margin)} ({subtotal ? Math.round((margin / subtotal) * 100) : 0} %)</dd></div>}
        </dl>
      </div>

      {dirty && (
        <div className="sticky bottom-[var(--dock-clear)] z-10 flex items-center justify-between gap-3 rounded-xl border border-[var(--ork-violet)]/40 bg-white/95 px-4 py-3 shadow-lg backdrop-blur">
          <p className="text-sm text-stone-700">{initial.id ? "Tienes cambios sin guardar." : "Completa la cotización y guárdala."}</p>
          <div className="flex gap-2">
            {initial.id && <button type="button" onClick={() => location.reload()} className="rounded-lg border border-stone-300 px-3 py-1.5 text-sm">Descartar</button>}
            <SubmitButton className="rounded-lg bg-[var(--ork-purple)] px-4 py-1.5 text-sm font-medium text-white" pendingText="Guardando…">Guardar</SubmitButton>
          </div>
        </div>
      )}
    </ActionForm>
  );
}
