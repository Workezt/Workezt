import Link from "@/components/plink";
import { requireModule } from "@/lib/core/context";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { Badge, btn, Card, Field, input, PageHeader, Table, td } from "@/components/ui";
import { PROGRAM_TYPES } from "@/lib/apps/loyalty";
import { createProgram } from "../config-actions";

export const metadata = { title: "Descuentos y programas de lealtad" };

export default async function Loyalty() {
  const ctx = await requireModule("sales", "sales.quotes.read");
  const [programs, cards] = await Promise.all([
    ctx.db.loyaltyProgram.findMany({ orderBy: { createdAt: "desc" } }),
    ctx.db.loyaltyCard.groupBy({ by: ["programId"], _count: true, _sum: { points: true } }),
  ]);
  const stat = new Map(cards.map((c) => [c.programId, { count: c._count, points: Number(c._sum.points ?? 0) }]));

  return (
    <>
      <PageHeader title="Descuentos y programas de lealtad" subtitle="Puntos por compra, cupones, códigos promocionales y tarjetas de regalo. Se aplican en cotizaciones (botones Código de cupón y Recompensa) y en el punto de venta." crumbs={[{ label: "Ventas", href: "/sales/quotes" }, { label: "Lealtad y promociones" }]} />
      <div className="grid gap-6 lg:grid-cols-3">
        <Card title={`${programs.length} programa(s)`} padded={false} className="lg:col-span-2">
          <Table head={["Programa", "Tipo", "Tarjetas / códigos", "Saldo vigente", "Estado"]} right={[2, 3]} empty={programs.length === 0}>
            {programs.map((p) => {
              const st = stat.get(p.id) ?? { count: 0, points: 0 };
              return (
                <tr key={p.id}>
                  <td className={td}><Link href={`/sales/loyalty/${p.id}`} className="font-medium text-[var(--ork-violet)] hover:underline">{p.name}</Link>{p.code && <p className="font-mono text-xs text-slate-500">{p.code}</p>}</td>
                  <td className={`${td} text-xs`}>{PROGRAM_TYPES[p.type]?.label}</td>
                  <td className={`${td} text-right tabular-nums`}>{st.count.toLocaleString("es-CO")}</td>
                  <td className={`${td} text-right tabular-nums`}>{p.type === "gift_card" ? `$${st.points.toLocaleString("es-CO")}` : p.type === "loyalty" ? `${st.points.toLocaleString("es-CO")} pts` : p.type === "coupons" ? `${st.points.toLocaleString("es-CO")} sin usar` : "—"}</td>
                  <td className={td}>{p.active ? <Badge tone="emerald">Activo</Badge> : <Badge>Inactivo</Badge>}</td>
                </tr>
              );
            })}
          </Table>
        </Card>
        {ctx.can("sales.quotes.write") && (
          <Card title="Nuevo programa">
            <ActionForm action={createProgram} className="space-y-3">
              <Field label="Nombre *"><input name="name" required className={input} placeholder="Ej. Acumulación de puntos K" /></Field>
              <Field label="Tipo *">
                <select name="type" required className={input}>{Object.entries(PROGRAM_TYPES).map(([k, v]) => <option key={k} value={k}>{v.label}</option>)}</select>
              </Field>
              <ul className="space-y-1 text-xs text-slate-500">{Object.values(PROGRAM_TYPES).map((v) => <li key={v.label}><b>{v.label}:</b> {v.hint}</li>)}</ul>
              <p className="text-xs text-slate-500">Para cupones y códigos promocionales escribe aquí el descuento; lo demás se configura después de crear.</p>
              <div className="grid grid-cols-2 gap-3">
                <Field label="Descuento"><select name="discountMode" className={input}><option value="pct">%</option><option value="fixed">Valor fijo</option></select></Field>
                <Field label="Valor"><input name="discount" inputMode="decimal" className={input} /></Field>
              </div>
              <Field label="Código (solo código promocional)"><input name="code" className={`${input} uppercase`} placeholder="BIENVENIDO10" /></Field>
              <SubmitButton className={btn.primary}>Crear</SubmitButton>
            </ActionForm>
          </Card>
        )}
      </div>
    </>
  );
}
