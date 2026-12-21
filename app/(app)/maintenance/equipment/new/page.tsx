import { requireModule } from "@/lib/core/context";
import { PageHeader } from "@/components/ui";
import { EquipmentForm } from "../equipment-form";

export const metadata = { title: "Nuevo equipo" };

export default async function NewEquipment() {
  const ctx = await requireModule("maintenance", "maintenance.write");
  const [centers, molds, suppliers] = await Promise.all([
    ctx.db.workCenter.findMany({ orderBy: { code: "asc" }, select: { id: true, code: true, name: true, active: true } }),
    ctx.db.mold.findMany({ orderBy: { code: "asc" }, select: { id: true, code: true, name: true } }),
    ctx.db.supplier.findMany({ orderBy: { name: "asc" }, select: { id: true, name: true, active: true } }),
  ]);
  return (
    <>
      <PageHeader title="Nuevo equipo" crumbs={[{ label: "Equipos", href: "/maintenance/equipment" }, { label: "Nuevo" }]} />
      <EquipmentForm centers={centers} molds={molds} suppliers={suppliers} cancelHref="/maintenance/equipment" />
    </>
  );
}
