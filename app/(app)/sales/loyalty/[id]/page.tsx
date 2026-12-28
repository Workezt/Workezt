import { notFound } from "next/navigation";
import Link from "@/components/plink";
import { requireModule } from "@/lib/core/context";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { Badge, btn, Card, Field, input, PageHeader, Table, td } from "@/components/ui";
import { date } from "@/lib/ui/format";
import { customerScope } from "@/lib/apps/crm";
import { PROGRAM_TYPES } from "@/lib/apps/loyalty";
import { adjustPoints, importProgramCards, makeCards, updateProgram } from "../../config-actions";

const ymd = (d: Date | null) => (d ? d.toISOString().slice(0, 10) : "");

export default async function ProgramDetail({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ q?: string }> }) {
  const ctx = await requireModule("sales", "sales.quotes.read");
  const { id } = await params;
  const { q = "" } = await searchParams;
  const p = await ctx.db.loyaltyProgram.findUnique({ where: { id } });
  if (!p) notFound();
  const [cards, count, customers] = await Promise.all([
    ctx.db.loyaltyCard.findMany({
      where: { programId: id, ...(q ? { OR: [{ code: { contains: q.toUpperCase() } }, { customerId: { in: (await ctx.db.customer.findMany({ where: { AND: [customerScope(ctx), { OR: [{ name: { contains: q, mode: "insensitive" } }, { taxId: { contains: q } }] }] }, select: { id: true }, take: 200 })).map((c) => c.id) } }] } : {}) },
      orderBy: { points: "desc" }, take: 200, include: { moves: { orderBy: { createdAt: "desc" }, take: 3 } },
    }),
    ctx.db.loyaltyCard.count({ where: { programId: id } }),
    ctx.db.customer.findMany({ where: customerScope(ctx), orderBy: { name: "asc" }, take: 3000, select: { id: true, name: true } }),
  ]);
  const cname = new Map(customers.map((c) => [c.id, c.name]));
  const canWrite = ctx.can("sales.quotes.write");
  const unit = p.type === "gift_card" ? "Saldo" : p.type === "coupons" ? "Disponible" : "Puntos";
  const pct = p.discountPct !== null;

  return (
    <>
      <PageHeader title={p.name} subtitle={PROGRAM_TYPES[p.type]?.hint} crumbs={[{ label: "Lealtad y promociones", href: "/sales/loyalty" }, { label: p.name }]}
        actions={<>{p.active ? <Badge tone="emerald">Activo</Badge> : <Badge>Inactivo</Badge>}<Badge tone="violet">{PROGRAM_TYPES[p.type]?.label}</Badge></>} />
      <div className="grid gap-6 lg:grid-cols-3">
        <div className="space-y-6 lg:col-span-2">
          {p.type !== "promo_code" && (
            <Card title={`${count.toLocaleString("es-CO")} tarjeta(s)`} padded={false}>
              <form method="get" className="flex gap-2 border-b border-slate-100 px-4 py-3">
                <input name="q" defaultValue={q} placeholder="Código, cliente o NIT" className={`${input} max-w-64`} />
                <button className={btn.secondary}>Buscar</button>
              </form>
              <Table head={["Código", "Cliente", unit, "Vence", "Últimos movimientos", canWrite ? "Ajustar" : ""]} right={[2]} empty={cards.length === 0}>
                {cards.map((c) => (
                  <tr key={c.id}>
                    <td className={`${td} font-mono text-xs`}>{c.code}</td>
                    <td className={td}>{c.customerId && ctx.restricted("scope:own:sales") && !cname.has(c.customerId) ? <span className="text-slate-500">Cliente de otro vendedor</span> : c.customerId ? <Link href={`/crm/customers/${c.customerId}`} className="hover:underline">{cname.get(c.customerId) ?? "—"}</Link> : "—"}</td>
                    <td className={`${td} text-right font-semibold tabular-nums`}>{p.type === "coupons" ? (Number(c.points) >= 1 ? "Sí" : "Usado") : Number(c.points).toLocaleString("es-CO")}</td>
                    <td className={`${td} text-xs`}>{c.expiresAt ? date(c.expiresAt) : "—"}</td>
                    <td className={`${td} text-xs text-slate-500`}>{c.moves.map((m) => <p key={m.id}>{Number(m.delta) > 0 ? "+" : ""}{Number(m.delta).toLocaleString("es-CO")} · {m.reason}</p>)}</td>
                    <td className={td}>{canWrite && p.type !== "coupons" && (
                      <ActionForm action={adjustPoints} className="flex gap-1">
                        <input type="hidden" name="cardId" value={c.id} />
                        <input name="delta" placeholder="+/−" className="w-16 rounded border border-slate-300 px-1 py-0.5 text-xs" aria-label="Ajuste" />
                        <input name="reason" placeholder="Motivo" className="w-24 rounded border border-slate-300 px-1 py-0.5 text-xs" aria-label="Motivo" />
                        <SubmitButton className={btn.small} pendingText="…">OK</SubmitButton>
                      </ActionForm>
                    )}</td>
                  </tr>
                ))}
              </Table>
              {p.type === "loyalty" && <p className="px-4 py-3 text-xs text-slate-500">Las tarjetas de puntos se crean solas la primera vez que el cliente compra.</p>}
            </Card>
          )}
          {canWrite && (p.type === "coupons" || p.type === "gift_card") && (
            <Card title={p.type === "coupons" ? "Generar cupones" : "Crear tarjetas de regalo"}>
              <ActionForm action={makeCards} className="grid gap-3 sm:grid-cols-4">
                <input type="hidden" name="programId" value={p.id} />
                <Field label="Cantidad"><input type="number" name="count" min={1} max={500} defaultValue={1} className={input} /></Field>
                {p.type === "gift_card" && <Field label="Saldo de cada una *"><input name="amount" required inputMode="decimal" className={input} /></Field>}
                <Field label="Para el cliente"><select name="customerId" className={input}><option value="">Cualquiera</option>{customers.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></Field>
                <Field label="Vence"><input type="date" name="expiresAt" className={input} /></Field>
                <div className="sm:col-span-4"><SubmitButton className={btn.primary}>Generar</SubmitButton></div>
              </ActionForm>
            </Card>
          )}
          {canWrite && p.type !== "promo_code" && (
            <Card title="Importar tarjetas (desde Odoo u otro sistema)">
              <ActionForm action={importProgramCards} className="space-y-3">
                <input type="hidden" name="programId" value={p.id} />
                <Field label="Pega las filas: código; cliente (NIT, correo o nombre); puntos o saldo" hint="Desde Excel o CSV. Si el código ya existe, se actualiza su saldo. En Odoo: Ventas → Productos → Descuentos y programas de lealtad → el programa → Tarjetas → Exportar.">
                  <textarea name="text" rows={6} required className={`${input} font-mono text-xs`} placeholder={"044a-1b2c-3d4e;900123456;1250\n044a-5f6g-7h8i;cliente@correo.com;300"} />
                </Field>
                <SubmitButton className={btn.secondary} pendingText="Importando…">Importar</SubmitButton>
              </ActionForm>
            </Card>
          )}
        </div>

        {canWrite && (
          <Card title="Configuración">
            <ActionForm action={updateProgram} className="space-y-3">
              <input type="hidden" name="id" value={p.id} /><input type="hidden" name="type" value={p.type} />
              <Field label="Nombre"><input name="name" required defaultValue={p.name} className={input} /></Field>
              {p.type === "loyalty" && (
                <>
                  <div className="grid grid-cols-2 gap-3">
                    <Field label="Puntos ganados"><input name="earnPoints" type="number" step="any" min={0} defaultValue={Number(p.earnPoints)} className={input} /></Field>
                    <Field label="por cada ($)"><input name="earnPerAmount" inputMode="decimal" defaultValue={Number(p.earnPerAmount)} className={input} /></Field>
                  </div>
                  <div className="grid grid-cols-2 gap-3">
                    <Field label="Valor de 1 punto ($)"><input name="pointValue" inputMode="decimal" defaultValue={Number(p.pointValue)} className={input} /></Field>
                    <Field label="Mínimo para canjear"><input name="minRedeem" type="number" min={0} defaultValue={Number(p.minRedeem)} className={input} /></Field>
                  </div>
                  <p className="text-xs text-slate-500">Ej.: 1 punto por cada $1.000 y cada punto vale $10 → el cliente recupera el 1 % en puntos.</p>
                </>
              )}
              {(p.type === "coupons" || p.type === "promo_code") && (
                <div className="grid grid-cols-2 gap-3">
                  <Field label="Descuento"><select name="discountMode" defaultValue={pct ? "pct" : "fixed"} className={input}><option value="pct">%</option><option value="fixed">Valor fijo</option></select></Field>
                  <Field label="Valor"><input name="discount" inputMode="decimal" defaultValue={pct ? Number(p.discountPct) : Number(p.discountFixed ?? 0)} className={input} /></Field>
                </div>
              )}
              {p.type === "promo_code" && <Field label="Código"><input name="code" required defaultValue={p.code ?? ""} className={`${input} uppercase`} /></Field>}
              {p.type !== "gift_card" && <Field label="Compra mínima (subtotal)"><input name="minAmount" inputMode="decimal" defaultValue={Number(p.minAmount) || ""} className={input} /></Field>}
              <div className="grid grid-cols-2 gap-3">
                <Field label="Desde"><input type="date" name="validFrom" defaultValue={ymd(p.validFrom)} className={input} /></Field>
                <Field label="Hasta"><input type="date" name="validUntil" defaultValue={ymd(p.validUntil)} className={input} /></Field>
              </div>
              <label className="flex items-center gap-2 text-sm"><input type="checkbox" name="active" defaultChecked={p.active} /> Activo</label>
              <label className="flex items-center gap-2 text-sm"><input type="checkbox" name="pos" defaultChecked={p.pos} /> También en el punto de venta</label>
              <SubmitButton className={btn.primary}>Guardar</SubmitButton>
            </ActionForm>
          </Card>
        )}
      </div>
    </>
  );
}
