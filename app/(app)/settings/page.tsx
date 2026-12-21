import Link from "@/components/plink";
import { requirePermission } from "@/lib/core/context";
import { radarSettings } from "@/lib/radar/engine";
import { prisma } from "@/lib/core/prisma";
import { CURRENCIES, TIMEZONES } from "@/lib/core/org-options";
import { workCalendar } from "@/lib/core/workdays";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { btn, Card, Field, input, PageHeader } from "@/components/ui";
import { date } from "@/lib/ui/format";
import { saveCompanyLogo } from "./appearance/actions";
import { saveCompany } from "./actions";

export const metadata = { title: "Empresa" };

export default async function CompanySettings() {
  const ctx = await requirePermission("org.settings.manage");
  const [org, radar] = await Promise.all([
    prisma.organization.findUniqueOrThrow({ where: { id: ctx.orgId }, include: { subscription: { include: { plan: true } } } }),
    radarSettings(ctx.orgId),
  ]);
  const subscription = org.subscription;
  const statuses: Record<string, string> = { ACTIVE: "Activa", TRIAL: "En prueba", PAST_DUE: "Pago pendiente", CANCELED: "Cancelada" };
  return (
    <>
      <PageHeader title="Empresa y branding" subtitle="Afecta solo a esta organización." />
      <section className="mb-6 max-w-4xl">
        <Card title="Logo de la empresa" actions={<Link href="/settings/appearance" className={btn.secondary}>Editar apariencia</Link>}>
          <div className="flex flex-wrap items-start gap-4">
            <div className="grid min-h-20 min-w-36 place-items-center rounded-lg border border-[var(--ork-rule)] p-3">
              {ctx.org.branding.logoUrl ? (
                // eslint-disable-next-line @next/next/no-img-element -- logo de la organización con URL configurable
                <img src={ctx.org.branding.logoUrl} alt={`Logo de ${org.name}`} className="max-h-16 max-w-40 object-contain" />
              ) : <span className="text-sm text-stone-500">Sin logo</span>}
            </div>
            <ActionForm action={saveCompanyLogo} className="space-y-3">
              <Field label="Imagen del logo" hint="PNG, JPG o WebP. Hasta 900 KB.">
                <input type="file" name="logo" accept="image/png,image/jpeg,image/webp" required className="block w-full text-sm" />
              </Field>
              <SubmitButton className={btn.primary} pendingText="Guardando…">Guardar logo</SubmitButton>
            </ActionForm>
            {ctx.org.branding.logoUrl && (
              <ActionForm action={saveCompanyLogo}>
                <input type="hidden" name="operation" value="remove" />
                <SubmitButton className={btn.secondary}>Quitar logo</SubmitButton>
              </ActionForm>
            )}
          </div>
        </Card>
      </section>
      <ActionForm action={saveCompany} className="grid max-w-4xl gap-6">
        <Card title="Datos de la empresa">
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Nombre"><input name="name" required defaultValue={org.name} className={input} /></Field>
            <Field label="Razón social"><input name="legalName" defaultValue={org.legalName ?? ""} className={input} /></Field>
            <Field label="NIT"><input name="taxId" defaultValue={org.taxId ?? ""} className={input} /></Field>
            <Field label="Moneda"><select name="currency" defaultValue={org.currency} className={input}>{[...new Set([org.currency, ...CURRENCIES])].map((c) => <option key={c}>{c}</option>)}</select></Field>
            <Field label="Zona horaria"><select name="timezone" defaultValue={org.timezone} className={input}>{!TIMEZONES.some(([key]) => key === org.timezone) && <option value={org.timezone}>{org.timezone}</option>}{TIMEZONES.map(([key, name]) => <option key={key} value={key}>{name}</option>)}</select></Field>
          </div>
          {ctx.hasModule("tax") && (
            <p className="mt-4 text-sm text-stone-500">
              La razón social y el NIT se mantienen iguales en Impuestos. <Link href="/tax/company" className="font-medium text-[var(--ork-violet)] hover:underline">Datos del RUT y facturación electrónica</Link>
            </p>
          )}
        </Card>
        {ctx.hasModule("hr") && (
          <Card title="Vacaciones">
            <input type="hidden" name="hrSettings" value="1" />
            <label className="flex items-center gap-2 text-sm"><input type="checkbox" name="saturdayWorkday" defaultChecked={workCalendar(org).saturday} /> El sábado cuenta como día hábil</label>
          </Card>
        )}
        {ctx.hasModule("radar") && (
          <Card title="Umbrales de Radar">
            <div className="grid gap-4 sm:grid-cols-3">
              <Field label="Días sin actividad (oportunidades)"><input name="staleOpportunityDays" type="number" min="1" defaultValue={radar.staleOpportunityDays} className={input} /></Field>
              <Field label="Días máx. de aprobación pendiente"><input name="approvalPendingDays" type="number" min="1" defaultValue={radar.approvalPendingDays} className={input} /></Field>
              <Field label="No conformidades para alertar proveedor"><input name="repeatedNcThreshold" type="number" min="1" defaultValue={radar.repeatedNcThreshold} className={input} /></Field>
            </div>
          </Card>
        )}
        <div><SubmitButton className={btn.primary}>Guardar</SubmitButton></div>
      </ActionForm>
      <section id="suscripcion" className="mt-6 max-w-4xl scroll-mt-24">
        <Card title="Mi suscripción">
          {subscription ? (
            <dl className="grid grid-cols-2 gap-4 text-sm sm:grid-cols-4">
              <div><dt className="text-stone-500">Plan</dt><dd className="font-semibold">{subscription.plan.name}</dd></div>
              <div><dt className="text-stone-500">Estado</dt><dd>{statuses[subscription.status] ?? subscription.status}</dd></div>
              <div><dt className="text-stone-500">Inicio</dt><dd>{date(subscription.startedAt)}</dd></div>
              <div><dt className="text-stone-500">Renovación</dt><dd>{subscription.renewsAt ? date(subscription.renewsAt) : "Sin fecha registrada"}</dd></div>
            </dl>
          ) : <p className="text-sm text-stone-600">Esta empresa todavía no tiene una suscripción registrada.</p>}
        </Card>
      </section>
    </>
  );
}
