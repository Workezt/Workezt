import Link from "@/components/plink";
import { notFound } from "next/navigation";
import QRCode from "qrcode";
import { requireModule } from "@/lib/core/context";
import { RowAction } from "@/components/row-action";
import { Badge, btn, Card, PageHeader } from "@/components/ui";
import { dateTime } from "@/lib/ui/format";
import { DOC_LABEL, eDocStatusLabel, eDocStatusTone, isSimulated } from "@/lib/apps/tax/einvoice";
import { resendAction } from "../../actions";

export const metadata = { title: "Documento electrónico" };

export default async function EDocDetail({ params }: PageProps<"/tax/einvoicing/[id]">) {
  const ctx = await requireModule("tax", "tax.read");
  const { id } = await params;
  const doc = await ctx.db.eDocument.findUnique({ where: { id } });
  if (!doc) notFound();
  const qr = await QRCode.toString(doc.qrData, { type: "svg", margin: 0, width: 160 });
  const messages = doc.messages as { at: string; text: string }[];
  const simulated = isSimulated(doc);
  // La nómina electrónica lleva salario, devengos y documento del empleado: solo la ve quien puede ver la nómina
  const hidePay = doc.docType === "PAYROLL" && !ctx.can("hr.payroll.read");
  const payload = hidePay ? redactPayroll(doc.payload as Record<string, unknown>) : doc.payload;
  const source = doc.sourceType === "invoice" ? `/invoicing/${doc.sourceId}` : doc.sourceType === "bill" ? `/invoicing/bills/${doc.sourceId}` : "/tax/payroll";
  return (
    <>
      <PageHeader title={`${DOC_LABEL[doc.docType]} ${doc.number}`} crumbs={[{ label: "Facturación electrónica", href: "/tax/einvoicing" }, { label: doc.number }]}
        subtitle={<span className="flex flex-wrap items-center gap-2">Emitido {dateTime(doc.issuedAt)} · {doc.environment === "1" ? "Producción" : "Pruebas"} · {doc.provider}<Badge tone={eDocStatusTone(doc)}>{eDocStatusLabel(doc)}</Badge></span>}
        actions={<>
          <Link href={source} className={btn.secondary}>Documento de origen</Link>
          <Link href={`/print/tax/edoc/${doc.id}`} target="_blank" className={btn.secondary}>Representación gráfica</Link>
          {ctx.can("tax.write") && doc.status !== "accepted" && <RowAction action={resendAction} fields={{ id: doc.id }} label="Reenviar" />}
        </>} />
      <div className="grid gap-6 lg:grid-cols-3">
        <div className="space-y-6 lg:col-span-2">
          <Card title="Código único">
            {simulated && <p className="mb-2 inline-block rounded bg-amber-100 px-2 py-0.5 text-xs font-semibold text-amber-800">SIMULADO · sin validez ante la DIAN: este código no existe en el catálogo de la DIAN</p>}
            <p className="break-all font-mono text-xs">{doc.uuid}</p>
            <p className="mt-2 break-all text-xs text-slate-500">{doc.qrData}</p>
          </Card>
          <Card title="Respuesta del proveedor y la DIAN">
            {messages.length === 0 ? <p className="text-sm text-slate-400">Sin mensajes.</p> : <ul className="space-y-1 text-sm">{messages.map((m, i) => <li key={i}><span className="text-xs text-slate-400">{dateTime(new Date(m.at))}</span> · {m.text}</li>)}</ul>}
          </Card>
          <Card title="Contenido enviado"><pre className="max-h-[480px] overflow-auto rounded-lg bg-slate-50 p-3 text-[11px]">{JSON.stringify(payload, null, 2)}</pre>{hidePay && <p className="mt-2 text-xs text-slate-500">Los datos del empleado y los valores de la nómina están ocultos: necesitas permiso para ver la nómina.</p>}</Card>
        </div>
        <Card title="QR"><div className={`relative mx-auto w-40 ${simulated ? "opacity-40" : ""}`} dangerouslySetInnerHTML={{ __html: qr }} />{simulated && <p className="mt-2 text-center text-xs font-semibold text-amber-800">SIMULADO</p>}</Card>
      </div>
    </>
  );
}

/** Nómina electrónica sin datos del empleado ni valores (para quien no tiene permiso de nómina). */
function redactPayroll(p: Record<string, unknown>) {
  const hidden = "(oculto)";
  return { ...p, employee: hidden, earned: hidden, deductions: hidden, net: hidden };
}
