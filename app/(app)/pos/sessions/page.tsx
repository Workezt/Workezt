import Link from "@/components/plink";
import { requireModule } from "@/lib/core/context";
import { Badge, Card, PageHeader, Table, td } from "@/components/ui";
import { dateTime, money } from "@/lib/ui/format";
import { visibleSessions } from "@/lib/apps/pos";

export const metadata = { title: "Turnos · Punto de venta" };

export default async function PosSessions() {
  const ctx = await requireModule("pos", "pos.read");
  const sessions = await ctx.db.posSession.findMany({ where: visibleSessions(ctx), include: { register: { select: { name: true } }, _count: { select: { orders: true } } }, orderBy: { openedAt: "desc" }, take: 200 });
  const totals = new Map((await ctx.db.posOrder.groupBy({ by: ["sessionId"], where: { sessionId: { in: sessions.map((s) => s.id) } }, _sum: { total: true } })).map((g) => [g.sessionId, Number(g._sum.total ?? 0)]));
  const cur = ctx.org.currency;

  return (
    <>
      <PageHeader title="Turnos de caja" subtitle="Apertura, ventas y arqueo de cada turno." crumbs={[{ label: "Punto de venta", href: "/pos" }, { label: "Turnos" }]} />
      <Card padded={false}>
        <Table head={["Turno", "Caja", "Apertura", "Cierre", "Ventas", "Neto", "Diferencia", ""]} right={[4, 5, 6]} empty={sessions.length === 0}>
          {sessions.map((s) => {
            const diff = s.status === "closed" ? Number(s.closingCash) - Number(s.expectedCash) : null;
            return (
              <tr key={s.id}>
                <td className={td}><Link href={`/pos/session/${s.id}`} className="font-medium text-[var(--ork-violet)] hover:underline">{s.number}</Link></td>
                <td className={td}>{s.register.name}</td>
                <td className={`${td} whitespace-nowrap`}>{dateTime(s.openedAt)}</td>
                <td className={`${td} whitespace-nowrap`}>{s.closedAt ? dateTime(s.closedAt) : "—"}</td>
                <td className={`${td} text-right`}>{s._count.orders}</td>
                <td className={`${td} text-right tabular-nums`}>{money(totals.get(s.id) ?? 0, cur)}</td>
                <td className={`${td} text-right tabular-nums ${diff ? "text-rose-600" : "text-emerald-700"}`}>{diff === null ? "—" : money(diff, cur)}</td>
                <td className={td}>{s.status === "open" ? <Badge tone="emerald">Abierto</Badge> : <Badge>Cerrado</Badge>}</td>
              </tr>
            );
          })}
        </Table>
      </Card>
    </>
  );
}
