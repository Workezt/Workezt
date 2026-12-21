import Link from "@/components/plink";
import { requireModule } from "@/lib/core/context";
import { btn, PageHeader } from "@/components/ui";
import { coYear } from "@/lib/apps/sst/dates";
import { ProgramForm } from "../_form";

export const metadata = { title: "Nuevo programa de gestión" };

export default async function NewProgram({ searchParams }: PageProps<"/sst/programs/new">) {
  await requireModule("sst", "sst.write");
  const sp = await searchParams;
  const year = Number(sp.year) > 2000 && Number(sp.year) < 2100 ? Number(sp.year) : coYear();
  return (
    <div className="mx-auto max-w-6xl">
      <PageHeader title={`Nuevo programa de gestión ${year}`} crumbs={[{ label: "Programas", href: `/sst/programs?year=${year}` }, { label: "Nuevo" }]}
        actions={<Link href={`/sst/programs?year=${year}`} className={btn.secondary}>Volver</Link>} />
      <ProgramForm year={year} />
    </div>
  );
}
