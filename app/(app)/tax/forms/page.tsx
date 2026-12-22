import Link from "@/components/plink";
import { requireModule } from "@/lib/core/context";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { btn, Card, PageHeader } from "@/components/ui";
import { orgProfile } from "@/lib/apps/tax/fiscal";
import { AUTO_RATES, AUTO_RATES_PRIOR, formsConfig } from "@/lib/apps/tax/forms/settings";
import { DraftBanner } from "./_ui/draft-view";
import { autoRetentionAction } from "./actions";

export const metadata = { title: "Borradores de formularios DIAN" };

export default async function FormsHome() {
  const ctx = await requireModule("tax", "tax.read");
  const [cfg, org] = await Promise.all([formsConfig(ctx), orgProfile(ctx)]);
  const now = new Date();
  const ym = now.toLocaleDateString("en-CA", { timeZone: "America/Bogota" }).slice(0, 7);
  const [y, m] = ym.split("-").map(Number);
  const prevMonth = m === 1 ? { y: y - 1, m: 12 } : { y, m: m - 1 };
  const cards: [string, string, string, boolean][] = [
    ["Formulario 350", "Retenciones en la fuente del mes: compras, servicios, honorarios, arrendamientos, salarios, autorretención especial y ReteIVA.", `/tax/forms/350?year=${prevMonth.y}&month=${prevMonth.m}`, true],
    ["Formulario 300", "IVA del bimestre o cuatrimestre: ingresos por tarifa, exentos y excluidos, devoluciones, IVA generado y descontable, ReteIVA que le practicaron.", `/tax/forms/300?year=${y}`, true],
    ["Formulario 110", "Renta de personas jurídicas: patrimonio, ingresos, costos y gastos desde la contabilidad, con el mapeo de cuentas editable.", `/tax/forms/110?year=${y - 1}`, true],
    ["Certificados 220", "Ingresos y retenciones por rentas de trabajo de cada colaborador, desde la nómina. Retención por salarios (procedimiento 1).", `/tax/forms/220?year=${y - 1}`, ctx.can("hr.payroll.read")],
    ["Información exógena", "Formatos 1001, 1003, 1005, 1006, 1007, 1008, 1009 y 2276 con cuantías menores, validación de terceros y archivos XML.", `/tax/exogena?year=${y - 1}`, true],
  ];
  return (
    <>
      <PageHeader title="Borradores de formularios DIAN" subtitle="Valores calculados con lo registrado en Workezt para que el contador revise y presente en el portal de la DIAN." crumbs={[{ label: "Impuestos", href: "/tax" }, { label: "Formularios" }]} />
      <DraftBanner />
      <div className="mb-6 grid gap-4 md:grid-cols-2 xl:grid-cols-3">
        {cards.filter((c) => c[3]).map(([t, d, href]) => (
          <Link key={t} href={href} className="rounded-2xl border border-[var(--ork-rule)] bg-white/90 p-5 hover:border-[var(--ork-violet)]">
            <p className="font-medium">{t}</p><p className="mt-1 text-sm text-slate-500">{d}</p>
          </Link>
        ))}
      </div>
      <Card title="Autorretención especial de renta">
        <p className="mb-3 text-sm text-slate-600">Aplica a las sociedades exoneradas de aportes (art. 114-1 E.T.). La tarifa depende de la actividad económica principal (CIIU {org?.ciiu || "sin registrar en Empresa"}): búscala en el Decreto 572 de 2025 (vigente otra vez desde el 1 de julio de 2026) y la anterior en el Decreto 2201 de 2016. Workezt usa la anterior antes de junio de 2025 y en mayo y junio de 2026 (suspensión del Consejo de Estado).</p>
        {ctx.can("tax.write") ? (
          <ActionForm action={autoRetentionAction} className="flex flex-wrap items-end gap-3">
            <label className="text-xs text-slate-600">Tarifa Decreto 572 de 2025
              <select name="rate" defaultValue={cfg.autoRetentionRate ?? ""} className="mt-1 block rounded-full border border-slate-300 px-3 py-1.5 text-sm"><option value="">No es autorretenedora</option>{AUTO_RATES.map((r) => <option key={r} value={r}>{String(r).replace(".", ",")} %</option>)}</select>
            </label>
            <label className="text-xs text-slate-600">Tarifa anterior (Decreto 2201 de 2016)
              <select name="prior" defaultValue={cfg.autoRetentionRatePrior ?? ""} className="mt-1 block rounded-full border border-slate-300 px-3 py-1.5 text-sm"><option value="">No aplica</option>{AUTO_RATES_PRIOR.map((r) => <option key={r} value={r}>{String(r).replace(".", ",")} %</option>)}</select>
            </label>
            <SubmitButton className={btn.secondary}>Guardar</SubmitButton>
          </ActionForm>
        ) : <p className="text-sm">Tarifa actual: {cfg.autoRetentionRate ? `${cfg.autoRetentionRate} %` : "no configurada"}</p>}
      </Card>
    </>
  );
}
