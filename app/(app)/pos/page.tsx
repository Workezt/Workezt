import Link from "@/components/plink";
import { requireModule } from "@/lib/core/context";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { Badge, btn, Card, Empty, Field, input, PageHeader, Stat } from "@/components/ui";
import { money } from "@/lib/ui/format";
import { ensurePos } from "@/lib/apps/pos";
import { openShift } from "./actions";

export const metadata = { title: "Punto de venta" };

export default async function PosHome() {
  const ctx = await requireModule("pos", "pos.read");
  await ensurePos(ctx);
  const startOfDay = new Date(new Date().toLocaleDateString("en-CA", { timeZone: "America/Bogota" }) + "T05:00:00Z");
  const [registers, today] = await Promise.all([
    ctx.db.posRegister.findMany({ where: { active: true }, orderBy: { name: "asc" }, include: { sessions: { where: { status: "open" }, take: 1 } } }),
    ctx.db.posOrder.aggregate({ where: { createdAt: { gte: startOfDay } }, _sum: { total: true }, _count: true }),
  ]);
  const cur = ctx.org.currency;
  const canSell = ctx.can("pos.write");

  return (
    <>
      <PageHeader
        title="Punto de venta"
        subtitle="Abre un turno en una caja para vender. Cada venta descuenta inventario y se contabiliza sola."
        actions={ctx.can("pos.manage") ? <Link href="/pos/config" className={btn.secondary}>Configurar cajas</Link> : undefined}
      />
      <div className="mb-6 grid gap-3 sm:grid-cols-3">
        <Stat label="Vendido hoy" value={money(today._sum.total, cur)} hint={`${today._count} transacción(es)`} href="/pos/orders" />
        <Stat label="Cajas abiertas" value={registers.filter((r) => r.sessions.length).length} hint={`de ${registers.length} activas`} />
        <Stat label="Turnos" value="Ver historial" href="/pos/sessions" />
      </div>
      {registers.length === 0 ? (
        <Empty title="No hay cajas activas">Créalas en Configurar cajas.</Empty>
      ) : (
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {registers.map((r) => {
            const open = r.sessions[0];
            return (
              <Card key={r.id} title={r.name} actions={open ? <Badge tone="emerald">Abierta</Badge> : <Badge>Cerrada</Badge>}>
                {open ? (
                  <div className="space-y-3">
                    <p className="text-sm text-slate-500">Turno {open.number} desde {open.openedAt.toLocaleTimeString("es-CO", { hour: "2-digit", minute: "2-digit", timeZone: "America/Bogota" })}</p>
                    <Link href={`/pos/session/${open.id}`} className={`${btn.primary} w-full`}>{canSell ? "Continuar vendiendo" : "Ver turno"}</Link>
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
    </>
  );
}
