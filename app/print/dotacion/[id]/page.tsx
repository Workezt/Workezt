import { notFound } from "next/navigation";
import { PrintButton } from "@/components/print-button";
import { Acta, actaAccess, loadActas, PRINT_CSS } from "../_acta";

export const metadata = { title: "Acta de entrega de dotación" };

export default async function PrintActa({ params }: PageProps<"/print/dotacion/[id]">) {
  const { id } = await params;
  const { ctx, onlyEmployeeId } = await actaAccess();
  const [a] = await loadActas(ctx, [id]);
  if (!a || (onlyEmployeeId && a.employeeId !== onlyEmployeeId)) notFound();
  return (
    <>
      <style>{PRINT_CSS}</style>
      <div className="no-print flex justify-end p-4"><PrintButton /></div>
      <Acta a={a} />
    </>
  );
}
