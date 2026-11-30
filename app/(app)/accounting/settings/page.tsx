import { requireModule } from "@/lib/core/context";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { btn, Card, Field, input, PageHeader } from "@/components/ui";
import { ACCOUNT_ROLES, ensureAccounting, loadSetup, localDay, type AccountRole } from "@/lib/apps/accounting";
import { runCloseYear, saveConfig, saveLockDate } from "../actions";
import { day } from "../shared";

export const metadata = { title: "Cierre y configuración · Contabilidad" };

export default async function AccountingSettings() {
  const ctx = await requireModule("accounting", "accounting.close");
  await ensureAccounting(ctx);
  const [setup, accounts, journals, closings] = await Promise.all([
    loadSetup(ctx),
    ctx.db.account.findMany({ where: { active: true }, orderBy: { code: "asc" }, select: { code: true, name: true } }),
    ctx.db.journal.findMany({ where: { active: true, type: { in: ["BANK", "CASH"] } }, orderBy: { code: "asc" } }),
    ctx.db.journalEntry.findMany({ where: { sourceType: "closing" }, orderBy: { date: "desc" }, select: { id: true, number: true, sourceId: true } }),
  ]);
  const lastYear = Number(localDay().slice(0, 4)) - 1;
  const options = accounts.map((a) => <option key={a.code} value={a.code}>{a.code} · {a.name}</option>);

  return (
    <>
      <PageHeader title="Cierre y configuración" subtitle="Cuentas que usa la contabilización automática, bloqueo de periodos y cierre del año." crumbs={[{ label: "Contabilidad", href: "/accounting" }, { label: "Cierre y configuración" }]} />
      <div className="grid gap-6 lg:grid-cols-2">
        <Card title="Cierre anual">
          <p className="mb-3 text-sm text-slate-600">Lleva los saldos de ingresos, costos y gastos a la utilidad (3605) o pérdida (3610) del ejercicio y bloquea el año para que nadie registre ni modifique asientos con fecha de ese año.</p>
          {closings.length > 0 && <p className="mb-3 text-xs text-slate-500">Años cerrados: {closings.map((c) => `${c.sourceId} (${c.number})`).join(", ")}</p>}
          <ActionForm action={runCloseYear} className="flex items-end gap-2">
            <Field label="Año"><input type="number" name="year" defaultValue={lastYear} min={2000} max={lastYear} className={`${input} max-w-32`} /></Field>
            <SubmitButton className={btn.danger} pendingText="Cerrando…">Cerrar año</SubmitButton>
          </ActionForm>
        </Card>

        <Card title="Bloqueo de periodo">
          <p className="mb-3 text-sm text-slate-600">{setup.lockDate ? <>Hoy nada con fecha hasta el <strong>{day(setup.lockDate)}</strong> se puede registrar. Los documentos tardíos se contabilizan el primer día abierto.</> : "No hay periodos bloqueados. Bloquea un mes cuando lo hayas revisado y declarado."}</p>
          <ActionForm action={saveLockDate} className="flex items-end gap-2">
            <Field label="Bloquear hasta (inclusive)"><input type="date" name="lockDate" defaultValue={setup.lockDate?.toISOString().slice(0, 10) ?? ""} className={`${input} max-w-44`} /></Field>
            <SubmitButton className={btn.secondary}>Guardar</SubmitButton>
          </ActionForm>
          <p className="mt-2 text-xs text-slate-400">Deja la fecha vacía y guarda para quitar el bloqueo.</p>
        </Card>

        <Card title="Cuentas de la contabilización automática" className="lg:col-span-2">
          <ActionForm action={saveConfig} className="space-y-4">
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
              {(Object.entries(ACCOUNT_ROLES) as [AccountRole, { label: string }][]).map(([role, def]) => (
                <Field key={role} label={def.label}>
                  <select name={`role_${role}`} defaultValue={setup.roles[role].code} className={input}>{options}</select>
                </Field>
              ))}
            </div>
            {journals.length > 0 && (
              <>
                <h3 className="pt-2 text-xs font-semibold uppercase tracking-wide text-slate-500">Cuenta de cada banco o caja</h3>
                <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                  {journals.map((j) => (
                    <Field key={j.id} label={`${j.name} (${j.type === "CASH" ? "caja" : "banco"})`} hint="Vacío: usa la cuenta general de bancos o caja">
                      <select name={`journal_${j.id}`} defaultValue={setup.journalAccounts[j.id] ?? ""} className={input}>
                        <option value="">— Por defecto —</option>{options}
                      </select>
                    </Field>
                  ))}
                </div>
              </>
            )}
            <SubmitButton className={btn.primary}>Guardar configuración</SubmitButton>
            <p className="text-xs text-slate-400">Los cambios aplican a los documentos que se contabilicen de ahora en adelante; los asientos ya registrados no se modifican.</p>
          </ActionForm>
        </Card>
      </div>
    </>
  );
}
