import Link from "@/components/plink";
import { requireModule } from "@/lib/core/context";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { Badge, btn, Card, Empty, Field, input, PageHeader, Stat } from "@/components/ui";
import { Bars } from "@/components/bars";
import { dateTime, money } from "@/lib/ui/format";
import { canSeeSession, ensurePos, isCashier, sessionSummary, visibleSessions } from "@/lib/apps/pos";
import { posReport } from "@/lib/apps/pos-extras";
import { openShift } from "./actions";

export const metadata = { title: "Punto de venta" };
const TZ = "America/Bogota";

export default async function PosHome() {
  const ctx = await requireModule("pos", "pos.read");
  await ensurePos(ctx);
  const ymd = new Date().toLocaleDateString("en-CA", { timeZone: TZ });
  const startOfDay = new Date(`${ymd}T05:00:00Z`);
  const [registers, today, recent, lastClosed] = await Promise.all([
    ctx.db.posRegister.findMany({ where: { active: true }, orderBy: { name: "asc" }, include: { sessions: { where: { status: "open" }, take: 1 } } }),
    posReport(ctx, { from: startOfDay, to: new Date(startOfDay.getTime() + 86_400_000), openedById: isCashier(ctx) ? ctx.actorId : undefined }),
    ctx.db.posOrder.findMany({ where: { session: visibleSessions(ctx) }, orderBy: { createdAt: "desc" }, take: 8, select: { id: true, number: true, customerName: true, total: true, createdAt: true, status: true } }),
    ctx.db.posSession.findMany({ where: { status: "closed", ...visibleSessions(ctx) }, orderBy: { closedAt: "desc" }, take: 1, include: { register: { select: { name: true } } } }),
  ]);
  const openSums = new Map(await Promise.all(registers.filter((r) => r.sessions[0] && canSeeSession(ctx, r.sessions[0])).map(async (r) => [r.id, await sessionSummary(ctx, r.sessions[0].id)] as const)));
  const userIds = registers.map((r) => r.sessions[0]?.openedById).filter(Boolean) as string[];
  const names = new Map((await ctx.db.membership.findMany({ where: { userId: { in: userIds } }, select: { userId: true, user: { select: { name: true } } } })).map((m) => [m.userId, m.user.name]));
  const cur = (v: unknown) => money(v as number, ctx.org.currency);
  const canSell = ctx.can("pos.write");
  const hours = today.byHour.filter((h) => h.count > 0);
  const last = lastClosed[0];

  return (
    <>
      <PageHeader
        title="Punto de venta"
        subtitle="Abre un turno en una caja para vender. Cada venta descuenta inventario y se contabiliza sola."
        actions={<div className="flex gap-2"><Link href="/pos/reports" className={btn.secondary}>Reportes</Link>{ctx.can("pos.manage") && <Link href="/pos/config" className={btn.secondary}>Configurar cajas</Link>}</div>}
      />
      <div className="mb-6 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <Stat label="Vendido hoy" value={cur(today.net)} hint={`${today.tickets} tiquete(s)${today.refunds ? ` · ${cur(today.refunds)} devuelto` : ""}`} href="/pos/reports?periodo=hoy" />
        <Stat label="Ticket promedio hoy" value={today.tickets ? cur(today.avgTicket) : "—"} hint={today.units ? `${today.units.toLocaleString("es-CO")} unidades` : undefined} />
        <Stat label="Cajas abiertas" value={registers.filter((r) => r.sessions.length).length} hint={`de ${registers.length} activas`} />
        <Stat label="Último cierre" value={last ? cur(Number(last.closingCash) - Number(last.expectedCash)) : "—"} hint={last ? `${last.register.name} · ${last.number} · ${Number(last.closingCash) - Number(last.expectedCash) === 0 ? "cuadró" : "diferencia"}` : "Aún no hay turnos cerrados"} href={last ? `/pos/session/${last.id}` : "/pos/sessions"} />
      </div>
      {registers.length === 0 ? (
        <Empty title="No hay cajas activas">Créalas en Configurar cajas.</Empty>
      ) : (
        <div className="mb-6 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {registers.map((r) => {
            const open = r.sessions[0];
            const sum = openSums.get(r.id);
            return (
              <Card key={r.id} title={r.name} actions={open ? <Badge tone="emerald">Abierta</Badge> : <Badge>Cerrada</Badge>}>
                {open ? (
                  <div className="space-y-3">
                    <p className="text-sm text-slate-500">Turno {open.number} · {names.get(open.openedById ?? "") ?? "—"} desde {open.openedAt.toLocaleTimeString("es-CO", { hour: "2-digit", minute: "2-digit", timeZone: TZ })}</p>
                    {sum && <dl className="grid grid-cols-2 gap-2 text-sm"><div><dt className="text-xs text-slate-500">Vendido</dt><dd className="font-semibold tabular-nums">{cur(sum.net)}</dd></div><div><dt className="text-xs text-slate-500">Efectivo en caja</dt><dd className="font-semibold tabular-nums">{cur(sum.expectedCash)}</dd></div></dl>}
                    {canSeeSession(ctx, open)
                      ? <Link href={`/pos/session/${open.id}`} className={`${btn.primary} w-full`}>{canSell ? "Continuar vendiendo" : "Ver turno"}</Link>
                      : <p className="text-sm text-slate-500">Otra persona tiene esta caja. Abre tu turno en una caja libre.</p>}
                  </div>
                ) : canSell ? (
                  <ActionForm action={openShift} className="space-y-3">
                    <input type="hidden" name="registerId" value={r.id} />
                    <Field label="Base en efectivo" hint="Dinero con el que abre la caja"><input name="openingCash" inputMode="decimal" defaultValue="0" className={input} /></Field>
                    <SubmitButton className={`${btn.primary} w-full`} pendingText="Abriendo…">Abrir turno</SubmitButton>
                  </ActionForm>
                ) : <p className="text-sm text-slate-400">Sin turno abierto.</p>}
              </Card>
            );
          })}
        </div>
      )}
      {recent.length === 0 && (
        <Card title="Cómo empezar a vender">
          <ol className="grid gap-4 text-sm text-stone-700 sm:grid-cols-2 lg:grid-cols-4">
            {[
              ["1. Configura el tiquete", <>Pon NIT, dirección y políticas de cambio en <Link href="/pos/config" className="underline">Configurar cajas</Link>; define el tope de descuento y si se imprime solo.</>],
              ["2. Abre el turno", "Escribe la base en efectivo con la que arranca la caja y pulsa «Abrir turno»."],
              ["3. Vende", "Toca productos o usa el lector de código de barras. F9 cobra, F8 deja la venta en espera, F4 busca o crea el cliente."],
              ["4. Cierra con informe Z", "Registra retiros y gastos durante el día; al final cuenta el efectivo y el sistema calcula sobrante o faltante."],
            ].map(([t, d]) => <li key={String(t)} className="rounded-xl bg-stone-50 p-3"><p className="mb-1 font-semibold text-stone-900">{t}</p><p>{d}</p></li>)}
          </ol>
        </Card>
      )}
      {(today.tickets > 0 || recent.length > 0) && (
        <div className="grid gap-6 lg:grid-cols-3">
          <Card title="Hoy por hora">{hours.length ? <Bars rows={hours.map((h) => ({ label: h.label, value: Math.max(0, h.total), hint: `${h.count}` }))} format={(v) => cur(v)} /> : <p className="text-sm text-slate-500">Aún no hay ventas hoy.</p>}</Card>
          <Card title="Lo más vendido hoy">{today.byProduct.length ? <Bars rows={today.byProduct.slice(0, 8).map((p) => ({ label: p.name, value: p.qty, hint: cur(p.total) }))} format={(v) => v.toLocaleString("es-CO")} /> : <p className="text-sm text-slate-500">—</p>}</Card>
          <Card title="Últimas ventas" actions={<Link href="/pos/orders" className="text-sm underline">Todas</Link>}>
            <ul className="divide-y divide-stone-100 text-sm">
              {recent.map((o) => (
                <li key={o.id} className="flex justify-between gap-2 py-1.5">
                  <span className="min-w-0 truncate"><Link href={`/pos/orders/${o.id}`} className="font-medium hover:underline">{o.number}</Link> <span className="text-stone-500">{o.customerName} · {dateTime(o.createdAt)}</span></span>
                  <span className={`shrink-0 tabular-nums ${Number(o.total) < 0 ? "text-rose-600" : ""}`}>{cur(o.total)}</span>
                </li>
              ))}
            </ul>
          </Card>
        </div>
      )}
    </>
  );
}
