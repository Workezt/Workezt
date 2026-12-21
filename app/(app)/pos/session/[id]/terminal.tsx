"use client";

import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, useTransition } from "react";
import Link from "next/link";
import { RecordPicker } from "@/components/record-picker";
import { lookupCustomers, quickCreateCustomer, type LookupItem } from "@/app/(app)/lookup-actions";
import { checkout, posCustomerCards, previewOrder, type CheckoutResult, type PreviewResult } from "../../actions";

export type TerminalProduct = { id: string; name: string; sku: string; barcode: string | null; price: number; taxRate: number; category: string | null; stock: number; goods: boolean };
type Line = { productId: string; quantity: number; discountPct: number; unitPrice?: number };
type Rules = { maxDiscountPct: number; allowPriceChange: boolean; autoPrint: boolean; quickCash: number[] };
type Buyer = { docType: string; doc: string; name: string; email: string };
const EMPTY_PAYS = { cash: "", card: "", transfer: "", nequi: "", daviplata: "" };
const METHODS = [["cash", "Efectivo"], ["card", "Tarjeta"], ["transfer", "Transferencia"], ["nequi", "Nequi"], ["daviplata", "Daviplata"]] as const;
const DOC_TYPES = [["CC", "Cédula"], ["NIT", "NIT"], ["CE", "Cédula de extranjería"], ["PAS", "Pasaporte"], ["TI", "Tarjeta de identidad"], ["PPT", "PPT"]] as const;
type Parked = { id: string; label: string; lines: Line[]; customer: LookupItem | null; note: string };

const fmt = (v: number) => v.toLocaleString("es-CO", { style: "currency", currency: "COP", maximumFractionDigits: 0 });
const r2 = (v: number) => Math.round(v * 100) / 100;
/** "1.500" o "1.500,50" (formato colombiano) o "1500.5" → número. */
const parse = (v: string) => {
  let t = v.replace(/[$\s]/g, "");
  if (t.includes(",")) t = t.replace(/\./g, "").replace(",", ".");
  else if (t.split(".").length > 2 || /\.\d{3}$/.test(t)) t = t.replace(/\./g, "");
  return Number(t) || 0;
};

/**
 * Terminal de venta: catálogo con búsqueda y lector de código de barras, carrito con descuento y precio,
 * cliente con búsqueda y creación rápida, ventas en espera, cobro combinado con billetes rápidos y tiquete.
 * Atajos: F2 buscar · F4 cliente · F8 poner en espera · F9 cobrar · Esc volver.
 */
