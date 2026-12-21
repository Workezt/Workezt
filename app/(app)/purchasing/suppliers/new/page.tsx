import { requireModule } from "@/lib/core/context";
import { getFieldDefs } from "@/lib/core/custom-fields";
import { PageHeader } from "@/components/ui";
import { SupplierForm } from "../supplier-form";

export const metadata = { title: "Nuevo proveedor" };

export default async function NewSupplier() {
  const ctx = await requireModule("purchasing", "purchasing.write");
  const [defs, terms] = await Promise.all([
    getFieldDefs(ctx.db, "supplier"),
    ctx.db.paymentTerm.findMany({ where: { active: true, customerId: null }, orderBy: { name: "asc" }, select: { id: true, name: true } }),
  ]);
  return (
    <>
      <PageHeader title="Nuevo proveedor" subtitle="Con el RUT a la mano: los datos legales quedan listos para compras, retenciones y documento soporte." crumbs={[{ label: "Proveedores", href: "/purchasing/suppliers" }, { label: "Nuevo" }]} />
      <SupplierForm defs={defs} terms={terms} />
    </>
  );
}
