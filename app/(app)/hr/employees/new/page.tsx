import { requireModule } from "@/lib/core/context";
import { Card, PageHeader } from "@/components/ui";
import { EmployeeForm } from "../_form";
import { formOptions } from "../_data";

export const metadata = { title: "Nuevo colaborador" };

export default async function NewEmployee({ searchParams }: PageProps<"/hr/employees/new">) {
  const ctx = await requireModule("hr", "hr.employees.write");
  const o = await formOptions(ctx);
  const { candidato } = await searchParams;
  const candidate = typeof candidato === "string" && ctx.can("hr.recruiting.read")
    ? await ctx.db.candidate.findFirst({ where: { id: candidato }, select: { id: true, fullName: true, email: true, phone: true, position: true } }) : null;
  return (
    <>
      <PageHeader title="Nuevo colaborador" crumbs={[{ label: "Talento humano", href: "/hr" }, { label: "Colaboradores", href: "/hr/employees" }, { label: "Nuevo" }]} />
      <Card><EmployeeForm {...o} candidate={candidate} canSalary={ctx.can("hr.payroll.write") && !ctx.restricted("deny:costs")} /></Card>
    </>
  );
}
