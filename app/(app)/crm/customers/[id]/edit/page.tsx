import { notFound } from "next/navigation";
import { requireModule } from "@/lib/core/context";
import { getFieldDefs } from "@/lib/core/custom-fields";
import { orgUsers } from "@/lib/core/members";
import { PageHeader } from "@/components/ui";
import { canSeeCustomer, crmOwnId, customerTags } from "@/lib/apps/crm";
import { CustomerForm } from "../../customer-form";
import { partnerProfile } from "@/lib/apps/tax/fiscal";
import { legalDefaults } from "@/components/partner-fields";

export default async function EditCustomer({ params }: PageProps<"/crm/customers/[id]/edit">) {
  const ctx = await requireModule("crm", "crm.customers.write");
  const { id } = await params;
  const customer = await ctx.db.customer.findUnique({ where: { id } });
  if (!customer || !canSeeCustomer(ctx, customer)) notFound();
  const own = crmOwnId(ctx);
  const profile = await partnerProfile(ctx, "customer", id, customer);
  const legal = legalDefaults({ ...profile, phone: profile.phone || customer.phone || "", cityName: profile.cityName || customer.city || "" }, customer.name);
  const [defs, users, pricelists, terms] = await Promise.all([getFieldDefs(ctx.db, "customer"), orgUsers(ctx), ctx.db.pricelist.findMany(), ctx.db.paymentTerm.findMany({ where: { active: true, OR: [{ customerId: null }, { customerId: id }] }, orderBy: { name: "asc" } })]);
  return (
    <>
      <PageHeader title={`Editar ${customer.name}`} crumbs={[{ label: "Clientes", href: "/crm/customers" }, { label: customer.name, href: `/crm/customers/${id}` }, { label: "Editar" }]} />
      <CustomerForm customer={customer} legal={legal} defs={defs} users={users} owners={own ? users.filter((u) => u.id === own) : users} pricelists={pricelists} terms={terms} allTags={(await customerTags(ctx)).map((t) => t.tag)} />
    </>
  );
}