export function Terminal({ sessionId, products, rules, canCreateCustomer }: { sessionId: string; products: TerminalProduct[]; rules: Rules; canCreateCustomer: boolean }) {
  const [q, setQ] = useState("");
  const [cat, setCat] = useState("");
  const [lines, setLines] = useState<Line[]>([]);
  const [customer, setCustomer] = useState<LookupItem | null>(null);
  const [pickerKey, setPickerKey] = useState(0);
  const [note, setNote] = useState("");
  const [showNote, setShowNote] = useState(false);
  const [paying, setPaying] = useState(false);
  const [pays, setPays] = useState<Record<string, string>>(EMPTY_PAYS);
  const [card, setCard] = useState({ reference: "", cardType: "debit" });
  const [buyer, setBuyer] = useState<Buyer | null>(null);
  const [result, setResult] = useState<CheckoutResult | null>(null);
  const [pending, start] = useTransition();
  const [codes, setCodes] = useState<string[]>([]);
  const [codeInput, setCodeInput] = useState("");
  const [redeemCardId, setRedeemCardId] = useState("");
  const [preview, setPreview] = useState<PreviewResult | null>(null);
  const [cards, setCards] = useState<Awaited<ReturnType<typeof posCustomerCards>> | null>(null);
  const [notFound, setNotFound] = useState("");
  const [, startPreview] = useTransition();
  const hasRewards = codes.length > 0 || !!redeemCardId;
  const scan = useRef<HTMLInputElement>(null);
  const busy = useRef(false);
  const saleKey = useRef<{ cart: string; key: string } | null>(null);
  const customerBox = useRef<HTMLDivElement>(null);
  const byId = useMemo(() => new Map(products.map((p) => [p.id, p])), [products]);
  const categories = useMemo(() => [...new Set(products.map((p) => p.category).filter(Boolean))] as string[], [products]);
  const storeKey = `pos:parked:${sessionId}`;

  // Ventas en espera: quedan en este equipo (sobreviven a recargar la página)
  const parkedRaw = useSyncExternalStore(
    (cb) => { window.addEventListener("storage", cb); window.addEventListener("pos-parked", cb); return () => { window.removeEventListener("storage", cb); window.removeEventListener("pos-parked", cb); }; },
    () => localStorage.getItem(storeKey) ?? "[]",
    () => "[]",
  );
  const parked = useMemo<Parked[]>(() => { try { return JSON.parse(parkedRaw); } catch { return []; } }, [parkedRaw]);
  const saveParked = (list: Parked[]) => { localStorage.setItem(storeKey, JSON.stringify(list)); window.dispatchEvent(new Event("pos-parked")); };

  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  const shown = products.filter((p) => (!cat || p.category === cat) && words.every((w) => `${p.name} ${p.sku} ${p.barcode ?? ""}`.toLowerCase().includes(w))).slice(0, 60);
  const priceOf = (l: Line) => l.unitPrice ?? byId.get(l.productId)!.price;

  const add = (id: string, qty = 1) => {
    setResult(null);
    setLines((ls) => {
      const i = ls.findIndex((l) => l.productId === id);
      if (i >= 0) return ls.map((l, j) => (j === i ? { ...l, quantity: r2(l.quantity + qty) } : l));
      return [...ls, { productId: id, quantity: qty, discountPct: 0 }];
    });
  };
  const set = (i: number, patch: Partial<Line>) => setLines((ls) => ls.map((l, j) => (j === i ? { ...l, ...patch } : l)).filter((l) => l.quantity > 0));

  const totals = lines.reduce((t, l) => {
    const p = byId.get(l.productId)!;
    const sub = r2(l.quantity * priceOf(l) * (1 - l.discountPct / 100));
    return { subtotal: t.subtotal + sub, total: t.total + r2(sub * (1 + p.taxRate / 100)), units: t.units + l.quantity };
  }, { subtotal: 0, total: 0, units: 0 });
  useEffect(() => {
    if (!hasRewards || !lines.length) return;
    let alive = true;
    startPreview(async () => {
      const r = await previewOrder({ customerId: customer?.id, lines, rewardCodes: codes, redeemCardId: redeemCardId || undefined });
      if (alive) setPreview(r);
    });
    return () => { alive = false; };
  }, [hasRewards, lines, codes, redeemCardId, customer]);
  const total = hasRewards && preview?.total !== undefined && !preview.error ? preview.total : r2(totals.total);
  const paid = Object.values(pays).reduce((s, v) => s + parse(v), 0);
  const missing = r2(total - paid);

  /** Lector: código de barras o SKU exacto agrega; "3*código" agrega 3. */
  const onScan = (raw: string) => {
    const m = raw.trim().match(/^(\d+(?:[.,]\d+)?)\s*\*\s*(.+)$/);
    const qty = m ? Number(m[1].replace(",", ".")) : 1;
    const c = (m ? m[2] : raw).trim().toLowerCase();
    if (!c) return;
    const p = products.find((x) => x.barcode?.toLowerCase() === c || x.sku.toLowerCase() === c);
    if (p) { add(p.id, qty); setQ(""); setNotFound(""); return; }
    if (shown.length === 1) { add(shown[0].id, qty); setQ(""); setNotFound(""); return; }
    setNotFound(raw.trim());
  };

  const reset = useCallback(() => {
    setLines([]); setPays(EMPTY_PAYS); setCard({ reference: "", cardType: "debit" }); setBuyer(null); setPaying(false); setCustomer(null); setPickerKey((k) => k + 1);
    setCodes([]); setRedeemCardId(""); setPreview(null); setCards(null); setNote(""); setShowNote(false);
  }, []);

  const park = () => {
    if (!lines.length) return;
    const label = customer?.name ?? `Venta ${new Date().toLocaleTimeString("es-CO", { hour: "2-digit", minute: "2-digit" })}`;
    saveParked([...parked, { id: crypto.randomUUID(), label, lines, customer, note }]);
    reset();
    scan.current?.focus();
  };
  const resume = (p: Parked) => {
    // La venta actual (si hay) queda en espera en lugar de la que se retoma
    const rest = parked.filter((x) => x.id !== p.id);
    if (lines.length) rest.push({ id: crypto.randomUUID(), label: customer?.name ?? `Venta ${new Date().toLocaleTimeString("es-CO", { hour: "2-digit", minute: "2-digit" })}`, lines, customer, note });
    saveParked(rest);
    setResult(null); setCodes([]); setRedeemCardId(""); setPreview(null); setCards(null); setPaying(false);
    setLines(p.lines); setCustomer(p.customer); setPickerKey((k) => k + 1); setNote(p.note); setShowNote(!!p.note);
  };

  const pay = () => {
    // El ref frena el segundo clic antes de que React pinte «Registrando…»
    if (pending || busy.current || missing > 0) return;
    busy.current = true;
    // La misma clave viaja en cada reintento del mismo carrito: el servidor registra la venta una sola vez
    const cart = JSON.stringify({ lines, customer: customer?.id, buyer, codes, redeemCardId, note });
    if (saleKey.current?.cart !== cart) saleKey.current = { cart, key: crypto.randomUUID() };
    const clientKey = saleKey.current.key;
    start(async () => {
      const payments = Object.entries(pays).map(([method, v]) => ({ method, amount: parse(v), ...(method === "card" ? { reference: card.reference, cardType: card.cardType } : {}) })).filter((p) => p.amount > 0);
      let r: CheckoutResult;
      try {
        r = await checkout(sessionId, { customerId: customer?.id, buyer: !customer && buyer ? buyer : undefined, lines, payments, rewardCodes: codes, redeemCardId: redeemCardId || undefined, note, clientKey });
      } catch {
        r = { error: "No hubo conexión y no sabemos si la venta quedó registrada. Pulsa «Confirmar pago» de nuevo: si ya quedó, no se cobrará dos veces." };
      } finally {
        busy.current = false;
      }
      setResult(r);
      if (r.ok) {
        saleKey.current = null;
        reset();
        if (rules.autoPrint && r.orderId) window.open(`/print/pos/order/${r.orderId}?auto=1`, "_blank", "width=420,height=720");
        scan.current?.focus();
      }
    });
  };
  const startPay = () => { if (!lines.length || (hasRewards && (!!preview?.error || !preview))) return; setPaying(true); setPays({ ...EMPTY_PAYS, cash: String(total) }); };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "F2") { e.preventDefault(); scan.current?.focus(); }
      else if (e.key === "F4") { e.preventDefault(); customerBox.current?.querySelector("input")?.focus(); }
      else if (e.key === "F8") { e.preventDefault(); park(); }
      else if (e.key === "F9") { e.preventDefault(); if (paying) pay(); else startPay(); }
      else if (e.key === "Escape" && paying) { e.preventDefault(); setPaying(false); }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  const cashButtons = [...new Set([Math.ceil(total / 1000) * 1000, ...rules.quickCash.filter((v) => v > total)])].filter((v) => v > 0).slice(0, 5);

  return (
    <div className="grid gap-4 lg:grid-cols-[1fr_400px]">
      <section className="min-w-0 rounded-2xl border border-[var(--ork-rule)] bg-white p-4">
        <div className="mb-3 flex flex-wrap gap-2">
          <input
            ref={scan} autoFocus value={q} onChange={(e) => { setQ(e.target.value); setNotFound(""); }}
            onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); onScan(q); } }}
            placeholder="Buscar o escanear (F2) · 3*código agrega 3"
            className="min-w-0 flex-1 rounded-lg border border-slate-300 px-3 py-2 text-sm outline-none focus:border-[var(--brand)]"
            aria-label="Buscar producto"
          />
          {categories.length > 0 && (
            <select value={cat} onChange={(e) => setCat(e.target.value)} className="rounded-lg border border-slate-300 px-3 py-2 text-sm" aria-label="Categoría">
              <option value="">Todas las categorías</option>
              {categories.map((c) => <option key={c}>{c}</option>)}
            </select>
          )}
        </div>
        {categories.length > 1 && (
          <div className="mb-3 flex gap-1.5 overflow-x-auto pb-1">
            {["", ...categories].map((c) => <button key={c || "all"} type="button" onClick={() => setCat(c)} className={`shrink-0 rounded-full border px-3 py-1 text-xs ${cat === c ? "border-[var(--ork-violet)] bg-[var(--ork-violet)]/10 font-medium text-[var(--ork-purple)]" : "border-slate-200 text-slate-600"}`}>{c || "Todo"}</button>)}
          </div>
        )}
        {notFound && <p role="alert" className="mb-3 rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-800">No hay ningún producto con el código «{notFound}».</p>}
        {shown.length === 0 ? (
          <p className="py-16 text-center text-sm text-slate-400">{products.length ? "Sin resultados" : <>No hay productos vendibles. <Link href="/products" className="underline">Créalos en Productos</Link>.</>}</p>
        ) : (
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 xl:grid-cols-4">
            {shown.map((p) => {
              const inCart = lines.find((l) => l.productId === p.id)?.quantity;
              return (
                <button key={p.id} type="button" onClick={() => add(p.id)} className={`relative flex flex-col items-start rounded-xl border p-3 text-left transition hover:border-[var(--ork-violet)] hover:bg-violet-50/40 active:scale-[.98] ${inCart ? "border-[var(--ork-violet)]/60 bg-violet-50/30" : "border-slate-200"}`}>
                  {inCart && <span className="absolute right-2 top-2 rounded-full bg-[var(--ork-purple)] px-1.5 text-[11px] font-semibold text-white">{inCart}</span>}
                  <span className="line-clamp-2 pr-5 text-sm font-medium text-slate-800">{p.name}</span>
                  <span className={`mt-0.5 text-[11px] ${p.goods && p.stock <= 0 ? "text-rose-600" : "text-slate-400"}`}>{p.sku}{p.goods ? ` · ${p.stock <= 0 ? "agotado" : `${p.stock.toLocaleString("es-CO")} und`}` : ""}</span>
                  <span className="mt-2 tabular-nums text-sm font-semibold text-[var(--ork-violet)]">{fmt(r2(p.price * (1 + p.taxRate / 100)))}</span>
                </button>
              );
            })}
          </div>
        )}
        {parked.length > 0 && (
          <div className="mt-4 border-t border-slate-100 pt-3">
            <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-slate-500">En espera</p>
            <div className="flex flex-wrap gap-2">
              {parked.map((p) => (
                <span key={p.id} className="inline-flex items-center gap-1 rounded-full border border-amber-300 bg-amber-50 pl-3 text-sm text-amber-900">
                  <button type="button" onClick={() => resume(p)} className="py-1">{p.label} · {p.lines.reduce((s, l) => s + l.quantity, 0)} art.</button>
                  <button type="button" onClick={() => saveParked(parked.filter((x) => x.id !== p.id))} aria-label={`Descartar ${p.label}`} className="px-2 py-1 text-amber-700">×</button>
                </span>
              ))}
            </div>
          </div>
        )}
      </section>

      <aside className="flex flex-col rounded-2xl border border-[var(--ork-rule)] bg-white">
        <div ref={customerBox} className="flex gap-2 border-b border-slate-100 p-4">
          <RecordPicker key={pickerKey} label="Cliente (F4)" placeholder="Consumidor final · buscar cliente (F4)" search={lookupCustomers} create={canCreateCustomer ? quickCreateCustomer : undefined}
            initial={customer} onChange={(c) => { setCustomer(c); setCards(null); setRedeemCardId(""); }} className="min-w-0 flex-1" />
        </div>
        {!customer && (
          <div className="border-b border-slate-100 px-4 py-2 text-xs">
            {!buyer ? (
              <p className="flex items-center justify-between text-slate-500"><span>Consumidor final · 222222222222</span><button type="button" onClick={() => setBuyer({ docType: "CC", doc: "", name: "", email: "" })} className="underline">Identificar comprador</button></p>
            ) : (
              <div className="grid grid-cols-2 gap-1.5">
                <select value={buyer.docType} onChange={(e) => setBuyer({ ...buyer, docType: e.target.value })} className="rounded border border-slate-300 px-1 py-1" aria-label="Tipo de documento">{DOC_TYPES.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select>
                <input value={buyer.doc} onChange={(e) => setBuyer({ ...buyer, doc: e.target.value })} placeholder="Número" inputMode="numeric" className="rounded border border-slate-300 px-2 py-1" aria-label="Número de documento" />
                <input value={buyer.name} onChange={(e) => setBuyer({ ...buyer, name: e.target.value })} placeholder="Nombre" className="col-span-2 rounded border border-slate-300 px-2 py-1" aria-label="Nombre del comprador" />
                <input value={buyer.email} onChange={(e) => setBuyer({ ...buyer, email: e.target.value })} placeholder="Correo (opcional)" type="email" className="col-span-2 rounded border border-slate-300 px-2 py-1" aria-label="Correo del comprador" />
                <button type="button" onClick={() => setBuyer(null)} className="col-span-2 text-left text-slate-500 underline">Volver a consumidor final</button>
              </div>
            )}
          </div>
        )}
        <ul className="max-h-[42vh] flex-1 divide-y divide-slate-100 overflow-y-auto">
          {lines.length === 0 && <li className="px-4 py-10 text-center text-sm text-slate-400">Toca un producto o escanea su código</li>}
          {lines.map((l, i) => {
            const p = byId.get(l.productId)!;
            const unitWithTax = r2(priceOf(l) * (1 + p.taxRate / 100));
            const lineTotal = r2(l.quantity * priceOf(l) * (1 - l.discountPct / 100) * (1 + p.taxRate / 100));
            return (
              <li key={l.productId} className="px-4 py-2.5">
                <div className="flex justify-between gap-2 text-sm"><span className="font-medium">{p.name}</span><span className="tabular-nums">{fmt(lineTotal)}</span></div>
                <div className="mt-1.5 flex flex-wrap items-center gap-2 text-xs text-slate-500">
                  <button type="button" onClick={() => set(i, { quantity: r2(l.quantity - 1) })} className="h-6 w-6 rounded-full border border-slate-300" aria-label="Menos">−</button>
                  <input type="number" min={0} step="any" value={l.quantity} onChange={(e) => set(i, { quantity: Math.max(0, Number(e.target.value)) })} className="w-14 rounded border border-slate-200 px-1 py-0.5 text-center" aria-label="Cantidad" />
                  <button type="button" onClick={() => set(i, { quantity: r2(l.quantity + 1) })} className="h-6 w-6 rounded-full border border-slate-300" aria-label="Más">+</button>
                  {rules.allowPriceChange ? (
                    <label className="flex items-center gap-1">× <input inputMode="decimal" defaultValue={unitWithTax} onBlur={(e) => { const v = parse(e.target.value); if (v >= 0 && v !== unitWithTax) set(i, { unitPrice: r2(v / (1 + p.taxRate / 100)) }); }} className="w-20 rounded border border-slate-200 px-1 py-0.5 text-right" aria-label="Precio con IVA" /></label>
                  ) : <span>× {fmt(unitWithTax)}</span>}
                  {rules.maxDiscountPct > 0 && <label className="flex items-center gap-1">Desc.
                    <input type="number" min={0} max={rules.maxDiscountPct} value={l.discountPct} onChange={(e) => set(i, { discountPct: Math.min(rules.maxDiscountPct, Math.max(0, Number(e.target.value))) })} className="w-12 rounded border border-slate-200 px-1 py-0.5 text-center" aria-label="Descuento %" />%
                  </label>}
                  <button type="button" onClick={() => set(i, { quantity: 0 })} className="ml-auto text-rose-600" aria-label={`Quitar ${p.name}`}>Quitar</button>
                </div>
              </li>
            );
          })}
        </ul>
        <div className="space-y-2 border-t border-slate-100 px-4 pt-3">
          <div className="flex gap-2">
            <input value={codeInput} onChange={(e) => setCodeInput(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter" && codeInput.trim()) { e.preventDefault(); setCodes([...new Set([...codes, codeInput.trim().toUpperCase()])]); setCodeInput(""); } }}
              placeholder="Cupón, código o tarjeta regalo" className="min-w-0 flex-1 rounded-lg border border-slate-300 px-3 py-1.5 text-sm" aria-label="Código de descuento" />
            <button type="button" disabled={!codeInput.trim()} onClick={() => { setCodes([...new Set([...codes, codeInput.trim().toUpperCase()])]); setCodeInput(""); }} className="rounded-full border border-slate-300 px-3 text-xs disabled:opacity-40">Aplicar</button>
            {customer && <button type="button" onClick={async () => setCards(await posCustomerCards(customer.id))} className="rounded-full border border-slate-300 px-3 text-xs">Puntos</button>}
          </div>
          {cards && (cards.length === 0 ? <p className="text-xs text-slate-400">El cliente no tiene puntos ni saldo.</p> : cards.map((c) => (
            <div key={c.id} className="flex items-center justify-between text-xs">
              <span>{c.program}: <b>{c.type === "gift_card" ? fmt(c.points) : `${c.points.toLocaleString("es-CO")} pts`}</b></span>
              {c.type === "loyalty"
                ? <button type="button" onClick={() => setRedeemCardId(redeemCardId === c.id ? "" : c.id)} className="rounded-full border border-slate-300 px-2 py-0.5">{redeemCardId === c.id ? "Quitar canje" : "Canjear"}</button>
                : <button type="button" onClick={() => setCodes([...new Set([...codes, c.code])])} className="rounded-full border border-slate-300 px-2 py-0.5">Usar saldo</button>}
            </div>
          )))}
          {hasRewards && (
            <ul className="space-y-1 text-xs">
              {preview?.error && <li className="rounded bg-rose-50 px-2 py-1 text-rose-700">{preview.error}</li>}
              {preview?.rewards?.map((r, i) => <li key={i} className="flex justify-between text-emerald-700"><span>🏷 {r.description}</span><span className="tabular-nums">{fmt(r.amount)}</span></li>)}
              <li><button type="button" onClick={() => { setCodes([]); setRedeemCardId(""); setPreview(null); }} className="text-slate-500 underline">Quitar descuentos</button></li>
            </ul>
          )}
          {showNote ? <textarea value={note} onChange={(e) => setNote(e.target.value)} rows={2} maxLength={300} placeholder="Nota para el tiquete (p. ej. «cambio hasta 30 días con tiquete»)" className="w-full rounded-lg border border-slate-300 px-3 py-1.5 text-sm" aria-label="Nota" />
            : <button type="button" onClick={() => setShowNote(true)} className="text-xs text-slate-500 underline">+ Nota</button>}
        </div>
        <div className="border-t border-slate-100 p-4">
          <div className="flex justify-between text-sm text-slate-500"><span>Subtotal · {totals.units.toLocaleString("es-CO")} art.</span><span className="tabular-nums">{fmt(r2(totals.subtotal))}</span></div>
          <div className="flex justify-between text-sm text-slate-500"><span>IVA</span><span className="tabular-nums">{fmt(hasRewards && preview?.tax !== undefined ? preview.tax : r2(total - totals.subtotal))}</span></div>
          <div className="mt-1 flex justify-between text-2xl font-bold"><span>Total</span><span className="tabular-nums">{fmt(total)}</span></div>

          {result?.error && <p role="alert" className="mt-3 rounded-lg bg-rose-50 px-3 py-2 text-sm text-rose-700">{result.error}</p>}
          {result?.ok && (
            <div role="status" className="mt-3 rounded-lg bg-emerald-50 px-3 py-2 text-sm text-emerald-800">
              <p>Venta <strong>{result.number}</strong> registrada.{result.points ? ` Ganó ${result.points.toLocaleString("es-CO")} puntos.` : ""}</p>
              {result.change ? <p className="text-lg">Cambio: <strong>{fmt(result.change)}</strong></p> : null}
              <p className="mt-1 flex gap-3"><a href={`/print/pos/order/${result.orderId}?auto=1`} target="_blank" rel="noreferrer" className="underline">Imprimir tiquete</a><Link href={`/pos/orders/${result.orderId}`} className="underline">Ver venta</Link></p>
              {result.warning && <p className="mt-1 text-xs text-amber-700">Inventario no descontado: {result.warning}</p>}
            </div>
          )}

          {!paying ? (
            <div className="mt-4 flex gap-2">
              <button type="button" disabled={!lines.length} onClick={park} title="Poner en espera (F8)" className="rounded-full border border-slate-300 px-4 py-3 text-sm disabled:opacity-40">En espera</button>
              <button type="button" disabled={!lines.length || (hasRewards && (!!preview?.error || !preview))} onClick={startPay} className="flex-1 rounded-full bg-[var(--brand)] py-3 text-base font-semibold text-white disabled:opacity-40">
                Cobrar {lines.length ? fmt(total) : ""} <span className="text-xs font-normal opacity-80">F9</span>
              </button>
            </div>
          ) : (
            <div className="mt-4 space-y-2">
              {METHODS.map(([k, label]) => (
                <label key={k} className="flex items-center gap-2 text-sm">
                  <span className="w-28 text-slate-600">{label}</span>
                  <input inputMode="decimal" value={pays[k]} autoFocus={k === "cash"} onFocus={(e) => e.target.select()} onChange={(e) => setPays({ ...pays, [k]: e.target.value })} onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); pay(); } }} className="flex-1 rounded-lg border border-slate-300 px-3 py-1.5 text-right tabular-nums" />
                  <button type="button" onClick={() => setPays({ ...EMPTY_PAYS, [k]: String(total) })} className="rounded-full border border-slate-300 px-2 py-1 text-xs">Todo</button>
                </label>
              ))}
              {parse(pays.card) > 0 && (
                <div className="flex gap-2 pl-[7.5rem] text-xs">
                  <select value={card.cardType} onChange={(e) => setCard({ ...card, cardType: e.target.value })} className="rounded border border-slate-300 px-1 py-1" aria-label="Tipo de tarjeta"><option value="debit">Débito</option><option value="credit">Crédito</option></select>
                  <input value={card.reference} onChange={(e) => setCard({ ...card, reference: e.target.value })} placeholder="N.º de aprobación (opcional)" maxLength={60} className="min-w-0 flex-1 rounded border border-slate-300 px-2 py-1" aria-label="Número de aprobación del datáfono" />
                </div>
              )}
              <div className="flex flex-wrap justify-end gap-1.5">
                {cashButtons.map((v) => <button key={v} type="button" onClick={() => setPays({ ...pays, cash: String(v) })} className="rounded-full bg-emerald-50 px-3 py-1 text-xs font-medium text-emerald-800 hover:bg-emerald-100">{fmt(v)}</button>)}
              </div>
              <p className={`text-right text-lg font-semibold ${missing > 0 ? "text-rose-600" : "text-emerald-700"}`}>{missing > 0 ? `Falta ${fmt(missing)}` : `Cambio ${fmt(-missing)}`}</p>
              <div className="flex gap-2">
                <button type="button" onClick={() => setPaying(false)} className="flex-1 rounded-full border border-slate-300 py-2.5 text-sm">Volver <span className="text-xs text-slate-400">Esc</span></button>
                <button type="button" disabled={pending || missing > 0} onClick={pay} className="flex-[2] rounded-full bg-emerald-600 py-2.5 text-sm font-semibold text-white disabled:opacity-40">
                  {pending ? "Registrando…" : "Confirmar pago"}
                </button>
              </div>
            </div>
          )}
        </div>
      </aside>
    </div>
  );
}
