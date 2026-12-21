import { notFound } from "next/navigation";
import { requireModule } from "@/lib/core/context";
import { getFieldDefs } from "@/lib/core/custom-fields";
import { PageHeader } from "@/components/ui";
import { partnerProfile } from "@/lib/apps/tax/fiscal";
import { legalDefaults } from "@/components/partner-fields";
import { SupplierForm } from "../../supplier-form";

export const metadata = { title: "Editar proveedor" };

export default async function EditSupplier({ params }: PageProps<"/purchasing/suppliers/[id]/edit">) {
  const ctx = await requireModule("purchasing", "purchasing.write");
  const { id } = await params;
  const s = await ctx.db.supplier.findUnique({ where: { id } });
  if (!s) notFound();
  const [defs, terms, profile] = await Promise.all([
    getFieldDefs(ctx.db, "supplier"),
    ctx.db.paymentTerm.findMany({ where: { active: true, customerId: null }, orderBy: { name: "asc" }, select: { id: true, name: true } }),
    partnerProfile(ctx, "supplier", id, s),
  ]);
  const legal = legalDefaults({ ...profile, phone: profile.phone || s.phone || "", address: profile.address || s.address || "", cityName: profile.cityName || s.city || "" }, s.name);
  return (
    <>
      <PageHeader title={`Editar ${s.name}`} crumbs={[{ label: "Proveedores", href: "/purchasing/suppliers" }, { label: s.name, href: `/purchasing/suppliers/${id}` }, { label: "Editar" }]} />
      <SupplierForm supplier={s} legal={legal} defs={defs} terms={terms} />
    </>
  );
}
