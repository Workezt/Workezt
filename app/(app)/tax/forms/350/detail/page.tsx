import { requireModule } from "@/lib/core/context";
import { PageHeader } from "@/components/ui";
import { detail350 } from "@/lib/apps/tax/forms/f350";
import { MONTHS } from "@/lib/apps/tax/forms/common";
import { DetailTable, DraftBanner } from "../../_ui/draft-view";

export const metadata = { title: "Formulario 350 · documentos" };

const KIND: Record<string, string> = { labor: "Rentas de trabajo (nómina)", honorarios: "Honorarios", comisiones: "Comisiones", servicios: "Servicios", arrendamientos: "Arrendamientos", compras: "Compras", otros: "Otros pagos", reteiva: "Retención de IVA" };

export default async function Detail350({ searchParams }: PageProps<"/tax/forms/350/detail">) {
  const ctx = await requireModule("tax", "tax.read");
  const sp = await searchParams;
  const year = Number(sp.year) > 2000 && Number(sp.year) < 2100 ? Number(sp.year) : new Date().getFullYear();
  const month = Number(sp.month) >= 1 && Number(sp.month) <= 12 ? Number(sp.month) : 1;
  const kind = KIND[String(sp.kind)] ? String(sp.kind) : "compras";
  if (kind === "labor" && !ctx.can("hr.payroll.read")) return <p className="text-sm text-slate-500">Necesitas el permiso de nómina para ver los desprendibles.</p>;
  const rows = await detail350(ctx, year, month, kind);
  return (
    <>
      <PageHeader title={`${KIND[kind]} · ${MONTHS[month - 1]} ${year}`} crumbs={[{ label: "Formularios", href: "/tax/forms" }, { label: "350", href: `/tax/forms/350?year=${year}&month=${month}` }, { label: KIND[kind] }]} />
      <DraftBanner />
      <DetailTable rows={rows} cols={["Base", kind === "labor" ? "Retención por salarios" : "Retención"]} />
    </>
  );
}
