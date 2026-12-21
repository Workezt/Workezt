import Link from "@/components/plink";
import { requireModule } from "@/lib/core/context";
import { btn, Card, input, PageHeader } from "@/components/ui";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { salesSettings } from "@/lib/apps/sales-controls";
import { saveSalesControls } from "../order-actions";
import { SectionIcon } from "@/components/section-icons";

export const metadata = { title: "Configuración · Ventas" };

/** Configuración de Ventas (como el menú Configuración de Odoo). */
export default async function SalesSettings() {
  const ctx = await requireModule("sales", "sales.quotes.read");
  const [teams, pricelists, templates, methods, termsCount, settings] = await Promise.all([
    ctx.db.salesTeam.count({ where: { active: true } }), ctx.db.pricelist.count(), ctx.db.quoteTemplate.count({ where: { active: true } }), ctx.db.deliveryMethod.count({ where: { active: true } }), ctx.db.paymentTerm.count({ where: { active: true } }), salesSettings(ctx.orgId),
  ]);
  const items = [
    { href: "/sales/teams", label: "Equipos", text: "Equipos de ventas, líder, vendedores y meta mensual.", count: `${teams} activo(s)` },
    { href: "/sales/payment-terms", label: "Condiciones de pago", text: "Escenarios: anticipo, contra entrega, crédito o mezcla; generales o por cliente.", count: `${termsCount} escenario(s)` },
    { href: "/sales/pricelists", label: "Listas de precios", text: "Precios por cliente, categoría o cantidad mínima.", count: `${pricelists} lista(s)`, write: true },
    { href: "/sales/templates", label: "Plantillas", text: "Cotizaciones estándar con líneas, condiciones y vigencia.", count: `${templates} plantilla(s)` },
    { href: "/sales/delivery", label: "Envíos", text: "Métodos de entrega con costo y envío gratis desde un monto.", count: `${methods} método(s)` },
    { href: "/sales/loyalty", label: "Lealtad y promociones", text: "Puntos, cupones, códigos promocionales y tarjetas de regalo.", count: "" },
    { href: "/products/variants", label: "Variantes", text: "Atributos (color, talla…) y combinaciones de productos.", count: "" },
  ].filter((i) => !i.write || ctx.can("sales.settings"));
  const canManage = ctx.can("sales.settings");
  return (
    <>
      <PageHeader title="Configuración de Ventas" crumbs={[{ label: "Ventas", href: "/sales/quotes" }, { label: "Configuración" }]} />
      <Card title="Controles comerciales" className="mb-6">
        <p className="mb-3 text-sm text-slate-600">
          Requiere aprobación de Gerencia: vender por debajo de la lista de precios, dar un descuento mayor al máximo,
          vender por debajo del costo (siempre) y confirmar pedidos de clientes que superan su cupo o tienen facturas vencidas.
        </p>
        {canManage ? (
          <ActionForm action={saveSalesControls} className="flex flex-wrap items-end gap-3">
            <label className="text-sm"><span className="mb-1 block text-xs font-medium text-slate-600">Descuento máximo sin aprobación (%)</span>
              <input name="maxDiscountPct" type="number" min="0" max="100" step="any" defaultValue={settings.maxDiscountPct} className={`${input} max-w-40`} /></label>
            <SubmitButton className={btn.secondary}>Guardar</SubmitButton>
          </ActionForm>
        ) : <p className="text-sm"><b>Descuento máximo sin aprobación:</b> {settings.maxDiscountPct} %</p>}
      </Card>
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        {items.map((i) => (
          <Link key={i.href} href={i.href} className="flex gap-4 rounded-2xl border border-[var(--ork-rule)] bg-white p-5 transition hover:border-[var(--ork-violet)]">
            <span className="grid h-11 w-11 shrink-0 place-items-center rounded-xl bg-[var(--ork-violet)]/10 text-[var(--ork-violet)]"><SectionIcon label={i.label} size={22} /></span>
            <span>
              <span className="block font-semibold text-[var(--ork-ink)]">{i.label}</span>
              <span className="mt-0.5 block text-sm text-slate-500">{i.text}</span>
              {i.count && <span className="mt-1 block text-xs text-slate-400">{i.count}</span>}
            </span>
          </Link>
        ))}
      </div>
    </>
  );
}
