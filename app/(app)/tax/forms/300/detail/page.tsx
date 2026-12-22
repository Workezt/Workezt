import { requireModule } from "@/lib/core/context";
import { PageHeader } from "@/components/ui";
import { detail300 } from "@/lib/apps/tax/forms/f300";
import { DetailTable, DraftBanner } from "../../_ui/draft-view";

export const metadata = { title: "Formulario 300 · documentos" };

const KIND: Record<string, string> = { "19": "Ventas gravadas a la tarifa general", "5": "Ventas gravadas al 5 %", exempt: "Ventas exentas", returns: "Devoluciones en ventas", bills: "Compras con factura de proveedor", expenses: "Gastos con IVA (Finanzas)", withheld: "Retenciones de IVA que le practicaron" };

export default async function Detail300({ searchParams }: PageProps<"/tax/forms/300/detail">) {
  const ctx = await requireModule("tax", "tax.read");
  const sp = await searchParams;
  const year = Number(sp.year) > 2000 && Number(sp.year) < 2100 ? Number(sp.year) : new Date().getFullYear();
  const idx = Number(sp.p) >= 1 ? Number(sp.p) : 1;
  const kind = KIND[String(sp.kind)] ? String(sp.kind) : "19";
  const { period, rows } = await detail300(ctx, year, idx, kind);
  return (
    <>
      <PageHeader title={`${KIND[kind]} · ${period.label}`} crumbs={[{ label: "Formularios", href: "/tax/forms" }, { label: "300", href: `/tax/forms/300?year=${year}&p=${idx}` }, { label: KIND[kind] }]} />
      <DraftBanner />
      {/* Solo las facturas de venta (no el punto de venta) tienen detalle por documento */}
      {["19", "5", "exempt", "returns"].includes(kind) && <p className="mb-3 text-xs text-slate-500">Se listan facturas y notas; las ventas del punto de venta se suman en el borrador pero se consultan en Punto de venta.</p>}
      <DetailTable rows={rows.map((r) => ({ ...r, amount: r.tax }))} cols={[kind === "withheld" ? "Base (IVA)" : "Base", kind === "withheld" ? "Retención" : "IVA"]} />
    </>
  );
}
