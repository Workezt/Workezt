import { notFound } from "next/navigation";
import QRCode from "qrcode";
import { requireModule } from "@/lib/core/context";
import { PrintButton } from "@/components/print-button";
import { money, num } from "@/lib/ui/format";
import { DOC_LABEL, isSimulated, stamp } from "@/lib/apps/tax/einvoice";
import { ID_TYPE_LABEL } from "@/lib/apps/tax/fiscal";
import { providerFor } from "@/lib/apps/tax/providers";

export const metadata = { title: "Representación gráfica" };

type Party = { idType: string; id: string; dv: string; name: string; address: { line: string; city: string; department: string }; email: string; phone: string };
type Line = { n: number; description: string; quantity: number; unitPrice: number; subtotal: number; taxRate: number };

/** Representación gráfica del documento electrónico (con CUFE y QR, como exige el anexo técnico). */
export default async function PrintEDoc({ params }: PageProps<"/print/tax/edoc/[id]">) {
  const ctx = await requireModule("tax", "tax.read");
  const { id } = await params;
  const doc = await ctx.db.eDocument.findUnique({ where: { id } });
  if (!doc) notFound();
  const p = doc.payload as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
  const qr = await QRCode.toString(doc.qrData, { type: "svg", margin: 0, width: 120 });
  const issuer: Party | undefined = p.issuer ?? p.buyer ?? p.employer;
  const other: Party | undefined = p.customer ?? p.seller;
  const who = (x?: Party) => x && <><p className="font-semibold">{x.name}</p><p>{ID_TYPE_LABEL[x.idType] ?? x.idType} {x.id}{x.dv ? `-${x.dv}` : ""}</p><p>{[x.address?.line, x.address?.city, x.address?.department].filter(Boolean).join(", ")}</p><p>{[x.email, x.phone].filter(Boolean).join(" · ")}</p></>;
  const lines: Line[] = p.lines ?? [];
  const simulated = isSimulated(doc);
  // La nómina lleva salario y documento del empleado: solo la imprime quien puede ver la nómina
  const hidePay = doc.docType === "PAYROLL" && !ctx.can("hr.payroll.read");
  const label = doc.docType === "SUPPORT_DOC" ? "Documento soporte en adquisiciones efectuadas a sujetos no obligados a expedir factura" : DOC_LABEL[doc.docType];
  return (
    <main className="mx-auto max-w-[900px] bg-white p-8 text-xs text-stone-900 print:p-0">
      <header className="mb-5 flex items-start justify-between gap-6 border-b-2 border-stone-800 pb-3">
        <div className="space-y-0.5">{who(issuer)}</div>
        <div className="text-right">
          <p className="uppercase tracking-widest text-stone-500">{label}</p>
          <h1 className="font-display text-2xl">{doc.number}</h1>
          <p>Fecha {p.issueDate} {p.issueTime}{p.dueDate ? ` · vence ${p.dueDate}` : ""}</p>
          {simulated ? <p className="font-semibold text-rose-700">SIMULADO · NO TRANSMITIDO A LA DIAN · SIN VALIDEZ FISCAL</p> : doc.environment !== "1" && <p className="font-semibold">AMBIENTE DE PRUEBAS · SIN VALIDEZ FISCAL</p>}
          <span className="print:hidden"><PrintButton /></span>
        </div>
      </header>
      {hidePay ? (
        <p className="mb-5 text-stone-500">Los datos del empleado y los valores de la nómina están ocultos: necesitas permiso para ver la nómina.</p>
      ) : doc.docType === "PAYROLL" ? (
        <section className="mb-5 grid grid-cols-2 gap-4">
          <div><p className="text-stone-500">Empleado</p><p className="font-semibold">{p.employee?.name}</p><p>{ID_TYPE_LABEL[String(p.employee?.docType ?? "13")] ?? "Documento"} {p.employee?.id}</p></div>
          <div><p className="text-stone-500">Periodo</p><p>{p.period?.from} a {p.period?.to}</p></div>
          <table className="col-span-2 w-full"><tbody>
            <tr><td>Devengado</td><td className="text-right">{money(p.earned?.total)}</td></tr>
            <tr><td>Salud</td><td className="text-right">{money(p.deductions?.health)}</td></tr>
            <tr><td>Pensión</td><td className="text-right">{money(p.deductions?.pension)}</td></tr>
            <tr><td>Otras deducciones</td><td className="text-right">{money(p.deductions?.other)}</td></tr>
            <tr className="border-t font-semibold"><td>Neto pagado</td><td className="text-right">{money(p.net)}</td></tr>
          </tbody></table>
        </section>
      ) : (
        <>
          <section className="mb-4"><p className="text-stone-500">{doc.docType === "SUPPORT_DOC" ? "Vendedor" : "Adquiriente"}</p>{who(other)}</section>
          {p.reference && <p className="mb-3">Referencia: factura {p.reference.number} del {p.reference.date} · CUFE {p.reference.uuid}</p>}
          {p.correction && <p className="mb-3">Concepto de corrección: {p.correction.code} · {p.correction.description}</p>}
          <table className="mb-4 w-full border-collapse">
            <thead><tr className="border-b border-stone-400 text-left"><th className="py-1">#</th><th>Descripción</th><th className="text-right">Cant.</th><th className="text-right">Precio</th><th className="text-right">IVA</th><th className="text-right">Subtotal</th></tr></thead>
            <tbody>{lines.map((l) => <tr key={l.n} className="border-b border-stone-200"><td className="py-1">{l.n}</td><td>{l.description}</td><td className="text-right">{num(l.quantity)}</td><td className="text-right">{money(l.unitPrice)}</td><td className="text-right">{num(l.taxRate)}%</td><td className="text-right">{money(l.subtotal)}</td></tr>)}</tbody>
          </table>
          <div className="ml-auto w-72 space-y-0.5">
            <p className="flex justify-between"><span>Subtotal</span>{money(p.totals?.lineExtension)}</p>
            {(p.taxes ?? []).map((t: { rate: number; amount: number }) => <p key={t.rate} className="flex justify-between"><span>IVA {num(t.rate)}%</span>{money(t.amount)}</p>)}
            <p className="flex justify-between border-t font-semibold"><span>Total</span>{money(p.totals?.payable)}</p>
            {(p.withholdings ?? []).map((w: { kind: string; rate: number; amount: number }, i: number) => <p key={i} className="flex justify-between text-stone-500"><span>{w.kind} {num(w.rate)}%</span>-{money(w.amount)}</p>)}
          </div>
        </>
      )}
      <footer className="mt-8 flex items-end gap-4 border-t border-stone-300 pt-3">
        <div className="relative w-[120px] shrink-0"><div className={simulated ? "opacity-30" : ""} dangerouslySetInnerHTML={{ __html: qr }} />{simulated && <span className="absolute inset-0 flex items-center justify-center text-[11px] font-bold text-rose-700">SIMULADO</span>}</div>
        <div className="space-y-0.5 break-all">
          <p><b>{doc.docType === "INVOICE" ? "CUFE" : doc.docType === "SUPPORT_DOC" ? "CUDS" : doc.docType === "PAYROLL" ? "CUNE" : "CUDE"}{simulated ? " (SIMULADO, no existe en la DIAN)" : ""}:</b> {doc.uuid}</p>
          {p.resolution && <p>Resolución DIAN {p.resolution.number} · autoriza del {doc.prefix}{p.resolution.from} al {doc.prefix}{p.resolution.to} · vigencia {String(p.resolution.validFrom ?? "").slice(0, 10)} a {String(p.resolution.validTo ?? "").slice(0, 10)}</p>}
          <p>Proveedor tecnológico: {providerFor(doc.provider)?.name ?? doc.provider} · Software {p.softwareId || "—"} · {simulated ? "Sin validación DIAN (simulado)" : "Fecha de validación"} {simulated ? "" : doc.acceptedAt ? `${stamp(doc.acceptedAt).date} ${stamp(doc.acceptedAt).time}` : "pendiente"}</p>
        </div>
      </footer>
    </main>
  );
}
