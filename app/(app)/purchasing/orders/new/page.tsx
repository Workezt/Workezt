import { requireModule } from "@/lib/core/context";
import { PurchaseOrderForm } from "../po-form";

export const metadata = { title: "Nueva solicitud de cotización" };

export default async function NewPurchaseOrder({ searchParams }: PageProps<"/purchasing/orders/new">) {
  const ctx = await requireModule("purchasing", "purchasing.write");
  const { supplierId } = await searchParams;
  return <PurchaseOrderForm ctx={ctx} supplierId={typeof supplierId === "string" ? supplierId : undefined} />;
}
