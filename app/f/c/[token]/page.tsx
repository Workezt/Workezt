import { notFound } from "next/navigation";
import type { Metadata } from "next";
import { portalData } from "@/lib/apps/sales-extras";
import { PublicShell } from "../../public-shell";

type Props = { params: Promise<{ token: string }> };
export const metadata: Metadata = { title: "Mi cuenta", robots: { index: false } };

const money = (v: unknown) => Number(v ?? 0).toLocaleString("es-CO", { style: "currency", currency: "COP", maximumFractionDigits: 0 });
const day = (d: Date) => d.toLocaleDateString("es-CO", { day: "2-digit", month: "short", year: "numeric", timeZone: "America/Bogota" });
const QUOTE_STATUS: Record<string, string> = { sent: "Por responder", pending_approval: "En revisión", approved: "Aprobada", rejected: "Rechazada", converted: "Convertida en pedido" };
const DELIVERY: Record<string, string> = { none: "Por despachar", partial: "Despacho parcial", full: "Entregado" };

/** Portal del cliente (enlace privado): cotizaciones, pedidos, facturas con saldo y puntos de lealtad. */
export default async function CustomerPortal({ params }: Props) {
  const { token } = await params;
  const d = await portalData(token);
  if (!d) notFound();
  const b = (d.org.branding ?? {}) as { logoUrl?: string; primaryColor?: string; displayName?: string };
  const due = d.invoices.filter((i) => Number(i.balance) > 0);
  const h2 = "mb-3 mt-8 text-lg font-semibold text-slate-900";
  const row = "flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 py-2.5 text-sm";

  return (
    <PublicShell name={b.displayName ?? d.org.name} logoUrl={b.logoUrl} color={b.primaryColor}>
      <h1 className="text-2xl font-bold tracking-tight text-slate-900">Hola, {d.customer.name}</h1>
      <p className="text-sm text-slate-600">Aquí ves tus cotizaciones, pedidos y facturas con {d.org.name}.</p>

      {(due.length > 0 || d.cards.length > 0) && (
        <div className="mt-6 grid gap-3 sm:grid-cols-2">
          {due.length > 0 && <div className="rounded-2xl bg-amber-50 p-4"><p className="text-xs uppercase tracking-wide text-amber-800">Saldo pendiente</p><p className="text-2xl font-bold text-amber-900">{money(due.reduce((s, i) => s + Number(i.balance), 0))}</p><p className="text-xs text-amber-800">{due.length} factura(s)</p></div>}
          {d.cards.map((c) => (
            <div key={c.id} className="rounded-2xl bg-[var(--pf-accent)]/10 p-4">
              <p className="text-xs uppercase tracking-wide text-slate-600">{c.program.name}</p>
              <p className="text-2xl font-bold text-slate-900">{c.program.type === "gift_card" ? money(c.points) : `${Number(c.points).toLocaleString("es-CO")} puntos`}</p>
              <p className="font-mono text-xs text-slate-500">{c.code}</p>
            </div>
          ))}
        </div>
      )}

      <h2 className={h2}>Cotizaciones</h2>
      {d.quotes.length === 0 ? <p className="text-sm text-slate-400">No tienes cotizaciones.</p> : d.quotes.map((q) => (
        <a key={q.id} href={`/f/q/${q.publicToken}`} className={`${row} hover:bg-slate-50`}>
          <span><b>{q.number}</b> · {day(q.createdAt)}</span>
          <span className="text-slate-500">{q.signedAt ? "Firmada" : q.declinedAt ? "Rechazada" : QUOTE_STATUS[q.status] ?? q.status}</span>
          <span className="font-semibold">{money(q.total)} ›</span>
        </a>
      ))}

      <h2 className={h2}>Pedidos</h2>
      {d.orders.length === 0 ? <p className="text-sm text-slate-400">No tienes pedidos.</p> : d.orders.map((o) => (
        <div key={o.id} className={row}>
          <span><b>{o.number}</b> · {day(o.createdAt)}</span>
          <span className="text-slate-500">{o.status === "canceled" ? "Cancelado" : DELIVERY[o.deliveryStatus] ?? o.deliveryStatus}</span>
          <span className="font-semibold">{money(o.total)}</span>
        </div>
      ))}

      <h2 className={h2}>Facturas</h2>
      {d.invoices.length === 0 ? <p className="text-sm text-slate-400">No tienes facturas.</p> : d.invoices.map((i) => (
        <div key={i.id} className={row}>
          <span><b>{i.number}</b> · {day(i.issuedAt)}{i.type === "OUT_REFUND" ? " · nota crédito" : ""}</span>
          <span className={Number(i.balance) > 0 ? (i.dueDate < new Date() ? "font-semibold text-rose-600" : "text-amber-700") : "text-emerald-700"}>
            {Number(i.balance) > 0 ? `Saldo ${money(i.balance)} · vence ${day(i.dueDate)}` : "Pagada"}
          </span>
          <span className="font-semibold">{money(i.total)}</span>
        </div>
      ))}
    </PublicShell>
  );
}
