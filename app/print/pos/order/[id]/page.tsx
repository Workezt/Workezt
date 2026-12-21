import { notFound } from "next/navigation";
import { requireModule } from "@/lib/core/context";
import { CARD_TYPES, canSeeSession, PAY_LABEL } from "@/lib/apps/pos";
import { Hr, Row, Ticket } from "../../_ui/ticket";

export const metadata = { title: "Tiquete" };
const fmt = (v: unknown) => Math.round(Number(v ?? 0)).toLocaleString("es-CO");

/** Tiquete de venta o devolución del punto de venta (80 mm). ?auto=1 imprime al abrir. */
export default async function PosTicket({ params, searchParams }: PageProps<"/print/pos/order/[id]">) {
  const ctx = await requireModule("pos", "pos.read");
  const { id } = await params;
  const { auto } = await searchParams;
  const o = await ctx.db.posOrder.findUnique({ where: { id }, include: { lines: true, payments: true, session: { include: { register: true } } } });
  if (!o || !canSeeSession(ctx, o.session)) notFound();
  const [cashier, original, customer] = await Promise.all([
    o.createdById ? ctx.db.membership.findFirst({ where: { userId: o.createdById }, select: { user: { select: { name: true } } } }) : null,
    o.refundOfId ? ctx.db.posOrder.findUnique({ where: { id: o.refundOfId }, select: { number: true } }) : null,
    o.customerId ? ctx.db.customer.findUnique({ where: { id: o.customerId }, select: { taxId: true } }) : null,
  ]);
  const reg = o.session.register;
  const taxes = new Map<number, { base: number; tax: number }>();
  for (const l of o.lines) { const t = taxes.get(Number(l.taxRate)) ?? { base: 0, tax: 0 }; taxes.set(Number(l.taxRate), { base: t.base + Number(l.subtotal), tax: t.tax + Number(l.total) - Number(l.subtotal) }); }
  const units = o.lines.filter((l) => l.productId).reduce((s, l) => s + Number(l.quantity), 0);
  return (
    <Ticket auto={auto === "1"}>
      <p className="text-center text-[14px] font-bold">{ctx.org.name}</p>
      {reg.receiptHeader && <p className="whitespace-pre-line text-center">{reg.receiptHeader}</p>}
      <Hr />
      <p className="text-center font-bold">{original ? "DEVOLUCIÓN" : "TIQUETE DE VENTA"} {o.number}</p>
      {original && <p className="text-center">De la venta {original.number}</p>}
      <p>{o.createdAt.toLocaleString("es-CO", { timeZone: "America/Bogota", dateStyle: "short", timeStyle: "short" })} · {reg.name} · {o.session.number}</p>
      <p>Cajero: {cashier?.user.name ?? "—"}</p>
      {/* Ventas anteriores a la identificación del comprador: se usa el NIT del cliente si lo hay */}
      <p>Cliente: {o.customerName}{o.customerDoc ? ` · ${o.customerDocType ? `${o.customerDocType} ` : ""}${o.customerDoc}` : customer?.taxId ? ` · ${customer.taxId}` : !o.customerId ? " · CC 222222222222" : ""}</p>
      {o.customerEmail && <p>Correo: {o.customerEmail}</p>}
      <Hr />
      {o.lines.map((l) => (
        <div key={l.id} className="mb-1">
          <p>{l.description}</p>
          <Row l={<>{Number(l.quantity).toLocaleString("es-CO")} × {fmt(Number(l.unitPrice) * (1 + Number(l.taxRate) / 100))}{Number(l.discountPct) ? ` −${Number(l.discountPct)}%` : ""}</>} r={fmt(l.total)} />
        </div>
      ))}
      <Hr />
      <Row l={`Artículos: ${Math.abs(units).toLocaleString("es-CO")}`} r="" />
      <Row l="Subtotal" r={fmt(o.subtotal)} />
      {[...taxes.entries()].filter(([r]) => r > 0).map(([r, v]) => <Row key={r} l={`IVA ${r}% (base ${fmt(v.base)})`} r={fmt(v.tax)} />)}
      <Row bold l="TOTAL" r={`$ ${fmt(o.total)}`} />
      <Hr />
      {o.payments.map((p) => <Row key={p.id} l={<>{PAY_LABEL[p.method] ?? p.method}{p.cardType ? ` ${CARD_TYPES[p.cardType] ?? ""}` : ""}{p.reference ? ` · aprob. ${p.reference}` : ""}</>} r={fmt(p.amount)} />)}
      {o.tendered && Number(o.tendered) - Number(o.total) > 0.5 && <><Row l="Recibido" r={fmt(o.tendered)} /><Row l="Cambio" r={fmt(Number(o.tendered) - Number(o.total))} /></>}
      {o.note && <><Hr /><p>Nota: {o.note}</p></>}
      <Hr />
      <p className="whitespace-pre-line text-center">{reg.receiptFooter}</p>
      {/* TODO(DIAN): cuando exista el documento equivalente electrónico, imprimir aquí su número, CUDE y QR */}
      <p className="mt-2 text-center text-[9px]">Tiquete interno del punto de venta. No es factura electrónica.</p>
    </Ticket>
  );
}
