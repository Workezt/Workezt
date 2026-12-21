import { redirect } from "next/navigation";
import { requireModule } from "@/lib/core/context";
import { driverScope } from "@/lib/apps/logistics";
import { PageHeader } from "@/components/ui";
import { VehicleForm } from "../vehicle-form";

export const metadata = { title: "Nuevo vehículo" };

export default async function NewVehicle() {
  const ctx = await requireModule("logistics", "logistics.write");
  if (await driverScope(ctx)) redirect("/logistics/vehicles");
  return (
    <>
      <PageHeader title="Nuevo vehículo" crumbs={[{ label: "Vehículos", href: "/logistics/vehicles" }, { label: "Nuevo" }]} />
      <VehicleForm cancelHref="/logistics/vehicles" />
    </>
  );
}
