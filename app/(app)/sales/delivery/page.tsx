import { requireModule } from "@/lib/core/context";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { RowAction } from "@/components/row-action";
import { Badge, btn, Card, Field, input, PageHeader, Table, td } from "@/components/ui";
import { money } from "@/lib/ui/format";
import { toggleDelivery, upsertDelivery } from "../config-actions";

export const metadata = { title: "Métodos de entrega" };

export default async function DeliveryMethods() {
  const ctx = await requireModule("sales", "sales.quotes.read");
  const methods = await ctx.db.deliveryMethod.findMany({ orderBy: { name: "asc" } });
  const canWrite = ctx.can("sales.quotes.write");

  return (
    <>
      <PageHeader title="Métodos de entrega" subtitle="Costos de envío que el vendedor agrega a la cotización con “Agregar envío”. Pueden ser gratis desde cierto monto." crumbs={[{ label: "Configuración de Ventas", href: "/sales/settings" }, { label: "Métodos de entrega" }]} />
      <div className="grid gap-6 lg:grid-cols-3">
        <Card title={`${methods.length} método(s)`} padded={false} className="lg:col-span-2">
          <Table head={["Método", "Precio sin IVA", "IVA", "Gratis desde", ""]} right={[1, 2, 3]} empty={methods.length === 0}>
            {methods.map((m) => (
              <tr key={m.id} className={m.active ? "" : "text-slate-400"}>
                <td className={td}>{m.name}{!m.active && <span className="ml-2"><Badge>Inactivo</Badge></span>}</td>
                <td className={`${td} text-right tabular-nums`}>{money(m.price)}</td>
                <td className={`${td} text-right`}>{Number(m.taxRate)} %</td>
                <td className={`${td} text-right tabular-nums`}>{m.freeOver === null ? "—" : money(m.freeOver)}</td>
                <td className={`${td} text-right`}>{canWrite && <RowAction action={toggleDelivery} fields={{ id: m.id }} label={m.active ? "Desactivar" : "Activar"} />}</td>
              </tr>
            ))}
          </Table>
        </Card>
        {canWrite && (
          <Card title="Nuevo método">
            <ActionForm action={upsertDelivery} className="space-y-3">
              <Field label="Nombre *"><input name="name" required className={input} placeholder="Ej. Envío nacional Servientrega" /></Field>
              <div className="grid grid-cols-2 gap-3">
                <Field label="Precio sin IVA *"><input name="price" required inputMode="decimal" className={input} /></Field>
                <Field label="IVA %"><input name="taxRate" type="number" min={0} max={100} defaultValue={19} className={input} /></Field>
              </div>
              <Field label="Gratis desde (subtotal)" hint="Vacío: siempre se cobra"><input name="freeOver" inputMode="decimal" className={input} /></Field>
              <SubmitButton className={btn.primary}>Crear</SubmitButton>
            </ActionForm>
          </Card>
        )}
      </div>
    </>
  );
}
