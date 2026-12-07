import Link from "@/components/plink";
import { notFound } from "next/navigation";
import { requireModule } from "@/lib/core/context";
import { Badge, btn, Card, PageHeader } from "@/components/ui";
import { partnerProfile } from "@/lib/apps/tax/fiscal";
import { ProfileForm } from "../../../_ui/profile-form";

export const metadata = { title: "Datos tributarios del tercero" };

/** Datos del RUT de un cliente o proveedor. */
export default async function PartnerProfile({ params }: PageProps<"/tax/partners/[type]/[id]">) {
  const ctx = await requireModule("tax", "tax.read");
  const { type, id } = await params;
  if (type !== "customer" && type !== "supplier") notFound();
  const partner = type === "customer"
    ? await ctx.db.customer.findUnique({ where: { id }, select: { id: true, name: true, taxId: true, email: true, city: true, address: true } })
    : await ctx.db.supplier.findUnique({ where: { id }, select: { id: true, name: true, taxId: true, email: true } });
  if (!partner) notFound();
  const p = await partnerProfile(ctx, type, id, partner);
  const concepts = type === "supplier" ? await ctx.db.withholdingConcept.findMany({ where: { kind: "RTEFTE", active: true }, orderBy: { sort: "asc" }, select: { id: true, name: true } }) : undefined;
  const back = type === "customer" ? `/crm/customers/${id}` : `/purchasing/suppliers/${id}`;
  return (
    <>
      <PageHeader title={`Datos tributarios · ${partner.name}`} subtitle={type === "customer" ? "Necesarios para emitirle factura electrónica." : "Con ellos se calculan las retenciones y se decide si sus compras llevan documento soporte."}
        crumbs={[{ label: "Impuestos", href: "/tax" }, { label: partner.name }]}
        actions={<><Link href={back} className={btn.secondary}>Ver {type === "customer" ? "cliente" : "proveedor"}</Link>{!p.saved && <Badge tone="amber">Sin guardar: datos inferidos del NIT</Badge>}</>} />
      <Card><ProfileForm partnerType={type} partnerId={id} p={p} concepts={concepts} canWrite={ctx.can("tax.write")} /></Card>
    </>
  );
}
