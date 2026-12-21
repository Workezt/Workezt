import { notFound } from "next/navigation";
import { Card, PageHeader } from "@/components/ui";
import { canEdit, sees } from "@/lib/apps/visits/engine";
import { visitsPage } from "../_access";
import { directory, NoSites } from "../_ui";
import { VisitForm } from "../_form";

export const metadata = { title: "Agendar visita" };

export default async function NewVisit({ searchParams }: PageProps<"/visits/new">) {
  const { ctx, actor } = await visitsPage();
  const sp = await searchParams;
  const editId = typeof sp.edit === "string" ? sp.edit : null;
  const visit = editId ? await ctx.db.visit.findFirst({ where: { id: editId }, include: { site: true } }) : null;
  if (editId && (!visit || !sees(actor, visit, visit.site))) notFound();
  if (visit && !canEdit(actor, visit, visit.site)) notFound();
  const [sites, { people, units }] = await Promise.all([ctx.db.visitSite.findMany({ where: { active: true }, orderBy: { name: "asc" } }), directory(ctx)]);
  return (
    <div className="space-y-6">
      <PageHeader title={visit ? `Editar ${visit.code}` : "Agendar visita"} crumbs={[{ label: "Visitas", href: "/visits" }, { label: "Agenda", href: "/visits/agenda" }, { label: visit ? visit.code : "Nueva" }]}
        subtitle="El anfitrión recibe un aviso cuando la persona llega y cuando va en camino." />
      {sites.length === 0 ? <NoSites manage={actor.manage} /> : (
        <Card>
          <VisitForm visit={visit} sites={sites} units={units} people={people}
            defaults={{ hostId: actor.userId, departmentId: actor.departmentId, date: typeof sp.date === "string" ? sp.date : undefined }} />
        </Card>
      )}
    </div>
  );
}
