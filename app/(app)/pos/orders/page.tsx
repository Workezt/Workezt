import Link from "@/components/plink";
import { requireModule } from "@/lib/core/context";
import { ControlPanel } from "@/components/list/control-panel";
import { Badge, Card, Table, td } from "@/components/ui";
import { dateTime, money } from "@/lib/ui/format";
import { customCondition, dateWhere, parseList, ruleGroupsWhere, type ListField, type Rule } from "@/lib/ui/list-query";
import { applyDefaultFavorite, listFavorites } from "@/lib/ui/favorites";
import { PAY_LABEL, PAY_METHODS, visibleSessions } from "@/lib/apps/pos";
import type { Prisma } from "@/lib/generated/prisma/client";

export const metadata = { title: "Ventas · Punto de venta" };
const PAGE = 100;

export default async function PosOrders({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const ctx = await requireModule("pos", "pos.read");
  const sp = await searchParams;
  const [favorites, registers, session] = await Promise.all([
    listFavorites(ctx, "pos_order"),
    ctx.db.posRegister.findMany({ orderBy: { name: "asc" }, select: { id: true, name: true } }),
    typeof sp.session === "string" ? ctx.db.posSession.findFirst({ where: { id: sp.session, ...visibleSessions(ctx) }, select: { number: true } }) : null,
  ]);
  applyDefaultFavorite(favorites, Object.keys(sp).length === 0, "/pos/orders");
  const L = parseList(sp, "text");
  const fields: ListField[] = [
    { key: "number", label: "Número", kind: "text" },
    { key: "customerName", label: "Cliente", kind: "text", groupable: true },
    { key: "register", label: "Caja", kind: "select", options: registers.map((r) => ({ value: r.id, label: r.name })), groupable: true },
    { key: "method", label: "Medio de pago", kind: "select", options: PAY_METHODS.map((m) => ({ value: m.id, label: m.label })), groupable: true },
    { key: "status", label: "Estado", kind: "select", options: [{ value: "paid", label: "Pagada" }, { value: "partial", label: "Devuelta en parte" }, { value: "refunded", label: "Devuelta" }], groupable: true },
    { key: "total", label: "Total", kind: "number" },
    { key: "createdAt", label: "Fecha", kind: "date" },
  ];
  // El cajero solo ve las ventas de sus turnos
  const and: Prisma.PosOrderWhereInput[] = [{ session: visibleSessions(ctx) }];
  if (typeof sp.session === "string") and.push({ sessionId: sp.session });
  if (L.filters.includes("refunds")) and.push({ total: { lt: 0 } });
  if (L.filters.includes("refunded")) and.push({ status: { in: ["refunded", "partial"] } });
  if (L.filters.includes("customer")) and.push({ customerId: { not: null } });
  const ci = (v: string) => ({ contains: v, mode: "insensitive" as const });
  for (const v of L.search.get("text") ?? []) and.push({ OR: [{ number: ci(v) }, { customerName: ci(v) }] });
  and.push(...(dateWhere(L.dates, (f) => (f === "createdAt" ? f : null)) as Prisma.PosOrderWhereInput[]));
  const ruleWhere = (r: Rule): Prisma.PosOrderWhereInput | undefined => {
    const fd = fields.find((x) => x.key === r.field);
    const cond = fd ? customCondition(fd.kind, r.op, r.value) : undefined;
    if (cond === undefined) return undefined;
    if (r.field === "register") return { session: { registerId: cond as Prisma.StringFilter } };
    if (r.field === "method") return r.op === "unset" ? { payments: { none: {} } } : { payments: { some: { method: cond as Prisma.StringFilter } } };
    return { [r.field]: cond } as Prisma.PosOrderWhereInput;
  };
  for (const r of L.custom) { const w = ruleWhere(r); if (w) and.push(w); }
  and.push(...ruleGroupsWhere(L.customGroups, ruleWhere));
  const where: Prisma.PosOrderWhereInput = { AND: and };
  const [orders, count, sum] = await Promise.all([
    ctx.db.posOrder.findMany({ where, include: { payments: true, session: { select: { number: true, register: { select: { id: true, name: true } } } } }, orderBy: { createdAt: "desc" }, take: L.groups.length ? 3000 : PAGE, skip: L.groups.length ? 0 : (L.page - 1) * PAGE }),
    ctx.db.posOrder.count({ where }),
    ctx.db.posOrder.aggregate({ where, _sum: { total: true } }),
  ]);
  const cur = ctx.org.currency;
  const label = (g: string, o: (typeof orders)[number]) =>
    g === "register" ? o.session.register.name : g === "method" ? o.payments.map((p) => PAY_LABEL[p.method] ?? p.method).join(" + ") || "—"
      : g === "status" ? (o.status === "refunded" ? "Devuelta" : o.status === "partial" ? "Devuelta en parte" : o.refundOfId ? "Devolución" : "Pagada") : g === "customerName" ? o.customerName : "—";
  const groups = new Map<string, typeof orders>();
  if (L.groups.length) for (const o of orders) { const k = L.groups.map((g) => label(g, o)).join("  ›  "); groups.set(k, [...(groups.get(k) ?? []), o]); }
  const sections = L.groups.length ? [...groups.entries()] : [["", orders] as const];

  return (
    <>
      <ControlPanel
        title={session ? `Ventas del turno ${session.number}` : "Ventas del punto de venta"} entityType="pos_order" favorites={favorites} fields={fields}
        searchFields={[{ key: "text", label: "Número o cliente" }]} dateFields={[{ key: "createdAt", label: "Fecha" }]}
        filters={[{ group: "tipo", options: [{ key: "customer", label: "Con cliente identificado" }, { key: "refunds", label: "Devoluciones" }, { key: "refunded", label: "Ventas devueltas" }] }]}
        groupBys={[{ key: "register", label: "Caja" }, { key: "method", label: "Medio de pago" }, { key: "status", label: "Estado" }, { key: "customerName", label: "Cliente" }]}
        views={[{ key: "list", label: "Lista", icon: "list" }]}
        pager={L.groups.length ? undefined : { from: count ? (L.page - 1) * PAGE + 1 : 0, to: Math.min(L.page * PAGE, count), total: count }}
      />
      <p className="mb-3 text-sm text-slate-500">Total de la selección: <b className="text-[var(--ork-ink)]">{money(sum._sum.total, cur)}</b></p>
      <div className="space-y-4">
        {sections.map(([title, rows]) => (
          <Card key={title || "all"} title={title ? `${title} · ${rows.length} · ${money(rows.reduce((s, o) => s + Number(o.total), 0), cur)}` : undefined} padded={false}>
            <Table head={["Número", "Fecha", "Caja / turno", "Cliente", "Pago", "Total", ""]} right={[5]} empty={rows.length === 0}>
              {rows.map((o) => (
                <tr key={o.id}>
                  <td className={td}><Link href={`/pos/orders/${o.id}`} className="font-medium text-[var(--ork-violet)] hover:underline">{o.number}</Link></td>
                  <td className={`${td} whitespace-nowrap`}>{dateTime(o.createdAt)}</td>
                  <td className={`${td} text-xs text-slate-500`}>{o.session.register.name} · {o.session.number}</td>
                  <td className={td}>{o.customerName}</td>
                  <td className={`${td} text-xs`}>{o.payments.map((p) => PAY_LABEL[p.method] ?? p.method).join(" + ")}</td>
                  <td className={`${td} text-right tabular-nums ${Number(o.total) < 0 ? "text-rose-600" : ""}`}>{money(o.total, cur)}</td>
                  <td className={td}>{o.status === "refunded" ? <Badge tone="rose">Devuelta</Badge> : o.status === "partial" ? <Badge tone="amber">Devuelta en parte</Badge> : o.refundOfId ? <Badge tone="amber">Devolución</Badge> : null}</td>
                </tr>
              ))}
            </Table>
          </Card>
        ))}
      </div>
    </>
  );
}
