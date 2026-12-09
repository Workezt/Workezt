import { notFound, redirect } from "next/navigation";
import { requireModule } from "@/lib/core/context";
import { PurchaseOrderForm } from "../../po-form";

export const metadata = { title: "Editar solicitud de cotización" };

export default async function EditPurchaseOrder({ params }: PageProps<"/purchasing/orders/[id]/edit">) {
  const ctx = await requireModule("purchasing", "purchasing.write");
  const { id } = await params;
  const po = await ctx.db.purchaseOrder.findUnique({ where: { id }, include: { lines: true } });
  if (!po) notFound();
  // Rol sin costos: editar mostraría los precios ya cotizados
  if (!["draft", "sent"].includes(po.status) || ctx.restricted("deny:costs")) redirect(`/purchasing/orders/${id}`);
  return <PurchaseOrderForm ctx={ctx} po={po} />;
}
