"use client";

import { useEffect, useMemo, useRef, useState, useTransition } from "react";
import Link from "next/link";
import { checkout, posCustomerCards, previewOrder, type CheckoutResult, type PreviewResult } from "../../actions";

export type TerminalProduct = { id: string; name: string; sku: string; barcode: string | null; price: number; taxRate: number; category: string | null; stock: number; goods: boolean };
type Line = { productId: string; quantity: number; discountPct: number };

const fmt = (v: number) => v.toLocaleString("es-CO", { style: "currency", currency: "COP", maximumFractionDigits: 0 });
const r2 = (v: number) => Math.round(v * 100) / 100;
/** "1.500" o "1.500,50" (formato colombiano) o "1500.5" → número. */
const parse = (v: string) => {
  let t = v.replace(/[$\s]/g, "");
  if (t.includes(",")) t = t.replace(/\./g, "").replace(",", ".");
  else if (t.split(".").length > 2 || /\.\d{3}$/.test(t)) t = t.replace(/\./g, "");
  return Number(t) || 0;
};

/** Terminal de venta: catálogo con búsqueda y lector de código de barras, carrito, cobro con pago combinado. */
export function Terminal({ sessionId, products, customers }: { sessionId: string; products: TerminalProduct[]; customers: { id: string; name: string }[] }) {
  const [q, setQ] = useState("");
  const [cat, setCat] = useState("");
  const [lines, setLines] = useState<Line[]>([]);
  const [customerId, setCustomerId] = useState("");
  const [paying, setPaying] = useState(false);
  const [pays, setPays] = useState<Record<string, string>>({ cash: "", card: "", transfer: "" });
  const [result, setResult] = useState<CheckoutResult | null>(null);
  const [pending, start] = useTransition();
  const [codes, setCodes] = useState<string[]>([]);
  const [codeInput, setCodeInput] = useState("");
  const [redeemCardId, setRedeemCardId] = useState("");
  const [preview, setPreview] = useState<PreviewResult | null>(null);
  const [cards, setCards] = useState<Awaited<ReturnType<typeof posCustomerCards>> | null>(null);
  const [, startPreview] = useTransition();
  const hasRewards = codes.length > 0 || !!redeemCardId;
  const scan = useRef<HTMLInputElement>(null);
  const byId = useMemo(() => new Map(products.map((p) => [p.id, p])), [products]);
  const categories = useMemo(() => [...new Set(products.map((p) => p.category).filter(Boolean))] as string[], [products]);

  const shown = products.filter((p) => (!cat || p.category === cat) && (!q || `${p.name} ${p.sku} ${p.barcode ?? ""}`.toLowerCase().includes(q.toLowerCase()))).slice(0, 60);

  const add = (id: string) => {
    setResult(null);
    setLines((ls) => {
      const i = ls.findIndex((l) => l.productId === id);
      if (i >= 0) return ls.map((l, j) => (j === i ? { ...l, quantity: l.quantity + 1 } : l));
      return [...ls, { productId: id, quantity: 1, discountPct: 0 }];
    });
  };
  const set = (i: number, patch: Partial<Line>) => setLines((ls) => ls.map((l, j) => (j === i ? { ...l, ...patch } : l)).filter((l) => l.quantity > 0));

  const totals = lines.reduce((t, l) => {
    const p = byId.get(l.productId)!;
    const sub = r2(l.quantity * p.price * (1 - l.discountPct / 100));
    const tot = r2(sub * (1 + p.taxRate / 100));
    return { subtotal: t.subtotal + sub, total: t.total + tot };
  }, { subtotal: 0, total: 0 });
  // Con recompensas, el total lo calcula el servidor (mismo cálculo del cobro)
  useEffect(() => {
    if (!hasRewards || !lines.length) return;
    let alive = true;
    startPreview(async () => {
      const r = await previewOrder({ customerId: customerId || undefined, lines, rewardCodes: codes, redeemCardId: redeemCardId || undefined });
      if (alive) setPreview(r);
    });
    return () => { alive = false; };
  }, [hasRewards, lines, codes, redeemCardId, customerId]);
  const total = hasRewards && preview?.total !== undefined && !preview.error ? preview.total : r2(totals.total);
  const paid = Object.values(pays).reduce((s, v) => s + parse(v), 0);
  const missing = r2(total - paid);

  const onScan = (code: string) => {
    const c = code.trim().toLowerCase();
    if (!c) return;
    const p = products.find((x) => x.barcode?.toLowerCase() === c || x.sku.toLowerCase() === c);
    if (p) { add(p.id); setQ(""); } else setQ(code);
  };

  const pay = () => {
    start(async () => {
      const payments = Object.entries(pays).map(([method, v]) => ({ method, amount: parse(v) })).filter((p) => p.amount > 0);
      const r = await checkout(sessionId, { customerId: customerId || undefined, lines, payments, rewardCodes: codes, redeemCardId: redeemCardId || undefined });
      setResult(r);
      if (r.ok) {
        setLines([]); setPays({ cash: "", card: "", transfer: "" }); setPaying(false); setCustomerId("");
        setCodes([]); setRedeemCardId(""); setPreview(null); setCards(null);
        scan.current?.focus();
      }
    });
  };

  return (
    <div className="grid gap-4 lg:grid-cols-[1fr_380px]">
      <section className="min-w-0 rounded-2xl border border-[var(--ork-rule)] bg-white p-4">
        <div className="mb-3 flex flex-wrap gap-2">
          <input
            ref={scan} autoFocus value={q} onChange={(e) => setQ(e.target.value)}
            onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); onScan(q); } }}
            placeholder="Buscar o escanear código de barras / SKU y Enter"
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
        {shown.length === 0 ? (
          <p className="py-16 text-center text-sm text-slate-400">{products.length ? "Sin resultados" : "No hay productos vendibles. Créalos en Productos."}</p>
        ) : (
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 xl:grid-cols-4">
            {shown.map((p) => (
              <button key={p.id} type="button" onClick={() => add(p.id)} className="flex flex-col items-start rounded-xl border border-slate-200 p-3 text-left transition hover:border-[var(--ork-violet)] hover:bg-violet-50/40 active:scale-[.98]">
                <span className="line-clamp-2 text-sm font-medium text-slate-800">{p.name}</span>
                <span className="mt-0.5 text-[11px] text-slate-400">{p.sku}{p.goods ? ` · ${p.stock.toLocaleString("es-CO")} und` : ""}</span>
                <span className="mt-2 tabular-nums text-sm font-semibold text-[var(--ork-violet)]">{fmt(r2(p.price * (1 + p.taxRate / 100)))}</span>
              </button>
            ))}
          </div>
        )}
      </section>

      <aside className="flex flex-col rounded-2xl border border-[var(--ork-rule)] bg-white">
        <div className="border-b border-slate-100 p-4">
          <select value={customerId} onChange={(e) => { setCustomerId(e.target.value); setCards(null); setRedeemCardId(""); }} className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm" aria-label="Cliente">
            <option value="">Consumidor final</option>
            {customers.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </select>
        </div>
        <ul className="max-h-[45vh] flex-1 divide-y divide-slate-100 overflow-y-auto">
          {lines.length === 0 && <li className="px-4 py-10 text-center text-sm text-slate-400">Toca un producto para agregarlo</li>}
          {lines.map((l, i) => {
            const p = byId.get(l.productId)!;
            const lineTotal = r2(l.quantity * p.price * (1 - l.discountPct / 100) * (1 + p.taxRate / 100));
            return (
              <li key={l.productId} className="px-4 py-2.5">
                <div className="flex justify-between gap-2 text-sm"><span className="font-medium">{p.name}</span><span className="tabular-nums">{fmt(lineTotal)}</span></div>
                <div className="mt-1.5 flex items-center gap-2 text-xs text-slate-500">
                  <button type="button" onClick={() => set(i, { quantity: l.quantity - 1 })} className="h-6 w-6 rounded-full border border-slate-300" aria-label="Menos">−</button>
                  <input type="number" min={0} step="any" value={l.quantity} onChange={(e) => set(i, { quantity: Math.max(0, Number(e.target.value)) })} className="w-14 rounded border border-slate-200 px-1 py-0.5 text-center" aria-label="Cantidad" />
                  <button type="button" onClick={() => set(i, { quantity: l.quantity + 1 })} className="h-6 w-6 rounded-full border border-slate-300" aria-label="Más">+</button>
                  <span className="ml-2">Desc. %</span>
                  <input type="number" min={0} max={100} value={l.discountPct} onChange={(e) => set(i, { discountPct: Math.min(100, Math.max(0, Number(e.target.value))) })} className="w-14 rounded border border-slate-200 px-1 py-0.5 text-center" aria-label="Descuento" />
                  <button type="button" onClick={() => set(i, { quantity: 0 })} className="ml-auto text-rose-600" aria-label="Quitar">Quitar</button>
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
            {customerId && <button type="button" onClick={async () => setCards(await posCustomerCards(customerId))} className="rounded-full border border-slate-300 px-3 text-xs">Puntos</button>}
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
        </div>
        <div className="border-t border-slate-100 p-4">
          <div className="flex justify-between text-sm text-slate-500"><span>Subtotal</span><span className="tabular-nums">{fmt(r2(totals.subtotal))}</span></div>
          <div className="flex justify-between text-sm text-slate-500"><span>IVA</span><span className="tabular-nums">{fmt(hasRewards && preview?.tax !== undefined ? preview.tax : r2(total - totals.subtotal))}</span></div>
          <div className="mt-1 flex justify-between text-xl font-bold"><span>Total</span><span className="tabular-nums">{fmt(total)}</span></div>

          {result?.error && <p role="alert" className="mt-3 rounded-lg bg-rose-50 px-3 py-2 text-sm text-rose-700">{result.error}</p>}
          {result?.ok && (
            <div role="status" className="mt-3 rounded-lg bg-emerald-50 px-3 py-2 text-sm text-emerald-800">
              Venta <strong>{result.number}</strong> registrada.{result.points ? ` El cliente ganó ${result.points.toLocaleString("es-CO")} puntos.` : ""}{result.change ? <> Cambio: <strong>{fmt(result.change)}</strong>.</> : null}{" "}
              <Link href={`/pos/orders/${result.orderId}`} className="underline">Ver recibo</Link>
              {result.warning && <p className="mt-1 text-xs text-amber-700">Inventario no descontado: {result.warning}</p>}
            </div>
          )}

          {!paying ? (
            <button type="button" disabled={!lines.length || (hasRewards && (!!preview?.error || !preview))} onClick={() => { setPaying(true); setPays({ cash: String(total), card: "", transfer: "" }); }} className="mt-4 w-full rounded-full bg-[var(--brand)] py-3 text-base font-semibold text-white disabled:opacity-40">
              Cobrar
            </button>
          ) : (
            <div className="mt-4 space-y-2">
              {([["cash", "Efectivo"], ["card", "Tarjeta"], ["transfer", "Transferencia"]] as const).map(([k, label]) => (
                <label key={k} className="flex items-center gap-2 text-sm">
                  <span className="w-28 text-slate-600">{label}</span>
                  <input inputMode="decimal" value={pays[k]} onChange={(e) => setPays({ ...pays, [k]: e.target.value })} className="flex-1 rounded-lg border border-slate-300 px-3 py-1.5 text-right tabular-nums" />
                  <button type="button" onClick={() => setPays({ cash: "", card: "", transfer: "", [k]: String(total) })} className="rounded-full border border-slate-300 px-2 py-1 text-xs">Todo</button>
                </label>
              ))}
              <p className={`text-right text-sm ${missing > 0 ? "text-rose-600" : "text-emerald-700"}`}>{missing > 0 ? `Falta ${fmt(missing)}` : `Cambio ${fmt(-missing)}`}</p>
              <div className="flex gap-2">
                <button type="button" onClick={() => setPaying(false)} className="flex-1 rounded-full border border-slate-300 py-2.5 text-sm">Volver</button>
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
