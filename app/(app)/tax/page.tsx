import Link from "@/components/plink";
import { requireModule } from "@/lib/core/context";
import { Badge, btn, Card, PageHeader, Stat, Table, td } from "@/components/ui";
import { date, money, num } from "@/lib/ui/format";
import { einvoiceGaps, orgProfile } from "@/lib/apps/tax/fiscal";
import { DOC_LABEL, resolutionAlerts, settings, STATUS_LABEL, STATUS_TONE } from "@/lib/apps/tax/einvoice";
import { providerFor } from "@/lib/apps/tax/providers";
import { liveWithholdings, orgUvt } from "@/lib/apps/tax/withholding";
import { certificateAlert, taxConfig } from "@/lib/apps/tax/config";
import { OBLIGATION_LABEL, upcomingDeadlines } from "@/lib/apps/tax/reports";

export const metadata = { title: "Impuestos y DIAN" };

export default async function TaxHome() {
  const ctx = await requireModule("tax", "tax.read");
  const now = new Date();
  const monthStart = new Date(Date.UTC(now.getFullYear(), now.getMonth(), 1));
  const [org, cfg, resolutions, docs, rejected, pendingInv, wh, deadlines, nonObligated] = await Promise.all([
    orgProfile(ctx), settings(ctx), ctx.db.dianResolution.findMany(),
    ctx.db.eDocument.findMany({ orderBy: { createdAt: "desc" }, take: 8 }),
    ctx.db.eDocument.count({ where: { status: { in: ["rejected", "draft"] } } }),
    ctx.db.invoice.count({ where: { status: { in: ["issued", "paid"] }, issuedAt: { gte: new Date(now.getTime() - 60 * 86_400_000) } } }),
    liveWithholdings(ctx).then((live) => ctx.db.withholding.aggregate({ where: { sourceType: "bill", date: { gte: monthStart }, ...live }, _sum: { amount: true } })),
    upcomingDeadlines(ctx, now),
    ctx.db.fiscalProfile.count({ where: { partnerType: "supplier", invoiceObligated: false } }),
  ]);
  const emitted = await ctx.db.eDocument.count({ where: { docType: { in: ["INVOICE", "CREDIT_NOTE", "DEBIT_NOTE"] }, createdAt: { gte: new Date(now.getTime() - 60 * 86_400_000) } } });
  const alerts: { text: string; href: string; tone: "rose" | "amber" }[] = [];
  for (const g of einvoiceGaps(org, "emisor")) alerts.push({ text: `Empresa: falta ${g.toLowerCase()}`, href: "/tax/company", tone: "rose" });
  if (!resolutions.some((r) => r.docType === "INVOICE" && r.active)) alerts.push({ text: "No hay resolución de facturación electrónica activa", href: "/tax/einvoicing", tone: "rose" });
  for (const a of resolutionAlerts(resolutions, now)) alerts.push({ text: a, href: "/tax/einvoicing", tone: "amber" });
  if (rejected) alerts.push({ text: `${rejected} documentos electrónicos rechazados o sin enviar`, href: "/tax/einvoicing?status=rejected", tone: "rose" });
  for (const d of deadlines) alerts.push({ text: `${OBLIGATION_LABEL[d.obligation]} ${d.period}: ${d.overdue ? "vencida" : "vence"} el ${date(d.dueDate)}`, href: "/tax/calendar", tone: d.overdue ? "rose" : "amber" });
  if (pendingInv > emitted) alerts.push({ text: `${pendingInv - emitted} facturas de los últimos 60 días sin documento electrónico`, href: "/invoicing", tone: "amber" });
  const provider = providerFor(cfg.provider);
  const uvt = await orgUvt(ctx, Number(now.toLocaleDateString("en-CA", { timeZone: "America/Bogota" }).slice(0, 4)));
  const cert = certificateAlert((await taxConfig(ctx)).certificate, now);
  if (cert) alerts.unshift({ text: cert.text, href: "/tax/einvoicing", tone: cert.tone });
  return (
    <>
      <PageHeader title="Impuestos y DIAN" subtitle="Retenciones, documentos electrónicos y obligaciones tributarias de la empresa." actions={<Link href="/tax/company" className={btn.secondary}>Datos de la empresa</Link>} />
      <div className="mb-6 grid gap-3 sm:grid-cols-4">
        <Stat label={`UVT ${uvt.year}`} value={money(uvt.value)} href="/tax/withholdings" hint={uvt.custom ? "Valor registrado por la empresa" : uvt.official ? "Valor oficial DIAN" : "Sin UVT de este año: regístrala en Retenciones"} />
        <Stat label="Retenciones practicadas este mes" value={money(Number(wh._sum.amount ?? 0))} href="/tax/withholdings" hint="A declarar en el formulario 350" />
        <Stat label="Proveedor tecnológico" value={provider?.name.split(" (")[0] ?? cfg.provider} hint={cfg.environment === "1" ? "Producción" : "Ambiente de pruebas"} href="/tax/einvoicing" />
        <Stat label="Proveedores sin factura" value={num(nonObligated)} hint="Sus compras requieren documento soporte" />
      </div>
      {provider && !provider.production && (
        <p className="mb-6 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800">
          Los documentos se están validando con el simulador: tienen CUFE y QR calculados como exige la DIAN, pero no se transmiten ni tienen validez legal. Para emitir de verdad, conecta un proveedor tecnológico autorizado en <Link href="/tax/einvoicing" className="underline">Facturación electrónica</Link>.
        </p>
      )}
      <div className="grid gap-6 lg:grid-cols-2">
        <Card title="Pendientes">
          {alerts.length === 0 ? <p className="text-sm text-slate-400">Todo al día.</p> : (
            <ul className="space-y-2 text-sm">{alerts.map((a, i) => <li key={i} className="flex items-start gap-2"><Badge tone={a.tone}>{a.tone === "rose" ? "Urgente" : "Atención"}</Badge><Link href={a.href} className="hover:text-[var(--ork-violet)]">{a.text}</Link></li>)}</ul>
          )}
        </Card>
        <Card title="Últimos documentos electrónicos" padded={false}>
          <Table head={["Documento", "Tipo", "Fecha", "Estado"]} empty={docs.length === 0}>
            {docs.map((d) => (
              <tr key={d.id}>
                <td className={td}><Link href={`/tax/einvoicing/${d.id}`} className="font-medium hover:text-[var(--ork-violet)]">{d.number}</Link></td>
                <td className={td}>{DOC_LABEL[d.docType]}</td><td className={td}>{date(d.issuedAt)}</td>
                <td className={td}><Badge tone={STATUS_TONE[d.status]}>{STATUS_LABEL[d.status]}</Badge></td>
              </tr>
            ))}
          </Table>
        </Card>
      </div>
    </>
  );
}
