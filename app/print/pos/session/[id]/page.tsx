import { notFound } from "next/navigation";
import { requireModule } from "@/lib/core/context";
import { CASH_KIND, zReport } from "@/lib/apps/pos-extras";
import { canSeeSession } from "@/lib/apps/pos";
import { Hr, Row, Ticket } from "../../_ui/ticket";

export const metadata = { title: "Informe Z" };
const fmt = (v: unknown) => Math.round(Number(v ?? 0)).toLocaleString("es-CO");
const dt = (d?: Date | null) => (d ? d.toLocaleString("es-CO", { timeZone: "America/Bogota", dateStyle: "short", timeStyle: "short" }) : "—");

/** Informe Z (o X si el turno sigue abierto): cierre de caja imprimible en 80 mm. */
export default async function ZReportPrint({ params, searchParams }: PageProps<"/print/pos/session/[id]">) {
  const ctx = await requireModule("pos", "pos.read");
  const { id } = await params;
  const { auto } = await searchParams;
  const found = await ctx.db.posSession.findUnique({ where: { id }, select: { id: true, openedById: true } });
  if (!found || !canSeeSession(ctx, found)) notFound();
  const z = await zReport(ctx, id);
  const s = z.session;
  const closed = s.status === "closed";
  return (
    <Ticket auto={auto === "1"}>
      <p className="text-center text-[14px] font-bold">{ctx.org.name}</p>
      <p className="text-center font-bold">{closed ? "INFORME Z · CIERRE DE CAJA" : "INFORME X · TURNO ABIERTO"}</p>
      <p className="text-center">{s.register.name} · {s.number}</p>
      <Hr />
      <Row l="Apertura" r={dt(s.openedAt)} /><Row l="Abrió" r={z.openedBy} />
      {closed && <><Row l="Cierre" r={dt(s.closedAt)} /><Row l="Cerró" r={z.closedBy} /></>}
      <Row l="Tiquetes" r={z.first ? `${z.first} a ${z.last}` : "—"} />
      <Row l="Ventas / devoluciones" r={`${z.tickets} / ${z.refundsCount}`} />
      <Hr />
      <Row l="Ventas brutas" r={fmt(z.sales)} />
      <Row l="Devoluciones" r={`-${fmt(z.refunds)}`} />
      <Row bold l="VENTA NETA" r={fmt(z.net)} />
      <Row l="Ticket promedio" r={fmt(z.avgTicket)} />
      {z.discounts > 0 && <Row l="Descuentos de línea" r={fmt(z.discounts)} />}
      {z.rewardDiscounts !== 0 && <Row l="Cupones y puntos" r={fmt(z.rewardDiscounts)} />}
      <Hr />
      <p className="font-bold">IVA</p>
      {z.byTax.map((t) => <Row key={t.key} l={`${t.label} · base ${fmt(t.base)}`} r={fmt(t.tax)} />)}
      <Hr />
      <p className="font-bold">MEDIOS DE PAGO</p>
      {Object.entries(z.byMethod).map(([m, v]) => <Row key={m} l={z.payLabel[m] ?? m} r={fmt(v)} />)}
      <Hr />
      <p className="font-bold">EFECTIVO</p>
      <Row l="Base inicial" r={fmt(s.openingCash)} />
      <Row l="+ Ventas en efectivo (neto)" r={fmt(z.byMethod.cash)} />
      {z.moves.map((m) => <Row key={m.id} l={`${m.kind === "IN" ? "+" : "−"} ${CASH_KIND[m.kind]}: ${m.reason}`} r={fmt(m.amount)} />)}
      <Row bold l="Esperado en caja" r={fmt(z.expectedCash)} />
      {closed && <><Row l="Contado" r={fmt(s.closingCash)} /><Row bold l={z.difference! > 0 ? "SOBRANTE" : z.difference! < 0 ? "FALTANTE" : "DIFERENCIA"} r={fmt(z.difference)} /></>}
      {s.note && <p>Obs.: {s.note}</p>}
      <Hr />
      <p className="font-bold">POR CATEGORÍA</p>
      {z.byCategory.map((c) => <Row key={c.category} l={c.category} r={fmt(c.total)} />)}
      <Hr />
      <p className="font-bold">PRODUCTOS</p>
      {z.byProduct.map((p) => <Row key={p.name} l={`${p.qty.toLocaleString("es-CO")} ${p.name}`} r={fmt(p.total)} />)}
      <Hr />
      <p className="font-bold">POR CAJERO</p>
      {z.byCashier.map((c) => <Row key={c.name} l={`${c.name} (${c.count})`} r={fmt(c.total)} />)}
      <div className="mt-8 grid grid-cols-2 gap-4 text-center"><p className="border-t border-black pt-1">Cajero</p><p className="border-t border-black pt-1">Supervisor</p></div>
      <p className="mt-2 text-center text-[9px]">Impreso {dt(new Date())}</p>
    </Ticket>
  );
}
